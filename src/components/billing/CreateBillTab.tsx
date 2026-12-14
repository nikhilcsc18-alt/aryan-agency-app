import React, { useMemo, useState } from 'react';
import {
  Search,
  Plus,
  Trash2,
  UserPlus,
  Printer,
  Check,
  AlertTriangle,
  Receipt
} from 'lucide-react';
import { Product, Retailer } from '../../types';
import { formatINR, formatINRDecimals } from '../../lib/api';

export interface BillDraftItem {
  productId: string;
  sku: string;
  productName: string;
  brand: string;
  hsnCode: string;
  piecesPerCase: number;
  availCases: number;
  availLoosePcs: number;
  cases: number;
  loosePcs: number;
  unitPrice: number;
  mrp: number;
  wholesalePricePiece: number;
  discountPercentage: number;
  gstRate: number;
}

interface CreateBillTabProps {
  products: Product[];
  retailers: Retailer[];
  existingOrdersCount: number;
  preselectedRetailerId?: string;
  onOpenNewPartyModal: () => void;
  onSubmitInvoice: (payload: any, openPrintAfter: boolean) => Promise<boolean>;
}

export const CreateBillTab: React.FC<CreateBillTabProps> = ({
  products,
  retailers,
  existingOrdersCount,
  preselectedRetailerId,
  onOpenNewPartyModal,
  onSubmitInvoice
}) => {
  const todayStr = new Date().toISOString().split('T')[0];
  const defaultDueStr = new Date(Date.now() + 15 * 86400000).toISOString().split('T')[0];
  const defaultInvoiceNo = `INV-${new Date().getFullYear()}-${String(existingOrdersCount + 1001).padStart(4, '0')}`;

  const [isWalkIn, setIsWalkIn] = useState(false);
  const [selectedRetailerId, setSelectedRetailerId] = useState<string>(preselectedRetailerId || '');
  const [walkInName, setWalkInName] = useState('Cash Customer');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [partySearch, setPartySearch] = useState('');

  const [invoiceNumber, setInvoiceNumber] = useState(defaultInvoiceNo);
  const [invoiceDate, setInvoiceDate] = useState(todayStr);
  const [dueDate, setDueDate] = useState(defaultDueStr);
  const [isInterstate, setIsInterstate] = useState(false);
  const [priceMode, setPriceMode] = useState<'wholesale' | 'mrp'>('wholesale');

  const [itemSearch, setItemSearch] = useState('');
  const [items, setItems] = useState<BillDraftItem[]>([]);

  const [additionalDiscount, setAdditionalDiscount] = useState<number>(0);
  const [deliveryCharge, setDeliveryCharge] = useState<number>(0);
  const [roundOffEnabled, setRoundOffEnabled] = useState(true);
  const [amountPaid, setAmountPaid] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<'cash' | 'upi' | 'bank_transfer' | 'cheque' | 'credit'>('cash');
  const [transactionRef, setTransactionRef] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const selectedRetailer = useMemo(
    () => retailers.find(r => r.id === selectedRetailerId),
    [retailers, selectedRetailerId]
  );

  const filteredRetailers = useMemo(() => {
    const q = partySearch.trim().toLowerCase();
    if (!q) return retailers;
    return retailers.filter(
      r =>
        r.storeName.toLowerCase().includes(q) ||
        r.ownerName.toLowerCase().includes(q) ||
        r.phone.toLowerCase().includes(q) ||
        (r.beatName || '').toLowerCase().includes(q)
    );
  }, [retailers, partySearch]);

  const matchingProducts = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return products.slice(0, 8);
    return products
      .filter(
        p =>
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.brand || '').toLowerCase().includes(q) ||
          (p.barcode || '').toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [products, itemSearch]);

  const addProductLine = (product: Product) => {
    setFormError(null);
    const existing = items.find(i => i.productId === product.id);
    if (existing) {
      setItems(prev =>
        prev.map(i => (i.productId === product.id ? { ...i, cases: i.cases + 1 } : i))
      );
    } else {
      const rate = priceMode === 'mrp' ? product.mrpPiece : product.wholesalePricePiece;
      const defaultCases = product.currentStockCases > 0 ? 1 : 0;
      const defaultLoose = defaultCases === 0 ? 1 : 0;
      setItems(prev => [
        ...prev,
        {
          productId: product.id,
          sku: product.sku,
          productName: product.name,
          brand: product.brand,
          hsnCode: product.hsnCode || '19053100',
          piecesPerCase: Math.max(1, product.piecesPerCase || 24),
          availCases: product.currentStockCases || 0,
          availLoosePcs: product.currentStockLoosePcs || 0,
          cases: defaultCases,
          loosePcs: defaultLoose,
          unitPrice: rate,
          mrp: product.mrpPiece,
          wholesalePricePiece: product.wholesalePricePiece,
          discountPercentage: 0,
          gstRate: product.gstRate ?? 18
        }
      ]);
    }
    setItemSearch('');
  };

  const updateLine = (productId: string, patch: Partial<BillDraftItem>) => {
    setItems(prev => prev.map(i => (i.productId === productId ? { ...i, ...patch } : i)));
  };

  const removeLine = (productId: string) => {
    setItems(prev => prev.filter(i => i.productId !== productId));
  };

  const handlePriceModeChange = (mode: 'wholesale' | 'mrp') => {
    setPriceMode(mode);
    setItems(prev =>
      prev.map(i => ({
        ...i,
        unitPrice: mode === 'mrp' ? i.mrp : i.wholesalePricePiece
      }))
    );
  };

  const totals = useMemo(() => {
    let subtotal = 0;
    let itemDiscount = 0;
    let taxable = 0;
    let tax = 0;
    let totalPieces = 0;

    const lineCalcs = items.map(item => {
      const pcs = (Math.max(0, item.cases) * item.piecesPerCase) + Math.max(0, item.loosePcs);
      const gross = pcs * Math.max(0, item.unitPrice);
      const disc = (gross * Math.max(0, Math.min(100, item.discountPercentage))) / 100;
      const net = Math.max(0, gross - disc);
      const lineTaxable = net / (1 + item.gstRate / 100);
      const lineTax = net - lineTaxable;

      const availPcs = (item.availCases * item.piecesPerCase) + item.availLoosePcs;
      const exceedsStock = pcs > availPcs;

      subtotal += gross;
      itemDiscount += disc;
      taxable += lineTaxable;
      tax += lineTax;
      totalPieces += pcs;

      return { productId: item.productId, pcs, gross, disc, net, lineTaxable, lineTax, exceedsStock, availPcs };
    });

    const totalDiscount = itemDiscount + Math.max(0, additionalDiscount);
    const rawNet = Math.max(0, subtotal - totalDiscount + Math.max(0, deliveryCharge));
    const grandTotal = roundOffEnabled ? Math.round(rawNet) : +rawNet.toFixed(2);
    const roundOff = +(grandTotal - rawNet).toFixed(2);
    const paidVal = Math.max(0, Math.min(grandTotal, Number(amountPaid) || 0));
    const balanceDue = Math.max(0, +(grandTotal - paidVal).toFixed(2));

    return {
      lineCalcs,
      subtotal,
      totalDiscount,
      taxable,
      tax,
      totalPieces,
      grandTotal,
      roundOff,
      paidVal,
      balanceDue
    };
  }, [items, additionalDiscount, deliveryCharge, roundOffEnabled, amountPaid]);

  const resetForm = () => {
    setItems([]);
    setAdditionalDiscount(0);
    setDeliveryCharge(0);
    setAmountPaid('');
    setTransactionRef('');
    setNotes('');
    setFormError(null);
    setInvoiceNumber(`INV-${new Date().getFullYear()}-${String(existingOrdersCount + 1002).padStart(4, '0')}`);
  };

  const handleSave = async (openPrintAfter: boolean) => {
    setFormError(null);
    if (!isWalkIn && !selectedRetailerId) {
      setFormError('Please select a Party / Retailer or switch to Walk-in Cash Sale.');
      return;
    }
    const validItems = items.filter(i => (i.cases * i.piecesPerCase) + i.loosePcs > 0);
    if (validItems.length === 0) {
      setFormError('Add at least one product with quantity greater than 0.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        invoiceNumber,
        invoiceDate,
        dueDate,
        isInterstate,
        retailerId: isWalkIn ? 'walkin_cash' : selectedRetailerId,
        retailerName: isWalkIn ? (walkInName.trim() || 'Walk-in Cash Customer') : selectedRetailer?.storeName,
        retailerPhone: isWalkIn ? walkInPhone.trim() : selectedRetailer?.phone,
        retailerAddress: isWalkIn ? 'Counter Cash Sale' : selectedRetailer?.address,
        retailerGstin: isWalkIn ? undefined : selectedRetailer?.gstin,
        beatName: isWalkIn ? 'Counter Sale' : selectedRetailer?.beatName,
        items: validItems.map(i => ({
          productId: i.productId,
          sku: i.sku,
          productName: i.productName,
          brand: i.brand,
          hsnCode: i.hsnCode,
          cases: i.cases,
          loosePcs: i.loosePcs,
          unitPrice: i.unitPrice,
          discountPercentage: i.discountPercentage,
          gstRate: i.gstRate
        })),
        additionalDiscount,
        deliveryCharge,
        roundOffEnabled,
        amountPaid: isWalkIn && amountPaid === '' ? totals.grandTotal : totals.paidVal,
        paymentMode: isWalkIn && paymentMode === 'credit' ? 'cash' : paymentMode,
        transactionRef: transactionRef.trim() || undefined,
        notes: notes.trim() || undefined
      };

      const ok = await onSubmitInvoice(payload, openPrintAfter);
      if (ok) {
        resetForm();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {formError && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 px-4 py-2.5 rounded-lg text-xs font-medium flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>{formError}</span>
        </div>
      )}

      {/* Top Row: Party Selector + Bill Metadata */}
      <div className="bg-white border border-slate-200 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200 grid grid-cols-1 lg:grid-cols-12">
        {/* Party Selection (7 cols) */}
        <div className="p-4 lg:col-span-7 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Bill To (Party)
              </span>
              <div className="inline-flex border border-slate-200 rounded-md overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => setIsWalkIn(false)}
                  className={`px-2.5 py-1 font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    !isWalkIn ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  Registered Party
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsWalkIn(true);
                    setPaymentMode('cash');
                  }}
                  className={`px-2.5 py-1 font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    isWalkIn ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  Walk-in Cash
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenNewPartyModal}
              className="text-xs font-semibold text-blue-700 hover:text-blue-900 flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>+ New Party</span>
            </button>
          </div>

          {!isWalkIn ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={partySearch}
                    onChange={e => setPartySearch(e.target.value)}
                    placeholder="Filter party by name, phone, beat..."
                    className="w-full pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-md focus:outline-none focus:border-slate-900"
                  />
                </div>
                <select
                  value={selectedRetailerId}
                  onChange={e => setSelectedRetailerId(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  <option value="">-- Select Party / Retailer ({filteredRetailers.length}) --</option>
                  {filteredRetailers.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.storeName} {r.currentOutstanding > 0 ? `(Due: ${formatINR(r.currentOutstanding)})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {selectedRetailer && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pt-2 border-t border-slate-100 text-xs text-slate-600">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-semibold text-slate-900">{selectedRetailer.storeName}</span>
                    <span>·</span>
                    <span>{selectedRetailer.phone}</span>
                    {selectedRetailer.gstin && (
                      <>
                        <span>·</span>
                        <span className="font-mono text-slate-700">GSTIN: {selectedRetailer.gstin}</span>
                      </>
                    )}
                    <span>·</span>
                    <span>{selectedRetailer.beatName}</span>
                  </div>
                  <div className="font-mono tabular-nums text-xs">
                    <span className="text-slate-500">Ledger Balance: </span>
                    <span className={selectedRetailer.currentOutstanding > 0 ? 'font-bold text-rose-700' : 'font-bold text-emerald-700'}>
                      {formatINR(selectedRetailer.currentOutstanding)}
                    </span>
                    <span className="text-slate-400"> / Limit {formatINR(selectedRetailer.creditLimit)}</span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Customer Name</label>
                <input
                  type="text"
                  value={walkInName}
                  onChange={e => setWalkInName(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Phone (Optional)</label>
                <input
                  type="text"
                  value={walkInPhone}
                  onChange={e => setWalkInPhone(e.target.value)}
                  placeholder="+91 98..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
                />
              </div>
            </div>
          )}
        </div>

        {/* Invoice Metadata (5 cols) */}
        <div className="p-4 lg:col-span-5 grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Invoice Number</label>
            <input
              type="text"
              value={invoiceNumber}
              onChange={e => setInvoiceNumber(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono font-semibold border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Invoice Date</label>
            <input
              type="date"
              value={invoiceDate}
              onChange={e => setInvoiceDate(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Due Date</label>
            <input
              type="date"
              value={dueDate}
              onChange={e => setDueDate(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">GST & Price Mode</label>
            <div className="flex gap-1.5">
              <select
                value={isInterstate ? 'igst' : 'cgst'}
                onChange={e => setIsInterstate(e.target.value === 'igst')}
                className="w-1/2 px-2 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
              >
                <option value="cgst">CGST+SGST</option>
                <option value="igst">IGST</option>
              </select>
              <select
                value={priceMode}
                onChange={e => handlePriceModeChange(e.target.value as 'wholesale' | 'mrp')}
                className="w-1/2 px-2 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
              >
                <option value="wholesale">Wholesale</option>
                <option value="mrp">MRP</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Live Inventory Quick-Add Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Add Items from Live Inventory</h3>
            <p className="text-xs text-slate-500">
              Search by SKU, Product Name, Brand, or Barcode — billing auto-deducts warehouse stock.
            </p>
          </div>
          <div className="relative w-full sm:w-96">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={itemSearch}
              onChange={e => setItemSearch(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && matchingProducts.length > 0) {
                  e.preventDefault();
                  addProductLine(matchingProducts[0]);
                }
              }}
              placeholder="Search SKU, product name or scan barcode..."
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
            />
          </div>
        </div>

        {/* Product Quick-Pick Strip */}
        {products.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-md">
            No products found in inventory catalog. Add products under Products & Schemes first.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 max-h-48 overflow-y-auto pr-1">
            {matchingProducts.map(product => {
              const outOfStock = (product.currentStockCases || 0) <= 0 && (product.currentStockLoosePcs || 0) <= 0;
              const isAdded = items.some(i => i.productId === product.id);
              return (
                <button
                  key={product.id}
                  type="button"
                  onClick={() => addProductLine(product)}
                  className={`text-left px-3 py-2 rounded-md border transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                    isAdded
                      ? 'border-blue-500 bg-blue-50/40'
                      : 'border-slate-200 hover:border-slate-400 bg-white'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 truncate">{product.name}</div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
                      {product.sku} · {formatINRDecimals(priceMode === 'mrp' ? product.mrpPiece : product.wholesalePricePiece)}/pc
                    </div>
                    <div className={`text-[11px] font-medium tabular-nums ${outOfStock ? 'text-rose-700' : 'text-emerald-700'}`}>
                      Stock: {product.currentStockCases} cs {product.currentStockLoosePcs > 0 ? `+ ${product.currentStockLoosePcs} pcs` : ''}
                    </div>
                  </div>
                  <span className="shrink-0 w-6 h-6 rounded border border-slate-200 flex items-center justify-center text-slate-700">
                    {isAdded ? <Check className="w-3.5 h-3.5 text-blue-600" /> : <Plus className="w-3.5 h-3.5" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Line Items Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                <th className="py-2.5 px-3 w-8 text-center">#</th>
                <th className="py-2.5 px-3 min-w-[210px]">Item & Live Stock</th>
                <th className="py-2.5 px-2 w-24 text-right">Cases</th>
                <th className="py-2.5 px-2 w-24 text-right">Loose Pcs</th>
                <th className="py-2.5 px-2 w-20 text-right">Total Pcs</th>
                <th className="py-2.5 px-2 w-28 text-right">Rate (₹/pc)</th>
                <th className="py-2.5 px-2 w-20 text-right">Disc %</th>
                <th className="py-2.5 px-2 w-20 text-right">GST %</th>
                <th className="py-2.5 px-3 w-28 text-right">Line Total</th>
                <th className="py-2.5 px-2 w-10"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-500">
                    <Receipt className="w-6 h-6 text-slate-300 mx-auto mb-1.5" />
                    <div className="font-medium text-slate-700">No items added to this bill yet</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Click any product above or scan a barcode to start building your GST invoice.
                    </div>
                  </td>
                </tr>
              ) : (
                items.map((item, idx) => {
                  const calc = totals.lineCalcs[idx];
                  return (
                    <tr key={item.productId} className="hover:bg-slate-50/70">
                      <td className="py-2 px-3 text-center font-mono text-slate-400 tabular-nums">{idx + 1}</td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900">{item.productName}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {item.sku} · 1 cs = {item.piecesPerCase} pcs · Avail: {item.availCases} cs {item.availLoosePcs > 0 ? `+ ${item.availLoosePcs} pcs` : ''}
                        </div>
                        {calc.exceedsStock && (
                          <div className="text-[11px] font-semibold text-amber-700 mt-0.5">
                            Warning: Qty ({calc.pcs} pcs) exceeds current stock ({calc.availPcs} pcs)
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="number"
                          min={0}
                          value={item.cases}
                          onChange={e => updateLine(item.productId, { cases: Math.max(0, Number(e.target.value) || 0) })}
                          className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded text-xs"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="number"
                          min={0}
                          value={item.loosePcs}
                          onChange={e => updateLine(item.productId, { loosePcs: Math.max(0, Number(e.target.value) || 0) })}
                          className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded text-xs"
                        />
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-slate-700">
                        {calc.pcs}
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={item.unitPrice}
                          onChange={e => updateLine(item.productId, { unitPrice: Math.max(0, Number(e.target.value) || 0) })}
                          className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded text-xs"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step="0.5"
                          value={item.discountPercentage}
                          onChange={e => updateLine(item.productId, { discountPercentage: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                          className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded text-xs"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <select
                          value={item.gstRate}
                          onChange={e => updateLine(item.productId, { gstRate: Number(e.target.value) })}
                          className="w-full px-1.5 py-1 text-right font-mono tabular-nums border border-slate-300 rounded text-xs bg-white"
                        >
                          <option value={0}>0%</option>
                          <option value={5}>5%</option>
                          <option value={12}>12%</option>
                          <option value={18}>18%</option>
                          <option value={28}>28%</option>
                        </select>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                        {formatINRDecimals(calc.net)}
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => removeLine(item.productId)}
                          className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                          title="Remove item"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Summary & Settlement Footer */}
        <div className="border-t border-slate-200 bg-slate-50/60 p-4 grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Extra Charges, Notes, Payment Details */}
          <div className="lg:col-span-7 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Additional Discount (₹)</label>
                <input
                  type="number"
                  min={0}
                  value={additionalDiscount}
                  onChange={e => setAdditionalDiscount(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Delivery / Freight (₹)</label>
                <input
                  type="number"
                  min={0}
                  value={deliveryCharge}
                  onChange={e => setDeliveryCharge(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div className="flex items-end pb-1.5">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={roundOffEnabled}
                    onChange={e => setRoundOffEnabled(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Auto Round-Off</span>
                </label>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-medium text-slate-600">Amount Received (₹)</label>
                  <button
                    type="button"
                    onClick={() => setAmountPaid(String(totals.grandTotal))}
                    className="text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
                  >
                    Full Paid
                  </button>
                </div>
                <input
                  type="number"
                  min={0}
                  max={totals.grandTotal}
                  value={amountPaid}
                  onChange={e => setAmountPaid(e.target.value)}
                  placeholder="0 (Credit)"
                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Payment Mode</label>
                <select
                  value={paymentMode}
                  onChange={e => setPaymentMode(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI / QR</option>
                  <option value="bank_transfer">Bank Transfer / NEFT</option>
                  <option value="cheque">Cheque</option>
                  {!isWalkIn && <option value="credit">Full Credit (Udhaar)</option>}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">UTR / Ref No (Optional)</label>
                <input
                  type="text"
                  value={transactionRef}
                  onChange={e => setTransactionRef(e.target.value)}
                  placeholder="UPI / Cheque ref"
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Invoice Remarks / Transport Notes</label>
              <input
                type="text"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="Vehicle no, delivery note, or terms..."
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              />
            </div>
          </div>

          {/* Right: Financial Totals & Save Buttons */}
          <div className="lg:col-span-5 flex flex-col justify-between space-y-3 border-t lg:border-t-0 lg:border-l border-slate-200 pt-4 lg:pt-0 lg:pl-6">
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal ({items.length} items · {totals.totalPieces} pcs)</span>
                <span className="font-mono tabular-nums">{formatINRDecimals(totals.subtotal)}</span>
              </div>
              {totals.totalDiscount > 0 && (
                <div className="flex justify-between text-blue-700">
                  <span>Total Discount</span>
                  <span className="font-mono tabular-nums">-{formatINRDecimals(totals.totalDiscount)}</span>
                </div>
              )}
              <div className="flex justify-between text-slate-600">
                <span>Taxable Value</span>
                <span className="font-mono tabular-nums">{formatINRDecimals(totals.taxable)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>{isInterstate ? 'IGST (Inter-State)' : 'CGST + SGST'}</span>
                <span className="font-mono tabular-nums">{formatINRDecimals(totals.tax)}</span>
              </div>
              {deliveryCharge > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Delivery / Freight</span>
                  <span className="font-mono tabular-nums">+{formatINRDecimals(deliveryCharge)}</span>
                </div>
              )}
              {totals.roundOff !== 0 && (
                <div className="flex justify-between text-slate-500">
                  <span>Round Off</span>
                  <span className="font-mono tabular-nums">
                    {totals.roundOff > 0 ? `+${totals.roundOff.toFixed(2)}` : totals.roundOff.toFixed(2)}
                  </span>
                </div>
              )}
              <div className="pt-2 mt-1 border-t border-slate-300 flex justify-between items-baseline">
                <span className="text-sm font-bold text-slate-900">Grand Total</span>
                <span className="text-lg font-bold font-mono tabular-nums text-slate-950">
                  {formatINR(totals.grandTotal)}
                </span>
              </div>
              <div className="flex justify-between text-emerald-700 font-medium">
                <span>Received Now</span>
                <span className="font-mono tabular-nums">{formatINR(totals.paidVal)}</span>
              </div>
              <div className="flex justify-between font-bold text-rose-700">
                <span>Balance Added to Party Ledger</span>
                <span className="font-mono tabular-nums">{formatINR(totals.balanceDue)}</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                type="button"
                disabled={submitting || items.length === 0}
                onClick={() => handleSave(true)}
                className="flex-1 py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Printer className="w-4 h-4 shrink-0" />
                <span>{submitting ? 'Saving Bill...' : 'Save & Print GST Bill'}</span>
              </button>
              <button
                type="button"
                disabled={submitting || items.length === 0}
                onClick={() => handleSave(false)}
                className="py-2.5 px-3.5 bg-white hover:bg-slate-100 disabled:opacity-50 border border-slate-300 text-slate-800 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                Save & New
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
