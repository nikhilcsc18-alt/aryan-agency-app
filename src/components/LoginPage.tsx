import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { User } from '../types';
import { AryanAgencyLogo } from './AryanAgencyLogo';
import { ApnaStoreWatermarkOverlay } from './BrandSplashScreen';
import {
  Lock,
  Mail,
  Eye,
  EyeOff,
  AlertCircle,
  Loader2,
  CheckCircle2,
  ArrowLeft,
  Phone,
  LogIn,
  KeyRound,
  Store,
  UserPlus,
  MapPin,
  FileText,
  ShieldCheck
} from 'lucide-react';

interface LoginPageProps {
  onLoginSuccess?: (user?: User) => void;
  onBackToHome?: () => void;
  initialMode?: 'signin' | 'signup' | 'forgot';
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onLoginSuccess,
  onBackToHome,
  initialMode = 'signin'
}) => {
  const {
    signInRetailerWithPassword,
    registerRetailerWithPassword,
    signInWithEmail,
    resetPassword
  } = useAuth();

  // Default tab: 'retailer' (mobile + password / KYC onboarding) or 'staff' (work email + password)
  const [authTab, setAuthTab] = useState<'retailer' | 'staff'>('retailer');

  // Retailer login / onboarding mode
  const [retailerMode, setRetailerMode] = useState<'signin' | 'signup'>(
    initialMode === 'signup' ? 'signup' : 'signin'
  );

  // Retailer login state
  const [mobileNumber, setMobileNumber] = useState('');
  const [retailerPassword, setRetailerPassword] = useState('');
  const [showRetailerPassword, setShowRetailerPassword] = useState(false);

  // New retailer KYC onboarding state
  const [regStoreName, setRegStoreName] = useState('');
  const [regOwnerName, setRegOwnerName] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regAddress, setRegAddress] = useState('');
  const [regArea, setRegArea] = useState('');
  const [regGstin, setRegGstin] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);

  // Staff & Admin login state
  const [staffMode, setStaffMode] = useState<'signin' | 'forgot'>(
    initialMode === 'forgot' ? 'forgot' : 'signin'
  );
  const [email, setEmail] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [showStaffPassword, setShowStaffPassword] = useState(false);

  // UI feedback state
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    try {
      const savedEmail = localStorage.getItem('aryan_remembered_email');
      if (savedEmail) setEmail(savedEmail);
    } catch {}
  }, []);

  const cleanMobile = mobileNumber.replace(/\D/g, '').slice(-10);
  const cleanRegPhone = regPhone.replace(/\D/g, '').slice(-10);

  const handleRetailerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (cleanMobile.length !== 10) {
      setError('Please enter your 10-digit registered mobile number.');
      return;
    }
    if (!retailerPassword) {
      setError('Please enter your password.');
      return;
    }

    setLoading(true);
    try {
      const res = await signInRetailerWithPassword(cleanMobile, retailerPassword);
      if (!res.success) {
        setError(res.error || 'Invalid mobile number or password.');
        return;
      }
      if (onLoginSuccess) {
        onLoginSuccess(res.user);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to sign in. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleRetailerRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (regStoreName.trim().length < 2) {
      setError('Please enter your store or shop name.');
      return;
    }
    if (regOwnerName.trim().length < 2) {
      setError('Please enter the owner or proprietor name.');
      return;
    }
    if (cleanRegPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanRegPhone)) {
      setError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    if (regAddress.trim().length < 5) {
      setError('Please enter your full shop address.');
      return;
    }
    if (regPassword.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError('Passwords do not match. Please re-enter carefully.');
      return;
    }

    setLoading(true);
    try {
      const res = await registerRetailerWithPassword({
        storeName: regStoreName.trim(),
        ownerName: regOwnerName.trim(),
        phone: cleanRegPhone,
        address: regAddress.trim(),
        area: regArea.trim() || undefined,
        gstin: regGstin.trim() ? regGstin.trim().toUpperCase() : undefined,
        email: regEmail.trim() || undefined,
        password: regPassword
      });

      if (!res.success) {
        setError(res.error || 'Unable to submit registration. Please check your details.');
        return;
      }

      if (onLoginSuccess) {
        onLoginSuccess(res.user);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to submit registration. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleStaffSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError('Please enter your work email address.');
      return;
    }

    setLoading(true);
    try {
      if (staffMode === 'forgot') {
        const res = await resetPassword(cleanEmail);
        if (!res.success) {
          setError(res.error || 'Password reset request failed.');
        } else {
          setSuccess(res.message || 'Password reset instructions sent.');
        }
        return;
      }

      if (!staffPassword) {
        setError('Please enter your password.');
        return;
      }

      try {
        localStorage.setItem('aryan_remembered_email', cleanEmail);
      } catch {}

      const res = await signInWithEmail(cleanEmail, staffPassword);
      if (!res.success) {
        setError(res.error || 'Invalid email or password.');
        return;
      }
      if (onLoginSuccess) {
        onLoginSuccess(res.user);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to sign in. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full bg-slate-50 flex flex-col justify-center items-center px-4 py-8 overflow-x-hidden font-sans text-slate-900">
      <ApnaStoreWatermarkOverlay subtle />

      <div className="relative z-10 w-full max-w-sm">
        {/* Clean Brand Header */}
        <div className="flex flex-col items-center text-center mb-5">
          <div className="mb-3 rounded-2xl overflow-hidden shadow-sm border border-slate-200 bg-white">
            <AryanAgencyLogo variant="icon" size="lg" />
          </div>
          <h1 className="text-2xl font-black tracking-tight text-[#0B1E3F]">
            Apna <span className="text-[#F59E0B]">Store</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Smart Shopping. Trusted Services.
          </p>
        </div>

        {/* Simple Login / Onboarding Card */}
        <div className="bg-white/95 backdrop-blur-xs rounded-2xl shadow-sm border border-slate-200 p-5 sm:p-6">
          {/* 2-Tab Switcher: Retailer vs Staff & Admin */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl mb-5 text-xs font-semibold">
            <button
              type="button"
              id="login-tab-retailer"
              onClick={() => {
                setAuthTab('retailer');
                setError(null);
                setSuccess(null);
              }}
              className={`py-2 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                authTab === 'retailer'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Store className="w-3.5 h-3.5" />
              <span>Retailer</span>
            </button>
            <button
              type="button"
              id="login-tab-staff"
              onClick={() => {
                setAuthTab('staff');
                setStaffMode('signin');
                setError(null);
                setSuccess(null);
              }}
              className={`py-2 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                authTab === 'staff'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Staff &amp; Admin</span>
            </button>
          </div>

          {error && (() => {
            const isPasswordNotSet = error.toLowerCase().includes('not set');
            return (
              <div
                className={`mb-4 p-3 rounded-xl text-xs flex items-start gap-2 border ${
                  isPasswordNotSet
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                <AlertCircle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    isPasswordNotSet ? 'text-amber-600' : 'text-rose-600'
                  }`}
                />
                <div className="space-y-1">
                  <p className="leading-snug">{error}</p>
                  {isPasswordNotSet && (
                    <a
                      href="tel:+919140529661"
                      className="inline-flex items-center gap-1 font-semibold text-amber-900 underline"
                    >
                      <Phone className="w-3 h-3" />
                      <span>Call Admin (+91 9140529661)</span>
                    </a>
                  )}
                </div>
              </div>
            );
          })()}

          {success && (
            <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              <p className="leading-snug">{success}</p>
            </div>
          )}

          {authTab === 'retailer' ? (
            retailerMode === 'signin' ? (
              <form onSubmit={handleRetailerSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="retailer-login-phone"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Mobile Number
                  </label>
                  <div className="flex rounded-xl border border-slate-300 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/15 overflow-hidden bg-white">
                    <span className="px-3 py-2.5 bg-slate-50 border-r border-slate-200 text-xs font-semibold text-slate-600 flex items-center select-none">
                      +91
                    </span>
                    <input
                      id="retailer-login-phone"
                      type="tel"
                      inputMode="numeric"
                      autoComplete="username"
                      maxLength={10}
                      required
                      disabled={loading}
                      value={mobileNumber}
                      onChange={(e) => setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="10-digit mobile number"
                      className="w-full px-3 py-2.5 text-sm font-medium text-slate-900 placeholder-slate-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="retailer-login-password"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                      <Lock className="w-4 h-4" />
                    </div>
                    <input
                      id="retailer-login-password"
                      type={showRetailerPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      disabled={loading}
                      value={retailerPassword}
                      onChange={(e) => setRetailerPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-300 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                    />
                    <button
                      type="button"
                      aria-label={showRetailerPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowRetailerPassword(!showRetailerPassword)}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showRetailerPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  id="retailer-login-submit"
                  type="submit"
                  disabled={loading || cleanMobile.length !== 10 || !retailerPassword}
                  className="w-full py-3 px-4 bg-[#0B1E3F] hover:bg-[#132f5f] text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Signing in...</span>
                    </>
                  ) : (
                    <>
                      <LogIn className="w-4 h-4" />
                      <span>Sign In</span>
                    </>
                  )}
                </button>

                <div className="pt-3 border-t border-slate-100 space-y-2.5">
                  <button
                    id="retailer-open-signup"
                    type="button"
                    onClick={() => {
                      setRetailerMode('signup');
                      setError(null);
                      setSuccess(null);
                    }}
                    className="w-full py-2.5 px-3 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <UserPlus className="w-4 h-4 text-amber-700" />
                    <span>New Retailer? Create Account (KYC)</span>
                  </button>
                  <p className="text-[11px] text-slate-500 text-center leading-relaxed">
                    Forgot password? Contact Apna Store admin to reset your password.
                  </p>
                </div>
              </form>
            ) : (
              <form onSubmit={handleRetailerRegister} className="space-y-3">
                <div className="flex items-center justify-between pb-1">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">New Retailer Onboarding</h2>
                    <p className="text-[11px] text-slate-500">Fill shop details for KYC approval</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRetailerMode('signin');
                      setError(null);
                      setSuccess(null);
                    }}
                    className="text-xs font-semibold text-blue-600 hover:text-blue-800 flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Sign In</span>
                  </button>
                </div>

                <div>
                  <label htmlFor="reg-store-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Store / Shop Name *
                  </label>
                  <div className="relative">
                    <Store className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="reg-store-name"
                      type="text"
                      required
                      disabled={loading}
                      value={regStoreName}
                      onChange={(e) => setRegStoreName(e.target.value)}
                      placeholder="e.g. Gupta General Store"
                      className="w-full pl-8 pr-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="reg-owner-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Owner / Proprietor Name *
                  </label>
                  <input
                    id="reg-owner-name"
                    type="text"
                    required
                    disabled={loading}
                    value={regOwnerName}
                    onChange={(e) => setRegOwnerName(e.target.value)}
                    placeholder="Full name"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                  />
                </div>

                <div>
                  <label htmlFor="reg-phone" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Mobile Number * <span className="text-slate-400 font-normal">(Your login ID)</span>
                  </label>
                  <div className="flex rounded-xl border border-slate-300 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/15 overflow-hidden bg-white">
                    <span className="px-2.5 py-2 bg-slate-50 border-r border-slate-200 text-xs font-semibold text-slate-600 flex items-center select-none">
                      +91
                    </span>
                    <input
                      id="reg-phone"
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      required
                      disabled={loading}
                      value={regPhone}
                      onChange={(e) => setRegPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="10-digit mobile number"
                      className="w-full px-3 py-2 text-sm font-medium focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="reg-address" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Full Shop Address *
                  </label>
                  <div className="relative">
                    <MapPin className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                    <textarea
                      id="reg-address"
                      rows={2}
                      required
                      disabled={loading}
                      value={regAddress}
                      onChange={(e) => setRegAddress(e.target.value)}
                      placeholder="Shop no., street, landmark, town"
                      className="w-full pl-8 pr-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 resize-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="reg-area" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Area / City
                    </label>
                    <input
                      id="reg-area"
                      type="text"
                      disabled={loading}
                      value={regArea}
                      onChange={(e) => setRegArea(e.target.value)}
                      placeholder="e.g. Utraula"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                    />
                  </div>
                  <div>
                    <label htmlFor="reg-gstin" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      GSTIN <span className="text-slate-400 font-normal">(Opt.)</span>
                    </label>
                    <div className="relative">
                      <FileText className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="reg-gstin"
                        type="text"
                        disabled={loading}
                        value={regGstin}
                        onChange={(e) => setRegGstin(e.target.value.toUpperCase())}
                        placeholder="Optional"
                        className="w-full pl-7 pr-2.5 py-2 text-xs uppercase border border-slate-300 rounded-xl focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="reg-email" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Email <span className="text-slate-400 font-normal">(Optional)</span>
                  </label>
                  <input
                    id="reg-email"
                    type="email"
                    disabled={loading}
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    placeholder="shop@example.com"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="reg-password" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Password *
                    </label>
                    <div className="relative">
                      <input
                        id="reg-password"
                        type={showRegPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        minLength={6}
                        disabled={loading}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder="Min 6 chars"
                        className="w-full pl-3 pr-8 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                      />
                      <button
                        type="button"
                        aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowRegPassword(!showRegPassword)}
                        className="absolute inset-y-0 right-0 pr-2 flex items-center text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        {showRegPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="reg-confirm-password" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Confirm *
                    </label>
                    <input
                      id="reg-confirm-password"
                      type={showRegPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={6}
                      disabled={loading}
                      value={regConfirmPassword}
                      onChange={(e) => setRegConfirmPassword(e.target.value)}
                      placeholder="Re-enter"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                    />
                  </div>
                </div>

                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200/80 text-[11px] text-amber-900 flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <p className="leading-snug">
                    After submitting, your account will show <strong>Pending KYC</strong> until Admin approves your shop details.
                  </p>
                </div>

                <button
                  id="retailer-register-submit"
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 px-4 bg-[#0B1E3F] hover:bg-[#132f5f] text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Submitting KYC...</span>
                    </>
                  ) : (
                    <>
                      <UserPlus className="w-4 h-4" />
                      <span>Submit &amp; Register for KYC</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setRetailerMode('signin');
                    setError(null);
                    setSuccess(null);
                  }}
                  className="w-full py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Already registered? Sign In
                </button>
              </form>
            )
          ) : (
            <form onSubmit={handleStaffSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="staff-login-email"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Work Email
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                    <Mail className="w-4 h-4" />
                  </div>
                  <input
                    id="staff-login-email"
                    type="email"
                    autoComplete="email"
                    required
                    disabled={loading}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@aryanagency.in"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                  />
                </div>
              </div>

              {staffMode === 'signin' && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="staff-login-password"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setStaffMode('forgot');
                        setError(null);
                        setSuccess(null);
                      }}
                      className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                      <Lock className="w-4 h-4" />
                    </div>
                    <input
                      id="staff-login-password"
                      type={showStaffPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      disabled={loading}
                      value={staffPassword}
                      onChange={(e) => setStaffPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-300 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                    />
                    <button
                      type="button"
                      aria-label={showStaffPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowStaffPassword(!showStaffPassword)}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showStaffPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              <button
                id="staff-login-submit"
                type="submit"
                disabled={loading}
                className="w-full py-3 px-4 bg-[#0B1E3F] hover:bg-[#132f5f] text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{staffMode === 'forgot' ? 'Sending...' : 'Signing in...'}</span>
                  </>
                ) : (
                  <>
                    <LogIn className="w-4 h-4" />
                    <span>{staffMode === 'forgot' ? 'Send Reset Link' : 'Sign In'}</span>
                  </>
                )}
              </button>

              {staffMode === 'forgot' && (
                <button
                  type="button"
                  onClick={() => {
                    setStaffMode('signin');
                    setError(null);
                    setSuccess(null);
                  }}
                  className="w-full py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 flex items-center justify-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Sign In</span>
                </button>
              )}
            </form>
          )}
        </div>

        {/* Quiet Support Helpline & Attribution */}
        <div className="mt-5 text-center space-y-1">
          <div className="text-xs text-slate-500 flex items-center justify-center gap-1.5">
            <Phone className="w-3.5 h-3.5 text-slate-400" />
            <span>Helpline:</span>
            <a href="tel:+919140529661" className="font-semibold text-slate-700 hover:text-blue-700">
              +91 9140529661
            </a>
          </div>
          <p className="text-[10.5px] text-slate-400">Powered by Aryan Agency</p>
          {onBackToHome && (
            <button
              type="button"
              id="login-back-to-home"
              onClick={onBackToHome}
              className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-[#0B1E3F] cursor-pointer transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Website</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
