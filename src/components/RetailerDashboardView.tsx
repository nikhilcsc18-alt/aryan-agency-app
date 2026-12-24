import React from 'react';
import {
  PlusCircle,
  Package,
  ShoppingBag,
  IndianRupee,
  Receipt,
  User,
  ChevronRight
} from 'lucide-react';
import { Order, Retailer, Payment, User as AuthUser } from '../types';
import { formatINR } from '../lib/api';

interface RetailerDashboardViewProps {
  currentUser: AuthUser | null;
  retailer?: Retailer;
  orders: Order[];
  payments: Payment[];
  onOpenNewOrder: () => void;
  onNavigateTab: (tab: string) => void;
  onOpenProfile: () => void;
}

export const RetailerDashboardView: React.FC<RetailerDashboardViewProps> = ({
  currentUser,
  retailer,
  orders,
  payments,
  onOpenNewOrder,
  onNavigateTab,
  onOpenProfile
}) => {
  const retailerId = retailer?.id || currentUser?.retailerId;
  const userPhoneDigits = (retailer?.phone || currentUser?.phone || '').replace(/\D/g, '').slice(-10);

  const myOrders = orders.filter((o) => {
    if (retailerId && o.retailerId === retailerId) return true;
    const orderPhone = (o.retailerPhone || '').replace(/\D/g, '').slice(-10);
    if (userPhoneDigits && orderPhone && orderPhone === userPhoneDigits) return true;
    if (retailer?.storeName && o.retailerName && o.retailerName.toLowerCase() === retailer.storeName.toLowerCase()) return true;
    return false;
  });

  const myPayments = payments.filter((p) => {
    if (retailerId && p.retailerId === retailerId) return true;
    if (retailer?.storeName && p.retailerName && p.retailerName.toLowerCase() === retailer.storeName.toLowerCase()) return true;
    return false;
  });

  const outstandingBalance = retailer?.currentOutstanding !== undefined
    ? Number(retailer.currentOutstanding) || 0
    : myOrders.reduce((sum, o) => sum + (Number(o.outstandingAmount) || 0), 0);

  const storeTitle = retailer?.storeName || currentUser?.businessName || currentUser?.name || 'Retail Store';
  const ownerLine = retailer?.ownerName || currentUser?.name;
  const phoneDisplay = retailer?.phone || currentUser?.phone || '';

  const tiles = [
    {
      id: 'retailer-tile-new-order',
      title: 'New Order',
      subtitle: 'Place wholesale order',
      icon: <PlusCircle className="w-6 h-6 text-white" />,
      primary: true,
      onClick: onOpenNewOrder
    },
    {
      id: 'retailer-tile-catalogue',
      title: 'Product Catalogue',
      subtitle: 'Browse prices & schemes',
      icon: <Package className="w-6 h-6 text-blue-700" />,
      onClick: () => onNavigateTab('products')
    },
    {
      id: 'retailer-tile-orders',
      title: 'My Orders',
      subtitle: `${myOrders.length} ${myOrders.length === 1 ? 'order' : 'orders'}`,
      icon: <ShoppingBag className="w-6 h-6 text-indigo-700" />,
      onClick: () => onNavigateTab('orders')
    },
    {
      id: 'retailer-tile-outstanding',
      title: 'Outstanding Balance',
      subtitle: formatINR(outstandingBalance),
      highlightValue: outstandingBalance > 0 ? 'due' : 'clear',
      icon: <IndianRupee className="w-6 h-6 text-amber-700" />,
      onClick: () => onNavigateTab('payments')
    },
    {
      id: 'retailer-tile-payments',
      title: 'Payment History',
      subtitle: `${myPayments.length} ${myPayments.length === 1 ? 'receipt' : 'receipts'}`,
      icon: <Receipt className="w-6 h-6 text-emerald-700" />,
      onClick: () => onNavigateTab('payments')
    },
    {
      id: 'retailer-tile-profile',
      title: 'Profile',
      subtitle: ownerLine || 'Store details & password',
      icon: <User className="w-6 h-6 text-slate-700" />,
      onClick: onOpenProfile
    }
  ];

  return (
    <div className="max-w-3xl mx-auto py-2 sm:py-4 space-y-5">
      {/* Compact Store Greeting */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 truncate">
            {storeTitle}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5 truncate">
            {ownerLine && ownerLine !== storeTitle ? `${ownerLine}` : ''}
            {ownerLine && ownerLine !== storeTitle && phoneDisplay ? ' • ' : ''}
            {phoneDisplay}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenProfile}
          className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg shrink-0 cursor-pointer transition-colors"
        >
          Account
        </button>
      </div>

      {/* Only the 6 Core Retailer Actions */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {tiles.map((tile) => (
          <button
            key={tile.id}
            id={tile.id}
            type="button"
            onClick={tile.onClick}
            className={`w-full text-left rounded-2xl p-4 sm:p-5 border flex items-center justify-between gap-3 cursor-pointer active:scale-[0.99] transition-colors ${
              tile.primary
                ? 'bg-[#0B1E3F] hover:bg-[#132f5f] border-[#0B1E3F] text-white'
                : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-900'
            }`}
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div
                className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
                  tile.primary
                    ? 'bg-white/15'
                    : tile.id === 'retailer-tile-outstanding'
                      ? 'bg-amber-50'
                      : tile.id === 'retailer-tile-payments'
                        ? 'bg-emerald-50'
                        : tile.id === 'retailer-tile-orders'
                          ? 'bg-indigo-50'
                          : tile.id === 'retailer-tile-catalogue'
                            ? 'bg-blue-50'
                            : 'bg-slate-100'
                }`}
              >
                {tile.icon}
              </div>
              <div className="min-w-0">
                <p className={`text-base font-bold leading-snug ${tile.primary ? 'text-white' : 'text-slate-900'}`}>
                  {tile.title}
                </p>
                <p
                  className={`text-xs mt-0.5 truncate ${
                    tile.primary
                      ? 'text-blue-100'
                      : tile.highlightValue === 'due'
                        ? 'text-amber-700 font-semibold'
                        : 'text-slate-500'
                  }`}
                >
                  {tile.subtitle}
                </p>
              </div>
            </div>
            <ChevronRight
              className={`w-5 h-5 shrink-0 ${tile.primary ? 'text-blue-200' : 'text-slate-400'}`}
            />
          </button>
        ))}
      </div>
    </div>
  );
};
