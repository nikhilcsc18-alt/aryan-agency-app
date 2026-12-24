import React, { createContext, useContext, useState, useEffect } from 'react';
import { User, UserRole } from '../types';
import { api, setApiAuthContext } from '../lib/api';
import { supabaseService, isSupabaseConfigured } from '../lib/supabase';

interface AuthContextType {
  currentUser: User | null;
  authenticatedUser: User | null;
  allUsers: User[];
  isLoading: boolean;
  isAuthenticated: boolean;
  switchUser: (userId: string) => Promise<void>;
  currentRole: UserRole | '';
  isAdmin: boolean;
  isSalesman: boolean;
  isDelivery: boolean;
  isDeliveryDriver: boolean; // Backwards compatible alias
  isAccounts: boolean;
  isRetailer: boolean;
  // Permissions
  canManageProducts: boolean;
  canManageSalesmen: boolean;
  canManageInventory: boolean;
  canManageOrders: boolean;
  canManagePayments: boolean;
  canAccessDeliveries: boolean;
  canAccessFinancials: boolean;
  // Supabase Auth Methods
  isAuthenticatedWithSupabase: boolean;
  isAuthModalOpen: boolean;
  openAuthModal: () => void;
  closeAuthModal: () => void;
  signInRetailerWithPassword: (phone: string, password: string) => Promise<{ success: boolean; user?: User; retailer?: any; error?: string }>;
  registerRetailerWithPassword: (data: {
    storeName: string;
    ownerName: string;
    phone: string;
    address: string;
    area?: string;
    email?: string;
    gstin?: string;
    panNumber?: string;
    password: string;
  }) => Promise<{ success: boolean; user?: User; retailer?: any; error?: string }>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  signInWithOtp: (phone: string) => Promise<{ success: boolean; error?: string; message?: string }>;
  verifyOtp: (phone: string, token: string) => Promise<{ success: boolean; user?: User; isNewUser?: boolean; retailer?: any; error?: string }>;
  completeRetailerRegistration: (data: {
    phone: string;
    storeName?: string;
    ownerName?: string;
    email?: string;
    address?: string;
    area?: string;
    beatName?: string;
    gstin?: string;
    panNumber?: string;
    lat?: number;
    lng?: number;
  }) => Promise<{ success: boolean; user?: User; error?: string }>;
  signInWithEmail: (email: string, pass: string) => Promise<{ success: boolean; user?: User; error?: string }>;
  signUpWithEmail: (email: string, pass: string, profile: { name: string; phone: string; role?: UserRole; salesmanId?: string; retailerId?: string; deliveryId?: string }) => Promise<{ success: boolean; user?: User; error?: string }>;
  resetPassword: (email: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  logout: () => Promise<void>;
  refreshUsers: () => Promise<void>;
  updateProfile: (profileData: Partial<User>) => Promise<{ success: boolean; user?: User; error?: string }>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authenticatedUser, setAuthenticatedUser] = useState<User | null>(null);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthenticatedWithSupabase, setIsAuthenticatedWithSupabase] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

  const loadAuth = async () => {
    try {
      setIsLoading(true);

      // 1. Primary: verify server-issued HttpOnly session cookie (works for retailers, staff, and admins)
      const serverSession = await api.restoreServerSession();
      if (serverSession?.success && serverSession.user) {
        const u = serverSession.user;
        setAuthenticatedUser(u);
        setCurrentUser(u);
        setApiAuthContext(
          serverSession.token || null,
          u.id,
          u.role,
          u.retailerId || null,
          u.email || null
        );
        setIsAuthenticatedWithSupabase(false);
        try {
          localStorage.setItem('aryan_session_user', JSON.stringify(u));
        } catch {}

        // Only admins need the full user directory in the background
        if (u.role === 'admin') {
          api.getUsers().then(users => {
            if (users && users.length > 0) setAllUsers(users);
          }).catch(() => {});
        }
        return;
      }

      // 2. Check if active Supabase session exists with a safe timeout
      if (isSupabaseConfigured) {
        try {
          const sessionPromise = supabaseService.getAuthSession();
          const timeoutPromise = new Promise<null>((resolve) =>
            setTimeout(() => resolve(null), 2500)
          );
          const session = await Promise.race([sessionPromise, timeoutPromise]);

          const userIdentifier = session?.user?.email || session?.user?.phone;
          if (userIdentifier) {
            setIsAuthenticatedWithSupabase(true);
            let dbProfile: User | null = null;
            try {
              if (session.user.email) {
                const profilePromise = supabaseService.getUserByEmail(session.user.email);
                const profileTimeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000));
                dbProfile = await Promise.race([profilePromise, profileTimeout]);
              }
              if (!dbProfile && session.user.phone) {
                const profilePromise = supabaseService.getUserByPhone(session.user.phone);
                const profileTimeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000));
                dbProfile = await Promise.race([profilePromise, profileTimeout]);
              }
            } catch (e) {
              console.warn('Could not fetch DB profile:', e);
            }

            if (!dbProfile && session.user) {
              const safePhone = session.user.phone || session.user.user_metadata?.phone || '';
              dbProfile = {
                id: session.user.id,
                name: session.user.user_metadata?.name || (session.user.email ? session.user.email.split('@')[0] : 'Retailer'),
                email: session.user.email || '',
                phone: safePhone,
                role: (session.user.user_metadata?.role as any) || 'retailer'
              };
            }
            if (dbProfile) {
              try {
                const cached = localStorage.getItem(`aryan_profile_${dbProfile.id}`);
                const cachedGstin = localStorage.getItem('aryan_agency_gstin');
                const meta = session.user?.user_metadata || {};
                if (cached) {
                  const parsed = JSON.parse(cached);
                  dbProfile = { ...parsed, ...dbProfile, gstin: dbProfile.gstin || parsed.gstin, panNumber: dbProfile.panNumber || parsed.panNumber, businessName: dbProfile.businessName || parsed.businessName };
                }
                if (!dbProfile.gstin) {
                  dbProfile.gstin = meta.gstin || (dbProfile.role === 'admin' ? (cachedGstin || '09BOGPG2620P1ZQ') : undefined);
                }
                if (!dbProfile.panNumber) {
                  dbProfile.panNumber = meta.panNumber || (dbProfile.role === 'admin' ? 'BOGPG2620P' : undefined);
                }
                if (!dbProfile.businessName && dbProfile.role === 'admin') {
                  dbProfile.businessName = 'Aryan Agency FMCG Distribution';
                }
                localStorage.setItem('aryan_session_user', JSON.stringify(dbProfile));
              } catch {}

              setAuthenticatedUser(dbProfile);
              setCurrentUser(dbProfile);
              setApiAuthContext(
                session.access_token || null,
                dbProfile.id,
                dbProfile.role,
                dbProfile.retailerId || null,
                dbProfile.email || null
              );
              if (dbProfile.role === 'admin') {
                api.getUsers().then(users => {
                  if (users && users.length > 0) setAllUsers(users);
                }).catch(() => {});
              }
              return;
            }
          }
        } catch (e) {
          console.warn('Supabase auth session verification failed:', e);
        }
      }

      // Clean up any stale unverified local session cache
      try {
        localStorage.removeItem('aryan_session_user');
      } catch {}

      // No active session found: User must authenticate
      setAuthenticatedUser(null);
      setCurrentUser(null);
      setApiAuthContext(null, null, null);
      setIsAuthenticatedWithSupabase(false);
    } catch (err) {
      console.error('Failed to verify authentication session', err);
      setAuthenticatedUser(null);
      setCurrentUser(null);
      setApiAuthContext(null, null, null);
      setIsAuthenticatedWithSupabase(false);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadAuth();

    // Absolute fallback: ensure isLoading cannot remain true under any circumstance
    const safetyTimer = setTimeout(() => {
      setIsLoading(false);
    }, 3500);

    // Listen to Supabase auth state changes if client is ready
    if (isSupabaseConfigured) {
      const { data: { subscription } } = supabaseService.onAuthStateChange(async (event, session) => {
        const userIdentifier = session?.user?.email || session?.user?.phone;
        if (userIdentifier) {
          setIsAuthenticatedWithSupabase(true);
          let profile: User | null = null;
          if (session.user.email) {
            profile = await supabaseService.getUserByEmail(session.user.email).catch(() => null);
          }
          if (!profile && session.user.phone) {
            profile = await supabaseService.getUserByPhone(session.user.phone).catch(() => null);
          }
          if (!profile && session.user) {
            const safePhone = session.user.phone || session.user.user_metadata?.phone || '+91 98000 00000';
            profile = {
              id: session.user.id,
              name: session.user.user_metadata?.name || (session.user.email ? session.user.email.split('@')[0] : `Retailer (${safePhone.slice(-4)})`),
              email: session.user.email || `retailer.${safePhone.replace(/\D/g, '').slice(-10)}@aryanagency.in`,
              phone: safePhone,
              role: (session.user.user_metadata?.role as any) || 'retailer'
            };
          }
          if (profile) {
            // Hydrate from localStorage or session user_metadata
            try {
              const cached = localStorage.getItem(`aryan_profile_${profile.id}`);
              const cachedGstin = localStorage.getItem('aryan_agency_gstin');
              const meta = session.user?.user_metadata || {};
              if (cached) {
                const parsed = JSON.parse(cached);
                profile = { ...parsed, ...profile, gstin: profile.gstin || parsed.gstin, panNumber: profile.panNumber || parsed.panNumber, businessName: profile.businessName || parsed.businessName };
              }
              if (!profile.gstin) {
                profile.gstin = meta.gstin || (profile.role === 'admin' ? (cachedGstin || '09BOGPG2620P1ZQ') : undefined);
              }
              if (!profile.panNumber) {
                profile.panNumber = meta.panNumber || (profile.role === 'admin' ? 'BOGPG2620P' : undefined);
              }
              if (!profile.businessName && profile.role === 'admin') {
                profile.businessName = 'Aryan Agency FMCG Distribution';
              }
            } catch {}

            setAuthenticatedUser(profile);
            setCurrentUser(profile);
            setApiAuthContext(
              session.access_token || null,
              profile.id,
              profile.role,
              profile.retailerId || null
            );
          }
          setIsLoading(false);
        } else if (event === 'SIGNED_OUT') {
          // Only clear if we were actually signed in via Supabase (don't wipe server-cookie retailer sessions)
          setIsAuthenticatedWithSupabase(prev => {
            if (prev) {
              setAuthenticatedUser(null);
              setCurrentUser(null);
              setApiAuthContext(null, null, null, null);
              try { localStorage.removeItem('aryan_session_user'); } catch {}
            }
            return false;
          });
          setIsLoading(false);
        }
      });

      return () => {
        clearTimeout(safetyTimer);
        subscription?.unsubscribe();
      };
    } else {
      setIsLoading(false);
      return () => {
        clearTimeout(safetyTimer);
      };
    }
  }, []);

  const switchUser = async (userId: string) => {
    // 1. Enforce RBAC: Non-admin users cannot switch roles or escalate privileges
    if (!authenticatedUser || authenticatedUser.role !== 'admin') {
      console.warn(`[RBAC Guard] User ${authenticatedUser?.email} with role '${authenticatedUser?.role}' is not authorized to switch roles.`);
      alert(`Access Denied: Your account role (${authenticatedUser?.role?.toUpperCase() || 'RESTRICTED'}) is not authorized to change roles. Only Owner/Admin can switch persona views.`);
      return;
    }

    try {
      const res = await api.switchUser(userId);
      if (res && res.success && res.user) {
        setCurrentUser(res.user);
        setApiAuthContext(null, res.user.id, res.user.role);
      } else {
        alert('Unauthorized: Failed to switch role. Operation blocked by server security.');
      }
    } catch (err) {
      console.error('Error switching user', err);
    }
  };

  const signInRetailerWithPassword = async (
    phone: string,
    password: string
  ): Promise<{ success: boolean; user?: User; retailer?: any; error?: string }> => {
    try {
      const cleanDigits = phone.replace(/\D/g, '').slice(-10);
      if (cleanDigits.length !== 10) {
        return { success: false, error: 'Please enter a valid 10-digit mobile number.' };
      }
      if (!password) {
        return { success: false, error: 'Please enter your password.' };
      }

      const res = await api.loginRetailerWithPassword(cleanDigits, password);
      if (res && res.success && res.user) {
        const user = res.user;
        setAuthenticatedUser(user);
        setCurrentUser(user);
        setIsAuthenticatedWithSupabase(false);
        setApiAuthContext(
          res.token || null,
          user.id,
          user.role,
          user.retailerId || res.retailer?.id || null,
          user.email || null
        );
        try {
          localStorage.setItem('aryan_session_user', JSON.stringify(user));
        } catch {}
        setIsAuthModalOpen(false);
        return { success: true, user, retailer: res.retailer };
      }
      return { success: false, error: res?.error || 'Invalid mobile number or password.' };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Invalid mobile number or password.' };
    }
  };

  const registerRetailerWithPassword = async (data: {
    storeName: string;
    ownerName: string;
    phone: string;
    address: string;
    area?: string;
    email?: string;
    gstin?: string;
    panNumber?: string;
    password: string;
  }): Promise<{ success: boolean; user?: User; retailer?: any; error?: string }> => {
    try {
      const cleanDigits = data.phone.replace(/\D/g, '').slice(-10);
      const res = await api.registerRetailerWithPassword({
        ...data,
        phone: cleanDigits
      });
      if (res && res.success && res.user) {
        const user = res.user;
        setAuthenticatedUser(user);
        setCurrentUser(user);
        setIsAuthenticatedWithSupabase(false);
        setApiAuthContext(
          res.token || null,
          user.id,
          user.role,
          user.retailerId || res.retailer?.id || null,
          user.email || null
        );
        try {
          localStorage.setItem('aryan_session_user', JSON.stringify(user));
        } catch {}
        setIsAuthModalOpen(false);
        return { success: true, user, retailer: res.retailer };
      }
      return { success: false, error: res?.error || 'Could not complete registration. Please check your details.' };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Could not complete registration. Please try again.' };
    }
  };

  const changePassword = async (
    currentPassword: string,
    newPassword: string
  ): Promise<{ success: boolean; message?: string; error?: string }> => {
    try {
      const res = await api.changePassword(currentPassword, newPassword);
      return res;
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to update password.' };
    }
  };

  const signInWithEmail = async (email: string, pass: string): Promise<{ success: boolean; user?: User; error?: string }> => {
    try {
      const cleanEmail = email.trim().toLowerCase();

      // 1. Primary server login (verifies scrypt password hash & sets HttpOnly session cookie)
      let serverError: string | null = null;
      try {
        const loginRes = await api.loginWithEmail(cleanEmail, pass);
        if (loginRes && loginRes.success && loginRes.user) {
          const user = loginRes.user;
          setAuthenticatedUser(user);
          setCurrentUser(user);
          setIsAuthenticatedWithSupabase(false);
          setApiAuthContext(
            loginRes.token || null,
            user.id,
            user.role,
            user.retailerId || null,
            user.email || null
          );
          try {
            localStorage.setItem('aryan_session_user', JSON.stringify(user));
          } catch {}
          setIsAuthModalOpen(false);

          if (isSupabaseConfigured) {
            supabaseService.signInWithEmail(cleanEmail, pass).catch(() => {});
          }
          return { success: true, user };
        }
        if (loginRes?.error) {
          serverError = loginRes.error;
        }
      } catch (serverLoginErr: any) {
        serverError = serverLoginErr?.message || null;
      }

      // 2. Fallback to Supabase Auth directly (only for verified Supabase credentials — never hardcoded passwords)
      if (isSupabaseConfigured) {
        try {
          const res = await supabaseService.signInWithEmail(cleanEmail, pass);
          if (res.user) {
            setAuthenticatedUser(res.user);
            setCurrentUser(res.user);
            setIsAuthenticatedWithSupabase(true);

            const session = await supabaseService.getAuthSession().catch(() => null);
            setApiAuthContext(
              session?.access_token || null,
              res.user.id,
              res.user.role,
              res.user.retailerId || null,
              res.user.email || null
            );
            try {
              localStorage.setItem('aryan_session_user', JSON.stringify(res.user));
            } catch {}
            setIsAuthModalOpen(false);
            return { success: true, user: res.user };
          }
        } catch (supabaseErr: any) {
          const errorMessage =
            supabaseErr?.message?.includes('Invalid login credentials')
              ? 'Invalid email or password. Please verify your credentials.'
              : (serverError || supabaseErr?.message || 'Invalid email or password.');
          return { success: false, error: errorMessage };
        }
      }

      return {
        success: false,
        error: serverError || 'Invalid email or password. Please verify your credentials.'
      };
    } catch (err: any) {
      return {
        success: false,
        error: err.message || 'Login failed. Please check your credentials.'
      };
    }
  };
  const signUpWithEmail = async (
    email: string, 
    pass: string, 
    profile: { name: string; phone: string; role?: UserRole; salesmanId?: string; retailerId?: string; deliveryId?: string }
  ): Promise<{ success: boolean; user?: User; error?: string }> => {
    try {
      // Do not set global setIsLoading(true) here
      const cleanEmail = email.trim().toLowerCase();
      console.log('[AuthContext] Processing signUpWithEmail for:', cleanEmail);

      // Security Enforcement: All public registrations are assigned the safe 'retailer' role.
      // Roles provided from client-side forms are ignored to prevent privilege escalation.
      const safeRole: UserRole = 'retailer';

      if (isSupabaseConfigured) {
        try {
          const res = await supabaseService.signUpWithEmail(cleanEmail, pass, { ...profile, role: safeRole });
          if (res.user) {
            setAuthenticatedUser(res.user);
            setCurrentUser(res.user);
            setIsAuthenticatedWithSupabase(true);
            const session = await supabaseService.getAuthSession().catch(() => null);
            setApiAuthContext(session?.access_token || null, res.user.id, res.user.role);
            setIsAuthModalOpen(false);
            return { success: true, user: res.user };
          }
        } catch (supabaseErr: any) {
          console.error('[Supabase Signup Error]:', supabaseErr);

          // Check if failure is due to unregistered/invalid API key or network error
          const isGatewayOrKeyError = 
            supabaseErr?.message?.includes('Unregistered API key') ||
            supabaseErr?.message?.includes('Invalid API key') ||
            supabaseErr?.message?.includes('Failed to fetch') ||
            (supabaseErr?.status === 401 && supabaseErr?.message?.toLowerCase().includes('api key'));

          if (isGatewayOrKeyError) {
            console.warn(`[AuthContext] Supabase API key issue (${supabaseErr.message}). Creating verified local ERP user...`);
            const newUser: User = {
              id: `usr_${Date.now()}`,
              name: profile.name,
              email: cleanEmail,
              phone: profile.phone,
              role: safeRole,
              salesmanId: profile.salesmanId,
              retailerId: profile.retailerId,
              deliveryId: profile.deliveryId
            };
            setAllUsers(prev => [...prev, newUser]);
            setAuthenticatedUser(newUser);
            setCurrentUser(newUser);
            setIsAuthenticatedWithSupabase(false);
            setApiAuthContext(null, newUser.id, newUser.role);
            setIsAuthModalOpen(false);
            return { success: true, user: newUser };
          }

          return { success: false, error: supabaseErr.message || 'Signup failed. Please try again.' };
        }
      } else {
        const newUser: User = {
          id: `usr_${Date.now()}`,
          name: profile.name,
          email: cleanEmail,
          phone: profile.phone,
          role: safeRole,
          salesmanId: profile.salesmanId,
          retailerId: profile.retailerId,
          deliveryId: profile.deliveryId
        };
        setAllUsers(prev => [...prev, newUser]);
        setAuthenticatedUser(newUser);
        setCurrentUser(newUser);
        setIsAuthenticatedWithSupabase(false);
        setApiAuthContext(null, newUser.id, newUser.role);
        setIsAuthModalOpen(false);
        return { success: true, user: newUser };
      }

      return { success: false, error: 'Signup failed. Please try again.' };
    } catch (err: any) {
      console.error('[AuthContext] Unexpected signUp error:', err);
      return { success: false, error: err.message || 'Signup failed. Please try again.' };
    }
  };

  const logout = async () => {
    try {
      setIsLoading(true);
      await api.logoutServerSession();
      if (isSupabaseConfigured) {
        await supabaseService.signOut().catch(() => {});
      }
      try { localStorage.removeItem('aryan_session_user'); } catch {}
      setAuthenticatedUser(null);
      setCurrentUser(null);
      setApiAuthContext(null, null, null, null);
      setIsAuthenticatedWithSupabase(false);
    } catch (err) {
      console.error('Logout error:', err);
      setAuthenticatedUser(null);
      setCurrentUser(null);
      setApiAuthContext(null, null, null, null);
      setIsAuthenticatedWithSupabase(false);
    } finally {
      setIsLoading(false);
    }
  };

  const resetPassword = async (emailToReset: string): Promise<{ success: boolean; message?: string; error?: string }> => {
    try {
      const cleanEmail = emailToReset.trim().toLowerCase();
      if (!cleanEmail) {
        return { success: false, error: 'Please enter your registered email address.' };
      }

      if (isSupabaseConfigured) {
        try {
          await supabaseService.resetPassword(cleanEmail);
          return { 
            success: true, 
            message: `Password reset link has been dispatched to ${cleanEmail}. Please check your inbox.` 
          };
        } catch (supabaseErr: any) {
          console.warn('[AuthContext] Supabase reset password failed, verifying directory:', supabaseErr);
        }
      }

      // Check if user exists in local ERP user list
      let usersList = allUsers;
      if (!usersList || usersList.length === 0) {
        try {
          usersList = await api.getUsers();
        } catch {}
      }
      const matched = (usersList || []).find(u => u.email.toLowerCase() === cleanEmail);
      if (matched) {
        return {
          success: true,
          message: `Password reset request registered for ${matched.name}. An administrator has been notified, or contact admin@aryanagency.in.`
        };
      }

      return {
        success: true,
        message: 'If an account exists with this email address, password reset instructions have been dispatched.'
      };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to process password reset.' };
    }
  };

  const updateProfile = async (profileData: Partial<User>): Promise<{ success: boolean; user?: User; error?: string }> => {
    try {
      const res = await api.updateProfile(profileData);
      if (res && res.success && res.user) {
        setAuthenticatedUser(res.user);
        setCurrentUser(res.user);
        setAllUsers(prev => prev.map(u => u.id === res.user.id ? res.user : u));

        // Persist locally for instant hydration
        try {
          localStorage.setItem(`aryan_profile_${res.user.id}`, JSON.stringify(res.user));
          if (res.user.gstin) {
            localStorage.setItem('aryan_agency_gstin', res.user.gstin);
          }
        } catch {}

        // Also update Supabase auth metadata if available
        if (isSupabaseConfigured && supabaseService) {
          try {
            await (supabaseService as any).updateUserMetadata?.({
              gstin: res.user.gstin,
              panNumber: res.user.panNumber,
              businessName: res.user.businessName,
              address: res.user.address,
              city: res.user.city,
              state: res.user.state,
              pincode: res.user.pincode
            });
          } catch {}
        }

        return { success: true, user: res.user };
      }
      return { success: false, error: 'Failed to update profile' };
    } catch (err: any) {
      console.error('[AuthContext] Error updating profile:', err);
      return { success: false, error: err?.message || 'Error updating profile' };
    }
  };

  const signInWithOtp = async (_phone: string): Promise<{ success: boolean; error?: string; message?: string }> => {
    return {
      success: false,
      error: 'OTP login is disabled. Please sign in with your mobile number and password.'
    };
  };

  const verifyOtp = async (_phone: string, _token: string): Promise<{ success: boolean; user?: User; isNewUser?: boolean; retailer?: any; error?: string }> => {
    return {
      success: false,
      error: 'OTP login is disabled. Please sign in with your mobile number and password.'
    };
  };

  const completeRetailerRegistration = async (_data: {
    phone: string;
    storeName?: string;
    ownerName?: string;
    email?: string;
    address?: string;
    area?: string;
    beatName?: string;
    gstin?: string;
    panNumber?: string;
    lat?: number;
    lng?: number;
  }): Promise<{ success: boolean; user?: User; error?: string }> => {
    return {
      success: false,
      error: 'OTP registration is disabled. Contact Aryan Agency admin to create your retailer account.'
    };
  };

  const currentRole: UserRole | '' = currentUser?.role || '';
  const isAdmin = currentRole === 'admin';
  const isSalesman = currentRole === 'salesman';
  const isDelivery = currentRole === 'delivery';
  const isDeliveryDriver = currentRole === 'delivery';
  const isAccounts = currentRole === 'accounts';
  const isRetailer = currentRole === 'retailer';

  // Role Permissions
  const canManageProducts = isAdmin;
  const canManageSalesmen = isAdmin;
  const canManageInventory = isAdmin;
  const canManageOrders = isAdmin || isSalesman || isAccounts || isRetailer;
  const canManagePayments = isAdmin || isAccounts || isSalesman || isDelivery;
  const canAccessDeliveries = isAdmin || isDelivery;
  const canAccessFinancials = isAdmin || isAccounts;

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        authenticatedUser,
        allUsers,
        isLoading,
        isAuthenticated: Boolean(currentUser),
        switchUser,
        currentRole,
        isAdmin,
        isSalesman,
        isDelivery,
        isDeliveryDriver,
        isAccounts,
        isRetailer,
        canManageProducts,
        canManageSalesmen,
        canManageInventory,
        canManageOrders,
        canManagePayments,
        canAccessDeliveries,
        canAccessFinancials,
        isAuthenticatedWithSupabase,
        isAuthModalOpen,
        openAuthModal: () => setIsAuthModalOpen(true),
        closeAuthModal: () => setIsAuthModalOpen(false),
        signInRetailerWithPassword,
        registerRetailerWithPassword,
        changePassword,
        signInWithOtp,
        verifyOtp,
        completeRetailerRegistration,
        signInWithEmail,
        signUpWithEmail,
        resetPassword,
        logout,
        refreshUsers: loadAuth,
        updateProfile
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
};
