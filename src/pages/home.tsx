import { GAMES, CORE, pda } from "@/solana/client";
import { profile as readNewProfile, xp as readNewXp, sendChecked, hasPrice, invalidateRounds } from "@/solana/actions";
function formatRoundBadge(roundId: any): string {
  const r = String(roundId ?? "").trim();
  if (!r) return "";
  const m = r.match(/(\d+)\s*$/);
  const n = m ? m[1] : r;
  return `#${n}`;
}
"use client";

import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";




import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useId } from "react";
import { installAudioUnlock, playSound, unlockAudio } from "../audio/index";
import { notify } from "../notifications/index";
import { useReelAudio } from "@/audio/jackpot/useReelAudio";
import PlayerProfilePopup from "@/components/PlayerProfilePopup";
import styles from "@/styles/app.module.css";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import { jackpotView, jackpotSnapshot, buildJackpotTransaction, invalidateJackpot, jackpotHistory, confirmedJackpotResult } from "@/lib/jackpotSolana";
import { recordJackpotLogs } from "@/lib/jackpotTickets";
import { buildVisualReel, carryReelOffset, landingProfile, ticketTier, SNAP_MS } from "@/lib/jackpotAnimation";
import { dailyRecord, winningTicket, isHybridVersion, latestProgressiveWinner } from "@/lib/jackpotResults";
import { verifyJackpotResult, type ProofResult } from "@/lib/jackpotProof";
import { parseWagerLamports, formatWagerLamports, normalizeWagerInput, assertWagerBounds, safeProfileImage, freshness, ExpiringMap } from "@/lib/jackpotSafety";
import { sharedSolPrice, type SolPrice } from "@/solana/sharedSolPrice";
import { pendingSubmission, submissionInFlight, checkPendingSubmission, acknowledgePendingSubmission, WalletContextChangedError } from "@/solana/submissionRecovery";
const JP_DEBUG = import.meta.env.DEV && import.meta.env.VITE_DRIPZ_TX_DEBUG === "1";
import SolanaImg from "@/assets/solana.png";
import DripzImg from "@/assets/dripz.png";
import LootboxBgImg from "@/assets/bg.png";


const SOLANA_SRC = (SolanaImg as any)?.src ?? (SolanaImg as any);
const DRIPZ_SRC = (DripzImg as any)?.src ?? (DripzImg as any);
const LOOTBOX_BG_SRC = (LootboxBgImg as any)?.src ?? (LootboxBgImg as any);
// Optional transparent winner artwork, just like the Getting Started overlay.
const winnerArtwork = import.meta.glob("/src/assets/winner.png", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const WINNER_BG_SRC = winnerArtwork["/src/assets/winner.png"];


const JACKPOT_PROGRAM_ID = GAMES.toBase58();
const DEGEN_TZ = import.meta.env.VITE_DEGEN_TZ || "America/New_York";
const XP_PROGRAM_ID = CORE.toBase58();

// Polling
const POLL_MS = (() => {
  const v = Number(import.meta.env.VITE_JP_POLL_MS);
  return Number.isFinite(v) && v >= 5000 ? v : 15000;
})();

// After final spin, reset wheel after X ms (editable)
const WHEEL_RESET_MS = (() => {
  const v = Number(import.meta.env.VITE_WHEEL_RESET_MS);
  return Number.isFinite(v) && v > 0 ? v : 10000;
})();

// Slow-spin tuning (editable)
const WHEEL_SLOW_STEP_MS = (() => {
  const v = Number(import.meta.env.VITE_WHEEL_SLOW_STEP_MS);
  return Number.isFinite(v) && v > 0 ? v : 420;
})();

const WHEEL_SLOW_GAP_MS = (() => {
  const v = Number(import.meta.env.VITE_WHEEL_SLOW_GAP_MS);
  return Number.isFinite(v) && v >= 0 ? v : 80;
})();

// ---- wheel geometry (MATCHES CSS BELOW) ----
const WHEEL_ITEM_W = 138;
const WHEEL_GAP = 10;
const WHEEL_PAD_LEFT = 10;
const WHEEL_STEP = WHEEL_ITEM_W + WHEEL_GAP;

// ✅ Smooth slow-spin: time (ms) to move exactly 1 tile (continuous marquee)
const WHEEL_SLOW_TILE_MS =
  Math.max(160, WHEEL_SLOW_STEP_MS + WHEEL_SLOW_GAP_MS) * 10;

const MAX_ENTRIES_FETCH = 600;
const MAX_WHEEL_BASE = 64; // visual strip only; full ticket ledger remains unchanged

type RoundStatus = "OPEN" | "LOCKED" | "SETTLED" | "PAID" | "CANCELLED";
const resolved = (r: Round | null | undefined): r is Round & { status: "SETTLED" | "PAID" } => !!r && (r.status === "SETTLED" || r.status === "PAID");
type Round = {
  id: string;
  status: RoundStatus;
  version?: number;
  frozen?: boolean;
  unmatched_expires_at_ms?: string;
  beacon_round?: string;
  beacon_at_ms?: string;
  oracle_overdue_at_ms?: string;
  started_at_ms: string;
  ends_at_ms: string;
  paid_at_ms?: string;
  cancelled_at_ms?: string;

  min_entry_lamports: string;
  max_entry_lamports?: string;
  fee_bps: string;
  fee_account: string;

  total_pot_lamports: string;
  entries_count: string;
  distinct_players_count: string;
  entropy_hash_hex: string;

  winner?: string;
  prize_lamports?: string;
  cum_jp1_payout_lamports?: string;
  cum_jp2_payout_lamports?: string;
  fee_lamports?: string;
  settled_at_ms?: string;
  round_address?: string;
  round_creator?: string;
  request_seed_hex?: string;
  request_slot?: string;
  randomness_hex?: string;
  ticket?: string;
  paid?: boolean;
  wallet_totals?: Entry[];
};

type Entry = {
  round_id: string;
  index: string;
  player: string;
  amount_lamports: string;
  entropy_hex?: string;
  client_seed_hex?: string;
  aggregate?: boolean;
  claimed?: boolean;
};

type Profile = {
  account_id: string;
  username: string;
  pfp_url: string;
  updated_at_ms?: string;
};

async function getProfileDirect(
  connection: any,
  accountId: string,
): Promise<Profile | null> {
  return readNewProfile(connection, accountId);
}


function biLamports(s: any): bigint {
  try {
    if (typeof s === "bigint") return s;

    let str = String(s ?? "0").trim();
    if (!str) return 0n;

    // If numeric came back like "123.0000", floor it.
    if (str.includes(".") && !/[eE]/.test(str)) {
      str = str.split(".")[0] || "0";
    }

    // Handle scientific notation like "1e+24" (can happen if inserted as a JS number)
    if (/[eE]/.test(str)) {
      const m = str.match(/^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
      if (!m) return 0n;

      const sign = m[1] === "-" ? "-" : "";
      const intPart = m[2] || "0";
      const fracPart = m[3] || "";
      const exp = parseInt(m[4] || "0", 10);
      if (!Number.isFinite(exp)) return 0n;

      let digits = (intPart + fracPart).replace(/^0+(?=\d)/, "");
      const fracLen = fracPart.length;
      const shift = exp - fracLen;

      if (shift >= 0) {
        digits = digits + "0".repeat(shift);
      } else {
        const cut = digits.length + shift; // shift is negative
        if (cut <= 0) return 0n;
        digits = digits.slice(0, cut); // floor
      }

      if (!digits) digits = "0";
      return BigInt(sign + digits);
    }

    // Strip any stray non-digit characters (safety)
    str = str.replace(/[^0-9-]/g, "");
    if (!str || str === "-") return 0n;
    return BigInt(str);
  } catch {
    return 0n;
  }
}

function lamportsToSolNumber4(lamportsStr: string): number {
  try {
    return Number(biLamports(lamportsStr)) / 1_000_000_000;
  } catch {
    return 0;
  }
}


type PlayerXPView = {
  player: string;
  xp_milli: string;
  xp: string;
  level: string;
};

interface LastWinner {
  roundId: string;
  accountId: string;
  prizeLamports: string;
  level: number;
  username?: string;
  pfpUrl?: string;
  chancePct?: number;
  paid?: boolean;
}

type WheelEntryUI = {
  key: string;
  accountId: string;
  amountLamports: string;
  username?: string;
  pfpUrl?: string;
  level?: number;
  isSyntheticWinner?: boolean;
  isOptimistic?: boolean;
  ticketNo?: string;
  chancePct?: number;
  aggregate?: boolean;
  visualTotal?: boolean;
};

type CumulativeJackpotsView = {
  enabled: boolean;
  bps_each: string;
  jp1_odds: string;
  jp2_odds: string;
  jp1_pool_lamports: string;
  jp2_pool_lamports: string;
  total_bps: string;
};

/**
 * ✅ DEGEN OF THE DAY (fixed)
 * We track the *winner with the lowest win chance%* (NOT win-rate)
 * within the configured calendar day.
 */
type DegenOfDay = {
  roundId: string;
  accountId: string;

  // "win chance" at time of winning (0..100)
  chancePct: number;

  // how much they contributed vs pot (for display/debug)
  winnerTotalLamports: string;
  potLamports: string;

  prizeLamports?: string;

  setAtMs: number;
  windowEndMs: number;

  username?: string;
  pfpUrl?: string;
  level?: number;
};



const LAMPORTS_PER_SOL_BIGINT = 1_000_000_000n;

/**
 * ✅ Ticket glow tiers based on THIS TICKET's amount (NOT total).
 * 0-10 blue, 11-20 purple, 21-50 red, 51-99 gold, 100+ rainbow
 */
function ticketGlowClass(amountLamports: string) {
  return {gray:"jpGlowGray",purple:"jpGlowPurple",pink:"jpGlowPink",red:"jpGlowRed",gold:"jpGlowGold"}[ticketTier(amountLamports)];
}



function shortenAccount(a: string, left = 6, right = 4) {
  if (!a) return "";
  if (a.length <= left + right + 3) return a;
  return `${a.slice(0, left)}...${a.slice(-right)}`;
}
function multTierClass(x: number) {
  const v = Number(x);
  if (!Number.isFinite(v)) return "jpMultGreen";
  if (v <= 10) return "jpMultGreen";
  if (v <= 25) return "jpMultBlue";
  if (v <= 75) return "jpMultPurple";
  return "jpMultGold";
}


function pctTierClass(pct: number) {
  const v = Number(pct);
  if (!Number.isFinite(v)) return "jpMultGreen";
  // ✅ High chance = green, medium = blue, low = purple, ultra-low = gold
  if (v >= 25) return "jpMultGreen";
  if (v >= 10) return "jpMultBlue";
  if (v >= 3) return "jpMultPurple";
  return "jpMultGold";
}


// ✅ (Chatbar-style) level badge helpers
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


function timestampToMs(msStr: string) {
  const n = Number(msStr || "0");
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function lamportsToSol(lamports: string, decimals = 4) {
  const y = BigInt(lamports || "0");
  const sign = y < 0n ? "-" : "";
  const abs = y < 0n ? -y : y;
  const whole = abs / LAMPORTS_PER_SOL_BIGINT;
  const frac = abs % LAMPORTS_PER_SOL_BIGINT;
  if (decimals <= 0) return `${sign}${whole.toString()}`;
  const d = Math.min(9, Math.max(0, decimals));
  const fracStr = frac.toString().padStart(9, "0").slice(0, d);
  return `${sign}${whole.toString()}.${fracStr}`;
}

function formatUsableSolBalance(lamports: string): string {
  try {
    // Keep a small SOL reserve for network fees. Override with VITE_SOLANA_FEE_RESERVE_SOL.
    const reserveSol = Number(import.meta.env.VITE_SOLANA_FEE_RESERVE_SOL || "0.002");
    const reserveLamports = BigInt(Math.max(0, Math.floor(reserveSol * 1_000_000_000)));
    const y = biLamports(lamports || "0");
    const usable = y > reserveLamports ? y - reserveLamports : 0n;
    return lamportsToSol(usable.toString(), 4);
  } catch {
    return "0.0000";
  }
}

function lamportsToSolPretty(lamports: string, decimals = 4) {
  try {
    const y = biLamports(lamports || "0");
    const abs = y < 0n ? -y : y;
    if (abs === 0n) return lamportsToSol("0", decimals);
    const d = Math.min(9, Math.max(1, decimals));
    const threshold = 10n ** BigInt(9 - d);
    if (abs < threshold) return `<0.${"0".repeat(d - 1)}1`;
    return lamportsToSol(y.toString(), d);
  } catch {
    return lamportsToSol("0", decimals);
  }
}

function normalizePfpUrl(url: string) {
  return url === DRIPZ_SRC ? DRIPZ_SRC : safeProfileImage(url);
}

function pctFromLamports(part: string, total: string) {
  const p = BigInt(part || "0");
  const t = BigInt(total || "0");
  if (t <= 0n) return 0;
  return Number(p) / Number(t) * 100;
}

function safeGetLocalStorage(key: string) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function safeSetLocalStorage(key: string, val: string) {
  try {
    localStorage.setItem(key, val);
  } catch {}
}

function winDismissKey(accountId: string) {
  return `jp_win_dismiss_${accountId}`;
}

function isWaitingAccountId(accountId: string) {
  return !!accountId && accountId.startsWith("waiting_");
}

// ✅ FORCE all waiting tiles to show the same label
const WAITING_LABEL = "Waiting...";

function makeWaitingEntry(i: number): WheelEntryUI {
  return {
    key: `waiting_${i}`,
    accountId: `waiting_${i}`,
    amountLamports: "0", // ✅ waiting tiles have no amount
    username: WAITING_LABEL, // ✅ ALWAYS "Waiting"
    pfpUrl: DRIPZ_SRC, // ✅ use dripz.png
  };
}

function clampWheelBase(list: WheelEntryUI[]): WheelEntryUI[] {
  const base = list.length<=MAX_WHEEL_BASE?[...list]:Array.from({length:MAX_WHEEL_BASE},(_,i)=>list[Math.floor(i*list.length/MAX_WHEEL_BASE)]);
  if (base.length < 2) {
    while (base.length < 2) base.push(makeWaitingEntry(base.length));
  }
  return base;
}

async function safeJson(res: Response) {
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("application/json")) {
    const txt = await res.text().catch(() => "");
    throw new Error(
      `RPC did not return JSON (status ${res.status}). Got: ${txt.slice(0, 180)}`
    );
  }
  return res.json();
}

function base64ToBytes(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}


/* ------------------------------------------
 * Waiting / idle tiles RNG (deterministic-ish)
 * ------------------------------------------ */
function hashToU32(s: string) {
  let h = 2166136261 >>> 0; // FNV-1a
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// kept for compatibility; labels are no longer used for waiting tiles
const IDLE_WAIT_LABELS = [
  "Waiting…",
  "Open Seat",
  "Join Now",
  "Degen Seat",
  "👀",
  "???",
  "Tap Place Bet",
];

// (kept for compatibility; we no longer show amounts on waiting tiles)
const IDLE_WAIT_AMTS_SOL = [0.05, 0.1, 0.2, 0.35, 0.5, 1, 2, 5];

function makeIdleWaitingTile(seedRng: () => number, i: number): WheelEntryUI {
  // ✅ FIX: stable key (no RNG in key) to prevent flashing/remounting
  return {
    key: `idle_wait_${i}`,
    accountId: `waiting_${i}`,
    amountLamports: "0",
    username: WAITING_LABEL, // ✅ ALWAYS "Waiting"
    pfpUrl: DRIPZ_SRC, // ✅ dripz.png
  };
}

/**
 * ✅ Mixed slow-spin list:
 * - Always contains ALL real tickets (up to MAX_WHEEL_BASE)
 * - Sprinkles waiting tiles THROUGHOUT the list
 *
 * ✅ FIX (NO FLASHING):
 * - Do NOT change the list every animation iteration.
 * - Do NOT generate random keys for waiting tiles.
 * - The list only changes when tickets change (entries_count) or on manual refresh.
 */
// Cosmetic ordering only: retain every supplied item and alternate wallets where possible.
function spreadVisualTickets(items: WheelEntryUI[], seed: string, previousAccount = ""): WheelEntryUI[] {
  const groups = new Map<string, WheelEntryUI[]>();
  for (const item of items) {
    const wallet = isWaitingAccountId(item.accountId) ? "__waiting" : item.accountId;
    const group = groups.get(wallet) ?? [];
    group.push(item); groups.set(wallet, group);
  }
  const rng = mulberry32(hashToU32(seed));
  const order = new Map(Array.from(groups.keys(), key => [key, rng()]));
  const result: WheelEntryUI[] = [];
  let last = previousAccount.startsWith("waiting_") ? "__waiting" : previousAccount;
  while (groups.size) {
    const available = [...groups.keys()].filter(key => key !== last);
    const choices = available.length ? available : [...groups.keys()];
    choices.sort((a,b) => groups.get(b)!.length - groups.get(a)!.length || order.get(a)! - order.get(b)!);
    const key = choices[0], group = groups.get(key)!;
    result.push(group.shift()!); last = key;
    if (!group.length) groups.delete(key);
  }
  return result;
}

// Decorative spin slots only: rotate across distinct confirmed wallets. The
// authenticated winning ticket is pinned separately by startWinnerSpin.
function balancedSpinSlots(entries: WheelEntryUI[], count: number, seed: string, previousAccount = "", nextAccount = ""): WheelEntryUI[] {
  const groups = new Map<string, WheelEntryUI[]>();
  for (const entry of entries) {
    if (isWaitingAccountId(entry.accountId) || entry.isOptimistic) continue;
    const group = groups.get(entry.accountId) ?? [];
    group.push(entry); groups.set(entry.accountId, group);
  }
  const wallets = [...groups.keys()];
  if (!wallets.length || count <= 0) return [];
  const rng = mulberry32(hashToU32(seed));
  const cursors = new Map(wallets.map(w => [w, Math.floor(rng() * groups.get(w)!.length)]));
  const usage = new Map(wallets.map(w => [w, 0]));
  const out: WheelEntryUI[] = [];
  // With two wallets, parity may make both fixed boundaries impossible to
  // satisfy. Prefer the landing boundary by allowing one repeat at the start.
  let last = previousAccount;
  if (wallets.length === 2 && wallets.includes(nextAccount)) {
    const other = wallets.find(w => w !== nextAccount)!;
    const first = count % 2 ? other : nextAccount;
    last = wallets.find(w => w !== first)!;
  }
  for (let i = 0; i < count; i++) {
    let choices = wallets.filter(w => w !== last && (i !== count - 1 || w !== nextAccount));
    if (!choices.length) choices = wallets.filter(w => w !== last);
    if (!choices.length) choices = wallets.slice();
    const min = Math.min(...choices.map(w => usage.get(w)!));
    choices = choices.filter(w => usage.get(w) === min);
    const wallet = choices[Math.floor(rng() * choices.length)];
    const group = groups.get(wallet)!;
    const cursor = cursors.get(wallet)!;
    out.push(group[cursor % group.length]);
    cursors.set(wallet, cursor + 1); usage.set(wallet, usage.get(wallet)! + 1);
    last = wallet;
  }
  return out;
}

// Visual summaries only. Never feed these copies back into the ticket ledger.
function withVisualWalletTotals(entries: WheelEntryUI[], roundId: string, pot: string, expected: number): WheelEntryUI[] {
  if (!entries.length || entries.some(e => e.aggregate || e.visualTotal || e.isOptimistic || isWaitingAccountId(e.accountId))) return entries;
  if (entries.length !== expected || new Set(entries.map(e => e.key)).size !== entries.length) return entries;
  if (entries.some(e => !e.key.startsWith(`${roundId}_ticket_`) || !/^\d+$/.test(e.amountLamports) || biLamports(e.amountLamports) <= 0n)) return entries;
  if (entries.reduce((sum,e) => sum + biLamports(e.amountLamports), 0n) !== biLamports(pot)) return entries;
  const groups = new Map<string, {first: WheelEntryUI; amount: bigint; count: number}>();
  for (const e of entries) {
    const group = groups.get(e.accountId);
    if (group) { group.amount += biLamports(e.amountLamports); group.count++; }
    else groups.set(e.accountId, {first:e, amount:biLamports(e.amountLamports), count:1});
  }
  const summaries = [...groups.values()].filter(g => g.count > 1).map(g => ({
    ...g.first, key:`${roundId}_visual_total_${g.first.accountId}`, ticketNo:undefined,
    amountLamports:g.amount.toString(), chancePct:pctFromLamports(g.amount.toString(),pot), visualTotal:true,
  }));
  return [...entries,...summaries];
}

// Waiting reel only. Each pass contains every recovered ticket and wallet
// summary. Waiting placeholders remain interspersed. None are ledger entries.
function idleStripSize(count: number): number {
  if (!count) return MAX_WHEEL_BASE;
  const passSize = count + Math.max(1, Math.ceil(count / 2));
  return passSize * Math.max(1, Math.min(6, Math.floor(512 / passSize), Math.ceil(MAX_WHEEL_BASE / passSize)));
}
function buildMixedSpinList(realEntries: WheelEntryUI[], roundId: string, previous: WheelEntryUI[] = [], visibleIndex = 0, _visibleCount = 4, arrivals: WheelEntryUI[] = []) {
  const real = realEntries.filter(x => !isWaitingAccountId(x.accountId));
  const size = idleStripSize(real.length);
  if (!real.length) return Array.from({length:size}, (_,i) => ({...makeWaitingEntry(i),key:`${roundId}_waiting_${i}`}));
  const rng = mulberry32(hashToU32(`${roundId}:mixed-idle:${real.map(e=>e.key).join('|')}`));
  const next: WheelEntryUI[] = [];
  const waitCount = Math.max(1, Math.ceil(real.length / 2));
  const passes = size / (real.length + waitCount);
  for (let pass=0; pass<passes; pass++) {
    const order = real.slice();
    for (let i=order.length-1;i>0;i--) {
      const j=Math.floor(rng()*(i+1));
      [order[i],order[j]]=[order[j],order[i]];
    }
    // Put one summary early in the first pass when available. All other
    // summaries and tickets remain in the shuffled passes as well.
    if (pass===0) {
      const total=order.findIndex(e=>e.visualTotal || e.aggregate);
      if(total>0) [order[0],order[total]]=[order[total],order[0]];
    }
    let emitted=0;
    for (let i=0;i<order.length;i++) {
      const item=order[i];
      next.push({...item,key:`${item.key}__idle_${next.length}`});
      if(Math.floor((i+1)*waitCount/order.length)>emitted) {
        const slot=next.length;
        next.push({...makeWaitingEntry(slot),key:`${roundId}_waiting_${slot}`});
        emitted++;
      }
    }
  }
  const mod=(n:number,m:number)=>((n%m)+m)%m;
  const oldVisible=previous.length?previous[mod(visibleIndex,previous.length)]:undefined;
  const preferred=arrivals[0]?.key??oldVisible?.key.split('__idle_')[0];
  const target=next.findIndex(item=>item.key.split('__idle_')[0]===preferred);
  if(target>=0){const offset=mod(target-visibleIndex,size);return next.map((_,i)=>next[(i+offset)%size]);}
  return next;
}

/* ------------------------------------------
 * ✅ Degen storage helpers (24h rolling)
 * ------------------------------------------ */
function clampPct(n: number) {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}



// Presentation only: derive the winner's complete stake from a settled round.
// Never sum visual reel copies or combine wallet totals with individual tickets.
function settledWinnerStake(roundPaid: Round, cached?: Entry[]): bigint | null {
  const winner = roundPaid.winner;
  const pot = biLamports(roundPaid.total_pot_lamports);
  if (!resolved(roundPaid) || !winner || pot <= 0n) return null;
  const totals = roundPaid.wallet_totals ?? [];
  const candidates = [totals, ...(cached && cached.length === Number(roundPaid.entries_count) && !cached.some(e => e.aggregate) ? [cached] : [])];
  for (const rows of candidates) {
    if (!rows.length || rows.some(e => String(e.round_id) !== String(roundPaid.id) || !e.player || !/^\d+$/.test(String(e.amount_lamports)) || biLamports(e.amount_lamports) <= 0n)) continue;
    if (new Set(rows.map(e => e.aggregate ? `wallet:${e.player}` : `ticket:${e.index}`)).size !== rows.length) continue;
    if (rows.some(e => e.aggregate) && !rows.every(e => e.aggregate)) continue;
    if (rows.reduce((sum, e) => sum + biLamports(e.amount_lamports), 0n) !== pot) continue;
    const stake = rows.filter(e => e.player === winner).reduce((sum, e) => sum + biLamports(e.amount_lamports), 0n);
    if (stake > 0n) return stake;
  }
  return null;
}

function computeWinnerChancePct(roundPaid: Round, entries: Entry[]) {
  const potLamports = String(roundPaid?.total_pot_lamports || "0");
  const winner = String(roundPaid?.winner || "");
  if (!winner) return { chancePct: 0, winnerTotalLamports: "0", potLamports };

  let winnerTotal = 0n;
  for (const e of entries || []) {
    if (e?.player === winner) {
      try {
        winnerTotal += BigInt(e.amount_lamports || "0");
      } catch {}
    }
  }

  const pct = pctFromLamports(winnerTotal.toString(), potLamports);
  return {
    chancePct: clampPct(pct),
    winnerTotalLamports: winnerTotal.toString(),
    potLamports,
  };
}

// ✅ UPDATED: supports smooth slow-spin (CSS marquee) WITHOUT per-tile React state updates (no flashing)
const DRIP_SHAPES = [
  "M0 0H120V16Q114 7 108 16C102 24 110 33 103 34S100 12 92 13Q83 10 79 19T70 18Q63 5 54 14C46 22 52 38 44 38S41 13 30 14Q20 9 17 23T9 23L0 16Z",
  "M0 0H120V12Q108 8 96 19T72 23Q61 23 53 15T29 13Q14 22 0 18Z",
  "M0 0H120V20Q111 7 106 18T97 22Q90 7 81 14C72 20 78 39 69 39S68 13 57 13Q47 8 42 20T32 23Q25 8 17 16T8 30L0 17Z",
  "M0 0H120V16Q112 9 106 19T94 21Q86 10 78 20T64 29Q57 29 56 19T39 15Q32 23 24 19T12 14L0 23Z",
  "M0 0H120V24Q112 10 104 20T90 28Q83 28 81 18T64 16Q54 33 43 22T25 15Q13 33 6 21L0 17Z M13 6a6 4 0 1 0 12 0a6 4 0 1 0 -12 0 M70 6a7 4 0 1 0 14 0a7 4 0 1 0 -14 0"
] as const;
function dripShapeIndex(key:string) {let h=2166136261;for(let i=0;i<key.length;i++)h=Math.imul(h^key.charCodeAt(i),16777619);return (h>>>0)%5;}
const NEON_FX_MS = 2500;
const WHEEL_PULLBACK_TILES = 3;
const WHEEL_PULLBACK_MS = 4000;
const WHEEL_WAIT_POP_MS = 180;

function JackpotWheel(props: {
  titleLeft: string;
  titleRight: string;
  verifyControl: React.ReactNode;
  list: WheelEntryUI[];
  reel: WheelEntryUI[];
  translateX: number;
  transition: string;
  highlightAccountId: string;
  staticWinnerGlowEnabled: boolean;
  onTransitionEnd: () => void;
  wrapRef: React.RefObject<HTMLDivElement>;

  // ✅ smooth slow-spin props
  slowSpin: boolean;
  slowMs: number; // previously "ms per tile", we now use it to scale full-loop duration
  onSlowLoop: () => void; // kept for compatibility; no longer used
    winnerStopIndex: number;

  winnerFxActive: boolean;
  winnerFxAccountId: string;
  winnerFxMult: number | null;
  formatMult: (x: number) => string;
  settlingBlurActive: boolean;
  launchStage: "idle" | "pullback" | "pop";

}) {
  const {
    titleLeft,
    titleRight,
    verifyControl,
    list,
    reel,
    translateX,
    transition,
    highlightAccountId,
    staticWinnerGlowEnabled,
    onTransitionEnd,
    wrapRef,
    slowSpin,
    slowMs,
        winnerStopIndex,
    winnerFxActive,
    winnerFxAccountId,
    winnerFxMult,
    formatMult,
    settlingBlurActive,
    launchStage,

  } = props;

  const liquidId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  // The original reel remains the authoritative animation and measurement track.
  // Owner-controlled deployment setting; default to 3D, fail safely to 2D on invalid values.
  const [wheel3D, setWheel3D] = useState(() =>
    String(import.meta.env.VITE_JP_SPINNER_MODE ?? "3d").trim().toLowerCase() === "3d"
  );
  const wheel3DLayer = useRef<HTMLDivElement>(null);

  // In SPIN mode, show the long reel. Otherwise show base list.
  const base = reel.length > 0 ? reel : list;

  // ✅ Slow mode: render a bounded duplicated strip and move across full length.
  // No onAnimationIteration, no state rotation → no flashing.
  const slowMode = slowSpin && reel.length === 0;
  useReelAudio(wrapRef, !slowMode && reel.length > 0 && !winnerFxActive && launchStage !== "pop" ? (launchStage === "pullback" ? "pullback" : transition !== "none" ? "spin" : "off") : "off", base);

  const baseLen = Math.max(1, base.length);
  const [renderedStep,setRenderedStep]=useState(WHEEL_STEP);
  useLayoutEffect(()=>{
    const wrap=wrapRef.current;if(!wrap)return;
    const measure=()=>{const el=wrap.querySelector(".jpWheelReel");const first=el?.children[0] as HTMLElement|undefined,second=el?.children[1] as HTMLElement|undefined;
      if(first&&second){const step=second.offsetLeft-first.offsetLeft;if(step>0)setRenderedStep(old=>old===step?old:step);}};
    measure();const observer=typeof ResizeObserver!=="undefined"?new ResizeObserver(measure):null;
    observer?.observe(wrap);const first=wrap.querySelector(".jpWheelItem");if(first)observer?.observe(first);
    window.addEventListener("resize",measure);return()=>{observer?.disconnect();window.removeEventListener("resize",measure);};
  },[wrapRef,slowMode,baseLen]);
  const distPx = baseLen * renderedStep; // exact rendered width, including mobile gap
  const durationMs = Math.max(1600, slowMs * baseLen);

  const showing = useMemo(() => slowMode ? [...base, ...base] : base, [slowMode, base]);

  const reelStyle: any = useMemo(() => {
    if (slowMode) {
      return {
        transform: `translate3d(0px,0,0)`,
        transition: "none",
        animation: `jpSlowMarquee ${durationMs}ms linear infinite`,
        ["--jpMarqueeDist" as any]: `-${distPx}px`,
      };
    }
    return {
      transform: `translate3d(${translateX}px,0,0)`,
      transition,
    };
  }, [slowMode, durationMs, distPx, translateX, transition]);

  // Countdown/multiplier ticks must not rebuild the tile tree.
  const tileNodes = useMemo(() => showing.map((it, idx) => {
            const waiting = isWaitingAccountId(it.accountId);

            // ✅ IMPORTANT (mobile Safari stability):
            // When the reel contains many duplicates, highlighting EVERY occurrence of the winner
            // (box-shadows + filters) can cause the entire strip to "blank out" on iOS.
            // So we only highlight the TRUE landing tile during SPIN/RESULT (winnerStopIndex).
            const isSpin = reel.length > 0;
            const isCenterWinner =
              isSpin && winnerStopIndex >= 0 && idx === winnerStopIndex;

            // Do not reveal the real winner with the gold ring while the reel is still
            // landing on a random edge spot. The ring turns on only after the final
            // center snap + multiplier reveal starts. No random/decoy gold glows are shown.
            const revealCenterWinner = isCenterWinner && winnerFxActive;

            const isWinner =
              revealCenterWinner ||
              (staticWinnerGlowEnabled && !isSpin && !!it.isSyntheticWinner) ||
              (staticWinnerGlowEnabled &&
                !isSpin &&
                highlightAccountId &&
                it.accountId === highlightAccountId &&
                !it.accountId.startsWith("waiting_"));


            const isOptimistic = !!it.isOptimistic;

            const effectivePfp =
              waiting ? DRIPZ_SRC : normalizePfpUrl(it.pfpUrl || "");

            const displayName = waiting
              ? WAITING_LABEL
              : it.username || shortenAccount(it.accountId);

            const glow =
              waiting ? "jpGlowGray" : ticketGlowClass(it.amountLamports);

            return (
              <div
                key={slowMode ? `idle_slot_${idx}` : it.key}
                className={`jpWheelItem ${glow} ${
                  isWinner ? "jpWheelWinnerExpand" : ""
                } ${isOptimistic ? "jpWheelItemOptimistic" : ""}`}
              >
                <svg className="jpSignatureDrip" viewBox="0 0 120 40" preserveAspectRatio="none" aria-hidden="true">
                  <path d={DRIP_SHAPES[dripShapeIndex(it.key)]} fill="currentColor" fillRule="evenodd" stroke="#060510" strokeOpacity=".8" strokeWidth="3" transform="translate(0 1.6)" />
                  <path d={DRIP_SHAPES[dripShapeIndex(it.key)]} fill="currentColor" fillRule="evenodd" />
                  <path d={DRIP_SHAPES[dripShapeIndex(it.key)]} fill={`url(#${liquidId}-shade)`} fillRule="evenodd" stroke={`url(#${liquidId}-rim)`} strokeWidth="1.5" strokeLinejoin="round" />
                  <path d={DRIP_SHAPES[dripShapeIndex(it.key)]} fill="none" fillRule="evenodd" stroke="#fff" strokeOpacity=".42" strokeWidth=".65" transform="translate(0 -.65)" />
                  <path d="M4 5C15 1 24 5 36 3S60 1 74 4 101 1 116 5" stroke="#fff" strokeOpacity=".87" strokeWidth="2.2" fill="none" strokeLinecap="round" />
                  <path d="M8 8Q21 4 32 7M82 7Q98 4 110 8" stroke="#fff" strokeOpacity=".35" strokeWidth="1.5" fill="none" strokeLinecap="round" />
                  {dripShapeIndex(it.key)===3 && <g fill="#fff" opacity=".42"><circle cx="23" cy="8" r="3"/><circle cx="85" cy="7" r="2.5"/></g>}
                </svg>
                <img className="jpSignatureWatermark" src={DRIPZ_SRC} alt="" draggable={false} aria-hidden="true" />

                <div className="jpWheelPfpWrap">
                  <div className="jpWheelPfpInner">
                    {effectivePfp ? (
                      <img
                        key={effectivePfp}
                        src={effectivePfp}
                        referrerPolicy="no-referrer"
                        alt=""
                        className="jpWheelPfp"
                        draggable={false}
                        loading="eager"
                        decoding="async"
                        onError={(e) => {
                          if (e.currentTarget.getAttribute("src") !== DRIPZ_SRC) e.currentTarget.src = DRIPZ_SRC;
                        }}
                      />
                    ) : (
                      <div className="jpWheelPfpFallback">
                        {!waiting ? displayName.slice(0, 1).toUpperCase() : ""}
                      </div>
                    )}
                  </div>
                </div>

                <div className="jpWheelMeta">
                  <div className="jpWheelTopRow">
                    <div className="jpWheelName">{displayName}</div>

                  </div>

                  {!waiting ? (
                    <div className="jpSignatureWager">
                      {(it.visualTotal || it.aggregate) && <span className="jpWheelTotalLabel"></span>}
                      <div className="jpWheelAmt"><span className="jpSolInline">
                        <img
                          src={SOLANA_SRC}
                          className="jpSolInlineIcon"
                          alt="SOL"
                          draggable={false}
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = "none";
                          }}
                        />
                        <span>{lamportsToSol(it.amountLamports, 4)}</span>
                      </span></div>

                    </div>
                  ) : (
                    <div className="jpSignatureWager jpSignatureWaiting" aria-hidden="true" />
                  )}
                </div>
              </div>
            );
          }), [showing, slowMode, reel.length, winnerStopIndex, winnerFxActive, staticWinnerGlowEnabled, highlightAccountId, liquidId]);

  // Keep the authoritative CSS track for audio, carry offsets and settlement.
  // The cylinder is a persistent pool of presentation-only cards.
  useLayoutEffect(() => {
    const wrap = wrapRef.current, layer = wheel3DLayer.current;
    if (!wheel3D || !wrap || !layer) return;
    const track = wrap.querySelector<HTMLElement>(".jpWheelReel");
    if (!track) return;
    type Slot = { card: HTMLDivElement; index: number; markup: string; classes: string; active: boolean };
    const pool: Slot[] = [];
    let frame = 0, stopped = false, dirty = true, measureDirty = true;
    let geom: { w: number; h: number; step: number; width: number; height: number; center: number; firstCenter: number; radius: number; camera: number; left: number } | null = null;
    let previousLeft = NaN;
    const arc = 1.20;
    const invalidateGeometry = () => { measureDirty = true; dirty = true; };
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(invalidateGeometry) : null;
    resize?.observe(wrap);
    resize?.observe(track);
    // Ignore the track's animated style. React changes to ticket contents are
    // synchronized in place, without tearing down the cylinder or its frame loop.
    const mutations = new MutationObserver(records => {
      for (const record of records) {
        if (record.target === track && record.type === "attributes") continue;
        dirty = true;
        if (record.target === track && record.type === "childList") measureDirty = true;
      }
    });
    mutations.observe(track, { subtree: true, childList: true, characterData: true, attributes: true });
    window.addEventListener("resize", invalidateGeometry);
    window.addEventListener("scroll", invalidateGeometry, true);
    const makeSlot = (): Slot => {
      const card = document.createElement("div");
      card.style.visibility = "hidden";
      card.addEventListener("error", event => {
        const img = event.target;
        if (img instanceof HTMLImageElement && img.classList.contains("jpWheelPfp") && img.getAttribute("src") !== DRIPZ_SRC) img.src = DRIPZ_SRC;
      }, true);
      layer.appendChild(card);
      return { card, index: -1, markup: "", classes: "", active: false };
    };
    const paint = () => {
      if (stopped) return;
      try {
        const first = track.children[0] as HTMLElement | undefined;
        if (!first) { dirty = true; measureDirty = true; delete wrap.dataset.cylinderReady; for (const slot of pool) { slot.card.style.visibility = "hidden"; slot.active = false; } frame = requestAnimationFrame(paint); return; }
        // Read layout before any DOM writes; dimensions only change on resize
        // or a structural update. Only the animated track position is sampled per frame.
        if (measureDirty || !geom) {
          const second = track.children[1] as HTMLElement | undefined;
          const w = wrap.clientWidth, h = wrap.clientHeight;
          const step = second ? second.offsetLeft - first.offsetLeft : WHEEL_STEP;
          if (!w || step <= 0) { frame = requestAnimationFrame(paint); return; }
          const width = first.offsetWidth, height = first.offsetHeight;
          const rect = wrap.getBoundingClientRect();
          const marker = wrap.querySelector(".jpWheelMarkerArrow")?.getBoundingClientRect();
          const left = rect.left + wrap.clientLeft;
          geom = { w, h, step, width, height, center: marker ? marker.left + marker.width / 2 - left : w / 2,
            firstCenter: first.offsetLeft + width / 2, radius: Math.max(step * 1.9, w * .64), camera: Math.max(480, w * 1.35), left };
          measureDirty = false; dirty = true;
        }
        const g = geom;
        const trackLeft = track.getBoundingClientRect().left;
        if (!dirty && trackLeft === previousLeft) { frame = requestAnimationFrame(paint); return; }
        previousLeft = trackLeft;
        const origin = trackLeft - g.left + g.firstCenter;
        const middle = (g.center - origin) / g.step;
        const reach = g.radius * arc / g.step;
        const start = Math.max(0, Math.ceil(middle - reach));
        const end = Math.min(track.children.length - 1, Math.floor(middle + reach));
        // Fixed modulo slots avoid moving existing cards in the DOM. Grow only
        // when the viewport needs more cards; never allocate per passing ticket.
        const capacity = Math.ceil(2 * reach) + 3;
        while (pool.length < capacity) pool.push(makeSlot());
        const used = new Set<number>();
        for (let index = start; index <= end; index++) {
          const source = track.children[index] as HTMLElement;
          const theta = (origin + index * g.step - g.center) / g.radius;
          const n = index % pool.length, slot = pool[n], card = slot.card;
          used.add(n);
          if (dirty || slot.index !== index) {
            const classes = source.className + " jpCylinderCard";
            const markup = source.innerHTML;
            if (slot.classes !== classes) { card.className = classes; slot.classes = classes; }
            if (slot.markup !== markup) { card.innerHTML = markup; slot.markup = markup; }
            slot.index = index;
          }
          if (!slot.active || dirty) {
            card.style.left = `${g.center - g.width / 2}px`;
            card.style.top = `${(g.h - g.height) / 2}px`;
            card.style.visibility = "visible";
            slot.active = true;
          }
          const winner = source.classList.contains("jpWheelWinnerExpand");
          card.style.setProperty("--jp-cylinder-transform", `perspective(${g.camera}px) translate3d(${g.radius * Math.sin(theta)}px,0,${g.radius * (Math.cos(theta) - 1)}px) rotateY(${theta}rad) scale(${winner ? 1.16 : 1})`);
          card.style.zIndex = String(1000 - Math.round(Math.abs(theta) * 100));
          card.style.opacity = String(Math.max(0, Math.min(1, (arc - Math.abs(theta)) / .16)));
        }
        for (let i = 0; i < pool.length; i++) if (!used.has(i) && pool[i].active) {
          pool[i].card.style.visibility = "hidden"; pool[i].active = false;
        }
        if (used.size) { if (wrap.dataset.cylinderReady !== "true") wrap.dataset.cylinderReady = "true"; }
        else delete wrap.dataset.cylinderReady;
        dirty = false;
        frame = requestAnimationFrame(paint);
      } catch {
        delete wrap.dataset.cylinderReady;
        layer.replaceChildren();
        setWheel3D(false);
      }
    };
    paint();
    return () => {
      stopped = true; cancelAnimationFrame(frame); resize?.disconnect(); mutations.disconnect();
      window.removeEventListener("resize", invalidateGeometry);
      window.removeEventListener("scroll", invalidateGeometry, true);
      delete wrap.dataset.cylinderReady; layer.replaceChildren();
    };
  }, [wheel3D, wrapRef]);

  return (
    <div data-dripz-weather-surface="jackpot-spinner" className="jpWheelOuter">
      <svg width="0" height="0" style={{position:"absolute"}} aria-hidden="true"><defs>
        <linearGradient id={`${liquidId}-shade`} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#fff" stopOpacity=".76"/><stop offset=".09" stopColor="#fff" stopOpacity=".22"/><stop offset=".24" stopColor="#000" stopOpacity=".36"/><stop offset=".44" stopColor="#fff" stopOpacity=".08"/><stop offset=".78" stopColor="#000" stopOpacity=".48"/><stop offset=".94" stopColor="#fff" stopOpacity=".2"/><stop offset="1" stopColor="#fff" stopOpacity=".65"/></linearGradient>
        <linearGradient id={`${liquidId}-rim`} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#fff"/><stop offset=".35" stopColor="#fff" stopOpacity=".25"/><stop offset=".8" stopColor="#fff" stopOpacity=".65"/><stop offset="1" stopColor="#fff"/></linearGradient>
      </defs></svg>
      <div className="jpWheelHeader">
        <div className="jpWheelTitleLeft">{titleLeft}</div>
        <div className="jpWheelHeaderActions"><div className="jpWheelTitleRight">{titleRight}</div>{verifyControl}</div>
      </div>

      <div
        className={`jpWheelWrap ${settlingBlurActive ? "jpWheelWrapSettling" : ""} ${slowMode || (reel.length > 0 && !winnerFxActive) ? "jpWheelMoving" : ""}`}
        ref={wrapRef}
      >
        <div className="jpWheelMarkerArrow" aria-hidden="true" />
        {settlingBlurActive ? (
          <div className="jpWheelSettlingFx" aria-hidden="true">
            <div className="jpWheelSettlingGlow" />
            <div className="jpWheelSettlingLabel">Waiting...</div>
          </div>
        ) : null}

        <div
          className="jpWheelReel"
          style={reelStyle}
          onTransitionEnd={(e) => {
            if (e.currentTarget !== e.target) return;
            if (e.propertyName && e.propertyName !== "transform") return;
            onTransitionEnd();
          }}
        >
          {tileNodes}
        </div>
        {wheel3D && <div ref={wheel3DLayer} className="jpCylinderLayer" aria-hidden="true" />}

        {launchStage !== "idle" && (
          <div className="jpWheelLaunchOverlay" aria-hidden="true">
            <div className={`jpWheelSettlingLabel ${launchStage === "pop" ? "jpWheelWaitPop" : ""}`}>Waiting...</div>
          </div>
        )}
        {reel.length > 0 && winnerStopIndex >= 0 && winnerFxActive && winnerFxAccountId && winnerFxMult !== null ? (
          <div className="jpNeonImpact" aria-label="Winner multiplier">
            <div className="jpMultiplierType"><span>{formatMult(winnerFxMult)}x</span></div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// UI feedback is scoped to Jackpot; do not also install a global click listener.
function playJackpotClick() {
  const started = performance.now();
  void unlockAudio().then(() => {
    if (performance.now() - started < 150) playSound("uiClick");
  });
}

// Keep the result verification separate from the visual reel. It only runs
// when explicitly requested after the round is revealed.
function RoundProofCheck({connection, round}: {connection: ReturnType<typeof useConnection>["connection"]; round: Round}) {
  const [result,setResult]=useState<ProofResult|null>(null);
  const [busy,setBusy]=useState(false);
  async function check(){
    setBusy(true);setResult(null);
    playJackpotClick();
    try {
      const next = await verifyJackpotResult(connection,round);
      setResult(next);
      playSound(next.status === "match" ? "uiSuccess" : "uiError");
      if (next.status === "match") notify.success(next.message);
      else notify.error(next.message);
    } catch (e) {
      playSound("uiError");
      const message = e instanceof Error ? e.message : String(e);
      setResult({status:"unavailable", message});
      notify.error(message);
    } finally {setBusy(false);}
  }
  return <div style={{marginTop:12}}>
    <button type="button" className="jpVerifyTrigger" disabled={busy} onClick={()=>void check()}>{busy?"Checking finalized result…":result?"Check again":"Recompute result"}</button>
    {result&&<div aria-live="polite" style={{marginTop:8}}>
      <div className="jpProofHeading">{result.status==="match"?"Result matches finalized state":result.status==="mismatch"?"Result mismatch":"Verification unavailable"}</div>
      <div style={{fontSize:12,overflowWrap:"anywhere"}}>{result.message}</div>
      {([["ORAO account",result.oraoAddress],["ORAO randomness",result.oraoHex],["Quicknet signature",result.signature],["Recomputed combined randomness",result.combinedHex],["Recomputed ticket",result.ticket],["Recomputed winner",result.winner]] as const).filter(([,value])=>value!==undefined).map(([label,value])=><div key={label} className="jpProofRow"><span>{label}</span><code>{value}</code></div>)}
    </div>}
  </div>;
}

// Display-only countdown reel. The original timeLabel remains authoritative
// for phase transitions, sound effects, and the held-result presentation.
function JackpotTimerDigit({ digit }: { digit: string }) {
  const [reel, setReel] = useState(() => ({ current: digit, previous: digit, revision: 0 }));
  if (reel.current !== digit) {
    setReel({ current: digit, previous: reel.current, revision: reel.revision + 1 });
  }
  return (
    <span className="jpTimerDigit" aria-hidden="true">
      {reel.revision === 0 ? (
        <span className="jpTimerDigitFace">{reel.current}</span>
      ) : (
        <span key={reel.revision} className="jpTimerDigitReel">
          <span className="jpTimerDigitFace">{reel.previous}</span>
          <span className="jpTimerDigitFace">{reel.current}</span>
        </span>
      )}
    </span>
  );
}

function JackpotRollingTime({ label }: { label: string }) {
  const match = /^(?:(\d+)m )?(\d+)s$/.exec(label);
  if (!match) return <span>{label}</span>;
  const minutes = match[1];
  const seconds = match[2];
  return (
    <span className="jpRollingTimer" role="timer" aria-live="off" aria-label={label}>
      {minutes !== undefined && (
        <span className="jpTimerMinuteGroup" aria-hidden="true">
          {Array.from(minutes).map((digit, index) =>
            <JackpotTimerDigit key={`minute-${minutes.length - index}`} digit={digit} />)}
          <span className="jpTimerSuffix">m</span>
        </span>
      )}
      <span className="jpTimerSecondGroup" aria-hidden="true">
        {Array.from(seconds).map((digit, index) =>
          <JackpotTimerDigit key={`second-${seconds.length - index}`} digit={digit} />)}
        <span className="jpTimerSuffix">s</span>
      </span>
    </span>
  );
}

export function Home() {
  useEffect(() => installAudioUnlock(), []);
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const walletAddress = publicKey?.toBase58() || "";
  const liveContext = useRef({connection,wallet:walletAddress});
  liveContext.current={connection,wallet:walletAddress};
  const mounted = useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const stillCurrent=()=>mounted.current&&liveContext.current.connection===connection;
  const checkWallet=()=> {
    if(!stillCurrent()||liveContext.current.wallet!==walletAddress)throw new WalletContextChangedError("Wallet or connection changed. Try again.");
  };
  const roundHealthRef=useRef<{connection:typeof connection;id:string;at:number;paused:boolean}|null>(null);
  const [roundHealth,setRoundHealth]=useState<typeof roundHealthRef.current>(null);
  const txLock=useRef(false);
  const [checkingPending,setCheckingPending]=useState(false);

  const gameView = useCallback(async ({
    programId,
    method,
    args = {},
  }: {
    programId: string;
    method: string;
    args?: Record<string, any>;
  }) => {
    if (method === "get_player_xp") return readNewXp(connection, String(args.player ?? args.account_id));
    return jackpotView(connection, programId, method, args);
  }, [connection]);

  const gameCall = useCallback(async ({
    programId,
    method,
    args = {},
    lamports = "0",
  }: {
    programId: string;
    method: string;
    args?: Record<string, any>;
    lamports?: string;
  }) => {
    if (!publicKey) throw new Error("Connect your Solana wallet first.");
    const started=performance.now();
    const tx = await buildJackpotTransaction(connection, programId, publicKey, method, args, lamports);
    checkWallet();
    const built=performance.now();
    if(JP_DEBUG)console.info("[DRIPZ jackpot] transaction built", {method, buildMs:Math.round(built-started)});
    const sig = await sendChecked(connection, publicKey, tx, (transaction,c,opts)=>{checkWallet();return sendTransaction(transaction,c,opts);});
    if(JP_DEBUG)console.info("[DRIPZ jackpot] transaction confirmed", {method, walletAndConfirmationMs:Math.round(performance.now()-built), signature:sig});
    invalidateJackpot(connection);
    invalidateRounds(connection);
    return sig;
  }, [connection, publicKey, sendTransaction]);

  const [priceSnapshot, setPriceSnapshot] = useState<{connection:typeof connection;price:SolPrice}|null>(null);

  const [paused, setPaused] = useState<boolean>(false);
  const [round, setRound] = useState<Round | null>(null);
  const roundRef = useRef<Round | null>(null);
  const [revealedRound, setRevealedRound] = useState<Round | null>(null);
  const [spinningRound, setSpinningRound] = useState<Round | null>(null);
  const [rolloverStatsRound, setRolloverStatsRound] = useState<Round | null>(null);
  const [proofOpen, setProofOpen] = useState(false);
  const proofDialogRef = useRef<HTMLDialogElement>(null);
  const proofButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const dialog=proofDialogRef.current;
    if(proofOpen && dialog && !dialog.open)dialog.showModal();
    else if(!proofOpen && dialog?.open)dialog.close();
  },[proofOpen]);
  const refreshLatestRef = useRef<() => Promise<void>>(async()=>{});
  const confirmedResultRef = useRef<(r:Round)=>void>(()=>{});
  const refreshQueued = useRef(false);
  const refreshEventTimer = useRef<ReturnType<typeof setTimeout>|null>(null);
  const spinFrameRef = useRef<number|null>(null);
  const spinGeneration = useRef(0);
  const activeSpinRoundRef = useRef("");
  const entryPublishBusy = useRef<string|null>(null);
  const ticketLogsDirty = useRef(false);
  const ticketRecoveryAt=useRef<{roundId:string;at:number}>({roundId:"",at:0});
  const [ticketRoundId, setTicketRoundId] = useState("");
  const [entryTicketCount, setEntryTicketCount] = useState("0");
  const [ticketTick, setTicketTick] = useState(0);
  const refreshBusy = useRef(false);
  const previousBusy = useRef(false);
  const lastPreviousCheck = useRef({id:"",at:0});
  const previousSnapshot = useRef<Round|null>(null);
  const previousWanted = useRef("0");
  const entryStartedAt = useRef<number|null>(null);
  const historyBusy = useRef(false);
  const lastHistoryAt = useRef(0);
  const visibleThrough = useRef(0n);
  const spinWatchdog = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finishSpinRef = useRef<(force?:boolean) => void>(() => {});
  const spinPhaseUntil = useRef(0);
  const idleRoundRef = useRef("");
  const idleConfirmedRef = useRef<{rid:string; count:number; totals:Map<string,string>; keys:Set<string>}>({rid:"",count:0,totals:new Map(),keys:new Set()});
  const walletNow = useRef(walletAddress);
  walletNow.current = walletAddress;
  const roundRows = useRef<Map<string, Round>>(new Map());

  const [walletBalance, setWalletBalance] = useState<{ wallet: string; rpc: string; lamports: string }>({ wallet: "", rpc: "", lamports: "0" });
  const balanceLamports = walletBalance.wallet === walletAddress && walletBalance.rpc === connection.rpcEndpoint ? walletBalance.lamports : "0";
  const refreshBalanceRef = useRef<() => Promise<void>>(async () => {});
  const [amountSol, setAmountSol] = useState<string>("0.1");
  const [txBusy, setTxBusy] = useState<"" | "enter">("");



  const [cumInfoOpen, setCumInfoOpen] = useState<"jp1" | "jp2" | null>(null);
  const cumInfoWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!cumInfoOpen) return;
    const onDown = (e: MouseEvent) => {
      const root = cumInfoWrapRef.current;
      if (!root) return;
      if (!root.contains(e.target as Node)) setCumInfoOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCumInfoOpen(null);
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [cumInfoOpen]);


  // All refund claims are handled by Transactions, never on Jackpot.

  const [winOpen, setWinOpen] = useState(false);
  const [winRoundId, setWinRoundId] = useState<string>("");
  const [winPrizeLamports, setWinPrizeLamports] = useState<string>("0");
  const [winBonusLabel, setWinBonusLabel] = useState<string>("");
  const [winBonusLamports, setWinBonusLamports] = useState<string>("0");

  const [winWinner, setWinWinner] = useState<string>("");
  const [winIdentity, setWinIdentity] = useState<{wallet:string; name:string; avatar:string; level:number | null} | null>(null);
  useEffect(() => {
    if (!winOpen || !winWinner) return;
    let cancelled = false;
    const cached = profileCacheRef.current.get(winWinner);
    setWinIdentity({wallet:winWinner, name:cached?.username || shortenAccount(winWinner), avatar:cached?.pfp_url || DRIPZ_SRC, level:xpLevelCacheRef.current.get(winWinner) ?? null});
    void Promise.allSettled([getProfile(winWinner), getLevelFromXp(winWinner)]).then(([p,x]) => {
      if (cancelled) return;
      const profile = p.status === "fulfilled" && p.value?.account_id === winWinner ? p.value : cached;
      const level = x.status === "fulfilled" ? Number(x.value) : NaN;
      setWinIdentity({wallet:winWinner, name:profile?.username || shortenAccount(winWinner), avatar:profile?.pfp_url || DRIPZ_SRC, level:Number.isFinite(level) && level >= 1 && level <= 100 ? Math.trunc(level) : xpLevelCacheRef.current.get(winWinner) ?? null});
    });
    return () => { cancelled = true; };
  }, [connection, winOpen, winWinner]);


  const [lastWinner, setLastWinner] = useState<LastWinner | null>(null);
  const [miniWinner, setMiniWinner] = useState<LastWinner | null>(null);
  const [megaWinner, setMegaWinner] = useState<LastWinner | null>(null);

  // ✅ Entries card (each ticket)
  const [entriesBoxUi, setEntriesBoxUi] = useState<WheelEntryUI[]>([]);

  // Degen of the day (lowest combined wallet win chance within the configured calendar day)
  const [degenOfDay, setDegenOfDay] = useState<DegenOfDay | null>(null);
  const [degenDbHint, setDegenDbHint] = useState<string>("");

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const solUsd=priceSnapshot?.connection===connection && nowMs<priceSnapshot.price.expiresAt ? priceSnapshot.price.usd : 0;
  const pending=walletAddress ? pendingSubmission(walletAddress) : null;
  const reviewingPending=!!pending&&!submissionInFlight(walletAddress);
  const roundFresh=roundHealth?.connection===connection&&roundHealth.id===round?.id&&freshness(roundHealth.at,Date.now());
  const [reducedMotion,setReducedMotion]=useState(()=>window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(()=>{
    const mq=window.matchMedia("(prefers-reduced-motion: reduce)");
    const update=()=>setReducedMotion(mq.matches);
    mq.addEventListener("change",update);return()=>mq.removeEventListener("change",update);
  },[]);
  const winDialogRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!winOpen||winWinner!==walletAddress)return;
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    winDialogRef.current?.querySelector<HTMLButtonElement>(".jpVictoryClose")?.focus();
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==="Escape"){e.preventDefault();closeWinModal();}
      else if(e.key==="Tab"){e.preventDefault();winDialogRef.current?.querySelector<HTMLButtonElement>(".jpVictoryClose")?.focus();}
    };
    document.addEventListener("keydown",onKey);
    return()=>{document.removeEventListener("keydown",onKey);if(previous?.isConnected)previous.focus();};
  },[winOpen,winWinner,walletAddress]);

  const [profileModalAccountId, setProfileModalAccountId] = useState<string>("");

  // caches
  const entriesCacheRef = useRef<Map<string, Entry[]>>(new Map());
  const entriesUiCacheRef = useRef<Map<string, WheelEntryUI[]>>(new Map());
  const entriesFullUiCacheRef = useRef<Map<string, WheelEntryUI[]>>(new Map());
  const profileCacheRef = useRef<Map<string, Profile | null | undefined>>(
    new ExpiringMap<string, Profile | null | undefined>(512, 5*60_000, 30_000)
  );
  const xpLevelCacheRef = useRef<Map<string, number>>(new ExpiringMap<string, number>(512, 2*60_000));
  const profileAttemptRef = useRef(new ExpiringMap<string,number>(512,30_000));
  const xpAttemptRef = useRef(new ExpiringMap<string,number>(512,30_000));
  const profileInFlightRef = useRef(new Map<string,Promise<Profile | null>>());
  const xpInFlightRef = useRef(new Map<string,Promise<number | undefined>>());
  useEffect(()=>{
    profileCacheRef.current.clear();xpLevelCacheRef.current.clear();
    profileAttemptRef.current.clear();xpAttemptRef.current.clear();
    profileInFlightRef.current.clear();xpInFlightRef.current.clear();
    lastHistoryAt.current=0;previousSnapshot.current=null;lastPreviousCheck.current={id:"",at:0};
    roundRows.current.clear();
  },[connection]);


  useEffect(() => {
    function onProfileUpdated(event: Event) {
      const detail = (event as CustomEvent<any>)?.detail;
      const accountId = String(detail?.accountId || "").trim();
      if (!accountId) return;

      const username = String(detail?.username || "").trim();
      const pfpUrl = normalizePfpUrl(String(detail?.pfp_url || ""));

      const existing = profileCacheRef.current.get(accountId);

      const nextProfile: Profile = {
        account_id: accountId,
        username:
          username ||
          (existing && existing !== null ? existing.username : "") ||
          accountId,
        pfp_url:
          pfpUrl ||
          (existing && existing !== null ? existing.pfp_url : ""),
        updated_at_ms: String(detail?.updated_at_ms || Date.now()),
      };

      profileCacheRef.current.set(accountId, nextProfile);

      const applyProfile = (it: WheelEntryUI): WheelEntryUI => {
        if (it.accountId !== accountId) return it;

        return {
          ...it,
          username: nextProfile.username || it.username,
          pfpUrl: normalizePfpUrl(nextProfile.pfp_url || it.pfpUrl || ""),
        };
      };

      setEntriesBoxUi((prev) => (prev || []).map(applyProfile));
      setWheelList((prev) => (prev || []).map(applyProfile));
      setWheelSlowList((prev) => (prev || []).map(applyProfile));
      setWheelReel((prev) => (prev || []).map(applyProfile));

      setLastWinner((prev) =>
        prev && prev.accountId === accountId
          ? {
              ...prev,
              username: nextProfile.username || prev.username,
              pfpUrl: normalizePfpUrl(
                nextProfile.pfp_url || prev.pfpUrl || "",
              ),
            }
          : prev,
      );

      setMiniWinner(prev=>prev?.accountId===accountId?{...prev,username:nextProfile.username,pfpUrl:nextProfile.pfp_url}:prev);
      setMegaWinner(prev=>prev?.accountId===accountId?{...prev,username:nextProfile.username,pfpUrl:nextProfile.pfp_url}:prev);
      setDegenOfDay((prev) =>
        prev && prev.accountId === accountId
          ? {
              ...prev,
              username: nextProfile.username || prev.username,
              pfpUrl: normalizePfpUrl(
                nextProfile.pfp_url || prev.pfpUrl || "",
              ),
            }
          : prev,
      );

    }

    window.addEventListener("dripz-profile-updated", onProfileUpdated);
    return () =>
      window.removeEventListener("dripz-profile-updated", onProfileUpdated);
  }, []);

  // prevent refresh showing old win popup/spin
  const initialLoadRef = useRef(true);
  const lastSeenPaidRoundIdRef = useRef<string>("");

  // win modal “dismiss”
  const dismissedWinRoundIdRef = useRef<string>("");
  const lastShownWinRoundIdRef = useRef<string>("");

  // wheel state
  const [wheelMode, setWheelMode] = useState<
    "ACTIVE" | "SLOW" | "SPIN" | "RESULT"
  >("ACTIVE");
  const wheelModeRef = useRef<"ACTIVE" | "SLOW" | "SPIN" | "RESULT">("ACTIVE");
useEffect(() => {
  wheelModeRef.current = wheelMode;
}, [wheelMode]);

  const [wheelRoundId, setWheelRoundId] = useState<string>("");
  const [wheelList, setWheelList] = useState<WheelEntryUI[]>([]);
  const [wheelSlowList, setWheelSlowList] = useState<WheelEntryUI[]>([]);
  const [wheelReel, setWheelReel] = useState<WheelEntryUI[]>([]);
  const presentationRef=useRef({roundId:"",list:[] as WheelEntryUI[],slow:[] as WheelEntryUI[]});
  useLayoutEffect(()=>{presentationRef.current={roundId:wheelRoundId,list:wheelList,slow:wheelSlowList};},[wheelRoundId,wheelList,wheelSlowList]);
  // ✅ keep latest reel + stop index in refs (avoids stale closures + lets us compact safely)
  const wheelReelRef = useRef<WheelEntryUI[]>([]);
  useEffect(() => {
    wheelReelRef.current = wheelReel;
  }, [wheelReel]);

  
      // ✅ winner tile pop + multiplier pill FX
  const [wheelStopIndex, setWheelStopIndex] = useState<number>(-1);

const wheelStopIndexRef = useRef<number>(-1);
  useEffect(() => {
    wheelStopIndexRef.current = wheelStopIndex;
  }, [wheelStopIndex]);

  // ✅ guard: Safari can fire transitionend multiple times; also used to avoid double-compacting
  const compactedResultRoundRef = useRef<string>("");

  // ✅ Spin landing is now two-stage:
  // 1) overshoot slightly past the winner
  // 2) snap back to the exact centered winner tile
  // This prevents early result handling while the reel is still off-center.
  const wheelLandingPhaseRef = useRef<"idle" | "overshoot" | "snap">("idle");
  const wheelFinalTranslateRef = useRef<number>(0);

  const [wheelTranslate, setWheelTranslate] = useState<number>(0);
  const [wheelTransition, setWheelTransition] = useState<string>("none");
  const [wheelTitleRight, setWheelTitleRight] = useState<string>("");
  const [launchStage, setLaunchStage] = useState<"idle" | "pullback" | "pop">("idle");
  const [wheelHighlightAccount, setWheelHighlightAccount] =
    useState<string>("");
  const [winnerFxActive, setWinnerFxActive] = useState<boolean>(false);
  const [winnerFxAccountId, setWinnerFxAccountId] = useState<string>("");
  const [winnerFxMult, setWinnerFxMult] = useState<number>(1);

  const winnerFxRafRef = useRef<number | null>(null);
  const winPopupTimerRef=useRef<ReturnType<typeof setTimeout>|null>(null);
  const compactFrameRef=useRef<number|null>(null);
  const winnerFxTargetRef = useRef<number>(1);

  const pendingWinnerFxRef = useRef<{
    roundId: string;
    accountId: string;
    targetX: number;
    winnerStakeLamports: string | null;
  } | null>(null);

  function cancelWinnerFx() {
    if (winnerFxRafRef.current != null) {
      cancelAnimationFrame(winnerFxRafRef.current);
      winnerFxRafRef.current = null;
    }
    setWinnerFxActive(false);
    setWinnerFxAccountId("");
    setWinnerFxMult(1);
    winnerFxTargetRef.current = 1;
    pendingWinnerFxRef.current = null;
  }

  function formatMult(x: number) {
  if (!Number.isFinite(x)) return "1.00";
  return x.toFixed(2);
}



  function startWinnerMultiplierFx(accountId: string, targetX: number, audible: boolean) {
  // target in x100 (2 decimals)
  const tgtX100 = Math.max(
  0,
  Math.round((Number.isFinite(targetX) ? targetX : 1) * 100)
);


  // stop old anim
  if (winnerFxRafRef.current != null) {
    cancelAnimationFrame(winnerFxRafRef.current);
    winnerFxRafRef.current = null;
  }

  setWinnerFxActive(true);
  setWinnerFxAccountId(accountId);

  // start at 1.00x
  let lastX100 = 100;
  setWinnerFxMult(1);

  const start = performance.now() + 350;
  const dur = 1400;
  let lastCounterSoundAt = -Infinity;

  const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

  if(reducedMotion){setWinnerFxMult(tgtX100/100);return;}
  const step = (now: number) => {
    if(!mounted.current)return;
    const t = Math.min(1, Math.max(0, (now - start) / dur));
    const e = easeOutCubic(t);

    const curX100 = Math.round(100 + (tgtX100 - 100) * e);

    // ✅ only setState when it actually changes (smooth + reliable)
    if (curX100 !== lastX100) {
      lastX100 = curX100;
      setWinnerFxMult(curX100 / 100);
    }

    // Follow the active count-up window, not individual rounded decimal changes.
    // Never play during the initial slam, after the final value, or for hidden FX.
    if (!document.hidden && audible && tgtX100 > 100 && now >= start && t < 1 &&
        curX100 < tgtX100 && now - lastCounterSoundAt >= 90) {
      playSound("jpCounter");
      lastCounterSoundAt = now;
    }

    if (t < 1) {
      winnerFxRafRef.current = requestAnimationFrame(step);
    } else {
      winnerFxRafRef.current = null;
      setWinnerFxMult(tgtX100 / 100); // snap exact
    }
  };

  winnerFxRafRef.current = requestAnimationFrame(step);
}



  const lastSpunRoundIdRef = useRef<string>("");
  const wheelResultTimeoutRef = useRef<any>(null);
  const slowSpinTimerRef = useRef<any>(null);
  const slowStepPendingRef = useRef<boolean>(false);

  // ✅ if tickets change mid-step, we rebuild mixed list after transition end
  const pendingMixedRebuildRef = useRef<boolean>(false);

  const pendingWinAfterSpinRef = useRef<{
    roundId: string;
    winner: string;
    prizeLamports: string;
  } | null>(null);

  const wheelWrapRef = useRef<HTMLDivElement>(null);



  // ✅ Delay winner/degen card updates until the spinner visually finishes.
  // This prevents Last Winner / Degen of the Day from revealing the winner
  // before the reel lands on the winning ticket.
  const pendingPaidUiAfterSpinRef = useRef<Round | null>(null);

  /* ------------------------------------------
   * ✅ TIMER FIX:
   * Do NOT rely on started_at_ms to determine countdown.
   * Use ends_at_ms whenever it is present (ends_at_ms > 0).
   * ------------------------------------------ */
  const phase = useMemo(() => {
    if (!round) return "LOADING";
    if (resolved(round)) return "PAID";
    if (round.status === "LOCKED" || (round.status === "OPEN" && round.frozen)) return "ENDED";
    if (round.status === "CANCELLED") return "CANCELLED";
    if (isHybridVersion(round.version) && round.unmatched_expires_at_ms && nowMs>=timestampToMs(round.unmatched_expires_at_ms)) return "EXPIRED";
    if (paused && !(isHybridVersion(round.version) && Number(round.distinct_players_count)>=2 && nowMs>=timestampToMs(round.ends_at_ms))) return "PAUSED";

    const endsMs = timestampToMs(round.ends_at_ms);
    if (endsMs > 0) {
      if (nowMs < endsMs) return "RUNNING";
      return "ENDED";
    }
    return "WAITING";
  }, [round, paused, nowMs]);

  const liveTimeLabel = useMemo(() => {
    if (!round) return "—";
    if (round.status === "LOCKED" && isHybridVersion(round.version)) return "Verified";
    if (round.status !== "OPEN") return "—";
    if (phase==="EXPIRED") return "Expired";
    if (phase==="ENDED") return "Closed";
    if (paused) return "Paused";

    const ends = timestampToMs(round.ends_at_ms);
    if (ends <= 0) return "Waiting...";

    const d = Math.max(0, ends - nowMs);
    const s = Math.ceil(d / 1000);

    const mm = Math.floor(s / 60);
    const ss = s % 60;
    if (mm <= 0) return `${ss}s`;
    return `${mm}m ${ss}s`;
  }, [round, paused, nowMs, phase]);

    // ✅ cumulative jackpots (2 internal pools)
  const [cumJp1Lamports, setCumJp1Lamports] = useState<string>("0");
  const [cumJp2Lamports, setCumJp2Lamports] = useState<string>("0");
  const [cumJp1Odds, setCumJp1Odds] = useState<string>("475");
  const [cumJp2Odds, setCumJp2Odds] = useState<string>("765");


  const balanceSol = useMemo(
    () => formatUsableSolBalance(balanceLamports),
    [balanceLamports]
  );

  const minSol = useMemo(() => {
    if (!round?.min_entry_lamports) return "0.00";
    try { return formatWagerLamports(BigInt(round.min_entry_lamports)); }
    catch { return "0.00"; }
  }, [round?.min_entry_lamports]);

  // Display the round on the wheel, not the next lobby opened by the keeper.
  // Hold through both the landing animation and its result/multiplier display.
  const heldStatsRound = (wheelMode === "SPIN" || wheelMode === "RESULT") && spinningRound
    ? spinningRound
    : !initialLoadRef.current && rolloverStatsRound &&
      rolloverStatsRound.id !== round?.id && BigInt(rolloverStatsRound.id) > visibleThrough.current
      ? rolloverStatsRound : null;
  const statsRound = heldStatsRound ?? round;
  const statsPotLamports = statsRound?.total_pot_lamports || "0";
  const statsWagerLamports = (() => {
    if (!statsRound || !walletAddress) return "0";
    const rows = statsRound.wallet_totals;
    if (rows?.length) return rows.filter(e => e.player === walletAddress)
      .reduce((sum, e) => sum + biLamports(e.amount_lamports), 0n).toString();
    const cached = entriesCacheRef.current.get(statsRound.id);
    if (cached && cached.length === Number(statsRound.entries_count) && !cached.some(e => e.aggregate) &&
        cached.reduce((sum, e) => sum + biLamports(e.amount_lamports), 0n) === biLamports(statsPotLamports)) {
      return cached.filter(e => e.player === walletAddress)
        .reduce((sum, e) => sum + biLamports(e.amount_lamports), 0n).toString();
    }
    return "0";
  })();
  const potSol = lamportsToSol(statsPotLamports, 4);
  const potUsdText = solUsd ? `~$${(lamportsToSolNumber4(statsPotLamports) * solUsd).toFixed(2)}` : "~$—";
  const yourWagerSol = lamportsToSol(statsWagerLamports, 4);
  const yourWagerUsdText = solUsd ? `~$${(lamportsToSolNumber4(statsWagerLamports) * solUsd).toFixed(2)}` : "~$—";
  const yourChancePct = pctFromLamports(statsWagerLamports, statsPotLamports).toFixed(2);
  const timeLabel = heldStatsRound || resolved(round) ? "Closed" : liveTimeLabel;

  // Presentation gate only: never submit for a new lobby while the previous
  // result is awaiting reveal or its winner animation is still on screen.
  function resultPresentationPending() {
    return wheelModeRef.current === "SPIN" || wheelModeRef.current === "RESULT" ||
      !!pendingPaidUiAfterSpinRef.current ||
      (!initialLoadRef.current && BigInt(previousWanted.current || "0") > visibleThrough.current);
  }
  const presentationPending = resultPresentationPending();
  function roundWagerProblem(current:Round|null, health:typeof roundHealthRef.current, now:number):string {
    if(!health||health.connection!==connection||health.id!==current?.id||!freshness(health.at,now))return "Refreshing live round data…";
    if(health.paused || paused)return "Game is paused.";
    if(!current||current.frozen||current.status!=="OPEN")return "Betting is closed.";
    const deadline=timestampToMs(current.ends_at_ms||"0")||timestampToMs(current.unmatched_expires_at_ms||"0");
    if(deadline>0&&now>=deadline)return "Betting is closed.";
    return "";
  }
  const amountInvalid=(()=>{if(!amountSol)return false;try{parseWagerLamports(amountSol);return false;}catch{return true;}})();
  const wagerIssue=roundWagerProblem(round,roundHealth,Date.now());
  const enterDisabled=!!wagerIssue||!roundFresh||presentationPending||!hasPrice||!walletAddress||txBusy!==""||!!pending||submissionInFlight(walletAddress);

    const cumJp1Sol = useMemo(() => lamportsToSol(cumJp1Lamports, 4), [cumJp1Lamports]);
  const cumJp2Sol = useMemo(() => lamportsToSol(cumJp2Lamports, 4), [cumJp2Lamports]);

  const cumJp1UsdText = useMemo(() => {
    const usd = lamportsToSolNumber4(cumJp1Lamports || "0") * (solUsd || 0);
    return solUsd ? `~$${usd.toFixed(2)}` : "~$—";
  }, [cumJp1Lamports, solUsd]);

  const cumJp2UsdText = useMemo(() => {
    const usd = lamportsToSolNumber4(cumJp2Lamports || "0") * (solUsd || 0);
    return solUsd ? `~$${usd.toFixed(2)}` : "~$—";
  }, [cumJp2Lamports, solUsd]);

  const cumJp1OddsText = useMemo(() => {
    const n = String(cumJp1Odds || "475").trim() || "475";
    return `1 in ${n} per round`;
  }, [cumJp1Odds]);
  const cumJp2OddsText = useMemo(() => {
    const n = String(cumJp2Odds || "765").trim() || "765";
    return `1 in ${n} per round`;
  }, [cumJp2Odds]);


  /* ---------------------------
   * ✅ DEGEN OF THE DAY logic
   * --------------------------- */

  // Use retained on-chain rounds, independent of browser storage and payout claims.
  function rememberResult(r: Round) {
    if (!resolved(r) || !r.winner || biLamports(r.prize_lamports) <= 0n) return;
    const old = roundRows.current.get(r.id);
    if (old?.paid && !r.paid) return;
    roundRows.current.set(r.id, r);
  }

  function updateWinnerCards() {
    const rows = [...roundRows.current.values()].filter(r => resolved(r) && BigInt(r.id) <= visibleThrough.current)
      .sort((a,b) => BigInt(a.id) > BigInt(b.id) ? -1 : BigInt(a.id) < BigInt(b.id) ? 1 : 0);
    for (const tier of [1,2] as const) {
      const record = latestProgressiveWinner(rows,tier);
      if(!record)continue;
      const setter=tier===1?setMiniWinner:setMegaWinner;
      const acct=record.accountId;
      setter(prev=>prev&&BigInt(prev.roundId)>BigInt(record.roundId)?prev:{...record,
        level:xpLevelCacheRef.current.get(acct)??(prev?.accountId===acct?prev.level:1),
        username:profileCacheRef.current.get(acct)?.username??(prev?.accountId===acct?prev.username:undefined),
        pfpUrl:profileCacheRef.current.get(acct)?.pfp_url??(prev?.accountId===acct?prev.pfpUrl:undefined)});
      hydratePodiumIdentity(acct);
    }
    const latest = rows[0];
    if (latest?.winner && latest.prize_lamports) {
      const acct = latest.winner;
      const chance = computeWinnerChancePct(latest, latest.wallet_totals ?? []);
      setLastWinner(prev => ({roundId:latest.id, accountId:acct, prizeLamports:latest.prize_lamports!, paid:latest.paid,
        level:xpLevelCacheRef.current.get(acct) ?? (prev?.accountId === acct ? prev.level : 1),
        username:profileCacheRef.current.get(acct)?.username ?? (prev?.accountId === acct ? prev.username : undefined),
        pfpUrl:profileCacheRef.current.get(acct)?.pfp_url ?? (prev?.accountId === acct ? prev.pfpUrl : undefined),
        chancePct:biLamports(chance.winnerTotalLamports)>0n ? chance.chancePct : undefined}));
      setRevealedRound(latest);
      hydratePodiumIdentity(acct);
    }
    const record = dailyRecord(rows, Date.now(), DEGEN_TZ);
    setDegenOfDay(prev=>record?{...record,username:profileCacheRef.current.get(record.accountId)?.username??(prev?.accountId===record.accountId?prev.username:undefined),pfpUrl:profileCacheRef.current.get(record.accountId)?.pfp_url??(prev?.accountId===record.accountId?prev.pfpUrl:undefined),level:xpLevelCacheRef.current.get(record.accountId)??(prev?.accountId===record.accountId?prev.level:1)}:null);
    if(record)hydratePodiumIdentity(record.accountId);
  }

  async function refreshHistory(force = false) {
    if(document.hidden||!stillCurrent()||historyBusy.current || (!force && Date.now()-lastHistoryAt.current<60000))return;
    historyBusy.current=true;
    lastHistoryAt.current=Date.now();
    try {
      const history=await jackpotHistory(connection);if(!stillCurrent())return;
      for(const r of history)rememberResult(r as Round);
      setDegenDbHint(""); updateWinnerCards();
      // Keep the recent history plus the latest settled winner.
      const cutoff=Date.now()-3*86400000;
      const last=[...roundRows.current.keys()].sort((a,b)=>BigInt(a)>BigInt(b)?-1:1)[0];
      const visibleRows=[...roundRows.current.values()].filter(r=>BigInt(r.id)<=visibleThrough.current);
      const keep=new Set([last,latestProgressiveWinner(visibleRows,1)?.roundId,latestProgressiveWinner(visibleRows,2)?.roundId]);
      for(const [id,r] of roundRows.current)if(!keep.has(id) && BigInt(id)<=visibleThrough.current && timestampToMs(r.settled_at_ms||"0")<cutoff)roundRows.current.delete(id);
    } catch {setDegenDbHint("History temporarily unavailable — retrying.");lastHistoryAt.current=Date.now()-45000;}
    finally {historyBusy.current=false;}
  }

  function applyPaidRoundUiAfterSpin(r: Round | null) {
    if(!resolved(r))return;
    rememberResult(r);
    if(BigInt(r.id)>visibleThrough.current)visibleThrough.current=BigInt(r.id);
    updateWinnerCards();
  }


  /* ---------------------------
   * misc helpers
   * --------------------------- */
  function clearWheelResultTimer() {
    if (wheelResultTimeoutRef.current) {
      clearTimeout(wheelResultTimeoutRef.current);
      wheelResultTimeoutRef.current = null;
    }
  }

  function stopSlowSpin() {
    if (slowSpinTimerRef.current) {
      clearTimeout(slowSpinTimerRef.current);
      slowSpinTimerRef.current = null;
    }
    slowStepPendingRef.current = false;
    pendingMixedRebuildRef.current = false;
  }

  // ✅ kept for compatibility; no longer used by the wheel (no flashing)
  function onWheelSlowLoop() {
    return;
  }

  // All consumers join the same pending request rather than treating it as a cache miss.
  function getProfile(accountId: string): Promise<Profile | null> {
    if (!accountId) return Promise.resolve(null);
    const cached = profileCacheRef.current.get(accountId);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = profileInFlightRef.current.get(accountId);
    if (pending) return pending;
    if (Date.now()-(profileAttemptRef.current.get(accountId)??0)<3000) return Promise.resolve(null);
    const task:Promise<Profile|null> = Promise.resolve().then(async () => {
      try {
        const p = await getProfileDirect(connection, accountId);
        if(!stillCurrent())return null;
        if (p && p.account_id !== accountId) throw Error("Profile wallet mismatch");
        const current = profileCacheRef.current.get(accountId);
        if (current !== undefined) return current; // A profile edit may have arrived during the read.
        const val = p && p.username ? {...p,pfp_url:normalizePfpUrl(p.pfp_url || "")} : null;
        profileCacheRef.current.set(accountId, val);
        return val;
      } catch (error) {
        profileAttemptRef.current.set(accountId,Date.now());
        if(JP_DEBUG)console.error("[jackpot] Failed to read profile PDA:", accountId, error);
        return profileCacheRef.current.get(accountId) ?? null;
      } finally { if(profileInFlightRef.current.get(accountId)===task)profileInFlightRef.current.delete(accountId); }
    });
    profileInFlightRef.current.set(accountId,task);
    return task;
  }

  function getLevelFromXp(accountId: string): Promise<number | undefined> {
    const cached = xpLevelCacheRef.current.get(accountId);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = xpInFlightRef.current.get(accountId);
    if (pending) return pending;
    if (Date.now()-(xpAttemptRef.current.get(accountId)??0)<3000) return Promise.resolve(undefined);
    const task:Promise<number|undefined> = Promise.resolve().then(async () => {
      try {
        const px = (await gameView({programId: XP_PROGRAM_ID,method:"get_player_xp",args:{player:accountId}})) as PlayerXPView | null;
        if(!stillCurrent())return undefined;
        const lvl = Number(px?.level);
        if (!Number.isInteger(lvl) || lvl<1 || lvl>100) throw Error("XP level unavailable");
        xpLevelCacheRef.current.set(accountId,lvl);
        return lvl;
      } catch {
        xpAttemptRef.current.set(accountId,Date.now());
        return xpLevelCacheRef.current.get(accountId);
      } finally { if(xpInFlightRef.current.get(accountId)===task)xpInFlightRef.current.delete(accountId); }
    });
    xpInFlightRef.current.set(accountId,task);
    return task;
  }

  // Profile and XP complete independently. Only patch the matching wallet,
  // never overwrite a newer winner's round, payout or odds.
  function hydratePodiumIdentity(accountId: string) {
    const apply = <T extends LastWinner | DegenOfDay,>(prev:T|null, patch:{username?:string;pfpUrl?:string;level?:number}):T|null =>
      prev?.accountId === accountId ? {...prev,...patch} : prev;
    void getProfile(accountId).then(p=>{
      const patch = p ? {username:p.username,pfpUrl:p.pfp_url} : {};
      setLastWinner(prev=>apply(prev,patch));
      setDegenOfDay(prev=>apply(prev,patch));
      setMiniWinner(prev=>apply(prev,patch));
      setMegaWinner(prev=>apply(prev,patch));
    });
    void getLevelFromXp(accountId).then(level=>{
      if(level===undefined)return;
      setLastWinner(prev=>apply(prev,{level}));
      setDegenOfDay(prev=>apply(prev,{level}));
      setMiniWinner(prev=>apply(prev,{level}));
      setMegaWinner(prev=>apply(prev,{level}));
    });
  }

  useEffect(() => {
    const wallets = [...new Set([lastWinner?.accountId,degenOfDay?.accountId,miniWinner?.accountId,megaWinner?.accountId].filter((x):x is string=>!!x))];
    const retry = () => { if(document.hidden)return; for(const acct of wallets) if(!profileCacheRef.current.has(acct)||!xpLevelCacheRef.current.has(acct)) hydratePodiumIdentity(acct); };
    retry();
    const timer = window.setInterval(retry,4000);
    return () => window.clearInterval(timer);
  }, [connection,lastWinner?.accountId,degenOfDay?.accountId,miniWinner?.accountId,megaWinner?.accountId]);

  function openProfileModal(accountId: string) {
    const acct = String(accountId || "").trim();
    if (!acct || isWaitingAccountId(acct)) return;
    try { if (new PublicKey(acct).toBase58() !== acct) return; } catch { return; }
    playJackpotClick();
    setProfileModalAccountId(acct);
  }

  function closeProfileModal() {
    playJackpotClick();
    setProfileModalAccountId("");
  }

  async function fetchEntriesForRound(roundId: string, expectedCount?: number) {
    const cached = entriesCacheRef.current.get(roundId);
    if(cached && cached.length===expectedCount && !cached.some(e=>e.aggregate))return cached;
    const entries = await gameView({programId:JACKPOT_PROGRAM_ID,method:"list_entries",args:{round_id:roundId,from_index:"0",limit:String(MAX_ENTRIES_FETCH)}}) as Entry[];
    if(Array.isArray(entries) && entries.length===expectedCount && !entries.some(e=>e.aggregate))entriesCacheRef.current.set(roundId,entries);
    return Array.isArray(entries)?entries:[];
  }


async function hydrateProfiles(
  items: WheelEntryUI[],
  roundIdForCache?: string
) {
  const base = items.map((it) => {
    // ✅ waiting tiles keep DRIPZ image + fixed label
    if (isWaitingAccountId(it.accountId)) {
      return {
        ...it,
        pfpUrl: DRIPZ_SRC,
        amountLamports: "0",
        username: WAITING_LABEL,
        level: undefined,
      };
    }

    const lvlCached = xpLevelCacheRef.current.get(it.accountId);

    const cached = profileCacheRef.current.get(it.accountId);
    if (cached && (cached as any).username) {
      const cc = cached as Profile;
      return {
        ...it,
        username: cc.username,
        pfpUrl: normalizePfpUrl(cc.pfp_url || ""),
        level: lvlCached ?? it.level,
      };
    }

    // no profile cached yet, but if level is cached we can still attach it
    return {
      ...it,
      level: lvlCached ?? it.level,
    };
  });

  if (roundIdForCache) entriesUiCacheRef.current.set(roundIdForCache, base);

  const uniq = Array.from(new Set(base.map((x) => x.accountId)))
    .filter((x) => !!x && !x.startsWith("waiting_") && (profileCacheRef.current.get(x)===undefined || xpLevelCacheRef.current.get(x)===undefined))
    .slice(0, 4);

  // ✅ Fetch BOTH profile + level for unknown accounts
  await Promise.all(
    uniq.map(async (acct) => {
      const hasProfile = profileCacheRef.current.get(acct) !== undefined;
      const hasLevel = xpLevelCacheRef.current.get(acct) !== undefined;

      await Promise.all([!hasProfile ? getProfile(acct) : undefined, !hasLevel ? getLevelFromXp(acct) : undefined]);
    })
  );

  const hydrated = base.map((it) => {
    if (isWaitingAccountId(it.accountId)) {
      return {
        ...it,
        pfpUrl: DRIPZ_SRC,
        amountLamports: "0",
        username: WAITING_LABEL,
        level: undefined,
      };
    }

    const lvl = xpLevelCacheRef.current.get(it.accountId) ?? it.level;

    const p = profileCacheRef.current.get(it.accountId);
    if (p && (p as any).username) {
      const pp = p as Profile;
      return {
        ...it,
        username: pp.username,
        pfpUrl: normalizePfpUrl(pp.pfp_url || ""),
        level: lvl,
      };
    }

    return { ...it, level: lvl };
  });

  if (roundIdForCache) entriesUiCacheRef.current.set(roundIdForCache, hydrated);
  return hydrated;
}


  function wrapWidthPx() {
    const w = wheelWrapRef.current?.getBoundingClientRect()?.width || 520;
    // Do not cap desktop width here. The reel must center against the real rendered wheel width.
    return Math.max(1, w);
  }

  function getWheelMetrics() {
    const wrap = wheelWrapRef.current;
    const reelEl = wrap?.querySelector(".jpWheelReel") as HTMLElement | null;
    const itemEl = wrap?.querySelector(".jpWheelItem") as HTMLElement | null;

    const itemW = itemEl?.offsetWidth || WHEEL_ITEM_W;

    let gap = WHEEL_GAP;
    let padLeft = WHEEL_PAD_LEFT;

    try {
      if (reelEl) {
        const cs = window.getComputedStyle(reelEl);
        const gapRaw = parseFloat(cs.columnGap || cs.gap || "");
        const leftRaw = parseFloat(cs.left || "");
        if (Number.isFinite(gapRaw)) gap = gapRaw;
        if (Number.isFinite(leftRaw)) padLeft = leftRaw;
      }
    } catch {}

    return {
      itemW,
      gap,
      padLeft,
      step: itemW + gap,
    };
  }

  function translateToTilePoint(index: number, wrapW: number, offsetInsideTile = 0) {
    const wrap = wheelWrapRef.current;
    const reelEl = wrap?.querySelector(".jpWheelReel") as HTMLElement | null;
    const tileEl = reelEl?.children?.[index] as HTMLElement | undefined;

    // Prefer real DOM offsets. This avoids drift when CSS changes tile size,
    // mobile overrides apply, or flex gap/left positioning differs from constants.
    if (wrap && reelEl && tileEl) {
      const tileW = tileEl.offsetWidth || WHEEL_ITEM_W;
      const marker=wrap.querySelector(".jpWheelMarkerArrow");
      const markerRect=marker?.getBoundingClientRect();
      const wrapRect=wrap.getBoundingClientRect();
      const markerX=markerRect?markerRect.left+markerRect.width/2:wrapRect.left+wrapRect.width/2;
      let currentX=0;
      try{const t=getComputedStyle(reelEl).transform;if(t!=="none")currentX=new DOMMatrixReadOnly(t).m41;}catch{}
      const tileRect=tileEl.getBoundingClientRect();
      const clampedOffset = Math.max(
        -Math.max(0, tileW / 2 - 10),
        Math.min(Math.max(0, tileW / 2 - 10), offsetInsideTile)
      );
      return currentX+markerX-(tileRect.left+tileRect.width/2+clampedOffset);
    }

    const m = getWheelMetrics();
    const maxOffset = Math.max(0, m.itemW / 2 - 10);
    const clampedOffset = Math.max(-maxOffset, Math.min(maxOffset, offsetInsideTile));
    const tileCenter = m.padLeft + index * m.step + m.itemW / 2 + clampedOffset;
    return Math.round(wrapW / 2 - tileCenter);
  }

  function translateToCenter(index: number, wrapW: number) {
    return translateToTilePoint(index, wrapW, 0);
  }

  function translateToRandomSpotInsideTile(index: number, wrapW: number) {
    const wrap = wheelWrapRef.current;
    const reelEl = wrap?.querySelector(".jpWheelReel") as HTMLElement | null;
    const tileEl = reelEl?.children?.[index] as HTMLElement | undefined;
    const tileW = tileEl?.offsetWidth || tileEl?.getBoundingClientRect?.().width || getWheelMetrics().itemW;

    // Random visual "edge" stays safely inside the winning tile. The final
    // snap-back always returns to the exact center of this same tile.
    const safeEdge = Math.max(6, Math.min(34, Math.floor(tileW * 0.26)));
    const offsetInsideTile = Math.round((Math.random() * 2 - 1) * safeEdge);
    return translateToTilePoint(index, wrapW, offsetInsideTile);
  }

  function ticketUi(entries: Entry[], pot: string): WheelEntryUI[] {
    return entries.map(e=>({key:`${e.round_id}_${e.aggregate?"wallet":"ticket"}_${e.index}`,accountId:e.player,amountLamports:e.amount_lamports||"0",ticketNo:e.aggregate?undefined:String(Number(e.index)+1),aggregate:!!e.aggregate,chancePct:pctFromLamports(e.amount_lamports,pot),username:profileCacheRef.current.get(e.player)?.username,pfpUrl:profileCacheRef.current.get(e.player)?.pfp_url,level:xpLevelCacheRef.current.get(e.player)}));
  }

  // The program stores wallet totals; individual bets are recovered from confirmed logs.
  // Retain previously recovered tickets while newer transaction history is catching up.
  const waitingTicketHistoryRef = useRef<{rid:string; rows:Entry[]}>({rid:"",rows:[]});

  async function showWheelForActiveRound() {
    const r=roundRef.current;if(!stillCurrent()||!r || resultPresentationPending())return;
    const rid=r.id,expected=Number(r.entries_count),pot=r.total_pot_lamports;
    const job=`${rid}:${expected}:${pot}`;
    if(entryPublishBusy.current===job)return;
    entryPublishBusy.current=job;
    try {
    const stillCurrent=()=>mounted.current&&liveContext.current.connection===connection&&roundRef.current?.id===rid && roundRef.current?.entries_count===r.entries_count && roundRef.current?.total_pot_lamports===pot;
    const canUpdateWheel=()=>stillCurrent() && wheelModeRef.current!=="SPIN" && wheelModeRef.current!=="RESULT" && !pendingPaidUiAfterSpinRef.current && !(previousWanted.current!=="0" && previousWanted.current!==rid && BigInt(previousWanted.current)>visibleThrough.current && wheelModeRef.current==="SLOW" && presentationRef.current.roundId && presentationRef.current.roundId!==rid);
    const publish=(entries:Entry[])=>{
      if(!stillCurrent() || resultPresentationPending())return;
      const ui=ticketUi(entries,pot);setTicketRoundId(rid);setEntryTicketCount(r.entries_count);setEntriesBoxUi(ui);
      if(canUpdateWheel()) {
        setWheelRoundId(rid);
        const stable=(old:WheelEntryUI[],next:WheelEntryUI[])=>old.length===next.length&&old.every((x,i)=>x.key===next[i].key&&x.amountLamports===next[i].amountLamports&&x.username===next[i].username&&x.pfpUrl===next[i].pfpUrl&&x.level===next[i].level&&x.visualTotal===next[i].visualTotal&&x.aggregate===next[i].aggregate)?old:next;
        const walletTotals = new Map<string,bigint>();
        for (const e of r.wallet_totals ?? []) walletTotals.set(e.player,(walletTotals.get(e.player)??0n)+biLamports(e.amount_lamports));
        const validTickets = (rows:Entry[]) => {
          const sums = new Map<string,bigint>();
          if (rows.length > expected || new Set(rows.map(e=>e.index)).size !== rows.length) return false;
          for (const e of rows) {
            if (e.round_id!==rid || e.aggregate || !/^\d+$/.test(e.index) || Number(e.index)>=expected || !/^\d+$/.test(e.amount_lamports) || biLamports(e.amount_lamports)<=0n) return false;
            sums.set(e.player,(sums.get(e.player)??0n)+biLamports(e.amount_lamports));
          }
          return [...sums].every(([wallet,total])=>total<=(walletTotals.get(wallet)??0n));
        };
        const complete = entries.length===expected && validTickets(entries) && entries.reduce((sum,e)=>sum+biLamports(e.amount_lamports),0n)===biLamports(pot);
        if (waitingTicketHistoryRef.current.rid!==rid) waitingTicketHistoryRef.current={rid,rows:[]};
        const retained = waitingTicketHistoryRef.current.rows;
        const merged = new Map<string,Entry>();
        for (const e of [...retained,...entries.filter(e=>!e.aggregate)]) merged.set(e.index,e);
        const recovered = [...merged.values()].sort((a,b)=>Number(a.index)-Number(b.index));
        const known = complete ? entries.slice() : validTickets(recovered) ? recovered : validTickets(retained) ? retained : [];
        waitingTicketHistoryRef.current={rid,rows:known};
        // Use program-owned wallet totals directly, independently of whether
        // individual log recovery has finished. Avoid duplicating single bets.
        const confirmedTotals=r.wallet_totals??[];
        const totalsValid=confirmedTotals.length>0 && new Set(confirmedTotals.map(e=>e.player)).size===confirmedTotals.length && confirmedTotals.every(e=>e.round_id===rid && /^\d+$/.test(e.amount_lamports) && biLamports(e.amount_lamports)>0n) && confirmedTotals.reduce((sum,e)=>sum+biLamports(e.amount_lamports),0n)===biLamports(pot);
        const individual=ticketUi(known,pot);
        const summary=totalsValid ? ticketUi(confirmedTotals,pot).filter(item=>{
          const bets=individual.filter(e=>e.accountId===item.accountId);
          return bets.length!==1 || bets[0].amountLamports!==item.amountLamports;
        }).map(item=>({...item,key:`${rid}_visual_total_${item.accountId}`,ticketNo:undefined,visualTotal:true})) : [];
        const visualUi=totalsValid ? [...individual,...summary] : complete ? withVisualWalletTotals(ui,rid,pot,expected) : individual;
        setWheelList(old=>stable(old,visualUi.length ? visualUi : clampWheelBase([])));
        // Retain slots and marquee length; prioritize replacing an on-screen empty slot.
        const sameRound=idleRoundRef.current===rid;idleRoundRef.current=rid;
        let x=0;const el=wheelWrapRef.current?.querySelector(".jpWheelReel");
        if(el)try{const t=getComputedStyle(el).transform;if(t!=="none")x=new DOMMatrixReadOnly(t).m41;}catch{}
        const metrics=getWheelMetrics(), step=metrics.step;
        // Prefer fully visible slots, not the partially clipped leading/trailing cards.
        const left=metrics.padLeft+x;
        const first=Math.ceil(-left/step), last=Math.floor((wrapWidthPx()-left-metrics.itemW)/step);
        const visible=last>=first?first:Math.round((wrapWidthPx()/2-left-metrics.itemW/2)/step);
        const count=Math.max(1,last-first+1);
        const previous=idleConfirmedRef.current;
        const totals=new Map<string,string>();
        for(const item of ui)totals.set(item.accountId,((BigInt(totals.get(item.accountId)??"0"))+BigInt(item.amountLamports)).toString());
        const arrivals:WheelEntryUI[]=[];
        if(previous.rid!==rid||expected>previous.count){
          for(const [account,total] of totals){
            const oldTotal=previous.rid===rid?BigInt(previous.totals.get(account)??"0"):0n;
            if(BigInt(total)<=oldTotal)continue;
            const candidates=ui.filter(item=>item.accountId===account);
            const fresh=candidates.filter(item=>previous.rid!==rid||!previous.keys.has(item.key));
            arrivals.push(...(fresh.length?fresh:[candidates[candidates.length-1]]));
          }
        }
        // Show the connected player's newly confirmed ticket first if several arrive together.
        arrivals.sort((a,b)=>Number(b.accountId===walletNow.current)-Number(a.accountId===walletNow.current));
        idleConfirmedRef.current={rid,count:expected,totals,keys:new Set(ui.map(item=>item.key))};
        setWheelSlowList(old=>{
          // A profile/ticket refresh must not immediately reshuffle an already visible entry.
          const byKey=new Map(visualUi.map(item=>[item.key,item]));
          const represented=new Set(old.filter(item=>!isWaitingAccountId(item.accountId)).map(item=>item.key.split("__idle_")[0]));
          const sameSources=represented.size===byKey.size && [...byKey.keys()].every(key=>represented.has(key));
          if(sameRound&&!arrivals.length&&old.length===idleStripSize(visualUi.length)&&sameSources){
            return stable(old,old.map(item=>{const base=byKey.get(item.key.split("__idle_")[0]);return base?{...base,key:item.key}:item;}));
          }
          const visualArrivals=arrivals.filter(item=>byKey.has(item.key));
          return stable(old,buildMixedSpinList(visualUi,rid,sameRound?old:[],visible,count,visualArrivals));
        });
      }
      void hydrateProfiles(ui).then(hydrated=>{
        if(!stillCurrent())return;
        setEntriesBoxUi(prev=>prev.map(item=>{const h=hydrated.find(x=>x.key===item.key);return h?{...item,username:h.username,pfpUrl:h.pfpUrl,level:h.level}:item;}));
        const profiles=new Map(hydrated.map(h=>[h.accountId,h]));
        const update=(prev:WheelEntryUI[])=>{let changed=false;const next=prev.map(item=>{const h=profiles.get(item.accountId);if(!h||(item.username===h.username&&item.pfpUrl===h.pfpUrl&&item.level===h.level))return item;changed=true;return {...item,username:h.username,pfpUrl:h.pfpUrl,level:h.level};});return changed?next:prev;};
        if(canUpdateWheel()){setWheelList(update);setWheelSlowList(update);}
      });
    };
    const cached=entriesCacheRef.current.get(rid);
    if(cached?.length===expected){publish(cached);return;}
    if(!expected || (r.wallet_totals?.length===expected && !r.wallet_totals.some(e=>e.aggregate))){publish(r.wallet_totals??[]);return;}
    // Try the in-memory confirmed events immediately. Expensive RPC history recovery
    // runs sparingly, only outside wallet submission and the closing window.
    publish(r.wallet_totals??[]);
    const memory=await gameView({programId:JACKPOT_PROGRAM_ID,method:"list_entries_cached",args:{round_id:rid,round_address:r.round_address}}).catch(()=>[]) as Entry[];
    if(memory.length===expected&&!memory.some(e=>e.aggregate)){entriesCacheRef.current.set(rid,memory);publish(memory);return;}
    if(entryStartedAt.current || (ticketRecoveryAt.current.roundId===rid && Date.now()-ticketRecoveryAt.current.at<5000))return;
    ticketRecoveryAt.current={roundId:rid,at:Date.now()};
    try{const entries=await fetchEntriesForRound(rid,expected);if(entries.length===expected&&!entries.some(e=>e.aggregate))publish(entries);}catch{/* retry next pass */}
    } finally {if(entryPublishBusy.current===job)entryPublishBusy.current=null;}
  }


  async function startWinnerSpin(roundPaid: Round) {
    if(!stillCurrent()||!roundPaid.winner || !resolved(roundPaid))return;
    const spinRoundId=roundPaid.id,winner=roundPaid.winner;
    const totals=roundPaid.wallet_totals??[], cached=entriesCacheRef.current.get(spinRoundId);
    const tickets=cached?.length===Number(roundPaid.entries_count)&&!cached.some(e=>e.aggregate)?cached:totals;
    const winnerEntry=winningTicket(roundPaid,tickets);
    const base=ticketUi(tickets,roundPaid.total_pot_lamports);
    const target=base.find(x=>winnerEntry&&x.key===`${winnerEntry.round_id}_${winnerEntry.aggregate?"wallet":"ticket"}_${winnerEntry.index}`);
    if(!target){pendingPaidUiAfterSpinRef.current=null;applyPaidRoundUiAfterSpin(roundPaid);void showWheelForActiveRound();return;}
    // Pin the settled round entries (full cached tickets when available).
    setTicketRoundId(spinRoundId);setEntryTicketCount(roundPaid.entries_count);setEntriesBoxUi(base);
    void hydrateProfiles(base).then(hydrated=>{if(!stillCurrent())return;setEntriesBoxUi(old=>old.map(item=>{const h=hydrated.find(x=>x.key===item.key);return h?{...item,username:h.username,pfpUrl:h.pfpUrl,level:h.level}:item;}));}).catch(()=>{});
    // Read the current marquee position before replacing the strip. Keep visible
    // tiles in order, including the partial first tile, rather than jumping to zero.
    const el=wheelWrapRef.current?.querySelector(".jpWheelReel") as HTMLElement|null;
    let currentX=0;
    if(el){try{const transform=getComputedStyle(el).transform;if(transform!=="none")currentX=new DOMMatrixReadOnly(transform).m41;}catch{}}
    const displayed=presentationRef.current;
    const oldBase=displayed.roundId===spinRoundId?(wheelModeRef.current==="SLOW"?displayed.slow:displayed.list):[];
    const step=getWheelMetrics().step;
    const carry=carryReelOffset(currentX,step);
    const viewportTiles=Math.max(3,Math.ceil(wrapWidthPx()/step)+2);
    const prefix=oldBase.length?Array.from({length:viewportTiles},(_,i)=>oldBase[(carry.index+i)%oldBase.length]):base.slice(0,viewportTiles);
    const wager = settledWinnerStake(roundPaid, cached);
    const visualBase=withVisualWalletTotals(base,spinRoundId,roundPaid.total_pot_lamports,Number(roundPaid.entries_count));
    const landingTile: WheelEntryUI = wager !== null && (wager !== biLamports(target.amountLamports) || target.aggregate)
      ? {...target, amountLamports:wager.toString(), chancePct:pctFromLamports(wager.toString(),roundPaid.total_pot_lamports), visualTotal:true}
      : target;
    const built=buildVisualReel(base,target,prefix,viewportTiles);
    const originalStopIndex=built.stop;
    const stopIndex=originalStopIndex+WHEEL_PULLBACK_TILES;
    // Keep the carried visible prefix and exact authenticated landing ticket fixed.
    // Only reorder the decorative slots around them; length and stop index stay unchanged.
    const protectedCount=Math.min(prefix.length,originalStopIndex);
    const fixedPrefix=built.items.slice(0,protectedCount);
    const middle=balancedSpinSlots(visualBase,originalStopIndex-protectedCount,`${spinRoundId}:spin`,fixedPrefix[fixedPrefix.length-1]?.accountId,built.items[originalStopIndex].accountId);
    const tail=balancedSpinSlots(visualBase,built.items.length-originalStopIndex-1,`${spinRoundId}:tail`,built.items[originalStopIndex].accountId);
    // Prepend the three previous tiles so reversing never exposes a blank strip.
    const pullbackSource=oldBase.length?oldBase:base;
    const pullbackPrefix=Array.from({length:WHEEL_PULLBACK_TILES},(_,i)=>{
      const index=(oldBase.length?carry.index:0)-WHEEL_PULLBACK_TILES+i;
      return pullbackSource[((index%pullbackSource.length)+pullbackSource.length)%pullbackSource.length];
    });
    const reel=[...pullbackPrefix,...fixedPrefix,...middle,landingTile,...tail].map((it,i)=>({...it,key:`${it.key}__visual_${i}`}));
    const generation=++spinGeneration.current;
    activeSpinRoundRef.current=spinRoundId;
    stopSlowSpin();clearWheelResultTimer();
    cancelWinnerFx();
    compactedResultRoundRef.current=spinRoundId;
    wheelLandingPhaseRef.current="idle";
    wheelModeRef.current="SPIN";setWheelMode("SPIN");setSpinningRound(roundPaid);setWheelRoundId(spinRoundId);setWheelTitleRight("Waiting...");setLaunchStage("pullback");setWheelHighlightAccount("");
    const prize = biLamports(roundPaid.prize_lamports);
    // Round the actual gross payout / total stake ratio to two decimals.
    pendingWinnerFxRef.current={roundId:spinRoundId,accountId:winner,
      winnerStakeLamports:wager?.toString() ?? null,
      targetX:wager !== null && prize > 0n ? Number((prize*100n+wager/2n)/wager)/100 : 1};
    setWheelStopIndex(stopIndex);wheelStopIndexRef.current=stopIndex;
    setWheelReel(reel);wheelReelRef.current=reel;
    const initialTranslate=(oldBase.length?carry.offset:0)-WHEEL_PULLBACK_TILES*step;
    setWheelTransition("none");setWheelTranslate(initialTranslate);
    const current=()=>stillCurrent()&&spinGeneration.current===generation&&wheelModeRef.current==="SPIN";
    const profile=landingProfile(spinRoundId);
    if(JP_DEBUG)console.info("[DRIPZ jackpot] settled result observed",{round:spinRoundId,settledAt:roundPaid.settled_at_ms,requestSlot:roundPaid.request_slot,observedAt:new Date().toISOString(),observedLagMs:Date.now()-Number(roundPaid.settled_at_ms||0)});
    const advance=()=>{if(current())finishSpinRef.current(true);};
    if(spinWatchdog.current)clearTimeout(spinWatchdog.current);
    // A backgrounded tab can suppress requestAnimationFrame; recover to center.
    spinWatchdog.current=setTimeout(()=>{if(!current())return;wheelLandingPhaseRef.current="snap";advance();},profile.duration+SNAP_MS+WHEEL_PULLBACK_MS+WHEEL_WAIT_POP_MS+1600);
    spinFrameRef.current=requestAnimationFrame(()=>{
      spinFrameRef.current=requestAnimationFrame(()=>{
        spinFrameRef.current=null;if(!current())return;
        const strip=wheelWrapRef.current?.querySelector(".jpWheelReel") as HTMLElement|null;
        if(strip)void strip.offsetWidth; // commit the carried position before transitioning
        wheelFinalTranslateRef.current=translateToCenter(stopIndex,wrapWidthPx());
        if(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches){wheelLandingPhaseRef.current="snap";advance();return;}
        // Hold the waiting pill, reverse exactly three measured tile steps,
        // pop the pill, then launch the original authenticated landing animation.
        setWheelTransition(`transform ${WHEEL_PULLBACK_MS}ms cubic-bezier(.25,.20,.75,.80)`);
        setWheelTranslate(initialTranslate+WHEEL_PULLBACK_TILES*step);
        if(spinWatchdog.current)clearTimeout(spinWatchdog.current);
        spinWatchdog.current=setTimeout(()=>{
          if(!current())return;
          setLaunchStage("pop");
          playSound("jpStarting");
          spinWatchdog.current=setTimeout(()=>{
            if(!current())return;
            setLaunchStage("idle");setWheelTitleRight("Spinning");
            const offset=getWheelMetrics().itemW*profile.edgeFraction;
            const edge=translateToTilePoint(stopIndex,wrapWidthPx(),offset);
            wheelLandingPhaseRef.current="overshoot";
            spinPhaseUntil.current=performance.now()+profile.duration;
            setWheelTransition(`transform ${profile.duration}ms ${profile.easing}`);
            setWheelTranslate(edge);
            spinWatchdog.current=setTimeout(advance,profile.duration+350);
          },WHEEL_WAIT_POP_MS);
        },WHEEL_PULLBACK_MS);
      });
    });
  }

  // ✅ MOBILE FIX:
  // After the wheel stops, the reel can be thousands of nodes.
  // On mobile Safari, rapid state updates (multiplier anim) can cause the whole strip to "disappear".
  // We compact the reel to a small window around the stop index (only visible area) BEFORE winner FX begins.
  function compactReelForResult(roundId: string) {
    const rid = String(roundId || "");
    if (!rid) return;

    // already compacted for this round
    if (compactedResultRoundRef.current === rid) return;

    const reel = wheelReelRef.current || [];
    const stop = wheelStopIndexRef.current;

    if (!Array.isArray(reel) || reel.length < 1) return;
    if (!Number.isFinite(stop) || stop < 0 || stop >= reel.length) return;

    // window size: keep enough tiles so the row still feels "full" in the viewport
    const wrapW = wrapWidthPx();
    const compactMetrics = getWheelMetrics();
    const visibleTiles = Math.ceil(wrapW / Math.max(1, compactMetrics.step)) + 6; // + buffer
    const PRE = Math.max(10, Math.min(40, Math.floor(visibleTiles * 0.6)));
    const POST = Math.max(10, Math.min(40, visibleTiles));

    const start = Math.max(0, stop - PRE);
    const end = Math.min(reel.length - 1, stop + POST);

    const slice = reel.slice(start, end + 1);

    // if slice is still huge, don’t bother (shouldn't happen)
    if (slice.length > 220) return;

    const newStop = stop - start;

    compactedResultRoundRef.current = rid;

    // freeze + re-center with the compact slice
    setWheelTransition("none");
    setWheelReel(slice);
    setWheelStopIndex(newStop);

    // keep the winner centered after compaction. Set an immediate approximation,
    // then re-measure on the next frame after the compact slice is rendered.
    const immediateTranslate = translateToTilePoint(newStop, wrapW, 0);
    wheelFinalTranslateRef.current = immediateTranslate;
    setWheelTranslate(immediateTranslate);

    if(compactFrameRef.current!==null)cancelAnimationFrame(compactFrameRef.current);
    compactFrameRef.current=requestAnimationFrame(() => {
      compactFrameRef.current=null;if(!mounted.current)return;
      const exactWrapW = wrapWidthPx();
      const exactTranslate = translateToCenter(newStop, exactWrapW);
      wheelFinalTranslateRef.current = exactTranslate;
      setWheelTransition("none");
      setWheelTranslate(exactTranslate);
    });
  }

  function onWheelTransitionEnd(force=false) {
  if (wheelMode === "SLOW" && slowStepPendingRef.current) {
    slowStepPendingRef.current = false;

    setWheelTransition("none");
    setWheelTranslate(0);

    if (slowSpinTimerRef.current) clearTimeout(slowSpinTimerRef.current);
    slowSpinTimerRef.current = setTimeout(() => {
      doSlowStep();
    }, WHEEL_SLOW_GAP_MS);

    return;
  }

  if (wheelModeRef.current !== "SPIN") return;
  if(!force&&performance.now()<spinPhaseUntil.current-90)return;

  // First transition ends on the intentional overshoot. Do NOT settle the round yet.
  // Snap back to the exact centered winner tile, then let the second transition finish.
  if (wheelLandingPhaseRef.current === "overshoot") {
    wheelLandingPhaseRef.current = "snap";
    wheelFinalTranslateRef.current=translateToCenter(wheelStopIndexRef.current,wrapWidthPx());
    spinPhaseUntil.current=performance.now()+SNAP_MS;
    setWheelTransition(`transform ${SNAP_MS}ms cubic-bezier(.20,.75,.25,1)`);
    setWheelTranslate(wheelFinalTranslateRef.current);
    if(spinWatchdog.current)clearTimeout(spinWatchdog.current);
    spinWatchdog.current=setTimeout(()=>finishSpinRef.current(true),SNAP_MS+300);
    return;
  }

  if (wheelLandingPhaseRef.current !== "snap") return;
  wheelLandingPhaseRef.current = "idle";
  if(spinWatchdog.current)clearTimeout(spinWatchdog.current);
  spinWatchdog.current=null;
  wheelModeRef.current="RESULT";

  const finishedRoundId = activeSpinRoundRef.current || wheelRoundId;
  wheelFinalTranslateRef.current=translateToCenter(wheelStopIndexRef.current,wrapWidthPx());

  setWheelTransition("none");
  setWheelTranslate(wheelFinalTranslateRef.current);
  setWheelMode("RESULT");
  setLaunchStage("idle");
  setWheelTitleRight("Winner");
  playSound("jpLanding");

  // ✅ compact huge reel before winner FX (prevents mobile Safari "tiles disappear")
  compactedResultRoundRef.current=finishedRoundId;

  // ✅ Now that the spinner has actually finished, reveal/update the side cards.
  const paidUiRound = pendingPaidUiAfterSpinRef.current;
  if (paidUiRound && String(paidUiRound.id || "") === String(finishedRoundId || "")) {
    pendingPaidUiAfterSpinRef.current = null;
    applyPaidRoundUiAfterSpin(paidUiRound);
  }


  // ✅ REPLACE your immediate win popup block with this delayed block:
  const MULT_DUR_MS = reducedMotion ? 0 : NEON_FX_MS; // slam + count + final burst
  const AFTER_MS = 120;     // optional small beat after it finishes

  if(winPopupTimerRef.current!==null)clearTimeout(winPopupTimerRef.current);
  const popupGeneration=spinGeneration.current;
  winPopupTimerRef.current=setTimeout(() => {
    winPopupTimerRef.current=null;if(!mounted.current||popupGeneration!==spinGeneration.current)return;
    // ✅ re-check conditions before showing (important)
    const pending = pendingWinAfterSpinRef.current;
    if (!pending) return;
    if (!walletNow.current) return;
    if (pending.winner !== walletNow.current) return;
    if (wheelModeRef.current !== "RESULT") return; // don't show if wheel reset
    if (lastShownWinRoundIdRef.current === pending.roundId) return;
    if (dismissedWinRoundIdRef.current === pending.roundId) return;

    lastShownWinRoundIdRef.current = pending.roundId;
    setWinRoundId(pending.roundId);
    setWinPrizeLamports(pending.prizeLamports);
    setWinWinner(pending.winner);
    setWinOpen(true);
    playSound("jpWinner");

    // (optional) move your bonus fetch block here if you want it delayed too

    pendingWinAfterSpinRef.current = null;
  }, reducedMotion ? 0 : MULT_DUR_MS + AFTER_MS);

  // ❌ IMPORTANT:
  // Delete/REMOVE the old immediate block below (the one that calls setWinOpen(true) right away)
  // and remove `pendingWinAfterSpinRef.current = null;` from outside the timeout.

  clearWheelResultTimer();
  wheelResultTimeoutRef.current = setTimeout(() => {
    setWheelReel([]);
    setWheelTranslate(0);
    setWheelTransition("none");
    wheelModeRef.current="ACTIVE";
    setWheelMode("ACTIVE");
    setSpinningRound(null);
    activeSpinRoundRef.current="";
    setWheelTitleRight("");
    setWheelHighlightAccount("");
    setWheelStopIndex(-1);
    cancelWinnerFx();
    compactedResultRoundRef.current = "";
    wheelLandingPhaseRef.current = "idle";
    wheelFinalTranslateRef.current = 0;

    idleRoundRef.current="";
    setWheelList([]);
    setWheelSlowList([]);

    if (finishedRoundId) {
      entriesCacheRef.current.delete(finishedRoundId);
      entriesUiCacheRef.current.delete(finishedRoundId);
      entriesFullUiCacheRef.current.delete(finishedRoundId);
    }

    if (!roundRef.current && !resultPresentationPending()) {setTicketRoundId("");setEntryTicketCount("0");setEntriesBoxUi([]);}
    showWheelForActiveRound().catch(() => {});
  }, Math.max(WHEEL_RESET_MS, MULT_DUR_MS + AFTER_MS));
}

  finishSpinRef.current = onWheelTransitionEnd;

  // ✅ Start winner multiplier FX only AFTER reel is compacted (mobile-safe).
  // This avoids re-rendering thousands of nodes while the multiplier counts up.
  useEffect(() => {
    if (wheelMode !== "RESULT") return;
    if (winnerFxActive) return;

    const fx = pendingWinnerFxRef.current;
    if (!fx) return;

    // wait until we've compacted (or already small)
    if ((wheelReel || []).length > 240) return;

    // run once per round
    if (fx.roundId && compactedResultRoundRef.current !== fx.roundId) return;

    startWinnerMultiplierFx(fx.accountId, fx.targetX, Boolean(fx.winnerStakeLamports && biLamports(spinningRound?.prize_lamports)>0n));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wheelMode, winnerFxActive, wheelReel.length]);

  function doSlowStep() {
    if (wheelMode !== "SLOW") return;
    if (slowStepPendingRef.current) return;

    slowStepPendingRef.current = true;
    setWheelTransition(`transform ${WHEEL_SLOW_STEP_MS}ms linear`);
    setWheelTranslate(-WHEEL_STEP);
  }

  function startSlowSpin() {
    if (slowSpinTimerRef.current) {
      clearTimeout(slowSpinTimerRef.current);
      slowSpinTimerRef.current = null;
    }
    slowStepPendingRef.current = false;
    setWheelTransition("none");
    setWheelTranslate(0);
  }

  function closeWinModal() {
    playJackpotClick();
    setWinOpen(false);
    if (walletAddress && winRoundId) {
      const key = winDismissKey(walletAddress);
      safeSetLocalStorage(key, winRoundId);
      dismissedWinRoundIdRef.current = winRoundId;
    }
  }

  function addAmount(add: number) {
    playJackpotClick();
    try {
      const current=parseWagerLamports(amountSol || "0",true);
      setAmountSol(formatWagerLamports(current+parseWagerLamports(String(add))));
    } catch(e){reportJackpotUiError(e instanceof Error?e.message:"Invalid SOL amount.");}
  }

  async function refreshAll({showErrors}:{showErrors:boolean}) {
    if(refreshBusy.current){refreshQueued.current=true;return;}refreshBusy.current=true;
    try {
      const snapshot=await jackpotSnapshot(connection);
      if(!stillCurrent())return;
      const rr=snapshot.round as Round|null, ridBig=BigInt(snapshot.id);
      const p=snapshot.paused;
      const health={connection,id:rr?.id??"",at:Date.now(),paused:p};
      roundHealthRef.current=health;setRoundHealth(health);
      // Keep the last known round while the keeper is between lobbies, but disable bets.
      const previous=roundRef.current;
      const prevId=ridBig>1n?(ridBig-1n).toString():"0";
      previousWanted.current=prevId;
      if (previous && previous.id !== rr?.id) setRolloverStatsRound(previous);
      // Confirmed entry count only: no optimistic, historical or rollover sounds.
      if (!document.hidden && rr && previous?.id === rr.id && rr.status === "OPEN" && Number(rr.entries_count) > Number(previous.entries_count)) playSound("jpEntry");
      roundRef.current=rr;setRound(rr);setPaused(!!p);
      // A missing lobby during rollover must not erase the last round's tickets.
      // The next publish (or result reset) replaces the snapshot instead.
      if(resolved(rr))observeSettled(rr);
      if(rr && (ticketLogsDirty.current || previous?.id!==rr.id || previous?.entries_count!==rr.entries_count || previous?.total_pot_lamports!==rr.total_pot_lamports)){
        ticketLogsDirty.current=false;void showWheelForActiveRound();
      }
      void refreshPrevious(prevId,ridBig);
      // Keep history on a low-priority path, away from the wager/settlement window.
      const deadline=timestampToMs(rr?.ends_at_ms||"0");
      if(!entryStartedAt.current && rr?.status==="OPEN" && (deadline===0||deadline-Date.now()>20000))void refreshHistory();
    }catch(e:any){if(stillCurrent()){roundHealthRef.current=null;setRoundHealth(null);if(showErrors)notify.error(e?.message ? String(e.message) : "Refresh failed");}}
    finally{
      refreshBusy.current=false;
      if(refreshQueued.current){refreshQueued.current=false;if(stillCurrent())scheduleLiveRefresh();else if(mounted.current)void refreshLatestRef.current();}
    }
  }
  // Both confirmed subscriptions and polling share the same one-shot reveal path.
  function observeSettled(pr:Round){
    if(!resolved(pr)||initialLoadRef.current||!pr.winner)return;
        rememberResult(pr);
        // Warm identity during the spin without revealing the new winner.
        void getProfile(pr.winner); void getLevelFromXp(pr.winner);
        if(pendingPaidUiAfterSpinRef.current?.id===pr.id&&pr.paid)pendingPaidUiAfterSpinRef.current=pr;
        if(BigInt(pr.id)<=visibleThrough.current){updateWinnerCards();}
        else if(pr.id!==lastSpunRoundIdRef.current && wheelModeRef.current!=="SPIN" && wheelModeRef.current!=="RESULT"){
          lastSpunRoundIdRef.current=pr.id;lastSeenPaidRoundIdRef.current=pr.id;
          pendingPaidUiAfterSpinRef.current=pr;
          pendingWinAfterSpinRef.current=pr.winner===walletNow.current&&safeGetLocalStorage(winDismissKey(walletNow.current))!==pr.id?{roundId:pr.id,winner:pr.winner!,prizeLamports:pr.prize_lamports!}:null;
          void startWinnerSpin(pr).catch(()=>{pendingPaidUiAfterSpinRef.current=null;applyPaidRoundUiAfterSpin(pr);wheelModeRef.current="ACTIVE";setWheelMode("ACTIVE");setSpinningRound(null);setLaunchStage("idle");void showWheelForActiveRound();});
        }
  }
  confirmedResultRef.current=(pr)=>{
    // Ignore stale subscriptions after a lobby changes; polling recovers missed rounds.
    if(initialLoadRef.current||(roundRef.current?.id!==pr.id&&previousWanted.current!==pr.id))return;
    observeSettled(pr);
  };
  async function refreshPrevious(prevId:string,ridBig:bigint){
    if(previousBusy.current)return;
    const prior=previousSnapshot.current;
    const last=lastPreviousCheck.current;
    const gap=prior?.id===prevId && (prior.paid||prior.status==="CANCELLED")?15000:prior?.id===prevId&&resolved(prior)?6000:1500;
    // A known settled result can still need its deferred animation after the old reel resets.
    const deferred=prior?.id===prevId&&resolved(prior)&&BigInt(prior.id)>visibleThrough.current&&wheelModeRef.current!=="SPIN"&&wheelModeRef.current!=="RESULT";
    if(!deferred&&last.id===prevId&&Date.now()-last.at<gap)return;
    previousBusy.current=true;lastPreviousCheck.current={id:prevId,at:Date.now()};
    try{
      const retained=roundRows.current.get(prevId);
      let pr:Round|null=prevId==="0"?null:retained?.paid?retained:deferred?prior:await gameView({programId:JACKPOT_PROGRAM_ID,method:"get_round",args:{round_id:prevId}}) as Round|null;
      if(!stillCurrent()||previousWanted.current!==prevId)return;
      previousSnapshot.current=pr;
      // If several rounds passed while the tab was offline, the history scan recovers them.
      if(initialLoadRef.current){
        visibleThrough.current=ridBig>0n?ridBig-1n:0n;
        if(resolved(pr)){lastSeenPaidRoundIdRef.current=pr.id;lastSpunRoundIdRef.current=pr.id;applyPaidRoundUiAfterSpin(pr);}
        initialLoadRef.current=false;
        void showWheelForActiveRound();
      }else if(resolved(pr)){
        observeSettled(pr);
      }else if(pr?.status==="CANCELLED" && !pendingPaidUiAfterSpinRef.current){visibleThrough.current=BigInt(pr.id)>visibleThrough.current?BigInt(pr.id):visibleThrough.current;void showWheelForActiveRound();}
      else if(!pr && prevId!=="0" && !pendingPaidUiAfterSpinRef.current && wheelModeRef.current!=="SPIN" && wheelModeRef.current!=="RESULT") {
        // A successful history lookup with no adjacent record cannot fabricate a winner.
        // Allow the fresh active lobby to proceed; historical proof stays on Verify.
        if(BigInt(prevId)>visibleThrough.current)visibleThrough.current=BigInt(prevId);
        void showWheelForActiveRound();
      }
    }catch(e){if(JP_DEBUG)console.debug("[DRIPZ jackpot] previous round retry",e);}
    finally{previousBusy.current=false;}
  }
  refreshLatestRef.current=()=>refreshAll({showErrors:false});
  function scheduleLiveRefresh(){
    if(document.hidden||!stillCurrent()||refreshEventTimer.current!==null)return;
    refreshEventTimer.current=setTimeout(()=>{
      refreshEventTimer.current=null;
      if(refreshBusy.current){refreshQueued.current=true;return;}
      invalidateJackpot(connection,true);
      void refreshLatestRef.current();
    },250);
  }


  function reportJackpotUiError(message: string) {
    notify.error(message);
    // Unlock may still be pending on the first interaction.
    const started = performance.now();
    void unlockAudio().then(() => {
      if (performance.now() - started < 150) playSound("uiError");
    });
  }

  async function onEnter() {
    playJackpotClick();
    if (resultPresentationPending()) return reportJackpotUiError("Wait for the previous round’s spin and result to finish.");
    if (!walletAddress) return reportJackpotUiError("Connect your wallet to enter.");
    if(txLock.current||pendingSubmission(walletAddress)||submissionInFlight(walletAddress))return reportJackpotUiError("A transaction is in progress or needs review.");
    if(!hasPrice)return reportJackpotUiError("A configured Pyth SOL/USD price is required.");
    const current=roundRef.current;
    const issue=roundWagerProblem(current,roundHealthRef.current,Date.now());
    if(issue||!current||current.id!==round?.id)return reportJackpotUiError(issue||"Round changed. Refresh before wagering.");
    // Amount errors must be notifications after a click, not disabled buttons.
    // Use this round's exact lamport bounds captured from its program-owned account.
    let depositLamports: string;
    try {
      const amount=parseWagerLamports(amountSol,true);
      if (!/^\d+$/.test(current.min_entry_lamports) ||
          !current.max_entry_lamports || !/^\d+$/.test(current.max_entry_lamports))
        throw Error("Wager limits are unavailable. Refresh before wagering.");
      assertWagerBounds(amount,BigInt(current.min_entry_lamports),BigInt(current.max_entry_lamports));
      // Validate the bounds first, even when the wallet cannot afford the amount.
      if(walletBalance.wallet===walletAddress&&walletBalance.rpc===connection.rpcEndpoint&&amount>BigInt(walletBalance.lamports))
        throw Error("Insufficient SOL balance.");
      depositLamports=amount.toString();
    } catch(e) {
      return reportJackpotUiError(e instanceof Error?e.message:"Invalid SOL amount.");
    }
    txLock.current=true;
    try {
      setTxBusy("enter");
      entryStartedAt.current=performance.now();

      const entrySignature = await gameCall({
        programId: JACKPOT_PROGRAM_ID,
        method: "enter",
        args: { round_id: current.id },
        lamports: depositLamports,
      });

      if(!stillCurrent()||walletNow.current!==walletAddress)return;
      notify.success(`Bet confirmed: ${formatWagerLamports(BigInt(depositLamports))} SOL.`);
      // Confirmed entry audio is handled by refreshAll; avoid duplicate success feedback.

      if (round?.round_address && round.round_creator) {
        const enteredRound = round;
        // The first entrant can miss the subscription event while mounting the lobby.
        // Recover the confirmed transaction's own logs without delaying balance refresh.
        void (async()=>{
          for (let attempt=0;attempt<3&&stillCurrent();attempt++) {
            try {
              const tx=await connection.getTransaction(entrySignature,{commitment:"confirmed",maxSupportedTransactionVersion:0});
              if(!stillCurrent())return;
              if(tx?.meta && !tx.meta.err && tx.meta.logMessages){
                recordJackpotLogs(connection,new PublicKey(enteredRound.round_address!),new PublicKey(enteredRound.round_creator!),BigInt(enteredRound.id)-1n,entrySignature,tx.meta.logMessages);
                ticketLogsDirty.current=true;scheduleLiveRefresh();return;
              }
            } catch {/* history retry remains available */}
            await new Promise(resolve=>setTimeout(resolve,400));
          }
        })();
      }
      if (round?.id) {
        entriesUiCacheRef.current.delete(round.id);
        entriesFullUiCacheRef.current.delete(round.id);
      }

      // Read the actual confirmed wallet balance independently of round/history reads.
      void refreshBalanceRef.current();
      // Confirmation is authoritative. Refresh the active PDA immediately;
      // do not wait for the periodic poll or historical ticket recovery.
      void refreshLatestRef.current();
    } catch (e: any) {
      if(stillCurrent()&&walletNow.current===walletAddress)reportJackpotUiError(e?.message ? String(e.message) : "Enter failed");
    } finally {
      entryStartedAt.current=null;
      txLock.current=false;
      if(mounted.current)setTxBusy("");
    }
  }

  /* ---------------------------
   * timers / init
   * --------------------------- */
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  async function reviewPending() {
    if(!walletAddress||checkingPending)return;
    setCheckingPending(true);
    try{
      const result=await checkPendingSubmission(connection,walletAddress);
      if(!stillCurrent()||walletNow.current!==walletAddress)return;
      if(result==="confirmed"){notify.success("Transaction confirmed.");invalidateJackpot(connection);invalidateRounds(connection);lastPreviousCheck.current={id:"",at:0};void refreshBalanceRef.current();void refreshLatestRef.current();}
      else if(result==="failed"){notify.error("Transaction failed on-chain.");void refreshLatestRef.current();}
      else if(result==="pending")notify.error("Confirmation is still unavailable. Check your wallet history.");
    }catch{notify.error("Unable to check transaction status. Try again.");}
    finally{if(mounted.current)setCheckingPending(false);}
  }
  function dismissPending() {
    if(!walletAddress||!window.confirm("Only continue if you have checked your wallet history. This does not prove the previous transaction failed and will allow a new transaction."))return;
    try{acknowledgePendingSubmission(walletAddress);void refreshLatestRef.current();}catch(e){reportJackpotUiError(String(e));}
  }

  // Critical round polling is fast near the deadline; slow auxiliary reads are separate.
  useEffect(()=>{
    let alive=true,busy=false;let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      if(!alive||busy)return;busy=true;clearTimeout(timer);
      try{await refreshAll({showErrors:false});}finally{busy=false;}
      if(!alive)return;
      const r=roundRef.current,deadline=timestampToMs(r?.ends_at_ms||"0");
      const fast=!r||r.status==="LOCKED"||(deadline>0&&deadline-Date.now()<12000);
      timer=setTimeout(poll,document.hidden?30000:fast?2000:Math.min(POLL_MS,5000));
    }
    const resume=()=>{if(!document.hidden){invalidateJackpot(connection,true);void poll();}};
    document.addEventListener("visibilitychange",resume);
    void poll();return()=>{alive=false;clearTimeout(timer);document.removeEventListener("visibilitychange",resume);};
  },[gameView,connection]);
  useEffect(()=>{
    let alive=true,busy=false;let timer:ReturnType<typeof setTimeout>;
    async function auxiliary(){
      if(!alive||busy)return;busy=true;clearTimeout(timer);
      try{
        if(!document.hidden){
          const v=await gameView({programId:JACKPOT_PROGRAM_ID,method:"get_cumulative_jackpots"});
          if(alive&&v){const c=v as CumulativeJackpotsView;setCumJp1Lamports(c.jp1_pool_lamports);setCumJp2Lamports(c.jp2_pool_lamports);setCumJp1Odds(c.jp1_odds);setCumJp2Odds(c.jp2_odds);}
        }
      }catch{/* retry without replacing the last values */}
      finally{busy=false;if(alive)timer=setTimeout(auxiliary,document.hidden?60000:POLL_MS);}
    }
    const resume=()=>{if(!document.hidden)void auxiliary();};
    document.addEventListener("visibilitychange",resume);
    void auxiliary();return()=>{alive=false;clearTimeout(timer);document.removeEventListener("visibilitychange",resume);};
  },[gameView,connection]);
  // Wallet balance updates are independent of jackpot pool polling. Older RPC
  // responses cannot overwrite a newer account notification or a switched wallet.
  useEffect(() => {
    if (!walletAddress) {
      refreshBalanceRef.current = async () => {};
      setWalletBalance({ wallet: "", rpc: connection.rpcEndpoint, lamports: "0" });
      return;
    }
    const wallet = walletAddress;
    const rpc = connection.rpcEndpoint;
    const key = new PublicKey(wallet);
    let alive = true;
    let latestSlot = -1;
    let revision = 0;
    let subscription: number | undefined;
    const accept = (lamports: number, slot: number) => {
      if (!alive || walletNow.current !== wallet || slot < latestSlot) return;
      if (!Number.isSafeInteger(lamports) || lamports < 0) return;
      latestSlot = slot;
      revision++;
      setWalletBalance({ wallet, rpc, lamports: String(lamports) });
    };
    let balanceBusy=false;
    const refresh = async () => {
      if(balanceBusy||!alive)return;balanceBusy=true;
      const startedRevision = revision;
      try {
        const result = await connection.getBalanceAndContext(key, "confirmed");
        if (result.context.slot === latestSlot && revision !== startedRevision) return;
        accept(result.value, result.context.slot);
      } catch { /* Retain the last confirmed balance; retry on the next poll. */ } finally{balanceBusy=false;}
    };
    refreshBalanceRef.current = refresh;
    try {
      subscription = connection.onAccountChange(key, (info, context) => {
        accept(info.lamports, context.slot);
      }, "confirmed");
    } catch { /* Independent RPC polling remains available. */ }
    void refresh();
    const resume=()=>{if(!document.hidden)void refresh();};
    document.addEventListener("visibilitychange",resume);
    const timer = window.setInterval(() => {if(!document.hidden)void refresh();}, 10000);
    return () => {
      alive = false;
      window.clearInterval(timer);document.removeEventListener("visibilitychange",resume);
      if (refreshBalanceRef.current === refresh) refreshBalanceRef.current = async () => {};
      if (subscription !== undefined) void connection.removeAccountChangeListener(subscription).catch(() => {});
    };
  }, [connection, walletAddress]);
  useEffect(()=>{const id=setInterval(()=>{if(!document.hidden){setTicketTick(v=>v+1);updateWinnerCards();}},15000);return()=>clearInterval(id);},[]);
  useEffect(()=>{void showWheelForActiveRound();},[ticketTick]);
  // Retry independently of round changes and keep the settled reel immutable.
  const entriesNeedRecovery=entriesBoxUi.some(e=>e.aggregate);
  useEffect(()=>{
    if(!ticketRoundId || !entriesNeedRecovery)return;
    let alive=true,busy=false;
    const rid=ticketRoundId,expected=Number(entryTicketCount);
    async function retry(){
      if(document.hidden||!alive||busy||entryStartedAt.current||!Number.isSafeInteger(expected)||expected<=0)return;
      busy=true;
      try {
        if(roundRef.current?.id===rid && !resultPresentationPending()){
          await showWheelForActiveRound();return;
        }
        // Recover only the displayed ledger, never change an in-flight landing.
        const rows=await fetchEntriesForRound(rid,expected);
        if(!alive||rows.length!==expected||rows.some(e=>e.aggregate||e.round_id!==rid))return;
        const pot=rows.reduce((sum,e)=>sum+BigInt(e.amount_lamports),0n).toString();
        const ui=ticketUi(rows,pot);
        setEntriesBoxUi(old=>old.some(e=>e.aggregate)&&old.every(e=>e.key.startsWith(`${rid}_`))&&old.reduce((sum,e)=>sum+BigInt(e.amountLamports),0n).toString()===pot?ui:old);
        void hydrateProfiles(ui).then(hydrated=>{if(alive)setEntriesBoxUi(old=>old.map(item=>hydrated.find(h=>h.key===item.key)??item));}).catch(()=>{});
      }catch{/* retain verified totals and retry */}finally{busy=false;}
    }
    const timer=window.setInterval(()=>void retry(),5000);
    void retry();return()=>{alive=false;window.clearInterval(timer);};
  },[ticketRoundId,entryTicketCount,entriesNeedRecovery,gameView]);
  // Websocket is an optimization; missed or disconnected events are recovered via RPC history.
  useEffect(()=>{
    if(!round?.round_address || !round.round_creator)return;
    let sub:number|undefined;
    try {
      const key=new PublicKey(round.round_address), creator=new PublicKey(round.round_creator), nonce=BigInt(round.id)-1n;
      sub=connection.onLogs(key,event=>{
        if(event.err)return;
        if(recordJackpotLogs(connection,key,creator,nonce,event.signature,event.logs)>0){ticketLogsDirty.current=true;scheduleLiveRefresh();}
      },"confirmed");
    } catch {/* polling fallback remains active */}
    return()=>{if(sub!==undefined)void connection.removeOnLogsListener(sub).catch(()=>{});};
  },[connection,round?.id,round?.round_address,round?.round_creator]);
  useEffect(()=>{
    const ids:number[]=[];let alive=true;
    try {ids.push(connection.onAccountChange(pda(GAMES,"config"),()=>{if(alive)scheduleLiveRefresh();},"confirmed"));}catch{}
    if(round?.round_address)try {
      const key=new PublicKey(round.round_address), expectedId=round.id;
      ids.push(connection.onAccountChange(key,(info)=>{
        if(!alive)return;
        try {
          const result=confirmedJackpotResult(connection,key,info);
          if(result?.id===expectedId)confirmedResultRef.current(result as Round);
        }catch{/* normal RPC polling remains authoritative fallback */}
        scheduleLiveRefresh();
      },"confirmed"));
    }catch{}
    return()=>{alive=false;for(const id of ids)void connection.removeAccountChangeListener(id).catch(()=>{});};
  },[connection,round?.round_address,round?.id]);


  useEffect(() => {
    if (!walletAddress) {
      dismissedWinRoundIdRef.current = "";
      return;
    }
    dismissedWinRoundIdRef.current =
      safeGetLocalStorage(winDismissKey(walletAddress)) || "";
  }, [walletAddress]);

  useEffect(()=>{
    let alive=true,busy=false;let timer:ReturnType<typeof setTimeout>;
    async function update(){
      if(!alive||busy)return;busy=true;clearTimeout(timer);
      try{if(!document.hidden){const price=await sharedSolPrice(connection);if(alive)setPriceSnapshot({connection,price});}}
      catch{/* expiry of last valid observation is handled in render */}
      finally{busy=false;if(alive)timer=setTimeout(update,document.hidden?60000:30000);}
    }
    const resume=()=>{if(!document.hidden)void update();};
    document.addEventListener("visibilitychange",resume);void update();
    return()=>{alive=false;clearTimeout(timer);document.removeEventListener("visibilitychange",resume);};
  },[connection]);

  useEffect(() => {
    return () => {
      try {
        if (wheelResultTimeoutRef.current)
          clearTimeout(wheelResultTimeoutRef.current);
      } catch {}
      try {
        if (slowSpinTimerRef.current) clearTimeout(slowSpinTimerRef.current);
        if (spinWatchdog.current) clearTimeout(spinWatchdog.current);
        if(spinFrameRef.current!==null)cancelAnimationFrame(spinFrameRef.current);
        if(refreshEventTimer.current!==null)clearTimeout(refreshEventTimer.current);
        if(winnerFxRafRef.current!==null)cancelAnimationFrame(winnerFxRafRef.current);
        if(compactFrameRef.current!==null)cancelAnimationFrame(compactFrameRef.current);
        if(winPopupTimerRef.current!==null)clearTimeout(winPopupTimerRef.current);
        refreshEventTimer.current=null;winnerFxRafRef.current=null;compactFrameRef.current=null;winPopupTimerRef.current=null;
        spinGeneration.current++;
      } catch {}
    };
  }, []);

  /**
   * ✅ SPINNER FIX:
   * During OPEN rounds (WAITING/RUNNING/ENDED before payout),
   * slow-spin a MIXED list (tickets + waiting tiles sprinkled).
   *
   * ✅ FIXED: no animation-iteration updates, so no flashing.
   * We only rebuild when wheelList/entries_count changes (handled elsewhere).
   */
  useEffect(() => {
    if (wheelModeRef.current === "SPIN" || wheelModeRef.current === "RESULT") {
      stopSlowSpin();
      return;
    }

    const open =
      !!round &&
      (round.status === "OPEN" || round.status === "LOCKED") &&
      !paused &&
      (phase === "WAITING" || phase === "RUNNING" || phase === "ENDED");

    if (!open) {
      // A just-cleared active PDA is normal while a result is being read.
      if(!round && wheelModeRef.current==="SLOW" && BigInt(previousWanted.current)>visibleThrough.current)return;
      stopSlowSpin();
      if (wheelMode !== "ACTIVE") {wheelModeRef.current="ACTIVE";setWheelMode("ACTIVE");}
      setWheelTitleRight("");
      return;
    }

    // Always keep correct right title
    const nextTitle =
      phase === "WAITING" ? "" : phase === "ENDED" ? "" : "";
    if (wheelTitleRight !== nextTitle) setWheelTitleRight(nextTitle);

    if (wheelMode !== "SLOW") {
      wheelModeRef.current="SLOW";setWheelMode("SLOW");
      const rid=round?.id||"0";
      if(idleRoundRef.current!==rid){idleRoundRef.current=rid;setWheelSlowList(buildMixedSpinList([],rid));}
      startSlowSpin();
      return;
    }

    // no-op; list is stable now (no per-tile changes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round?.id, round?.status, paused, phase, wheelList, wheelMode]);



  const wheelDisplayList = useMemo(() => {
    if (wheelMode === "SLOW")
      return wheelSlowList.length ? wheelSlowList : buildMixedSpinList([],round?.id||"0");
    if (wheelList.length) return wheelList;
    return clampWheelBase([]);
  }, [wheelMode, wheelList, wheelSlowList, round?.id]);

  // Landing tile already displays the verified total before the reel moves.
  const wheelDisplayReel = wheelReel;
  const proofRound = spinningRound ? (wheelMode === "RESULT" && revealedRound?.id === spinningRound.id ? revealedRound : spinningRound) : round ?? revealedRound;
  const proofRevealed = !!proofRound && resolved(proofRound) && wheelMode !== "SPIN" && visibleThrough.current >= BigInt(proofRound.id);
  const shownEntries = entriesBoxUi;
  const proofPanel = (r: Round | null, reveal: boolean) => {
    const hybrid=isHybridVersion(r?.version);
    const fields: [string,string][] = [["Round",r?formatRoundBadge(r.id):"Waiting…"],["Protocol",hybrid?`Hybrid v${r?.version} · ORAO + drand Quicknet`:r?.version===5?"Legacy v5 · ORAO":"Unknown / waiting"],["Round account",r?.round_address||"Waiting…"],["Entry entropy hash",r?.entropy_hash_hex||"Waiting…"],["ORAO request seed",r?.request_seed_hex||"Waiting…"],["Request slot",r?.request_slot||"Waiting…"]];
    if(hybrid){
      fields.push(["Committed Quicknet round",r?.beacon_round||(r?.version===8?"Committed at on-chain betting freeze":"Waiting for two players")],["Beacon time (UTC)",r?.beacon_at_ms?new Date(Number(r.beacon_at_ms)).toISOString():"Not committed"],["On-chain proof state",r?.status==="CANCELLED"?"Cancelled":r?.status==="LOCKED"||resolved(r)?"Accepted by contract":r?.frozen?"Bets frozen · proof pending":"Not yet accepted"]);
    }
    fields.push([hybrid?"Combined randomness":"ORAO randomness",reveal?r?.randomness_hex||"Unavailable":"Waiting…"],["Drawn ticket (lamport index)",reveal?r?.ticket??"Unavailable":"Waiting…"],["Winner",reveal?r?.winner||"Unavailable":"Waiting…"],["Payout",reveal?(r?.paid?"Claimed":"Awaiting payout claim"):r?.status==="CANCELLED"?"Cancelled · refund may be available":"Waiting…"]);
    return <div className="jpProofFields">{fields.map(([label,value])=><div key={label} className="jpProofRow"><span>{label}</span><code>{value}</code></div>)}{proofOpen&&reveal&&r&&resolved(r)&&<RoundProofCheck key={`${r.round_address}-${r.randomness_hex}`} connection={connection} round={r}/>}</div>;
  };

  const wheelDisplayTransition = useMemo(
    () => wheelTransition,
    [wheelTransition]
  );
  const hybridStatusText=round&&isHybridVersion(round.version)&&phase==="ENDED"?(round.status==="LOCKED"?"Proof accepted · awaiting settlement…":round.version===8&&!round.frozen?(round.oracle_overdue_at_ms&&nowMs>=timestampToMs(round.oracle_overdue_at_ms)?"Uncommitted round expired · awaiting refund cancellation…":"Awaiting on-chain betting freeze…"):nowMs<timestampToMs(round.beacon_at_ms||"0")?`Betting closed · beacon in ~${Math.max(0,Math.ceil((timestampToMs(round.beacon_at_ms||"0")-nowMs)/1000))}s`:round.oracle_overdue_at_ms&&nowMs>=timestampToMs(round.oracle_overdue_at_ms)?"Oracle delayed · waiting for original proof (no matched timeout refund)":"Awaiting ORAO + drand proof verification…"):null;
  const wheelTitleRightMemo = wheelTitleRight || (phase === "ENDED" ? (round&&isHybridVersion(round.version)?(round.status==="LOCKED"?"Proof verified":"Hybrid proof pending"):round?.request_seed_hex ? "Oracle pending" : "Closing") : phase==="EXPIRED"?"Lobby expired":"");
  const settlingBlurActive = useMemo(
    () => phase === "ENDED" && wheelMode !== "SPIN" && wheelMode !== "RESULT",
    [phase, wheelMode]
  );

  const previousAudioPhase = useRef<{ id: string; phase: string } | null>(null);
  const roundAudioId = round?.id || "";
  // Follow the visible countdown, not a separate interval. Never replay missed ticks.
  const countdownTickRef = useRef<{ id: string; lastSecond: number } | null>(null);
  useEffect(() => {
    if (!roundAudioId) return;
    if (countdownTickRef.current?.id !== roundAudioId) {
      countdownTickRef.current = { id: roundAudioId, lastSecond: 11 };
    }
    if (phase !== "RUNNING" || wheelMode === "SPIN" || wheelMode === "RESULT") return;
    const match = /^(10|[1-9])s$/.exec(timeLabel);
    if (!match) return;
    const second = Number(match[1]);
    const tick = countdownTickRef.current;
    if (!tick || second >= tick.lastSecond) return;
    tick.lastSecond = second;
    if (!document.hidden) playSound("jpCountdownTick");
  }, [roundAudioId, phase, timeLabel, wheelMode]);
  useEffect(() => {
    const previous = previousAudioPhase.current;
    previousAudioPhase.current = { id: roundAudioId, phase };
    if (roundAudioId && previous?.id === roundAudioId && previous.phase === "RUNNING" && (phase === "ENDED" || phase === "PAID")) playSound("jpTimerEnd");
  }, [roundAudioId, phase]);
  useLayoutEffect(() => {
    if (!settlingBlurActive || !roundAudioId) return;
    const interval = window.setInterval(() => playSound("jpWaiting"), 2400);
    return () => window.clearInterval(interval);
  }, [settlingBlurActive, roundAudioId]);

  // ✅ CSS: existing CSS + NEW glow tiers (applies to BOTH wheel items + entry tiles)
  const css = useMemo(
    () => `
      /* Slot-style countdown digits; no layout, round timing or audio changes. */
      .jpRollingTimer {
        display: inline-flex;
        align-items: center;
        gap: .26em;
        white-space: nowrap;
        line-height: 1.15;
        font-variant-numeric: tabular-nums;
      }
      .jpTimerMinuteGroup, .jpTimerSecondGroup {
        display: inline-flex;
        align-items: center;
        white-space: nowrap;
      }
      .jpTimerDigit {
        display: inline-block;
        width: .65em;
        height: 1.15em;
        line-height: 1.15em;
        text-align: center;
        overflow: hidden;
      }
      .jpTimerDigitFace {
        display: block;
        width: 100%;
        height: 1.15em;
        line-height: 1.15em;
      }
      .jpTimerDigitReel {
        display: block;
        animation: jpTimerDigitRoll 340ms cubic-bezier(.22,.72,.25,1) both;
      }
      .jpTimerSuffix { line-height: 1.15; }
      @keyframes jpTimerDigitRoll {
        from { transform: translateY(0); }
        to { transform: translateY(-50%); }
      }
      @media (prefers-reduced-motion: reduce) {
        .jpTimerDigitReel {
          animation: none;
          transform: translateY(-50%);
        }
      }

      /* ✅ Smooth slow-spin (CSS marquee): move across full strip length (seamless with duplicated list) */
      @keyframes jpSlowMarquee {
        from { transform: translate3d(0px,0,0); }
        to   { transform: translate3d(var(--jpMarqueeDist),0,0); }
      }

      /* ✅ Rainbow glow animation */
      @keyframes jpRainbowShift { 0% { filter: hue-rotate(0deg); } 100% { filter: hue-rotate(360deg); } }

      /* ✅ Ticket glow tiers (used on .jpWheelItem and .jpEntryBox) */
      .jpGlowGray { border-color: rgba(156,163,175,.52) !important; box-shadow: 0 0 0 1px rgba(156,163,175,.10); }
      .jpGlowPink { border-color: rgba(244,114,182,.68) !important; box-shadow: 0 0 12px rgba(244,114,182,.20); }
      .jpGlowBlue { border-color: rgba(70, 140, 255, 0.40) !important; box-shadow: 0 0 0 1px rgba(70, 140, 255, 0.16), 0 0 14px rgba(70, 140, 255, 0.20); }
      .jpGlowPurple { border-color: rgba(170, 95, 255, 0.42) !important; box-shadow: 0 0 0 1px rgba(170, 95, 255, 0.16), 0 0 14px rgba(170, 95, 255, 0.22); }
      .jpGlowRed { border-color: rgba(255, 80, 100, 0.40) !important; box-shadow: 0 0 0 1px rgba(255, 80, 100, 0.14), 0 0 16px rgba(255, 80, 100, 0.20); }
      .jpGlowGold { border-color: rgba(255, 200, 70, 0.45) !important; box-shadow: 0 0 0 1px rgba(255, 200, 70, 0.16), 0 0 18px rgba(255, 200, 70, 0.20); }
      .jpGlowRainbow { border-color: rgba(255, 255, 255, 0.35) !important; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.10), 0 0 22px rgba(255, 255, 255, 0.16); position: relative; overflow: hidden; }
      .jpGlowRainbow::before {
        content: "";
        position: absolute;
        inset: -2px;
        background: linear-gradient(90deg, #ff4d4f, #ffcc00, #7CFFB2, #5b8cff, #b56cff, #ff4d4f);
        opacity: 0.55;
        filter: blur(10px);
        pointer-events: none;
        z-index: 0;
        animation: jpRainbowShift 4.8s linear infinite;
      }
      .jpGlowRainbow > * { position: relative; z-index: 1; }

      /* ✅ Entries: edge-only glow (no big rectangle aura) */
.jpEntryBox.jpGlowGray,
.jpEntryBox.jpGlowPink,
.jpEntryBox.jpGlowBlue,
.jpEntryBox.jpGlowPurple,
.jpEntryBox.jpGlowRed,
.jpEntryBox.jpGlowGold,
.jpEntryBox.jpGlowRainbow{
  /* kill the heavy glow from ticketGlowClass */
  box-shadow: none !important;

  /* keep a crisp outline + slight inner edge so it feels “lit” */
  box-shadow:
    inset 0 0 0 1px rgba(255,255,255,0.06) !important;
}

      .jpOuter {
        width: 100%;
        min-height: 100%;
        display: flex;
        justify-content: center;
        padding: 7px 12px 40px;
        box-sizing: border-box;
      }
      .jpInner {
        width: 100%;
        max-width: 920px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
      }

      .jpTopBar {
        width: 100%;
        max-width: 520px;
        border-radius: 18px;
        border: 1px solid #2d254b;
        background: #0c0c0c;
        padding: 12px 14px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        position: relative;
        overflow: hidden;
      }
      .jpTopBar::after {
        content: "";
        position: absolute;
        inset: 0;
        background: radial-gradient(circle at 10% 30%, rgba(103, 65, 255, 0.22), rgba(0, 0, 0, 0) 55%),
          radial-gradient(circle at 90% 80%, rgba(149, 122, 255, 0.18), rgba(0, 0, 0, 0) 60%);
        pointer-events: none;
      }
      .jpLeft { display: flex; align-items: center; gap: 12px; z-index: 1; }
      .jpTitleRow { display: flex; flex-direction: column; line-height: 1.1; }
      .jpTitle { font-size: 15px; font-weight: 900; letter-spacing: 0.3px; color: #fff; }
      .jpSub { font-size: 12px; opacity: 0.8; color: #cfc8ff; margin-top: 3px; }
      .jpRight { z-index: 1; display: flex; align-items: center; gap: 10px; }
      .jpBal {
        font-size: 12px;
        color: #cfc8ff;
        opacity: 0.9;
        padding: 7px 10px;
        border-radius: 12px;
        border: 1px solid rgba(149, 122, 255, 0.3);
        background: rgba(103, 65, 255, 0.06);
      }

      .jpPanel {
        width: 100%;
        max-width: 520px;
        border-radius: 20px;
        border: 1px solid #2d254b;
        background: #0c0c0c;
        position: relative;
        overflow: hidden;
      }
      .jpPanel::before {
        content: "";
        position: absolute;
        inset: -120px -120px auto -120px;
        height: 220px;
        background: radial-gradient(circle, rgba(103, 65, 255, 0.22), rgba(0, 0, 0, 0) 70%);
        pointer-events: none;
      }
      .jpPanelInner {
        padding: 16px 14px 14px;
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .jpControlsRow { width: 100%; display: flex; align-items: center; gap: 10px; }
      .jpInputWrap { flex: 1; display: flex; flex-direction: column; gap: 6px; }
      .jpInputLabel {
        font-size: 12px;
        color: #d8d2ff;
        opacity: 0.9;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .jpInputLabel span { opacity: 0.75; font-weight: 700; }
      .jpBalanceInGame {
        min-height: 22px;
        padding: 0 2px;
      }
      .jpBalanceValue {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        opacity: 1 !important;
        color: #fff;
        font-weight: 1000 !important;
        font-variant-numeric: tabular-nums;
      }
      .jpBalanceValue .jpSolInlineIcon {
        width: 15px;
        height: 15px;
      }
      .jpBetUsdText {
        opacity: 0.72 !important;
        color: #cfc8ff;
        font-size: 11px;
        font-weight: 850 !important;
      }
      .jpInputIconWrap {
        display: flex;
        align-items: center;
        gap: 10px;
        height: 44px;
        border-radius: 14px;
        border: 1px solid rgba(149, 122, 255, 0.28);
        background: rgba(103, 65, 255, 0.06);
        padding: 0 12px;
      }
      .jpInputIcon { width: 18px; height: 18px; opacity: 0.95; flex: 0 0 auto; }
      .jpInput {
        flex: 1;
        height: 44px;
        border: none;
        outline: none;
        background: transparent;
        color: #fff;
        font-weight: 900;
        font-size: 14px;
        letter-spacing: -0.1px;
      }

      .jpChipOuter {
        height: 44px;
        border-radius: 14px;
        border: 1px solid rgba(149, 122, 255, 0.25);
        background: rgba(103, 65, 255, 0.05);
        padding: 2px;
        box-sizing: border-box;
        display: inline-flex;
        width: fit-content;
        flex: 0 0 auto;
      }
      .jpChipInner {
        height: 100%;
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.35);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0;
      }
      .jpChipBtn {
        height: 38px;
        padding: 0 12px;
        border-radius: 12px;
        border: 1px solid rgba(149, 122, 255, 0.28);
        background: rgba(103, 65, 255, 0.27);
        color: #ffffffff;
        font-weight: 1000;
        cursor: pointer;
      }
      .jpChipBtn:disabled { opacity: 0.55; cursor: not-allowed; }

      .jpPlaceOuter {
        height: 44px;
        border-radius: 14px;
        border: 1px solid rgba(149, 122, 255, 0.25);
        background: rgba(103, 65, 255, 0.07);
        padding: 2px;
        box-sizing: border-box;
        display: inline-flex;
        width: fit-content;
        flex: 0 0 auto;
      }
      .jpPlaceInner {
        height: 100%;
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.35);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0;
      }
      .jpPlaceBtn {
        height: 38px;
        padding: 0 14px;
        border-radius: 12px;
        border: 1px solid rgba(149, 122, 255, 0.35);
        background: rgba(103, 65, 255, 0.52);
        color: #fff;
        font-weight: 1000;
        cursor: pointer;
        position: relative;
        overflow: hidden;
        white-space: nowrap;
      }
      .jpPlaceBtn:disabled { opacity: 0.55; cursor: not-allowed; }
      .jpPlaceGlow {
        content: "";
        position: absolute;
        inset: -40px -40px auto -40px;
        height: 120px;
        background: radial-gradient(circle, rgba(255, 255, 255, 0.22), rgba(0, 0, 0, 0) 70%);
        pointer-events: none;
        opacity: 0.45;
      }

      /* stats */
      .spStatsGrid {
        width: 100%;
        max-width: 520px;
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 10px;
        margin-top: 6px;
      }
      .spTile {
        border-radius: 14px;
        background: #0d0d0d;
        border: 1px solid #2d254b;
        position: relative;
        overflow: hidden;
        padding: 12px 14px;
      }

            /* ✅ Cumulative Jackpot pills (below Your Chance / Time Remaining) */
      .jpCumRow{
        width: 100%;
        max-width: 520px;
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
        margin-top: -2px; /* sits tight under stats grid */
      }
      .jpCumPill{
        border-radius: 999px;
        border: 1px solid rgba(149, 122, 255, 0.22);
        background: rgba(0, 0, 0, 0.35);
        padding: 10px 12px;
        position: relative;
        overflow: visible; /* FIX */
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        min-height: 42px;
      }
.jpCumPill::before{
  content:"";
  position:absolute;
  inset: 0;                 /* ✅ no huge rectangle */
  border-radius: 999px;     /* ✅ match pill */
  pointer-events:none;
  opacity: 0.9;
  filter: none;             /* ✅ blur causes box artifacts on mobile */
  transform: translateZ(0); /* ✅ force proper compositing */
}

      .jpCumTop{
        font-size: 11px;
        font-weight: 950;
        color: #cfc8ff;
        opacity: 0.9;
        white-space: nowrap;
        position: relative;
        z-index: 1;
      }
      .jpCumVal{
        font-size: 12px;
        font-weight: 1000;
        color: #fff;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        position: relative;
        z-index: 1;
      }

      /* JP1 = blue glow */
      /* JP1 = blue glow */
.jpCumBlue{
  border-color: rgba(70, 140, 255, 0.42);
  box-shadow: inset 0 0 0 1px rgba(70, 140, 255, 0.16);
}
.jpCumBlue::before{
  background: radial-gradient(circle at 18% 30%,
    rgba(70, 140, 255, 0.34),
    rgba(70, 140, 255, 0.10) 38%,
    rgba(0,0,0,0) 68%
  );
  opacity: 0.9;
}

/* JP2 = gold glow */
.jpCumGold{
  border-color: rgba(255, 200, 70, 0.48);
  box-shadow: inset 0 0 0 1px rgba(255, 200, 70, 0.16);
}
.jpCumGold::before{
  background: radial-gradient(circle at 18% 30%,
    rgba(255, 200, 70, 0.32),
    rgba(255, 200, 70, 0.10) 40%,
    rgba(0,0,0,0) 70%
  );
  opacity: 0.9;
}
.jpCumInfoWrap{
  position: relative;
  z-index: 3;
  flex: 0 0 auto;
}
.jpCumInfoBtn{
  width: 22px;
  height: 22px;
  border-radius: 999px;
  border: 1px solid rgba(255,255,255,0.16);
  background: rgba(255,255,255,0.08);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 1000;
  line-height: 1;
  cursor: pointer;
  position: relative;
  z-index: 2;
}
.jpCumInfoBtn:hover{ filter: brightness(1.08); }
.jpCumInfoBtn:active{ transform: translateY(1px); }
.jpCumInfoBtnBlue{
  border-color: rgba(70, 140, 255, 0.30);
  box-shadow: 0 0 0 1px rgba(70, 140, 255, 0.12), 0 0 14px rgba(70, 140, 255, 0.16);
}
.jpCumInfoBtnGold{
  border-color: rgba(255, 200, 70, 0.34);
  box-shadow: 0 0 0 1px rgba(255, 200, 70, 0.12), 0 0 14px rgba(255, 200, 70, 0.16);
}
.jpCumInfoPop{
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  min-width: 180px;
  max-width: 220px;
  padding: 10px 12px;
  border-radius: 14px;
  border: 1px solid rgba(149, 122, 255, 0.22);
  background: rgba(12,12,12,0.94);
  box-shadow: 0 18px 38px rgba(0,0,0,0.34);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
}
.jpCumInfoTitle{
  font-size: 11px;
  font-weight: 1000;
  color: #fff;
  margin-bottom: 4px;
}
.jpCumInfoText{
  font-size: 12px;
  font-weight: 900;
  color: #cfc8ff;
  line-height: 1.35;
}

      @media (max-width: 520px){
        .jpCumRow{ gap: 8px; }
        .jpCumPill{ padding: 9px 11px; min-height: 40px; }
        .jpCumTop{ font-size: 10.5px; }
        .jpCumVal{ font-size: 11.5px; }
        .jpCumInfoBtn{ width: 20px; height: 20px; font-size: 11px; }
        .jpCumInfoPop{ min-width: 164px; max-width: 200px; right: -2px; padding: 9px 10px; }
      }

      .spGlow {
        position: absolute;
        inset: 0;
        background: radial-gradient(circle at 20% 20%, rgba(103, 65, 255, 0.18), rgba(0, 0, 0, 0) 60%);
        pointer-events: none;
      }
      .spInner { position: relative; z-index: 1; }
      .spValueRow { display: flex; align-items: center; gap: 10px; }
      .spBadge {
        width: 22px; height: 22px; border-radius: 7px;
        display: flex; align-items: center; justify-content: center;
        background: rgba(103, 65, 255, 0.35);
        border: 1px solid rgba(255, 255, 255, 0.12);
        overflow: hidden; flex: 0 0 auto;
      }
      .spBadgeImg{ width: 14px; height: 14px; display: block; opacity: 0.95; user-select: none; -webkit-user-drag: none; }
      .spValue { font-weight: 900; font-size: 18px; color: #fff; letter-spacing: -0.2px; font-variant-numeric: tabular-nums; }
      .spLabel { margin-top: 4px; font-size: 12px; font-weight: 700; color: #a2a2a2; position: relative; z-index: 1; }

      /* wheel */
      .jpWheelOuter { width: 100%; max-width: 520px; margin-top: 6px; }
      .jpWheelHeader {
        width: 100%;
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 10px;
        margin-bottom: 8px;
      }
      .jpWheelTitleLeft, .jpWheelTitleRight {
        font-size: 12px;
        font-weight: 900;
        color: #cfc8ff;
        opacity: 0.9;
      }
      .jpWheelWrap {
        width: 100%;
        height: 92px;
        border-radius: 16px;
        border: 1px solid rgba(149, 122, 255, 0.25);
        background: rgba(103, 65, 255, 0.05);
        position: relative;
        overflow: hidden;
        box-sizing: border-box;
      }
      .jpWheelWrapSettling::after{
        content:"";
        position:absolute;
        inset:0;
        border-radius:inherit;
        box-shadow: inset 0 0 0 1px rgba(149,122,255,0.08);
        pointer-events:none;
        z-index:7;
      }
      @keyframes jpSettlingPulse {
        0% { opacity: 0.42; transform: scale(0.98); }
        50% { opacity: 0.82; transform: scale(1.02); }
        100% { opacity: 0.42; transform: scale(0.98); }
      }
      @keyframes jpSettlingShimmer {
        0% { transform: translateX(-24%); opacity: 0.12; }
        50% { opacity: 0.26; }
        100% { transform: translateX(24%); opacity: 0.12; }
      }
      .jpWheelSettlingFx{
        position:absolute;
        inset:0;
        display:flex;
        align-items:center;
        justify-content:center;
        pointer-events:none;
        z-index:5;
        backdrop-filter: blur(7px);
        -webkit-backdrop-filter: blur(7px);
        background:
          radial-gradient(circle at 50% 50%, rgba(149,122,255,0.16), rgba(0,0,0,0) 58%),
          linear-gradient(90deg, rgba(103,65,255,0.08), rgba(149,122,255,0.18), rgba(103,65,255,0.08));
        animation: jpSettlingPulse 1.45s ease-in-out infinite;
      }
      .jpWheelSettlingGlow{
        position:absolute;
        inset:-14%;
        background:
          linear-gradient(90deg, rgba(255,255,255,0.00), rgba(207,200,255,0.20), rgba(255,255,255,0.00));
        filter: blur(16px);
        animation: jpSettlingShimmer 2.2s ease-in-out infinite;
      }
      .jpWheelLaunchOverlay{
        position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
        pointer-events:none;z-index:1100;
      }
      @keyframes jpWaitingPop {
        0% { transform:scale(1);opacity:1; }
        45% { transform:scale(1.18);opacity:1; }
        100% { transform:scale(.72);opacity:0; }
      }
      .jpWheelWaitPop { animation:jpWaitingPop ${WHEEL_WAIT_POP_MS}ms ease-out both; }
      .jpWheelSettlingLabel{
        position:relative;
        z-index:1;
        padding:8px 14px;
        border-radius:999px;
        border:1px solid rgba(149,122,255,0.28);
        background: rgba(12,12,12,0.52);
        color:#fff;
        font-size:12px;
        font-weight:1000;
        letter-spacing:0.2px;
        box-shadow: 0 10px 24px rgba(0,0,0,0.24), 0 0 18px rgba(149,122,255,0.18);
      }
      /* ✅ Glassy purple arrow marker */
.jpWheelMarkerArrow{
  position: absolute;
  top: 1px;
  left: 50%;
  transform: translateX(-50%) translateZ(0);
  width: 0;
  height: 0;

  border-left: 12px solid transparent;
  border-right: 12px solid transparent;
  border-top: 18px solid rgba(149, 122, 255, 0.52);

  /* ✅ edge-only glow (no under-halo) */
  filter:
    drop-shadow(0 0 0.8px rgba(255,255,255,0.28))   /* crisp rim */
    drop-shadow(0 2px 10px rgba(149,122,255,0.18))  /* soft edge glow */
    drop-shadow(0 0 16px rgba(149,122,255,0.12));   /* outer edge glow */

  z-index: 6;
  pointer-events: none;
}

      .jpWheelMarkerArrow::before{
        content:"";
        position:absolute;
        left: 50%;
        top: -16px;
        transform: translateX(-50%);
        width: 0;
        height: 0;

        border-left: 10px solid transparent;
        border-right: 10px solid transparent;
        border-top: 15px solid rgba(255,255,255,0.14);

        transform: translateX(-54%);
        filter: blur(0.2px);
        opacity: 0.75;
        pointer-events:none;
      }


      .jpWheelReel {
        position: absolute;
        left: ${WHEEL_PAD_LEFT}px;
        top: 14px;
        display: flex;
        align-items: center;
        gap: ${WHEEL_GAP}px;
        will-change: transform;
        transform: translate3d(0,0,0);
        backface-visibility: hidden;
      }
      .jpWheelItem {
        width: ${WHEEL_ITEM_W}px;
        height: 64px;
        border-radius: 14px;
        border: 1px solid rgba(149, 122, 255, 0.22);
        background: rgba(0, 0, 0, 0.42);
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 12px;
        box-sizing: border-box;
        transform: translate3d(0,0,0);
        backface-visibility: hidden;
        position: relative;
        overflow: hidden;
      }
      .jpWheelItemOptimistic{
        border-color: rgba(255, 255, 255, 0.22);
        box-shadow: 0 0 0 1px rgba(255,255,255,0.10);
      }
      .jpWheelItemWinner {
        border-color: rgba(255, 255, 255, 0.35);
        box-shadow: 0 0 0 1px rgba(149, 122, 255, 0.35), 0 0 18px rgba(103, 65, 255, 0.25);
      }
              /* ✅ Winner pop-up (raise + expand) */
      .jpWheelItemWinnerPop{
        transform: translate3d(0,-10px,0) scale(1.10) !important;
        z-index: 9;
        overflow: visible !important; /* ✅ allow pill above tile */
        border-color: rgba(255,255,255,0.45) !important;
        box-shadow:
          0 0 0 1px rgba(149,122,255,0.38),
          0 10px 26px rgba(0,0,0,0.35),
          0 0 22px rgba(103,65,255,0.28) !important;
      }

      /* ✅ MOBILE SAFARI FIX: avoid nested transforms (prevents tiles disappearing) */
      @media (max-width: 520px){
        .jpWheelItemWinnerPop{
          transform: translate3d(0,0,0) !important; /* remove scale/raise transform */
          top: -10px !important;                   /* use top instead of transform */
        }
      }

      @keyframes jpMultIn {
        from { transform: translate3d(0,-6px,0) scale(0.92); opacity: 0; }
        to   { transform: translate3d(0,0,0) scale(1); opacity: 1; }
      }

      @keyframes jpMultPulse {
        0%, 100% { filter: drop-shadow(0 0 8px rgba(255,216,96,0.28)); }
        50% { filter: drop-shadow(0 0 18px rgba(255,216,96,0.72)); }
      }

      /* ✅ Multiplier pill (top-right of winner tile) */
      .jpWheelMultPill{
  position: absolute;
  top: -2px;      /* ✅ tighter */
  right: -2px;    /* ✅ tighter */
  transform: translate3d(0,0,0);
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 1000;
  letter-spacing: -0.1px;
  color: #fff;
  background: rgba(0,0,0,0.62);
  border: 1px solid rgba(255,255,255,0.18);
  box-shadow: 0 10px 18px rgba(0,0,0,0.25);
  animation: jpMultIn 220ms ease-out both;
  z-index: 10;
  pointer-events: none;
  font-variant-numeric: tabular-nums;
}

/* ✅ Overlay position (center tile is always under marker) */
.jpWheelMultPillOverlay{
  right: auto !important;
  top: 10px !important;
  left: calc(50% + ${WHEEL_ITEM_W / 2}px - 6px) !important;
  transform: translateX(-100%) translateZ(0) !important;
  animation: jpMultIn 220ms ease-out both, jpMultPulse 1050ms ease-in-out 220ms infinite !important;
}


      /* ✅ MOBILE SAFARI FIX: disable backdrop-filter on pill (prevents WebKit paint bugs) */
      @media (max-width: 520px){
        .jpWheelMultPill{
          backdrop-filter: none !important;
          -webkit-backdrop-filter: none !important;
        }
      }
/* ✅ Multiplier tier colors */
.jpWheelMultPill.jpMultGreen{
  border-color: rgba(34, 197, 94, 0.45);
  background: rgba(34, 197, 94, 0.16);
  box-shadow:
    0 10px 18px rgba(0,0,0,0.25),
    0 0 18px rgba(34, 197, 94, 0.18);
}

.jpWheelMultPill.jpMultBlue{
  border-color: rgba(59, 130, 246, 0.50);
  background: rgba(59, 130, 246, 0.16);
  box-shadow:
    0 10px 18px rgba(0,0,0,0.25),
    0 0 18px rgba(59, 130, 246, 0.18);
}

.jpWheelMultPill.jpMultPurple{
  border-color: rgba(168, 85, 247, 0.50);
  background: rgba(168, 85, 247, 0.16);
  box-shadow:
    0 10px 18px rgba(0,0,0,0.25),
    0 0 18px rgba(168, 85, 247, 0.20);
}

.jpWheelMultPill.jpMultGold{
  border-color: rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.18);
  box-shadow:
    0 10px 18px rgba(0,0,0,0.25),
    0 0 20px rgba(245, 158, 11, 0.22);
}

      /* ✅ Percent pill (Last Winner / Degen) — uses the SAME tier colors as multiplier */
      .jpPctPill{
        display:inline-flex;
        align-items:center;
        justify-content:center;
        height: 18px;
        padding: 0 8px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 1000;
        letter-spacing: -0.1px;
        color: #fff;
        background: rgba(0,0,0,0.50);
        border: 1px solid rgba(255,255,255,0.14);
        box-shadow: 0 10px 18px rgba(0,0,0,0.22);
        font-variant-numeric: tabular-nums;
        line-height: 18px;
      }
      .jpPctPill.jpMultGreen{
        border-color: rgba(34, 197, 94, 0.45);
        background: rgba(34, 197, 94, 0.16);
        box-shadow: 0 10px 18px rgba(0,0,0,0.22), 0 0 18px rgba(34, 197, 94, 0.16);
      }
      .jpPctPill.jpMultBlue{
        border-color: rgba(59, 130, 246, 0.50);
        background: rgba(59, 130, 246, 0.16);
        box-shadow: 0 10px 18px rgba(0,0,0,0.22), 0 0 18px rgba(59, 130, 246, 0.16);
      }
      .jpPctPill.jpMultPurple{
        border-color: rgba(168, 85, 247, 0.50);
        background: rgba(168, 85, 247, 0.16);
        box-shadow: 0 10px 18px rgba(0,0,0,0.22), 0 0 18px rgba(168, 85, 247, 0.18);
      }
      .jpPctPill.jpMultGold{
        border-color: rgba(245, 158, 11, 0.55);
        background: rgba(245, 158, 11, 0.18);
        box-shadow: 0 10px 18px rgba(0,0,0,0.22), 0 0 20px rgba(245, 158, 11, 0.18);
      }


      .jpWheelPfpWrap {
        width: 34px;
        height: 34px;
        border-radius: 12px;
        overflow: hidden;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(103, 65, 255, 0.12);
        flex: 0 0 auto;
        position: relative;
        z-index: 1;
      }
      .jpWheelPfp { width: 100%; height: 100%; object-fit: cover; display: block; }
      .jpWheelPfpFallback { width: 100%; height: 100%; background: linear-gradient(135deg, rgba(103, 65, 255, 0.4), rgba(0, 0, 0, 0)); }
      .jpWheelMeta { min-width: 0; display: flex; flex-direction: column; gap: 2px; position: relative; z-index: 1; }
      .jpWheelName { font-size: 12px; font-weight: 1000; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 88px; }
      .jpWheelHeaderActions { display:flex; align-items:center; gap:10px; margin-left:auto; }
      .jpVerifyTrigger { display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 10px;border:1px solid rgba(255,255,255,.12);border-radius:9px;background:#ffffff08;color:#c9c4da;font:inherit;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap; }
      .jpVerifyTrigger svg {width:15px;height:15px;flex:none;}
      .jpVerifyTrigger:hover {background:#ffffff12;border-color:#b7a0ff80;color:#fff;}
      .jpWheelHeader {align-items:center;min-height:30px;}
      @media(max-width:520px){.jpVerifyTrigger{height:28px;padding:0 8px;}.jpWheelHeaderActions{gap:7px;}}
      .jpProofPanel {width:min(520px,calc(100vw - 28px)); max-height:85dvh; overflow:auto; box-sizing:border-box; margin:auto; padding:18px; border:1px solid rgba(149,122,255,.35); border-radius:16px; background:#171321; color:#fff; text-align:left; min-width:0; box-shadow:0 20px 64px #0009;}
      .jpProofPanel::backdrop {background:rgba(0,0,0,.67);}
      .jpProofTop {display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:12px;}
      .jpProofClose {border:1px solid #ffffff20;background:#ffffff0b;color:white;border-radius:8px;padding:5px 10px;cursor:pointer;font-size:18px;line-height:1;}
      .jpProofPanel .jpProofRow {font-size:12px;padding:7px 0;border-bottom:1px solid #ffffff0a;}
      .jpProofPanel .jpProofHeading {font-size:14px;margin:0;}
      .jpProofPanel details {margin-top:14px;}
      .jpProofPanel button:focus-visible,.jpVerifyTrigger:focus-visible {outline:2px solid #b7a0ff;outline-offset:3px;}
      .jpProofHeading { font-size:12px; font-weight:900; color:#cfc8ff; margin-bottom:8px; }
      .jpProofRow { display:grid; grid-template-columns:minmax(105px, 1fr) minmax(0, 2fr); gap:10px; padding:4px 0; color:#a2a2a2; font-size:10px; align-items:start; }
      .jpProofRow code { overflow-wrap:anywhere; white-space:normal; font:inherit; font-family:monospace; color:#e0d9ff; user-select:text; }
      .jpProofPanel summary { color:#cfc8ff; cursor:pointer; font-size:11px; margin-top:8px; }
      .jpTicketOdds { color:#cfc8ff; font-weight:800; font-size:10px; }
      .jpWheelAmt { font-size: 11px; color: #cfc8ff; opacity: 0.88; font-variant-numeric: tabular-nums; }

      .spHint { width: 100%; max-width: 520px; margin-top: 10px; font-size: 12px; color: #a2a2a2; text-align: center; }

      .spCard {
        width: 100%;
        max-width: 520px;
        margin-top: 12px;
        padding: 12px 14px;
        border-radius: 14px;
        background: #0d0d0d;
        border: 1px solid #2d254b;
        position: relative;
        overflow: hidden;
      }
      .spCard::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(90deg, rgba(103, 65, 255, 0.14), rgba(103, 65, 255, 0));
        pointer-events: none;
      }
      .spCardTitle { position: relative; z-index: 1; font-size: 12px; color: #a2a2a2; font-weight: 900; margin-bottom: 8px; }

      /* ✅ Entries */
      .jpEntriesMeta {
        position: relative;
        z-index: 1;
        display: flex;
        justify-content: space-between;
        gap: 10px;
        font-size: 12px;
        color: #cfc8ff;
        opacity: 0.88;
        font-weight: 800;
        margin-bottom: 10px;
      }
      .jpEntriesScroll {
        position: relative;
        z-index: 1;
        max-height: 180px;
        overflow: auto;
        padding-right: 4px;
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
      }
      .jpEntryBox {
        border-radius: 12px;
        border: 1px solid rgba(149, 122, 255, 0.18);
        background: rgba(0, 0, 0, 0.35);
        padding: 10px 10px;
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
        position: relative;
        overflow: hidden;
      }
      .jpEntryPfp { width: 30px; height: 30px; border-radius: 10px; object-fit: cover; border: 1px solid rgba(255,255,255,0.10); flex: 0 0 auto; position: relative; z-index: 1; }
      .jpEntryPfpFallback { width: 30px; height: 30px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.10); background: radial-gradient(circle at 30% 30%, rgba(103,65,255,0.35), rgba(0,0,0,0) 70%); flex: 0 0 auto; position: relative; z-index: 1; }
      .jpEntryMeta { min-width: 0; display: flex; flex-direction: column; gap: 2px; position: relative; z-index: 1; }
      .jpEntryName { font-size: 12px; font-weight: 1000; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 160px; }
      .jpEntryAmt { font-size: 11px; color: #cfc8ff; opacity: 0.9; font-weight: 900; font-variant-numeric: tabular-nums; white-space: nowrap; }

      .jpPendingReview {
        width: 100%;
        max-width: 520px;
        margin-top: 14px;
        padding: 12px 14px;
        border-radius: 14px;
        background: #0d0d0d;
        border: 1px solid #2d254b;
        position: relative;
        overflow: hidden;
      }

      .jpError { width: 100%; max-width: 520px; margin-top: 14px; font-size: 13px; font-weight: 900; color: #ff4d4f; text-align: center; }

      /* modal (win) */

      .jpModal.jpVictory{max-width:390px;isolation:isolate;border-color:rgba(167,139,250,.52);background:radial-gradient(ellipse at 50% 0%,#332052 0%,#161329 46%,#0b101e 100%);box-shadow:0 24px 80px #000b,0 0 32px #8354dd30;max-height:calc(100dvh - 28px);overflow:auto;color:#f5f1ff}
      .jpVictoryGlow{position:absolute;inset:0;pointer-events:none;z-index:0;background:radial-gradient(ellipse at 50% 24%,#a78bfa25,transparent 55%)}
      .jpModal.jpVictory { --jp-winner-background-opacity: .34; }
      .jpVictoryBackground {
        position:absolute;inset:0;z-index:-1;width:100%;height:100%;object-fit:cover;object-position:center;
        border-radius:inherit;opacity:var(--jp-winner-background-opacity);pointer-events:none;user-select:none;
      }
      .jpVictoryBackground[hidden] { display:none!important; }
      .jpModal .jpVictoryInner{padding:22px 20px 18px;align-items:center;gap:9px;text-align:center}
      .jpVictoryBrand{display:flex;align-items:center;gap:8px;color:#c7b5ff;font-size:10px;letter-spacing:.18em;font-weight:900}
      .jpVictoryBrand img{width:25px;height:25px;object-fit:contain}
      .jpVictoryAvatar{position:relative;width:82px;height:82px;padding:4px;background:#17152c;border:1px solid #b69afa;border-radius:22px;box-shadow:0 0 0 4px #a78bfa20,0 0 24px #a78bfa35;margin:6px 0 2px;box-sizing:border-box}
      .jpVictoryAvatar>img{width:100%;height:100%;object-fit:cover;border-radius:17px;display:block}
      .jpVictoryLevel{position:absolute;right:-8px;top:-5px;padding:3px 7px;border-radius:999px;font-size:10px;font-weight:900;white-space:nowrap;background:#17152c}
      .jpVictoryName{font-size:20px;font-weight:900;overflow-wrap:anywhere;max-width:100%}
      .jpVictory h2{margin:0;font-size:15px;letter-spacing:.04em;color:#cbb9ff}
      .jpVictoryRound{font-size:11px;color:#a9a5c1}
      .jpVictoryPrize{width:100%;box-sizing:border-box;padding:14px 8px;border:1px solid #8b75ba55;border-radius:14px;background:#090e1c99;display:grid;gap:7px;margin-top:3px}
      .jpVictoryPrize>span{font-size:11px;font-weight:700;color:#b9b2d1}
      .jpVictoryPrize strong{display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap;font-size:clamp(22px,7vw,34px);font-variant-numeric:tabular-nums;color:#f1eaff;overflow-wrap:anywhere}
      .jpVictoryPrize img{width:25px;height:25px;object-fit:contain}.jpVictoryPrize small{font-size:12px;color:#bcb2dc}
      .jpVictoryBreakdown{width:100%;display:grid;gap:6px;color:#b9b2d1;font-size:12px}.jpVictoryBreakdown>div{display:flex;justify-content:space-between;gap:8px;text-align:left}.jpVictoryBreakdown b{color:#f5f1ff;text-align:right;overflow-wrap:anywhere}
      .jpVictoryStatus{font-size:11px;color:#c3bad8;line-height:1.4}.jpModalBtn.jpVictoryClose{width:100%;background:linear-gradient(120deg,#5940a5,#7852bb);margin-top:4px}.jpVictoryClose:focus-visible{outline:2px solid #ddd0ff;outline-offset:3px}
      @media(max-height:520px){.jpModal .jpVictoryInner{padding:12px 15px;gap:5px}.jpVictoryAvatar{width:58px;height:58px;margin:1px 0}.jpVictoryPrize{padding:8px}.jpVictoryName{font-size:17px}}

      .jpModalOverlay {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.66);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 14px;
        box-sizing: border-box;
        z-index: 9999;
      }
      .jpModal {
        width: 100%;
        max-width: 420px;
        border-radius: 20px;
        border: 1px solid rgba(149, 122, 255, 0.32);
        background: #0c0c0c;
        overflow: hidden;
        position: relative;
      }
      .jpModal::before {
        content: "";
        position: absolute;
        inset: -120px -120px auto -120px;
        height: 220px;
        background: radial-gradient(circle, rgba(103, 65, 255, 0.26), rgba(0, 0, 0, 0) 70%);
        pointer-events: none;
      }
      .jpModalInner {
        position: relative;
        z-index: 1;
        padding: 16px 14px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .jpModalTitle { font-size: 18px; font-weight: 1000; color: #fff; }
      .jpModalRow { font-size: 13px; color: #cfc8ff; opacity: 0.92; }
      .jpModalRow b { color: #fff; }
      .jpModalBtn {
        margin-top: 8px;
        height: 40px;
        border-radius: 14px;
        border: 1px solid rgba(149, 122, 255, 0.35);
        background: rgba(103, 65, 255, 0.14);
        color: #fff;
        font-weight: 1000;
        cursor: pointer;
      }

      @media (max-width: 520px) {
        .jpOuter { padding: 15px 10px 34px; }
        .jpPanelInner { padding: 14px 12px 12px; }

        .jpControlsRow{
          display: flex;
          flex-wrap: nowrap;
          align-items: flex-end;
          gap: 6px;
        }

        .jpInputWrap{
          flex: 1 1 140px;
          min-width: 130px;
          max-width: 190px;
        }

        .jpInputLabel{ font-size: 11px; }
        .jpInput{ font-size: 16px; }
        .jpInputIconWrap{ height: 40px; padding: 0 10px; gap: 8px; }
        .jpInput{ height: 40px; }

        .jpChipOuter, .jpPlaceOuter{ height: 40px; }
        .jpChipBtn, .jpPlaceBtn{
          height: 34px;
          padding: 0 10px;
          font-size: 12.5px;
        }

        .spStatsGrid{ grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
        .spTile{ padding: 10px 12px; border-radius: 13px; }
        .spValue{ font-size: 16px; }
        .spLabel{ font-size: 11px; }
        .spBadge{ width: 20px; height: 20px; border-radius: 7px; }
        .spBadgeImg{ width: 13px; height: 13px; }

        .jpWheelName{ font-size: 11px; max-width: 84px; }
        .jpWheelAmt{ font-size: 10px; }
        .jpWheelPfpWrap{ width: 30px; height: 30px; border-radius: 10px; }

        .jpEntriesScroll{ grid-template-columns: 1fr; }
      }

      /* ✅ Level pill above PFP (Last Winner / Degen) */
.jpPfpPillWrap{
  position: relative;
  width: 42px;
  height: 42px;
  flex: 0 0 auto;
}
.jpLvlPill{
  position: absolute;
  top: -8px;
  left: 50%;
  transform: translateX(-50%);
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 950;
  line-height: 16px;
  white-space: nowrap;
  z-index: 5;
}
/* ✅ inline SOL unit (icon + number) */
.jpSolInline{
  display:inline-flex;
  align-items:center;
  gap:6px;
  white-space:nowrap;
}
.jpSolInlineIcon{
  width:14px;
  height:14px;
  opacity:.95;
  flex:0 0 auto;
  display:block;
  filter: drop-shadow(0px 2px 0px rgba(0,0,0,0.45));
}
/* ✅ MOBILE SAFARI FIX: relax backface visibility to prevent intermittent culling */
@media (max-width: 520px){
  .jpWheelReel,
  .jpWheelItem{
    backface-visibility: visible !important;
    -webkit-backface-visibility: visible !important;
  }
}

    

/* ✅ Round pill anchors inside the stat cards */
.spCardWithRound { position: relative; }

.jpRoundBadge {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 50;

  padding: 6px 10px;
  border-radius: 999px;

  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.2px;

  color: rgba(255, 255, 255, 0.9);
  border: 1px solid rgba(220, 220, 220, 0.22);
  background: rgba(120, 120, 120, 0.18); /* gray pill */
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);

  box-shadow: 0 8px 18px rgba(0, 0, 0, 0.22);
  pointer-events: none;
  white-space: nowrap;
}

      /* ✅ Desktop jackpot revamp: full-screen layout with right-side gold podium.
         Mobile/tablet stays unchanged because this only applies on larger screens. */
      .jpDesktopPodium {
        width: 100%;
        max-width: 520px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .jpPodiumHeader {
        display: none;
      }

      .jpPodiumCrown {
        display: none;
      }

      @keyframes jpGoldPodiumPulse {
        0%, 100% {
          box-shadow:
            0 22px 62px rgba(0,0,0,0.36),
            0 0 0 1px rgba(250,204,21,0.14),
            0 0 26px rgba(250,204,21,0.16),
            inset 0 1px 0 rgba(255,255,255,0.08);
          transform: translateY(0);
        }
        50% {
          box-shadow:
            0 30px 82px rgba(0,0,0,0.46),
            0 0 0 1px rgba(250,204,21,0.24),
            0 0 48px rgba(250,204,21,0.34),
            inset 0 1px 0 rgba(255,255,255,0.12);
          transform: translateY(-2px);
        }
      }

      @keyframes jpGoldSweep {
        0% { transform: translateX(-42%) rotate(10deg); opacity: 0.08; }
        50% { opacity: 0.22; }
        100% { transform: translateX(42%) rotate(10deg); opacity: 0.08; }
      }

      @media (min-width: 940px) and (min-height: 680px) {
        .jpOuter {
          min-height: 100vh;
          align-items: stretch;
          padding: 9px 24px 24px;
        }

        .jpInner {
          width: min(100%, 1320px);
          max-width: 1320px;
          min-height: calc(100vh - 60px);
          display: grid;
          grid-template-columns: minmax(640px, 1fr) minmax(300px, 360px);
          grid-template-areas:
            "top top"
            "main podium"
            "entries entries";
          align-items: start;
          gap: 14px;
        }

        .jpTopBar {
          grid-area: top;
          max-width: none;
          width: 100%;
          background: rgba(12,12,12,0.74);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
        }

        .jpPanel {
          grid-area: main;
          max-width: none;
          width: 100%;
          min-height: calc(100vh - 306px);
          background: rgba(12,12,12,0.78);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          box-shadow: 0 26px 80px rgba(0,0,0,0.34);
        }

        .jpPanelInner {
          min-height: calc(100vh - 338px);
          justify-content: center;
          gap: 16px;
          padding: 18px;
        }

        .jpControlsRow {
          max-width: 760px;
          margin: 0 auto;
        }

        .spStatsGrid {
          max-width: 900px;
          margin: 0 auto;
        }

        .jpCumRow,
        .jpWheelOuter,
        .spHint,
        .jpError {
          max-width: 900px;
          margin-left: auto;
          margin-right: auto;
        }

        .jpWheelOuter {
          width: 100%;
        }

        .jpWheelWrap {
          height: 118px;
          border-radius: 22px;
          background: rgba(103,65,255,0.075);
        }

        .jpWheelItem {
          height: 96px;
          border-radius: 18px;
        }

        .jpDesktopPodium {
          grid-area: podium;
          max-width: none;
          width: 100%;
          position: sticky;
          top: 82px;
          align-self: stretch;
          justify-content: center;
          gap: 14px;
          padding: 14px;
          border-radius: 28px;
          border: 1px solid rgba(250,204,21,0.26);
          background:
            radial-gradient(circle at 50% 0%, rgba(250,204,21,0.24), rgba(0,0,0,0) 42%),
            radial-gradient(circle at 80% 72%, rgba(245,158,11,0.16), rgba(0,0,0,0) 48%),
            linear-gradient(180deg, rgba(44,31,7,0.82), rgba(12,12,12,0.84));
          overflow: hidden;
          animation: jpGoldPodiumPulse 2.8s ease-in-out infinite;
        }

        .jpDesktopPodium::before {
          content: "";
          position: absolute;
          inset: -18% -34%;
          background: linear-gradient(90deg, rgba(255,255,255,0), rgba(250,204,21,0.22), rgba(255,255,255,0));
          filter: blur(18px);
          pointer-events: none;
          animation: jpGoldSweep 3.6s ease-in-out infinite;
        }

        .jpDesktopPodium::after {
          content: "";
          position: absolute;
          left: 11%;
          right: 11%;
          bottom: 10px;
          height: 34px;
          border-radius: 999px;
          background: radial-gradient(ellipse at center, rgba(250,204,21,0.26), rgba(250,204,21,0));
          pointer-events: none;
        }

        .jpDesktopPodium > .spCard {
          width: 100%;
          max-width: none;
          margin-top: 0;
          border-radius: 22px;
          border: 1px solid rgba(250,204,21,0.22);
          background:
            radial-gradient(circle at 20% 10%, rgba(250,204,21,0.14), rgba(0,0,0,0) 46%),
            rgba(13,13,13,0.70);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.06);
        }

        .jpDesktopPodium > .spCard::after {
          background: linear-gradient(90deg, rgba(250,204,21,0.12), rgba(103,65,255,0.02));
        }

        .jpDesktopPodium .spCardTitle {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 24px;
          padding: 0 10px;
          border-radius: 999px;
          color: rgba(250, 204, 21, 0.98);
          border: 1px solid rgba(250, 204, 21, 0.34);
          background: rgba(250, 204, 21, 0.10);
          letter-spacing: 0.08em;
          text-transform: uppercase;
          margin: 0 auto 12px;
          box-shadow: 0 0 20px rgba(250,204,21,0.10);
        }

        .jpPodiumHeader {
          position: relative;
          z-index: 2;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 12px 12px 6px;
          color: rgba(255,255,255,0.92);
        }

        .jpPodiumHeaderText {
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
          line-height: 1.05;
        }

        .jpPodiumHeaderText span {
          font-size: 10px;
          font-weight: 1000;
          color: rgba(250,204,21,0.88);
          letter-spacing: 0.16em;
          text-transform: uppercase;
        }

        .jpPodiumHeaderText strong {
          font-size: 20px;
          font-weight: 1000;
          color: #fff7cc;
          text-shadow: 0 0 20px rgba(250,204,21,0.26);
          white-space: nowrap;
        }

        .jpPodiumCrown {
          width: 44px;
          height: 44px;
          border-radius: 16px;
          display: grid;
          place-items: center;
          flex: 0 0 auto;
          color: rgba(250,204,21,0.98);
          font-size: 25px;
          border: 1px solid rgba(250,204,21,0.32);
          background:
            radial-gradient(circle at 45% 20%, rgba(250,204,21,0.26), rgba(250,204,21,0.06) 55%, rgba(0,0,0,0.06));
          box-shadow:
            0 0 28px rgba(250,204,21,0.20),
            inset 0 1px 0 rgba(255,255,255,0.12);
        }

        .jpDesktopPodium .jpLastWinnerCard {
          min-height: 258px;
          border-color: rgba(250,204,21,0.38) !important;
          background:
            radial-gradient(circle at 50% 0%, rgba(250,204,21,0.22), transparent 56%),
            radial-gradient(circle at 50% 100%, rgba(245,158,11,0.12), transparent 62%),
            rgba(255,255,255,0.052) !important;
          box-shadow:
            0 0 38px rgba(250,204,21,0.13),
            0 18px 44px rgba(0,0,0,0.30),
            inset 0 1px 0 rgba(255,255,255,0.08) !important;
        }

        .jpDesktopPodium .jpDegenCard {
          min-height: 230px;
          border-color: rgba(168,85,247,0.30) !important;
          background:
            radial-gradient(circle at 50% 0%, rgba(168,85,247,0.17), transparent 58%),
            radial-gradient(circle at 50% 100%, rgba(250,204,21,0.10), transparent 62%),
            rgba(255,255,255,0.046) !important;
          box-shadow:
            0 0 30px rgba(168,85,247,0.10),
            0 14px 36px rgba(0,0,0,0.26),
            inset 0 1px 0 rgba(255,255,255,0.07) !important;
        }

        .jpDesktopPodium > .spCard {
          text-align: center;
          display: flex;
          flex-direction: column;
          justify-content: center;
          align-items: center;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] {
          width: 100%;
          flex-direction: column !important;
          justify-content: center !important;
          align-items: center !important;
          text-align: center !important;
          gap: 12px !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div[style*="line-height"] {
          width: 100%;
          text-align: center !important;
        }

        .jpDesktopPodium .jpLastWinnerCard img[alt="pfp"] {
          width: 76px !important;
          height: 76px !important;
          border-radius: 999px !important;
          border-width: 2px !important;
          box-shadow:
            0 0 0 4px rgba(250,204,21,0.10),
            0 0 30px rgba(250,204,21,0.22),
            0 12px 28px rgba(0,0,0,0.30) !important;
        }

        .jpDesktopPodium .jpDegenCard img[alt="pfp"] {
          width: 64px !important;
          height: 64px !important;
          border-radius: 999px !important;
          border-width: 2px !important;
          box-shadow:
            0 0 0 4px rgba(168,85,247,0.10),
            0 0 26px rgba(168,85,247,0.18),
            0 12px 28px rgba(0,0,0,0.28) !important;
        }

        .jpDesktopPodium .jpLastWinnerCard .jpSolInline,
        .jpDesktopPodium .jpDegenCard .jpSolInline {
          justify-content: center;
          min-height: 30px;
          padding: 7px 11px;
          border-radius: 999px;
          border: 1px solid rgba(255,255,255,0.10);
          background: rgba(255,255,255,0.055);
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.06);
        }

        .jpDesktopPodium .jpPctPill {
          min-height: 28px;
          align-items: center;
          display: inline-flex;
        }

        .jpEntriesCard {
          grid-area: entries;
          width: 100%;
          max-width: none;
          margin-top: 0;
          border-radius: 22px;
          background: rgba(13,13,13,0.78);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
        }

        .jpEntriesScroll {
          max-height: 184px;
          grid-template-columns: repeat(4, minmax(0, 1fr));
        }

        .jpEntryBox {
          min-height: 54px;
        }

      }

      /* ✅ Desktop podium scale pass: keeps mobile untouched, fixes PC proportions. */
      @media (min-width: 940px) and (min-height: 680px) {
        .jpOuter {
          padding: clamp(8px, 0.65vw, 10px) clamp(14px, 1.8vw, 24px) 22px;
        }

        .jpInner {
          width: min(100%, 1280px);
          max-width: 1280px;
          min-height: calc(100vh - 60px);
          grid-template-columns: minmax(0, 1fr) clamp(284px, 25vw, 340px);
          grid-template-areas:
            "top top"
            "main podium"
            "entries entries";
          gap: clamp(10px, 1vw, 14px);
          align-items: start;
        }

        .jpPanel,
        .jpTopBar,
        .jpEntriesCard,
        .jpPendingReview,
        .jpDesktopPodium {
          min-width: 0;
        }

        .jpPanel {
          min-height: clamp(440px, calc(100vh - 316px), 590px);
        }

        .jpPanelInner {
          min-height: clamp(410px, calc(100vh - 348px), 560px);
          padding: clamp(14px, 1.45vw, 18px);
          gap: clamp(12px, 1.2vw, 16px);
        }

        .jpControlsRow,
        .spStatsGrid,
        .jpCumRow,
        .jpWheelOuter,
        .spHint,
        .jpError {
          max-width: min(900px, 100%);
        }

        .jpWheelWrap {
          height: clamp(104px, 10vh, 118px);
        }

        .jpWheelItem {
          height: clamp(84px, 8.2vh, 96px);
        }

        .jpDesktopPodium {
          top: clamp(74px, 6vw, 84px);
          align-self: start;
          justify-content: start;
          gap: 10px;
          padding: 12px;
          border-radius: 24px;
          max-height: calc(100vh - 112px);
        }

        .jpPodiumHeader {
          padding: 8px 8px 4px;
          gap: 10px;
        }

        .jpPodiumHeaderText span {
          font-size: 9px;
          letter-spacing: 0.14em;
        }

        .jpPodiumHeaderText strong {
          font-size: clamp(16px, 1.45vw, 20px);
        }

        .jpPodiumCrown {
          width: 38px;
          height: 38px;
          border-radius: 14px;
          font-size: 22px;
        }

        .jpDesktopPodium > .spCard {
          padding: clamp(12px, 1.05vw, 16px) !important;
          border-radius: 20px;
          min-height: 0 !important;
          overflow: hidden;
        }

        .jpDesktopPodium .jpLastWinnerCard {
          min-height: clamp(188px, 23vh, 220px) !important;
        }

        .jpDesktopPodium .jpDegenCard {
          min-height: clamp(176px, 20vh, 206px) !important;
        }

        .jpDesktopPodium .spCardTitle {
          min-height: 22px;
          padding: 0 9px;
          font-size: 10px;
          margin-bottom: 10px;
        }

        .jpDesktopPodium .jpRoundBadge {
          top: 9px;
          right: 9px;
          padding: 5px 8px;
          font-size: 10px;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] {
          gap: 10px !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div:first-child {
          width: clamp(58px, 5.2vw, 68px) !important;
          height: clamp(58px, 5.2vw, 68px) !important;
        }

        .jpDesktopPodium .jpLastWinnerCard img[alt="pfp"],
        .jpDesktopPodium .jpDegenCard img[alt="pfp"] {
          width: 100% !important;
          height: 100% !important;
          border-radius: 999px !important;
          object-fit: cover !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div[style*="line-height"] > div:first-child {
          max-width: 100%;
          font-size: clamp(13px, 1.05vw, 15px) !important;
        }

        .jpDesktopPodium .jpLastWinnerCard .jpSolInline,
        .jpDesktopPodium .jpDegenCard .jpSolInline {
          min-height: 28px;
          padding: 6px 10px;
          font-size: 13px;
        }

        .jpDesktopPodium .jpPctPill {
          min-height: 26px;
          padding: 0 9px;
          font-size: 10px;
        }

        .jpEntriesScroll {
          max-height: clamp(136px, 17vh, 176px);
          grid-template-columns: repeat(4, minmax(0, 1fr));
        }

        .jpEntryBox {
          min-height: 52px;
        }
      }

      @media (min-width: 940px) and (max-width: 1120px) and (min-height: 680px) {
        .jpInner {
          grid-template-columns: minmax(0, 1fr) 286px;
        }

        .jpDesktopPodium {
          padding: 10px;
          gap: 9px;
        }

        .jpDesktopPodium .jpLastWinnerCard {
          min-height: 176px !important;
        }

        .jpDesktopPodium .jpDegenCard {
          min-height: 166px !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div:first-child {
          width: 56px !important;
          height: 56px !important;
        }

        .jpDesktopPodium .jpLastWinnerCard .jpSolInline,
        .jpDesktopPodium .jpDegenCard .jpSolInline {
          min-height: 26px;
          padding: 5px 9px;
          font-size: 12px;
        }

        .jpEntriesScroll {
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
      }

      @media (min-width: 1280px) and (min-height: 760px) {
        .jpInner {
          width: min(100%, 1360px);
          max-width: 1360px;
          grid-template-columns: minmax(0, 1fr) clamp(330px, 26vw, 380px);
        }

        .jpDesktopPodium {
          padding: 14px;
          gap: 12px;
        }

        .jpDesktopPodium .jpLastWinnerCard {
          min-height: 226px !important;
        }

        .jpDesktopPodium .jpDegenCard {
          min-height: 210px !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div:first-child {
          width: 72px !important;
          height: 72px !important;
        }
      }


      /* ✅ Final desktop polish: no outside podium shell, centered stats, RGB degen edge, cleaner entries */
      @keyframes jpDegenRgbBorder {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
      }

      @keyframes jpLastWinnerGoldGlow {
        0%, 100% {
          box-shadow:
            0 0 28px rgba(250,204,21,0.14),
            0 18px 44px rgba(0,0,0,0.30),
            inset 0 1px 0 rgba(255,255,255,0.08) !important;
        }
        50% {
          box-shadow:
            0 0 46px rgba(250,204,21,0.26),
            0 24px 60px rgba(0,0,0,0.38),
            inset 0 1px 0 rgba(255,255,255,0.10) !important;
        }
      }

      @media (min-width: 980px) {
        .jpDesktopPodium {
          padding: 0 !important;
          border: 0 !important;
          background: transparent !important;
          box-shadow: none !important;
          animation: none !important;
          overflow: visible !important;
          gap: 14px !important;
        }

        .jpDesktopPodium::before,
        .jpDesktopPodium::after,
        .jpPodiumHeader,
        .jpPodiumCrown {
          display: none !important;
          content: none !important;
        }

        .jpDesktopPodium > .spCard {
          margin-top: 0 !important;
          width: 100% !important;
          border-radius: 24px !important;
          padding: 18px 16px !important;
          text-align: center !important;
          isolation: isolate;
        }

        .jpDesktopPodium .jpLastWinnerCard {
          border-color: rgba(250,204,21,0.44) !important;
          background:
            radial-gradient(circle at 50% -8%, rgba(250,204,21,0.26), transparent 54%),
            radial-gradient(circle at 50% 105%, rgba(245,158,11,0.12), transparent 62%),
            rgba(13,13,13,0.80) !important;
          animation: jpLastWinnerGoldGlow 2.8s ease-in-out infinite;
        }

        .jpDesktopPodium .jpDegenCard {
          border-color: rgba(255,255,255,0.08) !important;
          background:
            radial-gradient(circle at 50% -10%, rgba(168,85,247,0.18), transparent 56%),
            radial-gradient(circle at 50% 110%, rgba(14,165,233,0.12), transparent 60%),
            rgba(13,13,13,0.82) !important;
          box-shadow:
            0 18px 48px rgba(0,0,0,0.34),
            inset 0 1px 0 rgba(255,255,255,0.08) !important;
        }

        .jpDesktopPodium .jpDegenCard::before {
          content: "";
          position: absolute;
          z-index: 0;
          inset: -65%;
          background: conic-gradient(
            from 0deg,
            #ff004c,
            #ffb000,
            #fff200,
            #00ff85,
            #00c8ff,
            #7c3aed,
            #ff00cc,
            #ff004c
          );
          animation: jpDegenRgbBorder 4.2s linear infinite;
          pointer-events: none;
          opacity: 0.72;
        }

        .jpDesktopPodium .jpDegenCard::after {
          content: "" !important;
          position: absolute !important;
          z-index: 0 !important;
          inset: 2px !important;
          border-radius: 22px !important;
          background:
            radial-gradient(circle at 50% -10%, rgba(168,85,247,0.18), transparent 54%),
            radial-gradient(circle at 50% 110%, rgba(14,165,233,0.12), transparent 62%),
            rgba(13,13,13,0.94) !important;
          pointer-events: none !important;
        }

        .jpDesktopPodium .spCardTitle,
        .jpDesktopPodium .jpRoundBadge,
        .jpDesktopPodium > .spCard > div[style*="display: flex"] {
          position: relative !important;
          z-index: 2 !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] {
          width: 100% !important;
          display: flex !important;
          flex-direction: column !important;
          align-items: center !important;
          justify-content: center !important;
          text-align: center !important;
          gap: 12px !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div[style*="line-height"] {
          width: 100% !important;
          display: flex !important;
          flex-direction: column !important;
          align-items: center !important;
          justify-content: center !important;
          text-align: center !important;
          gap: 8px !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div[style*="line-height"] > div[style*="display: flex"] {
          width: 100% !important;
          justify-content: center !important;
          align-items: center !important;
          text-align: center !important;
          margin: 0 auto !important;
          gap: 8px !important;
        }

        .jpDesktopPodium .jpSolInline,
        .jpDesktopPodium .jpPctPill {
          margin-left: auto !important;
          margin-right: auto !important;
        }

        .jpDesktopPodium .jpDegenCard .jpSolInline {
          background: rgba(255,255,255,0.055) !important;
          border-color: rgba(255,255,255,0.12) !important;
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.06) !important;
        }

        .jpDesktopPodium .jpDegenCard .jpPctPill {
          border-color: rgba(34,211,238,0.34) !important;
          background: rgba(34,211,238,0.10) !important;
          color: rgba(224,242,254,0.96) !important;
          box-shadow:
            0 0 18px rgba(34,211,238,0.14),
            inset 0 1px 0 rgba(255,255,255,0.08) !important;
        }

        .jpEntriesCard {
          border-radius: 24px !important;
          border: 1px solid rgba(149,122,255,0.24) !important;
          background:
            radial-gradient(circle at 8% 0%, rgba(103,65,255,0.18), transparent 42%),
            radial-gradient(circle at 92% 100%, rgba(34,197,94,0.10), transparent 44%),
            rgba(13,13,13,0.82) !important;
          box-shadow:
            0 18px 52px rgba(0,0,0,0.30),
            inset 0 1px 0 rgba(255,255,255,0.07) !important;
          padding: 16px !important;
        }

        .jpEntriesCard .spCardTitle {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 26px;
          padding: 0 12px;
          border-radius: 999px;
          color: rgba(207,200,255,0.96) !important;
          border: 1px solid rgba(149,122,255,0.28);
          background: rgba(103,65,255,0.10);
          letter-spacing: 0.10em;
          text-transform: uppercase;
          margin-bottom: 12px !important;
          box-shadow: 0 0 22px rgba(103,65,255,0.10);
        }

        .jpEntriesMeta {
          justify-content: center !important;
          padding: 8px 10px;
          border-radius: 14px;
          border: 1px solid rgba(149,122,255,0.16);
          background: rgba(255,255,255,0.035);
          margin-bottom: 12px !important;
        }

        .jpEntriesScroll {
          grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
          gap: 10px !important;
          max-height: 250px !important;
          padding: 2px 4px 4px 2px !important;
        }

        .jpEntryBox {
          min-height: 58px;
          border-radius: 16px !important;
          border-color: rgba(149,122,255,0.20) !important;
          background:
            linear-gradient(180deg, rgba(255,255,255,0.055), rgba(255,255,255,0.025)),
            rgba(0,0,0,0.30) !important;
          box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.06),
            0 10px 22px rgba(0,0,0,0.16);
          transition: transform 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
        }

        .jpEntryBox:hover {
          transform: translateY(-1px);
          border-color: rgba(149,122,255,0.34) !important;
          box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.08),
            0 14px 28px rgba(0,0,0,0.22),
            0 0 18px rgba(103,65,255,0.10);
        }

        .jpEntryPfp,
        .jpEntryPfpFallback {
          width: 36px !important;
          height: 36px !important;
          border-radius: 13px !important;
        }

        .jpEntryName {
          font-size: 12.5px !important;
          max-width: 190px !important;
        }

        .jpEntryAmt .jpSolInline {
          min-height: 24px;
          padding: 4px 7px;
          border-radius: 999px;
          border: 1px solid rgba(255,255,255,0.08);
          background: rgba(255,255,255,0.045);
        }
      }

      @media (min-width: 1280px) {
        .jpEntriesScroll {
          grid-template-columns: repeat(4, minmax(0, 1fr)) !important;
        }
      }

        /* ✅ Last Winner / Degen game number: keep it pinned to the top-right of each box. */
        .jpDesktopPodium .jpLastWinnerCard,
        .jpDesktopPodium .jpDegenCard {
          position: relative !important;
          padding-top: 22px !important;
        }

        .jpDesktopPodium .jpLastWinnerCard .jpRoundBadge,
        .jpDesktopPodium .jpDegenCard .jpRoundBadge {
          position: absolute !important;
          top: 12px !important;
          right: 12px !important;
          left: auto !important;
          z-index: 6 !important;
          margin: 0 !important;
          transform: none !important;
          display: inline-flex !important;
          align-items: center !important;
          justify-content: center !important;
          min-height: 24px !important;
          padding: 5px 9px !important;
          border-radius: 999px !important;
          font-size: 11px !important;
          font-weight: 1000 !important;
          line-height: 1 !important;
          letter-spacing: 0.04em !important;
          color: rgba(255,255,255,0.94) !important;
          background: rgba(0,0,0,0.38) !important;
          border: 1px solid rgba(255,255,255,0.16) !important;
          box-shadow:
            0 10px 24px rgba(0,0,0,0.30),
            inset 0 1px 0 rgba(255,255,255,0.10) !important;
          backdrop-filter: blur(10px) !important;
          -webkit-backdrop-filter: blur(10px) !important;
          pointer-events: none !important;
          white-space: nowrap !important;
        }

        .jpDesktopPodium .jpLastWinnerCard .jpRoundBadge {
          border-color: rgba(250,204,21,0.34) !important;
          background: rgba(120,75,10,0.34) !important;
          box-shadow:
            0 10px 24px rgba(0,0,0,0.30),
            0 0 18px rgba(250,204,21,0.14),
            inset 0 1px 0 rgba(255,255,255,0.10) !important;
        }

        .jpDesktopPodium .jpDegenCard .jpRoundBadge {
          border-color: rgba(34,211,238,0.32) !important;
          background: rgba(10,35,55,0.40) !important;
          box-shadow:
            0 10px 24px rgba(0,0,0,0.30),
            0 0 18px rgba(34,211,238,0.14),
            inset 0 1px 0 rgba(255,255,255,0.10) !important;
        }


      /* ✅ Desktop-only: vertically center Last Winner + Degen stack with the jackpot game box. */
      @media (min-width: 980px) and (min-height: 680px) {
        .jpInner {
          align-items: stretch !important;
        }

        .jpPanel {
          align-self: stretch !important;
        }

        .jpDesktopPodium {
          grid-area: podium !important;
          align-self: center !important;
          justify-self: stretch !important;
          position: relative !important;
          top: auto !important;
          transform: none !important;
          margin-top: 0 !important;
          margin-bottom: 0 !important;
          display: flex !important;
          flex-direction: column !important;
          justify-content: center !important;
          gap: 14px !important;
          min-height: 0 !important;
        }

        .jpDesktopPodium .jpLastWinnerCard,
        .jpDesktopPodium .jpDegenCard {
          flex: 0 0 auto !important;
        }
      }

      @media (min-width: 1180px) and (min-height: 760px) {
        .jpDesktopPodium {
          gap: 16px !important;
        }
      }


      /* ✅ Mobile-only Jackpot revamp — PC/Desktop rules above stay unchanged. */
      @media (max-width: 767px) {
        .jpOuter {
          padding: 8px 8px 13px !important;
          min-height: 100dvh !important;
          align-items: flex-start !important;
        }

        .jpInner {
          max-width: 430px !important;
          gap: 10px !important;
          align-items: stretch !important;
        }

        .jpPanel {
          width: 100% !important;
          max-width: none !important;
          border-radius: 24px !important;
          border: 1px solid rgba(149,122,255,0.22) !important;
          background:
            radial-gradient(circle at 50% -8%, rgba(103,65,255,0.30), transparent 46%),
            radial-gradient(circle at 92% 24%, rgba(34,197,94,0.10), transparent 42%),
            rgba(9, 9, 15, 0.86) !important;
          box-shadow:
            0 22px 58px rgba(0,0,0,0.42),
            inset 0 1px 0 rgba(255,255,255,0.08) !important;
          backdrop-filter: blur(14px) !important;
          -webkit-backdrop-filter: blur(14px) !important;
          overflow: visible !important;
        }

        .jpPanel::before {
          opacity: 0.82 !important;
          background:
            radial-gradient(circle at 18% 0%, rgba(149,122,255,0.20), transparent 38%),
            linear-gradient(90deg, rgba(103,65,255,0.12), transparent 62%) !important;
        }

        .jpPanelInner {
          padding: 12px 10px 10px !important;
          gap: 10px !important;
          overflow: visible !important;
        }

        .jpControlsRow {
          display: grid !important;
          grid-template-columns: repeat(4, minmax(0, 1fr)) !important;
          grid-template-areas:
            "amount amount amount amount"
            "chipA chipB place place" !important;
          gap: 8px !important;
          align-items: stretch !important;
          width: 100% !important;
        }

        .jpInputWrap {
          grid-area: amount !important;
          min-width: 0 !important;
          max-width: none !important;
          width: 100% !important;
          padding: 10px !important;
          border-radius: 18px !important;
          border: 1px solid rgba(255,255,255,0.10) !important;
          background:
            radial-gradient(circle at 0% 0%, rgba(103,65,255,0.16), transparent 50%),
            rgba(0,0,0,0.26) !important;
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.06) !important;
        }

        .jpControlsRow > .jpChipOuter:nth-of-type(2) { grid-area: chipA !important; }
        .jpControlsRow > .jpChipOuter:nth-of-type(3) { grid-area: chipB !important; }
        .jpPlaceOuter { grid-area: place !important; }

        .jpInputLabel.jpBalanceInGame {
          min-height: 26px !important;
          margin-bottom: 8px !important;
          padding: 0 2px !important;
          display: flex !important;
          align-items: center !important;
          justify-content: space-between !important;
          gap: 8px !important;
          color: rgba(255,255,255,0.72) !important;
          font-size: 11px !important;
          letter-spacing: 0.04em !important;
        }

        .jpBalanceValue {
          min-height: 26px !important;
          padding: 5px 8px !important;
          border-radius: 999px !important;
          display: inline-flex !important;
          align-items: center !important;
          gap: 6px !important;
          background: rgba(255,255,255,0.055) !important;
          border: 1px solid rgba(255,255,255,0.10) !important;
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.05) !important;
        }

        .jpBalanceValue .jpSolInlineIcon {
          width: 14px !important;
          height: 14px !important;
        }

        .jpBetUsdText {
          min-height: 26px !important;
          padding: 5px 8px !important;
          border-radius: 999px !important;
          background: rgba(34,197,94,0.08) !important;
          border: 1px solid rgba(34,197,94,0.14) !important;
          color: rgba(220,252,231,0.88) !important;
          white-space: nowrap !important;
        }

        .jpInputIconWrap {
          height: 52px !important;
          border-radius: 16px !important;
          padding: 0 12px !important;
          gap: 10px !important;
          background: rgba(0,0,0,0.28) !important;
          border: 1px solid rgba(149,122,255,0.16) !important;
        }

        .jpInputIcon {
          width: 22px !important;
          height: 22px !important;
        }

        .jpInput {
          height: 52px !important;
          font-size: 25px !important;
          font-weight: 1000 !important;
          letter-spacing: -0.02em !important;
        }

        .jpChipOuter,
        .jpPlaceOuter {
          height: 46px !important;
          min-width: 0 !important;
        }

        .jpChipInner,
        .jpPlaceInner {
          height: 100% !important;
          border-radius: 15px !important;
        }

        .jpChipBtn,
        .jpPlaceBtn {
          height: 40px !important;
          width: 100% !important;
          padding: 0 8px !important;
          border-radius: 13px !important;
          font-size: 12.5px !important;
          font-weight: 1000 !important;
        }

        .jpPlaceBtn {
          background: linear-gradient(180deg, rgba(34,197,94,0.92), rgba(21,128,61,0.84)) !important;
          box-shadow: 0 0 24px rgba(34,197,94,0.20), inset 0 1px 0 rgba(255,255,255,0.16) !important;
        }

        .spStatsGrid {
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 8px !important;
        }

        .spTile {
          min-height: 74px !important;
          padding: 10px !important;
          border-radius: 18px !important;
          background:
            linear-gradient(180deg, rgba(255,255,255,0.055), rgba(255,255,255,0.028)),
            rgba(0,0,0,0.24) !important;
          border-color: rgba(149,122,255,0.16) !important;
        }

        .spValueRow {
          gap: 7px !important;
        }

        .spValue {
          font-size: 17px !important;
          letter-spacing: -0.02em !important;
        }

        .spLabel {
          margin-top: 5px !important;
          font-size: 10px !important;
          letter-spacing: 0.09em !important;
          color: rgba(207,200,255,0.68) !important;
        }

        .spBadge {
          width: 22px !important;
          height: 22px !important;
          border-radius: 9px !important;
        }

        .spBadgeImg {
          width: 14px !important;
          height: 14px !important;
        }

        .jpCumRow {
          display: grid !important;
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 8px !important;
          width: 100% !important;
        }

        .jpCumPill {
          min-height: 48px !important;
          border-radius: 17px !important;
          padding: 8px 10px !important;
          overflow: visible !important;
        }

        .jpCumInfoBtn {
          width: 22px !important;
          height: 22px !important;
          font-size: 12px !important;
          top: -8px !important;
          right: -6px !important;
        }

        .jpWheelOuter {
          width: 100% !important;
          max-width: none !important;
          margin-top: 0 !important;
          border-radius: 22px !important;
        }

        .jpWheelHeader {
          padding: 0 3px 7px !important;
        }

        .jpWheelTitleLeft,
        .jpWheelTitleRight {
          font-size: 11px !important;
          letter-spacing: 0.09em !important;
        }

        .jpWheelWrap {
          height: 108px !important;
          border-radius: 20px !important;
          background:
            radial-gradient(circle at 50% 0%, rgba(103,65,255,0.18), transparent 54%),
            rgba(0,0,0,0.24) !important;
          border-color: rgba(149,122,255,0.20) !important;
        }

        .jpWheelItem {
          width: 132px !important;
          height: 88px !important;
          border-radius: 17px !important;
          padding: 8px !important;
        }

        .jpWheelPfpWrap,
        .jpWheelPfp,
        .jpWheelPfpFallback {
          width: 34px !important;
          height: 34px !important;
          border-radius: 12px !important;
        }

        .jpWheelName {
          font-size: 11px !important;
          max-width: 102px !important;
        }

        .jpWheelAmt {
          font-size: 10px !important;
        }

        .spHint,
        .jpError {
          border-radius: 16px !important;
          font-size: 10.5px !important;
          padding: 10px 12px !important;
          line-height: 1.35 !important;
        }

        .jpEntriesCard {
          width: 100% !important;
          max-width: none !important;
          margin-top: 0 !important;
          padding: 12px !important;
          border-radius: 22px !important;
          border: 1px solid rgba(149,122,255,0.22) !important;
          background:
            radial-gradient(circle at 12% 0%, rgba(103,65,255,0.20), transparent 48%),
            radial-gradient(circle at 88% 100%, rgba(34,197,94,0.10), transparent 44%),
            rgba(9,9,15,0.84) !important;
          box-shadow: 0 16px 42px rgba(0,0,0,0.32), inset 0 1px 0 rgba(255,255,255,0.07) !important;
          backdrop-filter: blur(12px) !important;
          -webkit-backdrop-filter: blur(12px) !important;
        }

        .jpEntriesCard .spCardTitle {
          display: inline-flex !important;
          align-items: center !important;
          justify-content: center !important;
          min-height: 24px !important;
          padding: 0 10px !important;
          margin: 0 0 10px !important;
          border-radius: 999px !important;
          color: rgba(207,200,255,0.95) !important;
          border: 1px solid rgba(149,122,255,0.28) !important;
          background: rgba(103,65,255,0.10) !important;
          letter-spacing: 0.10em !important;
          text-transform: uppercase !important;
        }

        .jpEntriesMeta {
          margin-bottom: 10px !important;
          padding: 8px 9px !important;
          border-radius: 15px !important;
          background: rgba(255,255,255,0.040) !important;
          border: 1px solid rgba(255,255,255,0.075) !important;
          justify-content: center !important;
          gap: 8px !important;
        }

        .jpEntriesScroll {
          display: grid !important;
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 8px !important;
          max-height: 260px !important;
          overflow-y: auto !important;
          overflow-x: hidden !important;
          padding: 1px 2px 3px !important;
        }

        .jpEntryBox {
          min-height: 66px !important;
          border-radius: 17px !important;
          padding: 9px !important;
          gap: 8px !important;
          background:
            linear-gradient(180deg, rgba(255,255,255,0.060), rgba(255,255,255,0.028)),
            rgba(0,0,0,0.30) !important;
          border-color: rgba(149,122,255,0.18) !important;
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.06) !important;
        }

        .jpEntryPfp,
        .jpEntryPfpFallback {
          width: 34px !important;
          height: 34px !important;
          border-radius: 13px !important;
        }

        .jpEntryName {
          font-size: 11.5px !important;
          max-width: 96px !important;
        }

        .jpEntryAmt {
          font-size: 10.5px !important;
        }

        .jpEntryAmt .jpSolInline {
          min-height: 22px !important;
          padding: 3px 6px !important;
          border-radius: 999px !important;
          background: rgba(255,255,255,0.045) !important;
          border: 1px solid rgba(255,255,255,0.08) !important;
        }

        .jpDesktopPodium {
          width: 100% !important;
          max-width: none !important;
          display: grid !important;
          grid-template-columns: 1fr !important;
          gap: 10px !important;
          padding: 0 !important;
          margin-top: 0 !important;
          border: 0 !important;
          background: transparent !important;
          box-shadow: none !important;
          animation: none !important;
          overflow: visible !important;
        }

        .jpDesktopPodium::before,
        .jpDesktopPodium::after {
          display: none !important;
        }

        .jpDesktopPodium .jpLastWinnerCard,
        .jpDesktopPodium .jpDegenCard {
          width: 100% !important;
          min-height: 158px !important;
          padding: 16px 12px 14px !important;
          border-radius: 22px !important;
          text-align: center !important;
          overflow: hidden !important;
          backdrop-filter: blur(12px) !important;
          -webkit-backdrop-filter: blur(12px) !important;
        }

        .jpDesktopPodium .jpLastWinnerCard {
          border-color: rgba(250,204,21,0.34) !important;
          background:
            radial-gradient(circle at 50% -12%, rgba(250,204,21,0.22), transparent 56%),
            rgba(9,9,15,0.86) !important;
          box-shadow: 0 0 34px rgba(250,204,21,0.13), 0 16px 42px rgba(0,0,0,0.32), inset 0 1px 0 rgba(255,255,255,0.07) !important;
        }

        .jpDesktopPodium .jpDegenCard {
          border: 1px solid transparent !important;
          background:
            linear-gradient(rgba(9,9,15,0.92), rgba(9,9,15,0.92)) padding-box,
            conic-gradient(from 0deg, #ff004c, #ffb000, #fff200, #00ff85, #00c8ff, #7c3aed, #ff00cc, #ff004c) border-box !important;
          box-shadow: 0 16px 42px rgba(0,0,0,0.32), 0 0 28px rgba(34,211,238,0.10), inset 0 1px 0 rgba(255,255,255,0.07) !important;
        }

        .jpDesktopPodium .spCardTitle {
          position: relative !important;
          z-index: 3 !important;
          display: inline-flex !important;
          align-items: center !important;
          justify-content: center !important;
          min-height: 24px !important;
          padding: 0 10px !important;
          margin: 0 auto 10px !important;
          border-radius: 999px !important;
          font-size: 10.5px !important;
          letter-spacing: 0.10em !important;
          text-transform: uppercase !important;
        }

        .jpDesktopPodium .jpLastWinnerCard .spCardTitle {
          color: rgba(250,204,21,0.96) !important;
          border: 1px solid rgba(250,204,21,0.28) !important;
          background: rgba(250,204,21,0.09) !important;
        }

        .jpDesktopPodium .jpDegenCard .spCardTitle {
          color: rgba(224,242,254,0.96) !important;
          border: 1px solid rgba(34,211,238,0.26) !important;
          background: rgba(34,211,238,0.08) !important;
        }

        .jpDesktopPodium .jpRoundBadge {
          top: 10px !important;
          right: 10px !important;
          min-height: 22px !important;
          padding: 5px 8px !important;
          font-size: 10px !important;
          z-index: 4 !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] {
          width: 100% !important;
          flex-direction: column !important;
          justify-content: center !important;
          align-items: center !important;
          text-align: center !important;
          gap: 10px !important;
          position: relative !important;
          z-index: 2 !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div:first-child {
          width: 54px !important;
          height: 54px !important;
        }

        .jpDesktopPodium .jpLastWinnerCard img[alt="pfp"],
        .jpDesktopPodium .jpDegenCard img[alt="pfp"] {
          width: 54px !important;
          height: 54px !important;
          border-radius: 17px !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div[style*="line-height"] {
          width: 100% !important;
          display: flex !important;
          flex-direction: column !important;
          align-items: center !important;
          text-align: center !important;
          gap: 7px !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div[style*="line-height"] > div:first-child {
          max-width: 230px !important;
          font-size: 14px !important;
          font-weight: 1000 !important;
        }

        .jpDesktopPodium > .spCard > div[style*="display: flex"] > div[style*="line-height"] > div[style*="display: flex"] {
          justify-content: center !important;
          align-items: center !important;
          gap: 8px !important;
          margin: 0 auto !important;
        }

        .jpDesktopPodium .jpSolInline,
        .jpDesktopPodium .jpPctPill {
          min-height: 26px !important;
          padding: 5px 8px !important;
          border-radius: 999px !important;
          margin-left: auto !important;
          margin-right: auto !important;
        }

        .jpPendingReview {
          border-radius: 20px !important;
        }
      }


        /* ✅ Keep the original mobile bet controls/amount area sizing. */
        .jpControlsRow {
          display: flex !important;
          grid-template-columns: none !important;
          grid-template-areas: none !important;
          align-items: center !important;
          gap: 10px !important;
          width: 100% !important;
        }

        .jpInputWrap {
          grid-area: auto !important;
          flex: 1 1 auto !important;
          display: flex !important;
          flex-direction: column !important;
          gap: 6px !important;
          min-width: 0 !important;
          max-width: none !important;
          width: auto !important;
          padding: 0 !important;
          border-radius: 0 !important;
          border: 0 !important;
          background: transparent !important;
          box-shadow: none !important;
        }

        .jpControlsRow > .jpChipOuter:nth-of-type(2),
        .jpControlsRow > .jpChipOuter:nth-of-type(3),
        .jpPlaceOuter {
          grid-area: auto !important;
        }

        .jpInputLabel.jpBalanceInGame {
          min-height: 22px !important;
          margin-bottom: 0 !important;
          padding: 0 2px !important;
          display: flex !important;
          align-items: center !important;
          justify-content: space-between !important;
          gap: 8px !important;
          font-size: 12px !important;
          letter-spacing: 0 !important;
          color: #d8d2ff !important;
        }

        .jpBalanceValue {
          min-height: auto !important;
          padding: 0 !important;
          border-radius: 0 !important;
          display: inline-flex !important;
          align-items: center !important;
          gap: 7px !important;
          background: transparent !important;
          border: 0 !important;
          box-shadow: none !important;
        }

        .jpBalanceValue .jpSolInlineIcon {
          width: 15px !important;
          height: 15px !important;
        }

        .jpBetUsdText {
          min-height: auto !important;
          padding: 0 !important;
          border-radius: 0 !important;
          background: transparent !important;
          border: 0 !important;
          color: #cfc8ff !important;
          opacity: 0.72 !important;
          font-size: 11px !important;
          font-weight: 850 !important;
          white-space: nowrap !important;
        }

        .jpInputIconWrap {
          height: 44px !important;
          border-radius: 14px !important;
          padding: 0 12px !important;
          gap: 10px !important;
          background: rgba(103, 65, 255, 0.06) !important;
          border: 1px solid rgba(149, 122, 255, 0.28) !important;
        }

        .jpInputIcon {
          width: 18px !important;
          height: 18px !important;
        }

        .jpInput {
          height: 44px !important;
          font-size: 14px !important;
          font-weight: 900 !important;
          letter-spacing: -0.1px !important;
        }

        .jpChipOuter,
        .jpPlaceOuter {
          height: 44px !important;
          min-width: auto !important;
          width: fit-content !important;
          flex: 0 0 auto !important;
        }

        .jpChipInner,
        .jpPlaceInner {
          height: 100% !important;
          border-radius: 12px !important;
        }

        .jpChipBtn,
        .jpPlaceBtn {
          height: 38px !important;
          width: auto !important;
          padding: 0 12px !important;
          border-radius: 12px !important;
          font-size: 13px !important;
          font-weight: 1000 !important;
        }

        .jpPlaceBtn {
          background: rgba(103, 65, 255, 0.52) !important;
          box-shadow: none !important;
        }

        /* ✅ Mobile bottom nav clearance so Degen of the Day is fully visible. */
        .jpOuter {
          padding-bottom: calc(60px + env(safe-area-inset-bottom)) !important;
        }

        .jpDesktopPodium {
          margin-bottom: 8px !important;
        }

      @media (max-width: 370px) {
        .jpOuter { padding-left: 6px !important; padding-right: 6px !important; }
        .jpPanelInner { padding-left: 8px !important; padding-right: 8px !important; }
        .jpInput { font-size: 22px !important; }
        .spValue { font-size: 15px !important; }
        .jpEntriesScroll { grid-template-columns: 1fr !important; }
        .jpEntryName { max-width: 210px !important; }
      }



      /* ✅ Mobile fixes: cumulative jackpot glow containment + animated RGB Degen edge. */
      @media (max-width: 767px) {
        .jpCumPill {
          position: relative !important;
          isolation: isolate !important;
          overflow: visible !important;
          contain: none !important;
          border-radius: 17px !important;
          min-width: 0 !important;
          box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.08),
            0 10px 22px rgba(0,0,0,0.18) !important;
        }

        .jpCumPill::before {
          content: "" !important;
          position: absolute !important;
          inset: 0 !important;
          z-index: 0 !important;
          border-radius: inherit !important;
          pointer-events: none !important;
          opacity: 0.82 !important;
          filter: blur(0px) !important;
          transform: none !important;
        }

        .jpCumPill::after {
          content: "" !important;
          position: absolute !important;
          inset: 1px !important;
          z-index: 0 !important;
          border-radius: 16px !important;
          background: rgba(4,6,14,0.42) !important;
          pointer-events: none !important;
        }

        .jpCumPill > * {
          position: relative !important;
          z-index: 2 !important;
        }

        .jpCumBlue::before {
          background:
            radial-gradient(circle at 12% 50%, rgba(70,140,255,0.30), transparent 48%),
            linear-gradient(135deg, rgba(70,140,255,0.28), rgba(103,65,255,0.10) 55%, rgba(70,140,255,0.18)) !important;
        }

        .jpCumGold::before {
          background:
            radial-gradient(circle at 12% 50%, rgba(255,200,70,0.32), transparent 48%),
            linear-gradient(135deg, rgba(255,200,70,0.30), rgba(245,158,11,0.12) 55%, rgba(255,200,70,0.18)) !important;
        }

        .jpCumRow {
          overflow: visible !important;
          position: relative !important;
          z-index: 35 !important;
        }

        .jpCumInfoWrap {
          position: relative !important;
          z-index: 80 !important;
          overflow: visible !important;
          flex: 0 0 auto !important;
        }

        .jpCumInfoBtn {
          position: relative !important;
          z-index: 81 !important;
        }

        .jpCumInfoPop {
          position: absolute !important;
          top: calc(100% + 10px) !important;
          right: 0 !important;
          left: auto !important;
          bottom: auto !important;
          transform: none !important;
          z-index: 9999 !important;
          min-width: 170px !important;
          max-width: min(220px, calc(100vw - 30px)) !important;
          padding: 10px 12px !important;
          border-radius: 14px !important;
          border: 1px solid rgba(149, 122, 255, 0.24) !important;
          background: rgba(12, 12, 14, 0.96) !important;
          box-shadow: 0 18px 38px rgba(0,0,0,0.42), 0 0 24px rgba(103,65,255,0.14) !important;
          backdrop-filter: blur(10px) !important;
          -webkit-backdrop-filter: blur(10px) !important;
          text-align: left !important;
        }

        @property --jpDegenRgbAngleMobile {
          syntax: "<angle>";
          inherits: false;
          initial-value: 0deg;
        }

        @keyframes jpDegenRgbRingMobile {
          0% { --jpDegenRgbAngleMobile: 0deg; }
          100% { --jpDegenRgbAngleMobile: 360deg; }
        }

        .jpDesktopPodium .jpDegenCard {
          position: relative !important;
          isolation: isolate !important;
          overflow: hidden !important;
          border: 0 !important;
          border-radius: 22px !important;
          background:
            radial-gradient(circle at 50% -12%, rgba(168,85,247,0.20), transparent 58%),
            radial-gradient(circle at 50% 112%, rgba(14,165,233,0.12), transparent 60%),
            rgba(9,9,15,0.95) !important;
        }

        /* Mobile RGB border: true around-the-edge rotation without rotating/clipping
           a square layer. The conic gradient angle animates inside a rounded mask. */
        .jpDesktopPodium .jpDegenCard::before {
          content: "" !important;
          position: absolute !important;
          inset: 0 !important;
          z-index: 0 !important;
          display: block !important;
          border-radius: inherit !important;
          padding: 2px !important;
          background: conic-gradient(
            from var(--jpDegenRgbAngleMobile),
            #ff004c 0deg,
            #ffb000 45deg,
            #fff200 90deg,
            #00ff85 140deg,
            #00c8ff 190deg,
            #7c3aed 245deg,
            #ff00cc 305deg,
            #ff004c 360deg
          ) !important;
          animation: jpDegenRgbRingMobile 2.4s linear infinite !important;
          opacity: 0.98 !important;
          pointer-events: none !important;
          -webkit-mask:
            linear-gradient(#000 0 0) content-box,
            linear-gradient(#000 0 0) !important;
          -webkit-mask-composite: xor !important;
          mask:
            linear-gradient(#000 0 0) content-box,
            linear-gradient(#000 0 0) !important;
          mask-composite: exclude !important;
          transform: none !important;
        }

        .jpDesktopPodium .jpDegenCard::after {
          content: "" !important;
          position: absolute !important;
          inset: 2px !important;
          z-index: 1 !important;
          display: block !important;
          border-radius: 20px !important;
          background:
            radial-gradient(circle at 50% -12%, rgba(168,85,247,0.20), transparent 58%),
            radial-gradient(circle at 50% 112%, rgba(14,165,233,0.12), transparent 60%),
            rgba(9,9,15,0.95) !important;
          pointer-events: none !important;
        }

        .jpDesktopPodium .jpDegenCard > * {
          position: relative !important;
          z-index: 3 !important;
        }
      }


      /* ✅ Final spinner polish: modern 3D tiles + combined spin slots */
      .jpWheelOuter .jpWheelWrap{
        perspective: 900px;
      }

      .jpWheelOuter .jpWheelReel{
        transform-style: preserve-3d;
      }

      .jpWheelOuter .jpWheelItem{
        height: 68px;
        border-radius: 18px;
        border-color: rgba(177,155,255,0.34);
        background:
          radial-gradient(circle at 18% 0%, rgba(255,255,255,0.16), transparent 28%),
          linear-gradient(135deg, rgba(35, 25, 74, 0.92), rgba(8, 8, 18, 0.88) 48%, rgba(20, 10, 35, 0.92)) !important;
        transform: translate3d(0,0,0) perspective(420px) rotateX(6deg);
        box-shadow:
          inset 0 1px 0 rgba(255,255,255,0.18),
          inset 0 -12px 20px rgba(0,0,0,0.22),
          0 12px 24px rgba(0,0,0,0.30),
          0 0 22px rgba(103,65,255,0.14);
      }

      .jpWheelOuter .jpWheelItem::before{
        content:"";
        position:absolute;
        inset:0;
        border-radius:inherit;
        padding:1px;
        background:linear-gradient(135deg, rgba(255,255,255,0.34), rgba(149,122,255,0.18), rgba(0,229,255,0.10));
        -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
        -webkit-mask-composite: xor;
        mask-composite: exclude;
        opacity:0.75;
        pointer-events:none;
      }

      .jpWheelOuter .jpWheelItem::after{
        content:"";
        position:absolute;
        left:10%;
        right:10%;
        top:3px;
        height:1px;
        background:linear-gradient(90deg, transparent, rgba(255,255,255,0.55), transparent);
        opacity:0.55;
        pointer-events:none;
      }

      .jpWheelOuter .jpWheelItemWinner{
        border-color: rgba(255,216,96,0.78) !important;
        box-shadow:
          0 0 0 1px rgba(255,216,96,0.45),
          0 18px 38px rgba(0,0,0,0.45),
          0 0 26px rgba(255,216,96,0.32),
          0 0 46px rgba(149,122,255,0.30) !important;
      }

      .jpWheelOuter .jpWheelPfpWrap{
        box-shadow:
          inset 0 1px 0 rgba(255,255,255,0.18),
          0 0 0 1px rgba(255,255,255,0.08),
          0 0 18px rgba(149,122,255,0.24);
      }

      /* A single compositor layer moves the strip; avoid hundreds of tile layers. */
      .jpWheelOuter .jpWheelWrap.jpWheelMoving,
      .jpWheelOuter .jpWheelWrapSettling { perspective:none; }
      .jpWheelOuter .jpWheelMoving .jpWheelReel,
      .jpWheelOuter .jpWheelWrapSettling .jpWheelReel { transform-style:flat; }
      .jpWheelOuter .jpWheelMoving .jpWheelItem,
      .jpWheelOuter .jpWheelWrapSettling .jpWheelItem { transform:none!important; filter:none!important; animation:none!important; box-shadow:none!important; backface-visibility:visible; }
      .jpWheelOuter .jpWheelMoving .jpWheelItem::before,
      .jpWheelOuter .jpWheelMoving .jpWheelItem::after,
      .jpWheelOuter .jpWheelWrapSettling .jpWheelItem::before { animation:none!important; display:none; }
      .jpWheelOuter .jpWheelMoving .jpWheelPfpWrap,
      .jpWheelOuter .jpWheelWrapSettling .jpWheelPfpWrap {box-shadow:none;}
      .jpWheelSettlingFx {backdrop-filter:none!important;-webkit-backdrop-filter:none!important;animation:none!important;background:rgba(12,9,24,.38);}
      .jpWheelSettlingGlow {display:none;}
      .jpWheelOuter .jpWheelName,
      .jpWheelOuter .jpWheelAmt{
        text-shadow: 0 1px 8px rgba(0,0,0,0.55);
      }

      @media (max-width: 520px){
        .jpWheelOuter .jpWheelItem{
          height: 62px;
          border-radius: 16px;
          transform: translate3d(0,0,0);
        }
      }

      /* ✅ Mobile wheel tiles match PC proportions. Earlier mobile overrides made
         them narrow/tall; keep the same 150x68 card feel and let the reel scroll. */
      @media (max-width: 520px){
        .jpWheelOuter{
          max-width: 520px !important;
        }

        .jpWheelOuter .jpWheelWrap{
          height: 96px !important;
          border-radius: 18px !important;
        }

        .jpWheelOuter .jpWheelReel{
          top: 14px !important;
          gap: 10px !important;
          left: 10px !important;
          align-items: center !important;
        }

        .jpWheelOuter .jpWheelItem{
          width: ${WHEEL_ITEM_W}px !important;
          min-width: ${WHEEL_ITEM_W}px !important;
          max-width: ${WHEEL_ITEM_W}px !important;
          height: 68px !important;
          min-height: 68px !important;
          max-height: 68px !important;
          border-radius: 18px !important;
          padding: 10px 12px !important;
          gap: 10px !important;
          flex-direction: row !important;
          align-items: center !important;
          justify-content: flex-start !important;
        }

        .jpWheelOuter .jpWheelPfpWrap,
        .jpWheelOuter .jpWheelPfp,
        .jpWheelOuter .jpWheelPfpFallback{
          width: 34px !important;
          height: 34px !important;
          min-width: 34px !important;
          border-radius: 12px !important;
        }

        .jpWheelOuter .jpWheelMeta{
          gap: 2px !important;
          align-items: flex-start !important;
          text-align: left !important;
          min-width: 0 !important;
        }

        .jpWheelOuter .jpWheelName{
          font-size: 12px !important;
          max-width: 88px !important;
          white-space: nowrap !important;
          overflow: hidden !important;
          text-overflow: ellipsis !important;
        }

        .jpWheelOuter .jpWheelAmt{
          font-size: 11px !important;
          white-space: nowrap !important;
        }

        .jpWheelMultPillOverlay{
          left: calc(50% + ${WHEEL_ITEM_W / 2}px - 6px) !important;
        }
      }


        /* ✅ Mobile fix: keep SOL icon visible inside the wager amount input. */
        @media (max-width: 767px) {
          .jpInputIconWrap {
            overflow: visible !important;
          }

          .jpInputIconHolder {
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            width: 22px !important;
            height: 22px !important;
            min-width: 22px !important;
            flex: 0 0 22px !important;
            opacity: 1 !important;
            visibility: visible !important;
            position: relative !important;
            z-index: 3 !important;
            overflow: visible !important;
          }

          .jpInputIconWrap .jpInputIcon {
            display: block !important;
            visibility: visible !important;
            opacity: 1 !important;
            width: 18px !important;
            height: 18px !important;
            min-width: 18px !important;
            flex: 0 0 18px !important;
            object-fit: contain !important;
            max-width: none !important;
            transform: translateZ(0) !important;
          }

          .jpInput {
            min-width: 0 !important;
          }
        }

        /* ✅ Mobile fix: keep SOL icon visible beside Your Wager amount */
        @media (max-width: 680px) {
          .spTileYourWager,
          .spTileYourWager .spInner,
          .spTileYourWager .spValueRowYourWager {
            overflow: visible !important;
          }

          .spTileYourWager .spValueRowYourWager {
            display: flex !important;
            align-items: center !important;
            justify-content: flex-start !important;
            gap: 8px !important;
            flex-wrap: nowrap !important;
            min-width: 0 !important;
          }

          .spTileYourWager .spBadgeYourWager {
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            visibility: visible !important;
            opacity: 1 !important;
            width: 22px !important;
            height: 22px !important;
            min-width: 22px !important;
            flex: 0 0 22px !important;
            position: relative !important;
            z-index: 3 !important;
            overflow: visible !important;
            transform: translateZ(0) !important;
          }

          .spTileYourWager .spBadgeImgYourWager {
            display: block !important;
            visibility: visible !important;
            opacity: 1 !important;
            width: 14px !important;
            height: 14px !important;
            min-width: 14px !important;
            flex: 0 0 14px !important;
            object-fit: contain !important;
            max-width: none !important;
            transform: translateZ(0) !important;
          }

          .spTileYourWager .spValueAmountWrap {
            min-width: 0 !important;
            flex: 1 1 auto !important;
            display: flex !important;
            align-items: baseline !important;
            gap: 6px !important;
            flex-wrap: nowrap !important;
            overflow: visible !important;
          }
        }

      /* Ticket tier: apply consistently after desktop/mobile overrides. */
      .jpWheelOuter .jpWheelItem.jpGlowGray, .jpEntryBox.jpGlowGray {border-color:rgba(156,163,175,.68)!important;}
      .jpWheelOuter .jpWheelItem.jpGlowGray {background:linear-gradient(145deg,rgba(156,163,175,.15),rgba(10,9,18,.94) 75%)!important;}
      .jpWheelOuter .jpWheelItem.jpGlowPurple, .jpEntryBox.jpGlowPurple {border-color:rgba(170,95,255,.68)!important;}
      .jpWheelOuter .jpWheelItem.jpGlowPurple {background:linear-gradient(145deg,rgba(170,95,255,.15),rgba(10,9,18,.94) 75%)!important;}
      .jpWheelOuter .jpWheelItem.jpGlowPink, .jpEntryBox.jpGlowPink {border-color:rgba(244,114,182,.68)!important;}
      .jpWheelOuter .jpWheelItem.jpGlowPink {background:linear-gradient(145deg,rgba(244,114,182,.15),rgba(10,9,18,.94) 75%)!important;}
      .jpWheelOuter .jpWheelItem.jpGlowRed, .jpEntryBox.jpGlowRed {border-color:rgba(255,80,100,.68)!important;}
      .jpWheelOuter .jpWheelItem.jpGlowRed {background:linear-gradient(145deg,rgba(255,80,100,.15),rgba(10,9,18,.94) 75%)!important;}
      .jpWheelOuter .jpWheelItem.jpGlowGold, .jpEntryBox.jpGlowGold {border-color:rgba(255,200,70,.68)!important;}
      .jpWheelOuter .jpWheelItem.jpGlowGold {background:linear-gradient(145deg,rgba(255,200,70,.15),rgba(10,9,18,.94) 75%)!important;}
      /* Stable layout: fixed-width tiles never flex-shrink as the long strip mounts. */
      .jpWheelOuter .jpWheelWrap {perspective:none!important;}
      .jpWheelOuter .jpWheelReel {width:max-content;transform-style:flat!important;}
      .jpWheelOuter .jpWheelItem {flex:0 0 auto;transform:none!important;}
      .jpWheelOuter .jpWheelItem.jpWheelWinnerExpand {
        z-index:5;transform:scale(1.16)!important;transform-origin:center;
        transition:transform 420ms cubic-bezier(.2,.75,.25,1);
      }
      @media(prefers-reduced-motion:reduce){.jpWheelOuter .jpWheelItem.jpWheelWinnerExpand{transition:none!important;}}
      /* DRIPZ signature tickets — vertical artwork, fixed horizontal reel geometry. */
      .jpWheelOuter .jpWheelWrap {height: 192px !important;}
      .jpWheelOuter .jpWheelReel {top: 16px !important; gap: 10px !important; left: 10px !important;}
      .jpWheelOuter .jpWheelItem {
        width: ${WHEEL_ITEM_W}px !important; min-width:${WHEEL_ITEM_W}px !important; max-width:${WHEEL_ITEM_W}px !important;
        height: 160px !important; min-height:160px !important; max-height:160px !important;
        border-radius: 11px !important; padding: 0 !important; gap:0 !important;
        display:block !important; position:relative; overflow:hidden !important;
        isolation:isolate; flex:0 0 auto;
        background: radial-gradient(ellipse at 50% 37%,var(--jp-accent-soft,#29233c),transparent 58%),linear-gradient(145deg,#1c1b2a,#10121e 75%) !important;
      }
      .jpWheelOuter .jpWheelItem.jpGlowGray {--jp-accent:#9ca3af;--jp-accent-soft:#9ca3af22;}
      .jpWheelOuter .jpWheelItem.jpGlowPurple {--jp-accent:#aa5fff;--jp-accent-soft:#aa5fff33;}
      .jpWheelOuter .jpWheelItem.jpGlowPink {--jp-accent:#f472b6;--jp-accent-soft:#f472b633;}
      .jpWheelOuter .jpWheelItem.jpGlowRed {--jp-accent:#ff5064;--jp-accent-soft:#ff506433;}
      .jpWheelOuter .jpWheelItem.jpGlowGold {--jp-accent:#ffc846;--jp-accent-soft:#ffc84633;}
      .jpWheelOuter .jpWheelItem::before,.jpWheelOuter .jpWheelItem::after {display:none!important;}
      .jpWheelOuter .jpSignatureDrip {position:absolute;top:0;left:0;width:100%;height:42px;color:var(--jp-accent,#9ca3af);opacity:.78;pointer-events:none;z-index:1;}
      .jpWheelOuter .jpSignatureWatermark {position:absolute;width:98px;height:98px;object-fit:contain;top:25px;left:calc(50% - 49px);opacity:.10;pointer-events:none;}
      .jpWheelOuter .jpWheelPfpWrap {position:absolute!important;top:30px;left:calc(50% - 28px);width:56px!important;height:56px!important;min-width:56px!important;border:0;background:none;overflow:visible!important;border-radius:50%!important;z-index:2;box-shadow:none;}
      .jpWheelOuter .jpWheelPfpInner {width:100%;height:100%;box-sizing:border-box;border:2px solid var(--jp-accent,#9ca3af);border-radius:50%;overflow:hidden;background:#222337;}
      .jpWheelOuter .jpWheelPfp,.jpWheelOuter .jpWheelPfpFallback {width:100%!important;height:100%!important;min-width:0!important;border-radius:50%!important;object-fit:cover;}
      .jpWheelOuter .jpWheelPfpFallback {display:grid;place-items:center;color:#fff;font-size:24px;font-weight:900;}
      .jpWheelOuter .jpWheelMeta {position:absolute;top:93px;left:10px;right:10px;bottom:8px;display:flex;flex-direction:column;align-items:stretch!important;text-align:center!important;gap:5px;z-index:2;}
      .jpWheelOuter .jpWheelTopRow {display:block;min-width:0;}
      .jpWheelOuter .jpWheelName {font-size:12px!important;font-weight:850;line-height:15px;max-width:100%!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;}
      .jpWheelOuter .jpSignatureWager {display:flex;flex-direction:column;align-items:center;justify-content:center;flex:1;min-height:0;border:1px solid var(--jp-accent-soft,#ffffff22);border-radius:7px;background:#090b14bb;gap:2px;}
      .jpWheelOuter .jpWheelAmt {display:flex;justify-content:center;align-items:center;font-size:13px!important;font-weight:850;color:#fff;opacity:1;line-height:15px;white-space:nowrap;}
      .jpWheelOuter .jpSignatureOdds {color:var(--jp-accent,#cfc8ff);font-size:10px;font-weight:750;line-height:12px;}
      .jpWheelOuter .jpSignatureWaiting {font-size:11px;color:#a2a2b8;}

      .jpWheelOuter .jpWheelWrap::before {content:"";position:absolute;bottom:1px;left:50%;transform:translateX(-50%);border-left:8px solid transparent;border-right:8px solid transparent;border-bottom:12px solid #e5dfff;z-index:6;pointer-events:none;}
      .jpWheelOuter .jpWheelMultPillOverlay {top: 3px!important;}
      /* Neon Impact: fixed reel geometry, glossy liquid, one animated winner overlay. */
      .jpWheelOuter .jpWheelItem.jpGlowGray {--jp-accent:#cbd5e1;--jp-accent-soft:#cbd5e126;}
      .jpWheelOuter .jpWheelItem.jpGlowPurple {--jp-accent:#aa5fff;--jp-accent-soft:#aa5fff26;}
      .jpWheelOuter .jpWheelItem.jpGlowPink {--jp-accent:#ff36e8;--jp-accent-soft:#ff36e826;}
      .jpWheelOuter .jpWheelItem.jpGlowRed {--jp-accent:#ff526e;--jp-accent-soft:#ff526e26;}
      .jpWheelOuter .jpWheelItem.jpGlowGold {--jp-accent:#ffcd35;--jp-accent-soft:#ffcd3526;}
      .jpWheelOuter .jpWheelItem[class*="jpGlow"] {border:1px solid var(--jp-accent)!important;background:radial-gradient(ellipse at 50% 26%,var(--jp-accent-soft),transparent 66%),linear-gradient(160deg,#151320,#080911 70%,var(--jp-accent-soft))!important;box-shadow:inset 0 0 8px var(--jp-accent-soft),0 0 8px var(--jp-accent-soft)!important;}
      .jpWheelOuter .jpSignatureDrip {height:42px;opacity:1;filter:drop-shadow(0 2px 2px var(--jp-accent));}
      .jpWheelOuter .jpSignatureDrip path:first-child {fill:currentColor;}
      .jpWheelOuter .jpSignatureDrip::after {content:none;}
      .jpWheelOuter .jpSignatureWatermark {opacity:.045;}
      .jpWheelOuter .jpSignatureWager {border-color:var(--jp-accent)!important;background:linear-gradient(180deg,#11101bdd,#090911ee);box-shadow:inset 0 0 8px var(--jp-accent-soft);}
      .jpWheelOuter .jpWheelPfpInner {box-shadow:0 0 8px var(--jp-accent-soft);}

      .jpWheelOuter .jpWheelMoving .jpSignatureDrip,.jpWheelOuter .jpWheelWrapSettling .jpSignatureDrip {filter:none;}
      .jpWheelOuter .jpWheelMoving .jpWheelItem[class*="jpGlow"] {box-shadow:none!important;}
      .jpWheelOuter .jpNeonImpact {position:absolute;left:50%;top:16px;width:${WHEEL_ITEM_W}px;height:160px;transform:translateX(-50%);z-index:8;pointer-events:none;color:#fff;}










      /* Sculpted liquid metal and extruded neon ticket frames. Geometry unchanged. */
      .jpWheelOuter .jpWheelItem[class*="jpGlow"] {border:2px solid var(--jp-accent)!important;border-radius:14px!important;background:radial-gradient(ellipse at 50% 12%,var(--jp-accent-soft),transparent 60%),linear-gradient(112deg,#ffffff09 0%,transparent 24%,transparent 75%,#ffffff08 100%),linear-gradient(180deg,#151421,#080910 67%,#161221)!important;box-shadow:inset 0 0 0 1px #ffffff70,inset 0 0 9px var(--jp-accent),inset 0 -5px 0 #0009,0 3px 0 #080710,0 5px 0 var(--jp-accent-soft),0 0 12px var(--jp-accent-soft)!important;}
      .jpWheelOuter .jpWheelItem[class*="jpGlow"]::before {display:block!important;content:"";position:absolute;inset:2px;padding:0;border:1px solid #ffffff38;border-radius:10px;background:linear-gradient(105deg,#ffffff18,transparent 12%,transparent 88%,#ffffff12);mask:none;-webkit-mask:none;pointer-events:none;z-index:0;}
      .jpWheelOuter .jpWheelItem[class*="jpGlow"]::after {display:block!important;content:"";position:absolute;left:0;right:0;top:32%;height:43%;background:linear-gradient(90deg,#fff 0%,transparent 2%,transparent 98%,#fff 100%);opacity:.55;pointer-events:none;z-index:1;}
      .jpWheelOuter .jpSignatureDrip {height:36px;filter:drop-shadow(0 3px 2px #000c) drop-shadow(0 0 4px var(--jp-accent));}
      .jpWheelOuter .jpSignatureDrip path:first-child {fill:currentColor;}
      .jpWheelOuter .jpWheelPfpInner {border:2px solid var(--jp-accent);box-shadow:0 0 0 1px #ffffff7a,0 3px 0 #05040a,0 0 12px var(--jp-accent-soft);}
      .jpWheelOuter .jpSignatureWager {border:1px solid var(--jp-accent)!important;border-radius:9px;background:linear-gradient(180deg,#ffffff0e,#080911 48%,#151421);box-shadow:inset 0 1px 0 #ffffff50,inset 0 -2px 0 #0009,0 2px 0 #0009;}
      .jpWheelOuter .jpSignatureOdds {color:#e6e2ef;font-size:10px;}

      .jpWheelOuter .jpWheelMoving .jpWheelItem[class*="jpGlow"],.jpWheelOuter .jpWheelWrapSettling .jpWheelItem[class*="jpGlow"] {box-shadow:inset 0 0 0 1px #ffffff55,inset 0 -3px 0 #0008!important;}
      .jpWheelOuter .jpWheelMoving .jpSignatureDrip,.jpWheelOuter .jpWheelWrapSettling .jpSignatureDrip {filter:none;}








      /* Compact neutral spinner housing; ticket tier colors remain independent. */
      .jpWheelOuter .jpWheelWrap {
        border:1px solid #394659!important;
        background:linear-gradient(180deg,#202b3b 0%,#101722 8%,#080c14 24%,#080c14 78%,#131d2b 94%,#222d3c 100%)!important;
        box-shadow:inset 0 1px 0 #b8cbe52b,inset 0 -2px 0 #829bb51c,0 3px 9px #0005,0 0 15px #9fbde51a!important;
      }
      .jpWheelOuter .jpWheelWrapSettling::after {box-shadow:inset 0 0 0 1px #a5bed51a;}
      .jpWheelOuter .jpWheelMarkerArrow {border-top-color:#c4d3e7;filter:drop-shadow(0 1px 3px #9db8d54d);}
      .jpWheelOuter .jpWheelWrap::before {border-bottom-color:#c4d3e7;}
      .jpWheelOuter .jpWheelSettlingFx {background:#0c142060!important;}

      /* Typography-only multiplier: no frame, tint, lightning or particles. */
      .jpMultiplierType {
        position:absolute;left:50%;top:58%;width:max-content;max-width:${WHEEL_ITEM_W}px;
        white-space:nowrap;text-align:center;line-height:1.05;
        font-size:clamp(25px,3vw,35px);font-weight:1000;font-style:italic;
        letter-spacing:-1.5px;font-variant-numeric:tabular-nums;
        color:#fff;text-shadow:0 1px 0 #d2d2db,0 2px 0 #777786,0 3px 0 #343443,0 5px 7px #000,2px 0 3px #000,-2px 0 3px #000;
        transform-origin:center;animation:jpMultiplierTypeMotion 2500ms both;
      }
      @keyframes jpMultiplierTypeMotion {
        0% {opacity:0;transform:translate(-50%,-175%) scale(1.35);}
        12% {opacity:1;transform:translate(-50%,-50%) scale(1.2,.8);}
        14% {transform:translate(-50%,-50%) scale(1);}
        25%,45%,65% {transform:translate(-50%,-50%) scale(1.12);}
        35%,55%,70% {transform:translate(-50%,-50%) scale(.97);}
        79% {transform:translate(-50%,-50%) scale(1.55);}
        90% {transform:translate(-50%,-50%) scale(1.25);}
        100% {opacity:1;transform:translate(-50%,-50%) scale(1.22);}
      }
      @media(prefers-reduced-motion:reduce){.jpMultiplierType{animation:none;transform:translate(-50%,-50%);}}
      .jpWheelOuter .jpSignatureWaiting {visibility:hidden;}
      .jpWheelOuter .jpWheelMeta {gap:8px!important;}
      .jpWheelOuter .jpSignatureWager {flex:0 0 26px;min-height:26px;}
      .jpWheelOuter .jpWheelTotalLabel {font-size:8px;line-height:8px;font-weight:750;letter-spacing:.025em;color:#d7cfff;white-space:nowrap;}
      .jpWheelOuter .jpSignatureWager:has(.jpWheelTotalLabel) {gap:0;}
      .jpWheelOuter .jpSignatureWager:has(.jpWheelTotalLabel) .jpWheelAmt {line-height:13px;}

      /* Keep the progressive jackpot popovers above both spinner renderers. */
      .jpCumRow { position: relative !important; z-index: 35 !important; overflow: visible !important; isolation: isolate; }
      .jpCumPill, .jpCumInfoWrap { overflow: visible !important; }
      .jpCumPill.jpCumInfoOpen { z-index: 2 !important; }
      .jpCumInfoWrap { position: relative !important; z-index: 80 !important; }
      .jpCumInfoPop { z-index: 9999 !important; }
      .jpWheelOuter { position: relative !important; z-index: 0 !important; isolation: isolate; }

      /* Optional cylinder view; the original 2D layout is untouched. */
      .jpWheelOuter .jpWheelWrap[data-cylinder-ready="true"] > .jpWheelReel {opacity:0!important;pointer-events:none;}
      .jpWheelOuter .jpCylinderLayer {position:absolute;inset:0;z-index:3;overflow:hidden;pointer-events:none;isolation:isolate;contain:layout paint;}
      .jpWheelOuter .jpCylinderLayer .jpWheelItem.jpCylinderCard {position:absolute!important;margin:0!important;transform:var(--jp-cylinder-transform)!important;transform-origin:center!important;transition:none!important;backface-visibility:hidden!important;}
      .jpWheelOuter .jpWheelWrap[data-cylinder-ready="true"] {background:radial-gradient(ellipse at 50% 50%,#19283b 0%,#080c14 72%)!important;box-shadow:inset 0 2px 0 #9db8d544,inset 0 -3px 0 #9db8d533,0 3px 12px #0007!important;}
@media(prefers-reduced-motion:reduce){.jpWheelReel{animation:none!important;}}

`,
    []
  );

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
    <div className={styles.homeWrap} data-dripz-weather-region="page" data-dripz-weather-position="relative">
      <SeasonalBackdrop />
      <style>{css + `

.jpLuxShowcase{grid-area:podium;display:grid;gap:10px;width:100%;max-width:520px;min-width:0;align-self:center;justify-self:stretch;box-sizing:border-box}
.jpLuxTile{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:8px 5px 10px;background:#141522;border:1px solid #343047;border-radius:12px;box-sizing:border-box;min-width:0}
.jpLuxSpot{--accent:#e7b94e;--top:#5d4c2b;--front:#30291f;display:flex;flex-direction:column;align-items:center;min-width:0;position:relative;padding:5px 3px 0;text-align:center;background:radial-gradient(ellipse at 50% 40%,color-mix(in srgb,var(--accent) 12%,transparent),transparent 73%);box-sizing:border-box}
.jpLuxSpot.purple{--accent:#bba0ff;--top:#49335e;--front:#2b203d}.jpLuxSpot.blue{--accent:#65caff;--top:#23485e;--front:#1d3040}
.jpLuxLabel{color:var(--accent);font-size:clamp(9px,1vw,11px);font-weight:800;text-transform:uppercase;line-height:1.15;min-height:25px;display:flex;align-items:center;justify-content:center}
.jpLuxAvatarWrap{position:relative;width:52px;height:52px;margin:3px auto 12px;flex:none}.jpLuxAvatarButton{display:block;border:1.6px solid var(--accent);border-radius:50%;width:100%;height:100%;padding:0;overflow:hidden;background:#202337;cursor:pointer;box-sizing:border-box}.jpLuxAvatarButton:disabled{cursor:default}.jpLuxAvatar{display:block;width:100%;height:100%;object-fit:cover}.jpLuxAvatarButton:disabled .jpLuxAvatar{object-fit:contain;padding:5px;box-sizing:border-box}.jpLuxLevel{position:absolute;top:-5px;right:-14px;z-index:2;white-space:nowrap;font-size:9px;font-weight:900;padding:1px 5px;border-radius:5px;background:#151522;pointer-events:none}
.jpLuxName{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:none;border:0;padding:0;color:#f1eff8;font-size:11px;font-weight:800;line-height:16px;cursor:pointer}.jpLuxName:disabled{cursor:default}.jpLuxDetail{font-size:9px;color:#aaa6bb;line-height:13px;min-height:13px;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;margin-bottom:4px}
.jpLuxPlatform{width:95%;margin-top:auto;position:relative;padding-top:10px;padding-bottom:5px;box-sizing:border-box}.jpLuxPlatform::before{content:"";position:absolute;top:0;left:0;right:0;height:11px;background:var(--top);clip-path:polygon(12% 0,88% 0,100% 100%,0 100%);border-bottom:1px solid var(--accent)}.jpLuxPlatform::after{content:"";position:absolute;bottom:0;left:-3%;width:106%;height:5px;background:#302b40;border-radius:1px}.jpLuxFace{height:35px;display:flex;align-items:center;justify-content:center;gap:4px;background:linear-gradient(180deg,var(--front),#111321);border:1px solid #454052;border-top-color:var(--accent);box-sizing:border-box;color:var(--accent);font-size:clamp(10px,1.1vw,14px);font-weight:900;font-variant-numeric:tabular-nums;white-space:nowrap}.jpLuxFace img{width:13px;height:13px;object-fit:contain}
@media(max-width:720px){.jpLuxShowcase{max-width:none;align-self:stretch}.jpLuxLabel{font-size:10px}.jpLuxFace{font-size:13px}}

/* DRIPZ — refined wager controls. Paint-only overrides; original geometry stays intact. */
.jpControlsRow .jpInputIconWrap {
  background: linear-gradient(180deg,rgba(8,6,20,.66),rgba(103,65,255,.10)) !important;
  border-color: rgba(149,122,255,.38) !important;
  box-shadow: inset 0 2px 5px #0006,inset 0 -1px 0 #957aff22,0 2px 7px #0003 !important;
  transition: border-color .18s ease,box-shadow .18s ease,background .18s ease;
}
.jpControlsRow .jpInputIconWrap:focus-within {
  border-color: #a68aff !important;
  box-shadow: inset 0 2px 5px #0005,0 0 0 2px #957aff26,0 0 14px #6741ff30 !important;
}
.jpControlsRow .jpInput {
  font-variant-numeric: tabular-nums;
  caret-color: #bcaaff;
  text-shadow: 0 1px 2px #0005;
}
.jpControlsRow .jpInput::placeholder {color:#cfc8ff80;}
.jpControlsRow .jpBalanceValue {
  text-shadow:0 1px 3px #0009,0 0 10px #957aff33;
  font-variant-numeric:tabular-nums;
}
.jpControlsRow .jpBalanceValue .jpSolInlineIcon {
  filter:drop-shadow(0 1px 3px #6741ff66);
}
.jpControlsRow .jpBetUsdText {
  font-variant-numeric:tabular-nums;
  opacity:.9 !important;
}
.jpControlsRow .jpChipOuter,.jpControlsRow .jpPlaceOuter {
  background:linear-gradient(180deg,#957aff24,#6741ff08) !important;
  border-color:#957aff48 !important;
  box-shadow:inset 0 1px 0 #ffffff10,0 3px 6px #0005 !important;
}
.jpControlsRow .jpChipInner,.jpControlsRow .jpPlaceInner {
  box-shadow:inset 0 1px 4px #0006;
}
.jpControlsRow .jpChipBtn,.jpControlsRow .jpPlaceBtn {
  position:relative;
  overflow:hidden;
  font-variant-numeric:tabular-nums;
  text-shadow:0 1px 2px #0007;
  transition:filter .16s ease,transform .13s ease,box-shadow .16s ease,border-color .16s ease;
  -webkit-tap-highlight-color:transparent;
}
.jpControlsRow .jpChipBtn {
  background:linear-gradient(180deg,rgba(149,122,255,.30),rgba(103,65,255,.19) 48%,rgba(103,65,255,.26)) !important;
  border-color:#957aff66 !important;
  box-shadow:inset 0 1px 0 #ffffff24,inset 0 -2px 0 #0004,0 2px 4px #0004 !important;
}
.jpControlsRow .jpPlaceBtn {
  background:linear-gradient(180deg,rgba(149,122,255,.75),rgba(103,65,255,.65) 49%,rgba(103,65,255,.48)) !important;
  border-color:#b29aff99 !important;
  box-shadow:inset 0 1px 0 #ffffff45,inset 0 -2px 0 #0005,0 2px 5px #0005 !important;
}
.jpControlsRow .jpPlaceGlow {
  inset:0 !important;
  height:auto !important;
  background:linear-gradient(115deg,transparent 30%,#ffffff24 48%,transparent 65%) !important;
  transform:translateX(-120%);
  opacity:0;
  transition:transform .45s ease,opacity .2s ease;
}
@media(hover:hover) and (pointer:fine) {
  .jpControlsRow .jpInputIconWrap:hover:not(:focus-within) {border-color:#957aff99 !important;}
  .jpControlsRow .jpChipBtn:hover:not(:disabled),
  .jpControlsRow .jpPlaceBtn:hover:not(:disabled) {
    filter:brightness(1.13);
    border-color:#c5b4ff !important;
  }
  .jpControlsRow .jpPlaceBtn:hover:not(:disabled) .jpPlaceGlow {
    transform:translateX(120%);opacity:1;
  }
}
.jpControlsRow .jpChipBtn:active:not(:disabled),
.jpControlsRow .jpPlaceBtn:active:not(:disabled) {
  transform:translateY(1px);
  filter:brightness(.91);
  box-shadow:inset 0 2px 5px #0007 !important;
}
.jpControlsRow .jpChipBtn:focus-visible,
.jpControlsRow .jpPlaceBtn:focus-visible {
  outline:2px solid #c5b4ff;
  outline-offset:2px;
}
.jpControlsRow .jpChipBtn:disabled,.jpControlsRow .jpPlaceBtn:disabled {
  opacity:.55;
  filter:saturate(.7);
  cursor:not-allowed;
}
.jpControlsRow .jpPlaceBtn[aria-busy="true"] .jpPlaceGlow {
  opacity:.8;
  animation:jpControlBusySweep 1.6s linear infinite;
}
@keyframes jpControlBusySweep {
  from {transform:translateX(-120%);}
  to {transform:translateX(120%);}
}
@media(prefers-reduced-motion:reduce) {
  .jpControlsRow .jpInputIconWrap,.jpControlsRow .jpChipBtn,
  .jpControlsRow .jpPlaceBtn,.jpControlsRow .jpPlaceGlow {
    transition:none !important;animation:none !important;
  }
  .jpControlsRow .jpChipBtn:active:not(:disabled),
  .jpControlsRow .jpPlaceBtn:active:not(:disabled) {transform:none;}
}

`}</style>

      <div className="jpOuter" data-dripz-weather-content>
        <div className="jpInner">
          <div data-dripz-weather-surface="jackpot-controls" className="jpPanel">
            <div className="jpPanelInner">
              <div className="jpControlsRow">
                <div className="jpInputWrap">
                  <div className="jpInputLabel jpBalanceInGame">
                    {walletAddress ? (
                      <span className="jpBalanceValue">
                        <img
                          src={SOLANA_SRC}
                          className="jpSolInlineIcon"
                          alt="SOL"
                          draggable={false}
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display =
                              "none";
                          }}
                        />
                        <strong>{balanceSol}</strong>
                      </span>
                    ) : (
                      <span className="jpBalanceValue">Connect wallet</span>
                    )}

                    <span className="jpBetUsdText">
                      {(() => {
                        const n = Number(amountSol || "0");
                        if (!Number.isFinite(n) || n <= 0) return "~$0.00";
                        if (!solUsd || solUsd <= 0) return "~$—";
                        const usd = n * solUsd;
                        if (!Number.isFinite(usd)) return "~$—";
                        return solUsd ? `~$${usd.toFixed(2)}` : "~$—";
                      })()}
                    </span>
                  </div>

                  <div
                    className="jpInputIconWrap"
                    style={{ position: "relative" }}
                  >
                    <div
                      className="jpInputIconHolder"
                      style={{
                        background: "transparent",
                        border: "none",
                        padding: 0,
                        margin: 0,
                        display: "flex",
                        alignItems: "center",
                      }}
                    >
                      <img
                        src={SOLANA_SRC}
                        className="jpInputIcon"
                        alt="SOL"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.display =
                            "none";
                        }}
                      />
                    </div>

                    <input
                      className="jpInput"
                      aria-label="Wager amount in SOL"
                      placeholder={minSol}
                      value={amountSol}
                      onChange={(e) =>
                        setAmountSol(normalizeWagerInput(e.target.value))
                      }
                      aria-invalid={amountInvalid}
                      inputMode="decimal"
                    />
                  </div>
                </div>

                <div className="jpChipOuter">
                  <div className="jpChipInner">
                    <button
                      type="button"
                      className="jpChipBtn"
                      onClick={() => addAmount(0.1)}
                      disabled={txBusy !== ""}
                    >
                      +0.1
                    </button>
                  </div>
                </div>

                <div className="jpChipOuter">
                  <div className="jpChipInner">
                    <button
                      type="button"
                      className="jpChipBtn"
                      onClick={() => addAmount(1)}
                      disabled={txBusy !== ""}
                    >
                      +1
                    </button>
                  </div>
                </div>

                <div className="jpPlaceOuter">
                  <div className="jpPlaceInner">
                    <button
                      type="button"
                      className="jpPlaceBtn"
                      aria-busy={txBusy === "enter"}
                      onClick={onEnter}
                      disabled={enterDisabled}
                      title={wagerIssue||undefined}
                    >
                      {reviewingPending ? "Review transaction" : walletAddress && !roundFresh ? "Refreshing…" : presentationPending ? "Finishing..." : "Place Bet"}
                      <span className="jpPlaceGlow" />
                    </button>
                  </div>
                </div>
              </div>

              {reviewingPending && <div className="jpPendingReview" role="status">
                <div>Previous transaction needs review.</div>
                {pending?.signature && <a href={`https://explorer.solana.com/tx/${pending.signature}`} target="_blank" rel="noopener noreferrer">View transaction</a>}
                <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:8}}>
                  <button type="button" className="jpChipBtn" onClick={()=>void reviewPending()} disabled={checkingPending}>Check status</button>
                  <button type="button" className="jpChipBtn" onClick={dismissPending} disabled={checkingPending}>Dismiss after checking</button>
                </div>
              </div>}
              <div className="spStatsGrid">
                <div data-dripz-weather-surface="jackpot-stat" className="spTile">
                  <div className="spGlow" />
                  <div className="spInner">
                    <div className="spValueRow">
                      <div className="spBadge">
                        <img
                          src={SOLANA_SRC}
                          className="spBadgeImg"
                          alt="SOL"
                          draggable={false}
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display =
                              "none";
                          }}
                        />
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "baseline",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <div className="spValue">{potSol}</div>
                        <div
                          style={{
                            color: "rgba(255,255,255,0.58)",
                            fontSize: 12,
                            fontWeight: 700,
                            lineHeight: 1.1,
                          }}
                        >
                          {potUsdText}
                        </div>
                      </div>
                    </div>
                    <div className="spLabel">Jackpot Value</div>
                  </div>
                </div>

                <div data-dripz-weather-surface="jackpot-stat" className="spTile spTileYourWager">
                  <div className="spGlow" style={{ opacity: 0.12 }} />
                  <div className="spInner">
                    <div className="spValueRow spValueRowYourWager">
                      <div className="spBadge spBadgeYourWager">
                        <img
                          src={SOLANA_SRC}
                          className="spBadgeImg spBadgeImgYourWager"
                          alt="SOL"
                          draggable={false}
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display =
                              "none";
                          }}
                        />
                      </div>
                      <div
                        className="spValueAmountWrap"
                        style={{
                          display: "flex",
                          alignItems: "baseline",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <div className="spValue">{yourWagerSol}</div>
                        <div
                          style={{
                            color: "rgba(255,255,255,0.58)",
                            fontSize: 12,
                            fontWeight: 700,
                            lineHeight: 1.1,
                          }}
                        >
                          {yourWagerUsdText}
                        </div>
                      </div>
                    </div>
                    <div className="spLabel">Your Wager</div>
                  </div>
                </div>

                <div data-dripz-weather-surface="jackpot-stat" className="spTile">
                  <div className="spGlow" style={{ opacity: 0.1 }} />
                  <div className="spInner">
                    <div className="spValueRow">
                      <div className="spValue">{yourChancePct}%</div>
                    </div>
                    <div className="spLabel">Your Chance</div>
                  </div>
                </div>

                <div data-dripz-weather-surface="jackpot-stat" className="spTile">
                  <div className="spGlow" style={{ opacity: 0.14 }} />
                  <div className="spInner">
                    <div className="spValueRow">
                      <div className="spValue"><JackpotRollingTime key={statsRound?.id || "no-round"} label={timeLabel} /></div>
                    </div>
                    <div className="spLabel">Time Remaining</div>
                  </div>
                </div>
              </div>

                            {/* ✅ NEW: cumulative jackpots (pill row) */}
<div className="jpCumRow">
  <div data-dripz-weather-surface="progressive" className={`jpCumPill jpCumBlue ${cumInfoOpen === "jp1" ? "jpCumInfoOpen" : ""}`}>
    <div
      className="spValueRow"
      style={{ width: "100%", justifyContent: "center" }}
    >
      <div className="spBadge">
        <img
          src={SOLANA_SRC}
          className="spBadgeImg"
          alt="SOL"
          draggable={false}
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.display = "none";
          }}
        />
      </div>

      <div className="spValue" style={{ fontSize: 16 }}>
        {cumJp1Sol}
      </div>
    </div>

    <div className="jpCumInfoWrap" ref={cumInfoOpen === "jp1" ? cumInfoWrapRef : null}>
      <button
        type="button"
        className="jpCumInfoBtn jpCumInfoBtnBlue"
        aria-label="JP1 odds"
        onClick={(e) => {
          e.stopPropagation();
          playJackpotClick();
          setCumInfoOpen((prev) => (prev === "jp1" ? null : "jp1"));
        }}
      >
        ?
      </button>
      {cumInfoOpen === "jp1" ? (
        <div className="jpCumInfoPop" role="dialog" aria-label="JP1 odds info">
          <div className="jpCumInfoTitle">Mini Jackpot</div>
          <div className="jpCumInfoText" style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            
            <span className="jpSolInline">
              <img src={SOLANA_SRC} className="jpSolInlineIcon" alt="SOL" draggable={false} />
              <span>{cumJp1Sol}</span>
            </span>
          </div>
          <div className="jpCumInfoText">{cumJp1UsdText}</div>
          <div className="jpCumInfoText">Odds: {cumJp1OddsText}</div>
        </div>
      ) : null}
    </div>
  </div>

  <div data-dripz-weather-surface="progressive" className={`jpCumPill jpCumGold ${cumInfoOpen === "jp2" ? "jpCumInfoOpen" : ""}`}>
    <div
      className="spValueRow"
      style={{ width: "100%", justifyContent: "center" }}
    >
      <div className="spBadge">
        <img
          src={SOLANA_SRC}
          className="spBadgeImg"
          alt="SOL"
          draggable={false}
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.display = "none";
          }}
        />
      </div>

      <div className="spValue" style={{ fontSize: 16 }}>
        {cumJp2Sol}
      </div>
    </div>

    <div className="jpCumInfoWrap" ref={cumInfoOpen === "jp2" ? cumInfoWrapRef : null}>
      <button
        type="button"
        className="jpCumInfoBtn jpCumInfoBtnGold"
        aria-label="JP2 odds"
        onClick={(e) => {
          e.stopPropagation();
          playJackpotClick();
          setCumInfoOpen((prev) => (prev === "jp2" ? null : "jp2"));
        }}
      >
        ?
      </button>
      {cumInfoOpen === "jp2" ? (
        <div className="jpCumInfoPop" role="dialog" aria-label="JP2 odds info">
          <div className="jpCumInfoTitle">Mega Jackpot</div>
          <div className="jpCumInfoText" style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            
            <span className="jpSolInline">
              <img src={SOLANA_SRC} className="jpSolInlineIcon" alt="SOL" draggable={false} />
              <span>{cumJp2Sol}</span>
            </span>
          </div>
          <div className="jpCumInfoText">{cumJp2UsdText}</div>
          <div className="jpCumInfoText">Odds: {cumJp2OddsText}</div>
        </div>
      ) : null}
    </div>
  </div>
</div>



              <JackpotWheel
                titleLeft={wheelRoundId ? `ROUND ${formatRoundBadge(wheelRoundId)}` : "JACKPOT"}
                titleRight={wheelTitleRightMemo}
                verifyControl={<button type="button" className="jpVerifyTrigger" ref={proofButtonRef} aria-haspopup="dialog" aria-expanded={proofOpen} onClick={()=>{playJackpotClick();setProofOpen(true);}}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/></svg><span>Verify</span></button>}
                list={wheelDisplayList}
                reel={wheelDisplayReel}
                translateX={wheelTranslate}
                transition={wheelDisplayTransition}
                highlightAccountId={wheelHighlightAccount}
                staticWinnerGlowEnabled={wheelMode === "RESULT"}
                onTransitionEnd={onWheelTransitionEnd}
                wrapRef={wheelWrapRef}
                slowSpin={wheelMode === "SLOW" && wheelReel.length === 0}
                slowMs={WHEEL_SLOW_TILE_MS}
                onSlowLoop={onWheelSlowLoop}
                                winnerStopIndex={wheelStopIndex}
                winnerFxActive={winnerFxActive}
                winnerFxAccountId={winnerFxAccountId}
                winnerFxMult={pendingWinnerFxRef.current?.winnerStakeLamports && biLamports(spinningRound?.prize_lamports)>0n ? winnerFxMult : null}
                formatMult={formatMult}
                settlingBlurActive={settlingBlurActive}
                launchStage={launchStage}

              />

              <div className="spHint" role="status" style={{position:"absolute",width:1,height:1,padding:0,margin:-1,overflow:"hidden",clipPath:"inset(50%)",whiteSpace:"nowrap",border:0}}>
                {hybridStatusText
                  ? hybridStatusText
                  : phase === "EXPIRED"
                  ? "Lobby expired · awaiting cancellation and eligible refunds…"
                  : paused
                  ? "Paused"
                  : phase === "WAITING"
                  ? (isHybridVersion(round?.version)?"Waiting for players · hybrid randomness":"Waiting for players…")
                  : phase === "RUNNING"
                  ? "Taking entries…"
                  : phase === "ENDED"
                  ? (round?.request_seed_hex ? "Awaiting ORAO fulfillment and settlement…" : "Betting closed · awaiting randomness request…")
                  : wheelMode === "RESULT" && revealedRound?.winner
                  ? `Winner: ${shortenAccount(revealedRound.winner)}`
                  : "Each ticket represents a wager. Odds are its share of the total pot."}
              </div>

              <dialog className="jpProofPanel" ref={proofDialogRef} aria-labelledby="jp-proof-title" onCancel={()=>{playJackpotClick();setProofOpen(false);}} onClose={()=>{setProofOpen(false);proofButtonRef.current?.focus();}} onClick={e=>{if(e.target===e.currentTarget){const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom){playJackpotClick();setProofOpen(false);}}}}>
                <div className="jpProofTop"><div id="jp-proof-title" className="jpProofHeading">Round verification {proofRound ? formatRoundBadge(proofRound.id) : ""}</div><button type="button" className="jpProofClose" aria-label="Close verification" onClick={()=>{playJackpotClick();setProofOpen(false);}}>×</button></div>
                {proofPanel(proofRound, proofRevealed)}
                {revealedRound && revealedRound.id !== proofRound?.id && <details><summary>Last settled round {formatRoundBadge(revealedRound.id)}</summary>{proofPanel(revealedRound,true)}</details>}
                <div style={{fontSize:11,color:"#a2a2a2",marginTop:12}}>Hybrid jackpots combine ORAO VRF and drand Quicknet. New v8 rounds request ORAO after an on-chain betting freeze. No private server seed. Public chain data may be available before the animation completes. Uncommitted rounds may expire; after commitment there is no automatic oracle-failure refund.</div>
              </dialog>
            </div>
          </div>

          {/* ✅ Entries card ABOVE Last Winner */}
          <div data-dripz-weather-surface="jackpot-entries" className="spCard spCardWithRound jpEntriesCard">
            <div className="spCardTitle">Entries</div>


{(() => {
  const _r =
    ticketRoundId || round?.id || "";
  const _t = formatRoundBadge(_r);
  return _t ? <div className="jpRoundBadge">{_t}</div> : null;
})()}

            <div className="jpEntriesMeta">
<div>
                Tickets:{" "}
                <span style={{ color: "#fff", opacity: 0.95 }}>
                  {entryTicketCount}
                </span>
              </div>
            </div>

            {shownEntries.some(e=>e.aggregate) && <div className="jpEntriesMeta">Individual ticket history unavailable · showing verified wallet totals. Retrying automatically.</div>}
            <div className="jpEntriesScroll">
              {shownEntries.length ? (
                shownEntries.map((it, idx) => {
                  const waiting = isWaitingAccountId(it.accountId);
                  const glow = waiting ? "" : ticketGlowClass(it.amountLamports);
                  return (
                    <div
                      className={`jpEntryBox ${glow} ${
                        it.isOptimistic ? "jpWheelItemOptimistic" : ""
                      }`}
                      key={`${it.key}_${idx}`}
                    >
                      {(() => {
  const lv = Number(it.level || 1);
  const c = levelHexColor(lv);
  const ringBorder = hexToRgba(c, 0.55);
  const ringGlow = hexToRgba(c, 0.18);

  const ringStyle = {
    border: `1px solid ${ringBorder}`,
    boxShadow: `0 0 0 1px ${hexToRgba(c, 0.14)}, 0 0 12px ${ringGlow}`,
  };

const waiting = isWaitingAccountId(it.accountId);

const onOpen = () => {
  if (waiting) return; // don’t open for waiting tiles
  openProfileModal(it.accountId);
};

return it.pfpUrl ? (
  <img
    src={normalizePfpUrl(it.pfpUrl || "") || DRIPZ_SRC}
    referrerPolicy="no-referrer"
    className="jpEntryPfp"
    alt="pfp"
    style={{
      ...ringStyle,
      cursor: waiting ? "default" : "pointer",
    }}
    draggable={false}
    onClick={onOpen}
    onKeyDown={(e) => {
      if (e.key === "Enter" || e.key === " ") {e.preventDefault();onOpen();}
    }}
    tabIndex={waiting ? -1 : 0}
    role={waiting ? undefined : "button"}
    onError={(e) => {
      if(e.currentTarget.getAttribute("src")!==DRIPZ_SRC)e.currentTarget.src=DRIPZ_SRC;
    }}
  />
) : (
  <div
    className="jpEntryPfpFallback"
    style={{
      ...ringStyle,
      cursor: waiting ? "default" : "pointer",
    }}
    onClick={onOpen}
    onKeyDown={(e) => {
      if (e.key === "Enter" || e.key === " ") {e.preventDefault();onOpen();}
    }}
    tabIndex={waiting ? -1 : 0}
    role={waiting ? undefined : "button"}
  />
);

})()}


                      <div className="jpEntryMeta">
                        <div className="jpEntryName">
                          {it.username || shortenAccount(it.accountId)}
                          {it.aggregate ? " · Total" : ""}
                          {it.isOptimistic ? (
                            <span
                              style={{
                                marginLeft: 8,
                                opacity: 0.65,
                                fontWeight: 800,
                              }}
                            >
                              pending
                            </span>
                          ) : null}
                        </div>
                        <div className="jpEntryAmt">
  <span className="jpSolInline">
    <img
      src={SOLANA_SRC}
      className="jpSolInlineIcon"
      alt="SOL"
      draggable={false}
      onError={(e) => {
        (e.currentTarget as HTMLImageElement).style.display = "none";
      }}
    />
    <span>{lamportsToSol(it.amountLamports, 4)}</span>
  </span>
  {typeof it.chancePct === "number" && <span className="jpTicketOdds"> · {it.chancePct > 0 && it.chancePct < 0.01 ? "<0.01" : it.chancePct.toFixed(2)}%</span>}
</div>

                      </div>
                    </div>
                  );
                })
              ) : (
                <div
                  style={{
                    position: "relative",
                    zIndex: 1,
                    color: "#A2A2A2",
                    fontWeight: 900,
                    fontSize: 12,
                  }}
                >
                  No entries yet.
                </div>
              )}
            </div>
          </div>

<div className="jpLuxShowcase">
  {[[{label:"Last Winner",tone:"gold",winner:lastWinner},{label:"Degen of the Day",tone:"purple",winner:degenOfDay}], [{label:"Mini Jackpot",tone:"blue",winner:miniWinner},{label:"Mega Jackpot",tone:"gold",winner:megaWinner}]].map((pair,index)=>(
    <section data-dripz-weather-surface="jackpot-podium" className="jpLuxTile" key={index} aria-label={index===0?"Jackpot winners":"Progressive jackpot winners"}>
      {pair.map(({label,tone,winner})=>(
        <div className={`jpLuxSpot ${tone}`} key={label}>
          <div className="jpLuxLabel">{label}</div>
          <div className="jpLuxAvatarWrap">
            <button type="button" className="jpLuxAvatarButton" disabled={!winner} onClick={()=>winner&&openProfileModal(winner.accountId)} aria-label={winner?`View ${winner.username||winner.accountId} profile`:"Waiting for winner"}>
              <img key={`${winner?.accountId||"waiting"}:${winner?.pfpUrl||DRIPZ_SRC}`} className="jpLuxAvatar" referrerPolicy="no-referrer" src={normalizePfpUrl(winner?.pfpUrl||"")||DRIPZ_SRC} alt={winner?"Player avatar":"DRIPZ"} draggable={false} onError={e=>{if(e.currentTarget.getAttribute("src")!==DRIPZ_SRC)e.currentTarget.src=DRIPZ_SRC;}}/>
            </button>
            {winner && xpLevelCacheRef.current.has(winner.accountId) && <span className="jpLuxLevel" style={levelBadgeStyle(xpLevelCacheRef.current.get(winner.accountId)!)}>Lvl {xpLevelCacheRef.current.get(winner.accountId)}</span>}
          </div>
          <button type="button" className="jpLuxName" disabled={!winner} onClick={()=>winner&&openProfileModal(winner.accountId)}>{winner?(winner.username||(profileCacheRef.current.has(winner.accountId)?shortenAccount(winner.accountId):"Loading profile…")):"Waiting"}</button>
          <div className="jpLuxDetail">{winner?(typeof winner.chancePct==="number"&&Number.isFinite(winner.chancePct)?`${winner.chancePct>0&&winner.chancePct<0.01?"<0.01":winner.chancePct.toFixed(2)}%`:"—"):(index===1?"No recorded winner":"Awaiting winner")}</div>
          <div className="jpLuxPlatform"><div className="jpLuxFace">{winner?.prizeLamports?<><img src={SOLANA_SRC} alt="SOL" draggable={false}/>{lamportsToSolPretty(winner.prizeLamports,4)}</>:"— SOL"}</div></div>
        </div>
      ))}
    </section>
  ))}
</div>

          {profileModalAccountId && (
            <PlayerProfilePopup
              accountId={profileModalAccountId}
              fallbackName={profileCacheRef.current.get(profileModalAccountId)?.username || undefined}
              fallbackAvatar={profileCacheRef.current.get(profileModalAccountId)?.pfp_url || undefined}
              fallbackLevel={xpLevelCacheRef.current.get(profileModalAccountId)}
              onClose={closeProfileModal}
            />
          )}

          {winOpen && winWinner === walletAddress ? (
            <div className="jpModalOverlay" onMouseDown={closeWinModal}>
              <div className="jpModal jpVictory" ref={winDialogRef} role="dialog" aria-modal="true" aria-labelledby="jpVictoryTitle" onMouseDown={e=>e.stopPropagation()}>
                {WINNER_BG_SRC && <img className="jpVictoryBackground" src={WINNER_BG_SRC} alt="" aria-hidden="true" draggable={false} decoding="async" onError={e=>{e.currentTarget.hidden=true;}}/>}
                <div className="jpVictoryGlow" aria-hidden="true"/>
                <div className="jpModalInner jpVictoryInner">
                  <div className="jpVictoryAvatar">
                    <img key={winIdentity?.wallet===winWinner?winIdentity.avatar:winWinner} src={normalizePfpUrl(winIdentity?.wallet===winWinner?winIdentity.avatar:profileCacheRef.current.get(winWinner)?.pfp_url || "") || DRIPZ_SRC} alt="Winning player" draggable={false} referrerPolicy="no-referrer" onError={e=>{if(e.currentTarget.getAttribute("src")!==DRIPZ_SRC)e.currentTarget.src=DRIPZ_SRC;}}/>
                    {winIdentity?.wallet===winWinner && winIdentity.level!==null && <span className="jpVictoryLevel" style={levelBadgeStyle(winIdentity.level)}>Lvl {winIdentity.level}</span>}
                  </div>
                  <div className="jpVictoryName">{winIdentity?.wallet===winWinner?winIdentity.name:profileCacheRef.current.get(winWinner)?.username || shortenAccount(winWinner)}</div>
                  <h2 id="jpVictoryTitle">Jackpot winner</h2>
                  <div className="jpVictoryRound">Round {formatRoundBadge(winRoundId)}</div>
                  <div className="jpVictoryPrize">
                    <span>Total prize</span>
                    <strong><img src={SOLANA_SRC} alt="" draggable={false}/>{lamportsToSol((biLamports(winPrizeLamports)+biLamports(winBonusLamports)).toString(),4)} <small>SOL</small></strong>
                  </div>
                  <div className="jpVictoryBreakdown">
                    <div><span>Jackpot prize</span><b>{lamportsToSol(winPrizeLamports || "0",4)} SOL</b></div>
                    {winBonusLabel && biLamports(winBonusLamports)>0n && <div><span>{winBonusLabel}</span><b>+{lamportsToSol(winBonusLamports,4)} SOL</b></div>}
                  </div>
                  <div className="jpVictoryStatus" role="status">{revealedRound?.id===winRoundId ? (revealedRound.paid ? "Payout confirmed on-chain" : "Payout pending on-chain claim") : "Payout status not available"}</div>
                  <button type="button" className="jpModalBtn jpVictoryClose" onClick={closeWinModal}>Close</button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
      </div>
    </div>
  );
}

export default Home;