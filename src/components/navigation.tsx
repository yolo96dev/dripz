import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";
import { playSound, unlockAudio } from "@/audio";
import { notify } from "../notifications/index";
import type { MouseEvent as ReactMouseEvent } from "react";
import { RPC, buildProfile } from "@/solana/client";
import { readOnlyMode } from "@/solana/deployment";
import { gatewayWebSocket } from "@/solana/rpcPolicy";
import { profile as readNewProfile, xp as readPlayerXp, sendChecked } from "@/solana/actions";
import PlayerProfilePopup from "@/components/PlayerProfilePopup";
import GettingStartedGuide from "@/components/GettingStartedGuide";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import {
  ConnectionProvider,
  useConnection,
  useWallet,
  WalletProvider,
  WalletContext,
  type WalletContextState,
} from "@solana/wallet-adapter-react";
import { WalletModalProvider, useWalletModal } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { WalletReadyState, WalletAdapterNetwork } from "@solana/wallet-adapter-base";
import type { Connection } from "@solana/web3.js";
import { safeProfileImage } from "@/lib/jackpotSafety";
import { pendingSubmission, submissionInFlight, checkPendingSubmission, acknowledgePendingSubmission, SUBMISSION_EVENT, WalletContextChangedError, SubmissionUncertainError } from "@/solana/submissionRecovery";
import { scopeFor, profileComplete, menuPosition, createLevelCache, withReadTimeout, type NavScope, type MenuPos } from "@/lib/navigationSafety";
import DripzLogo from "@/assets/dripz.png";
import WeeklyLbBannerImg from "@/assets/weeklylb.png";
import { useNotifications, NOTIFICATION_PAGE_SIZE } from "@/lib/notifications";
import { DripzAuthProvider, useDripzAuth } from "@/lib/DripzAuthProvider";
import { uploadProfileImage, ImageUploadError } from "@/lib/imageUpload";
import "@/styles/DripzWalletModal.css";
import styles from "@/styles/app.module.css";
import { GameNav } from "@/components/GameNav";
import { SocialLinks } from "@/components/SocialLinks";
import "@solana/wallet-adapter-react-ui/styles.css";

export type SolanaNetwork = "mainnet-beta";

type NetworkContextValue = {
  network: SolanaNetwork;
  setNetwork: (network: SolanaNetwork) => void;
};

const NetworkContext = createContext<NetworkContextValue | null>(null);
const NAV_CONNECTION_CONFIG = {commitment:"confirmed" as const,disableRetryOnRateLimit:true,wsEndpoint:gatewayWebSocket(RPC)};
const NAV_NETWORK: NetworkContextValue = { network: "mainnet-beta", setNetwork: () => {} };

export function useDripzNetwork() {
  const value = useContext(NetworkContext);
  if (!value) {
    throw new Error("useDripzNetwork must be used inside SolanaWalletProvider");
  }
  return value;
}

const unavailableWallet: WalletContextState = {
  autoConnect:false,wallets:[],wallet:null,publicKey:null,
  connecting:false,connected:false,disconnecting:false,
  select:()=>{},connect:async()=>{throw Error("Wallets are disabled until Mainnet services are ready.");},
  disconnect:async()=>{},sendTransaction:async()=>{throw Error("Transactions are disabled until Mainnet services are ready.");},
  signTransaction:undefined,signAllTransactions:undefined,signMessage:undefined,signIn:undefined,
};

export function SolanaWalletProvider({ children }: { children: ReactNode }) {
  const endpoint = RPC;
  const adapterNetwork = WalletAdapterNetwork.Mainnet;

  const wallets = useMemo(
    () => readOnlyMode ? [] : [
      new PhantomWalletAdapter(),
      new SolflareWalletAdapter({ network: adapterNetwork }),
    ],
    [adapterNetwork],
  );

  return (
    <NetworkContext.Provider value={NAV_NETWORK}>
      <ConnectionProvider endpoint={endpoint} config={NAV_CONNECTION_CONFIG}>
        {readOnlyMode ? <WalletContext.Provider value={unavailableWallet}>
          <WalletModalProvider><DripzAuthProvider>{children}</DripzAuthProvider></WalletModalProvider>
        </WalletContext.Provider> : <WalletProvider wallets={wallets} autoConnect localStorageKey="dripz-mainnet-wallet-v2" onError={(error) => window.dispatchEvent(new CustomEvent("dripz-wallet-error", { detail: error.message }))}>
          <WalletModalProvider><DripzAuthProvider>{children}</DripzAuthProvider></WalletModalProvider>
        </WalletProvider>}
      </ConnectionProvider>
    </NetworkContext.Provider>
  );
}

const FALLBACK_AVATAR = DripzLogo;
const WEEKLY_LB_BANNER_SRC = WeeklyLbBannerImg;
const getProfileDirect = (connection: Connection, wallet: string) => withReadTimeout(readNewProfile(connection, wallet));
const getLevel = createLevelCache<Connection>((connection, wallet) => withReadTimeout(readPlayerXp(connection, wallet)));

function useDialogFocus(open: boolean, ref: { current: HTMLElement | null }) {
  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const node = ref.current;
    const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = () => Array.from(node.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled):not([hidden]),[tabindex="0"]'))
      .filter(el => el.getClientRects().length > 0 && el.getAttribute('aria-disabled') !== 'true');
    node.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusable();
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (!items.length) { event.preventDefault(); node.focus(); return; }
      if (at < 0 || (event.shiftKey && at === 0) || (!event.shiftKey && at === items.length-1)) {
        event.preventDefault(); items[event.shiftKey ? items.length-1 : 0].focus();
      }
    };
    node.addEventListener("keydown", key);
    return () => {
      node.removeEventListener("keydown", key);
      if (prior?.isConnected && (node.contains(document.activeElement) || document.activeElement === document.body)) prior.focus({preventScroll:true});
    };
  }, [open, ref]);
}

const walletArtworkFiles = import.meta.glob(
  "/src/assets/*.{png,jpg,jpeg,webp,svg,avif}",
  { eager: true, query: "?url", import: "default" }
) as Record<string, string>;

function walletArtwork(names: string[]): string | undefined {
  const entries = Object.entries(walletArtworkFiles);
  for (const name of names) {
    const normalizedName = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    const match = entries.find(([path]) => {
      const fileName = path.split("/").pop()?.replace(/\.[^.]+$/, "") || "";
      return fileName.toLowerCase().replace(/[^a-z0-9]/g, "") === normalizedName;
    });
    if (match) return match[1];
  }
  return undefined;
}

function WalletArt({ names, fallback }: { names: string[]; fallback: string }) {
  const img = walletArtwork(names);
  return img ? <img className="dripz-wallet-art-img" src={img} alt="" /> : <span aria-hidden="true">{fallback}</span>;
}

// Navigation artwork uses the existing local Vite asset manifest. Moderation
// notices and missing PNG assets retain the original inline vector artwork.
type DripzNavIconName =
  | "profile" | "tx" | "lb" | "dripz" | "daily" | "bell" | "verify"
  | "warning" | "ban" | "mute" | "reversed";

const DRIPZ_NAV_ICON_FILES: Partial<Record<DripzNavIconName, string>> = {
  profile: "/src/assets/online.png",
  tx: "/src/assets/transactions.png",
  lb: "/src/assets/leaderboard.png",
  dripz: "/src/assets/dripztoken.png",
  daily: "/src/assets/wheel.png",
  bell: "/src/assets/notifications.png",
  verify: "/src/assets/verify.png",
};

function DripzNavIcon({ name, size = 24, color = "#c0adff" }: {
  name: DripzNavIconName;
  size?: number;
  color?: string;
}) {
  const assetPath = DRIPZ_NAV_ICON_FILES[name];
  const assetSrc = assetPath ? walletArtworkFiles[assetPath] : undefined;
  if (assetSrc) {
    return (
      <img
        className="dripz-nav-icon-img"
        src={assetSrc}
        alt=""
        aria-hidden="true"
        draggable={false}
        width={size}
        height={size}
        style={{ width: size, height: size, objectFit: "contain", display: "block", flexShrink: 0, pointerEvents: "none" }}
      />
    );
  }

  const glyphs: Record<DripzNavIconName, ReactNode> = {
    profile: <>
      <circle cx="12" cy="7.5" r="3.5" />
      <path d="M4.5 20v-1.5a7.5 7.5 0 0 1 15 0V20" />
      <path d="M7 20h10" />
    </>,
    tx: <>
      <path d="M3.5 7.5h16.8m-4-4 4 4-4 4" />
      <path d="M20.5 16.5H3.7m4-4-4 4 4 4" />
    </>,
    lb: <>
      <path d="M8 3h8v6a4 4 0 0 1-8 0zM8 5H4v2a4 4 0 0 0 4.1 4M16 5h4v2a4 4 0 0 1-4.1 4M12 13v5m-4 3h8m-6-3h4l1 3H9z" />
    </>,
    dripz: <>
      <circle cx="12" cy="12" r="9.3" />
      <path d="M12 5.6c-1.4 2.4-4.5 5.1-4.5 7.8a4.5 4.5 0 0 0 9 0c0-2.7-3.1-5.4-4.5-7.8z" fill="currentColor" fillOpacity=".12" />
      <path d="M10 13.8c0 1.1.9 2 2 2" />
      <path d="M5 5.8l.6-.6m12.6 13 .6-.6" strokeWidth="1.4" opacity=".65" />
    </>,
    daily: <>
      <rect x="3" y="8" width="18" height="4" rx="1.5" />
      <path d="M5 12v8h14v-8M12 8v12M12 8c-4.4 0-7-2.4-5.2-4.2C8.5 2 11.6 5.7 12 8Zm0 0c4.4 0 7-2.4 5.2-4.2C15.5 2 12.4 5.7 12 8Z" />
    </>,
    bell: <>
      <path d="M18 8.8a6 6 0 0 0-12 0c0 5.4-2.2 6.6-3 8.2h18c-.8-1.6-3-2.8-3-8.2z" />
      <path d="M10 20a2 2 0 0 0 4 0M12 2.8V2" />
    </>,
    verify: <>
      <path d="M12 2.7 20 6v5.5c0 4.9-3.4 8.2-8 10.1-4.6-1.9-8-5.2-8-10.1V6z" fill="currentColor" fillOpacity=".09" />
      <path d="m8.2 12.1 2.5 2.5 5.2-5.2" strokeWidth="2" />
    </>,
    warning: <>
      <circle cx="12" cy="12" r="9.3" fill="currentColor" fillOpacity=".12" />
      <path d="M12 6.7v6.6" strokeWidth="2.2" />
      <circle cx="12" cy="17.1" r="1.15" fill="currentColor" stroke="none" />
    </>,
    ban: <>
      <circle cx="12" cy="12" r="9.3" fill="currentColor" fillOpacity=".1" />
      <path d="m5.45 5.45 13.1 13.1" strokeWidth="2.2" />
    </>,
    mute: <>
      <circle cx="12" cy="12" r="9.3" fill="currentColor" fillOpacity=".1" />
      <path d="M6.1 10h2.7l3.5-2.7v9.4L8.8 14H6.1z" strokeWidth="1.5" />
      <path d="m15 10 3.3 4m0-4L15 14" strokeWidth="1.8" />
    </>,
    reversed: <>
      <circle cx="12" cy="12" r="9.3" fill="currentColor" fillOpacity=".1" />
      <path d="m7.7 12.2 2.8 2.8 5.8-6" strokeWidth="2.1" />
    </>,
  };
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24"
      width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"
      style={{ color, display: "block", flexShrink: 0 }}>
      {glyphs[name]}
    </svg>
  );
}

// Match server-issued moderation notification titles exactly. This is only
// their artwork; notification contents, wallet authorization and read/delete
// behavior still come from the existing authenticated inbox.
function moderationNoticeArtwork(title: string): {
  name: DripzNavIconName; color: string; background: string;
} | null {
  switch (title.trim().toLowerCase()) {
    case "chat warning":
      return { name: "warning", color: "#f7ce55", background: "rgba(247,206,85,.10)" };
    case "temporary chat ban":
    case "permanent chat ban":
      return { name: "ban", color: "#ff6474", background: "rgba(255,100,116,.10)" };
    case "temporary chat mute":
      return { name: "mute", color: "#f7ce55", background: "rgba(247,206,85,.10)" };
    case "chat warning withdrawn":
    case "chat mute reversed":
    case "chat ban reversed":
      return { name: "reversed", color: "#53e0ae", background: "rgba(83,224,174,.10)" };
    default:
      return null;
  }
}

function NotificationArtwork({ title, imageUrl }: {
  title: string;
  imageUrl?: string | null;
}) {
  const art = moderationNoticeArtwork(title);
  return (
    <span aria-hidden="true" style={{
      width: 44, height: 44, borderRadius: 12, display: "grid", placeItems: "center",
      background: art?.background ?? "rgba(105,76,233,.16)", overflow: "hidden",
    }}>
      {art ? (
        <DripzNavIcon name={art.name} size={32} color={art.color} />
      ) : (
        <img src={safeProfileImage(imageUrl || "") || FALLBACK_AVATAR} alt=""
          style={{ width: 35, height: 35, objectFit: "contain" }} referrerPolicy="no-referrer"
          onError={(e) => { if (e.currentTarget.getAttribute("src") !== FALLBACK_AVATAR) e.currentTarget.src = FALLBACK_AVATAR; }} />
      )}
    </span>
  );
}

// Navigation-only feedback. Never attach a document-wide click listener.
function playNavigationClick() {
  const started = performance.now();
  void unlockAudio().then(() => {
    if (performance.now() - started < 150) playSound("uiClick");
  });
}

function navigationClickCapture(event: ReactMouseEvent<HTMLElement>) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const control = target.closest('button, a[href], [role="button"], [role="menuitem"], input[type="file"]');
  if (!control || !event.currentTarget.contains(control)) return;
  if (control.closest(':disabled, [aria-disabled="true"]')) return;
  playNavigationClick();
}

export const Navigation = () => {
  const navigate = useNavigate();
  const auth = useDripzAuth();
  const { setVisible: showStandardWalletModal } = useWalletModal();
  const { network, setNetwork } = useDripzNetwork();
  const { connection } = useConnection();
  const {
    publicKey,
    disconnect,
    sendTransaction,
    wallets,
    wallet,
    select,
    connect,
    connecting,
    connected,
  } = useWallet();

  const signedAccountId = connected ? publicKey?.toBase58() || null : null;
  const navScopeRef = useRef<NavScope<Connection> | null>(null);
  const navScope = scopeFor(navScopeRef.current, signedAccountId, auth.verified, connection);
  navScopeRef.current = navScope;
  const aliveRef = useRef(false);
  useLayoutEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  const setupOperationRef = useRef<object | null>(null);
  const loginRetryRef = useRef<object | null>(null);
  const pickerAttemptRef = useRef<object | null>(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [, refreshSubmission] = useState(0);
  useEffect(() => {
    const refresh = () => refreshSubmission(v => v+1);
    window.addEventListener(SUBMISSION_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => { window.removeEventListener(SUBMISSION_EVENT, refresh); window.removeEventListener("storage", refresh); };
  }, []);
  const previousSubmission = signedAccountId ? pendingSubmission(signedAccountId) : null;
  const submissionBusy = !!signedAccountId && submissionInFlight(signedAccountId);
  const activeWalletRef = useRef(signedAccountId);
  activeWalletRef.current = signedAccountId;
  const setupTaskRef = useRef(0);
  const [profileRetry, setProfileRetry] = useState(0);
  const profileRetryPending = useRef(false);
  useEffect(() => { profileRetryPending.current = false; loginRetryRef.current = null; }, [signedAccountId, connection]);
  // One feedback outcome per explicit login attempt, including the first auto-sign.
  type LoginAttempt = { account: string | null; initialError: string; sawBusy: boolean; retry: boolean; settled: boolean };
  const loginFeedbackRef = useRef<LoginAttempt | null>(null);
  const logoutInFlight = useRef(false);
  const currentScope = (scope: NavScope<Connection>) => aliveRef.current && navScopeRef.current === scope && !logoutInFlight.current;
  const [logoutCompleted, setLogoutCompleted] = useState(false);
  const [feedbackRevision, setFeedbackRevision] = useState(0);
  const queuedAuthSound = useRef<{ sound: "uiSuccess" | "uiError"; message: string; at: number; wallet: string | null } | null>(null);
  function authSound(sound: "uiSuccess" | "uiError", message: string) {
    // Wallet popups may hide this tab. The audio engine deliberately ignores hidden tabs.
    if (document.hidden) { queuedAuthSound.current = { sound, message, at: Date.now(), wallet: activeWalletRef.current }; return; }
    queuedAuthSound.current = null;
    playSound(sound);
    if (sound === "uiSuccess") notify.success(message); else notify.error(message);
  }
  useEffect(() => {
    const flush = () => {
      if (document.hidden || !queuedAuthSound.current) return;
      const pending = queuedAuthSound.current;
      queuedAuthSound.current = null;
      if (Date.now() - pending.at > 30000 || pending.wallet !== activeWalletRef.current || !aliveRef.current) return;
      if (pending.sound === "uiSuccess") notify.success(pending.message); else notify.error(pending.message);
      void unlockAudio().then(() => playSound(pending.sound));
    };
    document.addEventListener("visibilitychange", flush);
    return () => document.removeEventListener("visibilitychange", flush);
  }, []);
  function beginLoginFeedback(retry = false) {
    queuedAuthSound.current = null;
    const attempt: LoginAttempt = { account: retry ? signedAccountId : null, initialError: String(auth.error || ""), sawBusy: false, retry, settled: false };
    loginFeedbackRef.current = attempt;
    return attempt;
  }
  function finishLoginFeedback(sound: "uiSuccess" | "uiError", message?: string) {
    if (!loginFeedbackRef.current) return;
    loginFeedbackRef.current = null;
    authSound(sound, message ?? (sound === "uiSuccess" ? "Signed in successfully." : "Wallet sign-in failed or was cancelled. Please retry."));
  }
  useEffect(() => {
    const attempt = loginFeedbackRef.current;
    if (!attempt || logoutInFlight.current) return;
    if (!signedAccountId) {
      if (attempt.account) finishLoginFeedback("uiError");
      return;
    }
    if (attempt.account && attempt.account !== signedAccountId) {
      loginFeedbackRef.current = null;
      return;
    }
    attempt.account = signedAccountId;
    if (auth.busy) { attempt.sawBusy = true; return; }
    if (auth.ready && auth.verified) { finishLoginFeedback("uiSuccess"); return; }
    if (auth.error && (attempt.sawBusy || attempt.settled || String(auth.error) !== attempt.initialError)) {
      finishLoginFeedback("uiError");
    }
  }, [signedAccountId, auth.ready, auth.busy, auth.verified, auth.error, feedbackRevision]);
  function retryLogin() {
    if (auth.busy || logoutInFlight.current || loginRetryRef.current) return;
    const operation = {};
    loginRetryRef.current = operation;
    const attempt = beginLoginFeedback(true);
    void (async () => {
      try { await auth.login(); }
      catch { if (aliveRef.current && loginFeedbackRef.current === attempt) finishLoginFeedback("uiError"); }
      finally {
        if (loginRetryRef.current === operation) loginRetryRef.current = null;
        if (aliveRef.current && loginFeedbackRef.current === attempt) {
          attempt.settled = true;
          setFeedbackRevision(v => v + 1);
        }
      }
    })();
  }
  useEffect(() => {
    if (!logoutCompleted || signedAccountId || auth.verified) return;
    setLogoutCompleted(false);
    logoutInFlight.current = false;
    authSound("uiSuccess", "Signed out successfully.");
  }, [logoutCompleted, signedAccountId, auth.verified]);
  useEffect(() => {
    if (!logoutCompleted) return;
    const timer = window.setTimeout(() => {
      if (!logoutInFlight.current) return;
      logoutInFlight.current = false; setLogoutCompleted(false); setProfileRetry(v=>v+1);
      authSound("uiError", "Wallet did not disconnect. Please retry.");
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [logoutCompleted]);
  const [profileCheckedScope, setProfileChecked] = useState<NavScope<Connection> | null>(null);
  const profileChecked = profileCheckedScope === navScope && signedAccountId && auth.verified && !logoutInFlight.current ? signedAccountId : null;
  const [storedProfileImage, setStoredProfileImage] = useState("");
  const [profileLoadError, setProfileLoadError] = useState("");

  const [open, setOpen] = useState(false);
  const [statsAccountId, setStatsAccountId] = useState<string | null>(null);
  const [levelSnapshot, setLevelSnapshot] = useState<{ accountId: string; level: number } | null>(null);
  const navLevel = !!profileChecked && auth.verified && levelSnapshot?.accountId === signedAccountId ? levelSnapshot?.level : undefined;
  const levelColor = (navLevel ?? 1) >= 66 ? "#ef4444" : (navLevel ?? 1) >= 41 ? "#f59e0b" : (navLevel ?? 1) >= 26 ? "#3b82f6" : (navLevel ?? 1) >= 10 ? "#22c55e" : "#9ca3af";
  const levelRgb = `${parseInt(levelColor.slice(1, 3), 16)},${parseInt(levelColor.slice(3, 5), 16)},${parseInt(levelColor.slice(5, 7), 16)}`;

  // Clear wallet-specific UI when the connected account or session changes.
  useEffect(() => {
    setLevelSnapshot(null);
    setStatsAccountId(null);
    setOpen(false);
  }, [signedAccountId, auth.verified, connection]);

  // Read the same on-chain XP level as the shared profile, on dropdown open.
  // No extra background polling; never display another wallet's level.
  useEffect(() => {
    if (!open || !signedAccountId || !auth.verified || profileChecked !== signedAccountId) return;
    const accountId = signedAccountId;
    let cancelled = false;
    void getLevel(connection, accountId).then((level) => {
      if (!cancelled && currentScope(navScope)) {
        setLevelSnapshot({ accountId, level });
      }
    }).catch(() => { /* Keep last known level for this wallet; retry on next open. */ });
    return () => { cancelled = true; };
  }, [open, signedAccountId, auth.verified, profileChecked, connection]);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);

  // Login -> Solana -> choose wallet -> connect.
  const [walletPickerOpen, setWalletPickerOpen] = useState(false);
  const [loginStep, setLoginStep] = useState<"network" | "solana">("network");
  const [pendingWalletName, setPendingWalletName] = useState<string>("");

  function openWalletPicker() {
    if (logoutInFlight.current) return;
    setOpen(false);
    setPendingWalletName("");
    setLoginStep("network");
    setWalletPickerOpen(true);
  }

  function closeWalletPicker() {
    if (!activeWalletRef.current) loginFeedbackRef.current = null;
    pickerAttemptRef.current = null;
    setWalletPickerOpen(false);
    setLoginStep("network");
    setPendingWalletName("");
  }
  function chooseWallet(walletName: string) {
    if (connecting || logoutInFlight.current || pickerAttemptRef.current || activeWalletRef.current) return;
    beginLoginFeedback();
    const chosen = wallets.find(w => String(w.adapter.name) === walletName);
    if (!chosen) { finishLoginFeedback("uiError", "Wallet is unavailable. Refresh after installing it."); return; }
    if (chosen.readyState !== WalletReadyState.Installed && chosen.readyState !== WalletReadyState.Loadable) {
      finishLoginFeedback("uiError", `Unlock or install ${walletName}, enable it for this site, then refresh.`);
      return;
    }
    const attempt = {};
    pickerAttemptRef.current = attempt;
    setPendingWalletName(walletName);
    if (wallet?.adapter.name === chosen.adapter.name) {
      void connect().catch(() => { if (aliveRef.current && pickerAttemptRef.current === attempt && !activeWalletRef.current) finishLoginFeedback("uiError", "Wallet connection failed or was cancelled. Please retry."); }).finally(() => {
        if (aliveRef.current && pickerAttemptRef.current === attempt) { pickerAttemptRef.current = null; setPendingWalletName(""); }
      });
    } else {
      // WalletProvider's autoConnect path calls connect after selecting the adapter.
      try { select(chosen.adapter.name); }
      catch { pickerAttemptRef.current = null; setPendingWalletName(""); finishLoginFeedback("uiError", "Wallet selection failed. Please retry."); }
    }
  }
  useEffect(() => {
    const error = () => { pickerAttemptRef.current = null; setPendingWalletName(""); if (!activeWalletRef.current && !logoutInFlight.current) finishLoginFeedback("uiError", "Wallet connection failed or was cancelled. Please retry."); };
    window.addEventListener("dripz-wallet-error", error);
    return () => window.removeEventListener("dripz-wallet-error", error);
  }, []);
  useEffect(() => {
    if (signedAccountId && walletPickerOpen) closeWalletPicker();
  }, [signedAccountId, walletPickerOpen]);
  useEffect(() => {
    if (!walletPickerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeWalletPicker(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [walletPickerOpen]);
  useEffect(() => {
    if (!pendingWalletName || connecting) return;
    const attempt = pickerAttemptRef.current;
    const timer = window.setTimeout(() => { if (pickerAttemptRef.current === attempt) { pickerAttemptRef.current = null; setPendingWalletName(""); } }, 4000);
    return () => window.clearTimeout(timer);
  }, [pendingWalletName, connecting]);

  async function handleLogout() {
    if (logoutInFlight.current) return;
    logoutInFlight.current = true;
    setNotificationOpen(false);
    profileRetryPending.current = false;
    loginFeedbackRef.current = null;
    queuedAuthSound.current = null;
    setStatsAccountId(null);
    setLevelSnapshot(null);
    setOpen(false);
    setWalletPickerOpen(false);
    setPendingWalletName("");
    setSetupOpen(false);
    pickerAttemptRef.current = null;
    setupTaskRef.current++;
    setupOperationRef.current = null;
    setProfileChecked(null);
    try {
      await auth.logout();
      await disconnect();
      // Wait for the rendered session and wallet state to actually clear.
      if (aliveRef.current) setLogoutCompleted(true);
    } catch {
      logoutInFlight.current = false;
      if (aliveRef.current) { authSound("uiError", "Unable to sign out completely. Please retry."); setProfileRetry(v=>v+1); }
      if (import.meta.env.DEV) console.warn("Dripz logout or wallet disconnect failed");
    }
  }

  // portal mount (avoid SSR issues)
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // ✅ Responsive breakpoint (Bootstrap lg ~ 992px)
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth < 992;
  });

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 992);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // ✅ Profile image (PFP)
  const [pfpRaw, setPfpUrl] = useState<string>("");
  const pfpUrl = profileChecked ? pfpRaw : "";

  const [usernameRaw, setNavUsername] = useState("");
  const navUsername = profileChecked ? usernameRaw : "";
  const [notificationOpenState, setNotificationOpen] = useState(false);
  const notificationOpen = !!profileChecked && notificationOpenState;
  const inbox = useNotifications(signedAccountId, auth.verified && !logoutInFlight.current, notificationOpen);
  const notifications = inbox.items;
  const unreadCount = inbox.unreadCount;
  const notificationBusy = inbox.busy;

  useEffect(() => {
    setNotificationOpen(false);
  }, [signedAccountId, auth.verified, connection]);

  function markNotificationRead(id: string) { void inbox.update(id, "read"); }
  function deleteNotification(id: string) { void inbox.update(id, "delete"); }

  // Profile events are invalidations only; never trust an event as account data.
  const [setupOpenState, setSetupOpen] = useState(false);
  const setupOpen = !!profileChecked && setupOpenState;
  useEffect(() => {
    if (!profileChecked || setupOpen) return;
    let disposed = false, busy = false, again = false;
    let timer: number | undefined;
    let lastRead = 0;
    const refresh = async () => {
      if (disposed || !currentScope(navScope)) return;
      if (busy) { again = true; return; }
      busy = true; lastRead = Date.now();
      try {
        const prof = await getProfileDirect(connection, profileChecked);
        if (disposed || !currentScope(navScope)) return;
        const username = String(prof?.username || ""), image = String(prof?.pfp_url || "");
        if (!profileComplete(username, image)) { setProfileChecked(null); setProfileRetry(v=>v+1); return; }
        setNavUsername(username); setStoredProfileImage(image); setPfpUrl(safeProfileImage(image));
      } catch { /* Keep last verified profile; a failed read is not a missing profile. */ }
      finally { busy = false; if (again && !disposed) { again = false; schedule(); } }
    };
    const schedule = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => { timer = undefined; void refresh(); }, Math.max(250, 2000-(Date.now()-lastRead)));
    };
    const onProfile = (event: Event) => {
      if ((event as CustomEvent).detail?.accountId === profileChecked) schedule();
    };
    window.addEventListener("dripz-profile-updated", onProfile);
    return () => { disposed=true; if(timer!==undefined)window.clearTimeout(timer); window.removeEventListener("dripz-profile-updated", onProfile); };
  }, [profileChecked, setupOpen, navScope]);
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupUsername, setSetupUsername] = useState<string>("");
  const [setupPfpPreview, setSetupPfpPreview] = useState<string>("");
  const [setupPfpUrl, setSetupPfpUrl] = useState<string>("");
  const [setupUploading, setSetupUploading] = useState(false);
  const [setupSaving, setSetupSaving] = useState(false);

  useEffect(() => {
    const open = (event: Event) => {
      const d = (event as CustomEvent).detail;
      if (!d || !["coinflip", "jackpot", "spin", "case"].includes(d.mode)) return;
      const params = new URLSearchParams({ tab: "verify", game: d.mode === "spin" ? "case" : d.mode });
      const input = String(d.input ?? "").trim();
      if (input) params.set("round", input);
      setOpen(false);
      navigate(`/fairness?${params.toString()}`);
    };
    window.addEventListener("dripz-open-verify", open);
    return () => window.removeEventListener("dripz-open-verify", open);
  }, [navigate]);
  // Resolve the on-chain profile only after the shared login succeeds.
  // A transport/decode error is not evidence that a profile is missing.
  useEffect(() => {
    let cancelled = false;
    setupTaskRef.current++;
    setupOperationRef.current = null;
    setRecoveryBusy(false);
    setProfileChecked(null);
    setProfileLoadError("");
    setSetupOpen(false);
    setSetupLoading(false);
    setSetupSaving(false);
    setSetupUploading(false);
    setPfpUrl("");
    setStoredProfileImage("");
    setNavUsername("");
    setSetupUsername("");
    setSetupPfpPreview("");
    setSetupPfpUrl("");
    if (!signedAccountId || !auth.verified || logoutInFlight.current) return;
    const expected = signedAccountId;
    const retrying = profileRetryPending.current;
    setSetupLoading(true);
    void (async () => {
      try {
        const prof = await getProfileDirect(connection, expected);
        if (cancelled || !currentScope(navScope)) return;
        const url = String(prof?.pfp_url || "");
        const uname = String(prof?.username || "");
        setStoredProfileImage(url);
        setPfpUrl(safeProfileImage(url));
        setNavUsername(uname);
        setProfileChecked(navScope);
        if (retrying) { profileRetryPending.current = false; notify.success("Profile data loaded successfully."); playSound("uiSuccess"); }
        if (!profileComplete(uname, url)) {
          setSetupUsername(uname.slice(0, 24));
          setSetupPfpPreview(safeProfileImage(url));
          setSetupPfpUrl(safeProfileImage(url));
          setSetupOpen(true);
        }
      } catch (e: unknown) {
        if (!cancelled && currentScope(navScope)) {
          setProfileLoadError("Could not load your profile. Try again.");
          if (retrying) { profileRetryPending.current = false; notify.error("Could not load your profile. Please retry."); playSound("uiError"); }
        }
      } finally {
        if (!cancelled && currentScope(navScope)) setSetupLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [signedAccountId, auth.verified, network, connection, profileRetry]);

  useEffect(() => {
    if (setupOpen) setOpen(false);
    if (setupOpen || notificationOpen) setStatsAccountId(null);
  }, [setupOpen, notificationOpen]);

  // Restore only the scroll styles owned by this modal, including on unmount.
  useEffect(() => {
    if (!setupOpen) return;
    const body = document.body, html = document.documentElement;
    const y = window.scrollY;
    const values = { overflow:"hidden", position:"fixed", top:`-${y}px`, width:"100%", left:"0", right:"0" } as const;
    type Key = keyof typeof values;
    const keys = Object.keys(values) as Key[];
    const before = keys.map(key => [key,body.style[key]] as const);
    const previousOverscroll = html.style.overscrollBehavior;
    keys.forEach(key => {body.style[key]=values[key];});
    html.style.overscrollBehavior = "none";
    return () => {
      const ownsPosition = body.style.position === values.position && body.style.top === values.top;
      before.forEach(([key,value]) => { if(body.style[key]===values[key])body.style[key]=value; });
      if(html.style.overscrollBehavior==="none")html.style.overscrollBehavior=previousOverscroll;
      if(ownsPosition)window.scrollTo(0,y);
    };
  }, [setupOpen]);

  function beginSetupOperation() {
    if (!currentScope(navScope) || !setupOpen || setupOperationRef.current) return null;
    const operation = {};
    setupOperationRef.current = operation;
    const task = setupTaskRef.current;
    return {
      current: () => currentScope(navScope) && setupTaskRef.current===task && setupOperationRef.current===operation,
      release: () => { if(setupOperationRef.current===operation)setupOperationRef.current=null; }
    };
  }

  // Handle avatar file selection through authenticated R2 upload.
  async function onSetupPfpFile(file: File | null) {
    if (!file || !auth.verified || !signedAccountId || setupUploading || setupSaving) return;
    const expected = signedAccountId;
    if (!file.type.startsWith("image/") || file.size > 5 * 1024 * 1024) { playSound("uiError"); notify.error("Choose an image up to 5 MB."); return; }

    const operation = beginSetupOperation(); if (!operation) return;
    const {current,release} = operation;
    setSetupUploading(true);
    try {
      const url = safeProfileImage(await uploadProfileImage(file, "avatar", expected, current));
      if (!current()) return;
      if (!url || new TextEncoder().encode(url).length > 200) throw Error("Invalid image URL");
      setSetupPfpUrl(url);
      setSetupPfpPreview(url);
      playSound("uiSuccess");
      notify.success("Photo uploaded. Save your profile to apply it.");
    } catch (e: any) {
      if (current()) { playSound("uiError"); notify.error(e instanceof ImageUploadError ? e.message : "Failed to upload image. Please try again."); }
    } finally {
      if (current()) setSetupUploading(false);
      release();
    }
  }

  async function saveSetupProfile() {
    if (!auth.verified || setupSaving || setupUploading || !signedAccountId || !publicKey) return;
    const expected = signedAccountId;
    if (pendingSubmission(expected) || submissionInFlight(expected)) { notify.error("Check the previous transaction before saving."); return; }

    const u = (setupUsername || "").trim();
    if (u.length < 2) {
      playSound("uiError");
      notify.error("Username must be at least 2 characters.");
      return;
    }
    if (!/^[a-zA-Z0-9_-]{2,24}$/.test(u)) {
      playSound("uiError");
      notify.error("Use 2–24 letters, numbers, underscores or hyphens.");
      return;
    }

    const p = safeProfileImage(setupPfpUrl || "");
    if (!p || new TextEncoder().encode(p).length > 200) {
      playSound("uiError");
      notify.error("Please upload a profile picture.");
      return;
    }

    if (!signedAccountId) {
      playSound("uiError");
      notify.error("Wallet not connected.");
      return;
    }

    const operation = beginSetupOperation(); if (!operation) return;
    const {current,release} = operation;
    setSetupSaving(true);
    try {
      if (!publicKey) {
        throw new Error("Wallet not connected.");
      }

      const {tx} = await buildProfile(connection, publicKey, u, p);
      if (!current()) throw new Error("Wallet changed. Sign in again.");
      await sendChecked(connection, publicKey, tx, (transaction, rpc, options) => {
        if (!current() || activeWalletRef.current !== expected || rpc !== connection) throw new WalletContextChangedError("Wallet changed. Sign in again.");
        return sendTransaction(transaction, rpc, options);
      });
      if (!current()) return;

      // reflect immediately in navbar
      setStoredProfileImage(p);
      setPfpUrl(p);
      setNavUsername(u);
      setSetupOpen(false);
      playSound("uiSuccess");
      notify.success("On-chain profile saved successfully.");

      // ✅ Broadcast profile update so chat/other components can update instantly
      try {
        window.dispatchEvent(new CustomEvent("dripz-profile-updated", { detail: { accountId: signedAccountId, username: u, pfp_url: p } }));
      } catch {}
    } catch (e: any) {
      if (current()) { playSound("uiError"); if (e instanceof SubmissionUncertainError || pendingSubmission(expected)) { notify.error("Transaction status is uncertain. Check its status before retrying."); } else notify.error(/username.*(?:taken|reserved|already)|UsernameTaken|UsernameReserved/i.test(String(e?.message || "")) ? "Username already taken or reserved. Choose another username." : /reject|cancel|denied/i.test(String(e?.message || "")) ? "Wallet approval cancelled or rejected." : "Unable to confirm profile save. Check your wallet before retrying."); }
    } finally {
      if (current()) setSetupSaving(false);
      release();
    }
  }

  async function recoverSetup(manual = false) {
    if (!signedAccountId || submissionInFlight(signedAccountId)) return;
    const expected = signedAccountId;
    const operation = beginSetupOperation(); if (!operation) return;
    const {current,release} = operation;
    setRecoveryBusy(true);
    try {
      const previous = pendingSubmission(expected);
      const status = await checkPendingSubmission(connection, expected);
      if (!current()) return;
      if (status === "pending") {
        if (!manual || !previous || previous.signature) { notify.error("Transaction status is still unknown. Review wallet history."); return; }
        const latest = pendingSubmission(expected);
        if (!latest || latest.at !== previous.at || latest.signature || submissionInFlight(expected)) return;
        if (!window.confirm("Only continue if you have checked wallet history and confirmed no transaction was submitted. This cannot cancel an on-chain transaction. Clear this local review marker?")) return;
        if (!current() || submissionInFlight(expected) || pendingSubmission(expected)?.at !== previous.at || pendingSubmission(expected)?.signature !== null) return;
        acknowledgePendingSubmission(expected);
      }
      setProfileChecked(null);
      setProfileRetry(v=>v+1);
      notify.success(status === "confirmed" ? "Transaction confirmed. Checking your profile." : "Checking your current profile before retrying.");
    } catch { if(current())notify.error("Could not check transaction status. Please retry."); }
    finally { if(current())setRecoveryBusy(false); release(); }
  }

  // where to place the dropdown (fixed, relative to viewport)
  const [menuPos, setMenuPos] = useState<MenuPos>({ top: 0, left: 0, maxHeight: 480, width: 302 });
  const menuVisible = open && !!profileChecked && !setupOpen && !statsAccountId;
  useLayoutEffect(() => {
    if (!menuVisible) return;
    let frame = 0;
    const compute = () => {
      const btn = btnRef.current;
      if (!btn) return;
      const v = window.visualViewport;
      setMenuPos(menuPosition(btn.getBoundingClientRect(), {top:v?.offsetTop ?? 0,left:v?.offsetLeft ?? 0,width:v?.width ?? window.innerWidth,height:v?.height ?? window.innerHeight},menuRef.current?.scrollHeight || 500));
    };
    const schedule = () => { if(!frame)frame=requestAnimationFrame(()=>{frame=0;compute();}); };
    compute();
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({preventScroll:true});
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [menuVisible]);

  // close dropdown on outside click / ESC
  useEffect(() => {
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (!open) return;
      const t = e.target as Node | null;
      if (!t) return;

      const inMenu = menuRef.current?.contains(t);
      const inBtn = btnRef.current?.contains(t);
      if (!inMenu && !inBtn) setOpen(false);
    };

    const onKey = (e: KeyboardEvent) => {
      if (!open) return;
      if (e.key === "Escape") { setOpen(false); btnRef.current?.focus(); return; }
      if (!menuRef.current?.contains(document.activeElement) || !["ArrowUp","ArrowDown","Home","End"].includes(e.key)) return;
      const items = Array.from(menuRef.current.querySelectorAll<HTMLElement>('button:not(:disabled),a[href]'));
      if (!items.length) return;
      e.preventDefault();
      const at = items.indexOf(document.activeElement as HTMLElement);
      items[e.key==="Home"?0:e.key==="End"?items.length-1:e.key==="ArrowDown"?(at+1)%items.length:(at+items.length-1)%items.length].focus();
    };

    document.addEventListener("mousedown", onDown as any);
    document.addEventListener("touchstart", onDown as any, { passive: true });
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown as any);
      document.removeEventListener("touchstart", onDown as any);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /* =========================
     ✅ MATCH “JP” COLOR SCHEME
     ========================= */
  const JP = {
    bg: "#0c0c0c",
    card: "#0d0d0d",
    border: "#2d254b",
    softBorder: "rgba(149,122,255,0.22)",
    softBorder2: "rgba(149,122,255,0.28)",
    accentBg: "rgba(103, 65, 255, 0.14)",
    accentBg2: "rgba(103, 65, 255, 0.06)",
    accentText: "#cfc8ff",
    text: "#ffffff",
  };

  const navBtnBase: React.CSSProperties = {
    height: 38,
    borderRadius: 14,
    border: `1px solid ${JP.softBorder}`,
    background: JP.accentBg2,
    color: JP.text,
    fontWeight: 950,
    fontSize: 13,
    letterSpacing: "0.2px",
    padding: "0 10px",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    cursor: "pointer",
    userSelect: "none",
    boxShadow: "0 10px 18px rgba(0,0,0,0.18)",
    whiteSpace: "nowrap",
  };

  const navBtnPrimary: React.CSSProperties = {
    ...navBtnBase,
    border: `1px solid ${JP.softBorder2}`,
    background: "rgba(103, 65, 255, 0.52)",
    boxShadow: "0 12px 22px rgba(0,0,0,0.24)",
  };

  const dropdownStyle: React.CSSProperties = {
    position: "fixed",
    top: menuPos.top,
    left: menuPos.left,
    width: menuPos.width,
    maxWidth: "calc(100vw - 16px)",
    maxHeight: menuPos.maxHeight,
    overflowY: "auto",
    overscrollBehavior: "contain",
    WebkitOverflowScrolling: "touch",
    boxSizing: "border-box",
    borderRadius: 20,
    border: "1px solid rgba(153, 139, 255, 0.24)",
    background: "linear-gradient(155deg, rgba(24, 25, 53, .98), rgba(12, 15, 33, .99) 74%)",
    boxShadow: "0 28px 80px rgba(0, 0, 0, .66), 0 0 40px rgba(91, 66, 232, .12), inset 0 1px rgba(255,255,255,.09)",
    padding: 9,
    zIndex: 999999,
    color: "#f5f5ff",
    backdropFilter: "blur(24px)",
    WebkitBackdropFilter: "blur(24px)",
  };

  const dropdownItemStyle: React.CSSProperties = {
    width: "100%",
    boxSizing: "border-box",
    padding: "11px 12px",
    borderRadius: 12,
    border: "1px solid transparent",
    background: "transparent",
    color: "#e3e7fc",
    textDecoration: "none",
    fontSize: 13,
    fontWeight: 700,
    display: "flex",
    alignItems: "center",
    gap: 12,
    cursor: "pointer",
    textAlign: "left",
  };

  const weeklyLbDropdownBannerStyle: React.CSSProperties = {
    width: "100%",
    borderRadius: 14,
    overflow: "hidden",
    border: `1px solid ${JP.softBorder2}`,
    background: "rgba(103, 65, 255, 0.10)",
    boxShadow: "0 10px 24px rgba(0,0,0,0.25)",
    display: "block",
    cursor: "pointer",
  };

  const weeklyLbDesktopBannerStyle: React.CSSProperties = {
    width: 176,
    height: 34,
    borderRadius: 999,
    overflow: "hidden",
    border: "1px solid rgba(149, 122, 255, 0.40)",
    background: "rgba(103, 65, 255, 0.10)",
    boxShadow: "0 0 18px rgba(80, 190, 255, 0.14), inset 0 1px 0 rgba(255,255,255,0.08)",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flex: "0 0 auto",
    textDecoration: "none",
    transition: "transform 120ms ease, box-shadow 120ms ease, filter 120ms ease",
  };

  const verifyMiniBtn: React.CSSProperties = {
    height: 38,
    width: 44,
    borderRadius: 12,
    border: `1px solid ${JP.softBorder}`,
    background: "rgba(103, 65, 255, 0.06)",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    flex: "0 0 auto",
    boxShadow: "0 0 0 1px rgba(149, 122, 255, 0.10)",
    userSelect: "none",
  };

  const Chevron = ({ open }: { open: boolean }) => (
    <span
      aria-hidden="true"
      style={{
        display: "inline-block",
        transform: open ? "rotate(180deg)" : "rotate(0deg)",
        transition: "transform 140ms ease",
        fontSize: 12,
        opacity: 0.9,
        color: JP.accentText,
      }}
    >
      ▾
    </span>
  );

  function openMyStats() {
    if (!signedAccountId || !auth.verified || setupOpen || profileChecked !== signedAccountId) return;
    setOpen(false);
    setStatsAccountId(signedAccountId);
  }

  function closeMyStats() {
    playNavigationClick();
    setStatsAccountId(null);
    btnRef.current?.focus();
  }

  const setupDialogRef = useRef<HTMLDivElement>(null);
  const walletDialogRef = useRef<HTMLElement>(null);
  const loginDialogRef = useRef<HTMLElement>(null);
  const notificationDialogRef = useRef<HTMLElement>(null);
  const loginGateOpen = !!signedAccountId && mounted && (!auth.verified || profileChecked !== signedAccountId) && !setupOpen;
  useDialogFocus(setupOpen && mounted, setupDialogRef);
  useDialogFocus(walletPickerOpen && mounted && !signedAccountId, walletDialogRef);
  useDialogFocus(notificationOpen && mounted, notificationDialogRef);
  useDialogFocus(loginGateOpen, loginDialogRef);

  const dropdownNode =
    menuVisible && mounted
      ? createPortal(
          <div className="dripz-account-menu" data-dripz-weather-region="panel" onClickCapture={navigationClickCapture} ref={menuRef} style={dropdownStyle} role="menu" aria-label="Account menu">
          <SeasonalBackdrop mode="panel" />
            <div style={{ padding: "13px 12px 15px", borderRadius: 15, background: "radial-gradient(ellipse at 0% 0%,rgba(112,84,247,.26),transparent 80%),linear-gradient(125deg,rgba(43,47,94,.66),rgba(28,33,67,.42))", border: "1px solid rgba(167,151,255,.15)", marginBottom: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
                <button type="button" data-dripz-weather-surface="account-header" className="dripz-account-glass dripz-account-glass--avatar" role="menuitem" aria-label="View my player statistics" aria-haspopup="dialog"
                  onClick={openMyStats}
                  style={{ position: "relative", width: 47, height: 47, boxSizing: "border-box", borderRadius: 14, padding: 2, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", overflow: "visible", border: "1px solid rgba(148,163,184,0.22)", background: "rgba(255,255,255,0.03)", boxShadow: `0 0 0 3px rgba(${levelRgb},0.22), 0 14px 26px rgba(0,0,0,0.35)`, cursor: "pointer" }}>
                  {navLevel !== undefined && (
                    <span style={{ position: "absolute", right: -7, top: -9, height: 16, padding: "0 5px", borderRadius: 999, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 9, fontWeight: 950, lineHeight: "16px", whiteSpace: "nowrap", zIndex: 10, pointerEvents: "none", boxShadow: "0 12px 22px rgba(0,0,0,0.22)", backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)", color: levelColor, backgroundColor: `rgba(${levelRgb},0.14)`, border: `1px solid rgba(${levelRgb},0.32)` }}>Lvl {navLevel}</span>
                  )}
                  <img key={pfpUrl} src={pfpUrl || FALLBACK_AVATAR} alt="" draggable={false} referrerPolicy="no-referrer" style={{ width: "100%", height: "100%", display: "block", borderRadius: 12, objectFit: "cover", background: "rgba(0,0,0,0.22)" }} onError={(e) => { if (e.currentTarget.getAttribute("src") !== FALLBACK_AVATAR) e.currentTarget.src = FALLBACK_AVATAR; }} />
                </button>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ color: "#fff", fontSize: 13, fontWeight: 850, letterSpacing: ".01em" }}>{navUsername || "My account"}</div>
                  <div title={signedAccountId || ""} style={{ color: "#a9b5d8", fontSize: 11, marginTop: 4, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{signedAccountId}</div>
                </div>
                <span title="Connected" style={{ width: 9, height: 9, borderRadius: "50%", background: "#54e4b1", boxShadow: "0 0 12px rgba(84,228,177,.6)" }} />
              </div>
              <div style={{ marginTop: 12, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 10, color: "#8e9bc4", fontWeight: 750, letterSpacing: ".1em", textTransform: "uppercase" }}>{"Solana Mainnet"}</span>
                <span style={{ fontSize: 10, color: "#91f0cc", border: "1px solid rgba(82,221,170,.19)", borderRadius: 99, background: "rgba(56,182,137,.10)", padding: "4px 8px", fontWeight: 750 }}>● Connected</span>
              </div>
            </div>

            <div style={{ padding: "1px 9px 7px", color: "#8994bc", fontSize: 10, fontWeight: 850, letterSpacing: ".14em", textTransform: "uppercase" }}></div>
            {([
              { to: "/profile", key: "profile", label: "Profile", desc: "" },
              { to: "/transactions", key: "tx", label: "Transactions", desc: "" },
              { to: "/leaderboard", key: "lb", label: "Leaderboard", desc: "" },
              { to: "/dripztkn", key: "dripz", label: "$DRIPZ", desc: "" },
              { to: "/dailycase", key: "daily", label: "Daily Case", desc: "" },
            ] as const).map((item) => (
              <Link key={item.key} to={item.to} className="dripz-account-glass dripz-account-glass--row" style={dropdownItemStyle} onClick={() => setOpen(false)} role="menuitem">
                <span className="dripz-account-glass-icon" aria-hidden="true" style={{ width: 36, height: 36, flexShrink: 0, borderRadius: 11, display: "grid", placeItems: "center", color: "#c0adff", fontSize: 18, background: "rgba(118,95,211,.12)", border: "1px solid rgba(133,110,218,.16)", overflow: "hidden" }}>
                  <DripzNavIcon name={item.key} size={30} />
                </span>
                <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}><span>{item.label}</span><span style={{ fontSize: 10, color: "#8e9cbe", fontWeight: 500 }}>{item.desc}</span></span>
                <span className="dripz-account-glass-chevron" aria-hidden="true" style={{ color: "#7786b5", fontSize: 17 }}>›</span>
              </Link>
            ))}

            {isMobile ? (
              <Link to="/weeklylb" data-dripz-weather-surface="weekly-link" className="dripz-account-glass dripz-account-glass--banner" style={{ ...weeklyLbDropdownBannerStyle, margin: "10px 0 5px" }} onClick={() => setOpen(false)} role="menuitem" aria-label="Open Weekly Leaderboard" title="Weekly Leaderboard">
                <img src={WEEKLY_LB_BANNER_SRC} alt="Weekly Leaderboard" draggable={false} style={{ width: "100%", height: 58, objectFit: "cover", objectPosition: "center", display: "block" }} onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
              </Link>
            ) : null}

            <div style={{ height: 1, background: "linear-gradient(90deg,transparent,rgba(164,152,241,.19),transparent)", margin: "11px 5px" }} />
            <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
              <button type="button" className="dripz-account-glass dripz-account-glass--danger" style={{ ...dropdownItemStyle, flex: 1, color: "#ffabb3", background: "rgba(232,75,99,.045)", border: "1px solid rgba(242,110,129,.13)", justifyContent: "center", fontWeight: 750 }} onClick={handleLogout} role="menuitem"><span aria-hidden="true" style={{ fontSize: 18 }}>⎋</span> Disconnect</button>
              <button type="button" className="dripz-account-glass dripz-account-glass--mini" style={{ ...verifyMiniBtn, width: 48, height: "auto", minHeight: 46, position: "relative", background: notificationOpen ? "rgba(115,92,237,.24)" : "rgba(103,65,255,.09)" }} onClick={() => { setOpen(false); inbox.setPage(0); setNotificationOpen(true); }} title="Notifications" aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ""}`}>
                <DripzNavIcon name="bell" size={30} />
                {unreadCount > 0 && <span style={{ position: "absolute", top: -9, right: -7, minWidth: 19, height: 19, boxSizing: "border-box", padding: "0 5px", borderRadius: 999, display: "grid", placeItems: "center", fontSize: 11, fontWeight: 900, color: "#fff", background: "#e4344c", border: "2px solid #18172d", boxShadow: "0 3px 12px rgba(0,0,0,.4)" }}>{unreadCount > 99 ? "99+" : unreadCount}</span>}
              </button>
              <button type="button" className="dripz-account-glass dripz-account-glass--mini" style={{ ...verifyMiniBtn, width: 48, height: "auto", minHeight: 46, background: "rgba(103,65,255,.09)" }} onClick={() => { setOpen(false); navigate("/fairness?tab=verify"); }} title="Verify stored game outcome" aria-label="Verify stored game outcome">
                <DripzNavIcon name="verify" size={30} />
              </button>
            </div>
          </div>,
          document.body
        )
      : null;

  useEffect(() => {
    if (!notificationOpen) return;
    const onEscape = (e: KeyboardEvent) => { if (e.key === "Escape") setNotificationOpen(false); };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [notificationOpen]);

  const notificationNode = notificationOpen && mounted ? createPortal(
    <div onClickCapture={navigationClickCapture} onMouseDown={() => setNotificationOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 2147483000, background: "rgba(1,3,13,.73)", display: "flex", justifyContent: "center", alignItems: "center", padding: 14, boxSizing: "border-box" }}>
      <section onMouseDown={(e) => e.stopPropagation()} ref={notificationDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Notifications" style={{ width: "min(440px,100%)", maxHeight: "min(650px,88dvh)", overflow: "hidden", display: "flex", flexDirection: "column", borderRadius: 20, background: "#131321", border: "1px solid rgba(159,141,244,.30)", boxShadow: "0 24px 90px rgba(0,0,0,.75)", color: "#fff" }}>
        <header style={{ display: "flex", alignItems: "center", gap: 10, padding: "18px 19px", borderBottom: "1px solid rgba(156,140,224,.17)" }}>
          <strong style={{ fontSize: 16, flex: 1 }}>Notifications</strong>
          {unreadCount > 0 && <span style={{ borderRadius: 99, background: "#c92741", color: "white", padding: "3px 9px", fontWeight: 900, fontSize: 11 }}>{unreadCount} new</span>}
          <button aria-label="Close notifications" onClick={() => setNotificationOpen(false)} style={{ width: 30, height: 30, borderRadius: 9, border: "1px solid rgba(180,166,255,.2)", background: "rgba(255,255,255,.04)", color: "white", cursor: "pointer" }}>✕</button>
        </header>
        <div style={{ overflowY: "auto", minHeight: 0, padding: 13, display: "grid", alignContent: "start", gap: 10 }}>
          {inbox.error && <div role="alert" style={{ color: "#ffabb3", padding: 10, overflowWrap: "anywhere", fontSize: 12 }}>{inbox.error} <button type="button" disabled={!!notificationBusy} onClick={() => void inbox.refresh()} style={{ color: "#ded7ff", background: "rgba(114,85,244,.22)", border: "1px solid rgba(180,161,255,.35)", borderRadius: 8, padding: "5px 9px", cursor: "pointer" }}>Retry</button></div>}
          {!auth.verified && <p style={{ color: "#a6a4bf", padding: 14, margin: 0 }}>Sign in to view notifications.</p>}
          {auth.verified && notifications.length === 0 && !inbox.error && <p style={{ color: "#a6a4bf", padding: 14, margin: 0 }}>{inbox.loading ? "Loading notifications…" : "No notifications yet."}</p>}
          {notifications.map((item) => <article key={item.id} style={{ position: "relative", display: "grid", gridTemplateColumns: "44px minmax(0,1fr)", gap: 12, background: item.read ? "rgba(255,255,255,.025)" : "rgba(112,85,234,.14)", border: `1px solid ${item.read ? "rgba(172,157,241,.10)" : "rgba(172,157,241,.31)"}`, borderRadius: 15, padding: 13 }}>
            <NotificationArtwork title={item.title} imageUrl={item.image_url} />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7 }}><strong style={{ fontSize: 13 }}>{item.title}</strong>{!item.read && <i title="Unread" style={{ width: 7, height: 7, background: "#ec4058", borderRadius: "50%", flexShrink: 0 }} />}</div>
              <p style={{ fontSize: 12, lineHeight: 1.55, color: "#c5c2d7", margin: "7px 0 0", overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{item.body}</p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12, alignItems: "center" }}>
                {!item.read && <button type="button" disabled={!!notificationBusy} onClick={() => markNotificationRead(item.id)} style={{ padding: "7px 12px", borderRadius: 99, color: "#ded7ff", background: "rgba(114,85,244,.22)", border: "1px solid rgba(180,161,255,.35)", fontSize: 11, fontWeight: 800, cursor: notificationBusy ? "wait" : "pointer" }}>Mark as read</button>}
                <button type="button" disabled={!!notificationBusy} onClick={() => deleteNotification(item.id)} aria-label={`Delete ${item.title} for me`} style={{ padding: "7px 12px", borderRadius: 99, color: "#ffabb3", background: "rgba(232,75,99,.07)", border: "1px solid rgba(242,110,129,.25)", fontSize: 11, fontWeight: 800, cursor: notificationBusy ? "wait" : "pointer" }}>Delete</button>
                {notificationBusy === item.id && <span role="status" style={{ fontSize: 11, color: "#a6a4bf" }}>Saving…</span>}
              </div>
            </div>
          </article>)}
          {inbox.totalCount > NOTIFICATION_PAGE_SIZE && <div style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "center", padding: 8, fontSize: 12 }}>
            <button type="button" disabled={inbox.page === 0 || !!notificationBusy || inbox.loading} onClick={() => inbox.setPage(inbox.page - 1)} style={{ color: "#ded7ff", background: "#27223d", border: 0, borderRadius: 8, padding: "7px 10px" }}>Previous</button>
            <span>{inbox.page + 1} / {Math.max(1, Math.ceil(inbox.totalCount / NOTIFICATION_PAGE_SIZE))}</span>
            <button type="button" disabled={(inbox.page + 1) * NOTIFICATION_PAGE_SIZE >= inbox.totalCount || !!notificationBusy || inbox.loading} onClick={() => inbox.setPage(inbox.page + 1)} style={{ color: "#ded7ff", background: "#27223d", border: 0, borderRadius: 8, padding: "7px 10px" }}>Next</button>
          </div>}
        </div>
      </section>
    </div>, document.body
  ) : null;

  // ✅ Setup modal portal (forced for new users) — recolored to JP scheme
  const setupNode =
    setupOpen && mounted
      ? createPortal(
          <div onClickCapture={navigationClickCapture}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 9999999,
              background: "rgba(0,0,0,0.66)",
              backdropFilter: "blur(10px)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 14,
            }}
          >
            <div
              style={{
                width: "min(520px, 92vw)",
                borderRadius: 18,
                border: `1px solid ${JP.border}`,
                background: JP.bg,
                boxShadow: "0 30px 80px rgba(0,0,0,0.70)",
                overflow: "auto",
                maxHeight: "calc(100dvh - 28px)",
              }}
              role="dialog"
              aria-modal="true"
              ref={setupDialogRef}
              tabIndex={-1}
              aria-label="Set up your profile"
            >
              <div
                style={{
                  padding: 14,
                  borderBottom: `1px solid ${JP.border}`,
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "nowrap",
                  minWidth: 0,
                  background:
                    "radial-gradient(700px 220px at 25% 0%, rgba(103,65,255,.22), transparent 55%), linear-gradient(180deg, rgba(255,255,255,0.04), rgba(255,255,255,0.00))",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 950, fontSize: 14, color: JP.text }}>Finish setup</div>
                  <div
                    style={{
                      fontSize: 12,
                      color: JP.accentText,
                      opacity: 0.8,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      maxWidth: "min(360px, 60vw)",
                      fontWeight: 850,
                    }}
                  >
                    New users must set a username and profile picture.
                  </div>
                </div>

                {/* mobile-safe logout button */}
                <button
                  onClick={handleLogout}
                  style={{
                    height: 34,
                    minHeight: 34,
                    borderRadius: 12,
                    border: "1px solid rgba(248,113,113,0.35)",
                    background: "rgba(248,113,113,0.10)",
                    color: "#fecaca",
                    fontWeight: 950,
                    padding: "0 12px",
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                    whiteSpace: "nowrap",
                    flex: "0 0 auto",
                    lineHeight: 1,
                    userSelect: "none",
                    WebkitTapHighlightColor: "transparent",
                  }}
                  title="Logout"
                >
                  <span aria-hidden="true" style={{ opacity: 0.9 }}>
                    ⎋
                  </span>
                  <span style={{ whiteSpace: "nowrap" }}>Logout</span>
                </button>
              </div>

              <div style={{ padding: 14 }}>

                <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                  <div style={{ width: 86, flexShrink: 0 }}>
                    <div
                      style={{
                        width: 86,
                        height: 86,
                        borderRadius: 18,
                        overflow: "hidden",
                        border: `1px solid ${JP.softBorder}`,
                        background: "rgba(0,0,0,0.35)",
                        boxShadow: "0 18px 40px rgba(0,0,0,0.45)",
                      }}
                    >
                      <img
                        src={setupPfpPreview || setupPfpUrl || pfpUrl || FALLBACK_AVATAR}
                        alt="pfp preview"
                        referrerPolicy="no-referrer"
                        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                        onError={(e) => {
                          if (e.currentTarget.getAttribute("src") !== FALLBACK_AVATAR) e.currentTarget.src = FALLBACK_AVATAR;
                        }}
                      />
                    </div>
                  </div>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 900, color: JP.accentText, opacity: 0.8, marginBottom: 6 }}>
                      Username
                    </div>

                    <input
                      value={setupUsername}
                      onChange={(e) => setSetupUsername(e.target.value.slice(0, 24))}
                      placeholder="Choose a username"
                      aria-label="Username"
                      autoComplete="off"
                      style={{
                        width: "100%",
                        height: 42,
                        borderRadius: 14,
                        border: `1px solid ${JP.softBorder}`,
                        background: "rgba(103, 65, 255, 0.06)",
                        color: "#fff",
                        padding: "0 12px",
                        outline: "none",
                        fontSize: 16,
                        fontWeight: 900,
                      }}
                      disabled={setupLoading || setupSaving}
                    />

                    <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
                      <label
                        tabIndex={setupUploading || setupSaving ? -1 : 0}
                        role="button"
                        aria-disabled={setupUploading || setupSaving}
                        onKeyDown={e => { if ((e.key === "Enter" || e.key === " ") && !setupUploading && !setupSaving) { e.preventDefault(); e.currentTarget.querySelector("input")?.click(); } }}
                        style={{
                          height: 38,
                          borderRadius: 14,
                          border: `1px solid ${JP.softBorder}`,
                          background: "rgba(103, 65, 255, 0.06)",
                          color: "#fff",
                          fontWeight: 950,
                          fontSize: 13,
                          padding: "0 12px",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: setupUploading || setupSaving ? "not-allowed" : "pointer",
                          opacity: setupUploading || setupSaving ? 0.7 : 1,
                          userSelect: "none",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {setupUploading ? "Uploading…" : "Upload PFP"}
                        <input
                          type="file"
                          accept="image/*"
                          hidden
                          disabled={setupUploading || setupSaving || recoveryBusy}
                          onChange={(e) => { const file=e.target.files?.[0]??null; e.target.value=""; void onSetupPfpFile(file); }}
                        />
                      </label>

                      <button
                        onClick={saveSetupProfile}
                        disabled={setupSaving || setupUploading || setupLoading || recoveryBusy || submissionBusy || !!previousSubmission}
                        style={{
                          height: 38,
                          borderRadius: 14,
                          border: `1px solid ${JP.softBorder2}`,
                          background: "rgba(103, 65, 255, 0.52)",
                          color: "#fff",
                          fontWeight: 950,
                          fontSize: 13,
                          padding: "0 12px",
                          cursor: setupSaving || setupUploading || setupLoading ? "not-allowed" : "pointer",
                          opacity: setupSaving || setupUploading || setupLoading ? 0.75 : 1,
                          boxShadow: "0 12px 22px rgba(0,0,0,0.24)",
                          whiteSpace: "nowrap",
                        }}
                        title="Save profile"
                      >
                        {setupSaving ? "Saving…" : "Save"}
                      </button>
                    </div>

                    {(previousSubmission || submissionBusy) && <div role="status" style={{ marginTop: 10, display: "grid", gap: 8, color: JP.accentText, fontSize: 12 }}>
                      <span>{submissionBusy ? "Transaction in progress…" : "A previous transaction needs review."}</span>
                      <button type="button" style={navBtnBase} disabled={recoveryBusy || submissionBusy} onClick={() => void recoverSetup()}>{recoveryBusy ? "Checking…" : "Check transaction status"}</button>
                      {signedAccountId && <a href={`https://explorer.solana.com/address/${signedAccountId}`} target="_blank" rel="noopener noreferrer" style={{color:JP.accentText}}>Review wallet history</a>}
                      {previousSubmission?.signature === null && <button type="button" style={navBtnBase} disabled={recoveryBusy || submissionBusy} onClick={() => void recoverSetup(true)}>Clear unconfirmed local marker</button>}
                    </div>}
                    <div style={{ marginTop: 10, fontSize: 12, color: JP.accentText, opacity: 0.7, lineHeight: 1.35, fontWeight: 850 }}>
                      Username: 2–24 letters, numbers, underscores or hyphens. Saving requires a Solana transaction.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  const walletPickerNode = walletPickerOpen && mounted && !signedAccountId
    ? createPortal(
        <div onClickCapture={navigationClickCapture}
          className="dripz-wallet-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) { closeWalletPicker(); }
          }}
        >
          <section
            className="dripz-wallet-dialog"
            ref={walletDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="dripz-wallet-title"
          >
            <div className="dripz-wallet-accent" style={{ pointerEvents: "none" }} aria-hidden="true" />
            <button
              type="button"
              className="dripz-wallet-close"
              onClick={() => { closeWalletPicker(); }}
              aria-label="Close wallet connection"
              title="Close"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" /></svg>
            </button>

            <div className="dripz-wallet-hero" style={{ pointerEvents: "none" }}>
              <div className="dripz-wallet-orbit" aria-hidden="true">
                <span className="dripz-wallet-orbit-ring" />
                <span className="dripz-wallet-orbit-ring second" />
                <span className="dripz-wallet-logo"><img src={FALLBACK_AVATAR} alt="" /></span>
              </div>
              <h2 id="dripz-wallet-title" className="dripz-wallet-visually-hidden">
                {loginStep === "network" ? "Select a network" : "Select a Solana wallet"}
              </h2>
            </div>


            {loginStep === "network" ? (
              <div className="dripz-wallet-options dripz-network-options" style={{ position: "relative", zIndex: 2, pointerEvents: "auto" }}>
                <button type="button" className="dripz-wallet-option primary dripz-network-active" style={{ pointerEvents: "auto", cursor: "pointer" }} onClick={() => { setLoginStep("solana"); }}>
                  <span className="dripz-network-symbol solana" aria-hidden="true"><WalletArt names={["solana", "sol", "solana-logo"]} fallback="◎" /></span>
                  <span className="dripz-wallet-option-text"><strong>Solana</strong></span>
                  <span className="dripz-wallet-arrow" aria-hidden="true">→</span>
                </button>
              </div>
            ) : (
              <div className="dripz-wallet-options" style={{ position: "relative", zIndex: 2, pointerEvents: "auto" }}>
                {wallets.filter(w => ["Phantom", "Solflare"].includes(String(w.adapter.name))).map(w => {
                  const name = String(w.adapter.name);
                  const busy = connecting || !!pendingWalletName;
                  return <button key={name} type="button" className="dripz-wallet-option primary" style={{ pointerEvents: "auto", cursor: busy ? "wait" : "pointer" }} disabled={busy} onClick={() => chooseWallet(name)}>
                    <span className="dripz-wallet-brand-icon" aria-hidden="true"><img className="dripz-wallet-art-img" src={w.adapter.icon} alt="" /></span>
                    <span className="dripz-wallet-option-text"><strong>{name}</strong>{w.readyState === WalletReadyState.NotDetected ? <small>Not detected</small> : null}</span>
                    <span className="dripz-wallet-arrow" aria-hidden="true">{pendingWalletName === name ? "···" : "→"}</span>
                  </button>;
                })}
                <div style={{ display: "flex", justifyContent: "center", gap: 8, marginTop: 10 }}>
                  {(["mainnet-beta"] as const).map(n => <button key={n} type="button" disabled={connecting || !!pendingWalletName} onClick={() => setNetwork(n)} style={{ ...navBtnBase, background: n === network ? JP.accentBg : "transparent" }}>{"Mainnet"}</button>)}
                </div>
                <button className="dripz-wallet-back" type="button" disabled={connecting || !!pendingWalletName} onClick={() => { closeWalletPicker(); beginLoginFeedback(); showStandardWalletModal(true); }}>Use standard wallet selector</button>
                <button className="dripz-wallet-back" type="button" disabled={connecting || !!pendingWalletName} onClick={() => { setLoginStep("network"); }}>← Back to networks</button>
              </div>
            )}
            <div className={`dripz-wallet-footer ${loginStep === "network" ? "network-step" : "wallet-step"}`}>
  {/* Responsible Gambling Notice */}
  <div className="dripz-responsible-notice">
    <span className="dripz-age-badge">18+</span>
    <span>Play responsibly. Stay within your limits.</span>
  </div>

  {/* Wallet Security Notice */}
  <div className="dripz-wallet-security">
    <span className="dripz-wallet-shield" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 22s8-3.7 8-10V5l-8-3-8 3v7c0 6.3 8 10 8 10Z" />
        <path d="m9 12 2 2 4-4" />
      </svg>
    </span>
    <span>Dripz never asks for your seed phrase or private keys.</span>
  </div>

</div>
          </section>
        </div>,
        document.body
      )
    : null;

  const loginGate = loginGateOpen
    ? createPortal(
      <div onClickCapture={navigationClickCapture} className="dripz-wallet-overlay" style={{ zIndex: 9999998 }}>
        <section ref={loginDialogRef} tabIndex={-1} className="dripz-wallet-dialog" role="dialog" aria-modal="true" aria-labelledby="dripz-login-status-title">
          <div className="dripz-wallet-accent" style={{ pointerEvents: "none" }} aria-hidden="true" />
          <div style={{ position: "relative", zIndex: 2, padding: 20, textAlign: "center", color: "#fff" }}>
            <img src={FALLBACK_AVATAR} alt="" style={{ width: 56, height: 56, borderRadius: 16, marginBottom: 12 }} />
            <h2 id="dripz-login-status-title" style={{ fontSize: 20, fontWeight: 900 }}>Sign in to Dripz</h2>
            <p style={{ fontSize: 13, color: JP.accentText, overflowWrap: "anywhere" }}>
              {!auth.verified ? (auth.busy || !auth.ready ? "Checking your session or waiting for your wallet signature…" : "Sign a free message to verify your wallet and unlock chat.") : "Checking your on-chain profile…"}
            </p>
            {(auth.error || profileLoadError) && <p role="status" style={{ fontSize: 13, color: JP.accentText, overflowWrap: "anywhere" }}>{!auth.verified ? "Sign-in incomplete. Retry or disconnect." : profileLoadError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap", marginTop: 12 }}>
              {!auth.verified && auth.ready && !auth.busy && <button type="button" style={navBtnPrimary} onClick={retryLogin}>Sign in / Retry</button>}
              {auth.verified && !!profileLoadError && !setupLoading && <button type="button" style={navBtnPrimary} onClick={() => { if (!profileRetryPending.current) { profileRetryPending.current = true; setProfileRetry(v => v + 1); } }}>Retry profile</button>}
              <button type="button" style={navBtnBase} onClick={() => void handleLogout()}>Disconnect</button>
            </div>
            <p style={{ fontSize: 11, opacity: .7, marginTop: 14 }}>No SOL is spent by signing in. New profiles require a separate on-chain transaction.</p>
          </div>
        </section>
      </div>, document.body) : null;

  const showSocial = true;

  return (
    <>
      {/* ✅ tighter spacing + prettier pill + pull first game left a bit */}
      <style>{`
        .dripz-account-menu :focus-visible, .dripz-wallet-dialog :focus-visible { outline: 2px solid #b2a2ff; outline-offset: 2px; }
        /* Social icons: a soft silver backlight and a floating glass
           reflection ring below the artwork. No top-down beam. */
        .dripz-social-spotlights {
          display: contents;
          --social-halo-strength: .95;
          --social-halo-speed: 300ms;
        }
        .dripz-social-spotlights > * {
          overflow: visible !important;
        }
        .dripz-social-spotlights :is(a, button, [role="link"]) {
          position: relative;
          isolation: isolate;
          overflow: visible !important;
          --social-light-on: 0;
          --social-light-scale: .84;
        }
        .dripz-social-spotlights :is(a, button, [role="link"])::before,
        .dripz-social-spotlights :is(a, button, [role="link"])::after {
          content: "";
          position: absolute;
          z-index: -1;
          pointer-events: none;
          opacity: var(--social-light-on);
          transition: opacity var(--social-halo-speed) ease,
                      transform var(--social-halo-speed) cubic-bezier(.2,.75,.25,1);
        }
        /* A broad, neutral-white circular halo behind the icon. */
        .dripz-social-spotlights :is(a, button, [role="link"])::before {
          inset: -12px -13px;
          border-radius: 50%;
          background: radial-gradient(ellipse at center,
            rgba(255,255,255,.34) 0%,
            rgba(255,255,255,.23) 24%,
            rgba(255,255,255,.10) 48%,
            rgba(255,255,255,.025) 67%,
            transparent 77%);
          filter: blur(3px);
          transform: scale(var(--social-light-scale));
        }
        /* An illuminated circular glass platform, seen as an ellipse.
           Its darker center acts as the icon's contact shadow. */
        .dripz-social-spotlights :is(a, button, [role="link"])::after {
          left: 50%;
          bottom: -6px;
          width: max(27px, 91%);
          height: 10px;
          border-radius: 50%;
          background:
            radial-gradient(ellipse at center,
              rgba(0,0,0,.63) 0%,
              rgba(0,0,0,.38) 25%,
              rgba(255,255,255,.07) 44%,
              rgba(255,255,255,.53) 59%,
              rgba(255,255,255,.22) 70%,
              rgba(255,255,255,.04) 85%,
              transparent 100%),
            radial-gradient(ellipse at center,
              rgba(255,255,255,.18), transparent 75%);
          box-shadow: 0 2px 8px rgba(255,255,255,.12);
          transform: translateX(-50%) scale(var(--social-light-scale));
        }
        .dripz-social-spotlights :is(a, button, [role="link"]) :is(img, svg) {
          transition: filter var(--social-halo-speed) ease;
        }
        .dripz-social-spotlights :is(a, button, [role="link"]):focus-visible {
          --social-light-on: var(--social-halo-strength);
          --social-light-scale: 1;
          z-index: 1;
        }
        .dripz-social-spotlights :is(a, button, [role="link"]):focus-visible :is(img, svg) {
          filter: brightness(1.12)
                  drop-shadow(0 3px 3px rgba(0,0,0,.65))
                  drop-shadow(0 0 5px rgba(255,255,255,.22)) !important;
        }
        @media (hover: hover) {
          .dripz-social-spotlights :is(a, button, [role="link"]):hover {
            --social-light-on: var(--social-halo-strength);
            --social-light-scale: 1;
            z-index: 1;
          }
          .dripz-social-spotlights :is(a, button, [role="link"]):hover :is(img, svg) {
            filter: brightness(1.12)
                    drop-shadow(0 3px 3px rgba(0,0,0,.65))
                    drop-shadow(0 0 5px rgba(255,255,255,.22)) !important;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .dripz-social-spotlights :is(a, button, [role="link"])::before,
          .dripz-social-spotlights :is(a, button, [role="link"])::after,
          .dripz-social-spotlights :is(a, button, [role="link"]) :is(img, svg) {
            transition: none !important;
          }
          .dripz-social-spotlights :is(a, button, [role="link"]) {
            --social-light-scale: 1 !important;
          }
        }

        /* Account dropdown: compositor-friendly glass hover. The gradient is
           always present on a layer; only its opacity and small transforms
           transition, avoiding abrupt gradient swaps and React hover renders. */
        .dripz-account-menu .dripz-account-glass {
          --glass-on: 0;
          --glass-lift: 0px;
          --glass-glint-scale: .72;
          --glass-chevron-x: 0px;
          --glass-intensity: 1;
          --glass-icon-light: transparent;
          --glass-edge: rgba(255, 255, 255, .22);
--glass-core: rgba(255, 255, 255, .12);
--glass-tint: rgba(255, 255, 255, .045);
--glass-glow: rgba(255, 255, 255, .04);
          position: relative;
          isolation: isolate;
          transform: translateY(var(--glass-lift));
          transition: transform 260ms cubic-bezier(.2,.75,.25,1);
          -webkit-tap-highlight-color: transparent;
        }
        .dripz-account-menu .dripz-account-glass::before {
          content: "";
          position: absolute;
          inset: 0;
          z-index: -1;
          pointer-events: none;
          border-radius: inherit;
          opacity: var(--glass-on);
          background:
            radial-gradient(ellipse at 13% -24%, rgba(222,203,255,.33), transparent 66%),
            linear-gradient(164deg, rgba(255,255,255,.12) 0%, transparent 34%),
            linear-gradient(108deg, var(--glass-core) 0%, var(--glass-tint) 62%, rgba(67,49,130,.16) 100%);
          box-shadow:
            inset 0 0 0 1px var(--glass-edge),
            inset 0 1px 0 rgba(236,222,255,.28),
            inset 0 -9px 20px rgba(39,20,91,.16),
            0 5px 18px var(--glass-glow);
          transition: opacity 270ms cubic-bezier(.2,.75,.25,1);
        }
        .dripz-account-menu .dripz-account-glass::after {
          content: "";
          position: absolute;
          z-index: 1;
          top: 1px;
          left: 13%;
          right: 13%;
          height: 1px;
          border-radius: 999px;
          pointer-events: none;
          opacity: var(--glass-on);
          transform: scaleX(var(--glass-glint-scale));
          background: linear-gradient(90deg, transparent, rgba(232,215,255,.8), transparent);
          transition: opacity 270ms cubic-bezier(.2,.75,.25,1),
                      transform 270ms cubic-bezier(.2,.75,.25,1);
        }
        .dripz-account-menu .dripz-account-glass-icon {
          filter: brightness(var(--glass-intensity));
          box-shadow: inset 0 1px rgba(255,255,255,.05), 0 0 15px var(--glass-icon-light);
          transition: filter 270ms ease, box-shadow 270ms ease;
        }
        .dripz-account-menu .dripz-account-glass-chevron {
          transform: translateX(var(--glass-chevron-x));
          filter: brightness(var(--glass-intensity));
          transition: transform 260ms cubic-bezier(.2,.75,.25,1), filter 260ms ease;
        }
        .dripz-account-menu .dripz-account-glass--mini > svg,
        .dripz-account-menu .dripz-account-glass--mini > img.dripz-nav-icon-img,
        .dripz-account-menu .dripz-account-glass--avatar > img,
        .dripz-account-menu .dripz-account-glass--banner > img {
          filter: brightness(var(--glass-intensity));
          transition: filter 260ms ease;
        }
        .dripz-account-menu .dripz-account-glass--avatar::before,
        .dripz-account-menu .dripz-account-glass--banner::before {
          /* Artwork fills these controls. Put the faint rim above the artwork,
             without clipping the avatar's level pill. */
          z-index: 1;
          background: transparent;
          box-shadow:
            inset 0 0 0 1px var(--glass-edge),
            inset 0 2px 10px rgba(200,165,255,.14),
            0 4px 15px var(--glass-glow);
        }
        .dripz-account-menu .dripz-account-glass--danger {
          --glass-edge: rgba(245,154,186,.36);
          --glass-core: rgba(140,64,157,.27);
          --glass-tint: rgba(193,77,133,.13);
        }
        .dripz-account-menu .dripz-account-glass:focus-visible {
          --glass-on: 1;
          --glass-lift: -1px;
          --glass-glint-scale: 1;
          --glass-chevron-x: 3px;
          --glass-intensity: 1.18;
          --glass-icon-light: rgba(167,118,255,.24);
          outline: 2px solid #c9adff;
          outline-offset: 1px;
        }
        @media (hover: hover) and (pointer: fine) {
          .dripz-account-menu .dripz-account-glass:not(:disabled):hover {
            --glass-on: 1;
            --glass-lift: -1px;
            --glass-glint-scale: 1;
            --glass-chevron-x: 3px;
            --glass-intensity: 1.18;
            --glass-icon-light: rgba(167,118,255,.24);
          }
        }
        .dripz-account-menu .dripz-account-glass:not(:disabled):active {
          transform: translateY(0) scale(.985);
          transition-duration: 120ms;
        }
        @media (prefers-reduced-motion: reduce) {
          .dripz-account-menu .dripz-account-glass,
          .dripz-account-menu .dripz-account-glass::before,
          .dripz-account-menu .dripz-account-glass::after,
          .dripz-account-menu .dripz-account-glass-icon,
          .dripz-account-menu .dripz-account-glass-chevron,
          .dripz-account-menu .dripz-account-glass--mini > svg,
          .dripz-account-menu .dripz-account-glass--mini > img.dripz-nav-icon-img,
          .dripz-account-menu .dripz-account-glass--avatar > img,
          .dripz-account-menu .dripz-account-glass--banner > img {
            transition: none !important;
            transform: none !important;
          }
        }

        .dripz-game-nav-pill{
          -webkit-overflow-scrolling: touch;
          overscroll-behavior-x: contain;
          touch-action: pan-x;
          scrollbar-width: none;
        }
        .dripz-game-nav-pill::-webkit-scrollbar{ height: 0px; }

        .dripz-game-nav-inner > *:first-child{
          margin-left: -6px;
        }

        .dripz-game-nav-inner a,
        .dripz-game-nav-inner button{
          margin-left: 0 !important;
          margin-right: 0 !important;
        }

        /* ✅ Dripz logo RGB-ish pulse (blue ⇄ purple) */
.dripzLogoGlow {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 14px; /* matches your nav vibe */
  padding: 4px;        /* glow padding */
}

.dripzLogoGlow::before {
  content: "";
  position: absolute;
  inset: -8px;                 /* how far glow extends */
  border-radius: 18px;
  background: radial-gradient(circle at 30% 30%, rgba(59,130,246,0.85), rgba(0,0,0,0) 60%),
              radial-gradient(circle at 70% 70%, rgba(168,85,247,0.85), rgba(0,0,0,0) 62%);
  filter: blur(10px);
  opacity: 0.55;
  transform: translateZ(0);
  animation: dripzLogoPulse 1.8s ease-in-out infinite;
  pointer-events: none;
}

.dripzLogoGlow::after {
  content: "";
  position: absolute;
  inset: -2px;
  border-radius: 16px;
  background: linear-gradient(90deg, rgba(59,130,246,0.35), rgba(168,85,247,0.35));
  opacity: 0.35;
  filter: blur(1px);
  animation: dripzLogoHue 2.4s ease-in-out infinite;
  pointer-events: none;
}

/* keep the actual image sharp above the glow */
.dripzLogoGlow img {
  position: relative;
  z-index: 1;
  border-radius: 10px;
  transform: translateZ(0);
}

/* pulse intensity + soft “breathing” */
@keyframes dripzLogoPulse {
  0%   { opacity: 0.35; filter: blur(12px); transform: scale(0.98); }
  50%  { opacity: 0.80; filter: blur(16px); transform: scale(1.04); }
  100% { opacity: 0.35; filter: blur(12px); transform: scale(0.98); }
}

/* subtle shift between blue/purple dominance */
@keyframes dripzLogoHue {
  0%   { opacity: 0.22; }
  50%  { opacity: 0.55; }
  100% { opacity: 0.22; }
}

/* optional: respect reduced motion */
@media (prefers-reduced-motion: reduce) {
  .dripzLogoGlow::before,
  .dripzLogoGlow::after {
    animation: none !important;
  }
}
/* ✅ Dripz wordmark: glass blue/purple gradient, NO glow */
.dripzWordmark{
  display: inline-block;
  white-space: nowrap;
  word-break: keep-all;
  overflow-wrap: normal;
  flex: 0 0 auto;

  font-weight: 950;
  letter-spacing: 0.6px;
  line-height: 1;
  padding: 0 2px;

  background: linear-gradient(
    90deg,
    #7dd3fc 0%,   /* ice blue */
    #38bdf8 20%,  /* cyan */
    #60a5fa 42%,  /* electric blue */
    #818cf8 62%,  /* indigo */
    #c084fc 82%,  /* purple */
    #f0abfc 100%  /* pink-purple highlight */
  );

  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;

  /* ✅ crisp legibility on dark bg without "glow" */
  -webkit-text-stroke: 0.55px rgba(0,0,0,0.60);
  text-shadow: 0 1px 0 rgba(0,0,0,0.70);
}
.dripzWordmarkContainer {
  display: inline-flex;
  align-items: center;
  gap: 6px; /* space between text and pill */
  position: relative;
  white-space: nowrap;
  flex-wrap: nowrap;
  flex: 0 0 auto;
  min-width: max-content;
}


@media (max-width: 991px){
  .dripzWordmarkContainer{
    display: inline-flex !important;
    align-items: center;
    gap: 5px;
    min-width: max-content;
    flex: 0 0 auto;
    flex-wrap: nowrap;
    white-space: nowrap;
  }

  .dripzWordmark{
    font-size: 17px;
    letter-spacing: 0.35px;
    white-space: nowrap;
    word-break: keep-all;
    overflow-wrap: normal;
    flex: 0 0 auto;
  }
}

/* Desktop Games: same floating glass-pill visual language as mobile,
   without moving or changing the mobile bottom navigation. */
@media (min-width: 992px) {
  .dripz-desktop-game-nav-shell {
    width: max-content;
    max-width: 100%;
    min-width: 0;
    margin-inline: auto;
  }
  .dripz-desktop-game-nav-pill {
    display: flex;
    align-items: center;
    justify-content: center;
    max-width: min(760px, 100%);
    min-height: 46px;
    padding: 6px 13px;
    border: 1px solid rgba(164, 138, 255, 0.35);
    border-radius: 999px;
    background:
      radial-gradient(circle at 18% 0%, rgba(103, 65, 255, 0.30), transparent 50%),
      rgba(15, 13, 25, 0.90);
    box-shadow: 0 9px 26px rgba(0, 0, 0, 0.34),
                inset 0 1px 0 rgba(255, 255, 255, 0.08);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    transition: border-color 180ms ease, box-shadow 180ms ease;
  }
  .dripz-desktop-game-nav-pill:hover {
    border-color: rgba(190, 169, 255, 0.60);
    box-shadow: 0 12px 32px rgba(61, 34, 136, 0.28),
                inset 0 1px 0 rgba(255, 255, 255, 0.10);
  }
  .dripz-desktop-game-nav-pill > .dripz-game-nav-inner {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    flex-wrap: nowrap;
    min-width: 0;
  }
}

/* ✅ Mobile-only bottom game nav pill. Desktop keeps the normal top/center games bar. */
.dripz-mobile-game-nav-shell{
  display: none;
}

@media (max-width: 991px){
  .dripz-mobile-game-nav-shell{
    position: fixed;
    left: 50%;
    bottom: max(14px, env(safe-area-inset-bottom));
    transform: translateX(-50%);
    /* Keep the games pill between the bottom chat + daily case buttons instead of touching them. */
    width: clamp(150px, calc(100vw - 188px), 360px);
    max-width: calc(100vw - 188px);
    z-index: 4999;
    display: block;
    pointer-events: none;
  }

  .dripz-mobile-game-nav-shell .dripz-game-nav-pill{
    width: 100%;
    max-width: 100%;
    pointer-events: auto;
    overflow-x: auto;
    overflow-y: hidden;
    white-space: nowrap;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-x: contain;
    touch-action: pan-x;
    scrollbar-width: none;
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid rgba(149, 122, 255, 0.28);
    background:
      radial-gradient(circle at 20% 0%, rgba(103,65,255,0.32), rgba(0,0,0,0) 45%),
      rgba(10,10,16,0.88);
    box-shadow:
      0 18px 36px rgba(0,0,0,0.44),
      inset 0 1px 0 rgba(255,255,255,0.06);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
  }

  .dripz-mobile-game-nav-shell .dripz-game-nav-pill::-webkit-scrollbar{
    height: 0;
  }

  .dripz-mobile-game-nav-shell .dripz-game-nav-inner{
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: nowrap;
    padding-right: 6px;
  }
}

      `}</style>

      <nav
        onClickCapture={navigationClickCapture}
        className="navbar navbar-expand-lg navbar-dark" data-dripz-weather-region="bar"
        style={{
          background: "rgba(0,0,0,0.65)",
          color: "#fff",
          borderBottom: `1px solid ${JP.border}`,
          backdropFilter: "blur(10px)",
          position: isMobile ? "relative" : "sticky",
          top: isMobile ? undefined : 0,
          zIndex: 5000,
        }}
      >
        <SeasonalBackdrop mode="bar" />
        <div
          className="container-fluid"
          style={{
            display: "grid",
            gridTemplateColumns: "auto minmax(0, 1fr) auto",
            alignItems: "center",
            gap: isMobile ? 10 : 14,
          }}
        >
          {/* LEFT: LOGO (+ hide Dripz text on mobile) */}
          <Link
            to="/"
            className="d-flex align-items-center gap-2 text-decoration-none"
            style={{
              color: "inherit",
              justifySelf: "start",
              minWidth: 0,
              maxWidth: isMobile ? "max-content" : undefined,
              flexWrap: "nowrap",
              whiteSpace: "nowrap",
            }}
            aria-label="Dripz Home"
          >
            <span className="dripzLogoGlow" aria-hidden="true">
  <img
    src={DripzLogo}
    alt="Dripz"
    width={30}
    height={24}
    className={styles.logo}
    style={{ filter: "none", mixBlendMode: "normal", opacity: 1 }}
    draggable={false}
  />
</span>


            <span className="dripzWordmarkContainer">
              <span className="dripzWordmark">Dripz</span>
            </span>


          </Link>

          {/* CENTER: GAMES — desktop only. Mobile renders as bottom-center pill below nav. */}
          <div
            style={{
              justifySelf: "center",
              width: "100%",
              minWidth: 0,
              display: "flex",
              justifyContent: "center",
            }}
          >
            {!isMobile ? (
              <div className="dripz-desktop-game-nav-shell" aria-label="Desktop game navigation">
                <div data-dripz-weather-surface="desktop-game-nav" className="dripz-desktop-game-nav-pill">
                  <div className="dripz-game-nav-inner">
                    <GameNav />
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* RIGHT: SOCIAL + AUTH */}
          <div className="d-flex align-items-center position-relative" style={{ justifySelf: "end", gap: isMobile ? 8 : 12 }}>
            {showSocial ? (
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: isMobile ? 10 : 12,
                  transform: isMobile ? "scale(0.95)" : "none",
                  transformOrigin: "right center",
                }}
              >
                {!isMobile ? (
                  <Link
                    to="/weeklylb"
                    style={weeklyLbDesktopBannerStyle}
                    aria-label="Open Weekly Leaderboard"
                    title="Weekly Leaderboard"
                    onMouseEnter={(e) => {
                      e.currentTarget.style.transform = "translateY(-1px)";
                      e.currentTarget.style.boxShadow =
                        "0 0 26px rgba(80, 190, 255, 0.24), inset 0 1px 0 rgba(255,255,255,0.10)";
                      e.currentTarget.style.filter = "brightness(1.05)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.transform = "translateY(0)";
                      e.currentTarget.style.boxShadow =
                        "0 0 18px rgba(80, 190, 255, 0.14), inset 0 1px 0 rgba(255,255,255,0.08)";
                      e.currentTarget.style.filter = "brightness(1)";
                    }}
                  >
                    <img
                      src={WEEKLY_LB_BANNER_SRC}
                      alt="Weekly Leaderboard"
                      draggable={false}
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        objectPosition: "center",
                        display: "block",
                      }}
                    />
                  </Link>
                ) : null}

                <div className="dripz-social-spotlights">
                  <SocialLinks />
                </div>
              </div>
            ) : null}


            {!signedAccountId && (
              <button style={navBtnPrimary} disabled={readOnlyMode} onClick={openWalletPicker}>
                {readOnlyMode ? "Read-only" : "Login"}
              </button>
            )}

            {signedAccountId && (
              <button
                ref={btnRef}
                style={{
                  ...navBtnBase,
                  padding: "0 10px",
                  gap: 10,
                  opacity: setupOpen ? 0.65 : 1,
                  cursor: setupOpen ? "not-allowed" : "pointer",
                }}
                onClick={() => {
                  if (setupOpen || !auth.verified || profileChecked !== signedAccountId) return;
                  setOpen((v) => !v);
                }}
                aria-haspopup="menu"
                aria-expanded={menuVisible}
                aria-label="Account menu"
                title={setupOpen ? "Finish setup first" : "Account menu"}
              >
                <span
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 999,
                    overflow: "hidden",
                    border: `1px solid ${JP.softBorder2}`,
                    background: "rgba(0,0,0,0.25)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flex: "0 0 auto",
                    boxShadow: "0 0 0 3px rgba(103,65,255,0.16)",
                  }}
                >
                  <img
                    src={pfpUrl || FALLBACK_AVATAR}
                    alt="pfp"
                    referrerPolicy="no-referrer"
                    draggable={false}
                    style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                    onError={(e) => {
                      if (e.currentTarget.getAttribute("src") !== FALLBACK_AVATAR) e.currentTarget.src = FALLBACK_AVATAR;
                    }}
                  />
                </span>

                <Chevron open={open} />
              </button>
            )}
          </div>
        </div>
      </nav>

      {isMobile ? (
        <div onClickCapture={navigationClickCapture} className="dripz-mobile-game-nav-shell" data-dripz-weather-region="bar" aria-label="Mobile game navigation">
          <SeasonalBackdrop mode="bar" />
          <div data-dripz-weather-surface="mobile-game-nav" className="dripz-game-nav-pill">
            <div className="dripz-game-nav-inner">
              <GameNav />
            </div>
          </div>
        </div>
      ) : null}

      {dropdownNode}
      {statsAccountId && statsAccountId === signedAccountId && auth.verified && profileChecked === signedAccountId && !setupOpen && !notificationOpen && (
        <PlayerProfilePopup
          accountId={statsAccountId}
          fallbackName={navUsername}
          fallbackAvatar={pfpUrl}
          fallbackLevel={navLevel}
          onClose={closeMyStats}
        />
      )}
      {notificationNode}
      {setupNode}
      {/* DRIPZ_GETTING_STARTED_V3 verified profile integration */}
      {signedAccountId && auth.verified && (
        <GettingStartedGuide
          key={network + ":" + signedAccountId}
          wallet={signedAccountId}
          network={network}
          username={navUsername}
          stage={profileChecked !== signedAccountId ? "unknown" : setupOpen ? "incomplete" : !setupLoading && !setupSaving && profileComplete(navUsername, storedProfileImage) ? "ready" : "unknown"}
          suspended={profileChecked !== signedAccountId || setupOpen || setupLoading || setupSaving || notificationOpen || walletPickerOpen || Boolean(statsAccountId) || open}
        />
      )}
      {walletPickerNode}
      {loginGate}
    </>
  );
};