// context/AuthContext.tsx
"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  ReactNode,
} from "react";
import {
  User,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  signOut as firebaseSignOut,
  sendPasswordResetEmail,
} from "firebase/auth";
import { doc, getDoc, onSnapshot, updateDoc } from "firebase/firestore";
import { auth, db } from "@/lib/firebase/config";
import {
  PreApprovedUser,
  UserProfile,
  UserRole,
  VisaApplication,
} from "@/types/visa";
import {
  confirmServerGoogleSession,
  ensureApplicationInitialized,
  ensureUserProfileInitialized,
  formatDisplayName,
  recordSystemLog,
  revokeServerTwoFactorSession,
} from "@/lib/firebase/db";

interface SignInResult {
  role: UserRole;
  fullName: string;
  email: string;
  requiresTwoFactor: boolean;
}

interface AuthContextType {
  user: User | null;
  profile: UserProfile | null;
  application: VisaApplication | null;
  loading: boolean;
  isTwoFactorVerified: boolean;
  completeTwoFactorVerification: (proof?: string) => Promise<void>;
  simulateClientView: boolean;
  setSimulateClientView: (val: boolean) => void;
  signIn: (email: string, password: string) => Promise<SignInResult>;
  signInWithGoogle: () => Promise<SignInResult>;
  requestPasswordReset: (email: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  profile: null,
  application: null,
  loading: true,
  isTwoFactorVerified: false,
  completeTwoFactorVerification: async () => {},
  simulateClientView: false,
  setSimulateClientView: () => {},
  signIn: async () => ({
    role: "client",
    fullName: "",
    email: "",
    requiresTwoFactor: true,
  }),
  signInWithGoogle: async () => ({
    role: "client",
    fullName: "",
    email: "",
    requiresTwoFactor: false,
  }),
  requestPasswordReset: async () => {},
  signOut: async () => {},
});

const SESSION_START_KEY = "gvc_session_start";
const SIMULATE_CLIENT_KEY = "gvc_simulate_client_view";
const TWO_FACTOR_VERIFIED_KEY = "gvc_2fa_verified";
const PENDING_2FA_KEY = "gvc_pending_2fa_challenge";
const MAX_SESSION_MS = 8 * 60 * 60 * 1000;
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;

function extractTimestampMs(raw: unknown): number {
  if (!raw) return 0;
  if (typeof (raw as any)?.toMillis === "function") {
    return (raw as any).toMillis();
  }
  if (typeof (raw as any)?.seconds === "number") {
    return (raw as any).seconds * 1000;
  }
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    return isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

function hasValidServerTwoFactorStamp(
  pData: UserProfile & {
    twoFactorVerified?: boolean;
    twoFactorProof?: string;
    twoFactorExpiresAt?: unknown;
  }
): boolean {
  const expiresMs = extractTimestampMs(pData.twoFactorExpiresAt);
  return (
    pData.twoFactorVerified === true &&
    typeof pData.twoFactorProof === "string" &&
    pData.twoFactorProof.length === 64 &&
    expiresMs > Date.now()
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [application, setApplication] = useState<VisaApplication | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isTwoFactorVerified, setIsTwoFactorVerified] =
    useState<boolean>(false);
  const [simulateClientView, setSimulateClientViewState] =
    useState<boolean>(false);

  const unsubProfileRef = useRef<(() => void) | null>(null);
  const unsubAppRef = useRef<(() => void) | null>(null);

  const isSigningInRef = useRef<boolean>(false);
  const isSigningOutRef = useRef<boolean>(false);

  const cleanupFirestoreStreams = () => {
    if (unsubProfileRef.current) {
      unsubProfileRef.current();
      unsubProfileRef.current = null;
    }
    if (unsubAppRef.current) {
      unsubAppRef.current();
      unsubAppRef.current = null;
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const savedSim = localStorage.getItem(SIMULATE_CLIENT_KEY);
    if (savedSim === "true") {
      setSimulateClientViewState(true);
    }
  }, []);

  const checkAllowedEmail = async (
    rawEmail: string
  ): Promise<PreApprovedUser | null> => {
    const cleanEmail = rawEmail.trim().toLowerCase();
    if (!cleanEmail) return null;

    try {
      const allowedRef = doc(db, "allowed_emails", cleanEmail);
      const snap = await getDoc(allowedRef);
      if (snap.exists()) {
        return snap.data() as PreApprovedUser;
      }
    } catch {}
    return null;
  };

  /**
   * Se invoca únicamente tras recibir `twoFactorProof` validado y sellado por el servidor.
   * El cliente nunca escribe `twoFactorVerified: true` ni `twoFactorProof` en Firestore.
   */
  const completeTwoFactorVerification = async (proof?: string) => {
    if (!proof || proof.length !== 64) {
      throw new Error("INVALID_SERVER_2FA_PROOF");
    }

    const activeUser = auth.currentUser;
    if (activeUser?.email) {
      const cleanEmail = activeUser.email.trim().toLowerCase();
      const [allowedData, userSnap] = await Promise.all([
        checkAllowedEmail(cleanEmail),
        getDoc(doc(db, "users", activeUser.uid)).catch(() => null),
      ]);

      const loadedProfile =
        userSnap && userSnap.exists()
          ? (userSnap.data() as UserProfile)
          : null;

      if (loadedProfile) {
        setProfile(loadedProfile);
      }

      // Ahora que isTwoFactorCleared() es true en Firestore, aseguramos el expediente
      await ensureApplicationInitialized(
        activeUser.uid,
        cleanEmail,
        loadedProfile?.fullName ||
          allowedData?.fullName ||
          activeUser.displayName ||
          "Titular Autorizado",
        loadedProfile?.destination || allowedData?.destination || "USA",
        loadedProfile?.role || allowedData?.role || "client",
        loadedProfile?.planTier || allowedData?.planTier || "Priority Pro",
        loadedProfile?.addOns || allowedData?.addOns || [],
        allowedData?.coApplicants || []
      ).catch(() => {});
    }

    isSigningInRef.current = false;
    if (typeof window !== "undefined") {
      sessionStorage.removeItem(PENDING_2FA_KEY);
      sessionStorage.setItem(TWO_FACTOR_VERIFIED_KEY, "true");
    }
    setIsTwoFactorVerified(true);
  };

  const setSimulateClientView = (val: boolean) => {
    setSimulateClientViewState(val);
    if (typeof window !== "undefined") {
      localStorage.setItem(SIMULATE_CLIENT_KEY, String(val));
    }
  };

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, async (firebaseUser) => {
      cleanupFirestoreStreams();

      if (!firebaseUser || !firebaseUser.email || isSigningOutRef.current) {
        setUser(null);
        setProfile(null);
        setApplication(null);
        setIsTwoFactorVerified(false);
        setLoading(false);
        return;
      }

      if (isSigningInRef.current) {
        return;
      }

      setLoading(true);

      try {
        const isPending2FA =
          typeof window !== "undefined" &&
          sessionStorage.getItem(PENDING_2FA_KEY) === "true";
        const hasSessionTab2FA =
          typeof window !== "undefined" &&
          sessionStorage.getItem(TWO_FACTOR_VERIFIED_KEY) === "true";

        if (isPending2FA || !hasSessionTab2FA) {
          setIsTwoFactorVerified(false);
          if (typeof window !== "undefined") {
            sessionStorage.removeItem(PENDING_2FA_KEY);
            sessionStorage.removeItem(TWO_FACTOR_VERIFIED_KEY);
          }
          await firebaseSignOut(auth);
          setUser(null);
          setProfile(null);
          setApplication(null);
          setLoading(false);
          return;
        }

        const userRef = doc(db, "users", firebaseUser.uid);
        const existingUserSnap = await getDoc(userRef);

        if (!existingUserSnap.exists()) {
          cleanupFirestoreStreams();
          sessionStorage.removeItem(TWO_FACTOR_VERIFIED_KEY);
          await firebaseSignOut(auth);
          setUser(null);
          setProfile(null);
          setApplication(null);
          setIsTwoFactorVerified(false);
          setLoading(false);
          return;
        }

        const pData = existingUserSnap.data() as UserProfile & {
          twoFactorVerified?: boolean;
          twoFactorProof?: string;
          twoFactorExpiresAt?: unknown;
        };

        if (!hasValidServerTwoFactorStamp(pData)) {
          sessionStorage.removeItem(TWO_FACTOR_VERIFIED_KEY);
          setIsTwoFactorVerified(false);
          await firebaseSignOut(auth);
          setUser(null);
          setProfile(null);
          setApplication(null);
          setLoading(false);
          return;
        }

        setProfile(pData);
        setIsTwoFactorVerified(true);
        setUser(firebaseUser);
        setLoading(false);
      } catch {
        setLoading(false);
      }
    });

    return () => {
      unsubAuth();
      cleanupFirestoreStreams();
    };
  }, []);

  // Streams en tiempo real de users/{uid} y applications/{uid} solo tras 2FA verificado
  useEffect(() => {
    cleanupFirestoreStreams();

    if (!user || !isTwoFactorVerified || isSigningOutRef.current) {
      setApplication(null);
      return;
    }

    unsubProfileRef.current = onSnapshot(
      doc(db, "users", user.uid),
      (snap) => {
        if (snap.exists()) {
          setProfile(snap.data() as UserProfile);
        }
      },
      () => {}
    );

    unsubAppRef.current = onSnapshot(
      doc(db, "applications", user.uid),
      (snap) => {
        if (snap.exists()) {
          setApplication(snap.data() as VisaApplication);
        } else {
          setApplication(null);
        }
      },
      () => {}
    );

    return () => {
      cleanupFirestoreStreams();
    };
  }, [user, isTwoFactorVerified]);

  useEffect(() => {
    if (!user || !isTwoFactorVerified || typeof window === "undefined") return;

    const now = Date.now();
    const savedStart = Number(localStorage.getItem(SESSION_START_KEY) || "0");
    if (!savedStart) {
      localStorage.setItem(SESSION_START_KEY, String(now));
    }

    let idleTimer: ReturnType<typeof setTimeout>;

    const enforceZeroTrustLogout = async (reason: string) => {
      try {
        await recordSystemLog({
          category: "SECURITY_AUTH",
          eventType: "Expiración Automática de Sesión (Zero-Trust)",
          outcome: "INFO",
          actorEmail: user.email || "",
          actorName: profile?.fullName || user.displayName || "Usuario",
          actorRole: profile?.role || "client",
          targetResource: "Token de Sesión 8h",
          details: reason,
        });
      } catch {}
      await signOut();
    };

    const resetIdleTimer = () => {
      clearTimeout(idleTimer);

      const startTimestamp = Number(
        localStorage.getItem(SESSION_START_KEY) || String(Date.now())
      );

      if (Date.now() - startTimestamp >= MAX_SESSION_MS) {
        enforceZeroTrustLogout(
          "La sesión alcanzó el límite máximo permitido de 8 horas continuas."
        );
        return;
      }

      idleTimer = setTimeout(() => {
        enforceZeroTrustLogout(
          "Sesión cerrada automáticamente tras 30 minutos de inactividad."
        );
      }, IDLE_TIMEOUT_MS);
    };

    const activityEvents = ["mousedown", "keydown", "scroll", "touchstart"];
    activityEvents.forEach((ev) =>
      window.addEventListener(ev, resetIdleTimer, { passive: true })
    );
    resetIdleTimer();

    return () => {
      clearTimeout(idleTimer);
      activityEvents.forEach((ev) =>
        window.removeEventListener(ev, resetIdleTimer)
      );
    };
  }, [user, isTwoFactorVerified, profile]);

  const signIn = async (
    email: string,
    password: string
  ): Promise<SignInResult> => {
    const cleanEmail = email.trim().toLowerCase();

    isSigningInRef.current = true;
    isSigningOutRef.current = false;

    if (typeof window !== "undefined") {
      sessionStorage.removeItem(TWO_FACTOR_VERIFIED_KEY);
      sessionStorage.setItem(PENDING_2FA_KEY, "true");
    }
    setIsTwoFactorVerified(false);

    try {
      const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);

      const [allowedData, initialUserSnap] = await Promise.all([
        checkAllowedEmail(cleanEmail),
        getDoc(doc(db, "users", cred.user.uid)).catch(() => null),
      ]);

      let userSnap = initialUserSnap;

      if (!allowedData && (!userSnap || !userSnap.exists())) {
        isSigningInRef.current = false;
        if (typeof window !== "undefined") {
          sessionStorage.removeItem(PENDING_2FA_KEY);
        }
        cleanupFirestoreStreams();
        await firebaseSignOut(auth);
        throw new Error("UNREGISTERED_USER");
      }

      if (allowedData && (!userSnap || !userSnap.exists())) {
        await ensureUserProfileInitialized(
          cred.user.uid,
          cleanEmail,
          allowedData.fullName || cred.user.displayName || "Titular Autorizado",
          allowedData.destination || "USA",
          allowedData.role || "client",
          allowedData.planTier || "Priority Pro",
          allowedData.addOns || []
        );
        userSnap = await getDoc(doc(db, "users", cred.user.uid)).catch(
          () => null
        );
      }

      const loadedProfile =
        userSnap && userSnap.exists()
          ? (userSnap.data() as UserProfile)
          : null;

      setUser(cred.user);
      if (loadedProfile) {
        setProfile(loadedProfile);
      }
      setIsTwoFactorVerified(false);
      setLoading(false);

      if (typeof window !== "undefined") {
        localStorage.setItem(SESSION_START_KEY, String(Date.now()));
        sessionStorage.removeItem(TWO_FACTOR_VERIFIED_KEY);
        sessionStorage.setItem(PENDING_2FA_KEY, "true");
      }

      const resolvedRole: UserRole =
        loadedProfile?.role || allowedData?.role || "client";
      const resolvedName = formatDisplayName(
        loadedProfile?.fullName ||
          allowedData?.fullName ||
          cred.user.displayName ||
          cleanEmail
      );

      // Revoca cualquier sello 2FA previo hasta completar el nuevo desafío OTP
      updateDoc(doc(db, "users", cred.user.uid), {
        twoFactorVerified: false,
        twoFactorProof: "",
        updatedAt: new Date().toISOString(),
      }).catch(() => {});

      recordSystemLog({
        category: "SECURITY_AUTH",
        eventType: "Credenciales Primarias Validadas (Pendiente 2FA)",
        outcome: "INFO",
        actorEmail: cleanEmail,
        actorName: resolvedName,
        actorRole: resolvedRole,
        targetResource: "Firebase Auth • Factor Primario",
        details:
          "Contraseña verificada correctamente. Expediente bloqueado hasta validar 2FA OTP.",
      }).catch(() => {});

      return {
        role: resolvedRole,
        fullName: resolvedName,
        email: cleanEmail,
        requiresTwoFactor: true,
      };
    } catch (err: any) {
      isSigningInRef.current = false;
      if (typeof window !== "undefined") {
        sessionStorage.removeItem(PENDING_2FA_KEY);
      }
      throw err;
    }
  };

  const signInWithGoogle = async (): Promise<SignInResult> => {
    isSigningInRef.current = true;
    isSigningOutRef.current = false;

    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });

      const cred = await signInWithPopup(auth, provider);
      const cleanEmail = (cred.user.email || "").trim().toLowerCase();

      const [allowedData, initialUserSnap] = await Promise.all([
        checkAllowedEmail(cleanEmail),
        getDoc(doc(db, "users", cred.user.uid)).catch(() => null),
      ]);

      let userSnap = initialUserSnap;

      if (!allowedData && (!userSnap || !userSnap.exists())) {
        isSigningInRef.current = false;
        cleanupFirestoreStreams();
        await firebaseSignOut(auth);
        throw new Error("UNREGISTERED_USER");
      }

      if (allowedData && (!userSnap || !userSnap.exists())) {
        await ensureUserProfileInitialized(
          cred.user.uid,
          cleanEmail,
          allowedData.fullName ||
            cred.user.displayName ||
            "Titular Autorizado",
          allowedData.destination || "USA",
          allowedData.role || "client",
          allowedData.planTier || "Priority Pro",
          allowedData.addOns || []
        );
        userSnap = await getDoc(doc(db, "users", cred.user.uid)).catch(
          () => null
        );
      }

      // Sellado criptográfico 2FA exclusivamente desde el servidor tras validar Google OAuth
      const serverConfirm = await confirmServerGoogleSession();
      if (!serverConfirm.ok || !serverConfirm.twoFactorProof) {
        isSigningInRef.current = false;
        cleanupFirestoreStreams();
        await firebaseSignOut(auth);
        throw new Error("SERVER_2FA_STAMP_FAILED");
      }

      const loadedProfile =
        userSnap && userSnap.exists()
          ? (userSnap.data() as UserProfile)
          : null;

      // Ahora que el servidor selló 2FA, creamos el expediente si es primer ingreso
      await ensureApplicationInitialized(
        cred.user.uid,
        cleanEmail,
        loadedProfile?.fullName ||
          allowedData?.fullName ||
          cred.user.displayName ||
          "Titular Autorizado",
        loadedProfile?.destination || allowedData?.destination || "USA",
        loadedProfile?.role || allowedData?.role || "client",
        loadedProfile?.planTier || allowedData?.planTier || "Priority Pro",
        loadedProfile?.addOns || allowedData?.addOns || [],
        allowedData?.coApplicants || []
      );

      if (typeof window !== "undefined") {
        localStorage.setItem(SESSION_START_KEY, String(Date.now()));
        sessionStorage.removeItem(PENDING_2FA_KEY);
        sessionStorage.setItem(TWO_FACTOR_VERIFIED_KEY, "true");
      }

      setUser(cred.user);
      if (loadedProfile) {
        setProfile(loadedProfile);
      }
      setIsTwoFactorVerified(true);
      setLoading(false);
      isSigningInRef.current = false;

      const resolvedRole: UserRole =
        loadedProfile?.role || allowedData?.role || "client";
      const resolvedName = formatDisplayName(
        loadedProfile?.fullName ||
          allowedData?.fullName ||
          cred.user.displayName ||
          cleanEmail
      );

      recordSystemLog({
        category: "SECURITY_AUTH",
        eventType: "Inicio de Sesión Exitoso (Google OAuth + Sello Server-Side)",
        outcome: "SUCCESS",
        actorEmail: cleanEmail,
        actorName: resolvedName,
        actorRole: resolvedRole,
        targetResource: "Google OAuth 2.0 • Token 8h",
        details:
          "Autenticación federada con Google validada y sellada en servidor.",
      }).catch(() => {});

      return {
        role: resolvedRole,
        fullName: resolvedName,
        email: cleanEmail,
        requiresTwoFactor: false,
      };
    } catch (err) {
      isSigningInRef.current = false;
      throw err;
    }
  };

  const requestPasswordReset = async (email: string): Promise<void> => {
    const cleanEmail = email.trim().toLowerCase();

    try {
      const res = await fetch("/api/notifications/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_password_reset",
          email: cleanEmail,
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.status === 501 || data?.fallbackToClientSdk) {
        auth.languageCode = "es";
        await sendPasswordResetEmail(auth, cleanEmail);
      }
    } catch {
      try {
        auth.languageCode = "es";
        await sendPasswordResetEmail(auth, cleanEmail);
      } catch {}
    }
  };

  const signOut = async (): Promise<void> => {
    isSigningOutRef.current = true;
    isSigningInRef.current = false;

    const currentUid = user?.uid || auth.currentUser?.uid;
    const currentEmail = user?.email || auth.currentUser?.email;
    const currentName =
      profile?.fullName || user?.displayName || currentEmail || "Usuario";
    const currentRole = profile?.role || "client";

    cleanupFirestoreStreams();

    if (typeof window !== "undefined") {
      localStorage.removeItem(SESSION_START_KEY);
      localStorage.removeItem(SIMULATE_CLIENT_KEY);
      sessionStorage.removeItem(TWO_FACTOR_VERIFIED_KEY);
      sessionStorage.removeItem(PENDING_2FA_KEY);
    }

    if (currentEmail) {
      await recordSystemLog({
        category: "SECURITY_AUTH",
        eventType: "Cierre de Sesión Manual",
        outcome: "INFO",
        actorEmail: currentEmail,
        actorName: currentName,
        actorRole: currentRole,
        targetResource: "Sesión del Portal",
        details: "El usuario cerró su sesión de forma segura.",
      }).catch(() => {});
    }

    if (currentUid) {
      await Promise.allSettled([
        updateDoc(doc(db, "users", currentUid), {
          twoFactorVerified: false,
          twoFactorProof: "",
          updatedAt: new Date().toISOString(),
        }),
        revokeServerTwoFactorSession(),
      ]);
    }

    setIsTwoFactorVerified(false);
    setSimulateClientViewState(false);
    setUser(null);
    setProfile(null);
    setApplication(null);
    setLoading(false);

    try {
      await firebaseSignOut(auth);
    } catch {}

    isSigningOutRef.current = false;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        application,
        loading,
        isTwoFactorVerified,
        completeTwoFactorVerification,
        simulateClientView,
        setSimulateClientView,
        signIn,
        signInWithGoogle,
        requestPasswordReset,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);