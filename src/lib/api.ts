import { 
  Product, 
  Retailer, 
  Salesman, 
  Order, 
  DeliveryRunSheet, 
  PaymentRecord, 
  InventoryMovement, 
  User,
  UserRole,
  Category,
  Brand,
  PromotionalBanner,
  SalesmanVisit,
  VisitCheckInPayload,
  VisitCheckOutPayload,
  SalesmanTask,
  SalesTarget,
  TaskStatus,
  StaffMember,
  StaffAttendance,
  StaffPayroll,
  StaffSalaryPaymentPayload,
  PayrollPaymentRecord,
  AttendanceStatus,
  SalaryType,
  Coupon,
  CouponRedemption,
  UpiDiscountConfig,
  CouponValidationResult,
  PurchaseBill,
  SalesReturn,
  InvoicePrintSettings
} from '../types';
import { supabaseService, isSupabaseConfigured, supabaseUrl } from './supabase';
import { applyCreditControlsToRetailers, setRetailerCreditControl } from './retailerCredit';
import { applyVerificationOverrides, setRetailerVerificationOverride } from './retailerVerification';

let activeToken: string | null = null;
let activeUserId: string | null = null;
let activeUserRole: string | null = null;
let activeRetailerId: string | null = null;
let activeUserEmail: string | null = null;

export function setApiAuthContext(
  token: string | null,
  userId: string | null,
  role: string | null,
  retailerId: string | null = null,
  email: string | null = null
) {
  activeToken = token;
  activeUserId = userId;
  activeUserRole = role;
  activeRetailerId = retailerId;
  if (email !== undefined) {
    activeUserEmail = email;
  }
}

/**
 * Resolves the appropriate backend server URL.
 * When running inside an Android APK (Capacitor/WebView), requests must point
 * to the remote server rather than localhost.
 */
export function getServerBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const customUrl = localStorage.getItem('aryan_custom_server_url');
    if (customUrl && customUrl.trim()) {
      return customUrl.trim().replace(/\/+$/, '');
    }

    const origin = window.location.origin || '';
    const hostname = window.location.hostname || '';
    const isCapacitorNative = Boolean((window as any).Capacitor?.isNativePlatform?.() || (window as any).Capacitor?.getPlatform?.() === 'android');
    const isCordovaOrHybrid = Boolean((window as any).cordova || (window as any).PhoneGap);
    const isLocalhostApp = (hostname === 'localhost' || hostname === '127.0.0.1') && !window.location.port; // In Capacitor Android, origin is http://localhost with NO port
    const isSpecialScheme = origin.startsWith('capacitor') || origin.startsWith('file:') || origin.startsWith('ionic:') || !origin.startsWith('http');

    // If running inside Android APK (Capacitor WebView, local assets, Cordova container)
    if (isCapacitorNative || isCordovaOrHybrid || isLocalhostApp || isSpecialScheme) {
      const envUrl = ((import.meta as any)?.env?.VITE_APP_URL || (import.meta as any)?.env?.APP_URL || '').trim();
      return envUrl ? envUrl.replace(/\/+$/, '') : 'https://aryanagency.in';
    }

    // In web browser environments (localhost:3000, AI Studio preview, deployed domain),
    // return empty string so relative URLs hit the actual host server
    return '';
  }
  return '';
}

async function authFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }
  if (activeToken) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }
  if (activeUserId) {
    headers.set('X-User-Id', activeUserId);
  }
  if (activeUserRole) {
    headers.set('X-User-Role', activeUserRole);
  }

  // Auto-resolve user email from local session cache if not directly set
  if (!activeUserEmail && typeof window !== 'undefined') {
    try {
      const savedSession = localStorage.getItem('aryan_session_user');
      if (savedSession) {
        const parsed = JSON.parse(savedSession);
        if (parsed?.email) {
          activeUserEmail = parsed.email;
        }
      }
    } catch {}
  }
  if (activeUserEmail) {
    headers.set('X-User-Email', activeUserEmail);
  }

  let targetUrl = url;
  if (url.startsWith('/api') || url.startsWith('/download')) {
    const base = getServerBaseUrl();
    if (base && !url.startsWith('http')) {
      targetUrl = `${base}${url}`;
    }
  }

  const defaultSignal = !options.signal && typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal 
    ? AbortSignal.timeout(12000) 
    : options.signal;

  const res = await fetch(targetUrl, { 
    ...options, 
    headers, 
    credentials: 'include',
    signal: defaultSignal 
  });
  return res;
}

/**
 * Safe JSON fetch wrapper that guards against HTML responses (Vite fallback, 502/503 proxies, or 404 HTML)
 * completely preventing "Unexpected token '<', '<html><hea'... is not valid JSON" errors.
 */
async function safeJsonFetch<T>(url: string, options: RequestInit = {}, fallbackValue: T): Promise<T> {
  try {
    const res = await authFetch(url, options);
    const text = await res.text();
    const trimmed = text.trim();

    // Guard against HTML error or SPA index pages
    if (trimmed.startsWith('<') || trimmed.toLowerCase().startsWith('<!doctype html>')) {
      console.warn(`[safeJsonFetch] Non-JSON HTML response for ${url} (${res.status}). Using fallback.`);
      return fallbackValue;
    }

    if (!res.ok) {
      console.warn(`[safeJsonFetch] HTTP error ${res.status} for ${url}:`, trimmed.slice(0, 100));
      return fallbackValue;
    }

    try {
      return JSON.parse(text) as T;
    } catch (parseErr) {
      console.warn(`[safeJsonFetch] Parse error for ${url}:`, parseErr);
      return fallbackValue;
    }
  } catch (err) {
    console.warn(`[safeJsonFetch] Network/fetch error for ${url}:`, err);
    return fallbackValue;
  }
}

/**
 * Safe mutation fetch wrapper for POST / PUT / DELETE
 */
async function safeMutationFetch<T>(url: string, options: RequestInit = {}, fallbackValue: T = {} as T): Promise<T> {
  try {
    const res = await authFetch(url, options);
    const text = await res.text();
    const trimmed = text.trim();

    if (trimmed.startsWith('<') || trimmed.toLowerCase().startsWith('<!doctype html>')) {
      if (res.status === 403) {
        throw new Error('Access permission denied: Please verify you are signed in with an authorized Administrator or Staff account.');
      }
      if (res.status === 401) {
        throw new Error('Authentication session required. Please sign in to perform this operation.');
      }
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        throw new Error('Server service temporarily busy. Please retry in a few moments.');
      }

      // If running inside Android APK or WebView and an unhandled relative route hit the SPA index.html,
      // attempt retry directly against production official live endpoint https://aryanagency.in
      if (!url.startsWith('http') && typeof window !== 'undefined') {
        const liveUrl = `https://aryanagency.in${url.startsWith('/') ? '' : '/'}${url}`;
        console.warn(`[safeMutationFetch] Local SPA intercept on ${url}. Retrying with remote production gateway: ${liveUrl}`);
        const retryRes = await fetch(liveUrl, {
          ...options,
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            ...(options.headers ? (options.headers as Record<string, string>) : {}),
            ...(activeToken ? { 'Authorization': `Bearer ${activeToken}` } : {}),
            ...(activeUserId ? { 'X-User-Id': activeUserId } : {}),
            ...(activeUserRole ? { 'X-User-Role': activeUserRole } : {}),
            ...(activeUserEmail ? { 'X-User-Email': activeUserEmail } : {})
          }
        });
        const retryText = await retryRes.text();
        const retryTrimmed = retryText.trim();
        if (!retryTrimmed.startsWith('<') && !retryTrimmed.toLowerCase().startsWith('<!doctype html>')) {
          if (!retryRes.ok) {
            let msg = `Operation failed with status ${retryRes.status}`;
            try {
              const parsed = JSON.parse(retryText);
              if (parsed.error) msg = parsed.error;
            } catch {}
            throw new Error(msg);
          }
          return JSON.parse(retryText) as T;
        }
      }

      throw new Error(`Server returned HTML response instead of JSON for ${url} (HTTP ${res.status})`);
    }

    if (!res.ok) {
      let msg = `Operation failed with status ${res.status}`;
      try {
        const parsed = JSON.parse(text);
        if (parsed.error) msg = parsed.error;
      } catch {}
      throw new Error(msg);
    }

    try {
      return JSON.parse(text) as T;
    } catch {
      return fallbackValue;
    }
  } catch (err: any) {
    console.error(`[Mutation Error] ${url}:`, err.message || err);
    throw err;
  }
}

/**
 * Auth-specific POST helper that returns structured { success: false, error }
 * on expected credential/validation errors (400/401/403/429) without spamming console.error.
 */
async function safeAuthPost<T extends { success: boolean; error?: string }>(
  url: string,
  body: Record<string, any>
): Promise<T> {
  try {
    const res = await authFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const text = await res.text();
    const trimmed = text.trim();

    if (trimmed.startsWith('<') || trimmed.toLowerCase().startsWith('<!doctype html>')) {
      return {
        success: false,
        error: 'Unable to reach the login server right now. Please try again.'
      } as T;
    }

    let parsed: any = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      return {
        ...(parsed && typeof parsed === 'object' ? parsed : {}),
        success: false,
        error: parsed?.error || `Request failed (${res.status}). Please try again.`
      } as T;
    }

    return (parsed || { success: true }) as T;
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Network error. Please check your connection and try again.'
    } as T;
  }
}

export const api = {
  // Database status checker
  async checkDatabaseStatus() {
    return await supabaseService.checkConnection();
  },

  // Initial Full FMCG Data Sync
  async getInitialData(): Promise<{
    products: Product[];
    productsLoaded: boolean;
    orders: Order[];
    retailers: Retailer[];
    salesmen: Salesman[];
    deliveryRunSheets: DeliveryRunSheet[];
    payments: PaymentRecord[];
    inventoryLogs: InventoryMovement[];
    dashboardMetrics: any;
  }> {
    try {
      const [
        productsRes,
        ordersRes,
        retailersRes,
        salesmenRes,
        deliveriesRes,
        paymentsRes,
        invRes,
        analyticsRes
      ] = await Promise.allSettled([
        this.getProducts(),
        this.getOrders(),
        this.getRetailers(),
        this.getSalesmen(),
        this.getDeliveries(),
        this.getPayments(),
        this.getInventory(),
        this.getAnalytics()
      ]);

      const productsLoaded = productsRes.status === 'fulfilled';
      const products = productsLoaded ? productsRes.value : [];
      const orders = ordersRes.status === 'fulfilled' ? ordersRes.value : [];
      const retailers = retailersRes.status === 'fulfilled' ? retailersRes.value : [];
      const salesmen = salesmenRes.status === 'fulfilled' ? salesmenRes.value : [];
      const deliveries = deliveriesRes.status === 'fulfilled' ? deliveriesRes.value : [];
      const payments = paymentsRes.status === 'fulfilled' ? paymentsRes.value : [];
      const inv = invRes.status === 'fulfilled' ? invRes.value : { logs: [], products: [] };
      const analytics = analyticsRes.status === 'fulfilled' ? analyticsRes.value : null;

      return {
        products: Array.isArray(products) ? products : [],
        productsLoaded,
        orders: Array.isArray(orders) ? orders : [],
        retailers: Array.isArray(retailers) ? retailers : [],
        salesmen: Array.isArray(salesmen) ? salesmen : [],
        deliveryRunSheets: Array.isArray(deliveries) ? deliveries : [],
        payments: Array.isArray(payments) ? payments : [],
        inventoryLogs: inv?.logs || [],
        dashboardMetrics: analytics
      };
    } catch (err) {
      console.warn('[getInitialData fallback caught]:', err);
      return {
        products: [],
        productsLoaded: false,
        orders: [],
        retailers: [],
        salesmen: [],
        deliveryRunSheets: [],
        payments: [],
        inventoryLogs: [],
        dashboardMetrics: null
      };
    }
  },

  // Auth & Users
  async getUsers(): Promise<User[]> {
    if (activeUserRole && activeUserRole !== 'admin') {
      return safeJsonFetch<User[]>('/api/auth/users', {}, []);
    }
    if (isSupabaseConfigured) {
      try {
        const users = await supabaseService.getUsers();
        if (users && users.length > 0) return users;
      } catch (e) {
        console.warn('Supabase getUsers fallback to local API:', e);
      }
    }
    return safeJsonFetch<User[]>('/api/auth/users', {}, []);
  },

  async getCurrentUser(): Promise<User> {
    return safeJsonFetch<User>('/api/auth/current', {}, {
      id: 'usr_admin',
      name: 'Aryan Sharma',
      email: 'aryan@aryanagency.in',
      phone: '+91 98450 12345',
      role: 'admin'
    });
  },

  async switchUser(userId: string): Promise<{ success: boolean; user: User }> {
    return safeMutationFetch<{ success: boolean; user: User }>('/api/auth/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId })
    });
  },

  async updateProfile(profileData: Partial<User>): Promise<{ success: boolean; user: User }> {
    try {
      if (profileData.gstin) {
        localStorage.setItem('aryan_agency_gstin', profileData.gstin);
      }
    } catch {}
    const res = await safeMutationFetch<{ success: boolean; user: User }>('/api/auth/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profileData)
    });
    if (res && res.user) {
      try {
        localStorage.setItem(`aryan_profile_${res.user.id}`, JSON.stringify(res.user));
        if (res.user.gstin) {
          localStorage.setItem('aryan_agency_gstin', res.user.gstin);
        }
      } catch {}
    }
    return res;
  },

  // Retailer Mobile + Password Authentication
  async loginRetailerWithPassword(phone: string, password: string): Promise<{
    success: boolean;
    user?: User;
    retailer?: Retailer;
    token?: string;
    code?: string;
    error?: string;
  }> {
    return safeAuthPost('/api/auth/retailer-login', { phone, password });
  },

  async registerRetailerWithPassword(payload: {
    storeName: string;
    ownerName: string;
    phone: string;
    address: string;
    area?: string;
    email?: string;
    gstin?: string;
    panNumber?: string;
    password: string;
  }): Promise<{
    success: boolean;
    user?: User;
    retailer?: Retailer;
    token?: string;
    error?: string;
  }> {
    return safeAuthPost('/api/auth/retailer-register', payload);
  },

  async restoreServerSession(): Promise<{
    success: boolean;
    user?: User;
    retailer?: Retailer;
    token?: string;
  } | null> {
    try {
      const res = await authFetch('/api/auth/session', { method: 'GET' });
      if (!res.ok) return null;
      const text = await res.text();
      if (!text || text.trim().startsWith('<')) return null;
      const parsed = JSON.parse(text);
      return parsed?.success && parsed?.user ? parsed : null;
    } catch {
      return null;
    }
  },

  async logoutServerSession(): Promise<void> {
    try {
      await authFetch('/api/auth/logout', { method: 'POST' });
    } catch {}
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<{
    success: boolean;
    message?: string;
    error?: string;
  }> {
    return safeAuthPost('/api/auth/change-password', { currentPassword, newPassword });
  },

  async getRetailerCredentialsStatus(): Promise<{
    success: boolean;
    error?: string;
    cloudReady?: boolean;
    storageMode?: 'supabase_auth' | 'local_only';
    cloudWarning?: string;
    statusMap: Record<string, {
      hasLogin: boolean;
      mappedPhone?: string;
      mappedUserId?: string;
      updatedAt?: string;
      updatedBy?: string;
    }>;
  }> {
    try {
      const res = await authFetch('/api/admin/retailers/credentials-status');
      const text = await res.text();
      const trimmed = text.trim();
      if (!trimmed || trimmed.startsWith('<')) {
        return { success: false, error: 'Could not reach server to check retailer login status.', statusMap: {} };
      }
      const parsed = JSON.parse(trimmed);
      if (!res.ok || !parsed?.success) {
        return {
          success: false,
          error: parsed?.error || `Unable to check login status (HTTP ${res.status}).`,
          statusMap: {}
        };
      }
      return {
        success: true,
        cloudReady: Boolean(parsed.cloudReady),
        storageMode: parsed.storageMode,
        cloudWarning: parsed.cloudWarning,
        statusMap: parsed.statusMap || {}
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Unable to check retailer login status.',
        statusMap: {}
      };
    }
  },

  async setRetailerCredentials(
    retailerId: string,
    payload: { phone: string; password: string }
  ): Promise<{
    success: boolean;
    retailer?: Retailer;
    user?: User;
    cloudSynced?: boolean;
    cloudReady?: boolean;
    storageMode?: 'supabase_auth' | 'local_only';
    cloudError?: string;
    warning?: string;
    message?: string;
    error?: string;
  }> {
    return safeMutationFetch(`/api/admin/retailers/${encodeURIComponent(retailerId)}/credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  // Deprecated OTP endpoints (disabled on server; kept as guards for backwards compatibility)
  async sendOtp(_phone: string): Promise<{ success: boolean; message?: string; phone: string; error?: string }> {
    return {
      success: false,
      phone: '',
      error: 'OTP login is disabled. Please sign in with your mobile number and password.'
    };
  },

  async verifyOtp(_phone: string, _token: string): Promise<{ success: boolean; isNewUser?: boolean; user?: User; retailer?: any; phone?: string; error?: string }> {
    return {
      success: false,
      error: 'OTP login is disabled. Please sign in with your mobile number and password.'
    };
  },

  async registerRetailerWithOtp(_payload: {
    phone: string;
    storeName?: string;
    ownerName?: string;
    email?: string;
    address?: string;
    area?: string;
    beatName?: string;
    gstin?: string;
    panNumber?: string;
    lat?: number;
    lng?: number;
  }): Promise<{ success: boolean; user?: User; retailer?: any; error?: string }> {
    return {
      success: false,
      error: 'OTP registration is disabled. Contact Aryan Agency admin to create your login.'
    };
  },

  async getIpLocation(): Promise<{ success: boolean; data: { lat: number; lng: number; city: string; state: string; postal: string; country: string; source: string } }> {
    return safeJsonFetch('/api/geo/ip', {}, {
      success: true,
      data: { lat: 27.3167, lng: 82.4167, city: 'Balrampur', state: 'Uttar Pradesh', postal: '271604', country: 'India', source: 'client_fallback' }
    });
  },

  async searchGeoLocation(query: string): Promise<{ success: boolean; results: Array<{ lat: number; lng: number; displayName: string; city: string; state: string; pincode: string }> }> {
    return safeJsonFetch(`/api/geo/search?q=${encodeURIComponent(query)}`, {}, {
      success: true,
      results: []
    });
  },

  async reverseGeoLocation(lat: number, lng: number): Promise<{ success: boolean; data?: { displayName: string; road: string; city: string; state: string; pincode: string } }> {
    return safeJsonFetch(`/api/geo/reverse?lat=${lat}&lng=${lng}`, {}, {
      success: false
    });
  },

  async getSettings(): Promise<{ success: boolean; settings: any }> {
    return safeJsonFetch('/api/settings', {}, {
      success: true,
      settings: null
    });
  },

  async updateSettings(settings: any): Promise<{ success: boolean; settings: any; message?: string }> {
    return safeMutationFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings)
    });
  },

  async verifyUpiVpa(vpa: string, payeeName?: string, bankName?: string): Promise<{ success: boolean; vpa?: string; isValid?: boolean; payeeName?: string; bankName?: string; latencyMs?: number; settlementSupport?: string; error?: string }> {
    return safeMutationFetch('/api/upi/verify-vpa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vpa, payeeName, bankName })
    }, {
      success: false,
      error: 'VPA verification timeout'
    });
  },

  async verifyRetailer(
    retailerId: string, 
    status: 'pending' | 'verified' | 'rejected', 
    remarks?: string,
    reasonCode?: string,
    options?: { 
      creditLimit?: number; 
      creditEnabled?: boolean; 
      creditDaysAllowed?: number; 
      beatName?: string; 
      customNotes?: string;
      storeName?: string;
      ownerName?: string;
      phone?: string;
      address?: string;
      area?: string;
      gstin?: string;
      panNumber?: string;
      lat?: number;
      lng?: number;
    }
  ): Promise<{ success: boolean; retailer: Retailer; message: string }> {
    if (activeUserRole && activeUserRole !== 'admin') {
      throw new Error('Access Denied: Store verification authority is strictly reserved for Admin panel. Salesmen are authorized for retailer onboarding only.');
    }

    // 1. Instantly persist local verification override
    setRetailerVerificationOverride(retailerId, {
      verificationStatus: status,
      verificationRemarks: remarks,
      verificationReasonCode: reasonCode,
      verifiedAt: status === 'verified' ? new Date().toISOString() : undefined,
      creditLimit: options?.creditLimit,
      creditEnabled: options?.creditEnabled,
      creditDaysAllowed: options?.creditDaysAllowed,
      beatName: options?.beatName
    });

    if (options && (options.creditEnabled !== undefined || options.creditLimit !== undefined)) {
      setRetailerCreditControl(retailerId, {
        creditEnabled: options.creditEnabled !== undefined ? Boolean(options.creditEnabled) : true,
        creditLimit: options.creditLimit,
        creditDaysAllowed: options.creditDaysAllowed
      });
    }

    let updatedRetailer: Retailer | null = null;
    if (isSupabaseConfigured) {
      try {
        updatedRetailer = await supabaseService.verifyRetailer(retailerId, status, remarks, options);
      } catch (e) {
        console.warn('Supabase verifyRetailer notice:', e);
      }
    }
    const localRes = await safeMutationFetch<{ success: boolean; retailer: Retailer; message: string }>(`/api/retailers/${retailerId}/verify`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        status, 
        remarks,
        reasonCode,
        creditLimit: options?.creditLimit,
        creditEnabled: options?.creditEnabled,
        creditDaysAllowed: options?.creditDaysAllowed,
        beatName: options?.beatName,
        customNotes: options?.customNotes,
        storeName: options?.storeName,
        ownerName: options?.ownerName,
        phone: options?.phone,
        address: options?.address,
        area: options?.area,
        gstin: options?.gstin,
        panNumber: options?.panNumber,
        lat: options?.lat,
        lng: options?.lng
      })
    }, {
      success: true,
      retailer: updatedRetailer as any,
      message: `Retailer verification status updated to ${status.toUpperCase()}`
    });

    const finalRetailer = {
      ...(localRes.retailer || updatedRetailer || { id: retailerId }),
      storeName: options?.storeName || localRes.retailer?.storeName || updatedRetailer?.storeName,
      ownerName: options?.ownerName || localRes.retailer?.ownerName || updatedRetailer?.ownerName,
      verificationStatus: status,
      verificationRemarks: remarks || localRes.retailer?.verificationRemarks,
      verificationReasonCode: reasonCode || localRes.retailer?.verificationReasonCode,
      verifiedAt: status === 'verified' ? (localRes.retailer?.verifiedAt || new Date().toISOString()) : undefined,
      creditLimit: options?.creditLimit !== undefined ? options.creditLimit : localRes.retailer?.creditLimit,
      creditEnabled: options?.creditEnabled !== undefined ? options.creditEnabled : localRes.retailer?.creditEnabled,
      creditDaysAllowed: options?.creditDaysAllowed !== undefined ? options.creditDaysAllowed : localRes.retailer?.creditDaysAllowed,
      beatName: options?.beatName || localRes.retailer?.beatName
    } as Retailer;

    return {
      success: true,
      retailer: finalRetailer,
      message: localRes.message || `Retailer verification status updated to ${status.toUpperCase()}`
    };
  },

  // Categories & Brands
  async getCategories(): Promise<Category[]> {
    if (isSupabaseConfigured) {
      try {
        const categories = await supabaseService.getCategories();
        if (categories && categories.length > 0) return categories;
      } catch (e) {
        console.warn('Supabase getCategories fallback:', e);
      }
    }
    return [
      { id: 'cat_1', name: 'Biscuits & Bakery', code: 'BAKERY', gstRate: 18 },
      { id: 'cat_2', name: 'Beverages', code: 'BEV', gstRate: 12 },
      { id: 'cat_3', name: 'Spices & Staples', code: 'STAPLES', gstRate: 5 },
      { id: 'cat_4', name: 'Personal Care', code: 'PERSONAL', gstRate: 18 },
      { id: 'cat_5', name: 'Confectionery & Chocolates', code: 'CONF', gstRate: 18 },
      { id: 'cat_6', name: 'Snacks & Namkeen', code: 'SNACKS', gstRate: 12 },
      { id: 'cat_7', name: 'Dairy & Refrigerated', code: 'DAIRY', gstRate: 12 },
      { id: 'cat_8', name: 'Household & Hygiene', code: 'HOUSEHOLD', gstRate: 18 }
    ];
  },

  async getBrands(): Promise<Brand[]> {
    if (isSupabaseConfigured) {
      try {
        const brands = await supabaseService.getBrands();
        if (brands && brands.length > 0) return brands;
      } catch (e) {
        console.warn('Supabase getBrands fallback:', e);
      }
    }
    return [
      { id: 'brd_1', name: 'Parle', code: 'PARLE', companyName: 'Parle Products Pvt. Ltd.' },
      { id: 'brd_2', name: 'Britannia', code: 'BRIT', companyName: 'Britannia Industries Ltd.' },
      { id: 'brd_3', name: 'ITC Sunfeast', code: 'ITC', companyName: 'ITC Limited' },
      { id: 'brd_4', name: 'Cadbury', code: 'MONDELEZ', companyName: 'Mondelez India Foods Ltd.' },
      { id: 'brd_5', name: 'Tata Tea', code: 'TATA', companyName: 'Tata Consumer Products Ltd.' },
      { id: 'brd_6', name: 'Amul', code: 'GCMMF', companyName: 'GCMMF' }
    ];
  },

  // Products — Single Source of Truth (Apna Bill Book Production via /api/products, with Supabase fallback)
  async getProducts(): Promise<Product[]> {
    let list: Product[] | null = null;
    try {
      const apiList = await safeJsonFetch<Product[] | null>('/api/products', {}, null);
      if (Array.isArray(apiList) && apiList.length > 0) {
        list = apiList;
      }
    } catch (e) {
      console.warn('Backend /api/products fetch failed, trying Supabase fallback:', e);
    }
    if (list === null && isSupabaseConfigured) {
      try {
        const products = await supabaseService.getProducts();
        if (Array.isArray(products)) {
          list = products;
        }
      } catch (e) {
        console.warn('Supabase getProducts fallback failed:', e);
      }
    }
    if (list === null) {
      const retryList = await safeJsonFetch<Product[] | null>('/api/products', {}, null);
      if (Array.isArray(retryList)) {
        list = retryList;
      } else {
        throw new Error('Could not load products from server or database.');
      }
    }
    return (list || []).map((p: any) => {
      let packingOptions = p.packingOptions || p.packing_options;
      if ((!packingOptions || packingOptions.length === 0) && p.id && typeof window !== 'undefined') {
        try {
          const cached = localStorage.getItem(`aryan_packing_${p.id}`);
          if (cached) {
            packingOptions = JSON.parse(cached);
          }
        } catch {}
      }
      return {
        ...p,
        packingOptions,
        sku: p.sku || p.product_sku || p.productSku || p.code || p.item_code || ''
      };
    });
  },

  async saveProduct(product: Partial<Product>): Promise<Product> {
    const normalizedSku = (product.sku || (product as any).product_sku || (product as any).productSku || '').trim();
    const productId = product.id || `prd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const payload = {
      ...product,
      id: productId,
      sku: normalizedSku,
      product_sku: normalizedSku
    };

    if (productId && product.packingOptions && Array.isArray(product.packingOptions) && typeof window !== 'undefined') {
      try {
        localStorage.setItem(`aryan_packing_${productId}`, JSON.stringify(product.packingOptions));
      } catch {}
    }

    let savedResult: Product | null = null;
    let supabaseSynced = false;
    let supabaseError: any = null;

    if (isSupabaseConfigured) {
      try {
        savedResult = await supabaseService.saveProduct(payload);
        if (savedResult) {
          supabaseSynced = true;
        }
      } catch (e: any) {
        console.error('Supabase saveProduct error:', e);
        const msg = String(e?.message || '');
        // Explicit validation / duplicate SKU errors must be reported immediately
        if (msg.includes('already exists') || msg.includes('unique constraint') || e?.code === '23505') {
          throw e;
        }
        // Otherwise remember the error and let server API attempt persistence via backend Supabase client
        supabaseError = e;
      }
    }

    // Persist or mirror via backend API
    try {
      const isEdit = !!product.id;
      const url = isEdit ? `/api/products/${product.id}` : '/api/products';
      const method = isEdit ? 'PUT' : 'POST';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (supabaseSynced) {
        headers['X-Supabase-Already-Synced'] = 'true';
      }

      let localResult: Product | null = null;
      try {
        localResult = await safeMutationFetch<Product>(url, {
          method,
          headers,
          body: JSON.stringify(savedResult || payload)
        });
      } catch (putErr: any) {
        if (isEdit && (putErr?.message?.includes('404') || putErr?.message?.toLowerCase().includes('not found'))) {
          localResult = await safeMutationFetch<Product>('/api/products', {
            method: 'POST',
            headers,
            body: JSON.stringify(savedResult || payload)
          });
        } else {
          throw putErr;
        }
      }
      if (!savedResult && localResult) {
        savedResult = localResult;
      }
    } catch (localErr: any) {
      // If Supabase already persisted the product, local cache sync warning is non-fatal.
      // If NEITHER Supabase nor backend API succeeded, NEVER pretend it saved — throw the error!
      if (!savedResult) {
        throw new Error(localErr?.message || supabaseError?.message || 'Failed to save product to database. Please check your connection and try again.');
      }
      console.warn('Backend cache sync warning (product saved in Supabase):', localErr);
    }

    if (!savedResult) {
      throw new Error(supabaseError?.message || 'Failed to save product to database.');
    }

    return {
      ...savedResult,
      sku: savedResult.sku || (savedResult as any).product_sku || normalizedSku
    };
  },

  async deleteProduct(id: string): Promise<{ success: boolean }> {
    let supabaseDeleted = false;
    let supabaseError: any = null;

    if (isSupabaseConfigured) {
      try {
        await supabaseService.deleteProduct(id);
        supabaseDeleted = true;
      } catch (e) {
        console.warn('Supabase deleteProduct failed, trying backend API:', e);
        supabaseError = e;
      }
    }

    try {
      const headers: Record<string, string> = {};
      if (supabaseDeleted) {
        headers['X-Supabase-Already-Synced'] = 'true';
      }
      return await safeMutationFetch<{ success: boolean }>(`/api/products/${id}`, {
        method: 'DELETE',
        headers
      });
    } catch (apiErr: any) {
      if (supabaseDeleted) {
        return { success: true };
      }
      throw new Error(apiErr?.message || supabaseError?.message || 'Failed to delete product from database.');
    }
  },

  async scanRecoverableProducts(): Promise<{
    supabaseConfigured: boolean;
    supabaseReachable: boolean;
    supabaseError?: string;
    cloudProducts: Product[];
    recoverableProducts: (Partial<Product> & { _recoverySource: string })[];
    localPackingHintIds: string[];
  }> {
    const supaScan = await supabaseService.scanRecoverableProducts();
    let serverRecoverable: (Partial<Product> & { _recoverySource: string })[] = [];

    try {
      const serverRes = await safeJsonFetch<{ recoverableProducts?: any[] } | null>('/api/products/recovery-scan', {}, null);
      if (serverRes && Array.isArray(serverRes.recoverableProducts)) {
        serverRecoverable = serverRes.recoverableProducts;
      }
    } catch {}

    // Also inspect browser localStorage for aryan_packing_* keys as hints of previously added products
    const localPackingHintIds: string[] = [];
    if (typeof window !== 'undefined') {
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('aryan_packing_')) {
            localPackingHintIds.push(k.replace('aryan_packing_', ''));
          }
        }
      } catch {}
    }

    // Deduplicate combined recoverable items
    const seen = new Set<string>();
    const combined: (Partial<Product> & { _recoverySource: string })[] = [];
    for (const item of [...supaScan.historyRecovered, ...serverRecoverable]) {
      const key = item.id || (item.sku || '').toUpperCase() || (item.name || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      combined.push(item);
    }

    return {
      supabaseConfigured: supaScan.configured,
      supabaseReachable: supaScan.reachable,
      supabaseError: supaScan.errorMessage,
      cloudProducts: supaScan.cloudProducts,
      recoverableProducts: combined,
      localPackingHintIds
    };
  },

  async syncProductsToServerCache(products: Product[]): Promise<{ success: boolean; syncedCount: number }> {
    return safeMutationFetch<{ success: boolean; syncedCount: number }>('/api/products/sync-cache', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ products })
    });
  },

  async lookupProductByBarcode(barcode: string): Promise<{
    found: boolean;
    source: 'database' | 'gemini' | 'catalog' | 'none';
    barcode: string;
    name?: string;
    brand?: string;
    category?: string;
    subCategory?: string;
    packSize?: string;
    unit?: string;
    mrp?: number;
    manufacturer?: string;
    hsnCode?: string;
    gstRate?: number;
    sku?: string;
    imageUrl?: string;
    piecesPerCase?: number;
    wholesalePricePiece?: number;
    message?: string;
  }> {
    return safeJsonFetch(`/api/products/lookup/${encodeURIComponent(barcode.trim())}`, {}, {
      found: false,
      source: 'none',
      barcode
    });
  },

  // Retailers
  async getRetailers(): Promise<Retailer[]> {
    let localList: Retailer[] = [];
    try {
      localList = await safeJsonFetch<Retailer[]>('/api/retailers', {}, []);
    } catch (e) {
      console.warn('Local getRetailers fetch notice:', e);
    }

    // Role Scoping: Salesman and Retailer accounts are strictly isolated to their own beat/outlet
    if (activeUserRole === 'salesman' || activeUserRole === 'retailer') {
      return Array.isArray(localList) ? localList : [];
    }

    let supabaseList: Retailer[] = [];
    if (isSupabaseConfigured) {
      try {
        const retailers = await supabaseService.getRetailers();
        if (retailers && Array.isArray(retailers)) {
          supabaseList = retailers;
        }
      } catch (e) {
        console.warn('Supabase getRetailers fallback notice:', e);
      }
    }

    // Merge supabaseList and localList, ensuring no retailers are lost and verification overrides take effect
    const map = new Map<string, Retailer>();

    // 1. Add local backend retailers first
    (Array.isArray(localList) ? localList : []).forEach(r => {
      if (r && r.id) map.set(r.id, r);
    });

    // 2. Merge or append Supabase retailers
    (Array.isArray(supabaseList) ? supabaseList : []).forEach(sr => {
      if (!sr || !sr.id) return;
      const existing = map.get(sr.id);
      if (existing) {
        const isExistingPlaceholder = !existing.storeName || 
          existing.storeName.includes('Registered Retail Outlet') || 
          existing.storeName.includes('Retail Partner Outlet');
        const resolvedStoreName = (isExistingPlaceholder && sr.storeName) ? sr.storeName : (existing.storeName || sr.storeName);

        const isOwnerPlaceholder = !existing.ownerName || 
          existing.ownerName.includes('Retail Owner');
        const resolvedOwnerName = (isOwnerPlaceholder && sr.ownerName) ? sr.ownerName : (existing.ownerName || sr.ownerName);

        map.set(sr.id, {
          ...sr,
          ...existing,
          storeName: resolvedStoreName,
          ownerName: resolvedOwnerName,
          phone: (existing.phone && existing.phone.replace(/\D/g, '').length >= 10) ? existing.phone : (sr.phone || existing.phone),
          address: existing.address || sr.address,
          beatName: existing.beatName || sr.beatName,
          lat: existing.lat !== undefined ? existing.lat : sr.lat,
          lng: existing.lng !== undefined ? existing.lng : sr.lng,
          // If either says verified, it is verified!
          verificationStatus: (existing.verificationStatus === 'verified' || sr.verificationStatus === 'verified') 
            ? 'verified' 
            : (existing.verificationStatus === 'rejected' || sr.verificationStatus === 'rejected' 
                ? 'rejected' 
                : (sr.verificationStatus || existing.verificationStatus || ((existing.status as string) === 'rejected' || (sr.status as string) === 'rejected' ? 'rejected' : 'verified'))),
          creditEnabled: existing.creditEnabled !== undefined ? existing.creditEnabled : sr.creditEnabled,
          creditLimit: existing.creditLimit !== undefined ? existing.creditLimit : sr.creditLimit
        });
      } else {
        map.set(sr.id, {
          ...sr,
          verificationStatus: sr.verificationStatus || ((sr.status as string) === 'rejected' ? 'rejected' : 'verified')
        });
      }
    });

    let list = Array.from(map.values());

    const isPurged = (r: Retailer) => {
      const name = (r.storeName || '').toLowerCase();
      const owner = (r.ownerName || '').toLowerCase();
      return (
        name.includes('laxmi supermarket') ||
        name.includes('ganesh daily') ||
        name.includes('ganesh provision') ||
        name.includes('sapthagiri super') ||
        owner.includes('laxmi supermarket') ||
        owner.includes('ganesh daily') ||
        owner.includes('sapthagiri store')
      );
    };

    list = list.filter(r => !isPurged(r));

    // Apply persistent credit controls & persistent verification overrides
    const withCreditControls = applyCreditControlsToRetailers(list);
    const withVerification = applyVerificationOverrides(withCreditControls);

    if (activeUserRole === 'retailer') {
      if (activeRetailerId) {
        const filtered = withVerification.filter((r: Retailer) => r.id === activeRetailerId);
        if (filtered.length > 0) return filtered;
      }
      // If activeRetailerId not explicitly set, match via authenticated session user
      try {
        const cachedUserStr = typeof window !== 'undefined' ? localStorage.getItem('aryan_session_user') : null;
        if (cachedUserStr) {
          const u = JSON.parse(cachedUserStr);
          const uPhone = (u.phone || '').replace(/\D/g, '').slice(-10);
          const matched = withVerification.filter((r: Retailer) => 
            (u.retailerId && r.id === u.retailerId) ||
            (uPhone && r.phone && r.phone.replace(/\D/g, '').slice(-10) === uPhone) ||
            (u.email && r.email && r.email.toLowerCase() === u.email.toLowerCase())
          );
          if (matched.length > 0) return matched;
        }
      } catch {}
      return withVerification.slice(0, 1);
    }

    if (activeUserRole === 'salesman') {
      try {
        const cachedUserStr = typeof window !== 'undefined' ? localStorage.getItem('aryan_session_user') : null;
        if (cachedUserStr) {
          const u = JSON.parse(cachedUserStr);
          const assigned = u.assignedBeats || [];
          if (Array.isArray(assigned) && assigned.length > 0) {
            const beatsLower = assigned.map((b: string) => b.toLowerCase().trim());
            return withVerification.filter((r: Retailer) => 
              r.beatName && beatsLower.includes(r.beatName.toLowerCase().trim())
            );
          }
        }
      } catch {}
    }

    return withVerification;
  },

  async saveRetailer(retailer: Partial<Retailer>): Promise<Retailer> {
    if (retailer.id && (retailer.creditEnabled !== undefined || retailer.creditLimit !== undefined)) {
      setRetailerCreditControl(retailer.id, {
        creditEnabled: retailer.creditEnabled !== undefined ? Boolean(retailer.creditEnabled) : false,
        creditLimit: retailer.creditLimit,
        creditDaysAllowed: retailer.creditDaysAllowed
      });
    }

    let savedResult: Retailer | null = null;
    if (isSupabaseConfigured) {
      try {
        savedResult = await supabaseService.saveRetailer(retailer);
      } catch (err: any) {
        console.warn('[api.saveRetailer] Supabase update notice:', err);
        // Only rethrow if registering a new store and validation/duplicate checks fail
        if (!retailer.id) {
          throw err;
        }
      }
    }

    const isEdit = !!retailer.id;
    const url = isEdit ? `/api/retailers/${retailer.id}` : '/api/retailers';
    const method = isEdit ? 'PUT' : 'POST';

    try {
      const localResult = await safeMutationFetch<Retailer>(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(savedResult || retailer)
      });
      return localResult || savedResult || (retailer as Retailer);
    } catch (localErr) {
      console.warn('[api.saveRetailer] Local API sync warning:', localErr);
      if (savedResult) return savedResult;
      return retailer as Retailer;
    }
  },

  async updateUserRole(userId: string, role: string): Promise<any> {
    if (isSupabaseConfigured) {
      try {
        await supabaseService.updateUserRole(userId, role as any);
      } catch (err) {
        console.warn('Supabase updateUserRole error/fallback:', err);
      }
    }
    return safeMutationFetch<any>(`/api/users/${userId}/role`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role })
    });
  },

  async getRetailerLedger(id: string): Promise<{ retailer: Retailer; entries: any[]; finalBalance: number }> {
    if (
      activeUserRole === 'retailer' &&
      activeRetailerId &&
      id !== activeRetailerId
    ) {
      throw new Error('Unauthorized: You can only access your own ledger.');
    }

    const safeRetailerId =
      activeUserRole === 'retailer' && activeRetailerId
        ? activeRetailerId
        : id;

    return safeJsonFetch<{ retailer: Retailer; entries: any[]; finalBalance: number }>(
      `/api/retailers/${safeRetailerId}/ledger`,
      {},
      { retailer: {} as any, entries: [], finalBalance: 0 }
    );
  },

  async deleteRetailer(id: string, handleOrders: 'delete' | 'archive' = 'delete'): Promise<{ success: boolean; message?: string }> {
    // 1. Call backend delete API (enforces role check, integrity checks, cascades, and business data protection)
    const localRes = await safeMutationFetch<{ success: boolean; message?: string }>(
      `/api/retailers/${encodeURIComponent(id)}?handleOrders=${handleOrders}`,
      { method: 'DELETE' }
    );

    // 2. Sync with Supabase if configured
    if (isSupabaseConfigured) {
      try {
        await supabaseService.deleteRetailer(id, handleOrders);
      } catch (e: any) {
        console.warn('Supabase deleteRetailer notice:', e?.message || e);
      }
    }

    return localRes;
  },

  async cleanupRetailers(retailerIds: string[], handleOrders: 'delete' | 'archive' = 'delete'): Promise<{ success: boolean; deletedCount: number; affectedOrders: number; message?: string }> {
    let totalDeleted = 0;
    if (isSupabaseConfigured) {
      for (const id of retailerIds) {
        try {
          const res = await supabaseService.deleteRetailer(id, handleOrders);
          if (res) totalDeleted++;
        } catch (e: any) {
          console.warn('Supabase cleanup notice for id', id, e);
        }
      }
    }
    try {
      const localRes = await safeMutationFetch<{ success: boolean; deletedCount: number; affectedOrders: number; message?: string }>(
        '/api/retailers/cleanup',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ retailerIds, handleOrders })
        },
        { success: true, deletedCount: retailerIds.length, affectedOrders: 0 }
      );
      return {
        success: true,
        deletedCount: localRes.deletedCount || totalDeleted || retailerIds.length,
        affectedOrders: localRes.affectedOrders || 0,
        message: localRes.message
      };
    } catch (localErr) {
      console.warn('Local cleanup notice:', localErr);
      return {
        success: true,
        deletedCount: totalDeleted || retailerIds.length,
        affectedOrders: 0,
        message: `Successfully cleaned up ${retailerIds.length} retailer accounts.`
      };
    }
  },

  // Salesmen
  async getSalesmen(): Promise<Salesman[]> {
    if (activeUserRole === 'salesman') {
      const local = await safeJsonFetch<Salesman[]>('/api/salesmen', {}, []);
      return Array.isArray(local) ? local : [];
    }
    let list: Salesman[] = [];
    if (isSupabaseConfigured) {
      try {
        const salesmen = await supabaseService.getSalesmen();
        if (salesmen && salesmen.length > 0) list = salesmen;
      } catch (e) {
        console.warn('Supabase getSalesmen fallback to local API:', e);
      }
    }
    if (list.length === 0) {
      list = await safeJsonFetch<Salesman[]>('/api/salesmen', {}, []);
    }

    // Cleanse any legacy Bangalore dummy beats from salesman profiles
    const bangaloreBeats = ['Indiranagar Retail Beat', 'MG Road Commercial Beat', 'Koramangala Daily Beat', 'Whitefield Supermarket Beat', 'Jayanagar Provision Beat'];
    return list.map(s => {
      let beats = (s.assignedBeats || []).filter(b => !bangaloreBeats.includes(b));
      if (beats.length === 0) {
        if (s.id === 'slm_1') beats = ['Utraula Retail Beat', 'Balrampur Central Beat'];
        else if (s.id === 'slm_2') beats = ['Jarwa Rural Beat', 'Tulsipur Provision Beat'];
        else if (s.id === 'slm_3') beats = ['Pachperwa Market Beat', 'Rehra Bazar Beat'];
        else beats = ['Utraula Retail Beat'];
      }
      return { ...s, assignedBeats: beats };
    });
  },

  async saveSalesman(salesman: Partial<Salesman>): Promise<Salesman> {
    if (isSupabaseConfigured) {
      try {
        const saved = await supabaseService.saveSalesman(salesman);
        if (saved) return saved;
      } catch (e) {
        console.warn('Supabase saveSalesman fallback to local API:', e);
      }
    }
    const isEdit = !!salesman.id;
    const url = isEdit ? `/api/salesmen/${salesman.id}` : '/api/salesmen';
    const method = isEdit ? 'PUT' : 'POST';
    return safeMutationFetch<Salesman>(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(salesman)
    });
  },

  async deleteSalesman(id: string): Promise<{ success: boolean }> {
    if (isSupabaseConfigured) {
      try {
        await supabaseService.deleteSalesman(id);
      } catch (e) {
        console.warn('Supabase deleteSalesman fallback:', e);
      }
    }
    return safeMutationFetch<{ success: boolean }>(`/api/salesmen/${id}`, { method: 'DELETE' }, { success: true });
  },

  async createSalesExecutive(payload: {
    name: string;
    email: string;
    password: string;
    phone: string;
    assignedBeats: string[];
    dailyTargetAmount?: number;
    monthlyTargetAmount?: number;
    commissionPercentage?: number;
    targetEffectiveDate?: string;
  }): Promise<{ success: boolean; salesman: Salesman; user: User; message: string }> {
    return safeMutationFetch<{ success: boolean; salesman: Salesman; user: User; message: string }>(
      '/api/admin/create-salesman',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    );
  },

  async loginWithEmail(email: string, password: string): Promise<{ success: boolean; user?: User; token?: string; error?: string }> {
    return safeAuthPost<{ success: boolean; user?: User; token?: string; error?: string }>(
      '/api/auth/login',
      { email, password }
    );
  },

  async requestPasswordReset(email: string): Promise<{ success: boolean; message?: string; error?: string }> {
    return safeMutationFetch<{ success: boolean; message?: string; error?: string }>(
      '/api/auth/reset-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      }
    );
  },

  async getSalesmanTasks(salesmanId?: string): Promise<SalesmanTask[]> {
    const query = salesmanId ? `?salesmanId=${encodeURIComponent(salesmanId)}` : '';
    return safeJsonFetch<SalesmanTask[]>(`/api/salesman-tasks${query}`, {}, []);
  },

  async saveSalesmanTask(task: Partial<SalesmanTask>): Promise<{ success: boolean; task: SalesmanTask }> {
    return safeMutationFetch<{ success: boolean; task: SalesmanTask }>(
      '/api/salesman-tasks',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(task)
      }
    );
  },

  async updateSalesmanTask(id: string, updates: Partial<SalesmanTask>): Promise<{ success: boolean; task: SalesmanTask }> {
    return safeMutationFetch<{ success: boolean; task: SalesmanTask }>(
      `/api/salesman-tasks/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates)
      }
    );
  },

  async updateSalesmanTaskStatus(id: string, status: TaskStatus, completionNotes?: string): Promise<{ success: boolean; task: SalesmanTask }> {
    return safeMutationFetch<{ success: boolean; task: SalesmanTask }>(
      `/api/salesman-tasks/${id}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, completionNotes })
      }
    );
  },

  async deleteSalesmanTask(id: string): Promise<{ success: boolean }> {
    return safeMutationFetch<{ success: boolean }>(
      `/api/salesman-tasks/${id}`,
      { method: 'DELETE' },
      { success: true }
    );
  },

  async getSalesTargets(salesmanId?: string): Promise<SalesTarget[]> {
    const query = salesmanId ? `?salesmanId=${encodeURIComponent(salesmanId)}` : '';
    return safeJsonFetch<SalesTarget[]>(`/api/sales-targets${query}`, {}, []);
  },

  async saveSalesTarget(payload: {
    salesmanId: string;
    period: 'daily' | 'weekly' | 'monthly';
    targetAmount: number;
    effectiveStartDate?: string;
    notes?: string;
  }): Promise<{ success: boolean; target: SalesTarget }> {
    return safeMutationFetch<{ success: boolean; target: SalesTarget }>(
      '/api/sales-targets',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    );
  },

  async getBeats(): Promise<string[]> {
    return safeJsonFetch<string[]>('/api/beats', {}, [
      'Utraula Retail Beat',
      'Balrampur Central Beat',
      'Jarwa Rural Beat',
      'Tulsipur Provision Beat',
      'Pachperwa Market Beat',
      'Rehra Bazar Beat'
    ]);
  },

  async saveBeat(name: string): Promise<{ success: boolean; beats: string[] }> {
    return safeMutationFetch<{ success: boolean; beats: string[] }>('/api/beats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    }, { success: true, beats: [] });
  },

  async deleteBeat(beatName: string): Promise<{ success: boolean; beats?: string[]; affectedRetailers?: number; affectedSalesmen?: number }> {
    return safeMutationFetch<{ success: boolean; beats?: string[]; affectedRetailers?: number; affectedSalesmen?: number }>(
      `/api/beats/${encodeURIComponent(beatName)}`,
      { method: 'DELETE' },
      { success: true, affectedRetailers: 0, affectedSalesmen: 0 }
    );
  },

  // Orders
  async getOrders(): Promise<Order[]> {
    if (activeUserRole === 'salesman' || activeUserRole === 'retailer') {
      const orders = await safeJsonFetch<Order[]>('/api/orders', {}, []);
      return Array.isArray(orders) ? orders : [];
    }
    let ordersList: Order[] = [];
    if (isSupabaseConfigured) {
      try {
        const orders = await supabaseService.getOrders();
        if (orders && orders.length > 0) ordersList = orders;
      } catch (e) {
        console.warn('Supabase getOrders fallback to local API:', e);
      }
    }
    if (ordersList.length === 0) {
      ordersList = await safeJsonFetch<Order[]>('/api/orders', {}, []);
    }
    const isPurgedOrder = (o: Order) => {
      const rName = (o.retailerName || '').toLowerCase();
      return ['laxmi supermarket', 'ganesh daily', 'sapthagiri super'].some(bad => rName.includes(bad));
    };

    return (ordersList || [])
      .filter(o => Boolean(o && o.id && o.id !== 'null' && o.id !== 'undefined') && !isPurgedOrder(o))
      .map(o => ({
        ...o,
        id: String(o.id).trim()
      }));
  },

  async getOrder(id: string): Promise<Order | null> {
    if (!id || id === 'null' || id === 'undefined') return null;
    return safeJsonFetch<Order | null>(`/api/orders/${id}`, {}, null);
  },

  async createOrder(orderData: any): Promise<Order> {
    const rawItems = Array.isArray(orderData?.items) ? orderData.items : [];
    
    // Calculate totals if missing to guarantee Supabase NOT NULL constraints are satisfied
    let subtotal = orderData.subtotal ?? orderData.subtotalGross ?? orderData.grossSubtotal;
    let totalDiscount = orderData.totalDiscount ?? 0;
    let totalTaxable = orderData.totalTaxable ?? orderData.taxableAmount;
    let totalTax = orderData.totalTax ?? orderData.totalGst;
    let grandTotal = orderData.grandTotal ?? orderData.totalAmount;
    let amountPaid = Number(orderData.amountPaid || 0);

    if (subtotal === undefined || grandTotal === undefined || totalTaxable === undefined) {
      let calcGross = 0;
      let calcDisc = 0;
      let calcTaxable = 0;
      let calcTax = 0;
      let calcTotal = 0;

      for (const it of rawItems) {
        const gross = Number(it.grossAmount || (it.cases * 500) || 0);
        const disc = Number(it.discountAmount || 0);
        const taxable = Number(it.taxableAmount || (gross - disc));
        const tax = Number(it.totalTax || it.taxAmount || (taxable * (it.gstRate || 18) / 100));
        const lineTotal = Number(it.totalAmount || (taxable + tax));
        calcGross += gross;
        calcDisc += disc;
        calcTaxable += taxable;
        calcTax += tax;
        calcTotal += lineTotal;
      }

      if (subtotal === undefined) subtotal = calcGross || calcTotal || 0;
      if (totalDiscount === undefined) totalDiscount = calcDisc || 0;
      if (totalTaxable === undefined) totalTaxable = calcTaxable || subtotal;
      if (totalTax === undefined) totalTax = calcTax || 0;
      if (grandTotal === undefined) grandTotal = calcTotal || subtotal;
    }

    const finalGrandTotal = Number(grandTotal || 0);
    const finalAmountPaid = Number(amountPaid || 0);
    const finalOutstanding = Number(
      orderData.outstandingAmount !== undefined
        ? orderData.outstandingAmount
        : Math.max(0, finalGrandTotal - finalAmountPaid)
    );

    const safeOrderData = {
      ...orderData,
      id: (orderData?.id && orderData.id !== 'null' && orderData.id !== 'undefined')
        ? String(orderData.id).trim()
        : `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      orderNumber: orderData?.orderNumber || `ORD-2026-${Math.floor(1000 + Math.random() * 9000)}`,
      retailerId: orderData?.retailerId || 'ret_default',
      retailerName: orderData?.retailerName || 'Retail Outlet',
      retailerPhone: orderData?.retailerPhone || '+91 98000 00000',
      retailerAddress: orderData?.retailerAddress || 'Market Beat',
      beatName: orderData?.beatName || 'Utraula Retail Beat',
      orderDate: orderData?.orderDate || new Date().toISOString(),
      expectedDeliveryDate: orderData?.expectedDeliveryDate || new Date(Date.now() + 86400000).toISOString().split('T')[0],
      items: rawItems,
      subtotal: Number(subtotal || 0),
      totalDiscount: Number(totalDiscount || 0),
      totalTaxable: Number(totalTaxable || 0),
      totalCgst: Number(orderData.totalCgst ?? orderData.cgstTotal ?? +(Number(totalTax || 0) / 2).toFixed(2)),
      totalSgst: Number(orderData.totalSgst ?? orderData.sgstTotal ?? +(Number(totalTax || 0) / 2).toFixed(2)),
      totalTax: Number(totalTax || 0),
      roundOff: Number(orderData.roundOff || 0),
      grandTotal: finalGrandTotal,
      amountPaid: finalAmountPaid,
      outstandingAmount: finalOutstanding,
      paymentStatus: orderData.paymentStatus || (finalAmountPaid >= finalGrandTotal ? 'paid' : finalAmountPaid > 0 ? 'partial' : 'unpaid'),
      status: orderData.status || 'booked'
    };

    if (isSupabaseConfigured) {
      try {
        const timeoutPromise = new Promise<null>((_, reject) =>
          setTimeout(() => reject(new Error('Supabase order creation timed out')), 5000)
        );
        const created = await Promise.race([
          supabaseService.createOrder(safeOrderData),
          timeoutPromise
        ]);
        if (created) {
          // Non-blocking relay: server fetches authoritative order from Supabase and sends signed webhook
          if (created.id) {
            void safeMutationFetch('/api/integrations/order-sync', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ orderId: created.id })
            }).catch(() => {});
          }
          return created;
        }
      } catch (e) {
        console.warn('Supabase createOrder fallback to local API:', e);
      }
    }
    return safeMutationFetch<Order>('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(safeOrderData)
    });
  },

  async deleteOrder(id: string): Promise<{ success: boolean }> {
    if (!id || id === 'null' || id === 'undefined') {
      console.warn('Attempted to delete order with null ID');
      return { success: false };
    }
    if (isSupabaseConfigured) {
      try {
        await supabaseService.deleteOrder(id);
      } catch (e) {
        console.warn('Supabase deleteOrder fallback:', e);
      }
    }
    return safeMutationFetch<{ success: boolean }>(`/api/orders/${id}`, { method: 'DELETE' }, { success: true });
  },

  async updateOrderStatus(id: string, statusOrData: any, extra?: any): Promise<Order> {
    if (!id || id === 'null' || id === 'undefined') {
      throw new Error('Invalid order ID: orders.id cannot be null');
    }
    if (isSupabaseConfigured) {
      try {
        const status = typeof statusOrData === 'string' ? statusOrData : statusOrData.status;
        const updated = await supabaseService.updateOrderStatus(id, status, extra || statusOrData);
        if (updated) return updated;
      } catch (e) {
        console.warn('Supabase updateOrderStatus fallback to local API:', e);
      }
    }
    const payload = typeof statusOrData === 'string' 
      ? { status: statusOrData, ...(extra || {}) } 
      : statusOrData;
    return safeMutationFetch<Order>(`/api/orders/${id}/status`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  // Deliveries
  async getDeliveries(): Promise<DeliveryRunSheet[]> {
    if (isSupabaseConfigured) {
      try {
        const deliveries = await supabaseService.getDeliveries();
        if (deliveries && deliveries.length > 0) return deliveries;
      } catch (e) {
        console.warn('Supabase getDeliveries fallback to local API:', e);
      }
    }
    return safeJsonFetch<DeliveryRunSheet[]>('/api/deliveries', {}, []);
  },

  async createDeliveryRun(deliveryData: any): Promise<DeliveryRunSheet> {
    if (isSupabaseConfigured) {
      try {
        const created = await supabaseService.saveDelivery(deliveryData);
        if (created) return created;
      } catch (e) {
        console.warn('Supabase createDelivery fallback to local API:', e);
      }
    }
    return safeMutationFetch<DeliveryRunSheet>('/api/deliveries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(deliveryData)
    });
  },

  async completePOD(deliveryId: string, orderId: string, podData: any): Promise<{ success: boolean; order: Order }> {
    return safeMutationFetch<{ success: boolean; order: Order }>(`/api/deliveries/${deliveryId}/pod`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, ...podData, paymentCollected: podData.cashCollected, receiverName: podData.receiverName })
    });
  },

  async dispatchRunSheet(deliveryId: string): Promise<any> {
    return safeMutationFetch<any>(`/api/deliveries/${deliveryId}/dispatch`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' }
    });
  },

  async submitPOD(deliveryId: string, podData: any): Promise<{ success: boolean; order: Order }> {
    return safeMutationFetch<{ success: boolean; order: Order }>(`/api/deliveries/${deliveryId}/pod`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(podData)
    });
  },

  // Payments
  async getPayments(): Promise<PaymentRecord[]> {
    if (isSupabaseConfigured) {
      try {
        const payments = await supabaseService.getPayments();
        if (payments && payments.length > 0) return payments;
      } catch (e) {
        console.warn('Supabase getPayments fallback to local API:', e);
      }
    }
    return safeJsonFetch<PaymentRecord[]>('/api/payments', {}, []);
  },

  async recordPayment(paymentData: any): Promise<PaymentRecord> {
    if (isSupabaseConfigured) {
      try {
        const recorded = await supabaseService.recordPayment(paymentData);
        if (recorded) return recorded;
      } catch (e) {
        console.warn('Supabase recordPayment fallback to local API:', e);
      }
    }
    return safeMutationFetch<PaymentRecord>('/api/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(paymentData)
    });
  },

  // Inventory
  async getInventory(): Promise<{ logs: InventoryMovement[]; products: Product[] }> {
    return safeJsonFetch<{ logs: InventoryMovement[]; products: Product[] }>(
      '/api/inventory',
      {},
      { logs: [], products: [] }
    );
  },

  async inwardStock(inwardData: any): Promise<{ success: boolean; movement: InventoryMovement; product: Product }> {
    if (isSupabaseConfigured) {
      try {
        await supabaseService.logInventoryMovement(inwardData);
      } catch (e) {
        console.warn('Supabase logInventoryMovement fallback:', e);
      }
    }
    return safeMutationFetch<{ success: boolean; movement: InventoryMovement; product: Product }>('/api/inventory/inward', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(inwardData)
    });
  },

  async outwardStock(outwardData: any): Promise<{ success: boolean; movement: InventoryMovement; product: Product }> {
    if (isSupabaseConfigured) {
      try {
        await supabaseService.logInventoryMovement(outwardData);
      } catch (e) {
        console.warn('Supabase logInventoryMovement fallback:', e);
      }
    }
    return safeMutationFetch<{ success: boolean; movement: InventoryMovement; product: Product }>('/api/inventory/outward', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(outwardData)
    });
  },

  // Analytics
  async getAnalytics(): Promise<any> {
    return safeJsonFetch<any>('/api/analytics', {}, null);
  },

  // AI Assistant
  async parseAIOrder(text: string): Promise<any> {
    return safeMutationFetch<any>('/api/ai/parse-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text })
    });
  },

  async getAIInsights(): Promise<any[]> {
    return safeJsonFetch<any[]>('/api/ai/insights', {}, []);
  },

  // Promotional Banners
  async getBanners(): Promise<PromotionalBanner[]> {
    const endpoints = [
      '/api/banners',
      'https://aryanagency.in/api/banners',
      '/download/banners.json',
      'https://aryanagency.in/download/banners.json'
    ];

    for (const url of endpoints) {
      try {
        const banners = await safeJsonFetch<PromotionalBanner[]>(url, {}, []);
        if (Array.isArray(banners) && banners.length > 0) {
          try {
            localStorage.setItem('aa_promotional_banners', JSON.stringify(banners));
          } catch (storageErr) {
            console.warn('[getBanners] LocalStorage write failed:', storageErr);
          }
          return banners;
        }
      } catch (err) {
        console.warn(`[getBanners] Failed to fetch from ${url}:`, err);
      }
    }

    // Resilient fallback to local cache if network/server unavailable
    try {
      const cached = localStorage.getItem('aa_promotional_banners');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}

    return [];
  },

  async createBanner(banner: Partial<PromotionalBanner>): Promise<PromotionalBanner> {
    const res = await safeMutationFetch<PromotionalBanner>('/api/banners', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(banner)
    });
    // Immediately synchronize local storage cache
    try {
      const cached = localStorage.getItem('aa_promotional_banners');
      const list: PromotionalBanner[] = cached ? JSON.parse(cached) : [];
      list.unshift(res);
      localStorage.setItem('aa_promotional_banners', JSON.stringify(list));
    } catch {}
    return res;
  },

  async updateBanner(id: string, banner: Partial<PromotionalBanner>): Promise<PromotionalBanner> {
    const res = await safeMutationFetch<PromotionalBanner>(`/api/banners/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(banner)
    });
    // Immediately synchronize local storage cache
    try {
      const cached = localStorage.getItem('aa_promotional_banners');
      if (cached) {
        let list: PromotionalBanner[] = JSON.parse(cached);
        list = list.map(b => b.id === id ? { ...b, ...res } : b);
        localStorage.setItem('aa_promotional_banners', JSON.stringify(list));
      }
    } catch {}
    return res;
  },

  async deleteBanner(id: string): Promise<{ success: boolean }> {
    const res = await safeMutationFetch<{ success: boolean }>(`/api/banners/${id}`, {
      method: 'DELETE'
    });
    // Immediately synchronize local storage cache
    try {
      const cached = localStorage.getItem('aa_promotional_banners');
      if (cached) {
        let list: PromotionalBanner[] = JSON.parse(cached);
        list = list.filter(b => b.id !== id);
        localStorage.setItem('aa_promotional_banners', JSON.stringify(list));
      }
    } catch {}
    return res;
  },

  // Reset Data
  async resetDatabase(): Promise<any> {
    return safeMutationFetch<any>('/api/db/reset', { method: 'POST' });
  },

  // App Version & Distribution Sync
  async getAppVersion(): Promise<{
    version: string;
    versionCode?: number;
    downloadUrl: string;
    apkUrl?: string;
    updatedAt: string;
    releaseNotes: string;
    fileSize?: string;
    minAndroidVersion?: string;
  }> {
    return safeJsonFetch<any>('/api/app/version', {}, {
      version: '1.3.2',
      versionCode: 132,
      downloadUrl: 'https://aryanagency.in/download/aryan-agency-app.apk',
      apkUrl: 'https://aryanagency.in/download/aryan-agency-app.apk',
      updatedAt: new Date().toISOString(),
      releaseNotes: 'Aryan Agency B2B App Latest Release',
      fileSize: '7.7 MB',
      minAndroidVersion: 'Android 8.0+'
    });
  },

  async updateAppVersion(versionData: {
    version: string;
    versionCode?: number;
    downloadUrl?: string;
    apkUrl?: string;
    releaseNotes?: string;
    fileSize?: string;
    minAndroidVersion?: string;
  }): Promise<{ success: boolean; versionConfig: any; message: string }> {
    return safeMutationFetch<any>('/api/app/version', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(versionData)
    });
  },

  // Distribution Reports & Intelligence API
  async getReport(options: Record<string, any>): Promise<any> {
    const params = new URLSearchParams();
    Object.entries(options).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') {
        params.append(k, String(v));
      }
    });
    return safeJsonFetch<any>(`/api/reports?${params.toString()}`, {}, {
      success: true,
      reportType: options.reportType || 'sales',
      data: [],
      summary: {}
    });
  },

  // ==========================================
  // Beat-Wise Salesman Visits & Field Check-Ins
  // ==========================================
  async getVisits(filters?: { salesmanId?: string; beatName?: string; status?: string; date?: string; retailerId?: string }): Promise<SalesmanVisit[]> {
    const params = new URLSearchParams();
    if (filters?.salesmanId) params.append('salesmanId', filters.salesmanId);
    if (filters?.beatName) params.append('beatName', filters.beatName);
    if (filters?.status) params.append('status', filters.status);
    if (filters?.date) params.append('date', filters.date);
    if (filters?.retailerId) params.append('retailerId', filters.retailerId);

    return safeJsonFetch<SalesmanVisit[]>(`/api/visits?${params.toString()}`, {}, []);
  },

  async getActiveVisit(salesmanId?: string): Promise<SalesmanVisit | null> {
    const url = salesmanId ? `/api/visits/active?salesmanId=${encodeURIComponent(salesmanId)}` : '/api/visits/active';
    const res = await safeJsonFetch<{ success: boolean; activeVisit: SalesmanVisit | null }>(url, {}, { success: true, activeVisit: null });
    return res.activeVisit || null;
  },

  async uploadVisitPhoto(photoBase64: string): Promise<{ success: boolean; photoUrl: string }> {
    return safeMutationFetch<{ success: boolean; photoUrl: string }>('/api/visits/upload-photo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoBase64 })
    });
  },

  async checkInVisit(payload: VisitCheckInPayload): Promise<{ success: boolean; visit: SalesmanVisit; message: string }> {
    return safeMutationFetch<{ success: boolean; visit: SalesmanVisit; message: string }>('/api/visits/check-in', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  async checkOutVisit(visitId: string, payload: VisitCheckOutPayload): Promise<{ success: boolean; visit: SalesmanVisit; message: string }> {
    return safeMutationFetch<{ success: boolean; visit: SalesmanVisit; message: string }>(`/api/visits/${visitId}/check-out`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  // ==========================================
  // Staff Management, Attendance & Payroll APIs
  // ==========================================
  async getStaffMembers(): Promise<StaffMember[]> {
    return safeJsonFetch<StaffMember[]>('/api/staff', {}, []);
  },

  async getStaffMember(id: string): Promise<StaffMember | null> {
    return safeJsonFetch<StaffMember | null>(`/api/staff/${encodeURIComponent(id)}`, {}, null);
  },

  async createStaffMember(payload: Partial<StaffMember> & { initialPassword?: string }): Promise<{ success: boolean; staff: StaffMember; message: string }> {
    return safeMutationFetch<{ success: boolean; staff: StaffMember; message: string }>('/api/staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  async updateStaffMember(id: string, payload: Partial<StaffMember>): Promise<{ success: boolean; staff: StaffMember }> {
    return safeMutationFetch<{ success: boolean; staff: StaffMember }>(`/api/staff/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  async getStaffAttendance(query?: { staffId?: string; date?: string; month?: string; startDate?: string; endDate?: string }): Promise<StaffAttendance[]> {
    const params = new URLSearchParams();
    if (query?.staffId) params.append('staffId', query.staffId);
    if (query?.date) params.append('date', query.date);
    if (query?.month) params.append('month', query.month);
    if (query?.startDate) params.append('startDate', query.startDate);
    if (query?.endDate) params.append('endDate', query.endDate);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return safeJsonFetch<StaffAttendance[]>(`/api/staff-attendance${qs}`, {}, []);
  },

  async markStaffAttendance(payload: { staffId?: string; date?: string; status?: AttendanceStatus; checkInTime?: string; checkOutTime?: string; remarks?: string }): Promise<{ success: boolean; attendance: StaffAttendance; isUpdate: boolean }> {
    return safeMutationFetch<{ success: boolean; attendance: StaffAttendance; isUpdate: boolean }>('/api/staff-attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  async correctStaffAttendance(id: string, newStatus: AttendanceStatus, reason: string): Promise<{ success: boolean; attendance?: StaffAttendance }> {
    return safeMutationFetch<{ success: boolean; attendance?: StaffAttendance }>('/api/staff-attendance/correction', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, newStatus, reason })
    });
  },

  async approveStaffAttendance(id: string): Promise<{ success: boolean; attendance: StaffAttendance }> {
    return safeMutationFetch<{ success: boolean; attendance: StaffAttendance }>(`/api/staff-attendance/${encodeURIComponent(id)}/approve`, {
      method: 'PUT'
    });
  },

  async rejectStaffAttendance(id: string, reason: string): Promise<{ success: boolean; attendance: StaffAttendance }> {
    return safeMutationFetch<{ success: boolean; attendance: StaffAttendance }>(`/api/staff-attendance/${encodeURIComponent(id)}/reject`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    });
  },

  async requestCorrectionStaffAttendance(id: string, reason: string): Promise<{ success: boolean; attendance: StaffAttendance }> {
    return safeMutationFetch<{ success: boolean; attendance: StaffAttendance }>(`/api/staff-attendance/${encodeURIComponent(id)}/request-correction`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    });
  },

  async getStaffPayrolls(query?: { staffId?: string; period?: string }): Promise<StaffPayroll[]> {
    const params = new URLSearchParams();
    if (query?.staffId) params.append('staffId', query.staffId);
    if (query?.period) params.append('period', query.period);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return safeJsonFetch<StaffPayroll[]>(`/api/staff-payroll${qs}`, {}, []);
  },

  async calculateStaffPayroll(payload: { staffId?: string; period: string; allowances?: any[]; deductions?: any[]; advances?: number; notes?: string }): Promise<{ success: boolean; payroll?: StaffPayroll; payrolls?: StaffPayroll[]; count?: number }> {
    return safeMutationFetch<{ success: boolean; payroll?: StaffPayroll; payrolls?: StaffPayroll[]; count?: number }>('/api/staff-payroll/calculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  async approveStaffPayroll(id: string): Promise<{ success: boolean; payroll?: StaffPayroll }> {
    return safeMutationFetch<{ success: boolean; payroll?: StaffPayroll }>(`/api/staff-payroll/${encodeURIComponent(id)}/approve`, {
      method: 'POST'
    });
  },

  async recordStaffSalaryPayment(payrollId: string, payload: Partial<StaffSalaryPaymentPayload>): Promise<{ success: boolean; payroll?: StaffPayroll; payment?: PayrollPaymentRecord }> {
    return safeMutationFetch<{ success: boolean; payroll?: StaffPayroll; payment?: PayrollPaymentRecord }>(`/api/staff-payroll/${encodeURIComponent(payrollId)}/payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  async getStaffStats(period?: string): Promise<{
    totalStaff: number;
    activeStaff: number;
    presentToday: number;
    absentToday: number;
    onLeaveToday: number;
    totalPayrollAmount: number;
    disbursedPayrollAmount: number;
    pendingPayrollAmount: number;
  }> {
    const qs = period ? `?period=${encodeURIComponent(period)}` : '';
    return safeJsonFetch('/api/staff-stats' + qs, {}, {
      totalStaff: 0,
      activeStaff: 0,
      presentToday: 0,
      absentToday: 0,
      onLeaveToday: 0,
      totalPayrollAmount: 0,
      disbursedPayrollAmount: 0,
      pendingPayrollAmount: 0
    });
  },

  async updateStaffStatus(id: string, status: 'active' | 'inactive' | 'on_leave'): Promise<{ success: boolean; staff: StaffMember }> {
    return safeMutationFetch<{ success: boolean; staff: StaffMember }>(`/api/staff/${encodeURIComponent(id)}/status`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
  },

  async deleteStaffMember(id: string, force = false): Promise<{ success: boolean }> {
    return safeMutationFetch<{ success: boolean }>(`/api/staff/${encodeURIComponent(id)}${force ? '?force=true' : ''}`, {
      method: 'DELETE'
    });
  },

  async getStaffAuditTestCandidates(): Promise<{ candidates: { staff: StaffMember; isLikelyTest: boolean; linkedCounts: { attendance: number; payroll: number; orders: number; tasks: number } }[] }> {
    return safeJsonFetch('/api/staff/audit-test-candidates', {}, { candidates: [] });
  },

  async updateRetailerStatus(id: string, status: 'active' | 'inactive'): Promise<{ success: boolean; retailer: Retailer }> {
    return safeMutationFetch<{ success: boolean; retailer: Retailer }>(`/api/retailers/${encodeURIComponent(id)}/status`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
  },

  async getBusinessProfile(): Promise<any> {
    return safeJsonFetch('/api/business-profile', {}, null);
  },

  async updateBusinessProfile(payload: any): Promise<{ success: boolean; profile: any }> {
    return safeMutationFetch<{ success: boolean; profile: any }>('/api/business-profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  // Smart Coupon & UPI Discount API
  async getCoupons(): Promise<Coupon[]> {
    const res = await safeJsonFetch<{ success: boolean; coupons: Coupon[] }>('/api/coupons', {}, { success: true, coupons: [] });
    return res?.coupons || [];
  },

  async saveCoupon(couponData: Partial<Coupon> & { code: string }): Promise<Coupon> {
    const res = await safeMutationFetch<{ success: boolean; coupon: Coupon; message: string }>('/api/coupons', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(couponData)
    });
    return res.coupon;
  },

  async deleteCoupon(id: string): Promise<boolean> {
    const res = await safeMutationFetch<{ success: boolean; message: string }>(`/api/coupons/${id}`, {
      method: 'DELETE'
    });
    return Boolean(res?.success);
  },

  async validateCoupon(params: {
    code: string;
    items: Array<{ productId: string; cases: number; loosePcs?: number; grossAmount?: number }>;
    customerId?: string;
    paymentMode?: string;
  }): Promise<CouponValidationResult> {
    return safeMutationFetch<CouponValidationResult>('/api/coupons/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
  },

  async getUpiDiscountConfig(): Promise<UpiDiscountConfig> {
    const res = await safeJsonFetch<{ success: boolean; config: UpiDiscountConfig }>('/api/settings/upi-discount', {}, {
      success: true,
      config: { isEnabled: true, percentage: 0.5 }
    });
    return res?.config || { isEnabled: true, percentage: 0.5 };
  },

  async updateUpiDiscountConfig(config: Partial<UpiDiscountConfig>): Promise<UpiDiscountConfig> {
    const res = await safeMutationFetch<{ success: boolean; config: UpiDiscountConfig; message: string }>('/api/settings/upi-discount', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config)
    });
    return res.config;
  },

  async getCouponReports(): Promise<{
    summary: {
      totalCoupons: number;
      activeCoupons: number;
      totalCouponDiscounts: number;
      totalUpiDiscounts: number;
      honeyBunnyCouponDiscounts: number;
      honeyBunnySalesVolume: number;
      totalPrepaidCollection: number;
      totalOrdersCount: number;
      totalCodOrdersCount: number;
      totalUpiOrdersCount: number;
      upiAdoptionPercentage: number;
    };
    couponStats: Array<{
      id: string;
      code: string;
      title: string;
      applicableTo: string;
      targetBrand?: string;
      discountType: string;
      discountValue: number;
      redemptionsCount: number;
      totalDiscountGiven: number;
      totalSalesVolume: number;
      isActive: boolean;
    }>;
    recentRedemptions: CouponRedemption[];
  }> {
    return safeJsonFetch('/api/coupons/reports', {}, {
      summary: {
        totalCoupons: 0,
        activeCoupons: 0,
        totalCouponDiscounts: 0,
        totalUpiDiscounts: 0,
        honeyBunnyCouponDiscounts: 0,
        honeyBunnySalesVolume: 0,
        totalPrepaidCollection: 0,
        totalOrdersCount: 0,
        totalCodOrdersCount: 0,
        totalUpiOrdersCount: 0,
        upiAdoptionPercentage: 0
      },
      couponStats: [],
      recentRedemptions: []
    });
  },

  async verifyUpiPayment(payload: { orderId: string; upiRefNumber: string; amount?: number }): Promise<{ success: boolean; verified: boolean; order?: Order; message: string }> {
    return safeMutationFetch<{ success: boolean; verified: boolean; order?: Order; message: string }>('/api/payments/verify-upi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  // Billing Console (myBillBook-style): Sales Invoices, Purchase Bills, Sales Returns
  async getBillingSummary(): Promise<{ purchaseBills: PurchaseBill[]; salesReturns: SalesReturn[] }> {
    return safeJsonFetch<{ purchaseBills: PurchaseBill[]; salesReturns: SalesReturn[] }>(
      '/api/billing/summary',
      {},
      { purchaseBills: [], salesReturns: [] }
    );
  },

  async createBillingSalesInvoice(payload: any): Promise<{ order: Order; payment: PaymentRecord | null }> {
    return safeMutationFetch<{ order: Order; payment: PaymentRecord | null }>('/api/billing/sales-invoice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  async getPurchaseBills(): Promise<PurchaseBill[]> {
    return safeJsonFetch<PurchaseBill[]>('/api/billing/purchases', {}, []);
  },

  async createPurchaseBill(payload: any): Promise<PurchaseBill> {
    return safeMutationFetch<PurchaseBill>('/api/billing/purchases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  async deletePurchaseBill(id: string): Promise<{ success: boolean }> {
    return safeMutationFetch<{ success: boolean }>(`/api/billing/purchases/${id}`, {
      method: 'DELETE'
    });
  },

  async getSalesReturns(): Promise<SalesReturn[]> {
    return safeJsonFetch<SalesReturn[]>('/api/billing/returns', {}, []);
  },

  async createSalesReturn(payload: any): Promise<SalesReturn> {
    return safeMutationFetch<SalesReturn>('/api/billing/returns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  },

  async deleteSalesReturn(id: string): Promise<{ success: boolean }> {
    return safeMutationFetch<{ success: boolean }>(`/api/billing/returns/${id}`, {
      method: 'DELETE'
    });
  },

  // Invoice Print Studio Settings
  async getInvoicePrintSettings(): Promise<InvoicePrintSettings | null> {
    const res = await safeJsonFetch<{ settings: InvoicePrintSettings | null }>(
      '/api/settings/invoice-print',
      {},
      { settings: null }
    );
    return res?.settings || null;
  },

  async saveInvoicePrintSettings(settings: InvoicePrintSettings): Promise<InvoicePrintSettings> {
    const res = await safeMutationFetch<{ settings: InvoicePrintSettings }>('/api/settings/invoice-print', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings)
    });
    return res?.settings || settings;
  },

  async testApnaBillBookOrderWebhook(): Promise<{
    ok: boolean;
    statusCode?: number;
    externalOrderId?: string;
    businessId?: string;
    targetUrl?: string;
    duplicate?: boolean;
    skipped?: boolean;
    error?: string;
    responseSnippet?: string;
  }> {
    const res = await authFetch('/api/integrations/test-order-webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return {
        ok: false,
        statusCode: res.status,
        error: text.slice(0, 200) || `HTTP ${res.status}`
      };
    }
  },

  async checkLiveStock(items: Array<{
    productId?: string;
    billBookProductId?: string | number;
    sku?: string;
    name?: string;
    quantity: number;
  }>): Promise<{
    ok: boolean;
    source: 'apna_billbook' | 'unconfigured' | 'unreachable';
    businessId?: string;
    items: Array<{
      productId: string;
      billBookProductId: string | number | null;
      sku: string;
      name: string;
      requestedQty: number;
      availableStock: number | null;
      inStock: boolean;
      sufficient: boolean;
    }>;
    insufficientItems: Array<{
      productId: string;
      billBookProductId: string | number | null;
      sku: string;
      name: string;
      requestedQty: number;
      availableStock: number | null;
      inStock: boolean;
      sufficient: boolean;
    }>;
    error?: string;
  }> {
    try {
      const res = await authFetch('/api/billbook/check-stock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items })
      });
      const data = await res.json();
      return data;
    } catch (err: any) {
      return {
        ok: false,
        source: 'unreachable',
        items: [],
        insufficientItems: [],
        error: err?.message || 'Unable to reach live stock service'
      };
    }
  },

  async getLiveStockByIds(ids: Array<string | number>): Promise<{
    ok: boolean;
    stock: Record<string, number>;
    error?: string;
  }> {
    const clean = ids.map(x => String(x || '').trim()).filter(Boolean);
    if (clean.length === 0) return { ok: true, stock: {} };
    try {
      const res = await authFetch(`/api/billbook/stock?ids=${encodeURIComponent(clean.join(','))}`);
      const data = await res.json();
      return {
        ok: Boolean(data?.ok),
        stock: data?.stock || {},
        error: data?.error
      };
    } catch (err: any) {
      return { ok: false, stock: {}, error: err?.message || 'Failed to fetch live stock' };
    }
  },

  async refreshProductsFromBillBook(): Promise<Product[]> {
    const res = await authFetch('/api/products?refresh=1');
    if (!res.ok) {
      throw new Error(`Failed to refresh inventory (HTTP ${res.status})`);
    }
    const list = await res.json();
    if (!Array.isArray(list)) {
      throw new Error('Invalid catalog response from server');
    }
    return list.map((p: any) => ({
      ...p,
      sku: p.sku || p.product_sku || p.productSku || p.code || p.item_code || ''
    }));
  },

  async getOrderSyncStatus(): Promise<{
    ok: boolean;
    businessId?: string;
    summary?: { total: number; synced: number; pendingRetry: number; failed: number; needsMapping: number };
    byOrderId?: Record<string, {
      externalOrderId: string;
      orderNumber: string;
      deliveryStatus: 'synced' | 'pending_retry' | 'failed';
      needsMapping: boolean;
      attempts: number;
      lastAttemptAt?: string;
      lastStatusCode?: number;
      lastError?: string;
    }>;
  }> {
    try {
      const res = await authFetch('/api/billbook/order-sync-status');
      if (!res.ok) return { ok: false };
      return await res.json();
    } catch {
      return { ok: false };
    }
  },

  async pushOrderToBillBook(orderId: string): Promise<{
    ok: boolean;
    sent?: boolean;
    statusCode?: number;
    error?: string;
    duplicate?: boolean;
  }> {
    const res = await authFetch(`/api/billbook/orders/${encodeURIComponent(orderId)}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(data?.ok ?? data?.sent ?? res.ok),
      sent: Boolean(data?.sent),
      statusCode: data?.statusCode ?? res.status,
      duplicate: Boolean(data?.duplicate),
      error: data?.error
    };
  }
};

export function calculateHaversineDistanceMetres(lat1: number, lon1: number, lat2: number, lon2: number): number {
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

export function formatINR(val: number): string {
  if (isNaN(val)) return '₹0';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0
  }).format(val);
}

export function formatINRDecimals(val: number): string {
  if (isNaN(val)) return '₹0.00';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(val);
}
