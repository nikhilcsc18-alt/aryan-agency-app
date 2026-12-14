import { useEffect, useState } from 'react';
import { InvoicePageSize, InvoicePrintSettings, InvoicePrinterType, InvoiceTemplateId } from '../types';
import { api } from './api';

export const DEFAULT_INVOICE_PRINT_SETTINGS: InvoicePrintSettings = {
  template: 'classic_gst',
  printerType: 'standard',
  pageSize: 'A4',
  orientation: 'portrait',
  customWidthMm: 210,
  customHeightMm: 297,
  marginTopMm: 8,
  marginRightMm: 8,
  marginBottomMm: 8,
  marginLeftMm: 8,
  fontScale: 100,
  copies: 1,
  accentColor: '#0f172a',
  monochromeMode: false,
  invoiceTitle: 'TAX INVOICE',
  businessTagline: 'Powered by Aryan Agency • FMCG Distribution',
  showGstin: true,
  showHsnGstBreakup: true,
  showBatchSku: true,
  showBankUpi: true,
  showUpiQr: true,
  showAmountInWords: true,
  showSignature: true,
  showTerms: true,
  termsText:
    '1. Goods once sold will not be accepted back except for verified factory leakage/damage.\n2. Payment due within agreed credit terms. Interest @18% p.a. on overdue bills.\n3. Subject to Balrampur Jurisdiction only.',
  footerNote: 'Thank you for your business!',
  thermalDarkness: 'extra_dark'
};

const STORAGE_KEY = 'aryan_invoice_print_settings_v1';
const UPDATE_EVENT = 'aryan_invoice_print_settings_updated';

export function getLocalInvoicePrintSettings(): InvoicePrintSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_INVOICE_PRINT_SETTINGS;
    return { ...DEFAULT_INVOICE_PRINT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_INVOICE_PRINT_SETTINGS;
  }
}

export function setLocalInvoicePrintSettings(next: InvoicePrintSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(UPDATE_EVENT, { detail: next }));
  } catch {
    // ignore storage quota errors
  }
}

export function getPaperDimensionsMm(settings: InvoicePrintSettings): {
  widthMm: number;
  heightMm: number;
  isRoll: boolean;
  label: string;
} {
  let widthMm = 210;
  let heightMm = 297;
  let isRoll = false;
  let label = 'A4';

  switch (settings.pageSize) {
    case 'A4':
      widthMm = 210;
      heightMm = 297;
      label = 'A4';
      break;
    case 'A5':
      widthMm = 148;
      heightMm = 210;
      label = 'A5 Half-Page';
      break;
    case 'Letter':
      widthMm = 216;
      heightMm = 279;
      label = 'US Letter';
      break;
    case 'Thermal80mm':
      widthMm = 80;
      heightMm = 220;
      isRoll = true;
      label = '80mm Thermal Roll';
      break;
    case 'Thermal58mm':
      widthMm = 58;
      heightMm = 200;
      isRoll = true;
      label = '58mm Thermal Roll';
      break;
    case 'Custom':
      widthMm = Math.max(48, Math.min(420, Number(settings.customWidthMm) || 210));
      heightMm = Math.max(60, Math.min(600, Number(settings.customHeightMm) || 297));
      isRoll = widthMm <= 90;
      label = `Custom (${widthMm}×${heightMm}mm)`;
      break;
  }

  if (!isRoll && settings.orientation === 'landscape') {
    return { widthMm: heightMm, heightMm: widthMm, isRoll: false, label: `${label} Landscape` };
  }

  return { widthMm, heightMm, isRoll, label };
}

export function getPresetForPrinter(
  printerType: InvoicePrinterType,
  current: InvoicePrintSettings
): Partial<InvoicePrintSettings> {
  if (printerType === 'thermal') {
    const is58 = current.pageSize === 'Thermal58mm';
    return {
      printerType: 'thermal',
      pageSize: is58 ? 'Thermal58mm' : 'Thermal80mm',
      orientation: 'portrait',
      template: 'thermal_receipt',
      marginTopMm: 2,
      marginRightMm: 2,
      marginBottomMm: 4,
      marginLeftMm: 2,
      monochromeMode: true,
      fontScale: is58 ? 100 : 105,
      thermalDarkness: 'extra_dark'
    };
  }
  if (printerType === 'dot_matrix') {
    return {
      printerType: 'dot_matrix',
      pageSize: current.pageSize.startsWith('Thermal') ? 'A5' : current.pageSize,
      template: 'minimal_inksaver',
      marginTopMm: 6,
      marginRightMm: 6,
      marginBottomMm: 6,
      marginLeftMm: 6,
      monochromeMode: true,
      fontScale: 95
    };
  }
  return {
    printerType: 'standard',
    pageSize: current.pageSize.startsWith('Thermal') ? 'A4' : current.pageSize,
    template: current.template === 'thermal_receipt' ? 'classic_gst' : current.template,
    marginTopMm: 8,
    marginRightMm: 8,
    marginBottomMm: 8,
    marginLeftMm: 8,
    monochromeMode: false,
    fontScale: 100
  };
}

export function getPresetForPageSize(pageSize: InvoicePageSize): Partial<InvoicePrintSettings> {
  if (pageSize === 'Thermal80mm') {
    return {
      pageSize,
      printerType: 'thermal',
      template: 'thermal_receipt',
      orientation: 'portrait',
      marginTopMm: 2,
      marginRightMm: 2,
      marginBottomMm: 4,
      marginLeftMm: 2,
      monochromeMode: true,
      fontScale: 105,
      thermalDarkness: 'extra_dark'
    };
  }
  if (pageSize === 'Thermal58mm') {
    return {
      pageSize,
      printerType: 'thermal',
      template: 'thermal_receipt',
      orientation: 'portrait',
      marginTopMm: 1,
      marginRightMm: 1,
      marginBottomMm: 3,
      marginLeftMm: 1,
      monochromeMode: true,
      fontScale: 100,
      thermalDarkness: 'extra_dark'
    };
  }
  if (pageSize === 'A5') {
    return {
      pageSize,
      printerType: 'standard',
      marginTopMm: 5,
      marginRightMm: 5,
      marginBottomMm: 5,
      marginLeftMm: 5,
      fontScale: 92
    };
  }
  return {
    pageSize,
    printerType: 'standard',
    marginTopMm: 8,
    marginRightMm: 8,
    marginBottomMm: 8,
    marginLeftMm: 8,
    fontScale: 100
  };
}

export interface PrintTriggerResult {
  openedDialog: boolean;
  reason?: 'blocked_by_iframe_or_webview' | 'ok';
}

/**
 * Synchronous, user-gesture-safe print engine:
 * 1. Injects exact @page CSS (paper width/height + 0 browser margin so our exact mm padding aligns).
 * 2. Clones the rendered `.invoice-print-only-portal` HTML + active stylesheets into a hidden
 *    same-origin iframe and calls `iframe.contentWindow.print()` synchronously inside the user click.
 * 3. Detects when an embedded sandboxed preview iframe or Android WebView silently blocks
 *    the native print dialog (no `beforeprint` fired & returned immediately), returning
 *    `{ openedDialog: false, reason: 'blocked_by_iframe_or_webview' }` so the UI can immediately
 *    trigger exact-mm PDF download and explain clearly.
 */
export function triggerInvoicePrint(settings: InvoicePrintSettings): PrintTriggerResult {
  const { widthMm, heightMm, isRoll } = getPaperDimensionsMm(settings);
  const pageSizeCss = isRoll
    ? `${widthMm}mm auto`
    : settings.pageSize === 'A4'
    ? `A4 ${settings.orientation}`
    : settings.pageSize === 'A5'
    ? `A5 ${settings.orientation}`
    : settings.pageSize === 'Letter'
    ? `letter ${settings.orientation}`
    : `${widthMm}mm ${heightMm}mm`;

  // Always update dynamic @page style on main document too
  const styleId = 'dynamic-invoice-page-style';
  let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = styleId;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = `@page { size: ${pageSizeCss}; margin: 0mm; }`;

  // Locate the topmost active rendered portal HTML (handles modal open over studio cleanly)
  const portals = document.querySelectorAll('.invoice-print-only-portal');
  const portalEl = (portals.length > 0 ? portals[portals.length - 1] : null) as HTMLElement | null;

  // Attempt 1: Hidden same-origin iframe print (cleanest isolation across desktop browsers)
  if (portalEl) {
    try {
      const existingFrame = document.getElementById('aryan-invoice-print-iframe') as HTMLIFrameElement | null;
      if (existingFrame) existingFrame.remove();

      const iframe = document.createElement('iframe');
      iframe.id = 'aryan-invoice-print-iframe';
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.visibility = 'hidden';
      document.body.appendChild(iframe);

      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (doc && iframe.contentWindow) {
        // Copy active stylesheets (Tailwind v4 + custom rules) so print matches preview 1:1
        const headStyles = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))
          .map(node => node.outerHTML)
          .join('\n');

        doc.open();
        doc.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Invoice Print</title>
  ${headStyles}
  <style>
    @page { size: ${pageSizeCss}; margin: 0mm; }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      background: #ffffff !important;
      color: #000000 !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .thermal-receipt-heavy {
      color: #000000 !important;
      -webkit-font-smoothing: none !important;
      text-rendering: optimizeSpeed !important;
    }
    .invoice-print-copy-break {
      page-break-after: always;
      break-after: page;
    }
    .invoice-print-copy-break:last-child {
      page-break-after: auto;
      break-after: auto;
    }
  </style>
</head>
<body>${portalEl.innerHTML}</body>
</html>`);
        doc.close();

        let beforePrintFired = false;
        iframe.contentWindow.addEventListener('beforeprint', () => {
          beforePrintFired = true;
        });

        const startTs = performance.now();
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
        const elapsed = performance.now() - startTs;

        // Clean up iframe safely after print completes
        setTimeout(() => {
          try {
            iframe.remove();
          } catch {}
        }, 2000);

        // In browsers, a real print dialog either fires `beforeprint` or blocks JS > 120ms.
        // If NEITHER happened, we are inside a sandboxed preview iframe or mobile WebView
        // that silently suppresses window.print().
        if (beforePrintFired || elapsed >= 120) {
          return { openedDialog: true, reason: 'ok' };
        }
      }
    } catch {
      // Fall through to direct window.print attempt
    }
  }

  // Attempt 2: Direct synchronous main-window print (with @media print portal isolation)
  document.body.classList.add('printing-invoice-document');
  let mainBeforePrint = false;
  const onBefore = () => {
    mainBeforePrint = true;
  };
  const cleanup = () => {
    document.body.classList.remove('printing-invoice-document');
    window.removeEventListener('beforeprint', onBefore);
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('beforeprint', onBefore);
  window.addEventListener('afterprint', cleanup);

  const t0 = performance.now();
  try {
    window.print();
  } catch {
    cleanup();
    return { openedDialog: false, reason: 'blocked_by_iframe_or_webview' };
  }
  const elapsedMain = performance.now() - t0;
  setTimeout(cleanup, 1500);

  if (mainBeforePrint || elapsedMain >= 120) {
    return { openedDialog: true, reason: 'ok' };
  }
  return { openedDialog: false, reason: 'blocked_by_iframe_or_webview' };
}

/**
 * Converts a rupee amount into authentic Indian numbering words
 * e.g. 24560 -> "Rupees Twenty Four Thousand Five Hundred Sixty Only"
 */
export function numberToIndianWords(num: number): string {
  const rounded = Math.round(Math.abs(Number(num) || 0));
  if (rounded === 0) return 'Rupees Zero Only';

  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen'
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const twoDigits = (n: number): string => {
    if (n === 0) return '';
    if (n < 20) return ones[n];
    return `${tens[Math.floor(n / 10)]}${n % 10 ? ' ' + ones[n % 10] : ''}`.trim();
  };

  const threeDigits = (n: number): string => {
    const h = Math.floor(n / 100);
    const rem = n % 100;
    return `${h ? ones[h] + ' Hundred' : ''}${h && rem ? ' ' : ''}${twoDigits(rem)}`.trim();
  };

  const crore = Math.floor(rounded / 10000000);
  const lakh = Math.floor((rounded % 10000000) / 100000);
  const thousand = Math.floor((rounded % 100000) / 1000);
  const rest = rounded % 1000;

  const parts: string[] = [];
  if (crore) parts.push(`${twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rest) parts.push(threeDigits(rest));

  return `Rupees ${parts.join(' ')} Only`;
}

export const INVOICE_TEMPLATE_OPTIONS: {
  id: InvoiceTemplateId;
  name: string;
  subtitle: string;
  recommendedFor: string;
}[] = [
  {
    id: 'classic_gst',
    name: 'Classic GST Tax Invoice',
    subtitle: 'Structured Tally / Vyapar grid with HSN tax table & dual signatures',
    recommendedFor: 'A4 / Letter'
  },
  {
    id: 'modern_executive',
    name: 'Modern Executive (myBillBook)',
    subtitle: 'Bold top header bar, clean visual hierarchy & dynamic UPI QR card',
    recommendedFor: 'A4 / PDF Share'
  },
  {
    id: 'compact_wholesale',
    name: 'Compact Wholesale (Half-Page)',
    subtitle: 'High-density layout fitting 15–20 FMCG items neatly on A5 sheet',
    recommendedFor: 'A5 / Half-A4'
  },
  {
    id: 'thermal_receipt',
    name: 'Thermal POS Receipt',
    subtitle: 'Crisp narrow-roll billing slip with dashed rules & compact GST totals',
    recommendedFor: '80mm / 58mm Thermal'
  },
  {
    id: 'minimal_inksaver',
    name: 'Minimal Ink-Saver / Dot-Matrix',
    subtitle: 'Pure monochrome hairline layout for low-cost high-volume printing',
    recommendedFor: 'Laser / Dot-Matrix'
  }
];

export const COPY_LABELS = [
  'ORIGINAL FOR RECIPIENT',
  'DUPLICATE FOR TRANSPORTER',
  'TRIPLICATE FOR SUPPLIER'
];

export function useInvoicePrintSettings() {
  const [settings, setSettings] = useState<InvoicePrintSettings>(getLocalInvoicePrintSettings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .getInvoicePrintSettings()
      .then(serverSettings => {
        if (active && serverSettings) {
          const merged = { ...DEFAULT_INVOICE_PRINT_SETTINGS, ...serverSettings };
          setSettings(merged);
          setLocalInvoicePrintSettings(merged);
        }
      })
      .catch(() => {
        // stay on local cache cleanly
      });

    const onUpdate = (e: any) => {
      if (e?.detail) {
        setSettings({ ...DEFAULT_INVOICE_PRINT_SETTINGS, ...e.detail });
      } else {
        setSettings(getLocalInvoicePrintSettings());
      }
    };
    window.addEventListener(UPDATE_EVENT, onUpdate);
    window.addEventListener('storage', onUpdate);
    return () => {
      active = false;
      window.removeEventListener(UPDATE_EVENT, onUpdate);
      window.removeEventListener('storage', onUpdate);
    };
  }, []);

  const saveSettings = async (next: InvoicePrintSettings): Promise<InvoicePrintSettings> => {
    setSaving(true);
    setSettings(next);
    setLocalInvoicePrintSettings(next);
    try {
      const saved = await api.saveInvoicePrintSettings(next);
      const merged = { ...DEFAULT_INVOICE_PRINT_SETTINGS, ...saved };
      setSettings(merged);
      setLocalInvoicePrintSettings(merged);
      return merged;
    } finally {
      setSaving(false);
    }
  };

  return { settings, setSettings, saveSettings, saving };
}
