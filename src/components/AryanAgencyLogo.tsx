import React from 'react';

interface AryanAgencyLogoProps {
  variant?: 'icon' | 'square' | 'horizontal' | 'badge' | 'fmcg-basket';
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  theme?: 'dark' | 'light' | 'auto';
  className?: string;
  useImageAsset?: boolean;
  showTagline?: boolean;
}

export const APNA_STORE_LOGO_URL =
  '/assets/aistudio/file_00000000742481fd96065fa6f1bdbd6d_db49b215.png';

/**
 * Official Apna Store / Aryan Agency Icon Logo
 */
export const ApnaStoreVectorIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 36,
  className = ''
}) => {
  return (
    <img
      src={APNA_STORE_LOGO_URL}
      alt="Apna Store Logo"
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className={`shrink-0 object-cover rounded-[22%] shadow-xs select-none ${className}`}
      draggable={false}
    />
  );
};

/**
 * Standard FMCG Basket/Store Logo variant
 */
export const AryanAgencyFMCGLogo: React.FC<{
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  theme?: 'dark' | 'light';
  showSubline?: boolean;
}> = ({
  className = '',
  size = 'md',
  theme = 'dark',
  showSubline = true
}) => {
  return (
    <AryanAgencyLogo
      variant="horizontal"
      size={size}
      theme={theme}
      className={className}
      showTagline={showSubline}
    />
  );
};

/**
 * Main Apna Store Brand Logo Component
 * Strict Brand Specification:
 * - Official Apna Store icon logo on the left
 * - "Apna Store" on the right
 * - Tagline: "Smart Shopping. Trusted Services."
 * - Subtle: "Powered by Aryan Agency" below
 */
export const AryanAgencyLogo: React.FC<AryanAgencyLogoProps> = ({
  variant = 'horizontal',
  size = 'md',
  theme = 'auto',
  className = '',
  showTagline = true
}) => {
  const isDark = theme === 'dark';

  // Size metrics
  const sizeConfig = {
    xs: { iconSize: 26, title: 'text-xs', tagline: 'text-[9px]', sub: 'text-[8px]' },
    sm: { iconSize: 34, title: 'text-sm sm:text-base', tagline: 'text-[10px]', sub: 'text-[9px]' },
    md: { iconSize: 42, title: 'text-base sm:text-lg', tagline: 'text-[11px]', sub: 'text-[9.5px]' },
    lg: { iconSize: 52, title: 'text-lg sm:text-xl', tagline: 'text-xs', sub: 'text-[10px]' },
    xl: { iconSize: 64, title: 'text-xl sm:text-2xl', tagline: 'text-xs', sub: 'text-[11px]' },
    '2xl': { iconSize: 80, title: 'text-2xl sm:text-3xl', tagline: 'text-sm', sub: 'text-xs' }
  }[size];

  // 1. PURE ICON ONLY
  if (variant === 'icon') {
    return (
      <div className={`inline-flex items-center justify-center shrink-0 ${className}`}>
        <ApnaStoreVectorIcon size={sizeConfig.iconSize} />
      </div>
    );
  }

  // 2. SQUARE APP ICON
  if (variant === 'square') {
    return (
      <div className={`inline-flex items-center justify-center rounded-2xl overflow-hidden shadow-md shrink-0 ring-1 ring-amber-400/30 ${className}`}>
        <ApnaStoreVectorIcon size={sizeConfig.iconSize} className="rounded-none" />
      </div>
    );
  }

  // 3. BADGE / PILL
  if (variant === 'badge') {
    return (
      <div className={`inline-flex items-center space-x-2 px-2.5 py-1 rounded-full border ${isDark ? 'bg-slate-900 text-white border-slate-700' : 'bg-slate-100 text-slate-800 border-slate-200'} ${className}`}>
        <ApnaStoreVectorIcon size={20} className="rounded-md" />
        <span className="font-black tracking-tight text-xs">
          Apna <span className="text-[#F59E0B]">Store</span>
        </span>
      </div>
    );
  }

  // 4. STANDARD HORIZONTAL / FMCG-BASKET BRAND LOCKUP
  // Layout: Official icon logo on left, "Apna Store" on right, tagline "Smart Shopping. Trusted Services.", subtle "Powered by Aryan Agency" below.
  return (
    <div className={`inline-flex items-center space-x-2.5 select-none text-left ${className}`}>
      {/* Official icon logo on the left */}
      <div className="shrink-0 flex items-center justify-center">
        <ApnaStoreVectorIcon size={sizeConfig.iconSize} className="ring-1 ring-white/20" />
      </div>

      {/* Brand Text on the right */}
      <div className="flex flex-col justify-center leading-tight min-w-0">
        <div className="flex items-center space-x-1">
          <span className={`font-black tracking-tight font-sans ${sizeConfig.title} ${isDark ? 'text-white' : 'text-slate-900'}`}>
            Apna
          </span>
          <span className={`font-black tracking-tight font-sans ${sizeConfig.title} text-[#F59E0B]`}>
            Store
          </span>
        </div>

        {showTagline && (
          <>
            <span className={`font-medium tracking-normal ${sizeConfig.tagline} ${isDark ? 'text-slate-300' : 'text-slate-600'} leading-none mt-0.5 truncate`}>
              Smart Shopping. Trusted Services.
            </span>
            <span className={`font-normal ${sizeConfig.sub} ${isDark ? 'text-slate-400' : 'text-slate-400'} leading-none mt-0.5 truncate`}>
              Powered by Aryan Agency
            </span>
          </>
        )}
      </div>
    </div>
  );
};
