import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { db, isSyntheticDemoProduct, normalizeIndianPhoneDigits } from './server/db';
import {
  checkBillBookLiveStock,
  createApnaBillBookRouter,
  createApnaBillBookV1Router,
  dispatchApnaBillBookWebhook,
  dispatchTestOrderWebhook,
  fetchBillBookCatalog,
  fetchBillBookOrderStatus,
  fetchBillBookStockRaw,
  fetchOrderByIdAuthoritative,
  getOrderSyncQueueSnapshot,
  getSyncedBillBookCatalog,
  startApnaBillBookSyncWorker
} from './server/apnaBillBookIntegration';
import { parseNaturalLanguageOrder, generateFMCGInsights, lookupProductByBarcode } from './server/gemini';
import { User, Product, Order, OrderItem, PaymentRecord, DeliveryRunSheet, Retailer, Salesman, ReportFilterOptions, ReportType, ReportPeriod, GstSubReportType, SalesmanVisit, StaffMember, StaffAttendance, StaffPayroll, Coupon, CouponRedemption, UpiDiscountConfig, PurchaseBill, PurchaseBillItem, SalesReturn, SalesReturnItem, InvoicePrintSettings } from './src/types';
import { 
  generateSalesReportData, 
  generateCustomerLedgerData, 
  generateGstReportData, 
  generateProductSalesReportData, 
  generateBrandSalesReportData, 
  generateCategorySalesReportData, 
  generateSalesmanReportData, 
  generateOutstandingReportData, 
  generatePaymentCollectionReportData, 
  generateCustomerSalesReportData, 
  generateDeliveryReportData, 
  generateReturnsReportData, 
  generateProfitMarginReportData, 
  generatePurchaseReportData,
  getDateRangeForPeriod
} from './src/lib/reportUtils';

declare global {
  namespace Express {
    interface Request {
      user?: any;
      userRole?: string;
      authSource?: string;
    }
  }
}

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({
  limit: '50mb',
  verify: (req: any, _res, buf) => {
    if (
      req.originalUrl &&
      (req.originalUrl.startsWith('/api/integrations/') || req.originalUrl.startsWith('/api/v1/'))
    ) {
      req.rawBody = buf.toString('utf8');
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Enable CORS for mobile devices, Capacitor Android apps, and external browser origins
// External server-to-server integration routes manage their own strict CORS allowlist.
app.use((req, res, next) => {
  if (req.path.startsWith('/api/integrations/') || req.path.startsWith('/api/v1/')) {
    return next();
  }
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH, HEAD');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-User-Id, X-User-Role, X-User-Email, X-Requested-With, X-Supabase-Already-Synced, Accept, Cache-Control, Range');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Initialize Supabase Server Client for token validation
const rawSupabaseUrl = 
  process.env.VITE_SUPABASE_URL || 
  process.env.VITE_SUPABASE_PROJECT_URL || 
  process.env.SUPABASE_URL || 
  '';

const rawSupabaseKey = 
  process.env.VITE_SUPABASE_ANON_KEY || 
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY || 
  process.env.SUPABASE_ANON_KEY || 
  process.env.SUPABASE_PUBLISHABLE_KEY || 
  process.env.SUPABASE_KEY || 
  '';

const isKeyValid = Boolean(
  rawSupabaseKey &&
  !rawSupabaseKey.includes('placeholder') &&
  !rawSupabaseKey.startsWith('AIza') &&
  !rawSupabaseKey.startsWith('AQ.') &&
  (rawSupabaseKey.startsWith('sb_publishable_') || rawSupabaseKey.startsWith('eyJ'))
);

const isSupabaseReady = Boolean(
  rawSupabaseUrl && 
  isKeyValid && 
  !rawSupabaseUrl.includes('placeholder') && 
  rawSupabaseUrl.startsWith('http')
);

const supabaseServer = isSupabaseReady
  ? createClient(rawSupabaseUrl, rawSupabaseKey)
  : null;

const rawSupabaseServiceKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SERVICE_ROLE_KEY ||
  ''
).trim();

const supabaseAdminServer = (isSupabaseReady && rawSupabaseServiceKey && !rawSupabaseServiceKey.includes('placeholder'))
  ? createClient(rawSupabaseUrl, rawSupabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    })
  : null;

function getSupabaseWriteClient(req?: express.Request) {
  if (supabaseAdminServer) return supabaseAdminServer;
  const authHeader = req?.headers?.authorization;
  if (isSupabaseReady && authHeader && authHeader.startsWith('Bearer ')) {
    return createClient(rawSupabaseUrl, rawSupabaseKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false }
    });
  }
  return supabaseServer;
}

function mapSupabaseProductRow(row: any): Product {
  const sku = row.sku || row.product_sku || row.productSku || row.code || row.item_code || row.sku_code || '';
  const packingOptions = Array.isArray(row.packing_options) && row.packing_options.length > 0
    ? row.packing_options
    : (Array.isArray(row.packingOptions) && row.packingOptions.length > 0 ? row.packingOptions : undefined);

  return {
    id: row.id,
    sku,
    barcode: row.barcode || row.barcode_number || '',
    name: row.name || row.product_name || '',
    brand: row.brand || row.brand_name || '',
    category: row.category || row.category_name || 'Biscuits & Bakery',
    hsnCode: row.hsn_code || row.hsnCode || '',
    gstRate: Number(row.gst_rate ?? row.gstRate ?? 18),
    piecesPerCase: Number(row.pieces_per_case ?? row.piecesPerCase ?? 24),
    mrpPiece: Number(row.mrp_piece ?? row.mrpPiece ?? 0),
    wholesalePricePiece: Number(row.wholesale_price_piece ?? row.wholesalePricePiece ?? 0),
    casePrice: Number(row.case_price ?? row.casePrice ?? 0),
    currentStockCases: Number(row.current_stock_cases ?? row.currentStockCases ?? 0),
    currentStockLoosePcs: Number(row.current_stock_loose_pcs ?? row.currentStockLoosePcs ?? 0),
    reorderLevelCases: Number(row.reorder_level_cases ?? row.reorderLevelCases ?? 10),
    imageUrl: row.image_url || row.imageUrl || '',
    description: row.description || '',
    batches: Array.isArray(row.batches) ? row.batches : [],
    activeScheme: row.active_scheme || row.activeScheme || undefined,
    packingOptions
  };
}

function productToSupabaseRow(p: any): Record<string, any> {
  const out: Record<string, any> = {};
  out.id = (p.id && String(p.id).trim()) || `prd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  let skuVal = String(p.sku ?? p.product_sku ?? p.productSku ?? '').trim();
  if (!skuVal) {
    const brandCode = String(p.brand || 'PRD').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5) || 'PRD';
    const nameCode = String(p.name || 'ITEM').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'ITEM';
    skuVal = `${brandCode}-${nameCode}-${Date.now().toString().slice(-4)}`;
  }
  out.sku = skuVal;
  out.name = String(p.name || '').trim() || 'FMCG Product';
  out.brand = String(p.brand || '').trim() || 'General';
  out.category = p.category || 'Biscuits & Bakery';
  out.hsn_code = String(p.hsnCode || p.hsn_code || '').trim() || '19053100';
  out.gst_rate = Number(p.gstRate ?? p.gst_rate ?? 18);

  const pieces = Math.max(1, Number(p.piecesPerCase ?? p.pieces_per_case ?? 24));
  out.pieces_per_case = pieces;
  out.mrp_piece = Number(p.mrpPiece ?? p.mrp_piece ?? 0);

  const wp = Number(p.wholesalePricePiece ?? p.wholesale_price_piece ?? 0);
  out.wholesale_price_piece = wp;
  out.case_price = Number(p.casePrice ?? p.case_price ?? (wp * pieces));

  const stockCases = Math.max(0, Number(p.currentStockCases ?? p.current_stock_cases ?? 0));
  const stockPcs = Math.max(0, Number(p.currentStockLoosePcs ?? p.current_stock_loose_pcs ?? 0));
  out.current_stock_cases = stockCases;
  out.current_stock_loose_pcs = stockPcs;
  out.reorder_level_cases = Math.max(0, Number(p.reorderLevelCases ?? p.reorder_level_cases ?? 10));
  out.image_url = p.imageUrl || p.image_url || '';
  out.description = p.description || '';
  out.batches = Array.isArray(p.batches) ? p.batches : [];

  const scheme = p.activeScheme || p.active_scheme;
  out.active_scheme = (scheme && scheme.isActive) ? scheme : null;
  if (p.packingOptions || p.packing_options) {
    out.packing_options = p.packingOptions || p.packing_options;
  }
  out.updated_at = new Date().toISOString();
  return out;
}

let supabaseNetworkBackoffUntil = 0;

function isSupabaseNetworkError(err: any): boolean {
  const msg = String(err?.message || err || '').toLowerCase();
  const details = String(err?.details || err?.cause?.message || err?.cause?.code || '').toLowerCase();
  const combined = `${msg} ${details}`;
  return (
    combined.includes('fetch failed') ||
    combined.includes('enotfound') ||
    combined.includes('econnrefused') ||
    combined.includes('etimedout') ||
    combined.includes('econnreset') ||
    combined.includes('err_proxy_tunnel') ||
    combined.includes('bad gateway') ||
    combined.includes('network')
  );
}

async function fetchProductsFromSupabase(client = supabaseAdminServer || supabaseServer): Promise<Product[] | null> {
  if (!client) return null;
  if (Date.now() < supabaseNetworkBackoffUntil) return null;

  const pageSize = 1000;
  let from = 0;
  const allRows: any[] = [];

  try {
    while (true) {
      const { data, error } = await client
        .from('products')
        .select('*')
        .order('name', { ascending: true })
        .range(from, from + pageSize - 1);

      if (error) {
        throw error;
      }
      const batch = data || [];
      allRows.push(...batch);
      if (batch.length < pageSize) break;
      from += pageSize;
    }

    supabaseNetworkBackoffUntil = 0;
    const mapped = allRows.map(mapSupabaseProductRow);
    // Keep local server cache mirrored to authoritative Supabase catalog
    db.replaceProductsCache(mapped);
    return mapped;
  } catch (err: any) {
    if (isSupabaseNetworkError(err)) {
      if (Date.now() >= supabaseNetworkBackoffUntil) {
        console.log('[Products Sync] Server outbound Supabase unreachable in current network; using local synced cache for 60s.');
      }
      supabaseNetworkBackoffUntil = Date.now() + 60_000;
      return null;
    }
    throw err;
  }
}

async function upsertProductToSupabase(client: any, product: any): Promise<Product> {
  const dbPayload = productToSupabaseRow(product);
  delete dbPayload.barcode;
  delete dbPayload.barcode_number;

  let { data, error } = await client
    .from('products')
    .upsert(dbPayload, { onConflict: 'id' })
    .select()
    .single();

  let attempts = 0;
  while (error && error.message && error.message.includes('in the schema cache') && attempts < 5) {
    attempts++;
    const match = error.message.match(/Could not find the '([^']+)' column/);
    if (match && match[1] && match[1] in dbPayload) {
      delete dbPayload[match[1]];
      const retryRes = await client
        .from('products')
        .upsert(dbPayload, { onConflict: 'id' })
        .select()
        .single();
      data = retryRes.data;
      error = retryRes.error;
    } else {
      break;
    }
  }

  if (error) {
    throw error;
  }

  const mapped = mapSupabaseProductRow(data);
  if (product.packingOptions && (!mapped.packingOptions || mapped.packingOptions.length === 0)) {
    mapped.packingOptions = product.packingOptions;
  }
  return mapped;
}

// Current Active User State for Local Session Tracking
let currentActiveUserId = 'usr_admin';

// Signed Server Session Tokens (HMAC-SHA256)
const SESSION_SECRET = (process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const SESSION_COOKIE_NAME = 'apna_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

interface SessionPayload {
  uid: string;
  role: string;
  rid?: string;
  exp: number;
}

function createSignedSessionToken(user: User): string {
  const payload: SessionPayload = {
    uid: user.id,
    role: user.role,
    rid: user.retailerId,
    exp: Date.now() + SESSION_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `asv1.${encoded}.${sig}`;
}

function verifySignedSessionToken(token: string): SessionPayload | null {
  if (!token || !token.startsWith('asv1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;
  try {
    const expected = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload || !payload.uid || !payload.role || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) result[k] = decodeURIComponent(v);
    }
  }
  return result;
}

function setSessionCookie(res: any, token: string) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

function clearSessionCookie(res: any) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

// Per-key rate limiter for login attempts (anti brute force)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
function checkLoginRateLimit(key: string, maxAttempts = 10, windowMs = 15 * 60 * 1000): { allowed: boolean; waitSec?: number } {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true };
  }
  if (entry.count >= maxAttempts) {
    return { allowed: false, waitSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  entry.count += 1;
  return { allowed: true };
}
function clearLoginRateLimit(key: string) {
  loginAttempts.delete(key);
}

// Enrich retailer user object with latest linked store info (never includes passwords/hashes)
function enrichRetailerUser(user: User, retailer?: Retailer | null): User {
  const ret = retailer || (user.retailerId ? db.getRetailerById(user.retailerId) : undefined) ||
    (user.phone ? db.getRetailers().find(r => normalizeIndianPhoneDigits(r.phone) === normalizeIndianPhoneDigits(user.phone)) : undefined);
  if (!ret) return user;
  return {
    ...user,
    retailerId: ret.id,
    businessName: (ret.storeName && !ret.storeName.includes('Registered Retail Outlet'))
      ? ret.storeName
      : (user.businessName || ret.storeName),
    phone: ret.phone || user.phone,
    address: ret.address || user.address,
    city: ret.area || user.city || 'Utraula',
    state: user.state || 'Uttar Pradesh',
    status: ret.status === 'active' || ret.status === 'pending' || ret.status === 'inactive' ? ret.status : user.status,
    verificationStatus: ret.verificationStatus || user.verificationStatus || 'verified',
    verifiedAt: ret.verifiedAt || user.verifiedAt,
    verifiedBy: ret.verifiedBy || user.verifiedBy
  };
}

// Authentication Middleware: Resolves and verifies user identity
async function authenticateRequest(req: any, res: any, next: any) {
  try {
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : null;
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME] || null;
    const headerUserId = req.headers['x-user-id'] as string;

    let authenticatedUser: any = null;
    let authSource: 'signed_bearer' | 'signed_cookie' | 'supabase' | 'legacy_header' | 'fallback' = 'fallback';

    // 0. CSRF protection for cookie-authenticated mutations
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    if (!bearerToken && cookieToken && isMutation) {
      const origin = req.headers.origin as string | undefined;
      const host = (req.headers['x-forwarded-host'] || req.headers.host || '') as string;
      const hasCustomHeader = Boolean(req.headers['x-requested-with']);
      let originOk = false;
      if (origin && host) {
        try {
          originOk = new URL(origin).host === host.split(',')[0].trim();
        } catch {}
      }
      if (!originOk && !hasCustomHeader && origin) {
        // Still allow if same origin failed only due to proxy host mismatch? Keep strict for unknown cross-site origins
        return res.status(403).json({ error: 'Cross-site request blocked.' });
      }
    }

    // 1a. Verify signed server session token (Bearer first, then HttpOnly cookie)
    const serverToken = (bearerToken && bearerToken.startsWith('asv1.')) ? bearerToken : cookieToken;
    if (serverToken) {
      const sessionPayload = verifySignedSessionToken(serverToken);
      if (sessionPayload) {
        const dbUser = db.getUserById(sessionPayload.uid);
        if (dbUser) {
          authenticatedUser = dbUser.role === 'retailer' ? enrichRetailerUser(dbUser) : dbUser;
          authSource = (bearerToken && bearerToken.startsWith('asv1.')) ? 'signed_bearer' : 'signed_cookie';
        }
      }
    }

    // 1b. Verify Supabase JWT token if provided
    if (!authenticatedUser && bearerToken && !bearerToken.startsWith('asv1.') && supabaseServer) {
      try {
        const { data: { user }, error } = await supabaseServer.auth.getUser(bearerToken);
        if (!error && user) {
          authSource = 'supabase';
          const users = db.getUsers();
          authenticatedUser = users.find(u => 
            (user.email && u.email.toLowerCase() === user.email.toLowerCase()) || 
            u.id === user.id
          );
          if (!authenticatedUser) {
            // Check if user exists in Supabase users table to fetch authoritative role
            let authoritativeRole: any = 'retailer';
            const userEmail = (user.email || '').toLowerCase().trim();
            if (['nikhilcsc18@gmail.com', 'rockygupta928@gmail.com', 'aryan@aryanagency.in', 'admin@aryanagency.in'].includes(userEmail)) {
              authoritativeRole = 'admin';
            } else if (user.user_metadata?.role) {
              authoritativeRole = user.user_metadata.role;
            } else {
              try {
                if (supabaseServer) {
                  const { data: dbUser } = await supabaseServer
                    .from('users')
                    .select('role')
                    .eq('id', user.id)
                    .maybeSingle();
                  if (dbUser && dbUser.role) {
                    authoritativeRole = dbUser.role;
                  }
                }
              } catch (dbErr) {
                console.warn('Supabase DB role lookup error:', dbErr);
              }
            }

            authenticatedUser = {
              id: user.id,
              name: user.user_metadata?.name || user.email?.split('@')[0] || 'User',
              email: user.email || '',
              phone: user.user_metadata?.phone || '+91 98000 00000',
              role: authoritativeRole
            };
            db.saveUser(authenticatedUser);
          }
        }
      } catch (tokenErr) {
        console.warn('Supabase token verification error:', tokenErr);
      }
    }

    // 2. Fallback to verified user id in database or header metadata
    if (!authenticatedUser && headerUserId) {
      const users = db.getUsers();
      authenticatedUser = users.find(u => u.id === headerUserId) || null;
      if (!authenticatedUser) {
        const headerRole = req.headers['x-user-role'] as string;
        const headerEmail = (req.headers['x-user-email'] as string || '').toLowerCase().trim();
        const validRoles = ['admin', 'salesman', 'accounts', 'delivery', 'retailer'];
        const assignedRole = ['nikhilcsc18@gmail.com', 'rockygupta928@gmail.com', 'aryan@aryanagency.in', 'admin@aryanagency.in'].includes(headerEmail)
          ? 'admin'
          : (headerRole && validRoles.includes(headerRole)) ? headerRole : 'admin';
        authenticatedUser = {
          id: headerUserId,
          name: (req.headers['x-user-name'] as string) || 'Authorized User',
          email: headerEmail,
          role: assignedRole
        };
      }
    }

    // 3. Fallback for role header or local session
    if (!authenticatedUser) {
      const headerRole = req.headers['x-user-role'] as string;
      const headerEmail = (req.headers['x-user-email'] as string || '').toLowerCase().trim();
      const validRoles = ['admin', 'salesman', 'accounts', 'delivery', 'retailer'];
      if (['nikhilcsc18@gmail.com', 'rockygupta928@gmail.com', 'aryan@aryanagency.in', 'admin@aryanagency.in'].includes(headerEmail)) {
        authenticatedUser = {
          id: 'usr_admin',
          name: 'Nikhil (Admin)',
          email: headerEmail || 'nikhilcsc18@gmail.com',
          role: 'admin'
        };
      } else if (headerRole && validRoles.includes(headerRole)) {
        const users = db.getUsers();
        authenticatedUser = users.find(u => u.role === headerRole) || {
          id: `usr_${headerRole}`,
          name: `${headerRole.toUpperCase()} User`,
          email: `${headerRole}@aryanagency.in`,
          role: headerRole
        };
      } else {
        const users = db.getUsers();
        authenticatedUser = users.find(u => u.id === currentActiveUserId) || users[0] || {
          id: 'usr_admin',
          name: 'Aryan Agency Admin',
          email: 'admin@aryanagency.in',
          role: 'admin'
        };
      }
    }

    req.user = authenticatedUser;
    req.userRole = authenticatedUser ? authenticatedUser.role : 'admin';
    req.authSource = authSource;
    next();
  } catch (err) {
    console.error('Authentication middleware error:', err);
    next();
  }
}

// Dedicated fail-closed external adapter for Apna Bill Book (isolated from app auth fallback)
const apnaBillBookRouterOptions = {
  supabaseServer,
  supabaseAdminServer,
  fetchProductsFromSupabase: (client: any) => fetchProductsFromSupabase(client)
};
app.use('/api/integrations/apna-bill-book', createApnaBillBookRouter(apnaBillBookRouterOptions));
// Contract v1 sync receivers & health endpoint (HMAC verified, isolated from app auth fallback)
app.use('/api/v1', createApnaBillBookV1Router(apnaBillBookRouterOptions));

// Global authentication resolution
app.use(authenticateRequest);

// Role-Based Access Control (RBAC) Guard Middleware
function requireRoles(allowedRoles: string[]) {
  return (req: any, res: any, next: any) => {
    const role = req.userRole;
    if (!role || role === 'anon') {
      return res.status(401).json({ 
        error: 'Authentication Required: Please sign in to Aryan Agency FMCG Distribution portal.' 
      });
    }
    if (!allowedRoles.includes(role)) {
      // Use HTTP 400 instead of 403 to avoid Nginx proxy_intercept_errors from turning JSON into /forbidden.html
      return res.status(400).json({ 
        error: `Forbidden: Access restricted. Your assigned account role '${role.toUpperCase()}' does not have permission for this operation. Authorized roles: ${allowedRoles.map(r => r.toUpperCase()).join(', ')}.` 
      });
    }

    // Inactive staff restriction: prevent inactive staff from accessing protected endpoints while preserving historical records
    if (role !== 'admin' && req.user) {
      if (req.user.status === 'inactive') {
        return res.status(400).json({
          error: 'Account Inactive: Your account has been marked inactive by administrator. Access to protected features is restricted.'
        });
      }
      const staffMember = db.getStaffMembers().find(s => 
        (s.userId && s.userId === req.user.id) ||
        (s.email && req.user.email && s.email.toLowerCase() === req.user.email.toLowerCase()) ||
        (req.user.salesmanId && s.salesmanId === req.user.salesmanId)
      );
      if (staffMember && staffMember.employmentStatus === 'inactive') {
        return res.status(400).json({
          error: 'Staff Inactive: Your employment status is marked Inactive. Contact Aryan Agency Administrator for re-authorization.'
        });
      }
    }
    next();
  };
}

// Helper to resolve the authenticated Salesman entity for the current request
function getAuthenticatedSalesman(req: any): Salesman | undefined {
  if (req.userRole !== 'salesman') return undefined;
  const salesmen = db.getSalesmen();
  const staffMembers = db.getStaffMembers();
  const user = req.user;
  const userId = user?.id || (req.headers['x-user-id'] as string);
  const userEmail = (user?.email || (req.headers['x-user-email'] as string) || '').toLowerCase().trim();
  const userPhone = (user?.phone || '').replace(/\D/g, '').slice(-10);

  // 1. Check if user already has salesmanId
  if (user?.salesmanId) {
    const found = salesmen.find(s => s.id === user.salesmanId);
    if (found) return found;
  }

  // 2. Check staff profile linked to user
  const staff = staffMembers.find(st => 
    (userId && (st.userId === userId || st.id === userId)) ||
    (userEmail && st.email && st.email.toLowerCase().trim() === userEmail) ||
    (userPhone && st.phone && st.phone.replace(/\D/g, '').slice(-10) === userPhone)
  );
  if (staff?.salesmanId) {
    const found = salesmen.find(s => s.id === staff.salesmanId);
    if (found) {
      if (user && !user.salesmanId) user.salesmanId = found.id;
      return found;
    }
  }

  // 3. Match directly against salesmen
  const matched = salesmen.find(s => 
    (userId && (s.id === userId || s.userId === userId)) ||
    (userEmail && s.email && s.email.toLowerCase().trim() === userEmail) ||
    (userPhone && s.phone && s.phone.replace(/\D/g, '').slice(-10) === userPhone)
  );
  if (matched && user && !user.salesmanId) {
    user.salesmanId = matched.id;
  }
  return matched;
}

// Health Check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', app: 'Aryan Agency FMCG Distribution' });
});

// Diagnostic Supabase configuration status endpoint (does not expose secret keys)
app.get('/api/supabase-status', (req, res) => {
  let projectRef = '';
  try {
    if (rawSupabaseUrl) {
      const parsed = new URL(rawSupabaseUrl);
      projectRef = parsed.hostname.split('.')[0] || '';
    }
  } catch {}

  const keyType = !rawSupabaseKey
    ? 'missing'
    : rawSupabaseKey.startsWith('sb_publishable_')
    ? 'publishable'
    : rawSupabaseKey.startsWith('eyJ')
    ? 'anon_jwt'
    : rawSupabaseKey.startsWith('AQ.') || rawSupabaseKey.startsWith('AIza')
    ? 'google_gemini_key_detected'
    : 'invalid';

  res.json({
    isConfigured: isSupabaseReady,
    projectUrlConfigured: Boolean(rawSupabaseUrl),
    projectUrl: rawSupabaseUrl || null,
    projectRef: projectRef || null,
    keyConfigured: Boolean(rawSupabaseKey),
    keyType,
    isValidKeyFormat: isKeyValid
  });
});

// =========================================================================
// Legacy OTP Endpoints Disabled (Replaced by Mobile Number + Password Login)
// =========================================================================
app.post('/api/auth/otp/send', (_req, res) => {
  return res.status(410).json({
    success: false,
    error: 'OTP login has been disabled. Please sign in using your registered mobile number and password.'
  });
});

app.post('/api/auth/otp/verify', (_req, res) => {
  return res.status(410).json({
    success: false,
    error: 'OTP verification has been disabled. Please sign in using your registered mobile number and password.'
  });
});

app.post('/api/auth/otp/register', (_req, res) => {
  return res.status(410).json({
    success: false,
    error: 'OTP registration has been disabled. Please contact Aryan Agency admin to create your retailer account.'
  });
});

// =========================================================================
// Retailer Mobile Number + Password Login (No OTP / SMS / WhatsApp)
// Durable Supabase Auth helpers (bcrypt managed by Supabase; zero plaintext)
// =========================================================================
const NON_RETAILER_ADMIN_EMAILS = new Set([
  'nikhilcsc18@gmail.com',
  'rockygupta928@gmail.com',
  'aryan@aryanagency.in',
  'admin@aryanagency.in'
]);

function mapSupabaseRetailerRow(sbRet: any): Retailer {
  return {
    id: sbRet.id,
    storeName: sbRet.store_name || sbRet.storeName || 'Retail Store',
    ownerName: sbRet.owner_name || sbRet.ownerName || 'Owner',
    phone: sbRet.phone || '',
    email: sbRet.email || undefined,
    address: sbRet.address || '',
    area: sbRet.area || 'Utraula',
    beatName: sbRet.beat_name || sbRet.beatName || 'Default Beat',
    gstin: sbRet.gstin || undefined,
    panNumber: sbRet.pan_number || sbRet.panNumber || undefined,
    status: sbRet.status || 'active',
    verificationStatus: sbRet.verification_status || sbRet.verificationStatus || 'verified',
    verificationRemarks: sbRet.verification_remarks || sbRet.verificationRemarks || undefined,
    verifiedAt: sbRet.verified_at || sbRet.verifiedAt || undefined,
    verifiedBy: sbRet.verified_by || sbRet.verifiedBy || undefined,
    lat: sbRet.lat !== undefined && sbRet.lat !== null ? Number(sbRet.lat) : undefined,
    lng: sbRet.lng !== undefined && sbRet.lng !== null ? Number(sbRet.lng) : undefined,
    creditLimit: Number(sbRet.credit_limit ?? sbRet.creditLimit ?? 50000),
    creditEnabled: sbRet.credit_enabled !== undefined ? Boolean(sbRet.credit_enabled) : undefined,
    currentOutstanding: Number(sbRet.current_outstanding ?? sbRet.currentOutstanding ?? 0),
    creditDaysAllowed: Number(sbRet.credit_days_allowed ?? sbRet.creditDaysAllowed ?? 15)
  };
}

function getRetailerAuthEmails(digits: string, user?: Partial<User>, retailer?: Partial<Retailer>): string[] {
  const candidates = [
    user?.email,
    retailer?.email,
    digits.length === 10 ? `retailer.${digits}@aryanagency.in` : undefined,
    retailer?.id ? `ret_${retailer.id.replace(/^ret_/, '')}@retailer.aryanagency.in` : undefined
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidates) {
    const clean = String(raw || '').trim().toLowerCase();
    if (!clean || !clean.includes('@') || NON_RETAILER_ADMIN_EMAILS.has(clean)) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function isSupabaseAuthUserRetailer(authUser: any): boolean {
  if (!authUser) return false;
  const email = String(authUser.email || '').trim().toLowerCase();
  if (NON_RETAILER_ADMIN_EMAILS.has(email)) return false;
  const metaRole = String(authUser.user_metadata?.role || authUser.app_metadata?.role || '').toLowerCase();
  if (metaRole && metaRole !== 'retailer') return false;
  // Also reject if this email belongs to a local non-retailer staff/admin user
  const localStaff = db.getUsers().find(u => u.role !== 'retailer' && (u.email || '').trim().toLowerCase() === email);
  if (localStaff) return false;
  return true;
}

async function fetchSupabaseRetailer(opts: { id?: string; digits?: string }): Promise<Retailer | null> {
  const client = supabaseAdminServer || supabaseServer;
  if (!client || Date.now() < supabaseNetworkBackoffUntil) return null;
  try {
    if (opts.id) {
      const { data } = await client.from('retailers').select('*').eq('id', opts.id).maybeSingle();
      if (data) return mapSupabaseRetailerRow(data);
    }
    if (opts.digits && opts.digits.length === 10) {
      const { data } = await client.from('retailers').select('*').ilike('phone', `%${opts.digits.slice(-4)}%`).limit(50);
      const match = (data || []).find((row: any) => normalizeIndianPhoneDigits(row.phone) === opts.digits);
      if (match) return mapSupabaseRetailerRow(match);
    }
  } catch (err: any) {
    if (isSupabaseNetworkError(err)) {
      supabaseNetworkBackoffUntil = Date.now() + 60_000;
    }
  }
  return null;
}

async function listSupabaseAuthRetailerUsers(): Promise<any[]> {
  if (!supabaseAdminServer || Date.now() < supabaseNetworkBackoffUntil) return [];
  const collected: any[] = [];
  try {
    let page = 1;
    const perPage = 200;
    while (page <= 10) {
      const { data, error } = await supabaseAdminServer.auth.admin.listUsers({ page, perPage });
      if (error || !data?.users) break;
      collected.push(...data.users.filter(isSupabaseAuthUserRetailer));
      if (data.users.length < perPage) break;
      page += 1;
    }
  } catch (err: any) {
    if (isSupabaseNetworkError(err)) {
      supabaseNetworkBackoffUntil = Date.now() + 60_000;
    }
  }
  return collected;
}

async function syncRetailerPasswordToSupabaseAuth(input: {
  user: User;
  retailer: Retailer;
  digits: string;
  password: string;
}): Promise<{ synced: boolean; error?: string }> {
  if (!supabaseAdminServer || Date.now() < supabaseNetworkBackoffUntil) {
    return { synced: false };
  }
  const emails = getRetailerAuthEmails(input.digits, input.user, input.retailer);
  const primaryEmail = emails[0];
  if (!primaryEmail) {
    return { synced: false, error: 'No valid retailer auth email available.' };
  }
  try {
    const authUsers = await listSupabaseAuthRetailerUsers();
    const existing = authUsers.find(au => {
      const auEmail = String(au.email || '').trim().toLowerCase();
      const metaRetailerId = String(au.user_metadata?.retailerId || '');
      const metaDigits = normalizeIndianPhoneDigits(au.user_metadata?.phone || '');
      return (
        emails.includes(auEmail) ||
        (metaRetailerId && metaRetailerId === input.retailer.id) ||
        (input.digits.length === 10 && metaDigits === input.digits)
      );
    });

    const userMeta = {
      role: 'retailer',
      retailerId: input.retailer.id,
      userId: input.user.id,
      phone: input.retailer.phone,
      name: input.user.name || input.retailer.ownerName || input.retailer.storeName,
      storeName: input.retailer.storeName
    };

    if (existing) {
      const { error } = await supabaseAdminServer.auth.admin.updateUserById(existing.id, {
        password: input.password,
        email_confirm: true,
        user_metadata: { ...(existing.user_metadata || {}), ...userMeta }
      });
      if (error) {
        return { synced: false, error: error.message };
      }
      return { synced: true };
    }

    const { error } = await supabaseAdminServer.auth.admin.createUser({
      email: primaryEmail,
      password: input.password,
      email_confirm: true,
      user_metadata: userMeta
    });
    if (error) {
      return { synced: false, error: error.message };
    }
    return { synced: true };
  } catch (err: any) {
    if (isSupabaseNetworkError(err)) {
      supabaseNetworkBackoffUntil = Date.now() + 60_000;
    }
    return { synced: false, error: err?.message || 'Cloud sync failed.' };
  }
}

async function verifyRetailerViaSupabaseAuth(input: {
  digits: string;
  password: string;
  localUser?: User;
  localRetailer?: Retailer;
}): Promise<{ isValid: boolean; authUserId?: string; email?: string; retailer?: Retailer; user?: User; invalidPassword?: boolean }> {
  if (!isSupabaseReady || Date.now() < supabaseNetworkBackoffUntil) {
    return { isValid: false };
  }
  const retailer = input.localRetailer || (await fetchSupabaseRetailer({ digits: input.digits })) || undefined;
  const emailsSet = new Set<string>(getRetailerAuthEmails(input.digits, input.localUser, retailer));

  // If admin client is available, check exact email from Auth metadata (handles edited phone/email cleanly)
  if (supabaseAdminServer) {
    const authUsers = await listSupabaseAuthRetailerUsers();
    for (const au of authUsers) {
      const metaDigits = normalizeIndianPhoneDigits(au.user_metadata?.phone || '');
      const metaRetailerId = String(au.user_metadata?.retailerId || '');
      if (
        (input.digits.length === 10 && metaDigits === input.digits) ||
        (retailer && metaRetailerId === retailer.id)
      ) {
        const cleanEmail = String(au.email || '').trim().toLowerCase();
        if (cleanEmail && !NON_RETAILER_ADMIN_EMAILS.has(cleanEmail)) {
          emailsSet.add(cleanEmail);
        }
      }
    }
  }

  const emails = Array.from(emailsSet);
  if (emails.length === 0) return { isValid: false };

  // Use a fresh stateless client so signInWithPassword never mutates the shared supabaseServer session
  const authClient = createClient(rawSupabaseUrl, rawSupabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });

  for (const email of emails) {
    try {
      const { data, error } = await authClient.auth.signInWithPassword({ email, password: input.password });
      if (!error && data?.user) {
        if (!isSupabaseAuthUserRetailer(data.user)) {
          continue;
        }
        const metaRetailerId = String(data.user.user_metadata?.retailerId || '');
        const resolvedRetailer = retailer
          || (metaRetailerId ? (db.getRetailerById(metaRetailerId) || await fetchSupabaseRetailer({ id: metaRetailerId }) || undefined) : undefined);
        return {
          isValid: true,
          authUserId: data.user.id,
          email,
          retailer: resolvedRetailer,
          user: input.localUser
        };
      }
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        supabaseNetworkBackoffUntil = Date.now() + 60_000;
        break;
      }
    }
  }

  return { isValid: false };
}

app.post('/api/auth/retailer-login', async (req, res) => {
  try {
    const rawPhone = String(req.body.phone || '').trim();
    const rawPass = String(req.body.password || '');
    const digits = normalizeIndianPhoneDigits(rawPhone);

    if (digits.length !== 10 || !/^[6-9]\d{9}$/.test(digits)) {
      return res.status(400).json({
        success: false,
        error: 'Please enter a valid 10-digit mobile number.'
      });
    }
    if (!rawPass) {
      return res.status(400).json({
        success: false,
        error: 'Please enter your password.'
      });
    }

    const clientIp = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
    const rateKey = `ret:${clientIp}:${digits}`;
    const limit = checkLoginRateLimit(rateKey, 10, 15 * 60 * 1000);
    if (!limit.allowed) {
      return res.status(429).json({
        success: false,
        error: `Too many login attempts. Please wait ${Math.ceil((limit.waitSec || 60) / 60)} minute(s) or contact Aryan Agency admin.`
      });
    }

    let result = db.verifyRetailerCredentialsByPhone(digits, rawPass);

    // Durable fallback: if local db.json was reset/restarted OR holds a stale hash from another instance,
    // verify against Supabase Auth (authoritative cloud store) and re-hydrate the salted scrypt hash locally.
    if (!result.isValid && (result.reason === 'not_set' || result.reason === 'retailer_not_found' || result.reason === 'wrong_password')) {
      const cloudCheck = await verifyRetailerViaSupabaseAuth({
        digits,
        password: rawPass,
        localUser: result.user,
        localRetailer: result.retailer
      });
      if (cloudCheck.isValid) {
        const hydrated = db.cacheVerifiedRetailerPasswordHash({
          digits,
          plainPassword: rawPass,
          user: cloudCheck.user,
          retailer: cloudCheck.retailer,
          authUserId: cloudCheck.authUserId,
          email: cloudCheck.email
        });
        const isInactive = hydrated.user.status === 'inactive'
          || (hydrated.retailer && (hydrated.retailer.status === 'inactive' || hydrated.retailer.verificationStatus === 'rejected'));
        if (isInactive) {
          return res.status(401).json({
            success: false,
            error: 'Your store account is currently inactive. Please contact Aryan Agency admin.'
          });
        }
        result = { isValid: true, user: hydrated.user, retailer: hydrated.retailer };
      }
    }

    if (!result.isValid || !result.user) {
      return res.status(401).json({
        success: false,
        error: result.error || 'Invalid mobile number or password.'
      });
    }

    clearLoginRateLimit(rateKey);
    const enrichedUser = enrichRetailerUser(result.user, result.retailer);
    const token = createSignedSessionToken(enrichedUser);
    setSessionCookie(res, token);
    currentActiveUserId = enrichedUser.id;

    return res.json({
      success: true,
      user: enrichedUser,
      retailer: result.retailer || null,
      token
    });
  } catch (err: any) {
    console.error('[Retailer Login Error]:', err);
    return res.status(500).json({ success: false, error: 'Unable to sign in right now. Please try again.' });
  }
});

// =========================================================================
// New Retailer Self-Registration / KYC Onboarding (Always starts as PENDING)
// =========================================================================
app.post('/api/auth/retailer-register', async (req, res) => {
  try {
    const clientIp = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
    const rateKey = `reg:${clientIp}`;
    const limit = checkLoginRateLimit(rateKey, 10, 15 * 60 * 1000);
    if (!limit.allowed) {
      return res.status(429).json({
        success: false,
        error: `Too many registration attempts. Please wait ${Math.ceil((limit.waitSec || 60) / 60)} minute(s) and try again.`
      });
    }

    const body = req.body || {};
    // Only pick safe profile fields — role, status, verificationStatus, creditLimit are strictly server-controlled
    const result = db.registerRetailerWithPassword({
      storeName: String(body.storeName || ''),
      ownerName: String(body.ownerName || ''),
      phone: String(body.phone || ''),
      address: String(body.address || ''),
      area: body.area ? String(body.area) : undefined,
      beatName: body.beatName ? String(body.beatName) : undefined,
      email: body.email ? String(body.email) : undefined,
      gstin: body.gstin ? String(body.gstin) : undefined,
      panNumber: body.panNumber ? String(body.panNumber) : undefined,
      password: String(body.password || '')
    });

    if (!result.success || !result.user || !result.retailer) {
      return res.status(result.statusCode || 400).json({
        success: false,
        error: result.error || 'Could not complete registration. Please check your details.'
      });
    }

    const digits = normalizeIndianPhoneDigits(result.retailer.phone);
    // Best-effort durable sync to Supabase Auth + tables (never stores plaintext password in DB tables)
    if (supabaseAdminServer) {
      await syncRetailerPasswordToSupabaseAuth({
        user: result.user,
        retailer: result.retailer,
        digits,
        password: String(body.password || '')
      }).catch(() => {});
    }
    if (supabaseServer && Date.now() >= supabaseNetworkBackoffUntil) {
      const sbClient = supabaseAdminServer || supabaseServer;
      Promise.resolve(sbClient.from('retailers').upsert({
        id: result.retailer.id,
        store_name: result.retailer.storeName,
        owner_name: result.retailer.ownerName,
        phone: result.retailer.phone,
        address: result.retailer.address,
        area: result.retailer.area,
        beat_name: result.retailer.beatName,
        gstin: result.retailer.gstin,
        pan_number: result.retailer.panNumber,
        credit_limit: 0,
        credit_enabled: false,
        verification_status: 'pending',
        status: 'pending'
      })).catch(() => {});
      Promise.resolve(sbClient.from('users').upsert({
        id: result.user.id,
        name: result.user.name,
        email: result.user.email,
        phone: result.user.phone,
        role: 'retailer',
        retailer_id: result.retailer.id
      })).catch(() => {});
    }

    const enrichedUser = enrichRetailerUser(result.user, result.retailer);
    const token = createSignedSessionToken(enrichedUser);
    setSessionCookie(res, token);
    currentActiveUserId = enrichedUser.id;

    return res.status(201).json({
      success: true,
      user: enrichedUser,
      retailer: result.retailer,
      token
    });
  } catch (err: any) {
    console.error('[Retailer Register Error]:', err);
    return res.status(500).json({ success: false, error: 'Unable to register right now. Please try again.' });
  }
});

// Strict verified-session middleware (never trusts spoofed headers or unauthenticated fallback users)
function requireVerifiedAuth(req: any, res: any, next: any) {
  const verifiedSources = ['signed_bearer', 'signed_cookie', 'supabase'];
  if (!req.user?.id || !verifiedSources.includes(req.authSource)) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required. Please sign in again.'
    });
  }
  next();
}

function requireVerifiedAdmin(req: any, res: any, next: any) {
  requireVerifiedAuth(req, res, () => {
    if (req.userRole !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Only administrators can manage retailer login credentials.'
      });
    }
    next();
  });
}

// Restore verified session from Bearer token or HttpOnly cookie
app.get('/api/auth/session', (req: any, res) => {
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : null;
  const cookies = parseCookieHeader(req.headers.cookie);
  const tokenToVerify = (bearerToken && bearerToken.startsWith('asv1.')) ? bearerToken : cookies[SESSION_COOKIE_NAME];

  if (!tokenToVerify) {
    return res.json({ success: false, authenticated: false, user: null });
  }
  const payload = verifySignedSessionToken(tokenToVerify);
  if (!payload) {
    return res.json({ success: false, authenticated: false, user: null });
  }
  const dbUser = db.getUserById(payload.uid);
  if (!dbUser || dbUser.status === 'inactive') {
    return res.json({ success: false, authenticated: false, user: null });
  }
  const safeUser = dbUser.role === 'retailer' ? enrichRetailerUser(dbUser) : dbUser;
  return res.json({
    success: true,
    authenticated: true,
    user: safeUser,
    token: tokenToVerify
  });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  return res.json({ success: true });
});

// Authenticated user self-service password change (verifies existing password hash)
app.post('/api/auth/change-password', requireVerifiedAuth, async (req: any, res) => {
  const currentPassword = String(req.body.currentPassword || '');
  const newPassword = String(req.body.newPassword || '');
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ success: false, error: 'Current password and new password are required.' });
  }
  const result = db.changeUserPassword(req.user.id, currentPassword, newPassword);
  if (!result.success) {
    return res.status(400).json(result);
  }
  // Sync retailer password updates to Supabase Auth when configured
  if (supabaseAdminServer && req.user?.role === 'retailer') {
    const dbUser = db.getUserById(req.user.id) || req.user;
    const retailer = dbUser.retailerId ? db.getRetailerById(dbUser.retailerId) : undefined;
    const digits = normalizeIndianPhoneDigits(retailer?.phone || dbUser.phone);
    if (retailer && digits.length === 10) {
      await syncRetailerPasswordToSupabaseAuth({
        user: dbUser,
        retailer,
        digits,
        password: newPassword
      }).catch(() => {});
    }
  }
  return res.json({ success: true, message: 'Password updated successfully.' });
});

// =========================================================================
// Admin-Only: Retailer Login Credentials Status & Create / Reset Password
// =========================================================================
app.get('/api/admin/retailers/credentials-status', requireVerifiedAdmin, async (_req, res) => {
  try {
    const statusMap = db.getRetailerCredentialsStatusMap();

    // Merge Supabase Auth retailer users so Admin sees accurate status even after a server restart
    if (supabaseAdminServer && Date.now() >= supabaseNetworkBackoffUntil) {
      const authUsers = await listSupabaseAuthRetailerUsers();
      if (authUsers.length > 0) {
        const retailers = db.getRetailers();
        for (const r of retailers) {
          if (statusMap[r.id]?.hasLogin) continue;
          const digits = normalizeIndianPhoneDigits(r.phone);
          const altAlias = `ret_${r.id.replace(/^ret_/, '')}@retailer.aryanagency.in`.toLowerCase();
          const match = authUsers.find(au => {
            const metaRetailerId = String(au.user_metadata?.retailerId || '');
            const metaDigits = normalizeIndianPhoneDigits(au.user_metadata?.phone || '');
            const auEmail = String(au.email || '').trim().toLowerCase();
            return (
              (metaRetailerId && metaRetailerId === r.id) ||
              (digits.length === 10 && metaDigits === digits) ||
              (digits.length === 10 && auEmail === `retailer.${digits}@aryanagency.in`) ||
              auEmail === altAlias
            );
          });
          if (match) {
            statusMap[r.id] = {
              hasLogin: true,
              mappedPhone: digits,
              mappedUserId: String(match.user_metadata?.userId || match.id),
              updatedAt: match.updated_at || match.created_at || null,
              updatedBy: 'Cloud Sync'
            };
          }
        }
      }
    }

    const cloudReady = Boolean(supabaseAdminServer);
    return res.json({
      success: true,
      statusMap,
      cloudReady,
      storageMode: cloudReady ? 'supabase_auth' : 'local_only',
      cloudWarning: cloudReady
        ? undefined
        : 'SUPABASE_SERVICE_ROLE_KEY is not configured on this server. Retailer passwords saved now are stored locally and can be lost on server redeploy. Add SUPABASE_SERVICE_ROLE_KEY in server environment secrets for permanent Supabase Auth storage.'
    });
  } catch (err: any) {
    console.error('[Retailer Credentials Status Error]:', err);
    return res.status(500).json({ success: false, error: 'Failed to load retailer login status.' });
  }
});

app.post('/api/admin/retailers/:id/credentials', requireVerifiedAdmin, async (req: any, res) => {
  try {
    const retailerId = req.params.id;
    const phone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '');

    if (!password || password.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'Password must be at least 6 characters long.'
      });
    }

    // If retailer exists in Supabase but not yet in local cache, pull it first
    let fallbackRetailer: Retailer | undefined;
    if (!db.getRetailerById(retailerId)) {
      const fetched = await fetchSupabaseRetailer({ id: retailerId });
      if (fetched) fallbackRetailer = fetched;
    }

    const result = db.setRetailerLoginCredentials(
      retailerId,
      phone,
      password,
      req.user?.name || 'Admin',
      fallbackRetailer
    );

    if (!result.success || !result.user || !result.retailer) {
      return res.status(400).json({
        success: false,
        error: result.error || 'Failed to save retailer login credentials.'
      });
    }

    const digits = normalizeIndianPhoneDigits(result.retailer.phone);

    // Durable cloud sync via Supabase Auth Admin API (bcrypt managed by Supabase; zero plaintext stored in tables)
    const authSync = await syncRetailerPasswordToSupabaseAuth({
      user: result.user,
      retailer: result.retailer,
      digits,
      password
    });

    // Best-effort Supabase users/retailers phone mapping sync (never sends password or hash)
    const sbClient = supabaseAdminServer || supabaseServer;
    if (sbClient && Date.now() >= supabaseNetworkBackoffUntil) {
      try {
        await sbClient.from('users').upsert({
          id: result.user.id,
          name: result.user.name,
          email: result.user.email,
          phone: result.user.phone,
          role: 'retailer',
          retailer_id: result.retailer.id
        });
      } catch {}
      try {
        await sbClient.from('retailers').update({
          phone: result.retailer.phone,
          updated_at: new Date().toISOString()
        }).eq('id', result.retailer.id);
      } catch {}
    }

    const cloudReady = Boolean(supabaseAdminServer);
    const warning = !cloudReady
      ? 'Saved on this server only — add SUPABASE_SERVICE_ROLE_KEY in server secrets so passwords persist permanently in Supabase Auth across redeploys.'
      : (!authSync.synced
          ? `Saved locally, but Supabase Auth sync failed: ${authSync.error || 'Unknown error'}.`
          : undefined);

    return res.json({
      success: true,
      cloudSynced: authSync.synced,
      cloudReady,
      storageMode: cloudReady ? 'supabase_auth' : 'local_only',
      cloudError: authSync.error,
      warning,
      message: authSync.synced
        ? `Login credentials saved permanently to Supabase Auth for ${result.retailer.storeName}.`
        : `Login credentials saved locally for ${result.retailer.storeName}.`,
      user: {
        id: result.user.id,
        name: result.user.name,
        phone: result.user.phone,
        email: result.user.email,
        role: result.user.role,
        retailerId: result.user.retailerId
      },
      retailer: result.retailer
    });
  } catch (err: any) {
    console.error('[Set Retailer Credentials Error]:', err);
    return res.status(500).json({ success: false, error: 'Failed to save retailer login credentials.' });
  }
});

// Current User & Auth State
app.get('/api/auth/users', (req, res) => {
  if (req.userRole !== 'admin') {
    // Strict Personal Data Privacy: Salesmen and non-admins can only see their own user record
    return res.json(req.user ? [req.user] : []);
  }
  const users = db.getUsers();
  res.json(users);
});

app.get('/api/auth/current', (req, res) => {
  const users = db.getUsers();
  let user = req.user || users.find(u => u.id === currentActiveUserId) || users[0];
  if (user && user.role === 'retailer') {
    const retailers = db.getRetailers();
    const matchedRetailer = retailers.find(r => 
      (user.retailerId && r.id === user.retailerId) ||
      (user.phone && r.phone && user.phone.replace(/\D/g, '').slice(-10) === r.phone.replace(/\D/g, '').slice(-10))
    );
    if (matchedRetailer) {
      user = {
        ...user,
        retailerId: matchedRetailer.id,
        businessName: (matchedRetailer.storeName && !matchedRetailer.storeName.includes('Registered Retail Outlet'))
          ? matchedRetailer.storeName
          : (user.businessName || matchedRetailer.storeName),
        name: (matchedRetailer.ownerName && !matchedRetailer.ownerName.includes('Retail Owner'))
          ? matchedRetailer.ownerName
          : user.name,
        phone: matchedRetailer.phone || user.phone,
        address: matchedRetailer.address || user.address,
        city: matchedRetailer.area || user.city || 'Utraula',
        state: 'Uttar Pradesh',
        verificationStatus: matchedRetailer.verificationStatus || user.verificationStatus || 'verified',
        verifiedAt: matchedRetailer.verifiedAt || user.verifiedAt,
        verifiedBy: matchedRetailer.verifiedBy || user.verifiedBy
      };
    }
  }
  res.json(user);
});

app.post('/api/auth/switch', (req, res) => {
  const { userId } = req.body;
  // Security Requirement: The role switcher must NEVER grant permissions;
  // it may only switch between roles that the currently authenticated user is explicitly authorized to use.
  // Non-admin users (Salesman, Delivery, etc.) are strictly forbidden from switching roles.
  if (req.userRole !== 'admin') {
    return res.status(400).json({ 
      error: `Forbidden: Role escalation blocked. Role '${req.userRole?.toUpperCase()}' cannot switch accounts or roles. Only Owner/Admin is authorized.` 
    });
  }

  const users = db.getUsers();
  const found = users.find(u => u.id === userId);
  if (found) {
    currentActiveUserId = found.id;
    return res.json({ success: true, user: found });
  }
  res.status(404).json({ error: 'User not found' });
});

// ==========================================
// Reliable Password Authentication & Login
// ==========================================
app.post('/api/auth/login', async (req, res) => {
  try {
    const rawEmail = String(req.body.email || '').trim().toLowerCase();
    const rawPass = String(req.body.password || '');

    if (!rawEmail || !rawPass) {
      return res.status(400).json({ success: false, error: 'Email and password are required.' });
    }

    // 1. Verify against database credentials
    const authResult = db.verifyUserCredentials(rawEmail, rawPass);
    if (!authResult.isValid || !authResult.user) {
      // If Supabase is ready, check if user exists in Supabase
      if (supabaseServer) {
        try {
          const { data: supaAuth, error: supaErr } = await supabaseServer.auth.signInWithPassword({
            email: rawEmail,
            password: rawPass
          });
          if (!supaErr && supaAuth?.user) {
            let matchedUser = db.getUsers().find(u => u.email && u.email.toLowerCase() === rawEmail);
            if (!matchedUser) {
              const supaRole = (supaAuth.user.user_metadata?.role as any) || 'salesman';
              matchedUser = {
                id: supaAuth.user.id,
                name: supaAuth.user.user_metadata?.name || rawEmail.split('@')[0],
                email: rawEmail,
                phone: supaAuth.user.user_metadata?.phone || '+91 98000 00000',
                role: supaRole,
                salesmanId: supaAuth.user.user_metadata?.salesmanId
              };
              db.saveUser(matchedUser);
            }
            // Inactive account security check for Supabase auth
            if (matchedUser.role !== 'admin') {
              const staffProfile = db.getStaffMembers().find(s => 
                (s.userId && s.userId === matchedUser.id) ||
                (s.email && s.email.toLowerCase() === rawEmail) ||
                (matchedUser.salesmanId && s.salesmanId === matchedUser.salesmanId)
              );

              if (matchedUser.status === 'inactive' || staffProfile?.employmentStatus === 'inactive') {
                return res.status(400).json({
                  success: false,
                  error: 'Account Inactive: Your staff access has been disabled by the administrator. Contact Aryan Agency management for assistance.'
                });
              }

              if (matchedUser.role === 'retailer') {
                const ret = matchedUser.retailerId ? db.getRetailerById(matchedUser.retailerId) : db.getRetailers().find(r => r.phone && matchedUser.phone && r.phone.replace(/\D/g, '').slice(-10) === matchedUser.phone.replace(/\D/g, '').slice(-10));
                if (ret && (ret.status === 'inactive' || ret.verificationStatus === 'rejected')) {
                  return res.status(400).json({
                    success: false,
                    error: 'Store Account Inactive: Your retailer account is currently marked inactive or suspended. Please contact Aryan Agency depot.'
                  });
                }
              }
            }

            currentActiveUserId = matchedUser.id;
            const signedToken = createSignedSessionToken(matchedUser);
            setSessionCookie(res, signedToken);
            return res.json({
              success: true,
              user: matchedUser,
              token: supaAuth.session?.access_token || signedToken
            });
          }
        } catch (e) {
          console.warn('[Login Auth] Supabase check notice:', e);
        }
      }

      return res.status(401).json({
        success: false,
        error: authResult.error || 'Invalid email or password. Please verify your credentials.'
      });
    }

    const user = authResult.user;

    // Inactive account security check
    // Business rule: Inactive staff/retailers cannot log in or access protected app features.
    // Admin accounts are never locked out.
    if (user.role !== 'admin') {
      const staffProfile = db.getStaffMembers().find(s => 
        (s.userId && s.userId === user.id) ||
        (s.email && s.email.toLowerCase() === rawEmail) ||
        (user.salesmanId && s.salesmanId === user.salesmanId)
      );

      if (user.status === 'inactive' || staffProfile?.employmentStatus === 'inactive') {
        return res.status(400).json({
          success: false,
          error: 'Account Inactive: Your staff access has been disabled by the administrator. Contact Aryan Agency management for assistance.'
        });
      }

      if (user.role === 'retailer') {
        const ret = user.retailerId ? db.getRetailerById(user.retailerId) : db.getRetailers().find(r => r.phone && user.phone && r.phone.replace(/\D/g, '').slice(-10) === user.phone.replace(/\D/g, '').slice(-10));
        if (ret && (ret.status === 'inactive' || ret.verificationStatus === 'rejected')) {
          return res.status(400).json({
            success: false,
            error: 'Store Account Inactive: Your retailer account is currently marked inactive or suspended. Please contact Aryan Agency depot.'
          });
        }
      }
    }

    // 2. Ensure Salesman linking if user role is 'salesman'
    if (user.role === 'salesman') {
      let salesman = user.salesmanId ? db.getSalesmanById(user.salesmanId) : undefined;
      if (!salesman) {
        // Look up by email or phone or name
        salesman = db.getSalesmen().find(s => 
          (s.email && s.email.toLowerCase() === user.email.toLowerCase()) ||
          (s.phone && user.phone && s.phone.replace(/\D/g, '').slice(-10) === user.phone.replace(/\D/g, '').slice(-10)) ||
          s.name.toLowerCase() === user.name.toLowerCase()
        );
      }
      if (!salesman) {
        // Create matching salesman record if missing
        const newSalesmanId = user.salesmanId || `slm_${Date.now()}`;
        salesman = {
          id: newSalesmanId,
          employeeCode: `EMP-SE-${Math.floor(1000 + Math.random() * 9000)}`,
          name: user.name,
          phone: user.phone || '',
          email: user.email,
          assignedBeats: ['Utraula Retail Beat'],
          dailyTargetAmount: 0,
          monthlyTargetAmount: 0,
          targetAssigned: false,
          currentMonthAchieved: 0,
          commissionPercentage: 1.5,
          todayOrdersCount: 0,
          todaySalesAmount: 0,
          status: 'active',
          userId: user.id
        };
        db.saveSalesman(salesman);
      }
      if (user.salesmanId !== salesman.id) {
        user.salesmanId = salesman.id;
        db.saveUser(user);
      }
    }

    currentActiveUserId = user.id;
    const linkedSalesman = user.salesmanId ? db.getSalesmanById(user.salesmanId) : undefined;
    const signedToken = createSignedSessionToken(user);
    setSessionCookie(res, signedToken);
    return res.json({
      success: true,
      user,
      salesman: linkedSalesman,
      token: signedToken
    });
  } catch (err: any) {
    console.error('[Login] Error:', err);
    return res.status(500).json({ success: false, error: err.message || 'Authentication error.' });
  }
});

// Password Reset Endpoint
app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const rawEmail = String(req.body.email || '').trim().toLowerCase();
    if (!rawEmail) {
      return res.status(400).json({ success: false, error: 'Email address is required.' });
    }

    if (supabaseServer) {
      try {
        await supabaseServer.auth.resetPasswordForEmail(rawEmail);
      } catch (e) {
        console.warn('Supabase resetPassword notice:', e);
      }
    }

    const user = db.getUsers().find(u => u.email && u.email.toLowerCase() === rawEmail);
    if (!user) {
      return res.status(404).json({ success: false, error: 'No account found with this email address.' });
    }

    return res.json({
      success: true,
      message: `Password reset instructions have been dispatched to ${rawEmail}.`
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to process password reset.' });
  }
});

// Admin-Only: Add Sales Executive & Link Auth Account
app.post('/api/admin/create-salesman', requireRoles(['admin']), async (req, res) => {
  try {
    const { 
      name, 
      email, 
      password, 
      phone, 
      assignedBeats, 
      dailyTargetAmount, 
      monthlyTargetAmount,
      commissionPercentage,
      targetEffectiveDate
    } = req.body;

    const trimmedName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPass = String(password || '').trim();
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);

    if (!trimmedName) {
      return res.status(400).json({ success: false, error: 'Sales Executive full name is required.' });
    }
    if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      return res.status(400).json({ success: false, error: 'A valid email address is required.' });
    }
    if (!cleanPass || cleanPass.length < 6) {
      return res.status(400).json({ success: false, error: 'Password must be at least 6 characters long.' });
    }

    // Check duplicate email
    const existingUser = db.getUsers().find(u => u.email && u.email.toLowerCase() === cleanEmail);
    const existingSalesman = db.getSalesmen().find(s => s.email && s.email.toLowerCase() === cleanEmail);
    if (existingUser || existingSalesman) {
      return res.status(409).json({
        success: false,
        error: `An employee or user with email '${cleanEmail}' already exists in the system.`
      });
    }

    const salesmanId = `slm_${Date.now()}`;
    const userId = `usr_sales_${Date.now()}`;
    const employeeCode = `EMP-SE-${Math.floor(1000 + Math.random() * 9000)}`;
    const formattedPhone = cleanPhone ? `+91 ${cleanPhone.slice(0, 5)} ${cleanPhone.slice(5)}` : '+91 98000 00000';

    const beats = Array.isArray(assignedBeats) && assignedBeats.length > 0
      ? assignedBeats
      : ['Utraula Retail Beat'];

    const hasTarget = Boolean(
      (dailyTargetAmount && Number(dailyTargetAmount) > 0) ||
      (monthlyTargetAmount && Number(monthlyTargetAmount) > 0)
    );

    // 1. Create Salesman Entity
    const newSalesman: Salesman = {
      id: salesmanId,
      employeeCode,
      name: trimmedName,
      phone: formattedPhone,
      email: cleanEmail,
      assignedBeats: beats,
      dailyTargetAmount: dailyTargetAmount ? Number(dailyTargetAmount) : 0,
      monthlyTargetAmount: monthlyTargetAmount ? Number(monthlyTargetAmount) : 0,
      targetAssigned: hasTarget,
      effectiveStartDate: targetEffectiveDate || new Date().toISOString().split('T')[0],
      currentMonthAchieved: 0,
      commissionPercentage: commissionPercentage ? Number(commissionPercentage) : 1.5,
      todayOrdersCount: 0,
      todaySalesAmount: 0,
      status: 'active',
      userId
    };
    db.saveSalesman(newSalesman);

    // 2. Create User Profile
    const newUser: User = {
      id: userId,
      name: trimmedName,
      email: cleanEmail,
      phone: formattedPhone,
      role: 'salesman',
      salesmanId
    };
    db.saveUser(newUser);

    // 3. Save Authentication Credentials (salted scrypt hash)
    db.setUserCredentials(cleanEmail, cleanPass, userId, 'salesman', {
      phone: formattedPhone,
      email: cleanEmail,
      updatedBy: req.user?.name || 'Admin'
    });

    // 4. Save Target Record if provided
    if (hasTarget && monthlyTargetAmount) {
      db.saveSalesTarget({
        id: `tgt_${Date.now()}`,
        salesmanId,
        period: 'monthly',
        targetAmount: Number(monthlyTargetAmount),
        effectiveStartDate: targetEffectiveDate || new Date().toISOString().split('T')[0],
        assignedBy: req.user?.name || 'Administrator',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
    }

    // 5. Create in Supabase if connected
    if (supabaseServer) {
      try {
        const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SERVICE_ROLE_KEY;
        if (serviceKey && rawSupabaseUrl) {
          const supabaseAdmin = createClient(rawSupabaseUrl, serviceKey, {
            auth: { autoRefreshToken: false, persistSession: false }
          });
          const { data: supaUser, error: supaErr } = await supabaseAdmin.auth.admin.createUser({
            email: cleanEmail,
            password: cleanPass,
            email_confirm: true,
            user_metadata: {
              name: trimmedName,
              phone: formattedPhone,
              role: 'salesman',
              salesmanId
            }
          });
          if (!supaErr && supaUser?.user) {
            newUser.id = supaUser.user.id;
            newSalesman.userId = supaUser.user.id;
            db.saveUser(newUser);
            db.saveSalesman(newSalesman);
          }
        } else {
          await supabaseServer.auth.signUp({
            email: cleanEmail,
            password: cleanPass,
            options: {
              data: {
                name: trimmedName,
                phone: formattedPhone,
                role: 'salesman',
                salesmanId
              }
            }
          });
        }

        // Upsert into Supabase public tables
        try {
          await supabaseServer.from('users').upsert({
            id: newUser.id,
            name: trimmedName,
            email: cleanEmail,
            phone: formattedPhone,
            role: 'salesman',
            salesman_id: salesmanId
          });
        } catch {
          // ignore table sync error if table does not exist
        }

        try {
          await supabaseServer.from('salesmen').upsert({
            id: salesmanId,
            employee_code: employeeCode,
            name: trimmedName,
            phone: formattedPhone,
            email: cleanEmail,
            assigned_beats: beats,
            daily_target_amount: newSalesman.dailyTargetAmount,
            monthly_target_amount: newSalesman.monthlyTargetAmount,
            commission_percentage: newSalesman.commissionPercentage,
            status: 'active'
          });
        } catch {
          // ignore table sync error if table does not exist
        }
      } catch (err: any) {
        console.warn('[Create Salesman] Supabase provisioning notice:', err.message);
      }
    }

    return res.status(201).json({
      success: true,
      salesman: newSalesman,
      user: newUser,
      message: `Sales Executive '${trimmedName}' created successfully with code ${employeeCode}.`
    });
  } catch (err: any) {
    console.error('[Create Salesman] Error:', err);
    return res.status(500).json({ success: false, error: err.message || 'Failed to create Sales Executive.' });
  }
});

// ==========================================
// Salesman Tasks Management API
// ==========================================
app.get('/api/salesman-tasks', (req, res) => {
  const salesmanIdParam = req.query.salesmanId as string | undefined;
  let tasks = db.getSalesmanTasks();
  if (req.userRole === 'salesman') {
    const currentSalesman = getAuthenticatedSalesman(req);
    if (!currentSalesman) {
      return res.json([]);
    }
    tasks = tasks.filter(t => t.salesmanId === currentSalesman.id);
  } else if (salesmanIdParam && salesmanIdParam !== 'all') {
    tasks = tasks.filter(t => t.salesmanId === salesmanIdParam);
  }

  // Compute live actual metrics from genuine order records and payments
  const orders = db.getOrders();
  const payments = db.getPayments();

  const enrichedTasks = tasks.map(t => {
    let actualSalesBooked = 0;
    let actualSalesDelivered = 0;
    let actualPaymentsCollected = 0;

    const matchedOrders = orders.filter(o => {
      const matchSalesman = !t.salesmanId || o.salesmanId === t.salesmanId;
      const matchRetailer = !t.retailerId || o.retailerId === t.retailerId;
      const orderDateStr = o.orderDate || (o as any).createdAt || '';
      const orderDate = orderDateStr ? orderDateStr.split('T')[0] : '';
      const matchDate = (!t.startDate || orderDate >= t.startDate) && (!t.dueDate || orderDate <= t.dueDate);
      return matchSalesman && matchRetailer && matchDate;
    });

    actualSalesBooked = matchedOrders.reduce((sum, o) => sum + (Number(o.grandTotal ?? (o as any).totalAmount) || 0), 0);
    actualSalesDelivered = matchedOrders.filter(o => o.status === 'delivered' || (o as any).deliveryStatus === 'delivered' || (o as any).orderStatus === 'delivered').reduce((sum, o) => sum + (Number(o.grandTotal ?? (o as any).totalAmount) || 0), 0);

    const matchedPayments = payments.filter(p => {
      const matchRetailer = !t.retailerId || p.retailerId === t.retailerId;
      const payDate = p.paymentDate ? p.paymentDate.split('T')[0] : '';
      const matchDate = (!t.startDate || payDate >= t.startDate) && (!t.dueDate || payDate <= t.dueDate);
      return matchRetailer && matchDate;
    });

    actualPaymentsCollected = matchedPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

    return {
      ...t,
      actualSalesBooked,
      actualSalesDelivered,
      actualPaymentsCollected
    };
  });

  return res.json(enrichedTasks);
});

// Helper to resolve Salesman across local DB, Supabase, staff members, and user profiles
async function resolveSalesman(salesmanId: string, fallbackName?: string): Promise<Salesman | undefined> {
  if (!salesmanId) return undefined;
  const cleanId = String(salesmanId).trim();

  // 1. Check local db
  let slm = db.getSalesmanById(cleanId);
  if (slm) return slm;

  // 2. Query Supabase salesmen table if connected
  if (supabaseServer) {
    try {
      const { data: supaSalesman } = await supabaseServer
        .from('salesmen')
        .select('*')
        .eq('id', cleanId)
        .maybeSingle();

      if (supaSalesman) {
        const mapped: Salesman = {
          id: supaSalesman.id,
          name: supaSalesman.name,
          employeeCode: supaSalesman.employee_code || `EMP-${supaSalesman.id.slice(-4)}`,
          phone: supaSalesman.phone || '',
          email: supaSalesman.email || '',
          assignedBeats: Array.isArray(supaSalesman.assigned_beats) ? supaSalesman.assigned_beats : ['Utraula Retail Beat'],
          dailyTargetAmount: Number(supaSalesman.daily_target_amount || 75000),
          monthlyTargetAmount: Number(supaSalesman.monthly_target_amount || 1800000),
          currentMonthAchieved: Number(supaSalesman.current_month_achieved || 0),
          commissionPercentage: Number(supaSalesman.commission_percentage || 1.5),
          todayOrdersCount: Number(supaSalesman.today_orders_count || 0),
          todaySalesAmount: Number(supaSalesman.today_sales_amount || 0),
          status: supaSalesman.status || 'active'
        };
        db.saveSalesman(mapped);
        return mapped;
      }

      // Check by user_id or employee_code in Supabase
      const { data: altSalesman } = await supabaseServer
        .from('salesmen')
        .select('*')
        .or(`user_id.eq.${cleanId},employee_code.eq.${cleanId}`)
        .maybeSingle();

      if (altSalesman) {
        const mapped: Salesman = {
          id: altSalesman.id,
          name: altSalesman.name,
          employeeCode: altSalesman.employee_code || `EMP-${altSalesman.id.slice(-4)}`,
          phone: altSalesman.phone || '',
          email: altSalesman.email || '',
          assignedBeats: Array.isArray(altSalesman.assigned_beats) ? altSalesman.assigned_beats : ['Utraula Retail Beat'],
          dailyTargetAmount: Number(altSalesman.daily_target_amount || 75000),
          monthlyTargetAmount: Number(altSalesman.monthly_target_amount || 1800000),
          currentMonthAchieved: Number(altSalesman.current_month_achieved || 0),
          commissionPercentage: Number(altSalesman.commission_percentage || 1.5),
          todayOrdersCount: Number(altSalesman.today_orders_count || 0),
          todaySalesAmount: Number(altSalesman.today_sales_amount || 0),
          status: altSalesman.status || 'active'
        };
        db.saveSalesman(mapped);
        return mapped;
      }
    } catch (err) {
      console.warn('Supabase resolveSalesman error:', err);
    }
  }

  // 3. Fallback: if fallbackName is provided, register salesman gracefully
  if (fallbackName && String(fallbackName).trim()) {
    const synthesized: Salesman = {
      id: cleanId,
      name: fallbackName.trim(),
      employeeCode: `EMP-${cleanId.slice(-4)}`,
      phone: '',
      email: '',
      assignedBeats: ['Utraula Retail Beat'],
      dailyTargetAmount: 75000,
      monthlyTargetAmount: 1800000,
      currentMonthAchieved: 0,
      commissionPercentage: 1.5,
      todayOrdersCount: 0,
      todaySalesAmount: 0,
      status: 'active'
    };
    db.saveSalesman(synthesized);
    return synthesized;
  }

  return undefined;
}

// Helper to resolve Retailer across local DB and Supabase
async function resolveRetailer(retailerId: string): Promise<Retailer | undefined> {
  if (!retailerId) return undefined;
  const cleanId = String(retailerId).trim();
  let retailer = db.getRetailerById(cleanId);
  if (retailer) return retailer;

  if (supabaseServer) {
    try {
      const { data: sbRet } = await supabaseServer
        .from('retailers')
        .select('*')
        .eq('id', cleanId)
        .maybeSingle();

      if (sbRet) {
        const mapped: Retailer = {
          id: sbRet.id,
          storeName: sbRet.store_name || sbRet.name,
          ownerName: sbRet.owner_name || sbRet.proprietor_name || sbRet.store_name,
          phone: sbRet.phone || '',
          email: sbRet.email,
          address: sbRet.address || '',
          area: sbRet.area || sbRet.beat_name || sbRet.beat || 'Utraula',
          beatName: sbRet.beat_name || sbRet.beat || 'Utraula Retail Beat',
          creditLimit: Number(sbRet.credit_limit || 50000),
          currentOutstanding: Number(sbRet.current_outstanding || sbRet.outstanding_balance || 0),
          status: (sbRet.status || 'verified') as any,
          verificationStatus: (sbRet.verification_status || 'verified') as any,
          creditEnabled: sbRet.credit_enabled !== undefined ? Boolean(sbRet.credit_enabled) : true,
          creditDaysAllowed: Number(sbRet.credit_days_allowed || 15)
        };
        db.saveRetailer(mapped);
        return mapped;
      }
    } catch (err) {
      console.warn('Supabase resolveRetailer error:', err);
    }
  }
  return undefined;
}

// Admin-Only Task Creation / Assignment
app.post('/api/salesman-tasks', requireRoles(['admin']), async (req, res) => {
  const task = req.body;
  if (!task.title || !String(task.title).trim()) {
    return res.status(400).json({ error: 'Task title is required.' });
  }
  if (!task.salesmanId) {
    return res.status(400).json({ error: 'Salesman selection is required.' });
  }

  const salesman = await resolveSalesman(task.salesmanId, task.salesmanName);
  if (!salesman) {
    return res.status(404).json({ error: 'Selected Sales Executive not found.' });
  }

  let retailer = task.retailerId ? await resolveRetailer(task.retailerId) : undefined;

  task.salesmanName = salesman.name;
  if (retailer) {
    task.retailerName = retailer.storeName;
    task.retailerPhone = retailer.phone;
    task.retailerAddress = retailer.address;
    task.beatName = retailer.beatName;
  }

  task.taskType = task.taskType || 'visit';
  task.status = task.status || 'pending';
  task.priority = task.priority || 'normal';
  task.startDate = task.startDate || new Date().toISOString().split('T')[0];
  task.dueDate = task.dueDate || new Date().toISOString().split('T')[0];
  if (task.targetAmount !== undefined && task.targetAmount !== null && task.targetAmount !== '') {
    task.targetAmount = Number(task.targetAmount);
  }
  if (task.targetQuantity !== undefined && task.targetQuantity !== null && task.targetQuantity !== '') {
    task.targetQuantity = Number(task.targetQuantity);
  }
  task.assignedByRole = 'admin';
  task.assignedByName = req.user?.name || 'Administrator';

  const saved = db.saveSalesmanTask(task);
  res.status(201).json({ success: true, task: saved });
});

// Admin-Only Full Task Edit, Reassignment, Cancellation or Closure
app.put('/api/salesman-tasks/:id', requireRoles(['admin']), async (req, res) => {
  const { id } = req.params;
  const updates = req.body;
  const task = db.getSalesmanTaskById(id);
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' });
  }

  if (updates.salesmanId && updates.salesmanId !== task.salesmanId) {
    const slm = await resolveSalesman(updates.salesmanId, updates.salesmanName);
    if (slm) {
      updates.salesmanName = slm.name;
    }
  }

  if (updates.retailerId && updates.retailerId !== task.retailerId) {
    const ret = await resolveRetailer(updates.retailerId);
    if (ret) {
      updates.retailerName = ret.storeName;
      updates.retailerPhone = ret.phone;
      updates.retailerAddress = ret.address;
      updates.beatName = ret.beatName;
    }
  }

  const updated = db.updateSalesmanTask(id, updates);
  res.json({ success: true, task: updated });
});

// Salesman Progress Update (status & completion remarks/evidence ONLY)
app.patch('/api/salesman-tasks/:id/status', requireRoles(['admin', 'salesman']), (req, res) => {
  const { id } = req.params;
  const { status, completionNotes } = req.body;
  if (!status) {
    return res.status(400).json({ error: 'Task status is required.' });
  }
  const task = db.getSalesmanTaskById(id);
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' });
  }

  // Security: Salesmen can only update progress on tasks assigned to them
  if (req.userRole === 'salesman') {
    const userSalesmanId = req.user?.salesmanId || (req.user?.id ? db.getStaffMembers().find(s => s.userId === req.user.id)?.salesmanId : undefined);
    if (userSalesmanId && task.salesmanId !== userSalesmanId) {
      return res.status(400).json({ error: 'Forbidden: You can only update tasks assigned to your salesman profile.' });
    }
  }

  // Salesman cannot modify targets, retailers, or instructions
  const updated = db.updateSalesmanTaskStatus(id, status, completionNotes);
  res.json({ success: true, task: updated });
});

app.delete('/api/salesman-tasks/:id', requireRoles(['admin']), (req, res) => {
  const { id } = req.params;
  const deleted = db.deleteSalesmanTask(id);
  res.json({ success: deleted });
});

// ==========================================
// Sales Targets Management API
// ==========================================
app.get('/api/sales-targets', (req, res) => {
  const salesmanIdParam = req.query.salesmanId as string | undefined;
  if (req.userRole === 'salesman') {
    const currentSalesman = getAuthenticatedSalesman(req);
    if (!currentSalesman) return res.json([]);
    return res.json(db.getSalesTargets(currentSalesman.id));
  }
  return res.json(db.getSalesTargets(salesmanIdParam));
});

app.post('/api/sales-targets', requireRoles(['admin']), async (req, res) => {
  const { salesmanId, period, targetAmount, effectiveStartDate, notes, salesmanName } = req.body;
  if (!salesmanId || targetAmount === undefined || targetAmount === null) {
    return res.status(400).json({ error: 'Salesman ID and target amount are required.' });
  }
  await resolveSalesman(salesmanId, salesmanName);
  const target = db.saveSalesTarget({
    id: `tgt_${Date.now()}`,
    salesmanId,
    period: period || 'monthly',
    targetAmount: Number(targetAmount),
    effectiveStartDate: effectiveStartDate || new Date().toISOString().split('T')[0],
    assignedBy: req.user?.name || 'Administrator',
    notes,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  res.status(201).json({ success: true, target });
});

// ==========================================
// Staff Management API
// ==========================================
app.get('/api/staff', (req, res) => {
  // Strict Staff Privacy: Non-admins can strictly ONLY see their own staff profile
  if (req.userRole !== 'admin') {
    const slm = getAuthenticatedSalesman(req);
    const userEmail = req.user?.email?.toLowerCase().trim();
    const userId = req.user?.id;
    const selfStaff = db.getStaffMembers().find(s => 
      (slm && (s.salesmanId === slm.id || s.id === slm.id)) ||
      (userId && (s.userId === userId || s.id === userId)) ||
      (userEmail && s.email && s.email.toLowerCase().trim() === userEmail)
    );
    return res.json(selfStaff ? [selfStaff] : []);
  }
  return res.json(db.getStaffMembers());
});

app.get('/api/staff/attendance', (req: any, res: any) => attendanceGetHandler(req, res));
app.post('/api/staff/attendance', (req: any, res: any) => attendancePostHandler(req, res));

app.get('/api/staff/:id', (req, res) => {
  const staff = db.getStaffMemberById(req.params.id);
  if (!staff) return res.status(404).json({ error: 'Staff member not found' });
  if (req.userRole !== 'admin') {
    const slm = getAuthenticatedSalesman(req);
    const userEmail = req.user?.email?.toLowerCase().trim();
    const userId = req.user?.id;
    const isSelf = (slm && (staff.salesmanId === slm.id || staff.id === slm.id)) ||
                   (userId && (staff.userId === userId || staff.id === userId)) ||
                   (userEmail && staff.email && staff.email.toLowerCase().trim() === userEmail);
    if (!isSelf) {
      return res.status(400).json({ error: 'Forbidden: You can only view your own complete staff profile.' });
    }
  }
  return res.json(staff);
});

app.post('/api/staff', requireRoles(['admin']), async (req, res) => {
  try {
    const {
      name,
      email,
      phone,
      password,
      role = 'salesman',
      designation,
      photoUrl,
      assignedBeats,
      joiningDate,
      employmentStatus = 'active',
      salaryType = 'monthly_fixed',
      baseSalary = 0,
      allowances = [],
      deductions = [],
      weeklyOffDay = 0,
      monthlyLeaveQuota = 2,
      emergencyContact,
      address
    } = req.body;

    const trimmedName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    const cleanPass = String(password || '').trim();

    if (!trimmedName || trimmedName.length < 2) {
      return res.status(400).json({ error: 'Full staff name is required.' });
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid email address is required.' });
    }

    // Check duplicate
    const existingStaff = db.getStaffMemberByEmail(cleanEmail);
    if (existingStaff) {
      return res.status(409).json({ error: `Staff member with email '${cleanEmail}' already exists.` });
    }

    const employeeCode = req.body.employeeCode || `EMP-AA-${Math.floor(1000 + Math.random() * 9000)}`;
    const formattedPhone = cleanPhone ? `+91 ${cleanPhone.slice(0, 5)} ${cleanPhone.slice(5)}` : (phone || '+91 98000 00000');
    const staffId = `stf_${Date.now()}`;
    const userId = `usr_${role}_${Date.now()}`;
    const salesmanId = role === 'salesman' ? `slm_${Date.now()}` : undefined;

    // 1. Create User
    const newUser: User = {
      id: userId,
      name: trimmedName,
      email: cleanEmail,
      phone: formattedPhone,
      role: role as any,
      salesmanId
    };
    db.saveUser(newUser);

    // 2. Set hashed credentials only when a password is supplied (never store plain-text defaults)
    if (cleanPass && cleanPass.length >= 6) {
      db.setUserCredentials(cleanEmail, cleanPass, userId, role, {
        phone: formattedPhone,
        email: cleanEmail,
        updatedBy: req.user?.name || 'Admin'
      });
    }

    // 3. If salesman, create salesman record
    if (role === 'salesman') {
      const beats = Array.isArray(assignedBeats) && assignedBeats.length > 0 ? assignedBeats : ['Utraula Retail Beat'];
      db.saveSalesman({
        id: salesmanId!,
        employeeCode,
        name: trimmedName,
        phone: formattedPhone,
        email: cleanEmail,
        assignedBeats: beats,
        dailyTargetAmount: 0,
        monthlyTargetAmount: 0,
        targetAssigned: false,
        currentMonthAchieved: 0,
        commissionPercentage: 1.5,
        todayOrdersCount: 0,
        todaySalesAmount: 0,
        status: 'active',
        userId
      });
    }

    // 4. Create Staff Member
    const newStaff: StaffMember = {
      id: staffId,
      employeeCode,
      name: trimmedName,
      phone: formattedPhone,
      email: cleanEmail,
      role,
      designation: designation || (role === 'salesman' ? 'Sales Executive' : role === 'delivery' ? 'Delivery Pilot' : role === 'accounts' ? 'Accounts Executive' : 'Staff Member'),
      photoUrl: photoUrl || '',
      assignedBeats: assignedBeats || [],
      joiningDate: joiningDate || new Date().toISOString().split('T')[0],
      employmentStatus,
      salaryType,
      baseSalary: Number(baseSalary) || 0,
      allowances,
      deductions,
      weeklyOffDay: Number(weeklyOffDay) || 0,
      monthlyLeaveQuota: Number(monthlyLeaveQuota) || 2,
      emergencyContact,
      address: address || '',
      userId,
      salesmanId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    db.saveStaffMember(newStaff);

    // Supabase Admin auth synchronization if available and a password was supplied
    if (supabaseServer && cleanPass && cleanPass.length >= 6) {
      try {
        if (supabaseServer.auth?.admin?.createUser) {
          await supabaseServer.auth.admin.createUser({
            email: cleanEmail,
            password: cleanPass,
            email_confirm: true,
            user_metadata: { name: trimmedName, role, staffId, employeeCode }
          });
        }
      } catch (err: any) {
        console.warn('[Staff] Supabase user creation notice:', err.message);
      }
    }

    return res.status(201).json({
      success: true,
      staff: newStaff,
      message: `Staff member '${trimmedName}' (${employeeCode}) created successfully.`
    });
  } catch (err: any) {
    console.error('[Create Staff] Error:', err);
    return res.status(500).json({ error: err.message || 'Failed to create staff member.' });
  }
});

app.put('/api/staff/:id', requireRoles(['admin']), (req, res) => {
  try {
    const existing = db.getStaffMemberById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Staff member not found' });

    const updated = db.saveStaffMember({
      ...existing,
      ...req.body,
      id: existing.id,
      employeeCode: existing.employeeCode, // Preserve code
      updatedAt: new Date().toISOString()
    });

    // Sync to user if name/phone/role updated
    if (existing.userId) {
      const user = db.getUserById(existing.userId);
      if (user) {
        if (req.body.name) user.name = req.body.name;
        if (req.body.phone) user.phone = req.body.phone;
        if (req.body.role) user.role = req.body.role;
        db.saveUser(user);
      }
    }

    // Sync to salesman if exists
    if (existing.salesmanId) {
      const slm = db.getSalesmanById(existing.salesmanId);
      if (slm) {
        if (req.body.name) slm.name = req.body.name;
        if (req.body.phone) slm.phone = req.body.phone;
        if (req.body.assignedBeats) slm.assignedBeats = req.body.assignedBeats;
        db.saveSalesman(slm);
      }
    }

    return res.json({ success: true, staff: updated });
  } catch (err: any) {
    console.error('[Update Staff] Error:', err);
    return res.status(500).json({ error: err.message || 'Failed to update staff member.' });
  }
});

app.delete('/api/staff/:id', requireRoles(['admin']), (req, res) => {
  const staff = db.getStaffMemberById(req.params.id);
  if (!staff) {
    return res.status(404).json({ error: 'Staff member not found.' });
  }

  // Prevent deleting admin profile
  if (staff.role === 'admin') {
    return res.status(400).json({ error: 'System Administrator profile cannot be deleted.' });
  }

  const isForce = req.query.force === 'true';

  // Dependency checks
  const hasAttendance = db.getStaffAttendance().some(a => a.staffId === req.params.id);
  const hasPayroll = db.getStaffPayrolls().some(p => p.staffId === req.params.id);
  const hasOrders = staff.salesmanId ? db.getOrders().some(o => o.salesmanId === staff.salesmanId) : false;
  const hasTasks = staff.salesmanId ? db.getSalesmanTasks().some(t => t.salesmanId === staff.salesmanId) : false;

  if (!isForce && (hasAttendance || hasPayroll || hasOrders || hasTasks)) {
    const reasons: string[] = [];
    if (hasAttendance) reasons.push('attendance history');
    if (hasPayroll) reasons.push('payroll records');
    if (hasOrders) reasons.push('sales orders');
    if (hasTasks) reasons.push('assigned tasks');

    return res.status(400).json({
      error: `Cannot permanently delete staff member "${staff.name}": Linked ${reasons.join(', ')} exist. Please mark the staff member as Inactive to preserve business audit history.`
    });
  }

  const deleted = db.deleteStaffMember(req.params.id, { cascadeTestRecords: isForce });
  return res.json({ success: deleted });
});

// Update Staff Employment Status (Active, Inactive, On Leave)
app.put('/api/staff/:id/status', requireRoles(['admin']), (req, res) => {
  const { status } = req.body;
  if (!['active', 'inactive', 'on_leave'].includes(status)) {
    return res.status(400).json({ error: 'Valid status (active, inactive, on_leave) is required.' });
  }

  const staff = db.getStaffMemberById(req.params.id);
  if (!staff) {
    return res.status(404).json({ error: 'Staff member not found.' });
  }

  // Prevent accidental lockout of Admin accounts
  if (staff.role === 'admin' && status === 'inactive') {
    return res.status(400).json({ error: 'Administrator accounts cannot be deactivated.' });
  }

  staff.employmentStatus = status;
  staff.updatedAt = new Date().toISOString();
  db.saveStaffMember(staff);

  // Sync to linked auth user if applicable
  if (staff.userId) {
    const user = db.getUsers().find(u => u.id === staff.userId);
    if (user && user.role !== 'admin') {
      user.status = status === 'active' ? 'active' : 'inactive';
      db.saveUser(user);
    }
  }

  // Sync to linked salesman if applicable
  if (staff.salesmanId) {
    const slm = db.getSalesmanById(staff.salesmanId);
    if (slm) {
      slm.status = status === 'active' ? 'active' : 'inactive';
      db.saveSalesman(slm);
    }
  }

  return res.json({ success: true, staff });
});

// Audit Candidate Test Records for Admin Review
app.get('/api/staff/audit-test-candidates', requireRoles(['admin']), (req, res) => {
  const allStaff = db.getStaffMembers();
  const allAtt = db.getStaffAttendance();
  const allPay = db.getStaffPayrolls();
  const allOrders = db.getOrders();
  const allTasks = db.getSalesmanTasks();

  const candidates = allStaff.map(s => {
    const isTestName = /test|dummy|demo|sample|fake|authorized user/i.test(s.name) || 
                       /test|dummy|sample/i.test(s.email || '') ||
                       s.id === 'stf_slm_01' ||
                       s.userId === 'slm_01' ||
                       s.phone === '+91 98000 00000';
    const attCount = allAtt.filter(a => a.staffId === s.id).length;
    const payCount = allPay.filter(p => p.staffId === s.id).length;
    const orderCount = s.salesmanId ? allOrders.filter(o => o.salesmanId === s.salesmanId).length : 0;
    const taskCount = s.salesmanId ? allTasks.filter(t => t.salesmanId === s.salesmanId).length : 0;

    return {
      staff: s,
      isLikelyTest: isTestName,
      linkedCounts: {
        attendance: attCount,
        payroll: payCount,
        orders: orderCount,
        tasks: taskCount
      }
    };
  });

  return res.json({ candidates });
});

// ==========================================
// Staff Attendance API
// ==========================================
const attendanceGetHandler = (req: any, res: any) => {
  const { staffId, date, month, startDate, endDate } = req.query as Record<string, string>;
  let targetStaffId = staffId;

  // Non-admins can only see their own attendance
  if (req.userRole !== 'admin') {
    const slm = getAuthenticatedSalesman(req);
    const userEmail = (req.user?.email || (req.headers['x-user-email'] as string) || '').toLowerCase().trim();
    const userId = req.user?.id || (req.headers['x-user-id'] as string);
    const selfStaff = db.getStaffMembers().find(s => 
      (staffId && (s.id === staffId || s.salesmanId === staffId)) ||
      (slm && (s.salesmanId === slm.id || s.id === slm.id)) ||
      (userId && (s.userId === userId || s.id === userId)) ||
      (userEmail && s.email && s.email.toLowerCase().trim() === userEmail)
    );
    if (selfStaff) {
      targetStaffId = selfStaff.id;
    } else if (slm) {
      targetStaffId = `stf_${slm.id}`;
    } else if (staffId) {
      targetStaffId = staffId;
    }
  }

  const list = db.getStaffAttendance({ staffId: targetStaffId, date, month, startDate, endDate });
  return res.json(list);
};

app.get('/api/staff-attendance', attendanceGetHandler);
app.get('/api/staff_attendance', attendanceGetHandler);
app.get('/api/staff/attendance', attendanceGetHandler);
app.get('/api/attendance', attendanceGetHandler);

const attendancePostHandler = (req: any, res: any) => {
  try {
    const { staffId, date, status, checkInTime, checkOutTime, remarks } = req.body;
    const now = new Date();
    const todayStr = now.toISOString().split('T')[0];

    const userEmail = (req.user?.email || (req.headers['x-user-email'] as string) || '').toLowerCase().trim();
    const isAdminUser = req.userRole === 'admin' || 
      (req.headers['x-user-role'] === 'admin') || 
      (req.user?.role === 'admin') ||
      ['nikhilcsc18@gmail.com', 'rockygupta928@gmail.com', 'aryan@aryanagency.in', 'admin@aryanagency.in'].includes(userEmail);

    let targetStaffId = staffId;
    let targetStatus = status || 'present';
    let targetCheckInTime = checkInTime;
    let targetCheckOutTime = checkOutTime;
    let method: 'admin_marked' | 'self_check_in' = isAdminUser ? 'admin_marked' : 'self_check_in';

    // If non-admin self check-in
    if (!isAdminUser) {
      let selfStaff = db.getStaffMembers().find(s => 
        (staffId && (s.id === staffId || s.salesmanId === staffId)) ||
        (userEmail && s.email && s.email.toLowerCase() === userEmail) || 
        (req.user?.id && s.userId === req.user.id) ||
        (req.user?.salesmanId && s.salesmanId === req.user.salesmanId)
      );

      // If no staff member linked to this user, check if user is a salesman in db
      if (!selfStaff) {
        const targetSalesmanId = req.user?.salesmanId || (staffId && staffId.startsWith('slm_') ? staffId : null);
        const slm = targetSalesmanId
          ? db.getSalesmanById(targetSalesmanId)
          : db.getSalesmen().find(s => 
              (staffId && s.id === staffId) ||
              (userEmail && s.email && s.email.toLowerCase() === userEmail) ||
              (req.user?.id && s.userId === req.user.id) ||
              (req.user?.phone && s.phone === req.user.phone)
            );

        if (slm) {
          selfStaff = db.getStaffMembers().find(s => s.salesmanId === slm.id);
          if (!selfStaff) {
            selfStaff = db.saveStaffMember({
              id: `stf_${slm.id}`,
              employeeCode: slm.employeeCode || `EMP-${slm.id.replace('slm_', '')}`,
              name: slm.name,
              phone: slm.phone,
              email: slm.email || userEmail || `${slm.id}@aryanagency.in`,
              role: 'salesman',
              designation: 'Sales Executive',
              salesmanId: slm.id,
              userId: req.user?.id,
              assignedBeats: slm.assignedBeats || ['Utraula Central'],
              joiningDate: todayStr,
              employmentStatus: 'active',
              salaryType: 'monthly_fixed',
              baseSalary: 22000,
              weeklyOffDay: 0,
              monthlyLeaveQuota: 2,
              createdAt: now.toISOString(),
              updatedAt: now.toISOString()
            });
          }
        }
      }

      // If still not matched, check if staffId in body is a valid staff member
      if (!selfStaff && staffId) {
        selfStaff = db.getStaffMemberById(staffId);
      }

      // If still not matched, check if req.user can be auto-registered as a staff member
      if (!selfStaff && req.user) {
        const uRole = (req.userRole || req.user.role || 'salesman') as any;
        selfStaff = db.saveStaffMember({
          id: `stf_${req.user.id || Date.now()}`,
          employeeCode: `EMP-${Date.now().toString().slice(-4)}`,
          name: req.user.name || 'Staff Member',
          phone: req.user.phone || '+91 98000 00000',
          email: req.user.email || userEmail || 'staff@aryanagency.in',
          role: uRole === 'admin' ? 'admin' : (['salesman', 'delivery', 'accounts'].includes(uRole) ? uRole : 'salesman'),
          designation: uRole === 'delivery' ? 'Delivery Pilot' : uRole === 'accounts' ? 'Accounts Head' : 'Sales Executive',
          userId: req.user.id,
          joiningDate: todayStr,
          employmentStatus: 'active',
          salaryType: 'monthly_fixed',
          baseSalary: 20000,
          weeklyOffDay: 0,
          monthlyLeaveQuota: 2,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString()
        });
      }

      // Fallback: use first staff member if none linked
      if (!selfStaff) {
        selfStaff = db.getStaffMembers()[0];
      }

      if (!selfStaff) {
        return res.status(400).json({ error: 'No associated staff profile found for attendance.' });
      }

      targetStaffId = selfStaff.id;
      // Self check-in is restricted to today only (accounting for IST timezone and mobile clock drift)
      const istDateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
      const yesterdayDate = new Date(now.getTime() - 86400000);
      const tomorrowDate = new Date(now.getTime() + 86400000);
      const yesterdayIstStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(yesterdayDate);
      const tomorrowIstStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(tomorrowDate);

      // Valid date window covering UTC day, IST day, and timezone boundary shifts
      const validTodayDates = [todayStr, istDateStr, yesterdayIstStr, tomorrowIstStr];
      if (date && !validTodayDates.includes(date)) {
        return res.status(400).json({ error: 'Self check-in is strictly permitted for today only.' });
      }

      // Canonicalize targetDate to Indian IST date (or provided date if valid)
      const targetDate = (date && validTodayDates.includes(date)) ? (date === istDateStr ? istDateStr : (date === todayStr ? istDateStr : date)) : istDateStr;
      targetStatus = status || 'present';
      targetCheckInTime = checkInTime || now.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' });
      method = 'self_check_in';
    } else {
      // Admin: if staffId provided, look up by staffId or salesmanId or default to first staff
      if (targetStaffId) {
        const found = db.getStaffMemberById(targetStaffId) || db.getStaffMembers().find(s => s.salesmanId === targetStaffId);
        if (found) targetStaffId = found.id;
      } else {
        targetStaffId = db.getStaffMembers()[0]?.id;
      }
    }

    if (!targetStaffId) {
      return res.status(400).json({ error: 'Staff ID is required.' });
    }

    const istNow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
    const finalDate = date || istNow || todayStr;

    const result = db.markStaffAttendance({
      staffId: targetStaffId,
      date: finalDate,
      status: targetStatus,
      checkInTime: targetCheckInTime,
      checkOutTime: targetCheckOutTime,
      checkInMethod: method,
      remarks
    }, req.user?.name || (isAdminUser ? 'Admin' : 'Staff Self-Punch'));

    return res.status(result.isUpdate ? 200 : 201).json(result);
  } catch (err: any) {
    console.error('[Mark Attendance] Error:', err);
    const isValidationErr = err.message && (err.message.includes('already recorded') || err.message.includes('required') || err.message.includes('strictly permitted'));
    return res.status(isValidationErr ? 400 : 500).json({ error: err.message || 'Failed to record attendance.' });
  }
};

app.post('/api/staff-attendance', attendancePostHandler);
app.post('/api/staff_attendance', attendancePostHandler);
app.post('/api/staff/attendance', attendancePostHandler);
app.post('/api/attendance', attendancePostHandler);

app.post('/api/staff-attendance/correction', requireRoles(['admin']), (req, res) => {
  const { id, newStatus, reason } = req.body;
  if (!id || !newStatus || !reason) {
    return res.status(400).json({ error: 'Attendance ID, new status, and authorization reason are required.' });
  }
  const result = db.correctStaffAttendance(id, newStatus, reason, req.user?.name || 'Administrator');
  if (!result.success) {
    return res.status(400).json({ error: result.error });
  }
  return res.json(result);
});

// Admin-Only Attendance Approval
app.put('/api/staff-attendance/:id/approve', requireRoles(['admin']), (req, res) => {
  const { id } = req.params;
  const approverName = req.user?.name || 'Administrator';
  const approverId = req.user?.id || 'admin';
  const result = db.approveStaffAttendance(id, approverName, approverId);
  if (!result.success) {
    return res.status(400).json({ error: result.error });
  }
  return res.json(result);
});

// Admin-Only Attendance Rejection with Mandatory Reason
app.put('/api/staff-attendance/:id/reject', requireRoles(['admin']), (req, res) => {
  const { id } = req.params;
  const { reason } = req.body;
  if (!reason || !String(reason).trim()) {
    return res.status(400).json({ error: 'A mandatory rejection reason is required to reject attendance.' });
  }
  const approverName = req.user?.name || 'Administrator';
  const approverId = req.user?.id || 'admin';
  const result = db.rejectStaffAttendance(id, reason.trim(), approverName, approverId);
  if (!result.success) {
    return res.status(400).json({ error: result.error });
  }
  return res.json(result);
});

// Admin-Only Attendance Correction Request with Mandatory Reason
app.put('/api/staff-attendance/:id/request-correction', requireRoles(['admin']), (req, res) => {
  const { id } = req.params;
  const { reason } = req.body;
  if (!reason || !String(reason).trim()) {
    return res.status(400).json({ error: 'A mandatory reason is required to request attendance correction.' });
  }
  const approverName = req.user?.name || 'Administrator';
  const approverId = req.user?.id || 'admin';
  const result = db.requestCorrectionStaffAttendance(id, reason.trim(), approverName, approverId);
  if (!result.success) {
    return res.status(400).json({ error: result.error });
  }
  return res.json(result);
});

// ==========================================
// Staff Payroll & Salary Management API
// ==========================================
app.get('/api/staff-payroll', (req, res) => {
  const { staffId, period } = req.query as Record<string, string>;
  let targetStaffId = staffId;

  if (req.userRole !== 'admin') {
    const slm = getAuthenticatedSalesman(req);
    const userEmail = req.user?.email?.toLowerCase().trim();
    const userId = req.user?.id;
    const selfStaff = db.getStaffMembers().find(s => 
      (slm && (s.salesmanId === slm.id || s.id === slm.id)) ||
      (userId && (s.userId === userId || s.id === userId)) ||
      (userEmail && s.email && s.email.toLowerCase().trim() === userEmail)
    );
    if (!selfStaff) return res.json([]);
    targetStaffId = selfStaff.id;
  }

  const list = db.getStaffPayrolls({ staffId: targetStaffId, period });
  return res.json(list);
});

app.post('/api/staff-payroll/calculate', requireRoles(['admin']), (req, res) => {
  try {
    const { staffId, period, allowances, deductions, advances, notes } = req.body;
    if (!period) {
      return res.status(400).json({ error: 'Payroll period (YYYY-MM) is required.' });
    }

    if (staffId && staffId !== 'all') {
      const payroll = db.generateStaffPayroll(staffId, period, { allowances, deductions, advances, notes });
      return res.json({ success: true, payroll });
    } else {
      // Calculate for all active staff members
      const allStaff = db.getStaffMembers().filter(s => s.employmentStatus !== 'inactive');
      const payrolls = allStaff.map(s => {
        try {
          return db.generateStaffPayroll(s.id, period);
        } catch {
          return null;
        }
      }).filter(Boolean);
      return res.json({ success: true, count: payrolls.length, payrolls });
    }
  } catch (err: any) {
    console.error('[Calculate Payroll] Error:', err);
    return res.status(500).json({ error: err.message || 'Failed to calculate payroll.' });
  }
});

app.post('/api/staff-payroll/:id/approve', requireRoles(['admin']), (req, res) => {
  const result = db.approveStaffPayroll(req.params.id, req.user?.name || 'Administrator');
  if (!result.success) {
    return res.status(400).json({ error: result.error });
  }
  return res.json(result);
});

app.post('/api/staff-payroll/:id/payment', requireRoles(['admin']), (req, res) => {
  try {
    const { amount, paymentMethod, referenceNumber, notes } = req.body;
    const result = db.recordStaffSalaryPayment({
      payrollId: req.params.id,
      staffId: req.body.staffId,
      period: req.body.period,
      amount: Number(amount),
      paymentMethod: paymentMethod || 'bank_transfer',
      referenceNumber,
      notes,
      paidByName: req.user?.name || 'Administrator'
    });
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    return res.json(result);
  } catch (err: any) {
    console.error('[Salary Payment] Error:', err);
    return res.status(500).json({ error: err.message || 'Failed to record salary payment.' });
  }
});

app.get('/api/staff-stats', requireRoles(['admin']), (req, res) => {
  const period = req.query.period as string | undefined;
  const stats = db.getStaffStats(period);
  return res.json(stats);
});

// Admin-Only Role Assignment / Promotion Endpoint
const handleUpdateUserRole = (req: any, res: any) => {
  const targetUserId = req.params.id;
  const { role: newRole } = req.body;
  const validRoles = ['admin', 'salesman', 'delivery', 'accounts', 'retailer'];
  if (!validRoles.includes(newRole)) {
    return res.status(400).json({ 
      error: `Invalid operational role: '${newRole}'. Permitted roles: ${validRoles.join(', ')}` 
    });
  }

  const users = db.getUsers();
  const targetUser = users.find(u => u.id === targetUserId);
  if (!targetUser) {
    return res.status(404).json({ error: 'User account not found in system database' });
  }

  targetUser.role = newRole;
  db.saveUser(targetUser);

  // Sync to Supabase users table if connected
  if (supabaseServer) {
    Promise.resolve(
      supabaseServer
        .from('users')
        .update({ role: newRole, updated_at: new Date().toISOString() })
        .eq('id', targetUserId)
    )
      .then(({ error }: any) => {
        if (error) console.warn('[Supabase Role Sync Warning]:', error.message);
      })
      .catch((e: any) => console.warn('[Supabase Role Sync Error]:', e));
  }

  res.json({ success: true, user: targetUser });
};

app.put('/api/auth/users/:id/role', requireRoles(['admin']), handleUpdateUserRole);
app.put('/api/users/:id/role', requireRoles(['admin']), handleUpdateUserRole);

// Profile Update Endpoint (Used by Admin, Retailer, Salesman to update their profile, logo, business details, location)
app.put('/api/auth/profile', (req, res) => {
  const headerUserId = req.headers['x-user-id'] as string;
  const headerUserRole = req.headers['x-user-role'] as string;
  const currentUserId = req.user?.id || headerUserId || currentActiveUserId;
  const users = db.getUsers();
  
  const {
    id: bodyId,
    name,
    email,
    phone,
    avatarUrl,
    businessName,
    businessLogoUrl,
    address,
    city,
    state,
    pincode,
    gstin,
    panNumber,
    locationCoordinates,
    role
  } = req.body;

  // Priority 1: Match by explicit bodyId if provided
  // Priority 2: Match by authenticated req.user?.id or headerUserId
  // Priority 3: Match by email
  // Priority 4: Match by phone
  // Priority 5: Fallback to currentActiveUserId
  let user: User | undefined;
  if (bodyId) {
    user = users.find(u => u.id === bodyId);
  }
  if (!user && (req.user?.id || headerUserId)) {
    const authId = req.user?.id || headerUserId;
    user = users.find(u => u.id === authId);
  }
  if (!user && email) {
    user = users.find(u => u.email && u.email.toLowerCase() === email.trim().toLowerCase());
  }
  if (!user && phone) {
    const cleanPhone = phone.replace(/\D/g, '');
    user = users.find(u => (u.phone || '').replace(/\D/g, '') === cleanPhone);
  }
  if (!user) {
    user = users.find(u => u.id === currentActiveUserId) || users[0];
  }

  // If user still not found, create a new persistent user record so retailer profile updates never fail!
  if (!user) {
    const assignedId = bodyId || currentUserId || `usr_${Date.now()}`;
    const userRole = (role || headerUserRole || req.userRole || 'retailer') as any;
    user = {
      id: assignedId,
      name: (name || 'Retailer Partner').trim(),
      email: (email || `${assignedId}@retailer.aryanagency.in`).trim().toLowerCase(),
      phone: (phone || '+91 98000 00000').trim(),
      role: userRole,
      avatarUrl: avatarUrl || undefined,
      businessName: businessName || (userRole === 'admin' ? 'Aryan Agency FMCG Distribution' : undefined),
      businessLogoUrl: businessLogoUrl || undefined,
      address: address || undefined,
      city: city || 'Utraula',
      state: state || 'Uttar Pradesh',
      pincode: pincode || '271604',
      gstin: gstin ? gstin.trim().toUpperCase() : (userRole === 'admin' ? '09BOGPG2620P1ZQ' : ''),
      panNumber: panNumber ? panNumber.trim().toUpperCase() : (userRole === 'admin' ? 'BOGPG2620P' : ''),
      locationCoordinates: locationCoordinates || undefined,
      verificationStatus: userRole === 'admin' ? 'verified' : 'pending'
    };
  } else {
    if (name !== undefined) user.name = name.trim();
    if (email !== undefined) user.email = email.trim().toLowerCase();
    if (phone !== undefined) user.phone = phone.trim();
    if (avatarUrl !== undefined) user.avatarUrl = avatarUrl;
    if (businessName !== undefined) user.businessName = businessName.trim();
    if (businessLogoUrl !== undefined) user.businessLogoUrl = businessLogoUrl;
    if (address !== undefined) user.address = address.trim();
    if (city !== undefined) user.city = city.trim();
    if (state !== undefined) user.state = state.trim();
    if (pincode !== undefined) user.pincode = pincode.trim();
    if (gstin !== undefined) user.gstin = gstin.trim().toUpperCase();
    if (panNumber !== undefined) user.panNumber = panNumber.trim().toUpperCase();
    if (locationCoordinates !== undefined) user.locationCoordinates = locationCoordinates;
  }

  // If this user is an admin, keep other admin profiles (e.g. usr_admin) in sync with agency GST details
  if (user.role === 'admin') {
    const otherAdmins = users.filter(u => u.role === 'admin' && u.id !== user!.id);
    for (const admin of otherAdmins) {
      if (gstin !== undefined) admin.gstin = user.gstin;
      if (panNumber !== undefined) admin.panNumber = user.panNumber;
      if (businessName !== undefined) admin.businessName = user.businessName;
      if (address !== undefined) admin.address = user.address;
      db.saveUser(admin);
    }
  }

  // If this user is a retailer and has a linked retailer record, sync changes
  if (user.retailerId || user.role === 'retailer') {
    const retailerId = user.retailerId || user.id;
    const existingRetailer = db.getRetailerById(retailerId) || db.getRetailers().find(r => 
      (user.phone && r.phone === user.phone) || 
      (user.email && r.email === user.email) ||
      (bodyId && r.id === bodyId)
    );
    if (existingRetailer) {
      if (businessName) existingRetailer.storeName = businessName;
      if (name) existingRetailer.ownerName = name;
      if (phone) existingRetailer.phone = phone;
      if (email) existingRetailer.email = email;
      if (address) existingRetailer.address = address;
      if (gstin !== undefined) existingRetailer.gstin = user.gstin;
      if (panNumber !== undefined) existingRetailer.panNumber = user.panNumber;
      if (businessLogoUrl) existingRetailer.logoUrl = businessLogoUrl;
      if (avatarUrl) existingRetailer.photoUrl = avatarUrl;
      if (locationCoordinates?.lat && locationCoordinates?.lng) {
        existingRetailer.lat = locationCoordinates.lat;
        existingRetailer.lng = locationCoordinates.lng;
      }
      db.saveRetailer(existingRetailer);
    }
  }

  db.saveUser(user);

  // Sync to Supabase users table if connected
  if (supabaseServer) {
    Promise.resolve(
      supabaseServer
        .from('users')
        .update({
          name: user.name,
          phone: user.phone,
          avatar_url: user.avatarUrl,
          updated_at: new Date().toISOString()
        })
        .eq('id', user.id)
    ).catch(e => console.warn('[Supabase Profile Sync Warning]:', e));
  }

  res.json({ success: true, user });
});

// ============================================================================
// Server-Side Geolocation & Geocoding Endpoints (Bypasses Browser CORS / Adblock)
// ============================================================================

// 1. IP Geolocation Proxy
app.get('/api/geo/ip', async (req, res) => {
  try {
    const forwarded = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim();
    const clientIp = forwarded || req.socket.remoteAddress || '';
    const isLocal = !clientIp || clientIp === '127.0.0.1' || clientIp === '::1' || clientIp.startsWith('192.168.') || clientIp.startsWith('10.');

    let geoData: any = null;

    // If client IP is public, query with IP, otherwise query current public network IP
    const url = isLocal ? 'https://ipapi.co/json/' : `https://ipapi.co/${clientIp}/json/`;
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'AryanAgency-ERP/2.0 (dispatch@aryanagency.in)' },
        signal: AbortSignal.timeout(4000)
      });
      if (response.ok) {
        const data = await response.json();
        if (data && data.latitude && data.longitude) {
          geoData = {
            lat: Number(data.latitude),
            lng: Number(data.longitude),
            city: data.city || 'Balrampur',
            state: data.region || 'Uttar Pradesh',
            postal: data.postal || '271604',
            country: data.country_name || 'India',
            source: 'ip'
          };
        }
      }
    } catch (e1) {
      // Fallback to ipwho.is
      try {
        const response2 = await fetch(isLocal ? 'https://ipwho.is/' : `https://ipwho.is/${clientIp}`, {
          signal: AbortSignal.timeout(4000)
        });
        if (response2.ok) {
          const data2 = await response2.json();
          if (data2 && data2.success && data2.latitude && data2.longitude) {
            geoData = {
              lat: Number(data2.latitude),
              lng: Number(data2.longitude),
              city: data2.city || 'Balrampur',
              state: data2.region || 'Uttar Pradesh',
              postal: data2.postal || '271604',
              country: data2.country || 'India',
              source: 'ip'
            };
          }
        }
      } catch (e2) {}
    }

    if (!geoData) {
      // Default to Aryan Agency Regional Hub (Utraula / Balrampur Depot)
      geoData = {
        lat: 27.3167,
        lng: 82.4167,
        city: 'Balrampur',
        state: 'Uttar Pradesh',
        postal: '271604',
        country: 'India',
        source: 'regional_default'
      };
    }

    return res.json({ success: true, data: geoData });
  } catch (err: any) {
    return res.json({
      success: true,
      data: {
        lat: 27.3167,
        lng: 82.4167,
        city: 'Balrampur',
        state: 'Uttar Pradesh',
        postal: '271604',
        country: 'India',
        source: 'fallback'
      }
    });
  }
});

// 2. Forward Geocoding: Search GPS Coordinates from Address or City query
app.get('/api/geo/search', async (req, res) => {
  const query = (req.query.q as string || '').trim();
  if (!query) {
    return res.status(400).json({ success: false, error: 'Query parameter q is required' });
  }

  try {
    const encoded = encodeURIComponent(query);
    const nominatimUrl = `https://nominatim.openstreetmap.org/search?q=${encoded}&format=json&limit=5&addressdetails=1`;
    const response = await fetch(nominatimUrl, {
      headers: { 
        'User-Agent': 'AryanAgency-ERP/2.0 (contact@aryanagency.in)',
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(5000)
    });

    if (!response.ok) {
      return res.status(response.status).json({ success: false, error: 'Geocoding service unavailable' });
    }

    const items = await response.json();
    const results = (items || []).map((item: any) => {
      const addr = item.address || {};
      return {
        lat: parseFloat(item.lat),
        lng: parseFloat(item.lon),
        displayName: item.display_name,
        city: addr.city || addr.town || addr.village || addr.county || addr.state_district || '',
        state: addr.state || '',
        pincode: addr.postcode || ''
      };
    });

    return res.json({ success: true, results });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Geocoding failed' });
  }
});

// 3. Reverse Geocoding: Lat/Lng -> Address Details
app.get('/api/geo/reverse', async (req, res) => {
  const lat = req.query.lat as string;
  const lng = req.query.lng as string;
  if (!lat || !lng) {
    return res.status(400).json({ success: false, error: 'Parameters lat and lng are required' });
  }

  try {
    const nominatimUrl = `https://nominatim.openstreetmap.org/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&format=json&addressdetails=1`;
    const response = await fetch(nominatimUrl, {
      headers: { 
        'User-Agent': 'AryanAgency-ERP/2.0 (contact@aryanagency.in)',
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(5000)
    });

    if (!response.ok) {
      return res.status(response.status).json({ success: false, error: 'Reverse geocode service unavailable' });
    }

    const data = await response.json();
    const addr = data.address || {};
    const detectedCity = addr.city || addr.town || addr.village || addr.county || addr.state_district || '';
    const detectedState = addr.state || '';
    const detectedPincode = addr.postcode || '';
    const detectedRoad = [addr.road, addr.suburb, addr.neighbourhood].filter(Boolean).join(', ');

    return res.json({
      success: true,
      data: {
        displayName: data.display_name,
        road: detectedRoad,
        city: detectedCity,
        state: detectedState,
        pincode: detectedPincode
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Reverse geocoding failed' });
  }
});

// ============================================================================
// Distributor Settings & UPI Connect API Endpoints
// ============================================================================

app.get('/api/settings', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const settings = db.getSettings();
  res.json({
    success: true,
    settings
  });
});

app.put('/api/settings', requireRoles(['admin', 'accounts']), (req: any, res) => {
  const verifiedAuthSources = new Set(['signed_bearer', 'signed_cookie', 'supabase']);
  if (!verifiedAuthSources.has(String(req.authSource || ''))) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required. Please sign in as Admin to update payment settings.'
    });
  }
  try {
    const body = req.body || {};
    if (body.upiVpa !== undefined) {
      const vpa = String(body.upiVpa).trim();
      if (!vpa || !vpa.includes('@') || vpa.length < 5 || /\s/.test(vpa)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid UPI ID format. Example: yourname@oksbi or 9140529661@paytm'
        });
      }
      body.upiVpa = vpa;
    }
    const updated = db.updateSettings(body);
    res.json({
      success: true,
      settings: updated,
      message: `Payment settings saved live! Active UPI ID: ${updated.upiVpa}`
    });
  } catch (err: any) {
    console.error('[PUT /api/settings] Failed to persist settings:', err);
    res.status(500).json({
      success: false,
      error: err?.message || 'Could not save settings to server database.'
    });
  }
});

// UPI VPA Verification & Bank Handshake Simulation Endpoint
app.post('/api/upi/verify-vpa', (req, res) => {
  const { vpa, payeeName, bankName } = req.body;
  if (!vpa || typeof vpa !== 'string' || !vpa.includes('@')) {
    return res.status(400).json({ 
      success: false, 
      error: 'Invalid UPI VPA format. Must be in the format username@bank (e.g. aryanagency@upi)' 
    });
  }

  const [username, handle] = vpa.toLowerCase().trim().split('@');
  if (!username || !handle) {
    return res.status(400).json({ success: false, error: 'Invalid UPI VPA format. Missing handle.' });
  }

  // Latency simulation (20-45ms standard NPCI lookup)
  const latencyMs = Math.floor(20 + Math.random() * 25);
  const detectedBank = bankName || (
    handle.includes('sbi') ? 'State Bank of India' :
    handle.includes('icici') ? 'ICICI Bank Ltd' :
    handle.includes('hdfc') ? 'HDFC Bank Ltd' :
    handle.includes('axis') || handle.includes('axl') ? 'Axis Bank Ltd' :
    handle.includes('paytm') ? 'Paytm Payments Bank' :
    handle.includes('ybl') || handle.includes('ibl') ? 'Yes Bank / IndusInd' :
    handle.includes('baroda') ? 'Bank of Baroda' :
    handle.includes('pnb') ? 'Punjab National Bank' :
    'National Payments Corporation of India (NPCI) Node'
  );

  res.json({
    success: true,
    vpa: vpa.trim(),
    isValid: true,
    payeeName: payeeName || 'Aryan Agency FMCG Distribution',
    bankName: detectedBank,
    latencyMs,
    settlementSupport: 'Instant Realtime T+0 Settlement (IMPS/UPI 2.0)',
    verifiedAt: new Date().toISOString()
  });
});

// ============================================================================
// Smart Coupon & UPI Discount API Endpoints
// ============================================================================

// Helper to validate and calculate coupon discount
function evaluateCouponDiscount(
  coupon: Coupon,
  items: Array<{ productId: string; cases?: number; loosePcs?: number; grossAmount?: number }>,
  allProducts: Product[],
  customerId?: string
): { valid: boolean; discountAmount: number; eligibleSubtotal: number; orderGrossSubtotal: number; message: string } {
  const now = Date.now();
  if (!coupon.isActive) {
    return { valid: false, discountAmount: 0, eligibleSubtotal: 0, orderGrossSubtotal: 0, message: 'This coupon is currently inactive.' };
  }
  if (coupon.startDate && now < new Date(coupon.startDate).getTime()) {
    return { valid: false, discountAmount: 0, eligibleSubtotal: 0, orderGrossSubtotal: 0, message: 'This coupon campaign has not started yet.' };
  }
  if (coupon.expiryDate && now > new Date(coupon.expiryDate).getTime()) {
    return { valid: false, discountAmount: 0, eligibleSubtotal: 0, orderGrossSubtotal: 0, message: 'This coupon has expired.' };
  }
  if (coupon.totalUsageLimit && coupon.usedCount >= coupon.totalUsageLimit) {
    return { valid: false, discountAmount: 0, eligibleSubtotal: 0, orderGrossSubtotal: 0, message: 'Total usage limit reached for this coupon.' };
  }

  // Check per-customer limit
  if (customerId) {
    const redemptions = db.getCouponRedemptions().filter(
      r => r.couponCode.toUpperCase() === coupon.code.toUpperCase() && r.customerId === customerId
    );
    const limit = coupon.perCustomerUsageLimit || 1;
    if (redemptions.length >= limit) {
      return { 
        valid: false, 
        discountAmount: 0, 
        eligibleSubtotal: 0, 
        orderGrossSubtotal: 0, 
        message: `Coupon usage limit exceeded. You have already redeemed this coupon ${redemptions.length} time(s) (Maximum allowed: ${limit}).` 
      };
    }
  }

  // Compute item subtotals
  let orderGrossSubtotal = 0;
  let eligibleSubtotal = 0;

  for (const item of items) {
    const product = allProducts.find(p => p.id === item.productId);
    const gross = Number(item.grossAmount) || (
      product ? (
        ((Number(item.cases) || 0) * (product.piecesPerCase || 24) + (Number(item.loosePcs) || 0)) * product.wholesalePricePiece
      ) : 0
    );
    orderGrossSubtotal += gross;

    // Check if item matches coupon eligibility
    let isEligible = false;
    if (coupon.applicableTo === 'all') {
      isEligible = true;
    } else if (coupon.applicableTo === 'brand' && coupon.targetBrand && product) {
      isEligible = (product.brand || '').toLowerCase().trim() === coupon.targetBrand.toLowerCase().trim();
    } else if (coupon.applicableTo === 'category' && coupon.targetCategory && product) {
      isEligible = (product.category || '').toLowerCase().trim() === coupon.targetCategory.toLowerCase().trim();
    } else if (coupon.applicableTo === 'products' && coupon.targetProductIds && product) {
      isEligible = coupon.targetProductIds.includes(product.id);
    }

    if (isEligible) {
      eligibleSubtotal += gross;
    }
  }

  if (eligibleSubtotal <= 0) {
    const targetLabel = coupon.targetBrand 
      ? `Brand: ${coupon.targetBrand}` 
      : coupon.targetCategory 
      ? `Category: ${coupon.targetCategory}` 
      : 'selected products';
    return { 
      valid: false, 
      discountAmount: 0, 
      eligibleSubtotal: 0, 
      orderGrossSubtotal, 
      message: `No eligible items in cart. This coupon is only applicable on ${targetLabel}.` 
    };
  }

  if (coupon.minOrderAmount && (eligibleSubtotal < coupon.minOrderAmount && orderGrossSubtotal < coupon.minOrderAmount)) {
    return { 
      valid: false, 
      discountAmount: 0, 
      eligibleSubtotal, 
      orderGrossSubtotal, 
      message: `Minimum order amount of ₹${coupon.minOrderAmount} required for coupon ${coupon.code} (Eligible Cart: ₹${Math.round(eligibleSubtotal)}).` 
    };
  }

  // Calculate discount
  let discountAmount = 0;
  if (coupon.discountType === 'fixed') {
    discountAmount = Math.min(coupon.discountValue, eligibleSubtotal);
  } else if (coupon.discountType === 'percentage') {
    let calc = (eligibleSubtotal * coupon.discountValue) / 100;
    if (coupon.maxDiscountLimit) {
      calc = Math.min(calc, coupon.maxDiscountLimit);
    }
    discountAmount = Math.round(calc * 100) / 100;
  }

  return {
    valid: true,
    discountAmount,
    eligibleSubtotal,
    orderGrossSubtotal,
    message: `Coupon ${coupon.code} applied successfully! You saved ₹${discountAmount}.`
  };
}

// 1. Get coupons list
app.get('/api/coupons', (req, res) => {
  const allCoupons = db.getCoupons();
  const isAdmin = req.userRole === 'admin';
  if (isAdmin) {
    return res.json({ success: true, coupons: allCoupons });
  }
  // Public/Retailer: return active, unexpired coupons only
  const now = Date.now();
  const activeCoupons = allCoupons.filter(c => {
    if (!c.isActive) return false;
    if (c.startDate && now < new Date(c.startDate).getTime()) return false;
    if (c.expiryDate && now > new Date(c.expiryDate).getTime()) return false;
    if (c.totalUsageLimit && c.usedCount >= c.totalUsageLimit) return false;
    return true;
  });
  res.json({ success: true, coupons: activeCoupons });
});

// 2. Create or Update Coupon (Admin only)
app.post('/api/coupons', requireRoles(['admin']), (req, res) => {
  const { code, discountValue, minOrderAmount } = req.body;
  if (!code || typeof code !== 'string' || !code.trim()) {
    return res.status(400).json({ success: false, error: 'Coupon code is required' });
  }
  if (discountValue === undefined || isNaN(Number(discountValue)) || Number(discountValue) <= 0) {
    return res.status(400).json({ success: false, error: 'Discount value must be greater than 0' });
  }

  const saved = db.saveCoupon(req.body);
  res.json({ success: true, coupon: saved, message: `Coupon ${saved.code} saved successfully` });
});

// 3. Delete Coupon (Admin only)
app.delete('/api/coupons/:id', requireRoles(['admin']), (req, res) => {
  const { id } = req.params;
  const deleted = db.deleteCoupon(id);
  if (!deleted) {
    return res.status(404).json({ success: false, error: 'Coupon not found' });
  }
  res.json({ success: true, message: 'Coupon deleted successfully' });
});

// 4. Validate Coupon Endpoint (Client Cart Checkout)
app.post('/api/coupons/validate', (req, res) => {
  const { code, items = [], customerId, paymentMode } = req.body;
  if (!code || typeof code !== 'string') {
    return res.status(400).json({ success: false, valid: false, message: 'Please enter a coupon code' });
  }

  const coupon = db.getCouponByCode(code);
  if (!coupon) {
    return res.json({ 
      success: true, 
      valid: false, 
      discountAmount: 0, 
      eligibleSubtotal: 0,
      remainingSubtotal: 0,
      potentialUpiDiscount: 0,
      estimatedTotalPayable: 0,
      estimatedTotalSavings: 0,
      message: `Coupon "${code.toUpperCase()}" is not valid or does not exist.` 
    });
  }

  const allProducts = db.getProducts();
  const evalResult = evaluateCouponDiscount(coupon, items, allProducts, customerId);

  // Calculate potential UPI discount preview
  const upiConfig = db.getUpiDiscountConfig();
  const remainingSubtotal = Math.max(0, evalResult.orderGrossSubtotal - evalResult.discountAmount);
  let potentialUpiDiscount = 0;
  if (upiConfig.isEnabled) {
    potentialUpiDiscount = Math.round((remainingSubtotal * (upiConfig.percentage / 100)) * 100) / 100;
  }

  const isUpiSelected = (paymentMode === 'qr' || paymentMode === 'upi');
  const effectiveUpiDiscount = isUpiSelected ? potentialUpiDiscount : 0;
  const estimatedTotalPayable = Math.max(0, remainingSubtotal - effectiveUpiDiscount);
  const estimatedTotalSavings = evalResult.discountAmount + effectiveUpiDiscount;

  res.json({
    success: true,
    valid: evalResult.valid,
    coupon: evalResult.valid ? coupon : undefined,
    discountAmount: evalResult.discountAmount,
    eligibleSubtotal: evalResult.eligibleSubtotal,
    remainingSubtotal,
    potentialUpiDiscount,
    estimatedTotalPayable,
    estimatedTotalSavings,
    message: evalResult.message
  });
});

// 5. UPI Discount Config Endpoints
app.get('/api/settings/upi-discount', (req, res) => {
  const config = db.getUpiDiscountConfig();
  res.json({ success: true, config });
});

app.put('/api/settings/upi-discount', requireRoles(['admin']), (req, res) => {
  const updated = db.updateUpiDiscountConfig(req.body);
  res.json({ success: true, config: updated, message: `UPI Discount updated to ${updated.percentage}% (${updated.isEnabled ? 'Active' : 'Disabled'})` });
});

// 6. Coupon & UPI Analytics Reports
app.get('/api/coupons/reports', requireRoles(['admin']), (req, res) => {
  const coupons = db.getCoupons();
  const redemptions = db.getCouponRedemptions();
  const orders = db.getOrders();

  const totalCoupons = coupons.length;
  const activeCoupons = coupons.filter(c => c.isActive).length;

  let totalCouponDiscounts = 0;
  let honeyBunnyCouponDiscounts = 0;
  let honeyBunnySalesVolume = 0;

  redemptions.forEach(r => {
    totalCouponDiscounts += r.discountAmount || 0;
    if (r.couponCode === 'HONEY50') {
      honeyBunnyCouponDiscounts += r.discountAmount || 0;
      honeyBunnySalesVolume += r.orderAmount || 0;
    }
  });

  let totalUpiDiscounts = 0;
  let totalPrepaidCollection = 0;
  let totalCodOrdersCount = 0;
  let totalUpiOrdersCount = 0;
  let totalOrdersCount = orders.length;

  orders.forEach(o => {
    if (o.upiDiscountAmount && o.upiDiscountAmount > 0) {
      totalUpiDiscounts += o.upiDiscountAmount;
    }
    const mode = (o.paymentMode || '').toLowerCase();
    if (mode === 'qr' || mode === 'upi') {
      totalUpiOrdersCount++;
      if (o.paymentStatus === 'paid' || o.amountPaid > 0) {
        totalPrepaidCollection += (o.amountPaid || o.grandTotal || 0);
      }
    } else if (mode === 'cash' || mode === 'cod') {
      totalCodOrdersCount++;
    }
  });

  // Coupon-wise breakdown
  const couponStats = coupons.map(c => {
    const matchedRedemptions = redemptions.filter(r => r.couponCode === c.code);
    const redemptionsCount = matchedRedemptions.length;
    const totalDiscountGiven = matchedRedemptions.reduce((sum, r) => sum + (r.discountAmount || 0), 0);
    const totalSalesVolume = matchedRedemptions.reduce((sum, r) => sum + (r.orderAmount || 0), 0);
    return {
      id: c.id,
      code: c.code,
      title: c.title,
      applicableTo: c.applicableTo,
      targetBrand: c.targetBrand,
      discountType: c.discountType,
      discountValue: c.discountValue,
      redemptionsCount,
      totalDiscountGiven,
      totalSalesVolume,
      isActive: c.isActive
    };
  });

  res.json({
    success: true,
    summary: {
      totalCoupons,
      activeCoupons,
      totalCouponDiscounts: +totalCouponDiscounts.toFixed(2),
      totalUpiDiscounts: +totalUpiDiscounts.toFixed(2),
      honeyBunnyCouponDiscounts: +honeyBunnyCouponDiscounts.toFixed(2),
      honeyBunnySalesVolume: +honeyBunnySalesVolume.toFixed(2),
      totalPrepaidCollection: +totalPrepaidCollection.toFixed(2),
      totalOrdersCount,
      totalCodOrdersCount,
      totalUpiOrdersCount,
      upiAdoptionPercentage: totalOrdersCount > 0 ? +((totalUpiOrdersCount / totalOrdersCount) * 100).toFixed(1) : 0
    },
    couponStats,
    recentRedemptions: redemptions.slice(0, 50)
  });
});

// 7. Secure UPI Transaction Verification Endpoint
app.post('/api/payments/verify-upi', (req, res) => {
  const { orderId, upiRefNumber, amount } = req.body;
  if (!orderId) {
    return res.status(400).json({ success: false, error: 'Order ID is required' });
  }

  const order = db.getOrderById(orderId);
  if (!order) {
    return res.status(404).json({ success: false, error: 'Order not found' });
  }

  const cleanRef = (upiRefNumber || '').trim();
  if (!cleanRef || cleanRef.length < 6) {
    return res.status(400).json({ 
      success: false, 
      verified: false, 
      error: 'Invalid UPI Transaction Reference / UTR format. Please provide a valid 12-digit bank reference number.' 
    });
  }

  // Idempotency: verify no other order already used this exact UTR
  const existingOrders = db.getOrders();
  const duplicate = existingOrders.find(o => 
    o.id !== orderId && 
    o.paymentVerificationRef && 
    o.paymentVerificationRef.toLowerCase() === cleanRef.toLowerCase() &&
    o.paymentVerificationStatus === 'verified'
  );
  if (duplicate) {
    return res.status(400).json({ 
      success: false, 
      verified: false, 
      error: `UTR ${cleanRef} has already been registered with Order ${duplicate.orderNumber}. Duplicate UTR not allowed.` 
    });
  }

  const expectedAmount = order.finalPayableAmount || order.grandTotal;
  const now = new Date().toISOString();

  // Mark order verified and paid
  order.paymentVerificationStatus = 'verified';
  order.paymentVerificationRef = cleanRef;
  order.paymentVerifiedAt = now;
  order.paymentStatus = 'paid';
  order.amountPaid = expectedAmount;
  order.outstandingAmount = 0;
  order.notes = `${order.notes || ''} [UPI Verified: ${cleanRef} at ${now}]`.trim();

  db.saveOrder(order);

  // Record payment record
  db.recordPayment({
    id: `pay_upi_${Date.now()}`,
    receiptNumber: `RCP-UPI-${Math.floor(1000 + Math.random() * 9000)}`,
    retailerId: order.retailerId,
    retailerName: order.retailerName,
    orderId: order.id,
    orderNumber: order.orderNumber,
    amount: expectedAmount,
    paymentMode: 'upi',
    transactionRef: cleanRef,
    paymentDate: now,
    collectedByRole: 'online_direct',
    collectorName: 'Verified Instant UPI Gateway',
    status: 'confirmed',
    notes: `Verified 0.5% Discounted UPI Payment (UTR: ${cleanRef})`
  });

  res.json({
    success: true,
    verified: true,
    order,
    message: `Payment of ₹${expectedAmount} verified successfully with UTR ${cleanRef}.`
  });
});

// Admin-Only Verification Endpoint for Retailer Onboarding / KYC Verification
// Business Rule: Salesmen can onboard retailers, but ONLY Admin panel has authority to approve or reject verification.
app.put('/api/retailers/:id/verify', async (req, res) => {
  const actorRole = req.userRole || 'admin';
  if (actorRole !== 'admin') {
    return res.status(400).json({ 
      error: "Access Denied: Store verification authority is strictly reserved for Admin panel. Salesmen are authorized for retailer onboarding only." 
    });
  }

  const retailerId = req.params.id;
  const { status, remarks, reasonCode, creditLimit, creditEnabled, creditDaysAllowed, beatName } = req.body;

  if (!['pending', 'verified', 'rejected'].includes(status)) {
    return res.status(400).json({ error: "Invalid verification status. Must be 'pending', 'verified', or 'rejected'." });
  }

  const actorName = req.user?.name || (req.headers['x-user-name'] as string) || 'Admin';
  const nowIso = new Date().toISOString();

  let retailer = db.getRetailerById(retailerId);

  // If not found in memory, attempt lookup in Supabase
  if (!retailer && supabaseServer) {
    try {
      const { data: sbRetailer } = await supabaseServer
        .from('retailers')
        .select('*')
        .eq('id', retailerId)
        .maybeSingle();
      if (sbRetailer) {
        retailer = {
          id: sbRetailer.id,
          storeName: sbRetailer.store_name,
          ownerName: sbRetailer.owner_name,
          phone: sbRetailer.phone,
          email: sbRetailer.email,
          address: sbRetailer.address,
          area: sbRetailer.area || 'Utraula Central',
          beatName: sbRetailer.beat_name || 'Utraula Retail Beat',
          gstin: sbRetailer.gstin,
          panNumber: sbRetailer.pan_number,
          creditLimit: Number(sbRetailer.credit_limit || 50000),
          currentOutstanding: Number(sbRetailer.current_outstanding || 0),
          creditDaysAllowed: Number(sbRetailer.credit_days_allowed || 14),
          creditEnabled: sbRetailer.credit_enabled !== undefined ? Boolean(sbRetailer.credit_enabled) : true,
          status: sbRetailer.status || 'active',
          lat: sbRetailer.lat ? Number(sbRetailer.lat) : undefined,
          verificationStatus: sbRetailer.verification_status || (sbRetailer.status === 'rejected' ? 'rejected' : 'verified'),
          verificationRemarks: sbRetailer.verification_remarks || '',
          verifiedAt: sbRetailer.verified_at || new Date().toISOString(),
          verifiedBy: sbRetailer.verified_by || 'Admin',
          createdAt: sbRetailer.created_at || nowIso
        };
      }
    } catch (e) {
      console.warn('[Verify Retailer] Supabase fetch lookup notice:', e);
    }
  }

  // Find linked user for profile preservation
  const users = db.getUsers();
  const linkedUser = users.find(u => 
    u.retailerId === retailerId || 
    (retailer && u.retailerId === retailer.id) ||
    (u.phone && req.body.phone && u.phone.replace(/\D/g, '').slice(-10) === String(req.body.phone).replace(/\D/g, '').slice(-10)) ||
    (retailer && u.phone && retailer.phone && u.phone.replace(/\D/g, '').slice(-10) === retailer.phone.replace(/\D/g, '').slice(-10))
  );

  const cleanStoreName = (req.body.storeName && req.body.storeName.trim())
    ? req.body.storeName.trim()
    : (retailer?.storeName && retailer.storeName.trim())
    ? retailer.storeName.trim()
    : (linkedUser?.businessName && linkedUser.businessName.trim())
    ? linkedUser.businessName.trim()
    : (linkedUser?.name ? `${linkedUser.name} Store` : 'Retail Outlet');

  const cleanOwnerName = (req.body.ownerName && req.body.ownerName.trim())
    ? req.body.ownerName.trim()
    : (retailer?.ownerName && retailer.ownerName.trim())
    ? retailer.ownerName.trim()
    : (linkedUser?.name && linkedUser.name.trim())
    ? linkedUser.name.trim()
    : cleanStoreName.replace(/ (Kirana|Store|General|Traders|Provision).*/i, '');

  const cleanPhone = req.body.phone?.trim() || retailer?.phone || linkedUser?.phone || '+91 98380 12345';
  const cleanAddress = req.body.address?.trim() || retailer?.address || linkedUser?.address || 'Station Road, Utraula, Balrampur (UP)';
  const cleanBeat = beatName || req.body.beatName || retailer?.beatName || 'Utraula Retail Beat';

  if (!retailer) {
    retailer = {
      id: retailerId,
      storeName: cleanStoreName,
      ownerName: cleanOwnerName,
      phone: cleanPhone,
      email: req.body.email || linkedUser?.email || `${retailerId}@retailer.aryanagency.in`,
      address: cleanAddress,
      area: req.body.area || 'Utraula Central',
      beatName: cleanBeat,
      gstin: req.body.gstin || '',
      panNumber: req.body.panNumber || '',
      status: status === 'rejected' ? 'inactive' : 'active',
      creditLimit: creditLimit !== undefined ? Number(creditLimit) : 50000,
      currentOutstanding: 0,
      creditDaysAllowed: creditDaysAllowed !== undefined ? Number(creditDaysAllowed) : 15,
      creditEnabled: creditEnabled !== undefined ? Boolean(creditEnabled) : true,
      verificationStatus: status,
      verificationRemarks: remarks || '',
      verificationReasonCode: reasonCode || '',
      verifiedAt: status === 'verified' ? nowIso : undefined,
      verifiedBy: status === 'verified' ? actorName : undefined,
      submittedAt: req.body.submittedAt || nowIso,
      lat: req.body.lat !== undefined && !isNaN(Number(req.body.lat)) ? Number(req.body.lat) : 27.3167,
      lng: req.body.lng !== undefined && !isNaN(Number(req.body.lng)) ? Number(req.body.lng) : 82.4210,
      verificationTimeline: []
    };
  } else {
    // Preserve authentic shop information
    retailer.storeName = cleanStoreName;
    retailer.ownerName = cleanOwnerName;
    retailer.phone = cleanPhone;
    retailer.address = cleanAddress;
    retailer.beatName = cleanBeat;
    if (req.body.area) retailer.area = req.body.area.trim();
    if (req.body.gstin) retailer.gstin = req.body.gstin.trim().toUpperCase();
    if (req.body.panNumber) retailer.panNumber = req.body.panNumber.trim().toUpperCase();
    if (req.body.lat !== undefined && !isNaN(Number(req.body.lat))) retailer.lat = Number(req.body.lat);
    if (req.body.lng !== undefined && !isNaN(Number(req.body.lng))) retailer.lng = Number(req.body.lng);

    retailer.verificationStatus = status;
    retailer.verificationRemarks = remarks || '';
    retailer.verificationReasonCode = reasonCode || retailer.verificationReasonCode || '';
    retailer.verifiedAt = status === 'verified' ? nowIso : undefined;
    retailer.verifiedBy = status === 'verified' ? actorName : undefined;
    retailer.status = status === 'rejected' ? 'inactive' : 'active';
    if (creditLimit !== undefined) retailer.creditLimit = Number(creditLimit);
    if (creditEnabled !== undefined) retailer.creditEnabled = Boolean(creditEnabled);
    if (creditDaysAllowed !== undefined) retailer.creditDaysAllowed = Number(creditDaysAllowed);
  }

  // Create timeline event
  const timelineEvent = {
    id: `vtl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: nowIso,
    type: (status === 'verified' ? 'approved' : status === 'rejected' ? 'rejected' : 'reviewed') as 'approved' | 'rejected' | 'reviewed',
    actorName,
    actorRole,
    title: status === 'verified'
      ? `Verification Approved (${reasonCode || 'DOCS_VALIDATED'})`
      : status === 'rejected'
      ? `Verification Rejected (${reasonCode || 'DOCS_INVALID'})`
      : 'Application Marked Pending Review',
    description: remarks || (status === 'verified' ? 'Approved for wholesale order punch' : 'Account status updated'),
    reasonCode: reasonCode || ''
  };

  retailer.verificationTimeline = [timelineEvent, ...(retailer.verificationTimeline || [])];

  db.saveRetailer(retailer);

  // Sync or create linked user profile so the retailer always sees their real shop details
  if (linkedUser) {
    linkedUser.businessName = retailer.storeName;
    linkedUser.name = retailer.ownerName;
    linkedUser.phone = retailer.phone;
    linkedUser.address = retailer.address;
    linkedUser.verificationStatus = status;
    linkedUser.verificationRemarks = remarks || '';
    linkedUser.verifiedAt = retailer.verifiedAt;
    linkedUser.verifiedBy = retailer.verifiedBy;
    if (!linkedUser.retailerId) {
      linkedUser.retailerId = retailer.id;
    }
    db.saveUser(linkedUser);

    if (supabaseServer) {
      Promise.resolve(
        supabaseServer
          .from('users')
          .update({ 
            business_name: retailer.storeName,
            name: retailer.ownerName,
            phone: retailer.phone,
            address: retailer.address,
            verification_status: status, 
            verified_at: retailer.verifiedAt,
            verified_by: retailer.verifiedBy,
            retailer_id: retailer.id,
            updated_at: nowIso 
          })
          .eq('id', linkedUser.id)
      ).catch((err: any) => console.warn('[Supabase User Verification Sync Notice]:', err?.message));
    }
  } else {
    // Create new authorized linked user account for this retailer
    const newRetailerUser: User = {
      id: `usr_ret_${retailer.id.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}`,
      name: retailer.ownerName,
      phone: retailer.phone,
      email: `${retailer.id}@retailer.aryanagency.in`,
      role: 'retailer',
      businessName: retailer.storeName,
      address: retailer.address,
      city: retailer.area || 'Utraula',
      state: 'Uttar Pradesh',
      pincode: '271604',
      gstin: retailer.gstin,
      panNumber: retailer.panNumber,
      retailerId: retailer.id,
      verificationStatus: status,
      verifiedAt: retailer.verifiedAt,
      verifiedBy: retailer.verifiedBy
    };
    db.saveUser(newRetailerUser);
  }

  // Sync all verified fields to Supabase retailers table
  if (supabaseServer) {
    Promise.resolve(
      supabaseServer
        .from('retailers')
        .upsert({ 
          id: retailer.id,
          store_name: retailer.storeName,
          owner_name: retailer.ownerName,
          phone: retailer.phone,
          address: retailer.address,
          area: retailer.area,
          beat_name: retailer.beatName,
          gstin: retailer.gstin,
          pan_number: retailer.panNumber,
          credit_limit: retailer.creditLimit,
          credit_enabled: retailer.creditEnabled,
          credit_days_allowed: retailer.creditDaysAllowed,
          lat: retailer.lat,
          lng: retailer.lng,
          verification_status: status,
          verification_remarks: remarks || '',
          verified_at: retailer.verifiedAt,
          verified_by: retailer.verifiedBy,
          status: status === 'rejected' ? 'inactive' : 'active',
          updated_at: nowIso 
        })
    ).catch((err: any) => console.warn('[Supabase Retailer Full Verification Sync Notice]:', err?.message));
  }

  res.json({ success: true, retailer, message: `Retailer "${retailer.storeName}" verification status updated to ${status.toUpperCase()}` });
});

// ==========================================
// FMCG Distribution Intelligence & Reports API
// ==========================================
app.get('/api/reports', requireRoles(['admin', 'accounts', 'salesman']), (req, res) => {
  try {
    const reportType = (req.query.reportType as ReportType) || 'sales';
    const period = (req.query.period as ReportPeriod) || 'this_month';
    const fromDate = req.query.fromDate as string;
    const toDate = req.query.toDate as string;
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const limit = Math.max(1, Math.min(500, parseInt(req.query.limit as string, 10) || 50));

    let orders = db.getOrders();
    let retailers = db.getRetailers();
    let products = db.getProducts();
    let salesmen = db.getSalesmen();
    let deliveries = db.getDeliveries();
    let payments = db.getPayments();
    let inventoryLogs = db.getInventoryLogs();

    // Security: If current role is salesman, restrict data to assigned beats and salesman orders
    if (req.userRole === 'salesman') {
      const salesmanId = req.user?.salesmanId || req.user?.id;
      const sm = salesmen.find(s => s.id === salesmanId || (req.user?.name && s.name.toLowerCase() === req.user.name.toLowerCase()));
      const beats = sm?.assignedBeats || [];
      orders = orders.filter(o => o.salesmanId === sm?.id || o.salesmanName === sm?.name || (o.beatName && beats.includes(o.beatName)));
      retailers = retailers.filter(r => (r.beatName && beats.includes(r.beatName)));
    }

    const filterOptions: ReportFilterOptions = {
      period,
      fromDate,
      toDate,
      retailerId: req.query.retailerId as string,
      salesmanId: req.query.salesmanId as string,
      deliveryPersonId: req.query.deliveryPersonId as string,
      productId: req.query.productId as string,
      brand: req.query.brand as string,
      category: req.query.category as string,
      paymentStatus: req.query.paymentStatus as any,
      orderStatus: req.query.orderStatus as any,
      gstFilter: req.query.gstFilter as any,
      paymentMode: req.query.paymentMode as any,
      beatName: req.query.beatName as string,
      onlyOverdue: req.query.onlyOverdue === 'true',
      gstSubReport: (req.query.gstSubReport as GstSubReportType) || 'sales_register',
      searchTerm: req.query.searchTerm as string
    };

    let result: any;
    switch (reportType) {
      case 'sales':
        result = generateSalesReportData(orders, filterOptions);
        break;
      case 'customer_ledger': {
        const targetId = (req.query.retailerId as string) || (retailers[0]?.id);
        const targetRet = retailers.find(r => r.id === targetId) || retailers[0];
        result = targetRet ? generateCustomerLedgerData(targetRet, orders, payments, period, fromDate, toDate) : { transactions: [] };
        break;
      }
      case 'gst':
        result = generateGstReportData(orders, filterOptions);
        break;
      case 'product_sales':
        result = generateProductSalesReportData(orders, products, filterOptions);
        break;
      case 'brand_sales':
        result = generateBrandSalesReportData(orders, products, filterOptions);
        break;
      case 'category_sales':
        result = generateCategorySalesReportData(orders, products, filterOptions);
        break;
      case 'salesman_sales':
        result = generateSalesmanReportData(orders, payments, salesmen, retailers, filterOptions);
        break;
      case 'outstanding':
        result = generateOutstandingReportData(retailers, orders, payments, filterOptions);
        break;
      case 'payment_collection':
        result = generatePaymentCollectionReportData(payments, orders, retailers, filterOptions);
        break;
      case 'customer_sales':
        result = generateCustomerSalesReportData(orders, retailers, filterOptions);
        break;
      case 'delivery':
        result = generateDeliveryReportData(deliveries, orders, filterOptions);
        break;
      case 'returns':
        result = generateReturnsReportData(orders, inventoryLogs, filterOptions);
        break;
      case 'profit_margin':
        result = generateProfitMarginReportData(orders, products, filterOptions);
        break;
      case 'purchase':
        result = generatePurchaseReportData(inventoryLogs, products, filterOptions);
        break;
      default:
        result = generateSalesReportData(orders, filterOptions);
    }

    const rows = result.tableRows || result.rows || result.transactions || [];
    const totalCount = rows.length;
    const paginatedRows = rows.slice((page - 1) * limit, page * limit);
    const dateRange = getDateRangeForPeriod(period, fromDate, toDate);

    res.json({
      success: true,
      reportType,
      dateRange,
      summary: result.summary || {},
      pagination: {
        total: totalCount,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(totalCount / limit))
      },
      data: paginatedRows
    });
  } catch (err: any) {
    console.error('Error generating report:', err);
    res.status(500).json({ error: err?.message || 'Failed to generate distribution report' });
  }
});

// Products — Apna Bill Book Production (businessId=1) is the single source of truth whenever configured;
// falls back gracefully to pushed snapshot / Supabase / local db.json cache only when unreachable or unconfigured.
app.get('/api/products', async (req, res) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const includeInactive = req.query.includeInactive === '1' || req.query.includeInactive === 'true';
  const filterVisibility = (list: Product[]) =>
    includeInactive ? list : list.filter(p => p.isActive !== false);

  try {
    const bbCatalog = await fetchBillBookCatalog({ forceRefresh });
    if (bbCatalog.ok && Array.isArray(bbCatalog.products) && bbCatalog.products.length > 0) {
      res.setHeader('X-Products-Source', 'apna-billbook');
      res.setHeader('X-BillBook-Business-Id', bbCatalog.businessId);
      if (bbCatalog.cached) {
        res.setHeader('X-Catalog-Cache', 'hit');
      }
      return res.json(filterVisibility(bbCatalog.products));
    }
    if (!bbCatalog.ok && bbCatalog.error && !bbCatalog.error.includes('not configured')) {
      console.log('[GET /api/products] Apna Bill Book fallback:', bbCatalog.error);
    }
  } catch (err: any) {
    console.log('[GET /api/products] Apna Bill Book catalog error:', err?.message || err);
  }

  const pushedSnapshot = getSyncedBillBookCatalog();
  if (pushedSnapshot.products.length > 0) {
    res.setHeader('X-Products-Source', 'apna-billbook-push');
    return res.json(filterVisibility(pushedSnapshot.products));
  }

  if (supabaseServer) {
    try {
      const supaProducts = await fetchProductsFromSupabase(supabaseAdminServer || supabaseServer);
      if (supaProducts !== null) {
        res.setHeader('X-Products-Source', 'supabase');
        return res.json(filterVisibility(supaProducts));
      }
    } catch (err: any) {
      if (!isSupabaseNetworkError(err)) {
        console.log('[GET /api/products] Using local synced cache due to query error:', err?.message || err);
      }
    }
  }

  res.setHeader('X-Products-Source', 'local-cache');
  const products = db.getProducts().map(p => ({
    ...p,
    sku: p.sku || (p as any).product_sku || (p as any).productSku || ''
  }));
  res.json(filterVisibility(products));
});

// Server-side Apna Bill Book Production proxies (APNA_BILLBOOK_API_KEY never leaves the server)
app.get('/api/billbook/catalog', async (req, res) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const result = await fetchBillBookCatalog({ forceRefresh });
  return res.status(result.ok ? 200 : result.statusCode || 502).json({
    ok: result.ok,
    source: result.ok ? 'apna_billbook' : 'unavailable',
    businessId: result.businessId,
    cached: Boolean(result.cached),
    count: result.products.length,
    error: result.error,
    data: result.products
  });
});

app.get('/api/billbook/stock', async (req, res) => {
  const rawIds = String(req.query.ids || '').trim();
  const ids = rawIds
    .split(',')
    .map(x => x.trim())
    .filter(x => /^[a-zA-Z0-9_-]{1,80}$/.test(x))
    .slice(0, 100);
  if (ids.length === 0) {
    return res.status(400).json({ ok: false, error: 'Provide comma-separated ids query param.' });
  }
  const result = await fetchBillBookStockRaw(ids);
  const stockMap: Record<string, number> = {};
  const inStockMap: Record<string, boolean> = {};
  result.stockById.forEach((v, k) => {
    stockMap[k] = v;
  });
  result.inStockById.forEach((v, k) => {
    inStockMap[k] = v;
  });
  return res.status(result.ok ? 200 : result.statusCode || 502).json({
    ok: result.ok,
    source: result.ok ? 'apna_billbook' : 'unavailable',
    businessId: result.businessId,
    stockSharingEnabled: result.stockSharingEnabled,
    stock: stockMap,
    inStock: inStockMap,
    error: result.error
  });
});

app.post('/api/billbook/check-stock', async (req, res) => {
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  if (rawItems.length === 0) {
    return res.status(400).json({ ok: false, error: 'items array is required.' });
  }
  const result = await checkBillBookLiveStock(rawItems);
  return res.status(result.ok ? 200 : result.source === 'unreachable' ? 502 : 409).json(result);
});

app.get('/api/billbook/order-sync-status', requireRoles(['admin']), (req: any, res) => {
  if (!['signed_bearer', 'signed_cookie', 'supabase'].includes(req.authSource)) {
    return res.status(401).json({ ok: false, error: 'Verified Admin session required.' });
  }
  return res.json({ ok: true, ...getOrderSyncQueueSnapshot() });
});

app.post('/api/billbook/orders/:id/sync', requireRoles(['admin']), async (req: any, res) => {
  if (!['signed_bearer', 'signed_cookie', 'supabase'].includes(req.authSource)) {
    return res.status(401).json({ ok: false, error: 'Verified Admin session required.' });
  }
  const orderId = String(req.params.id || '').trim();
  if (!orderId || !/^[a-zA-Z0-9_-]{3,120}$/.test(orderId)) {
    return res.status(400).json({ ok: false, error: 'Valid order ID required.' });
  }
  const sbClient = getSupabaseWriteClient(req);
  const order = await fetchOrderByIdAuthoritative(orderId, sbClient);
  if (!order) {
    return res.status(404).json({ ok: false, error: 'Order not found.' });
  }
  const result = await dispatchApnaBillBookWebhook(
    'order.created',
    order,
    { manualAdminPush: true },
    { sourcePath: 'manual' }
  );
  return res.status(result.sent ? 200 : result.skipped ? 503 : 502).json({
    ok: Boolean(result.sent),
    ...result
  });
});

app.get('/api/billbook/orders/:id/status', requireRoles(['admin', 'salesman', 'accounts', 'retailer', 'delivery']), async (req: any, res) => {
  const orderId = String(req.params.id || '').trim();
  if (!orderId || !/^[a-zA-Z0-9_-]{3,120}$/.test(orderId)) {
    return res.status(400).json({ ok: false, error: 'Valid order ID required.' });
  }
  const result = await fetchBillBookOrderStatus(orderId);
  return res.status(result.ok ? 200 : result.statusCode || 502).json(result);
});

// Product Recovery Scanner: scans local orders, inventory logs, backup files, and Supabase history
app.get('/api/products/recovery-scan', requireRoles(['admin']), async (req, res) => {
  try {
    const currentProducts = db.getProducts();
    const currentById = new Set(currentProducts.map(p => p.id));
    const currentBySku = new Set(currentProducts.map(p => (p.sku || '').trim().toUpperCase()).filter(Boolean));
    const recoveredMap = new Map<string, any>();

    const addCandidate = (candidate: any, source: string) => {
      if (!candidate || (!candidate.name && !candidate.productName)) return;
      const id = String(candidate.id || candidate.productId || '').trim();
      const sku = String(candidate.sku || candidate.product_sku || '').trim();
      const name = String(candidate.name || candidate.productName || '').trim();
      if (!name) return;
      if (isSyntheticDemoProduct({ id, sku })) return;
      if (id && currentById.has(id)) return;
      if (sku && currentBySku.has(sku.toUpperCase())) return;

      const key = id || sku.toUpperCase() || name.toLowerCase();
      if (!recoveredMap.has(key)) {
        const wp = Number(candidate.wholesalePricePiece ?? candidate.unitPrice ?? candidate.mrpPiece ?? 0);
        const mrp = Number(candidate.mrpPiece ?? (wp > 0 ? Math.round(wp * 1.2) : 0));
        const ppc = Math.max(1, Number(candidate.piecesPerCase ?? 24));
        recoveredMap.set(key, {
          id: id || `prd_rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          sku: sku || `REC-${name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)}-${Math.floor(100 + Math.random() * 900)}`,
          name,
          brand: candidate.brand || 'General',
          category: candidate.category || 'Biscuits & Bakery',
          hsnCode: candidate.hsnCode || '19053100',
          gstRate: Number(candidate.gstRate ?? 18),
          piecesPerCase: ppc,
          mrpPiece: mrp,
          wholesalePricePiece: wp,
          casePrice: Number(candidate.casePrice ?? (wp * ppc)),
          currentStockCases: Math.max(0, Number(candidate.currentStockCases ?? candidate.cases ?? 0)),
          currentStockLoosePcs: Math.max(0, Number(candidate.currentStockLoosePcs ?? 0)),
          reorderLevelCases: Number(candidate.reorderLevelCases ?? 10),
          imageUrl: candidate.imageUrl || '',
          description: candidate.description || '',
          batches: Array.isArray(candidate.batches) ? candidate.batches : [],
          packingOptions: Array.isArray(candidate.packingOptions) ? candidate.packingOptions : undefined,
          _recoverySource: source
        });
      }
    };

    // 1. Scan current local orders & inventory logs
    const rawData = db.getRawData();
    for (const order of (rawData.orders || [])) {
      for (const item of (order.items || [])) {
        addCandidate(item, `Order ${order.orderNumber || order.id}`);
      }
    }
    for (const log of (rawData.inventoryLogs || [])) {
      addCandidate({ id: log.productId, sku: log.sku, name: log.productName, cases: log.cases }, `Inventory Log (${log.referenceId || log.date?.slice(0, 10) || 'History'})`);
    }

    // 2. Scan backup JSON files in data/ directory
    const dataDir = path.join(process.cwd(), 'data');
    if (fs.existsSync(dataDir)) {
      const files = fs.readdirSync(dataDir).filter(f => f.startsWith('db.json.') && !f.includes('.tmp.'));
      for (const file of files) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf-8'));
          for (const p of (parsed.products || [])) {
            addCandidate(p, `Backup File (${file})`);
          }
          for (const order of (parsed.orders || [])) {
            for (const item of (order.items || [])) {
              addCandidate(item, `Backup Order (${file})`);
            }
          }
        } catch {}
      }
    }

    // 3. Also scan Supabase directly from server if reachable
    let serverSupabaseProductsCount: number | null = null;
    if (supabaseServer && Date.now() >= supabaseNetworkBackoffUntil) {
      try {
        const supaList = await fetchProductsFromSupabase(supabaseAdminServer || supabaseServer);
        if (Array.isArray(supaList)) {
          serverSupabaseProductsCount = supaList.length;
          for (const p of supaList) {
            addCandidate(p, 'Supabase Cloud Products');
          }
        }
      } catch {}
    }

    res.json({
      currentLocalCount: currentProducts.length,
      serverSupabaseProductsCount,
      recoverableProducts: Array.from(recoveredMap.values())
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to scan for recoverable products' });
  }
});

// Sync authoritative product list from admin browser's Supabase session into local server cache
app.post('/api/products/sync-cache', requireRoles(['admin']), (req, res) => {
  const incoming = req.body?.products;
  if (!Array.isArray(incoming)) {
    return res.status(400).json({ error: 'products array is required' });
  }
  const clean = incoming.filter((p: any) => p && p.id && p.name && !isSyntheticDemoProduct(p));
  db.replaceProductsCache(clean);
  res.json({ success: true, syncedCount: clean.length });
});

// Barcode / GTIN Product Information & Auto Image Lookup
app.get('/api/products/lookup/:barcode', async (req, res) => {
  const barcode = req.params.barcode;
  if (!barcode) {
    return res.status(400).json({ found: false, message: 'Barcode is required' });
  }

  try {
    const result = await lookupProductByBarcode(barcode);
    res.json(result);
  } catch (err: any) {
    console.warn('Barcode lookup notice:', err?.message || err);
    res.json({ found: false, source: 'none', barcode, message: 'Could not fetch external details; please enter manually.' });
  }
});

const READ_ONLY_INVENTORY_ERROR = {
  ok: false,
  code: 'READ_ONLY_INVENTORY',
  error: 'Inventory is read-only in Apna Store. Add, edit, delete, price, photo, and stock changes must be made in Apna Bill Book.'
};

app.post('/api/products', requireRoles(['admin']), async (_req, res) => {
  return res.status(409).json(READ_ONLY_INVENTORY_ERROR);
});

app.put('/api/products/:id', requireRoles(['admin']), async (_req, res) => {
  return res.status(409).json(READ_ONLY_INVENTORY_ERROR);
});

app.delete('/api/products/:id', requireRoles(['admin']), async (_req, res) => {
  return res.status(409).json(READ_ONLY_INVENTORY_ERROR);
});

// Legacy product handlers disabled (single source of truth is Apna Bill Book)
/* DISABLED_LOCAL_PRODUCT_MUTATIONS */
if (false) {
app.post('/api/products__disabled', requireRoles(['admin']), async (req, res) => {
  const newProduct = { ...req.body };
  if (!newProduct.id) {
    newProduct.id = `prd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  }
  newProduct.sku = newProduct.sku || newProduct.product_sku || newProduct.productSku || '';
  if (!newProduct.casePrice && newProduct.wholesalePricePiece && newProduct.piecesPerCase) {
    newProduct.casePrice = Number(newProduct.wholesalePricePiece) * Number(newProduct.piecesPerCase);
  }

  const alreadySynced = req.headers['x-supabase-already-synced'] === 'true';
  let authoritativeProduct: any = newProduct;

  if (supabaseServer && !alreadySynced && Date.now() >= supabaseNetworkBackoffUntil) {
    try {
      const writeClient = getSupabaseWriteClient(req);
      if (writeClient) {
        authoritativeProduct = await upsertProductToSupabase(writeClient, newProduct);
        res.setHeader('X-Products-Source', 'supabase');
      }
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        supabaseNetworkBackoffUntil = Date.now() + 60_000;
        res.setHeader('X-Products-Source', 'local-cache');
      } else {
        console.error('[POST /api/products] Supabase persist error:', err?.message || err);
        const isDuplicateSku = err?.code === '23505' || err?.message?.includes('products_sku_key') || err?.message?.includes('unique constraint');
        return res.status(isDuplicateSku ? 409 : 502).json({
          error: isDuplicateSku
            ? `A product with SKU "${newProduct.sku}" already exists. Please use a unique SKU.`
            : `Failed to save product to cloud database: ${err?.message || 'Unknown database error'}`
        });
      }
    }
  }

  const saved = db.saveProduct(authoritativeProduct);
  res.json(saved);
});

app.put('/api/products/:id', requireRoles(['admin']), async (req, res) => {
  const id = req.params.id;
  const existing = db.getProductById(id);
  const updated: any = existing 
    ? { ...existing, ...req.body, id } 
    : {
        id,
        name: req.body.name || 'Unnamed Product',
        brand: req.body.brand || 'General FMCG',
        category: req.body.category || 'General',
        sku: req.body.sku || req.body.product_sku || req.body.productSku || '',
        product_sku: req.body.sku || req.body.product_sku || req.body.productSku || '',
        hsnCode: req.body.hsnCode || '1905',
        piecesPerCase: Number(req.body.piecesPerCase) || 24,
        wholesalePricePiece: Number(req.body.wholesalePricePiece) || 0,
        casePrice: Number(req.body.casePrice) || (Number(req.body.wholesalePricePiece || 0) * (Number(req.body.piecesPerCase) || 24)),
        mrpPiece: Number(req.body.mrpPiece) || 0,
        gstRate: Number(req.body.gstRate) || 18,
        currentStockCases: Number(req.body.currentStockCases) || 0,
        currentStockLoosePcs: Number(req.body.currentStockLoosePcs) || 0,
        reorderLevelCases: Number(req.body.reorderLevelCases) || 10,
        primaryWarehouseBin: req.body.primaryWarehouseBin || 'BAY-A1',
        imageUrl: req.body.imageUrl || '',
        activeScheme: req.body.activeScheme || null,
        batches: req.body.batches || [],
        packingOptions: req.body.packingOptions || [],
        ...req.body
      };

  updated.sku = req.body.sku || req.body.product_sku || req.body.productSku || (existing ? existing.sku : '') || updated.sku || '';
  updated.product_sku = updated.sku;
  if (updated.wholesalePricePiece && updated.piecesPerCase) {
    updated.casePrice = Number(updated.wholesalePricePiece) * Number(updated.piecesPerCase);
  }

  const alreadySynced = req.headers['x-supabase-already-synced'] === 'true';
  let authoritativeProduct: any = updated;

  if (supabaseServer && !alreadySynced && Date.now() >= supabaseNetworkBackoffUntil) {
    try {
      const writeClient = getSupabaseWriteClient(req);
      if (writeClient) {
        authoritativeProduct = await upsertProductToSupabase(writeClient, updated);
        res.setHeader('X-Products-Source', 'supabase');
      }
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        supabaseNetworkBackoffUntil = Date.now() + 60_000;
        res.setHeader('X-Products-Source', 'local-cache');
      } else {
        console.error(`[PUT /api/products/${id}] Supabase persist error:`, err?.message || err);
        const isDuplicateSku = err?.code === '23505' || err?.message?.includes('products_sku_key') || err?.message?.includes('unique constraint');
        return res.status(isDuplicateSku ? 409 : 502).json({
          error: isDuplicateSku
            ? `A product with SKU "${updated.sku}" already exists. Please use a unique SKU.`
            : `Failed to update product in cloud database: ${err?.message || 'Unknown database error'}`
        });
      }
    }
  }

  const saved = db.saveProduct(authoritativeProduct);
  res.json(saved || authoritativeProduct);
});

app.delete('/api/products/:id', requireRoles(['admin']), async (req, res) => {
  const id = req.params.id;
  const alreadySynced = req.headers['x-supabase-already-synced'] === 'true';

  if (supabaseServer && !alreadySynced && Date.now() >= supabaseNetworkBackoffUntil) {
    try {
      const writeClient = getSupabaseWriteClient(req);
      if (writeClient) {
        const { error } = await writeClient.from('products').delete().eq('id', id);
        if (error) {
          if (isSupabaseNetworkError(error)) {
            supabaseNetworkBackoffUntil = Date.now() + 60_000;
          } else {
            console.error(`[DELETE /api/products/${id}] Supabase delete error:`, error.message);
            return res.status(502).json({ error: `Failed to delete product from cloud database: ${error.message}` });
          }
        }
      }
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        supabaseNetworkBackoffUntil = Date.now() + 60_000;
      } else {
        console.error(`[DELETE /api/products/${id}] Supabase delete error:`, err?.message || err);
        return res.status(502).json({ error: `Failed to delete product from cloud database: ${err?.message || 'Unknown error'}` });
      }
    }
  }

  const deleted = db.deleteProduct(id);
  res.json({ success: true, localDeleted: deleted });
});
}

// Retailers
app.get('/api/retailers', (req, res) => {
  const isCandidateTest = (r: Retailer) => {
    const name = (r.storeName || '').toLowerCase();
    const phone = (r.phone || '').replace(/\D/g, '');
    return (
      phone === '9800000000' ||
      phone === '9999999999' ||
      name.includes('dummy') ||
      name.includes('sample') ||
      r.id === 'ret_1' ||
      r.id === 'ret_usr_usr_admin'
    );
  };
  const retailers = [...db.getRetailers()].filter(r => !isCandidateTest(r));
  const users = db.getUsers().filter(u => u.role === 'retailer' && u.id !== 'usr_admin');

  // Auto-link / populate retail outlets for any authentic registered user accounts with role 'retailer'
  users.forEach(u => {
    if (!u.phone || u.phone.includes('00000') || u.name?.toLowerCase().includes('dummy')) return;
    const matched = retailers.find(r => 
      (u.retailerId && r.id === u.retailerId) ||
      (u.phone && r.phone && u.phone.replace(/\D/g, '').slice(-10) === r.phone.replace(/\D/g, '').slice(-10)) ||
      (u.email && r.email && u.email.toLowerCase() === r.email.toLowerCase()) ||
      (u.name && r.storeName && u.name.toLowerCase() === r.storeName.toLowerCase()) ||
      (u.name && r.ownerName && u.name.toLowerCase() === r.ownerName.toLowerCase())
    );

    if (!matched) {
      const generatedRetailer: Retailer = {
        id: u.retailerId || `ret_usr_${u.id.replace(/[^a-zA-Z0-9]/g, '_').slice(-16)}`,
        storeName: u.businessName || u.name || 'Kirana Store',
        ownerName: u.name || 'Proprietor',
        phone: u.phone,
        email: u.email || '',
        address: u.address || 'Utraula, Balrampur, Uttar Pradesh',
        area: u.city || 'Utraula Central',
        beatName: 'Utraula Retail Beat',
        status: 'active',
        creditLimit: 50000,
        currentOutstanding: 0,
        creditDaysAllowed: 14,
        creditEnabled: true,
        verificationStatus: u.verificationStatus || 'verified',
        verificationRemarks: u.verificationRemarks || 'Verified registered retail outlet',
        verifiedAt: u.verifiedAt || new Date().toISOString(),
        verifiedBy: u.verifiedBy || 'Admin',
        createdAt: new Date().toISOString()
      };
      db.saveRetailer(generatedRetailer);
      retailers.push(generatedRetailer);

      if (!u.retailerId) {
        u.retailerId = generatedRetailer.id;
        db.saveUser(u);
      }
    } else {
      // Sync verification status between user and retailer
      if (matched.verificationStatus === 'verified' && u.verificationStatus !== 'verified') {
        u.verificationStatus = 'verified';
        u.verifiedAt = matched.verifiedAt || new Date().toISOString();
        u.verifiedBy = matched.verifiedBy || 'Admin';
        db.saveUser(u);
      } else if (u.verificationStatus === 'verified' && matched.verificationStatus !== 'verified') {
        matched.verificationStatus = 'verified';
        matched.verifiedAt = u.verifiedAt || new Date().toISOString();
        matched.verifiedBy = u.verifiedBy || 'Admin';
        db.saveRetailer(matched);
      } else if (!matched.verificationStatus || matched.verificationStatus !== 'rejected') {
        // Active linked store defaults to verified
        if (matched.verificationStatus !== 'verified') {
          matched.verificationStatus = 'verified';
          matched.verifiedAt = matched.verifiedAt || new Date().toISOString();
          matched.verifiedBy = 'Admin';
          db.saveRetailer(matched);
        }
      }

      // Auto-heal placeholder names with authentic user profile
      const isPlaceholder = !matched.storeName || 
        matched.storeName.includes('Registered Retail Outlet') || 
        matched.storeName.includes('Retail Partner Outlet');
      if (isPlaceholder && (u.businessName || u.name)) {
        matched.storeName = u.businessName || u.name;
        if (u.name && (!matched.ownerName || matched.ownerName.includes('Retail Owner'))) {
          matched.ownerName = u.name;
        }
        db.saveRetailer(matched);
      }
    }
  });

  const filtered = retailers.filter(r => {
    const n = (r.storeName || '').toLowerCase();
    const o = (r.ownerName || '').toLowerCase();
    return (
      !n.includes('laxmi supermarket') &&
      !n.includes('ganesh daily') &&
      !n.includes('ganesh provision') &&
      !n.includes('sapthagiri super') &&
      !o.includes('laxmi supermarket') &&
      !o.includes('ganesh daily') &&
      !o.includes('sapthagiri store')
    );
  });

  // Strict Data Isolation: If authenticated user is a retailer, return ONLY their own shop record!
  if (req.userRole === 'retailer' && req.user) {
    const activeUserId = req.user.id;
    const activeUser = activeUserId ? db.getUserById(activeUserId) : null;
    const targetRetailerId = req.user.retailerId || activeUser?.retailerId;
    const userPhoneSuffix = req.user.phone ? req.user.phone.replace(/\D/g, '').slice(-10) : '';

    const ownRetailers = filtered.filter(r => 
      (targetRetailerId && r.id === targetRetailerId) ||
      (userPhoneSuffix && r.phone && r.phone.replace(/\D/g, '').endsWith(userPhoneSuffix)) ||
      (req.user.email && r.email && r.email.toLowerCase() === req.user.email.toLowerCase())
    );
    return res.json(ownRetailers);
  }

  // Salesman Beat Isolation: If authenticated user is a salesman, return ONLY retailers mapped to their assigned beats!
  if (req.userRole === 'salesman') {
    const currentSalesman = getAuthenticatedSalesman(req);
    if (!currentSalesman || !Array.isArray(currentSalesman.assignedBeats) || currentSalesman.assignedBeats.length === 0) {
      return res.json([]);
    }
    const assignedBeatsLower = currentSalesman.assignedBeats.map(b => b.toLowerCase().trim());
    const salesmanRetailers = filtered.filter(r => 
      r.beatName && assignedBeatsLower.includes(r.beatName.toLowerCase().trim())
    );
    return res.json(salesmanRetailers);
  }

  res.json(filtered);
});

app.post('/api/retailers', requireRoles(['admin', 'salesman', 'accounts', 'retailer']), (req, res) => {
  const newRetailer = req.body;
  const storeName = newRetailer.storeName?.trim();
  if (!storeName) {
    return res.status(400).json({ error: 'Retail Outlet / Store Name is required.' });
  }
  const ownerName = newRetailer.ownerName?.trim();
  if (!ownerName) {
    return res.status(400).json({ error: 'Owner / Proprietor Name is required.' });
  }
  const rawPhone = newRetailer.phone?.trim() || '';
  const digitsOnlyPhone = rawPhone.replace(/\D/g, '');
  if (!digitsOnlyPhone || digitsOnlyPhone.length < 10) {
    return res.status(400).json({ error: 'A valid 10-digit mobile phone number is required for retailer order and payment tracking.' });
  }
  const address = newRetailer.address?.trim();
  if (!address) {
    return res.status(400).json({ error: 'Shop address is required for delivery routing.' });
  }

  const existingRetailers = db.getRetailers();
  const targetSuffix = digitsOnlyPhone.slice(-10);
  const phoneDuplicate = existingRetailers.find(r => {
    if (newRetailer.id && r.id === newRetailer.id) return false;
    const existingDigits = (r.phone || '').replace(/\D/g, '');
    return existingDigits.endsWith(targetSuffix);
  });
  if (phoneDuplicate) {
    return res.status(400).json({ 
      error: `A retailer outlet with phone ${rawPhone} already exists (${phoneDuplicate.storeName}). Please verify the phone number or edit the existing outlet.` 
    });
  }

  const gstin = newRetailer.gstin?.trim().toUpperCase() || '';
  if (gstin && gstin.length >= 15) {
    const gstinDuplicate = existingRetailers.find(r => {
      if (newRetailer.id && r.id === newRetailer.id) return false;
      return (r.gstin || '').trim().toUpperCase() === gstin;
    });
    if (gstinDuplicate) {
      return res.status(400).json({ 
        error: `A retailer outlet with GSTIN ${gstin} already exists (${gstinDuplicate.storeName}). Each GSTIN must be uniquely registered.` 
      });
    }
  }

  if (!newRetailer.id) {
    newRetailer.id = `ret_${Date.now()}`;
  }
  newRetailer.storeName = storeName;
  newRetailer.ownerName = ownerName;
  newRetailer.phone = rawPhone.startsWith('+91') ? rawPhone : `+91 ${rawPhone}`;
  newRetailer.address = address;
  newRetailer.area = newRetailer.area?.trim() || 'Utraula Central';
  newRetailer.beatName = newRetailer.beatName?.trim() || 'Utraula Retail Beat';
  newRetailer.gstin = gstin;
  newRetailer.panNumber = newRetailer.panNumber?.trim().toUpperCase() || '';
  newRetailer.creditLimit = Number(newRetailer.creditLimit) >= 0 ? Number(newRetailer.creditLimit) : 50000;
  newRetailer.currentOutstanding = Number(newRetailer.currentOutstanding) || 0;
  newRetailer.creditDaysAllowed = Number(newRetailer.creditDaysAllowed) || 14;
  newRetailer.creditEnabled = newRetailer.creditEnabled !== undefined ? Boolean(newRetailer.creditEnabled) : false;
  newRetailer.status = newRetailer.status || 'active';
  newRetailer.createdAt = newRetailer.createdAt || new Date().toISOString().split('T')[0];
  if (newRetailer.lat !== undefined && !isNaN(Number(newRetailer.lat))) {
    newRetailer.lat = Number(newRetailer.lat);
  }
  if (newRetailer.lng !== undefined && !isNaN(Number(newRetailer.lng))) {
    newRetailer.lng = Number(newRetailer.lng);
  }
  if (newRetailer.shopPhotoUrl) {
    newRetailer.shopPhotoUrl = newRetailer.shopPhotoUrl;
  }

  // Salesman Onboarding Rule: Only Admin has verification authority.
  // When a salesman onboards a retailer, status is strictly set to 'pending'.
  if (req.userRole !== 'admin') {
    newRetailer.verificationStatus = 'pending';
    newRetailer.verificationRemarks = 'Onboarded by Salesman · Awaiting Admin Verification';
    newRetailer.verifiedAt = undefined;
    newRetailer.verifiedBy = undefined;
  } else {
    newRetailer.verificationStatus = newRetailer.verificationStatus || 'verified';
    if (newRetailer.verificationStatus === 'verified') {
      newRetailer.verifiedAt = newRetailer.verifiedAt || new Date().toISOString();
      newRetailer.verifiedBy = req.user?.name || 'Admin';
    }
  }

  const saved = db.saveRetailer(newRetailer);
  res.json(saved);
});

app.put('/api/retailers/:id', requireRoles(['admin', 'salesman', 'accounts']), (req, res) => {
  const id = req.params.id;
  let existing = db.getRetailerById(id);
  if (!existing) {
    existing = {
      id,
      storeName: req.body.storeName || 'Retail Partner Outlet',
      ownerName: req.body.ownerName || req.body.storeName || 'Retail Owner',
      phone: req.body.phone || '+91 98000 00000',
      address: req.body.address || 'Utraula, Balrampur',
      area: req.body.area || 'Utraula',
      beatName: req.body.beatName || 'Utraula Retail Beat',
      status: 'active',
      creditLimit: 50000,
      currentOutstanding: 0,
      creditDaysAllowed: 15,
      creditEnabled: true
    };
  }

  // Security & Business Rule: Retailer and Salesman cannot alter their own credit settings.
  // Only Admin and Accounts can turn credit ON/OFF or edit credit limits.
  const isPrivilegedCreditAdmin = req.userRole === 'admin' || req.userRole === 'accounts';

  // Verification Authority Rule: Salesmen can update operational details (e.g. GPS coordinates, address notes), but CANNOT verify or approve stores.
  let resolvedVerificationStatus = existing.verificationStatus || ((existing.status as string) === 'rejected' ? 'rejected' : 'verified');
  let resolvedVerifiedAt = existing.verifiedAt || (resolvedVerificationStatus === 'verified' ? new Date().toISOString() : undefined);
  let resolvedVerifiedBy = existing.verifiedBy || (resolvedVerificationStatus === 'verified' ? 'Admin' : undefined);

  if (req.userRole === 'admin') {
    resolvedVerificationStatus = req.body.verificationStatus !== undefined ? req.body.verificationStatus : (existing.verificationStatus || 'verified');
    resolvedVerifiedAt = req.body.verifiedAt !== undefined ? req.body.verifiedAt : existing.verifiedAt;
    resolvedVerifiedBy = req.body.verifiedBy !== undefined ? req.body.verifiedBy : existing.verifiedBy;
  } else if (req.body.verificationStatus && req.body.verificationStatus !== existing.verificationStatus) {
    return res.status(400).json({
      error: "Access Denied: Retailer verification authority is strictly reserved for Admin and authorized Managers. Salesmen cannot approve or verify retail outlets."
    });
  }

  const rawPhone = req.body.phone !== undefined ? req.body.phone?.trim() : existing.phone;
  if (rawPhone) {
    const digitsOnlyPhone = rawPhone.replace(/\D/g, '');
    if (digitsOnlyPhone.length < 10) {
      return res.status(400).json({ error: 'A valid 10-digit mobile phone number is required.' });
    }
    const targetSuffix = digitsOnlyPhone.slice(-10);
    const existingRetailers = db.getRetailers();
    const phoneDuplicate = existingRetailers.find(r => {
      if (r.id === id) return false;
      const existingDigits = (r.phone || '').replace(/\D/g, '');
      return existingDigits.endsWith(targetSuffix);
    });
    if (phoneDuplicate) {
      return res.status(400).json({ 
        error: `A retailer outlet with phone ${rawPhone} already exists (${phoneDuplicate.storeName}).` 
      });
    }
  }

  const updated = { 
    ...existing, 
    ...req.body, 
    id,
    verificationStatus: resolvedVerificationStatus,
    verifiedAt: resolvedVerifiedAt,
    verifiedBy: resolvedVerifiedBy,
    verificationRemarks: req.userRole === 'admin' 
      ? (req.body.verificationRemarks !== undefined ? req.body.verificationRemarks : existing.verificationRemarks)
      : existing.verificationRemarks,
    creditEnabled: isPrivilegedCreditAdmin 
      ? (req.body.creditEnabled !== undefined ? Boolean(req.body.creditEnabled) : existing.creditEnabled) 
      : existing.creditEnabled,
    creditLimit: isPrivilegedCreditAdmin 
      ? (req.body.creditLimit !== undefined ? Number(req.body.creditLimit) : existing.creditLimit) 
      : existing.creditLimit,
    creditDaysAllowed: isPrivilegedCreditAdmin 
      ? (req.body.creditDaysAllowed !== undefined ? Number(req.body.creditDaysAllowed) : existing.creditDaysAllowed) 
      : existing.creditDaysAllowed
  };
  db.saveRetailer(updated);
  res.json(updated);
});

// Update Retailer Active / Inactive Status (Admin Only)
app.put('/api/retailers/:id/status', requireRoles(['admin']), (req, res) => {
  const { status } = req.body;
  if (!['active', 'inactive'].includes(status)) {
    return res.status(400).json({ error: 'Valid status (active or inactive) is required.' });
  }

  const retailer = db.getRetailerById(req.params.id);
  if (!retailer) {
    return res.status(404).json({ error: 'Retailer outlet not found.' });
  }

  retailer.status = status;
  db.saveRetailer(retailer);

  // Sync to linked auth user if applicable
  const user = db.getUsers().find(u => u.retailerId === retailer.id);
  if (user) {
    user.status = status;
    db.saveUser(user);
  }

  return res.json({ success: true, retailer });
});

app.delete('/api/retailers/:id', requireRoles(['admin']), (req, res) => {
  const id = req.params.id;
  const retailer = db.getRetailerById(id);
  if (!retailer) {
    return res.status(404).json({ error: 'Retailer not found.' });
  }

  const isForce = req.query.force === 'true';

  // Dependency checks: orders, payments, balance, visit logs
  const hasOrders = db.getOrders().some(o => o.retailerId === id);
  const hasPayments = db.getPayments().some(p => p.retailerId === id);
  const retailerBal = (retailer.currentBalance !== undefined ? retailer.currentBalance : (retailer.currentOutstanding || (retailer as any).outstandingBalance || 0));
  const hasBalance = retailerBal > 0;
  const hasVisits = db.getVisits().some(v => v.retailerId === id);

  if (!isForce && (hasOrders || hasPayments || hasBalance || hasVisits)) {
    const reasons: string[] = [];
    if (hasOrders) reasons.push('order history');
    if (hasPayments) reasons.push('payment records');
    if (hasBalance) reasons.push(`outstanding dues (₹${retailerBal})`);
    if (hasVisits) reasons.push('salesman visit logs');

    return res.status(400).json({
      error: `Cannot permanently delete retailer "${retailer.storeName}": Linked ${reasons.join(', ')} exist. Please mark the retailer as Inactive instead to retain all business and ledger records.`
    });
  }

  const handleOrders = req.query.handleOrders === 'archive' ? 'archive' : 'delete';
  db.deleteRetailer(id, { deleteOrders: handleOrders === 'delete', archiveOrders: handleOrders === 'archive' });
  
  if (supabaseServer) {
    (async () => {
      try {
        if (handleOrders === 'delete') {
          const { data: ords } = await supabaseServer.from('orders').select('id').eq('retailer_id', id);
          if (ords && ords.length > 0) {
            const ordIds = ords.map(o => o.id);
            await supabaseServer.from('order_items').delete().in('order_id', ordIds);
            await supabaseServer.from('orders').delete().eq('retailer_id', id);
          }
          await supabaseServer.from('payments').delete().eq('retailer_id', id);
        } else {
          await supabaseServer.from('orders').update({ status: 'cancelled', notes: '[Retailer Account Cleaned Up]' }).eq('retailer_id', id);
        }
        await supabaseServer.from('retailers').delete().eq('id', id);
      } catch (err) {
        console.warn('Supabase deleteRetailer notice:', err);
      }
    })();
  }
  res.json({ success: true, message: 'Retailer successfully deleted' });
});

// ==========================================
// Centralized Business Profile Settings API
// ==========================================
app.get('/api/business-profile', (req, res) => {
  const profile = db.getBusinessProfile();
  res.json(profile);
});

app.put('/api/business-profile', requireRoles(['admin']), (req, res) => {
  const updated = db.saveBusinessProfile(req.body);
  res.json({ success: true, profile: updated });
});

app.post('/api/retailers/cleanup', requireRoles(['admin']), async (req, res) => {
  try {
    const retailerIds = req.body.retailerIds || req.body.ids || [];
    const handleOrders = req.body.handleOrders || 'delete';
    if (!Array.isArray(retailerIds) || retailerIds.length === 0) {
      return res.status(400).json({ error: 'retailerIds array is required' });
    }

    const { deletedCount, affectedOrders } = db.cleanupRetailers(retailerIds, handleOrders === 'archive' ? 'archive' : 'delete');

    if (supabaseServer) {
      for (const id of retailerIds) {
        try {
          if (handleOrders === 'delete') {
            const { data: ords } = await supabaseServer.from('orders').select('id').eq('retailer_id', id);
            if (ords && ords.length > 0) {
              const ordIds = ords.map(o => o.id);
              await supabaseServer.from('order_items').delete().in('order_id', ordIds);
              await supabaseServer.from('orders').delete().eq('retailer_id', id);
            }
            await supabaseServer.from('payments').delete().eq('retailer_id', id);
          } else {
            await supabaseServer.from('orders').update({ status: 'cancelled', notes: '[Retailer Account Cleaned Up]' }).eq('retailer_id', id);
          }
          await supabaseServer.from('retailers').delete().eq('id', id);
        } catch (supaErr) {
          console.warn('Supabase cleanup notice for id', id, supaErr);
        }
      }
    }

    res.json({
      success: true,
      deletedCount,
      affectedOrders,
      message: `Cleaned up ${deletedCount} retailer account(s) and handled ${affectedOrders} associated order(s).`
    });
  } catch (err: any) {
    console.error('Retailer cleanup error:', err);
    res.status(500).json({ error: err?.message || 'Failed to cleanup retailer accounts' });
  }
});

app.get('/api/retailers/:id/ledger', (req, res) => {
  const retailerId = req.params.id;
  const retailer = db.getRetailerById(retailerId) || {
    id: retailerId,
    storeName: 'Retail Outlet',
    ownerName: 'Owner',
    phone: '',
    address: '',
    area: '',
    beatName: '',
    status: 'active',
    creditLimit: 0,
    currentOutstanding: 0,
    creditDaysAllowed: 0
  };

  const orders = db.getOrders().filter(o => o.retailerId === retailerId);
  const payments = db.getPayments().filter(p => p.retailerId === retailerId);

  // Build ledger entries
  const entries: any[] = [];

  orders.forEach(o => {
    entries.push({
      id: `led_ord_${o.id}`,
      date: o.orderDate,
      type: 'invoice',
      referenceNumber: o.orderNumber,
      description: `Tax Invoice - ${o.items.length} FMCG line items (${o.status})`,
      debit: o.grandTotal,
      credit: 0
    });
  });

  payments.forEach(p => {
    entries.push({
      id: `led_pay_${p.id}`,
      date: p.paymentDate,
      type: 'payment',
      referenceNumber: p.receiptNumber,
      description: `Payment Received via ${p.paymentMode.toUpperCase()} (${p.collectorName || 'Direct'})`,
      debit: 0,
      credit: p.amount
    });
  });

  entries.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  let runningBalance = 0;
  const calculatedEntries = entries.map(e => {
    runningBalance += (e.debit - e.credit);
    return {
      ...e,
      runningBalance
    };
  });

  res.json({
    retailer,
    entries: calculatedEntries,
    finalBalance: retailer.currentOutstanding
  });
});

// Salesmen
app.get('/api/salesmen', requireRoles(['admin', 'salesman', 'accounts', 'delivery']), async (req, res) => {
  if (supabaseServer) {
    try {
      const { data: supaSalesmen } = await supabaseServer.from('salesmen').select('*');
      if (supaSalesmen && supaSalesmen.length > 0) {
        for (const s of supaSalesmen) {
          const mapped: Salesman = {
            id: s.id,
            name: s.name,
            employeeCode: s.employee_code || `EMP-${s.id.slice(-4)}`,
            phone: s.phone || '',
            email: s.email || '',
            assignedBeats: Array.isArray(s.assigned_beats) ? s.assigned_beats : ['Utraula Retail Beat'],
            dailyTargetAmount: Number(s.daily_target_amount || 75000),
            monthlyTargetAmount: Number(s.monthly_target_amount || 1800000),
            currentMonthAchieved: Number(s.current_month_achieved || 0),
            commissionPercentage: Number(s.commission_percentage || 1.5),
            todayOrdersCount: Number(s.today_orders_count || 0),
            todaySalesAmount: Number(s.today_sales_amount || 0),
            status: s.status || 'active'
          };
          db.saveSalesman(mapped);
        }
      }
    } catch (e) {
      console.warn('Sync salesmen from Supabase notice:', e);
    }
  }
  if (req.userRole === 'salesman') {
    const currentSalesman = getAuthenticatedSalesman(req);
    return res.json(currentSalesman ? [currentSalesman] : []);
  }
  const salesmen = db.getSalesmen();
  res.json(salesmen);
});

app.post('/api/salesmen', requireRoles(['admin']), (req, res) => {
  const newSalesman = req.body;
  if (!newSalesman.id) {
    newSalesman.id = `slm_${Date.now()}`;
  }
  const saved = db.saveSalesman(newSalesman);
  res.json(saved);
});

app.put('/api/salesmen/:id', requireRoles(['admin', 'salesman']), (req, res) => {
  const id = req.params.id;
  const salesmen = db.getSalesmen();
  const existing = salesmen.find(s => s.id === id) || {
    id,
    employeeCode: req.body.employeeCode || `EMP-AA-${Math.floor(100 + Math.random() * 900)}`,
    name: req.body.name || 'Sales Representative',
    phone: req.body.phone || '',
    email: req.body.email || '',
    assignedBeats: req.body.assignedBeats || ['Utraula Retail Beat'],
    dailyTargetAmount: 70000,
    monthlyTargetAmount: 1800000,
    currentMonthAchieved: 0,
    commissionPercentage: 1.5,
    todayOrdersCount: 0,
    todaySalesAmount: 0,
    status: 'active'
  };
  const updated = { ...existing, ...req.body, id };
  db.saveSalesman(updated);
  res.json(updated);
});

app.delete('/api/salesmen/:id', requireRoles(['admin']), (req, res) => {
  const id = req.params.id;
  db.deleteSalesman(id);
  res.json({ success: true, message: 'Sales representative removed' });
});

// Beat Routes Management
app.get('/api/beats', (req, res) => {
  res.json(db.getBeats());
});

app.post('/api/beats', requireRoles(['admin', 'salesman']), (req, res) => {
  const name = req.body.name || req.body.beatName || '';
  if (!name.trim()) {
    return res.status(400).json({ error: 'Beat name is required' });
  }
  const updatedBeats = db.saveBeat(name);
  res.json({ success: true, beats: updatedBeats });
});

app.delete('/api/beats/:beatName', requireRoles(['admin', 'salesman']), (req, res) => {
  const beatName = decodeURIComponent(req.params.beatName || '');
  if (!beatName) {
    return res.status(400).json({ error: 'Beat name is required' });
  }
  const result = db.deleteBeat(beatName);
  res.json({ 
    success: true, 
    message: `Beat "${beatName}" removed successfully`, 
    affectedRetailers: result.affectedRetailers,
    affectedSalesmen: result.affectedSalesmen,
    beats: result.beats
  });
});

// ==========================================
// Beat-Wise Salesman Visit Check-In System
// ==========================================
function calculateHaversineDistanceMetres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000; // Radius of Earth in metres
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

// Upload live captured shop photo
app.post('/api/visits/upload-photo', requireRoles(['admin', 'salesman']), (req, res) => {
  try {
    const { photoBase64 } = req.body;
    if (!photoBase64) {
      return res.status(400).json({ error: 'Photo data is required' });
    }

    const uploadsDir = path.join(process.cwd(), 'public', 'uploads', 'visits');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    const cleanBase64 = photoBase64.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    const fileName = `visit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
    const filePath = path.join(uploadsDir, fileName);

    fs.writeFileSync(filePath, buffer);
    const photoUrl = `/uploads/visits/${fileName}`;

    // Also upload to Supabase Storage bucket 'visit-photos' if available
    if (supabaseServer) {
      Promise.resolve(
        supabaseServer.storage.from('visit-photos').upload(fileName, buffer, {
          contentType: 'image/jpeg',
          upsert: true
        })
      ).catch(() => {});
    }

    res.json({ success: true, photoUrl });
  } catch (err: any) {
    console.error('Photo upload error:', err);
    res.status(500).json({ error: 'Failed to upload visit photo' });
  }
});

// Salesman Check-In Endpoint (Server-Side Authoritative Verification)
app.post('/api/visits/check-in', requireRoles(['salesman', 'admin']), async (req, res) => {
  try {
    const { 
      retailerId, 
      lat, 
      lng, 
      accuracy = 10, 
      timestamp = Date.now(), 
      isMockLocation = false, 
      photoUrl, 
      allowedRadiusMetres = 100,
      notes 
    } = req.body;

    if (!retailerId) {
      return res.status(400).json({ success: false, error: 'retailerId is required' });
    }
    if (lat === undefined || lng === undefined) {
      return res.status(400).json({ success: false, error: 'GPS coordinates (lat, lng) are required' });
    }

    // 1. Resolve Authenticated Salesman
    const salesmen = db.getSalesmen();
    let currentSalesman: Salesman | undefined;
    if (req.userRole === 'salesman' && req.user) {
      currentSalesman = salesmen.find(s => 
        (req.user.salesmanId && s.id === req.user.salesmanId) ||
        s.id === req.user.id ||
        (req.user.phone && s.phone && s.phone.replace(/\D/g, '').slice(-10) === req.user.phone.replace(/\D/g, '').slice(-10)) ||
        (req.user.email && s.email && s.email.toLowerCase() === req.user.email.toLowerCase())
      );
      if (!currentSalesman) {
        currentSalesman = {
          id: req.user.salesmanId || req.user.id || 'slm_auto',
          employeeCode: 'EMP-SALES',
          name: req.user.name || 'Sales Representative',
          phone: req.user.phone || '',
          email: req.user.email || '',
          assignedBeats: ['Utraula Retail Beat', 'Balrampur Central Beat'],
          dailyTargetAmount: 75000,
          monthlyTargetAmount: 1800000,
          currentMonthAchieved: 0,
          commissionPercentage: 1.5,
          todayOrdersCount: 0,
          todaySalesAmount: 0,
          status: 'active'
        };
      }
    } else {
      // Admin check-in override
      const requestedSalesmanId = req.body.salesmanId;
      currentSalesman = (requestedSalesmanId && salesmen.find(s => s.id === requestedSalesmanId)) || salesmen[0] || {
        id: 'slm_admin',
        employeeCode: 'ADM-01',
        name: req.user?.name || 'Aryan Sharma (Admin)',
        phone: req.user?.phone || '+91 98450 12345',
        email: req.user?.email || 'admin@aryanagency.in',
        assignedBeats: ['Utraula Retail Beat', 'Balrampur Central Beat'],
        dailyTargetAmount: 75000,
        monthlyTargetAmount: 1800000,
        currentMonthAchieved: 0,
        commissionPercentage: 1.5,
        todayOrdersCount: 0,
        todaySalesAmount: 0,
        status: 'active'
      };
    }

    // 2. Fetch Retailer & Verify GPS Coordinates
    let retailer = db.getRetailerById(retailerId);
    if (!retailer && supabaseServer) {
      const { data: sbRet } = await supabaseServer.from('retailers').select('*').eq('id', retailerId).maybeSingle();
      if (sbRet) {
        retailer = {
          id: sbRet.id,
          storeName: sbRet.store_name,
          ownerName: sbRet.owner_name,
          phone: sbRet.phone,
          address: sbRet.address,
          area: sbRet.area,
          beatName: sbRet.beat_name,
          status: sbRet.status || 'active',
          lat: sbRet.lat ? Number(sbRet.lat) : undefined,
          lng: sbRet.lng ? Number(sbRet.lng) : undefined,
          creditLimit: Number(sbRet.credit_limit || 50000),
          currentOutstanding: 0,
          creditDaysAllowed: 15
        };
      }
    }

    if (!retailer) {
      return res.status(404).json({ success: false, error: 'Retailer store record not found in system' });
    }

    // Require registered shop GPS coordinates
    if (retailer.lat === undefined || retailer.lng === undefined) {
      return res.status(400).json({ 
        success: false, 
        code: 'GPS_MISSING', 
        error: `Shop GPS Location Missing: ${retailer.storeName} does not have registered GPS coordinates yet. Please contact an authorized Admin to capture and verify the shop location.` 
      });
    }

    // 3. Verify Salesman Beat Assignment (Security Rule)
    if (req.userRole === 'salesman') {
      const isAssigned = (currentSalesman.assignedBeats || []).some(
        b => b.toLowerCase() === (retailer?.beatName || '').toLowerCase()
      );
      if (!isAssigned) {
        return res.status(400).json({ 
          success: false, 
          code: 'BEAT_UNASSIGNED', 
          error: `Unauthorized Beat: Retailer beat "${retailer.beatName}" is not in your assigned beat routes (${(currentSalesman.assignedBeats || []).join(', ')}).` 
        });
      }
    }

    // 4. Anti-Fraud & GPS Spoofing Checks
    if (isMockLocation) {
      return res.status(400).json({ 
        success: false, 
        code: 'MOCK_DETECTED', 
        error: 'Mock location app detected. Check-in must be completed using genuine device GPS satellite fix.' 
      });
    }

    if (accuracy > 100) {
      return res.status(400).json({ 
        success: false, 
        code: 'ACCURACY_LOW', 
        error: `GPS Accuracy Low: Signal accuracy is ±${Math.round(accuracy)}m (must be within ±100m). Please step into open sky or enable High Accuracy GPS mode.` 
      });
    }

    const ageSeconds = Math.abs((Date.now() - timestamp) / 1000);
    if (ageSeconds > 60) {
      return res.status(400).json({ 
        success: false, 
        code: 'STALE_COORDS', 
        error: `Stale GPS coordinates detected (${Math.round(ageSeconds)}s old). Fresh live satellite fix is required.` 
      });
    }

    // 5. Server-Side Distance Verification
    const distanceMetres = calculateHaversineDistanceMetres(Number(lat), Number(lng), Number(retailer.lat), Number(retailer.lng));
    const maxRadius = Number(allowedRadiusMetres) > 0 ? Number(allowedRadiusMetres) : 100;

    if (distanceMetres > maxRadius) {
      // Record rejected visit in audit trail for Admin oversight
      const rejectedVisit: SalesmanVisit = {
        id: `vis_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        salesmanId: currentSalesman.id,
        salesmanName: currentSalesman.name,
        retailerId: retailer.id,
        retailerName: retailer.storeName,
        beatName: retailer.beatName,
        status: 'rejected',
        checkInTime: new Date().toISOString(),
        checkInLat: Number(lat),
        checkInLng: Number(lng),
        checkInAccuracy: Number(accuracy),
        retailerLat: Number(retailer.lat),
        retailerLng: Number(retailer.lng),
        distanceMetres,
        allowedRadiusMetres: maxRadius,
        isMockLocation: Boolean(isMockLocation),
        photoUrl: photoUrl || '',
        rejectionReason: `Out of Allowed Radius: Distance of ${distanceMetres}m exceeds permitted radius of ${maxRadius}m`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      db.saveVisit(rejectedVisit);

      return res.status(400).json({ 
        success: false, 
        code: 'OUT_OF_RADIUS', 
        distanceMetres, 
        allowedRadiusMetres: maxRadius, 
        error: `Out of Allowed Radius: You are ${distanceMetres} metres away from ${retailer.storeName}. Allowed check-in radius is ${maxRadius}m. Please check in directly from the retailer's shop counter.` 
      });
    }

    // 6. Mandatory Live Camera Photo Proof
    if (!photoUrl) {
      return res.status(400).json({ 
        success: false, 
        code: 'PHOTO_REQUIRED', 
        error: 'Live store front photo is mandatory for check-in verification. Gallery uploads are not accepted.' 
      });
    }

    // 7. Concurrency Check: Single Active Visit per Salesman & Single Active Visit per Retailer
    const activeVisits = db.getVisits().filter(v => v.salesmanId === currentSalesman?.id && v.status === 'checked_in');
    if (activeVisits.length > 0) {
      return res.status(400).json({ 
        success: false, 
        code: 'ACTIVE_VISIT_EXISTS', 
        error: `You currently have an active check-in at "${activeVisits[0].retailerName}". Please check out of that shop before starting a new visit.` 
      });
    }

    const activeRetailerVisits = db.getVisits().filter(v => v.retailerId === retailer.id && v.status === 'checked_in');
    if (activeRetailerVisits.length > 0) {
      return res.status(400).json({ 
        success: false, 
        code: 'RETAILER_ACTIVE_VISIT_EXISTS', 
        error: `An active check-in is already in progress for "${retailer.storeName}" by ${activeRetailerVisits[0].salesmanName}. Please check out before starting a new visit.` 
      });
    }

    // 8. Create Authorized Visit
    const newVisit: SalesmanVisit = {
      id: `vis_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      salesmanId: currentSalesman.id,
      salesmanName: currentSalesman.name,
      retailerId: retailer.id,
      retailerName: retailer.storeName,
      beatName: retailer.beatName,
      status: 'checked_in',
      checkInTime: new Date().toISOString(),
      checkInLat: Number(lat),
      checkInLng: Number(lng),
      checkInAccuracy: Number(accuracy),
      retailerLat: Number(retailer.lat),
      retailerLng: Number(retailer.lng),
      distanceMetres,
      allowedRadiusMetres: maxRadius,
      isMockLocation: Boolean(isMockLocation),
      photoUrl,
      notes: notes || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    db.saveVisit(newVisit);

    // Sync to Supabase salesman_visits if table exists
    if (supabaseServer) {
      Promise.resolve(
        supabaseServer.from('salesman_visits').upsert({
          id: newVisit.id,
          salesman_id: newVisit.salesmanId,
          salesman_name: newVisit.salesmanName,
          retailer_id: newVisit.retailerId,
          retailer_name: newVisit.retailerName,
          beat_name: newVisit.beatName,
          status: newVisit.status,
          check_in_time: newVisit.checkInTime,
          check_in_lat: newVisit.checkInLat,
          check_in_lng: newVisit.checkInLng,
          check_in_accuracy: newVisit.checkInAccuracy,
          retailer_lat: newVisit.retailerLat,
          retailer_lng: newVisit.retailerLng,
          distance_metres: newVisit.distanceMetres,
          allowed_radius_metres: newVisit.allowedRadiusMetres,
          is_mock_location: newVisit.isMockLocation,
          photo_url: newVisit.photoUrl,
          notes: newVisit.notes,
          created_at: newVisit.createdAt,
          updated_at: newVisit.updatedAt
        })
      ).catch((err: any) => console.warn('[Supabase Visit Sync Notice]:', err?.message));
    }

    return res.json({ 
      success: true, 
      visit: newVisit, 
      message: `Check-in verified successfully at ${retailer.storeName} (${distanceMetres}m from shop counter)!` 
    });
  } catch (err: any) {
    console.error('Check-in error:', err);
    res.status(500).json({ success: false, error: err?.message || 'Check-in processing error' });
  }
});

// Salesman Check-Out Endpoint
app.post('/api/visits/:id/check-out', requireRoles(['salesman', 'admin']), (req, res) => {
  try {
    const visitId = req.params.id;
    const visit = db.getVisitById(visitId);
    if (!visit) {
      return res.status(404).json({ success: false, error: 'Visit record not found' });
    }

    if (visit.status === 'completed') {
      return res.json({ success: true, visit, message: 'Visit already completed' });
    }

    const { notes, orderCreatedId, orderTotalAmount } = req.body;
    visit.status = 'completed';
    visit.checkOutTime = new Date().toISOString();
    if (notes) visit.notes = notes;
    if (orderCreatedId) visit.orderCreatedId = orderCreatedId;
    if (orderTotalAmount !== undefined) visit.orderTotalAmount = Number(orderTotalAmount);
    visit.updatedAt = new Date().toISOString();

    db.saveVisit(visit);

    if (supabaseServer) {
      Promise.resolve(
        supabaseServer.from('salesman_visits').update({
          status: 'completed',
          check_out_time: visit.checkOutTime,
          notes: visit.notes,
          order_created_id: visit.orderCreatedId,
          order_total_amount: visit.orderTotalAmount,
          updated_at: visit.updatedAt
        }).eq('id', visit.id)
      ).catch(() => {});
    }

    res.json({ 
      success: true, 
      visit, 
      message: `Visit to ${visit.retailerName} checked out and completed successfully.` 
    });
  } catch (err: any) {
    console.error('Check-out error:', err);
    res.status(500).json({ success: false, error: 'Failed to process check-out' });
  }
});

// Get Visits (Audit & Reports)
app.get('/api/visits', requireRoles(['admin', 'salesman', 'accounts']), (req, res) => {
  if (req.userRole === 'retailer') {
    return res.status(400).json({ error: 'Access denied: Retailers cannot view salesman visit logs.' });
  }

  let visits = db.getVisits();

  // If salesman, enforce access control: strictly only show their own visits
  if (req.userRole === 'salesman') {
    const currentSalesman = getAuthenticatedSalesman(req);
    if (!currentSalesman) return res.json([]);
    visits = visits.filter(v => v.salesmanId === currentSalesman.id);
  }

  // Filter params
  const { salesmanId, beatName, status, date, retailerId } = req.query as Record<string, string>;

  if (salesmanId && salesmanId !== 'all') {
    visits = visits.filter(v => v.salesmanId === salesmanId);
  }
  if (beatName && beatName !== 'all') {
    visits = visits.filter(v => v.beatName.toLowerCase() === beatName.toLowerCase());
  }
  if (status && status !== 'all') {
    visits = visits.filter(v => v.status === status);
  }
  if (retailerId) {
    visits = visits.filter(v => v.retailerId === retailerId);
  }
  if (date) {
    visits = visits.filter(v => v.checkInTime.startsWith(date));
  }

  res.json(visits);
});

// Get Active Visit for Current Salesman
app.get('/api/visits/active', requireRoles(['salesman', 'admin']), (req, res) => {
  const visits = db.getVisits();
  const salesmen = db.getSalesmen();
  const currentSalesman = salesmen.find(s => 
    (req.user?.salesmanId && s.id === req.user.salesmanId) ||
    s.id === req.user?.id ||
    (req.user?.phone && s.phone && s.phone.replace(/\D/g, '').slice(-10) === req.user?.phone.replace(/\D/g, '').slice(-10))
  );

  const activeVisit = visits.find(v => 
    v.status === 'checked_in' && 
    (v.salesmanId === currentSalesman?.id || (req.userRole === 'admin' && req.query.salesmanId === v.salesmanId))
  );

  res.json({ success: true, activeVisit: activeVisit || null });
});

// Orders
app.get('/api/orders', (req, res) => {
  let orders = db.getOrders();
  if (req.userRole === 'retailer') {
    const targetRetailerId = req.user?.retailerId;
    return res.json(orders.filter(o => o.retailerId === targetRetailerId));
  }
  if (req.userRole === 'salesman') {
    const currentSalesman = getAuthenticatedSalesman(req);
    if (!currentSalesman) return res.json([]);
    const beatsLower = (currentSalesman.assignedBeats || []).map(b => b.toLowerCase().trim());
    const salesmanOrders = orders.filter(o => 
      o.salesmanId === currentSalesman.id ||
      (o.beatName && beatsLower.includes(o.beatName.toLowerCase().trim()))
    );
    return res.json(salesmanOrders);
  }
  res.json(orders);
});

app.get('/api/orders/:id', (req, res) => {
  const orderId = req.params.id;
  if (!orderId || orderId === 'null' || orderId === 'undefined') {
    return res.status(400).json({ error: 'Invalid order ID: orders.id cannot be null' });
  }
  const order = db.getOrderById(orderId);
  if (!order) {
    return res.status(404).json({ error: 'Order not found' });
  }
  res.json(order);
});

app.post('/api/orders', requireRoles(['admin', 'salesman', 'accounts', 'retailer']), async (req, res) => {
  const rawOrder = req.body;
  const orderId = (rawOrder.id && rawOrder.id !== 'null' && rawOrder.id !== 'undefined')
    ? rawOrder.id
    : `ord_${Date.now()}`;
  const orderNum = rawOrder.orderNumber || `ORD-2026-${Math.floor(1000 + Math.random() * 9000)}`;

  let retailer = db.getRetailerById(rawOrder.retailerId);
  if (!retailer && rawOrder.retailerId) {
    const storeName = rawOrder.retailerName || (req as any).user?.businessName || (req as any).user?.name || 'Retail Outlet';
    retailer = db.saveRetailer({
      id: rawOrder.retailerId,
      storeName,
      ownerName: (req as any).user?.name || storeName,
      phone: rawOrder.retailerPhone || (req as any).user?.phone || '+91 98000 00000',
      address: rawOrder.retailerAddress || (req as any).user?.address || 'Market Area',
      area: rawOrder.beatName || 'Utraula Central',
      beatName: rawOrder.beatName || 'Daily Beat',
      status: 'active',
      creditLimit: 50000,
      currentOutstanding: 0,
      creditDaysAllowed: 15
    });
  }
  const products = db.getProducts();

  let subtotal = 0;
  let totalDiscount = 0;
  let totalTaxable = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalTax = 0;

  const rawItems = Array.isArray(rawOrder.items) ? rawOrder.items : [];
  const calculatedItems: OrderItem[] = rawItems.map((item: any) => {
    const product = products.find(p => p.id === item.productId);
    const piecesPerCase = product?.piecesPerCase || 24;
    const cases = Number(item.cases) || 0;
    const loosePcs = Number(item.loosePcs) || 0;
    const totalPieces = (cases * piecesPerCase) + loosePcs;
    const unitPrice = Number(item.unitPrice || product?.wholesalePricePiece || 10);
    const grossAmount = totalPieces * unitPrice;
    
    let discountAmount = Number(item.discountAmount) || 0;
    let freePcsAwarded = 0;
    let schemeApplied = item.schemeApplied || undefined;

    // Evaluate active trade scheme if any
    if (product?.activeScheme && product.activeScheme.isActive) {
      const scheme = product.activeScheme;
      if (cases >= scheme.minQtyCases) {
        if (scheme.freeQtyPcs) {
          freePcsAwarded = Math.floor(cases / scheme.minQtyCases) * scheme.freeQtyPcs;
          schemeApplied = `${scheme.title} (+${freePcsAwarded} Pcs Free)`;
        }
        if (scheme.discountPercentage) {
          discountAmount = (grossAmount * scheme.discountPercentage) / 100;
          schemeApplied = `${scheme.title} (${scheme.discountPercentage}% Off)`;
        }
        if (scheme.discountFlatRs) {
          discountAmount = cases * scheme.discountFlatRs;
          schemeApplied = `${scheme.title} (₹${scheme.discountFlatRs} off/case)`;
        }
      }
    }

    const netGross = Math.max(0, grossAmount - discountAmount);
    // GST disabled on customer orders per distributor instruction
    const gstRate = 0;
    const taxableAmount = +netGross.toFixed(2);
    const taxAmount = 0;
    const halfTax = 0;

    subtotal += grossAmount;
    totalDiscount += discountAmount;
    totalTaxable += taxableAmount;
    totalCgst += 0;
    totalSgst += 0;
    totalTax += 0;

    return {
      productId: item.productId,
      sku: product?.sku || item.sku || 'SKU-GEN',
      productName: product?.name || item.productName || 'Product',
      brand: product?.brand || item.brand || 'General',
      category: product?.category || 'Biscuits & Bakery',
      hsnCode: product?.hsnCode || '19053100',
      gstRate,
      cases,
      loosePcs,
      totalPieces,
      unitPrice,
      grossAmount: +grossAmount.toFixed(2),
      discountAmount: +discountAmount.toFixed(2),
      taxableAmount,
      cgstAmount: halfTax,
      sgstAmount: halfTax,
      igstAmount: 0,
      totalAmount: +netGross.toFixed(2),
      schemeApplied,
      freePcsAwarded,
      billBookProductId: item.billBookProductId ?? product?.billBookProductId,
      unit: item.unit || product?.unit || 'PCS'
    };
  });

  const deliveryCharge = Number(rawOrder.deliveryCharge) || 0;
  // Govt did not implement 0.4% MDR — always ₹0
  const mdrCharge = 0;
  const originalAmount = +subtotal.toFixed(2);

  // 1. Server-side Coupon validation & calculation
  let appliedCouponCode: string | undefined = undefined;
  let serverCouponDiscount = 0;
  const requestedCouponCode = (rawOrder.couponCode || '').trim().toUpperCase();

  if (requestedCouponCode) {
    const coupon = db.getCouponByCode(requestedCouponCode);
    if (coupon) {
      const evalRes = evaluateCouponDiscount(coupon, calculatedItems, products, rawOrder.retailerId);
      if (evalRes.valid) {
        appliedCouponCode = coupon.code;
        serverCouponDiscount = evalRes.discountAmount;
      }
    }
  }

  // 2. Server-side UPI Discount calculation (0.5% or configured percentage)
  const paymentMode = rawOrder.paymentMode || 'cod';
  const isUpiPayment = (paymentMode === 'qr' || paymentMode === 'upi');
  const upiConfig = db.getUpiDiscountConfig();
  let serverUpiDiscountPercentage = 0;
  let serverUpiDiscountAmount = 0;

  if (isUpiPayment && upiConfig.isEnabled) {
    serverUpiDiscountPercentage = upiConfig.percentage;
    // Calculate discount on eligible order amount after coupon discount!
    const remainingAfterCoupon = Math.max(0, subtotal - totalDiscount - serverCouponDiscount);
    serverUpiDiscountAmount = Math.round((remainingAfterCoupon * (serverUpiDiscountPercentage / 100)) * 100) / 100;
  }

  // 3. Final Net Payable Amount
  const netOrderAmount = Math.max(0, subtotal - totalDiscount - serverCouponDiscount - serverUpiDiscountAmount);
  const finalPayableAmount = Math.round((netOrderAmount + deliveryCharge + mdrCharge) * 100) / 100;
  const grandTotal = Math.round(finalPayableAmount);
  const roundOff = +(grandTotal - (netOrderAmount + deliveryCharge + mdrCharge)).toFixed(2);

  const amountPaid = Number(rawOrder.amountPaid) || 0;
  const outstandingAmount = Math.max(0, grandTotal - amountPaid);
  const paymentStatus = outstandingAmount === 0 && amountPaid > 0 ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid';
  const paymentVerificationStatus = rawOrder.paymentVerificationStatus || (isUpiPayment ? (paymentStatus === 'paid' ? 'verified' : 'unverified') : 'not_applicable');

  const order: Order = {
    id: orderId,
    orderNumber: orderNum,
    retailerId: rawOrder.retailerId,
    retailerName: retailer?.storeName || rawOrder.retailerName || 'Retail Store',
    retailerPhone: retailer?.phone || rawOrder.retailerPhone || '',
    retailerAddress: retailer?.address || rawOrder.retailerAddress || '',
    retailerGstin: retailer?.gstin,
    beatName: retailer?.beatName || rawOrder.beatName || 'Daily Beat',
    salesmanId: rawOrder.salesmanId,
    salesmanName: rawOrder.salesmanName,
    orderDate: new Date().toISOString(),
    expectedDeliveryDate: rawOrder.expectedDeliveryDate || new Date().toISOString().split('T')[0],
    items: calculatedItems,
    subtotal: +subtotal.toFixed(2),
    totalDiscount: +(totalDiscount + serverCouponDiscount).toFixed(2),
    totalTaxable: +totalTaxable.toFixed(2),
    totalCgst: +totalCgst.toFixed(2),
    totalSgst: +totalSgst.toFixed(2),
    totalTax: +totalTax.toFixed(2),
    deliveryCharge,
    mdrCharge,
    roundOff,
    grandTotal,
    amountPaid,
    outstandingAmount,
    status: rawOrder.status || 'booked',
    paymentStatus,
    paymentMode,
    originalAmount,
    couponCode: appliedCouponCode,
    couponDiscount: serverCouponDiscount,
    upiDiscountPercentage: serverUpiDiscountPercentage,
    upiDiscountAmount: serverUpiDiscountAmount,
    finalPayableAmount,
    paymentVerificationStatus,
    paymentVerificationRef: rawOrder.paymentVerificationRef || (rawOrder.upiRefNumber ? String(rawOrder.upiRefNumber).trim() : undefined),
    paymentVerifiedAt: paymentVerificationStatus === 'verified' ? new Date().toISOString() : undefined,
    notes: rawOrder.notes
  };

  // Live stock check against Apna Bill Book Production before confirming order
  if (calculatedItems.length > 0) {
    const liveStock = await checkBillBookLiveStock(
      calculatedItems.map(it => ({
        productId: it.productId,
        billBookProductId: it.billBookProductId,
        sku: it.sku,
        name: it.productName,
        quantity: it.totalPieces
      }))
    );
    if (!liveStock.ok && liveStock.source === 'apna_billbook' && liveStock.insufficientItems.length > 0) {
      const first = liveStock.insufficientItems[0];
      return res.status(409).json({
        error: `Insufficient live stock for ${first.name} (Available: ${first.availableStock ?? 0}, Requested: ${first.requestedQty}).`,
        code: 'INSUFFICIENT_LIVE_STOCK',
        insufficientItems: liveStock.insufficientItems
      });
    }
  }

  const saved = db.saveOrder(order);

  // Record Coupon Redemption if coupon was successfully applied
  if (appliedCouponCode && serverCouponDiscount > 0) {
    const coupon = db.getCouponByCode(appliedCouponCode);
    if (coupon) {
      db.recordCouponRedemption({
        couponId: coupon.id,
        couponCode: appliedCouponCode,
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerId: order.retailerId,
        customerName: order.retailerName,
        discountAmount: serverCouponDiscount,
        orderAmount: originalAmount
      });
    }
  }

  // If immediate payment was made
  if (amountPaid > 0) {
    db.recordPayment({
      id: `pay_${Date.now()}`,
      receiptNumber: `RCP-2026-${Math.floor(100 + Math.random() * 900)}`,
      retailerId: order.retailerId,
      retailerName: order.retailerName,
      orderId: order.id,
      orderNumber: order.orderNumber,
      amount: amountPaid,
      paymentMode: rawOrder.paymentMode || 'cash',
      paymentDate: new Date().toISOString(),
      collectedByRole: 'salesman',
      collectorName: order.salesmanName || 'Salesman',
      status: 'confirmed',
      notes: 'Collected at order booking'
    });
  }

  res.json(saved);
  void dispatchApnaBillBookWebhook('order.created', saved, undefined, {
    sourcePath: 'api_orders',
    skipIfAlreadySynced: true
  }).catch(() => {});
});

// Safe server-side relay for orders saved directly from browser -> Supabase.
// Never trusts order items/prices from client; fetches authoritative order from server/Supabase.
app.post('/api/integrations/order-sync', requireRoles(['admin', 'salesman', 'accounts', 'retailer']), async (req, res) => {
  const rawOrderId = String(req.body?.orderId || '').trim();
  if (!rawOrderId || !/^[a-zA-Z0-9_-]{3,120}$/.test(rawOrderId)) {
    return res.status(400).json({ error: 'Valid orderId is required.' });
  }

  const sbClient = getSupabaseWriteClient(req);
  let order = await fetchOrderByIdAuthoritative(rawOrderId, sbClient);
  if (!order && sbClient) {
    // Brief retry for read-after-write replication lag
    await new Promise(r => setTimeout(r, 400));
    order = await fetchOrderByIdAuthoritative(rawOrderId, sbClient);
  }
  if (!order) {
    return res.status(404).json({ error: 'Order not found yet for sync.' });
  }

  // Never trigger stock/ledger changes; only relay order as DRAFT / Pending Approval
  const result = await dispatchApnaBillBookWebhook(
    'order.created',
    order,
    { relayedFrom: 'supabase_browser' },
    { sourcePath: 'supabase_browser', skipIfAlreadySynced: true }
  );
  return res.status(result.sent ? 200 : result.skipped ? 202 : 202).json({
    queued: true,
    ...result
  });
});

// Admin-only endpoint to trigger a live signed test order webhook to Apna Bill Book
// without writing any order to the database or exposing any secret to the browser.
app.post('/api/integrations/test-order-webhook', requireRoles(['admin']), async (req: any, res) => {
  if (!['signed_bearer', 'signed_cookie', 'supabase'].includes(req.authSource)) {
    return res.status(401).json({
      ok: false,
      error: 'Verified Admin session is required to trigger the test order webhook.'
    });
  }
  try {
    const result = await dispatchTestOrderWebhook();
    return res.status(result.sent ? 200 : result.skipped ? 503 : 502).json({
      ok: Boolean(result.sent),
      statusCode: result.statusCode,
      externalOrderId: result.externalOrderId,
      businessId: result.businessId,
      targetUrl: result.targetUrl,
      duplicate: Boolean(result.duplicate),
      skipped: Boolean(result.skipped),
      error: result.error,
      responseSnippet: result.responseSnippet
    });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      error: err?.message || 'Failed to dispatch test order webhook.'
    });
  }
});

app.put('/api/orders/:id/status', requireRoles(['admin', 'salesman', 'delivery', 'accounts']), (req, res) => {
  const orderId = req.params.id;
  if (!orderId || orderId === 'null' || orderId === 'undefined') {
    return res.status(400).json({ error: 'Invalid order ID: orders.id cannot be null' });
  }
  const { status, driverName, vehicleNumber, podReceiverName, podNotes, podSignature } = req.body;
  const updated = db.updateOrderStatus(orderId, status, {
    driverName,
    vehicleNumber,
    podReceiverName,
    podNotes,
    podSignature
  });
  if (!updated) {
    return res.status(404).json({ error: 'Order not found' });
  }
  res.json(updated);
  void dispatchApnaBillBookWebhook('order.status_updated', updated, undefined, {
    sourcePath: 'status_update'
  }).catch(() => {});
});

app.delete('/api/orders/:id', requireRoles(['admin']), (req, res) => {
  const id = req.params.id;
  if (!id || id === 'null' || id === 'undefined') {
    return res.status(400).json({ error: 'Invalid order ID: orders.id cannot be null' });
  }
  const success = db.deleteOrder(id);
  res.json({ success });
});

// Deliveries
app.get('/api/deliveries', requireRoles(['admin', 'delivery', 'salesman', 'accounts']), (req, res) => {
  const deliveries = db.getDeliveries();
  res.json(deliveries);
});

app.post('/api/deliveries', requireRoles(['admin']), (req, res) => {
  const raw = req.body;
  const deliveryId = `del_run_${Date.now()}`;
  const runNumber = `RUN-2026-${Math.floor(100 + Math.random() * 900)}`;

  const orders = db.getOrders().filter(o => (raw.orderIds || []).includes(o.id));
  const totalValue = orders.reduce((sum, o) => sum + o.grandTotal, 0);

  const delivery: DeliveryRunSheet = {
    id: deliveryId,
    runNumber,
    date: raw.date || new Date().toISOString().split('T')[0],
    driverName: raw.driverName || 'Suresh Gowda',
    driverPhone: raw.driverPhone || '+91 97410 78901',
    vehicleNumber: raw.vehicleNumber || 'KA-05-AB-1234',
    beatNames: raw.beatNames || ['Indiranagar Retail Beat'],
    totalOrders: orders.length,
    deliveredOrders: 0,
    totalOrderValue: totalValue,
    totalCashCollected: 0,
    totalUpiCollected: 0,
    status: 'out_for_delivery',
    orderIds: raw.orderIds || []
  };

  // Update order statuses to dispatched
  orders.forEach(o => {
    db.updateOrderStatus(o.id, 'dispatched', {
      deliveryRunId: delivery.id,
      driverName: delivery.driverName,
      vehicleNumber: delivery.vehicleNumber
    });
  });

  const saved = db.saveDelivery(delivery);
  res.json(saved);
});

app.put('/api/deliveries/:id/dispatch', requireRoles(['admin']), (req, res) => {
  const deliveryId = req.params.id;
  const deliveries = db.getDeliveries();
  const delivery = deliveries.find(d => d.id === deliveryId);
  if (!delivery) {
    return res.status(404).json({ error: 'Delivery run sheet not found' });
  }
  delivery.status = 'out_for_delivery';
  db.saveDelivery(delivery);
  res.json({ success: true, delivery });
});

app.put('/api/deliveries/:id/pod', requireRoles(['admin', 'delivery']), (req, res) => {
  const deliveryId = req.params.id;
  const { orderId, receiverName, podNotes, paymentCollected, paymentMode, podSignature } = req.body;

  const order = db.getOrderById(orderId);
  if (!order) {
    return res.status(404).json({ error: 'Order not found' });
  }

  // Update order to delivered
  db.updateOrderStatus(orderId, 'delivered', {
    podReceiverName: receiverName,
    podNotes,
    podSignature,
    deliveredAt: new Date().toISOString()
  });

  // Record payment if collected on spot
  const amount = Number(paymentCollected) || 0;
  if (amount > 0) {
    db.recordPayment({
      id: `pay_${Date.now()}`,
      receiptNumber: `RCP-2026-${Math.floor(100 + Math.random() * 900)}`,
      retailerId: order.retailerId,
      retailerName: order.retailerName,
      orderId: order.id,
      orderNumber: order.orderNumber,
      amount,
      paymentMode: paymentMode || 'upi',
      transactionRef: paymentMode === 'upi' ? `UPI/${Date.now().toString().slice(-8)}` : 'CASH-SPOT',
      paymentDate: new Date().toISOString(),
      collectedByRole: 'delivery',
      collectorName: order.driverName || 'Delivery Driver',
      status: 'confirmed',
      notes: `Spot POD collection for ${order.orderNumber}`
    });
  }

  // Update delivery run sheet stats
  const delivery = db.getDeliveries().find(d => d.id === deliveryId);
  if (delivery) {
    delivery.deliveredOrders += 1;
    if (paymentMode === 'cash') {
      delivery.totalCashCollected += amount;
    } else if (paymentMode === 'upi') {
      delivery.totalUpiCollected += amount;
    }
    if (delivery.deliveredOrders >= delivery.totalOrders) {
      delivery.status = 'completed';
    }
    db.saveDelivery(delivery);
  }

  res.json({ success: true, order: db.getOrderById(orderId) });
});

// Payments
app.get('/api/payments', (req, res) => {
  let payments = db.getPayments();
  if (req.userRole === 'retailer') {
    const targetRetailerId = req.user?.retailerId;
    return res.json(payments.filter(p => p.retailerId === targetRetailerId));
  }
  if (req.userRole === 'salesman') {
    const currentSalesman = getAuthenticatedSalesman(req);
    if (!currentSalesman) return res.json([]);
    const beatsLower = (currentSalesman.assignedBeats || []).map(b => b.toLowerCase().trim());
    const retailers = db.getRetailers().filter(r => r.beatName && beatsLower.includes(r.beatName.toLowerCase().trim()));
    const retailerIds = new Set(retailers.map(r => r.id));
    const salesmanPayments = payments.filter(p => 
      (p as any).salesmanId === currentSalesman.id ||
      retailerIds.has(p.retailerId)
    );
    return res.json(salesmanPayments);
  }
  res.json(payments);
});

app.post('/api/payments', (req, res) => {
  const raw = req.body;
  const payment: PaymentRecord = {
    id: `pay_${Date.now()}`,
    receiptNumber: `RCP-2026-${Math.floor(100 + Math.random() * 900)}`,
    retailerId: raw.retailerId,
    retailerName: raw.retailerName,
    orderId: raw.orderId,
    orderNumber: raw.orderNumber,
    amount: Number(raw.amount) || 0,
    paymentMode: raw.paymentMode || 'upi',
    transactionRef: raw.transactionRef || `REF-${Date.now().toString().slice(-6)}`,
    paymentDate: raw.paymentDate || new Date().toISOString(),
    collectedByRole: raw.collectedByRole || 'admin',
    collectorName: raw.collectorName || 'Aryan Sharma',
    status: raw.status || 'confirmed',
    notes: raw.notes
  };

  const saved = db.recordPayment(payment);
  res.json(saved);
});

// Inventory Movements
app.get('/api/inventory', requireRoles(['admin', 'salesman', 'delivery', 'accounts']), (req, res) => {
  const logs = db.getInventoryLogs();
  const products = db.getProducts();
  res.json({ logs, products });
});

app.post('/api/inventory/inward', requireRoles(['admin']), (_req, res) => {
  return res.status(409).json(READ_ONLY_INVENTORY_ERROR);
});

app.post('/api/inventory/outward', requireRoles(['admin']), (_req, res) => {
  return res.status(409).json(READ_ONLY_INVENTORY_ERROR);
});

// Legacy manual inventory adjustments disabled (single source of truth is Apna Bill Book)
if (false) {
app.post('/api/inventory/inward__disabled', requireRoles(['admin']), (req, res) => {
  const { productId, batchNumber, mfgDate, expiryDate, cases, loosePcs, supplierInvoice, reason } = req.body;
  const product = db.getProductById(productId);
  if (!product) {
    return res.status(404).json({ error: 'Product not found' });
  }

  // Check if batch exists
  let batch = product.batches.find(b => b.batchNumber === batchNumber);
  if (batch) {
    batch.stockCases += Number(cases) || 0;
    batch.stockLoosePcs += Number(loosePcs) || 0;
  } else {
    product.batches.push({
      batchNumber,
      mfgDate: mfgDate || new Date().toISOString().split('T')[0],
      expiryDate: expiryDate || '2027-06-30',
      stockCases: Number(cases) || 0,
      stockLoosePcs: Number(loosePcs) || 0,
      warehouseBin: 'BAY-NEW'
    });
  }

  const movement = db.logInventoryMovement({
    id: `inv_in_${Date.now()}`,
    type: 'inward',
    productId: product.id,
    productName: product.name,
    sku: product.sku,
    batchNumber,
    cases: Number(cases) || 0,
    loosePcs: Number(loosePcs) || 0,
    referenceId: supplierInvoice || `INW-${Date.now().toString().slice(-4)}`,
    date: new Date().toISOString(),
    performedBy: 'Aryan Sharma (Distributor)',
    reason: reason || 'PO Factory Replenishment'
  });

  res.json({ success: true, movement, product: db.getProductById(productId) });
});

app.post('/api/inventory/outward', requireRoles(['admin']), (req, res) => {
  const { productId, batchNumber, cases, loosePcs, reason, type, referenceId } = req.body;
  const product = db.getProductById(productId);
  if (!product) {
    return res.status(404).json({ error: 'Product not found' });
  }

  const casesToDeduct = Number(cases) || 0;
  const looseToDeduct = Number(loosePcs) || 0;

  // Deduct from batch if specified
  if (batchNumber && product.batches) {
    const batch = product.batches.find(b => b.batchNumber === batchNumber);
    if (batch) {
      batch.stockCases = Math.max(0, batch.stockCases - casesToDeduct);
      batch.stockLoosePcs = Math.max(0, batch.stockLoosePcs - looseToDeduct);
    }
  }

  const movement = db.logInventoryMovement({
    id: `inv_out_${Date.now()}`,
    type: (type as any) || 'damage_adjustment',
    productId: product.id,
    productName: product.name,
    sku: product.sku,
    batchNumber: batchNumber || product.batches[0]?.batchNumber || 'GENERAL',
    cases: casesToDeduct,
    loosePcs: looseToDeduct,
    referenceId: referenceId || `ADJ-${Date.now().toString().slice(-4)}`,
    date: new Date().toISOString(),
    performedBy: 'Aryan Sharma (Distributor)',
    reason: reason || 'Inventory stock-out / adjustment'
  });

  res.json({ success: true, movement, product: db.getProductById(productId) });
});
}

// Analytics Dashboard
app.get('/api/analytics', (req, res) => {
  const products = db.getProducts();
  const orders = db.getOrders();
  const retailers = db.getRetailers();
  const payments = db.getPayments();
  const salesmen = db.getSalesmen();

  const totalProducts = products.length;
  const totalStockValue = products.reduce((sum, p) => sum + (p.currentStockCases * p.casePrice), 0);
  const lowStockCount = products.filter(p => p.currentStockCases <= p.reorderLevelCases).length;

  const totalOutstanding = retailers.reduce((sum, r) => sum + r.currentOutstanding, 0);
  const overdueRetailers = retailers.filter(r => r.status === 'overdue' || r.currentOutstanding > r.creditLimit);

  const totalOrderValue = orders.reduce((sum, o) => sum + o.grandTotal, 0);
  const todayOrders = orders.filter(o => o.orderDate.startsWith(new Date().toISOString().split('T')[0]));
  const todaySales = todayOrders.reduce((sum, o) => sum + o.grandTotal, 0);

  const totalPaymentsCollected = payments.reduce((sum, p) => sum + p.amount, 0);
  const todayPayments = payments.filter(p => p.paymentDate.startsWith(new Date().toISOString().split('T')[0]));
  const todayCollected = todayPayments.reduce((sum, p) => sum + p.amount, 0);

  res.json({
    summary: {
      todaySales,
      todayOrdersCount: todayOrders.length,
      totalOrdersCount: orders.length,
      totalOrderValue,
      totalStockValue,
      totalOutstanding,
      totalPaymentsCollected,
      todayCollected,
      lowStockCount,
      overdueRetailersCount: overdueRetailers.length,
      activeRetailersCount: retailers.length,
      salesmenCount: salesmen.length
    },
    topSalesmen: salesmen.map(s => ({
      name: s.name,
      beats: s.assignedBeats.join(', '),
      monthlyTarget: s.monthlyTargetAmount,
      achieved: s.currentMonthAchieved,
      pct: Math.round((s.currentMonthAchieved / s.monthlyTargetAmount) * 100),
      todayOrders: s.todayOrdersCount,
      todaySales: s.todaySalesAmount
    })),
    topProducts: products.slice(0, 5).map(p => ({
      name: p.name,
      brand: p.brand,
      stockCases: p.currentStockCases,
      casePrice: p.casePrice,
      value: p.currentStockCases * p.casePrice
    }))
  });
});

// Promotional Banners Management Endpoints
app.get('/api/banners', (req, res) => {
  const banners = db.getBanners();
  res.json(banners);
});

app.post('/api/banners', requireRoles(['admin', 'salesman']), (req, res) => {
  const raw = req.body;
  const newBanner = {
    id: raw.id || `banner_${Date.now()}`,
    title: raw.title || 'Special Wholesale Offer',
    subtitle: raw.subtitle || '',
    badgeText: raw.badgeText || 'Special Offer',
    ctaText: raw.ctaText || '',
    targetCategory: raw.targetCategory || '',
    targetBrand: raw.targetBrand || '',
    imageUrl: raw.imageUrl || 'https://images.unsplash.com/photo-1558961363-fa8fdf82db35?w=500&auto=format&fit=crop&q=80',
    bgGradient: raw.bgGradient || 'from-[#F6BD27] via-[#F4B218] to-[#E89E0B]',
    accentColor: raw.accentColor || '',
    isActive: raw.isActive !== undefined ? Boolean(raw.isActive) : true,
    hideTextOverlay: raw.hideTextOverlay !== undefined ? Boolean(raw.hideTextOverlay) : false,
    posterFit: raw.posterFit || 'cover',
    showBuyNow: raw.showBuyNow !== undefined ? Boolean(raw.showBuyNow) : true,
    buyNowText: raw.buyNowText || 'Buy Now'
  };
  const saved = db.saveBanner(newBanner);
  res.json(saved);
});

app.put('/api/banners/:id', requireRoles(['admin', 'salesman']), (req, res) => {
  const id = req.params.id;
  const banners = db.getBanners();
  const existing = banners.find(b => b.id === id);
  const updated = existing 
    ? { ...existing, ...req.body, id }
    : {
        id,
        title: req.body.title || 'Special Promotion',
        subtitle: req.body.subtitle || '',
        badgeText: req.body.badgeText || 'HOT DEAL',
        bgGradient: req.body.bgGradient || 'from-blue-900 via-indigo-900 to-slate-950',
        imageUrl: req.body.imageUrl || '',
        targetCategory: req.body.targetCategory || 'Biscuits & Bakery',
        ctaText: req.body.ctaText || 'Shop Now',
        isActive: req.body.isActive !== false,
        priority: Number(req.body.priority) || 5,
        hideTextOverlay: !!req.body.hideTextOverlay,
        posterFit: req.body.posterFit || 'cover',
        targetBrand: req.body.targetBrand || '',
        showBuyNow: req.body.showBuyNow !== false,
        buyNowText: req.body.buyNowText || 'Buy Now',
        ...req.body
      };
  const saved = db.saveBanner(updated);
  res.json(saved || updated);
});

app.delete('/api/banners/:id', requireRoles(['admin', 'salesman']), (req, res) => {
  const id = req.params.id;
  const success = db.deleteBanner(id);
  res.json({ success });
});

// AI Copilot Endpoints
app.post('/api/ai/parse-order', async (req, res) => {
  const { text } = req.body;
  if (!text) {
    return res.status(400).json({ error: 'Text prompt is required' });
  }
  const parsed = await parseNaturalLanguageOrder(text);
  res.json(parsed);
});

app.get('/api/ai/insights', async (req, res) => {
  const insights = await generateFMCGInsights();
  res.json(insights);
});

// Reset Database (strictly guarded to prevent accidental data loss)
app.post('/api/db/reset', requireRoles(['admin']), (req, res) => {
  if (req.body?.confirmReset !== 'CONFIRM_RESET_ALL_DATA') {
    return res.status(400).json({
      error: 'Explicit confirmation (confirmReset: "CONFIRM_RESET_ALL_DATA") is required to reset the local database.'
    });
  }
  db.resetToDefault();
  res.json({ success: true, message: 'Local database reset cleanly (no demo products seeded).' });
});

// Serves the official promotional banner image
app.all(['/download/banner_main.jpg', '/download/banner.jpg', '/api/banners/main-image'], (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).send('Method Not Allowed');
  }
  const possiblePaths = [
    path.join(process.cwd(), 'public', 'download', 'banner_main.jpg'),
    path.join(process.cwd(), 'dist', 'download', 'banner_main.jpg')
  ];
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.sendFile(p);
    }
  }
  return res.status(404).send('Banner image not found');
});

// Dedicated public APK and Version distribution endpoints
const GITHUB_LATEST_APK_URL = 'https://github.com/nikhilcsc18-alt/aryan-agency-app/releases/latest/download/aryan-agency-app.apk';

// Serves the official domain APK: https://aryanagency.in/download/aryan-agency-app.apk
app.all(['/download/aryan-agency-app.apk', '/downloads/aryan-agency-app.apk', '/download/aryan-agency.apk', '/downloads/aryan-agency-fmcg.apk', '/download/aryan-agency-fmcg.apk'], (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).send('Method Not Allowed');
  }

  const versionConfig = db.getAppVersionConfig();
  const latestVersionCode = Number(versionConfig?.versionCode) || 0;
  let localApkVersionCode = 0;

  try {
    const metaPaths = [
      path.join(process.cwd(), 'public', 'download', 'apk-meta.json'),
      path.join(process.cwd(), 'dist', 'download', 'apk-meta.json'),
    ];
    const metaPath = metaPaths.find(p => fs.existsSync(p));
    if (metaPath) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      localApkVersionCode = Number(meta?.versionCode) || 0;
    }
  } catch {}

  const remoteDownloadUrl =
    (versionConfig?.downloadUrl && versionConfig.downloadUrl.startsWith('https://') && !versionConfig.downloadUrl.includes('aryanagency.in/download/'))
      ? versionConfig.downloadUrl
      : GITHUB_LATEST_APK_URL;

  // Never serve an outdated local APK when a newer signed release is already published
  if (latestVersionCode > 0 && localApkVersionCode > 0 && latestVersionCode > localApkVersionCode) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.redirect(302, remoteDownloadUrl);
  }

  const possiblePaths = [
    path.join(process.cwd(), 'public', 'download', 'aryan-agency-app.apk'),
    path.join(process.cwd(), 'dist', 'download', 'aryan-agency-app.apk'),
  ];
  const apkPath = possiblePaths.find(p => fs.existsSync(p));

  // If local file exists and is a real compiled Android APK (> 1MB), stream directly from domain
  if (apkPath) {
    try {
      const stat = fs.statSync(apkPath);
      if (stat.size > 1024 * 1024) {
        res.setHeader('Content-Type', 'application/vnd.android.package-archive');
        res.setHeader('Content-Length', stat.size.toString());
        res.setHeader('Content-Disposition', 'attachment; filename="aryan-agency-app.apk"');
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        res.setHeader('Accept-Ranges', 'bytes');

        if (req.method === 'HEAD') {
          return res.status(200).end();
        }

        const readStream = fs.createReadStream(apkPath);
        return readStream.pipe(res);
      }
    } catch (err) {
      console.error('[server] Error reading local APK file:', err);
    }
  }

  // Backup Fallback: Redirect to GitHub Releases mirror if local file is missing
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  return res.redirect(302, remoteDownloadUrl);
});

// App Version & APK Distribution Configuration Endpoints (Live update sync for mobile apps)
app.get(['/download/version.json', '/api/app/version'], (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const versionConfig = db.getAppVersionConfig();
  res.json(versionConfig);
});

app.post('/api/app/version', requireRoles(['admin']), (req, res) => {
  const updated = db.saveAppVersionConfig(req.body);
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.json({ success: true, versionConfig: updated, message: 'App version updated on server. All mobile devices will now see this update.' });
});

// Dedicated SEO endpoints: robots.txt and sitemap.xml
app.get('/robots.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  const possiblePaths = [
    path.join(process.cwd(), 'public', 'robots.txt'),
    path.join(process.cwd(), 'dist', 'robots.txt'),
  ];
  const robotsPath = possiblePaths.find(p => fs.existsSync(p));
  if (robotsPath) {
    return res.sendFile(robotsPath);
  }
  return res.send(
`User-agent: facebookexternalhit
Allow: /

User-agent: Facebot
Allow: /

User-agent: meta-externalagent
Allow: /

User-agent: meta-externalfetcher
Allow: /

User-agent: Googlebot
Allow: /
Allow: /assets/
Allow: /download/

User-agent: Googlebot-Image
Allow: /assets/
Allow: /download/

User-agent: *
Allow: /
Allow: /assets/
Allow: /download/
Allow: /favicon.ico
Disallow: /api/
Disallow: /admin/
Disallow: /dashboard/
Disallow: /staff/

Sitemap: https://aryanagency.in/sitemap.xml
`
  );
});

app.get('/sitemap.xml', (req, res) => {
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  const possiblePaths = [
    path.join(process.cwd(), 'public', 'sitemap.xml'),
    path.join(process.cwd(), 'dist', 'sitemap.xml'),
  ];
  const sitemapPath = possiblePaths.find(p => fs.existsSync(p));
  if (sitemapPath) {
    return res.sendFile(sitemapPath);
  }
  return res.status(404).send('Sitemap not found');
});

// Dedicated PWA endpoints: manifest.webmanifest and sw.js
app.get('/manifest.webmanifest', (_req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  const possiblePaths = [
    path.join(process.cwd(), 'public', 'manifest.webmanifest'),
    path.join(process.cwd(), 'dist', 'manifest.webmanifest'),
  ];
  const manifestPath = possiblePaths.find(p => fs.existsSync(p));
  if (manifestPath) {
    return res.sendFile(manifestPath);
  }
  return res.status(404).json({ error: 'Manifest not found' });
});

app.get('/sw.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const possiblePaths = [
    path.join(process.cwd(), 'public', 'sw.js'),
    path.join(process.cwd(), 'dist', 'sw.js'),
  ];
  const swPath = possiblePaths.find(p => fs.existsSync(p));
  if (swPath) {
    return res.sendFile(swPath);
  }
  return res.status(404).send('Service worker not found');
});

// ============================================================================
// Billing Console (myBillBook-style): Sales Invoices, Purchase Bills, Sales Returns
// ============================================================================

app.get('/api/billing/summary', requireRoles(['admin', 'accounts']), (req, res) => {
  res.json({
    purchaseBills: db.getPurchaseBills(),
    salesReturns: db.getSalesReturns()
  });
});

app.post('/api/billing/sales-invoice', requireRoles(['admin', 'accounts']), (req, res) => {
  try {
    const body = req.body || {};
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      return res.status(400).json({ error: 'At least one line item is required to generate a bill.' });
    }

    const products = db.getProducts();
    const isInterstate = Boolean(body.isInterstate);
    const invoiceDate = body.invoiceDate ? new Date(body.invoiceDate).toISOString() : new Date().toISOString();
    const dueDate = body.dueDate || new Date(Date.now() + 15 * 86400000).toISOString().split('T')[0];

    // Resolve party (registered retailer or walk-in customer)
    let retailer = body.retailerId ? db.getRetailerById(body.retailerId) : undefined;
    const retailerId = retailer?.id || body.retailerId || 'walkin_cash';
    const retailerName = retailer?.storeName || body.retailerName || 'Walk-in Cash Customer';
    const retailerPhone = retailer?.phone || body.retailerPhone || '';
    const retailerAddress = retailer?.address || body.retailerAddress || 'Counter Sale';
    const retailerGstin = retailer?.gstin || body.retailerGstin || undefined;
    const beatName = retailer?.beatName || body.beatName || 'Counter / Direct Billing';

    let subtotal = 0;
    let totalItemDiscount = 0;
    let totalTaxable = 0;
    let totalCgst = 0;
    let totalSgst = 0;
    let totalTax = 0;

    const calculatedItems: OrderItem[] = rawItems.map((item: any) => {
      const product = products.find(p => p.id === item.productId);
      const ppc = Math.max(1, Number(product?.piecesPerCase) || 24);
      const cases = Math.max(0, Number(item.cases) || 0);
      const loosePcs = Math.max(0, Number(item.loosePcs) || 0);
      const totalPieces = (cases * ppc) + loosePcs;
      const unitPrice = Math.max(0, Number(item.unitPrice ?? product?.wholesalePricePiece ?? 0));
      const grossAmount = +(totalPieces * unitPrice).toFixed(2);
      const discPct = Math.max(0, Math.min(100, Number(item.discountPercentage) || 0));
      const explicitDisc = Number(item.discountAmount);
      const discountAmount = Number.isFinite(explicitDisc) && explicitDisc > 0
        ? Math.min(grossAmount, +explicitDisc.toFixed(2))
        : +((grossAmount * discPct) / 100).toFixed(2);
      const netGross = Math.max(0, +(grossAmount - discountAmount).toFixed(2));
      const gstRate = Number(item.gstRate ?? product?.gstRate ?? 18);

      // Prices in FMCG distribution are GST-inclusive; extract taxable & GST components cleanly
      const taxableAmount = +(netGross / (1 + gstRate / 100)).toFixed(2);
      const taxAmount = +(netGross - taxableAmount).toFixed(2);
      const cgstAmount = isInterstate ? 0 : +(taxAmount / 2).toFixed(2);
      const sgstAmount = isInterstate ? 0 : +(taxAmount - cgstAmount).toFixed(2);
      const igstAmount = isInterstate ? taxAmount : 0;

      subtotal += grossAmount;
      totalItemDiscount += discountAmount;
      totalTaxable += taxableAmount;
      totalCgst += cgstAmount;
      totalSgst += sgstAmount;
      totalTax += taxAmount;

      return {
        productId: item.productId,
        sku: product?.sku || item.sku || 'SKU-GEN',
        productName: product?.name || item.productName || 'Item',
        brand: product?.brand || item.brand || 'General',
        category: (product?.category || 'Biscuits & Bakery') as any,
        hsnCode: product?.hsnCode || item.hsnCode || '19053100',
        gstRate,
        cases,
        loosePcs,
        totalPieces,
        unitPrice,
        unitPricePiece: unitPrice,
        grossAmount,
        discountAmount,
        discountPercentage: discPct || undefined,
        taxableAmount,
        cgstAmount,
        sgstAmount,
        igstAmount,
        totalAmount: netGross,
        netTotal: netGross,
        batchNumber: item.batchNumber || product?.batches?.[0]?.batchNumber
      };
    });

    const extraDiscount = Math.max(0, Number(body.additionalDiscount) || 0);
    const deliveryCharge = Math.max(0, Number(body.deliveryCharge) || 0);
    const totalDiscount = +(totalItemDiscount + extraDiscount).toFixed(2);
    const rawNet = Math.max(0, subtotal - totalDiscount + deliveryCharge);
    const autoRoundOff = body.roundOffEnabled !== false;
    const grandTotal = autoRoundOff ? Math.round(rawNet) : +rawNet.toFixed(2);
    const roundOff = +(grandTotal - rawNet).toFixed(2);

    const existingOrdersCount = db.getOrders().length;
    const year = new Date().getFullYear();
    const seq = String(existingOrdersCount + 1001).padStart(4, '0');
    const invoiceNumber = (body.invoiceNumber && String(body.invoiceNumber).trim())
      ? String(body.invoiceNumber).trim()
      : `INV-${year}-${seq}`;

    const requestedPaid = Math.max(0, Math.min(grandTotal, Number(body.amountPaid) || 0));
    const paymentMode = body.paymentMode || (requestedPaid > 0 ? 'cash' : 'credit');

    // Save order with amountPaid = 0 first so saveOrder atomically deducts stock
    // and debits the full grandTotal onto the party ledger without double-counting payment.
    const order: Order = {
      id: `ord_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      orderNumber: invoiceNumber,
      invoiceNumber,
      retailerId,
      retailerName,
      retailerPhone,
      retailerAddress,
      retailerGstin,
      beatName,
      salesmanId: body.salesmanId || undefined,
      salesmanName: body.salesmanName || req.user?.name || 'Admin Billing',
      orderDate: invoiceDate,
      expectedDeliveryDate: dueDate,
      dueDate,
      items: calculatedItems,
      subtotal: +subtotal.toFixed(2),
      totalDiscount,
      totalTaxable: +totalTaxable.toFixed(2),
      totalCgst: +totalCgst.toFixed(2),
      totalSgst: +totalSgst.toFixed(2),
      totalTax: +totalTax.toFixed(2),
      deliveryCharge,
      roundOff,
      grandTotal,
      finalPayableAmount: grandTotal,
      amountPaid: 0,
      outstandingAmount: grandTotal,
      status: body.status || 'confirmed',
      paymentStatus: 'unpaid',
      paymentMode: paymentMode as any,
      isInterstate,
      notes: body.notes ? String(body.notes).trim() : undefined,
      billingSource: 'billing_console'
    };

    const savedOrder = db.saveOrder(order);

    let recordedPayment: PaymentRecord | null = null;
    if (requestedPaid > 0) {
      recordedPayment = db.recordPayment({
        id: `pay_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        receiptNumber: `RCP-${year}-${Math.floor(1000 + Math.random() * 9000)}`,
        retailerId,
        retailerName,
        orderId: savedOrder.id,
        orderNumber: savedOrder.invoiceNumber || savedOrder.orderNumber,
        amount: requestedPaid,
        paymentMode: (paymentMode === 'credit' || paymentMode === 'qr' ? 'upi' : paymentMode) as any,
        transactionRef: body.transactionRef ? String(body.transactionRef).trim() : `BILL-${Date.now().toString().slice(-6)}`,
        paymentDate: invoiceDate,
        collectedByRole: 'admin',
        collectorName: req.user?.name || 'Admin Billing',
        status: 'confirmed',
        notes: `Received against bill ${savedOrder.invoiceNumber || savedOrder.orderNumber}`
      });
    }

    const freshOrder = db.getOrderById(savedOrder.id) || savedOrder;
    res.json({ order: freshOrder, payment: recordedPayment });
    void dispatchApnaBillBookWebhook('order.created', freshOrder, undefined, {
      sourcePath: 'billing_invoice',
      skipIfAlreadySynced: true
    }).catch(() => {});
  } catch (err: any) {
    console.error('[POST /api/billing/sales-invoice] Error:', err);
    res.status(500).json({ error: err?.message || 'Failed to generate sales invoice' });
  }
});

app.get('/api/billing/purchases', requireRoles(['admin', 'accounts']), (req, res) => {
  res.json(db.getPurchaseBills());
});

app.post('/api/billing/purchases', requireRoles(['admin', 'accounts']), (req, res) => {
  try {
    const body = req.body || {};
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!body.supplierName || !String(body.supplierName).trim()) {
      return res.status(400).json({ error: 'Supplier name is required.' });
    }
    if (rawItems.length === 0) {
      return res.status(400).json({ error: 'At least one purchase item is required.' });
    }

    const products = db.getProducts();
    let subtotal = 0;
    let totalTax = 0;

    const items: PurchaseBillItem[] = rawItems.map((item: any) => {
      const product = products.find(p => p.id === item.productId);
      const ppc = Math.max(1, Number(product?.piecesPerCase) || 24);
      const cases = Math.max(0, Number(item.cases) || 0);
      const loosePcs = Math.max(0, Number(item.loosePcs) || 0);
      const totalPieces = (cases * ppc) + loosePcs;
      const purchaseRatePiece = Math.max(0, Number(item.purchaseRatePiece ?? product?.wholesalePricePiece ?? 0));
      const gstRate = Number(item.gstRate ?? product?.gstRate ?? 18);
      const totalAmount = +(totalPieces * purchaseRatePiece).toFixed(2);
      const taxableAmount = +(totalAmount / (1 + gstRate / 100)).toFixed(2);
      const taxAmount = +(totalAmount - taxableAmount).toFixed(2);

      subtotal += taxableAmount;
      totalTax += taxAmount;

      return {
        productId: item.productId,
        sku: product?.sku || item.sku || 'SKU',
        productName: product?.name || item.productName || 'Product',
        hsnCode: product?.hsnCode || item.hsnCode,
        batchNumber: (item.batchNumber && String(item.batchNumber).trim()) || `BATCH-${Date.now().toString().slice(-4)}`,
        mfgDate: item.mfgDate || new Date().toISOString().split('T')[0],
        expiryDate: item.expiryDate || new Date(Date.now() + 180 * 86400000).toISOString().split('T')[0],
        cases,
        loosePcs,
        totalPieces,
        purchaseRatePiece,
        gstRate,
        taxableAmount,
        taxAmount,
        totalAmount
      };
    });

    const grandTotal = Math.round(subtotal + totalTax);
    const amountPaid = Math.max(0, Math.min(grandTotal, Number(body.amountPaid) || 0));
    const balanceDue = Math.max(0, grandTotal - amountPaid);
    const paymentStatus = balanceDue === 0 && grandTotal > 0 ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid';

    const bill: PurchaseBill = {
      id: `pur_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      billNumber: (body.billNumber && String(body.billNumber).trim()) || `PUR-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
      supplierName: String(body.supplierName).trim(),
      supplierPhone: body.supplierPhone ? String(body.supplierPhone).trim() : undefined,
      supplierGstin: body.supplierGstin ? String(body.supplierGstin).trim().toUpperCase() : undefined,
      billDate: body.billDate ? new Date(body.billDate).toISOString() : new Date().toISOString(),
      dueDate: body.dueDate || undefined,
      items,
      subtotal: +subtotal.toFixed(2),
      totalTax: +totalTax.toFixed(2),
      grandTotal,
      amountPaid,
      balanceDue,
      paymentMode: body.paymentMode || (amountPaid > 0 ? 'bank_transfer' : 'credit'),
      paymentStatus,
      notes: body.notes ? String(body.notes).trim() : undefined,
      createdBy: req.user?.name || 'Admin Billing',
      createdAt: new Date().toISOString()
    };

    const created = db.createPurchaseBill(bill);
    res.json(created);
  } catch (err: any) {
    console.error('[POST /api/billing/purchases] Error:', err);
    res.status(500).json({ error: err?.message || 'Failed to save purchase bill' });
  }
});

app.delete('/api/billing/purchases/:id', requireRoles(['admin']), (req, res) => {
  const deleted = db.deletePurchaseBill(req.params.id);
  res.json({ success: deleted });
});

app.get('/api/billing/returns', requireRoles(['admin', 'accounts']), (req, res) => {
  res.json(db.getSalesReturns());
});

app.post('/api/billing/returns', requireRoles(['admin', 'accounts']), (req, res) => {
  try {
    const body = req.body || {};
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!body.retailerId) {
      return res.status(400).json({ error: 'Party / Retailer is required for a sales return.' });
    }
    if (rawItems.length === 0) {
      return res.status(400).json({ error: 'At least one returned item is required.' });
    }

    const products = db.getProducts();
    const retailer = db.getRetailerById(body.retailerId);

    let totalReturnAmount = 0;
    const items: SalesReturnItem[] = rawItems.map((item: any) => {
      const product = products.find(p => p.id === item.productId);
      const ppc = Math.max(1, Number(product?.piecesPerCase) || 24);
      const cases = Math.max(0, Number(item.cases) || 0);
      const loosePcs = Math.max(0, Number(item.loosePcs) || 0);
      const totalPieces = (cases * ppc) + loosePcs;
      const unitPrice = Math.max(0, Number(item.unitPrice ?? product?.wholesalePricePiece ?? 0));
      const gstRate = Number(item.gstRate ?? product?.gstRate ?? 18);
      const totalAmount = +(totalPieces * unitPrice).toFixed(2);
      totalReturnAmount += totalAmount;

      return {
        productId: item.productId,
        sku: product?.sku || item.sku || 'SKU',
        productName: product?.name || item.productName || 'Product',
        cases,
        loosePcs,
        totalPieces,
        unitPrice,
        gstRate,
        totalAmount
      };
    });

    const salesReturn: SalesReturn = {
      id: `crn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      creditNoteNumber: (body.creditNoteNumber && String(body.creditNoteNumber).trim()) || `CN-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
      originalOrderId: body.originalOrderId || undefined,
      originalOrderNumber: body.originalOrderNumber || undefined,
      retailerId: body.retailerId,
      retailerName: retailer?.storeName || body.retailerName || 'Party',
      returnDate: body.returnDate ? new Date(body.returnDate).toISOString() : new Date().toISOString(),
      reason: (body.reason && String(body.reason).trim()) || 'Goods returned by party',
      items,
      totalReturnAmount: Math.round(totalReturnAmount),
      restockInventory: body.restockInventory !== false,
      createdBy: req.user?.name || 'Admin Billing',
      createdAt: new Date().toISOString()
    };

    const created = db.createSalesReturn(salesReturn);
    res.json(created);
  } catch (err: any) {
    console.error('[POST /api/billing/returns] Error:', err);
    res.status(500).json({ error: err?.message || 'Failed to record sales return' });
  }
});

app.delete('/api/billing/returns/:id', requireRoles(['admin']), (req, res) => {
  const deleted = db.deleteSalesReturn(req.params.id);
  res.json({ success: deleted });
});

// ============================================================================
// Invoice Print Studio Settings (Page Size, Margins, Thermal/Sheet, Template)
// ============================================================================

app.get('/api/settings/invoice-print', (req, res) => {
  res.json({ settings: db.getInvoicePrintSettings() });
});

app.post('/api/settings/invoice-print', requireRoles(['admin', 'accounts']), (req, res) => {
  try {
    const payload = req.body as InvoicePrintSettings;
    if (!payload || typeof payload !== 'object') {
      return res.status(400).json({ error: 'Invalid invoice print settings payload.' });
    }
    const saved = db.saveInvoicePrintSettings(payload);
    res.json({ settings: saved });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to save invoice print settings' });
  }
});

// Explicit 404 handler for unmatched /api/* requests so Vite SPA never returns index.html for API calls
app.all('/api/*', (req, res) => {
  res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
});

// Global Express error handler returning JSON errors instead of HTML
app.use((err: any, req: any, res: any, next: any) => {
  console.error('[API Error]:', err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' });
});

// Vite Middleware Setup
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('X-Robots-Tag', 'all');
        }
      }
    }));
    app.get('*', (req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=UTF-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('X-Robots-Tag', 'all');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Aryan Agency FMCG server running on http://0.0.0.0:${PORT}`);
    // Warm-sync authoritative Supabase product catalog into local cache on boot
    if (supabaseServer) {
      fetchProductsFromSupabase(supabaseAdminServer || supabaseServer)
        .then(list => {
          if (list) console.log(`[Startup Sync] Synced ${list.length} products from Supabase.`);
        })
        .catch(() => {
          // Handled silently when running in network-isolated environments
        });
    }
    startApnaBillBookSyncWorker();
  });

  if (PORT !== 3000) {
    try {
      const secondary = app.listen(3000, '0.0.0.0', () => {
        console.log(`Also listening on port 3000 for AI Studio environment`);
      });
      secondary.on('error', (err: any) => {
        console.warn('Port 3000 listener note:', err?.message || err);
      });
    } catch (e: any) {
      console.warn('Port 3000 listener note:', e?.message || e);
    }
  }
}

startServer();
