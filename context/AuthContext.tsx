import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef, ReactNode } from 'react';
import { initializeApp, getApps, deleteApp, FirebaseApp } from 'firebase/app';
import {
    getFirestore,
    initializeFirestore,
    persistentLocalCache,
    persistentMultipleTabManager,
    terminate,
    clearIndexedDbPersistence,
    doc,
    getDocFromServer,
    Firestore,
} from 'firebase/firestore';
import {
    getAuth,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signOut,
    onAuthStateChanged,
    signInAnonymously,
    GoogleAuthProvider,
    signInWithPopup,
    sendPasswordResetEmail,
    updateProfile,
    User,
    Auth,
} from 'firebase/auth';
import { FirebaseConfig } from '../types';
import { DEFAULT_FIREBASE_CONFIG, IS_DEFAULT_FIREBASE_ENABLED } from '../firebaseConfig';
import { useUIActions } from './UIContext';
import { getErrorCode, getErrorMessage } from '../utils/formHelpers';
import { normalizeEmailCanonical } from '../utils/schemas';
import { backendCache, leaderboardApi } from '../services/backendApi';
import { StorageManager } from '../utils/StorageManager';
import {
    beginSessionTeardown,
    broadcastSessionLogout,
    endSessionTeardown,
    markUserOnboarded,
    purgeAccountLocalData,
    subscribeCrossTabLogout,
} from '../utils/sessionIsolation';

// --- TYPES ---
interface AuthContextType {
    user: User | null;
    userId: string;
    userName: string;
    setUserName: (name: string) => void;
    syncAuthDisplayName: (name: string) => Promise<void>;
    authError: string | null;
    clearAuthError: () => void;
    login: (identifier: string, password: string) => Promise<boolean>;
    register: (identifier: string, password: string, name: string) => Promise<boolean>;
    loginWithGoogle: () => Promise<boolean>;
    resetPassword: (identifier: string) => Promise<boolean>;
    loginAsGuest: () => Promise<boolean>;
    loginOffline: () => void;
    logout: () => Promise<void>;
    firebaseConfig: FirebaseConfig | null;
    updateFirebaseConfig: (config: FirebaseConfig) => void;
    removeFirebaseConfig: () => void;
    cloudStatus: 'disconnected' | 'connected' | 'error';
    cloudError: string | null;
    reportCloudStatus: (status: 'disconnected' | 'connected' | 'error', errorMessage?: string | null) => void;
    db: Firestore | null;
    auth: Auth | null;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const normalizeAuthEmail = (identifier: string): string => {
    return normalizeEmailCanonical(identifier);
};

const formatFirebaseAuthError = (
    error: unknown,
    action: 'login' | 'register' | 'google' | 'reset',
    identifier?: string
): string => {
    const code = getErrorCode(error);
    const message = getErrorMessage(error);
    const host = typeof window !== 'undefined' ? window.location.hostname : '';

    if (code === 'auth/configuration-not-found') {
        return 'سرویس Authentication هنوز در کنسول فایربیس فعال نشده است. در Firebase Console وارد بخش Authentication شوید و Get started را بزنید.';
    }
    if (code === 'auth/operation-not-allowed') {
        if (action === 'google') {
            return 'ورود با گوگل در کنسول فایربیس غیرفعال است. در Firebase Console > Authentication > Sign-in method گزینه Google را فعال کنید.';
        }
        return 'ثبت‌نام با ایمیل و رمز عبور در کنسول فایربیس غیرفعال است. در Firebase Console > Authentication > Sign-in method گزینه Email/Password را فعال کنید.';
    }
    if (code === 'auth/unauthorized-domain') {
        return `دامنه فعلی (${host}) در فایربیس مجاز نیست. آن را در Firebase Console > Authentication > Settings > Authorized domains اضافه کنید.`;
    }
    if (code === 'auth/network-request-failed') {
        return 'خطای شبکه در ارتباط با فایربیس. اتصال اینترنت (یا فیلترشکن) را بررسی کنید یا از ورود آفلاین استفاده نمایید.';
    }
    if (code === 'auth/invalid-api-key' || code.includes('api-key-not-valid')) {
        return 'کلید تنظیمات فایربیس (API Key) نامعتبر است. مقادیر تنظیمات فایربیس را بررسی کنید.';
    }
    if (code === 'auth/email-already-in-use') {
        // Security invariant (Anti-Enumeration): never confirm whether a specific email/account exists
        return 'امکان تکمیل ثبت‌نام با این مشخصات وجود ندارد. اگر قبلاً ثبت‌نام کرده‌اید، از بخش ورود اقدام کنید.';
    }
    if (code === 'auth/weak-password') {
        return 'رمز عبور ضعیف است و باید حداقل ۶ کاراکتر باشد.';
    }
    if (code === 'auth/invalid-email') {
        return 'فرمت ایمیل یا نام کاربری معتبر نیست.';
    }
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        // Security invariant (Anti-Enumeration): never confirm or deny whether an email exists
        return action === 'reset'
            ? 'اگر حسابی با این ایمیل ثبت شده باشد، لینک بازیابی ارسال خواهد شد.'
            : 'ایمیل/نام کاربری یا رمز عبور اشتباه است.';
    }
    if (code === 'auth/user-disabled') {
        return 'این حساب کاربری غیرفعال شده است.';
    }
    if (code === 'auth/too-many-requests') {
        return 'تعداد درخواست‌ها بیش از حد مجاز بود. لطفاً چند دقیقه دیگر دوباره تلاش کنید.';
    }
    if (code === 'auth/popup-blocked') {
        return 'پنجره ورود گوگل توسط مرورگر مسدود شد. اجازه Popup را فعال کنید یا برنامه را در تب جداگانه باز کنید.';
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return 'پنجره ورود گوگل بسته شد.';
    }
    if (code === 'auth/account-exists-with-different-credential') {
        return 'این ایمیل قبلاً با روش ورود دیگری ثبت شده است.';
    }

    const baseLabel =
        action === 'register'
            ? 'خطا در ثبت‌نام'
            : action === 'login'
              ? 'خطا در ورود به حساب'
              : action === 'google'
                ? 'ورود با گوگل ناموفق بود'
                : 'خطا در ارسال ایمیل بازیابی';

    return code ? `${baseLabel} (${code})` : message ? `${baseLabel}: ${message}` : baseLabel;
};

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { showToast, askConfirm } = useUIActions();
    const KEY_PREFIX = 'parsa_plan_v4_';
    const KEY_FB_CONFIG = KEY_PREFIX + 'firebase_config';

    const [user, setUser] = useState<User | null>(null);
    const [userId, setUserId] = useState<string>('parsaplan_local_user');
    const activeUidRef = useRef<string>('parsaplan_local_user');
    activeUidRef.current = userId;
    const [userName, setUserNameState] = useState('');
    const userNameRef = useRef(userName);
    userNameRef.current = userName;
    const [authError, setAuthError] = useState<string | null>(null);
    const [firebaseConfig, setFirebaseConfig] = useState<FirebaseConfig | null>(null);
    const [db, setDb] = useState<Firestore | null>(null);
    const [auth, setAuth] = useState<Auth | null>(null);
    const dbRef = useRef<Firestore | null>(null);
    dbRef.current = db;
    const authRef = useRef<Auth | null>(null);
    authRef.current = auth;
    const firebaseConfigRef = useRef<FirebaseConfig | null>(null);
    firebaseConfigRef.current = firebaseConfig;
    const [cloudStatus, setCloudStatus] = useState<'disconnected' | 'connected' | 'error'>('disconnected');
    const [cloudError, setCloudError] = useState<string | null>(null);

    const clearAuthError = useCallback(() => setAuthError(null), []);

    const reportCloudStatus = useCallback(
        (status: 'disconnected' | 'connected' | 'error', errorMessage?: string | null) => {
            setCloudStatus(status);
            setCloudError(status === 'error' ? errorMessage || null : null);
        },
        []
    );

    const syncAuthDisplayName = useCallback(async (name: string) => {
        const trimmed = name.trim().slice(0, 80);
        setUserNameState(trimmed);
        const currentUser = authRef.current?.currentUser;
        if (
            trimmed &&
            currentUser &&
            !currentUser.isAnonymous &&
            currentUser.displayName !== trimmed &&
            typeof updateProfile === 'function'
        ) {
            try {
                await updateProfile(currentUser, { displayName: trimmed });
            } catch (err) {
                console.warn('[Auth] Best-effort displayName sync skipped:', getErrorCode(err));
            }
        }
    }, []);

    const setUserName = useCallback(
        (name: string) => {
            void syncAuthDisplayName(name);
            showToast('نام ذخیره شد', 'success');
        },
        [showToast, syncAuthDisplayName]
    );

    // --- FIREBASE INITIALIZATION ---
    useEffect(() => {
        let unsubscribeAuth: (() => void) | undefined;

        const initFirebase = async () => {
            if (IS_DEFAULT_FIREBASE_ENABLED) {
                try {
                    // Always prefer the official app Firebase project so stale local configs never lock users out
                    try {
                        localStorage.removeItem(KEY_FB_CONFIG);
                    } catch {}
                    setFirebaseConfig(DEFAULT_FIREBASE_CONFIG);
                    unsubscribeAuth = await initializeFirebaseApp(DEFAULT_FIREBASE_CONFIG);
                } catch (e) {
                    console.error('Error loading default firebase config', e);
                }
                return;
            }

            if (import.meta.env.PROD) {
                try {
                    localStorage.removeItem(KEY_FB_CONFIG);
                } catch {}
                return;
            }

            const storedConfig = localStorage.getItem(KEY_FB_CONFIG);
            if (storedConfig) {
                try {
                    const config = JSON.parse(storedConfig);
                    setFirebaseConfig(config);
                    unsubscribeAuth = await initializeFirebaseApp(config);
                } catch (e) {
                    console.error('Error loading firebase config', e);
                }
            }
        };
        initFirebase();

        return () => {
            unsubscribeAuth?.();
        };
    }, []);

    const initializeFirebaseApp = async (config: FirebaseConfig): Promise<(() => void) | undefined> => {
        try {
            const apps = getApps();
            let app: FirebaseApp;
            if (apps.length > 0) {
                app = apps[0];
            } else {
                app = initializeApp(config);
            }

            const databaseId = config.firestoreDatabaseId?.trim() || undefined;
            let firestore: Firestore;
            try {
                firestore = initializeFirestore(
                    app,
                    {
                        localCache: persistentLocalCache({
                            tabManager: persistentMultipleTabManager(),
                        }),
                    },
                    databaseId
                );
            } catch {
                firestore = databaseId ? getFirestore(app, databaseId) : getFirestore(app);
            }
            const firebaseAuth = getAuth(app);

            void getDocFromServer(doc(firestore, 'test', 'connection')).catch((connErr) => {
                if (connErr instanceof Error && connErr.message.includes('the client is offline')) {
                    console.error('Please check your Firebase configuration.');
                }
            });

            setDb(firestore);
            setAuth(firebaseAuth);
            setCloudStatus('connected');

            const unsub = onAuthStateChanged(firebaseAuth, (currentUser) => {
                const prevUid = activeUidRef.current;
                const nextUid = currentUser ? currentUser.uid : 'parsaplan_local_user';

                // Security invariant (Cross-Account Isolation):
                // If transitioning away from an authenticated account to another account or local mode,
                // synchronously tear down in-memory contexts before switching userId so zero state leaks.
                if (prevUid && prevUid !== 'parsaplan_local_user' && prevUid !== nextUid) {
                    beginSessionTeardown(prevUid);
                    setUserNameState('');
                    endSessionTeardown();
                }

                setUser(currentUser);
                if (currentUser) {
                    backendCache.setScope(currentUser.uid);
                    activeUidRef.current = currentUser.uid;
                    setUserId(currentUser.uid);
                    setCloudStatus('connected');
                    setCloudError(null);
                    if (currentUser.displayName && !userNameRef.current) {
                        setUserNameState(currentUser.displayName);
                    }
                    markUserOnboarded(currentUser.uid);
                } else {
                    backendCache.setScope('parsaplan_local_user');
                    leaderboardApi.clearSessionState();
                    activeUidRef.current = 'parsaplan_local_user';
                    setUserId('parsaplan_local_user');
                    setUserNameState('');
                    setCloudError(null);
                }
            });
            return unsub;
        } catch (error) {
            console.error('Firebase init failed:', error);
            setCloudStatus('error');
            showToast('خطا در اتصال به فایربیس. تنظیمات را چک کنید.', 'error');
            return undefined;
        }
    };

    const updateFirebaseConfig = useCallback((config: FirebaseConfig) => {
        if (IS_DEFAULT_FIREBASE_ENABLED || import.meta.env.PROD) {
            showToast('تغییر تنظیمات فایربیس در محیط رسمی غیرفعال است.', 'warning');
            return;
        }
        localStorage.setItem(KEY_FB_CONFIG, JSON.stringify(config));
        setFirebaseConfig(config);
        window.location.reload();
    }, [KEY_FB_CONFIG, showToast]);

    const removeFirebaseConfig = useCallback(() => {
        if (IS_DEFAULT_FIREBASE_ENABLED || import.meta.env.PROD) {
            localStorage.removeItem(KEY_FB_CONFIG);
            showToast('تنظیمات فایربیس پیش‌فرض سیستم فعال است.', 'info');
            return;
        }
        localStorage.removeItem(KEY_FB_CONFIG);
        setFirebaseConfig(null);
        setDb(null);
        setCloudStatus('disconnected');
        showToast('تنظیمات فایربیس حذف شد.', 'warning');
        window.location.reload();
    }, [KEY_FB_CONFIG, showToast]);

    const login = useCallback(async (identifier: string, password: string): Promise<boolean> => {
        setAuthError(null);
        if (!auth) {
            const msg = 'اتصال فایربیس برقرار نیست — می‌توانید از ادامه آفلاین استفاده کنید';
            setAuthError(msg);
            showToast(msg, 'error');
            return false;
        }
        try {
            const email = normalizeAuthEmail(identifier);
            const cred = await signInWithEmailAndPassword(auth, email, password);
            markUserOnboarded(cred?.user?.uid);
            showToast('خوش آمدید 🎉', 'success');
            return true;
        } catch (e: unknown) {
            console.error('Login error:', getErrorCode(e), getErrorMessage(e), e);
            const msg = formatFirebaseAuthError(e, 'login', identifier);
            setAuthError(msg);
            showToast(msg, 'error');
            return false;
        }
    }, [auth, showToast]);

    const register = useCallback(async (identifier: string, password: string, name: string): Promise<boolean> => {
        setAuthError(null);
        if (!auth) {
            const msg = 'اتصال فایربیس برقرار نیست — تنظیمات فایربیس را بررسی کنید یا از ادامه آفلاین استفاده کنید';
            setAuthError(msg);
            showToast(msg, 'error');
            return false;
        }
        try {
            const email = normalizeAuthEmail(identifier);
            const cred = await createUserWithEmailAndPassword(auth, email, password);
            if (name.trim() && cred?.user && typeof updateProfile === 'function') {
                try {
                    await updateProfile(cred.user, { displayName: name.trim() });
                } catch (profileErr) {
                    console.warn('[Auth] Failed to sync displayName to Firebase Auth profile:', getErrorCode(profileErr));
                    showToast('ثبت‌نام انجام شد اما ذخیره نام در پروفایل احراز هویت با تاخیر انجام می‌شود.', 'warning');
                }
            }
            if (name.trim()) setUserNameState(name.trim());
            markUserOnboarded(cred?.user?.uid);
            showToast(`خوش آمدی ${name || 'دوست من'} 🎉`, 'success');
            return true;
        } catch (e: unknown) {
            console.error('Register error:', getErrorCode(e), getErrorMessage(e), e);
            const msg = formatFirebaseAuthError(e, 'register', identifier);
            setAuthError(msg);
            showToast(msg, 'error');
            return false;
        }
    }, [auth, showToast]);

    const loginWithGoogle = useCallback(async (): Promise<boolean> => {
        setAuthError(null);
        if (!auth) {
            const msg = 'ابتدا اتصال فایربیس را در تنظیمات فعال کنید یا از ادامه آفلاین استفاده نمایید';
            setAuthError(msg);
            showToast(msg, 'error');
            return false;
        }
        try {
            const provider = new GoogleAuthProvider();
            provider.setCustomParameters({ prompt: 'select_account' });
            const cred = await signInWithPopup(auth, provider);
            // Do NOT blindly overwrite an offline-edited name; StoreContext owns authoritative userName
            // and prompts via GuestMergeModal when guest changes exist.
            if (cred?.user?.displayName && !userNameRef.current) {
                setUserNameState(cred.user.displayName);
            }
            markUserOnboarded(cred?.user?.uid);
            showToast('ورود با گوگل موفقیت‌آمیز بود 🎉', 'success');
            return true;
        } catch (e: unknown) {
            const code = getErrorCode(e);
            console.error('Google Sign-In error:', code, getErrorMessage(e), e);
            if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
                showToast('پنجره ورود گوگل بسته شد', 'info');
                return false;
            }
            const msg = formatFirebaseAuthError(e, 'google');
            setAuthError(msg);
            showToast(msg, 'error');
            return false;
        }
    }, [auth, showToast]);

    const resetPassword = useCallback(async (identifier: string): Promise<boolean> => {
        setAuthError(null);
        if (!auth) {
            const msg = 'اتصال فایربیس برقرار نیست';
            setAuthError(msg);
            showToast(msg, 'error');
            return false;
        }
        if (!identifier.trim() || !identifier.includes('@')) {
            const msg = 'برای بازیابی رمز عبور، ایمیل واقعی ثبت‌شده خود را وارد کنید';
            setAuthError(msg);
            showToast(msg, 'warning');
            return false;
        }
        try {
            await sendPasswordResetEmail(auth, normalizeAuthEmail(identifier));
            showToast('اگر حسابی با این ایمیل ثبت شده باشد، لینک بازیابی ارسال خواهد شد 📧', 'success');
            return true;
        } catch (e: unknown) {
            const code = getErrorCode(e);
            if (code === 'auth/user-not-found') {
                // Anti-Account-Enumeration: respond identically to success
                showToast('اگر حسابی با این ایمیل ثبت شده باشد، لینک بازیابی ارسال خواهد شد 📧', 'success');
                return true;
            }
            console.error('Password reset error:', code, getErrorMessage(e), e);
            const msg = formatFirebaseAuthError(e, 'reset', identifier);
            setAuthError(msg);
            showToast(msg, 'error');
            return false;
        }
    }, [auth, showToast]);

    const loginOffline = useCallback(() => {
        setAuthError(null);
        const displayName = userNameRef.current || 'کاربر محلی';
        const dummyUser = {
            uid: 'parsaplan_local_user',
            displayName,
            isAnonymous: true,
            email: 'local@parsaplan.local',
        };
        setUser(dummyUser as unknown as User);
        activeUidRef.current = 'parsaplan_local_user';
        setUserId('parsaplan_local_user');
        setUserNameState(displayName);
        markUserOnboarded('parsaplan_local_user');
        showToast('ورود آفلاین موفقیت‌آمیز بود 🔌', 'success');
    }, [showToast]);

    const loginAsGuest = useCallback(async (): Promise<boolean> => {
        setAuthError(null);
        if (!auth) {
            loginOffline();
            return true;
        }
        try {
            const cred = await signInAnonymously(auth);
            setUserNameState((prev) => prev || 'مهمان');
            markUserOnboarded(cred?.user?.uid || 'parsaplan_local_user');
            showToast('به عنوان مهمان ابری وارد شدید 👋', 'info');
            return true;
        } catch (e: unknown) {
            console.error('Anonymous auth failed, falling back to local login:', getErrorCode(e), getErrorMessage(e), e);
            loginOffline();
            return true;
        }
    }, [auth, loginOffline, showToast]);

    const performAtomicLogout = useCallback(
        async (exitingUid: string, options?: { broadcast?: boolean; toastMessage?: string }) => {
            // 1. Synchronously freeze auto-saves, detach onSnapshot listeners, and wipe in-memory contexts
            beginSessionTeardown(exitingUid);
            try {
                if (options?.broadcast !== false) {
                    broadcastSessionLogout(exitingUid);
                }
                setUser(null);
                setUserNameState('');
                setCloudError(null);
                activeUidRef.current = 'parsaplan_local_user';
                setUserId('parsaplan_local_user');
                backendCache.setScope('parsaplan_local_user');

                // 2. Sign out from Firebase Auth if active
                const currentAuth = authRef.current;
                if (currentAuth && exitingUid !== 'parsaplan_local_user') {
                    try {
                        await signOut(currentAuth);
                    } catch (err) {
                        console.warn('[Auth] signOut warning during atomic logout:', err);
                    }
                }

                // 3. Purge all account-scoped IndexedDB, localStorage, memory caches & SW runtime caches
                await purgeAccountLocalData(exitingUid);

                // 4. Purge Firestore local IndexedDB persistence so User B never sees User A's cached docs
                const currentDb = dbRef.current;
                const currentCfg = firebaseConfigRef.current;
                if (
                    currentDb &&
                    exitingUid !== 'parsaplan_local_user' &&
                    typeof terminate === 'function' &&
                    typeof clearIndexedDbPersistence === 'function'
                ) {
                    try {
                        await terminate(currentDb);
                        await clearIndexedDbPersistence(currentDb);
                        const existingApps = getApps();
                        if (existingApps.length > 0 && typeof deleteApp === 'function' && currentCfg) {
                            await deleteApp(existingApps[0]);
                            const freshApp = initializeApp(currentCfg);
                            const databaseId = currentCfg.firestoreDatabaseId?.trim() || undefined;
                            let freshDb: Firestore;
                            try {
                                freshDb = initializeFirestore(
                                    freshApp,
                                    {
                                        localCache: persistentLocalCache({
                                            tabManager: persistentMultipleTabManager(),
                                        }),
                                    },
                                    databaseId
                                );
                            } catch {
                                freshDb = databaseId ? getFirestore(freshApp, databaseId) : getFirestore(freshApp);
                            }
                            const freshAuth = getAuth(freshApp);
                            setDb(freshDb);
                            setAuth(freshAuth);
                        }
                    } catch (cacheErr) {
                        // Safe fallback if another tab holds an active Firestore lock or in mocked tests
                        console.warn('[Auth] Firestore persistence clear skipped:', cacheErr);
                    }
                }

                if (options?.toastMessage) {
                    showToast(options.toastMessage, 'info');
                }
            } finally {
                endSessionTeardown();
            }
        },
        [showToast]
    );

    // Cross-tab logout synchronization (BroadcastChannel + localStorage fallback)
    useEffect(() => {
        return subscribeCrossTabLogout((remoteExitingUid) => {
            const currentUid = activeUidRef.current;
            if (currentUid === remoteExitingUid || currentUid !== 'parsaplan_local_user') {
                void performAtomicLogout(currentUid, {
                    broadcast: false,
                    toastMessage: 'نشست شما در تب دیگری بسته شد',
                });
            }
        });
    }, [performAtomicLogout]);

    const logout = useCallback(async () => {
        const exitingUid = activeUidRef.current || 'parsaplan_local_user';
        if (exitingUid === 'parsaplan_local_user') {
            await performAtomicLogout(exitingUid, { toastMessage: 'از حساب آفلاین خارج شدید' });
            return;
        }
        if (!authRef.current) {
            await performAtomicLogout(exitingUid, { toastMessage: 'خارج شدید' });
            return;
        }
        askConfirm(
            'خروج از حساب',
            'آیا مطمئن هستید؟ کش و داده‌های محلی این حساب روی مرورگر به‌طور کامل پاک‌سازی می‌شود.',
            async () => {
                await performAtomicLogout(exitingUid, { toastMessage: 'خارج شدید و حافظه محلی حساب پاک‌سازی شد' });
            },
            'info'
        );
    }, [askConfirm, performAtomicLogout]);

    const contextValue = useMemo<AuthContextType>(
        () => ({
            user,
            userId,
            userName,
            setUserName,
            syncAuthDisplayName,
            authError,
            clearAuthError,
            login,
            register,
            loginWithGoogle,
            resetPassword,
            loginAsGuest,
            loginOffline,
            logout,
            firebaseConfig,
            updateFirebaseConfig,
            removeFirebaseConfig,
            cloudStatus,
            cloudError,
            reportCloudStatus,
            db,
            auth,
        }),
        [
            user,
            userId,
            userName,
            setUserName,
            syncAuthDisplayName,
            authError,
            clearAuthError,
            login,
            register,
            loginWithGoogle,
            resetPassword,
            loginAsGuest,
            loginOffline,
            logout,
            firebaseConfig,
            updateFirebaseConfig,
            removeFirebaseConfig,
            cloudStatus,
            cloudError,
            reportCloudStatus,
            db,
            auth,
        ]
    );

    return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) throw new Error('useAuth must be used within AuthProvider');
    return context;
};

export const useOptionalAuth = () => {
    return useContext(AuthContext);
};
