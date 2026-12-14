import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import QRCode from 'qrcode';
import { InvoicePrintSettings, Order } from '../types';
import { DistributorSettings } from './settings';
import { ARYAN_AGENCY_PROFILE } from './businessProfile';
import {
  COPY_LABELS,
  getPaperDimensionsMm,
  numberToIndianWords
} from './invoicePrintSettings';

function hexToRgb(hex: string): [number, number, number] {
  const clean = (hex || '#0f172a').replace('#', '');
  if (clean.length !== 6) return [15, 23, 42];
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0
  ];
}

function fmtRs(val: number): string {
  const num = Number(val) || 0;
  return `Rs. ${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtRsInt(val: number): string {
  const num = Math.round(Number(val) || 0);
  return `Rs. ${num.toLocaleString('en-IN')}`;
}

async function generateUpiQrDataUrl(
  order: Order,
  distributorSettings: DistributorSettings,
  sizePx = 140
): Promise<string | null> {
  try {
    const vpa = distributorSettings.upiVpa || 'aryanagency@upi';
    const payee = encodeURIComponent(distributorSettings.upiPayeeName || 'ARYAN AGENCY');
    const grandTotal = order.finalPayableAmount || order.grandTotal || 0;
    const balanceDue = Math.max(0, grandTotal - (order.amountPaid || 0));
    const amount = (balanceDue > 0 ? balanceDue : grandTotal).toFixed(2);
    const note = encodeURIComponent(`Bill ${order.invoiceNumber || order.orderNumber}`);
    const upiUri = `upi://pay?pa=${vpa}&pn=${payee}&am=${amount}&tn=${note}&cu=INR`;
    return await QRCode.toDataURL(upiUri, {
      width: sizePx,
      margin: 1,
      color: { dark: '#000000', light: '#ffffff' }
    });
  } catch {
    return null;
  }
}

/**
 * Generates an exact-millimeter PDF document matching the user's selected
 * paper size (A4, A5, Letter, 80mm Thermal, 58mm Thermal, Custom mm),
 * margins, font scale, copies, and invoice template format.
 */
export async function buildInvoicePdfDoc(
  order: Order,
  settings: InvoicePrintSettings,
  distributorSettings: DistributorSettings
): Promise<jsPDF> {
  const dims = getPaperDimensionsMm(settings);
  const isThermal = settings.template === 'thermal_receipt' || dims.isRoll;
  const isNarrow58 = settings.pageSize === 'Thermal58mm' || dims.widthMm <= 62;
  const scale = (settings.fontScale || 100) / 100;

  const mTop = Math.max(0, Number(settings.marginTopMm) || 0);
  const mRight = Math.max(0, Number(settings.marginRightMm) || 0);
  const mBottom = Math.max(0, Number(settings.marginBottomMm) || 0);
  const mLeft = Math.max(0, Number(settings.marginLeftMm) || 0);

  const items = order.items || [];
  const grandTotal = order.finalPayableAmount || order.grandTotal || 0;
  const balanceDue = Math.max(0, grandTotal - (order.amountPaid || 0));
  const invoiceNo = order.invoiceNumber || order.orderNumber;
  const formattedDate = new Date(order.orderDate).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });

  // Dynamically size thermal roll height so larger bold fonts never get clipped
  const thermalHeightMm = Math.max(
    130,
    mTop + mBottom + 96 + items.length * 13 + (settings.showUpiQr ? 38 : 0) + (settings.showAmountInWords ? 12 : 0)
  );

  const pageWidthMm = dims.widthMm;
  const pageHeightMm = isThermal ? thermalHeightMm : dims.heightMm;

  const doc = new jsPDF({
    orientation: pageWidthMm > pageHeightMm ? 'landscape' : 'portrait',
    unit: 'mm',
    format: [pageWidthMm, pageHeightMm],
    compress: true
  });

  const qrDataUrl = settings.showUpiQr
    ? await generateUpiQrDataUrl(order, distributorSettings, isThermal ? 150 : 130)
    : null;

  const accentRgb: [number, number, number] = settings.monochromeMode
    ? [0, 0, 0]
    : hexToRgb(settings.accentColor);

  const copiesCount = Math.max(1, Math.min(3, settings.copies || 1));

  for (let copyIdx = 0; copyIdx < copiesCount; copyIdx++) {
    if (copyIdx > 0) {
      doc.addPage([pageWidthMm, pageHeightMm], pageWidthMm > pageHeightMm ? 'landscape' : 'portrait');
    }

    const copyLabel = copiesCount > 1 ? COPY_LABELS[copyIdx] : undefined;
    const contentW = Math.max(20, pageWidthMm - mLeft - mRight);

    if (isThermal) {
      renderThermalPdfPage({
        doc,
        order,
        settings,
        distributorSettings,
        qrDataUrl,
        mTop,
        mLeft,
        contentW,
        isNarrow58,
        scale,
        copyLabel,
        invoiceNo,
        formattedDate,
        grandTotal,
        balanceDue
      });
    } else {
      renderSheetPdfPage({
        doc,
        order,
        settings,
        distributorSettings,
        qrDataUrl,
        mTop,
        mLeft,
        mRight,
        mBottom,
        pageWidthMm,
        pageHeightMm,
        contentW,
        scale,
        accentRgb,
        copyLabel,
        invoiceNo,
        formattedDate,
        grandTotal,
        balanceDue
      });
    }
  }

  return doc;
}

function renderThermalPdfPage(ctx: {
  doc: jsPDF;
  order: Order;
  settings: InvoicePrintSettings;
  distributorSettings: DistributorSettings;
  qrDataUrl: string | null;
  mTop: number;
  mLeft: number;
  contentW: number;
  isNarrow58: boolean;
  scale: number;
  copyLabel?: string;
  invoiceNo: string;
  formattedDate: string;
  grandTotal: number;
  balanceDue: number;
}) {
  const {
    doc,
    order,
    settings,
    distributorSettings,
    qrDataUrl,
    mTop,
    mLeft,
    contentW,
    isNarrow58,
    scale,
    copyLabel,
    invoiceNo,
    formattedDate,
    grandTotal,
    balanceDue
  } = ctx;

  const centerX = mLeft + contentW / 2;
  const rightX = mLeft + contentW;
  const darkness = settings.thermalDarkness || 'extra_dark';
  const baseFs = (isNarrow58 ? 8.8 : 10) * scale;
  const lineGap = (isNarrow58 ? 4.1 : 4.7) * scale;
  let y = mTop + 4.5;

  // Heavy ink rendering: Helvetica Bold + fillThenStroke doubles pixel thickness on 203-DPI thermal printers!
  const textRenderMode: 'fill' | 'fillThenStroke' =
    darkness === 'standard' ? 'fill' : 'fillThenStroke';
  const textStrokeWidth = darkness === 'extra_dark' ? 0.16 : darkness === 'dark' ? 0.08 : 0;

  const drawText = (
    content: string | string[],
    x: number,
    yPos: number,
    align: 'left' | 'center' | 'right' = 'left',
    extraHeavy = false
  ) => {
    doc.setTextColor(0, 0, 0);
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(extraHeavy ? Math.max(0.2, textStrokeWidth + 0.06) : textStrokeWidth);
    doc.text(content, x, yPos, {
      align,
      renderingMode: extraHeavy ? 'fillThenStroke' : textRenderMode
    });
  };

  const drawSolidRule = (thickness = 0.55) => {
    doc.setDrawColor(0, 0, 0);
    doc.setLineDashPattern([], 0);
    doc.setLineWidth(thickness);
    doc.line(mLeft, y, rightX, y);
    y += 3.4;
  };

  const drawDash = () => {
    doc.setDrawColor(0, 0, 0);
    doc.setLineDashPattern([1.6, 1.1], 0);
    doc.setLineWidth(0.45);
    doc.line(mLeft, y, rightX, y);
    doc.setLineDashPattern([], 0);
    y += 3.4;
  };

  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');

  if (copyLabel) {
    doc.setFontSize(baseFs * 0.85);
    drawText(copyLabel, centerX, y, 'center');
    y += lineGap;
  }

  doc.setFontSize(baseFs * 1.48);
  drawText('APNA STORE', centerX, y, 'center', true);
  y += lineGap + 0.8;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(baseFs * 0.88);
  const tagLines = doc.splitTextToSize(settings.businessTagline || 'Aryan Agency FMCG', contentW);
  drawText(tagLines, centerX, y, 'center');
  y += tagLines.length * (lineGap * 0.9);

  doc.setFontSize(baseFs * 0.82);
  const addrLines = doc.splitTextToSize(ARYAN_AGENCY_PROFILE.fullAddress, contentW);
  drawText(addrLines, centerX, y, 'center');
  y += addrLines.length * (lineGap * 0.88);

  doc.setFontSize(baseFs * 0.88);
  drawText(`Ph: ${ARYAN_AGENCY_PROFILE.supportPhoneFormatted}`, centerX, y, 'center');
  y += lineGap * 0.95;

  if (settings.showGstin) {
    doc.setFontSize(baseFs * 0.88);
    drawText(`GSTIN: ${ARYAN_AGENCY_PROFILE.gstin}`, centerX, y, 'center', true);
    y += lineGap;
  }

  drawSolidRule(0.6);
  doc.setFontSize(baseFs * 1.12);
  drawText((settings.invoiceTitle || 'TAX INVOICE').toUpperCase(), centerX, y, 'center', true);
  y += lineGap;
  drawSolidRule(0.6);

  // Bill & Party Details
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(baseFs * 0.92);
  drawText(`Bill: ${invoiceNo}`, mLeft, y, 'left');
  drawText(formattedDate, rightX, y, 'right');
  y += lineGap;

  const partyLines = doc.splitTextToSize(`Party: ${order.retailerName}`, contentW);
  doc.setFontSize(baseFs * 0.96);
  drawText(partyLines, mLeft, y, 'left', true);
  y += partyLines.length * lineGap;

  doc.setFontSize(baseFs * 0.88);
  if (order.retailerPhone) {
    drawText(`Ph: ${order.retailerPhone}`, mLeft, y, 'left');
    y += lineGap * 0.92;
  }
  if (settings.showGstin && order.retailerGstin) {
    drawText(`GSTIN: ${order.retailerGstin}`, mLeft, y, 'left');
    y += lineGap * 0.92;
  }

  drawSolidRule(0.55);
  doc.setFontSize(baseFs * 0.88);
  drawText('ITEM / QTY x RATE', mLeft, y, 'left', true);
  drawText('AMT', rightX, y, 'right', true);
  y += lineGap * 0.95;
  drawSolidRule(0.55);

  // Line items (Bold sans-serif so every digit burns pitch black)
  (order.items || []).forEach((item, idx) => {
    const rate = item.unitPricePiece ?? item.unitPrice;
    const total = item.netTotal ?? item.totalAmount;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * 0.94);
    const nameLines = doc.splitTextToSize(`${idx + 1}. ${item.productName}`, contentW);
    drawText(nameLines, mLeft, y, 'left', true);
    y += nameLines.length * (lineGap * 0.92);

    doc.setFontSize(baseFs * 0.9);
    const qtyStr = `${item.cases > 0 ? item.cases + 'cs ' : ''}${item.loosePcs > 0 ? item.loosePcs + 'pc ' : ''}(${item.totalPieces}p) x ${rate.toFixed(2)}`;
    drawText(qtyStr, mLeft + 1.2, y, 'left');
    drawText(total.toFixed(2), rightX, y, 'right', true);
    y += lineGap + 0.5;
  });

  drawSolidRule(0.55);

  // Summary Totals
  const addRow = (label: string, value: string, heavy = false, sizeMul = 0.94) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * sizeMul);
    drawText(label, mLeft, y, 'left', heavy);
    drawText(value, rightX, y, 'right', heavy);
    y += lineGap;
  };

  addRow('Subtotal:', fmtRs(order.subtotal));
  if (order.totalDiscount > 0) {
    addRow('Discount:', `-${fmtRs(order.totalDiscount)}`);
  }
  if (settings.showHsnGstBreakup) {
    addRow('Taxable:', fmtRs(order.totalTaxable), false, 0.88);
    addRow(order.isInterstate ? 'IGST:' : 'CGST+SGST:', fmtRs(order.totalTax), false, 0.88);
  }
  if (order.deliveryCharge) {
    addRow('Delivery:', fmtRs(order.deliveryCharge));
  }

  drawSolidRule(0.7);
  addRow('NET TOTAL:', fmtRsInt(grandTotal), true, 1.22);
  drawSolidRule(0.7);
  addRow(`Paid (${(order.paymentMode || 'cash').toUpperCase()}):`, fmtRsInt(order.amountPaid), false, 0.94);
  addRow('BALANCE DUE:', fmtRsInt(balanceDue), true, 1.02);

  if (settings.showAmountInWords) {
    drawDash();
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * 0.82);
    const wordLines = doc.splitTextToSize(numberToIndianWords(grandTotal), contentW);
    drawText(wordLines, centerX, y, 'center');
    y += wordLines.length * (lineGap * 0.88);
  }

  if (settings.showUpiQr && qrDataUrl) {
    drawDash();
    const qrSize = isNarrow58 ? 25 : 29;
    doc.addImage(qrDataUrl, 'PNG', centerX - qrSize / 2, y, qrSize, qrSize);
    y += qrSize + 3.5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * 0.86);
    drawText(`UPI: ${distributorSettings.upiVpa || 'aryanagency@upi'}`, centerX, y, 'center', true);
    y += lineGap;
  }

  drawDash();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(baseFs * 0.9);
  if (settings.footerNote) {
    drawText(settings.footerNote, centerX, y, 'center', true);
    y += lineGap * 0.95;
  }
  doc.setFontSize(baseFs * 0.78);
  drawText('Computer Generated Bill • E.&O.E.', centerX, y, 'center');
}

function renderSheetPdfPage(ctx: {
  doc: jsPDF;
  order: Order;
  settings: InvoicePrintSettings;
  distributorSettings: DistributorSettings;
  qrDataUrl: string | null;
  mTop: number;
  mLeft: number;
  mRight: number;
  mBottom: number;
  pageWidthMm: number;
  pageHeightMm: number;
  contentW: number;
  scale: number;
  accentRgb: [number, number, number];
  copyLabel?: string;
  invoiceNo: string;
  formattedDate: string;
  grandTotal: number;
  balanceDue: number;
}) {
  const {
    doc,
    order,
    settings,
    distributorSettings,
    qrDataUrl,
    mTop,
    mLeft,
    mRight,
    mBottom,
    pageWidthMm,
    pageHeightMm,
    contentW,
    scale,
    accentRgb,
    copyLabel,
    invoiceNo,
    formattedDate,
    grandTotal,
    balanceDue
  } = ctx;

  const isModern = settings.template === 'modern_executive';
  const isCompact = settings.template === 'compact_wholesale';
  const isMinimal = settings.template === 'minimal_inksaver' || settings.monochromeMode;
  const isClassic = settings.template === 'classic_gst';

  const baseFs = (isCompact ? 7.8 : 9) * scale;
  const rightX = mLeft + contentW;
  let y = mTop;

  // Classic outer border frame
  if (isClassic) {
    if (isMinimal) {
      doc.setDrawColor(0, 0, 0);
    } else {
      doc.setDrawColor(30, 41, 59);
    }
    doc.setLineWidth(0.35);
    doc.rect(mLeft, mTop, contentW, Math.max(40, pageHeightMm - mTop - mBottom));
    y += 4;
  }

  const innerLeft = isClassic ? mLeft + 3 : mLeft;
  const innerRight = isClassic ? rightX - 3 : rightX;
  const innerW = innerRight - innerLeft;

  // ================= HEADER =================
  if (isModern) {
    const headerH = isCompact ? 20 : 24;
    if (isMinimal) {
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.4);
      doc.rect(innerLeft, y, innerW, headerH);
      doc.setTextColor(0, 0, 0);
    } else {
      doc.setFillColor(...accentRgb);
      doc.rect(innerLeft, y, innerW, headerH, 'F');
      doc.setTextColor(255, 255, 255);
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * 1.65);
    doc.text('APNA STORE', innerLeft + 4, y + 7);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(baseFs * 0.85);
    doc.text(settings.businessTagline || 'Powered by Aryan Agency', innerLeft + 4, y + 11.5);
    doc.text(ARYAN_AGENCY_PROFILE.fullAddress, innerLeft + 4, y + 15.5);
    doc.text(
      `Ph: ${ARYAN_AGENCY_PROFILE.supportPhoneFormatted}${settings.showGstin ? `  |  GSTIN: ${ARYAN_AGENCY_PROFILE.gstin}` : ''}`,
      innerLeft + 4,
      y + 19.5
    );

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * 1.35);
    doc.text((settings.invoiceTitle || 'TAX INVOICE').toUpperCase(), innerRight - 4, y + 8, { align: 'right' });
    doc.setFontSize(baseFs * 0.95);
    doc.text(invoiceNo, innerRight - 4, y + 13.5, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(baseFs * 0.85);
    doc.text(formattedDate, innerRight - 4, y + 18, { align: 'right' });
    if (copyLabel) {
      doc.setFontSize(baseFs * 0.72);
      doc.text(copyLabel, innerRight - 4, y + 22, { align: 'right' });
    }

    doc.setTextColor(0, 0, 0);
    y += headerH + 4;
  } else {
    // Classic / Compact / Minimal header
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * 0.8);
    if (settings.showGstin) {
      doc.text(`GSTIN: ${ARYAN_AGENCY_PROFILE.gstin}`, innerLeft, y + 2);
    }
    doc.setTextColor(...accentRgb);
    doc.text((settings.invoiceTitle || 'TAX INVOICE').toUpperCase(), innerLeft + innerW / 2, y + 2, { align: 'center' });
    doc.setTextColor(80, 80, 80);
    doc.text(copyLabel || 'ORIGINAL FOR RECIPIENT', innerRight, y + 2, { align: 'right' });
    y += 6.5;

    doc.setTextColor(...accentRgb);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * (isCompact ? 1.45 : 1.75));
    doc.text('APNA STORE', innerLeft + innerW / 2, y, { align: 'center' });
    y += isCompact ? 4 : 5;

    doc.setTextColor(30, 30, 30);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(baseFs * 0.85);
    doc.text(settings.businessTagline || 'Powered by Aryan Agency • FMCG Distribution', innerLeft + innerW / 2, y, { align: 'center' });
    y += 3.8;
    doc.text(
      `${ARYAN_AGENCY_PROFILE.fullAddress}  |  Ph: ${ARYAN_AGENCY_PROFILE.supportPhoneFormatted}`,
      innerLeft + innerW / 2,
      y,
      { align: 'center' }
    );
    y += 3.5;

    doc.setDrawColor(...(isMinimal ? ([0, 0, 0] as [number, number, number]) : accentRgb));
    doc.setLineWidth(0.45);
    doc.line(innerLeft, y, innerRight, y);
    y += 4;
  }

  // ================= BUYER & INVOICE META =================
  doc.setTextColor(0, 0, 0);
  const leftMetaW = innerW * 0.56;
  const metaStartY = y;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(baseFs * 0.78);
  doc.setTextColor(90, 90, 90);
  doc.text('BILLED TO (PARTY / CONSIGNEE)', innerLeft, y);
  y += 3.8;

  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(baseFs * 1.05);
  doc.text(order.retailerName || 'Customer', innerLeft, y);
  y += 4;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(baseFs * 0.84);
  if (order.retailerAddress) {
    const addr = doc.splitTextToSize(order.retailerAddress, leftMetaW);
    doc.text(addr, innerLeft, y);
    y += addr.length * 3.6;
  }
  doc.text(`Phone: ${order.retailerPhone || '-'}  |  Beat: ${order.beatName || '-'}`, innerLeft, y);
  y += 3.8;
  if (settings.showGstin && order.retailerGstin) {
    doc.setFont('helvetica', 'bold');
    doc.text(`GSTIN: ${order.retailerGstin}`, innerLeft, y);
    y += 3.8;
  }

  // Right Meta Column
  let ry = metaStartY;
  doc.setFontSize(baseFs * 0.88);
  doc.setFont('helvetica', 'bold');
  doc.text(`Invoice No: ${invoiceNo}`, innerRight, ry, { align: 'right' });
  ry += 4;
  doc.setFont('helvetica', 'normal');
  doc.text(`Invoice Date: ${formattedDate}`, innerRight, ry, { align: 'right' });
  ry += 3.8;
  if (order.dueDate) {
    doc.text(`Due Date: ${order.dueDate}`, innerRight, ry, { align: 'right' });
    ry += 3.8;
  }
  doc.text(`Mode: ${(order.paymentMode || 'CREDIT').toUpperCase()}`, innerRight, ry, { align: 'right' });
  ry += 3.8;
  doc.text(`Supply: ${order.isInterstate ? 'Inter-State (IGST)' : '09 - Uttar Pradesh'}`, innerRight, ry, { align: 'right' });

  y = Math.max(y, ry + 3) + 2;

  // ================= ITEMIZED TABLE =================
  const headCols: string[] = ['#', 'Description of Goods'];
  if (settings.showHsnGstBreakup) headCols.push('HSN');
  headCols.push('Qty', 'Rate', 'Disc');
  if (settings.showHsnGstBreakup) headCols.push('Taxable', 'GST');
  headCols.push('Total (Rs)');

  const bodyRows = (order.items || []).map((item, idx) => {
    const rate = item.unitPricePiece ?? item.unitPrice;
    const total = item.netTotal ?? item.totalAmount;
    const desc = settings.showBatchSku
      ? `${item.productName}\nSKU: ${item.sku}${item.batchNumber ? ` | Batch: ${item.batchNumber}` : ''}`
      : item.productName;
    const qtyText = `${item.cases} cs${item.loosePcs > 0 ? ` +${item.loosePcs}` : ''} (${item.totalPieces}p)`;

    const row: string[] = [String(idx + 1), desc];
    if (settings.showHsnGstBreakup) row.push(item.hsnCode || '-');
    row.push(
      qtyText,
      rate.toFixed(2),
      item.discountAmount > 0 ? `-${item.discountAmount.toFixed(2)}` : '-'
    );
    if (settings.showHsnGstBreakup) {
      row.push((item.taxableAmount || 0).toFixed(2), `${item.gstRate}%`);
    }
    row.push(total.toFixed(2));
    return row;
  });

  autoTable(doc, {
    startY: y,
    margin: { left: innerLeft, right: pageWidthMm - innerRight },
    head: [headCols],
    body: bodyRows,
    theme: isMinimal ? 'plain' : 'grid',
    styles: {
      fontSize: baseFs * (isCompact ? 0.78 : 0.85),
      cellPadding: isCompact ? 1.2 : 1.8,
      textColor: [15, 23, 42],
      lineColor: isMinimal ? [0, 0, 0] : [203, 213, 225],
      lineWidth: 0.2
    },
    headStyles: {
      fillColor: isMinimal ? [255, 255, 255] : isModern ? accentRgb : [241, 245, 249],
      textColor: isMinimal ? [0, 0, 0] : isModern ? [255, 255, 255] : accentRgb,
      fontStyle: 'bold',
      lineColor: isMinimal ? [0, 0, 0] : [148, 163, 184],
      lineWidth: 0.25
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 7 },
      [headCols.length - 1]: { halign: 'right', fontStyle: 'bold' }
    }
  });

  y = (doc as any).lastAutoTable?.finalY ? (doc as any).lastAutoTable.finalY + 3.5 : y + 30;

  // ================= AMOUNT IN WORDS =================
  if (settings.showAmountInWords) {
    doc.setDrawColor(isMinimal ? 0 : 203, isMinimal ? 0 : 213, isMinimal ? 0 : 225);
    doc.setLineWidth(0.2);
    doc.rect(innerLeft, y, innerW, 7);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * 0.82);
    doc.text(`Amount in Words: ${numberToIndianWords(grandTotal)}`, innerLeft + 2.5, y + 4.5);
    y += 10;
  }

  // ================= BOTTOM SUMMARY + BANK / UPI QR =================
  const bottomStartY = y;
  const leftBoxW = innerW * 0.56;
  const rightBoxX = innerLeft + leftBoxW + 3;
  const rightBoxW = innerW - leftBoxW - 3;

  // Left: Bank & UPI QR
  let ly = bottomStartY;
  if (settings.showBankUpi || settings.showUpiQr) {
    const bankBoxH = settings.showUpiQr && qrDataUrl ? 26 : 20;
    doc.setDrawColor(isMinimal ? 0 : 203, isMinimal ? 0 : 213, isMinimal ? 0 : 225);
    doc.rect(innerLeft, ly, leftBoxW, bankBoxH);

    if (settings.showBankUpi) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(baseFs * 0.8);
      doc.setTextColor(...accentRgb);
      doc.text('BANK & UPI PAYMENT DETAILS', innerLeft + 2.5, ly + 4.5);
      doc.setTextColor(0, 0, 0);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(baseFs * 0.78);
      doc.text(`A/C: ${distributorSettings.upiPayeeName || 'ARYAN AGENCY'}`, innerLeft + 2.5, ly + 9);
      doc.text(
        `Bank: ${distributorSettings.upiBankName || 'SBI'} | IFSC: ${distributorSettings.upiIfscCode || 'SBIN0000612'}`,
        innerLeft + 2.5,
        ly + 13.2
      );
      doc.setFont('helvetica', 'bold');
      doc.text(`UPI ID: ${distributorSettings.upiVpa || 'aryanagency@upi'}`, innerLeft + 2.5, ly + 17.5);
    }

    if (settings.showUpiQr && qrDataUrl) {
      const qrMm = 20;
      doc.addImage(qrDataUrl, 'PNG', innerLeft + leftBoxW - qrMm - 2.5, ly + 2.5, qrMm, qrMm);
    }

    ly += bankBoxH + 3;
  }

  if (settings.showTerms && settings.termsText) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(baseFs * 0.74);
    doc.text('TERMS & CONDITIONS:', innerLeft, ly + 2);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(baseFs * 0.7);
    const termLines = doc.splitTextToSize(settings.termsText, leftBoxW);
    doc.text(termLines, innerLeft, ly + 5.5);
    ly += 5.5 + termLines.length * 3;
  }

  // Right: Totals Summary
  let ty = bottomStartY + 4;
  const totalLines: { label: string; value: string; bold?: boolean }[] = [
    { label: 'Subtotal:', value: fmtRs(order.subtotal) }
  ];
  if (order.totalDiscount > 0) {
    totalLines.push({ label: 'Discount:', value: `-${fmtRs(order.totalDiscount)}` });
  }
  totalLines.push(
    { label: 'Taxable Value:', value: fmtRs(order.totalTaxable) },
    { label: order.isInterstate ? 'IGST:' : 'CGST + SGST:', value: fmtRs(order.totalTax) }
  );
  if (order.deliveryCharge) {
    totalLines.push({ label: 'Delivery:', value: fmtRs(order.deliveryCharge) });
  }
  totalLines.push(
    { label: 'GRAND TOTAL:', value: fmtRsInt(grandTotal), bold: true },
    { label: 'Amount Paid:', value: fmtRsInt(order.amountPaid) },
    { label: 'Balance Due:', value: fmtRsInt(balanceDue), bold: true }
  );

  const totalsBoxH = totalLines.length * 4.5 + 4;
  doc.setDrawColor(isMinimal ? 0 : 203, isMinimal ? 0 : 213, isMinimal ? 0 : 225);
  doc.rect(rightBoxX, bottomStartY, rightBoxW, totalsBoxH);

  totalLines.forEach(line => {
    doc.setFont('helvetica', line.bold ? 'bold' : 'normal');
    doc.setFontSize(baseFs * (line.bold ? 0.92 : 0.82));
    doc.setTextColor(...(line.bold ? accentRgb : ([30, 41, 59] as [number, number, number])));
    doc.text(line.label, rightBoxX + 2.5, ty);
    doc.text(line.value, rightBoxX + rightBoxW - 2.5, ty, { align: 'right' });
    ty += 4.5;
  });

  // ================= SIGNATURES =================
  y = Math.max(ly, bottomStartY + totalsBoxH + 4) + 6;
  if (settings.showSignature && y + 14 < pageHeightMm - mBottom) {
    doc.setDrawColor(120, 120, 120);
    doc.setLineWidth(0.2);
    const sigW = innerW * 0.36;
    doc.line(innerLeft, y + 8, innerLeft + sigW, y + 8);
    doc.line(innerRight - sigW, y + 8, innerRight, y + 8);

    doc.setTextColor(40, 40, 40);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(baseFs * 0.78);
    doc.text(`Receiver Signature (${order.retailerName})`, innerLeft + sigW / 2, y + 12, { align: 'center' });
    doc.setFont('helvetica', 'bold');
    doc.text('For ARYAN AGENCY (Authorized)', innerRight - sigW / 2, y + 12, { align: 'center' });
    y += 16;
  }

  if (settings.footerNote && y + 4 < pageHeightMm - mBottom) {
    doc.setTextColor(90, 90, 90);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(baseFs * 0.78);
    doc.text(settings.footerNote, innerLeft + innerW / 2, y + 2, { align: 'center' });
  }
}

export async function downloadInvoicePdf(
  order: Order,
  settings: InvoicePrintSettings,
  distributorSettings: DistributorSettings
): Promise<string> {
  const doc = await buildInvoicePdfDoc(order, settings, distributorSettings);
  const safeNo = (order.invoiceNumber || order.orderNumber || 'INVOICE').replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${safeNo}_${settings.pageSize}.pdf`;
  doc.save(fileName);
  return fileName;
}

/**
 * Generates crisp 32-char (58mm) or 48-char (80mm) plain-text thermal slip
 * for Bluetooth / USB Thermal Apps (RawBT, Thermer, ESC/POS utilities).
 */
export function buildThermalPlainTextReceipt(
  order: Order,
  settings: InvoicePrintSettings,
  distributorSettings: DistributorSettings
): string {
  const cols = settings.pageSize === 'Thermal58mm' ? 32 : 46;
  const line = '-'.repeat(cols);
  const center = (txt: string) => {
    const t = txt.slice(0, cols);
    const pad = Math.max(0, Math.floor((cols - t.length) / 2));
    return ' '.repeat(pad) + t;
  };
  const lr = (left: string, right: string) => {
    const space = Math.max(1, cols - left.length - right.length);
    return left.slice(0, Math.max(1, cols - right.length - 1)) + ' '.repeat(space) + right;
  };

  const grandTotal = order.finalPayableAmount || order.grandTotal || 0;
  const balanceDue = Math.max(0, grandTotal - (order.amountPaid || 0));
  const invNo = order.invoiceNumber || order.orderNumber;
  const dt = new Date(order.orderDate).toLocaleDateString('en-IN');

  const out: string[] = [
    center('APNA STORE'),
    center(settings.businessTagline || 'Aryan Agency FMCG'),
    center(`Ph: ${ARYAN_AGENCY_PROFILE.supportPhoneFormatted}`),
    ...(settings.showGstin ? [center(`GSTIN: ${ARYAN_AGENCY_PROFILE.gstin}`)] : []),
    line,
    center((settings.invoiceTitle || 'TAX INVOICE').toUpperCase()),
    line,
    lr(`Bill: ${invNo}`, dt),
    `Party: ${order.retailerName}`,
    ...(order.retailerPhone ? [`Ph: ${order.retailerPhone}`] : []),
    line,
    lr('ITEM / QTY x RATE', 'AMT'),
    line
  ];

  (order.items || []).forEach((item, idx) => {
    const rate = item.unitPricePiece ?? item.unitPrice;
    const total = item.netTotal ?? item.totalAmount;
    out.push(`${idx + 1}. ${item.productName}`);
    out.push(lr(`   ${item.totalPieces}p x ${rate.toFixed(2)}`, total.toFixed(2)));
  });

  out.push(
    line,
    lr('Subtotal', (order.subtotal || 0).toFixed(2)),
    ...(order.totalDiscount > 0 ? [lr('Discount', `-${order.totalDiscount.toFixed(2)}`)] : []),
    ...(settings.showHsnGstBreakup ? [lr(order.isInterstate ? 'IGST' : 'CGST+SGST', (order.totalTax || 0).toFixed(2))] : []),
    line,
    lr('NET TOTAL', `Rs.${Math.round(grandTotal)}`),
    lr('Paid', `Rs.${Math.round(order.amountPaid || 0)}`),
    lr('BALANCE DUE', `Rs.${Math.round(balanceDue)}`),
    line,
    center(`UPI: ${distributorSettings.upiVpa || 'aryanagency@upi'}`),
    center(settings.footerNote || 'Thank you for your business!'),
    '\n\n'
  );

  return out.join('\n');
}
