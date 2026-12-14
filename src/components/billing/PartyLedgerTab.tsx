import React, { useMemo, useState } from 'react';
import {
  Search,
  IndianRupee,
  FilePlus2,
  Copy,
  Printer,
  BookOpen
} from 'lucide-react';
import { Order, PaymentRecord, Retailer, SalesReturn } from '../../types';
import { formatINR } from '../../lib/api';

interface PartyLedgerTabProps {
  retailers: Retailer[];
  orders: Order[];
  payments: PaymentRecord[];
  salesReturns: SalesReturn[];
  onRecordPaymentForParty: (retailer: Retailer) => void;
  onCreateBillForParty: (retailerId: string) => void;
  onOpenInvoice: (order: Order) => void;
  onCopyReminder: (retailer: Retailer, balance: number) => void;
}

interface LedgerRow {
  id: string;
  date: string;
  voucherNo: string;
  type: 'Sales Bill' | 'Payment In' | 'Credit Note';
  particulars: string;
  debit: number;
  credit: number;
  runningBalance: number;
  orderRef?: Order;
}

export const PartyLedgerTab: React.FC<PartyLedgerTabProps> = ({
  retailers,
  orders,
  payments,
  salesReturns,
  onRecordPaymentForParty,
  onCreateBillForParty,
  onOpenInvoice,
  onCopyReminder
}) => {
  const [partySearch, setPartySearch] = useState('');
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'receivable' | 'settled'>('all');
  const [selectedPartyId, setSelectedPartyId] = useState<string>(retailers[0]?.id || '');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const filteredParties = useMemo(() => {
    const q = partySearch.trim().toLowerCase();
    return [...retailers]
      .filter(r => {
        if (balanceFilter === 'receivable' && (r.currentOutstanding || 0) <= 0) return false;
        if (balanceFilter === 'settled' && (r.currentOutstanding || 0) > 0) return false;
        if (!q) return true;
        return (
          r.storeName.toLowerCase().includes(q) ||
          r.ownerName.toLowerCase().includes(q) ||
          r.phone.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (b.currentOutstanding || 0) - (a.currentOutstanding || 0));
  }, [retailers, partySearch, balanceFilter]);

  const activeParty = useMemo(
    () => retailers.find(r => r.id === selectedPartyId) || filteredParties[0] || null,
    [retailers, selectedPartyId, filteredParties]
  );

  const ledgerData = useMemo(() => {
    if (!activeParty) {
      return { rows: [] as LedgerRow[], totalDebit: 0, totalCredit: 0, totalReturns: 0, closingBalance: 0 };
    }

    const rawEntries: Omit<LedgerRow, 'runningBalance'>[] = [];

    // 1. All non-cancelled Sales Invoices -> Debit
    orders
      .filter(o => o.retailerId === activeParty.id && o.status !== 'cancelled')
      .forEach(o => {
        rawEntries.push({
          id: `ord_${o.id}`,
          date: o.orderDate,
          voucherNo: o.invoiceNumber || o.orderNumber,
          type: 'Sales Bill',
          particulars: `${o.items?.length || 0} items · ${o.paymentMode ? o.paymentMode.toUpperCase() : 'CREDIT'}`,
          debit: o.grandTotal,
          credit: 0,
          orderRef: o
        });
      });

    // 2. All confirmed Payments Received -> Credit
    payments
      .filter(p => p.retailerId === activeParty.id && p.status !== 'bounced')
      .forEach(p => {
        rawEntries.push({
          id: `pay_${p.id}`,
          date: p.paymentDate,
          voucherNo: p.receiptNumber,
          type: 'Payment In',
          particulars: `${p.paymentMode.toUpperCase()}${p.orderNumber ? ` · Against ${p.orderNumber}` : ' · On Account'}${p.transactionRef ? ` · ${p.transactionRef}` : ''}`,
          debit: 0,
          credit: p.amount
        });
      });

    // 3. All Sales Returns / Credit Notes -> Credit
    salesReturns
      .filter(sr => sr.retailerId === activeParty.id)
      .forEach(sr => {
        rawEntries.push({
          id: `ret_${sr.id}`,
          date: sr.returnDate,
          voucherNo: sr.creditNoteNumber,
          type: 'Credit Note',
          particulars: `Return${sr.originalOrderNumber ? ` (${sr.originalOrderNumber})` : ''} · ${sr.reason}`,
          debit: 0,
          credit: sr.totalReturnAmount
        });
      });

    // Sort chronologically ascending to compute exact running balance
    rawEntries.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    let running = 0;
    let totalDebit = 0;
    let totalCredit = 0;
    let totalReturns = 0;

    const allWithRunning: LedgerRow[] = rawEntries.map(e => {
      running = running + e.debit - e.credit;
      return { ...e, runningBalance: running };
    });

    const filteredRows = allWithRunning.filter(r => {
      const d = r.date.split('T')[0];
      if (fromDate && d < fromDate) return false;
      if (toDate && d > toDate) return false;
      return true;
    });

    filteredRows.forEach(r => {
      totalDebit += r.debit;
      if (r.type === 'Credit Note') totalReturns += r.credit;
      else totalCredit += r.credit;
    });

    return {
      rows: filteredRows.reverse(), // latest first for quick scanning while keeping accurate running balance
      totalDebit,
      totalCredit,
      totalReturns,
      closingBalance: activeParty.currentOutstanding
    };
  }, [activeParty, orders, payments, salesReturns, fromDate, toDate]);

  const totalReceivableAll = useMemo(
    () => retailers.reduce((sum, r) => sum + Math.max(0, r.currentOutstanding || 0), 0),
    [retailers]
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Left Pane: Party Directory (4 cols) */}
      <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col max-h-[680px]">
        <div className="p-3.5 border-b border-slate-200 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Parties ({filteredParties.length})
            </span>
            <span className="text-xs font-mono tabular-nums font-bold text-rose-700">
              Due: {formatINR(totalReceivableAll)}
            </span>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={partySearch}
              onChange={e => setPartySearch(e.target.value)}
              placeholder="Search party name or phone..."
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
            />
          </div>

          <div className="grid grid-cols-3 border border-slate-200 rounded-md overflow-hidden text-[11px]">
            {([
              { id: 'all', label: 'All' },
              { id: 'receivable', label: 'To Collect' },
              { id: 'settled', label: 'Settled' }
            ] as const).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setBalanceFilter(tab.id)}
                className={`py-1.5 font-semibold whitespace-nowrap cursor-pointer ${
                  balanceFilter === tab.id ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {filteredParties.length === 0 ? (
            <div className="py-8 px-4 text-center text-xs text-slate-500">
              No parties match your filter.
            </div>
          ) : (
            filteredParties.map(party => {
              const isSelected = activeParty?.id === party.id;
              const bal = party.currentOutstanding || 0;
              return (
                <button
                  key={party.id}
                  type="button"
                  onClick={() => setSelectedPartyId(party.id)}
                  className={`w-full text-left px-3.5 py-2.5 transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                    isSelected ? 'bg-slate-100' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 truncate">{party.storeName}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {party.phone} · {party.beatName}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-xs font-mono tabular-nums font-bold ${
                        bal > 0 ? 'text-rose-700' : 'text-emerald-700'
                      }`}
                    >
                      {formatINR(bal)}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {bal > 0 ? 'To Collect' : 'Settled'}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Pane: Party Khata Statement (8 cols) */}
      <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
        {!activeParty ? (
          <div className="py-16 text-center text-slate-500 text-xs">
            <BookOpen className="w-7 h-7 text-slate-300 mx-auto mb-2" />
            Select a party from the left to view their complete Khata / Dr-Cr ledger.
          </div>
        ) : (
          <>
            {/* Party Header & Actions */}
            <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">{activeParty.storeName}</h3>
                <p className="text-xs text-slate-500">
                  {activeParty.ownerName} · {activeParty.phone}
                  {activeParty.gstin ? ` · GSTIN: ${activeParty.gstin}` : ''}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">{activeParty.address}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onRecordPaymentForParty(activeParty)}
                  className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-md flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <IndianRupee className="w-3.5 h-3.5" />
                  <span>Payment In</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCreateBillForParty(activeParty.id)}
                  className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-md flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  <span>Create Bill</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCopyReminder(activeParty, activeParty.currentOutstanding || 0)}
                  className="px-2.5 py-1.5 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium rounded-md flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  title="Copy WhatsApp Payment Reminder"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Reminder</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="p-1.5 border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-md cursor-pointer"
                  title="Print Party Statement"
                >
                  <Printer className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* 4-Column Flat Ledger Summary */}
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/50">
              <div className="p-3">
                <div className="text-[11px] font-medium text-slate-500">Total Billed (Dr)</div>
                <div className="text-sm font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {formatINR(ledgerData.totalDebit)}
                </div>
              </div>
              <div className="p-3">
                <div className="text-[11px] font-medium text-slate-500">Payments In (Cr)</div>
                <div className="text-sm font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
                  {formatINR(ledgerData.totalCredit)}
                </div>
              </div>
              <div className="p-3">
                <div className="text-[11px] font-medium text-slate-500">Credit Notes</div>
                <div className="text-sm font-bold font-mono tabular-nums text-blue-700 mt-0.5">
                  {formatINR(ledgerData.totalReturns)}
                </div>
              </div>
              <div className="p-3">
                <div className="text-[11px] font-medium text-slate-500">Closing Balance</div>
                <div
                  className={`text-sm font-bold font-mono tabular-nums mt-0.5 ${
                    ledgerData.closingBalance > 0 ? 'text-rose-700' : 'text-emerald-700'
                  }`}
                >
                  {formatINR(ledgerData.closingBalance)}
                </div>
              </div>
            </div>

            {/* Date Filter Bar */}
            <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-700">
                Ledger Entries ({ledgerData.rows.length})
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={fromDate}
                  onChange={e => setFromDate(e.target.value)}
                  className="px-2 py-1 text-xs font-mono border border-slate-300 rounded"
                />
                <span className="text-slate-400">to</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={e => setToDate(e.target.value)}
                  className="px-2 py-1 text-xs font-mono border border-slate-300 rounded"
                />
                {(fromDate || toDate) && (
                  <button
                    type="button"
                    onClick={() => {
                      setFromDate('');
                      setToDate('');
                    }}
                    className="text-blue-700 hover:underline font-medium cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {/* Dr / Cr Statement Table */}
            <div className="overflow-x-auto flex-1">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    <th className="py-2 px-3">Date</th>
                    <th className="py-2 px-3">Voucher No</th>
                    <th className="py-2 px-3">Type & Particulars</th>
                    <th className="py-2 px-3 text-right">Debit (₹)</th>
                    <th className="py-2 px-3 text-right">Credit (₹)</th>
                    <th className="py-2 px-3 text-right">Balance (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {ledgerData.rows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-500">
                        No ledger transactions recorded for {activeParty.storeName} in this date range.
                      </td>
                    </tr>
                  ) : (
                    ledgerData.rows.map(row => (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {new Date(row.date).toLocaleDateString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            year: '2-digit'
                          })}
                        </td>
                        <td className="py-2 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {row.orderRef ? (
                            <button
                              type="button"
                              onClick={() => onOpenInvoice(row.orderRef!)}
                              className="text-blue-700 hover:underline cursor-pointer"
                            >
                              {row.voucherNo}
                            </button>
                          ) : (
                            row.voucherNo
                          )}
                        </td>
                        <td className="py-2 px-3">
                          <span
                            className={`font-semibold ${
                              row.type === 'Sales Bill'
                                ? 'text-slate-900'
                                : row.type === 'Payment In'
                                ? 'text-emerald-700'
                                : 'text-blue-700'
                            }`}
                          >
                            {row.type}
                          </span>
                          <span className="text-slate-500 ml-1.5 text-[11px]">· {row.particulars}</span>
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-900">
                          {row.debit > 0 ? formatINR(row.debit) : '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-700 font-medium">
                          {row.credit > 0 ? formatINR(row.credit) : '—'}
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-mono tabular-nums font-bold ${
                            row.runningBalance > 0 ? 'text-rose-700' : 'text-emerald-700'
                          }`}
                        >
                          {formatINR(row.runningBalance)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
