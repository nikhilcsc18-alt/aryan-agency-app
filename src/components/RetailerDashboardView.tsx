import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Search,
  X,
  Tag,
  ChevronRight,
  ChevronLeft,
  ShoppingCart,
  Plus,
  Minus,
  LayoutGrid,
  Copy,
  Check,
  TrendingUp,
  ThumbsUp,
  BadgePercent,
  PackageX
} from 'lucide-react';
import {
  Order,
  Retailer,
  Payment,
  Product,
  CartItem,
  ProductPackingOption,
  PromotionalBanner,
  Coupon,
  User as AuthUser
} from '../types';
import { formatINR } from '../lib/api';
import { ProductImage } from './ProductImage';
import { BrandLogo } from './BrandLogos';
import {
  getStockCases,
  getStockLoosePcs,
  isProductOutOfStock,
  isProductLowStock
} from '../lib/stockUtils';

interface RetailerDashboardViewProps {
  currentUser: AuthUser | null;
  retailer?: Retailer;
  orders: Order[];
  payments: Payment[];
  products?: Product[];
  banners?: PromotionalBanner[];
  coupons?: Coupon[];
  cartItems?: CartItem[];
  onAddToCart?: (product: Product, casesCount?: number, packing?: ProductPackingOption) => void;
  onUpdateCartItem?: (productId: string, cases: number, loosePcs: number, packingId?: string) => void;
  onRemoveFromCart?: (productId: string, packingId?: string) => void;
  onOpenCart?: () => void;
  onOpenNewOrder: () => void;
  onNavigateTab: (tab: string) => void;
  onOpenProfile: () => void;
}

type CategoryKey = 'biscuits' | 'snacks' | 'personal_care' | 'home_care' | 'food' | 'others';

interface CompactCategory {
  key: CategoryKey;
  label: string;
  imageUrl: string;
  fallbackBg: string;
}

const COMPACT_CATEGORIES: CompactCategory[] = [
  {
    key: 'biscuits',
    label: 'Biscuits',
    imageUrl: '/assets/categories/biscuits.jpg',
    fallbackBg: 'from-amber-100 to-orange-100'
  },
  {
    key: 'snacks',
    label: 'Snacks',
    imageUrl: '/assets/categories/snacks.jpg',
    fallbackBg: 'from-yellow-100 to-amber-100'
  },
  {
    key: 'personal_care',
    label: 'Personal Care',
    imageUrl: '/assets/categories/personal_care.jpg',
    fallbackBg: 'from-sky-100 to-slate-100'
  },
  {
    key: 'home_care',
    label: 'Home Care',
    imageUrl: '/assets/categories/home_care.jpg',
    fallbackBg: 'from-cyan-100 to-blue-100'
  },
  {
    key: 'food',
    label: 'Food',
    imageUrl: '/assets/categories/food.jpg',
    fallbackBg: 'from-orange-100 to-amber-50'
  },
  {
    key: 'others',
    label: 'Others',
    imageUrl: '/assets/categories/others.jpg',
    fallbackBg: 'from-slate-100 to-stone-100'
  }
];

const BRAND_LOGOS_STORAGE_KEY = 'aryan_agency_custom_brand_logos';

function mapProductToCategory(product: Product): CategoryKey {
  const cat = (product.category || '').toLowerCase();
  const name = (product.name || '').toLowerCase();

  if (
    cat.includes('biscuit') ||
    cat.includes('bakery') ||
    cat.includes('cookie') ||
    cat.includes('rusk') ||
    cat.includes('cake') ||
    name.includes('biscuit') ||
    name.includes('cookie')
  ) {
    return 'biscuits';
  }
  if (
    cat.includes('snack') ||
    cat.includes('namkeen') ||
    cat.includes('chip') ||
    name.includes('chips') ||
    name.includes('nachos') ||
    name.includes('namkeen') ||
    name.includes('kurkure') ||
    name.includes('bhujia')
  ) {
    return 'snacks';
  }
  if (
    cat.includes('personal') ||
    cat.includes('baby') ||
    cat.includes('diaper') ||
    cat.includes('soap') ||
    cat.includes('shampoo') ||
    cat.includes('oral') ||
    cat.includes('cosmetic') ||
    name.includes('diaper') ||
    name.includes('wipes') ||
    name.includes('soap') ||
    name.includes('shampoo')
  ) {
    return 'personal_care';
  }
  if (
    cat.includes('household') ||
    cat.includes('home care') ||
    cat.includes('hygiene') ||
    cat.includes('cleaning') ||
    cat.includes('detergent') ||
    cat.includes('dish') ||
    name.includes('detergent') ||
    name.includes('cleaner') ||
    name.includes('phenyl')
  ) {
    return 'home_care';
  }
  if (
    cat.includes('food') ||
    cat.includes('confection') ||
    cat.includes('chocolat') ||
    cat.includes('beverage') ||
    cat.includes('drink') ||
    cat.includes('grocery') ||
    cat.includes('oil') ||
    cat.includes('spice') ||
    cat.includes('noodle') ||
    cat.includes('pasta') ||
    cat.includes('candy') ||
    cat.includes('toffee') ||
    cat.includes('sweet') ||
    name.includes('chocolate') ||
    name.includes('choco')
  ) {
    return 'food';
  }
  return 'others';
}

export const RetailerDashboardView: React.FC<RetailerDashboardViewProps> = ({
  products = [],
  banners = [],
  coupons = [],
  orders = [],
  cartItems = [],
  onAddToCart,
  onUpdateCartItem,
  onRemoveFromCart,
  onOpenCart,
  onOpenNewOrder,
  onNavigateTab
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBrand, setSelectedBrand] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<CategoryKey | null>(null);
  const [showAllOffers, setShowAllOffers] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [customLogos, setCustomLogos] = useState<Record<string, string>>({});
  const [failedCatImgs, setFailedCatImgs] = useState<Record<string, boolean>>({});
  const [activeOfferIdx, setActiveOfferIdx] = useState(0);
  const [isOffersPaused, setIsOffersPaused] = useState(false);

  const brandScrollRef = useRef<HTMLDivElement>(null);
  const offersScrollRef = useRef<HTMLDivElement>(null);
  const offersResumeTimerRef = useRef<number | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(BRAND_LOGOS_STORAGE_KEY);
      if (saved) setCustomLogos(JSON.parse(saved));
    } catch {
      // ignore storage errors
    }
  }, []);

  // Live active offers from admin-managed coupons & banners
  const activeCoupons = useMemo(() => {
    const now = Date.now();
    return (coupons || []).filter((c) => {
      if (!c || !c.isActive) return false;
      if (c.expiryDate) {
        const exp = new Date(c.expiryDate).getTime();
        if (!Number.isNaN(exp) && exp < now) return false;
      }
      return true;
    });
  }, [coupons]);

  const activeBanners = useMemo(() => {
    return (banners || []).filter((b) => b && b.isActive !== false);
  }, [banners]);

  const totalOffersCount = activeCoupons.length + activeBanners.length;

  // Keep active slide index within range if offers change
  useEffect(() => {
    if (totalOffersCount === 0) {
      setActiveOfferIdx(0);
    } else if (activeOfferIdx >= totalOffersCount) {
      setActiveOfferIdx(0);
    }
  }, [totalOffersCount, activeOfferIdx]);

  // Smoothly scroll Special Offers carousel to a specific slide index
  const scrollToOfferSlide = (idx: number) => {
    const container = offersScrollRef.current;
    if (!container) return;
    const child = container.children[idx] as HTMLElement | undefined;
    if (!child) return;
    container.scrollTo({
      left: Math.max(0, child.offsetLeft - container.offsetLeft),
      behavior: 'smooth'
    });
    setActiveOfferIdx(idx);
  };

  // Auto-slide Special Offers carousel (pauses on hover, touch, modal open, or reduced motion)
  useEffect(() => {
    if (totalOffersCount <= 1 || isOffersPaused || showAllOffers) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      setActiveOfferIdx((prev) => {
        const next = (prev + 1) % totalOffersCount;
        const container = offersScrollRef.current;
        const child = container?.children[next] as HTMLElement | undefined;
        if (container && child) {
          container.scrollTo({
            left: Math.max(0, child.offsetLeft - container.offsetLeft),
            behavior: 'smooth'
          });
        }
        return next;
      });
    }, 3500);

    return () => window.clearInterval(timer);
  }, [totalOffersCount, isOffersPaused, showAllOffers]);

  useEffect(() => {
    return () => {
      if (offersResumeTimerRef.current !== null) {
        window.clearTimeout(offersResumeTimerRef.current);
      }
    };
  }, []);

  const handleOffersTouchStart = () => {
    if (offersResumeTimerRef.current !== null) {
      window.clearTimeout(offersResumeTimerRef.current);
      offersResumeTimerRef.current = null;
    }
    setIsOffersPaused(true);
  };

  const handleOffersTouchEnd = () => {
    if (offersResumeTimerRef.current !== null) {
      window.clearTimeout(offersResumeTimerRef.current);
    }
    offersResumeTimerRef.current = window.setTimeout(() => {
      setIsOffersPaused(false);
    }, 2500);
  };

  const handleOffersScroll = () => {
    const container = offersScrollRef.current;
    if (!container || container.children.length === 0) return;
    const scrollLeft = container.scrollLeft;
    let closestIdx = 0;
    let closestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < container.children.length; i++) {
      const child = container.children[i] as HTMLElement;
      const dist = Math.abs(child.offsetLeft - container.offsetLeft - scrollLeft);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = i;
      }
    }
    if (closestIdx !== activeOfferIdx) {
      setActiveOfferIdx(closestIdx);
    }
  };

  // Dynamic scrolling brand list derived from real database products
  const brands = useMemo(() => {
    const map = new Map<string, number>();
    products.forEach((p) => {
      const b = (p.brand || '').trim();
      if (!b) return;
      map.set(b, (map.get(b) || 0) + 1);
    });
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
  }, [products]);

  // Category counts for the 6 compact categories
  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryKey, number> = {
      biscuits: 0,
      snacks: 0,
      personal_care: 0,
      home_care: 0,
      food: 0,
      others: 0
    };
    products.forEach((p) => {
      counts[mapProductToCategory(p)] += 1;
    });
    return counts;
  }, [products]);

  // Filtered products (when user searches or picks a brand/category)
  const hasActiveFilter = Boolean(searchQuery.trim() || selectedBrand !== 'all' || selectedCategory);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedBrand !== 'all' && (p.brand || '').trim().toLowerCase() !== selectedBrand.toLowerCase()) {
        return false;
      }
      if (selectedCategory && mapProductToCategory(p) !== selectedCategory) {
        return false;
      }
      if (q) {
        const hay = `${p.name || ''} ${p.brand || ''} ${p.category || ''} ${p.sku || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [products, searchQuery, selectedBrand, selectedCategory]);

  // Popular products ranked by real order frequency first, then real catalog variety with images
  const popularProducts = useMemo(() => {
    const freq = new Map<string, number>();
    orders.forEach((ord) => {
      (ord.items || []).forEach((item: any) => {
        if (item.productId) {
          freq.set(item.productId, (freq.get(item.productId) || 0) + (Number(item.cases || item.quantity) || 1));
        }
      });
    });

    const scored = [...products].sort((a, b) => {
      const outA = isProductOutOfStock(a) ? 1 : 0;
      const outB = isProductOutOfStock(b) ? 1 : 0;
      if (outA !== outB) return outA - outB;
      const fa = freq.get(a.id) || 0;
      const fb = freq.get(b.id) || 0;
      if (fb !== fa) return fb - fa;
      const ia = a.imageUrl ? 1 : 0;
      const ib = b.imageUrl ? 1 : 0;
      if (ib !== ia) return ib - ia;
      return getStockCases(b) - getStockCases(a);
    });

    return scored.slice(0, 10);
  }, [products, orders]);

  // Recommended products (distinct brands & items complementing Popular Products)
  const recommendedProducts = useMemo(() => {
    const popularIds = new Set(popularProducts.slice(0, 6).map((p) => p.id));
    const remaining = products.filter((p) => !popularIds.has(p.id));
    const sorted = (remaining.length > 0 ? remaining : products).sort((a, b) => {
      const outA = isProductOutOfStock(a) ? 1 : 0;
      const outB = isProductOutOfStock(b) ? 1 : 0;
      if (outA !== outB) return outA - outB;
      const ia = a.imageUrl ? 1 : 0;
      const ib = b.imageUrl ? 1 : 0;
      if (ib !== ia) return ib - ia;
      const marginA = (Number(a.mrpPiece) || 0) - (Number(a.wholesalePricePiece) || 0);
      const marginB = (Number(b.mrpPiece) || 0) - (Number(b.wholesalePricePiece) || 0);
      return marginB - marginA;
    });
    return sorted.slice(0, 12);
  }, [products, popularProducts]);

  // Cart lookup helper
  const getCartCases = (productId: string) => {
    const item = cartItems.find((ci) => ci.product?.id === productId);
    return item ? Number(item.cases) || 0 : 0;
  };

  const totalCartCases = useMemo(
    () => cartItems.reduce((sum, i) => sum + (Number(i.cases) || 0), 0),
    [cartItems]
  );

  const totalCartAmount = useMemo(
    () =>
      cartItems.reduce((sum, i) => {
        const unitCasePrice = Number(i.packing?.casePrice ?? i.product?.casePrice) || 0;
        const cases = Number(i.cases) || 0;
        return sum + unitCasePrice * cases;
      }, 0),
    [cartItems]
  );

  const handleCopyCode = (code: string) => {
    try {
      navigator.clipboard?.writeText(code);
    } catch {
      // ignore clipboard errors
    }
    setCopiedCode(code);
    window.setTimeout(() => setCopiedCode((prev) => (prev === code ? null : prev)), 1800);
  };

  const handleSelectCategory = (key: CategoryKey) => {
    const next = selectedCategory === key ? null : key;
    setSelectedCategory(next);
    if (next) {
      window.setTimeout(() => {
        resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  const handleSelectBrand = (brandName: string) => {
    const next = selectedBrand === brandName ? 'all' : brandName;
    setSelectedBrand(next);
    if (next !== 'all') {
      window.setTimeout(() => {
        resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  const clearFilters = () => {
    setSearchQuery('');
    setSelectedBrand('all');
    setSelectedCategory(null);
  };

  const scrollBrands = (dir: 'left' | 'right') => {
    brandScrollRef.current?.scrollBy({
      left: dir === 'left' ? -240 : 240,
      behavior: 'smooth'
    });
  };

  const handleAddClick = (product: Product) => {
    if (isProductOutOfStock(product)) return;
    if (onAddToCart) {
      onAddToCart(product, 1);
    } else {
      onOpenNewOrder();
    }
  };

  const handleIncrement = (product: Product, currentCases: number) => {
    const availCases = getStockCases(product);
    if (isProductOutOfStock(product)) return;
    if (availCases > 0 && currentCases >= availCases) return;
    if (onUpdateCartItem) {
      onUpdateCartItem(product.id, currentCases + 1, 0);
    } else {
      handleAddClick(product);
    }
  };

  const handleDecrement = (product: Product, currentCases: number) => {
    if (currentCases <= 1) {
      onRemoveFromCart?.(product.id);
    } else {
      onUpdateCartItem?.(product.id, currentCases - 1, 0);
    }
  };

  const renderProductCard = (product: Product, compactHorizontal = false) => {
    const qty = getCartCases(product.id);
    const piecePrice = Number(product.wholesalePricePiece) || 0;
    const mrp = Number(product.mrpPiece) || 0;
    const casePrice = Number(product.casePrice) || piecePrice * (Number(product.piecesPerCase) || 1);
    const discountPct = mrp > piecePrice && mrp > 0 ? Math.round(((mrp - piecePrice) / mrp) * 100) : 0;
    const availCases = getStockCases(product);
    const availLoose = getStockLoosePcs(product);
    const outOfStock = isProductOutOfStock(product);
    const lowStock = isProductLowStock(product);
    const atMaxCases = availCases > 0 && qty >= availCases;
    const onlyLooseAvailable = !outOfStock && availCases === 0 && availLoose > 0;

    return (
      <article
        key={product.id}
        className={`bg-white border border-slate-200 rounded-2xl p-2.5 flex flex-col justify-between transition-colors ${
          outOfStock ? 'opacity-90' : 'hover:border-[#0B132B]/25'
        } ${compactHorizontal ? 'w-[158px] sm:w-[180px] shrink-0' : 'w-full'}`}
      >
        <div>
          {/* Product Image */}
          <div className="relative aspect-square w-full rounded-xl bg-slate-50 border border-slate-100 overflow-hidden mb-2">
            <div className={`w-full h-full ${outOfStock ? 'grayscale opacity-55' : ''}`}>
              <ProductImage
                src={product.imageUrl}
                alt={product.name}
                brand={product.brand}
                category={product.category}
                sku={product.sku}
                objectFit="contain"
                className="w-full h-full object-contain p-1.5"
                containerClassName="w-full h-full relative overflow-hidden bg-white flex items-center justify-center"
              />
            </div>

            {outOfStock ? (
              <div className="absolute inset-0 bg-slate-900/35 flex items-center justify-center p-2 pointer-events-none">
                <span className="px-2 py-1 rounded-lg bg-rose-700 text-white text-[10px] font-bold tracking-wide shadow-xs flex items-center gap-1 whitespace-nowrap">
                  <PackageX className="w-3 h-3 shrink-0" />
                  <span>Out of Stock</span>
                </span>
              </div>
            ) : (
              discountPct > 0 && (
                <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-[#F59E0B] text-[#0B132B] text-[10px] font-bold tabular-nums leading-none">
                  {discountPct}% off
                </span>
              )
            )}
          </div>

          {/* Quiet Unboxed Brand Metadata + Stock Hint */}
          <div className="flex items-center justify-between gap-1.5">
            {product.brand ? (
              <p className="text-[11px] font-medium text-slate-500 truncate leading-tight">
                {product.brand}
              </p>
            ) : (
              <span />
            )}
            {!outOfStock && lowStock && (
              <span className="text-[10px] font-semibold text-amber-700 whitespace-nowrap tabular-nums shrink-0">
                {availCases > 0 ? `${availCases} cs left` : `${availLoose} pcs`}
              </span>
            )}
          </div>

          {/* Product Name */}
          <h3 className="text-xs font-semibold text-slate-900 line-clamp-2 min-h-[2rem] leading-snug mt-0.5">
            {product.name}
          </h3>
        </div>

        <div className="mt-2.5 pt-2 border-t border-slate-100 space-y-2">
          {/* Price Row */}
          <div className="flex items-baseline justify-between gap-1">
            <div className="min-w-0">
              <div className="flex items-baseline gap-1.5">
                <span className="text-sm font-bold text-[#0B132B] tabular-nums">
                  {formatINR(piecePrice)}
                </span>
                <span className="text-[10px] text-slate-500">/pc</span>
                {mrp > piecePrice && (
                  <span className="text-[10px] text-slate-400 line-through tabular-nums">
                    {formatINR(mrp)}
                  </span>
                )}
              </div>
              <p className="text-[10px] text-slate-500 tabular-nums truncate">
                Case: {formatINR(casePrice)}
                {product.piecesPerCase ? ` · ${product.piecesPerCase} pcs` : ''}
              </p>
            </div>
          </div>

          {/* Add to Cart / Quantity Stepper / Out of Stock */}
          {outOfStock ? (
            <button
              type="button"
              disabled
              className="h-9 w-full rounded-xl bg-slate-100 border border-slate-200 text-slate-500 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-not-allowed whitespace-nowrap"
            >
              <PackageX className="w-3.5 h-3.5 text-rose-500 shrink-0" />
              <span>Out of Stock</span>
            </button>
          ) : qty > 0 ? (
            <div className="h-9 w-full rounded-xl bg-[#0B132B] text-white flex items-center justify-between overflow-hidden">
              <button
                type="button"
                aria-label={`Decrease quantity of ${product.name}`}
                onClick={() => handleDecrement(product, qty)}
                className="w-10 h-full flex items-center justify-center hover:bg-white/10 active:bg-white/20 cursor-pointer transition-colors"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-bold tabular-nums">{qty} cs</span>
              <button
                type="button"
                aria-label={`Increase quantity of ${product.name}`}
                disabled={atMaxCases}
                onClick={() => handleIncrement(product, qty)}
                className={`w-10 h-full flex items-center justify-center transition-colors ${
                  atMaxCases
                    ? 'opacity-40 cursor-not-allowed'
                    : 'hover:bg-white/10 active:bg-white/20 cursor-pointer'
                }`}
                title={atMaxCases ? `Only ${availCases} cases available` : 'Add 1 more case'}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : onlyLooseAvailable ? (
            <button
              type="button"
              disabled
              className="h-9 w-full rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold flex items-center justify-center cursor-not-allowed whitespace-nowrap"
            >
              {availLoose} loose pcs only
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleAddClick(product)}
              className="h-9 w-full rounded-xl border border-[#0B132B] text-[#0B132B] hover:bg-[#0B132B] hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98] transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-[#F59E0B]" />
              <span>Add to Cart</span>
            </button>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="w-full max-w-6xl mx-auto pb-8 space-y-5 font-sans">
      {/* Compact Search Bar */}
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          id="retailer-home-search"
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search products, brands or SKU..."
          className="w-full h-11 pl-10 pr-10 bg-white border border-slate-200 rounded-2xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-[#0B132B] focus:ring-2 focus:ring-[#F59E0B]/30 transition-colors"
        />
        {searchQuery && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setSearchQuery('')}
            className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* 1. Scrolling Brand Logos Strip (Dynamic from live products & admin logos) */}
      {brands.length > 0 && (
        <section aria-label="Shop by brand" className="space-y-2">
          <div className="flex items-center justify-between px-0.5">
            <h2 className="text-sm font-bold text-[#0B132B] tracking-tight">Brands</h2>
            <div className="flex items-center gap-1">
              {selectedBrand !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedBrand('all')}
                  className="text-xs font-semibold text-[#0B132B] underline mr-1 cursor-pointer whitespace-nowrap"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                aria-label="Scroll brands left"
                onClick={() => scrollBrands('left')}
                className="hidden sm:flex w-7 h-7 rounded-lg border border-slate-200 bg-white items-center justify-center text-slate-600 hover:text-[#0B132B] cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="Scroll brands right"
                onClick={() => scrollBrands('right')}
                className="hidden sm:flex w-7 h-7 rounded-lg border border-slate-200 bg-white items-center justify-center text-slate-600 hover:text-[#0B132B] cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            ref={brandScrollRef}
            className="flex items-start gap-2.5 overflow-x-auto pb-1 no-scrollbar scroll-smooth"
          >
            <button
              type="button"
              onClick={() => setSelectedBrand('all')}
              className="flex flex-col items-center shrink-0 w-[68px] cursor-pointer group"
            >
              <div
                className={`w-14 h-14 rounded-2xl border flex items-center justify-center transition-colors ${
                  selectedBrand === 'all'
                    ? 'bg-[#0B132B] border-[#0B132B] text-[#F59E0B]'
                    : 'bg-white border-slate-200 text-[#0B132B] group-hover:border-[#F59E0B]'
                }`}
              >
                <LayoutGrid className="w-5 h-5" />
              </div>
              <span
                className={`text-[11px] mt-1.5 leading-tight text-center truncate w-full ${
                  selectedBrand === 'all' ? 'font-bold text-[#0B132B]' : 'font-medium text-slate-600'
                }`}
              >
                All
              </span>
            </button>

            {brands.map(({ name }) => {
              const isSelected = selectedBrand === name;
              const customUrl = customLogos[name];
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => handleSelectBrand(name)}
                  className="flex flex-col items-center shrink-0 w-[68px] cursor-pointer group"
                >
                  <div
                    className={`w-14 h-14 rounded-2xl border bg-white flex items-center justify-center p-1.5 overflow-hidden transition-colors ${
                      isSelected
                        ? 'border-[#0B132B] ring-2 ring-[#F59E0B]'
                        : 'border-slate-200 group-hover:border-[#0B132B]/40'
                    }`}
                  >
                    {customUrl ? (
                      <img
                        src={customUrl}
                        alt={name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain rounded-lg"
                      />
                    ) : (
                      <BrandLogo brand={name} size="md" />
                    )}
                  </div>
                  <span
                    className={`text-[11px] mt-1.5 leading-tight text-center truncate w-full ${
                      isSelected ? 'font-bold text-[#0B132B]' : 'font-medium text-slate-600'
                    }`}
                  >
                    {name}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* 2. Special Offers Section (Live admin-managed coupons & banners) */}
      {totalOffersCount > 0 && (
        <section aria-label="Special offers" className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#0B132B] flex items-center justify-center">
                <Tag className="w-4 h-4 text-[#F59E0B]" />
              </div>
              <h2 className="text-base font-bold text-[#0B132B] tracking-tight">Special Offers</h2>
            </div>
            <button
              id="retailer-offers-view-all"
              type="button"
              onClick={() => setShowAllOffers(true)}
              className="text-xs font-semibold text-[#0B132B] hover:text-[#B45309] flex items-center gap-0.5 cursor-pointer whitespace-nowrap min-h-[36px] px-1"
            >
              <span>View All</span>
              <ChevronRight className="w-4 h-4 text-[#F59E0B]" />
            </button>
          </div>

          <div
            ref={offersScrollRef}
            onMouseEnter={() => setIsOffersPaused(true)}
            onMouseLeave={() => setIsOffersPaused(false)}
            onTouchStart={handleOffersTouchStart}
            onTouchEnd={handleOffersTouchEnd}
            onScroll={handleOffersScroll}
            className="flex gap-3 overflow-x-auto pb-1 no-scrollbar scroll-smooth snap-x snap-mandatory"
          >
            {activeCoupons.map((coupon) => {
              const isCopied = copiedCode === coupon.code;
              const discountText =
                coupon.discountType === 'percentage'
                  ? `${coupon.discountValue}% OFF`
                  : `Flat ${formatINR(coupon.discountValue)} OFF`;

              return (
                <div
                  key={coupon.id}
                  className="snap-start shrink-0 w-[86%] sm:w-[300px] md:w-[320px] min-h-[140px] rounded-2xl bg-[#0B132B] text-white p-4 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-[#F59E0B] text-xs font-semibold">
                      <BadgePercent className="w-4 h-4 shrink-0" />
                      <span className="truncate">{discountText}</span>
                    </div>
                    <h3 className="text-sm font-bold text-white leading-snug line-clamp-1">
                      {coupon.title || coupon.code}
                    </h3>
                    <p className="text-[11px] text-slate-300 line-clamp-2 leading-relaxed">
                      {coupon.description}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/15">
                    <span className="text-[11px] font-mono font-bold tracking-wider text-[#F59E0B]">
                      {coupon.code}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyCode(coupon.code)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#F59E0B] hover:bg-[#fbbf24] text-[#0B132B] text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                    >
                      {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{isCopied ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                </div>
              );
            })}

            {activeBanners.map((banner) => (
              <button
                key={banner.id}
                type="button"
                onClick={() => {
                  if (banner.targetBrand) {
                    handleSelectBrand(banner.targetBrand);
                  } else if (banner.targetCategory) {
                    const lower = banner.targetCategory.toLowerCase();
                    if (lower.includes('biscuit')) handleSelectCategory('biscuits');
                    else if (lower.includes('snack') || lower.includes('namkeen')) handleSelectCategory('snacks');
                    else if (lower.includes('personal') || lower.includes('baby')) handleSelectCategory('personal_care');
                    else if (lower.includes('home') || lower.includes('household')) handleSelectCategory('home_care');
                    else if (lower.includes('food') || lower.includes('chocolat')) handleSelectCategory('food');
                    else onNavigateTab('products');
                  } else {
                    onNavigateTab('products');
                  }
                }}
                className="snap-start shrink-0 w-[86%] sm:w-[300px] md:w-[320px] h-[140px] rounded-2xl relative overflow-hidden border border-slate-200 bg-[#0B132B] text-left cursor-pointer group"
              >
                {banner.imageUrl && (
                  <img
                    src={banner.imageUrl}
                    alt={banner.title || 'Special Offer'}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover opacity-85 group-hover:scale-105 transition-transform duration-300"
                  />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-[#0B132B]/90 via-[#0B132B]/40 to-transparent p-3.5 flex flex-col justify-end">
                  <p className="text-[11px] font-semibold text-[#F59E0B] truncate">
                    {banner.badgeText || 'Special Offer'}
                  </p>
                  <p className="text-sm font-bold text-white line-clamp-2 leading-tight mt-0.5">
                    {banner.title}
                  </p>
                </div>
              </button>
            ))}
          </div>

          {/* Slide Dots Indicator */}
          {totalOffersCount > 1 && (
            <div className="flex items-center justify-center gap-1.5 pt-0.5" role="tablist" aria-label="Offer slides">
              {Array.from({ length: totalOffersCount }).map((_, idx) => {
                const isActiveSlide = idx === activeOfferIdx;
                return (
                  <button
                    key={idx}
                    type="button"
                    role="tab"
                    aria-selected={isActiveSlide}
                    aria-label={`Show offer ${idx + 1}`}
                    onClick={() => scrollToOfferSlide(idx)}
                    className={`h-1.5 rounded-full transition-all duration-300 cursor-pointer ${
                      isActiveSlide
                        ? 'w-5 bg-[#F59E0B]'
                        : 'w-1.5 bg-[#0B132B]/20 hover:bg-[#0B132B]/40'
                    }`}
                  />
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* 3. Compact Shop by Category Section (ONLY the 6 specified categories with photos) */}
      <section aria-label="Shop by category" className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="text-base font-bold text-[#0B132B] tracking-tight">Shop by Category</h2>
          <button
            type="button"
            onClick={() => onNavigateTab('products')}
            className="text-xs font-semibold text-[#0B132B] hover:text-[#B45309] flex items-center gap-0.5 cursor-pointer whitespace-nowrap min-h-[36px] px-1"
          >
            <span>All Items</span>
            <ChevronRight className="w-4 h-4 text-[#F59E0B]" />
          </button>
        </div>

        <div className="grid grid-cols-3 md:grid-cols-6 gap-2.5">
          {COMPACT_CATEGORIES.map((cat) => {
            const isActive = selectedCategory === cat.key;
            const count = categoryCounts[cat.key];
            const imgFailed = Boolean(failedCatImgs[cat.key]);

            return (
              <button
                key={cat.key}
                id={`retailer-cat-${cat.key}`}
                type="button"
                onClick={() => handleSelectCategory(cat.key)}
                className={`rounded-2xl border p-1.5 flex flex-col items-center text-center cursor-pointer active:scale-[0.98] transition-all overflow-hidden ${
                  isActive
                    ? 'bg-[#0B132B] border-[#0B132B] ring-2 ring-[#F59E0B] text-white'
                    : 'bg-white border-slate-200 text-[#0B132B] hover:border-[#F59E0B]'
                }`}
              >
                <div
                  className={`w-full aspect-square rounded-xl overflow-hidden bg-gradient-to-br ${cat.fallbackBg} relative`}
                >
                  {!imgFailed ? (
                    <img
                      src={cat.imageUrl}
                      alt={cat.label}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedCatImgs((prev) => (prev[cat.key] ? prev : { ...prev, [cat.key]: true }))
                      }
                      className="w-full h-full object-cover transition-transform duration-300 hover:scale-105"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-sm font-bold text-[#0B132B]/70">
                      {cat.label.slice(0, 1)}
                    </div>
                  )}
                </div>
                <span className="text-[11px] font-bold leading-tight whitespace-nowrap mt-1.5 px-0.5">
                  {cat.label}
                </span>
                <span
                  className={`text-[10px] tabular-nums leading-none mt-0.5 mb-1 ${
                    isActive ? 'text-amber-300' : 'text-slate-400'
                  }`}
                >
                  {count} {count === 1 ? 'item' : 'items'}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Active Filter / Search Results */}
      {hasActiveFilter && (
        <section ref={resultsRef} aria-label="Filtered products" className="space-y-3 scroll-mt-20">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[#0B132B] truncate">
                {searchQuery.trim()
                  ? `Results for "${searchQuery.trim()}"`
                  : selectedCategory
                    ? COMPACT_CATEGORIES.find((c) => c.key === selectedCategory)?.label
                    : selectedBrand}
              </h2>
              <p className="text-xs text-slate-500 tabular-nums">
                {filteredProducts.length} {filteredProducts.length === 1 ? 'product' : 'products'} found
              </p>
            </div>
            <button
              type="button"
              onClick={clearFilters}
              className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-[#0B132B] hover:bg-slate-100 cursor-pointer whitespace-nowrap"
            >
              Clear filter
            </button>
          </div>

          {filteredProducts.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
              <p className="text-sm font-semibold text-slate-800">No matching products found</p>
              <p className="text-xs text-slate-500 mt-1">Try a different search word, brand, or category.</p>
              <button
                type="button"
                onClick={clearFilters}
                className="mt-4 px-4 py-2 rounded-xl bg-[#0B132B] text-white text-xs font-semibold cursor-pointer"
              >
                Show all products
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
              {filteredProducts.map((p) => renderProductCard(p))}
            </div>
          )}
        </section>
      )}

      {/* 4. Popular Products Section */}
      {!hasActiveFilter && popularProducts.length > 0 && (
        <section aria-label="Popular products" className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#F59E0B]" />
              <h2 className="text-base font-bold text-[#0B132B] tracking-tight">Popular Products</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('products')}
              className="text-xs font-semibold text-[#0B132B] hover:text-[#B45309] flex items-center gap-0.5 cursor-pointer whitespace-nowrap min-h-[36px] px-1"
            >
              <span>See All</span>
              <ChevronRight className="w-4 h-4 text-[#F59E0B]" />
            </button>
          </div>

          <div className="flex gap-3 overflow-x-auto pb-1 no-scrollbar scroll-smooth">
            {popularProducts.map((p) => renderProductCard(p, true))}
          </div>
        </section>
      )}

      {/* 5. Recommended Products Section */}
      {!hasActiveFilter && recommendedProducts.length > 0 && (
        <section aria-label="Recommended products" className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-2">
              <ThumbsUp className="w-4 h-4 text-[#F59E0B]" />
              <h2 className="text-base font-bold text-[#0B132B] tracking-tight">Recommended for You</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('products')}
              className="text-xs font-semibold text-[#0B132B] hover:text-[#B45309] flex items-center gap-0.5 cursor-pointer whitespace-nowrap min-h-[36px] px-1"
            >
              <span>Browse All</span>
              <ChevronRight className="w-4 h-4 text-[#F59E0B]" />
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
            {recommendedProducts.map((p) => renderProductCard(p))}
          </div>
        </section>
      )}

      {/* Subtle Floating Cart Summary Strip when items are in Cart */}
      {totalCartCases > 0 && onOpenCart && (
        <div className="fixed bottom-[72px] md:bottom-6 left-3 right-3 md:left-auto md:right-6 md:w-80 z-30">
          <button
            type="button"
            onClick={onOpenCart}
            className="w-full h-12 px-4 rounded-2xl bg-[#0B132B] text-white shadow-lg flex items-center justify-between gap-3 cursor-pointer active:scale-[0.98] transition-transform"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-[#F59E0B] text-[#0B132B] flex items-center justify-center shrink-0">
                <ShoppingCart className="w-4 h-4" />
              </span>
              <span className="text-xs font-bold tabular-nums truncate">
                {totalCartCases} {totalCartCases === 1 ? 'case' : 'cases'} · {formatINR(totalCartAmount)}
              </span>
            </div>
            <span className="text-xs font-bold text-[#F59E0B] flex items-center gap-0.5 shrink-0 whitespace-nowrap">
              View Cart
              <ChevronRight className="w-4 h-4" />
            </span>
          </button>
        </div>
      )}

      {/* View All Special Offers Modal */}
      {showAllOffers && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowAllOffers(false)}
        >
          <div
            className="w-full sm:max-w-lg max-h-[85vh] bg-white rounded-t-3xl sm:rounded-2xl overflow-hidden flex flex-col border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-[#0B132B] text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <Tag className="w-5 h-5 text-[#F59E0B]" />
                <div>
                  <h2 className="text-base font-bold leading-tight">Special Offers</h2>
                  <p className="text-[11px] text-slate-300 tabular-nums">
                    {totalOffersCount} active {totalOffersCount === 1 ? 'offer' : 'offers'} available
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close offers"
                onClick={() => setShowAllOffers(false)}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-3 bg-slate-50">
              {activeCoupons.map((coupon) => {
                const isCopied = copiedCode === coupon.code;
                const discountText =
                  coupon.discountType === 'percentage'
                    ? `${coupon.discountValue}% OFF`
                    : `Flat ${formatINR(coupon.discountValue)} OFF`;

                return (
                  <div
                    key={coupon.id}
                    className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-[#B45309]">{discountText}</p>
                        <h3 className="text-sm font-bold text-[#0B132B] mt-0.5">
                          {coupon.title || coupon.code}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyCode(coupon.code)}
                        className="px-3 py-1.5 rounded-xl bg-[#0B132B] text-[#F59E0B] text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{isCopied ? 'Copied' : coupon.code}</span>
                      </button>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{coupon.description}</p>
                    <p className="text-[11px] text-slate-500 tabular-nums">
                      Min order: {formatINR(coupon.minOrderAmount || 0)}
                      {coupon.targetBrand ? ` · Brand: ${coupon.targetBrand}` : ''}
                    </p>
                  </div>
                );
              })}

              {activeBanners.map((banner) => (
                <div
                  key={banner.id}
                  className="bg-white border border-slate-200 rounded-2xl overflow-hidden"
                >
                  {banner.imageUrl && (
                    <img
                      src={banner.imageUrl}
                      alt={banner.title || 'Offer banner'}
                      referrerPolicy="no-referrer"
                      className="w-full h-36 object-cover bg-slate-100"
                    />
                  )}
                  <div className="p-3.5 space-y-1">
                    {banner.badgeText && (
                      <p className="text-[11px] font-semibold text-[#B45309]">{banner.badgeText}</p>
                    )}
                    <h3 className="text-sm font-bold text-[#0B132B]">{banner.title}</h3>
                    {banner.subtitle && <p className="text-xs text-slate-600">{banner.subtitle}</p>}
                  </div>
                </div>
              ))}

              {totalOffersCount === 0 && (
                <div className="text-center py-8 text-sm text-slate-500">
                  No active offers right now.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
