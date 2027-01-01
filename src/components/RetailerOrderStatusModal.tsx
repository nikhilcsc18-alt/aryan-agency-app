import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  CheckCircle2,
  Clock,
  Package,
  Truck,
  Home,
  Download,
  RefreshCw,
  MapPin,
  CreditCard,
  XCircle,
  Sparkles,
  ShoppingBag,
  Loader2
} from 'lucide-react';
import { Order, OrderStatus } from '../types';
import { api, formatINR } from '../lib/api';
import { useDistributorSettings } from '../lib/settings';
import { getPresetForPageSize, useInvoicePrintSettings } from '../lib/invoicePrintSettings';
import { downloadInvoicePdf } from '../lib/invoicePdfGenerator';

interface RetailerOrderStatusModalProps {
  order: Order;
  onClose: () => void;
}

const ORDER_STEPS: Array<{
  key: OrderStatus | 'placed';
  label: string;
  sublabel: string;
  step: number;
  Icon: React.FC<{ className?: string }>;
}> = [
  { key: 'placed', label: 'Order Placed', sublabel: 'Pending approval', step: 1, Icon: Clock },
  { key: 'confirmed', label: 'Confirmed', sublabel: 'Accepted by store', step: 2, Icon: CheckCircle2 },
  { key: 'packed', label: 'Packed', sublabel: 'Ready at depot', step: 3, Icon: Package },
  { key: 'dispatched', label: 'Dispatched', sublabel: 'On the way', step: 4, Icon: Truck },
  { key: 'delivered', label: 'Delivered', sublabel: 'Order completed', step: 5, Icon: Home }
];

function getStepIndex(status: OrderStatus): number {
  switch (status) {
    case 'draft':
    case 'booked':
      return 1;
    case 'confirmed':
      return 2;
    case 'packed':
      return 3;
    case 'dispatched':
      return 4;
    case 'delivered':
      return 5;
    case 'cancelled':
      return 0;
    default:
      return 1;
  }
}

function getHeroMeta(status: OrderStatus, rejectionReason?: string) {
  switch (status) {
    case 'delivered':
      return {
        title: 'Order Delivered Successfully!',
        subtitle: 'Aapka order safely deliver ho chuka hai. Dhanyavaad!',
        badge: 'Delivered',
        accent: 'text-emerald-400',
        ring: 'border-emerald-400/40 bg-emerald-500/20',
        celebrate: true
      };
    case 'dispatched':
      return {
        title: 'Order Out for Delivery!',
        subtitle: 'Delivery van aapke store ki taraf nikal chuki hai.',
        badge: 'Dispatched',
        accent: 'text-sky-300',
        ring: 'border-sky-400/40 bg-sky-500/20',
        celebrate: false
      };
    case 'packed':
      return {
        title: 'Order Packed & Ready!',
        subtitle: 'Aapka samaan pack ho gaya hai aur dispatch ke liye ready hai.',
        badge: 'Packed',
        accent: 'text-purple-300',
        ring: 'border-purple-400/40 bg-purple-500/20',
        celebrate: false
      };
    case 'confirmed':
      return {
        title: 'Order Confirmed!',
        subtitle: 'Aapka order confirm ho gaya hai aur packing shuru ho rahi hai.',
        badge: 'Confirmed',
        accent: 'text-emerald-300',
        ring: 'border-emerald-400/40 bg-emerald-500/20',
        celebrate: true
      };
    case 'cancelled':
      return {
        title: 'Order Cancelled',
        subtitle: rejectionReason
          ? `Reason: ${rejectionReason}`
          : 'Yeh order cancel kar diya gaya hai. Kisi bhi madad ke liye sampark karein.',
        badge: 'Cancelled',
        accent: 'text-rose-300',
        ring: 'border-rose-400/40 bg-rose-500/20',
        celebrate: false
      };
    default:
      return {
        title: 'Order Placed Successfully!',
        subtitle: 'Aapka order mil gaya hai — status abhi Pending hai aur jaldi hi update hoga.',
        badge: 'Pending',
        accent: 'text-[#F59E0B]',
        ring: 'border-[#F59E0B]/40 bg-[#F59E0B]/20',
        celebrate: true
      };
  }
}

const CELEBRATION_PARTICLES = [
  { x: -64, y: -38, color: '#F59E0B', delay: 0.05, size: 7 },
  { x: 68, y: -42, color: '#10B981', delay: 0.08, size: 6 },
  { x: -52, y: 30, color: '#38BDF8', delay: 0.12, size: 5 },
  { x: 56, y: 28, color: '#F59E0B', delay: 0.1, size: 6 },
  { x: -18, y: -56, color: '#FDE68A', delay: 0.06, size: 5 },
  { x: 24, y: -58, color: '#6EE7B7', delay: 0.14, size: 6 },
  { x: -78, y: -6, color: '#FDE68A', delay: 0.16, size: 5 },
  { x: 78, y: -8, color: '#34D399', delay: 0.11, size: 5 }
];

export const RetailerOrderStatusModal: React.FC<RetailerOrderStatusModalProps> = ({
  order,
  onClose
}) => {
  const { settings: distributorSettings } = useDistributorSettings();
  const { settings: savedPrintSettings } = useInvoicePrintSettings();
  const [liveOrder, setLiveOrder] = useState<Order>(order);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfNotice, setPdfNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());

  useEffect(() => {
    setLiveOrder(order);
    setPdfNotice(null);
  }, [order.id, order.status]);

  const refreshOrderStatus = async (silent = false) => {
    if (!order.id) return;
    if (!silent) setIsRefreshing(true);
    try {
      const fresh = await api.getOrder(order.id);
      if (fresh && fresh.id) {
        setLiveOrder(fresh);
        setLastUpdated(new Date());
      }
    } catch {
      // Keep last known order state silently
    } finally {
      if (!silent) setIsRefreshing(false);
    }
  };

  // Auto-poll live order status every 15s while open (stops when delivered or cancelled)
  useEffect(() => {
    if (liveOrder.status === 'delivered' || liveOrder.status === 'cancelled') return;
    const timer = window.setInterval(() => {
      void refreshOrderStatus(true);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [order.id, liveOrder.status]);

  const handleDownloadPdf = async () => {
    if (downloadingPdf) return;
    setDownloadingPdf(true);
    setPdfNotice(null);
    try {
      // Clean standard A4 PDF — no thermal or print studio controls shown to retailer
      const cleanA4Settings = {
        ...savedPrintSettings,
        ...getPresetForPageSize('A4'),
        template: 'gst_standard' as const,
        copies: 1 as const
      };
      const fileName = await downloadInvoicePdf(liveOrder, cleanA4Settings, distributorSettings);
      setPdfNotice({
        type: 'success',
        text: `PDF (${fileName}) download ho gaya!`
      });
    } catch {
      setPdfNotice({
        type: 'error',
        text: 'PDF download nahi ho paya — kripya dobara try karein.'
      });
    } finally {
      setDownloadingPdf(false);
    }
  };

  const currentStep = getStepIndex(liveOrder.status);
  const progressPercent = currentStep <= 1 ? 8 : Math.min(100, ((currentStep - 1) / 4) * 100);
  const hero = getHeroMeta(liveOrder.status, liveOrder.rejectionReason);
  const ActiveIcon = liveOrder.status === 'cancelled'
    ? XCircle
    : liveOrder.status === 'dispatched'
      ? Truck
      : liveOrder.status === 'packed'
        ? Package
        : liveOrder.status === 'delivered'
          ? CheckCircle2
          : liveOrder.status === 'confirmed'
            ? CheckCircle2
            : Sparkles;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        className="fixed inset-0 z-50 bg-[#0B132B]/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <motion.div
          initial={{ y: 48, opacity: 0, scale: 0.97 }}
          animate={{ y: 0, opacity: 1, scale: 1 }}
          exit={{ y: 48, opacity: 0, scale: 0.97 }}
          transition={{ type: 'spring', damping: 26, stiffness: 280 }}
          className="bg-slate-50 w-full sm:max-w-lg max-h-[94vh] rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col border border-slate-200/80"
        >
          {/* Animated Royal Navy + Gold Hero Header */}
          <div className="relative bg-gradient-to-br from-[#0B132B] via-[#121F44] to-[#0B132B] text-white px-5 pt-5 pb-6 overflow-hidden shrink-0">
            {/* Soft Gold ambient glow */}
            <motion.div
              animate={{ scale: [1, 1.18, 1], opacity: [0.18, 0.3, 0.18] }}
              transition={{ duration: 3.4, repeat: Infinity, ease: 'easeInOut' }}
              className="absolute -top-12 -right-10 w-44 h-44 rounded-full bg-[#F59E0B] blur-3xl pointer-events-none"
            />
            <motion.div
              animate={{ scale: [1, 1.15, 1], opacity: [0.12, 0.22, 0.12] }}
              transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut', delay: 0.5 }}
              className="absolute -bottom-16 -left-10 w-44 h-44 rounded-full bg-emerald-400 blur-3xl pointer-events-none"
            />

            {/* Top Bar */}
            <div className="relative flex items-center justify-between mb-4">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 border border-white/15 text-[11px] font-semibold tracking-wide text-slate-100">
                <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B] animate-pulse" />
                Live Order Status
              </span>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void refreshOrderStatus(false)}
                  disabled={isRefreshing}
                  className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer disabled:opacity-50"
                  title="Refresh order status"
                  aria-label="Refresh order status"
                >
                  <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Celebratory Animated Badge */}
            <div className="relative flex flex-col items-center text-center">
              <div className="relative flex items-center justify-center mb-3">
                {/* Floating celebration burst particles */}
                {hero.celebrate && CELEBRATION_PARTICLES.map((p, idx) => (
                  <motion.span
                    key={idx}
                    initial={{ x: 0, y: 0, scale: 0, opacity: 0 }}
                    animate={{
                      x: [0, p.x * 0.85, p.x],
                      y: [0, p.y * 0.85, p.y],
                      scale: [0, 1.15, 0],
                      opacity: [0, 1, 0]
                    }}
                    transition={{
                      duration: 1.4,
                      delay: p.delay,
                      repeat: Infinity,
                      repeatDelay: 2.2,
                      ease: 'easeOut'
                    }}
                    style={{
                      width: p.size,
                      height: p.size,
                      backgroundColor: p.color
                    }}
                    className="absolute rounded-full pointer-events-none"
                  />
                ))}

                {/* Expanding pulse ring */}
                <motion.span
                  animate={{ scale: [1, 1.45, 1.6], opacity: [0.55, 0.2, 0] }}
                  transition={{ duration: 2, repeat: Infinity, ease: 'easeOut' }}
                  className={`absolute w-16 h-16 rounded-full border-2 ${hero.ring}`}
                />

                {/* Core icon circle */}
                <motion.div
                  initial={{ scale: 0.4, rotate: -18, opacity: 0 }}
                  animate={{ scale: 1, rotate: 0, opacity: 1 }}
                  transition={{ type: 'spring', stiffness: 320, damping: 16 }}
                  className={`relative w-16 h-16 rounded-full border-2 flex items-center justify-center shadow-lg ${hero.ring}`}
                >
                  <ActiveIcon className={`w-8 h-8 ${hero.accent}`} />
                </motion.div>
              </div>

              <motion.h2
                initial={{ y: 8, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ delay: 0.12 }}
                className="text-lg font-extrabold tracking-tight"
              >
                {hero.title}
              </motion.h2>
              <motion.p
                initial={{ y: 8, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ delay: 0.18 }}
                className="text-xs text-slate-300 mt-1 max-w-xs"
              >
                {hero.subtitle}
              </motion.p>

              {/* Order Number & Total Pill */}
              <motion.div
                initial={{ y: 10, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ delay: 0.24 }}
                className="mt-4 inline-flex items-center gap-3 px-4 py-2 rounded-2xl bg-white/10 border border-white/15 backdrop-blur-xs text-xs"
              >
                <div>
                  <span className="text-[10px] text-slate-300 block leading-none">Order ID</span>
                  <span className="font-mono font-bold text-[#F59E0B]">{liveOrder.orderNumber}</span>
                </div>
                <span className="w-px h-6 bg-white/20" />
                <div>
                  <span className="text-[10px] text-slate-300 block leading-none">Total</span>
                  <span className="font-mono font-bold text-white">{formatINR(liveOrder.grandTotal)}</span>
                </div>
                <span className="w-px h-6 bg-white/20" />
                <div>
                  <span className="text-[10px] text-slate-300 block leading-none">Status</span>
                  <span className={`font-bold ${hero.accent}`}>{hero.badge}</span>
                </div>
              </motion.div>
            </div>
          </div>

          {/* Scrollable Order Details & Animated Progress Body */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Live Progress Tracker Card */}
            {liveOrder.status !== 'cancelled' ? (
              <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-bold text-[#0B132B] uppercase tracking-wider">
                      Order Tracking
                    </h3>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                      Step {currentStep} / 5
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-400">
                    Updated {lastUpdated.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>

                {/* Animated Road Progress Track with Traveling Delivery Van */}
                <div className="relative pt-6 pb-2 px-2">
                  {/* Traveling van indicator positioned smoothly along progressPercent */}
                  <motion.div
                    initial={{ left: '0%' }}
                    animate={{ left: `${Math.min(92, Math.max(4, progressPercent))}%` }}
                    transition={{ type: 'spring', stiffness: 70, damping: 16, delay: 0.15 }}
                    className="absolute top-0 -translate-x-1/2 z-10 flex flex-col items-center"
                  >
                    <motion.div
                      animate={liveOrder.status === 'delivered' ? { scale: [1, 1.12, 1] } : { y: [0, -2.5, 0] }}
                      transition={{ duration: 0.9, repeat: Infinity, ease: 'easeInOut' }}
                      className={`w-7 h-7 rounded-full flex items-center justify-center shadow-md border-2 border-white ${
                        liveOrder.status === 'delivered'
                          ? 'bg-emerald-500 text-white'
                          : 'bg-[#0B132B] text-[#F59E0B]'
                      }`}
                    >
                      {liveOrder.status === 'delivered' ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <Truck className="w-3.5 h-3.5" />
                      )}
                    </motion.div>
                  </motion.div>

                  {/* Road surface */}
                  <div className="relative h-2.5 w-full bg-slate-100 rounded-full overflow-hidden border border-slate-200/70">
                    {/* Moving dashed lane stripes */}
                    <div
                      className="absolute inset-0 opacity-40"
                      style={{
                        backgroundImage:
                          'repeating-linear-gradient(90deg, transparent, transparent 8px, #94a3b8 8px, #94a3b8 14px)'
                      }}
                    />
                    {/* Animated gradient fill */}
                    <motion.div
                      initial={{ width: '0%' }}
                      animate={{ width: `${progressPercent}%` }}
                      transition={{ duration: 1.0, ease: 'easeOut', delay: 0.15 }}
                      className="relative h-full rounded-full bg-gradient-to-r from-[#F59E0B] via-emerald-400 to-emerald-600"
                    >
                      {/* Shimmer sweep along active progress bar */}
                      {liveOrder.status !== 'delivered' && (
                        <motion.span
                          animate={{ x: ['-100%', '220%'] }}
                          transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
                          className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/55 to-transparent"
                        />
                      )}
                    </motion.div>
                  </div>

                  {/* Step stop dots under track */}
                  <div className="flex items-center justify-between mt-1.5 px-0.5 text-[9px] font-bold text-slate-400">
                    {ORDER_STEPS.map((s) => (
                      <span
                        key={s.key}
                        className={`transition-colors ${
                          currentStep > s.step
                            ? 'text-emerald-600'
                            : currentStep === s.step
                              ? 'text-[#0B132B]'
                              : 'text-slate-400'
                        }`}
                      >
                        {s.label.replace('Order ', '')}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Vertical step timeline with animated vertical connector lines */}
                <div className="relative pt-1">
                  {ORDER_STEPS.map((step, idx) => {
                    const isCompleted = currentStep > step.step;
                    const isCurrent = currentStep === step.step;
                    const isLast = idx === ORDER_STEPS.length - 1;
                    const StepIcon = step.Icon;
                    return (
                      <motion.div
                        key={step.key}
                        initial={{ x: -12, opacity: 0 }}
                        animate={{ x: 0, opacity: 1 }}
                        transition={{ delay: 0.1 + idx * 0.08, type: 'spring', stiffness: 180, damping: 20 }}
                        className={`relative flex items-start justify-between gap-3 ${isLast ? '' : 'pb-4'}`}
                      >
                        {/* Vertical connector line linking this step to the next */}
                        {!isLast && (
                          <div className="absolute left-4 top-8 bottom-0 w-0.5 -translate-x-1/2 bg-slate-200 overflow-hidden rounded-full">
                            <motion.div
                              initial={{ height: '0%' }}
                              animate={{
                                height: isCompleted ? '100%' : isCurrent ? '55%' : '0%'
                              }}
                              transition={{ duration: 0.65, delay: 0.18 + idx * 0.1, ease: 'easeOut' }}
                              className={`w-full rounded-full ${
                                isCompleted
                                  ? 'bg-emerald-500'
                                  : 'bg-gradient-to-b from-[#F59E0B] to-amber-200'
                              }`}
                            />
                          </div>
                        )}

                        <div className="flex items-center gap-3 min-w-0">
                          <div className="relative flex items-center justify-center shrink-0">
                            {isCurrent && (
                              <motion.span
                                animate={{ scale: [1, 1.5, 1], opacity: [0.65, 0, 0.65] }}
                                transition={{ duration: 1.6, repeat: Infinity }}
                                className="absolute w-8 h-8 rounded-full bg-[#F59E0B]/45"
                              />
                            )}
                            <motion.div
                              animate={isCurrent ? { scale: [1, 1.06, 1] } : { scale: 1 }}
                              transition={isCurrent ? { duration: 1.6, repeat: Infinity, ease: 'easeInOut' } : undefined}
                              className={`relative w-8 h-8 rounded-full flex items-center justify-center transition-colors z-10 ${
                                isCompleted
                                  ? 'bg-emerald-500 text-white shadow-xs'
                                  : isCurrent
                                    ? 'bg-[#0B132B] text-[#F59E0B] ring-2 ring-[#F59E0B]/60 shadow-sm'
                                    : 'bg-slate-100 text-slate-400 border border-slate-200'
                              }`}
                            >
                              <StepIcon className="w-4 h-4" />
                            </motion.div>
                          </div>

                          <div className="min-w-0">
                            <div className={`text-xs font-bold leading-tight ${
                              isCurrent
                                ? 'text-[#0B132B]'
                                : isCompleted
                                  ? 'text-emerald-700'
                                  : 'text-slate-400'
                            }`}>
                              {step.label}
                            </div>
                            <div className={`text-[11px] truncate ${isCurrent ? 'text-slate-600 font-medium' : 'text-slate-400'}`}>
                              {isCurrent && step.key === 'dispatched'
                                ? 'Delivery van aapke store ki taraf nikal chuki hai'
                                : step.sublabel}
                            </div>
                          </div>
                        </div>

                        {isCompleted && (
                          <motion.span
                            initial={{ scale: 0.8, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full shrink-0 mt-1"
                          >
                            Done
                          </motion.span>
                        )}
                        {isCurrent && (
                          <motion.span
                            animate={{ opacity: [1, 0.65, 1] }}
                            transition={{ duration: 1.4, repeat: Infinity }}
                            className="text-[10px] font-bold text-amber-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-full shrink-0 mt-1"
                          >
                            In Progress
                          </motion.span>
                        )}
                        {!isCompleted && !isCurrent && (
                          <span className="text-[10px] font-medium text-slate-400 px-2 py-0.5 shrink-0 mt-1">
                            Pending
                          </span>
                        )}
                      </motion.div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 text-xs text-rose-800 flex items-center gap-3">
                <XCircle className="w-6 h-6 text-rose-600 shrink-0" />
                <div>
                  <div className="font-bold">This order was cancelled</div>
                  <div className="text-[11px] text-rose-700 mt-0.5">
                    Naye order ke liye catalog se dobara order place kar sakte hain.
                  </div>
                </div>
              </div>
            )}

            {/* Quick Delivery & Payment Info */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="bg-white rounded-2xl p-3 border border-slate-200/80 flex items-start gap-2.5">
                <MapPin className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
                <div className="min-w-0 text-xs">
                  <div className="font-bold text-slate-800">Delivery Address</div>
                  <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                    {liveOrder.retailerName}{liveOrder.retailerAddress ? `, ${liveOrder.retailerAddress}` : ''}
                  </div>
                </div>
              </div>

              <div className="bg-white rounded-2xl p-3 border border-slate-200/80 flex items-start gap-2.5">
                <CreditCard className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="min-w-0 text-xs">
                  <div className="font-bold text-slate-800">Payment</div>
                  <div className="text-[11px] text-slate-500 mt-0.5 uppercase">
                    {liveOrder.paymentMode || 'COD'} ·{' '}
                    <span className={liveOrder.paymentStatus === 'paid' ? 'text-emerald-700 font-bold' : 'text-amber-700 font-semibold'}>
                      {liveOrder.paymentStatus || 'unpaid'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Clean Itemized Summary */}
            <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-xs">
                <span className="font-bold text-[#0B132B] flex items-center gap-1.5">
                  <ShoppingBag className="w-3.5 h-3.5 text-[#F59E0B]" />
                  Items Ordered ({(liveOrder.items || []).length})
                </span>
                <span className="text-[11px] text-slate-500">
                  {new Date(liveOrder.orderDate).toLocaleDateString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric'
                  })}
                </span>
              </div>

              <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                {(liveOrder.items || []).map((item, idx) => (
                  <div key={`${item.productId}-${idx}`} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 truncate">
                        {item.productName}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Qty: {item.totalPieces || item.cases || 1} {item.unit || 'PCS'}
                      </div>
                    </div>
                    <div className="font-mono font-bold text-slate-900 shrink-0">
                      {formatINR(item.totalAmount || item.grossAmount || 0)}
                    </div>
                  </div>
                ))}
              </div>

              <div className="px-4 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700">Grand Total</span>
                <span className="text-base font-extrabold font-mono text-[#0B132B]">
                  {formatINR(liveOrder.grandTotal)}
                </span>
              </div>
            </div>

            {/* PDF Download Feedback */}
            {pdfNotice && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                className={`p-3 rounded-xl border text-xs font-medium flex items-center gap-2 ${
                  pdfNotice.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{pdfNotice.text}</span>
              </motion.div>
            )}
          </div>

          {/* Clean Bottom CTA Bar (PDF Download ONLY — NO Print Options!) */}
          <div className="p-4 bg-white border-t border-slate-200 flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={downloadingPdf}
              className="flex-1 py-3 px-4 rounded-xl bg-[#0B132B] hover:bg-[#16244f] active:scale-[0.98] text-white font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {downloadingPdf ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#F59E0B]" />
              ) : (
                <Download className="w-4 h-4 text-[#F59E0B]" />
              )}
              <span>{downloadingPdf ? 'PDF ban raha hai...' : 'Download PDF Invoice'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="py-3 px-4 rounded-xl bg-[#F59E0B] hover:bg-amber-400 active:scale-[0.98] text-[#0B132B] font-extrabold text-xs transition-all cursor-pointer shrink-0"
            >
              Done
            </button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
};
