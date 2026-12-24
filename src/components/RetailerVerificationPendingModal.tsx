import React, { useState } from 'react';
import {
  ShieldAlert,
  RefreshCw,
  PhoneCall,
  MessageSquare,
  LogOut,
  Store,
  AlertTriangle,
  Lock,
  MapPin
} from 'lucide-react';
import { User, Retailer } from '../types';
import { ApnaStoreVectorIcon } from './AryanAgencyLogo';

interface RetailerVerificationPendingModalProps {
  currentUser: User;
  linkedRetailer?: Retailer;
  onRefresh: () => Promise<void>;
  onLogout: () => void;
}

export const RetailerVerificationPendingModal: React.FC<RetailerVerificationPendingModalProps> = ({
  currentUser,
  linkedRetailer,
  onRefresh,
  onLogout
}) => {
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  const storeName = linkedRetailer?.storeName || currentUser.businessName || currentUser.name || 'Your Retail Outlet';
  const ownerName = linkedRetailer?.ownerName || currentUser.name || 'Proprietor';
  const phone = linkedRetailer?.phone || currentUser.phone || '';
  const address = linkedRetailer?.address || currentUser.address || '';
  const area = linkedRetailer?.area || currentUser.city || '';
  const beat = linkedRetailer?.beatName || 'Pending Beat Assignment';
  const status = linkedRetailer?.verificationStatus || currentUser.verificationStatus || ((linkedRetailer?.status === 'active' || currentUser.status === 'active') ? 'verified' : 'pending');
  const isRejected = status === 'rejected';

  const fullAddress = [address, area && !address.toLowerCase().includes(area.toLowerCase()) ? area : '']
    .filter(Boolean)
    .join(', ');

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-6">
      <div className="relative w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
        {/* Branded Header Ribbon */}
        <div className={`p-6 text-center text-white ${isRejected ? 'bg-rose-600' : 'bg-[#0B1E3F]'}`}>
          <div className="inline-flex items-center justify-center gap-2 mb-3">
            <ApnaStoreVectorIcon size={36} className="rounded-xl ring-2 ring-white/20" />
            <span className="text-lg font-black tracking-tight">
              Apna <span className="text-[#F59E0B]">Store</span>
            </span>
          </div>

          <div className={`mx-auto w-14 h-14 rounded-full flex items-center justify-center mb-2.5 ${isRejected ? 'bg-white/20' : 'bg-amber-500/20 ring-4 ring-amber-400/20'}`}>
            {isRejected ? (
              <AlertTriangle className="w-7 h-7 text-white" />
            ) : (
              <ShieldAlert className="w-7 h-7 text-amber-400" />
            )}
          </div>

          <h2 className="text-xl sm:text-2xl font-black tracking-tight">
            {isRejected ? 'KYC Verification Rejected' : 'KYC Verification Pending'}
          </h2>
          <p className="text-xs text-white/80 mt-1">
            Powered by Aryan Agency
          </p>
        </div>

        {/* Body Content */}
        <div className="p-5 sm:p-6 space-y-4">
          {/* Status Alert Box */}
          <div className={`p-4 rounded-xl border ${isRejected ? 'bg-rose-50 border-rose-200 text-rose-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
            <div className="flex items-start space-x-3">
              <Lock className={`w-5 h-5 shrink-0 mt-0.5 ${isRejected ? 'text-rose-600' : 'text-amber-600'}`} />
              <div className="text-xs sm:text-sm space-y-1">
                <p className="font-bold">
                  {isRejected
                    ? 'Your retailer KYC registration was not approved.'
                    : 'Your account is waiting for Admin KYC approval.'}
                </p>
                <p className="text-xs leading-relaxed opacity-90">
                  {isRejected
                    ? (linkedRetailer?.verificationRemarks || 'Please contact Apna Store admin to update your shop details.')
                    : 'Admin is reviewing your mobile number and shop address. Ordering will unlock automatically once approved.'}
                </p>
              </div>
            </div>
          </div>

          {/* Retailer Info Card */}
          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
              <div className="flex items-center space-x-2 font-bold text-slate-800 min-w-0">
                <Store className="w-4 h-4 text-[#0B1E3F] shrink-0" />
                <span className="text-sm truncate">{storeName}</span>
              </div>
              <span className={`shrink-0 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                isRejected
                  ? 'bg-rose-100 text-rose-700 border border-rose-300'
                  : 'bg-amber-100 text-amber-800 border border-amber-300'
              }`}>
                {isRejected ? 'REJECTED' : 'PENDING APPROVAL'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 text-slate-600">
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Store Owner</span>
                <span className="font-medium text-slate-800">{ownerName}</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Mobile Number</span>
                <span className="font-mono font-medium text-slate-800">{phone || '—'}</span>
              </div>

              {fullAddress && (
                <div className="col-span-2 pt-2 border-t border-slate-200/80 flex items-start gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="text-slate-400 block text-[10px] uppercase font-bold">Shop Address</span>
                    <span className="font-medium text-slate-800 leading-snug">{fullAddress}</span>
                  </div>
                </div>
              )}

              <div className="col-span-2 pt-2 border-t border-slate-200/80">
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Assigned Beat</span>
                <span className="font-medium text-slate-800">{beat}</span>
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="space-y-3 pt-1">
            <button
              type="button"
              disabled={isRefreshing}
              onClick={handleRefresh}
              className="w-full py-3 px-4 bg-[#0B1E3F] hover:bg-[#132f5f] text-white font-bold text-xs sm:text-sm rounded-xl shadow-sm transition-colors flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Checking Status...' : 'Check Verification Status'}</span>
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <a
                href="tel:+919140529661"
                className="py-2.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs rounded-xl flex items-center justify-center space-x-1.5 transition-colors text-center"
              >
                <PhoneCall className="w-3.5 h-3.5 text-slate-600" />
                <span>Call Admin</span>
              </a>

              <a
                href={`https://wa.me/919140529661?text=${encodeURIComponent(`Hello Apna Store / Aryan Agency, my store ${storeName} (Mobile: ${phone}) KYC verification is pending. Please approve.`)}`}
                target="_blank"
                rel="noreferrer"
                className="py-2.5 px-3 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold text-xs rounded-xl flex items-center justify-center space-x-1.5 transition-colors text-center"
              >
                <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                <span>WhatsApp Admin</span>
              </a>
            </div>

            <button
              type="button"
              onClick={onLogout}
              className="w-full py-2 text-xs font-semibold text-slate-500 hover:text-slate-800 flex items-center justify-center space-x-1.5 cursor-pointer pt-1"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Log out / Switch Account</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
