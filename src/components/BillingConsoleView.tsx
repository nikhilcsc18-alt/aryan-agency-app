import React, { useEffect, useMemo, useState } from 'react';
import {
  FilePlus2,
  Receipt,
  BookOpen,
  Boxes,
  Truck,
  IndianRupee,
  UserPlus,
  X,
  RefreshCw,
  Printer
} from 'lucide-react';
import {
  InventoryMovement,
  Order,
  PaymentMode,
  PaymentRecord,
  Product,
  PurchaseBill,
  Retailer,
  SalesReturn
} from '../types';
import { api, formatINR } from '../lib/api';
import { CreateBillTab } from './billing/CreateBillTab';
import { BillsRegisterTab } from './billing/BillsRegisterTab';
import { PartyLedgerTab } from './billing/PartyLedgerTab';
import { StockLinkTab } from './billing/StockLinkTab';
import { PurchaseBillsTab } from './billing/PurchaseBillsTab';

type BillingSubTab = 'create_bill' | 'bills_register' | 'party_ledger' | 'stock_link' | 'purchase_bills';

interface BillingConsoleViewProps {
  products: Product[];
  retailers: Retailer[];
  orders: Order[];
  payments: PaymentRecord[];
  inventoryLogs: InventoryMovement[];
  onRefreshAll: () => Promise<void>;
  onOpenInvoice: (order: Order) => void;
  onRecordPayment: (paymentData: any) => Promise<void>;
  onSaveRetailer: (retailerData: Partial<Retailer>) => Promise<void>;
  onInwardStock: (inwardData: any) => Promise<void>;
  onOutwardStock: (outwardData: any) => Promise<void>;
  onOpenPrintStudio?: () => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

export const BillingConsoleView: React.FC<BillingConsoleViewProps> = ({
  products,
  retailers,
  orders,
  payments,
  inventoryLogs,
  onRefreshAll,
  onOpenInvoice,
  onRecordPayment,
  onSaveRetailer,
  onInwardStock,
  onOutwardStock,
  onOpenPrintStudio,
  onNotify
}) => {
  const [activeSubTab, setActiveSubTab] = useState<BillingSubTab>('create_bill');
  const [purchaseBills, setPurchaseBills] = useState<PurchaseBill[]>([]);
  const [salesReturns, setSalesReturns] = useState<SalesReturn[]>([]);
  const [loadingBilling, setLoadingBilling] = useState(false);
  const [preselectedRetailerForBill, setPreselectedRetailerForBill] = useState<string | undefined>(undefined);

  // Payment In Modal state
  const [paymentModal, setPaymentModal] = useState<{
    open: boolean;
    retailerId: string;
    orderId?: string;
    orderNumber?: string;
    amount: string;
    paymentMode: PaymentMode;
    transactionRef: string;
    notes: string;
  }>({
    open: false,
    retailerId: '',
    amount: '',
    paymentMode: 'upi',
    transactionRef: '',
    notes: ''
  });
  const [savingPayment, setSavingPayment] = useState(false);

  // Sales Return / Credit Note Modal state
  const [returnModalOrder, setReturnModalOrder] = useState<Order | null>(null);
  const [returnQuantities, setReturnQuantities] = useState<Record<string, { cases: number; loosePcs: number }>>({});
  const [returnReason, setReturnReason] = useState('Damaged / Expired / Party Return');
  const [restockOnReturn, setRestockOnReturn] = useState(true);
  const [savingReturn, setSavingReturn] = useState(false);

  // Quick Add Party Modal state
  const [partyModalOpen, setPartyModalOpen] = useState(false);
  const [newParty, setNewParty] = useState({
    storeName: '',
    ownerName: '',
    phone: '',
    address: '',
    beatName: 'Utraula Retail Beat',
    gstin: '',
    creditLimit: '50000'
  });
  const [savingParty, setSavingParty] = useState(false);

  // Quick Stock Adjust Modal state
  const [stockModal, setStockModal] = useState<{
    open: boolean;
    type: 'in' | 'out';
    product: Product | null;
    cases: string;
    loosePcs: string;
    batchNumber: string;
    reason: string;
  }>({
    open: false,
    type: 'in',
    product: null,
    cases: '5',
    loosePcs: '0',
    batchNumber: '',
    reason: ''
  });
  const [savingStock, setSavingStock] = useState(false);

  const loadBillingExtra = async () => {
    setLoadingBilling(true);
    try {
      const summary = await api.getBillingSummary();
      setPurchaseBills(summary.purchaseBills || []);
      setSalesReturns(summary.salesReturns || []);
    } catch {
      // gracefully retain existing state
    } finally {
      setLoadingBilling(false);
    }
  };

  useEffect(() => {
    loadBillingExtra();
  }, []);

  const refreshEverything = async () => {
    await Promise.all([onRefreshAll(), loadBillingExtra()]);
  };

  // Top KPI figures (all real, live, zero hallucination)
  const kpis = useMemo(() => {
    const activeOrders = orders.filter(o => o.status !== 'cancelled');
    const totalSales = activeOrders.reduce((s, o) => s + (o.grandTotal || 0), 0);
    const totalReceivable = retailers.reduce((s, r) => s + Math.max(0, r.currentOutstanding || 0), 0);
    const partiesWithDue = retailers.filter(r => (r.currentOutstanding || 0) > 0).length;
    const totalCollected = payments
      .filter(p => p.status !== 'bounced')
      .reduce((s, p) => s + (p.amount || 0), 0);

    let stockValuation = 0;
    let lowStockCount = 0;
    products.forEach(p => {
      const ppc = Math.max(1, p.piecesPerCase || 24);
      const pcs = (Math.max(0, p.currentStockCases || 0) * ppc) + Math.max(0, p.currentStockLoosePcs || 0);
      stockValuation += pcs * (p.wholesalePricePiece || 0);
      if (pcs === 0 || (p.currentStockCases || 0) <= (p.reorderLevelCases || 5)) lowStockCount++;
    });

    return {
      totalSales,
      billsCount: activeOrders.length,
      totalReceivable,
      partiesWithDue,
      totalCollected,
      paymentsCount: payments.length,
      stockValuation,
      lowStockCount
    };
  }, [orders, retailers, payments, products]);

  // Handlers
  const handleCreateSalesInvoice = async (payload: any, openPrintAfter: boolean): Promise<boolean> => {
    try {
      const res = await api.createBillingSalesInvoice(payload);
      onNotify(
        `Bill ${res.order.invoiceNumber || res.order.orderNumber} saved — stock & party ledger updated.`,
        'success'
      );
      await refreshEverything();
      if (openPrintAfter) {
        onOpenInvoice(res.order);
      }
      return true;
    } catch (err: any) {
      onNotify(err?.message || 'Failed to save GST bill', 'error');
      return false;
    }
  };

  const handleCreatePurchaseBill = async (payload: any): Promise<boolean> => {
    try {
      const created = await api.createPurchaseBill(payload);
      onNotify(
        `Purchase bill ${created.billNumber} saved — warehouse stock updated.`,
        'success'
      );
      await refreshEverything();
      return true;
    } catch (err: any) {
      onNotify(err?.message || 'Failed to save purchase bill', 'error');
      return false;
    }
  };

  const openPaymentModal = (opts?: { retailer?: Retailer; order?: Order }) => {
    const ret = opts?.retailer || (opts?.order ? retailers.find(r => r.id === opts.order?.retailerId) : undefined);
    const defaultAmt = opts?.order
      ? String(Math.max(0, opts.order.outstandingAmount ?? (opts.order.grandTotal - opts.order.amountPaid)))
      : ret && ret.currentOutstanding > 0
      ? String(ret.currentOutstanding)
      : '';

    setPaymentModal({
      open: true,
      retailerId: ret?.id || opts?.order?.retailerId || '',
      orderId: opts?.order?.id,
      orderNumber: opts?.order?.invoiceNumber || opts?.order?.orderNumber,
      amount: defaultAmt,
      paymentMode: 'upi',
      transactionRef: '',
      notes: opts?.order ? `Payment against ${opts.order.invoiceNumber || opts.order.orderNumber}` : ''
    });
  };

  const submitPaymentIn = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(paymentModal.amount);
    if (!paymentModal.retailerId || !Number.isFinite(amt) || amt <= 0) {
      onNotify('Select a party and enter a valid payment amount.', 'error');
      return;
    }
    const party = retailers.find(r => r.id === paymentModal.retailerId);
    setSavingPayment(true);
    try {
      await onRecordPayment({
        retailerId: paymentModal.retailerId,
        retailerName: party?.storeName || 'Party',
        orderId: paymentModal.orderId || undefined,
        orderNumber: paymentModal.orderNumber || undefined,
        amount: amt,
        paymentMode: paymentModal.paymentMode,
        transactionRef: paymentModal.transactionRef.trim() || undefined,
        notes: paymentModal.notes.trim() || 'Recorded via Billing Console',
        collectedByRole: 'admin'
      });
      setPaymentModal(prev => ({ ...prev, open: false }));
      await loadBillingExtra();
    } finally {
      setSavingPayment(false);
    }
  };

  const openReturnModalForOrder = (order: Order) => {
    const initial: Record<string, { cases: number; loosePcs: number }> = {};
    (order.items || []).forEach(item => {
      initial[item.productId] = { cases: item.cases || 0, loosePcs: item.loosePcs || 0 };
    });
    setReturnQuantities(initial);
    setReturnReason('Goods returned by party');
    setRestockOnReturn(true);
    setReturnModalOrder(order);
  };

  const submitSalesReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnModalOrder) return;

    const returnItems = (returnModalOrder.items || [])
      .map(item => {
        const q = returnQuantities[item.productId] || { cases: 0, loosePcs: 0 };
        return {
          productId: item.productId,
          sku: item.sku,
          productName: item.productName,
          cases: Math.max(0, q.cases),
          loosePcs: Math.max(0, q.loosePcs),
          unitPrice: item.unitPricePiece ?? item.unitPrice,
          gstRate: item.gstRate
        };
      })
      .filter(i => i.cases > 0 || i.loosePcs > 0);

    if (returnItems.length === 0) {
      onNotify('Enter return quantity for at least one item.', 'error');
      return;
    }

    setSavingReturn(true);
    try {
      const created = await api.createSalesReturn({
        originalOrderId: returnModalOrder.id,
        originalOrderNumber: returnModalOrder.invoiceNumber || returnModalOrder.orderNumber,
        retailerId: returnModalOrder.retailerId,
        retailerName: returnModalOrder.retailerName,
        reason: returnReason,
        restockInventory: restockOnReturn,
        items: returnItems
      });
      onNotify(
        `Credit Note ${created.creditNoteNumber} issued (${formatINR(created.totalReturnAmount)}) — ledger${restockOnReturn ? ' & stock' : ''} updated.`,
        'success'
      );
      setReturnModalOrder(null);
      await refreshEverything();
    } catch (err: any) {
      onNotify(err?.message || 'Failed to record sales return', 'error');
    } finally {
      setSavingReturn(false);
    }
  };

  const submitQuickParty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newParty.storeName.trim() || !newParty.phone.trim()) {
      onNotify('Store Name and Phone are required.', 'error');
      return;
    }
    setSavingParty(true);
    try {
      await onSaveRetailer({
        storeName: newParty.storeName.trim(),
        ownerName: newParty.ownerName.trim() || newParty.storeName.trim(),
        phone: newParty.phone.trim(),
        address: newParty.address.trim() || 'Utraula Market',
        area: 'Utraula Central',
        beatName: newParty.beatName.trim() || 'Utraula Retail Beat',
        gstin: newParty.gstin.trim().toUpperCase() || undefined,
        creditLimit: Number(newParty.creditLimit) || 50000,
        creditDaysAllowed: 15,
        creditEnabled: true,
        status: 'active',
        verificationStatus: 'verified'
      });
      setPartyModalOpen(false);
      setNewParty({
        storeName: '',
        ownerName: '',
        phone: '',
        address: '',
        beatName: 'Utraula Retail Beat',
        gstin: '',
        creditLimit: '50000'
      });
    } finally {
      setSavingParty(false);
    }
  };

  const submitQuickStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stockModal.product) return;
    const cases = Math.max(0, Number(stockModal.cases) || 0);
    const loosePcs = Math.max(0, Number(stockModal.loosePcs) || 0);
    if (cases === 0 && loosePcs === 0) {
      onNotify('Enter cases or loose pieces greater than 0.', 'error');
      return;
    }

    setSavingStock(true);
    try {
      if (stockModal.type === 'in') {
        await onInwardStock({
          productId: stockModal.product.id,
          batchNumber: stockModal.batchNumber.trim() || `INW-${Date.now().toString().slice(-4)}`,
          cases,
          loosePcs,
          reason: stockModal.reason.trim() || 'Quick Stock In (Billing Console)'
        });
      } else {
        await onOutwardStock({
          productId: stockModal.product.id,
          batchNumber: stockModal.batchNumber.trim() || stockModal.product.batches?.[0]?.batchNumber || 'GENERAL',
          cases,
          loosePcs,
          type: 'manual_adjustment',
          reason: stockModal.reason.trim() || 'Quick Stock Out (Billing Console)'
        });
      }
      setStockModal(prev => ({ ...prev, open: false }));
    } finally {
      setSavingStock(false);
    }
  };

  const copyText = (text: string, successLabel: string) => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => onNotify(successLabel, 'success'),
        () => onNotify('Could not copy automatically — please check browser clipboard permissions.', 'info')
      );
    } else {
      onNotify('Clipboard unavailable in this browser context.', 'info');
    }
  };

  const handleCopyBillSummary = (order: Order) => {
    const bal = Math.max(0, order.outstandingAmount ?? (order.grandTotal - order.amountPaid));
    const lines = [
      `*ARYAN AGENCY — GST TAX INVOICE*`,
      `Bill No: ${order.invoiceNumber || order.orderNumber}`,
      `Date: ${new Date(order.orderDate).toLocaleDateString('en-IN')}`,
      `Party: ${order.retailerName}`,
      `Items: ${(order.items || []).length} SKUs`,
      `Total Bill: ${formatINR(order.grandTotal)}`,
      `Paid: ${formatINR(order.amountPaid)}`,
      `Balance Due: ${formatINR(bal)}`,
      `Thank you for your business.`
    ].join('\n');
    copyText(lines, 'WhatsApp bill summary copied to clipboard.');
  };

  const handleCopyReminder = (retailer: Retailer, balance: number) => {
    const text = [
      `Namaste ${retailer.ownerName || retailer.storeName},`,
      `This is a gentle ledger reminder from *Aryan Agency*.`,
      `Your current outstanding balance is *${formatINR(balance)}*.`,
      `Please settle via Cash / UPI / Bank Transfer and share reference.`,
      `Dhanyawad!`
    ].join('\n');
    copyText(text, `Payment reminder for ${retailer.storeName} copied to clipboard.`);
  };

  const tabs: { id: BillingSubTab; label: string; icon: React.ReactNode }[] = [
    { id: 'create_bill', label: 'Create GST Bill', icon: <FilePlus2 className="w-4 h-4 shrink-0" /> },
    { id: 'bills_register', label: 'Bills & Returns', icon: <Receipt className="w-4 h-4 shrink-0" /> },
    { id: 'party_ledger', label: 'Party Ledger (Khata)', icon: <BookOpen className="w-4 h-4 shrink-0" /> },
    { id: 'stock_link', label: 'Stock & Inventory', icon: <Boxes className="w-4 h-4 shrink-0" /> },
    { id: 'purchase_bills', label: 'Purchase Bills', icon: <Truck className="w-4 h-4 shrink-0" /> }
  ];

  return (
    <div className="space-y-5 pb-12">
      {/* Top Workspace Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Billing Book & Party Khata
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            GST Invoicing · Automatic Party Ledger (Dr/Cr) · Live Stock & Purchase Inward
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openPaymentModal()}
            className="px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <IndianRupee className="w-3.5 h-3.5" />
            <span>Payment In</span>
          </button>
          <button
            type="button"
            onClick={() => setPartyModalOpen(true)}
            className="px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>New Party</span>
          </button>
          {onOpenPrintStudio && (
            <button
              type="button"
              onClick={onOpenPrintStudio}
              className="px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Setup</span>
            </button>
          )}
          <button
            type="button"
            onClick={refreshEverything}
            disabled={loadingBilling}
            className="p-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-600 rounded-md cursor-pointer"
            title="Sync Billing, Ledger & Stock"
          >
            <RefreshCw className={`w-4 h-4 ${loadingBilling ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Single-Elevation 4-Metric Financial Strip */}
      <div className="bg-white border border-slate-200 rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200">
        <div className="p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Total Sales Billed</div>
          <div className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-1">
            {formatINR(kpis.totalSales)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {kpis.billsCount} active bills
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">To Collect (Khata)</div>
          <div className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-1">
            {formatINR(kpis.totalReceivable)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {kpis.partiesWithDue} parties pending
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Total Collected</div>
          <div className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-1">
            {formatINR(kpis.totalCollected)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {kpis.paymentsCount} payment receipts
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Live Stock Value</div>
          <div className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-1">
            {formatINR(kpis.stockValuation)}
          </div>
          <div className={`text-[11px] mt-0.5 tabular-nums ${kpis.lowStockCount > 0 ? 'text-amber-700 font-medium' : 'text-slate-500'}`}>
            {products.length} SKUs · {kpis.lowStockCount} low/out
          </div>
        </div>
      </div>

      {/* Sub-Navigation Tabs */}
      <div className="border-b border-slate-200 overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-1 min-w-max">
          {tabs.map(t => {
            const isActive = activeSubTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveSubTab(t.id)}
                className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-2 border-b-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  isActive
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Tab Content */}
      {activeSubTab === 'create_bill' && (
        <CreateBillTab
          products={products}
          retailers={retailers}
          existingOrdersCount={orders.length}
          preselectedRetailerId={preselectedRetailerForBill}
          onOpenNewPartyModal={() => setPartyModalOpen(true)}
          onSubmitInvoice={handleCreateSalesInvoice}
        />
      )}

      {activeSubTab === 'bills_register' && (
        <BillsRegisterTab
          orders={orders}
          salesReturns={salesReturns}
          onOpenInvoice={onOpenInvoice}
          onReceivePaymentForOrder={order => openPaymentModal({ order })}
          onCreateReturnForOrder={openReturnModalForOrder}
          onCopyBillSummary={handleCopyBillSummary}
          onGoToCreateBill={() => setActiveSubTab('create_bill')}
        />
      )}

      {activeSubTab === 'party_ledger' && (
        <PartyLedgerTab
          retailers={retailers}
          orders={orders}
          payments={payments}
          salesReturns={salesReturns}
          onRecordPaymentForParty={retailer => openPaymentModal({ retailer })}
          onCreateBillForParty={retailerId => {
            setPreselectedRetailerForBill(retailerId);
            setActiveSubTab('create_bill');
          }}
          onOpenInvoice={onOpenInvoice}
          onCopyReminder={handleCopyReminder}
        />
      )}

      {activeSubTab === 'stock_link' && (
        <StockLinkTab
          products={products}
          inventoryLogs={inventoryLogs}
          onQuickStockIn={product =>
            setStockModal({
              open: true,
              type: 'in',
              product,
              cases: '5',
              loosePcs: '0',
              batchNumber: `INW-${new Date().getMonth() + 1}${new Date().getDate()}`,
              reason: 'Direct Stock In'
            })
          }
          onQuickStockOut={product =>
            setStockModal({
              open: true,
              type: 'out',
              product,
              cases: '1',
              loosePcs: '0',
              batchNumber: product.batches?.[0]?.batchNumber || 'GENERAL',
              reason: 'Stock Audit / Damage Adjustment'
            })
          }
        />
      )}

      {activeSubTab === 'purchase_bills' && (
        <PurchaseBillsTab
          products={products}
          purchaseBills={purchaseBills}
          onCreatePurchaseBill={handleCreatePurchaseBill}
        />
      )}

      {/* ===================================================================== */}
      {/* MODAL 1: Receive Payment In                                           */}
      {/* ===================================================================== */}
      {paymentModal.open && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full overflow-hidden shadow-xl">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Record Payment In (Khata Credit)</h3>
              <button
                type="button"
                onClick={() => setPaymentModal(prev => ({ ...prev, open: false }))}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={submitPaymentIn} className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-600 mb-1">Party / Retailer *</label>
                <select
                  required
                  value={paymentModal.retailerId}
                  onChange={e => setPaymentModal(prev => ({ ...prev, retailerId: e.target.value, orderId: undefined, orderNumber: undefined }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  <option value="">-- Select Party --</option>
                  {retailers.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.storeName} (Due: {formatINR(r.currentOutstanding)})
                    </option>
                  ))}
                </select>
              </div>

              {paymentModal.orderNumber && (
                <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-700">
                  Linked to Bill: <span className="font-mono font-bold">{paymentModal.orderNumber}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Amount Received (₹) *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    step="0.01"
                    value={paymentModal.amount}
                    onChange={e => setPaymentModal(prev => ({ ...prev, amount: e.target.value }))}
                    className="w-full px-3 py-2 font-mono tabular-nums border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Payment Mode</label>
                  <select
                    value={paymentModal.paymentMode}
                    onChange={e => setPaymentModal(prev => ({ ...prev, paymentMode: e.target.value as PaymentMode }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="cash">Cash</option>
                    <option value="upi">UPI / QR</option>
                    <option value="bank_transfer">Bank Transfer / NEFT</option>
                    <option value="cheque">Cheque</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-600 mb-1">UTR / Cheque / Ref Number</label>
                <input
                  type="text"
                  value={paymentModal.transactionRef}
                  onChange={e => setPaymentModal(prev => ({ ...prev, transactionRef: e.target.value }))}
                  placeholder="Optional transaction reference"
                  className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-600 mb-1">Notes</label>
                <input
                  type="text"
                  value={paymentModal.notes}
                  onChange={e => setPaymentModal(prev => ({ ...prev, notes: e.target.value }))}
                  placeholder="Collection note..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentModal(prev => ({ ...prev, open: false }))}
                  className="px-3 py-2 border border-slate-300 rounded-md text-slate-700 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPayment}
                  className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-md font-semibold cursor-pointer"
                >
                  {savingPayment ? 'Recording...' : 'Save Payment Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: Sales Return / Credit Note                                   */}
      {/* ===================================================================== */}
      {returnModalOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-xl w-full overflow-hidden shadow-xl">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Issue Sales Return / Credit Note
                </h3>
                <p className="text-[11px] text-slate-500">
                  Bill {returnModalOrder.invoiceNumber || returnModalOrder.orderNumber} · {returnModalOrder.retailerName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReturnModalOrder(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={submitSalesReturn} className="p-4 space-y-3 text-xs">
              <div className="border border-slate-200 rounded-md overflow-hidden max-h-56 overflow-y-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                      <th className="py-2 px-3">Item</th>
                      <th className="py-2 px-2 text-right">Billed</th>
                      <th className="py-2 px-2 w-20 text-right">Return Cs</th>
                      <th className="py-2 px-2 w-20 text-right">Return Pcs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {(returnModalOrder.items || []).map(item => {
                      const q = returnQuantities[item.productId] || { cases: 0, loosePcs: 0 };
                      return (
                        <tr key={item.productId}>
                          <td className="py-2 px-3">
                            <div className="font-semibold text-slate-900">{item.productName}</div>
                            <div className="text-[11px] text-slate-500 font-mono">{item.sku}</div>
                          </td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-600">
                            {item.cases} cs {item.loosePcs > 0 ? `+ ${item.loosePcs}` : ''}
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              min={0}
                              max={item.cases}
                              value={q.cases}
                              onChange={e =>
                                setReturnQuantities(prev => ({
                                  ...prev,
                                  [item.productId]: { ...q, cases: Math.max(0, Number(e.target.value) || 0) }
                                }))
                              }
                              className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              min={0}
                              value={q.loosePcs}
                              onChange={e =>
                                setReturnQuantities(prev => ({
                                  ...prev,
                                  [item.productId]: { ...q, loosePcs: Math.max(0, Number(e.target.value) || 0) }
                                }))
                              }
                              className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div>
                <label className="block font-medium text-slate-600 mb-1">Return Reason</label>
                <input
                  type="text"
                  value={returnReason}
                  onChange={e => setReturnReason(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={restockOnReturn}
                  onChange={e => setRestockOnReturn(e.target.checked)}
                />
                <span>Restock returned goods back into live warehouse inventory</span>
              </label>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReturnModalOrder(null)}
                  className="px-3 py-2 border border-slate-300 rounded-md text-slate-700 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingReturn}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-md font-semibold cursor-pointer"
                >
                  {savingReturn ? 'Issuing Credit Note...' : 'Issue Credit Note & Update Ledger'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 3: Quick Add New Party                                          */}
      {/* ===================================================================== */}
      {partyModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full overflow-hidden shadow-xl">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Add New Party / Retailer</h3>
              <button
                type="button"
                onClick={() => setPartyModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={submitQuickParty} className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-600 mb-1">Party / Shop Name *</label>
                <input
                  type="text"
                  required
                  value={newParty.storeName}
                  onChange={e => setNewParty(p => ({ ...p, storeName: e.target.value }))}
                  placeholder="e.g. Gupta General Store"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Owner / Contact Name</label>
                  <input
                    type="text"
                    value={newParty.ownerName}
                    onChange={e => setNewParty(p => ({ ...p, ownerName: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Mobile Phone *</label>
                  <input
                    type="text"
                    required
                    value={newParty.phone}
                    onChange={e => setNewParty(p => ({ ...p, phone: e.target.value }))}
                    placeholder="+91 98..."
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Address</label>
                <input
                  type="text"
                  value={newParty.address}
                  onChange={e => setNewParty(p => ({ ...p, address: e.target.value }))}
                  placeholder="Market / Road / Town"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-600 mb-1">GSTIN (Optional)</label>
                  <input
                    type="text"
                    value={newParty.gstin}
                    onChange={e => setNewParty(p => ({ ...p, gstin: e.target.value.toUpperCase() }))}
                    placeholder="09..."
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Credit Limit (₹)</label>
                  <input
                    type="number"
                    min={0}
                    value={newParty.creditLimit}
                    onChange={e => setNewParty(p => ({ ...p, creditLimit: e.target.value }))}
                    className="w-full px-3 py-2 font-mono tabular-nums border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPartyModalOpen(false)}
                  className="px-3 py-2 border border-slate-300 rounded-md text-slate-700 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingParty}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-md font-semibold cursor-pointer"
                >
                  {savingParty ? 'Saving...' : 'Save Party'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 4: Quick Stock Adjust (+ In / - Out)                            */}
      {/* ===================================================================== */}
      {stockModal.open && stockModal.product && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full overflow-hidden shadow-xl">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {stockModal.type === 'in' ? 'Quick Stock In (Add)' : 'Quick Stock Out (Deduct)'}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {stockModal.product.name} ({stockModal.product.sku})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStockModal(prev => ({ ...prev, open: false }))}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={submitQuickStock} className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Cases</label>
                  <input
                    type="number"
                    min={0}
                    value={stockModal.cases}
                    onChange={e => setStockModal(s => ({ ...s, cases: e.target.value }))}
                    className="w-full px-3 py-2 font-mono tabular-nums border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Loose Pcs</label>
                  <input
                    type="number"
                    min={0}
                    value={stockModal.loosePcs}
                    onChange={e => setStockModal(s => ({ ...s, loosePcs: e.target.value }))}
                    className="w-full px-3 py-2 font-mono tabular-nums border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Batch Number</label>
                <input
                  type="text"
                  value={stockModal.batchNumber}
                  onChange={e => setStockModal(s => ({ ...s, batchNumber: e.target.value }))}
                  className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Reason / Reference</label>
                <input
                  type="text"
                  value={stockModal.reason}
                  onChange={e => setStockModal(s => ({ ...s, reason: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setStockModal(prev => ({ ...prev, open: false }))}
                  className="px-3 py-2 border border-slate-300 rounded-md text-slate-700 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingStock}
                  className={`px-4 py-2 text-white rounded-md font-semibold disabled:opacity-50 cursor-pointer ${
                    stockModal.type === 'in' ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-rose-700 hover:bg-rose-800'
                  }`}
                >
                  {savingStock ? 'Updating...' : stockModal.type === 'in' ? 'Add Stock' : 'Deduct Stock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
