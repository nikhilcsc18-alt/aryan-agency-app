import { useState, useEffect } from 'react';

export interface IndianBankOption {
  id: string;
  name: string;
  ifscPrefix: string;
  popularHandles: string[];
}

export const INDIAN_BANKS: IndianBankOption[] = [
  { id: 'sbi', name: 'State Bank of India', ifscPrefix: 'SBIN', popularHandles: ['@oksbi', '@sbi', '@upi'] },
  { id: 'indian', name: 'Indian Bank', ifscPrefix: 'IDIB', popularHandles: ['@indianbk', '@okaxis', '@upi'] },
  { id: 'hdfc', name: 'HDFC Bank', ifscPrefix: 'HDFC', popularHandles: ['@okhdfcbank', '@hdfcbank', '@upi'] },
  { id: 'icici', name: 'ICICI Bank', ifscPrefix: 'ICIC', popularHandles: ['@okicici', '@icici', '@upi'] },
  { id: 'axis', name: 'Axis Bank', ifscPrefix: 'UTIB', popularHandles: ['@okaxis', '@axisbank', '@upi'] },
  { id: 'pnb', name: 'Punjab National Bank', ifscPrefix: 'PUNB', popularHandles: ['@pnb', '@upi'] },
  { id: 'bob', name: 'Bank of Baroda', ifscPrefix: 'BARB', popularHandles: ['@barodampay', '@upi'] },
  { id: 'canara', name: 'Canara Bank', ifscPrefix: 'CNRB', popularHandles: ['@canarabank', '@upi'] },
  { id: 'union', name: 'Union Bank of India', ifscPrefix: 'UBIN', popularHandles: ['@uboi', '@upi'] },
  { id: 'boi', name: 'Bank of India', ifscPrefix: 'BKID', popularHandles: ['@boi', '@upi'] },
  { id: 'kotak', name: 'Kotak Mahindra Bank', ifscPrefix: 'KKBK', popularHandles: ['@kotak', '@upi'] },
  { id: 'indusind', name: 'IndusInd Bank', ifscPrefix: 'INDB', popularHandles: ['@indus', '@upi'] },
  { id: 'cbi', name: 'Central Bank of India', ifscPrefix: 'CBIN', popularHandles: ['@cbin', '@upi'] },
  { id: 'iob', name: 'Indian Overseas Bank', ifscPrefix: 'IOBA', popularHandles: ['@iob', '@upi'] },
  { id: 'uco', name: 'UCO Bank', ifscPrefix: 'UCBA', popularHandles: ['@uco', '@upi'] },
  { id: 'bom', name: 'Bank of Maharashtra', ifscPrefix: 'MAHB', popularHandles: ['@mahb', '@upi'] },
  { id: 'idbi', name: 'IDBI Bank', ifscPrefix: 'IBKL', popularHandles: ['@idbi', '@upi'] },
  { id: 'federal', name: 'Federal Bank', ifscPrefix: 'FDRL', popularHandles: ['@fbl', '@upi'] },
  { id: 'yes', name: 'Yes Bank (PhonePe Node)', ifscPrefix: 'YESB', popularHandles: ['@ybl', '@ibl', '@axl'] },
  { id: 'psb', name: 'Punjab & Sind Bank', ifscPrefix: 'PSIB', popularHandles: ['@psb', '@upi'] },
  { id: 'idfc', name: 'IDFC FIRST Bank', ifscPrefix: 'IDFB', popularHandles: ['@idfc', '@upi'] },
  { id: 'bandhan', name: 'Bandhan Bank', ifscPrefix: 'BDBL', popularHandles: ['@bandhan', '@upi'] },
  { id: 'rbl', name: 'RBL Bank', ifscPrefix: 'RATN', popularHandles: ['@rbl', '@upi'] },
  { id: 'paytm', name: 'Paytm Payments Bank', ifscPrefix: 'PYTM', popularHandles: ['@paytm', '@ptsbi'] },
  { id: 'airtel', name: 'Airtel Payments Bank', ifscPrefix: 'AIRP', popularHandles: ['@airtel', '@upi'] },
  { id: 'ippb', name: 'India Post Payments Bank', ifscPrefix: 'IPOS', popularHandles: ['@ippb', '@upi'] },
  { id: 'gramin', name: 'Baroda UP / Regional Rural Bank', ifscPrefix: 'BARB', popularHandles: ['@upi', '@ybl'] },
  { id: 'other', name: 'Other Indian Bank', ifscPrefix: '', popularHandles: ['@upi', '@ybl', '@ibl'] }
];

export interface DistributorSettings {
  allowCOD: boolean;
  mandatoryOnlinePayment: boolean;
  upiVpa: string;
  upiPayeeName: string;
  // Extended UPI Connect fields
  upiBankName?: string;
  upiAccountNumber?: string; // e.g. "XXXX1234"
  upiIfscCode?: string;
  upiMerchantId?: string;
  upiMerchantCategoryCode?: string; // 5411 = Grocery/FMCG
  upiStatus?: 'active' | 'pending' | 'unverified';
  upiAutoVerify?: boolean;
  upiConnectedAt?: string;
  soundboxEnabled?: boolean;
  // Delivery charges settings
  enableDeliveryCharges: boolean;
  deliveryCharge: number; // e.g. ₹50 standard fee
  freeDeliveryAbove: number; // e.g. ₹2000 (Orders above this amount get free delivery)
  // Legacy MDR fields kept optional & permanently disabled (Govt did not implement MDR)
  enableMdr?: boolean;
  mdrPercentage?: number;
  updatedAt?: string;
}

const DEFAULT_SETTINGS: DistributorSettings = {
  allowCOD: true,
  mandatoryOnlinePayment: false,
  upiVpa: 'aryanagency@upi',
  upiPayeeName: 'Aryan Agency FMCG Distribution',
  upiBankName: 'State Bank of India',
  upiAccountNumber: '••••4109',
  upiIfscCode: 'SBIN0000612',
  upiMerchantId: 'MC_ARYAN_FMCG_26',
  upiMerchantCategoryCode: '5411',
  upiStatus: 'active',
  upiAutoVerify: true,
  upiConnectedAt: '2026-01-15T09:00:00.000Z',
  soundboxEnabled: true,
  enableDeliveryCharges: true,
  deliveryCharge: 50,
  freeDeliveryAbove: 2000,
  enableMdr: false,
  mdrPercentage: 0
};

const SETTINGS_STORAGE_KEY = 'aryan_distributor_settings';
const SETTINGS_EVENT = 'aryan_settings_updated';

function normalizeSettings(raw: Partial<DistributorSettings> | null | undefined): DistributorSettings {
  const merged: DistributorSettings = {
    ...DEFAULT_SETTINGS,
    ...(raw || {})
  };
  // Replace old placeholder that resolved to an unrelated person on ICICI bank
  if (merged.upiVpa === 'aryanagency@icici') {
    merged.upiVpa = 'aryanagency@upi';
  }
  merged.upiVpa = String(merged.upiVpa || DEFAULT_SETTINGS.upiVpa).trim();
  merged.upiPayeeName = String(merged.upiPayeeName || DEFAULT_SETTINGS.upiPayeeName).trim();
  merged.upiBankName = String(merged.upiBankName || DEFAULT_SETTINGS.upiBankName).trim();
  // Govt did not implement 0.4% MDR — force disabled permanently
  merged.enableMdr = false;
  merged.mdrPercentage = 0;
  return merged;
}

export const getDistributorSettings = (): DistributorSettings => {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return normalizeSettings(JSON.parse(raw));
  } catch (e) {
    console.warn('Error reading distributor settings:', e);
    return DEFAULT_SETTINGS;
  }
};

export const saveDistributorSettings = (settings: Partial<DistributorSettings>): DistributorSettings => {
  try {
    const current = getDistributorSettings();
    const updated = normalizeSettings({ ...current, ...settings });
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: updated }));
    return updated;
  } catch (e) {
    console.error('Error saving distributor settings:', e);
    return getDistributorSettings();
  }
};

let inflightSyncPromise: Promise<DistributorSettings | null> | null = null;
let lastSyncTimestamp = 0;

/**
 * Fetches live distributor & UPI settings from server (/api/settings) so every
 * customer/device sees the exact UPI ID, Bank, Payee Name & delivery rules saved by Admin.
 */
export const syncDistributorSettingsFromServer = async (force = false): Promise<DistributorSettings | null> => {
  const now = Date.now();
  if (!force && inflightSyncPromise) return inflightSyncPromise;
  if (!force && now - lastSyncTimestamp < 4000) return getDistributorSettings();

  inflightSyncPromise = (async () => {
    try {
      const res = await fetch('/api/settings', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin'
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (data && data.settings && typeof data.settings === 'object') {
        lastSyncTimestamp = Date.now();
        return saveDistributorSettings(data.settings);
      }
      return null;
    } catch {
      return null;
    } finally {
      inflightSyncPromise = null;
    }
  })();

  return inflightSyncPromise;
};

export const useDistributorSettings = () => {
  const [settings, setSettings] = useState<DistributorSettings>(getDistributorSettings);

  useEffect(() => {
    const handleUpdate = (e: any) => {
      if (e?.detail) {
        setSettings(normalizeSettings(e.detail));
      } else {
        setSettings(getDistributorSettings());
      }
    };

    window.addEventListener(SETTINGS_EVENT, handleUpdate);
    window.addEventListener('storage', handleUpdate);

    // Sync live server settings immediately on mount so UPI ID is never stale
    void syncDistributorSettingsFromServer(false).then((fresh) => {
      if (fresh) setSettings(fresh);
    });

    return () => {
      window.removeEventListener(SETTINGS_EVENT, handleUpdate);
      window.removeEventListener('storage', handleUpdate);
    };
  }, []);

  const updateSettings = (newSettings: Partial<DistributorSettings>) => {
    const saved = saveDistributorSettings(newSettings);
    setSettings(saved);
    return saved;
  };

  return { settings, updateSettings, refreshFromServer: () => syncDistributorSettingsFromServer(true) };
};
