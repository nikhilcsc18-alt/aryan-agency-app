import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { InvoicePrintSettings, Order } from '../types';
import { DistributorSettings } from '../lib/settings';
import { ARYAN_AGENCY_PROFILE } from '../lib/businessProfile';
import { formatINR, formatINRDecimals } from '../lib/api';
import {
  COPY_LABELS,
  getPaperDimensionsMm,
  numberToIndianWords
} from '../lib/invoicePrintSettings';
import { APNA_STORE_LOGO_URL } from './AryanAgencyLogo';

interface PrintableInvoiceDocumentProps {
  order: Order;
  settings: InvoicePrintSettings;
  distributorSettings: DistributorSettings;
  showMarginGuides?: boolean;
  forPrint?: boolean;
}

interface GstSlabSummary {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalTax: number;
}

export const PrintableInvoiceDocument: React.FC<PrintableInvoiceDocumentProps> = ({
  order,
  settings,
  distributorSettings,
  showMarginGuides = false,
  forPrint = false
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  const { widthMm, heightMm, isRoll } = useMemo(() => getPaperDimensionsMm(settings), [settings]);
  const isNarrow58 = settings.pageSize === 'Thermal58mm' || widthMm <= 62;
  const isThermalLayout = settings.template === 'thermal_receipt' || isRoll;
  const accent = settings.monochromeMode ? '#000000' : settings.accentColor || '#0f172a';
  const grandTotal = order.finalPayableAmount || order.grandTotal || 0;
  const balanceDue = Math.max(0, grandTotal - (order.amountPaid || 0));

  useEffect(() => {
    if (!settings.showUpiQr) {
      setQrDataUrl('');
      return;
    }
    const vpa = distributorSettings.upiVpa || 'aryanagency@upi';
    const payee = encodeURIComponent(distributorSettings.upiPayeeName || 'ARYAN AGENCY');
    const amount = balanceDue > 0 ? balanceDue.toFixed(2) : grandTotal.toFixed(2);
    const note = encodeURIComponent(`Bill ${order.invoiceNumber || order.orderNumber}`);
    const upiUri = `upi://pay?pa=${vpa}&pn=${payee}&am=${amount}&tn=${note}&cu=INR`;

    QRCode.toDataURL(upiUri, {
      width: isThermalLayout ? 130 : 120,
      margin: 1,
      color: { dark: '#000000', light: '#ffffff' }
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [settings.showUpiQr, distributorSettings.upiVpa, distributorSettings.upiPayeeName, balanceDue, grandTotal, order.invoiceNumber, order.orderNumber, isThermalLayout]);

  const gstSlabs = useMemo<GstSlabSummary[]>(() => {
    const map = new Map<number, GstSlabSummary>();
    (order.items || []).forEach(item => {
      const rate = Number(item.gstRate) || 0;
      const prev = map.get(rate) || { rate, taxable: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0 };
      const taxable = Number(item.taxableAmount) || 0;
      const cgst = Number(item.cgstAmount) || 0;
      const sgst = Number(item.sgstAmount) || 0;
      const igst = Number(item.igstAmount) || 0;
      prev.taxable += taxable;
      prev.cgst += cgst;
      prev.sgst += sgst;
      prev.igst += igst;
      prev.totalTax += cgst + sgst + igst;
      map.set(rate, prev);
    });
    return Array.from(map.values()).sort((a, b) => a.rate - b.rate);
  }, [order.items]);

  const totalCases = (order.items || []).reduce((s, i) => s + (i.cases || 0), 0);
  const totalLoose = (order.items || []).reduce((s, i) => s + (i.loosePcs || 0), 0);
  const totalPcs = (order.items || []).reduce((s, i) => s + (i.totalPieces || 0), 0);
  const invoiceNo = order.invoiceNumber || order.orderNumber;
  const formattedDate = new Date(order.orderDate).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });

  const copiesCount = Math.max(1, Math.min(3, settings.copies || 1));
  const copyIndices = Array.from({ length: copiesCount }, (_, i) => i);

  const thermalDarkness = settings.thermalDarkness || 'extra_dark';

  const baseFontPx = isThermalLayout
    ? ((isNarrow58 ? 11.8 : 13.2) * settings.fontScale) / 100
    : settings.template === 'compact_wholesale'
    ? (10 * settings.fontScale) / 100
    : (11.5 * settings.fontScale) / 100;

  // On 203-DPI thermal heads, thin Courier/400-weight fonts look washed-out & faint.
  // Using heavy sans-serif (Arial/system-ui 700-900) + pure #000000 + thick rules burns pitch-black.
  const thermalInkStyle: React.CSSProperties =
    thermalDarkness === 'extra_dark'
      ? {
          color: '#000000',
          fontWeight: 800,
          WebkitTextStroke: '0.28px #000000',
          textShadow: '0.25px 0 0 #000000'
        }
      : thermalDarkness === 'dark'
      ? {
          color: '#000000',
          fontWeight: 700,
          WebkitTextStroke: '0.15px #000000'
        }
      : {
          color: '#000000',
          fontWeight: 600
        };

  const renderThermalContent = (copyLabel?: string) => (
    <div
      className="thermal-receipt-heavy font-sans text-black leading-snug space-y-2 tabular-nums"
      style={thermalInkStyle}
    >
      {/* Thermal Header */}
      <div className="text-center border-b-2 border-dashed border-black pb-2">
        {copyLabel && (
          <div className="text-[0.82em] font-black uppercase tracking-wider mb-0.5">{copyLabel}</div>
        )}
        <div className="text-[1.4em] font-black tracking-tight uppercase">APNA STORE</div>
        <div className="text-[0.92em] font-extrabold">{settings.businessTagline}</div>
        <div className="text-[0.86em] font-bold mt-0.5">{ARYAN_AGENCY_PROFILE.fullAddress}</div>
        <div className="text-[0.88em] font-extrabold">Ph: {ARYAN_AGENCY_PROFILE.supportPhoneFormatted}</div>
        {settings.showGstin && (
          <div className="text-[0.88em] font-black">GSTIN: {ARYAN_AGENCY_PROFILE.gstin}</div>
        )}
        <div className="text-[1.05em] font-black uppercase tracking-widest mt-1.5 border-t-2 border-dashed border-black pt-1">
          {settings.invoiceTitle || 'TAX INVOICE'}
        </div>
      </div>

      {/* Bill & Party Meta */}
      <div className="text-[0.92em] font-bold border-b-2 border-dashed border-black pb-1.5 space-y-0.5">
        <div className="flex justify-between gap-2">
          <span>Bill: <b className="font-black">{invoiceNo}</b></span>
          <span className="font-extrabold tabular-nums">{formattedDate}</span>
        </div>
        <div className="font-black">Party: {order.retailerName}</div>
        {order.retailerPhone && <div className="font-bold">Ph: {order.retailerPhone}</div>}
        {settings.showGstin && order.retailerGstin && (
          <div className="font-extrabold">GSTIN: {order.retailerGstin}</div>
        )}
      </div>

      {/* Thermal Item Lines */}
      <div className="border-b-2 border-dashed border-black pb-1.5">
        <div className="flex justify-between text-[0.88em] font-black border-b-2 border-black pb-1 mb-1.5">
          <span>ITEM / QTY × RATE</span>
          <span>AMT (₹)</span>
        </div>
        <div className="space-y-1.5">
          {(order.items || []).map((item, idx) => {
            const rate = item.unitPricePiece ?? item.unitPrice;
            const total = item.netTotal ?? item.totalAmount;
            return (
              <div key={idx} className="text-[0.94em] border-b border-dotted border-black/60 pb-1 last:border-b-0 last:pb-0">
                <div className="font-black">
                  {idx + 1}. {item.productName}
                </div>
                <div className="flex justify-between text-[0.92em] font-extrabold tabular-nums pl-1.5">
                  <span>
                    {item.cases > 0 ? `${item.cases}cs ` : ''}
                    {item.loosePcs > 0 ? `${item.loosePcs}pc ` : ''}
                    ({item.totalPieces}p) × {rate.toFixed(2)}
                    {settings.showHsnGstBreakup ? ` [${item.gstRate}%]` : ''}
                  </span>
                  <span className="font-black">{total.toFixed(2)}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Totals */}
      <div className="text-[0.94em] font-bold space-y-1 border-b-2 border-dashed border-black pb-2 tabular-nums">
        <div className="flex justify-between">
          <span>Items: {(order.items || []).length} ({totalPcs} pcs)</span>
          <span className="font-extrabold">{formatINRDecimals(order.subtotal)}</span>
        </div>
        {order.totalDiscount > 0 && (
          <div className="flex justify-between">
            <span>Discount:</span>
            <span className="font-extrabold">-{formatINRDecimals(order.totalDiscount)}</span>
          </div>
        )}
        {settings.showHsnGstBreakup && (
          <>
            <div className="flex justify-between text-[0.9em]">
              <span>Taxable Value:</span>
              <span className="font-extrabold">{formatINRDecimals(order.totalTaxable)}</span>
            </div>
            <div className="flex justify-between text-[0.9em]">
              <span>{order.isInterstate ? 'IGST:' : 'CGST + SGST:'}</span>
              <span className="font-extrabold">{formatINRDecimals(order.totalTax)}</span>
            </div>
          </>
        )}
        {order.deliveryCharge ? (
          <div className="flex justify-between">
            <span>Delivery:</span>
            <span className="font-extrabold">{formatINRDecimals(order.deliveryCharge)}</span>
          </div>
        ) : null}
        <div className="flex justify-between text-[1.25em] font-black border-t-2 border-b-2 border-black py-1 my-1">
          <span>NET TOTAL:</span>
          <span>{formatINR(grandTotal)}</span>
        </div>
        <div className="flex justify-between text-[0.94em] font-extrabold">
          <span>Paid ({(order.paymentMode || 'cash').toUpperCase()}):</span>
          <span>{formatINR(order.amountPaid)}</span>
        </div>
        <div className="flex justify-between font-black text-[1em]">
          <span>BALANCE DUE:</span>
          <span>{formatINR(balanceDue)}</span>
        </div>
      </div>

      {settings.showAmountInWords && (
        <div className="text-[0.86em] font-extrabold text-center border-b-2 border-dashed border-black pb-1.5">
          {numberToIndianWords(grandTotal)}
        </div>
      )}

      {/* UPI QR on Thermal Receipt */}
      {settings.showUpiQr && qrDataUrl && (
        <div className="flex flex-col items-center py-1.5 border-b-2 border-dashed border-black">
          <img
            src={qrDataUrl}
            alt="Scan UPI QR to Pay"
            className={isNarrow58 ? 'w-24 h-24' : 'w-28 h-28'}
          />
          <div className="text-[0.88em] font-black mt-1">
            Scan UPI: {distributorSettings.upiVpa || 'aryanagency@upi'}
          </div>
        </div>
      )}

      {/* Thermal Footer */}
      <div className="text-center text-[0.88em] font-extrabold pt-0.5 space-y-0.5">
        {settings.footerNote && <div className="font-black text-[0.96em]">{settings.footerNote}</div>}
        <div className="text-[0.8em] font-bold">Computer Generated Bill • E.&amp;O.E.</div>
      </div>
    </div>
  );

  const renderSheetContent = (copyLabel?: string) => {
    const isModern = settings.template === 'modern_executive';
    const isCompact = settings.template === 'compact_wholesale';
    const isMinimal = settings.template === 'minimal_inksaver';
    const isClassic = settings.template === 'classic_gst';

    const borderClass = isMinimal || settings.monochromeMode ? 'border-black' : 'border-slate-300';
    const strongBorderClass = isMinimal || settings.monochromeMode ? 'border-black' : 'border-slate-800';
    const mutedText = isMinimal || settings.monochromeMode ? 'text-black' : 'text-slate-600';
    const cellPad = isCompact ? 'py-1 px-1.5' : 'py-1.5 px-2';

    return (
      <div
        className={`text-slate-950 font-sans leading-snug ${
          isClassic ? `border ${strongBorderClass} p-3` : ''
        }`}
      >
        {/* ================= HEADER SECTION ================= */}
        {isModern ? (
          <div
            className="rounded-sm p-3.5 mb-3 flex items-start justify-between gap-4"
            style={{
              backgroundColor: settings.monochromeMode ? '#ffffff' : accent,
              color: settings.monochromeMode ? '#000000' : '#ffffff',
              border: settings.monochromeMode ? '1.5px solid #000000' : 'none'
            }}
          >
            <div className="flex items-start gap-3">
              {!settings.monochromeMode && (
                <img
                  src={APNA_STORE_LOGO_URL}
                  alt="Apna Store Logo"
                  className="w-14 h-14 rounded-xl object-cover shrink-0 shadow-sm bg-white"
                />
              )}
              <div>
                <div className="text-[1.45em] font-black tracking-tight">APNA STORE</div>
                <div className="text-[0.9em] opacity-90">{settings.businessTagline}</div>
                <div className="text-[0.84em] opacity-85 mt-1">{ARYAN_AGENCY_PROFILE.fullAddress}</div>
                <div className="text-[0.84em] font-mono opacity-90 mt-0.5">
                  Ph: {ARYAN_AGENCY_PROFILE.supportPhoneFormatted}
                  {settings.showGstin ? ` · GSTIN: ${ARYAN_AGENCY_PROFILE.gstin}` : ''}
                </div>
              </div>
            </div>
            <div className="text-right shrink-0">
              {copyLabel && (
                <div className="text-[0.75em] font-bold uppercase tracking-widest opacity-85 mb-0.5">
                  {copyLabel}
                </div>
              )}
              <div className="text-[1.3em] font-black uppercase tracking-wide">
                {settings.invoiceTitle || 'TAX INVOICE'}
              </div>
              <div className="font-mono text-[1em] font-bold mt-1">{invoiceNo}</div>
              <div className="font-mono text-[0.85em] opacity-90">{formattedDate}</div>
            </div>
          </div>
        ) : isCompact ? (
          <div className={`flex items-start justify-between gap-3 pb-2 mb-2 border-b-2 ${strongBorderClass}`}>
            <div className="flex items-center gap-2.5">
              {!settings.monochromeMode && (
                <img
                  src={APNA_STORE_LOGO_URL}
                  alt="Apna Store Logo"
                  className="w-10 h-10 rounded-lg object-cover shrink-0"
                />
              )}
              <div>
                <div className="flex items-baseline gap-2">
                  <span className="text-[1.25em] font-black tracking-tight" style={{ color: accent }}>
                    APNA STORE
                  </span>
                  <span className={`text-[0.85em] ${mutedText}`}>{settings.businessTagline}</span>
                </div>
                <div className={`text-[0.82em] ${mutedText}`}>
                  {ARYAN_AGENCY_PROFILE.fullAddress} · Ph: {ARYAN_AGENCY_PROFILE.supportPhoneFormatted}
                  {settings.showGstin ? ` · GSTIN: ${ARYAN_AGENCY_PROFILE.gstin}` : ''}
                </div>
              </div>
            </div>
            <div className="text-right shrink-0">
              <div className="text-[1em] font-black uppercase" style={{ color: accent }}>
                {settings.invoiceTitle || 'TAX INVOICE'}
              </div>
              {copyLabel && <div className="text-[0.72em] font-bold uppercase">{copyLabel}</div>}
              <div className="font-mono text-[0.9em] font-bold">{invoiceNo} · {formattedDate}</div>
            </div>
          </div>
        ) : (
          <div className={`text-center pb-2.5 mb-3 border-b-2 ${strongBorderClass}`}>
            <div className="flex items-center justify-between text-[0.78em] font-bold uppercase tracking-wider mb-1">
              <span className={mutedText}>{settings.showGstin ? `GSTIN: ${ARYAN_AGENCY_PROFILE.gstin}` : ''}</span>
              <span style={{ color: accent }}>{settings.invoiceTitle || 'TAX INVOICE'}</span>
              <span className={mutedText}>{copyLabel || 'ORIGINAL FOR RECIPIENT'}</span>
            </div>
            <div className="flex items-center justify-center gap-3">
              {!settings.monochromeMode && !isMinimal && (
                <img
                  src={APNA_STORE_LOGO_URL}
                  alt="Apna Store Logo"
                  className="w-12 h-12 rounded-xl object-cover shrink-0"
                />
              )}
              <div className="text-center">
                <div className="text-[1.6em] font-black tracking-tight" style={{ color: accent }}>
                  APNA STORE
                </div>
                <div className="text-[0.92em] font-semibold">{settings.businessTagline}</div>
              </div>
            </div>
            <div className={`text-[0.86em] ${mutedText} mt-0.5`}>{ARYAN_AGENCY_PROFILE.fullAddress}</div>
            <div className={`text-[0.84em] font-mono ${mutedText} mt-0.5`}>
              Phone: {ARYAN_AGENCY_PROFILE.supportPhoneFormatted} · Email: {ARYAN_AGENCY_PROFILE.email}
              {settings.showGstin ? ` · PAN: ${ARYAN_AGENCY_PROFILE.panNumber}` : ''}
            </div>
          </div>
        )}

        {/* ================= BUYER & INVOICE META GRID ================= */}
        <div
          className={`grid grid-cols-2 gap-3 pb-2.5 mb-3 border-b ${borderClass} ${
            isCompact ? 'text-[0.92em]' : ''
          }`}
        >
          <div className="space-y-0.5">
            <div className={`text-[0.78em] uppercase font-bold tracking-wider ${mutedText}`}>
              Billed To (Party / Consignee)
            </div>
            <div className="text-[1.08em] font-bold text-black">{order.retailerName}</div>
            {order.retailerAddress && <div className={mutedText}>{order.retailerAddress}</div>}
            <div className={mutedText}>
              <b>Phone:</b> {order.retailerPhone || '—'} · <b>Beat:</b> {order.beatName}
            </div>
            {settings.showGstin && order.retailerGstin && (
              <div className="font-mono font-semibold">GSTIN: {order.retailerGstin}</div>
            )}
          </div>

          <div className="text-right font-mono space-y-0.5 tabular-nums">
            <div>
              <span className={`font-sans ${mutedText}`}>Invoice No: </span>
              <b className="text-[1.05em]">{invoiceNo}</b>
            </div>
            <div>
              <span className={`font-sans ${mutedText}`}>Invoice Date: </span>
              <b>{formattedDate}</b>
            </div>
            {order.dueDate && (
              <div>
                <span className={`font-sans ${mutedText}`}>Due Date: </span>
                <span>{order.dueDate}</span>
              </div>
            )}
            <div>
              <span className={`font-sans ${mutedText}`}>Payment Mode: </span>
              <span className="uppercase font-semibold">{(order.paymentMode || 'credit').replace('_', ' ')}</span>
            </div>
            <div>
              <span className={`font-sans ${mutedText}`}>Place of Supply: </span>
              <span>{order.isInterstate ? 'Inter-State (IGST)' : '09 - Uttar Pradesh'}</span>
            </div>
          </div>
        </div>

        {/* ================= ITEMIZED TABLE ================= */}
        <table className={`w-full text-left border-collapse border ${borderClass}`}>
          <thead>
            <tr
              className="uppercase text-[0.8em] font-bold border-b"
              style={{
                backgroundColor: isMinimal || settings.monochromeMode ? '#ffffff' : isModern ? '#f1f5f9' : '#f8fafc',
                borderColor: isMinimal || settings.monochromeMode ? '#000000' : '#cbd5e1',
                color: isMinimal || settings.monochromeMode ? '#000000' : accent
              }}
            >
              <th className={`${cellPad} w-7 text-center border-r ${borderClass}`}>#</th>
              <th className={`${cellPad} border-r ${borderClass}`}>Description of Goods</th>
              {settings.showHsnGstBreakup && (
                <th className={`${cellPad} border-r ${borderClass}`}>HSN</th>
              )}
              <th className={`${cellPad} text-center border-r ${borderClass}`}>Qty (Cs/Pc)</th>
              <th className={`${cellPad} text-right border-r ${borderClass}`}>Rate (₹)</th>
              <th className={`${cellPad} text-right border-r ${borderClass}`}>Disc.</th>
              {settings.showHsnGstBreakup && (
                <>
                  <th className={`${cellPad} text-right border-r ${borderClass}`}>Taxable</th>
                  <th className={`${cellPad} text-center border-r ${borderClass}`}>GST</th>
                </>
              )}
              <th className={`${cellPad} text-right`}>Total (₹)</th>
            </tr>
          </thead>
          <tbody className={`divide-y ${borderClass}`}>
            {(order.items || []).map((item, idx) => {
              const rate = item.unitPricePiece ?? item.unitPrice;
              const lineTotal = item.netTotal ?? item.totalAmount;
              return (
                <tr key={idx}>
                  <td className={`${cellPad} text-center font-mono tabular-nums border-r ${borderClass}`}>
                    {idx + 1}
                  </td>
                  <td className={`${cellPad} border-r ${borderClass}`}>
                    <div className="font-semibold text-black">{item.productName}</div>
                    {settings.showBatchSku && (
                      <div className={`text-[0.82em] font-mono ${mutedText}`}>
                        SKU: {item.sku}
                        {item.batchNumber ? ` · Batch: ${item.batchNumber}` : ''}
                      </div>
                    )}
                  </td>
                  {settings.showHsnGstBreakup && (
                    <td className={`${cellPad} font-mono tabular-nums border-r ${borderClass}`}>
                      {item.hsnCode || '—'}
                    </td>
                  )}
                  <td className={`${cellPad} text-center font-mono tabular-nums border-r ${borderClass}`}>
                    <b>{item.cases} cs</b>
                    {item.loosePcs > 0 ? ` +${item.loosePcs}` : ''}
                    <span className={`block text-[0.8em] ${mutedText}`}>({item.totalPieces} pcs)</span>
                  </td>
                  <td className={`${cellPad} text-right font-mono tabular-nums border-r ${borderClass}`}>
                    {formatINRDecimals(rate)}
                  </td>
                  <td className={`${cellPad} text-right font-mono tabular-nums border-r ${borderClass}`}>
                    {item.discountAmount > 0 ? `-${formatINRDecimals(item.discountAmount)}` : '—'}
                  </td>
                  {settings.showHsnGstBreakup && (
                    <>
                      <td className={`${cellPad} text-right font-mono tabular-nums border-r ${borderClass}`}>
                        {formatINRDecimals(item.taxableAmount)}
                      </td>
                      <td className={`${cellPad} text-center font-mono tabular-nums border-r ${borderClass}`}>
                        {item.gstRate}%
                      </td>
                    </>
                  )}
                  <td className={`${cellPad} text-right font-mono tabular-nums font-bold text-black`}>
                    {formatINRDecimals(lineTotal)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* ================= GST SLAB SUMMARY (OPTIONAL) ================= */}
        {settings.showHsnGstBreakup && gstSlabs.length > 0 && !isCompact && (
          <div className="mt-2.5">
            <table className={`w-full text-left border-collapse border ${borderClass} text-[0.86em] font-mono tabular-nums`}>
              <thead>
                <tr className={`border-b ${borderClass} ${isMinimal || settings.monochromeMode ? '' : 'bg-slate-50'}`}>
                  <th className="py-1 px-2 font-sans font-bold">GST Slab</th>
                  <th className="py-1 px-2 text-right font-sans font-bold">Taxable (₹)</th>
                  {order.isInterstate ? (
                    <th className="py-1 px-2 text-right font-sans font-bold">IGST (₹)</th>
                  ) : (
                    <>
                      <th className="py-1 px-2 text-right font-sans font-bold">CGST (₹)</th>
                      <th className="py-1 px-2 text-right font-sans font-bold">SGST (₹)</th>
                    </>
                  )}
                  <th className="py-1 px-2 text-right font-sans font-bold">Total Tax (₹)</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${borderClass}`}>
                {gstSlabs.map(slab => (
                  <tr key={slab.rate}>
                    <td className="py-1 px-2 font-semibold">{slab.rate}% GST</td>
                    <td className="py-1 px-2 text-right">{formatINRDecimals(slab.taxable)}</td>
                    {order.isInterstate ? (
                      <td className="py-1 px-2 text-right">{formatINRDecimals(slab.igst)}</td>
                    ) : (
                      <>
                        <td className="py-1 px-2 text-right">{formatINRDecimals(slab.cgst)}</td>
                        <td className="py-1 px-2 text-right">{formatINRDecimals(slab.sgst)}</td>
                      </>
                    )}
                    <td className="py-1 px-2 text-right font-semibold">{formatINRDecimals(slab.totalTax)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* ================= AMOUNT IN WORDS ================= */}
        {settings.showAmountInWords && (
          <div className={`mt-2.5 px-2.5 py-1.5 border ${borderClass} text-[0.88em]`}>
            <span className={`font-semibold uppercase text-[0.85em] mr-2 ${mutedText}`}>
              Amount in Words:
            </span>
            <span className="font-bold text-black">{numberToIndianWords(grandTotal)}</span>
          </div>
        )}

        {/* ================= BOTTOM SUMMARY & BANK / UPI QR ================= */}
        <div className="mt-3 grid grid-cols-12 gap-3 items-start">
          {/* Left: Bank Details, UPI QR, Terms */}
          <div className="col-span-7 space-y-2">
            {(settings.showBankUpi || settings.showUpiQr) && (
              <div className={`p-2.5 border ${borderClass} flex items-center justify-between gap-3`}>
                {settings.showBankUpi && (
                  <div className="space-y-0.5 text-[0.86em]">
                    <div className="font-bold uppercase text-[0.85em]" style={{ color: accent }}>
                      Bank &amp; UPI Payment Details
                    </div>
                    <div>
                      <b>A/C Name:</b> {distributorSettings.upiPayeeName || 'ARYAN AGENCY'}
                    </div>
                    <div>
                      <b>Bank:</b> {distributorSettings.upiBankName || 'State Bank of India'} ·{' '}
                      <b>IFSC:</b> {distributorSettings.upiIfscCode || 'SBIN0000612'}
                    </div>
                    <div>
                      <b>UPI ID:</b>{' '}
                      <span className="font-mono font-bold">
                        {distributorSettings.upiVpa || 'aryanagency@upi'}
                      </span>
                    </div>
                  </div>
                )}
                {settings.showUpiQr && qrDataUrl && (
                  <div className="text-center shrink-0">
                    <img src={qrDataUrl} alt="UPI QR" className="w-16 h-16 border border-slate-200 p-0.5" />
                    <div className="text-[0.72em] font-mono font-bold mt-0.5">Scan to Pay</div>
                  </div>
                )}
              </div>
            )}

            {settings.showTerms && settings.termsText && (
              <div className={`text-[0.8em] ${mutedText} whitespace-pre-line leading-tight`}>
                <div className="font-bold text-black uppercase text-[0.85em] mb-0.5">Terms &amp; Conditions</div>
                {settings.termsText}
              </div>
            )}
          </div>

          {/* Right: Financial Totals Box */}
          <div
            className={`col-span-5 p-2.5 border ${borderClass} font-mono tabular-nums space-y-1 text-[0.92em] ${
              isMinimal || settings.monochromeMode ? '' : 'bg-slate-50/70'
            }`}
          >
            <div className="flex justify-between">
              <span className="font-sans">Total Packages:</span>
              <span>
                {totalCases} cs{totalLoose > 0 ? ` + ${totalLoose} pc` : ''}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="font-sans">Subtotal:</span>
              <span>{formatINRDecimals(order.subtotal)}</span>
            </div>
            {order.totalDiscount > 0 && (
              <div className="flex justify-between">
                <span className="font-sans">Total Discount:</span>
                <span>-{formatINRDecimals(order.totalDiscount)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="font-sans">Taxable Value:</span>
              <span>{formatINRDecimals(order.totalTaxable)}</span>
            </div>
            <div className="flex justify-between">
              <span className="font-sans">{order.isInterstate ? 'IGST:' : 'CGST + SGST:'}</span>
              <span>{formatINRDecimals(order.totalTax)}</span>
            </div>
            {order.deliveryCharge ? (
              <div className="flex justify-between">
                <span className="font-sans">Delivery:</span>
                <span>{formatINRDecimals(order.deliveryCharge)}</span>
              </div>
            ) : null}
            {order.roundOff ? (
              <div className="flex justify-between text-[0.88em]">
                <span className="font-sans">Round Off:</span>
                <span>{order.roundOff > 0 ? `+${order.roundOff.toFixed(2)}` : order.roundOff.toFixed(2)}</span>
              </div>
            ) : null}
            <div
              className={`pt-1.5 mt-1 border-t ${strongBorderClass} flex justify-between items-baseline text-[1.15em] font-black`}
              style={{ color: accent }}
            >
              <span className="font-sans">Grand Total:</span>
              <span>{formatINR(grandTotal)}</span>
            </div>
            <div className="flex justify-between text-[0.9em] pt-1 border-t border-slate-200">
              <span className="font-sans">Amount Paid:</span>
              <span>{formatINR(order.amountPaid)}</span>
            </div>
            <div className="flex justify-between text-[0.95em] font-bold">
              <span className="font-sans">Balance Due:</span>
              <span>{formatINR(balanceDue)}</span>
            </div>
          </div>
        </div>

        {/* ================= SIGNATURES & FOOTER ================= */}
        {settings.showSignature && (
          <div className={`mt-6 pt-3 border-t ${borderClass} grid grid-cols-2 gap-8 text-center text-[0.88em]`}>
            <div>
              <div className={`h-10 flex items-end justify-center italic ${mutedText}`}>
                Receiver&apos;s Stamp &amp; Signature
              </div>
              <div className={`border-t ${borderClass} pt-1 font-semibold`}>For {order.retailerName}</div>
            </div>
            <div>
              <div className="h-10 flex items-end justify-center font-bold" style={{ color: accent }}>
                Authorized Signatory
              </div>
              <div className={`border-t ${borderClass} pt-1 font-semibold`}>For ARYAN AGENCY</div>
            </div>
          </div>
        )}

        {settings.footerNote && (
          <div className={`mt-3 text-center text-[0.82em] font-medium ${mutedText}`}>
            {settings.footerNote}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={forPrint ? '' : 'space-y-6'}>
      {copyIndices.map(copyIdx => {
        const copyLabel = copiesCount > 1 ? COPY_LABELS[copyIdx] : undefined;
        return (
          <div
            key={copyIdx}
            className={`bg-white relative box-border ${
              forPrint ? 'invoice-print-copy-break' : 'shadow-md border border-slate-300 mx-auto'
            }`}
            style={{
              width: `${widthMm}mm`,
              minHeight: isRoll ? 'auto' : `${heightMm}mm`,
              paddingTop: `${settings.marginTopMm}mm`,
              paddingRight: `${settings.marginRightMm}mm`,
              paddingBottom: `${settings.marginBottomMm}mm`,
              paddingLeft: `${settings.marginLeftMm}mm`,
              fontSize: `${baseFontPx}px`
            }}
          >
            {/* Visual Margin Guide Overlay (Preview Only, Hidden in Print) */}
            {showMarginGuides && !forPrint && (
              <div
                className="pointer-events-none absolute border border-dashed border-blue-400/70"
                style={{
                  top: `${settings.marginTopMm}mm`,
                  right: `${settings.marginRightMm}mm`,
                  bottom: `${settings.marginBottomMm}mm`,
                  left: `${settings.marginLeftMm}mm`
                }}
              />
            )}

            {isThermalLayout ? renderThermalContent(copyLabel) : renderSheetContent(copyLabel)}
          </div>
        );
      })}
    </div>
  );
};

interface InvoicePrintPortalProps {
  order: Order;
  settings: InvoicePrintSettings;
  distributorSettings: DistributorSettings;
}

/**
 * Mounts an off-screen print-only copy of the exact formatted invoice(s) directly
 * into document.body so window.print() outputs ONLY the invoice with zero app shell.
 */
export const InvoicePrintPortal: React.FC<InvoicePrintPortalProps> = ({
  order,
  settings,
  distributorSettings
}) => {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="invoice-print-only-portal">
      <PrintableInvoiceDocument
        order={order}
        settings={settings}
        distributorSettings={distributorSettings}
        forPrint
      />
    </div>,
    document.body
  );
};
