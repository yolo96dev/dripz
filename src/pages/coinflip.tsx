import { watchDisplayAccounts } from "@/solana/liveRead";
import { GAMES, EMPTY, asBig, pda } from "@/solana/client";
import { gamesConfig, getLiveCoinflip, cachedRounds, invalidateRounds, profile as coreProfile, xp as coreXp, buildFlip, buildEnter, buildClaim, sendChecked, hasPrice } from "@/solana/actions";
"use client";

import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";


import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  Connection,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import { useDripzNetwork } from "@/components/navigation";
import PlayerProfilePopup from "@/components/PlayerProfilePopup";
import { normalizeWagerInput, parseWagerLamports, formatWagerLamports, safeProfileImage, freshness, ExpiringMap } from "@/lib/jackpotSafety";
import { coinflipDraftAmount, addCoinflipAmount, coinflipStatus, coinflipDeadlineMs, canJoinCoinflip, isWalletCancellation, currentSession } from "@/lib/coinflipSafety";
import { sharedSolPrice, type SolPrice } from "@/solana/sharedSolPrice";
import { pendingSubmission, submissionInFlight, checkPendingSubmission, acknowledgePendingSubmission, SUBMISSION_EVENT, WalletContextChangedError } from "@/solana/submissionRecovery";
import SolanaLogo from "@/assets/solana.png";
import BattleHeadsImg from "@/assets/battle.png";
import BattleTailsImg from "@/assets/battle2.png";
import LootboxBgImg from "@/assets/bg.png";
import FlippingBgImg from "@/assets/flippingbg.png";
import { playSound, unlockAudio, type SoundName } from "@/audio";
import { notify } from "../notifications/index";
import type { MouseEvent as ReactMouseEvent } from "react";

// coin images
import CoinHeads from "@/assets/dripzheads.png";
import CoinTails from "@/assets/dripztails.png";


const COINFLIP_PROGRAM_ID = GAMES.toBase58();
const BATTLE_HEADS_SRC = (BattleHeadsImg as any)?.src ?? (BattleHeadsImg as any);
const BATTLE_TAILS_SRC = (BattleTailsImg as any)?.src ?? (BattleTailsImg as any);
const LOOTBOX_BG_SRC = (LootboxBgImg as any)?.src ?? (LootboxBgImg as any);
const COINFLIP_CREATE_BG_SRC =
  (FlippingBgImg as any)?.src ?? (FlippingBgImg as any);
const SOLANA_ICON_SRC = (SolanaLogo as any)?.src ?? (SolanaLogo as any);

const LAMPORTS_PER_SOL_BIGINT = 1_000_000_000n;

function biLamports(s: any): bigint {
  try {
    if (typeof s === "bigint") return s;
    return BigInt(String(s ?? "0"));
  } catch {
    return 0n;
  }
}

// animation timing (KEEP SAME)
const START_DELAY_MS = 3000;
const COIN_REVEAL_MS = 160;
const ANIM_DURATION_MS = 2200;

// create preview coin
const CREATE_PREVIEW_ANIM_MS = 900;

// UI retention
const GAME_HIDE_MS = 90_000;

function lamportsToSol(lamports: string, decimals = 4): string {
  try {
    const value = biLamports(lamports);
    const negative = value < 0n;
    const abs = negative ? -value : value;
    const whole = abs / LAMPORTS_PER_SOL_BIGINT;
    const frac = (abs % LAMPORTS_PER_SOL_BIGINT)
      .toString()
      .padStart(9, "0")
      .slice(0, Math.max(0, Math.min(9, decimals)));
    const body = decimals > 0 ? `${whole}.${frac}` : whole.toString();
    return negative ? `-${body}` : body;
  } catch {
    return decimals > 0 ? `0.${"0".repeat(decimals)}` : "0";
  }
}

const RESERVED_BALANCE_LAMPORTS = (() => {
  try { return parseWagerLamports(String(import.meta.env.VITE_SOLANA_FEE_RESERVE_SOL || "0.002"),true); }
  catch { return 2_000_000n; }
})();
const LIVE_DATA_MAX_AGE = 25_000;
const PROFILE_TTL_MS = 5 * 60_000;
const MAX_REPLAYS = 100;

function formatUsableSolBalance(lamports: string) {
  try {
    const raw = biLamports(lamports || "0");
    const usable =
      raw > RESERVED_BALANCE_LAMPORTS
        ? raw - RESERVED_BALANCE_LAMPORTS
        : 0n;
    return lamportsToSol(usable.toString(), 4);
  } catch {
    return "0.0000";
  }
}

// Concurrency helper
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;

  const runners = new Array(Math.max(1, limit)).fill(0).map(async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      out[idx] = await worker(items[idx], idx);
    }
  });

  await Promise.all(runners);
  return out;
}

// --------------------------
// ✅ Micro-cache for get_game to avoid refetching same ids every scan tick
// --------------------------
type CacheEntry = { g: GameView | null; ts: number };

type Side = "Heads" | "Tails";
type GameStatus = "PENDING" | "EXPIRED" | "JOINED" | "LOCKED" | "FINALIZED" | "CANCELLED";

type GameView = {
  id: string;
  creator: string;
  joiner?: string;
  wager: string;
  pot?: string;
  status: GameStatus;

  creator_side?: Side;
  joiner_side?: Side;

  deadlineMs?: number;

  outcome?: Side;
  winner?: string;
  payout?: string;
  fee?: string;
  claimable?: boolean;
  createdAt?: number;
  settledAtMs?: number;
};

function formatWager(lamports: string) {
  return lamportsToSol(lamports, 9).replace(/0+$/, "").replace(/\.$/, "");
}

function oppositeSide(side: Side): Side {
  return side === "Heads" ? "Tails" : "Heads";
}

function coinFor(side: Side) {
  return side === "Heads" ? CoinHeads : CoinTails;
}

// The battle artwork always follows the original creator's selected side,
// never the current player's create-side selector or the winning result.
function battleFor(side: Side | undefined) {
  return side === "Tails" ? BATTLE_TAILS_SRC : BATTLE_HEADS_SRC;
}

function rotationForSide(side: Side) {
  return side === "Tails" ? 180 : 0;
}

function shortAcct(a: string) {
  const base = a.includes(".") ? a.split(".")[0] : a;
  return base.length > 14 ? `${base.slice(0, 14)}…` : base;
}

function newFlipView(key: PublicKey, r: any, me?: string | null): GameView {
  const creator = r.creator.toBase58(), joiner = r.entries[1]?.wallet.toBase58();
  const winner = r.state === 2 && !r.winner.equals(EMPTY) ? r.winner.toBase58() : undefined;
  const e = r.entries.find((x:any)=>x.wallet.toBase58()===me);
  if (![0,1].includes(r.side)) throw Error("Unsupported Coinflip side");
  const side: Side = r.side === 1 ? "Tails" : "Heads";
  const deadlineMs = coinflipDeadlineMs(asBig(r.deadline));
  if (r.state===2 && (![0,1].includes(r.outcome)||!joiner||!winner||winner!==(r.outcome===r.side?creator:joiner)))
    throw Error("Coinflip result data is inconsistent");
  return {id:key.toBase58(),creator,joiner,wager:r.wager.toString(),pot:r.pot.toString(),creator_side:side,joiner_side:joiner?oppositeSide(side):undefined,
    status:coinflipStatus(r.state,joiner,deadlineMs,Date.now()),deadlineMs,createdAt:Number(r.created),
    settledAtMs: r.state===2||r.state===3 ? Number(asBig(r.settledAt))*1000 : undefined,
    outcome:r.state===2?(r.outcome===1?"Tails":"Heads"):undefined,winner,payout:r.state===2?r.prize.toString():undefined,
    claimable:!!e&&!e.claimed&&(r.state===3||(r.state===2&&winner===me))};
}
function latestFirst(a:GameView,b:GameView){return (b.createdAt||0)-(a.createdAt||0);}
function isTerminalGame(g: GameView) { return g.status === "FINALIZED" || g.status === "CANCELLED"; }
function isMyActiveGame(g: GameView, wallet: string | null) {
  return !!wallet && (g.creator === wallet || g.joiner === wallet) && (!isTerminalGame(g) || g.claimable === true);
}
// A previously observed terminal account must not be resurrected by an older cached lobby snapshot.
function preferObservedGame(snapshot: GameView, observed?: GameView): GameView {
  if (!observed || !isTerminalGame(observed)) return snapshot;
  if (!isTerminalGame(snapshot)) return observed;
  // Claim completion is monotonic for a given wallet and round.
  if (snapshot.claimable && !observed.claimable) return observed;
  return snapshot;
}
function replayFromGame(g: GameView, now = Date.now()): ReplayEntry | null {
  const ts = g.settledAtMs;
  if (g.status !== "FINALIZED" || !g.outcome || !g.winner || !ts || !Number.isSafeInteger(ts) || ts <= 0 || ts>now+30_000 || now-ts >= GAME_HIDE_MS) return null;
  return {id:g.id, outcome:g.outcome, winner:g.winner, payoutLamports:String(g.payout??"0"), ts,
    creator:g.creator, joiner:g.joiner, wagerLamports:g.wager, creatorSide:g.creator_side};
}

/* --------------------------
   Replay cache (TTL)
   -------------------------- */
type ReplayEntry = {
  id: string;
  outcome: Side;
  winner: string;
  payoutLamports: string;
  ts: number;
  creator?: string;
  joiner?: string;
  wagerLamports?: string;
  creatorSide?: Side;
};

/* --------------------------
   Modal model
   -------------------------- */
type ModalMode = "create" | "game" | null;
type ModalAction = "create" | "join" | "watch" | "replay";

function initialsFromName(name: string) {
  const s = String(name || "").replace(/^@/, "").trim();
  if (!s) return "U";
  const parts = s.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0]?.slice(0, 2) || "U").toUpperCase();
}

/* --------------------------
   Level glow theme (tiered)
   -------------------------- */
function clampInt(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, Math.trunc(n)));
}
function levelHexColor(level: number): string {
  const lv = clampInt(level, 0, 100);
  if (lv >= 66) return "#ef4444";
  if (lv >= 41) return "#f59e0b";
  if (lv >= 26) return "#3b82f6";
  if (lv >= 10) return "#22c55e";
  return "#9ca3af";
}
function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}
function levelBadgeStyle(level: number) {
  const c = levelHexColor(level);
  return {
    color: c,
    backgroundColor: hexToRgba(c, 0.14),
    border: `1px solid ${hexToRgba(c, 0.32)}`,
  };
}

function levelPillStyle(level: number) {
  const c = levelHexColor(level);
  return {
    ...levelBadgeStyle(level),
    boxShadow: `0 0 14px ${hexToRgba(c, 0.35)}, 0 0 0 1px ${hexToRgba(c, 0.10)}`,
    backdropFilter: "blur(8px)",
    WebkitBackdropFilter: "blur(8px)",
  };
}

function levelTheme(lvl: number | null) {
  const n = Math.max(1, Number(lvl || 1));

  // ✅ Match site-wide palette (same as levelBadgeStyle)
  if (n >= 66) {
    return {
      border: "rgba(239,68,68,0.35)",
      glow: "rgba(239,68,68,0.35)",
      bg: "linear-gradient(180deg, rgba(239,68,68,0.22), rgba(0,0,0,0.00))",
      text: "#fecaca",
    };
  }

  if (n >= 41) {
    return {
      border: "rgba(245,158,11,0.35)",
      glow: "rgba(245,158,11,0.35)",
      bg: "linear-gradient(180deg, rgba(245,158,11,0.22), rgba(0,0,0,0.00))",
      text: "#fde68a",
    };
  }

  if (n >= 26) {
    return {
      border: "rgba(59,130,246,0.35)",
      glow: "rgba(59,130,246,0.35)",
      bg: "linear-gradient(180deg, rgba(59,130,246,0.22), rgba(0,0,0,0.00))",
      text: "#bfdbfe",
    };
  }

  if (n >= 10) {
    return {
      border: "rgba(34,197,94,0.35)",
      glow: "rgba(34,197,94,0.35)",
      bg: "linear-gradient(180deg, rgba(34,197,94,0.22), rgba(0,0,0,0.00))",
      text: "#bbf7d0",
    };
  }

  return {
    border: "rgba(148,163,184,0.25)",
    glow: "rgba(148,163,184,0.22)",
    bg: "linear-gradient(180deg, rgba(148,163,184,0.18), rgba(0,0,0,0.00))",
    text: "#e5e7eb",
  };
}



export default function CoinFlip() {
  const { connection } = useConnection();
  const { publicKey, connected } = useWallet();
  const { network } = useDripzNetwork();
  const session = useRef({connection, generation:0});
  if (session.current.connection !== connection) session.current = {connection, generation:session.current.generation+1};
  const context = useRef({connection, wallet: connected ? publicKey?.toBase58() ?? null : null, network});
  context.current={connection,wallet:connected ? publicKey?.toBase58() ?? null : null,network};
  return <CoinFlipSession key={`${session.current.generation}:${network}:${connected ? publicKey?.toBase58() ?? "guest" : "guest"}`} context={context} />;
}
function CoinFlipSession({context}:{context:{current:{connection:Connection;wallet:string|null;network:string}}}) {
  const { connection } = useConnection();
  const { publicKey, connected, sendTransaction } = useWallet();
  const { network } = useDripzNetwork();

  const activeAccountId = publicKey?.toBase58() ?? null;
  const loggedIn = connected && !!activeAccountId;
  const gameCache = useRef(new ExpiringMap<string,CacheEntry>(800,1500));
  const gameReads = useRef(new Map<string,Promise<GameView|null>>());
  const mountedRef = useRef(true);

  const expectedContext = {connection,wallet:loggedIn?activeAccountId:null,network};
  const stillCurrent = () => currentSession(expectedContext,context.current,mountedRef.current);
  const checkWallet = () => {
    if (!stillCurrent() || !loggedIn) throw new WalletContextChangedError("Wallet or connection changed. Try again.");
  };
  const actionLock = useRef(false);
  const [,setSubmissionTick] = useState(0);
  const [checkingPending,setCheckingPending] = useState(false);
  useEffect(() => {
    const update=()=>setSubmissionTick(v=>v+1);
    window.addEventListener(SUBMISSION_EVENT,update);
    window.addEventListener("storage",update);
    return ()=>{window.removeEventListener(SUBMISSION_EVENT,update);window.removeEventListener("storage",update);};
  },[]);
  const pending = activeAccountId ? pendingSubmission(activeAccountId) : null;
  const inFlight = !!activeAccountId && submissionInFlight(activeAccountId);
  const reviewingPending = !!pending && !inFlight;
  const submissionBlocked = !!pending || inFlight;
  function beginAction() {
    if (!stillCurrent()||!loggedIn||!activeAccountId||actionLock.current||submissionInFlight(activeAccountId)||pendingSubmission(activeAccountId)) return false;
    actionLock.current=true;
    setModalWorking(true);return true;
  }
  function endAction() {
    actionLock.current=false;
    if(stillCurrent())setModalWorking(false);
  }
  const gameCall = useCallback(async ({method,args={},lamports="0"}:{programId:string;method:string;args?:Record<string,any>;lamports?:string})=>{
    checkWallet();
    if(!publicKey)throw Error("Connect your Solana wallet first.");
    let tx:Transaction;let gameId:string;
    if(method==="create_game"){
      if(args.side!=="Heads"&&args.side!=="Tails")throw Error("Invalid Coinflip side.");
      tx=await buildFlip(connection,publicKey,BigInt(lamports),args.side==="Tails"?1:0,RESERVED_BALANCE_LAMPORTS);
      gameId=tx.instructions[0].keys[2].pubkey.toBase58();
    }else{
      const key=new PublicKey(String(args.game_id));gameId=key.toBase58();
      if(method==="join_game")tx=await buildEnter(connection,publicKey,key,BigInt(lamports),0,RESERVED_BALANCE_LAMPORTS);
      else if(method==="claim_game")tx=await buildClaim(connection,publicKey,key,0);
      else throw Error("Unsupported Coinflip action");
    }
    checkWallet();
    const signature=await sendChecked(connection,publicKey,tx,(transaction,c,opts)=>{checkWallet();return sendTransaction(transaction,c,opts);});
    gameReads.current.delete(gameId);gameCache.current.delete(gameId);roundRevision.current++;invalidateRounds(connection,0);
    if (stillCurrent()) {
      transactionSound("uiSuccess");
      if (method === "create_game") notify.success(`Coinflip created: ${formatWager(lamports)} SOL.`);
      else if (method === "join_game") notify.success(`Coinflip joined: ${formatWager(lamports)} SOL.`);
      else if (method === "claim_game") notify.success("Claim transaction confirmed.");
    }
    return {signature,gameId};
  },[connection,publicKey,sendTransaction,loggedIn,network]);

  const [paused, setPaused] = useState(true);
  const [minBet, setMinBet] = useState("0");
  const [maxBet, setMaxBet] = useState("0");
  const [balance, setBalance] = useState("0");
  const [priceSnapshot,setPriceSnapshot] = useState<SolPrice|null>(null);
  const [configAt,setConfigAt] = useState(0);
  const [lobbyAt,setLobbyAt] = useState(0);
  const [balanceAt,setBalanceAt] = useState(0);
  const [modalReadAt,setModalReadAt] = useState(0);
  const [limitsInfoOpen, setLimitsInfoOpen] = useState(false);

  useEffect(() => {
    if (!limitsInfoOpen) return;

    const closeLimitsOnPageClick = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) {
        setLimitsInfoOpen(false);
        return;
      }

      // Keep the initial ? click from instantly closing the popup.
      // Any click outside this small limits area closes it.
      if (target.closest(".cfLimitInfoWrap")) return;
      setLimitsInfoOpen(false);
    };

    const closeLimitsOnEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLimitsInfoOpen(false);
    };

    document.addEventListener("pointerdown", closeLimitsOnPageClick, true);
    document.addEventListener("keydown", closeLimitsOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeLimitsOnPageClick, true);
      document.removeEventListener("keydown", closeLimitsOnEscape, true);
    };
  }, [limitsInfoOpen]);
  const [profileModalAccountId, setProfileModalAccountId] = useState<string | null>(null);
  function openProfileModal(accountId: string) {
    try { setProfileModalAccountId(new PublicKey(accountId).toBase58()); } catch { /* invalid identity */ }
  }

  // Session-bound, bounded identity caches; never trust arbitrary stored image URLs.
  const profileCache=useRef(new ExpiringMap<string,{name:string;pfp:string}|null>(600,PROFILE_TTL_MS,30_000));
  const levelCache=useRef(new ExpiringMap<string,number|null>(600,PROFILE_TTL_MS,30_000));
  const failedImages=useRef(new ExpiringMap<string,true>(600,30_000));
  const profileInFlightRef=useRef(new Map<string,Promise<void>>());
  const levelInFlightRef=useRef(new Map<string,Promise<void>>());
  const [,setIdentityVersion]=useState(0);
  const identityChanged=()=>{if(stillCurrent())setIdentityVersion(v=>v+1);};
  function displayName(accountId:string) { return profileCache.current.get(accountId)?.name || shortAcct(accountId); }
  function pfpUrl(accountId:string) {
    const url=profileCache.current.get(accountId)?.pfp;
    return url&&!failedImages.current.has(url)?url:null;
  }
  function levelOf(accountId:string) {return levelCache.current.get(accountId)??null;}
  useEffect(()=>{
    const updated=(event:Event)=>{
      const detail=(event as CustomEvent<any>).detail;
      let id:string;try{id=new PublicKey(String(detail?.accountId||"")).toBase58();}catch{return;}
      // Invalidate any outstanding older response and use a new program read.
      profileInFlightRef.current.delete(id);profileCache.current.delete(id);identityChanged();
      void resolveProfile(id);
    };
    window.addEventListener("dripz-profile-updated",updated);
    return ()=>window.removeEventListener("dripz-profile-updated",updated);
  },[]);
  async function resolveProfile(id:string,forceFresh=false) {
    if(!id||!stillCurrent()||(!forceFresh&&profileCache.current.has(id)))return;
    const old=profileInFlightRef.current.get(id);if(old)return old;
    const promise:Promise<void>=Promise.resolve().then(async()=>{
      try {
        const prof=await coreProfile(connection,id);
        if(!stillCurrent()||profileInFlightRef.current.get(id)!==promise)return;
        profileCache.current.set(id,prof?{name:String(prof.username||"").trim().slice(0,32),pfp:safeProfileImage(String(prof.pfp_url||""))}:null);
        identityChanged();
      }catch{
        if(stillCurrent()&&profileInFlightRef.current.get(id)===promise&&!profileCache.current.has(id)){profileCache.current.set(id,null);identityChanged();}
      }finally{if(profileInFlightRef.current.get(id)===promise)profileInFlightRef.current.delete(id);}
    });
    profileInFlightRef.current.set(id,promise);return promise;
  }
  async function resolveLevel(id:string,forceFresh=false) {
    if(!id||!stillCurrent()||(!forceFresh&&levelCache.current.has(id)))return;
    const old=levelInFlightRef.current.get(id);if(old)return old;
    const promise:Promise<void>=Promise.resolve().then(async()=>{
      try{
        const x=await coreXp(connection,id);
        if(!stillCurrent()||levelInFlightRef.current.get(id)!==promise)return;
        const lvl=Number(x.level);
        levelCache.current.set(id,Number.isInteger(lvl)&&lvl>=1&&lvl<=100?lvl:null);identityChanged();
      }catch{if(stillCurrent()&&levelInFlightRef.current.get(id)===promise&&!levelCache.current.has(id)){levelCache.current.set(id,null);identityChanged();}}
      finally{if(levelInFlightRef.current.get(id)===promise)levelInFlightRef.current.delete(id);}
    });
    levelInFlightRef.current.set(id,promise);return promise;
  }
  async function resolveUserCard(id:string|undefined,forceFresh=false) {
    if(id)await Promise.all([resolveProfile(id,forceFresh),resolveLevel(id,forceFresh)]);
  }

  // multiplayer state
  const [createSide, setCreateSide] = useState<Side>("Heads");
  const [betInput, setBetInput] = useState("");
  const wagerEditedRef = useRef(false);
  const wagerMin = biLamports(minBet);
  function editWager(raw: string) { wagerEditedRef.current = true; setBetInput(normalizeWagerInput(raw)); }
  function quickWager(delta: number) {
    wagerEditedRef.current=true;
    try { setBetInput(addCoinflipAmount(betInput,delta)); }
    catch(e){reportCoinflipError(e instanceof Error?e.message:"Invalid bet amount.");}
  }

  const [lobbyGames, setLobbyGames] = useState<GameView[]>([]);
  const [myGameIds, setMyGameIds] = useState<string[]>([]);
  const [myGames, setMyGames] = useState<Record<string, GameView | null>>({});

  const [watchId, setWatchId] = useState<string | null>(null);


  // coin animation state
  const [animating, setAnimating] = useState(false);
  const [coinRot, setCoinRot] = useState<number>(0);
  const [spinFrom, setSpinFrom] = useState<number>(0);
  const [spinTo, setSpinTo] = useState<number>(0);
  const [spinKey, setSpinKey] = useState(0);

  // create preview coin (independent)
  const [createAnimating, setCreateAnimating] = useState(false);
  const [createCoinRot, setCreateCoinRot] = useState<number>(0);
  const [createSpinFrom, setCreateSpinFrom] = useState<number>(0);
  const [createSpinTo, setCreateSpinTo] = useState<number>(0);
  const [createSpinKey, setCreateSpinKey] = useState(0);
  const createAnimTimerRef = useRef<number | null>(null);

  const [delayMsLeft, setDelayMsLeft] = useState<number>(0);
  const [coinRevealing, setCoinRevealing] = useState(false);
  const delayActive = delayMsLeft > 0;

  const [outcomePop, setOutcomePop] = useState<
    null | { kind: "win" | "lose"; text: string }
  >(null);
  const pendingOutcomeRef = useRef<null | { win: boolean; payoutLamports: string }>(
    null
  );


  const queuedFeedback = useRef<{sound: "uiSuccess" | "uiError"; at: number} | null>(null);
  function transactionSound(sound: "uiSuccess" | "uiError") {
    if (!mountedRef.current) return;
    if (document.hidden) { queuedFeedback.current = {sound, at: Date.now()}; return; }
    queuedFeedback.current = null;
    playSound(sound);
  }
  useEffect(() => {
    const flush = () => {
      if (document.hidden || !mountedRef.current) return;
      const item = queuedFeedback.current; queuedFeedback.current = null;
      if (item && Date.now()-item.at < 30000) void unlockAudio().then(() => { if (mountedRef.current && !document.hidden) playSound(item.sound); });
    };
    document.addEventListener("visibilitychange", flush);
    return () => { document.removeEventListener("visibilitychange", flush); queuedFeedback.current = null; };
  }, []);
  function reportCoinflipError(message: string) {
    if (!stillCurrent()) return;
    transactionSound("uiError");
    notify.error(message);
  }
  const animTimerRef = useRef<number | null>(null);
  const flipSoundTimers = useRef<number[]>([]);
  const countdownSoundSecond = useRef(0);

  const delayIntervalRef = useRef<number | null>(null);
  const delayTimeoutRef = useRef<number | null>(null);
  const delayEndAtRef = useRef<number>(0);

  const busy = animating || delayActive || coinRevealing;

  // UI hide timers
  const seenAtRef = useRef<Map<string, number>>(new Map());
  const [tickNow, setTickNow] = useState(()=>Date.now());
  const solUsd=priceSnapshot&&tickNow<priceSnapshot.expiresAt?priceSnapshot.usd:0;
  const configFresh=freshness(configAt,Date.now(),LIVE_DATA_MAX_AGE);
  const lobbyFresh=freshness(lobbyAt,Date.now(),LIVE_DATA_MAX_AGE);
  const modalFresh=freshness(modalReadAt,Date.now(),10_000);

  // modal
  const modalRequestRef = useRef(0);
  const [modalMode, setModalMode] = useState<ModalMode>(null);
  const [modalAction, setModalAction] = useState<ModalAction>("create");
  const [modalGameId, setModalGameId] = useState<string | null>(null);
  const [modalGame, setModalGame] = useState<GameView | null>(null);
  const [modalReplay, setModalReplay] = useState<ReplayEntry | null>(null);
  const [modalWorking, setModalWorking] = useState(false);
  const modalElementRef=useRef<HTMLDivElement>(null);
  const modalTriggerRef=useRef<HTMLElement|null>(null);
  const [reducedMotion,setReducedMotion]=useState(()=>window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(()=>{
    const mq=window.matchMedia("(prefers-reduced-motion: reduce)");
    const update=()=>setReducedMotion(mq.matches);
    mq.addEventListener("change",update);return ()=>mq.removeEventListener("change",update);
  },[]);
  useEffect(()=>{
    if(modalMode)modalElementRef.current?.focus({preventScroll:true});
    else {modalTriggerRef.current?.focus({preventScroll:true});modalTriggerRef.current=null;}
  },[modalMode]);
  const [coinSettleVisible, setCoinSettleVisible] = useState(false);
  const visibleGameRef = useRef<string | null>(null);
  visibleGameRef.current = modalMode === "game" ? modalGameId : null;
  function clearFlipSoundTimers() {
    flipSoundTimers.current.forEach(id => window.clearTimeout(id));
    flipSoundTimers.current = [];
  }
  function gameSound(id: string, sound: SoundName) {
    if (mountedRef.current && visibleGameRef.current === id && !document.hidden) playSound(sound);
  }
  function clickSound() {
    const at = performance.now();
    void unlockAudio().then(() => { if (mountedRef.current && performance.now()-at < 150) playSound("uiClick"); });
  }
  function captureClick(e: ReactMouseEvent<HTMLDivElement>) {
    if (!(e.target instanceof Element)) return;
    const control = e.target.closest('button, a[href], [role="button"], [role="radio"]');
    if (control && e.currentTarget.contains(control) && !control.closest(':disabled, [aria-disabled="true"]')) clickSound();
  }

  const coinSettlingActive = useMemo(() => {
    if (!coinSettleVisible) return false;
    if (modalMode !== "game") return false;
    if (modalAction === "replay") return false;
    if (animating || delayActive || coinRevealing) return false;
    return true;
  }, [coinSettleVisible, modalMode, modalAction, animating, delayActive, coinRevealing]);

  useEffect(() => {
    if (modalMode !== "game" || modalAction === "replay") {
      setCoinSettleVisible(false);
    }
  }, [modalMode, modalAction]);

  // Audio only: wait for a confirmed two-player match, never wallet approval.
  const waitingAudioGame = modalMode === "game" && modalAction !== "replay" &&
    modalGameId && modalGame?.id === modalGameId && !!modalGame.joiner &&
    (modalGame.status === "JOINED" || modalGame.status === "LOCKED") &&
    coinSettlingActive && !modalWorking ? modalGameId : null;

  const lastWaitingPulse = useRef<{id: string; at: number} | null>(null);
  useEffect(() => {
    if (!waitingAudioGame) return;
    const pulse = () => {
      if (document.hidden || !mountedRef.current || visibleGameRef.current !== waitingAudioGame) return;
      const now = performance.now();
      const last = lastWaitingPulse.current;
      if (last?.id === waitingAudioGame && now - last.at < 2200) return;
      lastWaitingPulse.current = {id: waitingAudioGame, at: now};
      gameSound(waitingAudioGame, "cfWaiting");
    };
    pulse();
    const timer = window.setInterval(pulse, 2400);
    return () => window.clearInterval(timer);
    // gameSound reads current visibility and mounted refs; polling must not restart the loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingAudioGame]);

  // Replays list (TTL)
  const [replays, setReplays] = useState<ReplayEntry[]>([]);
  const recentDialogRef = useRef<HTMLDialogElement>(null);
  const recentButtonRef = useRef<HTMLButtonElement>(null);
  function recordReplays(items:ReplayEntry[]) {
    if(!items.length||!stillCurrent())return;
    setReplays(old=>{
      const map=new Map(old.map(r=>[r.id,r]));
      for(const item of items)map.set(item.id,item);
      return [...map.values()].filter(r=>Date.now()-r.ts<GAME_HIDE_MS).sort((a,b)=>b.ts-a.ts).slice(0,MAX_REPLAYS);
    });
  }

  // Lobby scan
  const lobbyScanLock = useRef(false);
  const lobbyQueued = useRef(false);
  const roundRevision=useRef(0);
  const observedTerminalRef = useRef(new Map<string,GameView>());
  // watched game observed non-final at least once
  const watchSawNonFinalRef = useRef<Map<string, boolean>>(new Map());
  function rememberWatch(id:string, nonFinal:boolean){
    watchSawNonFinalRef.current.set(id,nonFinal);
    while(watchSawNonFinalRef.current.size>800)watchSawNonFinalRef.current.delete(watchSawNonFinalRef.current.keys().next().value!);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(()=>{
    const pulse=()=>setTickNow(Date.now());
    const timer=window.setInterval(pulse,1000);
    document.addEventListener("visibilitychange",pulse);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",pulse);};
  },[]);

  function clearDelayTimers() {
    if (delayIntervalRef.current) {
      window.clearInterval(delayIntervalRef.current);
      delayIntervalRef.current = null;
    }
    if (delayTimeoutRef.current) {
      window.clearTimeout(delayTimeoutRef.current);
      delayTimeoutRef.current = null;
    }
    delayEndAtRef.current = 0;
    setDelayMsLeft(0);
    setCoinRevealing(false);
  }

  function clearOutcomePopup() {
    setOutcomePop(null);
    pendingOutcomeRef.current = null;
  }

  function clearOutcomeForNonReplayActions() {
    clearFlipSoundTimers();
    clearOutcomePopup();
    clearDelayTimers();
    if (animTimerRef.current !== null) { window.clearTimeout(animTimerRef.current); animTimerRef.current = null; }
    setAnimating(false);
    setCoinSettleVisible(false);
  }

  const balanceRead=useRef<Promise<void>|null>(null);
  const balanceGeneration=useRef(0);
  async function fetchBalance(accountId:string,force=false) {
    if(!stillCurrent()||accountId!==activeAccountId)return;
    if(!force&&balanceRead.current)return balanceRead.current;
    const generation=++balanceGeneration.current;
    const job:Promise<void>=Promise.resolve().then(async()=>{
      try {
        const lamports=await connection.getBalance(new PublicKey(accountId),"confirmed");
        if(stillCurrent()&&generation===balanceGeneration.current){setBalance(String(lamports));setBalanceAt(Date.now());}
      }catch{if(stillCurrent()&&generation===balanceGeneration.current)setBalanceAt(0);}
      finally{if(balanceRead.current===job)balanceRead.current=null;}
    });
    balanceRead.current=job;return job;
  }
  useEffect(()=>{
    if(!activeAccountId||!loggedIn)return;
    let stopped=false,polling=false;let timer:number|undefined,subscription:number|undefined;
    const resume=()=>{
      if(stopped||polling||document.hidden)return;polling=true;
      if(timer!==undefined)window.clearTimeout(timer);
      void fetchBalance(activeAccountId).finally(()=>{polling=false;if(!stopped)timer=window.setTimeout(resume,30000);});
    };
    try{subscription=connection.onAccountChange(new PublicKey(activeAccountId),info=>{
      if(!stopped&&stillCurrent()){balanceGeneration.current++;balanceRead.current=null;setBalance(String(info.lamports));setBalanceAt(Date.now());}
    },"confirmed");}catch{}
    resume();document.addEventListener("visibilitychange",resume);
    return ()=>{stopped=true;if(timer!==undefined)window.clearTimeout(timer);document.removeEventListener("visibilitychange",resume);if(subscription!==undefined)void connection.removeAccountChangeListener(subscription).catch(()=>{});};
  },[connection,activeAccountId,loggedIn]);

  useEffect(()=>{
    let stopped=false,busy=false,dirty=false,revision=0;let timer:number|undefined;
    const load=async()=>{
      if(stopped||document.hidden)return;if(busy){dirty=true;return;}busy=true;dirty=false;const readRevision=revision;
      if(timer!==undefined)window.clearTimeout(timer);
      try {
        const limits=await gamesConfig(connection);
        if(stopped||!stillCurrent()||readRevision!==revision)return;
        const min=asBig(limits.minBet),max=asBig(limits.maxBet);
        if(min<=0n||max<min||max>(1n<<64n)-1n)throw Error("Invalid Coinflip limits");
        setMinBet(min.toString());setMaxBet(max.toString());
        if(!wagerEditedRef.current)setBetInput(formatWagerLamports(min));
        setPaused(!!(limits.paused||(limits.pausedMask&1)||!hasPrice));
        setConfigAt(Date.now());
      }catch{if(!stopped&&stillCurrent())setConfigAt(0);}
      finally{busy=false;if(!stopped)timer=window.setTimeout(load,dirty?500:15000);}
    };
    void load();const resume=()=>{if(!document.hidden)void load();else setConfigAt(0);};
    // A pause/limit change should not wait for the regular 15s poll.
    const unwatch=watchDisplayAccounts(connection,[pda(GAMES,"config")],()=>{revision++;setConfigAt(0);void load();});
    document.addEventListener("visibilitychange",resume);
    return ()=>{stopped=true;unwatch();if(timer!==undefined)window.clearTimeout(timer);document.removeEventListener("visibilitychange",resume);};
  },[connection]);

  function startFlipAnimation(target: Side, from: number, gameId: string, replay: boolean) {
    if (animTimerRef.current) window.clearTimeout(animTimerRef.current);

    clearFlipSoundTimers();
    if (!mountedRef.current||visibleGameRef.current!==gameId)return;
    if (reducedMotion) {
      setAnimating(false);setCoinSettleVisible(false);setCoinRot(rotationForSide(target));
      const pending=pendingOutcomeRef.current;pendingOutcomeRef.current=null;
      if(pending)setOutcomePop({kind:pending.win?"win":"lose",text:pending.win?`+${lamportsToSol(pending.payoutLamports)}`:"Loss"});
      return;
    }
    gameSound(gameId, "cfSwoosh");
    // Match the existing CSS cubic-bezier(.15,.75,.10,1) half-turn crossings.
    const degrees = (target === "Tails" ? 180 : 0) + 1440 - from;
    const bez = (t: number, p: number, q: number) => 3*(1-t)**2*t*p + 3*(1-t)*t*t*q + t**3;
    for (let angle = 90; angle < degrees; angle += 180) {
      let lo = 0, hi = 1;
      for (let i=0; i<24; i++) { const mid=(lo+hi)/2; if (bez(mid,.75,1)<angle/degrees) lo=mid; else hi=mid; }
      const ms = Math.round(bez((lo+hi)/2,.15,.10)*ANIM_DURATION_MS);
      flipSoundTimers.current.push(window.setTimeout(() => gameSound(gameId,"cfFlip"), ms));
    }

    const to = target === "Tails" ? 180 : 0;

    setSpinFrom(from);
    setSpinTo(to);
    setCoinSettleVisible(false);
    setAnimating(true);
    setSpinKey((k) => k + 1);

    animTimerRef.current = window.setTimeout(() => {
      if(!mountedRef.current||visibleGameRef.current!==gameId)return;
      clearFlipSoundTimers();
      setAnimating(false);
      setCoinRot(to);
      gameSound(gameId, "cfLand");

      const pending = pendingOutcomeRef.current;
      if (pending) {
        pendingOutcomeRef.current = null;
        const text = pending.win
          ? `+${lamportsToSol(pending.payoutLamports)}`
          : "Loss";
        setOutcomePop({ kind: pending.win ? "win" : "lose", text });
        if (!replay) flipSoundTimers.current.push(window.setTimeout(() => gameSound(gameId, pending.win ? "cfWin" : "cfLoss"), 160));
      }

      animTimerRef.current = null;
    }, ANIM_DURATION_MS);
  }

  function startDelayedFlip(target: Side, makerSide: Side, gameId: string, replay = false) {
    if(!mountedRef.current||visibleGameRef.current!==gameId)return;
    const makerRotation = rotationForSide(makerSide);
    setCoinRot(makerRotation);
    clearDelayTimers();
    setCoinSettleVisible(false);
    if(reducedMotion){startFlipAnimation(target,makerRotation,gameId,replay);return;}
    const endAt = performance.now() + START_DELAY_MS;
    delayEndAtRef.current = endAt;
    setDelayMsLeft(START_DELAY_MS);
    countdownSoundSecond.current = Math.ceil(START_DELAY_MS / 1000);
    gameSound(gameId, "jpCountdownTick");
    delayIntervalRef.current = window.setInterval(() => {
      // Keep the final numeral mounted until the explicit handoff.
      const left = Math.max(1, endAt - performance.now());
      setDelayMsLeft(left);
      const second = Math.ceil(left / 1000);
      if (second < countdownSoundSecond.current) {
        countdownSoundSecond.current = second;
        if (performance.now() < endAt) gameSound(gameId, "jpCountdownTick");
      }
    }, 50);
    delayTimeoutRef.current = window.setTimeout(() => {
      if (!mountedRef.current||visibleGameRef.current!==gameId) return;
      clearDelayTimers();
      setCoinRevealing(true);
      // Separate render phase: countdown removed, maker coin returns to full opacity.
      delayTimeoutRef.current = window.setTimeout(() => {
        delayTimeoutRef.current = null;
        if (!mountedRef.current||visibleGameRef.current!==gameId) return;
        setCoinRevealing(false);
        startFlipAnimation(target, makerRotation, gameId, replay);
      }, COIN_REVEAL_MS);
    }, START_DELAY_MS);
  }

  function startCreatePreviewFlip(target: Side) {
    if (createAnimTimerRef.current)
      window.clearTimeout(createAnimTimerRef.current);

    const from = createCoinRot;
    const to = target === "Tails" ? 180 : 0;
    if(reducedMotion){setCreateCoinRot(to);setCreateAnimating(false);return;}

    setCreateSpinFrom(from);
    setCreateSpinTo(to);
    setCreateAnimating(true);
    setCreateSpinKey((k) => k + 1);

    createAnimTimerRef.current = window.setTimeout(() => {
      setCreateAnimating(false);
      setCreateCoinRot(to);
      createAnimTimerRef.current = null;
    }, CREATE_PREVIEW_ANIM_MS);
  }

async function fetchGame(gameId:string,force=false):Promise<GameView|null>{
  const id=String(gameId||"").trim();if(!id||!stillCurrent())return null;
  const cached=gameCache.current.get(id);
  if(!force&&cached)return cached.g;
  const old=gameReads.current.get(id);if(old)return old;
  const promise:Promise<GameView|null>=Promise.resolve().then(async()=>{
    try{
      const key=new PublicKey(id);const r=await getLiveCoinflip(connection,key);
      if(!stillCurrent()||gameReads.current.get(id)!==promise)return null;
      const g=r?newFlipView(key,r,activeAccountId):null;
      gameCache.current.set(id,{g,ts:Date.now()});return g;
    }finally{if(gameReads.current.get(id)===promise)gameReads.current.delete(id);}
  });
  gameReads.current.set(id,promise);return promise;
}

function rememberTerminal(g: GameView) {
  if (isTerminalGame(g)) {
    const old=observedTerminalRef.current.get(g.id);
    if (!old || old.claimable !== g.claimable) {
      observedTerminalRef.current.set(g.id,g);
      // Keep this page's list coherent immediately, without invalidating Jackpot reads.
      if (observedTerminalRef.current.size>800) observedTerminalRef.current.delete(observedTerminalRef.current.keys().next().value!);
    }
  }
}

function observeGame(g: GameView) {
  g=preferObservedGame(g,observedTerminalRef.current.get(g.id));
  rememberTerminal(g);
  setLobbyGames(prev=>g.status==="PENDING"?[g,...prev.filter(row=>row.id!==g.id)].sort(latestFirst).slice(0,25):prev.filter(row=>row.id!==g.id));
  if (isMyActiveGame(g,activeAccountId)) {
    setMyGameIds(prev=>prev.includes(g.id)?prev:[g.id,...prev]);
    setMyGames(prev=>({...prev,[g.id]:g}));
  } else {
    setMyGameIds(prev=>prev.filter(id=>id!==g.id));
    setMyGames(prev=>{if(!(g.id in prev))return prev;const next={...prev};delete next[g.id];return next;});
  }
  const replay=replayFromGame(g);
  if(replay)recordReplays([replay]);
}

async function scanLobby(){
  if(lobbyScanLock.current){lobbyQueued.current=true;return;}
  lobbyScanLock.current=true;const revision=roundRevision.current;
  try{
    const rows=await cachedRounds(connection,0);
    if(!stillCurrent()||revision!==roundRevision.current)return;
    const all=rows.map(({publicKey:key,account:r})=>{
      const g=newFlipView(key,r,activeAccountId);
      const current=preferObservedGame(g,observedTerminalRef.current.get(g.id));
      if (seenAtRef.current.has(g.id) || observedTerminalRef.current.has(g.id) || (activeAccountId && (g.creator===activeAccountId||g.joiner===activeAccountId) && (g.claimable || !!replayFromGame(g)))) rememberTerminal(current);
      return current;
    }).sort(latestFirst);
    const open=all.filter(g=>g.status==="PENDING").slice(0,25);
    const own=all.filter(g=>isMyActiveGame(g,activeAccountId));
    setLobbyGames(open);setMyGameIds(own.map(g=>g.id));setMyGames(Object.fromEntries(own.map(g=>[g.id,g])));
    setLobbyAt(Date.now());
    const recent:ReplayEntry[]=[];
    for(const g of all)if(activeAccountId&&(g.creator===activeAccountId||g.joiner===activeAccountId)){
      const replay=replayFromGame(g);if(replay)recent.push(replay);
    }
    recordReplays(recent);
    for(const g of [...open,...own]){
      if(!seenAtRef.current.has(g.id))seenAtRef.current.set(g.id,Date.now());
    }
    while(seenAtRef.current.size>800)seenAtRef.current.delete(seenAtRef.current.keys().next().value!);
  }catch(e){if(stillCurrent())setLobbyAt(0);throw e;}
  finally{lobbyScanLock.current=false;if(lobbyQueued.current){lobbyQueued.current=false;if(stillCurrent()&&!document.hidden)void scanLobby().catch(()=>{});}}
}

  // Retain the shared 15-second confirmed snapshot; no hidden-tab lobby scans.
  useEffect(()=>{
    let stopped=false,running=false;let timer:number|undefined;
    const run=async()=>{
      if(stopped||running||document.hidden)return;running=true;
      if(timer!==undefined)window.clearTimeout(timer);
      await scanLobby().catch(()=>{});running=false;
      if(!stopped)timer=window.setTimeout(run,15_500);
    };
    const resume=()=>{if(!document.hidden)void run();else setLobbyAt(0);};
    void run();document.addEventListener("visibilitychange",resume);
    return ()=>{stopped=true;if(timer!==undefined)window.clearTimeout(timer);document.removeEventListener("visibilitychange",resume);};
  },[connection,activeAccountId]);

  const lastFinalKeyRef = useRef<string>("");
  useEffect(() => {
    if (!watchId || modalMode!=="game" || modalAction==="replay" || modalGameId!==watchId) return;

    if (!watchSawNonFinalRef.current.has(watchId)) watchSawNonFinalRef.current.set(watchId, false);

    let stopped = false;
    let inFlight = false;
    let matched = false;
    const request=modalRequestRef.current;
    const current=()=>!stopped&&stillCurrent()&&modalRequestRef.current===request&&visibleGameRef.current===watchId;
    let lastRead = 0;
    let subscription: number | undefined;

    const run = async () => {
      if (!current() || inFlight || document.hidden) return;
      inFlight = true;
      lastRead = Date.now();
      try {
      const g = await fetchGame(watchId, true);
      if (!current()) return;
      if (!g) {setModalReadAt(0);setModalGame(null);return;}
      setModalReadAt(Date.now());setModalGame(g);
      observeGame(g);
      matched = !!g.joiner && !isTerminalGame(g);
      setCoinSettleVisible(!!g.joiner && (g.status === "JOINED" || g.status === "LOCKED"));

      if (!isTerminalGame(g)) {
        rememberWatch(g.id,true);
      }

      if (g.status === "FINALIZED" && g.outcome && g.winner) {
        setCoinSettleVisible(false);
        const payoutLamports = String(g.payout ?? "0");
        const finalKey = `${watchId}:${g.winner}:${g.outcome}:${payoutLamports}`;
        if (lastFinalKeyRef.current !== finalKey) {
          lastFinalKeyRef.current = finalKey;

          const sawNonFinal = watchSawNonFinalRef.current.get(g.id) === true;
          if (sawNonFinal) {
            const me = activeAccountId || "";
            const win = g.winner === me;

            clearOutcomePopup();
            if (me === g.creator || me === g.joiner) pendingOutcomeRef.current = { win, payoutLamports };
            startDelayedFlip(g.outcome, g.creator_side || "Heads", g.id);
          }
        }
      }
      if (g.status === "CANCELLED") setCoinSettleVisible(false);
      if (isTerminalGame(g) && !g.claimable) {
        if (activeAccountId && (g.creator === activeAccountId || g.joiner === activeAccountId)) void fetchBalance(activeAccountId);
        setWatchId(current=>current===watchId?null:current);
      }
      } catch {if(current())setModalReadAt(0);}
      finally { inFlight = false; }
    };

    run().catch(() => {});
    // The WebSocket only wakes a fresh, validated confirmed round read.
    try { subscription = connection.onAccountChange(new PublicKey(watchId), () => { void run().catch(() => {}); }, "confirmed"); } catch {}
    const i=window.setInterval(()=>{if(Date.now()-lastRead>=(matched?2000:5000))void run();},500);
    const resume=()=>{if(!document.hidden)void run();else if(current())setModalReadAt(0);};
    document.addEventListener("visibilitychange",resume);
    return () => {
      stopped = true;
      window.clearInterval(i);
      document.removeEventListener("visibilitychange",resume);
      if (subscription !== undefined) void connection.removeAccountChangeListener(subscription).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchId, activeAccountId, connection, modalMode, modalAction, modalGameId, reducedMotion]);

  function closeGameModal() {
    if(actionLock.current)return;
    modalRequestRef.current++;visibleGameRef.current=null;setWatchId(null);setModalReadAt(0);
    setModalMode(null);setModalGameId(null);setModalGame(null);setModalReplay(null);
    clearOutcomeForNonReplayActions();
    if(createAnimTimerRef.current!==null){window.clearTimeout(createAnimTimerRef.current);createAnimTimerRef.current=null;setCreateAnimating(false);}
  }
  async function reviewPending() {
    if(!activeAccountId||checkingPending||actionLock.current||submissionInFlight(activeAccountId))return;
    actionLock.current=true;setCheckingPending(true);
    try{
      const status=await checkPendingSubmission(connection,activeAccountId);
      if(!stillCurrent())return;
      if(status==="confirmed"||status==="failed"){
        if(status==="confirmed")notify.success("Transaction confirmed.");else reportCoinflipError("Transaction failed on-chain.");
        roundRevision.current++;invalidateRounds(connection,0);gameCache.current.clear();gameReads.current.clear();
        void scanLobby().catch(()=>{});void fetchBalance(activeAccountId,true);
      }else if(status==="pending")reportCoinflipError("Confirmation is still unavailable. Check your wallet history.");
    }catch{reportCoinflipError("Unable to check transaction status. Try again.");}
    finally{actionLock.current=false;if(stillCurrent())setCheckingPending(false);}
  }
  function dismissPending(){
    if(!activeAccountId||actionLock.current||submissionInFlight(activeAccountId))return;
    if(!window.confirm("Only continue after checking your wallet history. This does not prove the previous transaction failed and will allow a new transaction."))return;
    try{acknowledgePendingSubmission(activeAccountId);roundRevision.current++;invalidateRounds(connection,0);gameCache.current.clear();gameReads.current.clear();void scanLobby().catch(()=>{});}
    catch(e){reportCoinflipError(e instanceof Error?e.message:"Unable to dismiss transaction.");}
  }
  async function createGame(nextWager?:string) {
    const me=activeAccountId;
    if(!me||!loggedIn||paused||busy||modalWorking||!freshness(configAt,Date.now(),LIVE_DATA_MAX_AGE)||!beginAction())return;
    const fromResult=nextWager!==undefined;
    const side=createSide;
    try {
      const wager=coinflipDraftAmount(nextWager??betInput);
      // The builder fetches current on-chain limits before the balance, nonce
      // or instruction construction. No silent rounding or stale limits.
      const res=await gameCall({programId:COINFLIP_PROGRAM_ID,method:"create_game",args:{side},lamports:wager.toString()});
      if(!stillCurrent())return;
      const id=res.gameId;
      clearOutcomeForNonReplayActions();
      const fresh=await fetchGame(id,true).catch(()=>null);
      if(!stillCurrent())return;
      if(fresh)observeGame(fresh);
      seenAtRef.current.set(id,Date.now());
      if(fromResult){
        modalRequestRef.current++;visibleGameRef.current=id;
        setModalMode("game");setModalAction("watch");setModalGameId(id);
        setModalReplay(null);setModalGame(fresh);setModalReadAt(fresh?Date.now():0);
        const rotation=rotationForSide(side);setCoinRot(rotation);setSpinFrom(rotation);setSpinTo(rotation);
        rememberWatch(id,true);setWatchId(id);
      }else{
        modalRequestRef.current++;visibleGameRef.current=null;setWatchId(null);setModalReadAt(0);
        setModalMode(null);setModalGameId(null);setModalGame(null);setModalReplay(null);
      }
      void scanLobby().catch(()=>{});void fetchBalance(me,true);
    }catch(err){reportCoinflipError(isWalletCancellation(err)?"Create cancelled by user.":err instanceof Error?err.message:"Unable to create Coinflip.");}
    finally{endAction();}
  }

  async function joinGame(gameId:string,wagerLamports:string) {
    const me=activeAccountId;
    if(!me||!loggedIn||paused||busy||modalWorking||!freshness(configAt,Date.now(),LIVE_DATA_MAX_AGE)||
      !freshness(modalReadAt,Date.now(),10_000)||modalGameId!==gameId||!canJoinCoinflip(modalGame,me,Date.now())||!beginAction())return;
    clearOutcomeForNonReplayActions();
    try {
      const amount=BigInt(wagerLamports);
      if(amount<=0n||amount!==BigInt(modalGame!.wager))throw Error("Wager changed. Reopen the game.");
      await gameCall({programId:COINFLIP_PROGRAM_ID,method:"join_game",args:{game_id:gameId},lamports:amount.toString()});
      if(!stillCurrent())return;
      rememberWatch(gameId,true);setWatchId(gameId);
      setCoinSettleVisible(true);setModalMode("game");setModalAction("watch");
      setModalGameId(gameId);setModalReplay(null);
      void scanLobby().catch(()=>{});void fetchBalance(me,true);
    }catch(err){
      if(stillCurrent()){
        setCoinSettleVisible(false);setModalReadAt(0);
        reportCoinflipError(isWalletCancellation(err)?"Join cancelled by user.":err instanceof Error?err.message:"Unable to join Coinflip.");
        const fresh=await fetchGame(gameId,true).catch(()=>null);
        if(stillCurrent()&&visibleGameRef.current===gameId){setModalGame(fresh);setModalReadAt(fresh?Date.now():0);if(fresh)observeGame(fresh);}
      }
    }finally{endAction();}
  }
  async function claimGame(gameId:string) {
    const me=activeAccountId;
    if(!me||!loggedIn||busy||modalWorking||modalAction==="replay"||modalGameId!==gameId||!modalGame?.claimable||
       modalGame.status!=="FINALIZED"||modalGame.winner!==me||!beginAction())return;
    try{
      await gameCall({programId:COINFLIP_PROGRAM_ID,method:"claim_game",args:{game_id:gameId}});
      if(!stillCurrent())return;
      const fresh=await fetchGame(gameId,true).catch(()=>null);
      if(!stillCurrent())return;
      setModalGame(fresh);setModalReadAt(fresh?Date.now():0);if(fresh)observeGame(fresh);
      void scanLobby().catch(()=>{});void fetchBalance(me,true);
    }catch(err){reportCoinflipError(isWalletCancellation(err)?"Claim cancelled by user.":err instanceof Error?err.message:"Claim failed.");}
    finally{endAction();}
  }

  useEffect(() => {
    return () => {
      clearFlipSoundTimers();
      if (animTimerRef.current) clearTimeout(animTimerRef.current);
      if (createAnimTimerRef.current) clearTimeout(createAnimTimerRef.current);
      clearDelayTimers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(()=>{
    let stopped=false,busy=false;let timer:number|undefined;
    const poll=async()=>{
      if(stopped||busy||document.hidden)return;busy=true;
      if(timer!==undefined)window.clearTimeout(timer);
      try{const price=await sharedSolPrice(connection);if(!stopped&&stillCurrent())setPriceSnapshot(price);}
      catch{if(!stopped&&stillCurrent())setPriceSnapshot(null);}
      finally{busy=false;if(!stopped)timer=window.setTimeout(poll,30000);}
    };
    void poll();const resume=()=>{if(!document.hidden)void poll();};
    document.addEventListener("visibilitychange",resume);
    return ()=>{stopped=true;if(timer!==undefined)window.clearTimeout(timer);document.removeEventListener("visibilitychange",resume);};
  },[connection]);

  const canPlayRow = loggedIn && !paused && configFresh && !submissionBlocked;

  const myGameRows = useMemo(() => myGameIds
    .map(id=>({id,game:myGames[id]||null}))
    .filter(row=>row.game && isMyActiveGame(row.game,activeAccountId))
    .sort((a,b)=>latestFirst(a.game!,b.game!)),[myGameIds,myGames,activeAccountId]);
  const lobbyRows = useMemo(()=>lobbyGames.filter(g=>g.status==="PENDING"&&(g.deadlineMs??0)>tickNow).slice().sort(latestFirst),[lobbyGames,tickNow]);
  const unifiedLobbyRows = useMemo(() => {
    const rows = new Map<string, GameView>();
    for (const g of lobbyRows) rows.set(g.id, g);
    if (activeAccountId) {
      for (const {game} of myGameRows) if (game) rows.set(game.id, game);
      // Do not show a stale open listing for a match already observed as terminal.
      for (const g of rows.values()) {
        const observed = observedTerminalRef.current.get(g.id);
        if (observed && !isTerminalGame(g)) {
          if (isMyActiveGame(observed, activeAccountId)) rows.set(g.id, observed);
          else rows.delete(g.id);
        }
      }
    }
    const mine = (g: GameView) => !!activeAccountId && (g.creator === activeAccountId || g.joiner === activeAccountId);
    return [...rows.values()].sort((a,b) => Number(mine(b))-Number(mine(a)) || latestFirst(a,b));
  }, [lobbyRows, myGameRows, activeAccountId]);
  const replayRows = useMemo(()=>replays.filter(r=>Date.now()-r.ts<GAME_HIDE_MS),[replays,tickNow]);

  const visibleAccountIds = useMemo(() => {
    const s = new Set<string>();
    for (const g of lobbyRows) {
      if (g?.creator) s.add(g.creator);
      if (g?.joiner) s.add(g.joiner);
      if (g?.winner) s.add(g.winner);
    }
    for (const row of myGameRows) {
      const g = row?.game;
      if (g?.creator) s.add(g.creator);
      if (g?.joiner) s.add(g.joiner);
      if (g?.winner) s.add(g.winner);
    }
    for (const r of replayRows) {
      if (r?.winner) s.add(r.winner);
      if (r?.creator) s.add(r.creator);
      if (r?.joiner) s.add(r.joiner);
    }
    if (modalGame?.creator) s.add(modalGame.creator);
    if (modalGame?.joiner) s.add(modalGame.joiner);
    if (modalGame?.winner) s.add(modalGame.winner);
    if (activeAccountId) s.add(activeAccountId);
    return Array.from(s);
  }, [
    lobbyRows,
    myGameRows,
    replayRows,
    modalGame?.creator,
    modalGame?.joiner,
    modalGame?.winner,
    activeAccountId,
  ]);

  useEffect(() => {
    if(document.hidden)return;
    let cancelled=false;
    void mapLimit(visibleAccountIds.slice(0,200),4,async id=>{if(!cancelled&&stillCurrent())await resolveUserCard(id);});
    return ()=>{cancelled=true;};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleAccountIds.join("|"), Math.floor(tickNow/30_000)]);

  async function openGameModal(action:ModalAction,id:string) {
    if(actionLock.current||busy)return;
    modalTriggerRef.current=action==="replay"?recentButtonRef.current:document.activeElement instanceof HTMLElement?document.activeElement:null;
    const request=++modalRequestRef.current;
    visibleGameRef.current=id;setWatchId(null);setModalGame(null);setModalReadAt(0);
    setModalMode("game");setModalAction(action);setModalGameId(id);setModalReplay(null);
    clearOutcomeForNonReplayActions();
    const g=await fetchGame(id,true).catch(()=>null);
    if(!stillCurrent()||request!==modalRequestRef.current)return;
    if(!g){reportCoinflipError("Game data unavailable. Try again.");closeGameModal();return;}
    setModalGame(g);setModalReadAt(Date.now());observeGame(g);
    if(g.creator_side){
      const rotation=rotationForSide(action!=="replay"&&g.status==="FINALIZED"&&g.outcome?g.outcome:g.creator_side);
      setCoinRot(rotation);setSpinFrom(rotation);setSpinTo(rotation);
    }
    if(action==="replay"){
      const r=replayFromGame(g);
      if(!r){reportCoinflipError("Confirmed recent result is unavailable.");closeGameModal();return;}
      setModalReplay(r);const me=activeAccountId||"";
      if(me===r.creator||me===r.joiner)pendingOutcomeRef.current={win:r.winner===me,payoutLamports:r.payoutLamports};
      startDelayedFlip(r.outcome,r.creatorSide||"Heads",id,true);
    }else{
      rememberWatch(id,!isTerminalGame(g));
      setWatchId(id);
      if(action==="join"&&!canJoinCoinflip(g,activeAccountId,Date.now()))reportCoinflipError("This game is no longer available to join.");
    }
  }

  const modalCreatorSide: Side | null = (modalGame?.creator_side as Side) || null;
  const modalExpired = !modalGame?.joiner && (modalGame?.status==="EXPIRED" ||
    (modalGame?.status==="PENDING"&&(modalGame.deadlineMs??0)<=tickNow));

  // Post-result controls are presentation only. A fresh match still goes through
  // the existing create review, contract limit checks and wallet approval.
  const ownFinishedWin = Boolean(
    modalMode === "game" && modalAction!=="replay" && loggedIn && activeAccountId && modalGameId &&
    modalGame?.id === modalGameId && modalGame.status === "FINALIZED" &&
    modalGame.winner === activeAccountId &&
    (modalGame.creator === activeAccountId || modalGame.joiner === activeAccountId) &&
    outcomePop?.kind === "win" && !busy && !coinSettlingActive &&
    !animating && !delayActive && !coinRevealing
  );
  // Use only the finalized on-chain payout, not the lobby input or replay cache.
  const confirmedPayout = ownFinishedWin ? biLamports(modalGame?.payout) : 0n;
  const nextLamports = confirmedPayout > 0n ? confirmedPayout * 2n : 0n;
  const nextReady = ownFinishedWin && canPlayRow && !modalWorking &&
    !modalGame?.claimable && confirmedPayout > 0n && freshness(balanceAt,Date.now(),35_000) && nextLamports <= (1n<<64n)-1n;


  useEffect(() => {
    if (modalMode !== "create") return;
    const to = createSide === "Heads" ? 0 : 180;
    setCreateCoinRot(to);
    setCreateAnimating(false);
    setCreateSpinFrom(to);
    setCreateSpinTo(to);
    setCreateSpinKey((k) => k + 1);
  }, [modalMode, createSide]);

  useEffect(() => {
    if (modalMode !== "create") return;
    startCreatePreviewFlip(createSide);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createSide, modalMode]);

const renderAvatar = (
  accountId: string,
  coinSrc: any,
  dim?: boolean,
  clickable: boolean = true,
  extraClass: string = ""
) => {
  const name = displayName(accountId);
  const p = pfpUrl(accountId);
  const lvl = levelOf(accountId);
  const initials = initialsFromName(name);
  const th = levelTheme(lvl);

  const canClick = clickable && !!accountId;

  return (
    <div
      className={`cfGUser ${dim ? "cfGUserDim" : ""} ${
        canClick ? "cfGUserClickable" : ""
      } ${extraClass}`}
      style={
        {
          ["--lvlBorder" as any]: th.border,
          ["--lvlGlow" as any]: th.glow,
          ["--lvlBg" as any]: th.bg,
          ["--lvlText" as any]: th.text,
          ["--pfpBorder" as any]: th.border,
          ["--pfpGlow" as any]: th.glow,
        } as any
      }
    >
      <div
        className="cfGAvatarWrap"
        role={canClick ? "button" : undefined}
        tabIndex={canClick ? 0 : undefined}
        aria-label={canClick ? `Open profile for ${name}` : undefined}
        onClick={() => {
          if (!canClick) return;
          openProfileModal(accountId);
        }}
        onKeyDown={(e) => {
          if (!canClick) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (!e.repeat) clickSound();
            openProfileModal(accountId);
          }
        }}
        style={{ cursor: canClick ? "pointer" : "default" }}
      >
        {lvl !== null && <span className="cfAvatarLevelPill" style={levelPillStyle(lvl)}>Lvl {lvl}</span>}
        <img
          className="cfGCornerCoin"
          src={coinSrc}
          alt="coin"
          draggable={false}
        />

        <div className="cfGAvatarShell">
          <div className="cfGAvatarInner">
            <div className="cfGAvatarShine" />
            <div className="cfGAvatarFrame">
              {p ? (
                <img
                  className="cfGAvatarImg"
                  src={p}
                  alt="pfp"
                  draggable={false}
                  referrerPolicy="no-referrer"
                  onError={() => { if(p){failedImages.current.set(p,true);identityChanged();} }}
                />
              ) : (
                <div className="cfGAvatarFallback">{initials}</div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="cfGNameRow">
        <div className="cfGNameText">{name}</div>
      </div>
    </div>
  );
};


  const renderWaiting = (coinSrc: any) => {
    return (
      <div className="cfGUser cfGUserDim">
        <div className="cfGAvatarWrap">
          <img className="cfGCornerCoin" src={coinSrc} alt="coin" draggable={false} />
          <div className="cfGAvatarShell">
            <div className="cfGAvatarInner cfGAvatarInnerDim">
              <div className="cfGAvatarShine" />
              <div className="cfGAvatarFrame cfGAvatarFrameDim">
                <div className="cfGAvatarFallback">?</div>
              </div>
            </div>
          </div>
        </div>

        <div className="cfGNameRow cfGNameRowDim">
          <div className="cfGNameText">Waiting...</div>
        </div>
      </div>
    );
  };

  let wagerSolNum=0;
  try{wagerSolNum=Number(coinflipDraftAmount(betInput))/1e9;}catch{}
  const wagerUsdText=solUsd>0?`~$${(wagerSolNum*solUsd).toFixed(2)}`:"~$—";

  const pendingReview = reviewingPending && <div className="cfCreateResultText" role="status">
              Previous transaction needs review. {pending?.signature && <a href={`https://explorer.solana.com/tx/${pending.signature}`} target="_blank" rel="noopener noreferrer">View transaction</a>}
              <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:8}}>
                <button type="button" className="cfBtn" disabled={checkingPending} onClick={()=>void reviewPending()}>Check status</button>
                <button type="button" className="cfBtn" disabled={checkingPending} onClick={dismissPending}>Dismiss after checking</button>
              </div>
            </div>;

  return (
    <div style={{ position: "relative", minHeight: "100vh", overflow: "hidden" }}>
      <div
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 0,
          backgroundImage: `url(${LOOTBOX_BG_SRC})`,
          backgroundSize: "cover",
          backgroundPosition: "center",
          backgroundRepeat: "no-repeat",
          transform: "scale(1.03)",
          filter: "brightness(0.45)",
        }}
      />
      <div
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 1,
          background:
            "linear-gradient(180deg, rgba(4,14,30,0.42) 0%, rgba(3,8,20,0.72) 100%)",
          pointerEvents: "none",
        }}
      />

      <div style={{ position: "relative", zIndex: 2 }}>
        <div className="cfPage" onClickCapture={captureClick} data-dripz-weather-region="page" data-dripz-weather-position="relative">
      <SeasonalBackdrop />
      <style>{`
.cfPage{
  --jpBg:#0c0c0c;
  --jpCard:#0d0d0d;
  --jpBorder:#2d254b;
  --jpSoftBorder: rgba(149,122,255,0.22);
  --jpSoftBorder2: rgba(149,122,255,0.28);
  --jpAccent: rgba(103,65,255,0.52);
  --jpAccentSoft: rgba(103,65,255,0.12);
  --jpAccentText: #cfc8ff;
  --jpMuted:#a2a2a2;

  min-height: calc(100vh - 1px);
  padding: 17px 12px 10px;
  background: transparent;
  color:#fff;
  box-sizing:border-box;

  /* ✅ NEW: prevent right-side overflow */
  overflow-x: hidden;
}

.cfWrap{
  max-width:1100px;
  margin:0 auto;
  width:100%;

  /* ✅ NEW */
  overflow-x: hidden;
}


        .cfTopBar{
          width: 100%;
          border-radius: 18px;
          border: 1px solid var(--jpBorder);
          background: var(--jpBg);
          padding: 12px 14px;
          position: relative;
          overflow: visible;
          margin-bottom: 12px;
        }
        .cfTopBar::after{
          content:"";
          position:absolute;
          inset:0;
          background:
            radial-gradient(circle at 10% 30%, rgba(103, 65, 255, 0.22), rgba(0,0,0,0) 55%),
            radial-gradient(circle at 90% 80%, rgba(149, 122, 255, 0.18), rgba(0,0,0,0) 60%);
          pointer-events:none;
        }
        .cfHeaderRow{
          position: relative;
          z-index: 1;
          display:flex;
          align-items:center;
          justify-content:space-between;
          gap:12px;
        }
        .cfTitle{
          font-size: 15px;
          font-weight: 900;
          letter-spacing: 0.3px;
          line-height: 1.1;
        }
        .cfTiny{
          font-size: 12px;
          font-weight: 800;
          color: var(--jpAccentText);
          opacity: 0.88;
          word-break: break-word;
        }

        .cfHeaderBtn{
          height: 38px;
          padding: 0 12px;
          border-radius: 12px;
          border: 1px solid var(--jpSoftBorder2);
          background: rgba(103, 65, 255, 0.14);
          color:#fff;
          font-weight: 1000;
          cursor:pointer;
          display:flex;
          align-items:center;
          gap:10px;
          transition: transform .14s ease, filter .14s ease, background .14s ease;
          box-shadow: 0 0 0 1px rgba(149, 122, 255, 0.10);
          white-space: nowrap;
          flex-wrap: nowrap;
          user-select:none;
        }
        .cfHeaderBtn:hover{
          transform: translateY(-1px);
          filter: brightness(1.06);
          background: rgba(103, 65, 255, 0.18);
        }
        .cfHeaderBtn:disabled{ opacity:.55; cursor:not-allowed; transform:none; filter:none; }

        .cfHeaderBtnIcon{ width:16px; height:16px; opacity:.92; flex:0 0 auto; display:block; }
        .cfHeaderBtnText{ font-size: 13.5px; font-weight: 1000; white-space: nowrap; line-height:1; }

        .cfHeaderStatusPills{
          display:flex;
          align-items:center;
          gap:8px;
          flex:0 0 auto;
        }
        .cfHeaderStatusPill{
          height: 32px;
          min-width: 46px;
          padding: 0 12px;
          border-radius: 999px;
          border: 1px solid rgba(149,122,255,0.24);
          background: rgba(103,65,255,0.10);
          color:#fff;
          font-size: 12px;
          font-weight: 1000;
          display:flex;
          align-items:center;
          justify-content:center;
          box-shadow: 0 0 0 1px rgba(149,122,255,0.08), inset 0 1px 0 rgba(255,255,255,0.07);
        }

        .cfCreatePanel{
          position: relative;
          z-index: 5;
          margin-top: 10px;
          border-radius: 20px;
          border: 1px solid rgba(149,122,255,0.20);
          background:
            radial-gradient(520px 210px at 12% 0%, rgba(103,65,255,0.16), transparent 62%),
            radial-gradient(420px 190px at 92% 100%, rgba(37,99,235,0.11), transparent 62%),
            rgba(0,0,0,0.22);
          box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.07),
            0 18px 44px rgba(0,0,0,0.20);
          padding: 12px;
          overflow: visible;
          isolation: isolate;
        }
        .cfCreatePanel::before{
          content: "";
          position:absolute;
          inset:0;
          z-index:0;
          border-radius: inherit;
          background-image: var(--cfCreateBg);
          background-size: cover;
          background-position: center;
          background-repeat: no-repeat;
          opacity: .24;
          filter: blur(4px) brightness(.72) saturate(1.08);
          transform: scale(1.025);
          pointer-events:none;
        }
        .cfCreatePanel::after{
          content:"";
          position:absolute;
          inset:0;
          z-index:1;
          border-radius: inherit;
          background:
            radial-gradient(520px 210px at 12% 0%, rgba(103,65,255,0.24), transparent 62%),
            radial-gradient(420px 190px at 92% 100%, rgba(37,99,235,0.17), transparent 62%),
            linear-gradient(180deg, rgba(5,4,13,.72), rgba(5,4,13,.56));
          pointer-events:none;
        }
        .cfCreatePanel > *{
          position: relative;
          z-index: 2;
        }
        .cfCreateCompactTop.cfLimitsOpen{
          z-index: 50;
        }
        .cfCreateCompactTop{
          display:flex;
          align-items:center;
          justify-content:flex-end;
          gap: 9px;
          margin-bottom: 3px;
          min-width:0;
        }
        .cfWagerMetaRow{
          display:flex;
          align-items:center;
          justify-content:space-between;
          gap: 10px;
          min-width:0;
          width:100%;
          margin-bottom: 5px;
        }
        .cfCreateBalanceInline{
          display:flex;
          align-items:center;
          gap: 7px;
          color: rgba(255,255,255,0.92);
          font-size: 12px;
          font-weight: 1000;
          line-height: 1;
          min-width:0;
          white-space: nowrap;
        }
        .cfCreateBalanceInline b{
          color:#fff;
          font-size: 13px;
          font-weight: 1000;
        }
        .cfCreateUsdInline{
          opacity: 0.72 !important;
          color: #cfc8ff;
          font-size: 11px;
          font-weight: 850 !important;
          line-height: 1;
          pointer-events:none;
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
          display:flex;
          align-items:center;
          justify-content:flex-end;
        }
        .cfCreateUsdInline b{
          color: inherit;
          font-size: inherit;
          font-weight: inherit;
        }
        .cfWagerField{
          position: relative;
          width: 100%;
          min-width: 0;
        }
        .cfWagerUsdAbove{
          text-align:right;
          justify-content:flex-end;
        }
        .cfCreateMutedText{
          color: rgba(207,200,255,0.62);
          font-size: 10.5px;
          font-weight: 1000;
          text-transform: uppercase;
          letter-spacing: .28px;
        }
        .cfCreateTopRight{
          display:flex;
          align-items:center;
          justify-content:flex-end;
          gap: 8px;
          min-width:0;
          position:relative;
        }
        .cfLimitInfoWrap{
          position:relative;
          display:flex;
          align-items:center;
          justify-content:center;
          flex:0 0 auto;
          z-index: 60;
        }
        .cfLimitInfoWrapInInput{
          margin-left: 6px;
          align-self: center;
          position: relative;
          z-index: 70;
        }
        .cfLimitInfoBtn{
          width: 25px;
          height: 25px;
          border-radius: 999px;
          border: 1px solid rgba(149,122,255,0.30);
          background: rgba(103,65,255,0.13);
          color:#fff;
          display:flex;
          align-items:center;
          justify-content:center;
          font-weight: 1000;
          font-size: 13px;
          cursor:pointer;
          box-shadow: 0 0 0 1px rgba(149,122,255,0.08), inset 0 1px 0 rgba(255,255,255,0.08);
        }
        .cfLimitInfoBtn:hover{ filter: brightness(1.08); }
        .cfLimitPopover{
          position:absolute;
          left: calc(100% + 10px);
          right:auto;
          top: 50%;
          transform: translateY(-50%);
          z-index: 99999;
          width: 220px;
          max-width: calc(100vw - 28px);
          border-radius: 15px;
          border: 1px solid rgba(149,122,255,0.34);
          background:
            radial-gradient(170px 90px at 50% 0%, rgba(103,65,255,0.24), transparent 68%),
            rgba(8,6,18,0.98);
          box-shadow:
            0 18px 46px rgba(0,0,0,0.58),
            0 0 0 1px rgba(0,0,0,0.45),
            inset 0 1px 0 rgba(255,255,255,0.09);
          padding: 10px;
          color:#fff;
          animation: cfPopIn .14s ease both;
          overflow: visible;
          backdrop-filter: none;
          -webkit-backdrop-filter: none;
          pointer-events:auto;
        }
        .cfLimitPopover::before{
          content:"";
          position:absolute;
          left:-6px;
          top:50%;
          width:10px;
          height:10px;
          transform: translateY(-50%) rotate(45deg);
          background: rgba(8,6,18,0.98);
          border-left: 1px solid rgba(149,122,255,0.34);
          border-bottom: 1px solid rgba(149,122,255,0.34);
          pointer-events:none;
        }
        .cfLimitPopover > *{
          position: relative;
          z-index: 2;
        }
        .cfLimitPopoverTitle{
          font-size: 11px;
          font-weight: 1000;
          color: rgba(207,200,255,0.78);
          text-transform: uppercase;
          letter-spacing: .32px;
          margin-bottom: 8px;
        }
        .cfLimitPopoverRow{
          display:flex;
          align-items:center;
          justify-content:space-between;
          gap: 12px;
          font-size: 12px;
          font-weight: 900;
          padding: 7px 0;
          border-top: 1px solid rgba(255,255,255,0.08);
        }
        .cfLimitPopoverRow:first-of-type{ border-top:0; padding-top:0; }


        @media (max-width: 640px){
          .cfLimitPopover{
            left: calc(100% + 8px) !important;
            right: auto !important;
            top: 50% !important;
            transform: translateY(-50%) !important;
            width: min(188px, calc(100vw - 168px)) !important;
            min-width: 158px !important;
            padding: 9px !important;
            border-radius: 14px !important;
          }
          .cfLimitPopoverTitle{
            font-size: 10.5px !important;
            margin-bottom: 7px !important;
          }
          .cfLimitPopoverRow{
            font-size: 11px !important;
            gap: 8px !important;
            padding: 6px 0 !important;
          }
        }
        .cfCreateBetRowTop{
          width:100%;
          display:flex;
          flex-direction:column;
          align-items:stretch;
          gap: 0;
        }
        .cfWagerLine{
          display:grid;
          grid-template-columns: minmax(190px, 1fr) auto auto auto;
          align-items:center;
          gap: 9px;
          min-width:0;
        }
        .cfSideMiniGroup{
          display:flex;
          align-items:center;
          gap: 8px;
          flex:0 0 auto;
        }
        .cfSideMiniBtn{
          width: 42px;
          height: 42px;
          border: 0;
          background: transparent;
          color:#fff;
          cursor:pointer;
          display:flex;
          align-items:center;
          justify-content:center;
          padding:0;
          line-height:1;
          transition: transform .055s ease-out, filter .055s ease-out, opacity .055s ease-out;
          user-select:none;
        }
        .cfSideMiniBtn:hover{
          transform: translateY(-1px) scale(1.04);
          filter: brightness(1.08);
        }
        .cfSideMiniBtnActive{
          transform: translateY(-1px) scale(1.08);
          filter: drop-shadow(0 0 14px rgba(149,122,255,.82)) drop-shadow(0 0 24px rgba(103,65,255,.46));
        }
        .cfSideMiniBtnActive .cfSideMiniCoin{
          transform: scale(1.08);
          filter: drop-shadow(0 0 12px rgba(255,255,255,.38)) drop-shadow(0 0 20px rgba(149,122,255,.62));
        }
        .cfSideMiniBtn:disabled{
          opacity:.45;
          cursor:not-allowed;
          filter: grayscale(.2);
        }
        .cfSideMiniCoin{
          width: 34px;
          height: 34px;
          object-fit: contain;
          display:block;
          filter: drop-shadow(0 4px 10px rgba(0,0,0,.48));
          pointer-events:none;
          transition: transform .055s ease-out, filter .055s ease-out;
        }
        .cfQuickAddInline{
          display:flex;
          align-items:center;
          gap: 7px;
          flex:0 0 auto;
        }
        .cfQuickAddBtn{
          min-width: 56px;
          height: 43px;
          background: rgba(103,65,255,0.10);
          border-radius: 13px;
          padding: 0 10px;
        }
        .cfCreatePanelButton{
          min-width: 96px;
          height: 43px;
          border-radius: 13px;
          box-shadow: 0 12px 28px rgba(103,65,255,0.22), inset 0 1px 0 rgba(255,255,255,0.10);
          flex:0 0 auto;
        }
        .cfWagerLine > .cfCreateBetRowTop{
          min-width:0;
        }
        .cfCreateResultText{
          color: rgba(255,255,255,0.86);
          font-size: 12px;
          font-weight: 850;
          line-height:1.35;
          padding: 8px 10px;
          border-radius: 12px;
          border: 1px solid rgba(255,255,255,0.10);
          background: rgba(0,0,0,0.18);
          margin-top: 8px;
        }

        .cfGrid{ display:grid; grid-template-columns: 1fr; gap:12px; }

        .cfCard{
          border: 1px solid var(--jpBorder);
          border-radius: 14px;
          background: var(--jpCard);
          position: relative;
          overflow:hidden;
        }
        .cfCard::after{
          content:"";
          position:absolute;
          inset:0;
          background: linear-gradient(90deg, rgba(103, 65, 255, 0.14), rgba(103, 65, 255, 0));
          pointer-events:none;
        }
        .cfCardInner{ position:relative; z-index:1; padding:14px; }
        .cfCardTitle{ font-size:12px; font-weight:1000; letter-spacing:.18px; color: var(--jpMuted); }
        .cfCardSub{ margin-top:6px; font-size:12px; color: var(--jpAccentText); opacity:.88; font-weight:800; }

        .cfGameRowWrap{ height:160px; }
        @media (min-width: 640px){ .cfGameRowWrap{ height: 86px; } }

        .cfGameItemOuter{ height:100%; border-radius:14px; }
        .cfGameItemInner{
          height:100%;
          width:100%;
          border-radius:14px;
          overflow:hidden;
          position:relative;
          padding:16px 14px;
          background:
            radial-gradient(700px 260px at 20% 0%, rgba(103,65,255,.14), transparent 60%),
            rgba(0,0,0,0.35);
          border: 1px solid rgba(149, 122, 255, 0.18);
          display:flex;
          flex-direction:column;
          justify-content:space-between;
          gap:12px;
          box-sizing:border-box;
        }
        @media (min-width: 640px){
          .cfGameItemInner{ flex-direction:row; align-items:center; padding:14px 14px; gap:14px; }
        }
          /* ✅ NEW: keep the SAME layout, just scale to fit mobile width */
@media (max-width: 640px){
  /* tighter inner padding = a few more px of breathing room */
  .cfGameItemInner{ padding: 12px 10px; }

  /* shrink the 3-up row without wrapping */
  .cfGameLeft{ gap: 8px; }

  /* mid icon slightly smaller */
  .cfMidIconWrap{ width: 24px; height: 24px; margin: 0 2px; }
  .cfMidIconGlow{ width: 22px; height: 22px; filter: blur(14px); }

  /* avatar stack slightly smaller (still same layout) */
  .cfGAvatarWrap{ width: 44px; height: 44px; }
  .cfGCornerCoin{ width: 20px; height: 20px; right: -5px; top: -5px; }

  /* user card spacing tighter */
  .cfGUser{ gap: 10px; }

  /* ✅ critical: name area must be allowed to shrink */
  .cfGNameRow{
    width: clamp(86px, 22vw, 110px); /* was effectively “fixed” on small phones */
    gap: 6px;
  }

  .cfGNameText{ font-size: 12px; }

  .cfGLvlInner{
    min-width: 22px;
    height: 18px;
    padding: 0 6px;
    font-size: 10px;
  }
}

        .cfGameMaskBorder{ border:1px solid rgba(255,255,255,.80); position:absolute; inset:0; border-radius:14px; opacity:.06; pointer-events:none; -webkit-mask-image: linear-gradient(black, transparent); mask-image: linear-gradient(black, transparent); }
        .cfGameSoftGlow{ position:absolute; inset:0; pointer-events:none; opacity:.08; background: linear-gradient(to right, rgba(103,65,255,.50), rgba(31,31,45,0)); }

        .cfGameLeft{ display:flex; align-items:center; gap:14px; position:relative; z-index:2; }
        .cfGameRight{ display:flex; align-items:center; gap:10px; justify-content:flex-end; flex-wrap:wrap; position:relative; z-index:2; }

        /* ✅ Desktop: balance battle icon spacing between left username edge and right PFP. */
        @media (min-width: 641px){
          .cfGameLeft{
            display:grid !important;
            grid-template-columns: minmax(0, 1fr) 36px minmax(0, 1fr);
            align-items:center;
            width: min(560px, 100%);
            column-gap: 18px !important;
            row-gap: 0 !important;
          }
          .cfGameLeft > .cfGUser:first-child{
            justify-self:end;
          }
          .cfGameLeft > .cfMidIconWrap{
            justify-self:center;
            margin: 0 !important;
            transform: translateX(-6px);
          }
          .cfGameLeft > .cfGUser:last-child{
            justify-self:start;
          }
        }

        .cfBetOuter{
          border: 1px solid rgba(149, 122, 255, 0.25);
          background: rgba(103, 65, 255, 0.06);
          padding: 2px;
          border-radius: 999px;
          box-shadow: 0 10px 30px rgba(0,0,0,.25);
        }
        .cfBetInner{
          display:flex;
          align-items:center;
          gap:8px;
          padding: 0 14px;
          height: 40px;
          border-radius: 999px;
          background: rgba(0,0,0,0.35);
        }
        .cfSolSvg{ width:20px; height:20px; opacity:.95; flex:0 0 auto; }
        .cfBetAmt{ font-weight:1000; font-size:14px; color:#fff; font-variant-numeric: tabular-nums; }

        .cfBtnOuter{ background:transparent; padding:0; border-radius:999px; display:inline-flex; align-items:center; }
        .cfBtnFrame{
          height:44px;
          padding:2px;
          border-radius:999px;
          border: 1px solid rgba(149, 122, 255, 0.22);
          background: rgba(103, 65, 255, 0.06);
          display:flex;
          align-items:center;
        }
        .cfJoinFrame{ background: rgba(103, 65, 255, 0.14); border-color: rgba(149, 122, 255, 0.28); }
        .cfWatchFrame{ background: rgba(103, 65, 255, 0.06); }

        .cfBtnFace{
          height:100%;
          border-radius:999px;
          display:flex;
          align-items:center;
          justify-content:center;
          font-weight:1000;
          position:relative;
          overflow:hidden;
          transition: filter .18s ease, background .18s ease;
          text-shadow: rgba(0,0,0,.5) 0px 2px;
          padding: 0 16px;
          white-space: nowrap;
        }
        .cfJoinFace{ background: rgba(103,65,255,.52); color:#fff; font-size:14px; padding: 0 18px; }
        .cfJoinFace:hover{ filter: brightness(1.05); background: rgba(103,65,255,.62); }
        .cfWatchFace{ background: rgba(0,0,0,.25); color:#fff; font-size:13px; padding: 0 14px; }
        .cfWatchFace:hover{ filter: brightness(1.05); background: rgba(0,0,0,.32); }

        .cfEyeIcon{ width:20px; height:20px; color:#C4C4C4; filter: drop-shadow(0px 2px 0px rgba(0,0,0,0.5)); }

        .cfBtn{
          height: 38px;
          border: 1px solid rgba(149, 122, 255, 0.22);
          background: rgba(103, 65, 255, 0.06);
          color:#fff;
          font-weight:1000;
          border-radius:12px;
          padding: 0 12px;
          cursor:pointer;
          transition: transform .12s ease, filter .12s ease, background .12s ease;
          white-space: nowrap;
        }
        .cfBtn:hover{ transform: translateY(-1px); filter: brightness(1.06); background: rgba(103, 65, 255, 0.10); }
        .cfBtn:disabled{ opacity:.55; cursor:not-allowed; transform:none; filter:none; }
        .cfPopupJoinWrap .cfCallBotBtn{
          display:inline-flex;
          justify-content:center;
          align-items:center;
          height:38px;
          min-width:92px;
          padding:0 22px;
          border-radius:999px;
          border:1px solid rgba(174,147,255,.36);
          background:linear-gradient(160deg,rgba(149,122,255,.30),rgba(103,65,255,.16));
          -webkit-backdrop-filter:blur(12px) saturate(130%);
          backdrop-filter:blur(12px) saturate(130%);
          color:#fff;
          font-size:14px;
          font-weight:800;
          line-height:1;
          box-shadow:inset 0 1px 0 rgba(255,255,255,.10),0 5px 18px rgba(0,0,0,.15);
          transition:background .18s ease,border-color .18s ease,transform .18s ease;
        }
        .cfPopupJoinWrap .cfCallBotBtn:hover:not(:disabled){
          background:linear-gradient(160deg,rgba(149,122,255,.43),rgba(103,65,255,.24));
          border-color:rgba(190,166,255,.58);
        }
        .cfPopupJoinWrap .cfCallBotBtn:disabled{opacity:.5;cursor:not-allowed;transform:none;filter:none;}
        .cfPopupJoinWrap .cfCallBotBtn:focus-visible{outline:2px solid #bfa8ff;outline-offset:3px;}

        /* =========================
           ✅ POPUP LAYOUT MATCH (colors updated to match main window)
           ========================= */
        .cfModalBackdrop{
          position:fixed;
          inset:0;
          background: rgba(0,0,0,.55);
          backdrop-filter: blur(10px) saturate(150%);
          -webkit-backdrop-filter: blur(10px) saturate(150%);
          display:flex;
          align-items:center;
          justify-content:center;
          z-index: 1000;
          padding: 18px;
          padding-bottom: calc(18px + env(safe-area-inset-bottom));
          box-sizing: border-box;
        }

        .cfPopupOuter{
          position: relative;
          padding: 2px;
          border-radius: 18px;
          overflow: hidden;
          /* ✅ match main shell accents */
          background:
            linear-gradient(180deg, rgba(103,65,255,.22), rgba(0,0,0,0) 70%),
            linear-gradient(180deg, rgba(149,122,255,.14), rgba(255,255,255,.04));
          width: min(820px, calc(100vw - 36px));
          max-height: calc(100vh - 60px);
          box-shadow: 0 26px 90px rgba(0,0,0,.55);
        }

        .cfPopupInner{
          position: relative;
          width: 100%;
          height: 100%;
          border-radius: 14px;
          overflow: hidden;
          /* ✅ same card tone as main */
          background: var(--jpCard);
          border: 1px solid var(--jpBorder);
          backdrop-filter: blur(16px) saturate(160%);
          -webkit-backdrop-filter: blur(16px) saturate(160%);
          display:flex;
          flex-direction: column;
        }
        .cfPopupInner::after{
          content:"";
          position:absolute;
          inset:0;
          background:
            radial-gradient(circle at 12% 18%, rgba(103, 65, 255, 0.16), rgba(0,0,0,0) 55%),
            radial-gradient(circle at 88% 82%, rgba(149, 122, 255, 0.12), rgba(0,0,0,0) 60%);
          pointer-events:none;
          opacity: .9;
        }

        .cfPopupMain{
          position: relative;
          padding: 18px 14px;
          display:flex;
          align-items:center;
          justify-content:center;
          gap: 18px;
          flex: 1;
          min-height: 420px;
          min-height: min(420px, calc(100vh - 180px));
          /* ✅ match main card gradients */
          background:
            radial-gradient(900px 520px at 50% 110%, rgba(103,65,255,.10), transparent 55%),
            radial-gradient(900px 520px at 50% -10%, rgba(149,122,255,.08), transparent 55%),
            rgba(0,0,0,0.18);
          overflow: hidden;
          z-index: 1;
        }

        /* create still uses your existing create layout */
        .cfPopupMainCreate{
          align-items: stretch !important;
          justify-content: flex-start !important;
          min-height: 0 !important;
        }

        .cfPopupSide{
          display:flex;
          flex-direction: column;
          align-items:center;
          gap: 10px;
          width: 260px;
          min-width: 200px;
          transition: opacity .2s ease;
          padding: 8px 8px 0;
          box-sizing: border-box;
          overflow: hidden;
        }
        .cfPopupSideDim{ opacity: .55; }

        .cfPopupCenter{
          position: relative;
          display:flex;
          flex-direction: column;
          align-items:center;
          justify-content:center;
          gap: 14px;
          width: min(320px, 52vw);
          flex: 0 1 auto;
        }

        .cfPopupCoinShell{
          width: 260px;
          height: 260px;
          position: relative;
          display:flex;
          align-items:center;
          justify-content:center;
        }
        .cfPopupCoinShell .cfCoinStage{ width: 220px; height: 220px; }
        .cfPopupCoinShell .cfCoin3D{ width: 140px; height: 140px; }

        .cfPopupJoinWrap{
          position: relative;
          height: 52px;
          display:flex;
          align-items:center;
          justify-content:center;
          gap: 10px;
          flex-wrap: wrap;
        }

        .cfBtnRadial{
          position:absolute;
          inset:0;
          /* ✅ match accent instead of pink/purple mix */
          background: radial-gradient(68.53% 169.15% at 50% -27.56%, rgba(149,122,255,.85) 0%, rgba(103,65,255,.85) 100%);
          opacity: 0;
          transition: opacity .3s ease;
          mix-blend-mode: screen;
          pointer-events:none;
        }

        .cfPopupJoinBtnOuter{
          background: rgba(103, 65, 255, 0.08);
          padding: 3px;
          border-radius: 999px;
          border: 1px solid rgba(149, 122, 255, 0.18);
          box-shadow: 0 14px 40px rgba(0,0,0,.35);
        }
        .cfPopupJoinBtnFrame{
          padding: 2px;
          border-radius: 999px;
          border: 1px solid rgba(149, 122, 255, 0.28);
          background: rgba(103, 65, 255, 0.14);
        }
        .cfPopupJoinBtn{
          border: 0;
          width: auto;
          height: 40px;
          border-radius: 999px;
          padding: 0 22px;
          /* ✅ same as main "Join" tone */
          background: rgba(103,65,255,.52);
          color:#fff;
          font-weight: 950;
          font-size: 14px;
          cursor:pointer;
          position:relative;
          overflow:hidden;
          text-shadow: rgba(0,0,0,.5) 0px 2px;
          transition: filter .18s ease, background .18s ease, transform .18s ease;
          display:inline-flex;
          align-items:center;
          justify-content:center;
          white-space: nowrap;
        }
        .cfPopupJoinBtn:hover{ filter: brightness(1.06); background: rgba(103,65,255,.62); transform: translateY(-1px); }
        .cfPopupJoinBtn:hover .cfBtnRadial{ opacity: .20; }
        .cfPopupJoinBtn:disabled{ opacity:.50; cursor:not-allowed; filter:none; transform:none; }

        /* ✅ Popup user stack layout (matches the good version) */
        .cfPopupMain .cfGUser{ flex-direction: column; align-items: center; gap: 10px; }
        .cfPopupMain .cfGAvatarWrap{ width: 56px; height: 56px; }
        .cfPopupMain .cfGCornerCoin{ width: 30px; height: 30px; right: -6px; top: -6px; }
        .cfPopupMain .cfGAvatarShell{ border-radius: 22px; }
        .cfPopupMain .cfGAvatarInner{ border-radius: 20px; }
        .cfPopupMain .cfGAvatarFrame{ border-radius: 18px; }
        .cfPopupMain .cfGAvatarFallback{ font-size: 22px; }

        .cfPopupMain .cfGNameRow{
          display: flex !important;
          flex-direction: row;
          align-items: center;
          justify-content: center;
          gap: 10px;
          width: min(240px, 100%);
          max-width: 100%;
          padding: 0 6px;
          box-sizing: border-box;
          white-space: nowrap;
          overflow: hidden;
        }
        .cfPopupMain .cfGNameText{
          text-align: center;
          max-width: 160px;
          min-width: 0;
          overflow:hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-size: 16px;
          font-weight: 950;
        }
        .cfPopupMain .cfGLvlInner{ width: 36px; height: 24px; font-size: 12px; }

        /* ===================== MOBILE POPUP OVERRIDES (same as good version) ===================== */
        @media (max-width: 640px){
          .cfModalBackdrop{ padding: 10px; align-items: center; }
          .cfPopupOuter{ width: min(820px, calc(100vw - 20px)); max-height: calc(100vh - 24px); }
          .cfPopupInner{ max-height: calc(100vh - 24px); }

          .cfPopupMain{ align-items: center; justify-content: center; padding: 14px 12px; gap: 10px; min-height: 0; flex: 1; }

          .cfPopupSide{ width: 44%; min-width: 0; padding: 0 6px; }
          .cfPopupCenter{ width: min(240px, 52vw); }

          .cfPopupCoinShell{ width: 200px; height: 200px; }
          .cfPopupCoinShell .cfCoinStage{ width: 170px; height: 170px; }
          .cfPopupCoinShell .cfCoin3D{ width: 120px; height: 120px; }

          .cfPopupMain .cfGAvatarWrap{ width: 46px; height: 46px; }
          .cfPopupMain .cfGCornerCoin{ width: 24px; height: 24px; right: -5px; top: -5px; }
          .cfPopupMain .cfGAvatarShell{ border-radius: 18px; }
          .cfPopupMain .cfGAvatarInner{ border-radius: 16px; }
          .cfPopupMain .cfGAvatarFrame{ border-radius: 14px; }
          .cfPopupMain .cfGAvatarFallback{ font-size: 18px; }

          .cfPopupMain .cfGNameRow{
            width: 100% !important;
            max-width: 100% !important;
            gap: 8px !important;
            padding: 0 4px !important;
            margin-top: -10px !important;
          }
          .cfPopupMain .cfGNameText{
            max-width: 100% !important;
            font-size: 12px !important;
          }
         /* ✅ POPUP: level glow should be a clean ring (no blur), same as poker */



          .cfPopupMain .cfGLvlInner{
            width: 26px !important;
            height: 18px !important;
            font-size: 10px !important;
          }

          .cfPopupJoinBtn{ height: 36px; font-size: 13px; padding: 0 20px; }
          .cfPopupJoinWrap{ height: 46px; }

          /* ✅ MOBILE GAME POPUP: TRIANGLE LAYOUT */
          .cfPopupMainGame{
            position: relative !important;
            display: block !important;
            min-height: 360px !important;
            padding: 14px 12px 16px !important;
          }

          .cfPopupMainGame .cfPopupCenter{
            position: absolute !important;
            top: 46px !important;
            left: 50% !important;
            transform: translateX(-50%) !important;
            width: 230px !important;
            max-width: 80vw !important;
            z-index: 5 !important;
          }

          .cfPopupMainGame .cfPopupCoinShell{ width: 200px !important; height: 200px !important; }
          .cfPopupMainGame .cfPopupCoinShell .cfCoinStage{ width: 170px !important; height: 170px !important; }
          .cfPopupMainGame .cfPopupCoinShell .cfCoin3D{ width: 120px !important; height: 120px !important; }

          .cfPopupMainGame .cfPopupSide{
            position: absolute !important;
            bottom: 26px !important;
            width: 160px !important;
            min-width: 0 !important;
            padding: 0 !important;
            z-index: 4 !important;
            overflow: visible !important;
          }
          .cfPopupMainGame .cfPopupSideLeft{ left: 6px !important; transform: translateX(-4px) !important; }
          .cfPopupMainGame .cfPopupSideRight{ right: 6px !important; transform: translateX(4px) !important; }

          /* ✅ Join/Watch popup: push name + level DOWN a bit */
.cfPopupMainGame .cfGUser{
  gap: 6px !important;
  transform: translateY(0px) !important;   /* was -10px */
}

.cfPopupMainGame .cfGNameRow{
  margin-top: 6px !important;             /* was -12px */
}


          .cfPopupMainGame .cfPopupJoinWrap{ height: auto !important; margin-top: 6px !important; }
        }

        /* Coin */
        .cfCoinStage{ width:132px; height:132px; perspective: 900px; display:flex; align-items:center; justify-content:center; }
        .cfCoin3D{
          width:132px; height:132px;
          border-radius:999px;
          position:relative;
          transform-style: preserve-3d;
          will-change: transform;
          box-shadow: 0 24px 70px rgba(0,0,0,.55), inset 0 0 0 6px rgba(255,255,255,.03);
          border:1px solid rgba(255,255,255,.16);
          background:
            radial-gradient(circle at 35% 30%, rgba(255,255,255,.22), transparent 45%),
            radial-gradient(circle at 65% 70%, rgba(124,58,237,.25), transparent 55%),
            linear-gradient(145deg, rgba(255,255,255,.06), rgba(0,0,0,.25));
          overflow: visible;
        }
        .cfCoinFace{ position:absolute; inset:0; border-radius:999px; overflow:hidden; display:flex; align-items:center; justify-content:center; backface-visibility: hidden; -webkit-backface-visibility: hidden; transform-style: preserve-3d; user-select:none; }
        .cfCoinFace img{ width:100%; height:100%; object-fit: cover; border-radius:999px; display:block; user-select:none; -webkit-user-drag:none; }
        .cfCoinFront{ transform: rotateY(0deg) translateZ(2px); }
        .cfCoinBack{ transform: rotateY(180deg) translateZ(2px); }

        .cfCoinSpin{ animation: cfFlipSpin ${ANIM_DURATION_MS}ms cubic-bezier(.15,.75,.10,1) forwards; }
        @keyframes cfFlipSpin{ from { transform: rotateY(var(--from-rot, 0deg)); } to { transform: rotateY(calc(var(--to-rot, 0deg) + 1440deg)); } }

        .cfCoinFlipOnce{ animation: cfFlipOnce var(--dur, 900ms) cubic-bezier(.15,.75,.10,1) forwards; }
        @keyframes cfFlipOnce{ from { transform: rotateY(var(--from-rot, 0deg)); } to { transform: rotateY(var(--to-rot, 0deg)); } }

        .cfCoinSettleFx{
          position:absolute;
          inset: 34px;
          border-radius:999px;
          pointer-events:none;
          display:flex;
          align-items:center;
          justify-content:center;
          z-index:8;
        }
        .cfCoinSettleFx::before,
        .cfCoinSettleFx::after{
          content:none !important;
          display:none !important;
        }
        .cfPopupCoinShell .cfCoinStage.cfCoinBehindCountdown{opacity:.48;transition:opacity 160ms ease-out;}
        .cfPopupCoinShell .cfCoinStage.cfCoinRevealing{animation:cfCoinReveal ${COIN_REVEAL_MS}ms ease-out both;}
        @keyframes cfCoinReveal{from{opacity:.48}to{opacity:1}}
        @media(prefers-reduced-motion:reduce){.cfPopupCoinShell .cfCoinStage.cfCoinRevealing{animation:none}}
        .cfCountdownOverlay{
          inset:0;
          background:radial-gradient(circle,rgba(10,8,20,.45) 0%,rgba(10,8,20,.20) 36%,transparent 68%);
        }
        .cfCountdownNumber{
          color:#fff;
          font-size:clamp(48px,8vw,76px);
          font-weight:900;
          line-height:1;
          font-variant-numeric:tabular-nums;
          text-shadow:0 2px 4px #080611,0 0 18px #957aff,0 0 36px #6741ff;
          animation:cfCountdownTick 1s cubic-bezier(.2,.7,.2,1) both;
        }
        @keyframes cfCountdownTick{
          0%{opacity:0;transform:scale(1.12)}
          15%,76%{opacity:1;transform:scale(1)}
          100%{opacity:0;transform:scale(.96)}
        }
        @media(prefers-reduced-motion:reduce){.cfCountdownNumber{animation:none}}
        .cfCoinLoadingMark{
          position:relative;
          z-index:2;
          width: 28px;
          height: 28px;
          border-radius:999px;
          border: 3px solid rgba(255,255,255,.18);
          border-top-color: rgba(255,255,255,.96);
          border-right-color: rgba(45,212,255,.92);
          animation: cfRgbRingSpin .62s linear infinite;
          box-shadow: 0 0 18px rgba(45,212,255,.22);
          background: rgba(0,0,0,.16);
        }
        @keyframes cfRgbRingSpin{
          from{ transform: rotate(0deg); }
          to{ transform: rotate(360deg); }
        }

        /* Popup coin should show only the token artwork, not a gray backing circle. */
        .cfPopupCoinShell .cfCoin3D{
          background: transparent !important;
          border: 0 !important;
          box-shadow: none !important;
          overflow: visible !important;
        }
        .cfPopupCoinShell .cfCoinFace{
          overflow: visible !important;
          background: transparent !important;
        }
        .cfPopupCoinShell .cfCoinFace img{
          object-fit: contain !important;
          border-radius: 0 !important;
          filter: drop-shadow(0 18px 32px rgba(0,0,0,.55));
        }

        .cfOutcomeCoinPill{
          position:absolute;
          left:50%;
          top:50%;
          transform: translate(-50%, -50%);
          z-index: 18;
          display:inline-flex;
          align-items:center;
          justify-content:center;
          gap:6px;
          min-width: 84px;
          padding: 8px 12px;
          border-radius: 999px;
          font-size: 13px;
          font-weight: 1000;
          color:#fff;
          letter-spacing:.12px;
          box-shadow: 0 18px 44px rgba(0,0,0,.42), inset 0 1px 0 rgba(255,255,255,.16);
          backdrop-filter: blur(10px) saturate(145%);
          -webkit-backdrop-filter: blur(10px) saturate(145%);
          animation: cfOutcomePopIn .18s ease both, cfOutcomePulse 1.55s ease-in-out infinite;
          pointer-events:none;
          white-space:nowrap;
        }
        .cfOutcomeCoinPillWin{
          border: 1px solid rgba(34,197,94,.42);
          background: linear-gradient(180deg, rgba(34,197,94,.88), rgba(21,128,61,.78));
          text-shadow: 0 2px 0 rgba(0,0,0,.28);
        }
        .cfOutcomeCoinPillLose{
          border: 1px solid rgba(248,113,113,.44);
          background: linear-gradient(180deg, rgba(239,68,68,.90), rgba(153,27,27,.78));
          text-shadow: 0 2px 0 rgba(0,0,0,.30);
        }
        .cfOutcomeCoinPill .cfSolInlineIcon{ width: 15px; height: 15px; }
        @keyframes cfOutcomePopIn{
          from{ opacity:0; transform: translate(-50%, -50%) scale(.86); }
          to{ opacity:1; transform: translate(-50%, -50%) scale(1); }
        }
        @keyframes cfOutcomePulse{
          0%,100%{ filter: brightness(1); }
          50%{ filter: brightness(1.12); }
        }

        /* Avatars (base) */
        .cfGUser{ display:flex; align-items:center; gap: 16px; }
        .cfGUserDim{ opacity:.55; }
        .cfGAvatarWrap{ position: relative; width: 56px; height: 56px; flex: 0 0 auto; }
        @media (min-width: 640px){ .cfGAvatarWrap{ width: 40px; height: 40px; } }
        .cfGCornerCoin{ position:absolute; right: -6px; top: -6px; width: 24px; height: 24px; z-index: 10; }
        @media (min-width: 640px){ .cfGCornerCoin{ right: -4px; top: -4px; width: 20px; height: 20px; } }
        .cfGAvatarShell{
  width: 100%;
  height: 100%;
  border-radius: 11px; /* keep box */
  overflow: hidden;

  background: rgba(103, 65, 255, 0.06);
  padding: 1px;

  border: 1px solid var(--pfpBorder, rgba(149, 122, 255, 0.18));

  /* ✅ Poker-style ring glow (spread, no blur) */
  box-shadow:
    0 0 0 3px var(--pfpGlow, rgba(0,0,0,0)),
    0 14px 26px rgba(0,0,0,0.30);

  transform: translateZ(0);
}

        .cfGAvatarInner{
          width:100%;
          height:100%;
          border-radius: 10px;
          overflow:hidden;
          border: 1px solid rgba(255,255,255,.08);
          position:relative;
          background: rgba(0,0,0,0.35);
        }
        .cfGAvatarInnerDim{ opacity:.50; }
        .cfGAvatarShine{ position:absolute; inset:0; background: linear-gradient(to bottom, #ffffff, rgba(255,255,255,0)); opacity: .20; pointer-events:none; z-index: 1; }
        .cfGAvatarFrame{
          position: relative;
          z-index: 3;
          width:100%;
          height:100%;
          border-radius: 8px;
          overflow:hidden;
          border: 1px solid rgba(0,0,0,.35);
          background: rgba(89,89,89,.55);
          display:flex;
          align-items:center;
          justify-content:center;
        }
        .cfGAvatarFrameDim{ background: transparent; }
        .cfGAvatarImg{ width:100%; height:100%; object-fit: cover; object-position: center; display:block; user-select:none; -webkit-user-drag:none; }
        .cfGAvatarFallback{ font-weight: 950; font-size: 14px; color: rgba(255,255,255,.9); }
        /* Avatars (base) */
.cfGNameRow{
  display:flex;              /* ✅ show on mobile */
  align-items:center;
  gap:10px;
  width: 7.5em;
  white-space: nowrap;
  overflow:hidden;
}

/* (optional) tighten on mobile so it fits better */
@media (max-width: 640px){
  .cfGNameRow{ width: 110px; gap: 8px; }
  .cfGNameText{ font-size: 12px; }
  .cfGLvlInner{ width: 26px; height: 18px; font-size: 10px; }
}

        .cfGLvlOuter{
  position: relative;
  padding: 1px;
  border-radius: 999px;          /* ✅ pill */
  overflow: hidden;              /* ✅ clip glow */
  background: rgba(0,0,0,.18);
  border: 1px solid var(--lvlBorder, rgba(97,97,97,.9));
  box-shadow: inset 0 0 0 1px rgba(255,255,255,.06);
  transform: translateZ(0);      /* ✅ cleaner on GPU */
}

.cfGLvlOuter::before{
  content:"";
  position:absolute;
  inset:0;                       /* ✅ no big rectangle */
  border-radius: 999px;          /* ✅ match pill */
  pointer-events:none;
  opacity: 0.95;
  background: radial-gradient(circle at 30% 30%,
    var(--lvlGlow, rgba(103,65,255,.35)) 0%,
    rgba(0,0,0,0) 70%
  );
}

.cfGLvlInner{
  position: relative;
  z-index: 1;
  min-width: 28px;
  height: 20px;
  padding: 0 8px;                /* ✅ keeps it pill even for 2-3 digits */
  display:flex;
  align-items:center;
  justify-content:center;
  border-radius: 999px;          /* ✅ pill */
  background: rgba(0,0,0,0.25);  /* ✅ stable (don’t use gradient bg here) */
  color: var(--lvlText, #D2D2D2);
  font-weight: 950;
  font-size: 11px;
  text-shadow: 0 2px 0 rgba(0,0,0,.45);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.08);
}

        .cfGNameText{
          flex: 1;
          min-width: 0;
          overflow:hidden;
          text-overflow: ellipsis;
          font-weight: 800;
          font-size: 14px;
          color: #ffffff;
        }
        .cfGNameRowDim .cfGNameText{ color: rgba(180,180,180,1); }

        .cfMidIconWrap{ position: relative; width: 28px; height: 28px; flex: 0 0 auto; margin: 0 6px; }
        @media (min-width: 640px){ .cfMidIconWrap{ width: 32px; height: 32px; } }
        .cfMidIconGlow{
          position:absolute; top:0; left:50%;
          transform: translateX(-50%);
          width: 26px; height: 26px;
          background: rgba(103,65,255,0.65);
          filter: blur(18px);
          border-radius:999px;
          opacity: 0.14;
          transition: opacity .25s ease;
          pointer-events:none;
        }
        .cfGameItemInner:hover .cfMidIconGlow{ opacity: .22; }
        .cfMidIconImg{
          position:absolute; inset:0;
          width:100%; height:100%;
          object-fit: contain;
          opacity: .92;
          filter: drop-shadow(0px 2px 0px rgba(0,0,0,0.55));
          user-select:none;
          -webkit-user-drag:none;
          pointer-events:none;
        }

        /* ===================== CREATE POPUP (your existing create layout) ===================== */
        .cfCreateWrap{
          width: 100%;
          max-width: 560px;
          margin: 0 auto;
          display:flex;
          flex-direction: column;
          gap: 12px;
        }
        .cfCreateMetaRow{
          display:flex;
          align-items:flex-start;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }
        .cfCreateCoinRow{
          display:flex;
          align-items:center;
          justify-content:center;
          margin-top: 0 !important;
        }
        .cfCreateControls{
          display:flex;
          align-items:center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }
        .cfCreateControlsLeft{ display:flex; align-items:center; gap: 10px; flex-wrap: wrap; }
        .cfCreateControlsRight{ display:flex; align-items:center; gap: 10px; flex-wrap: wrap; }
        .cfCreateBetRow{
          display:flex;
          align-items:center;
          gap: 10px;
          flex-wrap: nowrap;
        }
        .cfCreateBetRow .cfInputWrap{ flex:1; min-width:0 !important; }

        .cfCreateBtnPrimary{
          height: 44px;
          padding: 0 16px;
          border-radius: 14px;
          border: 1px solid rgba(149, 122, 255, 0.35);
          background: rgba(103, 65, 255, 0.52);
          color: #fff;
          font-weight: 1000;
          cursor: pointer;
          white-space: nowrap;
          box-shadow: 0 0 0 1px rgba(149, 122, 255, 0.10);
          transition: transform 0.12s ease, filter 0.12s ease, background 0.12s ease;
        }
        .cfCreateBtnPrimary:hover{
          transform: translateY(-1px);
          filter: brightness(1.06);
          background: rgba(103, 65, 255, 0.62);
        }
        .cfCreateBtnPrimary:disabled{
          opacity: 0.55;
          cursor: not-allowed;
          transform:none;
          filter:none;
        }

        .cfCreateCoinRow .cfCoinStage{
          width: clamp(150px, 46vw, 190px) !important;
          height: clamp(150px, 46vw, 190px) !important;
        }
        .cfCreateCoinRow .cfCoin3D{
          width: clamp(112px, 34vw, 138px) !important;
          height: clamp(112px, 34vw, 138px) !important;
        }

        .cfToggle{
          display:flex;
          padding: 2px;
          border-radius: 999px;
          border: 1px solid rgba(149,122,255,0.22);
          background: rgba(103,65,255,0.06);
        }
        .cfToggleBtn{
          border:0;
          background:transparent;
          color: rgba(207,200,255,0.78);
          font-weight: 1000;
          padding: 8px 12px;
          border-radius: 999px;
          cursor:pointer;
          white-space: nowrap;
        }
        .cfToggleBtnActive{ background: rgba(103,65,255,0.22); color: #fff; }

        .cfInputWrap{
          position: relative;
          display:flex;
          align-items:center;
          gap:10px;
          padding: 10px 12px;
          border-radius: 14px;
          border: 1px solid rgba(149,122,255,0.28);
          background: rgba(103,65,255,0.06);
          box-sizing: border-box;
        }
        .cfSolPill{
          width: 20px;
          height: 20px;
          border-radius: 0;
          border: 0;
          background: transparent;
          display:flex;
          align-items:center;
          justify-content:center;
          flex: 0 0 auto;
          box-shadow: none;
        }
        .cfSolIcon{ width: 18px; height: 18px; display:block; opacity: .96; filter: drop-shadow(0 2px 4px rgba(0,0,0,.45)); }
        .cfInput{
          flex: 1;
          border: 0;
          outline: none;
          background: transparent;
          color:#fff;
          font-weight: 1000;
          font-size: 16px;
          min-width: 0;
        }
        .cfInput::placeholder{ color: rgba(207,200,255,0.55); font-weight: 900; }

        /* ===================== MOBILE OPT (non-popup parts) ===================== */
        @media (max-width: 640px){
          .cfPage{ padding: 15px 10px calc(76px + env(safe-area-inset-bottom)); }
          .cfTopBar{ padding: 12px 12px; }
          .cfHeaderBtn{ height: 36px; padding: 0 10px; gap: 8px; }
          .cfHeaderBtnText{ font-size: 13px; }
          .cfHeaderStatusPills{ gap: 6px; }
          .cfHeaderStatusPill{ height: 30px; min-width: 38px; padding: 0 9px; font-size: 11px; }

          .cfCreatePanel{ margin-top: 12px; padding: 10px; border-radius: 18px; }
          .cfCreatePanelTop{ grid-template-columns: 1fr; gap: 8px; }
          .cfCreateMetricBox{ min-height: 42px; padding: 9px 10px; }
          .cfCreateMainGrid{ grid-template-columns: 1fr; gap: 10px; }
          .cfSideSelectCard{ min-height: 84px; border-radius: 16px; }
          .cfSideSelectCoin{ width: 36px; height: 36px; }
          .cfSideSelectText{ font-size: 13px; }
          .cfWagerPanel{ padding: 10px; border-radius: 16px; }
          .cfCreateBetRowTop{ flex-direction: column; align-items: stretch; gap: 0; }
          .cfCreatePanelButton{ width: auto; min-width: 92px; height: 42px; }
          .cfQuickAddRow{ display:grid; grid-template-columns: 1fr 1fr; gap: 8px; }
          .cfQuickAddBtn{ width: 100%; }

          .cfCardInner{ padding: 12px; }
          .cfGameItemInner{ padding: 14px 12px; gap: 10px; }
          .cfGameLeft{ width: 100%; justify-content: space-between; gap: 10px; }
          .cfGameRight{ width: 100%; justify-content: center; row-gap: 8px; }

          .cfBtnFrame{ height: 40px; }
          .cfJoinFace{ font-size: 13px; padding: 0 14px; }
          .cfWatchFace{ font-size: 12px; padding: 0 12px; }

          /* create popup stacks */
          .cfCreateWrap{ gap: 10px; }
          .cfCreateMetaRow{ flex-direction: column; align-items: flex-start; gap: 6px; }
          .cfCreateControlsRight{
            width: 100%;
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
          }
          .cfCreateControlsLeft{ width: 100%; }
          .cfToggle{ width: 100%; justify-content: center; }

          .cfCreateBetRow{
            flex-direction: column;
            align-items: stretch;
            gap: 8px;
          }
          .cfCreateBetRowTop{
            flex-direction: column !important;
            align-items: stretch !important;
            gap: 0 !important;
          }
          .cfCreateBtnPrimary{ width: 100%; height: 40px; }
          .cfCreatePanelButton{ width: auto !important; min-width: 92px !important; height: 42px !important; }
          .cfBtn{ height: 40px; }
        }

        /* =========================================================
   ✅ HARD FIX: stop game rows from overflowing right on mobile
   (same layout, just forced shrink)
   ========================================================= */
@media (max-width: 640px){

  /* make sure nothing inside can force horizontal scroll */
  .cfPage, .cfWrap { overflow-x: hidden !important; }

  /* the game card itself must not allow children to push width */
  .cfGameItemInner{
    max-width: 100% !important;
    overflow: hidden !important;
  }

  /* LEFT side row (creator + middle icon + joiner) */
  .cfGameLeft{
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    gap: 6px !important;              /* tighten */
    overflow: hidden !important;      /* clip any glow */
  }
  .cfGameLeft > *{ min-width: 0 !important; }

  /* ✅ key: make each user block share width and shrink */
  .cfGameLeft .cfGUser{
    flex: 1 1 0 !important;           /* share space */
    min-width: 0 !important;
    gap: 8px !important;              /* tighter than desktop */
  }

  /* shrink avatar a touch */
  .cfGameLeft .cfGAvatarWrap{
    width: 40px !important;
    height: 40px !important;
    flex: 0 0 auto !important;
  }
  .cfGameLeft .cfGCornerCoin{
    width: 18px !important;
    height: 18px !important;
    right: -4px !important;
    top: -4px !important;
  }

  /* shrink middle icon */
  .cfGameLeft .cfMidIconWrap{
    width: 20px !important;
    height: 20px !important;
    margin: 0 2px !important;
    flex: 0 0 auto !important;
  }
  .cfGameLeft .cfMidIconGlow{
    width: 18px !important;
    height: 18px !important;
    filter: blur(12px) !important;
  }

  /* ✅ key: remove fixed name-row width and cap it */
  .cfGameLeft .cfGNameRow{
    width: auto !important;           /* overrides 7.5em / 110px */
    max-width: 100% !important;
    min-width: 0 !important;
    gap: 6px !important;
  }

  /* cap the actual name text so it can't force width */
  .cfGameLeft .cfGNameText{
    min-width: 0 !important;
    max-width: clamp(44px, 16vw, 86px) !important;
    overflow: hidden !important;
    text-overflow: ellipsis !important;
    white-space: nowrap !important;
    font-size: 12px !important;
  }

  /* slightly tighter level pill so it doesn't widen the row */
  .cfGameLeft .cfGLvlInner{
    min-width: 20px !important;
    height: 18px !important;
    padding: 0 6px !important;
    font-size: 10px !important;
  }
}

/* =========================================================
   ✅ MOBILE: keep same layout, NO clipping of PFP / corner coin
   - removes the overflow clipping we added
   - adds tiny safe padding so the left PFP + right coin stay visible
   - pulls the corner coin slightly inward on mobile
   ========================================================= */
@media (max-width: 640px){

  /* keep the page from scrolling sideways, but DON'T clip inside rows */
  .cfPage, .cfWrap { overflow-x: hidden !important; }

  /* undo the clipping that was cutting avatars/coins */
  .cfGameItemInner,
  .cfGameLeft{
    overflow: visible !important;
  }

  /* give the left/right a little breathing room so nothing hits the card edge */
  .cfGameItemInner{
    padding-left: 12px !important;
    padding-right: 12px !important;
  }

  /* still enforce shrink so it fits, but don't hide overflow */
  .cfGameLeft{
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    gap: 6px !important;
    padding: 2px 4px !important;     /* ✅ keeps left PFP + right coin visible */
    box-sizing: border-box !important;
  }
  .cfGameLeft > *{ min-width: 0 !important; }

  /* each user block shares width */
  .cfGameLeft .cfGUser{
    flex: 1 1 0 !important;
    min-width: 0 !important;
    gap: 8px !important;
  }

  /* avatar slightly smaller to reduce squeeze */
  .cfGameLeft .cfGAvatarWrap{
    width: 42px !important;
    height: 42px !important;
    flex: 0 0 auto !important;
    overflow: visible !important;     /* ✅ allow glow/coin */
  }

  /* ✅ pull the corner coin IN so it doesn't get cut */
  .cfGameLeft .cfGCornerCoin{
    width: 18px !important;
    height: 18px !important;
    right: -1px !important;           /* was -6 */
    top: -1px !important;             /* was -6 */
  }

  /* middle icon slightly smaller */
  .cfGameLeft .cfMidIconWrap{
    width: 20px !important;
    height: 20px !important;
    margin: 0 2px !important;
    flex: 0 0 auto !important;
  }

  /* name row must shrink (this is the overflow root cause) */
  .cfGameLeft .cfGNameRow{
    width: auto !important;
    max-width: 100% !important;
    min-width: 0 !important;
    gap: 6px !important;
  }

  .cfGameLeft .cfGNameText{
    min-width: 0 !important;
    max-width: clamp(52px, 18vw, 92px) !important;
    overflow: hidden !important;
    text-overflow: ellipsis !important;
    white-space: nowrap !important;
    font-size: 12px !important;
  }

  .cfGameLeft .cfGLvlInner{
    min-width: 20px !important;
    height: 18px !important;
    padding: 0 6px !important;
    font-size: 10px !important;
  }
}
/* =========================================================
   ✅ POPUP: make level glow match the "Waiting..." style
   - remove the ring override we added for popup
   - use the same ::before radial glow as the normal rows
   ========================================================= */
.cfPopupMain .cfGLvlOuter{
  /* kill the ring-style box-shadow override */
  box-shadow: inset 0 0 0 1px rgba(255,255,255,.06) !important;
}

/* restore the soft radial glow exactly like the base style */
.cfPopupMain .cfGLvlOuter::before{
  content:"" !important;
  position:absolute !important;
  inset:0 !important;
  border-radius: 999px !important;
  pointer-events:none !important;
  opacity: 0.95 !important;
  background: radial-gradient(circle at 30% 30%,
    var(--lvlGlow, rgba(103,65,255,.35)) 0%,
    rgba(0,0,0,0) 70%
  ) !important;
}

/* (optional) ensure popup doesn't re-introduce a hard ring on mobile */
@media (max-width: 640px){
  .cfPopupMain .cfGLvlOuter{
    box-shadow: inset 0 0 0 1px rgba(255,255,255,.06) !important;
  }
}
/* =========================================================
   ✅ POPUP (MOBILE): make level glow match "Waiting..."
   (radial ::before glow, NO ring)
   ========================================================= */
@media (max-width: 640px){
  .cfPopupMain .cfGLvlOuter{
    /* no ring */
    box-shadow: inset 0 0 0 1px rgba(255,255,255,.06) !important;
  }

  .cfPopupMain .cfGLvlOuter::before{
    content:"" !important;
    position:absolute !important;
    inset:0 !important;
    border-radius: 999px !important;
    pointer-events:none !important;
    opacity: 0.95 !important;
    background: radial-gradient(circle at 30% 30%,
      var(--lvlGlow, rgba(103,65,255,.35)) 0%,
      rgba(0,0,0,0) 70%
    ) !important;
  }
}

.cfGUserClickable .cfGAvatarShell {
  transition: transform 0.12s ease, filter 0.12s ease;
}
.cfGUserClickable:hover .cfGAvatarShell {
  transform: translateY(-1px);
  filter: brightness(1.05);
}

.cfReplayLoser .cfGAvatarShell,
.cfReplayLoser .cfGNameText{
  filter: blur(1px) grayscale(.18);
  opacity: .58;
}
.cfReplayLoser .cfGCornerCoin{
  opacity: .58;
}
/* inline SOL unit (icon instead of text) */
.cfSolInline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.cfSolInlineIcon {
  width: 14px;
  height: 14px;
  opacity: 0.95;
  flex: 0 0 auto;
  display: block;
  filter: drop-shadow(0px 2px 0px rgba(0,0,0,0.45));
}
@media (max-width: 640px){
  /* keep toggle left + quick-add right on ONE row */
  .cfCreateControls{
    display:flex !important;
    align-items:center !important;
    justify-content:space-between !important;
    flex-wrap: nowrap !important;
    gap: 10px !important;
  }

  .cfCreateControlsLeft{
    width:auto !important;
    flex: 1 1 auto !important;
    min-width: 0 !important;
  }

  .cfToggle{
    width:auto !important;          /* stop it from taking full width */
    justify-content:flex-start !important;
  }

  .cfCreateControlsRight{
    width:auto !important;          /* stop it from dropping to its own row */
    display:flex !important;        /* not grid */
    gap: 8px !important;
    flex: 0 0 auto !important;
  }

  /* optional: slightly smaller on very small screens */
  .cfCreateControlsRight .cfBtn{
    height: 38px !important;
    padding: 0 12px !important;
  }
}

/* ✅ MOBILE: reduce gap between rows and Lobby/My Games card edges */
@media (max-width: 640px){
  /* pull each row outward to cancel the card inner padding */
  .cfGameItemOuter{
    margin-left: -4px !important;
    margin-right: -4px !important;
    padding-left: 0 !important;
    padding-right: 0 !important;
  }

  /* keep a tiny safe inset so nothing touches the card border */
  .cfGameItemInner{
    padding-left: 12px !important;
    padding-right: 12px !important;
  }
}


        @media (max-width: 760px){
          .cfCreatePanel{
            padding: 10px;
          }
          .cfCreateCompactTop{
            justify-content:flex-end !important;
            margin-bottom: 6px;
            column-gap: 10px;
          }
          .cfWagerMetaRow{
            margin-bottom: 5px;
          }
          .cfWagerLine{
            grid-template-columns: minmax(0, 1fr) auto;
            grid-template-areas:
              "input quick"
              "side create";
            align-items:center;
            gap: 8px;
          }
          .cfWagerLine > .cfCreateBetRowTop{
            grid-area: input;
            min-width:0;
          }
          .cfWagerLine > .cfQuickAddInline{
            grid-area: quick;
            display:grid;
            grid-template-columns: 1fr;
            gap: 6px;
            justify-content:stretch;
            align-self:stretch;
          }
          .cfWagerLine > .cfSideMiniGroup{
            grid-area: side;
            justify-content:flex-start;
            gap: 12px;
            min-height: 45px;
          }
          .cfWagerLine > .cfCreatePanelButton{
            grid-area: create;
            width:100% !important;
            min-width: 104px !important;
            height: 44px !important;
          }
          .cfQuickAddBtn{
            width: 58px !important;
            min-width: 58px !important;
            height: 32px !important;
            border-radius: 11px !important;
            padding: 0 8px !important;
            font-size: 12px !important;
          }
          .cfInputWrap{
            min-height: 44px;
            padding: 9px 10px;
          }
          .cfSideMiniBtn{ width:42px; height:42px; }
          .cfSideMiniCoin{ width:35px; height:35px; }
        }



        /* ✅ Clean selected coin glow: hover no longer fights active state. */
        .cfSideMiniBtn{
          transition: transform .035s ease-out, filter .035s ease-out, opacity .035s ease-out !important;
        }
        .cfSideMiniCoin{
          transition: transform .035s ease-out, filter .035s ease-out !important;
        }
        .cfSideMiniBtn:not(.cfSideMiniBtnActive):hover{
          transform: translateY(-1px) scale(1.035) !important;
          filter: brightness(1.08) !important;
        }
        .cfSideMiniBtnActive,
        .cfSideMiniBtnActive:hover{
          transform: translateY(-1px) scale(1.06) !important;
          filter: drop-shadow(0 0 12px rgba(149,122,255,.68)) drop-shadow(0 0 20px rgba(103,65,255,.38)) !important;
        }
        .cfSideMiniBtnActive .cfSideMiniCoin,
        .cfSideMiniBtnActive:hover .cfSideMiniCoin{
          transform: scale(1.06) !important;
          filter: drop-shadow(0 0 10px rgba(255,255,255,.28)) drop-shadow(0 0 18px rgba(149,122,255,.54)) !important;
        }

        @media (max-width: 760px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1fr) auto !important;
            grid-template-areas:
              "input quick"
              "side create" !important;
            gap: 8px !important;
          }
          .cfWagerLine > .cfQuickAddInline{
            display:flex !important;
            flex-direction: row !important;
            align-items:stretch !important;
            justify-content:flex-end !important;
            gap: 6px !important;
          }
          .cfQuickAddBtn{
            width: 54px !important;
            min-width: 54px !important;
            height: 33px !important;
            border-radius: 11px !important;
            font-size: 12px !important;
          }
          .cfWagerLine > .cfCreatePanelButton{
            width:auto !important;
            min-width: 102px !important;
            height: 42px !important;
          }
          .cfWagerLine > .cfSideMiniGroup{
            gap: 11px !important;
            min-height: 42px !important;
          }
          .cfSideMiniBtn{ width: 40px !important; height: 40px !important; }
          .cfSideMiniCoin{ width: 34px !important; height: 34px !important; }
        }

        @media (max-width: 390px){
          .cfQuickAddBtn{
            width: 49px !important;
            min-width: 49px !important;
            padding: 0 6px !important;
          }
          .cfWagerLine > .cfCreatePanelButton{
            min-width: 92px !important;
          }
          .cfSideMiniBtn{ width: 38px !important; height: 38px !important; }
          .cfSideMiniCoin{ width: 32px !important; height: 32px !important; }
        }


        /* ✅ MOBILE ONLY: center lower create row and widen Create button */
        @media (max-width: 760px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1fr) minmax(132px, 0.85fr) !important;
            grid-template-areas:
              "input quick"
              "side create" !important;
            align-items: center !important;
            row-gap: 10px !important;
            column-gap: 10px !important;
          }

          .cfWagerLine > .cfSideMiniGroup{
            grid-area: side !important;
            justify-content: center !important;
            align-items: center !important;
            justify-self: center !important;
            width: 100% !important;
            gap: 16px !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            grid-area: create !important;
            justify-self: stretch !important;
            width: 100% !important;
            min-width: 132px !important;
            max-width: 174px !important;
            height: 44px !important;
            padding-left: 18px !important;
            padding-right: 18px !important;
          }
        }

        @media (max-width: 390px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1fr) minmax(118px, 0.78fr) !important;
            column-gap: 8px !important;
          }
          .cfWagerLine > .cfSideMiniGroup{
            gap: 12px !important;
          }
          .cfWagerLine > .cfCreatePanelButton{
            min-width: 118px !important;
            max-width: 152px !important;
          }
        }


        /* ✅ MOBILE ONLY: wider wager box + quick buttons shifted left */
        @media (max-width: 760px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1.55fr) minmax(96px, auto) !important;
            column-gap: 6px !important;
            row-gap: 10px !important;
          }
          .cfWagerLine > .cfCreateBetRowTop{
            width: 100% !important;
            justify-self: stretch !important;
          }
          .cfWagerLine > .cfQuickAddInline{
            justify-content: flex-start !important;
            justify-self: start !important;
            gap: 5px !important;
            transform: translateX(-6px);
          }
          .cfQuickAddBtn{
            width: 48px !important;
            min-width: 48px !important;
            height: 33px !important;
            padding: 0 6px !important;
          }
          .cfInputWrap{
            width: 100% !important;
          }
        }

        @media (max-width: 390px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1.7fr) minmax(88px, auto) !important;
            column-gap: 5px !important;
          }
          .cfWagerLine > .cfQuickAddInline{
            transform: translateX(-8px);
            gap: 4px !important;
          }
          .cfQuickAddBtn{
            width: 44px !important;
            min-width: 44px !important;
            font-size: 11px !important;
          }
        }



        /* ✅ FINAL MOBILE CREATE PANEL TUNE: better spacing + centered lower row */
        @media (max-width: 760px){
          .cfCreatePanel::before{
            opacity: .22 !important;
            filter: blur(4px) brightness(.74) saturate(1.06) !important;
            transform: scale(1.025) !important;
          }
          .cfCreatePanel::after{
            background:
              radial-gradient(520px 210px at 12% 0%, rgba(103,65,255,0.18), transparent 62%),
              radial-gradient(420px 190px at 92% 100%, rgba(37,99,235,0.12), transparent 62%),
              linear-gradient(180deg, rgba(5,4,13,.58), rgba(5,4,13,.48)) !important;
          }
          .cfWagerLine{
            grid-template-columns: minmax(0, 1.42fr) minmax(118px, auto) !important;
            grid-template-areas:
              "input quick"
              "side create" !important;
            column-gap: 12px !important;
            row-gap: 12px !important;
            align-items: center !important;
          }
          .cfWagerLine > .cfCreateBetRowTop{
            grid-area: input !important;
            width: 100% !important;
            justify-self: stretch !important;
          }
          .cfWagerLine > .cfQuickAddInline{
            grid-area: quick !important;
            justify-self: start !important;
            justify-content: flex-start !important;
            align-items: center !important;
            gap: 8px !important;
            transform: none !important;
            min-width: 118px !important;
          }
          .cfQuickAddBtn{
            width: 54px !important;
            min-width: 54px !important;
            height: 34px !important;
          }
          .cfWagerLine > .cfSideMiniGroup{
            grid-area: side !important;
            justify-self: end !important;
            justify-content: center !important;
            width: auto !important;
            gap: 18px !important;
            padding-right: 6px !important;
          }
          .cfWagerLine > .cfCreatePanelButton{
            grid-area: create !important;
            justify-self: start !important;
            width: 150px !important;
            min-width: 150px !important;
            max-width: 150px !important;
            height: 44px !important;
          }
        }

        @media (max-width: 390px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1.34fr) minmax(108px, auto) !important;
            column-gap: 10px !important;
          }
          .cfWagerLine > .cfQuickAddInline{
            min-width: 108px !important;
            gap: 6px !important;
          }
          .cfQuickAddBtn{
            width: 50px !important;
            min-width: 50px !important;
          }
          .cfWagerLine > .cfSideMiniGroup{
            gap: 14px !important;
            padding-right: 2px !important;
          }
          .cfWagerLine > .cfCreatePanelButton{
            width: 134px !important;
            min-width: 134px !important;
            max-width: 134px !important;
          }
        }


        /* ✅ MOBILE ONLY: final center fix for lower coin/create row */
        @media (max-width: 760px){
          .cfWagerLine > .cfSideMiniGroup{
            justify-self: end !important;
            transform: translateX(-18px) !important;
            padding-right: 0 !important;
          }
          .cfWagerLine > .cfCreatePanelButton{
            justify-self: start !important;
            transform: translateX(-18px) !important;
          }
        }

        @media (max-width: 390px){
          .cfWagerLine > .cfSideMiniGroup{
            transform: translateX(-14px) !important;
          }
          .cfWagerLine > .cfCreatePanelButton{
            transform: translateX(-14px) !important;
          }
        }


        /* ✅ MOBILE ONLY: hard-center lower row as one combined group */
        @media (max-width: 760px){
          .cfWagerLine{
            display: grid !important;
            grid-template-columns: minmax(0, 1fr) auto auto minmax(0, 1fr) !important;
            grid-template-areas:
              "input input quick quick"
              ". side create ." !important;
            column-gap: 12px !important;
            row-gap: 12px !important;
            align-items: center !important;
            justify-items: center !important;
          }

          .cfWagerLine > .cfCreateBetRowTop{
            grid-area: input !important;
            justify-self: stretch !important;
            width: 100% !important;
            min-width: 0 !important;
          }

          .cfWagerLine > .cfQuickAddInline{
            grid-area: quick !important;
            justify-self: start !important;
            display: flex !important;
            flex-direction: row !important;
            justify-content: flex-start !important;
            align-items: center !important;
            gap: 8px !important;
            min-width: 118px !important;
            transform: none !important;
          }

          .cfWagerLine > .cfSideMiniGroup{
            grid-area: side !important;
            justify-self: end !important;
            display: flex !important;
            justify-content: center !important;
            align-items: center !important;
            width: auto !important;
            gap: 18px !important;
            padding: 0 !important;
            margin: 0 !important;
            transform: none !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            grid-area: create !important;
            justify-self: start !important;
            width: 150px !important;
            min-width: 150px !important;
            max-width: 150px !important;
            height: 44px !important;
            margin: 0 !important;
            transform: none !important;
          }
        }

        @media (max-width: 390px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1fr) auto auto minmax(0, 1fr) !important;
            column-gap: 9px !important;
            row-gap: 11px !important;
          }

          .cfWagerLine > .cfQuickAddInline{
            min-width: 108px !important;
            gap: 6px !important;
            transform: none !important;
          }

          .cfWagerLine > .cfSideMiniGroup{
            gap: 14px !important;
            transform: none !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            width: 134px !important;
            min-width: 134px !important;
            max-width: 134px !important;
            transform: none !important;
          }
        }


        /* ✅ MOBILE ONLY: coins move to the right of +0.1/+1, Create centered below */
        @media (max-width: 760px){
          .cfWagerLine{
            display: grid !important;
            grid-template-columns: minmax(0, 1fr) auto auto !important;
            grid-template-areas:
              "input quick side"
              "create create create" !important;
            align-items: center !important;
            justify-items: center !important;
            column-gap: 10px !important;
            row-gap: 12px !important;
          }

          .cfWagerLine > .cfCreateBetRowTop{
            grid-area: input !important;
            justify-self: stretch !important;
            width: 100% !important;
            min-width: 0 !important;
          }

          .cfWagerLine > .cfQuickAddInline{
            grid-area: quick !important;
            justify-self: center !important;
            display: flex !important;
            flex-direction: row !important;
            align-items: center !important;
            justify-content: center !important;
            gap: 8px !important;
            min-width: 116px !important;
            width: 116px !important;
            transform: none !important;
          }

          .cfWagerLine > .cfSideMiniGroup{
            grid-area: side !important;
            justify-self: center !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            gap: 12px !important;
            width: auto !important;
            min-width: 90px !important;
            padding: 0 !important;
            margin: 0 !important;
            transform: none !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            grid-area: create !important;
            justify-self: center !important;
            align-self: center !important;
            width: min(190px, 68vw) !important;
            min-width: 160px !important;
            max-width: 190px !important;
            height: 44px !important;
            margin: 0 auto !important;
            transform: none !important;
          }

          .cfSideMiniBtn{
            width: 39px !important;
            height: 39px !important;
          }

          .cfSideMiniCoin{
            width: 32px !important;
            height: 32px !important;
          }
        }

        @media (max-width: 390px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1fr) auto auto !important;
            column-gap: 7px !important;
            row-gap: 11px !important;
          }

          .cfWagerLine > .cfQuickAddInline{
            min-width: 100px !important;
            width: 100px !important;
            gap: 6px !important;
          }

          .cfQuickAddBtn{
            width: 44px !important;
            min-width: 44px !important;
            padding-left: 5px !important;
            padding-right: 5px !important;
          }

          .cfWagerLine > .cfSideMiniGroup{
            gap: 9px !important;
            min-width: 82px !important;
          }

          .cfSideMiniBtn{
            width: 36px !important;
            height: 36px !important;
          }

          .cfSideMiniCoin{
            width: 30px !important;
            height: 30px !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            width: min(176px, 70vw) !important;
            min-width: 150px !important;
            max-width: 176px !important;
          }
        }



        /* ✅ MOBILE ONLY: balanced player row with battle centered between both players */
        @media (max-width: 640px){
          .cfGameLeft{
            display: grid !important;
            grid-template-columns: minmax(0, 1fr) 28px minmax(0, 1fr) !important;
            align-items: center !important;
            justify-items: center !important;
            width: 100% !important;
            max-width: 100% !important;
            gap: 10px !important;
            padding: 2px 6px !important;
            box-sizing: border-box !important;
            overflow: visible !important;
          }

          .cfGameLeft > .cfGUser:first-child{
            justify-self: end !important;
            justify-content: flex-end !important;
            flex: initial !important;
            width: min(128px, calc((100vw - 92px) / 2)) !important;
            max-width: min(128px, calc((100vw - 92px) / 2)) !important;
            min-width: 0 !important;
            gap: 7px !important;
          }

          .cfGameLeft > .cfMidIconWrap{
            justify-self: center !important;
            align-self: center !important;
            width: 28px !important;
            height: 28px !important;
            margin: 0 !important;
            transform: none !important;
            flex: initial !important;
          }

          .cfGameLeft > .cfGUser:last-child{
            justify-self: start !important;
            justify-content: flex-start !important;
            flex: initial !important;
            width: min(128px, calc((100vw - 92px) / 2)) !important;
            max-width: min(128px, calc((100vw - 92px) / 2)) !important;
            min-width: 0 !important;
            gap: 7px !important;
          }

          .cfGameLeft .cfGAvatarWrap{
            width: 42px !important;
            height: 42px !important;
            flex: 0 0 42px !important;
            overflow: visible !important;
          }

          .cfGameLeft .cfGNameRow{
            width: auto !important;
            min-width: 0 !important;
            max-width: 74px !important;
            gap: 5px !important;
            overflow: hidden !important;
          }

          .cfGameLeft .cfGNameText{
            min-width: 0 !important;
            max-width: 48px !important;
            overflow: hidden !important;
            text-overflow: ellipsis !important;
            white-space: nowrap !important;
            font-size: 11.5px !important;
          }

          .cfGameLeft .cfGLvlInner{
            min-width: 20px !important;
            height: 18px !important;
            padding: 0 5px !important;
            font-size: 10px !important;
          }

          .cfGameLeft .cfMidIconImg{
            width: 100% !important;
            height: 100% !important;
          }

          .cfGameLeft .cfMidIconGlow{
            width: 24px !important;
            height: 24px !important;
            filter: blur(14px) !important;
          }
        }

        @media (max-width: 390px){
          .cfGameLeft{
            grid-template-columns: minmax(0, 1fr) 24px minmax(0, 1fr) !important;
            gap: 7px !important;
            padding-left: 4px !important;
            padding-right: 4px !important;
          }

          .cfGameLeft > .cfGUser:first-child,
          .cfGameLeft > .cfGUser:last-child{
            width: min(116px, calc((100vw - 82px) / 2)) !important;
            max-width: min(116px, calc((100vw - 82px) / 2)) !important;
            gap: 6px !important;
          }

          .cfGameLeft > .cfMidIconWrap{
            width: 24px !important;
            height: 24px !important;
          }

          .cfGameLeft .cfGAvatarWrap{
            width: 39px !important;
            height: 39px !important;
            flex-basis: 39px !important;
          }

          .cfGameLeft .cfGNameRow{
            max-width: 66px !important;
          }

          .cfGameLeft .cfGNameText{
            max-width: 42px !important;
            font-size: 11px !important;
          }
        }


        /* ✅ MOBILE ONLY: tighter game rows + vertically centered player/battle row */
        @media (max-width: 640px){
          .cfGameRowWrap{
            height: 128px !important;
          }

          .cfGameItemInner{
            min-height: 0 !important;
            height: 100% !important;
            padding-top: 10px !important;
            padding-bottom: 10px !important;
            justify-content: center !important;
            gap: 8px !important;
          }

          .cfGameLeft{
            align-self: center !important;
            transform: translateY(5px) !important;
          }

          .cfGameRight{
            align-self: center !important;
            margin-top: 4px !important;
            row-gap: 6px !important;
          }
        }

        @media (max-width: 390px){
          .cfGameRowWrap{
            height: 122px !important;
          }

          .cfGameItemInner{
            padding-top: 9px !important;
            padding-bottom: 9px !important;
            gap: 7px !important;
          }

          .cfGameLeft{
            transform: translateY(4px) !important;
          }
        }



        /* ✅ MOBILE ONLY: move coins underneath, left of Create + safe selected glow */
        @media (max-width: 760px){
          .cfWagerLine{
            display: grid !important;
            grid-template-columns: minmax(0, 1fr) 94px !important;
            grid-template-areas:
              "input quick"
              "side create" !important;
            align-items: center !important;
            justify-items: stretch !important;
            column-gap: 7px !important;
            row-gap: 12px !important;
          }

          .cfWagerLine > .cfCreateBetRowTop{
            grid-area: input !important;
            justify-self: stretch !important;
            width: 100% !important;
            min-width: 0 !important;
          }

          .cfWagerLine > .cfCreateBetRowTop .cfInputWrap{
            width: 100% !important;
            min-width: 0 !important;
          }

          .cfWagerLine > .cfQuickAddInline{
            grid-area: quick !important;
            justify-self: end !important;
            display: flex !important;
            flex-direction: row !important;
            align-items: center !important;
            justify-content: flex-end !important;
            gap: 4px !important;
            width: 94px !important;
            min-width: 94px !important;
            max-width: 94px !important;
            transform: none !important;
          }


          .cfWagerLine > .cfQuickAddInline .cfQuickAddBtn{
            width: 45px !important;
            min-width: 45px !important;
            padding-left: 4px !important;
            padding-right: 4px !important;
            font-size: 11px !important;
          }

          .cfWagerLine > .cfSideMiniGroup{
            grid-area: side !important;
            justify-self: start !important;
            align-self: center !important;
            display: flex !important;
            align-items: center !important;
            justify-content: flex-start !important;
            gap: 12px !important;
            width: auto !important;
            min-width: 88px !important;
            padding: 0 !important;
            margin: 0 !important;
            transform: none !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            grid-area: create !important;
            justify-self: start !important;
            align-self: center !important;
            width: min(190px, calc(100vw - 132px)) !important;
            min-width: 150px !important;
            max-width: 190px !important;
            height: 44px !important;
            margin: 0 !important;
            transform: none !important;
          }

          /* Selected side glow must not distort/bug the coin image on mobile. */
          .cfSideMiniBtn{
            position: relative !important;
            width: 40px !important;
            height: 40px !important;
            border-radius: 999px !important;
            overflow: visible !important;
            transform: none !important;
            filter: none !important;
            transition: opacity .08s ease-out !important;
          }

          .cfSideMiniBtn::before{
            content: "";
            position: absolute;
            inset: 2px;
            border-radius: 999px;
            opacity: 0;
            pointer-events: none;
            background: radial-gradient(circle, rgba(149,122,255,.26) 0%, rgba(103,65,255,.18) 42%, rgba(103,65,255,0) 72%);
            box-shadow: 0 0 14px rgba(149,122,255,.48), 0 0 24px rgba(103,65,255,.26);
            transition: opacity .08s ease-out;
          }

          .cfSideMiniBtn:not(.cfSideMiniBtnActive):hover,
          .cfSideMiniBtnActive,
          .cfSideMiniBtnActive:hover{
            transform: none !important;
            filter: none !important;
          }

          .cfSideMiniBtnActive::before,
          .cfSideMiniBtnActive:hover::before{
            opacity: 1;
          }

          .cfSideMiniCoin,
          .cfSideMiniBtnActive .cfSideMiniCoin,
          .cfSideMiniBtnActive:hover .cfSideMiniCoin{
            position: relative !important;
            z-index: 1 !important;
            width: 34px !important;
            height: 34px !important;
            transform: none !important;
            filter: drop-shadow(0 4px 10px rgba(0,0,0,.48)) !important;
            transition: none !important;
          }
        }

        @media (max-width: 390px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1fr) 84px !important;
            column-gap: 6px !important;
            row-gap: 11px !important;
          }

          .cfWagerLine > .cfQuickAddInline{
            width: 84px !important;
            min-width: 84px !important;
            max-width: 84px !important;
            gap: 4px !important;
          }

          .cfWagerLine > .cfQuickAddInline .cfQuickAddBtn{
            width: 40px !important;
            min-width: 40px !important;
            padding-left: 3px !important;
            padding-right: 3px !important;
            font-size: 10.5px !important;
          }

          .cfWagerLine > .cfSideMiniGroup{
            min-width: 82px !important;
            gap: 9px !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            width: min(176px, calc(100vw - 124px)) !important;
            min-width: 142px !important;
            max-width: 176px !important;
          }

          .cfSideMiniBtn{
            width: 37px !important;
            height: 37px !important;
          }

          .cfSideMiniCoin,
          .cfSideMiniBtnActive .cfSideMiniCoin,
          .cfSideMiniBtnActive:hover .cfSideMiniCoin{
            width: 31px !important;
            height: 31px !important;
          }
        }


        /* ✅ MOBILE ONLY: bottom clearance so fixed game nav does not cover last lobby row */
        @media (max-width: 640px){
          .cfGrid{
            padding-bottom: calc(52px + env(safe-area-inset-bottom)) !important;
          }
        }



        /* ✅ MOBILE FINAL: wider wager box without pushing Create off-screen */
        @media (max-width: 760px){
          .cfWagerLine{
            display: grid !important;
            grid-template-columns: minmax(0, 1fr) minmax(112px, 32vw) !important;
            grid-template-areas:
              "input quick"
              "side create" !important;
            column-gap: 8px !important;
            row-gap: 12px !important;
            align-items: center !important;
            justify-items: stretch !important;
            width: 100% !important;
            max-width: 100% !important;
            overflow: visible !important;
          }

          .cfWagerLine > .cfCreateBetRowTop{
            grid-area: input !important;
            width: 100% !important;
            min-width: 0 !important;
            justify-self: stretch !important;
          }

          .cfWagerLine > .cfCreateBetRowTop .cfInputWrap{
            width: 100% !important;
            min-width: 0 !important;
          }

          .cfWagerLine > .cfQuickAddInline{
            grid-area: quick !important;
            width: 100% !important;
            min-width: 0 !important;
            max-width: none !important;
            justify-self: stretch !important;
            justify-content: flex-end !important;
            gap: 5px !important;
            transform: none !important;
          }

          .cfWagerLine > .cfQuickAddInline .cfQuickAddBtn{
            flex: 1 1 0 !important;
            width: auto !important;
            min-width: 0 !important;
            max-width: 52px !important;
            height: 33px !important;
            padding-left: 3px !important;
            padding-right: 3px !important;
            font-size: 10.8px !important;
          }

          .cfWagerLine > .cfSideMiniGroup{
            grid-area: side !important;
            justify-self: end !important;
            justify-content: flex-end !important;
            width: auto !important;
            min-width: 0 !important;
            max-width: 100% !important;
            gap: 10px !important;
            padding: 0 !important;
            margin: 0 !important;
            transform: none !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            grid-area: create !important;
            justify-self: stretch !important;
            width: 100% !important;
            min-width: 0 !important;
            max-width: none !important;
            height: 44px !important;
            padding-left: 10px !important;
            padding-right: 10px !important;
            margin: 0 !important;
            transform: none !important;
            box-sizing: border-box !important;
          }
        }

        @media (max-width: 390px){
          .cfWagerLine{
            grid-template-columns: minmax(0, 1fr) minmax(102px, 30vw) !important;
            column-gap: 7px !important;
            row-gap: 11px !important;
          }

          .cfWagerLine > .cfQuickAddInline{
            width: 100% !important;
            min-width: 0 !important;
            max-width: none !important;
            gap: 4px !important;
          }

          .cfWagerLine > .cfQuickAddInline .cfQuickAddBtn{
            max-width: 48px !important;
            font-size: 10.2px !important;
          }

          .cfWagerLine > .cfSideMiniGroup{
            gap: 7px !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            width: 100% !important;
            min-width: 0 !important;
            max-width: none !important;
            font-size: 13px !important;
          }
        }



        /* ✅ MOBILE PATCH: move coin selectors left and keep limits popup inside screen */
        @media (max-width: 760px){
          .cfWagerLine > .cfSideMiniGroup{
            justify-self: start !important;
            justify-content: flex-start !important;
            width: 100% !important;
            padding-left: 4px !important;
            transform: translateX(-2px) !important;
          }

          .cfWagerLine > .cfCreatePanelButton{
            justify-self: stretch !important;
            width: 100% !important;
            max-width: 100% !important;
          }

          .cfLimitInfoWrapInInput .cfLimitPopover,
          .cfLimitPopover{
            left: auto !important;
            right: 0 !important;
            top: calc(100% + 9px) !important;
            transform: none !important;
            width: min(220px, calc(100vw - 32px)) !important;
            max-width: calc(100vw - 32px) !important;
            min-width: 172px !important;
          }

          .cfLimitPopover::before{
            left: auto !important;
            right: 10px !important;
            top: -6px !important;
            transform: rotate(45deg) !important;
            border-left: 1px solid rgba(149,122,255,0.34) !important;
            border-top: 1px solid rgba(149,122,255,0.34) !important;
            border-bottom: 0 !important;
          }
        }

        @media (max-width: 390px){
          .cfWagerLine > .cfSideMiniGroup{
            padding-left: 2px !important;
            transform: translateX(-4px) !important;
            gap: 8px !important;
          }

          .cfLimitInfoWrapInInput .cfLimitPopover,
          .cfLimitPopover{
            right: -2px !important;
            width: min(204px, calc(100vw - 28px)) !important;
            max-width: calc(100vw - 28px) !important;
            min-width: 164px !important;
          }
        }


/* ===== DRIPZ arena redesign: presentation only ===== */
.cfPage .cfWrap{max-width:1200px;overflow:visible;padding-bottom:20px;box-sizing:border-box}
.cfPage .cfTopBar{box-sizing:border-box;border-radius:22px;padding:20px;margin-bottom:18px;background:radial-gradient(ellipse at 90% 0%,rgba(103,65,255,.24),transparent 65%),linear-gradient(140deg,#151222,#0d0d0d 75%);box-shadow:0 18px 45px #0006,inset 0 1px 0 #ffffff0c;isolation:isolate}
.cfArenaHeader{position:relative;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:18px}
.cfArenaEyebrow,.cfArenaLabel{font-size:10px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:#a99bcf}
.cfArenaHeader h1{margin:5px 0 4px;font-size:clamp(27px,4vw,42px);line-height:1.08;font-weight:900;letter-spacing:-.045em;color:#fff}
.cfArenaHeader p{margin:0;font-size:12px;color:#cfc8ff;opacity:.8}
.cfArenaNetwork{display:flex;align-items:center;gap:7px;border:1px solid #957aff42;border-radius:10px;padding:8px 11px;background:#0d0d0d88;color:#cfc8ff;font-size:11px;font-weight:750;white-space:nowrap}
.cfArenaNetwork img{width:17px;height:17px;object-fit:contain}
.cfArenaMetrics{position:relative;z-index:1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:16px}
.cfArenaMetric{min-width:0;border:1px solid #957aff32;border-radius:13px;background:linear-gradient(145deg,#957aff12,#0003);padding:12px 14px;box-shadow:inset 0 1px 0 #ffffff08}
.cfArenaMetric strong{display:block;margin-top:5px;font-size:20px;line-height:1.15;font-weight:850;font-variant-numeric:tabular-nums;color:#fff;overflow-wrap:anywhere}
.cfPage .cfCreatePanel{margin:0!important;padding:16px!important;border-radius:16px!important;border-color:#957aff42!important;background:linear-gradient(135deg,#201a35,#12101c)!important;box-shadow:inset 0 1px 0 #ffffff12,0 8px 24px #0004!important}
.cfPage .cfCreatePanel::before,.cfPage .cfCreatePanel::after{opacity:.12!important;pointer-events:none}
.cfArenaCreateTitle{position:relative;z-index:2;margin-bottom:13px;display:flex;justify-content:space-between;align-items:center;gap:10px;color:#fff;font-size:14px;font-weight:850}
.cfArenaCreateTitle small{font-size:11px;font-weight:600;color:#cfc8ff}
.cfPage .cfWagerLine{display:grid!important;grid-template-columns:minmax(120px,1.1fr) minmax(100px,.55fr) minmax(180px,1fr) minmax(130px,.8fr)!important;grid-template-areas:"input quick side create"!important;gap:12px!important;align-items:end!important;transform:none!important;padding:0!important}
.cfPage .cfWagerLine>.cfCreateBetRowTop{grid-area:input!important;width:100%!important;min-width:0!important;transform:none!important;margin:0!important}
.cfPage .cfWagerLine>.cfQuickAddInline{grid-area:quick!important;display:flex!important;align-items:center!important;justify-content:stretch!important;gap:6px!important;width:100%!important;min-width:0!important;max-width:none!important;transform:none!important;margin:0!important}
.cfPage .cfWagerLine>.cfQuickAddInline .cfQuickAddBtn{flex:1!important;width:auto!important;min-width:0!important;max-width:none!important;height:48px!important;border-radius:10px!important;font-size:12px!important;background:linear-gradient(160deg,#957aff27,#6741ff10)!important;box-shadow:inset 0 1px 0 #ffffff15,0 3px 0 #080710!important}
.cfPage .cfWagerLine>.cfSideMiniGroup{grid-area:side!important;display:grid!important;grid-template-columns:1fr 1fr!important;gap:8px!important;width:100%!important;min-width:0!important;max-width:none!important;padding:0!important;margin:0!important;transform:none!important}
.cfPage .cfWagerLine .cfSideMiniBtn{display:flex!important;align-items:center!important;justify-content:center!important;gap:5px!important;width:100%!important;height:48px!important;border:1px solid #957aff36!important;border-radius:10px!important;background:linear-gradient(150deg,#957aff12,#0003)!important;transform:none!important;padding:4px!important;color:#cfc8ff!important;box-shadow:inset 0 1px 0 #ffffff0c!important}
.cfPage .cfWagerLine .cfSideMiniBtn::before{display:none!important}
.cfPage .cfWagerLine .cfSideMiniBtnActive{background:linear-gradient(150deg,#6741ff55,#957aff20)!important;border-color:#957affb0!important;color:white!important;box-shadow:inset 0 1px 0 #ffffff25,0 0 0 1px #957aff30!important}
.cfPage .cfWagerLine .cfSideMiniCoin{width:29px!important;height:29px!important;transform:none!important;object-fit:contain}
.cfArenaSideText{font-size:11px;font-weight:800;white-space:nowrap}
.cfPage .cfWagerLine>.cfCreatePanelButton{grid-area:create!important;width:100%!important;min-width:0!important;max-width:none!important;height:48px!important;margin:0!important;transform:none!important;border-radius:11px!important;font-size:13px!important;box-shadow:inset 0 1px 0 #ffffff30,0 4px 0 #31206d,0 7px 18px #6741ff35!important;background:linear-gradient(160deg,#957aff,#6741ff 70%)!important;color:#fff!important}
.cfPage .cfWagerLine .cfInputWrap{width:100%!important;min-width:0!important;min-height:48px!important;border-radius:11px!important;background:#0d0d16!important;border:1px solid #957aff55!important;box-shadow:inset 0 3px 10px #0007!important;box-sizing:border-box}
.cfPage .cfInputWrap:focus-within{border-color:#957aff!important;box-shadow:0 0 0 3px #957aff23,inset 0 3px 10px #0007!important}
.cfPage .cfInput{font-variant-numeric:tabular-nums;font-weight:800!important}
.cfPage .cfCreateBalanceInline{color:#fff!important;font-variant-numeric:tabular-nums}
.cfPage .cfGrid{display:grid!important;grid-template-columns:minmax(0,1fr) minmax(0,1fr)!important;gap:16px!important;align-items:start}
.cfPage .cfCard{border-radius:18px!important;background:linear-gradient(145deg,#171323,#0d0d0d 80%)!important;border:1px solid #957aff35!important;box-shadow:0 12px 30px #0004,inset 0 1px 0 #ffffff0a;min-width:0}
.cfPage .cfCardInner{padding:16px!important;min-width:0}
.cfPage .cfArenaLobby{grid-column:1/-1;grid-row:1}
.cfArenaSectionHead{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-bottom:12px;border-bottom:1px solid #957aff20}
.cfPage .cfCardTitle{color:#fff!important;font-size:17px!important;letter-spacing:-.02em!important;font-weight:850!important}
.cfArenaSectionDesc{font-size:11px;color:#a99bcf;margin-top:4px}
.cfArenaCount{font-size:12px;font-weight:800;color:#cfc8ff;background:#6741ff18;border:1px solid #957aff30;border-radius:8px;padding:5px 9px;font-variant-numeric:tabular-nums}
.cfPage .cfGameRowWrap{height:auto!important;min-width:0}
.cfPage .cfGameItemOuter{height:auto!important;margin:0!important;padding:0!important;min-width:0}
.cfPage .cfGameItemInner{height:auto!important;min-height:0!important;display:grid!important;grid-template-columns:minmax(0,1fr)!important;gap:11px!important;padding:12px!important;border-radius:12px!important;background:radial-gradient(ellipse at 0% 50%,#6741ff13,transparent 70%),linear-gradient(145deg,#1b1728,#101016)!important;border:1px solid #957aff30!important;box-shadow:inset 0 1px 0 #ffffff0a;transition:border-color .18s,background .18s;overflow:hidden!important}
.cfArenaRowMeta{position:relative;z-index:2;display:flex;justify-content:space-between;align-items:center;gap:8px;color:#a99bcf;font-size:10px;font-weight:750;letter-spacing:.06em;text-transform:uppercase}
.cfArenaState{display:inline-flex;align-items:center;gap:6px;color:#cfc8ff}
.cfArenaState::before{content:"";width:6px;height:6px;border-radius:50%;background:#957aff;box-shadow:0 0 7px #957aff55}
.cfArenaId{font-variant-numeric:tabular-nums;white-space:nowrap}
.cfPage .cfGameLeft{display:grid!important;grid-template-columns:minmax(0,1fr) 30px minmax(0,1fr)!important;gap:8px!important;width:100%!important;max-width:none!important;padding:0!important;transform:none!important;justify-items:center!important}
.cfPage .cfGameLeft>.cfGUser:first-child,.cfPage .cfGameLeft>.cfGUser:last-child{display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;justify-self:stretch!important;min-width:0!important;width:100%!important;max-width:none!important;gap:8px!important;padding:9px 3px!important;border:1px solid #957aff20;border-radius:10px;background:#0002}
.cfPage .cfGameLeft .cfGAvatarWrap{width:48px!important;height:48px!important;flex:0 0 48px!important}
.cfPage .cfGameLeft .cfGNameRow{width:100%!important;max-width:100%!important;justify-content:center!important;gap:5px!important;min-width:0!important}
.cfPage .cfGameLeft .cfGNameText{max-width:100%!important;min-width:0!important;font-size:12px!important}
.cfPage .cfGameLeft>.cfMidIconWrap{width:30px!important;height:30px!important;transform:none!important;margin:0!important}
.cfPage .cfGameRight{width:100%!important;justify-content:space-between!important;flex-wrap:wrap!important;gap:6px!important;margin:0!important;transform:none!important}
.cfPage .cfBetOuter{border-radius:9px!important;box-shadow:none!important;background:#957aff0c!important}
.cfPage .cfBetInner{height:33px!important;border-radius:7px!important;padding:0 10px!important}
.cfPage .cfBetAmt{font-size:13px!important}
.cfPage .cfBtnFrame,.cfPage .cfBtnFace{border-radius:9px!important}
.cfPage .cfBtnFrame{height:37px!important}
.cfPage .cfJoinFace{background:linear-gradient(150deg,#957aff80,#6741ff80)!important;box-shadow:inset 0 1px 0 #ffffff25}
.cfPage .cfWatchFace{background:linear-gradient(150deg,#957aff18,#0003)!important}
.cfPage .cfCardInner>.cfArenaRows{display:grid;gap:12px;margin-top:12px}
.cfPage .cfArenaLobby .cfArenaRows{grid-template-columns:repeat(2,minmax(0,1fr))}
.cfPage .cfArenaRows>.cfTiny{grid-column:1/-1;padding:22px 12px;text-align:center;border:1px dashed #957aff32;border-radius:10px;color:#cfc8ff;font-weight:600}
.cfPage .cfPopupOuter{border-radius:22px!important;background:linear-gradient(145deg,#957aff55,#2d254b)!important}
.cfPage .cfPopupInner{border-radius:19px!important;overflow-y:auto!important;max-height:inherit}
.cfArenaModalHeader{position:relative;z-index:3;display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid #957aff26;background:#171323}
.cfArenaModalHeader strong{display:block;color:#fff;font-size:16px;margin-top:3px}
.cfArenaClose{border:1px solid #957aff40;border-radius:8px;background:#957aff15;color:white;width:34px;height:34px;font-size:22px;cursor:pointer}
.cfArenaClose:disabled{opacity:.45;cursor:not-allowed}
.cfPage .cfPopupMainGame{background:radial-gradient(ellipse at center,#6741ff26,transparent 65%),linear-gradient(145deg,#171323,#0d0d0d)!important}
.cfPage .cfPopupCoinShell{isolation:isolate}
.cfPage .cfPopupCoinShell::before{content:"";position:absolute;inset:9%;border-radius:50%;border:1px solid #957aff40;box-shadow:0 0 0 10px #957aff09,0 0 0 24px #957aff06,inset 0 0 30px #6741ff22;pointer-events:none;z-index:-1}
.cfArenaModalStatus{position:relative;color:#cfc8ff;font-size:11px;font-weight:750;text-align:center;letter-spacing:.08em;text-transform:uppercase}
.cfPage .cfPopupSide .cfGAvatarShell{border-radius:16px;box-shadow:0 0 0 3px var(--pfpGlow,#957aff20),0 12px 30px #0005}
.cfPage button:focus-visible{outline:2px solid #cfc8ff!important;outline-offset:3px}
.cfPage button:disabled{cursor:not-allowed!important;opacity:.5!important;filter:none!important}
@media(hover:hover){.cfPage .cfGameItemInner:hover{border-color:#957aff65!important}.cfPage .cfWagerLine button:not(:disabled):hover,.cfPage .cfBtnFace:not(:disabled):hover{filter:brightness(1.13)!important}}
.cfPage .cfWagerLine button:not(:disabled):active,.cfPage .cfBtnFace:not(:disabled):active{transform:translateY(2px)!important;filter:brightness(.96)!important}
@media(max-width:850px){.cfPage .cfWagerLine{grid-template-columns:minmax(0,1fr) minmax(0,1fr)!important;grid-template-areas:"input quick" "side create"!important}.cfPage .cfGrid{grid-template-columns:minmax(0,1fr)!important}.cfPage .cfArenaLobby .cfArenaRows{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){.cfPage .cfTopBar{padding:12px!important;border-radius:16px!important}.cfArenaHeader{gap:6px}.cfArenaHeader p{font-size:11px}.cfArenaNetwork{padding:6px;font-size:10px}.cfArenaMetrics{gap:6px}.cfArenaMetric{padding:9px 7px}.cfArenaMetric strong{font-size:17px}.cfArenaLabel{font-size:9px;letter-spacing:.04em}.cfPage .cfCreatePanel{padding:10px!important}.cfPage .cfWagerLine{grid-template-columns:minmax(0,1fr) minmax(0,1fr)!important;gap:8px!important}.cfPage .cfWagerLine .cfSideMiniBtn{gap:3px!important}.cfPage .cfWagerLine .cfSideMiniCoin{width:24px!important;height:24px!important}.cfArenaSideText{font-size:10px}.cfPage .cfArenaLobby .cfArenaRows{grid-template-columns:minmax(0,1fr)}.cfPage .cfCardInner{padding:12px!important}.cfPage .cfWrap{padding-bottom:calc(65px + env(safe-area-inset-bottom))}.cfArenaModalHeader{padding:10px 12px}}
@media(prefers-reduced-motion:reduce){.cfPage .cfGameItemInner,.cfPage .cfWagerLine button,.cfPage .cfBtnFace{transition:none!important}}

/* Arena V2: one lobby, standalone creation, temporary recent results. */
.cfPage .cfCreateStandalone{margin-bottom:16px;min-width:0;position:relative;z-index:2}
.cfPage .cfGrid{grid-template-columns:minmax(0,1fr)!important}
.cfLobbyTools{display:flex;align-items:center;gap:8px;flex-shrink:0}
.cfRecentPill{display:inline-flex;align-items:center;gap:7px;border:1px solid #957aff55;background:linear-gradient(145deg,#957aff22,#6741ff12);border-radius:999px;padding:8px 12px;color:#e9e1ff;font:inherit;font-size:12px;font-weight:800;cursor:pointer;transition:background .15s,transform .15s}
.cfRecentPill span{font-variant-numeric:tabular-nums;background:#957aff26;border-radius:999px;padding:2px 7px}
.cfRecentPill:hover{background:#957aff35}.cfRecentPill:active{transform:translateY(1px)}
.cfPage .cfPinnedGame .cfGameItemInner{border-color:#957aff85!important;box-shadow:inset 0 1px 0 #ffffff14,0 0 12px #6741ff15}
.cfPage .cfPinnedGame .cfArenaState{color:#e2d7ff}
.cfPage .cfRecentDialog{box-sizing:border-box;position:fixed;inset:0;margin:auto;width:min(700px,calc(100vw - 28px));max-height:calc(100dvh - 40px);padding:0;border:1px solid #957aff55;border-radius:18px;background:#171323;color:#fff;overflow:auto;overscroll-behavior:contain;box-shadow:0 25px 90px #0009}
.cfRecentDialog::backdrop{background:#0009;backdrop-filter:blur(8px)}
.cfPage .cfRecentDialog .cfCard{border:0!important;box-shadow:none!important}
.cfPage .cfRecentDialog .cfArenaRows{grid-template-columns:repeat(2,minmax(0,1fr))}
@media(max-width:600px){.cfPage .cfRecentDialog .cfArenaRows{grid-template-columns:minmax(0,1fr)}.cfLobbyTools{gap:5px}.cfRecentPill{padding:7px 9px}.cfPage .cfCreateStandalone{margin-bottom:12px}}
@media(prefers-reduced-motion:reduce){.cfRecentPill{transition:none}}

/* Arena V3: shared DRIPZ player identity layout. */
.cfPage .cfGUser{flex-direction:column!important;align-items:center!important;min-width:0!important;gap:10px!important}
.cfPage .cfGUser .cfGAvatarWrap{position:relative;overflow:visible;flex-shrink:0;isolation:isolate}
.cfPage .cfGUser .cfAvatarLevelPill{position:absolute;top:-6px;right:-10px;z-index:12;display:inline-flex;align-items:center;justify-content:center;padding:2px 6px;border-radius:999px;font-size:10px;font-weight:950;line-height:13px;white-space:nowrap;pointer-events:none;font-variant-numeric:tabular-nums}
.cfPage .cfGUser .cfGCornerCoin{top:auto!important;bottom:-5px!important;right:-6px!important;left:auto!important;z-index:11;object-fit:contain;pointer-events:none;filter:drop-shadow(0 2px 3px #0009)}
.cfPage .cfGUser .cfGNameRow{display:flex!important;justify-content:center!important;align-items:center!important;width:100%!important;max-width:100%!important;margin:0!important;padding:0!important;transform:none!important;text-align:center!important;min-width:0!important}
.cfPage .cfGUser .cfGNameText{flex:0 1 auto!important;min-width:0!important;max-width:100%!important;text-align:center!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transform:none!important;margin:0!important}
.cfPage .cfGameLeft>.cfGUser:first-child,.cfPage .cfGameLeft>.cfGUser:last-child{gap:10px!important}
.cfPage .cfPopupMain .cfGUser{gap:10px!important}
@media(max-width:640px){.cfPage .cfGUser .cfAvatarLevelPill{font-size:9px;padding:1px 5px;right:-8px}.cfPage .cfGUser .cfGCornerCoin{bottom:-4px!important;right:-5px!important}}

/* Arena V4 — shared Jackpot surfaces and wager control palette. */
.cfPage .cfCreatePanel {
  border-radius:20px!important;border:1px solid #2d254b!important;
  background:radial-gradient(circle at 50% -8%,rgba(103,65,255,.30),transparent 46%),radial-gradient(circle at 92% 24%,rgba(34,197,94,.10),transparent 42%),rgba(12,12,12,.78)!important;
  box-shadow:0 22px 58px #0006,inset 0 1px 0 #ffffff14!important;
  backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
}
.cfPage .cfCreatePanel::before,.cfPage .cfCreatePanel::after{opacity:0!important}
.cfPage .cfCard,.cfPage .cfRecentDialog {
  border-radius:22px!important;border:1px solid rgba(149,122,255,.24)!important;
  background:radial-gradient(circle at 8% 0%,rgba(103,65,255,.18),transparent 42%),radial-gradient(circle at 92% 100%,rgba(34,197,94,.10),transparent 44%),rgba(13,13,13,.82)!important;
  box-shadow:0 18px 52px #0005,inset 0 1px 0 #ffffff12!important;
  backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
}
.cfPage .cfRecentDialog .cfCard{background:transparent!important;border:0!important;box-shadow:none!important;backdrop-filter:none!important}
.cfPage .cfGameItemInner {
  border-radius:16px!important;border-color:rgba(149,122,255,.20)!important;
  background:linear-gradient(180deg,rgba(255,255,255,.055),rgba(255,255,255,.025)),rgba(0,0,0,.30)!important;
  box-shadow:inset 0 1px 0 #ffffff0f,0 10px 22px #0003!important;
  transition:border-color .16s ease,box-shadow .16s ease;
}
.cfPage .cfPinnedGame .cfGameItemInner{border-color:#957aff85!important}
.cfPage .cfGameLeft>.cfGUser:first-child,.cfPage .cfGameLeft>.cfGUser:last-child{background:rgba(0,0,0,.30);border-color:#957aff20;border-radius:13px;box-shadow:inset 0 1px 0 #ffffff08}
.cfPage .cfPopupOuter{background:#2d254b!important}
.cfPage .cfPopupMainGame,.cfPage .cfArenaModalHeader{background:radial-gradient(circle at 50% 0%,rgba(103,65,255,.20),transparent 65%),#0c0c0c!important}
.cfPage .cfInputWrap,.cfPage .cfWagerLine .cfInputWrap,.cfPage .cfBetInner {
  background:linear-gradient(180deg,rgba(8,6,20,.66),rgba(103,65,255,.10))!important;
  border-color:rgba(149,122,255,.38)!important;
  box-shadow:inset 0 2px 5px #0006,inset 0 -1px 0 #957aff22,0 2px 7px #0003!important;
  transition:border-color .18s ease,box-shadow .18s ease;
}
.cfPage .cfInputWrap:focus-within,.cfPage .cfWagerLine .cfInputWrap:focus-within{border-color:#a68aff!important;box-shadow:inset 0 2px 5px #0005,0 0 0 2px #957aff26,0 0 14px #6741ff30!important}
.cfPage .cfInput{font-variant-numeric:tabular-nums;caret-color:#bcaaff;text-shadow:0 1px 2px #0005}
.cfPage .cfInput::placeholder{color:#cfc8ff80}
.cfPage .cfCreateBalanceInline{font-variant-numeric:tabular-nums;text-shadow:0 1px 3px #0009,0 0 10px #957aff33}
.cfPage .cfCreateBalanceInline .cfSolInlineIcon{filter:drop-shadow(0 1px 3px #6741ff66)}
.cfPage .cfCreateUsdInline{font-variant-numeric:tabular-nums;opacity:.9!important}
.cfPage .cfBtnOuter,.cfPage .cfPopupJoinBtnOuter,.cfPage .cfBetOuter{background:linear-gradient(180deg,#957aff24,#6741ff08)!important;border-color:#957aff48!important;box-shadow:inset 0 1px 0 #ffffff10,0 3px 6px #0005!important}
.cfPage .cfBtnFrame,.cfPage .cfPopupJoinBtnFrame{box-shadow:inset 0 1px 4px #0006}
.cfPage .cfBtn,.cfPage .cfWagerLine>.cfQuickAddInline .cfQuickAddBtn,.cfPage .cfWatchFace,.cfPage .cfWagerLine .cfSideMiniBtn,.cfPage .cfRecentPill,.cfPage .cfToggleBtn {
  background:linear-gradient(180deg,rgba(149,122,255,.30),rgba(103,65,255,.19) 48%,rgba(103,65,255,.26))!important;
  border-color:#957aff66!important;box-shadow:inset 0 1px 0 #ffffff24,inset 0 -2px 0 #0004,0 2px 4px #0004!important;
}
.cfPage .cfCreateBtnPrimary,.cfPage .cfWagerLine>.cfCreatePanelButton,.cfPage .cfJoinFace,.cfPage .cfPopupJoinBtn,.cfPage .cfWagerLine .cfSideMiniBtnActive,.cfPage .cfToggleBtnActive {
  background:linear-gradient(180deg,rgba(149,122,255,.75),rgba(103,65,255,.65) 49%,rgba(103,65,255,.48))!important;
  border-color:#b29aff99!important;box-shadow:inset 0 1px 0 #ffffff45,inset 0 -2px 0 #0005,0 2px 5px #0005!important;color:#fff!important;
}
.cfPage .cfBtn,.cfPage .cfBtnFace,.cfPage .cfCreateBtnPrimary,.cfPage .cfPopupJoinBtn,.cfPage .cfSideMiniBtn,.cfPage .cfToggleBtn,.cfPage .cfRecentPill{
  text-shadow:0 1px 2px #0007;transition:filter .16s ease,transform .13s ease,box-shadow .16s ease,border-color .16s ease;-webkit-tap-highlight-color:transparent;
}
@media(hover:hover) and (pointer:fine){
 .cfPage .cfGameItemInner:hover{border-color:#957aff57!important;box-shadow:inset 0 1px 0 #ffffff14,0 14px 28px #0004,0 0 18px #6741ff1a!important}
 .cfPage .cfBtn:not(:disabled):hover,.cfPage .cfBtnFace:not(:disabled):hover,.cfPage .cfCreateBtnPrimary:not(:disabled):hover,.cfPage .cfPopupJoinBtn:not(:disabled):hover,.cfPage .cfSideMiniBtn:not(:disabled):hover,.cfPage .cfToggleBtn:not(:disabled):hover{filter:brightness(1.13)!important;border-color:#c5b4ff!important}
}
.cfPage .cfBtn:not(:disabled):active,.cfPage .cfBtnFace:not(:disabled):active,.cfPage .cfCreateBtnPrimary:not(:disabled):active,.cfPage .cfPopupJoinBtn:not(:disabled):active,.cfPage .cfWagerLine button:not(:disabled):active,.cfPage .cfToggleBtn:not(:disabled):active{transform:translateY(1px)!important;filter:brightness(.91)!important;box-shadow:inset 0 2px 5px #0007!important}
.cfPage .cfBtn:disabled,.cfPage .cfBtnFace:disabled,.cfPage .cfCreateBtnPrimary:disabled,.cfPage .cfPopupJoinBtn:disabled,.cfPage .cfSideMiniBtn:disabled,.cfPage .cfToggleBtn:disabled{opacity:.55!important;filter:saturate(.7)!important;cursor:not-allowed!important;transform:none!important}
@media(prefers-reduced-motion:reduce){.cfPage .cfInputWrap,.cfPage .cfGameItemInner,.cfPage .cfBtn,.cfPage .cfBtnFace,.cfPage .cfCreateBtnPrimary,.cfPage .cfPopupJoinBtn,.cfPage .cfSideMiniBtn,.cfPage .cfToggleBtn,.cfPage .cfRecentPill{transition:none!important}.cfPage .cfWagerLine button:not(:disabled):active,.cfPage .cfBtnFace:not(:disabled):active,.cfPage .cfBtn:not(:disabled):active,.cfPage .cfPopupJoinBtn:not(:disabled):active,.cfPage .cfToggleBtn:not(:disabled):active{transform:none!important}}

/* Arena V5: flush button frames and shared Jackpot light sweep. */
.cfPage button {box-sizing:border-box;min-width:0;max-width:100%;}
.cfPage .cfBtnOuter,.cfPage .cfPopupJoinBtnOuter {display:inline-flex;align-items:stretch;min-width:0;max-width:100%;padding:0!important;border:0!important;border-radius:11px!important;background:transparent!important;box-shadow:none!important;}
.cfPage .cfBtnFrame,.cfPage .cfPopupJoinBtnFrame {display:flex;align-items:stretch;box-sizing:border-box;min-width:0;max-width:100%;height:40px!important;padding:2px!important;border:1px solid #957aff48!important;border-radius:11px!important;overflow:hidden;background:linear-gradient(180deg,#957aff24,#6741ff08)!important;}
.cfPage .cfBtnFace,.cfPage .cfPopupJoinBtn {box-sizing:border-box;display:flex;align-items:center;justify-content:center;min-height:0!important;min-width:0!important;max-width:100%!important;height:100%!important;width:100%!important;flex:1 1 auto; margin:0!important;padding:0 12px!important;border:1px solid #957aff66!important;border-radius:8px!important;line-height:1.15;white-space:nowrap;overflow:hidden;transform:none!important;}
.cfPage .cfBtnFace.cfJoinFace,.cfPage .cfPopupJoinBtn{border-color:#b29aff99!important;}
.cfPage .cfBtnFace:not(:disabled):active,.cfPage .cfPopupJoinBtn:not(:disabled):active{transform:none!important;box-shadow:inset 0 2px 5px #0007!important;}
.cfPage .cfBtnRadial {pointer-events:none;}
.cfPage .cfBetOuter {box-sizing:border-box;max-width:100%;padding:2px!important;border:1px solid #957aff48!important;overflow:hidden;}
.cfPage .cfBetInner {box-sizing:border-box;min-width:0;margin:0!important;}
.cfPage .cfGameRight,.cfPage .cfPopupJoinWrap {height:auto!important;min-width:0;flex-wrap:wrap;align-items:center;}
.cfPage .cfWagerLine button,.cfPage .cfToggleBtn,.cfPage .cfRecentPill,.cfPage .cfPopupJoinWrap>.cfBtn,.cfPage .cfCreateControlsRight>.cfBtn {box-sizing:border-box;position:relative;overflow:hidden;margin:0!important;line-height:1.2;}
.cfPage .cfWagerLine>.cfQuickAddInline .cfQuickAddBtn,.cfPage .cfWagerLine .cfSideMiniBtn {padding:4px!important;min-width:0!important;}
.cfPage .cfToggle {box-sizing:border-box;max-width:100%;overflow:hidden;gap:2px;}
.cfPage .cfToggleBtn {flex:1 1 auto;border:1px solid transparent!important;border-radius:999px!important;}
.cfPage .cfToggleBtnActive {border-color:#b29aff99!important;}
.cfPage .cfLimitInfoBtn {box-sizing:border-box;flex-shrink:0;transform:none!important;}
.cfPage .cfCreateBtnPrimary {position:relative;isolation:isolate;overflow:hidden;box-sizing:border-box;min-width:0;max-width:100%;border:1px solid #b29aff99!important;transform:none!important;}
.cfPage .cfCreateBtnPrimary::after {content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(115deg,transparent 30%,#ffffff24 48%,transparent 65%);transform:translateX(-120%);opacity:0;transition:transform .45s ease,opacity .2s ease;}
@media(hover:hover) and (pointer:fine){.cfPage .cfCreateBtnPrimary:hover:not(:disabled)::after{transform:translateX(120%);opacity:1;}}
.cfPage .cfCreateBtnPrimary[aria-busy="true"]::after{opacity:.8;animation:cfControlBusySweep 1.6s linear infinite;}
@keyframes cfControlBusySweep {from{transform:translateX(-120%)}to{transform:translateX(120%)}}
.cfPage .cfCreateBtnPrimary:active:not(:disabled){filter:brightness(.91)!important;box-shadow:inset 0 2px 5px #0007!important;transform:none!important;}
.cfPage .cfPopupOuter:focus{outline:none;}
@media(max-width:400px){.cfPage .cfWagerLine .cfSideMiniCoin{width:18px!important;height:18px!important;flex-shrink:0}.cfPage .cfArenaSideText{font-size:9px}.cfPage .cfWagerLine .cfSideMiniBtn{gap:2px!important;padding:2px!important}.cfPage .cfBtnFace,.cfPage .cfPopupJoinBtn{padding:0 8px!important;font-size:12px!important}.cfPage .cfWagerLine>.cfCreatePanelButton{font-size:12px!important;padding:4px!important;white-space:normal;}}
@media(prefers-reduced-motion:reduce){.cfPage .cfCreateBtnPrimary::after{animation:none!important;transition:none!important;opacity:0!important;}}

/* Arena V10: result presentation and separate next-match review. */
.cfPage .cfOutcomeCoinPill{
  --cf-result-rgb:74,222,128; isolation:isolate; overflow:hidden;
  flex-direction:column;gap:3px;min-width:124px;max-width:calc(100% - 16px);
  box-sizing:border-box;padding:10px 17px;border-radius:17px;
  border:1px solid rgba(var(--cf-result-rgb),.68);
  box-shadow:0 10px 30px #0009,0 0 17px rgba(var(--cf-result-rgb),.18),inset 0 1px 0 #ffffff38,inset 0 -2px 5px #0006;
  animation:cfOutcomeRefinedIn .32s cubic-bezier(.2,.72,.25,1) both;
  text-shadow:0 1px 3px #0008;
}
.cfPage .cfOutcomeCoinPillWin{background:linear-gradient(165deg,#20543e,#123627 46%,#0b211b);color:#dcfce7;}
.cfPage .cfOutcomeCoinPillLose{--cf-result-rgb:248,113,113;background:linear-gradient(165deg,#542b38,#351b28 46%,#211219);color:#fee2e2;border-radius:999px;min-width:88px;padding:9px 18px;}
.cfPage .cfOutcomeCoinPillLose .cfOutcomeLabel{font-size:13px;}
.cfPage .cfOutcomeCoinPill::before{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(180deg,#ffffff16,transparent 42%);pointer-events:none;}
.cfPage .cfOutcomeLabel{font-size:10px;letter-spacing:.22em;font-weight:900;color:rgb(var(--cf-result-rgb));}
.cfPage .cfOutcomeAmount{display:inline-flex;align-items:center;justify-content:center;gap:6px;font-size:15px;font-weight:900;font-variant-numeric:tabular-nums;white-space:nowrap;}
.cfPage .cfOutcomeCaption{font-size:10px;font-weight:650;opacity:.78;}
@keyframes cfOutcomeRefinedIn{from{opacity:0;transform:translate(-50%,-50%) scale(.94)}to{opacity:1;transform:translate(-50%,-50%) scale(1)}}
.cfPage .cfNextMatchPanel{position:relative;z-index:2;flex:0 0 auto;display:grid;gap:9px;margin:0 14px 14px;padding:13px;box-sizing:border-box;border:1px solid #957aff44;border-radius:14px;background:linear-gradient(150deg,#1d172e,#11101a);box-shadow:inset 0 1px 0 #ffffff12;}
.cfPage .cfNextMatchHeading{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:5px;color:#eee8ff;font-size:13px;}
.cfPage .cfNextMatchHeading span,.cfPage .cfNextMatchNote{font-size:11px;color:#b9afcd;line-height:1.45;}
.cfPage .cfNextMatchSides,.cfPage .cfNextMatchActions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;}
.cfPage .cfNextMatchPanel button{min-width:0;width:100%;height:auto!important;min-height:38px;display:flex;justify-content:center;align-items:center;gap:6px;padding:7px 8px!important;white-space:normal;line-height:1.2;overflow:hidden;border-radius:9px;}
.cfPage .cfNextMatchSide img{width:23px;height:23px;object-fit:contain;flex:0 0 23px;}
.cfPage .cfNextMatchSideActive{border-color:#b29aff!important;background:linear-gradient(180deg,#957aff77,#6741ff55)!important;}
.cfPage .cfNextMatchPanel button:focus-visible{outline:2px solid #c4b5fd;outline-offset:2px;}
@media(max-width:640px){.cfPage .cfNextMatchPanel{margin:0 9px 9px;padding:10px;}.cfPage .cfNextMatchPanel button{font-size:11px;}.cfPage .cfNextMatchHeading{font-size:12px;}.cfPage .cfOutcomeAmount{font-size:13px;}}
@media(max-width:350px){.cfPage .cfNextMatchActions{grid-template-columns:1fr;}}
@media(prefers-reduced-motion:reduce){.cfPage .cfOutcomeCoinPill,.cfPage .cfCoinSpin,.cfPage .cfCoin3D{animation:none!important;}}
.cfPage .cfNextMatchPanel{width:100%;max-width:260px;margin:6px auto 0;padding:0;border:0;background:none;box-shadow:none;gap:8px;align-items:center;justify-items:stretch;}
.cfPage .cfNextMatchPanel .cfNextMatchSide{border-radius:999px;min-height:36px;}
.cfPage .cfNextMatchPanel .cfNextMatchCreate{width:fit-content;max-width:100%;min-width:130px;justify-self:center;flex-direction:column;gap:3px;padding:9px 16px!important;}
.cfPage .cfNextMatchAmount{display:flex;align-items:center;justify-content:center;gap:5px;font-size:11px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;}
.cfPage .cfNextMatchAmount img{width:13px;height:13px;object-fit:contain;}
.cfPage .cfNextMatchNote{text-align:center;}
.cfPage .cfPopupMainGame:has(.cfNextMatchPanel){height:auto!important;min-height:0!important;padding-bottom:16px!important;}
.cfPage .cfPopupMainGame:has(.cfNextMatchPanel) .cfPopupCenter{height:auto!important;min-height:0!important;}


      `}</style>

      <div className="cfWrap" data-dripz-weather-content>
        <div className="cfCreateStandalone">
          <div
            data-dripz-weather-surface="coinflip-create" className="cfCreatePanel"
            aria-label="Create coinflip game"
            style={{ ["--cfCreateBg" as any]: `url(${COINFLIP_CREATE_BG_SRC})` } as any}
          >
            <div className="cfArenaCreateTitle"><span>Create a match</span></div>
            <div className="cfWagerLine">
              <div className="cfCreateBetRow cfCreateBetRowTop">
                <div className="cfWagerMetaRow">
                  <div className="cfCreateBalanceInline">
                    <span className="cfSolInline">
                      <img src={SOLANA_ICON_SRC} className="cfSolInlineIcon" alt="SOL" draggable={false} />
                      <b>{formatUsableSolBalance(balance)}</b>
                    </span>
                  </div>

                  <div className="cfCreateUsdInline cfWagerUsdAbove">
                    <b>{wagerUsdText}</b>
                  </div>
                </div>

                <div className="cfWagerField">
                  <div className="cfInputWrap" aria-label="Wager amount">
                    <div className="cfSolPill">
                      <img
                        src={SOLANA_ICON_SRC}
                        className="cfSolIcon"
                        alt="SOL"
                        draggable={false}
                      />
                    </div>

                    <input
                      className="cfInput"
                      inputMode="decimal"
                      value={betInput}
                      placeholder={wagerMin > 0n ? formatWager(minBet) : "Loading limits…"}
                      disabled={!canPlayRow || busy || modalWorking}
                      onChange={(e) => editWager(e.target.value)}
                    />

                    <div className="cfLimitInfoWrap cfLimitInfoWrapInInput">
                      <button
                        type="button"
                        className="cfLimitInfoBtn"
                        aria-label="Show coinflip limits"
                        onClick={() => setLimitsInfoOpen((v) => !v)}
                      >
                        ?
                      </button>

                      {limitsInfoOpen ? (
                        <div
                          className="cfLimitPopover"
                          role="dialog"
                          aria-label="Coinflip limits"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="cfLimitPopoverTitle">Limits</div>
                          <div className="cfLimitPopoverRow">
                            <span>Min</span>
                            <span className="cfSolInline">
                              <img src={SOLANA_ICON_SRC} className="cfSolInlineIcon" alt="SOL" draggable={false} />
                              <b>{formatWager(minBet)}</b>
                            </span>
                          </div>
                          <div className="cfLimitPopoverRow">
                            <span>Max</span>
                            <span className="cfSolInline">
                              <img src={SOLANA_ICON_SRC} className="cfSolInlineIcon" alt="SOL" draggable={false} />
                              <b>{formatWager(maxBet)}</b>
                            </span>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>

              <div className="cfQuickAddInline" aria-label="Quick add wager amount">
                <button
                  type="button"
                  className="cfBtn cfQuickAddBtn"
                  disabled={!canPlayRow || busy || modalWorking}
                  onClick={() => quickWager(0.1)}
                >
                  +0.1
                </button>
                <button
                  type="button"
                  className="cfBtn cfQuickAddBtn"
                  disabled={!canPlayRow || busy || modalWorking}
                  onClick={() => quickWager(1)}
                >
                  +1
                </button>
              </div>

              <div className="cfSideMiniGroup" role="radiogroup" aria-label="Choose coin side">
                <button
                  type="button"
                  className={`cfSideMiniBtn ${createSide === "Heads" ? "cfSideMiniBtnActive" : ""}`}
                  onClick={() => {
                    setCreateSide("Heads");
                    clearOutcomeForNonReplayActions();
                  }}
                  disabled={!canPlayRow || busy || modalWorking}
                  aria-checked={createSide === "Heads"}
                  role="radio"
                >
                  <img src={CoinHeads} className="cfSideMiniCoin" alt="Heads" draggable={false} /><span className="cfArenaSideText">Heads</span>
                </button>
                <button
                  type="button"
                  className={`cfSideMiniBtn ${createSide === "Tails" ? "cfSideMiniBtnActive" : ""}`}
                  onClick={() => {
                    setCreateSide("Tails");
                    clearOutcomeForNonReplayActions();
                  }}
                  disabled={!canPlayRow || busy || modalWorking}
                  aria-checked={createSide === "Tails"}
                  role="radio"
                >
                  <img src={CoinTails} className="cfSideMiniCoin" alt="Tails" draggable={false} /><span className="cfArenaSideText">Tails</span>
                </button>
              </div>

              <button
                className="cfCreateBtnPrimary cfCreatePanelButton"
                aria-busy={modalWorking}
                disabled={!canPlayRow || busy || modalWorking}
                onClick={() => void createGame()}
              >
                {modalWorking ? "Creating…" : "Create"}
              </button>
            </div>

            {!hasPrice ? <div className="cfCreateResultText" role="status">Wagering unavailable: price feed is not configured.</div> :
              !configFresh ? <div className="cfCreateResultText" role="status">Refreshing wager limits…</div> : null}
            {!modalMode && pendingReview}
          </div>
        </div>

        <div className="cfGrid">

          {/* LOBBY */}
          <div data-dripz-weather-surface="coinflip-lobby" className="cfCard cfArenaLobby">
            <div className="cfCardInner">
              <div className="cfArenaSectionHead"><div><div className="cfCardTitle">Lobby</div></div><div className="cfLobbyTools"><span className="cfArenaCount">{unifiedLobbyRows.length}</span><button ref={recentButtonRef} type="button" className="cfRecentPill" aria-haspopup="dialog" onClick={() => recentDialogRef.current?.showModal()}>Recent <span>{replayRows.length}</span></button></div></div>
              <div className="cfArenaRows">
                {unifiedLobbyRows.length === 0 ? (
                  <div className="cfTiny" style={{ opacity: 0.75 }}>
                    No active matches.
                  </div>
                ) : (
                  unifiedLobbyRows.map((g) => {
                    const creatorSide: Side = (g.creator_side as Side) || "Heads";
                    const joinSide: Side = oppositeSide(creatorSide);
                    const isMine =
                      Boolean(activeAccountId) && (g.creator === activeAccountId || g.joiner === activeAccountId);

                    const creatorCoin = coinFor(creatorSide);
                    const joinerCoin = coinFor(joinSide);

                    const creator = g.creator;
                    const joiner = g.joiner;

                    const joinDisabled = !canPlayRow || !lobbyFresh || busy || modalWorking || !canJoinCoinflip(g,activeAccountId,tickNow);

                    return (
                      <div className={`cfGameRowWrap ${isMine ? "cfPinnedGame" : ""}`} key={`lobby_${g.id}`}>
                        <div className="cfGameItemOuter">
                          <div data-dripz-weather-surface="coinflip-match" className="cfGameItemInner">
                            <div className="cfArenaRowMeta"><span className="cfArenaState">{isMine ? "Your match · " : ""}{g.claimable && isMine ? "Claim available" : g.status === "EXPIRED" || (g.status==="PENDING"&&(g.deadlineMs??0)<=tickNow) ? "Expired" : g.status === "PENDING" ? "Awaiting opponent" : g.status === "FINALIZED" ? "Settled" : g.status === "CANCELLED" ? "Cancelled" : "In progress"}</span></div>
                            <div className="cfGameMaskBorder" />
                            <div className="cfGameSoftGlow" />

                            <div className="cfGameLeft">
                              {creator ? renderAvatar(creator, creatorCoin, false) : null}

                              <div className="cfMidIconWrap" aria-hidden="true">
                                <div className="cfMidIconGlow" />
                                <img
                                  className="cfMidIconImg"
                                  src={battleFor(creatorSide)}
                                  alt="Dripz"
                                  draggable={false}
                                />
                              </div>

                              {joiner
                                ? renderAvatar(joiner, joinerCoin, true)
                                : renderWaiting(joinerCoin)}
                            </div>

                            <div className="cfGameRight">
                              <div className="cfBetOuter">
                                <div className="cfBetInner">
                                  <img
                                    src={SolanaLogo}
                                    className="cfSolSvg"
                                    alt="SOL"
                                    draggable={false}
                                  />
                                  <div className="cfBetAmt">
                                    {lamportsToSol(String(g.wager || "0"))}
                                  </div>
                                </div>
                              </div>

                              {!isMine && g.status === "PENDING" && (
                              <div
                                className="cfBtnOuter"
                                style={{ opacity: joinDisabled ? 0.5 : 1 }}
                              >
                                <div className="cfBtnFrame cfJoinFrame">
                                  <button
                                    className="cfBtnFace cfJoinFace"
                                    disabled={joinDisabled}
                                    onClick={() => openGameModal("join", g.id)}
                                    style={{
                                      width: "auto",
                                      border: 0,
                                      cursor: joinDisabled
                                        ? "not-allowed"
                                        : "pointer",
                                    }}
                                  >
                                    Join
                                  </button>
                                </div>
                              </div>

                              )}
                              <div
                                className="cfBtnOuter"
                                style={{ opacity: busy ? 0.5 : 1 }}
                              >
                                <div className="cfBtnFrame cfWatchFrame">
                                  <button
                                    className="cfBtnFace cfWatchFace"
                                    disabled={busy || modalWorking}
                                    onClick={() => openGameModal("watch", g.id)}
                                    aria-label={isMine ? "Open your match" : "Watch match"}
                                    style={{
                                      width: "auto",
                                      border: 0,
                                      cursor: busy ? "not-allowed" : "pointer",
                                    }}
                                  >
                                    {isMine ? (g.claimable ? "Claim / details" : "View") : <svg
                                      className="cfEyeIcon"
                                      viewBox="0 0 20 20"
                                      fill="none"
                                      xmlns="http://www.w3.org/2000/svg"
                                    >
                                      <path
                                        d="M9.99992 7.5C9.33688 7.5 8.70099 7.76339 8.23215 8.23223C7.76331 8.70107 7.49992 9.33696 7.49992 10C7.49992 10.663 7.76331 11.2989 8.23215 11.7678C8.70099 12.2366 9.33688 12.5 9.99992 12.5C10.663 12.5 11.2988 12.2366 11.7677 11.7678C12.2365 11.2989 12.4999 10.663 12.4999 10C12.4999 9.33696 12.2365 8.70107 11.7677 8.23223C11.2988 7.76339 10.663 7.5 9.99992 7.5ZM9.99992 14.1667C8.89485 14.1667 7.83504 13.7277 7.05364 12.9463C6.27224 12.1649 5.83325 11.1051 5.83325 10C5.83325 8.89493 6.27224 7.83512 7.05364 7.05372C7.83504 6.27232 8.89485 5.83333 9.99992 5.83333C11.105 5.83333 12.1648 6.27232 12.9462 7.05372C13.7276 7.83512 14.1666 8.89493 14.1666 10C14.1666 11.1051 13.7276 12.1649 12.9462 12.9463C12.1648 13.7277 11.105 14.1667 9.99992 14.1667ZM9.99992 3.75C5.83325 3.75 2.27492 6.34167 0.833252 10C2.27492 13.6583 5.83325 16.25 9.99992 16.25C14.1666 16.25 17.7249 13.6583 19.1666 10C17.7249 6.34167 14.1666 3.75 9.99992 3.75Z"
                                        fill="currentColor"
                                      />
                                    </svg>}
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      {/* Recent results are temporary, not the permanent transaction history. */}
      <dialog data-dripz-weather-region="panel" ref={recentDialogRef} className="cfRecentDialog" aria-label="Recent coinflip games" onClose={() => {if(!visibleGameRef.current)recentButtonRef.current?.focus();}} onClick={e => { if (e.target === e.currentTarget) { const r=e.currentTarget.getBoundingClientRect(); if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) e.currentTarget.close(); } }}>
          <SeasonalBackdrop mode="panel" />
          <div data-dripz-weather-surface="recent-games" className="cfCard">
            <div className="cfCardInner">
              <div className="cfArenaSectionHead"><div><div className="cfCardTitle">Recent games</div></div></div>
              <div className="cfArenaRows">
                {replayRows.length === 0 ? (
                  <div className="cfTiny">No recent games.</div>
                ) : (
                  replayRows.map((r) => {
                    const replayCreatorSide: Side = r.creatorSide || "Heads";
                    const replayJoinSide: Side = oppositeSide(replayCreatorSide);

                    const creator = r.creator || r.winner;
                    const joiner = r.joiner || "";
                    const creatorLost = !!creator && !!r.winner && creator !== r.winner;
                    const joinerLost = !!joiner && !!r.winner && joiner !== r.winner;
                    const creatorCoin = coinFor(replayCreatorSide);
                    const joinerCoin = coinFor(replayJoinSide);
                    const wagerLamports = String(r.wagerLamports || "0");

                    return (
                      <div className="cfGameRowWrap" key={`rep_${r.id}_${r.ts}`}>
                        <div className="cfGameItemOuter">
                          <div data-dripz-weather-surface="coinflip-match" className="cfGameItemInner">
                            <div className="cfArenaRowMeta"><span className="cfArenaState">{"Settled · " + r.outcome}</span><span className="cfArenaId">{Math.max(0, Math.ceil((GAME_HIDE_MS - (Date.now() - r.ts)) / 1000))}s left</span></div>
                            <div className="cfGameMaskBorder" />
                            <div className="cfGameSoftGlow" />

                            <div className="cfGameLeft">
                              {creator ? renderAvatar(creator, creatorCoin, false, true, creatorLost ? "cfReplayLoser" : "") : null}

                              <div className="cfMidIconWrap" aria-hidden="true">
                                <div className="cfMidIconGlow" />
                                <img
                                  className="cfMidIconImg"
                                  src={battleFor(r.creatorSide)}
                                  alt="Dripz"
                                  draggable={false}
                                />
                              </div>

                              {joiner
                                ? renderAvatar(joiner, joinerCoin, false, true, joinerLost ? "cfReplayLoser" : "")
                                : renderWaiting(joinerCoin)}
                            </div>

                            <div className="cfGameRight">
                              <div className="cfBetOuter">
                                <div className="cfBetInner">
                                  <img
                                    src={SolanaLogo}
                                    className="cfSolSvg"
                                    alt="SOL"
                                    draggable={false}
                                  />
                                  <div className="cfBetAmt">
                                    {lamportsToSol(wagerLamports)}
                                  </div>
                                </div>
                              </div>

                              <div className="cfBtnOuter" style={{ opacity: busy ? 0.5 : 1 }}>
                                <div className="cfBtnFrame cfWatchFrame">
                                  <button
                                    className="cfBtnFace cfWatchFace"
                                    disabled={busy || modalWorking}
                                    onClick={() => { recentDialogRef.current?.close(); openGameModal("replay", r.id); }}
                                    style={{
                                      width: "auto",
                                      border: 0,
                                      cursor: busy ? "not-allowed" : "pointer",
                                    }}
                                  >
                                    Replay
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

      </dialog>

      {/* POPUP */}
      {modalMode ? (
        <div
          className="cfModalBackdrop"
          onClick={() => {if(!actionLock.current){clickSound();closeGameModal();}}}
        >
          <div
            className="cfPopupOuter" data-dripz-weather-region="panel" data-dripz-weather-position="relative"
            role="dialog"
            aria-modal="true"
            aria-label={modalMode === "create" ? "Create coinflip" : modalAction === "replay" ? "Coinflip replay" : "Coinflip game"}
            tabIndex={-1}
            ref={modalElementRef}
            onKeyDown={e => {
              if(e.key==="Tab"&&!profileModalAccountId){
                const root=modalElementRef.current;
                const controls=Array.from(root?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]')??[]).filter(el=>el.offsetParent!==null);
                const first=controls[0],last=controls[controls.length-1];
                if(!first){e.preventDefault();root?.focus();}
                else if(e.shiftKey&&(document.activeElement===first||document.activeElement===root)){e.preventDefault();last.focus();}
                else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
              }
              if(e.key!=="Escape"||actionLock.current||profileModalAccountId)return;
              e.preventDefault();e.stopPropagation();if(!e.repeat)clickSound();closeGameModal();
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <SeasonalBackdrop mode="panel" />
            <div className="cfPopupInner" data-dripz-weather-content>
              {pendingReview}
              <div
                data-dripz-weather-surface="coinflip-modal-frame" className={`cfPopupMain ${
                  modalMode === "create" ? "cfPopupMainCreate" : "cfPopupMainGame"
                }`}
              >
                {modalMode === "create" ? (
                  <div className="cfCreateWrap">
                    <div className="cfCreateMetaRow">
                      <div className="cfTiny">
                        {" "}
                        <span className="cfSolInline">
  <img src={SolanaLogo} className="cfSolInlineIcon" alt="SOL" draggable={false} />
  <b style={{ color: "#fff" }}>{formatUsableSolBalance(balance)}</b>
</span>

                      </div>
                      <div className="cfTiny">
                        Limits:{" "}
                        <span className="cfSolInline">
  <img src={SolanaLogo} className="cfSolInlineIcon" alt="SOL" draggable={false} />
    <b style={{ color: "#fff" }}>{formatWager(minBet)}</b>–
  <b style={{ color: "#fff" }}>{formatWager(maxBet)}</b>
</span>

                      </div>
                    </div>

                    <div className="cfCreateCoinRow" aria-label="Side preview">
                      <div className="cfCoinStage">
                        <div
                          key={createSpinKey}
                          className={`cfCoin3D ${
                            createAnimating ? "cfCoinFlipOnce" : ""
                          }`}
                          style={
                            {
                              ["--from-rot" as any]: `${createSpinFrom}deg`,
                              ["--to-rot" as any]: `${createSpinTo}deg`,
                              transform: !createAnimating
                                ? `rotateY(${createCoinRot}deg)`
                                : undefined,
                              animationDuration: `${CREATE_PREVIEW_ANIM_MS}ms`,
                              ["--dur" as any]: `${CREATE_PREVIEW_ANIM_MS}ms`,
                            } as any
                          }
                        >
                          <div className="cfCoinFace cfCoinFront">
                            <img src={CoinHeads} alt="heads" draggable={false} />
                          </div>
                          <div className="cfCoinFace cfCoinBack">
                            <img src={CoinTails} alt="tails" draggable={false} />
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="cfCreateControls">
                      <div className="cfCreateControlsLeft">
                        <div
                          className="cfToggle"
                          role="tablist"
                          aria-label="Choose side (creator)"
                        >
                          <button
                            type="button"
                            className={`cfToggleBtn ${
                              createSide === "Heads" ? "cfToggleBtnActive" : ""
                            }`}
                            onClick={() => {
                              setCreateSide("Heads");
                              clearOutcomeForNonReplayActions();
                            }}
                            disabled={!canPlayRow || busy || modalWorking}
                          >
                            Heads
                          </button>
                          <button
                            type="button"
                            className={`cfToggleBtn ${
                              createSide === "Tails" ? "cfToggleBtnActive" : ""
                            }`}
                            onClick={() => {
                              setCreateSide("Tails");
                              clearOutcomeForNonReplayActions();
                            }}
                            disabled={!canPlayRow || busy || modalWorking}
                          >
                            Tails
                          </button>
                        </div>
                      </div>

                      <div className="cfCreateControlsRight">
                        <button
                          type="button"
                          className="cfBtn"
                          disabled={!canPlayRow || busy || modalWorking}
                          onClick={() => quickWager(0.1)}
                        >
                          +0.1
                        </button>

                        <button
                          type="button"
                          className="cfBtn"
                          disabled={!canPlayRow || busy || modalWorking}
                          onClick={() => quickWager(1)}
                        >
                          +1
                        </button>
                      </div>
                    </div>

                    <div className="cfCreateBetRow">
                      <div className="cfInputWrap" aria-label="Bet amount">
                        <div className="cfSolPill">
                          <img
                            src={SOLANA_ICON_SRC}
                            className="cfSolIcon"
                            alt="SOL"
                            draggable={false}
                          />
                        </div>

                        <input
                          className="cfInput"
                          inputMode="decimal"
                          value={betInput}
                          placeholder={wagerMin > 0n ? formatWager(minBet) : "Loading limits…"}
                          disabled={!canPlayRow || busy || modalWorking}
                          onChange={(e) =>
                            editWager(e.target.value)
                          }
                        />
                      </div>

                      <button
                        className="cfCreateBtnPrimary"
                        aria-busy={modalWorking}
                        disabled={!canPlayRow || busy || modalWorking}
                        onClick={() => void createGame()}
                      >
                        {modalWorking ? "Creating…" : "Create"}
                      </button>
                    </div>

                    
                  </div>
                ) : (
                  <>
                    <div className="cfPopupSide cfPopupSideLeft">
                      {modalGame?.creator
                        ? renderAvatar(
                            modalGame.creator,
                            coinFor((modalGame.creator_side as Side) || "Heads"),
                            false
                          )
                        : null}
                    </div>

                    <div className="cfPopupCenter">
                      <div className="cfArenaModalStatus" role="status">{animating ? "Revealing result" : delayActive ? "Result received" : coinSettlingActive ? "Awaiting settlement" : modalAction === "replay" || modalGame?.status === "FINALIZED" ? "Settled match" : modalGame?.status === "CANCELLED" ? "Cancelled" : modalExpired ? "Awaiting cancellation" : modalGame?.status === "PENDING" ? "Awaiting opponent" : !modalGame ? "Refreshing game…" : "Match in progress"}</div>
                      <div className="cfPopupCoinShell">
                        {delayActive ? (
                          <div className="cfCoinSettleFx cfCountdownOverlay" role="status" aria-label={`Flip starts in ${Math.ceil(delayMsLeft / 1000)} seconds`}>
                            <span key={Math.ceil(delayMsLeft / 1000)} className="cfCountdownNumber">{Math.ceil(delayMsLeft / 1000)}</span>
                          </div>
                        ) : coinSettlingActive ? (
                          <div className="cfCoinSettleFx" aria-label="Coinflip loading">
                            <div className="cfCoinLoadingMark" />
                          </div>
                        ) : null}
                        <div className={`cfCoinStage ${delayActive || coinSettlingActive ? "cfCoinBehindCountdown" : coinRevealing ? "cfCoinRevealing" : ""}`} aria-hidden={delayActive || coinSettlingActive}>
                          <div
                            key={spinKey}
                            className={`cfCoin3D ${animating ? "cfCoinSpin" : ""}`}
                            style={
                              {
                                ["--from-rot" as any]: `${spinFrom}deg`,
                                ["--to-rot" as any]: `${spinTo}deg`,
                                transform: !animating
                                  ? `rotateY(${delayActive || coinSettlingActive || coinRevealing ? rotationForSide(modalGame?.creator_side || modalReplay?.creatorSide || (coinRot === 180 ? "Tails" : "Heads")) : coinRot}deg)`
                                  : undefined,
                              } as any
                            }
                          >
                            <div className="cfCoinFace cfCoinFront">
                              <img src={CoinHeads} alt="heads" draggable={false} />
                            </div>
                            <div className="cfCoinFace cfCoinBack">
                              <img src={CoinTails} alt="tails" draggable={false} />
                            </div>
                          </div>
                        </div>

                        {outcomePop && !animating && !delayActive && !coinRevealing && !coinSettlingActive ? (
                          <div
                            className={`cfOutcomeCoinPill ${
                              outcomePop.kind === "win" ? "cfOutcomeCoinPillWin" : "cfOutcomeCoinPillLose"
                            }`}
                            role="status"
                          >
                            <span className="cfOutcomeLabel">{outcomePop.kind === "win" ? "WIN" : "LOSS"}</span>
                            {outcomePop.kind === "win" ? (
                              <span className="cfOutcomeAmount">
                                <img src={SolanaLogo} className="cfSolInlineIcon" alt="" draggable={false} />
                                <span>{outcomePop.text.replace(/^\+/, "")} SOL</span>
                              </span>
                            ) : null}
                            {outcomePop.kind === "win" && <span className="cfOutcomeCaption">Payout</span>}
                          </div>
                        ) : null}
                      </div>

                      {ownFinishedWin && (
                        <section className="cfNextMatchPanel" aria-label="New match">
                          <div className="cfNextMatchSides" role="group" aria-label="Choose side for a new match">
                            {(["Heads", "Tails"] as const).map(side => (
                              <button key={side} type="button"
                                className={`cfBtn cfNextMatchSide ${createSide === side ? "cfNextMatchSideActive" : ""}`}
                                aria-pressed={createSide === side} disabled={paused || modalWorking}
                                onClick={() => setCreateSide(side)}>
                                <img src={coinFor(side)} alt="" draggable={false} />{side}
                              </button>
                            ))}
                          </div>
                          <button type="button" className="cfBtn cfNextMatchCreate" disabled={!nextReady}
                            aria-busy={modalWorking} onClick={() => { if (nextReady) void createGame(formatWager(nextLamports.toString())); }}>
                            {modalWorking ? "Creating…" : "Double Down"}
                            {!modalWorking && <span className="cfNextMatchAmount"><img src={SolanaLogo} alt="" />{formatWager(nextLamports.toString())} SOL</span>}
                          </button>
                          <span className="cfNextMatchNote" role="status">{modalGame?.claimable ? "Waiting for payout · recovery available if needed" :
                            paused ? "Wagering temporarily unavailable" :
                            wagerMin <= 0n ? "Waiting for wager limits" :
                            confirmedPayout <= 0n ? "Confirmed payout unavailable" :
                            !freshness(balanceAt,Date.now(),35_000) ? "Refreshing balance…" : ""}</span>
                        </section>
                      )}
                      <div className="cfPopupJoinWrap">
                        {modalAction === "join" ? (
                          <div
                            className="cfPopupJoinBtnOuter"
                            style={{
                              opacity:
                                !canPlayRow || busy || modalWorking ? 0.5 : 1,
                            }}
                          >
                            <div className="cfPopupJoinBtnFrame">
                              <button
                                className="cfPopupJoinBtn"
                                disabled={
                                  !canPlayRow ||
                                  busy ||
                                  modalWorking ||
                                  !modalGameId ||
                                  !modalFresh ||
                                  !canJoinCoinflip(modalGame,activeAccountId,tickNow)
                                }
                                onClick={() => {
                                  if (!modalGameId || !modalGame) return;
                                  joinGame(
                                    modalGameId,
                                    String(modalGame.wager || "0")
                                  );
                                }}
                              >
                                {modalWorking ? "Joining…" : "Join"}
                                <span className="cfBtnRadial" />
                              </button>
                            </div>
                          </div>
                        ) : null}

                        {modalGameId &&
                        modalGame &&
                        modalAction!=="replay" && modalGame.claimable && !busy && !coinSettlingActive &&
                        modalGame.status === "FINALIZED" && modalGame.winner === activeAccountId && (outcomePop?.kind === "win" || modalAction === "watch") ? (
                          <button
                            className="cfBtn"
                            disabled={!loggedIn || busy || modalWorking || submissionBlocked}
                            onClick={() => claimGame(modalGameId)}
                          >
                            {modalWorking ? "Claiming…" : "Recover unclaimed payout"}
                          </button>
                        ) : null}

                        


                      </div>

                      
                    </div>

                    <div
                      className={`cfPopupSide cfPopupSideRight ${
                        !modalGame?.joiner ? "cfPopupSideDim" : ""
                      }`}
                    >
                      {modalGame?.joiner && modalCreatorSide
                        ? renderAvatar(
                            modalGame.joiner,
                            coinFor(oppositeSide(modalCreatorSide)),
                            !modalGame?.joiner
                          )
                        : renderWaiting(
                            coinFor(
                              modalCreatorSide
                                ? oppositeSide(modalCreatorSide)
                                : "Tails"
                            )
                          )}
                    </div>
                  </>
                )}
              </div>

            </div>
          </div>
        </div>
      ) : null}

      {profileModalAccountId && <PlayerProfilePopup
        accountId={profileModalAccountId}
        fallbackName={profileCache.current.get(profileModalAccountId)?.name}
        fallbackAvatar={pfpUrl(profileModalAccountId)??undefined}
        fallbackLevel={levelOf(profileModalAccountId)??undefined}
        onClose={()=>{clickSound();setProfileModalAccountId(null);}}
      />}

        </div>
    </div>
  </div>
  );
}