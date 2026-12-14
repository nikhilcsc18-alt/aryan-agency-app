import React, { useMemo, useState } from 'react';
import {
  Printer,
  Save,
  RotateCcw,
  LayoutTemplate,
  Sliders,
  Maximize2,
  ListChecks,
  Check,
  Eye,
  Download,
  Copy,
  AlertCircle
} from 'lucide-react';
import {
  InvoicePageSize,
  InvoicePrintSettings,
  InvoicePrinterType,
  Order
} from '../types';
import { useDistributorSettings } from '../lib/settings';
import {
  DEFAULT_INVOICE_PRINT_SETTINGS,
  INVOICE_TEMPLATE_OPTIONS,
  getPaperDimensionsMm,
  getPresetForPageSize,
  getPresetForPrinter,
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

interface InvoicePrintStudioViewProps {
  orders: Order[];
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

type StudioPanelTab = 'design' | 'printer' | 'margins' | 'sections';

const ACCENT_SWATCHES = [
  { label: 'Classic Navy', value: '#0f172a' },
  { label: 'Royal Blue', value: '#1e3a8a' },
  { label: 'Emerald', value: '#065f46' },
  { label: 'Burgundy', value: '#7f1d1d' },
  { label: 'Jet Black', value: '#000000' }
];

const SAMPLE_PREVIEW_ORDER: Order = {
  id: 'sample_preview_bill',
  orderNumber: 'INV-2026-1042',
  invoiceNumber: 'INV-2026-1042',
  retailerId: 'ret_sample',
  retailerName: 'Paras Kirana Store',
  retailerPhone: '+91 98659 86532',
  retailerAddress: 'Station Road, Utraula, Balrampur (UP)',
  retailerGstin: '09AABCP1234K1Z5',
  beatName: 'Utraula Retail Beat',
  salesmanName: 'Admin Billing',
  orderDate: new Date().toISOString(),
  expectedDeliveryDate: new Date().toISOString().split('T')[0],
  dueDate: new Date(Date.now() + 15 * 86400000).toISOString().split('T')[0],
  items: [
    {
      productId: 'p1',
      sku: 'HB-DIAPER-M',
      productName: 'Honey Bunny Baby Pants Medium (44 Pcs)',
      brand: 'Honey Bunny',
      category: 'Baby Care',
      hsnCode: '96190010',
      gstRate: 12,
      cases: 2,
      loosePcs: 0,
      totalPieces: 24,
      unitPrice: 365,
      unitPricePiece: 365,
      grossAmount: 8760,
      discountAmount: 260,
      taxableAmount: 7589.29,
      cgstAmount: 455.36,
      sgstAmount: 455.35,
      igstAmount: 0,
      totalAmount: 8500,
      netTotal: 8500,
      batchNumber: 'HB26-A1'
    },
    {
      productId: 'p2',
      sku: 'FMCG-BIS-01',
      productName: 'Premium Butter Cookies 100g Family Pack',
      brand: 'Aryan Select',
      category: 'Biscuits & Bakery',
      hsnCode: '19053100',
      gstRate: 18,
      cases: 3,
      loosePcs: 6,
      totalPieces: 78,
      unitPrice: 18.5,
      unitPricePiece: 18.5,
      grossAmount: 1443,
      discountAmount: 43,
      taxableAmount: 1186.44,
      cgstAmount: 106.78,
      sgstAmount: 106.78,
      igstAmount: 0,
      totalAmount: 1400,
      netTotal: 1400,
      batchNumber: 'BK26-09'
    }
  ],
  subtotal: 10203,
  totalDiscount: 303,
  totalTaxable: 8775.73,
  totalCgst: 562.14,
  totalSgst: 562.13,
  totalTax: 1124.27,
  deliveryCharge: 0,
  roundOff: 0,
  grandTotal: 9900,
  finalPayableAmount: 9900,
  amountPaid: 5000,
  outstandingAmount: 4900,
  status: 'confirmed',
  paymentStatus: 'partial',
  paymentMode: 'upi',
  isInterstate: false
};

export const InvoicePrintStudioView: React.FC<InvoicePrintStudioViewProps> = ({
  orders,
  onNotify
}) => {
  const { settings: savedSettings, saveSettings, saving } = useInvoicePrintSettings();
  const { settings: distributorSettings } = useDistributorSettings();

  const [draft, setDraft] = useState<InvoicePrintSettings>(savedSettings);
  const [activePanel, setActivePanel] = useState<StudioPanelTab>('design');
  const [selectedOrderId, setSelectedOrderId] = useState<string>('sample');
  const [previewZoom, setPreviewZoom] = useState<number>(80);
  const [showMarginGuides, setShowMarginGuides] = useState<boolean>(true);
  const [dirty, setDirty] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [printFallbackNote, setPrintFallbackNote] = useState<string | null>(null);

  // Sync draft when server settings finish hydrating (only if user hasn't edited yet)
  React.useEffect(() => {
    if (!dirty) {
      setDraft(savedSettings);
    }
  }, [savedSettings, dirty]);

  const updateDraft = (patch: Partial<InvoicePrintSettings>) => {
    setDirty(true);
    setDraft(prev => ({ ...prev, ...patch }));
  };

  const previewOrder = useMemo(() => {
    if (selectedOrderId === 'sample') return SAMPLE_PREVIEW_ORDER;
    return orders.find(o => o.id === selectedOrderId) || SAMPLE_PREVIEW_ORDER;
  }, [orders, selectedOrderId]);

  const paperDims = useMemo(() => getPaperDimensionsMm(draft), [draft]);

  const handleSave = async () => {
    try {
      await saveSettings(draft);
      setDirty(false);
      onNotify(
        `Invoice print setup saved (${paperDims.label} · ${INVOICE_TEMPLATE_OPTIONS.find(t => t.id === draft.template)?.name}).`,
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Failed to save print settings', 'error');
    }
  };

  const handleReset = () => {
    setDraft(DEFAULT_INVOICE_PRINT_SETTINGS);
    setDirty(true);
    onNotify('Reset to standard A4 Classic GST defaults — click Save to apply.', 'info');
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    try {
      const fileName = await downloadInvoicePdf(previewOrder, draft, distributorSettings);
      onNotify(`Print-ready PDF (${fileName}) downloaded — open to select any Laser or Thermal printer.`, 'success');
    } catch {
      onNotify('Failed to generate invoice PDF.', 'error');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleCopyThermal = () => {
    const txt = buildThermalPlainTextReceipt(previewOrder, draft, distributorSettings);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(txt).then(
        () => onNotify('Thermal receipt text copied — paste in RawBT / Bluetooth Thermal Printer app.', 'success'),
        () => onNotify('Could not copy automatically — use Download PDF instead.', 'info')
      );
    }
  };

  const handleTestPrint = async () => {
    setPrintFallbackNote(null);
    const result = triggerInvoicePrint(draft);
    if (!result.openedDialog) {
      setDownloadingPdf(true);
      try {
        const fileName = await downloadInvoicePdf(previewOrder, draft, distributorSettings);
        setPrintFallbackNote(
          `Is preview window ne browser print popup block kiya hai, isliye exact ${paperDims.label} PDF (${fileName}) automatically download ho gaya hai. PDF open karke apna Laser ya Thermal printer select karein, ya live website (aryanagency.in) ko Chrome me khol kar direct print karein.`
        );
        onNotify(`Exact ${paperDims.label} PDF downloaded for printing!`, 'success');
      } finally {
        setDownloadingPdf(false);
      }
    }
  };

  const applyMarginPreset = (top: number, right: number, bottom: number, left: number) => {
    updateDraft({
      marginTopMm: top,
      marginRightMm: right,
      marginBottomMm: bottom,
      marginLeftMm: left
    });
  };

  const panelTabs: { id: StudioPanelTab; label: string; icon: React.ReactNode }[] = [
    { id: 'design', label: 'Design', icon: <LayoutTemplate className="w-3.5 h-3.5 shrink-0" /> },
    { id: 'printer', label: 'Printer & Page', icon: <Printer className="w-3.5 h-3.5 shrink-0" /> },
    { id: 'margins', label: 'Margins & Scale', icon: <Maximize2 className="w-3.5 h-3.5 shrink-0" /> },
    { id: 'sections', label: 'Sections', icon: <ListChecks className="w-3.5 h-3.5 shrink-0" /> }
  ];

  return (
    <div className="space-y-4 pb-12">
      {/* Off-screen Print Portal for Exact Print Output */}
      <InvoicePrintPortal
        order={previewOrder}
        settings={draft}
        distributorSettings={distributorSettings}
      />

      {/* Top Studio Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Invoice Print Setup &amp; Designer
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure page size, margins, thermal/laser printers, copies, and invoice formats for every bill.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleReset}
            className="px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
          {(draft.template === 'thermal_receipt' || paperDims.isRoll) && (
            <button
              type="button"
              onClick={handleCopyThermal}
              className="px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy Thermal Slip</span>
            </button>
          )}
          <button
            type="button"
            disabled={downloadingPdf}
            onClick={handleDownloadPdf}
            className="px-3 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{downloadingPdf ? 'Generating...' : 'Download PDF'}</span>
          </button>
          <button
            type="button"
            onClick={handleTestPrint}
            className="px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print Bill</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : dirty ? 'Save Print Defaults*' : 'Save Print Defaults'}</span>
          </button>
        </div>
      </div>

      {printFallbackNote && (
        <div className="bg-amber-50 border border-amber-200 text-amber-950 px-4 py-2.5 rounded-lg text-xs flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div className="leading-snug font-medium">{printFallbackNote}</div>
        </div>
      )}

      {/* Main 2-Pane Print Designer Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* ================= LEFT PANEL: CONTROLS (5 cols) ================= */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          {/* Panel Sub-Tabs */}
          <div className="grid grid-cols-4 border-b border-slate-200 bg-slate-50">
            {panelTabs.map(tab => {
              const active = activePanel === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActivePanel(tab.id)}
                  className={`py-2.5 px-2 text-[11px] font-semibold flex items-center justify-center gap-1 border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
                    active
                      ? 'border-slate-900 bg-white text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {tab.icon}
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="p-4 space-y-4 text-xs">
            {/* TAB 1: DESIGN FORMATS */}
            {activePanel === 'design' && (
              <>
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Choose Invoice Design Format
                  </div>
                  <div className="space-y-2">
                    {INVOICE_TEMPLATE_OPTIONS.map(tpl => {
                      const selected = draft.template === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => {
                            if (tpl.id === 'thermal_receipt' && !draft.pageSize.startsWith('Thermal')) {
                              updateDraft({
                                template: tpl.id,
                                ...getPresetForPageSize('Thermal80mm')
                              });
                            } else if (tpl.id === 'compact_wholesale' && draft.pageSize.startsWith('Thermal')) {
                              updateDraft({
                                template: tpl.id,
                                ...getPresetForPageSize('A5')
                              });
                            } else if (tpl.id !== 'thermal_receipt' && draft.pageSize.startsWith('Thermal')) {
                              updateDraft({
                                template: tpl.id,
                                ...getPresetForPageSize('A4')
                              });
                            } else {
                              updateDraft({
                                template: tpl.id,
                                monochromeMode: tpl.id === 'minimal_inksaver' ? true : draft.monochromeMode
                              });
                            }
                          }}
                          className={`w-full text-left p-3 rounded-md border transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                            selected
                              ? 'border-slate-900 bg-slate-50'
                              : 'border-slate-200 hover:border-slate-400 bg-white'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 flex items-center gap-2">
                              <span>{tpl.name}</span>
                              <span className="text-[10px] font-mono font-normal text-slate-500">
                                · {tpl.recommendedFor}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">{tpl.subtitle}</div>
                          </div>
                          {selected && <Check className="w-4 h-4 text-slate-900 shrink-0 mt-0.5" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Color & Monochrome */}
                <div className="pt-3 border-t border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      Print Theme Color
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.monochromeMode}
                        onChange={e => updateDraft({ monochromeMode: e.target.checked })}
                      />
                      <span>Black &amp; White (Ink-Saver)</span>
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {ACCENT_SWATCHES.map(sw => (
                      <button
                        key={sw.value}
                        type="button"
                        onClick={() => updateDraft({ accentColor: sw.value, monochromeMode: false })}
                        className={`px-2.5 py-1.5 rounded border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer ${
                          draft.accentColor === sw.value && !draft.monochromeMode
                            ? 'border-slate-900 bg-slate-50 font-semibold'
                            : 'border-slate-200 hover:border-slate-400'
                        }`}
                      >
                        <span
                          className="w-3 h-3 rounded-xs border border-black/20 shrink-0"
                          style={{ backgroundColor: sw.value }}
                        />
                        <span>{sw.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Custom Title & Tagline */}
                <div className="pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Invoice Heading
                    </label>
                    <input
                      type="text"
                      value={draft.invoiceTitle}
                      onChange={e => updateDraft({ invoiceTitle: e.target.value })}
                      placeholder="TAX INVOICE"
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Business Subtitle / Tagline
                    </label>
                    <input
                      type="text"
                      value={draft.businessTagline}
                      onChange={e => updateDraft({ businessTagline: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
              </>
            )}

            {/* TAB 2: PRINTER & PAGE SETUP */}
            {activePanel === 'printer' && (
              <>
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Printer Type
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {([
                      { id: 'standard', title: 'Laser / Inkjet', desc: 'A4, A5, Letter' },
                      { id: 'thermal', title: 'Thermal POS', desc: '80mm / 58mm Roll' },
                      { id: 'dot_matrix', title: 'Dot Matrix', desc: 'Continuous / Carbon' }
                    ] as { id: InvoicePrinterType; title: string; desc: string }[]).map(pt => (
                      <button
                        key={pt.id}
                        type="button"
                        onClick={() => updateDraft(getPresetForPrinter(pt.id, draft))}
                        className={`p-2.5 rounded-md border text-left cursor-pointer transition-colors ${
                          draft.printerType === pt.id
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 hover:border-slate-400 text-slate-800'
                        }`}
                      >
                        <div className="font-bold text-xs">{pt.title}</div>
                        <div className={`text-[10px] mt-0.5 ${draft.printerType === pt.id ? 'text-slate-300' : 'text-slate-500'}`}>
                          {pt.desc}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Page Size Presets */}
                <div className="pt-3 border-t border-slate-200 space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Paper / Roll Size
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {([
                      { id: 'A4', label: 'A4 Sheet', sub: '210 × 297 mm' },
                      { id: 'A5', label: 'A5 Half-Page', sub: '148 × 210 mm' },
                      { id: 'Letter', label: 'US Letter', sub: '216 × 279 mm' },
                      { id: 'Thermal80mm', label: 'Thermal 80mm', sub: '3-inch POS Roll' },
                      { id: 'Thermal58mm', label: 'Thermal 58mm', sub: '2-inch POS Roll' },
                      { id: 'Custom', label: 'Custom Size', sub: 'Set Exact mm' }
                    ] as { id: InvoicePageSize; label: string; sub: string }[]).map(sz => (
                      <button
                        key={sz.id}
                        type="button"
                        onClick={() => {
                          if (sz.id === 'Custom') {
                            updateDraft({ pageSize: 'Custom' });
                          } else {
                            updateDraft(getPresetForPageSize(sz.id));
                          }
                        }}
                        className={`p-2 rounded-md border text-left cursor-pointer ${
                          draft.pageSize === sz.id
                            ? 'border-slate-900 bg-slate-50 font-semibold'
                            : 'border-slate-200 hover:border-slate-400'
                        }`}
                      >
                        <div className="text-xs font-bold text-slate-900">{sz.label}</div>
                        <div className="text-[10px] font-mono text-slate-500">{sz.sub}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Custom Width & Height Inputs */}
                {draft.pageSize === 'Custom' && (
                  <div className="grid grid-cols-2 gap-3 p-3 bg-slate-50 border border-slate-200 rounded-md">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Page Width (mm)
                      </label>
                      <input
                        type="number"
                        min={48}
                        max={420}
                        value={draft.customWidthMm}
                        onChange={e => updateDraft({ customWidthMm: Math.max(48, Number(e.target.value) || 80) })}
                        className="w-full px-2.5 py-1.5 font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Page Height (mm)
                      </label>
                      <input
                        type="number"
                        min={60}
                        max={600}
                        value={draft.customHeightMm}
                        onChange={e => updateDraft({ customHeightMm: Math.max(60, Number(e.target.value) || 210) })}
                        className="w-full px-2.5 py-1.5 font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                )}

                {/* Orientation & Copies */}
                <div className="pt-3 border-t border-slate-200 grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                      Orientation
                    </label>
                    <div className="grid grid-cols-2 border border-slate-200 rounded-md overflow-hidden">
                      {(['portrait', 'landscape'] as const).map(ori => (
                        <button
                          key={ori}
                          type="button"
                          disabled={paperDims.isRoll}
                          onClick={() => updateDraft({ orientation: ori })}
                          className={`py-1.5 text-xs font-semibold capitalize cursor-pointer disabled:opacity-40 ${
                            draft.orientation === ori ? 'bg-slate-900 text-white' : 'bg-white text-slate-600'
                          }`}
                        >
                          {ori}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                      Print Copies
                    </label>
                    <div className="grid grid-cols-3 border border-slate-200 rounded-md overflow-hidden">
                      {([1, 2, 3] as const).map(c => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => updateDraft({ copies: c })}
                          className={`py-1.5 text-xs font-mono font-semibold cursor-pointer ${
                            draft.copies === c ? 'bg-slate-900 text-white' : 'bg-white text-slate-600'
                          }`}
                        >
                          {c}x
                        </button>
                      ))}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-1">
                      {draft.copies === 1
                        ? 'Original only'
                        : draft.copies === 2
                        ? 'Original + Duplicate'
                        : 'Original + Duplicate + Triplicate'}
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* TAB 3: MARGINS & FONT SCALE */}
            {activePanel === 'margins' && (
              <>
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Quick Margin Presets
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: '0mm Edge', vals: [0, 0, 0, 0] },
                      { label: '2mm Thermal', vals: [2, 2, 4, 2] },
                      { label: '5mm Compact', vals: [5, 5, 5, 5] },
                      { label: '8mm Standard', vals: [8, 8, 8, 8] },
                      { label: '14mm Wide', vals: [14, 14, 14, 14] }
                    ].map(preset => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => applyMarginPreset(preset.vals[0], preset.vals[1], preset.vals[2], preset.vals[3])}
                        className="px-2.5 py-1.5 border border-slate-300 hover:bg-slate-100 rounded text-[11px] font-semibold text-slate-700 cursor-pointer"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 4 Independent Sliders + Inputs */}
                <div className="pt-3 border-t border-slate-200 grid grid-cols-2 gap-3">
                  {([
                    { key: 'marginTopMm', label: 'Top Margin (mm)' },
                    { key: 'marginBottomMm', label: 'Bottom Margin (mm)' },
                    { key: 'marginLeftMm', label: 'Left Margin (mm)' },
                    { key: 'marginRightMm', label: 'Right Margin (mm)' }
                  ] as const).map(item => (
                    <div key={item.key} className="space-y-1">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] font-medium text-slate-600">{item.label}</label>
                        <span className="font-mono tabular-nums font-bold text-slate-900">
                          {draft[item.key]} mm
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="range"
                          min={0}
                          max={30}
                          step={1}
                          value={draft[item.key]}
                          onChange={e => updateDraft({ [item.key]: Number(e.target.value) })}
                          className="flex-1 accent-slate-900"
                        />
                        <input
                          type="number"
                          min={0}
                          max={40}
                          value={draft[item.key]}
                          onChange={e => updateDraft({ [item.key]: Math.max(0, Math.min(40, Number(e.target.value) || 0)) })}
                          className="w-14 px-1.5 py-1 text-right font-mono tabular-nums border border-slate-300 rounded text-xs"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Font Scale */}
                <div className="pt-3 border-t border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      Text / Font Size Scale
                    </span>
                    <span className="font-mono tabular-nums font-bold text-slate-900">{draft.fontScale}%</span>
                  </div>
                  <input
                    type="range"
                    min={80}
                    max={120}
                    step={2}
                    value={draft.fontScale}
                    onChange={e => updateDraft({ fontScale: Number(e.target.value) })}
                    className="w-full accent-slate-900"
                  />
                  <div className="flex justify-between text-[10px] font-mono text-slate-400">
                    <span>80% Compact</span>
                    <span>100% Normal</span>
                    <span>120% Large</span>
                  </div>
                </div>

                {/* Thermal Ink Darkness / Font Boldness */}
                <div className="pt-3 border-t border-slate-200 space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Thermal Ink Darkness &amp; Boldness
                  </div>
                  <div className="grid grid-cols-3 border border-slate-200 rounded-md overflow-hidden text-xs">
                    {([
                      { id: 'standard', label: 'Standard' },
                      { id: 'dark', label: 'Dark Bold' },
                      { id: 'extra_dark', label: 'Extra Dark' }
                    ] as const).map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => updateDraft({ thermalDarkness: opt.id })}
                        className={`py-1.5 font-semibold cursor-pointer ${
                          (draft.thermalDarkness || 'extra_dark') === opt.id
                            ? 'bg-slate-900 text-white'
                            : 'bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Extra Dark uses heavy sans-serif bold strokes so 58mm &amp; 80mm thermal printers print pitch-black.
                  </p>
                </div>

                <label className="pt-2 border-t border-slate-200 flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showMarginGuides}
                    onChange={e => setShowMarginGuides(e.target.checked)}
                  />
                  <span>Show blue dashed margin border guides in preview (never printed)</span>
                </label>
              </>
            )}

            {/* TAB 4: SECTIONS & FOOTER */}
            {activePanel === 'sections' && (
              <>
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Show / Hide Invoice Elements
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {([
                      { key: 'showGstin', label: 'GSTIN & PAN Details' },
                      { key: 'showHsnGstBreakup', label: 'HSN & GST Tax Breakup' },
                      { key: 'showBatchSku', label: 'SKU & Batch Numbers' },
                      { key: 'showBankUpi', label: 'Bank Account & UPI ID' },
                      { key: 'showUpiQr', label: 'Scannable UPI Payment QR' },
                      { key: 'showAmountInWords', label: 'Amount in Words (INR)' },
                      { key: 'showSignature', label: 'Receiver & Auth Signatures' },
                      { key: 'showTerms', label: 'Terms & Conditions' }
                    ] as const).map(opt => (
                      <label
                        key={opt.key}
                        className="flex items-center gap-2 p-2 border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={draft[opt.key]}
                          onChange={e => updateDraft({ [opt.key]: e.target.checked })}
                        />
                        <span className="font-medium text-slate-800">{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-200 space-y-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Terms &amp; Conditions (One per line)
                    </label>
                    <textarea
                      rows={3}
                      value={draft.termsText}
                      onChange={e => updateDraft({ termsText: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Bottom Footer Thank-You Line
                    </label>
                    <input
                      type="text"
                      value={draft.footerNote}
                      onChange={e => updateDraft({ footerNote: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md text-xs"
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* ================= RIGHT PANEL: LIVE WYSIWYG PAPER PREVIEW (7 cols) ================= */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
          {/* Preview Controls Header */}
          <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Eye className="w-4 h-4 text-slate-500 shrink-0" />
              <select
                value={selectedOrderId}
                onChange={e => setSelectedOrderId(e.target.value)}
                className="px-2.5 py-1 bg-white border border-slate-300 rounded text-xs font-medium text-slate-800 max-w-[240px]"
              >
                <option value="sample">Sample GST Bill (INV-2026-1042)</option>
                {orders.slice(0, 20).map(o => (
                  <option key={o.id} value={o.id}>
                    {o.invoiceNumber || o.orderNumber} — {o.retailerName}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-3">
              <span className="font-mono tabular-nums text-[11px] text-slate-600 hidden sm:inline">
                {paperDims.widthMm}×{paperDims.isRoll ? 'Auto' : paperDims.heightMm}mm · M:{draft.marginTopMm}/{draft.marginRightMm}/{draft.marginBottomMm}/{draft.marginLeftMm}
              </span>
              <div className="inline-flex border border-slate-300 rounded overflow-hidden bg-white">
                {[65, 80, 100].map(z => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => setPreviewZoom(z)}
                    className={`px-2 py-1 text-[11px] font-mono font-semibold cursor-pointer ${
                      previewZoom === z ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {z}%
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Paper Desk Canvas */}
          <div className="p-6 bg-slate-200/75 overflow-auto max-h-[760px] flex justify-center">
            <div
              className="origin-top transition-transform duration-150"
              style={{
                transform: `scale(${previewZoom / 100})`
              }}
            >
              <PrintableInvoiceDocument
                order={previewOrder}
                settings={draft}
                distributorSettings={distributorSettings}
                showMarginGuides={showMarginGuides}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
