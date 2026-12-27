import React, { useEffect, useState } from 'react';
import {
  X,
  Printer,
  FileText,
  SlidersHorizontal,
  Download,
  Copy,
  AlertCircle,
  CheckCircle2
} from 'lucide-react';
import { InvoicePageSize, InvoicePrintSettings, InvoiceTemplateId, Order } from '../types';
import { useDistributorSettings } from '../lib/settings';
import {
  INVOICE_TEMPLATE_OPTIONS,
  getPaperDimensionsMm,
  getPresetForPageSize,
  triggerInvoicePrint,
  useInvoicePrintSettings
} from '../lib/invoicePrintSettings';
import {
  buildThermalPlainTextReceipt,
  downloadInvoicePdf
} from '../lib/invoicePdfGenerator';
import {
  InvoicePrintPortal,
  PrintableInvoiceDocument
} from './PrintableInvoiceDocument';
import { RetailerOrderStatusModal } from './RetailerOrderStatusModal';
import { useAuth } from '../context/AuthContext';

interface InvoiceModalProps {
  order: Order | null;
  onClose: () => void;
  onOpenPrintStudio?: () => void;
}

export const InvoiceModal: React.FC<InvoiceModalProps> = ({
  order,
  onClose,
  onOpenPrintStudio
}) => {
  const { isRetailer } = useAuth();
  const { settings: distributorSettings } = useDistributorSettings();
  const { settings: savedPrintSettings } = useInvoicePrintSettings();
  const [localSettings, setLocalSettings] = useState<InvoicePrintSettings>(savedPrintSettings);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [printNotice, setPrintNotice] = useState<{ type: 'info' | 'success'; text: string } | null>(null);

  useEffect(() => {
    setLocalSettings(savedPrintSettings);
    setPrintNotice(null);
  }, [savedPrintSettings, order?.id]);

  if (!order) return null;

  // Customer / Retailer Mobile App: show clean animated e-commerce order status + PDF download ONLY (no print studio)
  if (isRetailer) {
    return <RetailerOrderStatusModal order={order} onClose={onClose} />;
  }

  const paperDims = getPaperDimensionsMm(localSettings);
  const isThermal = localSettings.template === 'thermal_receipt' || paperDims.isRoll;

  const handleQuickPage = (pageSize: InvoicePageSize) => {
    setPrintNotice(null);
    setLocalSettings(prev => ({
      ...prev,
      ...getPresetForPageSize(pageSize)
    }));
  };

  const handleQuickTemplate = (template: InvoiceTemplateId) => {
    setPrintNotice(null);
    setLocalSettings(prev => {
      if (template === 'thermal_receipt' && !prev.pageSize.startsWith('Thermal')) {
        return { ...prev, template, ...getPresetForPageSize('Thermal80mm') };
      }
      if (template !== 'thermal_receipt' && prev.pageSize.startsWith('Thermal')) {
        return { ...prev, template, ...getPresetForPageSize('A4') };
      }
      return { ...prev, template };
    });
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    try {
      const fileName = await downloadInvoicePdf(order, localSettings, distributorSettings);
      setPrintNotice({
        type: 'success',
        text: `Print-ready PDF (${fileName}) downloaded! Is PDF ko khol kar apna Laser, Inkjet ya Thermal printer select karke seedha print karein.`
      });
    } catch {
      setPrintNotice({
        type: 'info',
        text: 'PDF generate karne me error aaya — dobara try karein.'
      });
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handlePrint = async () => {
    setPrintNotice(null);
    const result = triggerInvoicePrint(localSettings);
    if (!result.openedDialog) {
      // Embedded preview iframe or mobile WebView blocked native OS print dialog ->
      // automatically generate & download exact-mm PDF so user is never stuck!
      setDownloadingPdf(true);
      try {
        const fileName = await downloadInvoicePdf(order, localSettings, distributorSettings);
        setPrintNotice({
          type: 'info',
          text: `Is preview window / mobile app ne browser print popup block kiya, isliye exact ${paperDims.label} PDF (${fileName}) automatically download ho gaya hai. PDF khol kar apna printer (Laser / Thermal) select karein, ya Chrome me live app khol kar direct print karein.`
        });
      } finally {
        setDownloadingPdf(false);
      }
    }
  };

  const handleCopyThermalText = () => {
    const txt = buildThermalPlainTextReceipt(order, localSettings, distributorSettings);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(txt).then(
        () =>
          setPrintNotice({
            type: 'success',
            text: `Thermal slip (${localSettings.pageSize === 'Thermal58mm' ? '58mm' : '80mm'}) copy ho gaya — RawBT / Thermer Bluetooth printer app me paste karke print karein.`
          }),
        () =>
          setPrintNotice({
            type: 'info',
            text: 'Clipboard blocked — kripya Download PDF button use karein.'
          })
      );
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto print:hidden">
      {/* Off-screen Print Portal so direct printing outputs ONLY the clean formatted invoice */}
      <InvoicePrintPortal
        order={order}
        settings={localSettings}
        distributorSettings={distributorSettings}
      />

      <div className="bg-white rounded-lg shadow-2xl border border-slate-300 max-w-5xl w-full max-h-[96vh] flex flex-col">
        {/* Top Action & Quick Printer Switcher Bar */}
        <div className="px-4 py-3 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2 rounded-t-lg">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="font-bold text-xs tracking-wide truncate">
              Invoice Print · {order.invoiceNumber || order.orderNumber}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Quick Paper Selector */}
            <div className="inline-flex bg-slate-800 rounded border border-slate-700 overflow-hidden text-[11px]">
              {([
                { id: 'A4', label: 'A4' },
                { id: 'A5', label: 'A5' },
                { id: 'Thermal80mm', label: '80mm' },
                { id: 'Thermal58mm', label: '58mm' }
              ] as { id: InvoicePageSize; label: string }[]).map(p => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleQuickPage(p.id)}
                  className={`px-2 py-1 font-mono font-semibold whitespace-nowrap cursor-pointer ${
                    localSettings.pageSize === p.id
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* Quick Template Format Dropdown */}
            <select
              value={localSettings.template}
              onChange={e => handleQuickTemplate(e.target.value as InvoiceTemplateId)}
              className="px-2 py-1 bg-slate-800 border border-slate-700 rounded text-[11px] font-medium text-white"
            >
              {INVOICE_TEMPLATE_OPTIONS.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>

            {/* Quick Copies Selector */}
            <select
              value={localSettings.copies}
              onChange={e => setLocalSettings(prev => ({ ...prev, copies: Number(e.target.value) as 1 | 2 | 3 }))}
              className="px-2 py-1 bg-slate-800 border border-slate-700 rounded text-[11px] font-mono text-white"
              title="Copies"
            >
              <option value={1}>1 Copy</option>
              <option value={2}>2 Copies</option>
              <option value={3}>3 Copies</option>
            </select>

            {onOpenPrintStudio && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPrintStudio();
                }}
                className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold rounded text-[11px] flex items-center gap-1 whitespace-nowrap cursor-pointer"
                title="Customize Page Size, Margins & Design Defaults"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Margins</span>
              </button>
            )}

            {isThermal && (
              <button
                type="button"
                onClick={handleCopyThermalText}
                className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 font-semibold rounded text-[11px] flex items-center gap-1 whitespace-nowrap cursor-pointer"
                title="Copy plain thermal slip for RawBT / Bluetooth Thermal App"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Thermal Text</span>
              </button>
            )}

            <button
              type="button"
              disabled={downloadingPdf}
              onClick={handleDownloadPdf}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold rounded text-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloadingPdf ? 'Generating...' : 'Download PDF'}</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded text-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Bill</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1 text-slate-300 hover:text-white cursor-pointer"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Helpful Inline Print Status / Fallback Banner */}
        {printNotice && (
          <div
            className={`px-4 py-2.5 border-b text-xs flex items-start justify-between gap-3 ${
              printNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-200 text-amber-950'
            }`}
          >
            <div className="flex items-start gap-2">
              {printNotice.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              )}
              <span className="font-medium leading-snug">{printNotice.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setPrintNotice(null)}
              className="text-slate-500 hover:text-slate-800 shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Sub-strip showing active paper & margin specs */}
        <div className="px-4 py-1.5 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 font-mono">
          <span>
            Paper: <b>{paperDims.label}</b> ({paperDims.widthMm}×{paperDims.isRoll ? 'Auto' : paperDims.heightMm}mm) ·
            Margins (T/R/B/L): {localSettings.marginTopMm}/{localSettings.marginRightMm}/{localSettings.marginBottomMm}/{localSettings.marginLeftMm}mm ·
            Scale: {localSettings.fontScale}%
          </span>
          <span className="font-sans text-slate-500">
            Print dialog me &ldquo;Margins: None&rdquo; aur &ldquo;Scale: 100%&rdquo; rakhein. Mobile / Thermal ke liye Download PDF use karein.
          </span>
        </div>

        {/* Live Paper Preview Stage */}
        <div className="p-4 sm:p-6 bg-slate-200/80 overflow-auto flex-1 flex justify-center">
          <div className="origin-top">
            <PrintableInvoiceDocument
              order={order}
              settings={localSettings}
              distributorSettings={distributorSettings}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
