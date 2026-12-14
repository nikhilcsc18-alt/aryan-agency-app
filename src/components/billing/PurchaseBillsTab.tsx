import React, { useMemo, useState } from 'react';
import {
  Plus,
  Search,
  Trash2,
  Truck,
  Check,
  AlertTriangle
} from 'lucide-react';
import { Product, PurchaseBill } from '../../types';
import { formatINR, formatINRDecimals } from '../../lib/api';

interface PurchaseDraftItem {
  productId: string;
  sku: string;
  productName: string;
  piecesPerCase: number;
  cases: number;
  loosePcs: number;
  purchaseRatePiece: number;
  gstRate: number;
  batchNumber: string;
  expiryDate: string;
}

interface PurchaseBillsTabProps {
  products: Product[];
  purchaseBills: PurchaseBill[];
  onCreatePurchaseBill: (payload: any) => Promise<boolean>;
}

export const PurchaseBillsTab: React.FC<PurchaseBillsTabProps> = ({
  products,
  purchaseBills,
  onCreatePurchaseBill
}) => {
  const [mode, setMode] = useState<'list' | 'create'>('list');
  const [search, setSearch] = useState('');

  // Create form state
  const todayStr = new Date().toISOString().split('T')[0];
  const defaultExpiry = new Date(Date.now() + 180 * 86400000).toISOString().split('T')[0];

  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierGstin, setSupplierGstin] = useState('');
  const [billNumber, setBillNumber] = useState(`PUR-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`);
  const [billDate, setBillDate] = useState(todayStr);
  const [amountPaid, setAmountPaid] = useState('');
  const [paymentMode, setPaymentMode] = useState<'bank_transfer' | 'cash' | 'upi' | 'cheque' | 'credit'>('bank_transfer');
  const [notes, setNotes] = useState('');
  const [itemSearch, setItemSearch] = useState('');
  const [items, setItems] = useState<PurchaseDraftItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const matchingProducts = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return products.slice(0, 8);
    return products
      .filter(
        p =>
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.brand || '').toLowerCase().includes(q)
      )
      .slice(0, 10);
  }, [products, itemSearch]);

  const addProduct = (product: Product) => {
    setError(null);
    if (items.some(i => i.productId === product.id)) {
      setItems(prev => prev.map(i => (i.productId === product.id ? { ...i, cases: i.cases + 1 } : i)));
      return;
    }
    const defaultPurchaseRate = +(product.wholesalePricePiece * 0.88).toFixed(2);
    setItems(prev => [
      ...prev,
      {
        productId: product.id,
        sku: product.sku,
        productName: product.name,
        piecesPerCase: Math.max(1, product.piecesPerCase || 24),
        cases: 5,
        loosePcs: 0,
        purchaseRatePiece: defaultPurchaseRate > 0 ? defaultPurchaseRate : product.wholesalePricePiece,
        gstRate: product.gstRate ?? 18,
        batchNumber: `B${new Date().getFullYear().toString().slice(-2)}${String(new Date().getMonth() + 1).padStart(2, '0')}-${Math.floor(10 + Math.random() * 89)}`,
        expiryDate: defaultExpiry
      }
    ]);
    setItemSearch('');
  };

  const updateItem = (productId: string, patch: Partial<PurchaseDraftItem>) => {
    setItems(prev => prev.map(i => (i.productId === productId ? { ...i, ...patch } : i)));
  };

  const removeItem = (productId: string) => {
    setItems(prev => prev.filter(i => i.productId !== productId));
  };

  const totals = useMemo(() => {
    let grand = 0;
    let totalPieces = 0;
    items.forEach(item => {
      const pcs = (Math.max(0, item.cases) * item.piecesPerCase) + Math.max(0, item.loosePcs);
      totalPieces += pcs;
      grand += pcs * Math.max(0, item.purchaseRatePiece);
    });
    const grandTotal = Math.round(grand);
    const paid = Math.max(0, Math.min(grandTotal, Number(amountPaid) || 0));
    return { grandTotal, totalPieces, paid, balanceDue: Math.max(0, grandTotal - paid) };
  }, [items, amountPaid]);

  const handleSave = async () => {
    setError(null);
    if (!supplierName.trim()) {
      setError('Enter Supplier / Company Name.');
      return;
    }
    const valid = items.filter(i => (i.cases * i.piecesPerCase) + i.loosePcs > 0);
    if (valid.length === 0) {
      setError('Add at least one item to inward into stock.');
      return;
    }

    setSubmitting(true);
    try {
      const ok = await onCreatePurchaseBill({
        supplierName: supplierName.trim(),
        supplierPhone: supplierPhone.trim() || undefined,
        supplierGstin: supplierGstin.trim() || undefined,
        billNumber: billNumber.trim(),
        billDate,
        items: valid,
        amountPaid: totals.paid,
        paymentMode,
        notes: notes.trim() || undefined
      });
      if (ok) {
        setSupplierName('');
        setSupplierPhone('');
        setSupplierGstin('');
        setItems([]);
        setAmountPaid('');
        setNotes('');
        setBillNumber(`PUR-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`);
        setMode('list');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const filteredBills = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return purchaseBills;
    return purchaseBills.filter(
      b =>
        b.supplierName.toLowerCase().includes(q) ||
        b.billNumber.toLowerCase().includes(q) ||
        (b.supplierGstin || '').toLowerCase().includes(q)
    );
  }, [purchaseBills, search]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex border border-slate-200 rounded-md overflow-hidden text-xs bg-white">
          <button
            type="button"
            onClick={() => setMode('list')}
            className={`px-3 py-1.5 font-semibold whitespace-nowrap cursor-pointer ${
              mode === 'list' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            Purchase Register ({purchaseBills.length})
          </button>
          <button
            type="button"
            onClick={() => setMode('create')}
            className={`px-3 py-1.5 font-semibold whitespace-nowrap cursor-pointer ${
              mode === 'create' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            + Record Purchase Bill (Stock In)
          </button>
        </div>

        {mode === 'list' && (
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search supplier or bill no..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
            />
          </div>
        )}
      </div>

      {mode === 'list' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                  <th className="py-2.5 px-4">Purchase Bill / Date</th>
                  <th className="py-2.5 px-3">Supplier / Company</th>
                  <th className="py-2.5 px-3 text-right">Stock Added</th>
                  <th className="py-2.5 px-3 text-right">Bill Total</th>
                  <th className="py-2.5 px-3 text-right">Paid</th>
                  <th className="py-2.5 px-3 text-right">Payable</th>
                  <th className="py-2.5 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredBills.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-500">
                      <Truck className="w-6 h-6 text-slate-300 mx-auto mb-1.5" />
                      <div className="font-medium text-slate-700">No purchase bills recorded yet</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Record a supplier purchase bill to automatically add stock batches into live inventory.
                      </div>
                      <button
                        type="button"
                        onClick={() => setMode('create')}
                        className="mt-3 px-3 py-1.5 bg-slate-900 text-white text-xs font-semibold rounded-md cursor-pointer"
                      >
                        + Record First Purchase Bill
                      </button>
                    </td>
                  </tr>
                ) : (
                  filteredBills.map(bill => {
                    const totalCases = bill.items.reduce((s, i) => s + (i.cases || 0), 0);
                    return (
                      <tr key={bill.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <div className="font-mono font-semibold text-slate-900">{bill.billNumber}</div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {new Date(bill.billDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">{bill.supplierName}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {bill.supplierGstin || bill.supplierPhone || 'Direct Supplier'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700 font-medium">
                          +{totalCases} cs ({bill.items.length} SKUs)
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                          {formatINR(bill.grandTotal)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                          {formatINR(bill.amountPaid)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-amber-700">
                          {formatINR(bill.balanceDue)}
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`font-semibold capitalize ${
                              bill.paymentStatus === 'paid'
                                ? 'text-emerald-700'
                                : bill.paymentStatus === 'partial'
                                ? 'text-amber-700'
                                : 'text-rose-700'
                            }`}
                          >
                            {bill.paymentStatus}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-800 px-3.5 py-2 rounded-md text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Supplier Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="lg:col-span-2">
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Supplier / Company Name *</label>
              <input
                type="text"
                value={supplierName}
                onChange={e => setSupplierName(e.target.value)}
                placeholder="e.g. Parle Agro Depot / Super Stockist"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Supplier GSTIN</label>
              <input
                type="text"
                value={supplierGstin}
                onChange={e => setSupplierGstin(e.target.value.toUpperCase())}
                placeholder="09AAB..."
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Supplier Bill No</label>
              <input
                type="text"
                value={billNumber}
                onChange={e => setBillNumber(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono font-semibold border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Bill Date</label>
              <input
                type="date"
                value={billDate}
                onChange={e => setBillDate(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
          </div>

          {/* Quick Pick Products to Inward */}
          <div className="border-t border-slate-200 pt-3 space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800">Select Products to Add to Warehouse Stock</span>
              <div className="relative w-full sm:w-72">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={itemSearch}
                  onChange={e => setItemSearch(e.target.value)}
                  placeholder="Search catalog SKU or product..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 max-h-40 overflow-y-auto">
              {matchingProducts.map(p => {
                const added = items.some(i => i.productId === p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => addProduct(p)}
                    className={`text-left px-3 py-2 rounded-md border text-xs flex items-center justify-between gap-2 cursor-pointer ${
                      added ? 'border-emerald-500 bg-emerald-50/40' : 'border-slate-200 hover:border-slate-400'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 truncate">{p.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono truncate">
                        {p.sku} · Stock: {p.currentStockCases} cs
                      </div>
                    </div>
                    {added ? <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" /> : <Plus className="w-3.5 h-3.5 text-slate-600 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Purchase Line Items */}
          {items.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-600">
                    <th className="py-2 px-3">Product</th>
                    <th className="py-2 px-2 w-24">Batch No</th>
                    <th className="py-2 px-2 w-32">Expiry</th>
                    <th className="py-2 px-2 w-20 text-right">Cases</th>
                    <th className="py-2 px-2 w-20 text-right">Loose</th>
                    <th className="py-2 px-2 w-24 text-right">Buy Rate (₹/pc)</th>
                    <th className="py-2 px-3 w-24 text-right">Total (₹)</th>
                    <th className="py-2 px-2 w-8"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {items.map(item => {
                    const pcs = (item.cases * item.piecesPerCase) + item.loosePcs;
                    const lineTotal = pcs * item.purchaseRatePiece;
                    return (
                      <tr key={item.productId}>
                        <td className="py-2 px-3">
                          <div className="font-semibold text-slate-900">{item.productName}</div>
                          <div className="text-[11px] text-slate-500 font-mono">{item.sku} · {pcs} pcs</div>
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="text"
                            value={item.batchNumber}
                            onChange={e => updateItem(item.productId, { batchNumber: e.target.value })}
                            className="w-full px-2 py-1 text-xs font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="date"
                            value={item.expiryDate}
                            onChange={e => updateItem(item.productId, { expiryDate: e.target.value })}
                            className="w-full px-1.5 py-1 text-xs font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="number"
                            min={0}
                            value={item.cases}
                            onChange={e => updateItem(item.productId, { cases: Math.max(0, Number(e.target.value) || 0) })}
                            className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="number"
                            min={0}
                            value={item.loosePcs}
                            onChange={e => updateItem(item.productId, { loosePcs: Math.max(0, Number(e.target.value) || 0) })}
                            className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={item.purchaseRatePiece}
                            onChange={e => updateItem(item.productId, { purchaseRatePiece: Math.max(0, Number(e.target.value) || 0) })}
                            className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                          {formatINRDecimals(lineTotal)}
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => removeItem(item.productId)}
                            className="text-slate-400 hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Footer Settlement */}
          <div className="pt-3 border-t border-slate-200 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 flex-1">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Amount Paid to Supplier (₹)</label>
                <input
                  type="number"
                  min={0}
                  value={amountPaid}
                  onChange={e => setAmountPaid(e.target.value)}
                  placeholder="0"
                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Payment Mode</label>
                <select
                  value={paymentMode}
                  onChange={e => setPaymentMode(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="bank_transfer">Bank Transfer / NEFT</option>
                  <option value="upi">UPI</option>
                  <option value="cash">Cash</option>
                  <option value="cheque">Cheque</option>
                  <option value="credit">Supplier Credit</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Notes</label>
                <input
                  type="text"
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="LR No / Transport..."
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="flex items-center gap-4 shrink-0">
              <div className="text-right">
                <div className="text-[11px] text-slate-500">Purchase Total ({totals.totalPieces} pcs)</div>
                <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                  {formatINR(totals.grandTotal)}
                </div>
              </div>
              <button
                type="button"
                disabled={submitting || items.length === 0}
                onClick={handleSave}
                className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer"
              >
                {submitting ? 'Saving & Updating Stock...' : 'Save Purchase & Add Stock'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
