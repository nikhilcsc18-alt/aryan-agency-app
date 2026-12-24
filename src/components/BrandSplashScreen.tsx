import React from 'react';
import { Loader2 } from 'lucide-react';
import { APNA_STORE_LOGO_URL, ApnaStoreVectorIcon } from './AryanAgencyLogo';

interface ApnaStoreWatermarkOverlayProps {
  className?: string;
  subtle?: boolean;
}

/**
 * Lightweight, non-interactive Apna Store branding watermark layer.
 * Uses a subtle diagonal text pattern plus a centered faint logo mark.
 */
export const ApnaStoreWatermarkOverlay: React.FC<ApnaStoreWatermarkOverlayProps> = ({
  className = '',
  subtle = false
}) => {
  const tileOpacity = subtle ? '0.035' : '0.055';
  const svgPattern = encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">
      <g transform="rotate(-24 120 60)">
        <text x="16" y="54" fill="#0B1E3F" fill-opacity="${tileOpacity}" font-family="system-ui, -apple-system, sans-serif" font-size="18" font-weight="800" letter-spacing="1.2">APNA STORE</text>
        <text x="26" y="72" fill="#0B1E3F" fill-opacity="${tileOpacity}" font-family="system-ui, -apple-system, sans-serif" font-size="9" font-weight="600" letter-spacing="0.8">ARYAN AGENCY</text>
      </g>
    </svg>`
  );

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none select-none absolute inset-0 overflow-hidden ${className}`}
    >
      {/* Tiled diagonal brand watermark */}
      <div
        className="absolute inset-0"
        style={{
          backgroundImage: `url("data:image/svg+xml,${svgPattern}")`,
          backgroundRepeat: 'repeat',
          backgroundSize: '240px 120px'
        }}
      />

      {/* Centered faint emblem watermark */}
      <div className="absolute inset-0 flex items-center justify-center">
        <img
          src={APNA_STORE_LOGO_URL}
          alt=""
          draggable={false}
          className={`${subtle ? 'w-64 h-64 sm:w-80 sm:h-80 opacity-[0.04]' : 'w-72 h-72 sm:w-96 sm:h-96 opacity-[0.06]'} object-contain rounded-[24%] grayscale-[20%]`}
        />
      </div>
    </div>
  );
};

interface BrandSplashScreenProps {
  message?: string;
}

/**
 * Splash / Processing screen displayed while session & store data initialize.
 * Carries Apna Store branding and subtle watermark before routing directly to Login or Dashboard.
 */
export const BrandSplashScreen: React.FC<BrandSplashScreenProps> = ({
  message = 'Starting Apna Store...'
}) => {
  return (
    <div className="relative min-h-screen w-full bg-slate-50 flex flex-col items-center justify-center px-6 py-10 overflow-hidden font-sans text-slate-900">
      <ApnaStoreWatermarkOverlay />

      <div className="relative z-10 flex flex-col items-center text-center max-w-xs w-full">
        {/* Crisp official Apna Store icon */}
        <div className="mb-5 p-2 rounded-[28px] bg-white shadow-md border border-slate-200/80 ring-4 ring-[#0B1E3F]/5">
          <ApnaStoreVectorIcon size={84} className="rounded-[22px] shadow-none" />
        </div>

        {/* Brand wordmark */}
        <h1 className="text-3xl font-black tracking-tight text-[#0B1E3F]">
          Apna <span className="text-[#F59E0B]">Store</span>
        </h1>
        <p className="text-xs font-medium text-slate-600 mt-1.5">
          Smart Shopping. Trusted Services.
        </p>

        {/* Processing status indicator */}
        <div className="mt-8 flex items-center gap-2.5 px-4 py-2 rounded-full bg-white/90 border border-slate-200 shadow-xs">
          <Loader2 className="w-4 h-4 animate-spin text-[#0B1E3F] shrink-0" />
          <span className="text-xs font-medium text-slate-700">{message}</span>
        </div>
      </div>

      {/* Bottom brand watermark attribution */}
      <div className="relative z-10 mt-12 text-center">
        <p className="text-[11px] font-medium text-slate-400 tracking-wide">
          Powered by Aryan Agency
        </p>
      </div>
    </div>
  );
};
