import React, { useMemo, useState } from 'react';
import {
  Search,
  Printer,
  IndianRupee,
  RotateCcw,
  Copy,
  FileText,
  Plus
} from 'lucide-react';
import { Order, SalesReturn } from '../../types';
import { formatINR } from '../../lib/api';

interface BillsRegisterTabProps {
  orders: Order[];
  salesReturns: SalesReturn[];
  onOpenInvoice: (order: Order) => void;
  onReceivePaymentForOrder: (order: Order) => void;
  onCreateReturnForOrder: (order: Order) => void;
  onCopyBillSummary: (order: Order) => void;
  onGoToCreateBill: () => void;
}

export const BillsRegisterTab: React.FC<BillsRegisterTabProps> = ({
  orders,
  salesReturns,
  onOpenInvoice,
  onReceivePaymentForOrder,
  onCreateReturnForOrder,
  onCopyBillSummary,
  onGoToCreateBill
}) => {
  const [subMode, setSubMode] = useState<'sales' | 'returns'>('sales');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'paid' | 'partial' | 'unpaid'>('all');

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...orders]
      .filter(o => o.status !== 'cancelled')
      .filter(o => {
        if (statusFilter !== 'all' && o.paymentStatus !== statusFilter) return false;
        if (!q) return true;
        return (
          (o.invoiceNumber || o.orderNumber || '').toLowerCase().includes(q) ||
          (o.retailerName || '').toLowerCase().includes(q) ||
          (o.retailerPhone || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => new Date(b.orderDate).getTime() - new Date(a.orderDate).getTime());
  }, [orders, search, statusFilter]);

  const filteredReturns = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...salesReturns]
      .filter(r => {
        if (!q) return true;
        return (
          r.creditNoteNumber.toLowerCase().includes(q) ||
          r.retailerName.toLowerCase().includes(q) ||
          (r.originalOrderNumber || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => new Date(b.returnDate).getTime() - new Date(a.returnDate).getTime());
  }, [salesReturns, search]);

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      {/* Toolbar */}
      <div className="p-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex border border-slate-200 rounded-md overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => setSubMode('sales')}
              className={`px-3 py-1.5 font-semibold whitespace-nowrap cursor-pointer ${
                subMode === 'sales' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              Sales Bills ({orders.filter(o => o.status !== 'cancelled').length})
            </button>
            <button
              type="button"
              onClick={() => setSubMode('returns')}
              className={`px-3 py-1.5 font-semibold whitespace-nowrap cursor-pointer ${
                subMode === 'returns' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              Returns / Credit Notes ({salesReturns.length})
            </button>
          </div>

          {subMode === 'sales' && (
            <div className="inline-flex border border-slate-200 rounded-md overflow-hidden text-xs">
              {(['all', 'unpaid', 'partial', 'paid'] as const).map(st => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1.5 capitalize font-medium whitespace-nowrap cursor-pointer ${
                    statusFilter === st ? 'bg-slate-100 text-slate-900 font-semibold' : 'bg-white text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 md:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search bill no, party, phone..."
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
            />
          </div>
          <button
            type="button"
            onClick={onGoToCreateBill}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-md flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Bill</span>
          </button>
        </div>
      </div>

      {/* Table Area */}
      {subMode === 'sales' ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                <th className="py-2.5 px-4">Invoice No / Date</th>
                <th className="py-2.5 px-3">Party Name</th>
                <th className="py-2.5 px-3 text-right">Items</th>
                <th className="py-2.5 px-3 text-right">Bill Amount</th>
                <th className="py-2.5 px-3 text-right">Received</th>
                <th className="py-2.5 px-3 text-right">Balance Due</th>
                <th className="py-2.5 px-3">Payment Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {filteredOrders.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    <FileText className="w-6 h-6 text-slate-300 mx-auto mb-1.5" />
                    <div className="font-medium text-slate-700">No matching sales bills found</div>
                    <button
                      type="button"
                      onClick={onGoToCreateBill}
                      className="mt-2 px-3 py-1.5 bg-slate-900 text-white text-xs font-semibold rounded-md cursor-pointer"
                    >
                      Create First GST Bill
                    </button>
                  </td>
                </tr>
              ) : (
                filteredOrders.map(order => {
                  const balance = Math.max(0, order.outstandingAmount ?? (order.grandTotal - order.amountPaid));
                  const statusColor =
                    order.paymentStatus === 'paid'
                      ? 'text-emerald-700'
                      : order.paymentStatus === 'partial'
                      ? 'text-amber-700'
                      : 'text-rose-700';
                  const statusLabel =
                    order.paymentStatus === 'paid'
                      ? 'Paid'
                      : order.paymentStatus === 'partial'
                      ? 'Partial Paid'
                      : 'Unpaid';

                  return (
                    <tr key={order.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4">
                        <div className="font-mono font-semibold text-slate-900">
                          {order.invoiceNumber || order.orderNumber}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                          {new Date(order.orderDate).toLocaleDateString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric'
                          })}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900">{order.retailerName}</div>
                        <div className="text-[11px] text-slate-500">
                          {order.retailerPhone || order.beatName}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                        {order.items?.length || 0} SKUs
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                        {formatINR(order.grandTotal)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                        {formatINR(order.amountPaid)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-rose-700">
                        {balance > 0 ? formatINR(balance) : '₹0'}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className={`font-semibold ${statusColor}`}>{statusLabel}</span>
                        {order.paymentMode && (
                          <span className="text-slate-400 text-[11px] ml-1.5 uppercase">
                            · {order.paymentMode.replace('_', ' ')}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenInvoice(order)}
                            className="px-2 py-1 border border-slate-200 hover:border-slate-400 rounded text-[11px] font-medium text-slate-700 flex items-center gap-1 whitespace-nowrap cursor-pointer"
                            title="Print / View GST Invoice"
                          >
                            <Printer className="w-3 h-3" />
                            <span>Print</span>
                          </button>
                          {balance > 0 && (
                            <button
                              type="button"
                              onClick={() => onReceivePaymentForOrder(order)}
                              className="px-2 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded text-[11px] font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                              title="Receive payment against this bill"
                            >
                              <IndianRupee className="w-3 h-3" />
                              <span>Collect</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onCreateReturnForOrder(order)}
                            className="p-1.5 border border-slate-200 hover:border-amber-400 hover:text-amber-700 rounded text-slate-500 cursor-pointer"
                            title="Create Sales Return / Credit Note"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onCopyBillSummary(order)}
                            className="p-1.5 border border-slate-200 hover:border-slate-400 rounded text-slate-500 hover:text-slate-800 cursor-pointer"
                            title="Copy WhatsApp Bill Summary"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                <th className="py-2.5 px-4">Credit Note No / Date</th>
                <th className="py-2.5 px-3">Party</th>
                <th className="py-2.5 px-3">Against Bill</th>
                <th className="py-2.5 px-3">Reason & Stock</th>
                <th className="py-2.5 px-4 text-right">Credited Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {filteredReturns.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-500">
                    No sales returns or credit notes recorded yet. Click the Return icon on any Sales Bill to issue a Credit Note.
                  </td>
                </tr>
              ) : (
                filteredReturns.map(ret => (
                  <tr key={ret.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4">
                      <div className="font-mono font-semibold text-slate-900">{ret.creditNoteNumber}</div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {new Date(ret.returnDate).toLocaleDateString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric'
                        })}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-slate-900">{ret.retailerName}</td>
                    <td className="py-2.5 px-3 font-mono text-slate-600">{ret.originalOrderNumber || 'On Account'}</td>
                    <td className="py-2.5 px-3">
                      <div className="text-slate-800">{ret.reason}</div>
                      <div className="text-[11px] text-slate-500">
                        {ret.items.length} items · {ret.restockInventory ? 'Restocked to Inventory' : 'Damaged / Not Restocked'}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-emerald-700">
                      -{formatINR(ret.totalReturnAmount)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
