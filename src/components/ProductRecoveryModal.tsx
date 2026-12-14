import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  RefreshCw,
  Cloud,
  CheckCircle2,
  AlertTriangle,
  Download,
  Upload,
  RotateCcw,
  Loader2,
  Database,
  Check
} from 'lucide-react';
import { Product } from '../types';
import { api, formatINR } from '../lib/api';

interface ProductRecoveryModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentProducts: Product[];
  onSaveProduct: (product: Partial<Product>) => Promise<any>;
  onRefreshProducts?: () => Promise<void>;
}

type RecoverableItem = Partial<Product> & { _recoverySource: string };

export const ProductRecoveryModal: React.FC<ProductRecoveryModalProps> = ({
  isOpen,
  onClose,
  currentProducts,
  onSaveProduct,
  onRefreshProducts
}) => {
  const [isScanning, setIsScanning] = useState(false);
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const [scanResult, setScanResult] = useState<{
    supabaseConfigured: boolean;
    supabaseReachable: boolean;
    supabaseError?: string;
    cloudProducts: Product[];
    recoverableProducts: RecoverableItem[];
    localPackingHintIds: string[];
  } | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);

  const runScan = async () => {
    setIsScanning(true);
    setStatusMessage(null);
    try {
      const res = await api.scanRecoverableProducts();
      setScanResult(res);
      const initialSelected = new Set<string>();
      res.recoverableProducts.forEach((p, idx) => {
        initialSelected.add(p.id || `rec_${idx}`);
      });
      setSelectedIds(initialSelected);
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Recovery scan failed. Please try again.'
      });
    } finally {
      setIsScanning(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      runScan();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const toggleSelect = (key: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSyncCloudToLocal = async () => {
    if (!scanResult || scanResult.cloudProducts.length === 0) return;
    setIsSyncingCloud(true);
    setStatusMessage(null);
    try {
      const syncRes = await api.syncProductsToServerCache(scanResult.cloudProducts);
      if (onRefreshProducts) {
        await onRefreshProducts();
      }
      setStatusMessage({
        type: 'success',
        text: `${syncRes.syncedCount} cloud products successfully synced and restored to your catalogue!`
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Could not sync cloud products to server cache.'
      });
    } finally {
      setIsSyncingCloud(false);
    }
  };

  const handleRecoverSelected = async () => {
    if (!scanResult || selectedIds.size === 0) return;
    setIsRecovering(true);
    setStatusMessage(null);
    let restored = 0;
    let failed = 0;
    try {
      for (let i = 0; i < scanResult.recoverableProducts.length; i++) {
        const item = scanResult.recoverableProducts[i];
        const key = item.id || `rec_${i}`;
        if (!selectedIds.has(key)) continue;
        const { _recoverySource, ...cleanProduct } = item;
        try {
          await onSaveProduct(cleanProduct);
          restored++;
        } catch {
          failed++;
        }
      }
      if (onRefreshProducts) {
        await onRefreshProducts();
      }
      await runScan();
      setStatusMessage({
        type: restored > 0 ? 'success' : 'error',
        text:
          restored > 0
            ? `Recovered ${restored} product(s) back to your catalogue${failed > 0 ? ` (${failed} skipped)` : ''}.`
            : 'Could not recover the selected products. Please check your database connection.'
      });
    } finally {
      setIsRecovering(false);
    }
  };

  const handleDownloadBackup = () => {
    const sourceList =
      scanResult && scanResult.cloudProducts.length > currentProducts.length
        ? scanResult.cloudProducts
        : currentProducts;

    const payload = {
      exportedAt: new Date().toISOString(),
      app: 'Aryan Agency FMCG Distribution',
      count: sourceList.length,
      products: sourceList
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aryan-agency-products-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatusMessage({
      type: 'success',
      text: `Downloaded backup file with ${sourceList.length} products.`
    });
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsImporting(true);
    setStatusMessage(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list: any[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.products)
        ? parsed.products
        : [];

      if (list.length === 0) {
        throw new Error('No products found in the selected backup JSON file.');
      }

      let imported = 0;
      let skipped = 0;
      for (const item of list) {
        if (!item || !item.name) {
          skipped++;
          continue;
        }
        try {
          await onSaveProduct(item);
          imported++;
        } catch {
          skipped++;
        }
      }

      if (onRefreshProducts) {
        await onRefreshProducts();
      }
      await runScan();
      setStatusMessage({
        type: imported > 0 ? 'success' : 'error',
        text: `Restored ${imported} product(s) from backup${skipped > 0 ? ` (${skipped} skipped)` : ''}.`
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Invalid backup file. Please upload a valid products JSON backup.'
      });
    } finally {
      setIsImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const cloudCount = scanResult?.cloudProducts.length ?? 0;
  const recoverableCount = scanResult?.recoverableProducts.length ?? 0;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center space-x-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center">
              <RotateCcw className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900">Product Recovery & Cloud Sync</h2>
              <p className="text-xs text-slate-500">
                Scan Supabase cloud, order history & backups to restore missing SKUs
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-500 hover:bg-slate-200 hover:text-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {statusMessage && (
            <div
              className={`p-3 rounded-xl text-xs font-semibold flex items-start space-x-2 border ${
                statusMessage.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : statusMessage.type === 'error'
                  ? 'bg-red-50 text-red-800 border-red-200'
                  : 'bg-blue-50 text-blue-800 border-blue-200'
              }`}
            >
              {statusMessage.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{statusMessage.text}</span>
            </div>
          )}

          {/* 1. Supabase Cloud Catalogue Status */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <Cloud className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm font-bold text-slate-900">Supabase Cloud Database</h3>
              </div>
              <button
                type="button"
                onClick={runScan}
                disabled={isScanning}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                <span>{isScanning ? 'Scanning...' : 'Re-Scan'}</span>
              </button>
            </div>

            {isScanning ? (
              <div className="flex items-center space-x-2 text-xs text-slate-500 py-2">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                <span>Checking Supabase products, order history & local backups...</span>
              </div>
            ) : scanResult?.supabaseReachable ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                  <div>
                    <p className="text-xs font-bold text-emerald-900">
                      Connected — {cloudCount} product(s) found in Supabase Cloud
                    </p>
                    <p className="text-[11px] text-emerald-700 mt-0.5">
                      Currently visible in app: {currentProducts.length} product(s)
                    </p>
                  </div>
                  {cloudCount > 0 && (
                    <button
                      type="button"
                      onClick={handleSyncCloudToLocal}
                      disabled={isSyncingCloud}
                      className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {isSyncingCloud ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Database className="w-3.5 h-3.5" />
                      )}
                      <span>Sync Cloud ({cloudCount})</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-1.5">
                <p className="text-xs font-bold text-amber-900">
                  Supabase direct connection unavailable right now
                </p>
                <p className="text-[11px] text-amber-800">
                  {scanResult?.supabaseError || 'Could not reach Supabase from this browser/network.'}
                </p>
                <p className="text-[11px] text-amber-900/90 pt-1">
                  Check <strong>supabase.com</strong> (make sure project is Active/Unpaused) or try switching Wi-Fi / Mobile Data and click <strong>Re-Scan</strong>.
                </p>
              </div>
            )}
          </div>

          {/* 2. Recoverable Products from Order & Stock History */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Missing Products Found in Orders & Backups ({recoverableCount})
              </h3>
              {recoverableCount > 0 && (
                <button
                  type="button"
                  onClick={handleRecoverSelected}
                  disabled={isRecovering || selectedIds.size === 0}
                  className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isRecovering ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )}
                  <span>Recover Selected ({selectedIds.size})</span>
                </button>
              )}
            </div>

            {recoverableCount === 0 ? (
              <p className="text-xs text-slate-500">
                No additional deleted products were found in order history or server backups.
                {scanResult && scanResult.localPackingHintIds.length > 0 && (
                  <span className="block mt-1 text-slate-600">
                    Browser packing cache has {scanResult.localPackingHintIds.length} product ID record(s).
                  </span>
                )}
              </p>
            ) : (
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {scanResult!.recoverableProducts.map((item, idx) => {
                  const key = item.id || `rec_${idx}`;
                  const checked = selectedIds.has(key);
                  return (
                    <label
                      key={key}
                      className="flex items-center justify-between p-3 hover:bg-slate-50 cursor-pointer gap-3"
                    >
                      <div className="flex items-center space-x-3 min-w-0">
                        <div
                          onClick={(e) => {
                            e.preventDefault();
                            toggleSelect(key);
                          }}
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                            checked ? 'bg-blue-600 border-blue-600 text-white' : 'border-slate-300 bg-white'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" />}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 truncate">{item.name}</p>
                          <p className="text-[11px] text-slate-500 truncate">
                            SKU: {item.sku || 'N/A'} • Brand: {item.brand || 'General'} • Source: {item._recoverySource}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-bold text-slate-700 shrink-0">
                        {formatINR(Number(item.wholesalePricePiece || 0))}/pc
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. Offline Backup & Restore (JSON) */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3 bg-slate-50/70">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Catalogue Backup & Restore (JSON)</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Download a permanent copy of your products anytime, or restore from a saved JSON backup file.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleDownloadBackup}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Backup ({Math.max(currentProducts.length, cloudCount)})</span>
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportBackupFile}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isImporting}
                className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-xs font-bold flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
              >
                {isImporting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>{isImporting ? 'Restoring...' : 'Restore From Backup JSON'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
