import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dns from 'dns/promises';
import net from 'net';
import type { SupabaseClient } from '@supabase/supabase-js';
import { db, normalizeIndianPhoneDigits } from './db';
import type { Order, OrderStatus, Product, Retailer } from '../src/types';

type RawBodyRequest = Request & { rawBody?: string };

export interface RetailerMappingRecord {
  retailerId: string;
  externalCustomerId: string;
  externalLedgerCode?: string;
  phone?: string;
  gstin?: string;
  storeName?: string;
  mappedAt: string;
  updatedAt: string;
  metadata?: Record<string, unknown>;
}

export interface ProductMappingRecord {
  productId: string;
  externalProductId: string;
  sku?: string;
  productName?: string;
  mappedAt: string;
  updatedAt: string;
}

interface ProcessedCallbackRecord {
  eventId: string;
  orderId: string;
  status: string;
  processedAt: string;
}

interface WebhookLogRecord {
  id: string;
  direction: 'outbound' | 'inbound';
  event: string;
  eventId: string;
  externalOrderId?: string;
  orderId?: string;
  orderNumber?: string;
  businessId?: string;
  target?: string;
  statusCode?: number;
  success: boolean;
  duplicate?: boolean;
  needsMapping?: boolean;
  error?: string;
  responseSnippet?: string;
  timestamp: string;
}

export interface OrderSyncQueueRecord {
  key: string; // `${event}:${externalOrderId}` — stable across retries
  event: 'order.created' | 'order.status_updated';
  eventId: string; // `apna-store:${event}:${externalOrderId}` — stable across retries
  externalOrderId: string; // Always equals order.id — NEVER changes on retry
  orderNumber: string;
  sourcePath: 'api_orders' | 'billing_invoice' | 'supabase_browser' | 'status_update' | 'manual';
  deliveryStatus: 'synced' | 'pending_retry' | 'failed';
  mappingStatus: 'mapped' | 'needs_mapping';
  needsMapping: boolean;
  unmappedRetailer: boolean;
  unmappedProducts: Array<{ productId: string; sku: string; productName: string }>;
  attempts: number;
  maxAttempts: number;
  lastAttemptAt?: string;
  nextRetryAt?: string;
  lastStatusCode?: number;
  lastError?: string;
  duplicateDetected?: boolean;
  responseSnippet?: string;
  orderSnapshot: Order; // Stored safely so retries work even after restarts without touching db.json
  createdAt: string;
  updatedAt: string;
}

interface ProcessedSyncEventRecord {
  eventId: string;
  event: string;
  syncVersion?: number | string | null;
  processedAt: string;
}

interface IntegrationStoreData {
  retailerMappings: RetailerMappingRecord[];
  productMappings: ProductMappingRecord[];
  processedCallbacks: ProcessedCallbackRecord[];
  webhookLogs: WebhookLogRecord[];
  syncQueue: OrderSyncQueueRecord[];
  processedSyncEvents: ProcessedSyncEventRecord[];
  lastCatalogSyncVersion: number | string | null;
  lastCatalogSyncedAt: string | null;
  syncedCategories: string[];
  syncedProducts: Product[];
  orderSyncVersions: Record<string, number | string>;
}

export interface ApnaBillBookRouterOptions {
  supabaseServer: SupabaseClient | null;
  supabaseAdminServer: SupabaseClient | null;
  fetchProductsFromSupabase: (client: SupabaseClient) => Promise<Product[] | null>;
}

const VALID_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'draft',
  'booked',
  'confirmed',
  'packed',
  'dispatched',
  'delivered',
  'cancelled'
]);

const ALLOWED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/webp',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/avif'
]);

const IMAGE_TOKEN_TTL_SECONDS = 86400; // 24 hours
const MAX_PROCESSED_CALLBACKS = 500;
const MAX_WEBHOOK_LOGS = 200;
const MAX_SYNC_QUEUE = 500;
const MAX_RETRY_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [60_000, 300_000, 900_000, 3_600_000, 21_600_000]; // 1m, 5m, 15m, 1h, 6h

const INTEGRATION_DATA_DIR = process.env.APNA_DATA_DIR
  ? path.resolve(process.env.APNA_DATA_DIR)
  : path.join(process.cwd(), 'data');
const INTEGRATION_STORE_FILE = path.join(INTEGRATION_DATA_DIR, 'integration_apna_billbook.json');

function getConfiguredApiKey(): string {
  return (process.env.APNA_BILLBOOK_API_KEY || '').trim();
}

function getConfiguredWebhookSecret(): string {
  return (process.env.APNA_BILLBOOK_WEBHOOK_SECRET || '').trim();
}

const DEFAULT_APNA_BILLBOOK_BASE_URL = 'https://apna-bill-book.ai.studio';
const DEFAULT_APNA_BILLBOOK_WEBHOOK_URL = `${DEFAULT_APNA_BILLBOOK_BASE_URL}/api/webhooks/apna-store/orders`;
const CATALOG_CACHE_TTL_MS = 30_000;

function getConfiguredWebhookUrl(): string {
  return (process.env.APNA_BILLBOOK_WEBHOOK_URL || '').trim() || DEFAULT_APNA_BILLBOOK_WEBHOOK_URL;
}

export function getApnaBillBookBaseUrl(): string {
  const explicit = (process.env.APNA_BILLBOOK_BASE_URL || '').trim();
  if (explicit && /^https:\/\//i.test(explicit)) {
    return explicit.replace(/\/+$/, '');
  }
  const webhookUrl = getConfiguredWebhookUrl();
  try {
    const parsed = new URL(webhookUrl);
    if (parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {}
  return DEFAULT_APNA_BILLBOOK_BASE_URL;
}

export function getConfiguredBusinessId(): string {
  const raw = (process.env.APNA_BUSINESS_ID || process.env.APNA_BILLBOOK_BUSINESS_ID || '').trim();
  return raw || '1';
}

function getImageSigningSecret(): string {
  return (
    (process.env.APNA_BILLBOOK_IMAGE_SIGNING_SECRET || '').trim() ||
    getConfiguredWebhookSecret() ||
    getConfiguredApiKey()
  );
}

export function getPublicBaseUrl(req?: Request): string {
  const configured = (process.env.APNA_STORE_PUBLIC_URL || '').trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  if (req) {
    const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const fwdHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (fwdHost && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(fwdHost)) {
      const proto = fwdProto === 'http' || fwdProto === 'https' ? fwdProto : 'https';
      return `${proto}://${fwdHost}`;
    }
  }
  const appUrl = (process.env.APP_URL || '').trim();
  if (appUrl && /^https?:\/\//i.test(appUrl)) {
    return appUrl.replace(/\/+$/, '');
  }
  return 'https://aryanagency.in';
}

function loadStore(): IntegrationStoreData {
  try {
    if (fs.existsSync(INTEGRATION_STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(INTEGRATION_STORE_FILE, 'utf-8'));
      return {
        retailerMappings: Array.isArray(parsed.retailerMappings) ? parsed.retailerMappings : [],
        productMappings: Array.isArray(parsed.productMappings) ? parsed.productMappings : [],
        processedCallbacks: Array.isArray(parsed.processedCallbacks) ? parsed.processedCallbacks : [],
        webhookLogs: Array.isArray(parsed.webhookLogs) ? parsed.webhookLogs : [],
        syncQueue: Array.isArray(parsed.syncQueue) ? parsed.syncQueue : [],
        processedSyncEvents: Array.isArray(parsed.processedSyncEvents) ? parsed.processedSyncEvents : [],
        lastCatalogSyncVersion: parsed.lastCatalogSyncVersion ?? null,
        lastCatalogSyncedAt: typeof parsed.lastCatalogSyncedAt === 'string' ? parsed.lastCatalogSyncedAt : null,
        syncedCategories: Array.isArray(parsed.syncedCategories) ? parsed.syncedCategories : [],
        syncedProducts: Array.isArray(parsed.syncedProducts) ? parsed.syncedProducts : [],
        orderSyncVersions: parsed.orderSyncVersions && typeof parsed.orderSyncVersions === 'object' && !Array.isArray(parsed.orderSyncVersions)
          ? parsed.orderSyncVersions
          : {}
      };
    }
  } catch (err) {
    console.error('[ApnaBillBook] Failed to load integration store:', (err as Error)?.message || err);
  }
  return {
    retailerMappings: [],
    productMappings: [],
    processedCallbacks: [],
    webhookLogs: [],
    syncQueue: [],
    processedSyncEvents: [],
    lastCatalogSyncVersion: null,
    lastCatalogSyncedAt: null,
    syncedCategories: [],
    syncedProducts: [],
    orderSyncVersions: {}
  };
}

let store: IntegrationStoreData = loadStore();

function persistStore(): void {
  try {
    fs.mkdirSync(INTEGRATION_DATA_DIR, { recursive: true });
    const tmpFile = `${INTEGRATION_STORE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf-8');
    fs.renameSync(tmpFile, INTEGRATION_STORE_FILE);
  } catch (err) {
    console.error('[ApnaBillBook] Failed to persist integration store:', (err as Error)?.message || err);
  }
}

function recordWebhookLog(entry: Omit<WebhookLogRecord, 'id' | 'timestamp'>): void {
  store.webhookLogs.unshift({
    id: `wlog_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    timestamp: new Date().toISOString(),
    ...entry
  });
  if (store.webhookLogs.length > MAX_WEBHOOK_LOGS) {
    store.webhookLogs = store.webhookLogs.slice(0, MAX_WEBHOOK_LOGS);
  }
  persistStore();
}

function timingSafeStringEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Mandatory Apna Bill Book Receiver Signature Specification:
 * - Header name: X-Apna-Store-Signature
 * - Format: sha256=<hex_digest>
 * - HMAC-SHA256 computed ONLY from exact raw JSON request body
 * - HMAC key: APNA_BILLBOOK_WEBHOOK_SECRET
 */
export function computeWebhookSignature(rawBody: string, secret: string): string {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(rawBody, 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}

function computeImageTokenSignature(productId: string, exp: number, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`img:${productId}:${exp}`, 'utf8')
    .digest('hex');
}

function buildSignedImageUrl(productId: string, baseUrl: string): string {
  const secret = getImageSigningSecret();
  const safeId = encodeURIComponent(productId);
  if (!secret) {
    return `${baseUrl}/api/integrations/apna-bill-book/products/${safeId}/image`;
  }
  const exp = Math.floor(Date.now() / 1000) + IMAGE_TOKEN_TTL_SECONDS;
  const sig = computeImageTokenSignature(productId, exp, secret);
  return `${baseUrl}/api/integrations/apna-bill-book/products/${safeId}/image?exp=${exp}&sig=${sig}`;
}

function extractApiKeyFromRequest(req: Request): string {
  const headerKey = String(req.headers['x-api-key'] || '').trim();
  if (headerKey) return headerKey;
  const authHeader = String(req.headers.authorization || '').trim();
  if (/^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  return '';
}

function requireIntegrationApiKey(req: Request, res: Response, next: NextFunction) {
  const expectedKey = getConfiguredApiKey();
  if (!expectedKey) {
    return res.status(503).json({
      error: 'Apna Bill Book API integration is not configured yet.',
      code: 'INTEGRATION_NOT_CONFIGURED',
      requiredEnv: ['APNA_BILLBOOK_API_KEY']
    });
  }
  const providedKey = extractApiKeyFromRequest(req);
  if (!providedKey || !timingSafeStringEqual(providedKey, expectedKey)) {
    return res.status(401).json({
      error: 'Invalid or missing API key. Provide X-API-Key or Authorization: Bearer <key>.',
      code: 'UNAUTHORIZED'
    });
  }
  next();
}

function verifyImageAccess(req: Request): boolean {
  const expectedKey = getConfiguredApiKey();
  const providedKey = extractApiKeyFromRequest(req);
  if (expectedKey && providedKey && timingSafeStringEqual(providedKey, expectedKey)) {
    return true;
  }

  const secret = getImageSigningSecret();
  const expRaw = String(req.query.exp || '');
  const sigRaw = String(req.query.sig || '');
  const productId = String(req.params.id || '');
  if (!secret || !expRaw || !sigRaw || !productId) return false;

  const exp = Number(expRaw);
  if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000)) return false;

  const expectedSig = computeImageTokenSignature(productId, exp, secret);
  return timingSafeStringEqual(sigRaw, expectedSig);
}

function verifyInboundWebhookSignature(req: RawBodyRequest):
  | { ok: true }
  | { ok: false; status: number; code: string; error: string } {
  const secret = getConfiguredWebhookSecret();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      code: 'WEBHOOK_SECRET_NOT_CONFIGURED',
      error: 'APNA_BILLBOOK_WEBHOOK_SECRET is not configured on the server.'
    };
  }

  const signature = String(req.headers['x-apna-store-signature'] || '').trim();
  if (!signature) {
    return {
      ok: false,
      status: 401,
      code: 'MISSING_SIGNATURE_HEADER',
      error: 'Missing X-Apna-Store-Signature header.'
    };
  }

  const incomingBusinessId = String(req.headers['x-business-id'] || '').trim();
  const expectedBusinessId = getConfiguredBusinessId();
  if (incomingBusinessId && incomingBusinessId !== expectedBusinessId) {
    return {
      ok: false,
      status: 403,
      code: 'BUSINESS_ID_MISMATCH',
      error: `X-Business-Id "${incomingBusinessId}" does not match configured Business ID.`
    };
  }

  const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body || {});
  const expectedSig = computeWebhookSignature(rawBody, secret);
  if (!timingSafeStringEqual(signature, expectedSig)) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_SIGNATURE',
      error: 'X-Apna-Store-Signature HMAC-SHA256 verification failed.'
    };
  }

  return { ok: true };
}

function isSafeImageUrl(rawUrl: string): boolean {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return false;
  if (/^data:image\/(webp|jpeg|jpg|png|gif|avif);base64,/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (net.isIP(host) && isPrivateOrReservedIp(host)) return false;
    return true;
  } catch {
    return false;
  }
}

function verifySignatureDigest(providedSigRaw: string, expectedHex: string): boolean {
  const cleaned = providedSigRaw.trim().toLowerCase();
  const normalizedHex = expectedHex.toLowerCase();
  const expectedWithPrefix = `sha256=${normalizedHex}`;
  return (
    timingSafeStringEqual(cleaned, expectedWithPrefix) ||
    timingSafeStringEqual(cleaned, normalizedHex)
  );
}

/**
 * Verifies inbound Apna Bill Book sync webhook requests:
 * - Supports X-Apna-Store-Signature: HMAC-SHA256 hex of raw JSON body (with or without sha256= prefix)
 * - OR X-Apna-Signature: HMAC-SHA256 hex of `${X-Apna-Timestamp}.${rawBody}` (with or without sha256= prefix)
 * - Optional Authorization: Bearer <APNA_BILLBOOK_API_KEY> (validated strictly whenever provided)
 * - Optional X-Business-Id check against configured APNA_BUSINESS_ID
 */
function verifyInboundSyncSignature(req: RawBodyRequest):
  | { ok: true; scheme: 'raw_body' | 'timestamped' }
  | { ok: false; status: number; code: string; error: string } {
  const secret = getConfiguredWebhookSecret();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      code: 'WEBHOOK_SECRET_NOT_CONFIGURED',
      error: 'APNA_BILLBOOK_WEBHOOK_SECRET is not configured on the server.'
    };
  }

  // Optional Bearer token check: if supplied, it must match APNA_BILLBOOK_API_KEY
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader) {
    const expectedKey = getConfiguredApiKey();
    if (!expectedKey) {
      return {
        ok: false,
        status: 503,
        code: 'API_KEY_NOT_CONFIGURED',
        error: 'APNA_BILLBOOK_API_KEY is not configured on the server.'
      };
    }
    const providedKey = /^Bearer\s+/i.test(authHeader)
      ? authHeader.replace(/^Bearer\s+/i, '').trim()
      : '';
    if (!providedKey || !timingSafeStringEqual(providedKey, expectedKey)) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_BEARER_TOKEN',
        error: 'Authorization Bearer token is invalid.'
      };
    }
  }

  const incomingBusinessId = String(req.headers['x-business-id'] || '').trim();
  const expectedBusinessId = getConfiguredBusinessId();
  if (incomingBusinessId && incomingBusinessId !== expectedBusinessId) {
    return {
      ok: false,
      status: 403,
      code: 'BUSINESS_ID_MISMATCH',
      error: `X-Business-Id "${incomingBusinessId}" does not match configured Business ID.`
    };
  }

  const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body || {});
  const storeSig = String(req.headers['x-apna-store-signature'] || '').trim();
  const tsSig = String(req.headers['x-apna-signature'] || '').trim();
  const tsHeader = String(req.headers['x-apna-timestamp'] || '').trim();

  if (storeSig) {
    const expectedHex = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    if (verifySignatureDigest(storeSig, expectedHex)) {
      return { ok: true, scheme: 'raw_body' };
    }
    return {
      ok: false,
      status: 401,
      code: 'INVALID_SIGNATURE',
      error: 'X-Apna-Store-Signature HMAC-SHA256 verification failed.'
    };
  }

  if (tsSig) {
    if (!tsHeader) {
      return {
        ok: false,
        status: 401,
        code: 'MISSING_TIMESTAMP_HEADER',
        error: 'X-Apna-Timestamp header is required when using X-Apna-Signature.'
      };
    }
    // Replay guard when numeric epoch timestamp is supplied (supports seconds or ms)
    const numericTs = Number(tsHeader);
    if (Number.isFinite(numericTs) && numericTs > 0) {
      const tsMs = numericTs > 1e12 ? numericTs : numericTs * 1000;
      if (Math.abs(Date.now() - tsMs) > 15 * 60 * 1000) {
        return {
          ok: false,
          status: 401,
          code: 'TIMESTAMP_OUT_OF_WINDOW',
          error: 'X-Apna-Timestamp is outside the allowed 15-minute window.'
        };
      }
    }
    const expectedHex = crypto
      .createHmac('sha256', secret)
      .update(`${tsHeader}.${rawBody}`, 'utf8')
      .digest('hex');
    if (verifySignatureDigest(tsSig, expectedHex)) {
      return { ok: true, scheme: 'timestamped' };
    }
    return {
      ok: false,
      status: 401,
      code: 'INVALID_SIGNATURE',
      error: 'X-Apna-Signature HMAC-SHA256 verification failed.'
    };
  }

  return {
    ok: false,
    status: 401,
    code: 'MISSING_SIGNATURE_HEADER',
    error: 'Missing X-Apna-Store-Signature or X-Apna-Signature header.'
  };
}

/**
 * Returns:
 *  -1 if incoming < stored (stale)
 *   0 if equal
 *   1 if incoming > stored (newer)
 */
function compareSyncVersions(
  incoming: number | string | null | undefined,
  stored: number | string | null | undefined
): -1 | 0 | 1 {
  if (incoming === undefined || incoming === null || incoming === '') return 1;
  if (stored === undefined || stored === null || stored === '') return 1;

  const incNum = Number(incoming);
  const stNum = Number(stored);
  if (Number.isFinite(incNum) && Number.isFinite(stNum)) {
    if (incNum < stNum) return -1;
    if (incNum > stNum) return 1;
    return 0;
  }

  const incDate = Date.parse(String(incoming));
  const stDate = Date.parse(String(stored));
  if (Number.isFinite(incDate) && Number.isFinite(stDate)) {
    if (incDate < stDate) return -1;
    if (incDate > stDate) return 1;
    return 0;
  }

  const incStr = String(incoming);
  const stStr = String(stored);
  if (incStr < stStr) return -1;
  if (incStr > stStr) return 1;
  return 0;
}

function recordProcessedSyncEvent(eventId: string, event: string, syncVersion?: number | string | null): void {
  if (!eventId) return;
  store.processedSyncEvents.unshift({
    eventId,
    event,
    syncVersion: syncVersion ?? null,
    processedAt: new Date().toISOString()
  });
  if (store.processedSyncEvents.length > MAX_PROCESSED_CALLBACKS) {
    store.processedSyncEvents = store.processedSyncEvents.slice(0, MAX_PROCESSED_CALLBACKS);
  }
}

export function getSyncedBillBookCatalog(): {
  products: Product[];
  categories: string[];
  syncVersion: number | string | null;
  syncedAt: string | null;
} {
  return {
    products: Array.isArray(store.syncedProducts) ? store.syncedProducts : [],
    categories: Array.isArray(store.syncedCategories) ? store.syncedCategories : [],
    syncVersion: store.lastCatalogSyncVersion ?? null,
    syncedAt: store.lastCatalogSyncedAt ?? null
  };
}

function isPrivateOrReservedIp(ip: string): boolean {
  if (!net.isIP(ip)) return true;
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
    return true;
  }
  const v4 = lower.startsWith('::ffff:') ? lower.slice(7) : lower;
  const parts = v4.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
    return net.isIPv6(ip) ? false : true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

async function validateOutboundWebhookUrl(rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  if (!rawUrl) {
    return { ok: false, error: 'APNA_BILLBOOK_WEBHOOK_URL is not configured.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'APNA_BILLBOOK_WEBHOOK_URL is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'APNA_BILLBOOK_WEBHOOK_URL must use HTTPS.' };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { ok: false, error: 'Outbound webhook host is not allowed.' };
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      return { ok: false, error: 'Outbound webhook cannot target a private or loopback IP.' };
    }
    return { ok: true, url: parsed };
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length || records.some(r => isPrivateOrReservedIp(r.address))) {
      return { ok: false, error: 'Outbound webhook hostname resolved to a disallowed IP range.' };
    }
  } catch {
    return { ok: false, error: 'Could not resolve outbound webhook hostname.' };
  }
  return { ok: true, url: parsed };
}

function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local')) return false;
    if (net.isIP(host) && isPrivateOrReservedIp(host)) return false;
    return true;
  } catch {
    return false;
  }
}

function computeAuthoritativeStock(p: Product) {
  const cases = Math.max(0, Number(p.currentStockCases) || 0);
  const loose = Math.max(0, Number(p.currentStockLoosePcs) || 0);
  const ppc = Math.max(1, Number(p.piecesPerCase) || 1);
  const totalPieces = cases * ppc + loose;
  const reorder = Math.max(0, Number(p.reorderLevelCases) || 0);
  const isOutOfStock = totalPieces <= 0;
  const isLowStock = !isOutOfStock && cases <= reorder;
  return { cases, loose, ppc, totalPieces, reorder, isOutOfStock, isLowStock };
}

function getMappingForRetailer(retailerId: string): RetailerMappingRecord | undefined {
  return store.retailerMappings.find(m => m.retailerId === retailerId);
}

function getMappingForProduct(productId: string, sku?: string): ProductMappingRecord | undefined {
  return store.productMappings.find(
    m => m.productId === productId || (sku && m.sku && m.sku.toLowerCase() === sku.toLowerCase())
  );
}

function serializeProductForAdapter(p: Product, baseUrl: string, includeBase64: boolean) {
  const stock = computeAuthoritativeStock(p);
  const rawImg = String(p.imageUrl || '').trim();
  const isDataUrl = rawImg.startsWith('data:image/');
  const isExternalHttps = !isDataUrl && isSafeExternalHttpsUrl(rawImg);
  const imageEndpointUrl = rawImg ? buildSignedImageUrl(p.id, baseUrl) : null;
  const mapping = getMappingForProduct(p.id, p.sku);

  return {
    id: p.id,
    externalProductId: mapping?.externalProductId || null,
    sku: p.sku || '',
    barcode: p.barcode || null,
    name: p.name,
    brand: p.brand || '',
    category: p.category || '',
    subCategory: p.subCategory || null,
    manufacturer: p.manufacturer || null,
    hsnCode: p.hsnCode || '',
    gstRate: Number(p.gstRate) || 0,
    piecesPerCase: stock.ppc,
    packSize: p.packSize || null,
    unit: p.unit || 'pc',
    mrpPiece: Number(p.mrpPiece) || 0,
    wholesalePricePiece: Number(p.wholesalePricePiece) || 0,
    casePrice: Number(p.casePrice) || 0,
    currentStockCases: stock.cases,
    currentStockLoosePcs: stock.loose,
    totalStockPieces: stock.totalPieces,
    reorderLevelCases: stock.reorder,
    isOutOfStock: stock.isOutOfStock,
    isLowStock: stock.isLowStock,
    activeScheme: p.activeScheme || null,
    packingOptions: Array.isArray(p.packingOptions) ? p.packingOptions : [],
    imageUrl: isExternalHttps ? rawImg : imageEndpointUrl,
    imageProxyUrl: imageEndpointUrl,
    imageType: isDataUrl ? 'embedded' : isExternalHttps ? 'external_https' : 'none',
    ...(includeBase64 ? { imageBase64: isDataUrl ? rawImg : null } : {})
  };
}

function isSyntheticRetailer(r: Retailer): boolean {
  const name = (r.storeName || '').toLowerCase();
  const phone = normalizeIndianPhoneDigits(r.phone || '');
  return (
    phone === '9800000000' ||
    phone === '9999999999' ||
    name.includes('dummy') ||
    name.includes('sample') ||
    r.id === 'ret_1' ||
    r.id === 'ret_usr_usr_admin'
  );
}

function serializeRetailerForAdapter(r: Retailer) {
  const mapping = getMappingForRetailer(r.id);
  return {
    id: r.id,
    storeName: r.storeName,
    ownerName: r.ownerName,
    phone: r.phone,
    normalizedPhone: normalizeIndianPhoneDigits(r.phone || ''),
    email: r.email || null,
    address: r.address || '',
    area: r.area || '',
    beatName: r.beatName || '',
    gstin: r.gstin || null,
    panNumber: r.panNumber || null,
    status: r.status,
    verificationStatus: r.verificationStatus || 'pending',
    creditEnabled: Boolean(r.creditEnabled),
    creditLimit: Number(r.creditLimit) || 0,
    currentOutstanding: Number(r.currentOutstanding) || 0,
    creditDaysAllowed: Number(r.creditDaysAllowed) || 0,
    externalCustomerId: mapping?.externalCustomerId || null,
    externalLedgerCode: mapping?.externalLedgerCode || null,
    mappedAt: mapping?.mappedAt || null
  };
}

export function buildOrderAdapterPayload(
  order: Order,
  event: 'order.created' | 'order.status_updated' = 'order.created',
  extra?: Record<string, unknown>
) {
  const externalOrderId = String(order.id).trim();
  const eventId = `apna-store:${event}:${externalOrderId}`;
  const businessIdNum = Number(getConfiguredBusinessId());
  const businessId = Number.isFinite(businessIdNum) ? businessIdNum : getConfiguredBusinessId();

  const retailerMapping = getMappingForRetailer(order.retailerId);
  const unmappedRetailer = !retailerMapping;
  const unmappedProducts: Array<{ productId: string; sku: string; productName: string }> = [];

  const allProducts = db.getProducts();

  const items = (order.items || []).map(item => {
    const catalogProd = allProducts.find(p => p.id === item.productId);
    const ppc = Math.max(1, Number(catalogProd?.piecesPerCase || 1));
    const cases = Math.max(0, Number(item.cases) || 0);
    const loosePcs = Math.max(0, Number(item.loosePcs) || 0);
    const explicitTotalPieces = Number(item.totalPieces) || 0;
    const quantity = explicitTotalPieces > 0
      ? explicitTotalPieces
      : cases * ppc + loosePcs > 0
        ? cases * ppc + loosePcs
        : 0;

    const grossAmount = Number(item.grossAmount) || 0;
    const unitPrice = Number(item.unitPrice ?? item.unitPricePiece ?? catalogProd?.wholesalePricePiece) ||
      (quantity > 0 ? +(grossAmount / quantity).toFixed(2) : 0);
    const casePrice = Number(catalogProd?.casePrice) || +(unitPrice * ppc).toFixed(2);
    const cgstAmount = Number(item.cgstAmount) || 0;
    const sgstAmount = Number(item.sgstAmount) || 0;
    const igstAmount = Number(item.igstAmount) || 0;
    const taxAmount = +(cgstAmount + sgstAmount + igstAmount).toFixed(2);

    const productMapping = getMappingForProduct(item.productId, item.sku);
    const itemNeedsMapping = !productMapping;
    if (itemNeedsMapping) {
      unmappedProducts.push({
        productId: item.productId,
        sku: item.sku || catalogProd?.sku || '',
        productName: item.productName || catalogProd?.name || 'Product'
      });
    }

    return {
      productId: item.productId,
      externalProductId: productMapping?.externalProductId || null,
      sku: item.sku || catalogProd?.sku || '',
      productName: item.productName || catalogProd?.name || 'Product',
      brand: item.brand || catalogProd?.brand || '',
      category: item.category || catalogProd?.category || '',
      hsnCode: item.hsnCode || catalogProd?.hsnCode || '',
      gstRate: Number(item.gstRate ?? catalogProd?.gstRate) || 0,
      quantity,
      quantityCases: cases,
      quantityLoosePcs: loosePcs,
      piecesPerCase: ppc,
      totalPieces: quantity,
      freePcsAwarded: Number(item.freePcsAwarded) || 0,
      unit: catalogProd?.unit || 'pc',
      rate: unitPrice,
      unitPrice,
      casePrice,
      grossAmount: +(grossAmount || quantity * unitPrice).toFixed(2),
      discountAmount: Number(item.discountAmount) || 0,
      taxableAmount: Number(item.taxableAmount) || 0,
      cgstAmount,
      sgstAmount,
      igstAmount,
      taxAmount,
      totalAmount: Number(item.totalAmount ?? item.netTotal) || 0,
      batchNumber: item.batchNumber || null,
      schemeApplied: item.schemeApplied || null,
      needsMapping: itemNeedsMapping
    };
  });

  const needsMapping = unmappedRetailer || unmappedProducts.length > 0;
  const mappingStatus: 'mapped' | 'needs_mapping' = needsMapping ? 'needs_mapping' : 'mapped';

  return {
    payload: {
      event,
      eventId,
      externalOrderId,
      orderId: externalOrderId,
      orderNumber: order.orderNumber,
      invoiceNumber: order.invoiceNumber || null,
      businessId,
      source: 'apna_store',
      // Force safe Pending Approval / DRAFT state before Admin approval & invoice finalization
      status: 'DRAFT',
      approvalStatus: 'pending_approval',
      sourceOrderStatus: order.status,
      stockAction: 'none',
      ledgerAction: 'none',
      applyStockEffect: false,
      applyLedgerEffect: false,
      // Explicit Needs Mapping signals (never silently drop unmapped retailer/products)
      needsMapping,
      mappingStatus,
      unmappedRetailer,
      unmappedProducts,
      retailerId: order.retailerId,
      externalCustomerId: retailerMapping?.externalCustomerId || null,
      externalLedgerCode: retailerMapping?.externalLedgerCode || null,
      retailer: {
        id: order.retailerId,
        externalCustomerId: retailerMapping?.externalCustomerId || null,
        externalLedgerCode: retailerMapping?.externalLedgerCode || null,
        storeName: order.retailerName,
        phone: order.retailerPhone,
        normalizedPhone: normalizeIndianPhoneDigits(order.retailerPhone || ''),
        address: order.retailerAddress,
        gstin: order.retailerGstin || null,
        beatName: order.beatName,
        needsMapping: unmappedRetailer
      },
      retailerName: order.retailerName,
      retailerPhone: order.retailerPhone,
      retailerNormalizedPhone: normalizeIndianPhoneDigits(order.retailerPhone || ''),
      retailerAddress: order.retailerAddress,
      retailerGstin: order.retailerGstin || null,
      beatName: order.beatName,
      salesmanId: order.salesmanId || null,
      salesmanName: order.salesmanName || null,
      orderDate: order.orderDate,
      expectedDeliveryDate: order.expectedDeliveryDate || null,
      deliveredAt: order.deliveredAt || null,
      paymentStatus: order.paymentStatus,
      paymentMode: order.paymentMode || null,
      subtotal: Number(order.subtotal) || 0,
      totalDiscount: Number(order.totalDiscount) || 0,
      couponCode: order.couponCode || null,
      couponDiscount: Number(order.couponDiscount) || 0,
      upiDiscountAmount: Number(order.upiDiscountAmount) || 0,
      totalTaxable: Number(order.totalTaxable) || 0,
      totalCgst: Number(order.totalCgst) || 0,
      totalSgst: Number(order.totalSgst) || 0,
      totalTax: Number(order.totalTax) || 0,
      deliveryCharge: Number(order.deliveryCharge) || 0,
      roundOff: Number(order.roundOff) || 0,
      grandTotal: Number(order.grandTotal) || 0,
      finalPayableAmount: Number(order.finalPayableAmount ?? order.grandTotal) || 0,
      amountPaid: Number(order.amountPaid) || 0,
      outstandingAmount: Number(order.outstandingAmount) || 0,
      notes: order.notes || null,
      items,
      ...(extra ? { meta: extra } : {})
    },
    meta: {
      externalOrderId,
      eventId,
      needsMapping,
      mappingStatus,
      unmappedRetailer,
      unmappedProducts
    }
  };
}

function serializeOrderForAdapter(order: Order) {
  return buildOrderAdapterPayload(order, 'order.created').payload;
}

function formatOrderDateYYYYMMDD(raw?: string): string {
  if (raw) {
    const trimmed = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      return trimmed.slice(0, 10);
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    }
  }
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function normalizeUnitCode(raw?: string): string {
  const cleaned = String(raw || '').trim().toUpperCase();
  if (!cleaned || cleaned === 'PC' || cleaned === 'PIECE' || cleaned === 'PIECES' || cleaned === 'PCS') {
    return 'PCS';
  }
  return cleaned;
}

function extractTenDigitMobile(raw?: string): string {
  const normalized = normalizeIndianPhoneDigits(raw || '');
  if (normalized && normalized.length >= 10) {
    return normalized.slice(-10);
  }
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

interface BillBookCatalogCache {
  fetchedAt: number;
  businessId: string;
  products: Product[];
}

let catalogCache: BillBookCatalogCache | null = null;

function mapBillBookCategory(rawCategory?: string): Product['category'] {
  const val = String(rawCategory || '').trim().toLowerCase();
  if (val.includes('biscuit') || val.includes('bakery') || val.includes('cookie')) return 'Biscuits & Bakery';
  if (val.includes('snack') || val.includes('namkeen') || val.includes('chips')) return 'Snacks & Namkeen';
  if (val.includes('beverag') || val.includes('drink') || val.includes('juice') || val.includes('tea') || val.includes('coffee')) return 'Beverages';
  if (val.includes('personal') || val.includes('soap') || val.includes('shampoo') || val.includes('tooth') || val.includes('skin')) return 'Personal Care';
  if (val.includes('home care') || val.includes('homecare')) return 'Home Care';
  if (val.includes('house') || val.includes('hygien') || val.includes('clean') || val.includes('deterg')) return 'Household & Hygiene';
  if (val.includes('dairy') || val.includes('milk') || val.includes('cheese') || val.includes('butter')) return 'Dairy & Refrigerated';
  if (val.includes('choc') || val.includes('confect') || val.includes('candy') || val.includes('sweet')) return 'Confectionery & Chocolates';
  if (val.includes('baby') || val.includes('diaper')) return 'Baby Care';
  if (val.includes('spice') || val.includes('staple') || val.includes('food') || val.includes('grain') || val.includes('oil') || val.includes('masala')) return 'Spices & Staples';
  return (String(rawCategory || '').trim() || 'Spices & Staples') as Product['category'];
}

function normalizeBillBookProduct(
  raw: any,
  localProducts: Product[],
  stockSharingEnabled?: boolean
): Product | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawBbId = raw.billBookProductId ?? raw.bill_book_product_id ?? raw.productId ?? raw.product_id ?? raw.id;
  if (rawBbId === undefined || rawBbId === null || String(rawBbId).trim() === '') return null;
  const bbIdStr = String(rawBbId).trim();
  const sku = String(raw.sku ?? raw.itemCode ?? raw.item_code ?? raw.code ?? '').trim();
  const name = String(raw.name ?? raw.productName ?? raw.product_name ?? raw.itemName ?? raw.title ?? 'Product').trim();
  const nameKey = name.toLowerCase();

  const existing = localProducts.find(p =>
    (p.billBookProductId !== undefined && String(p.billBookProductId) === bbIdStr) ||
    (p.externalId !== undefined && String(p.externalId) === bbIdStr) ||
    p.id === bbIdStr ||
    p.id === `bb_${bbIdStr}`
  ) || (sku ? localProducts.find(p => p.sku && p.sku.trim().toLowerCase() === sku.toLowerCase()) : undefined)
    || localProducts.find(p => p.name && p.name.trim().toLowerCase() === nameKey);

  const hasPhysical = raw.physicalStock !== undefined && raw.physicalStock !== null && Number.isFinite(Number(raw.physicalStock));
  const hasReserved = raw.reservedStock !== undefined && raw.reservedStock !== null && Number.isFinite(Number(raw.reservedStock));
  const physicalStock = hasPhysical ? Math.max(0, Number(raw.physicalStock)) : existing?.physicalStock;
  const reservedStock = hasReserved ? Math.max(0, Number(raw.reservedStock)) : existing?.reservedStock;

  const rawAvailStock = raw.availableStock ?? raw.available_stock ?? raw.currentStock ?? raw.current_stock ?? raw.stockQty ?? raw.stock_qty ?? raw.stock ?? raw.quantity ?? raw.qty;
  const hasNumericStock = rawAvailStock !== undefined && rawAvailStock !== null && rawAvailStock !== '' && Number.isFinite(Number(rawAvailStock));
  const availableStock = hasNumericStock
    ? Math.max(0, Number(rawAvailStock))
    : hasPhysical
      ? Math.max(0, Number(physicalStock) - Number(reservedStock || 0))
      : undefined;

  const isActive = typeof raw.isActive === 'boolean' ? raw.isActive : (existing?.isActive ?? true);
  const rawAvailability = typeof raw.availability === 'string' ? raw.availability.trim().toLowerCase() : undefined;
  const explicitInStock = typeof raw.inStock === 'boolean' ? raw.inStock : undefined;
  const inStock = !isActive
    ? false
    : rawAvailability === 'out_of_stock' || rawAvailability === 'unavailable'
      ? false
      : availableStock !== undefined
        ? availableStock > 0
        : explicitInStock !== undefined
          ? explicitInStock
          : true;

  const availability = !isActive
    ? 'unavailable'
    : rawAvailability || (inStock ? 'in_stock' : 'out_of_stock');

  const ppc = Math.max(1, Number(raw.unitConversion ?? raw.piecesPerCase ?? raw.pieces_per_case ?? raw.conversionFactor ?? existing?.piecesPerCase ?? 1) || 1);

  const explicitCases = raw.currentStockCases ?? raw.stockCases ?? raw.stock_cases;
  const explicitLoose = raw.currentStockLoosePcs ?? raw.stockLoosePcs ?? raw.stock_loose_pcs;
  const currentStockCases = explicitCases !== undefined && Number.isFinite(Number(explicitCases))
    ? Math.max(0, Number(explicitCases))
    : availableStock !== undefined
      ? Math.floor(availableStock / ppc)
      : inStock
        ? Math.max(1, Number(existing?.currentStockCases) || 0)
        : 0;
  const currentStockLoosePcs = explicitLoose !== undefined && Number.isFinite(Number(explicitLoose))
    ? Math.max(0, Number(explicitLoose))
    : availableStock !== undefined
      ? availableStock % ppc
      : 0;

  const wholesalePrice = Number(
    raw.wholesalePricePiece ?? raw.wholesalePrice ?? raw.salePrice ?? raw.sale_price ??
    raw.sellingPrice ?? raw.selling_price ?? raw.rate ?? raw.price ?? existing?.wholesalePricePiece ?? 0
  ) || 0;
  const mrpPiece = Number(raw.mrpPiece ?? raw.mrp ?? existing?.mrpPiece ?? wholesalePrice) || wholesalePrice;
  const casePrice = Number(raw.casePrice ?? raw.case_price ?? 0) || +(wholesalePrice * ppc).toFixed(2);
  const gstRate = Number.isFinite(Number(raw.gstRate ?? raw.gst_rate ?? raw.taxRate ?? raw.tax_rate))
    ? Number(raw.gstRate ?? raw.gst_rate ?? raw.taxRate ?? raw.tax_rate)
    : (existing?.gstRate ?? 0);

  const rawSignedImage = String(raw.signedImageUrl ?? '').trim();
  const rawImage = String(raw.imageUrl ?? raw.image_url ?? raw.image ?? raw.thumbnail ?? '').trim();
  const imageUrl = raw.hasImage === false
    ? ''
    : (rawSignedImage && isSafeImageUrl(rawSignedImage))
      ? rawSignedImage
      : (rawImage && isSafeImageUrl(rawImage))
        ? rawImage
        : (existing?.imageUrl || '');

  const minStock = raw.minStock !== undefined && raw.minStock !== null && Number.isFinite(Number(raw.minStock))
    ? Math.max(0, Number(raw.minStock))
    : existing?.minStock;
  const lowStock = !isActive
    ? false
    : typeof raw.lowStock === 'boolean'
      ? raw.lowStock
      : availableStock !== undefined && minStock !== undefined
        ? availableStock > 0 && availableStock <= minStock
        : undefined;

  return {
    ...(existing ? existing : {}),
    id: existing?.id || `bb_${bbIdStr}`,
    billBookProductId: rawBbId,
    externalId: bbIdStr,
    sku: sku || existing?.sku || `BB-${bbIdStr}`,
    barcode: String(raw.barcode ?? raw.bar_code ?? existing?.barcode ?? '').trim() || undefined,
    name,
    brand: String(raw.brand ?? raw.brandName ?? existing?.brand ?? '').trim() || 'General',
    category: mapBillBookCategory(raw.category ?? raw.categoryName ?? existing?.category),
    hsnCode: String(raw.hsnSac ?? raw.hsnCode ?? raw.hsn_code ?? raw.hsn ?? existing?.hsnCode ?? '').trim(),
    gstRate,
    piecesPerCase: ppc,
    unitConversion: Number.isFinite(Number(raw.unitConversion)) ? Number(raw.unitConversion) : existing?.unitConversion,
    secondaryUnit: raw.secondaryUnit !== undefined ? (String(raw.secondaryUnit || '').trim() || undefined) : existing?.secondaryUnit,
    mrpPiece: +mrpPiece.toFixed(2),
    wholesalePricePiece: +wholesalePrice.toFixed(2),
    casePrice: +casePrice.toFixed(2),
    currentStockCases,
    currentStockLoosePcs,
    availableStock,
    physicalStock,
    reservedStock,
    minStock,
    lowStock,
    availability,
    isActive,
    inStock,
    stockSharingEnabled: typeof stockSharingEnabled === 'boolean' ? stockSharingEnabled : availableStock !== undefined,
    reorderLevelCases: Number(raw.reorderLevelCases ?? raw.reorderLevel ?? (typeof minStock === 'number' ? Math.floor(minStock / ppc) : undefined) ?? existing?.reorderLevelCases ?? 2) || 0,
    imageUrl,
    signedImageUrl: rawSignedImage && isSafeImageUrl(rawSignedImage) ? rawSignedImage : undefined,
    hasImage: typeof raw.hasImage === 'boolean' ? raw.hasImage : Boolean(imageUrl),
    versionMs: Number.isFinite(Number(raw.versionMs)) ? Number(raw.versionMs) : existing?.versionMs,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : existing?.updatedAt,
    batches: existing?.batches || [],
    description: String(raw.description ?? existing?.description ?? '').trim() || undefined,
    unit: normalizeUnitCode(raw.unit ?? raw.uom ?? existing?.unit ?? 'PCS'),
    packSize: String(raw.packSize ?? raw.pack_size ?? existing?.packSize ?? '').trim() || undefined,
    manufacturer: String(raw.manufacturer ?? existing?.manufacturer ?? '').trim() || undefined,
    subCategory: String(raw.subCategory ?? existing?.subCategory ?? '').trim() || undefined,
    packingOptions: existing?.packingOptions,
    activeScheme: existing?.activeScheme,
    catalogSource: 'apna_billbook'
  };
}

export async function fetchBillBookCatalog(options?: { forceRefresh?: boolean }): Promise<{
  ok: boolean;
  businessId: string;
  products: Product[];
  cached?: boolean;
  error?: string;
  statusCode?: number;
}> {
  const apiKey = getConfiguredApiKey();
  const businessId = getConfiguredBusinessId();
  if (!apiKey) {
    return {
      ok: false,
      businessId,
      products: [],
      error: 'APNA_BILLBOOK_API_KEY is not configured.'
    };
  }

  if (
    !options?.forceRefresh &&
    catalogCache &&
    catalogCache.businessId === businessId &&
    Date.now() - catalogCache.fetchedAt < CATALOG_CACHE_TTL_MS
  ) {
    return {
      ok: true,
      businessId,
      products: catalogCache.products,
      cached: true
    };
  }

  const targetUrl = `${getApnaBillBookBaseUrl()}/api/integration/v1/catalog?businessId=${encodeURIComponent(businessId)}`;
  const validated = await validateOutboundWebhookUrl(targetUrl);
  if ('error' in validated) {
    return { ok: false, businessId, products: [], error: validated.error };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(validated.url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'X-Business-Id': businessId
      },
      redirect: 'error',
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (!resp.ok) {
      return {
        ok: false,
        businessId,
        products: [],
        statusCode: resp.status,
        error: `Apna Bill Book catalog responded with HTTP ${resp.status}`
      };
    }

    const json: any = await resp.json();
    const rawList: any[] = Array.isArray(json)
      ? json
      : Array.isArray(json?.items)
        ? json.items
        : Array.isArray(json?.products)
          ? json.products
          : Array.isArray(json?.catalog)
            ? json.catalog
            : Array.isArray(json?.data)
              ? json.data
              : [];

    const stockSharingEnabled = typeof json?.stockSharingEnabled === 'boolean'
      ? json.stockSharingEnabled
      : undefined;
    const localProducts = db.getProducts();
    const normalized = rawList
      .map(item => normalizeBillBookProduct(item, localProducts, stockSharingEnabled))
      .filter((p): p is Product => Boolean(p));

    catalogCache = {
      fetchedAt: Date.now(),
      businessId,
      products: normalized
    };

    return {
      ok: true,
      businessId,
      products: normalized,
      statusCode: resp.status
    };
  } catch (err: any) {
    // Fall back to last pushed Apna Bill Book snapshot if available
    if (store.syncedProducts.length > 0) {
      return {
        ok: true,
        businessId,
        products: store.syncedProducts,
        cached: true
      };
    }
    return {
      ok: false,
      businessId,
      products: [],
      error: err?.name === 'AbortError'
        ? 'Apna Bill Book catalog request timed out after 10s'
        : (err?.message || 'Failed to fetch Apna Bill Book catalog')
    };
  }
}

export async function fetchBillBookOrderStatus(externalOrderId: string): Promise<{
  ok: boolean;
  businessId: string;
  externalOrderId: string;
  status?: string;
  stage?: string;
  data?: any;
  statusCode?: number;
  error?: string;
}> {
  const apiKey = getConfiguredApiKey();
  const businessId = getConfiguredBusinessId();
  const cleanId = String(externalOrderId || '').trim();
  if (!apiKey) {
    return { ok: false, businessId, externalOrderId: cleanId, error: 'APNA_BILLBOOK_API_KEY is not configured.' };
  }
  if (!cleanId) {
    return { ok: false, businessId, externalOrderId: cleanId, error: 'externalOrderId is required.' };
  }

  const targetUrl = `${getApnaBillBookBaseUrl()}/api/integration/v1/orders/${encodeURIComponent(cleanId)}/status?businessId=${encodeURIComponent(businessId)}`;
  const validated = await validateOutboundWebhookUrl(targetUrl);
  if ('error' in validated) {
    return { ok: false, businessId, externalOrderId: cleanId, error: validated.error };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(validated.url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'X-Business-Id': businessId
      },
      redirect: 'error',
      signal: controller.signal
    });
    clearTimeout(timeout);

    let json: any = null;
    try {
      json = await resp.json();
    } catch {
      json = null;
    }

    if (!resp.ok) {
      return {
        ok: false,
        businessId,
        externalOrderId: cleanId,
        statusCode: resp.status,
        error: json?.error || `Apna Bill Book order status API responded with HTTP ${resp.status}`
      };
    }

    return {
      ok: true,
      businessId,
      externalOrderId: cleanId,
      status: json?.status,
      stage: json?.stage,
      data: json,
      statusCode: resp.status
    };
  } catch (err: any) {
    return {
      ok: false,
      businessId,
      externalOrderId: cleanId,
      error: err?.name === 'AbortError'
        ? 'Apna Bill Book order status request timed out after 10s'
        : (err?.message || 'Failed to fetch order status from Apna Bill Book')
    };
  }
}

export function resolveBillBookProductId(
  item: { billBookProductId?: string | number; productId?: string; sku?: string },
  localProducts?: Product[]
): string | number | null {
  if (item.billBookProductId !== undefined && item.billBookProductId !== null && String(item.billBookProductId).trim() !== '') {
    return item.billBookProductId;
  }

  const skuLower = String(item.sku || '').trim().toLowerCase();
  const prodId = String(item.productId || '').trim();

  if (catalogCache?.products?.length) {
    const cachedMatch = catalogCache.products.find(p =>
      (prodId && (p.id === prodId || String(p.billBookProductId) === prodId)) ||
      (skuLower && p.sku && p.sku.toLowerCase() === skuLower)
    );
    if (cachedMatch?.billBookProductId !== undefined && cachedMatch.billBookProductId !== null) {
      return cachedMatch.billBookProductId;
    }
  }

  const list = localProducts || db.getProducts();
  const localMatch = list.find(p =>
    (prodId && p.id === prodId) ||
    (skuLower && p.sku && p.sku.toLowerCase() === skuLower)
  );
  if (localMatch?.billBookProductId !== undefined && localMatch.billBookProductId !== null && String(localMatch.billBookProductId).trim() !== '') {
    return localMatch.billBookProductId;
  }

  const mapped = getMappingForProduct(prodId, item.sku);
  if (mapped?.externalProductId) {
    return mapped.externalProductId;
  }

  if (prodId.startsWith('bb_') && prodId.length > 3) {
    return prodId.slice(3);
  }

  return null;
}

export interface LiveStockCheckItemInput {
  productId?: string;
  billBookProductId?: string | number;
  sku?: string;
  name?: string;
  quantity: number;
}

export interface LiveStockCheckItemResult {
  productId: string;
  billBookProductId: string | number | null;
  sku: string;
  name: string;
  requestedQty: number;
  availableStock: number | null;
  inStock: boolean;
  sufficient: boolean;
}

export interface LiveStockCheckResponse {
  ok: boolean;
  checkedAt: string;
  source: 'apna_billbook' | 'unconfigured' | 'unreachable';
  businessId: string;
  items: LiveStockCheckItemResult[];
  insufficientItems: LiveStockCheckItemResult[];
  error?: string;
  statusCode?: number;
}

export async function fetchBillBookStockRaw(ids: string[]): Promise<{
  ok: boolean;
  businessId: string;
  stockSharingEnabled?: boolean;
  stockById: Map<string, number>;
  inStockById: Map<string, boolean>;
  raw?: any;
  statusCode?: number;
  error?: string;
}> {
  const apiKey = getConfiguredApiKey();
  const businessId = getConfiguredBusinessId();
  const cleanIds = Array.from(new Set(ids.map(x => String(x || '').trim()).filter(Boolean)));
  const stockById = new Map<string, number>();
  const inStockById = new Map<string, boolean>();

  if (!apiKey) {
    return { ok: false, businessId, stockById, inStockById, error: 'APNA_BILLBOOK_API_KEY is not configured.' };
  }
  if (cleanIds.length === 0) {
    return { ok: true, businessId, stockById, inStockById };
  }

  const targetUrl = `${getApnaBillBookBaseUrl()}/api/integration/v1/stock?businessId=${encodeURIComponent(businessId)}&ids=${encodeURIComponent(cleanIds.join(','))}`;
  const validated = await validateOutboundWebhookUrl(targetUrl);
  if ('error' in validated) {
    return { ok: false, businessId, stockById, inStockById, error: validated.error };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(validated.url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'X-Business-Id': businessId
      },
      redirect: 'error',
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (!resp.ok) {
      return {
        ok: false,
        businessId,
        stockById,
        inStockById,
        statusCode: resp.status,
        error: `Apna Bill Book stock API responded with HTTP ${resp.status}`
      };
    }

    const json: any = await resp.json();
    const stockSharingEnabled = typeof json?.stockSharingEnabled === 'boolean'
      ? json.stockSharingEnabled
      : undefined;

    const parseEntry = (entry: any, fallbackKey?: string) => {
      if (entry === null || entry === undefined) return;
      if (typeof entry === 'number' || typeof entry === 'string') {
        if (fallbackKey && Number.isFinite(Number(entry))) {
          const qty = Math.max(0, Number(entry));
          stockById.set(String(fallbackKey), qty);
          inStockById.set(String(fallbackKey), qty > 0);
        }
        return;
      }
      if (typeof entry === 'object') {
        const idVal = entry.billBookProductId ?? entry.bill_book_product_id ?? entry.productId ?? entry.product_id ?? entry.id ?? fallbackKey;
        const qtyVal = entry.availableStock ?? entry.available_stock ?? entry.currentStock ?? entry.current_stock ?? entry.stockQty ?? entry.stock_qty ?? entry.stock ?? entry.quantity ?? entry.qty;
        if (idVal !== undefined && idVal !== null) {
          const key = String(idVal);
          if (qtyVal !== undefined && qtyVal !== null && qtyVal !== '' && Number.isFinite(Number(qtyVal))) {
            const qty = Math.max(0, Number(qtyVal));
            stockById.set(key, qty);
            inStockById.set(key, qty > 0);
          } else if (typeof entry.inStock === 'boolean') {
            inStockById.set(key, entry.inStock);
          }
        }
      }
    };

    const arr = Array.isArray(json)
      ? json
      : Array.isArray(json?.items)
        ? json.items
        : Array.isArray(json?.stock)
          ? json.stock
          : Array.isArray(json?.stocks)
            ? json.stocks
            : Array.isArray(json?.data)
              ? json.data
              : null;

    if (arr) {
      for (const entry of arr) parseEntry(entry);
    } else {
      const mapObj = (json?.stock && typeof json.stock === 'object' ? json.stock : null)
        || (json?.stocks && typeof json.stocks === 'object' ? json.stocks : null)
        || (json?.data && typeof json.data === 'object' ? json.data : null)
        || (json && typeof json === 'object' ? json : null);
      if (mapObj) {
        for (const [k, v] of Object.entries(mapObj)) {
          if (k === 'businessId' || k === 'ok' || k === 'success' || k === 'timestamp' || k === 'sourceOfTruth' || k === 'stockSharingEnabled' || k === 'checkedAt' || k === 'count') continue;
          parseEntry(v, k);
        }
      }
    }

    return { ok: true, businessId, stockSharingEnabled, stockById, inStockById, raw: json, statusCode: resp.status };
  } catch (err: any) {
    return {
      ok: false,
      businessId,
      stockById,
      inStockById,
      error: err?.name === 'AbortError'
        ? 'Apna Bill Book stock check timed out after 10s'
        : (err?.message || 'Failed to check Apna Bill Book live stock')
    };
  }
}

export async function checkBillBookLiveStock(
  rawItems: LiveStockCheckItemInput[]
): Promise<LiveStockCheckResponse> {
  const checkedAt = new Date().toISOString();
  const businessId = getConfiguredBusinessId();
  const localProducts = db.getProducts();

  if (!getConfiguredApiKey()) {
    return {
      ok: true,
      checkedAt,
      source: 'unconfigured',
      businessId,
      items: [],
      insufficientItems: [],
      error: 'APNA_BILLBOOK_API_KEY not configured'
    };
  }

  const resolved = (rawItems || []).map(it => {
    const bbId = resolveBillBookProductId(it, localProducts);
    const requestedQty = Math.max(0, Number(it.quantity) || 0);
    return {
      productId: String(it.productId || ''),
      billBookProductId: bbId,
      sku: String(it.sku || ''),
      name: String(it.name || 'Product'),
      requestedQty
    };
  });

  const idsToFetch = resolved
    .map(r => r.billBookProductId)
    .filter((id): id is string | number => id !== null && id !== undefined && String(id).trim() !== '')
    .map(id => String(id));

  if (idsToFetch.length === 0) {
    return {
      ok: true,
      checkedAt,
      source: 'apna_billbook',
      businessId,
      items: resolved.map(r => ({
        ...r,
        availableStock: null,
        inStock: true,
        sufficient: true
      })),
      insufficientItems: []
    };
  }

  const stockResp = await fetchBillBookStockRaw(idsToFetch);
  if (!stockResp.ok) {
    return {
      ok: false,
      checkedAt,
      source: 'unreachable',
      businessId,
      items: resolved.map(r => ({
        ...r,
        availableStock: null,
        inStock: false,
        sufficient: false
      })),
      insufficientItems: [],
      statusCode: stockResp.statusCode,
      error: stockResp.error
    };
  }

  const items: LiveStockCheckItemResult[] = resolved.map(r => {
    const key = r.billBookProductId !== null ? String(r.billBookProductId) : '';
    const hasNumeric = key && stockResp.stockById.has(key);
    const availableStock = hasNumeric ? (stockResp.stockById.get(key) as number) : null;
    const hasInStockFlag = key && stockResp.inStockById.has(key);
    const inStock = hasNumeric
      ? (availableStock as number) > 0
      : hasInStockFlag
        ? (stockResp.inStockById.get(key) as boolean)
        : true;
    const sufficient = availableStock !== null
      ? availableStock >= r.requestedQty
      : inStock;
    return {
      ...r,
      availableStock,
      inStock,
      sufficient
    };
  });

  const insufficientItems = items.filter(i => !i.sufficient);
  return {
    ok: insufficientItems.length === 0,
    checkedAt,
    source: 'apna_billbook',
    businessId,
    items,
    insufficientItems,
    statusCode: stockResp.statusCode
  };
}

export interface ExactWebhookOrderItem {
  billBookProductId: string | number | null;
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unit: string;
  rate: number;
  discountPercent: number;
  gstRate: number;
}

export interface ExactWebhookOrderPayload {
  externalOrderId: string;
  orderDate: string;
  retailerId: string;
  retailerName: string;
  retailerMobile: string;
  retailerAddress: string;
  notes: string;
  items: ExactWebhookOrderItem[];
}

export function buildExactWebhookOrderPayload(order: Order): ExactWebhookOrderPayload {
  const allProducts = db.getProducts();
  const items: ExactWebhookOrderItem[] = (order.items || []).map(item => {
    const cachedCatalogProd = catalogCache?.products?.find(p =>
      p.id === item.productId ||
      (item.billBookProductId !== undefined && String(p.billBookProductId) === String(item.billBookProductId)) ||
      (item.sku && p.sku && p.sku.toLowerCase() === item.sku.toLowerCase())
    );
    const catalogProd = cachedCatalogProd || allProducts.find(p => p.id === item.productId);
    const ppc = Math.max(1, Number(catalogProd?.piecesPerCase || 1));
    const cases = Math.max(0, Number(item.cases) || 0);
    const loosePcs = Math.max(0, Number(item.loosePcs) || 0);
    const explicitTotalPieces = Number(item.totalPieces) || 0;
    const explicitQty = Number((item as any).quantity) || 0;
    const quantity = explicitTotalPieces > 0
      ? explicitTotalPieces
      : cases * ppc + loosePcs > 0
        ? cases * ppc + loosePcs
        : explicitQty > 0
          ? explicitQty
          : 0;

    const grossAmount = Number(item.grossAmount) || 0;
    const rate = Number(item.unitPrice ?? (item as any).unitPricePiece ?? (item as any).rate ?? catalogProd?.wholesalePricePiece) ||
      (quantity > 0 ? +(grossAmount / quantity).toFixed(2) : 0);

    const rawDiscountPct = Number((item as any).discountPercent ?? item.discountPercentage);
    const discountAmount = Number(item.discountAmount) || 0;
    const baseAmount = grossAmount > 0 ? grossAmount : quantity * rate;
    const discountPercent = Number.isFinite(rawDiscountPct) && rawDiscountPct > 0
      ? Math.min(100, +rawDiscountPct.toFixed(2))
      : baseAmount > 0 && discountAmount > 0
        ? Math.min(100, +((discountAmount / baseAmount) * 100).toFixed(2))
        : 0;

    const billBookProductId = resolveBillBookProductId(
      {
        billBookProductId: item.billBookProductId ?? catalogProd?.billBookProductId,
        productId: item.productId,
        sku: item.sku || catalogProd?.sku
      },
      allProducts
    );

    return {
      billBookProductId,
      productId: String(item.productId || ''),
      sku: String(item.sku || catalogProd?.sku || ''),
      name: String(item.productName || (item as any).name || catalogProd?.name || 'Product'),
      quantity,
      unit: normalizeUnitCode(item.unit || catalogProd?.unit),
      rate: +rate.toFixed(2),
      discountPercent,
      gstRate: Number(item.gstRate ?? catalogProd?.gstRate) || 0
    };
  });

  return {
    externalOrderId: String(order.id).trim(),
    orderDate: formatOrderDateYYYYMMDD(order.orderDate),
    retailerId: String(order.retailerId || ''),
    retailerName: String(order.retailerName || ''),
    retailerMobile: extractTenDigitMobile(order.retailerPhone),
    retailerAddress: String(order.retailerAddress || ''),
    notes: String(order.notes || ''),
    items
  };
}

export function buildTestWebhookOrderPayload(externalOrderId?: string): ExactWebhookOrderPayload {
  const sampleId = externalOrderId && externalOrderId.trim()
    ? externalOrderId.trim()
    : `TEST-ORDER-${Date.now()}`;
  const firstProduct = catalogCache?.products?.[0] || db.getProducts()[0];
  return {
    externalOrderId: sampleId,
    orderDate: formatOrderDateYYYYMMDD(),
    retailerId: 'TEST-RETAILER-001',
    retailerName: 'Test Retailer (Apna Store)',
    retailerMobile: '9999999999',
    retailerAddress: 'Test Address, Apna Store Verification',
    notes: 'Test order webhook triggered by Apna Store Admin',
    items: [
      {
        billBookProductId: firstProduct?.billBookProductId ?? null,
        productId: String(firstProduct?.id || 'TEST-PROD-001'),
        sku: String(firstProduct?.sku || 'TEST-SKU-001'),
        name: String(firstProduct?.name || 'Test FMCG Product'),
        quantity: 1,
        unit: normalizeUnitCode(firstProduct?.unit || 'PCS'),
        rate: Number(firstProduct?.wholesalePricePiece) > 0 ? +Number(firstProduct.wholesalePricePiece).toFixed(2) : 100,
        discountPercent: 0,
        gstRate: Number(firstProduct?.gstRate) >= 0 ? Number(firstProduct?.gstRate ?? 18) : 18
      }
    ]
  };
}

function mapSupabaseOrderRow(row: any): Order {
  return {
    id: row.id,
    orderNumber: row.order_number || row.orderNumber || row.id,
    invoiceNumber: row.invoice_number || row.invoiceNumber,
    retailerId: row.retailer_id || row.retailerId || '',
    retailerName: row.retailer_name || row.retailerName || '',
    retailerPhone: row.retailer_phone || row.retailerPhone || '',
    retailerAddress: row.retailer_address || row.retailerAddress || '',
    retailerGstin: row.retailer_gstin || row.retailerGstin,
    beatName: row.beat_name || row.beatName || '',
    salesmanId: row.salesman_id || row.salesmanId,
    salesmanName: row.salesman_name || row.salesmanName,
    orderDate: row.order_date || row.orderDate || row.created_at || new Date().toISOString(),
    expectedDeliveryDate: row.expected_delivery_date || row.expectedDeliveryDate || '',
    deliveredAt: row.delivered_at || row.deliveredAt,
    items: Array.isArray(row.items) ? row.items : [],
    subtotal: Number(row.subtotal) || 0,
    totalDiscount: Number(row.total_discount ?? row.totalDiscount) || 0,
    totalTaxable: Number(row.total_taxable ?? row.totalTaxable) || 0,
    totalCgst: Number(row.total_cgst ?? row.totalCgst) || 0,
    totalSgst: Number(row.total_sgst ?? row.totalSgst) || 0,
    totalTax: Number(row.total_tax ?? row.totalTax) || 0,
    deliveryCharge: Number(row.delivery_charge ?? row.deliveryCharge) || 0,
    roundOff: Number(row.round_off ?? row.roundOff) || 0,
    grandTotal: Number(row.grand_total ?? row.grandTotal) || 0,
    finalPayableAmount: Number(row.final_payable_amount ?? row.finalPayableAmount ?? row.grand_total ?? row.grandTotal) || 0,
    amountPaid: Number(row.amount_paid ?? row.amountPaid) || 0,
    outstandingAmount: Number(row.outstanding_amount ?? row.outstandingAmount) || 0,
    status: (VALID_ORDER_STATUSES.has(row.status) ? row.status : 'booked') as OrderStatus,
    paymentStatus: row.payment_status || row.paymentStatus || 'unpaid',
    paymentMode: row.payment_mode || row.paymentMode,
    couponCode: row.coupon_code || row.couponCode,
    couponDiscount: Number(row.coupon_discount ?? row.couponDiscount) || 0,
    upiDiscountAmount: Number(row.upi_discount_amount ?? row.upiDiscountAmount) || 0,
    notes: row.notes
  };
}

export async function fetchOrderByIdAuthoritative(
  orderId: string,
  supabaseClient: SupabaseClient | null
): Promise<Order | null> {
  const local = db.getOrderById(orderId) || db.getOrders().find(o => o.orderNumber === orderId);
  if (local) return local;
  if (!supabaseClient) return null;

  try {
    const byId = await supabaseClient
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .limit(1)
      .maybeSingle();
    if (!byId.error && byId.data) {
      return mapSupabaseOrderRow(byId.data);
    }
    const byNum = await supabaseClient
      .from('orders')
      .select('*')
      .eq('order_number', orderId)
      .limit(1)
      .maybeSingle();
    if (!byNum.error && byNum.data) {
      return mapSupabaseOrderRow(byNum.data);
    }
  } catch (err) {
    console.warn('[ApnaBillBook] Supabase order lookup warning:', (err as Error)?.message || err);
  }
  return null;
}

async function fetchMergedOrders(client: SupabaseClient | null): Promise<{ orders: Order[]; source: 'supabase+local' | 'local-cache' }> {
  const localOrders = db.getOrders();
  if (!client) {
    return { orders: localOrders, source: 'local-cache' };
  }
  try {
    const { data, error } = await client
      .from('orders')
      .select('*')
      .order('order_date', { ascending: false })
      .limit(500);
    if (!error && Array.isArray(data)) {
      const mergedMap = new Map<string, Order>();
      for (const localOrd of localOrders) {
        mergedMap.set(localOrd.id, localOrd);
      }
      for (const row of data) {
        const mapped = mapSupabaseOrderRow(row);
        if (mapped.id && !mergedMap.has(mapped.id)) {
          mergedMap.set(mapped.id, mapped);
        }
      }
      const orders = Array.from(mergedMap.values()).sort(
        (a, b) => new Date(b.orderDate).getTime() - new Date(a.orderDate).getTime()
      );
      return { orders, source: 'supabase+local' };
    }
  } catch (err) {
    console.warn('[ApnaBillBook] Supabase orders read fallback:', (err as Error)?.message || err);
  }
  return { orders: localOrders, source: 'local-cache' };
}

function upsertSyncQueueEntry(
  partial: Omit<OrderSyncQueueRecord, 'createdAt' | 'updatedAt' | 'attempts' | 'maxAttempts'> & {
    incrementAttempt?: boolean;
  }
): OrderSyncQueueRecord {
  const now = new Date().toISOString();
  const existingIdx = store.syncQueue.findIndex(q => q.key === partial.key);
  let record: OrderSyncQueueRecord;

  if (existingIdx >= 0) {
    const existing = store.syncQueue[existingIdx];
    record = {
      ...existing,
      ...partial,
      externalOrderId: existing.externalOrderId, // Guarantee immutability across retries
      eventId: existing.eventId, // Guarantee immutability across retries
      attempts: partial.incrementAttempt ? existing.attempts + 1 : existing.attempts,
      maxAttempts: existing.maxAttempts || MAX_RETRY_ATTEMPTS,
      createdAt: existing.createdAt,
      updatedAt: now
    };
    store.syncQueue[existingIdx] = record;
  } else {
    record = {
      ...partial,
      attempts: partial.incrementAttempt ? 1 : 0,
      maxAttempts: MAX_RETRY_ATTEMPTS,
      createdAt: now,
      updatedAt: now
    };
    store.syncQueue.unshift(record);
  }

  if (store.syncQueue.length > MAX_SYNC_QUEUE) {
    store.syncQueue = store.syncQueue.slice(0, MAX_SYNC_QUEUE);
  }
  persistStore();
  return record;
}

export async function dispatchApnaBillBookWebhook(
  event: 'order.created' | 'order.status_updated' | 'integration.test',
  order: Order | null,
  extra?: Record<string, unknown>,
  options?: {
    sourcePath?: OrderSyncQueueRecord['sourcePath'];
    skipIfAlreadySynced?: boolean;
  }
): Promise<{
  sent: boolean;
  skipped?: boolean;
  duplicate?: boolean;
  statusCode?: number;
  eventId: string;
  externalOrderId?: string;
  businessId: string;
  needsMapping?: boolean;
  mappingStatus?: 'mapped' | 'needs_mapping';
  error?: string;
  responseSnippet?: string;
}> {
  const businessId = getConfiguredBusinessId();
  const sourcePath = options?.sourcePath || 'api_orders';
  const isOrderEvent = Boolean(order && (event === 'order.created' || event === 'order.status_updated'));

  const built = isOrderEvent && order
    ? buildOrderAdapterPayload(order, event as 'order.created' | 'order.status_updated', extra)
    : null;

  const externalOrderId = built?.meta.externalOrderId;
  const eventId = built?.meta.eventId || `evt_${crypto.randomUUID()}`;
  const queueKey = isOrderEvent && externalOrderId ? `${event}:${externalOrderId}` : '';

  if (isOrderEvent && options?.skipIfAlreadySynced && queueKey) {
    const existing = store.syncQueue.find(q => q.key === queueKey);
    if (existing && existing.deliveryStatus === 'synced') {
      return {
        sent: true,
        skipped: true,
        duplicate: true,
        eventId: existing.eventId,
        externalOrderId: existing.externalOrderId,
        businessId,
        needsMapping: existing.needsMapping,
        mappingStatus: existing.mappingStatus
      };
    }
  }

  const webhookUrl = getConfiguredWebhookUrl();
  const webhookSecret = getConfiguredWebhookSecret();

  if (!webhookUrl || !webhookSecret) {
    const errMsg = !webhookUrl
      ? 'APNA_BILLBOOK_WEBHOOK_URL not configured'
      : 'APNA_BILLBOOK_WEBHOOK_SECRET not configured';
    if (isOrderEvent && order && built && queueKey) {
      upsertSyncQueueEntry({
        key: queueKey,
        event: event as 'order.created' | 'order.status_updated',
        eventId,
        externalOrderId: built.meta.externalOrderId,
        orderNumber: order.orderNumber,
        sourcePath,
        deliveryStatus: 'pending_retry',
        mappingStatus: built.meta.mappingStatus,
        needsMapping: built.meta.needsMapping,
        unmappedRetailer: built.meta.unmappedRetailer,
        unmappedProducts: built.meta.unmappedProducts,
        lastAttemptAt: new Date().toISOString(),
        nextRetryAt: new Date(Date.now() + RETRY_DELAYS_MS[0]).toISOString(),
        lastError: errMsg,
        orderSnapshot: order,
        incrementAttempt: true
      });
    }
    return {
      sent: false,
      skipped: true,
      eventId,
      externalOrderId,
      businessId,
      needsMapping: built?.meta.needsMapping,
      mappingStatus: built?.meta.mappingStatus,
      error: errMsg
    };
  }

  const validated = await validateOutboundWebhookUrl(webhookUrl);
  if ('error' in validated) {
    if (isOrderEvent && order && built && queueKey) {
      upsertSyncQueueEntry({
        key: queueKey,
        event: event as 'order.created' | 'order.status_updated',
        eventId,
        externalOrderId: built.meta.externalOrderId,
        orderNumber: order.orderNumber,
        sourcePath,
        deliveryStatus: 'failed',
        mappingStatus: built.meta.mappingStatus,
        needsMapping: built.meta.needsMapping,
        unmappedRetailer: built.meta.unmappedRetailer,
        unmappedProducts: built.meta.unmappedProducts,
        lastAttemptAt: new Date().toISOString(),
        lastError: validated.error,
        orderSnapshot: order,
        incrementAttempt: true
      });
    }
    recordWebhookLog({
      direction: 'outbound',
      event,
      eventId,
      externalOrderId,
      orderId: order?.id,
      orderNumber: order?.orderNumber,
      businessId,
      target: webhookUrl,
      success: false,
      needsMapping: built?.meta.needsMapping,
      error: validated.error
    });
    return {
      sent: false,
      eventId,
      externalOrderId,
      businessId,
      needsMapping: built?.meta.needsMapping,
      mappingStatus: built?.meta.mappingStatus,
      error: validated.error
    };
  }

  const payloadObj = isOrderEvent && order
    ? buildExactWebhookOrderPayload(order)
    : buildTestWebhookOrderPayload(
        typeof extra?.externalOrderId === 'string' ? extra.externalOrderId : undefined
      );

  // Compute HMAC-SHA256 strictly over the exact raw JSON body string
  const rawBody = JSON.stringify(payloadObj);
  const signature = computeWebhookSignature(rawBody, webhookSecret);
  const targetClean = validated.url.origin + validated.url.pathname;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(validated.url.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Apna-Store-Signature': signature,
        'X-Business-Id': businessId,
        'X-Apna-Event': event,
        'X-Apna-Event-Id': eventId,
        'Idempotency-Key': eventId,
        'User-Agent': 'ApnaStore-Adapter/1.1'
      },
      body: rawBody,
      redirect: 'error',
      signal: controller.signal
    });
    clearTimeout(timeout);

    let responseText = '';
    try {
      responseText = await resp.text();
    } catch {
      responseText = '';
    }
    const responseSnippet = responseText ? responseText.slice(0, 300) : undefined;
    let parsedResp: any = null;
    try {
      parsedResp = responseText ? JSON.parse(responseText) : null;
    } catch {
      parsedResp = null;
    }

    const ok = resp.ok;
    const duplicateDetected = Boolean(
      parsedResp?.duplicate === true ||
      parsedResp?.alreadyExists === true ||
      parsedResp?.status === 'duplicate'
    );

    if (isOrderEvent && order && built && queueKey) {
      const existing = store.syncQueue.find(q => q.key === queueKey);
      const nextAttemptNum = (existing?.attempts || 0) + 1;
      const shouldGiveUp = nextAttemptNum >= MAX_RETRY_ATTEMPTS;
      const delayMs = RETRY_DELAYS_MS[Math.min(nextAttemptNum - 1, RETRY_DELAYS_MS.length - 1)];

      upsertSyncQueueEntry({
        key: queueKey,
        event: event as 'order.created' | 'order.status_updated',
        eventId,
        externalOrderId: built.meta.externalOrderId,
        orderNumber: order.orderNumber,
        sourcePath,
        deliveryStatus: ok ? 'synced' : shouldGiveUp ? 'failed' : 'pending_retry',
        mappingStatus: built.meta.mappingStatus,
        needsMapping: built.meta.needsMapping,
        unmappedRetailer: built.meta.unmappedRetailer,
        unmappedProducts: built.meta.unmappedProducts,
        lastAttemptAt: new Date().toISOString(),
        nextRetryAt: ok || shouldGiveUp ? undefined : new Date(Date.now() + delayMs).toISOString(),
        lastStatusCode: resp.status,
        lastError: ok ? undefined : `Target responded with HTTP ${resp.status}`,
        duplicateDetected,
        responseSnippet,
        orderSnapshot: order,
        incrementAttempt: true
      });
    }

    recordWebhookLog({
      direction: 'outbound',
      event,
      eventId,
      externalOrderId,
      orderId: order?.id,
      orderNumber: order?.orderNumber,
      businessId,
      target: targetClean,
      statusCode: resp.status,
      success: ok,
      duplicate: duplicateDetected,
      needsMapping: built?.meta.needsMapping,
      error: ok ? undefined : `Target responded with HTTP ${resp.status}`,
      responseSnippet
    });

    return {
      sent: ok,
      duplicate: duplicateDetected,
      statusCode: resp.status,
      eventId,
      externalOrderId,
      businessId,
      needsMapping: built?.meta.needsMapping,
      mappingStatus: built?.meta.mappingStatus,
      error: ok ? undefined : `HTTP ${resp.status}`,
      responseSnippet
    };
  } catch (err: any) {
    const msg = err?.name === 'AbortError'
      ? 'Webhook request timed out after 10s'
      : (err?.message || 'Webhook delivery failed');

    if (isOrderEvent && order && built && queueKey) {
      const existing = store.syncQueue.find(q => q.key === queueKey);
      const nextAttemptNum = (existing?.attempts || 0) + 1;
      const shouldGiveUp = nextAttemptNum >= MAX_RETRY_ATTEMPTS;
      const delayMs = RETRY_DELAYS_MS[Math.min(nextAttemptNum - 1, RETRY_DELAYS_MS.length - 1)];

      upsertSyncQueueEntry({
        key: queueKey,
        event: event as 'order.created' | 'order.status_updated',
        eventId,
        externalOrderId: built.meta.externalOrderId,
        orderNumber: order.orderNumber,
        sourcePath,
        deliveryStatus: shouldGiveUp ? 'failed' : 'pending_retry',
        mappingStatus: built.meta.mappingStatus,
        needsMapping: built.meta.needsMapping,
        unmappedRetailer: built.meta.unmappedRetailer,
        unmappedProducts: built.meta.unmappedProducts,
        lastAttemptAt: new Date().toISOString(),
        nextRetryAt: shouldGiveUp ? undefined : new Date(Date.now() + delayMs).toISOString(),
        lastError: msg,
        orderSnapshot: order,
        incrementAttempt: true
      });
    }

    recordWebhookLog({
      direction: 'outbound',
      event,
      eventId,
      externalOrderId,
      orderId: order?.id,
      orderNumber: order?.orderNumber,
      businessId,
      target: targetClean,
      success: false,
      needsMapping: built?.meta.needsMapping,
      error: msg
    });

    return {
      sent: false,
      eventId,
      externalOrderId,
      businessId,
      needsMapping: built?.meta.needsMapping,
      mappingStatus: built?.meta.mappingStatus,
      error: msg
    };
  }
}

export async function dispatchTestOrderWebhook() {
  const testExternalOrderId = `TEST-ORDER-${Date.now()}`;
  const result = await dispatchApnaBillBookWebhook('integration.test', null, {
    externalOrderId: testExternalOrderId,
    message: 'Apna Store Admin test order webhook'
  });
  return {
    ...result,
    externalOrderId: result.externalOrderId || testExternalOrderId,
    targetUrl: getConfiguredWebhookUrl()
  };
}

export function getOrderSyncQueueSnapshot() {
  const byOrderId: Record<string, {
    externalOrderId: string;
    orderNumber: string;
    deliveryStatus: OrderSyncQueueRecord['deliveryStatus'];
    needsMapping: boolean;
    attempts: number;
    lastAttemptAt?: string;
    lastStatusCode?: number;
    lastError?: string;
  }> = {};

  for (const q of store.syncQueue) {
    if (q.event !== 'order.created') continue;
    byOrderId[q.externalOrderId] = {
      externalOrderId: q.externalOrderId,
      orderNumber: q.orderNumber,
      deliveryStatus: q.deliveryStatus,
      needsMapping: q.needsMapping,
      attempts: q.attempts,
      lastAttemptAt: q.lastAttemptAt,
      lastStatusCode: q.lastStatusCode,
      lastError: q.lastError
    };
  }

  return {
    businessId: getConfiguredBusinessId(),
    summary: {
      total: store.syncQueue.length,
      synced: store.syncQueue.filter(q => q.deliveryStatus === 'synced').length,
      pendingRetry: store.syncQueue.filter(q => q.deliveryStatus === 'pending_retry').length,
      failed: store.syncQueue.filter(q => q.deliveryStatus === 'failed').length,
      needsMapping: store.syncQueue.filter(q => q.needsMapping).length
    },
    byOrderId
  };
}

export async function processDueRetries(forceAll = false): Promise<{
  checked: number;
  succeeded: number;
  failed: number;
}> {
  const nowMs = Date.now();
  const candidates = store.syncQueue.filter(q => {
    if (q.deliveryStatus === 'synced') return false;
    if (forceAll) return q.deliveryStatus === 'pending_retry' || q.deliveryStatus === 'failed';
    if (q.deliveryStatus !== 'pending_retry') return false;
    if (!q.nextRetryAt) return true;
    return new Date(q.nextRetryAt).getTime() <= nowMs;
  });

  let succeeded = 0;
  let failed = 0;
  for (const item of candidates) {
    const res = await dispatchApnaBillBookWebhook(
      item.event,
      item.orderSnapshot,
      { retry: true, retryAttempt: item.attempts + 1 },
      { sourcePath: item.sourcePath }
    );
    if (res.sent) succeeded++;
    else failed++;
  }

  return { checked: candidates.length, succeeded, failed };
}

let retryWorkerTimer: NodeJS.Timeout | null = null;
export function startApnaBillBookSyncWorker(): void {
  if (retryWorkerTimer) return;
  retryWorkerTimer = setInterval(() => {
    if (!getConfiguredWebhookUrl() || !getConfiguredWebhookSecret()) return;
    void processDueRetries(false).catch(() => {});
  }, 60_000);
  if (typeof retryWorkerTimer.unref === 'function') {
    retryWorkerTimer.unref();
  }
}

export function createApnaBillBookRouter(options: ApnaBillBookRouterOptions) {
  const router = express.Router();
  const { supabaseServer, supabaseAdminServer, fetchProductsFromSupabase } = options;

  const getProductList = async (): Promise<{ products: Product[]; source: 'supabase' | 'local-cache' }> => {
    const client = supabaseAdminServer || supabaseServer;
    if (client) {
      try {
        const list = await fetchProductsFromSupabase(client);
        if (Array.isArray(list)) return { products: list, source: 'supabase' };
      } catch {
        // Fall back to synced cache
      }
    }
    return { products: db.getProducts(), source: 'local-cache' };
  };

  router.use((req, res, next) => {
    const allowedList = (process.env.APNA_BILLBOOK_ALLOWED_ORIGINS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const origin = req.headers.origin;
    if (origin && allowedList.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else {
      res.removeHeader('Access-Control-Allow-Origin');
      res.removeHeader('Access-Control-Allow-Credentials');
    }
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-API-Key, X-Apna-Store-Signature, X-Business-Id, X-Apna-Event, X-Apna-Event-Id, Idempotency-Key'
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // 1. Public Readiness / Health Check (no secrets or business data exposed)
  router.get('/health', (req, res) => {
    res.json({
      service: 'Apna Store',
      integration: 'apna-bill-book',
      adapterVersion: '1.1',
      status: 'ready',
      signatureHeader: 'X-Apna-Store-Signature',
      signatureAlgorithm: 'HMAC-SHA256(rawBody)',
      signatureFormat: 'sha256=<hex_digest>',
      businessId: getConfiguredBusinessId(),
      baseUrl: `${getPublicBaseUrl(req)}/api/integrations/apna-bill-book`,
      configured: {
        apiKey: Boolean(getConfiguredApiKey()),
        webhookUrl: Boolean(getConfiguredWebhookUrl()),
        webhookSecret: Boolean(getConfiguredWebhookSecret()),
        businessId: Boolean(getConfiguredBusinessId()),
        supabase: Boolean(supabaseAdminServer || supabaseServer)
      },
      queueSummary: {
        total: store.syncQueue.length,
        synced: store.syncQueue.filter(q => q.deliveryStatus === 'synced').length,
        pendingRetry: store.syncQueue.filter(q => q.deliveryStatus === 'pending_retry').length,
        failed: store.syncQueue.filter(q => q.deliveryStatus === 'failed').length,
        needsMapping: store.syncQueue.filter(q => q.needsMapping).length
      },
      timestamp: new Date().toISOString()
    });
  });

  // 2. Product Image Binary / HTTPS Proxy
  router.get('/products/:id/image', async (req, res) => {
    if (!verifyImageAccess(req)) {
      return res.status(401).json({ error: 'Invalid or expired image access signature/key.' });
    }
    const idOrSku = String(req.params.id || '').trim();
    const { products } = await getProductList();
    const product = products.find(p => p.id === idOrSku || (p.sku && p.sku === idOrSku));
    if (!product || !product.imageUrl) {
      return res.status(404).json({ error: 'Product image not found.' });
    }

    const rawImg = product.imageUrl.trim();
    const dataMatch = rawImg.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (dataMatch) {
      const mimeType = dataMatch[1].toLowerCase();
      if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
        return res.status(415).json({ error: 'Unsupported image MIME type.' });
      }
      const buffer = Buffer.from(dataMatch[2], 'base64');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('Content-Length', String(buffer.length));
      return res.send(buffer);
    }

    if (isSafeExternalHttpsUrl(rawImg)) {
      return res.redirect(302, rawImg);
    }

    return res.status(404).json({ error: 'Product does not have a valid HTTPS or embedded image.' });
  });

  // All remaining routes require strict APNA_BILLBOOK_API_KEY
  router.use(requireIntegrationApiKey);

  // 3. Products Read & Mapping APIs
  router.get('/products', async (req, res) => {
    const baseUrl = getPublicBaseUrl(req);
    const { products, source } = await getProductList();

    const search = String(req.query.search || '').trim().toLowerCase();
    const brand = String(req.query.brand || '').trim().toLowerCase();
    const category = String(req.query.category || '').trim().toLowerCase();
    const sku = String(req.query.sku || '').trim().toLowerCase();
    const inStockOnly = String(req.query.inStockOnly || '').toLowerCase() === 'true';
    const includeBase64 = String(req.query.includeBase64 || '').toLowerCase() === 'true';

    const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit || '100'), 10) || 100));

    let filtered = products;
    if (search) {
      filtered = filtered.filter(p =>
        `${p.name || ''} ${p.brand || ''} ${p.sku || ''} ${p.barcode || ''} ${p.category || ''}`
          .toLowerCase()
          .includes(search)
      );
    }
    if (brand) {
      filtered = filtered.filter(p => (p.brand || '').toLowerCase() === brand);
    }
    if (category) {
      filtered = filtered.filter(p => (p.category || '').toLowerCase().includes(category));
    }
    if (sku) {
      filtered = filtered.filter(p => (p.sku || '').toLowerCase() === sku);
    }
    if (inStockOnly) {
      filtered = filtered.filter(p => !computeAuthoritativeStock(p).isOutOfStock);
    }

    const total = filtered.length;
    const start = (page - 1) * limit;
    const data = filtered.slice(start, start + limit).map(p => serializeProductForAdapter(p, baseUrl, includeBase64));

    res.setHeader('X-Products-Source', source);
    res.json({
      source,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      data
    });
  });

  router.get('/products/mappings', (_req, res) => {
    res.json({ total: store.productMappings.length, data: store.productMappings });
  });

  router.post('/products/map', async (req, res) => {
    const body = req.body || {};
    const productId = String(body.productId || '').trim();
    const sku = String(body.sku || '').trim();
    const externalProductId = String(body.externalProductId || body.apnaBillBookProductId || '').trim();
    if (!externalProductId || externalProductId.length > 120) {
      return res.status(400).json({ error: 'Valid externalProductId is required (max 120 chars).' });
    }
    const { products } = await getProductList();
    const matched = products.find(p => (productId && p.id === productId) || (sku && p.sku === sku));
    if (!matched) {
      return res.status(404).json({ error: 'Matching Apna Store product not found.' });
    }
    const now = new Date().toISOString();
    const existingIdx = store.productMappings.findIndex(m => m.productId === matched.id);
    const record: ProductMappingRecord = {
      productId: matched.id,
      externalProductId,
      sku: matched.sku || undefined,
      productName: matched.name,
      mappedAt: existingIdx >= 0 ? store.productMappings[existingIdx].mappedAt : now,
      updatedAt: now
    };
    if (existingIdx >= 0) store.productMappings[existingIdx] = record;
    else store.productMappings.push(record);
    persistStore();
    res.json({ success: true, mapping: record });
  });

  router.delete('/products/mappings/:productId', (req, res) => {
    const productId = String(req.params.productId || '').trim();
    const before = store.productMappings.length;
    store.productMappings = store.productMappings.filter(m => m.productId !== productId);
    if (store.productMappings.length === before) {
      return res.status(404).json({ error: 'Product mapping not found.' });
    }
    persistStore();
    res.json({ success: true, productId });
  });

  router.get('/products/:id', async (req, res) => {
    const baseUrl = getPublicBaseUrl(req);
    const idOrSku = String(req.params.id || '').trim();
    const includeBase64 = String(req.query.includeBase64 || '').toLowerCase() === 'true';
    const { products, source } = await getProductList();
    const product = products.find(p => p.id === idOrSku || (p.sku && p.sku === idOrSku));
    if (!product) {
      return res.status(404).json({ error: 'Product not found.' });
    }
    res.json({ source, data: serializeProductForAdapter(product, baseUrl, includeBase64) });
  });

  // 4. Retailers Read & Mapping APIs
  router.get('/retailers', (req, res) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const phoneQuery = normalizeIndianPhoneDigits(String(req.query.phone || ''));
    const gstinQuery = String(req.query.gstin || '').trim().toUpperCase();
    const externalIdQuery = String(req.query.externalCustomerId || '').trim();
    const mappedOnly = String(req.query.mappedOnly || '').toLowerCase() === 'true';
    const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit || '100'), 10) || 100));

    let list = db.getRetailers().filter(r => !isSyntheticRetailer(r)).map(serializeRetailerForAdapter);
    if (search) {
      list = list.filter(r =>
        `${r.storeName} ${r.ownerName} ${r.phone} ${r.gstin || ''} ${r.externalCustomerId || ''}`
          .toLowerCase()
          .includes(search)
      );
    }
    if (phoneQuery) {
      list = list.filter(r => r.normalizedPhone.endsWith(phoneQuery) || phoneQuery.endsWith(r.normalizedPhone));
    }
    if (gstinQuery) {
      list = list.filter(r => (r.gstin || '').toUpperCase() === gstinQuery);
    }
    if (externalIdQuery) {
      list = list.filter(r => r.externalCustomerId === externalIdQuery);
    }
    if (mappedOnly) {
      list = list.filter(r => Boolean(r.externalCustomerId));
    }

    const total = list.length;
    const start = (page - 1) * limit;
    res.json({
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      data: list.slice(start, start + limit)
    });
  });

  router.get('/retailers/mappings', (_req, res) => {
    res.json({
      total: store.retailerMappings.length,
      data: store.retailerMappings
    });
  });

  router.post('/retailers/map', (req, res) => {
    const body = req.body || {};
    const externalCustomerId = String(body.externalCustomerId || body.apnaBillBookId || '').trim();
    const externalLedgerCode = body.externalLedgerCode ? String(body.externalLedgerCode).trim() : undefined;
    const requestedRetailerId = String(body.retailerId || '').trim();
    const requestedPhone = normalizeIndianPhoneDigits(String(body.phone || ''));
    const requestedGstin = String(body.gstin || '').trim().toUpperCase();
    const force = Boolean(body.force);

    if (!externalCustomerId || externalCustomerId.length > 120) {
      return res.status(400).json({ error: 'Valid externalCustomerId is required (max 120 chars).' });
    }

    const retailers = db.getRetailers().filter(r => !isSyntheticRetailer(r));
    let matched: Retailer | undefined;
    let matchedBy: 'retailerId' | 'gstin' | 'phone' | null = null;

    if (requestedRetailerId) {
      matched = retailers.find(r => r.id === requestedRetailerId);
      if (matched) matchedBy = 'retailerId';
    }
    if (!matched && requestedGstin) {
      matched = retailers.find(r => (r.gstin || '').trim().toUpperCase() === requestedGstin);
      if (matched) matchedBy = 'gstin';
    }
    if (!matched && requestedPhone.length === 10) {
      const phoneMatches = retailers.filter(r => normalizeIndianPhoneDigits(r.phone || '') === requestedPhone);
      if (phoneMatches.length > 1) {
        return res.status(409).json({
          error: 'Multiple retailers match this phone number. Provide retailerId explicitly.',
          candidates: phoneMatches.map(r => ({ id: r.id, storeName: r.storeName, phone: r.phone }))
        });
      }
      if (phoneMatches.length === 1) {
        matched = phoneMatches[0];
        matchedBy = 'phone';
      }
    }

    if (!matched) {
      return res.status(404).json({ error: 'Matching Apna Store retailer not found.' });
    }

    const conflictingExternal = store.retailerMappings.find(
      m => m.externalCustomerId === externalCustomerId && m.retailerId !== matched!.id
    );
    if (conflictingExternal && !force) {
      return res.status(409).json({
        error: 'externalCustomerId is already mapped to another retailer. Pass force: true to reassign.',
        existingMapping: conflictingExternal
      });
    }
    if (conflictingExternal && force) {
      store.retailerMappings = store.retailerMappings.filter(
        m => !(m.externalCustomerId === externalCustomerId && m.retailerId !== matched!.id)
      );
    }

    const now = new Date().toISOString();
    const existingIdx = store.retailerMappings.findIndex(m => m.retailerId === matched!.id);
    const record: RetailerMappingRecord = {
      retailerId: matched.id,
      externalCustomerId,
      externalLedgerCode,
      phone: normalizeIndianPhoneDigits(matched.phone || ''),
      gstin: matched.gstin || undefined,
      storeName: matched.storeName,
      mappedAt: existingIdx >= 0 ? store.retailerMappings[existingIdx].mappedAt : now,
      updatedAt: now,
      metadata: body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
        ? body.metadata
        : undefined
    };

    if (existingIdx >= 0) {
      store.retailerMappings[existingIdx] = record;
    } else {
      store.retailerMappings.push(record);
    }
    persistStore();

    res.json({
      success: true,
      matchedBy,
      mapping: record,
      retailer: serializeRetailerForAdapter(matched)
    });
  });

  router.delete('/retailers/mappings/:retailerId', (req, res) => {
    const retailerId = String(req.params.retailerId || '').trim();
    const before = store.retailerMappings.length;
    store.retailerMappings = store.retailerMappings.filter(m => m.retailerId !== retailerId);
    if (store.retailerMappings.length === before) {
      return res.status(404).json({ error: 'Mapping not found for retailerId.' });
    }
    persistStore();
    res.json({ success: true, retailerId });
  });

  // 5. Orders Read / Reconciliation API
  router.get('/orders', async (req, res) => {
    const statusFilter = String(req.query.status || '').trim().toLowerCase();
    const retailerIdFilter = String(req.query.retailerId || '').trim();
    const sinceRaw = String(req.query.since || '').trim();
    const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit || '50'), 10) || 50));

    const { orders, source } = await fetchMergedOrders(supabaseAdminServer || supabaseServer);
    let filtered = orders;
    if (statusFilter) {
      filtered = filtered.filter(o => o.status.toLowerCase() === statusFilter);
    }
    if (retailerIdFilter) {
      filtered = filtered.filter(o => o.retailerId === retailerIdFilter);
    }
    if (sinceRaw) {
      const sinceMs = new Date(sinceRaw).getTime();
      if (Number.isNaN(sinceMs)) {
        return res.status(400).json({ error: 'Invalid "since" ISO timestamp query parameter.' });
      }
      filtered = filtered.filter(o => new Date(o.orderDate).getTime() >= sinceMs);
    }

    const total = filtered.length;
    const start = (page - 1) * limit;
    res.json({
      source,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      data: filtered.slice(start, start + limit).map(serializeOrderForAdapter)
    });
  });

  router.get('/orders/:id', async (req, res) => {
    const idOrNum = String(req.params.id || '').trim();
    const { orders, source } = await fetchMergedOrders(supabaseAdminServer || supabaseServer);
    const order = orders.find(o => o.id === idOrNum || o.orderNumber === idOrNum);
    if (!order) {
      return res.status(404).json({ error: 'Order not found.' });
    }
    res.json({ source, data: serializeOrderForAdapter(order) });
  });

  // 6. Order Status Callback API (requires API Key + X-Apna-Store-Signature HMAC-SHA256 over rawBody)
  router.post('/orders/:id/status', async (req: RawBodyRequest, res) => {
    const sigCheck = verifyInboundWebhookSignature(req);
    if ('error' in sigCheck) {
      return res.status(sigCheck.status).json({ error: sigCheck.error, code: sigCheck.code });
    }

    const orderIdOrNum = String(req.params.id || '').trim();
    const body = req.body || {};
    const requestedStatus = String(body.status || '').trim().toLowerCase() as OrderStatus;
    const eventId = String(req.headers['idempotency-key'] || req.headers['x-apna-event-id'] || body.eventId || '').trim();

    if (!VALID_ORDER_STATUSES.has(requestedStatus)) {
      return res.status(400).json({
        error: `Invalid order status "${requestedStatus}".`,
        allowedStatuses: Array.from(VALID_ORDER_STATUSES)
      });
    }

    if (eventId) {
      const prev = store.processedCallbacks.find(c => c.eventId === eventId);
      if (prev) {
        return res.json({
          success: true,
          duplicate: true,
          eventId,
          orderId: prev.orderId,
          status: prev.status,
          processedAt: prev.processedAt
        });
      }
    }

    let targetOrder = db.getOrderById(orderIdOrNum) || db.getOrders().find(o => o.orderNumber === orderIdOrNum);
    if (!targetOrder && (supabaseAdminServer || supabaseServer)) {
      const fetched = await fetchOrderByIdAuthoritative(orderIdOrNum, supabaseAdminServer || supabaseServer);
      if (fetched) {
        targetOrder = db.saveOrder(fetched);
      }
    }
    if (!targetOrder) {
      return res.status(404).json({ error: 'Order not found in Apna Store.' });
    }

    const extra: Partial<Order> = {};
    if (body.invoiceNumber && typeof body.invoiceNumber === 'string') {
      extra.invoiceNumber = body.invoiceNumber.trim().slice(0, 80);
    }
    if (body.driverName && typeof body.driverName === 'string') {
      extra.driverName = body.driverName.trim().slice(0, 80);
    }
    if (body.vehicleNumber && typeof body.vehicleNumber === 'string') {
      extra.vehicleNumber = body.vehicleNumber.trim().slice(0, 40);
    }
    if (body.podReceiverName && typeof body.podReceiverName === 'string') {
      extra.podReceiverName = body.podReceiverName.trim().slice(0, 80);
    }
    if (body.podNotes && typeof body.podNotes === 'string') {
      extra.podNotes = body.podNotes.trim().slice(0, 400);
    }

    const updated = db.updateOrderStatus(targetOrder.id, requestedStatus, extra);
    if (!updated) {
      return res.status(404).json({ error: 'Failed to update order status.' });
    }

    const sbClient = supabaseAdminServer || supabaseServer;
    let supabaseSynced = false;
    if (sbClient) {
      try {
        const updatePayload: Record<string, unknown> = { status: requestedStatus };
        if (extra.invoiceNumber) updatePayload.invoice_number = extra.invoiceNumber;
        if (requestedStatus === 'delivered' && updated.deliveredAt) {
          updatePayload.delivered_at = updated.deliveredAt;
        }
        const { error } = await sbClient.from('orders').update(updatePayload).eq('id', updated.id);
        supabaseSynced = !error;
      } catch {
        supabaseSynced = false;
      }
    }

    if (eventId) {
      store.processedCallbacks.unshift({
        eventId,
        orderId: updated.id,
        status: updated.status,
        processedAt: new Date().toISOString()
      });
      if (store.processedCallbacks.length > MAX_PROCESSED_CALLBACKS) {
        store.processedCallbacks = store.processedCallbacks.slice(0, MAX_PROCESSED_CALLBACKS);
      }
    }

    recordWebhookLog({
      direction: 'inbound',
      event: 'order.status_callback',
      eventId: eventId || `cb_${Date.now()}`,
      externalOrderId: updated.id,
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      businessId: getConfiguredBusinessId(),
      target: 'apna_store',
      statusCode: 200,
      success: true
    });

    res.json({
      success: true,
      duplicate: false,
      supabaseSynced,
      eventId: eventId || null,
      order: serializeOrderForAdapter(updated)
    });
  });

  // 7. Sync Status, Needs-Mapping List, Retry Queue & Webhook Logs
  router.get('/sync-status', (_req, res) => {
    const queueView = store.syncQueue.map(q => ({
      key: q.key,
      event: q.event,
      eventId: q.eventId,
      externalOrderId: q.externalOrderId,
      orderNumber: q.orderNumber,
      sourcePath: q.sourcePath,
      deliveryStatus: q.deliveryStatus,
      mappingStatus: q.mappingStatus,
      needsMapping: q.needsMapping,
      unmappedRetailer: q.unmappedRetailer,
      unmappedProducts: q.unmappedProducts,
      attempts: q.attempts,
      maxAttempts: q.maxAttempts,
      lastAttemptAt: q.lastAttemptAt || null,
      nextRetryAt: q.nextRetryAt || null,
      lastStatusCode: q.lastStatusCode || null,
      lastError: q.lastError || null,
      duplicateDetected: Boolean(q.duplicateDetected),
      updatedAt: q.updatedAt
    }));

    res.json({
      businessId: getConfiguredBusinessId(),
      summary: {
        total: queueView.length,
        synced: queueView.filter(q => q.deliveryStatus === 'synced').length,
        pendingRetry: queueView.filter(q => q.deliveryStatus === 'pending_retry').length,
        failed: queueView.filter(q => q.deliveryStatus === 'failed').length,
        needsMapping: queueView.filter(q => q.needsMapping).length
      },
      retailerMappingsCount: store.retailerMappings.length,
      productMappingsCount: store.productMappings.length,
      queue: queueView
    });
  });

  router.post('/webhooks/dispatch-order', async (req, res) => {
    const orderId = String(req.body?.orderId || '').trim();
    const eventType = req.body?.event === 'order.status_updated' ? 'order.status_updated' : 'order.created';
    if (!orderId) {
      return res.status(400).json({ error: 'orderId is required.' });
    }
    const order = await fetchOrderByIdAuthoritative(orderId, supabaseAdminServer || supabaseServer);
    if (!order) {
      return res.status(404).json({ error: 'Order not found.' });
    }
    const result = await dispatchApnaBillBookWebhook(
      eventType,
      order,
      { manualDispatch: true },
      { sourcePath: 'manual' }
    );
    res.status(result.sent ? 200 : result.skipped ? 503 : 502).json(result);
  });

  router.post('/webhooks/retry-pending', async (req, res) => {
    const targetOrderId = String(req.body?.orderId || '').trim();
    if (targetOrderId) {
      const entry = store.syncQueue.find(q => q.externalOrderId === targetOrderId || q.orderNumber === targetOrderId);
      if (!entry) {
        return res.status(404).json({ error: 'No sync queue record found for this orderId.' });
      }
      const result = await dispatchApnaBillBookWebhook(
        entry.event,
        entry.orderSnapshot,
        { manualRetry: true },
        { sourcePath: entry.sourcePath }
      );
      return res.status(result.sent ? 200 : 502).json(result);
    }

    const summary = await processDueRetries(true);
    res.json({ success: true, ...summary });
  });

  router.post('/webhooks/test', async (_req, res) => {
    const result = await dispatchApnaBillBookWebhook('integration.test', null, {
      message: 'Apna Store live webhook connectivity check'
    });
    res.status(result.sent ? 200 : result.skipped ? 503 : 502).json(result);
  });

  router.get('/webhooks/logs', (_req, res) => {
    res.json({
      total: store.webhookLogs.length,
      data: store.webhookLogs
    });
  });

  return router;
}

const BILLBOOK_STAGE_TO_ORDER_STATUS: Record<string, OrderStatus> = {
  APPROVED: 'confirmed',
  REJECTED: 'cancelled',
  INVOICED: 'packed',
  OUT_FOR_DELIVERY: 'dispatched',
  DELIVERED: 'delivered'
};

function upsertSyncedBillBookProducts(payload: any): {
  upserted: number;
  created: number;
  updated: number;
  deactivated: number;
  totalActive: number;
  syncVersion: number | string | null;
} {
  const incomingList: any[] = Array.isArray(payload?.products) ? payload.products : [];
  const isFullSync = Boolean(payload?.fullSync === true || payload?.event === 'inventory.full_sync');
  const syncVersion = payload?.syncVersion ?? payload?.versionMs ?? null;
  const syncedAt = typeof payload?.syncedAt === 'string' && payload.syncedAt.trim()
    ? payload.syncedAt.trim()
    : new Date().toISOString();

  // Work off existing DB + previously synced Bill Book products
  const existingPool = [...db.getProducts()];
  const existingSyncedById = new Map<string, Product>();
  for (const sp of store.syncedProducts) {
    existingSyncedById.set(sp.id, sp);
    if (!existingPool.some(p => p.id === sp.id)) {
      existingPool.push(sp);
    }
  }

  let created = 0;
  let updated = 0;
  let deactivated = 0;
  const seenSyncedIds = new Set<string>();
  const nextSyncedMap = new Map<string, Product>(existingSyncedById);

  for (const raw of incomingList) {
    if (!raw || typeof raw !== 'object') continue;
    const rawBbId = raw.billBookProductId ?? raw.bill_book_product_id ?? raw.productId ?? raw.id;
    if (rawBbId === undefined || rawBbId === null || String(rawBbId).trim() === '') continue;
    const bbIdStr = String(rawBbId).trim();
    const skuClean = String(raw.sku ?? '').trim();
    const skuLower = skuClean.toLowerCase();

    // Priority match: 1) billBookProductId  2) externalId  3) exact sku
    let existing = existingPool.find(
      p => p.billBookProductId !== undefined && p.billBookProductId !== null && String(p.billBookProductId).trim() === bbIdStr
    );
    if (!existing) {
      existing = existingPool.find(
        p => (p.externalId !== undefined && String(p.externalId).trim() === bbIdStr) || p.id === bbIdStr || p.id === `bb_${bbIdStr}`
      );
    }
    if (!existing && skuLower) {
      existing = existingPool.find(
        p => p.sku && p.sku.trim().toLowerCase() === skuLower
      );
    }

    const isExisting = Boolean(existing);
    const id = existing?.id || `bb_${bbIdStr}`;
    const ppcRaw = Number(raw.unitConversion ?? raw.piecesPerCase ?? existing?.piecesPerCase ?? 1);
    const ppc = Number.isFinite(ppcRaw) && ppcRaw > 0 ? Math.max(1, Math.round(ppcRaw)) : 1;

    const physicalStockRaw = raw.physicalStock;
    const reservedStockRaw = raw.reservedStock;
    const hasPhysical = physicalStockRaw !== undefined && physicalStockRaw !== null && Number.isFinite(Number(physicalStockRaw));
    const hasReserved = reservedStockRaw !== undefined && reservedStockRaw !== null && Number.isFinite(Number(reservedStockRaw));
    const physicalStock = hasPhysical ? Math.max(0, Number(physicalStockRaw)) : existing?.physicalStock;
    const reservedStock = hasReserved ? Math.max(0, Number(reservedStockRaw)) : existing?.reservedStock;

    // Available stock strictly reflects Physical - Reserved when available
    const explicitAvail = raw.availableStock ?? raw.stock;
    const hasExplicitAvail = explicitAvail !== undefined && explicitAvail !== null && explicitAvail !== '' && Number.isFinite(Number(explicitAvail));
    const availableStock = hasExplicitAvail
      ? Math.max(0, Number(explicitAvail))
      : hasPhysical
        ? Math.max(0, Number(physicalStock) - Number(reservedStock || 0))
        : existing?.availableStock;

    const isActive = typeof raw.isActive === 'boolean' ? raw.isActive : (existing?.isActive ?? true);
    const rawAvailability = typeof raw.availability === 'string' ? raw.availability.trim().toLowerCase() : undefined;
    const inStock = !isActive
      ? false
      : rawAvailability === 'out_of_stock' || rawAvailability === 'unavailable'
        ? false
        : typeof availableStock === 'number'
          ? availableStock > 0
          : typeof raw.inStock === 'boolean'
            ? raw.inStock
            : true;

    const availability = !isActive
      ? 'unavailable'
      : rawAvailability || (inStock ? 'in_stock' : 'out_of_stock');

    const minStock = raw.minStock !== undefined && raw.minStock !== null && Number.isFinite(Number(raw.minStock))
      ? Math.max(0, Number(raw.minStock))
      : existing?.minStock;
    const lowStock = !isActive
      ? false
      : typeof raw.lowStock === 'boolean'
        ? raw.lowStock
        : typeof availableStock === 'number' && typeof minStock === 'number'
          ? availableStock > 0 && availableStock <= minStock
          : undefined;

    const wholesalePrice = Number(raw.salePrice ?? raw.wholesalePricePiece ?? existing?.wholesalePricePiece ?? 0) || 0;
    const mrpPiece = Number(raw.mrp ?? raw.mrpPiece ?? existing?.mrpPiece ?? wholesalePrice) || wholesalePrice;
    const gstRate = raw.gstRate !== undefined && raw.gstRate !== null && Number.isFinite(Number(raw.gstRate))
      ? Math.max(0, Number(raw.gstRate))
      : (existing?.gstRate ?? 0);

    const candidateSigned = typeof raw.signedImageUrl === 'string' ? raw.signedImageUrl.trim() : '';
    const candidateImg = typeof raw.imageUrl === 'string' ? raw.imageUrl.trim() : '';
    const chosenImg = raw.hasImage === false
      ? ''
      : (candidateSigned && isSafeImageUrl(candidateSigned))
        ? candidateSigned
        : (candidateImg && isSafeImageUrl(candidateImg))
          ? candidateImg
          : (existing?.imageUrl || '');

    const hasNumericAvail = typeof availableStock === 'number';
    const currentStockCases = hasNumericAvail
      ? Math.floor(availableStock / ppc)
      : (isActive ? (existing?.currentStockCases ?? 0) : 0);
    const currentStockLoosePcs = hasNumericAvail
      ? availableStock % ppc
      : 0;

    const merged: Product = {
      ...(existing || {
        batches: [],
        reorderLevelCases: 0
      }),
      id,
      billBookProductId: rawBbId,
      externalId: bbIdStr,
      name: String(raw.name ?? existing?.name ?? 'Product').trim(),
      brand: String(raw.brand ?? existing?.brand ?? 'General').trim() || 'General',
      category: mapBillBookCategory(raw.category ?? existing?.category),
      sku: skuClean || existing?.sku || `BB-${bbIdStr}`,
      barcode: raw.barcode !== undefined ? (String(raw.barcode || '').trim() || undefined) : existing?.barcode,
      hsnCode: String(raw.hsnSac ?? raw.hsnCode ?? existing?.hsnCode ?? '').trim(),
      unit: normalizeUnitCode(raw.unit ?? existing?.unit ?? 'PCS'),
      secondaryUnit: raw.secondaryUnit !== undefined ? (String(raw.secondaryUnit || '').trim() || undefined) : existing?.secondaryUnit,
      unitConversion: Number.isFinite(Number(raw.unitConversion)) ? Number(raw.unitConversion) : existing?.unitConversion,
      piecesPerCase: ppc,
      wholesalePricePiece: +wholesalePrice.toFixed(2),
      mrpPiece: +mrpPiece.toFixed(2),
      casePrice: +(wholesalePrice * ppc).toFixed(2),
      gstRate,
      imageUrl: chosenImg,
      signedImageUrl: candidateSigned && isSafeImageUrl(candidateSigned) ? candidateSigned : undefined,
      hasImage: typeof raw.hasImage === 'boolean' ? raw.hasImage : Boolean(chosenImg),
      isActive,
      inStock,
      availability,
      availableStock,
      physicalStock,
      reservedStock,
      minStock,
      lowStock,
      currentStockCases,
      currentStockLoosePcs,
      reorderLevelCases: typeof minStock === 'number' ? Math.floor(minStock / ppc) : (existing?.reorderLevelCases ?? 0),
      stockSharingEnabled: hasNumericAvail ? true : existing?.stockSharingEnabled,
      versionMs: Number.isFinite(Number(raw.versionMs)) ? Number(raw.versionMs) : existing?.versionMs,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : syncedAt,
      catalogSource: 'apna_billbook',
      batches: existing?.batches || []
    };

    const saved = db.saveProduct(merged);
    // Keep synced snapshot AND matching pool up to date to prevent duplicates inside same batch
    const poolIdx = existingPool.findIndex(p => p.id === saved.id);
    if (poolIdx >= 0) existingPool[poolIdx] = saved;
    else existingPool.push(saved);

    nextSyncedMap.set(saved.id, saved);
    seenSyncedIds.add(saved.id);

    if (isExisting) updated++;
    else created++;
    if (!isActive) deactivated++;
  }

  // On full sync, mark previously Bill Book-synced items omitted from payload as inactive (never delete rows!)
  if (isFullSync) {
    for (const [spId, sp] of nextSyncedMap.entries()) {
      if (!seenSyncedIds.has(spId) && sp.isActive !== false) {
        const hidden: Product = {
          ...sp,
          isActive: false,
          inStock: false,
          availability: 'unavailable',
          availableStock: 0,
          currentStockCases: 0,
          currentStockLoosePcs: 0,
          updatedAt: syncedAt
        };
        db.saveProduct(hidden);
        nextSyncedMap.set(spId, hidden);
        deactivated++;
      }
    }
  }

  const nextSyncedProducts = Array.from(nextSyncedMap.values());
  store.syncedProducts = nextSyncedProducts;
  if (Array.isArray(payload?.categories)) {
    store.syncedCategories = payload.categories
      .map((c: any) => String(c || '').trim())
      .filter(Boolean);
  }
  if (syncVersion !== null) {
    store.lastCatalogSyncVersion = syncVersion;
  }
  store.lastCatalogSyncedAt = syncedAt;
  persistStore();

  // Refresh in-memory catalog cache immediately so GET /api/products reflects pushed data without delay
  catalogCache = {
    fetchedAt: Date.now(),
    businessId: getConfiguredBusinessId(),
    products: nextSyncedProducts
  };

  return {
    upserted: created + updated,
    created,
    updated,
    deactivated,
    totalActive: nextSyncedProducts.filter(p => p.isActive !== false).length,
    syncVersion
  };
}

export function createApnaBillBookV1Router(options: ApnaBillBookRouterOptions) {
  const router = express.Router();
  const { supabaseServer, supabaseAdminServer } = options;

  router.use((req, res, next) => {
    const allowedList = (process.env.APNA_BILLBOOK_ALLOWED_ORIGINS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const origin = req.headers.origin;
    if (origin && allowedList.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else {
      res.removeHeader('Access-Control-Allow-Origin');
      res.removeHeader('Access-Control-Allow-Credentials');
    }
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-API-Key, X-Apna-Store-Signature, X-Apna-Signature, X-Apna-Timestamp, X-Apna-Event-Id, X-Business-Id, Idempotency-Key'
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // 1. Health endpoint required by Apna Bill Book Test Connection
  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'Apna Store',
      integration: 'apna-bill-book',
      businessId: getConfiguredBusinessId(),
      configured: {
        apiKey: Boolean(getConfiguredApiKey()),
        webhookSecret: Boolean(getConfiguredWebhookSecret()),
        webhookUrl: Boolean(getConfiguredWebhookUrl())
      },
      lastCatalogSyncVersion: store.lastCatalogSyncVersion ?? null,
      lastCatalogSyncedAt: store.lastCatalogSyncedAt ?? null,
      syncedProductsCount: store.syncedProducts.length,
      timestamp: new Date().toISOString()
    });
  });

  // 2. Catalog Sync Receiver: POST /api/v1/sync/catalog (alias: /api/v1/webhooks/billbook)
  const handleCatalogSync = (req: RawBodyRequest, res: Response) => {
    const auth = verifyInboundSyncSignature(req);
    if ('error' in auth) {
      return res.status(auth.status).json({ ok: false, code: auth.code, error: auth.error });
    }

    const body = req.body || {};
    const event = String(body.event || 'inventory.delta').trim();
    const eventId = String(req.headers['x-apna-event-id'] || req.headers['idempotency-key'] || body.eventId || '').trim();
    const incomingVersion = body.syncVersion ?? body.versionMs ?? null;

    if (eventId) {
      const dup = store.processedSyncEvents.find(e => e.eventId === eventId);
      if (dup) {
        return res.status(200).json({
          ok: true,
          duplicate: true,
          eventId,
          event: dup.event,
          processedAt: dup.processedAt
        });
      }
    }

    if (
      incomingVersion !== null &&
      store.lastCatalogSyncVersion !== null &&
      compareSyncVersions(incomingVersion, store.lastCatalogSyncVersion) < 0
    ) {
      return res.status(200).json({
        ok: true,
        accepted: false,
        rejected: true,
        stale: true,
        reason: 'stale_sync_version',
        incomingSyncVersion: incomingVersion,
        storedSyncVersion: store.lastCatalogSyncVersion
      });
    }

    if (!Array.isArray(body.products)) {
      return res.status(400).json({
        ok: false,
        code: 'INVALID_PAYLOAD',
        error: 'Payload must contain a "products" array.'
      });
    }

    const result = upsertSyncedBillBookProducts(body);
    recordProcessedSyncEvent(eventId, event, incomingVersion);
    persistStore();

    recordWebhookLog({
      direction: 'inbound',
      event,
      eventId: eventId || `sync_cat_${Date.now()}`,
      businessId: String(body.businessId ?? getConfiguredBusinessId()),
      target: 'apna_store_v1_catalog',
      statusCode: 200,
      success: true
    });

    return res.status(200).json({
      ok: true,
      accepted: true,
      duplicate: false,
      event,
      eventId: eventId || null,
      signatureScheme: auth.scheme,
      ...result
    });
  };

  router.post('/sync/catalog', handleCatalogSync);
  router.post('/webhooks/billbook', handleCatalogSync);

  // 3. Order Status Sync Receiver: POST /api/v1/sync/order-status (alias: /api/v1/orders/status-webhook)
  const handleOrderStatusSync = async (req: RawBodyRequest, res: Response) => {
    const auth = verifyInboundSyncSignature(req);
    if ('error' in auth) {
      return res.status(auth.status).json({ ok: false, code: auth.code, error: auth.error });
    }

    const body = req.body || {};
    const event = String(body.event || 'order.status_updated').trim();
    const eventId = String(req.headers['x-apna-event-id'] || req.headers['idempotency-key'] || body.eventId || '').trim();
    const externalOrderId = String(body.externalOrderId || body.orderId || '').trim();
    const orderNumber = String(body.orderNumber || '').trim();
    const rawStage = String(body.stage || '').trim().toUpperCase();
    const incomingVersion = body.syncVersion ?? body.updatedAt ?? null;

    if (!externalOrderId && !orderNumber) {
      return res.status(400).json({
        ok: false,
        code: 'MISSING_ORDER_ID',
        error: 'externalOrderId or orderNumber is required.'
      });
    }

    const mappedStatus = BILLBOOK_STAGE_TO_ORDER_STATUS[rawStage];
    if (!mappedStatus) {
      return res.status(400).json({
        ok: false,
        code: 'INVALID_STAGE',
        error: `Invalid stage "${rawStage}".`,
        allowedStages: Object.keys(BILLBOOK_STAGE_TO_ORDER_STATUS)
      });
    }

    if (eventId) {
      const dup = store.processedSyncEvents.find(e => e.eventId === eventId);
      if (dup) {
        return res.status(200).json({
          ok: true,
          duplicate: true,
          eventId,
          event: dup.event,
          processedAt: dup.processedAt
        });
      }
    }

    const versionKey = externalOrderId || orderNumber;
    const storedVersion = store.orderSyncVersions[versionKey];
    if (
      incomingVersion !== null &&
      storedVersion !== undefined &&
      compareSyncVersions(incomingVersion, storedVersion) < 0
    ) {
      return res.status(200).json({
        ok: true,
        accepted: false,
        rejected: true,
        stale: true,
        reason: 'stale_sync_version',
        externalOrderId: versionKey,
        incomingSyncVersion: incomingVersion,
        storedSyncVersion: storedVersion
      });
    }

    let targetOrder = (externalOrderId ? db.getOrderById(externalOrderId) : undefined)
      || (orderNumber ? db.getOrders().find(o => o.orderNumber === orderNumber || o.id === orderNumber) : undefined);

    if (!targetOrder && (supabaseAdminServer || supabaseServer)) {
      const fetched = await fetchOrderByIdAuthoritative(externalOrderId || orderNumber, supabaseAdminServer || supabaseServer);
      if (fetched) {
        targetOrder = db.saveOrder(fetched);
      }
    }

    if (!targetOrder) {
      return res.status(404).json({
        ok: false,
        code: 'ORDER_NOT_FOUND',
        error: `Order "${externalOrderId || orderNumber}" not found in Apna Store.`
      });
    }

    const extra: Partial<Order> = {
      billBookStage: rawStage
    };
    if (orderNumber) extra.billBookOrderNumber = orderNumber.slice(0, 80);
    if (typeof body.invoiceNumber === 'string' && body.invoiceNumber.trim()) {
      extra.invoiceNumber = body.invoiceNumber.trim().slice(0, 80);
    }
    if (typeof body.rejectionReason === 'string' && body.rejectionReason.trim()) {
      extra.rejectionReason = body.rejectionReason.trim().slice(0, 400);
    }
    if (body.grandTotal !== undefined && body.grandTotal !== null && Number.isFinite(Number(body.grandTotal))) {
      extra.grandTotal = Math.max(0, Number(body.grandTotal));
    }
    if (typeof body.updatedAt === 'string' && body.updatedAt.trim()) {
      extra.billBookUpdatedAt = body.updatedAt.trim();
    }
    if (incomingVersion !== null) {
      extra.billBookSyncVersion = incomingVersion;
    }

    // Never modifies stock — updates retailer order status metadata only
    const updated = db.updateOrderStatus(targetOrder.id, mappedStatus, extra);
    if (!updated) {
      return res.status(500).json({ ok: false, error: 'Failed to update order status.' });
    }

    const sbClient = supabaseAdminServer || supabaseServer;
    let supabaseSynced = false;
    if (sbClient) {
      try {
        const updatePayload: Record<string, unknown> = { status: mappedStatus };
        if (extra.invoiceNumber) updatePayload.invoice_number = extra.invoiceNumber;
        if (mappedStatus === 'delivered' && updated.deliveredAt) {
          updatePayload.delivered_at = updated.deliveredAt;
        }
        const { error } = await sbClient.from('orders').update(updatePayload).eq('id', updated.id);
        supabaseSynced = !error;
      } catch {
        supabaseSynced = false;
      }
    }

    if (incomingVersion !== null) {
      store.orderSyncVersions[versionKey] = incomingVersion;
      store.orderSyncVersions[updated.id] = incomingVersion;
    }
    recordProcessedSyncEvent(eventId, event, incomingVersion);
    persistStore();

    recordWebhookLog({
      direction: 'inbound',
      event,
      eventId: eventId || `sync_ord_${Date.now()}`,
      externalOrderId: updated.id,
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      businessId: String(body.businessId ?? getConfiguredBusinessId()),
      target: 'apna_store_v1_order_status',
      statusCode: 200,
      success: true
    });

    return res.status(200).json({
      ok: true,
      accepted: true,
      duplicate: false,
      supabaseSynced,
      signatureScheme: auth.scheme,
      externalOrderId: updated.id,
      stage: rawStage,
      status: updated.status,
      invoiceNumber: updated.invoiceNumber || null,
      rejectionReason: updated.rejectionReason || null,
      stockModified: false,
      syncVersion: incomingVersion
    });
  };

  router.post('/sync/order-status', handleOrderStatusSync);
  router.post('/orders/status-webhook', handleOrderStatusSync);

  return router;
}
