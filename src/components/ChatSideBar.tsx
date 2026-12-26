import { readLinkedDisplayAccounts, displayRent, watchDisplayAccounts } from "@/solana/liveRead";
import { CORE, GAMES, pda, le64, asBig, assertMainnet, decode } from "@/solana/client";
import { account, checked, profile as coreProfile, xp as coreXp, buildAirdrop, sendChecked, rawAmount } from "@/solana/actions";
"use client";

import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";


import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { playSound, unlockAudio } from "@/audio";
import { notify } from "@/notifications/index";
import { playEffect } from "@/audio/engine";
import { send as chatSend } from "@/audio/chat/send";
import { receive as chatReceive } from "@/audio/chat/receive";

function chatClick() {
  const started = performance.now();
  void unlockAudio().then(() => {
    if (performance.now() - started < 150) playSound("uiClick");
  });
}
import PlayerProfilePopup from "@/components/PlayerProfilePopup";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { chatClient as supabase, CHAT_TABLE, CHAT_NETWORK, CHAT_NETWORK_LABEL, CHAT_GENESIS, CHAT_EVENTS_TABLE, type ChatEventRow } from "@/lib/chat";
import { queueChatEvent, flushChatEvents } from "@/lib/chatEvents";
import { safeProfileImage } from "@/lib/jackpotSafety";
import { pendingSubmission, submissionInFlight, checkPendingSubmission, SUBMISSION_EVENT, SubmissionUncertainError, WalletContextChangedError } from "@/solana/submissionRecovery";
import { useDripzAuth } from "@/lib/DripzAuthProvider";
import { useChatModeration } from "@/lib/chatModeration";
import { allowedActions, isMessageId, formatRestrictionNotice, restrictionNoticeKey, shouldNotifyRestriction, isNearChatBottom, chatComposerAccess, observeRestriction, type ChatRestriction, type RestrictionNoticeRecord, type RestrictionObservation } from "@/lib/chatModerationModel";
import { StaffBadge } from "@/components/ChatModerationControls";
import ChatPng from "@/assets/chat.png";
import EmojiBtnPng from "@/assets/emojichat.png";
import ReplyPng from "@/assets/reply.png";
import DripzImg from "@/assets/dripz.png";
import SolanaImg from "@/assets/solana.png";
import OnlinePng from "@/assets/online.png";
import AirdropTipImg from "@/assets/airdrop-tip.png";


// ✅ icon sources (Vite)
const CHAT_ICON_SRC = (ChatPng as any)?.src ?? (ChatPng as any);
// Use degen.png in the Chat header only; retain chat.png for the floating launcher.
const DEGEN_ICON_ASSETS = import.meta.glob("/src/assets/degen.png", {
  eager: true,
  import: "default",
}) as Record<string, string>;
const DEGEN_ICON_SRC = DEGEN_ICON_ASSETS["/src/assets/degen.png"] || CHAT_ICON_SRC;
// Optional transparent background artwork; the underlying glass card also works without it.
const AIRDROP_GRID_ASSETS = import.meta.glob("/src/assets/airdrop-grid.png", {
  eager: true,
  import: "default",
}) as Record<string, string>;
const AIRDROP_GRID_SRC = AIRDROP_GRID_ASSETS["/src/assets/airdrop-grid.png"];

// Chat event artwork is optional: prefer optimized WebP, then PNG.
// Missing images fall back to the same themed glass card, with no failed import.
type ChatEventArtKind = "jackpot" | "coinflip" | "tip";
const CHAT_EVENT_ART_ASSETS = import.meta.glob([
  "/src/assets/jackpotbigwin.{webp,png}",
  "/src/assets/coinflipbigwin.{webp,png}",
  "/src/assets/playertip.{webp,png}",
], { eager: true, import: "default" }) as Record<string, string>;
const chatEventArtSrc = (stem: string): string | undefined =>
  CHAT_EVENT_ART_ASSETS[`/src/assets/${stem}.webp`] ||
  CHAT_EVENT_ART_ASSETS[`/src/assets/${stem}.png`];
const CHAT_EVENT_ART: Record<ChatEventArtKind, string | undefined> = {
  jackpot: chatEventArtSrc("jackpotbigwin"),
  coinflip: chatEventArtSrc("coinflipbigwin"),
  tip: chatEventArtSrc("playertip"),
};

function ChatEventArtwork({ kind }: { kind: ChatEventArtKind }) {
  const src = CHAT_EVENT_ART[kind];
  if (!src) return null;
  return (
    <span aria-hidden="true" className="dripz-chat-event-art"
      style={{ backgroundImage: `url(${JSON.stringify(src)})` }} />
  );
}
const EMOJI_BTN_SRC = (EmojiBtnPng as any)?.src ?? (EmojiBtnPng as any);
const REPLY_ICON_SRC = (ReplyPng as any)?.src ?? (ReplyPng as any);

// ✅ Vite/Next-safe src resolve
const DRIPZ_FALLBACK_SRC = (DripzImg as any)?.src ?? (DripzImg as any);
const SOLANA_SRC = (SolanaImg as any)?.src ?? (SolanaImg as any);
const ONLINE_ICON_SRC = (OnlinePng as any)?.src ?? (OnlinePng as any);
const AIRDROP_TIP_SRC = (AirdropTipImg as any)?.src ?? (AirdropTipImg as any);


// ✅ Auto-load all emojis from /src/assets/emojis
// Add/remove files there and they appear automatically.
const EMOJI_GLOB = import.meta.glob(
  "/src/assets/emojis/*.{png,jpg,jpeg,gif,webp,svg}",
  {
    eager: true,
    import: "default",
  }
) as Record<string, string>;

// Big-win reactions are selected from a fixed allowlist of local assets.
// Support both the existing emojis folder and the alternate emojies spelling.
const BIG_WIN_EMOJIES_GLOB = import.meta.glob(
  "/src/assets/emojies/*.gif",
  { eager: true, import: "default" }
) as Record<string, string>;
const BIG_WIN_GIF_NAMES = [
  "cat.gif", "catdance.gif", "catwoah.gif", "pepebigeyes.gif",
  "pepemoneyrain.gif", "peperobber.gif", "vibingrabbit.gif", "pepeshooting.gif",
] as const;
const BIG_WIN_GIFS = BIG_WIN_GIF_NAMES.map((name) =>
  BIG_WIN_EMOJIES_GLOB[`/src/assets/emojies/${name}`] ||
  EMOJI_GLOB[`/src/assets/emojis/${name}`]
).filter((url): url is string => typeof url === "string" && url.length > 0);

function bigWinGif(eventId: string): string | undefined {
  if (!BIG_WIN_GIFS.length) return undefined;
  // Deterministic pseudo-random selection, stable across clients and refreshes.
  let hash = 2166136261;
  for (let i = 0; i < eventId.length; i++) {
    hash = Math.imul(hash ^ eventId.charCodeAt(i), 16777619);
  }
  return BIG_WIN_GIFS[(hash >>> 0) % BIG_WIN_GIFS.length];
}

type EmojiItem = { name: string; url: string; label: string };

// Token format stored in DB so everyone can render the same emoji:
// :emoji:smile:
const EMOJI_TOKEN_PREFIX = ":emoji:";
const EMOJI_TOKEN_SUFFIX = ":";

type Message = {
  id: string;
  role: "system" | "user";
  text: string;

  displayName: string;
  level: number;

  accountId?: string;

  serverId?: string;
  createdAt?: string;

  event?: ChatEventRow;
  pending?: boolean;
  failed?: boolean;
};

type ProfileView =
  | {
      account_id: string;
      username: string;
      pfp_url: string;
      pfp_hash?: string;
      updated_at_ms: string;
    }
  | null;

type PlayerXPView = {
  player: string;
  xp_milli: string;
  xp: string;
  level: string;
};

type AirdropConfigView = {
  owner: string;
  xp_program_id: string;
  paused: boolean;
  tip_duration_sec: string;
  join_duration_sec: string;
  reserve_bps: string;
  base_weight: string;
  level_multiplier: string;
  treasury_balance_lamports: string;
  active_round_id: string;
  next_round_id: string;
  next_round_at_ms?: string;
  airdrop_interval_sec?: string;
};

type AirdropRoundView = {
  round_id: string;
  state: "TIP" | "JOIN" | "ENDED";
  started_at_ms: string;
  tip_ends_at_ms: string;
  join_ends_at_ms: string;
  ended_at_ms?: string;
  reserved_from_treasury_lamports: string;
  tipped_lamports: string;
  total_pot_lamports: string;
  participants_count: string;
  total_weight: string;
  created_by: string;
  ended_by?: string;
};

type ProfileUpdateEventDetail = {
  accountId: string;
  username?: string;
  pfp_url?: string;
  updated_at_ms?: string;
};

// Solana programs
const PROFILE_PROGRAM_ID = CORE.toBase58();

const XP_PROGRAM_ID = CORE.toBase58();

const COINFLIP_PROGRAM_ID = GAMES.toBase58();

const JACKPOT_PROGRAM_ID = GAMES.toBase58();

const REWARDS_PROGRAM_ID = CORE.toBase58();

// Limits
const MAX_MESSAGES = 50;
const COOLDOWN_MS = 3000;

// Persist chat open/closed state across refreshes
const CHAT_OPEN_KEY = "dripz_chat_open";

// Persist unsent draft text per account so users don't lose what they typed
const CHAT_DRAFT_KEY_PREFIX = `dripz_chat_draft_v2:${CHAT_NETWORK}`;

// ✅ Keep chat under navbar (offset from top in px)
const NAVBAR_HEIGHT_PX = 72;

const CHAT_MAX_LENGTH = 2000;

function envBoolFlag(name: string, fallback: boolean) {
  const raw = String((import.meta as any)?.env?.[name] || "")
    .trim()
    .toLowerCase();

  if (!raw) return fallback;
  if (["1", "true", "yes", "on", "enabled", "active"].includes(raw)) return true;
  if (["0", "false", "no", "off", "disabled", "inactive"].includes(raw)) return false;
  return fallback;
}

const TIP_NOTIFICATIONS_ENABLED = envBoolFlag(
  "VITE_TIP_NOTIFICATIONS_ENABLED",
  true
);

type ChatRow = {
  id: string;
  created_at: string;
  account_id: string;
  display_name: string;
  level: number | string | null;
  text: string;
};

function isSafeChatRow(row: ChatRow): boolean {
  return typeof row?.id === "string" && typeof row.text === "string" &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.account_id) &&
    Array.from(row.text).length <= CHAT_MAX_LENGTH && !row.text.trimStart().startsWith("[[tip|");
}

type ReplyTo = {
  // id of the message being replied to (server id or local id)
  messageId: string;

  // who wrote the original message (best-effort; may be missing for system msgs)
  accountId?: string;

  // display name of original author (captured at reply-time)
  displayName: string;

  // short snippet of the original message (captured at reply-time)
  snippet: string;
};

type NameMenuState = {
  open: boolean;
  x: number;
  y: number;
  message?: Message;
};

/* ---------------- Reply helpers (stored inside message text) ----------------
   We avoid requiring a Supabase schema change by encoding reply metadata into the
   message "text" as a hidden header line that we strip at render-time.

   Format:
     [[reply|<msgId>|<accountId>|<b64(displayName)>|<b64(snippet)>]]
     <actual message text...>
--------------------------------------------------------------------------- */

const REPLY_HDR_PREFIX = "[[reply|";
const REPLY_HDR_SUFFIX = "]]";

function safeB64Encode(s: string): string {
  try {
    // unicode-safe b64
    return btoa(unescape(encodeURIComponent(s)));
  } catch {
    try {
      return btoa(s);
    } catch {
      return "";
    }
  }
}

function safeB64Decode(s: string): string {
  try {
    return decodeURIComponent(escape(atob(s)));
  } catch {
    try {
      return atob(s);
    } catch {
      return "";
    }
  }
}

function buildReplyHeader(r: ReplyTo): string {
  const acct = r.accountId ? String(r.accountId) : "";
  const nameB64 = safeB64Encode(r.displayName || "");
  const snipB64 = safeB64Encode(r.snippet || "");
  return `${REPLY_HDR_PREFIX}${r.messageId}|${acct}|${nameB64}|${snipB64}${REPLY_HDR_SUFFIX}`;
}

function parseReplyHeader(text: string): { reply: ReplyTo | null; body: string } {
  const s = String(text || "");
  if (!s.startsWith(REPLY_HDR_PREFIX)) return { reply: null, body: s };

  const end = s.indexOf(REPLY_HDR_SUFFIX);
  if (end === -1) return { reply: null, body: s };

  const header = s.slice(0, end + REPLY_HDR_SUFFIX.length);
  const rest = s.slice(end + REPLY_HDR_SUFFIX.length);
  const body = rest.startsWith("\n") ? rest.slice(1) : rest;

  // header inner: reply|msgId|acct|nameB64|snipB64
  const inner = header.slice(REPLY_HDR_PREFIX.length, header.length - REPLY_HDR_SUFFIX.length);
  const parts = inner.split("|");

  if (parts.length < 4) return { reply: null, body: s };

  const [messageId, accountId, nameB64, snipB64] = parts;
  const displayName = safeB64Decode(nameB64) || "";
  const snippet = safeB64Decode(snipB64) || "";

  if (!messageId) return { reply: null, body: s };

  return {
    reply: {
      messageId,
      accountId: accountId ? accountId : undefined,
      displayName: displayName || "Unknown",
      snippet: snippet || "",
    },
    body,
  };
}

function stripReplyHeaderForText(s: string): string {
  return stripLegacyReplyPrefix(parseReplyHeader(s).body);
}

const TIP_EVENT_PREFIX = "[[tip|";
const TIP_EVENT_SUFFIX = "]]";

function buildTipEventText(args: {
  fromAccountId: string;
  toAccountId: string;
  fromDisplayName: string;
  toDisplayName: string;
  amountSol: string;
}) {
  const fromAcct = String(args.fromAccountId || "").trim();
  const toAcct = String(args.toAccountId || "").trim();
  const fromNameB64 = safeB64Encode(String(args.fromDisplayName || "").trim());
  const toNameB64 = safeB64Encode(String(args.toDisplayName || "").trim());
  const amount = String(args.amountSol || "").trim();

  return `${TIP_EVENT_PREFIX}${fromAcct}|${toAcct}|${fromNameB64}|${toNameB64}|${amount}${TIP_EVENT_SUFFIX}`;
}

function parseTipEventText(text: string): {
  fromAccountId: string;
  toAccountId: string;
  fromDisplayName: string;
  toDisplayName: string;
  amountSol: string;
} | null {
  const s = String(text || "").trim();
  if (!s.startsWith(TIP_EVENT_PREFIX) || !s.endsWith(TIP_EVENT_SUFFIX)) return null;

  const inner = s.slice(TIP_EVENT_PREFIX.length, s.length - TIP_EVENT_SUFFIX.length);
  const parts = inner.split("|");
  if (parts.length < 5) return null;

  const [fromAccountId, toAccountId, fromNameB64, toNameB64, amountSol] = parts;

  return {
    fromAccountId: String(fromAccountId || "").trim(),
    toAccountId: String(toAccountId || "").trim(),
    fromDisplayName: safeB64Decode(fromNameB64) || String(fromAccountId || "").trim() || "Unknown",
    toDisplayName: safeB64Decode(toNameB64) || String(toAccountId || "").trim() || "Unknown",
    amountSol: String(amountSol || "").trim() || "0",
  };
}

function isTipEventText(text: string) {
  return !!parseTipEventText(text);
}

function normalizeTipAmountForKey(value: string) {
  const raw = String(value || "").trim();
  if (!raw) return "0";
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return n.toString();
}

function tipEventDedupeKey(text: string): string | null {
  const tip = parseTipEventText(text);
  if (!tip) return null;

  return [
    "tip",
    String(tip.fromAccountId || "").trim().toLowerCase(),
    String(tip.toAccountId || "").trim().toLowerCase(),
    normalizeTipAmountForKey(tip.amountSol),
  ].join(":");
}

function messageDedupeKey(m: Message): string {
  if (m.serverId) return `server:${m.serverId}`;

  const tipKey = tipEventDedupeKey(m.text);
  if (tipKey) return tipKey;

  return `local:${m.id}`;
}

function sortMessagesByCreatedAt(messages: Message[]) {
  return messages.slice().sort((a, b) => {
    const ams = a.createdAt ? Date.parse(a.createdAt) : 0;
    const bms = b.createdAt ? Date.parse(b.createdAt) : 0;
    const aa = Number.isFinite(ams) ? ams : 0;
    const bb = Number.isFinite(bms) ? bms : 0;
    if (aa === bb) return 0;
    return aa - bb;
  });
}

function dedupeMessagesByStableKey(messages: Message[]) {
  const out: Message[] = [];
  const indexByKey = new Map<string, number>();

  for (const msg of messages) {
    const key = messageDedupeKey(msg);
    const existingIndex = indexByKey.get(key);

    if (existingIndex === undefined) {
      indexByKey.set(key, out.length);
      out.push(msg);
      continue;
    }

    const existing = out[existingIndex];
    if (!existing.serverId && msg.serverId) {
      out[existingIndex] = msg;
    } else if (existing.serverId === msg.serverId) {
      out[existingIndex] = { ...existing, ...msg, pending: false, failed: false };
    }
  }

  return out;
}


function stripLegacyReplyPrefix(text: string): string {
  // Older chat versions prefixed messages with something like:
  // "↪️ Reply @someone"
  // We strip that so it never shows in the message body.
  let s = String(text || "");
  s = s.replace(
    /^(\s*(?:↪️|↪|↩️|↩|↳)\s*)?Reply\s*@\S+\s*\n?/i,
    ""
  );
  return s;
}


function makeSnippetFromMessageText(raw: string, maxLen = 64): string {
  const s = String(stripReplyHeaderForText(raw || "")).trim();
  if (!s) return "";
  // Collapse whitespace/newlines
  const oneLine = s.replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  return oneLine.slice(0, Math.max(0, maxLen - 1)).trimEnd() + "…";
}

// SOL / lamport helpers
const LAMPORTS = BigInt(LAMPORTS_PER_SOL);
const ZERO = 0n;
const CHAT_FALLBACK_PFP = DRIPZ_FALLBACK_SRC;

function solToLamports(sol: string): string {
  const raw = String(sol ?? "").trim();
  if (!raw) return "0";
  const neg = raw.startsWith("-");
  const clean = raw.replace(/^[-+]/, "");
  const [wholeRaw, fracRaw = ""] = clean.split(".");
  const whole = (wholeRaw || "0").replace(/[^0-9]/g, "") || "0";
  const frac = fracRaw.replace(/[^0-9]/g, "").padEnd(9, "0").slice(0, 9);
  const out = BigInt(whole) * LAMPORTS + BigInt(frac || "0");
  return neg && out !== 0n ? `-${out}` : out.toString();
}

function lamportsToSolNumber(value: string): number {
  try {
    const v = BigInt(String(value || "0"));
    const sign = v < 0n ? -1 : 1;
    const abs = v < 0n ? -v : v;
    const whole = abs / LAMPORTS;
    const frac = abs % LAMPORTS;
    return sign * (Number(whole) + Number(frac) / LAMPORTS_PER_SOL);
  } catch {
    return 0;
  }
}

function lamportsToSolFixed(value: string, decimals = 2): string {
  const n = lamportsToSolNumber(String(value || "0"));
  return Number.isFinite(n) ? n.toFixed(decimals) : (0).toFixed(decimals);
}

async function readSolanaApiJson(res: Response) {
  const text = await res.text().catch(() => "");
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new Error(json?.error || json?.message || text || `Solana API failed (${res.status})`);
  }
  return json;
}

async function solanaView<T=any>(connection:any,programId:string,method:string,args:Record<string,unknown>={}):Promise<T>{
  const addr=String(args.player??args.account_id??'');
  if(method==='get_player_xp'){const x=await coreXp(connection,addr);return {...x,level:String(x.level)} as T;}
  throw Error('Unsupported chat read');
}

type AirdropDirectCursor = {
  bytes: Uint8Array;
  offset: number;
};

type AirdropDirectConfig = {
  owner: PublicKey;
  xpProgram: PublicKey;
  paused: boolean;
  tipDurationSec: bigint;
  joinDurationSec: bigint;
  reserveBps: number;
  baseWeight: bigint;
  levelMultiplier: bigint;
  treasuryLamports: bigint;
  nextRoundId: bigint;
  activeRoundId: bigint;
};

type AirdropDirectRound = {
  id: bigint;
  startedAtTs: bigint;
  tipEndTs: bigint;
  joinEndTs: bigint;
  endedAtTs: bigint;
  reservedFromTreasuryLamports: bigint;
  tippedLamports: bigint;
  totalPotLamports: bigint;
  participantsCount: number;
  totalWeight: bigint;
  paidCount: number;
  paidTotalLamports: bigint;
  remainderToTreasuryLamports: bigint;
  createdBy: PublicKey;
  endedBy: PublicKey;
  ended: boolean;
  settled: boolean;
  bump: number;
};

const REWARDS_CONFIG_DISC = Uint8Array.from([
  27, 65, 81, 182, 166, 101, 190, 207,
]);

const AIRDROP_ROUND_DISC = Uint8Array.from([
  1, 98, 229, 83, 110, 196, 197, 66,
]);

const TIP_AIRDROP_IX_DISC = Uint8Array.from([
  194, 176, 234, 125, 232, 159, 180, 170,
]);

const JOIN_AIRDROP_IX_DISC = Uint8Array.from([
  122, 232, 113, 190, 14, 153, 254, 169,
]);

const REWARDS_CONFIG_SEED = new TextEncoder().encode("config");
const AIRDROP_VAULT_SEED = new TextEncoder().encode("airdrop_vault");
const AIRDROP_ROUND_SEED = new TextEncoder().encode("airdrop_round");
const AIRDROP_PARTICIPANT_SEED =
  new TextEncoder().encode("airdrop_participant");
const XP_PROGRESS_SEED = new TextEncoder().encode("progress");

function airdropBytesEqual(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }

  return true;
}

function airdropEnsureBytes(
  cursor: AirdropDirectCursor,
  count: number
) {
  if (cursor.offset + count > cursor.bytes.length) {
    throw new Error("Unexpected end of Solana account data.");
  }
}

function airdropReadU8(cursor: AirdropDirectCursor): number {
  airdropEnsureBytes(cursor, 1);
  return cursor.bytes[cursor.offset++];
}

function airdropReadBool(cursor: AirdropDirectCursor): boolean {
  return airdropReadU8(cursor) !== 0;
}

function airdropReadUnsignedLE(
  cursor: AirdropDirectCursor,
  width: number
): bigint {
  airdropEnsureBytes(cursor, width);

  let value = 0n;
  for (let i = width - 1; i >= 0; i--) {
    value =
      (value << 8n) |
      BigInt(cursor.bytes[cursor.offset + i]);
  }

  cursor.offset += width;
  return value;
}

function airdropReadU16(cursor: AirdropDirectCursor): number {
  return Number(airdropReadUnsignedLE(cursor, 2));
}

function airdropReadU32(cursor: AirdropDirectCursor): number {
  return Number(airdropReadUnsignedLE(cursor, 4));
}

function airdropReadU64(cursor: AirdropDirectCursor): bigint {
  return airdropReadUnsignedLE(cursor, 8);
}

function airdropReadI64(cursor: AirdropDirectCursor): bigint {
  const raw = airdropReadUnsignedLE(cursor, 8);
  return (raw & (1n << 63n)) !== 0n
    ? raw - (1n << 64n)
    : raw;
}

function airdropReadBytes(
  cursor: AirdropDirectCursor,
  count: number
): Uint8Array {
  airdropEnsureBytes(cursor, count);

  const out = cursor.bytes.slice(
    cursor.offset,
    cursor.offset + count
  );

  cursor.offset += count;
  return out;
}

function airdropReadPubkey(
  cursor: AirdropDirectCursor
): PublicKey {
  return new PublicKey(airdropReadBytes(cursor, 32));
}

function airdropAssertDisc(
  data: Uint8Array,
  expected: Uint8Array,
  label: string
) {
  if (
    data.length < 8 ||
    !airdropBytesEqual(data.slice(0, 8), expected)
  ) {
    throw new Error(`Invalid ${label} account.`);
  }
}

function rewardsProgramIdDirect(): PublicKey {
  if (!REWARDS_PROGRAM_ID) {
    throw new Error(
      "Missing Core program ID."
    );
  }

  try {
    return new PublicKey(REWARDS_PROGRAM_ID);
  } catch {
    throw new Error(
      "Invalid Core program ID."
    );
  }
}

function airdropPda(
  seeds: Uint8Array[],
  programId: PublicKey
) {
  return PublicKey.findProgramAddressSync(
    seeds,
    programId
  )[0];
}

function airdropU64Le(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  let v = value;

  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }

  return out;
}

function concatAirdropIxData(
  ...parts: Uint8Array[]
): Uint8Array {
  const size = parts.reduce(
    (total, part) => total + part.length,
    0
  );

  const out = new Uint8Array(size);
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }

  return out;
}

function decodeRewardsAirdropConfig(
  data: Uint8Array
): AirdropDirectConfig {
  airdropAssertDisc(
    data,
    REWARDS_CONFIG_DISC,
    "RewardsConfig"
  );

  const c: AirdropDirectCursor = {
    bytes: data,
    offset: 8,
  };

  const owner = airdropReadPubkey(c);
  const xpProgram = airdropReadPubkey(c);

  const paused = airdropReadBool(c);
  const tipDurationSec = airdropReadU64(c);
  const joinDurationSec = airdropReadU64(c);
  const reserveBps = airdropReadU16(c);
  const baseWeight = airdropReadU64(c);
  const levelMultiplier = airdropReadU64(c);
  const treasuryLamports = airdropReadU64(c);
  const nextRoundId = airdropReadU64(c);
  const activeRoundId = airdropReadU64(c);

  return {
    owner,
    xpProgram,
    paused,
    tipDurationSec,
    joinDurationSec,
    reserveBps,
    baseWeight,
    levelMultiplier,
    treasuryLamports,
    nextRoundId,
    activeRoundId,
  };
}

function decodeAirdropRoundDirect(
  data: Uint8Array
): AirdropDirectRound {
  airdropAssertDisc(
    data,
    AIRDROP_ROUND_DISC,
    "AirdropRound"
  );

  const c: AirdropDirectCursor = {
    bytes: data,
    offset: 8,
  };

  return {
    id: airdropReadU64(c),
    startedAtTs: airdropReadI64(c),
    tipEndTs: airdropReadI64(c),
    joinEndTs: airdropReadI64(c),
    endedAtTs: airdropReadI64(c),
    reservedFromTreasuryLamports:
      airdropReadU64(c),
    tippedLamports: airdropReadU64(c),
    totalPotLamports: airdropReadU64(c),
    participantsCount: airdropReadU32(c),
    totalWeight: airdropReadU64(c),
    paidCount: airdropReadU32(c),
    paidTotalLamports: airdropReadU64(c),
    remainderToTreasuryLamports:
      airdropReadU64(c),
    createdBy: airdropReadPubkey(c),
    endedBy: airdropReadPubkey(c),
    ended: airdropReadBool(c),
    settled: airdropReadBool(c),
    bump: airdropReadU8(c),
  };
}

function toAirdropConfigView(
  cfg: AirdropDirectConfig
): AirdropConfigView {
  return {
    owner: cfg.owner.toBase58(),
    xp_program_id: cfg.xpProgram.toBase58(),
    paused: cfg.paused,
    tip_duration_sec: cfg.tipDurationSec.toString(),
    join_duration_sec: cfg.joinDurationSec.toString(),
    reserve_bps: String(cfg.reserveBps),
    base_weight: cfg.baseWeight.toString(),
    level_multiplier: cfg.levelMultiplier.toString(),
    treasury_balance_lamports:
      cfg.treasuryLamports.toString(),
    active_round_id: cfg.activeRoundId.toString(),
    next_round_id: cfg.nextRoundId.toString(),
  };
}

function airdropPhaseDirect(
  round: AirdropDirectRound,
  nowMs: number
): "TIP" | "JOIN" | "ENDED" {
  if (round.ended) return "ENDED";

  const nowSec = BigInt(Math.floor(nowMs / 1000));

  if (nowSec < round.tipEndTs) {
    return "TIP";
  }

  if (nowSec < round.joinEndTs) {
    return "JOIN";
  }

  return "ENDED";
}

function toAirdropRoundView(
  round: AirdropDirectRound,
  nowMs: number
): AirdropRoundView {
  return {
    round_id: round.id.toString(),
    state: airdropPhaseDirect(round, nowMs),
    started_at_ms:
      (round.startedAtTs * 1000n).toString(),
    tip_ends_at_ms:
      (round.tipEndTs * 1000n).toString(),
    join_ends_at_ms:
      (round.joinEndTs * 1000n).toString(),
    ended_at_ms:
      round.endedAtTs > 0n
        ? (round.endedAtTs * 1000n).toString()
        : undefined,
    reserved_from_treasury_lamports:
      round.reservedFromTreasuryLamports.toString(),
    tipped_lamports:
      round.tippedLamports.toString(),
    total_pot_lamports:
      round.totalPotLamports.toString(),
    participants_count:
      round.participantsCount.toString(),
    total_weight:
      round.totalWeight.toString(),
    created_by: round.createdBy.toBase58(),
    ended_by:
      round.endedBy.equals(PublicKey.default)
        ? undefined
        : round.endedBy.toBase58(),
  };
}

async function readAirdropPanelDirect(connection:any,player:PublicKey|null,display=false):Promise<{config:AirdropConfigView;round:AirdropRoundView|null;phase:'IDLE'|'TIP'|'JOIN'|'ENDED';canTip:boolean;canJoin:boolean}>{
  const bankKey=pda(CORE,'airdrop-bank');
  const programs=await checked(connection);
  const heads=[pda(CORE,'config'),bankKey,SYSVAR_CLOCK_PUBKEY];
  const live=display?await readLinkedDisplayAccounts(connection,'airdrop',heads,values=>{
    const bank=decode(programs.core,'airdropBank',values[1]);
    return asBig(bank.lastId)>0n?pda(CORE,'airdrop',le64(bank.lastId)):null;
  },key=>[key,...(player?[pda(CORE,'airdrop-ticket',key.toBuffer(),player.toBuffer()),pda(CORE,'player',player.toBuffer())]:[])]):null;
  const [configInfo,info,clock]=live?live.head:await connection.getMultipleAccountsInfo(heads,'confirmed');
  const c=decode(programs.core,'config',configInfo), b=decode(programs.core,'airdropBank',info);
  if(!info||!clock||clock.owner.toBase58()!=="Sysvar1111111111111111111111111111111111111"||clock.data.byteLength!==40)throw Error("Airdrop state or chain clock unavailable.");
  const now=new DataView(clock.data.buffer,clock.data.byteOffset,clock.data.byteLength).getBigInt64(32,true);
  if(now<=0n)throw Error("Airdrop chain time unavailable.");
  const rent=display?await displayRent(connection,info.data.length):await connection.getMinimumBalanceForRentExemption(info.data.length,'confirmed');
  const config:AirdropConfigView={owner:c.admin.toBase58(),xp_program_id:CORE.toBase58(),paused:!!(c.pausedMask&4),tip_duration_sec:c.tipDuration.toString(),join_duration_sec:c.joinDuration.toString(),reserve_bps:String(c.airdropBps),base_weight:c.baseWeight.toString(),level_multiplier:c.levelMultiplier.toString(),treasury_balance_lamports:String(Math.max(0,(info?.lamports??0)-rent)),active_round_id:b.lastId.toString(),next_round_id:(asBig(b.lastId)+1n).toString(),next_round_at_ms:(asBig(b.activeUntil)*1000n).toString(),airdrop_interval_sec:c.airdropInterval.toString()};
  const key=pda(CORE,'airdrop',le64(b.lastId));const r=asBig(b.lastId)>0n?(live?decode(programs.core,'airdropRound',live.linked[0],true):await account(connection,'core','airdropRound',key,true)):null;
  if(!r)return {config,round:null,phase:'IDLE',canTip:false,canJoin:false};
  if(asBig(r.id)!==asBig(b.lastId))throw Error('Airdrop round changed.');
  const tip=asBig(r.tipEnd),join=asBig(r.joinEnd);
  const phase=now<tip?'TIP':now<join?'JOIN':'ENDED';
  const [ticket,p]=player&&phase==='JOIN'?(live?[decode(programs.core,'airdropTicket',live.linked[1],true),decode(programs.core,'player',live.linked[2],true)]:await Promise.all([account(connection,'core','airdropTicket',pda(CORE,'airdrop-ticket',key.toBuffer(),player.toBuffer()),true),account(connection,'core','player',pda(CORE,'player',player.toBuffer()),true)])):[null,null];
  const round:AirdropRoundView={round_id:r.id.toString(),state:phase,started_at_ms:((asBig(b.activeUntil)-asBig(c.airdropInterval))*1000n).toString(),tip_ends_at_ms:(tip*1000n).toString(),join_ends_at_ms:(join*1000n).toString(),reserved_from_treasury_lamports:'—',tipped_lamports:'—',total_pot_lamports:r.pot.toString(),participants_count:'—',total_weight:r.weight.toString(),created_by:r.payer.toBase58()};
  return {config,round,phase,canTip:!!player&&!config.paused&&phase==='TIP',canJoin:!!player&&!config.paused&&phase==='JOIN'&&!ticket&&asBig(p?.lifetimeUsdMicros??0)>=asBig(r.minXpMicros)};
}

function buildTipAirdropInstruction(
  programId: PublicKey,
  tipper: PublicKey,
  roundId: bigint,
  amountLamports: bigint
): TransactionInstruction {
  const roundIdBytes = airdropU64Le(roundId);

  const configPda = airdropPda(
    [REWARDS_CONFIG_SEED],
    programId
  );

  const roundPda = airdropPda(
    [AIRDROP_ROUND_SEED, roundIdBytes],
    programId
  );

  const vaultPda = airdropPda(
    [AIRDROP_VAULT_SEED],
    programId
  );

  return new TransactionInstruction({
    programId,
    keys: [
      {
        pubkey: tipper,
        isSigner: true,
        isWritable: true,
      },
      {
        pubkey: configPda,
        isSigner: false,
        isWritable: false,
      },
      {
        pubkey: roundPda,
        isSigner: false,
        isWritable: true,
      },
      {
        pubkey: vaultPda,
        isSigner: false,
        isWritable: true,
      },
      {
        pubkey: SystemProgram.programId,
        isSigner: false,
        isWritable: false,
      },
    ],
    data: concatAirdropIxData(
      TIP_AIRDROP_IX_DISC,
      roundIdBytes,
      airdropU64Le(amountLamports)
    ) as any,
  });
}

function buildJoinAirdropInstruction(
  programId: PublicKey,
  player: PublicKey,
  xpProgram: PublicKey,
  roundId: bigint
): TransactionInstruction {
  const roundIdBytes = airdropU64Le(roundId);

  const configPda = airdropPda(
    [REWARDS_CONFIG_SEED],
    programId
  );

  const roundPda = airdropPda(
    [AIRDROP_ROUND_SEED, roundIdBytes],
    programId
  );

  const participantPda = airdropPda(
    [
      AIRDROP_PARTICIPANT_SEED,
      roundIdBytes,
      player.toBytes(),
    ],
    programId
  );

  const xpProgressPda = airdropPda(
    [XP_PROGRESS_SEED, player.toBytes()],
    xpProgram
  );

  return new TransactionInstruction({
    programId,
    keys: [
      {
        pubkey: player,
        isSigner: true,
        isWritable: true,
      },
      {
        pubkey: configPda,
        isSigner: false,
        isWritable: false,
      },
      {
        pubkey: roundPda,
        isSigner: false,
        isWritable: true,
      },
      {
        pubkey: participantPda,
        isSigner: false,
        isWritable: true,
      },
      {
        pubkey: xpProgressPda,
        isSigner: false,
        isWritable: false,
      },
      {
        pubkey: SystemProgram.programId,
        isSigner: false,
        isWritable: false,
      },
    ],
    data: concatAirdropIxData(
      JOIN_AIRDROP_IX_DISC,
      roundIdBytes
    ) as any,
  });
}

const PROFILE_ACCOUNT_SEED = new TextEncoder().encode("profile");

function profileReadU32LE(data: Uint8Array, offset: number): number {
  return (
    data[offset] |
    (data[offset + 1] << 8) |
    (data[offset + 2] << 16) |
    (data[offset + 3] << 24)
  ) >>> 0;
}

function profileReadString(
  data: Uint8Array,
  offset: number
): { value: string; next: number } {
  if (offset + 4 > data.length) {
    throw new Error("Invalid profile account data.");
  }

  const len = profileReadU32LE(data, offset);
  const start = offset + 4;
  const end = start + len;

  if (end > data.length) {
    throw new Error("Invalid profile string data.");
  }

  return {
    value: new TextDecoder().decode(data.slice(start, end)),
    next: end,
  };
}

function decodeProfileAccountDirect(
  raw: Uint8Array,
  expectedPlayer: PublicKey
): ProfileView {
  // Anchor account discriminator
  let offset = 8;

  if (raw.length < offset + 1 + 32 + 1 + 8) {
    throw new Error("Profile account data is too short.");
  }

  const initialized = raw[offset++] !== 0;

  const authority = new PublicKey(raw.slice(offset, offset + 32));
  offset += 32;

  const active = raw[offset++] !== 0;

  // created_index: u64
  offset += 8;

  const usernameResult = profileReadString(raw, offset);
  const username = usernameResult.value;
  offset = usernameResult.next;

  const pfpResult = profileReadString(raw, offset);
  const pfpUrl = pfpResult.value;
  offset = pfpResult.next;

  let pfpHash: string | undefined;

  if (offset >= raw.length) {
    throw new Error("Invalid profile hash option.");
  }

  const hashTag = raw[offset++];

  if (hashTag === 1) {
    const hashResult = profileReadString(raw, offset);
    pfpHash = hashResult.value;
    offset = hashResult.next;
  } else if (hashTag !== 0) {
    throw new Error("Invalid profile hash option.");
  }

  if (!initialized || !active) return null;

  if (!authority.equals(expectedPlayer)) {
    throw new Error("Profile PDA authority does not match wallet.");
  }

  let updatedAtMs = "0";

  if (offset + 8 <= raw.length) {
    const view = new DataView(raw.buffer, raw.byteOffset + offset, 8);
    const seconds = view.getBigInt64(0, true);
    updatedAtMs = (seconds * 1000n).toString();
  }

  return {
    account_id: authority.toBase58(),
    username,
    pfp_url: pfpUrl,
    pfp_hash: pfpHash,
    updated_at_ms: updatedAtMs,
  };
}

async function getProfileDirect(connection:any,accountId:string):Promise<ProfileView>{return coreProfile(connection,accountId);}

const PFP_CACHE_KEY = `dripz_chat_pfp_v3:${CHAT_NETWORK}`;
const PFP_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// ✅ NEW: profile cache (username + pfp + updated_at_ms) so names update everywhere instantly
const PROFILE_CACHE_KEY = `dripz_chat_profile_v2:${CHAT_NETWORK}`;
const PROFILE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const PROFILE_REFRESH_MIN_MS = 7000; // throttle Solana program reads per account

const PFP_RETRY_MIN_MS = 1200;
const PFP_RETRY_MAX_MS = 18_000;
const PFP_RETRY_MULT = 1.7;

// -------------------------------- helpers --------------------------------

function normalizePfpUrl(url: string | undefined | null) {
  return typeof url==="string" ? safeProfileImage(url) : "";
}

function normalizeUsername(name: string | undefined | null) {
  const n = String(name || "").trim();
  return n;
}

// A wallet is an internal identifier, not a player's public display name.
function visiblePlayerName(...candidates: Array<string | undefined | null>): string {
  for (const candidate of candidates) {
    const name = normalizeUsername(candidate);
    if (name && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(name)) return name;
  }
  return "Player";
}

function safeReadPfpCache(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PFP_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as any;
    const now = Date.now();

    // format: { v: 1, entries: { [accountId]: { url, ts } } }
    const entries =
      parsed?.entries && typeof parsed.entries === "object" ? parsed.entries : {};
    const out: Record<string, string> = {};

    for (const [acct, v] of Object.entries(entries).slice(-500)) {
      const url = normalizePfpUrl((v as any)?.url);
      const ts = Number((v as any)?.ts || 0);
      if (!acct) continue;
      if (!url) continue;
      if (!Number.isFinite(ts) || ts <= 0 || ts > now) continue;
      if (now - ts > PFP_CACHE_TTL_MS) continue;
      out[String(acct)] = url;
    }

    return out;
  } catch {
    return {};
  }
}

function safeWritePfpCache(map: Record<string, string>) {
  if (typeof window === "undefined") return;
  try {
    const now = Date.now();
    const entries: Record<string, { url: string; ts: number }> = {};
    for (const [acct, url] of Object.entries(map || {}).slice(-500)) {
      const u = normalizePfpUrl(String(url || ""));
      if (!acct || !u) continue;
      entries[acct] = { url: u, ts: now };
    }
    window.localStorage.setItem(
      PFP_CACHE_KEY,
      JSON.stringify({ v: 1, entries })
    );
  } catch {}
}

type ProfileCacheEntry = {
  username?: string;
  pfp_url?: string;
  updated_at_ms?: string;
  ts: number;
};

function safeReadProfileCache(): Record<string, ProfileCacheEntry> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PROFILE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as any;
    const now = Date.now();

    const entries =
      parsed?.entries && typeof parsed.entries === "object" ? parsed.entries : {};

    const out: Record<string, ProfileCacheEntry> = {};
    for (const [acct, v] of Object.entries(entries).slice(-500)) {
      const ts = Number((v as any)?.ts || 0);
      if (!acct) continue;
      if (!Number.isFinite(ts) || ts <= 0 || ts > now) continue;
      if (now - ts > PROFILE_CACHE_TTL_MS) continue;

      const username = normalizeUsername((v as any)?.username);
      const pfp_url = normalizePfpUrl((v as any)?.pfp_url);
      const updated_at_ms = String((v as any)?.updated_at_ms || "").trim() || "";

      out[String(acct)] = {
        username: username || undefined,
        pfp_url: pfp_url || undefined,
        updated_at_ms: updated_at_ms || undefined,
        ts,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function safeWriteProfileCache(map: Record<string, ProfileCacheEntry>) {
  if (typeof window === "undefined") return;
  try {
    const now = Date.now();
    const entries: Record<string, ProfileCacheEntry> = {};

    for (const [acct, v] of Object.entries(map || {}).slice(-500)) {
      if (!acct) continue;
      const username = normalizeUsername(v?.username);
      const pfp_url = normalizePfpUrl(v?.pfp_url);
      const updated_at_ms =
        String(v?.updated_at_ms || "").trim() || undefined;

      // allow writing even if only username OR pfp exists
      if (!username && !pfp_url && !updated_at_ms) continue;

      entries[String(acct)] = {
        username: username || undefined,
        pfp_url: pfp_url || undefined,
        updated_at_ms,
        ts: now,
      };
    }

    window.localStorage.setItem(
      PROFILE_CACHE_KEY,
      JSON.stringify({ v: 1, entries })
    );
  } catch {}
}

function msValueSafe(ms: string | undefined | null): number {
  const n = Number(String(ms || "0"));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function fmtCountdownShort(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

// The slot reel is display-only. Each digit rolls independently when its
// value changes, rather than running a separate timer or fetching the chain.
function AirdropRollingDigit({ digit }: { digit: string }) {
  const [reel, setReel] = useState(() => ({ current: digit, previous: digit, revision: 0 }));
  if (reel.current !== digit) {
    setReel({ current: digit, previous: reel.current, revision: reel.revision + 1 });
  }
  return (
    <span className="dripz-airdrop-digit" aria-hidden="true">
      {reel.revision === 0 ? (
        <span className="dripz-airdrop-digit-face">{reel.current}</span>
      ) : (
        <span key={reel.revision} className="dripz-airdrop-reel">
          <span className="dripz-airdrop-digit-face">{reel.previous}</span>
          <span className="dripz-airdrop-digit-face">{reel.current}</span>
        </span>
      )}
    </span>
  );
}

function AirdropCountdownPill({ label }: { label: string }) {
  const match = /^(Tip|Join|Next): (\d+):(\d{2})$/.exec(label);
  return (
    <div className="dripz-airdrop-countdown" role="timer" aria-live="off" aria-label={label}>
      <span className="dripz-airdrop-countdown-digits" aria-hidden="true">
        {match ? (
          <>
            {Array.from(match[2]).map((digit, index) =>
              <AirdropRollingDigit key={`minute-${match[2].length - index}`} digit={digit} />)}
            <span className="dripz-airdrop-countdown-colon">:</span>
            {Array.from(match[3]).map((digit, index) =>
              <AirdropRollingDigit key={`second-${index}`} digit={digit} />)}
          </>
        ) : "--:--"}
      </span>
    </div>
  );
}

// Derive the banner from the same on-chain deadlines for both the timer and fill.
function getAirdropBannerProgress(
  config: AirdropConfigView | null,
  round: AirdropRoundView | null,
  nowMs: number
): { phase: "IDLE" | "TIP" | "JOIN" | "ENDED"; percent: number; label: string } {
  const elapsedPct = (start: number, end: number) => {
    if (end <= start) return 0;
    return Math.max(0, Math.min(100, ((nowMs - start) / (end - start)) * 100));
  };
  const countdown = (end: number) =>
    fmtCountdownShort(Math.max(0, Math.ceil((end - nowMs) / 1000)));

  if (!config) return { phase: "IDLE", percent: 0, label: "Waiting for airdrop data" };
  if (config.paused) return { phase: "IDLE", percent: 0, label: "Paused" };

  const start = msValueSafe(round?.started_at_ms);
  const tipEnd = msValueSafe(round?.tip_ends_at_ms);
  const joinEnd = msValueSafe(round?.join_ends_at_ms);
  const next = msValueSafe(config.next_round_at_ms);
  const intervalMs = msValueSafe(config.airdrop_interval_sec) * 1000;
  const phase = round
    ? tipEnd > nowMs ? "TIP" : joinEnd > nowMs ? "JOIN" : "ENDED"
    : "IDLE";

  if (phase === "TIP") {
    return { phase, percent: elapsedPct(start || tipEnd - msValueSafe(config.tip_duration_sec) * 1000, tipEnd), label: `Tip: ${countdown(tipEnd)}` };
  }
  if (phase === "JOIN") {
    return { phase, percent: elapsedPct(tipEnd, joinEnd), label: `Join: ${countdown(joinEnd)}` };
  }
  if (next > nowMs) {
    // When the previous round is retained, measure the exact waiting window.
    // When it is absent, fall back to the currently configured cycle interval.
    const configuredWaitStart = next - intervalMs +
      (msValueSafe(config.tip_duration_sec) + msValueSafe(config.join_duration_sec)) * 1000;
    const waitStart = joinEnd > 0 && joinEnd < next
      ? joinEnd
      : intervalMs > 0 && configuredWaitStart < next
        ? configuredWaitStart
        : next - intervalMs;
    return {
      phase,
      percent: elapsedPct(waitStart, next),
      label: `Next: ${countdown(next)}`,
    };
  }
  return { phase, percent: next > 0 ? 100 : 0, label: "Awaiting keeper" };
}

// Round nonnegative lamports to the nearest hundredth of a SOL without floats.
function formatAirdropSol(lamports: bigint): string {
  const cents = (lamports + 5_000_000n) / 10_000_000n;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

// The round pot is historical once joining ends. The next budget comes
// from the spendable bank and the live allocation policy (same as start_airdrop).
function getAirdropDisplayLamports(
  config: AirdropConfigView | null,
  round: AirdropRoundView | null,
  phase: "IDLE" | "TIP" | "JOIN" | "ENDED"
): bigint | null {
  if (!config) return null;
  try {
    if (phase === "TIP" || phase === "JOIN") {
      if (!round) return null;
      const pot = BigInt(round.total_pot_lamports);
      return pot >= 0n ? pot : null;
    }
    const available = BigInt(config.treasury_balance_lamports);
    const bps = BigInt(config.reserve_bps);
    if (available < 0n || bps < 0n || bps > 10000n) return null;
    return (available * bps) / 10000n;
  } catch {
    return null;
  }
}

function parseLevel(v: unknown, fallback = 1): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.trunc(n)));
}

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

function levelBadgeStyle(level: number): CSSProperties {
  const c = levelHexColor(level);
  return {
    color: c,
    backgroundColor: hexToRgba(c, 0.14),
    border: `1px solid ${hexToRgba(c, 0.32)}`,
  };
}

function stripExt(filename: string) {
  return String(filename || "").replace(/\.[^/.]+$/g, "");
}

function buildEmojiList(): EmojiItem[] {
  const items: EmojiItem[] = [];
  const used = new Set<string>();

  for (const [path, url] of Object.entries(EMOJI_GLOB || {})) {
    const file = path.split("/").pop() || path; // e.g. "smile.png"
    const base = stripExt(file); // e.g. "smile"
    const ext = (file.split(".").pop() || "").toLowerCase();

    // ✅ Token name should NOT include ".png" etc
    let tokenName = base;
    if (used.has(tokenName)) {
      // make unique but still without dot extension
      tokenName = ext ? `${base}_${ext}` : `${base}_dup`;
    }
    used.add(tokenName);

    items.push({ name: tokenName, url, label: base || tokenName });
  }

  items.sort((a, b) => a.label.localeCompare(b.label));
  return items;
}

function makeEmojiToken(tokenName: string) {
  // tokenName is already extensionless (or base_ext)
  return `${EMOJI_TOKEN_PREFIX}${tokenName}${EMOJI_TOKEN_SUFFIX}`;
}

function parseEmojiTokenAt(
  text: string,
  i: number
): { token: string; name: string; end: number } | null {
  // expects ":emoji:" at i
  if (!text.startsWith(EMOJI_TOKEN_PREFIX, i)) return null;
  const afterPrefix = i + EMOJI_TOKEN_PREFIX.length;
  const end = text.indexOf(EMOJI_TOKEN_SUFFIX, afterPrefix);
  if (end === -1) return null;
  const name = text.slice(afterPrefix, end).trim();
  if (!name) return null;
  const token = text.slice(i, end + 1);
  return { token, name, end: end + 1 };
}

// Keep intermediate editing states (empty or a trailing decimal) while
// canonicalizing a leading decimal. rawAmount still validates on submission.
function normalizeTipInput(value: string, previous: string): string {
  const input = value.trim();
  if (!/^\d*(?:\.\d{0,9})?$/.test(input) || input.length > 30) return previous;
  return input.startsWith(".") ? `0${input}` : input;
}

function validTipInput(value: string): boolean {
  try { return rawAmount(value, 9) > 0n; } catch { return false; }
}

type TipParty = { name: string; avatar?: string; level?: number; isAirdrop?: boolean };
type TipDialogProps = {
  kind: "player" | "airdrop";
  sender: TipParty;
  recipient: TipParty;
  amount: string;
  onAmount: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
  busy: boolean;
  blocked: boolean;
  loading?: boolean;
  checkingAirdrop?: boolean;
  error: string;
  success?: string;
  unavailable?: string;
  recovery?: boolean;
  reviewing?: boolean;
  onReview?: () => void;
};

// Reuse the actual chat avatar ring, rounded-square PFP and level pill.
function TipPartyCard({ party, recipient = false, onProfile }: { party: TipParty; recipient?: boolean; onProfile?: () => void }) {
  const src = party.isAirdrop ? AIRDROP_TIP_SRC : normalizePfpUrl(party.avatar) || CHAT_FALLBACK_PFP;
  const level = party.isAirdrop ? 0 : party.level ?? 0;
  const canOpen = !party.isAirdrop && !!onProfile;
  const ringGlow = level > 0
    ? hexToRgba(levelHexColor(level), 0.22)
    : "rgba(148,163,184,0.18)";
  return (
    <div style={tipDialogStyles.party}>
      <div className={recipient ? "dripz-tip-recipient-breathe" : undefined}
        style={{ ...styles.avatarRing,
          ...(party.isAirdrop ? { width: 52, height: 52, flexShrink: 0 } : {}),
          boxShadow: `0 0 0 3px ${ringGlow}, 0 14px 26px rgba(0,0,0,0.35)`,
        }}>
        {level > 0 && (
          <div style={{ ...styles.avatarLevelPill, ...levelBadgeStyle(level) }}
>Lvl {level}</div>
        )}
        <img key={src} src={src} alt="" draggable={false} decoding="async"
          referrerPolicy="no-referrer" style={party.isAirdrop ? {
            ...styles.avatarImg,
            width: 48,
            height: 48,
            maxWidth: "none",
            maxHeight: "none",
            flexShrink: 0,
            borderRadius: 0,
            objectFit: "contain",
            background: "transparent",
          } : styles.avatarImg}
          onError={(e) => {
            if (e.currentTarget.getAttribute("src") !== CHAT_FALLBACK_PFP) {
              e.currentTarget.src = CHAT_FALLBACK_PFP;
            }
          }} />
        {canOpen && <button type="button" aria-label={`View ${party.name} profile`} title={`View ${party.name} profile`}
          onClick={(e) => { e.stopPropagation(); onProfile?.(); }}
          style={{ position: "absolute", inset: 0, border: 0, borderRadius: 14, padding: 0, background: "transparent", cursor: "pointer" }} />}
      </div>
      <div style={{ ...styles.nameBtnNew, cursor: "default", textAlign: "center", maxWidth: "100%" }}
>{party.name}</div>
    </div>
  );
}

// Use the site's original SOL PNG, without an artificial coin surround.
function TipSolMotion({ sent }: { sent: boolean }) {
  return (
    <div style={tipDialogStyles.solStage} aria-hidden="true">
      <div style={tipDialogStyles.solTrack} />
      <img src={SOLANA_SRC} alt="" draggable={false}
        className={sent ? "dripz-tip-sol-arrived" : "dripz-tip-sol-roll"}
        style={tipDialogStyles.solLogo} />
    </div>
  );
}

function TipDialog(props: TipDialogProps) {
  const isAirdrop = props.kind === "airdrop";
  const locked = props.busy || props.blocked || !!props.success || !!props.loading;
  const canSubmit = !locked && validTipInput(props.amount);
  const canEditDraftWhileChecking = isAirdrop && !!props.checkingAirdrop &&
    !props.busy && !props.loading && !props.success;
  const title = isAirdrop ? "Tip Airdrop" : `Tip ${props.recipient.name}`;
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = dialogRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus();
    return () => {
      if (previous?.isConnected && !panel?.contains(previous)) previous.focus();
    };
  }, []);
  const sendLabel = props.busy ? "Sending tip" : props.success ? "Tip sent" : props.loading ? "Verifying player" : "Send tip";
  return (
    <div style={{ ...styles.modalOverlay, touchAction: "pan-y" }} onClick={(e) => {
      if (e.target === e.currentTarget && !props.busy) props.onClose();
    }}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} aria-busy={props.busy}
        className="dripz-tip-popup"
        style={{ ...styles.modalCard, ...tipDialogStyles.panel }}
        onKeyDown={(e) => {
          if (e.key !== "Tab") return;
          const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("input:not(:disabled), button:not(:disabled)"));
          if (!controls.length) { e.preventDefault(); e.currentTarget.focus(); return; }
          const first = controls[0], last = controls[controls.length - 1];
          if (!controls.includes(document.activeElement as HTMLElement) || (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
            e.preventDefault(); (e.shiftKey ? last : first).focus();
          }
        }}>
        <style>{`
          @keyframes dripzTipPopupEnter {
            from { opacity: 0; transform: translateY(8px) scale(.97); }
            to { opacity: 1; transform: translateY(0) scale(1); }
          }
          @keyframes dripzTipRecipientBreathing {
            0%, 100% { transform: scale(1); }
            50% { transform: scale(1.10); }
          }
          @keyframes dripzTipSolRoll {
            0%, 100% { transform: translateX(-25px) rotate(0deg); opacity: 0; }
            14% { opacity: 1; }
            68% { transform: translateX(25px) rotate(360deg); opacity: 1; }
            83% { transform: translateX(31px) rotate(405deg); opacity: 0; }
            84% { transform: translateX(-25px) rotate(0deg); opacity: 0; }
          }
          @keyframes dripzTipSolArrive {
            from { transform: translateX(0) rotate(0deg); opacity: 1; }
            to { transform: translateX(31px) rotate(240deg) scale(.85); opacity: .92; }
          }
          @keyframes dripzTipSendSpin { to { transform: rotate(360deg); } }
          .dripz-tip-popup { animation: dripzTipPopupEnter .22s ease-out both; }
          .dripz-tip-recipient-breathe { animation: dripzTipRecipientBreathing 3s ease-in-out infinite; transform-origin: center; }
          .dripz-tip-sol-roll { animation: dripzTipSolRoll 2.8s linear infinite; }
          .dripz-tip-sol-arrived { animation: dripzTipSolArrive .55s ease-out both; }
          .dripz-tip-send-spinner { animation: dripzTipSendSpin .9s linear infinite; }
          .dripz-tip-send:not(:disabled):hover { filter: brightness(1.18); transform: translateX(1px); }
          .dripz-tip-send:not(:disabled):active { transform: scale(.94); }
          .dripz-tip-send:focus-visible { outline: 2px solid #a78bfa; outline-offset: 3px; }
          .dripz-tip-amount:focus-within { border-color: rgba(124,58,237,.72) !important; box-shadow: 0 0 0 3px rgba(124,58,237,.12); }
          @media (prefers-reduced-motion: reduce) {
            .dripz-tip-popup, .dripz-tip-recipient-breathe, .dripz-tip-sol-roll,
            .dripz-tip-sol-arrived, .dripz-tip-send-spinner { animation: none; }
            .dripz-tip-send { transition: none !important; }
          }
        `}</style>
        <form style={tipDialogStyles.body} onSubmit={(e) => { e.preventDefault(); if (canSubmit) { chatClick(); props.onSubmit(); } }}>
          <div style={tipDialogStyles.route}>
            <TipPartyCard party={props.sender} />
            <TipSolMotion sent={!!props.success} />
            <TipPartyCard party={props.recipient} recipient />
          </div>
          <div className="dripz-tip-amount" style={{ ...styles.tipInputWrap, ...tipDialogStyles.amountRow }}>
            <img src={SOLANA_SRC} alt="SOL" draggable={false} style={styles.tipSolIcon} />
            <input aria-label="Tip amount in SOL" type="text" inputMode="decimal"
              autoComplete="off" spellCheck={false} value={props.amount}
              placeholder={isAirdrop ? "0.10" : "0.1"} disabled={locked && !canEditDraftWhileChecking}
              onChange={(e) => props.onAmount(normalizeTipInput(e.target.value, props.amount))}
              style={{ ...styles.tipInput, minWidth: 0, flex: 1 }} />
            <button type="submit" className="dripz-tip-send" disabled={!canSubmit}
              aria-label={sendLabel}
              style={{ ...tipDialogStyles.send, ...(props.success ? tipDialogStyles.sent : {}), ...(!canSubmit && !props.success ? styles.tipBtnDisabled : {}) }}>
              <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                className={props.busy || props.loading ? "dripz-tip-send-spinner" : undefined}>
                {props.busy || props.loading ? <><circle cx="12" cy="12" r="8" opacity=".25"/><path d="M12 4a8 8 0 0 1 8 8"/></>
                  : props.success ? <path d="m5 12 4 4L19 6"/>
                  : <path d="M4 12h15m-6-6 6 6-6 6"/>}
              </svg>
            </button>
          </div>
          {props.loading && <div role="status" style={{ ...styles.modalMuted, marginTop: 10 }}>Verifying player profile…</div>}
          {props.checkingAirdrop && <div role="status" style={{ ...styles.modalMuted, marginTop: 10 }}>Refreshing airdrop eligibility…</div>}
          {props.busy && <div role="status" style={{ ...styles.modalMuted, marginTop: 10 }}>Awaiting wallet approval or confirmation…</div>}
          {props.unavailable && !props.success && !props.error && <div role="status" style={styles.tipError}>{props.unavailable}</div>}
          {props.error && <div role="status" style={{ color: "#cbd5e1", fontSize: 12, marginTop: 10 }}>{props.error}</div>}
          {props.recovery && !props.busy && !props.success && <div role="status" style={{...styles.modalMuted,marginTop:10}}>
            Review the previous wallet transaction before sending another tip.
            <button type="button" style={{display:"block",marginTop:8,padding:"6px 10px",borderRadius:12,border:"1px solid #7770a4",background:"#241d40",color:"#eee",cursor:"pointer"}} disabled={props.reviewing} onClick={props.onReview}>{props.reviewing?"Checking…":"Check transaction status"}</button>
          </div>}
        </form>
      </div>
    </div>
  );
}

export default function ChatSidebar() {
  const { connection } = useConnection();
  const { publicKey, connected, sendTransaction } = useWallet();
  const auth = useDripzAuth();
  const walletAddress = connected ? publicKey?.toBase58() ?? null : null;

  const isLoggedIn = connected && Boolean(walletAddress);

  const [isOpen, setIsOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    try {
      const v = window.localStorage.getItem(CHAT_OPEN_KEY);
      if (v === "0" || v === "false") return false;
      if (v === "1" || v === "true") return true;
    } catch {}
    return true;
  });

  // Match the actual navigation edge rather than assuming a fixed height.
  const [navigationBottom, setNavigationBottom] = useState(NAVBAR_HEIGHT_PX);
  useLayoutEffect(() => {
    if (!isOpen) return;
    const nav = document.querySelector<HTMLElement>("nav.navbar.navbar-expand-lg.navbar-dark");
    if (!nav) {
      setNavigationBottom(NAVBAR_HEIGHT_PX);
      return;
    }
    let frame = 0;
    const measure = () => {
      const bottom = Math.max(0, Math.min(window.innerHeight, nav.getBoundingClientRect().bottom));
      setNavigationBottom(previous => previous === bottom ? previous : bottom);
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    measure();
    schedule();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(nav);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    return () => {
      observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [isOpen]);

  // Save open/closed state so refresh restores it
  useEffect(() => {
    try {
      window.localStorage.setItem(CHAT_OPEN_KEY, isOpen ? "1" : "0");
    } catch {}
  }, [isOpen]);

  // ✅ Tell the app when chat is open (so wheel pill can hide)
useEffect(() => {
  if (typeof document === "undefined") return;

  if (isOpen) {
    document.body.setAttribute("data-chat-open", "true");
    document.body.classList.add("dripz-chat-open");
  } else {
    document.body.removeAttribute("data-chat-open");
    document.body.classList.remove("dripz-chat-open");
  }

  return () => {
    document.body.removeAttribute("data-chat-open");
    document.body.classList.remove("dripz-chat-open");
  };
}, [isOpen]);


  // ✅ Lock background scroll when chat is open (mobile + desktop)
  const bodyScrollYRef = useRef<number>(0);
  const bodyPrevStyleRef = useRef<Partial<CSSStyleDeclaration> | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const body = document.body;
    const html = document.documentElement;

    if (isOpen) {
      bodyPrevStyleRef.current = {
        overflow: body.style.overflow,
        position: body.style.position,
        top: body.style.top,
        width: body.style.width,
        left: body.style.left,
        right: body.style.right,
        touchAction: body.style.touchAction,
      };

      bodyScrollYRef.current = window.scrollY || window.pageYOffset || 0;

      body.style.overflow = "hidden";
      body.style.position = "fixed";
      body.style.top = `-${bodyScrollYRef.current}px`;
      body.style.left = "0";
      body.style.right = "0";
      body.style.width = "100%";
      body.style.touchAction = "none";

      html.style.overscrollBehavior = "none";
    } else {
      const prev = bodyPrevStyleRef.current;
      if (prev) {
        body.style.overflow = prev.overflow || "";
        body.style.position = prev.position || "";
        body.style.top = prev.top || "";
        body.style.width = prev.width || "";
        body.style.left = prev.left || "";
        body.style.right = prev.right || "";
        body.style.touchAction = prev.touchAction || "";
      } else {
        body.style.overflow = "";
        body.style.position = "";
        body.style.top = "";
        body.style.width = "";
        body.style.left = "";
        body.style.right = "";
        body.style.touchAction = "";
      }

      html.style.overscrollBehavior = "";

      const y = bodyScrollYRef.current || 0;
      if (y > 0) window.scrollTo(0, y);
      bodyScrollYRef.current = 0;
      bodyPrevStyleRef.current = null;
    }

    return () => {
      if (isOpen) {
        const prev = bodyPrevStyleRef.current;
        if (prev) {
          body.style.overflow = prev.overflow || "";
          body.style.position = prev.position || "";
          body.style.top = prev.top || "";
          body.style.width = prev.width || "";
          body.style.left = prev.left || "";
          body.style.right = prev.right || "";
          body.style.touchAction = prev.touchAction || "";
        } else {
          body.style.overflow = "";
          body.style.position = "";
          body.style.top = "";
          body.style.width = "";
          body.style.left = "";
          body.style.right = "";
          body.style.touchAction = "";
        }
        html.style.overscrollBehavior = "";
        const y = bodyScrollYRef.current || 0;
        if (y > 0) window.scrollTo(0, y);
      }
    };
  }, [isOpen]);

  // Logged-in user display info (loaded from Solana programs)
  const [myName, setMyName] = useState<string>("");
  const [myLevel, setMyLevel] = useState<number>(1);

  // ✅ NEW: live username cache by account, so all existing messages update instantly
  const [nameByAccount, setNameByAccount] = useState<Record<string, string>>({});
  const nameByAccountRef = useRef<Record<string, string>>({});
  useEffect(() => {
    nameByAccountRef.current = nameByAccount;
  }, [nameByAccount]);

  // Track latest latest profile updated_at_ms so we never overwrite newer info with older
  const updatedAtNsByAccountRef = useRef<Record<string, string>>({});

  // Throttle per-account profile reads
  const profileInflightRef = useRef<Set<string>>(new Set());
  const profileLastFetchAtRef = useRef<Map<string, number>>(new Map());

  const myDisplayName = useMemo(() => {
    const acct = walletAddress || "";
    const cached = acct ? normalizeUsername(nameByAccount[acct]) : "";
    const n = (cached || myName || "").trim();
    return visiblePlayerName(n);
  }, [nameByAccount, myName, walletAddress]);

  const [onlineCount, setOnlineCount] = useState<number>(0);

  const [chatStatus, setChatStatus] = useState("Connecting…");
  const [chatError, setChatError] = useState("");
  const [chatAuthError, setChatAuthError] = useState("");
  const [networkConnection, setNetworkConnection] = useState<typeof connection|null>(null);
  const networkReady=networkConnection===connection;
  const setNetworkReady=(ready:boolean)=>setNetworkConnection(ready?connection:null);
  const [onlineAvailable, setOnlineAvailable] = useState(false);
  const [levelByAccount, setLevelByAccount] = useState<Record<string, number>>({});
  const walletRef = useRef<string | null>(null);
  walletRef.current = connected ? walletAddress : null;
  const actionScopeRef=useRef({wallet:walletAddress,connection});
  if(actionScopeRef.current.wallet!==walletAddress||actionScopeRef.current.connection!==connection)
    actionScopeRef.current={wallet:walletAddress,connection};
  const mountedRef=useRef(true);
  useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false;};},[]);
  const [,setSubmissionVersion]=useState(0);
  useEffect(()=>{
    const update=()=>setSubmissionVersion(v=>v+1);
    window.addEventListener(SUBMISSION_EVENT,update);
    window.addEventListener("storage",update);
    return()=>{window.removeEventListener(SUBMISSION_EVENT,update);window.removeEventListener("storage",update);};
  },[]);
  const sharedPending=walletAddress?pendingSubmission(walletAddress):null;
  const walletTxActive=walletAddress?submissionInFlight(walletAddress):false;
  const [reviewBusy,setReviewBusy]=useState(false);
  const reviewLock=useRef(false);
  function actionCurrent(scope:typeof actionScopeRef.current){return mountedRef.current&&actionScopeRef.current===scope;}
  async function reviewWalletTransaction(){
    const scope=actionScopeRef.current,owner=scope.wallet;
    if(!owner||!actionCurrent(scope)||reviewLock.current)return;
    reviewLock.current=true;setReviewBusy(true);
    try{
      const status=await checkPendingSubmission(scope.connection,owner);
      if(!actionCurrent(scope))return;
      if(status==="pending"){
        chatNotice("error","Transaction status is still unknown. Check wallet history. Use Jackpot transaction recovery for manual review.",owner);
        return;
      }
      setTipRetryBlocked(false);setAirdropTipRetryBlocked(false);
      setTipError("");setAirdropTipModalError("");
      chatNotice(status==="failed"?"error":"success",status==="confirmed"?"Previous transaction confirmed. Do not send the same tip again.":status==="failed"?"Previous transaction failed.":"No unresolved transaction remains.",owner);
      // A signature returned by the wallet was already queued separately.
      void flushChatEvents(owner,scope.connection,()=>actionCurrent(scope)&&verifiedRef.current);
      if(status==="confirmed"){setTipModalOpen(false);setAirdropTipModalOpen(false);}
    }catch{if(actionCurrent(scope))chatActionError("Unable to confirm transaction status. Try again later.",owner);}
    finally{reviewLock.current=false;if(mountedRef.current)setReviewBusy(false);}
  }
  const chatAudioActive = useRef(false);
  const pendingChatFeedback = useRef<{ sound: "uiSuccess" | "uiError" | "send"; wallet: string | null } | null>(null);
  const lastReceiveSound = useRef(-Infinity);
  const pendingNotices = useRef<Array<{ kind: "success" | "error"; message: string; owner: string | null; at: number }>>([]);
  function chatNotice(kind: "success" | "error", message: string, owner = walletRef.current) {
    if (!chatAudioActive.current || walletRef.current !== owner) return;
    if (document.hidden) {
      pendingNotices.current = [...pendingNotices.current.slice(-7), { kind, message, owner, at: Date.now() }];
      return;
    }
    notify[kind](message);
  }
  function chatActionError(message: string, owner = walletRef.current) {
    chatFeedback("uiError", owner);
    chatNotice("error", message, owner);
  }
  function chatFeedback(sound: "uiSuccess" | "uiError" | "send", owner = walletRef.current) {
    if (!chatAudioActive.current || walletRef.current !== owner) return;
    if (document.hidden) { pendingChatFeedback.current = { sound, wallet: owner }; return; }
    void unlockAudio().then(() => {
      if (!chatAudioActive.current || walletRef.current !== owner) return;
      if (document.hidden) { pendingChatFeedback.current = { sound, wallet: owner }; return; }
      if (sound === "send") playEffect(chatSend); else playSound(sound);
    });
  }
  useEffect(() => {
    chatAudioActive.current = true;
    const flush = () => {
      if (document.hidden) return;
      const notices = pendingNotices.current;
      pendingNotices.current = [];
      for (const n of notices) {
        if (Date.now() - n.at < 30000) chatNotice(n.kind, n.message, n.owner);
      }
      if (!pendingChatFeedback.current) return;
      const pending = pendingChatFeedback.current;
      pendingChatFeedback.current = null;
      chatFeedback(pending.sound, pending.wallet);
    };
    document.addEventListener("visibilitychange", flush);
    return () => { chatAudioActive.current = false; pendingChatFeedback.current = null; pendingNotices.current = []; document.removeEventListener("visibilitychange", flush); };
  }, []);
  const verified = isLoggedIn && auth.verified;
  // Keep private moderation status current for signed-in players, even when
  // the chat pill is collapsed. Ordinary public chat keeps its slower cadence.
  const moderation = useChatModeration(isOpen || verified, verified ? 10_000 : 30_000);
  const verifiedRef = useRef(verified);
  verifiedRef.current = verified;
  const mutedRef = useRef(moderation.muted);
  mutedRef.current = moderation.muted;
  // Never briefly show muted messages on login while the wallet's preferences load.
  const awaitingMutePreferences = moderation.enabled && verified && !moderation.state;
  const awaitingMutePrefsRef = useRef(awaitingMutePreferences);
  awaitingMutePrefsRef.current = awaitingMutePreferences;
  const mutedAccounts = moderation.muted;
  // The RPC already resolves only active sanctions using the database clock.
  // A missed or skewed local clock must not hide a server-confirmed restriction.
  const restriction = moderation.state?.restriction ?? null;
  const staffRole = moderation.role;
  const lastRestrictionNotice = useRef<RestrictionNoticeRecord|null>(null);
  const lastRestrictionObservation = useRef<RestrictionObservation|null>(null);
  function showRestrictionNotice(current: ChatRestriction, actor: string, force=false, stale=false) {
    if (!verifiedRef.current || walletRef.current !== actor || document.hidden) return;
    const now = Date.now();
    if (!shouldNotifyRestriction(lastRestrictionNotice.current, actor, current, force, now)) return;
    lastRestrictionNotice.current = { wallet: actor, key: restrictionNoticeKey(current), at: now, manual: force };
    chatActionError((stale ? "Last confirmed restriction (refresh unavailable). " : "") + formatRestrictionNotice(current), actor);
  }
  useEffect(() => {
    if (!verified || !walletAddress) {
      lastRestrictionNotice.current = null;
      lastRestrictionObservation.current = null;
      return;
    }
    if (lastRestrictionNotice.current?.wallet !== walletAddress) lastRestrictionNotice.current = null;
    if (!moderation.ready || !moderation.state || document.hidden) {
      lastRestrictionObservation.current = null;
      return;
    }
    const current = moderation.state.restriction;
    const observed = observeRestriction(lastRestrictionObservation.current,walletAddress,current);
    lastRestrictionObservation.current = observed.next;
    // Existing sanctions are silent on login/open. Still notify a player once
    // if staff imposes a new restriction while that player is online.
    if (current && observed.notify) showRestrictionNotice(current, walletAddress);
    else if (!current) lastRestrictionNotice.current = null;
  }, [verified, walletAddress, moderation.ready, moderation.state]);
  useEffect(() => {
    const resetObservation = () => {lastRestrictionObservation.current = null;};
    const onVisibility = () => {if(document.hidden)resetObservation();};
    document.addEventListener("visibilitychange",onVisibility);
    window.addEventListener("offline",resetObservation);
    return () => {
      document.removeEventListener("visibilitychange",onVisibility);
      window.removeEventListener("offline",resetObservation);
    };
  }, []);
  useEffect(() => {
    if (!verified || !walletAddress || CHAT_NETWORK !== "mainnet-beta") return;
    const scope=actionScopeRef.current;
    const flush = () => { if (!document.hidden&&actionCurrent(scope)&&verifiedRef.current) void flushChatEvents(walletAddress,connection,()=>actionCurrent(scope)&&verifiedRef.current); };
    flush();
    const timer = window.setInterval(flush, 15000);
    window.addEventListener("online", flush);
    document.addEventListener("visibilitychange", flush);
    return () => { window.clearInterval(timer); window.removeEventListener("online", flush); document.removeEventListener("visibilitychange", flush); };
  }, [verified, walletAddress, connection]);
  const sendPendingRef = useRef(false);
  const [sending, setSending] = useState(false);

  // Authentication is owned by the platform provider, not by the chat.
  useEffect(() => { setChatAuthError(""); }, [walletAddress, verified]);

  const [messages, setMessages] = useState<Message[]>([
    {
      id: "system-1",
      role: "system",
      text: "Welcome to Dripz 👋",
      displayName: "Dripz",
      level: 0,
    },
  ]);

  // Keep a ref to the latest messages for realtime reconciliation
  const messagesRef = useRef<Message[]>(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const serverIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const next = new Set<string>();
    for (const m of messages) if (m.serverId) next.add(m.serverId);
    serverIdsRef.current = next;
  }, [messages]);

  // ✅ PFP cache (persisted + fast fetch)
  const [pfpByAccount, setPfpByAccount] = useState<Record<string, string>>({});

  // refs to avoid stale closures
  const pfpByAccountRef = useRef<Record<string, string>>({});
  useEffect(() => {
    pfpByAccountRef.current = pfpByAccount;
  }, [pfpByAccount]);

  const inflightPfpRef = useRef<Set<string>>(new Set());
  const pfpRetryAfterRef = useRef<Map<string, number>>(new Map());
  const pfpRetryDelayRef = useRef<Map<string, number>>(new Map());

  function resetPfpRetry(accountId: string) {
    pfpRetryAfterRef.current.delete(accountId);
    pfpRetryDelayRef.current.delete(accountId);
  }

  function schedulePfpRetry(accountId: string, soon = false) {
    if (!accountId) return;
    const prev = pfpRetryDelayRef.current.get(accountId) ?? PFP_RETRY_MIN_MS;
    const next = soon
      ? PFP_RETRY_MIN_MS
      : Math.min(
          PFP_RETRY_MAX_MS,
          Math.floor(Math.max(PFP_RETRY_MIN_MS, prev) * PFP_RETRY_MULT)
        );
    pfpRetryDelayRef.current.set(accountId, next);
    pfpRetryAfterRef.current.set(accountId, Date.now() + next);
  }

  function clearCachedPfp(accountId: string) {
    if (!accountId) return;
    setPfpByAccount((prev) => {
      if (!prev[accountId]) return prev;
      const next = { ...prev };
      delete next[accountId];
      return next;
    });
  }

  function setCachedProfileForAccount(
    accountId: string,
    patch: { username?: string; pfp_url?: string; updated_at_ms?: string },
    source: "solana" | "event" | "cache" = "solana"
  ) {
    const acct = String(accountId || "").trim();
    if (!acct) return;

    const nextUsername = normalizeUsername(patch.username);
    const nextPfp = normalizePfpUrl(patch.pfp_url);
    const nextUpdatedAtNs =
      String(patch.updated_at_ms || "").trim() || undefined;

    // Do not regress on updated_at_ms (best-effort; if missing, allow update)
    const prevUpdated = updatedAtNsByAccountRef.current[acct] || "";
    if (nextUpdatedAtNs && prevUpdated) {
      try {
        const A = BigInt(prevUpdated);
        const B = BigInt(nextUpdatedAtNs);
        if (B < A) return;
      } catch {}
    }

    if (nextUpdatedAtNs) {
      updatedAtNsByAccountRef.current[acct] = nextUpdatedAtNs;
    }

    if (nextUsername) {
      setNameByAccount((prev) => {
        if (prev[acct] === nextUsername) return prev;
        return { ...prev, [acct]: nextUsername };
      });
    }

    if (nextPfp) {
      setPfpByAccount((prev) => {
        if (prev[acct] === nextPfp) return prev;
        return { ...prev, [acct]: nextPfp };
      });
      resetPfpRetry(acct);
    }

    if (typeof window !== "undefined") {
      const existing = safeReadProfileCache();
      const cur = existing[acct] || { ts: Date.now() };
      const merged: ProfileCacheEntry = {
        ts: Date.now(),
        username: nextUsername || cur.username,
        pfp_url: nextPfp || cur.pfp_url,
        updated_at_ms: nextUpdatedAtNs || cur.updated_at_ms,
      };
      safeWriteProfileCache({ ...existing, [acct]: merged });
    }

    if (walletAddress && acct === walletAddress && nextUsername) {
      setMyName(nextUsername);
    }

    void source;
  }

  async function ensureProfileForAccount(accountId: string, force = false) {
    const id = String(accountId || "").trim();
    if (!id) return;

    const last = profileLastFetchAtRef.current.get(id) || 0;
    if (!force && Date.now() - last < PROFILE_REFRESH_MIN_MS) return;

    if (profileInflightRef.current.has(id)) return;

    profileInflightRef.current.add(id);
    profileLastFetchAtRef.current.set(id, Date.now());

    try {
      const prof = await getProfileDirect(connection, id);

      if (!prof) return;

      setCachedProfileForAccount(
        id,
        {
          username: (prof as any)?.username,
          pfp_url: (prof as any)?.pfp_url,
          updated_at_ms: (prof as any)?.updated_at_ms,
        },
        "solana"
      );
    } catch {
      // ignore
    } finally {
      profileInflightRef.current.delete(id);
    }
  }

  function resolvedDisplayNameForMessage(m: Message) {
    const acct = m.accountId ? String(m.accountId) : "";
    const cached = acct ? normalizeUsername(nameByAccountRef.current[acct]) : "";
    const base = normalizeUsername(m.displayName);
    return visiblePlayerName(cached, base);
  }

  // ✅ Hydrate PFP + PROFILE caches instantly on mount
  useEffect(() => {
    const cachedPfp = safeReadPfpCache();
    if (Object.keys(cachedPfp).length > 0) {
      setPfpByAccount((prev) => ({ ...cachedPfp, ...prev }));
    }

    const cachedProf = safeReadProfileCache();
    const nameMap: Record<string, string> = {};
    const pfpMap: Record<string, string> = {};
    for (const [acct, v] of Object.entries(cachedProf)) {
      const u = normalizeUsername(v?.username);
      const p = normalizePfpUrl(v?.pfp_url);
      if (u) nameMap[acct] = u;
      if (p) pfpMap[acct] = p;
      if (v?.updated_at_ms)
        updatedAtNsByAccountRef.current[acct] = v.updated_at_ms;
    }
    if (Object.keys(nameMap).length > 0) {
      setNameByAccount((prev) => ({ ...nameMap, ...prev }));
    }
    if (Object.keys(pfpMap).length > 0) {
      setPfpByAccount((prev) => ({ ...pfpMap, ...prev }));
    }
  }, []);

  // ✅ Persist PFP cache (debounced)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const t = window.setTimeout(() => {
      const cleaned: Record<string, string> = {};
      for (const [acct, url] of Object.entries(pfpByAccount || {})) {
        const u = normalizePfpUrl(String(url || ""));
        if (acct && u) cleaned[acct] = u;
      }
      safeWritePfpCache(cleaned);
    }, 250);
    return () => window.clearTimeout(t);
  }, [pfpByAccount]);

  // ✅ Persist profile cache (debounced)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const t = window.setTimeout(() => {
      const existing = safeReadProfileCache();

      const merged: Record<string, ProfileCacheEntry> = { ...existing };
      const now = Date.now();

      for (const [acct, username] of Object.entries(
        nameByAccountRef.current || {}
      )) {
        const u = normalizeUsername(String(username || ""));
        if (!acct || !u) continue;
        const cur = merged[acct] || { ts: now };
        merged[acct] = {
          ts: now,
          username: u,
          pfp_url: normalizePfpUrl((cur as any)?.pfp_url),
          updated_at_ms: (cur as any)?.updated_at_ms,
        };
      }

      for (const [acct, pfp] of Object.entries(pfpByAccountRef.current || {})) {
        const p = normalizePfpUrl(String(pfp || ""));
        if (!acct || !p) continue;
        const cur = merged[acct] || { ts: now };
        merged[acct] = {
          ts: now,
          username: normalizeUsername((cur as any)?.username),
          pfp_url: p,
          updated_at_ms: (cur as any)?.updated_at_ms,
        };
      }

      safeWriteProfileCache(merged);
    }, 350);

    return () => window.clearTimeout(t);
  }, [nameByAccount, pfpByAccount]);

  // ✅ listen for profile updates from elsewhere
  useEffect(() => {
    if (typeof window === "undefined") return;

    function onProfileEvent(ev: Event) {
      const ce = ev as CustomEvent<ProfileUpdateEventDetail>;
      const d = (ce as any)?.detail as ProfileUpdateEventDetail | undefined;
      if (!d?.accountId) return;
      setCachedProfileForAccount(
        d.accountId,
        {
          username: d.username,
          pfp_url: d.pfp_url,
          updated_at_ms: d.updated_at_ms,
        },
        "event"
      );
    }

    function onStorage(ev: StorageEvent) {
      if (!ev.key) return;

      if (ev.key === PROFILE_CACHE_KEY) {
        const cached = safeReadProfileCache();
        const nameMap: Record<string, string> = {};
        const pfpMap: Record<string, string> = {};

        for (const [acct, v] of Object.entries(cached)) {
          const u = normalizeUsername(v?.username);
          const p = normalizePfpUrl(v?.pfp_url);
          if (u) nameMap[acct] = u;
          if (p) pfpMap[acct] = p;
          if (v?.updated_at_ms)
            updatedAtNsByAccountRef.current[acct] = v.updated_at_ms;
        }

        if (Object.keys(nameMap).length > 0) {
          setNameByAccount((prev) => ({ ...prev, ...nameMap }));
        }
        if (Object.keys(pfpMap).length > 0) {
          setPfpByAccount((prev) => ({ ...prev, ...pfpMap }));
        }
      }

      if (ev.key === PFP_CACHE_KEY) {
        const cachedPfp = safeReadPfpCache();
        if (Object.keys(cachedPfp).length > 0) {
          setPfpByAccount((prev) => ({ ...prev, ...cachedPfp }));
        }
      }
    }

    window.addEventListener("dripz-profile-updated", onProfileEvent as any);
    window.addEventListener("storage", onStorage);

    return () => {
      window.removeEventListener("dripz-profile-updated", onProfileEvent as any);
      window.removeEventListener("storage", onStorage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletAddress]);

  // ✅ Single-account PFP fetcher
  async function ensurePfpForAccount(accountId: string) {
    const id = String(accountId || "").trim();
    if (!id) return;

    const existing = normalizePfpUrl(pfpByAccountRef.current[id]);
    if (existing) return;

    if (inflightPfpRef.current.has(id)) return;

    const retryAt = pfpRetryAfterRef.current.get(id) || 0;
    if (Date.now() < retryAt) return;

    inflightPfpRef.current.add(id);

    try {
      const prof = await getProfileDirect(connection, id);

      const url = normalizePfpUrl((prof as any)?.pfp_url);
      if (!url) {
        schedulePfpRetry(id);
        return;
      }

      setPfpByAccount((prev) => {
        if (prev[id] === url) return prev;
        return { ...prev, [id]: url };
      });

      setCachedProfileForAccount(
        id,
        {
          username: (prof as any)?.username,
          pfp_url: url,
          updated_at_ms: (prof as any)?.updated_at_ms,
        },
        "solana"
      );

      resetPfpRetry(id);
    } catch {
      schedulePfpRetry(id);
    } finally {
      inflightPfpRef.current.delete(id);
    }
  }

  // ✅ Fetch missing PFPs + profiles quickly whenever new messages introduce new accounts
  useEffect(() => {
    const ids: string[] = Array.from(
      new Set<string>(
        messages.flatMap(m => m.event ? [m.event.sender_wallet, ...(m.event.recipient_wallet ? [m.event.recipient_wallet] : [])] : m.role === "user" && m.accountId ? [m.accountId] : [])
      )
    );

    ids.forEach((id) => {
      void ensurePfpForAccount(id);
      void ensureProfileForAccount(id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages]);
  

  // Levels are derived from the chain, not accepted from chat submissions.
  const levelFetchTimes = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (!isOpen || !networkReady) return;
    let stopped = false;
    let running = false;
    const ids = [...new Set(messages.flatMap(m => m.event ? [m.event.sender_wallet, ...(m.event.recipient_wallet ? [m.event.recipient_wallet] : [])] : m.role === "user" && m.accountId ? [m.accountId] : []))];
    const refresh = async () => {
      if (running || stopped || document.visibilityState !== "visible") return;
      running = true;
      try {
        for (const id of ids) {
          if (stopped) break;
          if (Date.now() - (levelFetchTimes.current.get(id) || 0) < 120_000) continue;
          levelFetchTimes.current.set(id, Date.now());
          try {
            const xp = await coreXp(connection,id);
            if (!stopped) setLevelByAccount(prev => ({...prev,[id]:parseLevel(xp.level,1)}));
          } catch { /* Unknown level remains hidden; retry later. */ }
          await new Promise(resolve => window.setTimeout(resolve, 250));
        }
      } finally { running = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 120_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [messages, isOpen, networkReady, connection]);

  // ✅ Keep *your own* profile in sync without refresh (fast poll when chat is open)
  useEffect(() => {
    if (!isLoggedIn || !walletAddress) return;
    if (!isOpen) return;

    void ensureProfileForAccount(walletAddress, true);

    const t = window.setInterval(() => {
      void ensureProfileForAccount(walletAddress, true);
    }, 4500);

    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoggedIn, walletAddress, isOpen]);

  const [input, setInput] = useState("");
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const [gifTick, setGifTick] = useState(0);

  const messageScrollRef = useRef<HTMLDivElement | null>(null);
  const messageContentRef = useRef<HTMLDivElement | null>(null);
  const followLatestRef = useRef(true);
  function scrollToLatest() {
    const el = messageScrollRef.current;
    if (el && followLatestRef.current) el.scrollTop = el.scrollHeight;
  }
  function onMessageScroll() {
    const el = messageScrollRef.current;
    if (el) followLatestRef.current = isNearChatBottom(el.scrollTop, el.scrollHeight, el.clientHeight);
  }
  const inputRef = useRef<HTMLDivElement | null>(null);
  const lastInputFromDomRef = useRef<string>("");
  const syncingFromStateRef = useRef<boolean>(false);

  // Cooldown
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number>(0);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const cooldownLeft = Math.max(0, cooldownUntilMs - nowTick);
  // Never disable the reason/expiry lookup because of a mute, ban, cooldown
  // or chat history connectivity. A Send attempt is not permission to publish.
  const restrictionSuspected = moderation.enabled && /Chat access restricted/i.test(chatAuthError);
  const {canEdit:canEditComposer,canAttemptSend} = chatComposerAccess({
    configured:Boolean(supabase && CHAT_NETWORK), verified, networkReady, sending,
    moderationEnabled:moderation.enabled, restrictionKnown:Boolean(restriction),
    restrictionSuspected, hasDraft:input.trim().length>0, cooldownActive:cooldownLeft>0,
  });

  // Reply state
  const [replyTo, setReplyTo] = useState<ReplyTo | null>(null);
  useEffect(() => {
    if (replyTo?.accountId && mutedAccounts.has(replyTo.accountId)) setReplyTo(null);
  }, [replyTo, mutedAccounts]);

  const draftKey = useMemo(() => {
    const acct = walletAddress ? String(walletAddress) : "anon";
    return `${CHAT_DRAFT_KEY_PREFIX}:${acct}`;
  }, [walletAddress]);

  // Restore each wallet's own draft; do not leak the previous wallet's text.
  useEffect(() => {
    let text = "";
    let reply: ReplyTo | null = null;
    try {
      const raw = window.localStorage.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { text?: string; replyTo?: ReplyTo | null };
        text = String(parsed.text ?? ""); reply = parsed.replyTo ?? null;
      }
    } catch { /* storage unavailable */ }
    setInput(text); setReplyTo(reply); setLoadedDraftKey(draftKey);
    lastInputFromDomRef.current = "";
    queueMicrotask(() => syncComposerDomFromState(text));
  }, [draftKey]);

  // Persist draft whenever input/reply changes
  useEffect(() => {
    if (loadedDraftKey !== draftKey) return;
    try {
      // If nothing to save, clear persisted draft
      if (!input.trim() && !replyTo) {
        window.localStorage.removeItem(draftKey);
        return;
      }
      window.localStorage.setItem(
        draftKey,
        JSON.stringify({ text: input, replyTo: replyTo ?? null })
      );
    } catch {
      // ignore
    }
  }, [input, replyTo, draftKey, loadedDraftKey]);

  // When the chat UI is re-opened (no page reload), the composer DOM is re-mounted.
  // Re-sync the DOM from state so the draft shows immediately.
  // IMPORTANT: do not place the caret or focus the composer here. On mobile,
  // programmatic selection/focus can open the keyboard as soon as chat opens.
  // The keyboard should only open after the user taps the text box.
  useEffect(() => {
    if (!isOpen) return;
    // Defer until after the contentEditable mounts.
    queueMicrotask(() => {
      syncComposerDomFromState(input);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Safety: persist on tab close/refresh
  useEffect(() => {
    const onBeforeUnload = () => {
      try {
        if (!input.trim() && !replyTo) {
          window.localStorage.removeItem(draftKey);
        } else {
          window.localStorage.setItem(
            draftKey,
            JSON.stringify({ text: input, replyTo: replyTo ?? null })
          );
        }
      } catch {
        // ignore
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [input, replyTo, draftKey, loadedDraftKey]);

  // Name menu state
  const [nameMenu, setNameMenu] = useState<NameMenuState>({
    open: false,
    x: 0,
    y: 0,
  });
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { setNameMenu(old => old.open ? {...old,open:false} : old); }, [walletAddress,verified]);

  // ✅ Emoji picker state
  const [emojiOpen, setEmojiOpen] = useState(false);
  const emojiBtnRef = useRef<HTMLButtonElement | null>(null);
  const emojiPopRef = useRef<HTMLDivElement | null>(null);
  const emojis = useMemo(() => buildEmojiList(), []);

  // ✅ emoji lookup helper (supports old tokens like "smile.png")
  function findEmojiByToken(tokenName: string): EmojiItem | null {
    const raw = String(tokenName || "").trim();
    if (!raw) return null;

    const direct = emojis.find((e) => e.name === raw);
    if (direct) return direct;

    // old token: filename.png
    const m = raw.match(/^(.+)\.([a-z0-9]+)$/i);
    if (m) {
      const base = m[1];
      const ext = (m[2] || "").toLowerCase();
      const byBase = emojis.find((e) => e.name === base);
      if (byBase) return byBase;

      const byBaseExt = emojis.find((e) => e.name === `${base}_${ext}`);
      if (byBaseExt) return byBaseExt;

      const byLabel = emojis.find((e) => e.label === base);
      if (byLabel) return byLabel;
    }

    // also allow label matching
    const byLabel2 = emojis.find((e) => e.label === raw);
    return byLabel2 || null;
  }

  // ---------------------------------------------------------------------------
  // ✅ ContentEditable composer (renders emoji tokens as inline <img>)
  //    Keeps caret behavior correct because the DOM contains the emoji nodes.
  // ---------------------------------------------------------------------------

  function escapeHtml(v: string) {
    return String(v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function buildComposerHtmlFromText(text: string) {
    // Convert :emoji:name: tokens into inline <img data-emoji-token="...">
    let out = "";
    let i = 0;

    while (i < text.length) {
      const parsed = parseEmojiTokenAt(text, i);
      if (!parsed) {
        out += escapeHtml(text[i]);
        i += 1;
        continue;
      }

      const emoji = findEmojiByToken(parsed.name);
      if (!emoji) {
        out += escapeHtml(parsed.token);
        i = parsed.end;
        continue;
      }

      const token = parsed.token;
      const alt = `:${emoji.label || emoji.name}:`;
      out += `<img draggable="false" class="dripz-emoji-inline" data-emoji-token="${escapeHtml(token)}" alt="${escapeHtml(alt)}" src="${escapeHtml(emoji.url)}" />&#8203;`;
      i = parsed.end;
    }

    // Ensure there's always something focusable
    return out || "";
  }

  function readComposerTextFromDom(el: HTMLDivElement | null) {
    if (!el) return "";
    // Walk child nodes and rebuild the stored text with :emoji:*: tokens.
    const walk = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || "";
      if (node.nodeType !== Node.ELEMENT_NODE) return "";

      const e = node as HTMLElement;

      if (e.tagName === "BR") return "";

      if (e.tagName === "IMG") {
        const t = (e as HTMLImageElement).getAttribute("data-emoji-token");
        if (t) return t;
        return "";
      }

      let acc = "";
      for (const child of Array.from(e.childNodes)) acc += walk(child);
      return acc;
    };

    let txt = "";
    for (const child of Array.from(el.childNodes)) txt += walk(child);

    // Strip any accidental newlines (composer is single-line)
    txt = txt.replace(/\n/g, "");
    // Strip zero-width spaces used to stabilize caret after emoji images
    txt = txt.replace(/\u200B/g, "");
    return txt;
  }

  function placeCaretAtEnd(el: HTMLDivElement) {
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } catch {}
  }

  function syncComposerDomFromState(nextText: string, opts?: { keepCaret?: boolean }) {
    const el = inputRef.current;
    if (!el) return;

    const nextHtml = buildComposerHtmlFromText(nextText);

    // Avoid clobbering user typing; only sync if not coming from DOM input
    if (el.innerHTML !== nextHtml) {
      syncingFromStateRef.current = true;
      el.innerHTML = nextHtml;
      syncingFromStateRef.current = false;
    }

    // If requested, keep caret at end (useful after inserting emoji / clearing)
    if (opts?.keepCaret) placeCaretAtEnd(el);
  }

  function onComposerInput() {
    const el = inputRef.current;
    if (!el) return;

    // If we *just* synced innerHTML from state, ignore this input event.
    if (syncingFromStateRef.current) return;

    const txt = readComposerTextFromDom(el);
    lastInputFromDomRef.current = txt;
    setInput(txt);
  }

  function onComposerBlur() {
    setComposerFocused(false);
    // Ensure we capture the latest DOM state (including emoji nodes) before the
    // user clicks away / closes the chat.
    onComposerInput();
  }

  function insertEmojiNodeAtCaret(tokenName: string) {
    const el = inputRef.current;
    if (!el) return;

    const token = makeEmojiToken(tokenName);
    const emoji = findEmojiByToken(tokenName);
    if (!emoji) {
      // fallback: insert token text
      document.execCommand("insertText", false, token);
      return;
    }

    el.focus();

    const sel = window.getSelection();
    if (!sel) return;

    // Ensure selection is inside the composer
    if (sel.rangeCount === 0) {
      placeCaretAtEnd(el);
    }

    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range) return;

    // If selection is not in composer, move to end
    if (!el.contains(range.startContainer)) {
      placeCaretAtEnd(el);
    }

    const r = sel.getRangeAt(0);

    // Insert optional surrounding spaces like the old logic
    const before = r.startContainer.nodeType === Node.TEXT_NODE ? (r.startContainer.nodeValue || "").slice(0, r.startOffset) : "";
    const after = r.startContainer.nodeType === Node.TEXT_NODE ? (r.startContainer.nodeValue || "").slice(r.startOffset) : "";

    const needLeftSpace = before && !before.endsWith(" ");
    const needRightSpace = after && !after.startsWith(" ");

    if (needLeftSpace) document.execCommand("insertText", false, " ");

    // Insert emoji image
    const img = document.createElement("img");
    img.src = withGifTick(emoji.url);
    img.setAttribute("data-emoji-name", emoji.name);
    img.alt = `:${emoji.label || emoji.name}:`;
    img.setAttribute("data-emoji-token", token);
    img.className = "dripz-emoji-inline";
    img.draggable = false;

    // Insert node at current range
    r.deleteContents();
    r.insertNode(img);

    // ✅ Insert a zero-width space after the image so the caret lands in a text node
    // (this keeps the caret height consistent with normal text)
    const zwsp = document.createTextNode("\u200B");
    r.setStartAfter(img);
    r.setEndAfter(img);
    r.insertNode(zwsp);

    // Move caret after the zero-width space
    r.setStartAfter(zwsp);
    r.setEndAfter(zwsp);
    sel.removeAllRanges();
    sel.addRange(r);

    if (needRightSpace) document.execCommand("insertText", false, " ");

    // Update state from DOM
    const txt = readComposerTextFromDom(el);
    lastInputFromDomRef.current = txt;
    setInput(txt);
  }





  const [selectedProfile, setSelectedProfile] = useState<{
    accountId: string; name: string; avatar?: string; level?: number;
    messageId?: string;
  } | null>(null);

  const [tipModalOpen, setTipModalOpen] = useState(false);
  const [tipTargetAccountId, setTipTargetAccountId] = useState<string>("");
  const [tipTargetName, setTipTargetName] = useState<string>("");
  const [tipTargetPfp, setTipTargetPfp] = useState("");
  const [tipAmount, setTipAmount] = useState<string>("");
  const [tipBusy, setTipBusy] = useState(false);
  const [tipError, setTipError] = useState<string>("");
  const [tipProfileLoading, setTipProfileLoading] = useState(false);
  const [tipProfileVerified, setTipProfileVerified] = useState(false);
  const [tipSuccess, setTipSuccess] = useState("");
  const [tipRetryBlocked, setTipRetryBlocked] = useState(false);
  const tipPendingRef = useRef(false);
  const tipSenderRef = useRef<string | null>(null);

  // Resolve the name from the profile belonging to the exact clicked wallet.
  // Do not use a chat message's display name as payment identity.
  useEffect(() => {
    if (!tipModalOpen || !tipTargetAccountId) return;
    let cancelled = false;
    setTipProfileLoading(true);
    setTipProfileVerified(false);
    (async () => {
      try {
        await assertMainnet(connection);
        const prof = await getProfileDirect(connection, tipTargetAccountId);
        if (!prof || prof.account_id !== tipTargetAccountId) {
          throw new Error("This player does not have a verified Dripz profile.");
        }
        const username = normalizeUsername(prof.username);
        if (!username || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(username)) {
          throw new Error("This player must set a display name before receiving tips.");
        }
        if (cancelled) return;
        setTipTargetName(username);
        setTipTargetPfp(normalizePfpUrl(prof.pfp_url));
        setTipProfileVerified(true);
        setCachedProfileForAccount(tipTargetAccountId, {
          username, pfp_url: prof.pfp_url, updated_at_ms: prof.updated_at_ms,
        }, "solana");
      } catch {
        if (!cancelled) {
          const message = "Could not verify this player's display name. Close the popup and try again after their profile is available.";
          setTipError(message);
          chatNotice("error", message, tipSenderRef.current);
        }
      } finally {
        if (!cancelled) setTipProfileLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [tipModalOpen, tipTargetAccountId, connection]);
  // Airdrop Solana program UI
  const [airdropConfig, setAirdropConfig] = useState<AirdropConfigView | null>(null);
  const [airdropRound, setAirdropRound] = useState<AirdropRoundView | null>(null);
  const [airdropFetchedPhase, setAirdropPhase] = useState<string>("IDLE");
  const [airdropCanTip, setAirdropCanTip] = useState(false);
  const [airdropCanJoin, setAirdropCanJoin] = useState(false);
  const [airdropRefreshBusy, setAirdropRefreshBusy] = useState(false);
  const [airdropActionBusy, setAirdropActionBusy] = useState(false);
  const [airdropError, setAirdropError] = useState("");
  const [airdropVerifiedAt,setAirdropVerifiedAt]=useState(0);
  const airdropEventRefresh=useRef<()=>void>(()=>{});
  const [airdropTickMs, setAirdropTickMs] = useState<number>(() => Date.now());
  const [airdropTipMenuOpen, setAirdropTipMenuOpen] = useState(false);
  const airdropControlsRef = useRef<HTMLDivElement>(null);
  const airdropChevronRef = useRef<HTMLButtonElement>(null);
  const airdropTipMenuRef = useRef<HTMLDivElement>(null);
  const airdropTipMenuActionRef = useRef<HTMLButtonElement>(null);
  const [airdropTipModalOpen, setAirdropTipModalOpen] = useState(false);
  const [airdropTipAmount, setAirdropTipAmount] = useState("");
  const [airdropTipModalBusy, setAirdropTipModalBusy] = useState(false);
  const [airdropTipModalError, setAirdropTipModalError] = useState("");
  const [airdropTipSuccess, setAirdropTipSuccess] = useState("");
  const [airdropTipRetryBlocked, setAirdropTipRetryBlocked] = useState(false);
  const airdropTipPendingRef = useRef(false);
  const airdropJoinPendingRef=useRef(false);
  const airdropReadRef=useRef<{scope:typeof actionScopeRef.current;promise:Promise<void>}|null>(null);
  const airdropViewScope=useRef<typeof actionScopeRef.current|null>(null);
  useEffect(()=>{
    setTipModalOpen(false);setAirdropTipModalOpen(false);
    setTipRetryBlocked(false);setAirdropTipRetryBlocked(false);
  },[walletAddress,connection]);
  const airdropTipContextRef = useRef<{ wallet: string; round: string } | null>(null);

  const airdropBanner = useMemo(
    () => getAirdropBannerProgress(airdropConfig, airdropRound, airdropTickMs),
    [airdropConfig, airdropRound, airdropTickMs]
  );
  const airdropPhase = airdropBanner.phase;
  const airdropProgressPct = airdropBanner.percent;
  const airdropStatusText = airdropBanner.label;
  const airdropJoinPhase = airdropPhase === "JOIN";

  // Dismiss on a different round, wallet or chat-open state. During a
  // phase transition keep the menu visible and update the safe action in place.
  useEffect(() => {
    setAirdropTipMenuOpen(false);
  }, [airdropRound?.round_id, walletAddress, isOpen]);
  // A body-level portal avoids the sidebar's overflow clipping and stacking
  // contexts. Position it against the amount pill before the browser paints.
  useLayoutEffect(() => {
    if (!isOpen || !airdropTipMenuOpen) return;
    const anchor = airdropChevronRef.current;
    const menu = airdropTipMenuRef.current;
    if (!anchor || !menu) return;

    let frame = 0;
    const updatePosition = () => {
      const rect = anchor.getBoundingClientRect();
      const viewport = window.visualViewport;
      const margin = 8;
      const leftEdge = (viewport?.offsetLeft ?? 0) + margin;
      const rightEdge = (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth) - margin;
      const topEdge = (viewport?.offsetTop ?? 0) + margin;
      const bottomEdge = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) - margin;
      const width = Math.min(Math.max(rect.width, 112), Math.max(72, rightEdge - leftEdge));
      menu.style.width = `${width}px`;
      const height = menu.offsetHeight;
      const below = rect.bottom + 7;
      const above = rect.top - 7 - height;
      const fitsBelow = below + height <= bottomEdge;
      const preferredTop = !fitsBelow && above >= topEdge ? above : below;
      const top = Math.max(topEdge, Math.min(preferredTop, bottomEdge - height));
      const left = Math.max(leftEdge, Math.min(rect.right - width, rightEdge - width));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      menu.style.visibility = "visible";
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        updatePosition();
      });
    };

    updatePosition();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(anchor);
    observer?.observe(menu);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    return () => {
      observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [isOpen, airdropTipMenuOpen, navigationBottom]);

  useEffect(() => {
    if (!airdropTipMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !airdropControlsRef.current?.contains(target) &&
        !airdropTipMenuRef.current?.contains(target)
      ) {
        setAirdropTipMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAirdropTipMenuOpen(false);
        airdropChevronRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [airdropTipMenuOpen]);


  const airdropDisplayLamports = useMemo(
    () => getAirdropDisplayLamports(airdropConfig, airdropRound, airdropPhase),
    [airdropConfig, airdropRound, airdropPhase]
  );
  // Display exactly two decimal places; retain full lamport precision for transactions.
  const airdropAmountSol = airdropDisplayLamports === null
    ? "—"
    : formatAirdropSol(airdropDisplayLamports);
  const airdropAmountLabel = airdropPhase === "TIP" || airdropPhase === "JOIN"
    ? "Current airdrop pot (including tips)"
    : "Estimated next airdrop from the available treasury";

  const airdropStale = airdropViewScope.current!==actionScopeRef.current || !!airdropError || !airdropVerifiedAt || airdropTickMs-airdropVerifiedAt>20_000;
  const airdropActionDisabled =
    airdropStale ||
    !walletAddress || airdropViewScope.current!==actionScopeRef.current ||
    (airdropPhase==="JOIN" && !!sharedPending) || walletTxActive ||
    !REWARDS_PROGRAM_ID ||
    !!airdropConfig?.paused ||
    airdropRefreshBusy ||
    airdropActionBusy ||
    airdropFetchedPhase !== airdropPhase ||
    (airdropPhase === "TIP" ? !airdropCanTip : airdropPhase === "JOIN" ? !airdropCanJoin : true);

  // Opening the tip dialog does not submit a transaction. When chat reopens
  // let an already-known, active TIP round open immediately while the fresh
  // RPC read is running. The existing transaction guard above still blocks send.
  const airdropTipOpenDisabled =
    !walletAddress || airdropViewScope.current!==actionScopeRef.current ||
    !REWARDS_PROGRAM_ID ||
    !airdropConfig ||
    !!airdropConfig.paused ||
    !airdropRound ||
    airdropActionBusy ||
    airdropPhase !== "TIP" ||
    airdropFetchedPhase !== "TIP" ||
    !airdropCanTip;



  function refreshAirdropPanel(showBusy=false):Promise<void>{
    const scope=actionScopeRef.current;
    if(airdropReadRef.current?.scope===scope)return airdropReadRef.current.promise;
    const task=(async()=>{
      if(!REWARDS_PROGRAM_ID)return;
      if(showBusy)setAirdropRefreshBusy(true);
      const started=Date.now();
      try{
        const panel=await readAirdropPanelDirect(scope.connection,scope.wallet?new PublicKey(scope.wallet):null,false);
        if(!actionCurrent(scope))return;
        airdropViewScope.current=scope;
        setAirdropVerifiedAt(started);setAirdropTickMs(Date.now());
        setAirdropConfig(panel.config);setAirdropRound(panel.round);setAirdropPhase(panel.phase);
        setAirdropCanTip(panel.canTip);setAirdropCanJoin(panel.canJoin);setAirdropError("");
      }catch(e:any){
        if(!actionCurrent(scope))return;
        // Preserve the last verified display state during
        // temporary RPC failures. airdropStale blocks submission.
        setAirdropError(e?.message||"Airdrop state unavailable.");
      }finally{if(actionCurrent(scope))setAirdropRefreshBusy(false);}
    })();
    airdropReadRef.current={scope,promise:task};
    void task.finally(()=>{if(airdropReadRef.current?.promise===task)airdropReadRef.current=null;});
    return task;
  }
  useEffect(()=>{
    if(!isOpen)return;
    let stopped=false,running=false,dirty=false;
    let timer:ReturnType<typeof setTimeout>|undefined;
    let lastStart=0;
    const run=async()=>{
      if(stopped||document.hidden)return;
      if(running){dirty=true;return;}
      clearTimeout(timer);
      const wait=1000-(Date.now()-lastStart);
      if(wait>0){timer=setTimeout(()=>void run(),wait);return;}
      running=true;dirty=false;lastStart=Date.now();
      setAirdropTickMs(Date.now());
      try{await refreshAirdropPanel(false);}finally{
        running=false;
        if(!stopped)timer=setTimeout(()=>void run(),dirty?300:8000);
      }
    };
    const refresh=()=>{void run();};
    airdropEventRefresh.current=refresh;
    refresh();
    const tick=window.setInterval(()=>{if(!document.hidden)setAirdropTickMs(Date.now());},1000);
    document.addEventListener("visibilitychange",refresh);
    window.addEventListener("online",refresh);
    return()=>{stopped=true;clearTimeout(timer);window.clearInterval(tick);airdropEventRefresh.current=()=>{};document.removeEventListener("visibilitychange",refresh);window.removeEventListener("online",refresh);};
  },[isOpen,walletAddress,connection]);
  useEffect(()=>{
    if(!isOpen)return;
    const keys=[pda(CORE,'config'),pda(CORE,'airdrop-bank')];
    if(airdropRound?.round_id && /^\d+$/.test(airdropRound.round_id))keys.push(pda(CORE,'airdrop',le64(airdropRound.round_id)));
    return watchDisplayAccounts(connection,keys,()=>airdropEventRefresh.current());
  },[isOpen,connection,airdropRound?.round_id]);
  // The local countdown crosses phase boundaries without a page reload.
  useEffect(()=>{if(isOpen&&airdropFetchedPhase!==airdropPhase)airdropEventRefresh.current();},[isOpen,airdropPhase,airdropFetchedPhase]);

  async function submitAirdropTip(){
    if(airdropTipPendingRef.current||airdropJoinPendingRef.current||airdropTipSuccess||airdropTipRetryBlocked)return;
    const context=airdropTipContextRef.current,scope=actionScopeRef.current;
    if(!publicKey||!scope.wallet||!context||context.wallet!==scope.wallet||airdropPhase!=="TIP"||airdropActionDisabled||!actionCurrent(scope))return;
    const sender=publicKey,owner=scope.wallet;
    if(pendingSubmission(owner)||submissionInFlight(owner)){chatActionError("Review the previous wallet transaction before tipping.",owner);return;}
    airdropTipPendingRef.current=true;setAirdropTipModalBusy(true);setAirdropActionBusy(true);setAirdropTipModalError("");
    let walletInvoked=false;
    try{
      const lamports=rawAmount(airdropTipAmount,9);
      // Re-read the active on-chain round, pause flag and chain-clock phase.
      const panel=await readAirdropPanelDirect(scope.connection,sender);
      if(!actionCurrent(scope)||airdropTipContextRef.current!==context)return;
      if(!panel.canTip||panel.round?.round_id!==context.round)throw Error("The airdrop tipping window changed. Reopen the popup.");
      const tx=await buildAirdrop(scope.connection,sender,context.round,"tip",lamports);
      if(!actionCurrent(scope))return;
      const signature=await sendChecked(scope.connection,sender,tx,async(transaction,rpc,options)=>{
        if(!actionCurrent(scope)||airdropTipContextRef.current!==context||rpc!==scope.connection)throw new WalletContextChangedError("Wallet or RPC changed before approval.");
        walletInvoked=true;
        const sig=await sendTransaction(transaction,rpc,options);
        // Persist a returned signature before confirmation. The retry worker
        // checks its chain status; it never resubmits the payment.
        queueChatEvent(owner,{signature:sig,kind:"airdrop_tip",roundId:context.round},true);
        return sig;
      });
      queueChatEvent(owner,{signature,kind:"airdrop_tip",roundId:context.round});
      if(!actionCurrent(scope))return;
      const fraction=(lamports%LAMPORTS).toString().padStart(9,"0").replace(/0+$/,"");
      const amountText=`${lamports/LAMPORTS}${fraction?"."+fraction:""}`;
      chatFeedback("uiSuccess",owner);setAirdropTipSuccess(`Added ${amountText} SOL to the airdrop.`);
      chatNotice("success",`Added ${amountText} SOL to the airdrop.`,owner);
      void flushChatEvents(owner,scope.connection,()=>actionCurrent(scope)&&verifiedRef.current);
      await refreshAirdropPanel(false);
    }catch(error:unknown){
      if(!actionCurrent(scope))return;
      const uncertain=walletInvoked&&(error instanceof SubmissionUncertainError||!!pendingSubmission(owner));
      if(uncertain)setAirdropTipRetryBlocked(true);
      const message=uncertain?"Tip submission or confirmation is unknown. Review transaction status before sending again.":error instanceof Error?error.message:"Tip failed.";
      chatActionError(message,owner);setAirdropTipModalError(message);
    }finally{airdropTipPendingRef.current=false;if(mountedRef.current){setAirdropTipModalBusy(false);setAirdropActionBusy(false);}}
  }
  async function joinAirdropNow(){
    const scope=actionScopeRef.current,owner=scope.wallet,round=airdropRound?.round_id;
    if(!publicKey||!owner||!round||airdropActionDisabled||airdropPhase!=="JOIN"||airdropJoinPendingRef.current||airdropTipPendingRef.current)return;
    if(pendingSubmission(owner)||submissionInFlight(owner)){chatActionError("Review the previous wallet transaction before joining.",owner);return;}
    const sender=publicKey;
    airdropJoinPendingRef.current=true;setAirdropActionBusy(true);setAirdropError("");
    try{
      const panel=await readAirdropPanelDirect(scope.connection,sender);
      if(!actionCurrent(scope))return;
      if(!panel.canJoin||panel.round?.round_id!==round)throw Error("Airdrop entry is no longer available or you have already joined.");
      const tx=await buildAirdrop(scope.connection,sender,round,"join");
      if(!actionCurrent(scope))return;
      await sendChecked(scope.connection,sender,tx,(transaction,rpc,options)=>{
        if(!actionCurrent(scope)||rpc!==scope.connection)throw new WalletContextChangedError("Wallet or RPC changed before approval.");
        return sendTransaction(transaction,rpc,options);
      });
      if(actionCurrent(scope)){chatFeedback("uiSuccess",owner);chatNotice("success","Airdrop entry confirmed.",owner);await refreshAirdropPanel(false);}
    }catch(e:unknown){if(actionCurrent(scope))chatActionError(e instanceof SubmissionUncertainError||pendingSubmission(owner)?"Airdrop entry status is unknown. Check wallet history before retrying.":e instanceof Error?e.message:"Airdrop entry failed.",owner);}
    finally{airdropJoinPendingRef.current=false;if(mountedRef.current)setAirdropActionBusy(false);}
  }

  function onAirdropActionClick() {
    if (airdropPhase === "TIP") {
      if (airdropTipOpenDisabled || !walletAddress || !airdropRound ||
        Date.now() >= msValueSafe(airdropRound.tip_ends_at_ms) || airdropTipPendingRef.current) return;
      chatClick();
      airdropTipContextRef.current = { wallet: walletAddress, round: airdropRound.round_id };
      setAirdropTipAmount("");
      setAirdropTipSuccess("");
      setAirdropTipRetryBlocked(false);
      setAirdropTipModalError("");
      setAirdropTipModalOpen(true);
      return;
    }
    if (airdropPhase === "JOIN" && !airdropActionDisabled) {
      chatClick();
      void joinAirdropNow();
    }
  }

  // tick cooldown so UI updates smoothly
  useEffect(() => {
    if (!isOpen) return;
    if (cooldownLeft <= 0) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 200);
    return () => window.clearInterval(t);
  }, [cooldownLeft, isOpen]);

  // Open at the actual latest message before paint, never scroll the page.
  // Keep following while near the bottom, but let users read older history.
  useLayoutEffect(() => {
    if (!isOpen) return;
    followLatestRef.current = true;
    scrollToLatest();
    const box = messageScrollRef.current;
    const content = messageContentRef.current;
    if (!box || !content) return;
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scrollToLatest) : null;
    observer?.observe(box);
    observer?.observe(content);
    const frame = window.requestAnimationFrame(scrollToLatest);
    window.addEventListener("resize", scrollToLatest);
    return () => {
      observer?.disconnect();
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", scrollToLatest);
    };
  }, [isOpen]);
  useLayoutEffect(() => {
    if (isOpen) scrollToLatest();
  }, [isOpen, messages, awaitingMutePreferences, moderation.state]);

  // Close name menu on outside click / escape
  useEffect(() => {
    if (!nameMenu.open) return;

    function onDown(e: MouseEvent) {
      const el = menuRef.current;
      if (!el) return;
      if (el.contains(e.target as Node)) return;
      setNameMenu((s) => ({ ...s, open: false }));
    }

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setNameMenu((s) => ({ ...s, open: false }));
      }
    }

    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [nameMenu.open]);

  // Close tip modals on escape (shared profile handles its own Escape key)
  useEffect(() => {
    if (!tipModalOpen && !airdropTipModalOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (tipModalOpen && !tipPendingRef.current) { chatClick(); setTipModalOpen(false); }
        if (airdropTipModalOpen && !airdropTipPendingRef.current) { chatClick(); setAirdropTipModalOpen(false); }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tipModalOpen, airdropTipModalOpen]);

  // Close emoji picker on outside click / escape
  useEffect(() => {
    if (!emojiOpen) return;

    function onDown(e: PointerEvent) {
      const pop = emojiPopRef.current;
      const btn = emojiBtnRef.current;
      const t = e.target as Node;
      if (pop && pop.contains(t)) return;
      if (btn && btn.contains(t)) return;
      setEmojiOpen(false);
    }

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setEmojiOpen(false);
    }

    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [emojiOpen]);

  // Load my profile username + xp level (best-effort)
  useEffect(() => {
    if (!walletAddress) return;
    let cancelled = false;

    (async () => {
      try {
        const [prof, xp] = await Promise.all([
          getProfileDirect(connection, walletAddress),
          solanaView<PlayerXPView>(connection, XP_PROGRAM_ID, "get_player_xp", {
            player: walletAddress,
          }),
        ]);

        if (cancelled) return;

        const uname = prof?.username ?? "";
        setMyName(uname);
        setMyLevel(xp?.level ? parseLevel(xp.level, 1) : 1);

        setCachedProfileForAccount(
          walletAddress,
          {
            username: (prof as any)?.username,
            pfp_url: (prof as any)?.pfp_url,
            updated_at_ms: (prof as any)?.updated_at_ms,
          },
          "solana"
        );

        const myPfp = normalizePfpUrl((prof as any)?.pfp_url);
        if (myPfp) {
          setPfpByAccount((prev) => ({ ...prev, [walletAddress]: myPfp }));
          resetPfpRetry(walletAddress);
        }
      } catch (e) {
        if (cancelled) return;
        setMyName("");
        setMyLevel(1);
        console.warn("Chat: failed to load profile/xp:", e);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletAddress]);

  function pushMessage(m: Message) {
    if (!TIP_NOTIFICATIONS_ENABLED && isTipEventText(m.text)) return;

    setMessages((prev) => {
      const merged = dedupeMessagesByStableKey([...prev, m]);
      const system = merged.filter((x) => x.role === "system");
      const others = merged.filter((x) => x.role !== "system");
      const cap = Math.max(1, MAX_MESSAGES - system.length);
      const trimmedOthers = others.length > cap ? others.slice(-cap) : others;
      return sortMessagesByCreatedAt([...system, ...trimmedOthers]);
    });
  }

  function replaceMessageById(localId: string, next: Partial<Message>) {
    setMessages((prev) =>
      prev.map((m) => (m.id === localId ? { ...m, ...next } : m))
    );
  }

  function rowToMessage(row: ChatRow): Message {
    const isSystemRow =
      String(row.account_id || "").trim() === "__system__" || isTipEventText(row.text);

    return {
      id: `db-${row.id}`,
      serverId: row.id,
      createdAt: row.created_at,
      role: isSystemRow ? "system" : "user",
      text: row.text,
      displayName: isSystemRow ? "Dripz" : visiblePlayerName(row.display_name),
      level: isSystemRow ? 0 : parseLevel(row.level, 1),
      accountId: isSystemRow ? undefined : row.account_id,
    };
  }

  function upsertIncomingRow(row: ChatRow) {
    if (!TIP_NOTIFICATIONS_ENABLED && isTipEventText(row?.text || "")) return;

    const dbId = `db-${row.id}`;
    const mapped = rowToMessage(row);

    setMessages((prev) => {
      let next = prev.slice();

      const exactIdx = next.findIndex((m) => m.serverId === row.id || m.id === dbId);
      if (exactIdx !== -1) {
        next[exactIdx] = { ...next[exactIdx], ...mapped, pending: false, failed: false };
      } else {
        const localIdx = next.findIndex((m) => {
          if (mapped.role === "system" && isTipEventText(mapped.text)) {
            const localTipKey = !m.serverId ? tipEventDedupeKey(m.text) : null;
            const incomingTipKey = tipEventDedupeKey(mapped.text);
            return !!localTipKey && !!incomingTipKey && localTipKey === incomingTipKey;
          }
          return (
            m.role === "user" &&
            m.pending &&
            !m.serverId &&
            m.accountId === row.account_id &&
            m.text === row.text
          );
        });

        if (localIdx !== -1) {
          next[localIdx] = { ...next[localIdx], ...mapped, pending: false, failed: false };
        } else {
          next.push(mapped);
        }
      }

      const deduped = dedupeMessagesByStableKey(next);
      const system = deduped.filter((x) => x.role === "system");
      const others = deduped.filter((x) => x.role !== "system");
      const cap = Math.max(1, MAX_MESSAGES - system.length);
      const trimmedOthers = others.length > cap ? others.slice(-cap) : others;
      return sortMessagesByCreatedAt([...system, ...trimmedOthers]);
    });

    if (row?.account_id && String(row.account_id) !== "__system__") {
      void ensurePfpForAccount(String(row.account_id));
      void ensureProfileForAccount(String(row.account_id));
    }
  }

  function confirmLocalWithRow(localId: string, row: ChatRow) {
    if (!TIP_NOTIFICATIONS_ENABLED && isTipEventText(row?.text || "")) {
      setMessages((prev) => prev.filter((m) => m.id !== localId));
      return;
    }

    const mapped = rowToMessage(row);

    setMessages((prev) => {
      let next = prev.slice();
      const localIdx = next.findIndex((m) => m.id === localId);

      if (localIdx !== -1) {
        next[localIdx] = { ...next[localIdx], ...mapped, pending: false, failed: false };
      } else {
        next.push(mapped);
      }

      const deduped = dedupeMessagesByStableKey(next);
      const system = deduped.filter((x) => x.role === "system");
      const others = deduped.filter((x) => x.role !== "system");
      const cap = Math.max(1, MAX_MESSAGES - system.length);
      const trimmedOthers = others.length > cap ? others.slice(-cap) : others;
      return sortMessagesByCreatedAt([...system, ...trimmedOthers]);
    });
  }

  function isAnimatedEmojiUrl(url: string) {
    const u = String(url || "").split("?")[0].split("#")[0].toLowerCase();
    return u.endsWith(".gif") || u.endsWith(".webp");
  }

  function withGifTick(url: string) {
    const raw = String(url || "");
    if (!raw) return raw;
    if (!isAnimatedEmojiUrl(raw)) return raw;
    const sep = raw.includes("?") ? "&" : "?";
    return `${raw}${sep}v=${gifTick}`;
  }

  function renderVerifiedTip(event: ChatEventRow) {
    const party = (wallet: string): TipParty => ({ name: visiblePlayerName(nameByAccount[wallet]), avatar: pfpByAccount[wallet], level: levelByAccount[wallet] });
    const airdrop = event.event_type === "airdrop_tip";
    const sender = party(event.sender_wallet);
    const recipient: TipParty = airdrop ? { name: "Airdrop", isAirdrop: true } : party(event.recipient_wallet || "");
    const openParty = (wallet: string, info: TipParty) => {
      try { if (new PublicKey(wallet).toBase58() !== wallet) return; } catch { return; }
      chatClick();
      setNameMenu((old) => ({ ...old, open: false }));
      setSelectedProfile({ accountId: wallet, name: info.name, avatar: info.avatar, level: info.level });
    };
    const n = BigInt(event.amount_lamports);
    const fraction = (n % LAMPORTS).toString().padStart(9, "0").replace(/0+$/, "");
    const amount = `${n / LAMPORTS}${fraction ? "." + fraction : ""}`;
    if (event.event_type === "jackpot_win" || event.event_type === "coinflip_win") {
      if (n < 10_000_000_000n) return null;
      const reaction = bigWinGif(String(event.id));
      const hundredth = LAMPORTS / 100n;
      const rounded = (n + hundredth / 2n) / hundredth;
      const winAmount = `${rounded / 100n}.${(rounded % 100n).toString().padStart(2, "0")}`;
      const game = event.event_type === "jackpot_win" ? "Jackpot" : "Coinflip";
      const artKind: ChatEventArtKind = event.event_type === "jackpot_win" ? "jackpot" : "coinflip";
      return (
        <div className="dripz-chat-event-card dripz-chat-event-win" data-event-kind={artKind}
          style={{ padding: "10px 10px 12px" }}>
          <ChatEventArtwork kind={artKind} />
          <div className="dripz-chat-event-heading">
            <span className="dripz-chat-event-win-title">BIG WIN</span>
            <span className="dripz-chat-event-game">{game}</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: reaction ? "minmax(0,1fr) minmax(0,1.35fr) minmax(0,64px)" : "minmax(0,1fr) minmax(0,1.35fr)", alignItems: "center", gap: 8, paddingTop: 14 }}>
            <TipPartyCard party={sender} onProfile={() => openParty(event.sender_wallet, sender)} />
            <div style={{ minWidth: 0, textAlign: "center" }}>
              <img src={SOLANA_SRC} alt="" draggable={false} style={{ width: 22, height: 22, objectFit: "contain", display: "block", margin: "0 auto 5px" }} />
              <div style={{ color: "#69e6b2", fontSize: 17, fontWeight: 900, lineHeight: 1.2, fontVariantNumeric: "tabular-nums", overflowWrap: "anywhere" }}>{winAmount}</div>
            </div>
            {reaction && <img key={reaction} src={reaction} alt="" draggable={false} decoding="async" loading="lazy"
              style={{ display: "block", width: "100%", height: 64, objectFit: "contain", borderRadius: 8 }}
              onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />}
          </div>
        </div>
      );
    }
    return <div className="dripz-chat-event-card dripz-chat-event-tip" data-event-kind="tip"
      style={{ padding: "10px 8px" }}>
      <ChatEventArtwork kind="tip" />
      <div style={{ textAlign: "center", paddingTop: 1, paddingBottom: 3, lineHeight: 1.15 }}>
        <span style={{
          display: "inline-block",
          color: "var(--event-accent)",
          fontSize: 17,
          fontWeight: 900,
          letterSpacing: "0.055em",
          backgroundImage: "linear-gradient(180deg, #f4fff9 0%, #caefdc 42%, #78d9ae 100%)",
          backgroundClip: "text",
          WebkitBackgroundClip: "text",
          WebkitTextFillColor: "transparent",
          textShadow: "none",
          filter: "drop-shadow(0 1px 2px rgba(0,0,0,.6)) drop-shadow(0 0 7px rgba(var(--event-accent-rgb),.22))",
        }}>Tipped</span>
      </div>

      <div style={{ ...tipDialogStyles.route, gridTemplateColumns: "minmax(0,1fr) minmax(64px,82px) minmax(0,1fr)" }}>
        <TipPartyCard party={sender} onProfile={() => openParty(event.sender_wallet, sender)} />
        <div style={{ minWidth: 0, textAlign: "center" }}>
          <TipSolMotion sent={false} />
          <div style={{ color: "#69e6b2", fontWeight: 800, fontSize: 12, overflowWrap: "anywhere" }}>{amount}</div>
        </div>
        <TipPartyCard party={recipient} recipient onProfile={!airdrop && event.recipient_wallet ? () => openParty(event.recipient_wallet || "", recipient) : undefined} />
      </div>
    </div>;
  }

  function renderTipSystemMessage(text: string) {
    const tip = parseTipEventText(text);
    if (!tip) return null;

    return (
      <div className="dripz-chat-event-card dripz-chat-event-tip" data-event-kind="tip" style={styles.tipEventCard}>
        <ChatEventArtwork kind="tip" />
        <div style={styles.tipEventTextWrap}>
          <div style={styles.tipEventTitle}>Tip Sent</div>
          <div style={styles.tipEventBody}>
            <span style={styles.tipEventName}>{visiblePlayerName(nameByAccount[tip.fromAccountId], tip.fromDisplayName)}</span>
            <span style={styles.tipEventBodyMuted}> tipped </span>
            <span style={styles.tipEventName}>{visiblePlayerName(nameByAccount[tip.toAccountId], tip.toDisplayName)}</span>
            <span style={styles.tipEventBodyMuted}> </span>
            <span style={styles.tipEventAmountWrap}>
              <img
                src={SOLANA_SRC}
                alt="SOL"
                style={styles.tipEventSolIcon}
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
              />
              <span style={styles.tipEventAmount}>{tip.amountSol}</span>
            </span>
          </div>
        </div>
      </div>
    );
  }

  function renderMessageText(text: string) {
    if (!text) return null;

    const nodes: Array<{ key: string; node: React.ReactNode }> = [];
    let i = 0;

    while (i < text.length) {
      const idx = text.indexOf(EMOJI_TOKEN_PREFIX, i);
      if (idx === -1) {
        const tail = text.slice(i);
        if (tail) nodes.push({ key: `t_${i}`, node: <span>{tail}</span> });
        break;
      }

      if (idx > i) {
        const chunk = text.slice(i, idx);
        if (chunk) nodes.push({ key: `t_${i}`, node: <span>{chunk}</span> });
      }

      const parsed = parseEmojiTokenAt(text, idx);
      if (!parsed) {
        nodes.push({ key: `c_${idx}`, node: <span>{text[idx]}</span> });
        i = idx + 1;
        continue;
      }

      const found = findEmojiByToken(parsed.name);
      if (found) {
        nodes.push({
          key: `e_${idx}_${parsed.name}`,
          node: (
            <img
              src={withGifTick(found.url)}
              alt={found.label || parsed.name}
              style={styles.inlineEmoji}
              draggable={false}
              onDragStart={(e) => e.preventDefault()}
            />
          ),
        });
      } else {
        nodes.push({ key: `tok_${idx}`, node: <span>{parsed.token}</span> });
      }

      i = parsed.end;
    }

    return (
      <>
        {nodes.map((x) => (
          <span key={x.key}>{x.node}</span>
        ))}
      </>
    );
  }

  // ✅ iOS/mobile Safari sometimes pauses GIF/WebP animations when the keyboard opens.
  // Bump gifTick on focus + visualViewport changes to force animated emoji <img> sources to re-evaluate.
  useEffect(() => {
    if (!composerFocused) return;

    const vv = (window as any)?.visualViewport as VisualViewport | undefined;
    if (!vv) return;

    let raf = 0;
    const bump = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setGifTick((t) => t + 1));
    };

    vv.addEventListener("resize", bump);
    vv.addEventListener("scroll", bump);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      vv.removeEventListener("resize", bump);
      vv.removeEventListener("scroll", bump);
    };
  }, [composerFocused]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;

    // Refresh any already-inserted emoji <img> nodes inside the composer.
    const imgs = el.querySelectorAll<HTMLImageElement>("img.dripz-emoji-inline[data-emoji-token]");
    imgs.forEach((img) => {
      const token = img.getAttribute("data-emoji-token") || "";
      const nameAttr = img.getAttribute("data-emoji-name") || "";
      const name =
        nameAttr ||
        (token.startsWith(EMOJI_TOKEN_PREFIX) && token.endsWith(EMOJI_TOKEN_SUFFIX)
          ? token.slice(EMOJI_TOKEN_PREFIX.length, token.length - EMOJI_TOKEN_SUFFIX.length)
          : token);

      const emoji = findEmojiByToken(name);
      if (!emoji) return;
      if (!isAnimatedEmojiUrl(emoji.url)) return;

      // Assigning the same URL with a bumped query param forces iOS to resume animation.
      img.src = withGifTick(emoji.url);
    });
  }, [gifTick]);
function renderInputOverlayText(text: string, placeholder: string) {
    if (!text) {
      return <span style={styles.inputPlaceholder}>{placeholder}</span>;
    }
    return renderMessageText(text);
  }


  // Shared history, realtime updates and a polling fallback. Only while chat is open.
  useEffect(() => {
    const db = supabase;
    const network = CHAT_NETWORK;
    if (!db || !network) { setChatStatus("Chat not configured"); setNetworkReady(false); return; }
    if (!isOpen) return;
    let disposed = false;
    let busy = false;
    let refreshAgain = false;
    let timer: number | undefined;
    let live = false;
    let networkChecked = false;
    // Baseline each open/reconnect; only sound for new confirmed rows, never history.
    let audioBaseline = false;
    let audioEpoch = 0;
    let newestAudioTime = -Infinity;
    let seenAudioIds = new Set<string>();
    setNetworkReady(false);
    setChatStatus("Connecting…");
    setChatError("");
    const load = async () => {
      if (disposed || document.hidden) return;
      if (busy) { refreshAgain = true; return; }
      busy = true;
      const loadAudioEpoch = audioEpoch;
      try {
        if (!networkChecked) {
          const [result, genesis] = await Promise.all([db.rpc("dripz_chat_network_v2", {p_network: network}), connection.getGenesisHash()]);
          if (genesis !== CHAT_GENESIS[network]) throw new Error("Connected Solana RPC does not match the chat network.");
          if (result.error) throw result.error;
          if (result.data !== network) throw new Error("Chat database network does not match frontend configuration.");
          if (disposed) return;
          networkChecked = true;
          setNetworkReady(true);
        }
        const { data, error } = await db.from(CHAT_TABLE)
          .select("id, created_at, account_id, display_name, level, text").eq("network", network)
          .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(MAX_MESSAGES);
        if (error) throw error;
        if (disposed) return;
        const rows = ((data ?? []) as ChatRow[]).reverse().filter(isSafeChatRow);
        if (loadAudioEpoch === audioEpoch) {
          const fresh = audioBaseline && !document.hidden && !awaitingMutePrefsRef.current && rows.some(row =>
            !seenAudioIds.has(row.id) && row.account_id !== walletRef.current && !mutedRef.current.has(row.account_id) &&
            Number.isFinite(Date.parse(row.created_at)) && Date.parse(row.created_at) >= newestAudioTime);
          for (const row of rows) {
            seenAudioIds.add(row.id);
            const stamp = Date.parse(row.created_at);
            if (Number.isFinite(stamp)) newestAudioTime = Math.max(newestAudioTime, stamp);
          }
          // Bound memory while retaining all current history IDs.
          if (seenAudioIds.size > 2048) seenAudioIds = new Set([...seenAudioIds].slice(-1024));
          audioBaseline = !document.hidden;
          if (fresh && performance.now() - lastReceiveSound.current >= 700) {
            lastReceiveSound.current = performance.now();
            playEffect(chatReceive);
          }
        }
        // Event-table outages must not disable ordinary chat.
        let events: Message[] | null = [];
        if (network === "mainnet-beta") {
          try {
            const result = await db.from(CHAT_EVENTS_TABLE).select("*").eq("network", network)
              .in("event_type", TIP_NOTIFICATIONS_ENABLED ? ["player_tip", "airdrop_tip", "jackpot_win", "coinflip_win"] : ["jackpot_win", "coinflip_win"])
              .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(MAX_MESSAGES);
            if (result.error) throw result.error;
            events = (result.data ?? []).map((event): Message => ({ id: `event-${event.id}`, serverId: `event-${event.id}`, role: "system", text: "", displayName: "DRIPZ", level: 0, createdAt: event.created_at, event }));
          } catch { events = null; }
        }
        if (disposed) return;
        setMessages(prev => {
          const local = prev.filter(m => !m.serverId && (m.role === "system" || m.pending || m.failed));
          const merged = dedupeMessagesByStableKey([...local, ...rows.map(rowToMessage), ...(events ?? prev.filter(m => m.event))]);
          const welcome = merged.filter(m => !m.serverId && m.role === "system");
          const next = [...welcome, ...sortMessagesByCreatedAt(merged.filter(m => !welcome.includes(m))).slice(-Math.max(1, MAX_MESSAGES-welcome.length))];
          return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
        });
        setChatError("");
        setChatStatus(live ? "Live" : "Polling");
      } catch (e: any) {
        if (!disposed) { audioBaseline = false; if (!networkChecked) setNetworkReady(false); setChatStatus("Unavailable"); setChatError(e?.message || "Chat history unavailable"); }
      } finally {
        busy = false;
        if (refreshAgain && !disposed) { refreshAgain = false; void load(); }
      }
    };
    const schedule = () => {
      if (disposed || document.hidden || timer!==undefined) return;
      timer = window.setTimeout(() => { timer = undefined; void load(); }, 250);
    };
    const channel = db.channel(`dripz-chat-${network}-v1`);
    channel.on("postgres_changes", {event: "INSERT", schema: "public", table: CHAT_TABLE, filter: `network=eq.${network}`}, schedule)
      .on("postgres_changes", {event: "UPDATE", schema: "public", table: CHAT_TABLE, filter: `network=eq.${network}`}, schedule)
      .on("postgres_changes", {event: "DELETE", schema: "public", table: CHAT_TABLE}, schedule)
      .on("postgres_changes", {event: "INSERT", schema: "public", table: CHAT_EVENTS_TABLE, filter: `network=eq.${network}`}, schedule)
      .subscribe((status) => {
        if (disposed) return;
        live = status === "SUBSCRIBED";
        schedule();
      });
    void load();
    let lastReconcile=Date.now();
    const interval = window.setInterval(() => {
      if(document.visibilityState==="visible"&&(!live||Date.now()-lastReconcile>=60_000)){lastReconcile=Date.now();void load();}
    },20_000);
    const resume = () => {
      audioBaseline = false; audioEpoch++;
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("dripz-chat-moderation-changed-v1", schedule);
    return () => {
      window.removeEventListener("dripz-chat-moderation-changed-v1", schedule);
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      void db.removeChannel(channel).catch(console.warn);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, connection]);

  // Server counts authenticated wallet heartbeats (not client-claimed presence).
  useEffect(() => {
    const db = supabase;
    const network = CHAT_NETWORK;
    if (!db || !network || !networkReady || !isOpen) { setOnlineAvailable(false); return; }
    let disposed = false;
    let busy = false;
    const tick = async () => {
      if (disposed || busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        if (verified && walletAddress) {
          const heartbeat = await db.rpc("dripz_chat_heartbeat", {p_network: network,p_wallet: walletAddress});
          if (!disposed) setChatAuthError(heartbeat.error?.message ?? "");
        }
        const {data,error} = await db.rpc("dripz_chat_online", {p_network:network});
        if (error) throw error;
        if (!disposed) {setOnlineCount(data ?? 0);setOnlineAvailable(true);}
      } catch { if (!disposed) setOnlineAvailable(false); }
      finally {busy = false;}
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 30_000);
    const resume = () => void tick();
    document.addEventListener("visibilitychange",resume);
    return () => {disposed=true;window.clearInterval(timer);document.removeEventListener("visibilitychange",resume);};
  }, [networkReady, isOpen, verified, walletAddress]);

  function openNameMenu(e: React.MouseEvent, m: Message) {
    e.preventDefault();
    e.stopPropagation();
    if (m.role !== "user") return;

    const MENU_W = 168;
    const MENU_H = moderation.ready ? 245 : 136;
    const PAD = 8;
    const GAP = 8;

    const target = e.currentTarget as HTMLElement | null;
    const rect = target?.getBoundingClientRect?.();

    const vw = typeof window !== "undefined" ? window.innerWidth || 390 : 390;
    const vh = typeof window !== "undefined" ? window.innerHeight || 700 : 700;

    // Open up and to the right of the clicked PFP.
    // This keeps the menu from dropping over the newest/bottom messages.
    let x = rect ? rect.right + GAP : e.clientX + GAP;
    let y = rect ? rect.top - MENU_H - GAP : e.clientY - MENU_H - GAP;

    // If there is not enough room on the right, keep it inside the screen.
    if (x + MENU_W + PAD > vw) x = vw - MENU_W - PAD;
    if (x < PAD) x = PAD;

    // Prefer upward placement, but never let it leave the screen.
    if (y < PAD) {
      y = rect ? rect.bottom + GAP : e.clientY + GAP;
    }
    if (y + MENU_H + PAD > vh) y = vh - MENU_H - PAD;
    if (y < PAD) y = PAD;

    const resolved = resolvedDisplayNameForMessage(m);
    setNameMenu({
      open: true,
      x,
      y,
      message: { ...m, displayName: resolved },
    });
  }

  function onClickReply() {
    const m = nameMenu.message;
    if (!m?.serverId || (m.accountId && mutedAccounts.has(m.accountId))) return;

    setReplyTo({
      messageId: m.serverId,
      accountId: m.accountId,
      displayName:
        (m.accountId &&
          normalizeUsername(nameByAccountRef.current[String(m.accountId)])) ||
        m.displayName,
      snippet: makeSnippetFromMessageText(m.text),
    });

    setNameMenu((s) => ({ ...s, open: false }));
  }

  function openProfileModalForMessage() {
    const m = nameMenu.message;
    if (!m?.accountId) return;
    const accountId = m.accountId;
    setNameMenu((old) => ({ ...old, open: false }));
    setSelectedProfile({ accountId,
      messageId: isMessageId(m.serverId) ? m.serverId : undefined,
      name: visiblePlayerName(nameByAccount[accountId], m.displayName),
      avatar: pfpByAccount[accountId],
      level: levelByAccount[accountId] ?? m.level,
    });
  }

  // Keep contentEditable DOM in sync when `input` changes from code (send/clear/etc).
  useEffect(() => {
    // If this change originated from DOM typing, don't re-sync.
    if (lastInputFromDomRef.current === input) return;
    syncComposerDomFromState(input);
  }, [input]);


    function insertEmoji(tokenName: string) {
    // ✅ Insert emoji image node at caret inside the composer (correct caret behavior).
    setEmojiOpen(false);
    insertEmojiNodeAtCaret(tokenName);
  }

  function openTipModalForMessage() {
    const m = nameMenu.message;
    if (!m || tipPendingRef.current) return;
    const accountId = String(m.accountId || "").trim();
    setNameMenu((state) => ({ ...state, open: false }));
    if (!accountId || !walletAddress || accountId === walletAddress) return;

    tipSenderRef.current = walletAddress;
    setTipTargetAccountId(accountId);
    setTipTargetName("");
    setTipTargetPfp("");
    setTipProfileLoading(true);
    setTipProfileVerified(false);
    setTipAmount("");
    setTipError("");
    setTipSuccess("");
    setTipRetryBlocked(false);
    setTipModalOpen(true);
  }

  async function sendTip(){
    if(tipPendingRef.current||tipSuccess||tipRetryBlocked||tipProfileLoading||!tipProfileVerified)return;
    const scope=actionScopeRef.current,owner=scope.wallet;
    if(!connected||!publicKey||!owner||!verified||!networkReady||CHAT_NETWORK!=="mainnet-beta"||tipSenderRef.current!==owner)return;
    if(pendingSubmission(owner)||submissionInFlight(owner)){chatActionError("Review the previous wallet transaction before tipping.",owner);return;}
    const sender=publicKey,recipientName=tipTargetName;
    let walletInvoked=false;
    tipPendingRef.current=true;setTipBusy(true);setTipError("");
    try{
      const recipient=new PublicKey(tipTargetAccountId);
      if(recipient.equals(sender))throw Error("You cannot tip yourself.");
      const lamports=rawAmount(tipAmount,9);
      if(lamports>BigInt(Number.MAX_SAFE_INTEGER))throw Error("Tip amount is too large.");
      const tx=new Transaction().add(SystemProgram.transfer({fromPubkey:sender,toPubkey:recipient,lamports:Number(lamports)}));
      const signature=await sendChecked(scope.connection,sender,tx,async(transaction,rpc,options)=>{
        if(!actionCurrent(scope)||!verifiedRef.current||rpc!==scope.connection)throw new WalletContextChangedError("Wallet or RPC changed before approval.");
        walletInvoked=true;
        const sig=await sendTransaction(transaction,rpc,options);
        queueChatEvent(owner,{signature:sig,kind:"player_tip"},true);
        return sig;
      });
      queueChatEvent(owner,{signature,kind:"player_tip"});
      if(!actionCurrent(scope))return;
      const fraction=(lamports%LAMPORTS).toString().padStart(9,"0").replace(/0+$/,"");
      const amountText=`${lamports/LAMPORTS}${fraction?"."+fraction:""}`;
      chatFeedback("uiSuccess",owner);setTipSuccess(`Sent ${amountText} SOL to ${recipientName}.`);
      chatNotice("success",`Sent ${amountText} SOL to ${recipientName}.`,owner);
      void flushChatEvents(owner,scope.connection,()=>actionCurrent(scope)&&verifiedRef.current);
    }catch(error:unknown){
      if(!actionCurrent(scope))return;
      const uncertain=walletInvoked&&(error instanceof SubmissionUncertainError||!!pendingSubmission(owner));
      if(uncertain)setTipRetryBlocked(true);
      const message=uncertain?"Tip submission or confirmation is unknown. Review transaction status before sending again.":error instanceof Error?error.message:"Tip failed.";
      setTipError(message);chatActionError(message,owner);
    }finally{tipPendingRef.current=false;if(mountedRef.current)setTipBusy(false);}
  }

  async function sendMessage() {
    const db = supabase;
    const network = CHAT_NETWORK;
    if (!db || !network || !verified || !walletAddress || walletRef.current !== walletAddress || sendPendingRef.current) return;
    const actor = walletAddress;
    const scope=actionScopeRef.current;
    const cachedRestriction = moderation.state?.restriction ?? null;
    // Handle a confirmed or last-known restriction FIRST, regardless of draft
    // hydration, chat-history readiness, text length or cooldown. Do not
    // submit a message as a side effect of refreshing a restricted attempt.
    if (cachedRestriction) {
      showRestrictionNotice(cachedRestriction, actor, true, !moderation.ready);
      void moderation.refresh();
      return;
    }
    if (loadedDraftKey !== draftKey) return;
    const text = input.trim();
    if (!text && !restrictionSuspected) return;
    if (!moderation.enabled && (!networkReady || Date.now() < cooldownUntilMs)) return;
    const reply = replyTo;
    const sameWallet = () => actionCurrent(scope) && walletRef.current === actor && verifiedRef.current;
    void unlockAudio();
    sendPendingRef.current = true;
    setSending(true);
    try {
      let currentMutes = mutedAccounts;
      if (moderation.enabled && (!moderation.ready || awaitingMutePreferences || restrictionSuspected || !networkReady || Date.now() < cooldownUntilMs)) {
        // Even during reconnect/cooldown, a Send attempt must check restrictions.
        // If the private read fails, keep the draft and fail closed.
        const latest = await moderation.refresh();
        if (!sameWallet()) return;
        if (!latest) {
          chatActionError(restrictionSuspected
            ? "Your chat access is restricted. Restriction details could not be confirmed. Your draft was retained."
            : "Chat preferences could not be confirmed. Your draft was retained.", actor);
          return;
        }
        const current = latest.restriction;
        if (current) { showRestrictionNotice(current, actor, true); return; }
        currentMutes = new Set(latest.personalMutes.map(m=>m.wallet));
        setChatAuthError("");
      }
      if (!sameWallet() || !text) return;
      if (!networkReady) {
        chatActionError("Chat connection is not ready. Your draft was retained.", actor); return;
      }
      if (Date.now() < cooldownUntilMs) {
        chatActionError("Please wait for the chat cooldown to finish. Your draft was retained.", actor); return;
      }
      if (Array.from(text).length > CHAT_MAX_LENGTH || /^\s*\[\[(tip|reply)\|/.test(text)) {
        chatActionError("Message is too long or uses a reserved notification format.", actor); return;
      }
      if (reply?.accountId && currentMutes.has(reply.accountId)) { setReplyTo(null); return; }
      if (reply && !isMessageId(reply.messageId)) {
        chatActionError("Reply target is unavailable.", actor); return;
      }
      // The existing authenticated database RPC remains the final authority.
      const {data,error} = await db.rpc("dripz_chat_send", {p_network:network,p_wallet:actor,p_text:text,p_reply_id:reply?.messageId ?? null});
      if (error) throw error;
      const row = Array.isArray(data) ? (data.length === 1 ? data[0] : null) : data;
      if (!row || !isSafeChatRow(row)) throw new Error("Chat server returned an invalid message.");
      if(!sameWallet())return;
      upsertIncomingRow(row);
      chatFeedback("send", actor);
      if (sameWallet()) {
        setChatAuthError("");
        followLatestRef.current=true;
        setInput(current => current.trim() === text ? "" : current);
        setReplyTo(current => current?.messageId === reply?.messageId ? null : current);
        const now = Date.now(); setCooldownUntilMs(now + COOLDOWN_MS);setNowTick(now);
        scrollToLatest();
      }
    } catch (e: unknown) {
      // Covers a ban issued after the last poll, including while the player
      // was disconnected. Never retry the send automatically.
      const serverRestricted = /Chat access restricted/i.test(String((e as {message?:unknown})?.message ?? e));
      if (!sameWallet()) return;
      const latest = moderation.enabled ? await moderation.refresh() : null;
      if (!sameWallet()) return;
      const current = latest?.restriction ?? null;
      if (serverRestricted && !latest) setChatAuthError("Chat access restricted");
      if (current) showRestrictionNotice(current, actor, true);
      else if (serverRestricted) chatActionError("Your chat access is restricted. Restriction details could not be confirmed. Your draft was retained.", actor);
      else chatActionError("Message could not be confirmed. Your draft was retained.", actor);
    } finally { sendPendingRef.current=false;setSending(false); }
  }

  /* ---------------- COLLAPSED PILL ---------------- */
  if (!isOpen) {
    return (
      <button
        style={styles.chatPill}
        onClick={() => { chatClick(); setIsOpen(true); }}
        aria-label="Open chat"
      >
        <img
          src={CHAT_ICON_SRC}
          alt="Chat"
          style={styles.chatPillIcon}
          draggable={false}
          onDragStart={(e) => e.preventDefault()}
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.display = "none";
          }}
        />
      </button>
    );
  }

  const showOverlay = true;

  return (
    <>
      <style>
        {`
          /* Chat header: refined, compact wordmark and live presence count. */
          .dripz-chat-header-brand {
            display: flex;
            align-items: center;
            min-width: 0;
            gap: 9px;
          }
          .dripz-chat-header-mark {
            display: block;
            width: 32px;
            height: 32px;
            object-fit: contain;
            flex: 0 0 32px;
            margin: 0;
            filter: drop-shadow(0 2px 7px rgba(157,135,255,.20));
            user-select: none;
          }
          .dripz-chat-header-title {
            margin: 0;
            font-size: 21px;
            font-weight: 850;
            letter-spacing: -.65px;
            line-height: 1.18;
            color: #f3f1fa;
            white-space: nowrap;
            filter: drop-shadow(0 2px 5px rgba(171,158,242,.16));
          }
          @supports ((-webkit-background-clip: text) or (background-clip: text)) {
            .dripz-chat-header-title {
              background: linear-gradient(175deg,#ffffff 8%,#f1f0ff 49%,#b7c1f2 100%);
              -webkit-background-clip: text;
              background-clip: text;
              color: transparent;
              -webkit-text-fill-color: transparent;
            }
          }
          .dripz-chat-header-presence {
            box-sizing: border-box;
            display: inline-flex;
            align-items: center;
            gap: 7px;
            min-height: 34px;
            padding: 0 10px;
            min-width: 0;
            max-width: 150px;
            border-radius: 11px;
            border: 1px solid rgba(158,157,192,.19);
            background: linear-gradient(160deg,rgba(255,255,255,.065),rgba(255,255,255,.018));
            box-shadow: inset 0 1px 0 rgba(255,255,255,.045);
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
          }
          .dripz-chat-header-presence-icon {
            display: block;
            flex: 0 0 17px;
            width: 17px;
            height: 17px;
            object-fit: contain;
            opacity: .85;
          }
          .dripz-chat-header-presence-count {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            font-size: 13px;
            letter-spacing: -.2px;
            font-weight: 820;
            color: #f0f4f5;
          }

          /* Premium chat event surfaces. The local art is only decorative.
             Keep badges, avatars, profile controls, amounts and GIFs above it. */
          .dripz-chat-event-card {
            --event-accent: #c9acfa;
            --event-accent-rgb: 169,139,241;
            --event-art-opacity: .68;
            --event-base: #111323;
            position: relative;
            isolation: isolate;
            box-sizing: border-box;
            width: 100%;
            min-width: 0;
            max-width: 100%;
            border-radius: 14px;
            border: 1px solid rgba(var(--event-accent-rgb),.36);
            background:
              radial-gradient(ellipse at 6% 0%,rgba(var(--event-accent-rgb),.17),transparent 65%),
              linear-gradient(155deg,var(--event-base),#0b101b 88%);
            box-shadow: inset 0 1px 0 rgba(255,255,255,.07),
                        0 5px 15px rgba(0,0,0,.22),
                        0 0 13px rgba(var(--event-accent-rgb),.09);
            color: #edf0fa;
            text-shadow: 0 1px 4px rgba(0,0,0,.9);
            overflow: visible;
          }
          .dripz-chat-event-card[data-event-kind="jackpot"],
          .dripz-chat-event-card[data-event-kind="coinflip"] {
            --event-accent: #f2d89c;
            --event-accent-rgb: 225,185,112;
            --event-base: #251f2b;
          }
          .dripz-chat-event-card[data-event-kind="tip"] {
            --event-accent: #9de9c6;
            --event-accent-rgb: 102,203,161;
            --event-base: #192735;
            --event-art-opacity: .66;
            background:
              radial-gradient(ellipse at 3% 0%,rgba(92,208,165,.14),transparent 62%),
              radial-gradient(ellipse at 100% 100%,rgba(132,87,221,.14),transparent 70%),
              linear-gradient(155deg,var(--event-base),#0b101b 88%);
          }
          .dripz-chat-event-art {
            position: absolute;
            display: block;
            inset: 0;
            z-index: -2;
            border-radius: inherit;
            pointer-events: none;
            background-position: right center;
            background-size: cover;
            background-repeat: no-repeat;
            opacity: var(--event-art-opacity);
          }
          .dripz-chat-event-card::before {
            content: "";
            position: absolute;
            inset: 0;
            z-index: -1;
            border-radius: inherit;
            pointer-events: none;
            background:
              linear-gradient(90deg,rgba(6,10,19,.64),rgba(6,10,19,.37) 48%,rgba(6,10,19,.13)),
              linear-gradient(180deg,rgba(6,10,19,.14),transparent 22%,rgba(6,10,19,.35));
          }
          .dripz-chat-event-heading {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            min-width: 0;
            padding-bottom: 9px;
            border-bottom: 1px solid rgba(var(--event-accent-rgb),.20);
          }
          .dripz-chat-event-win-title {
            color: var(--event-accent);
            font-size: 13px;
            font-weight: 900;
            letter-spacing: 1.3px;
            line-height: 1.3;
            text-shadow: 0 0 10px rgba(var(--event-accent-rgb),.26),0 1px 3px #090b15;
          }
          .dripz-chat-event-game {
            color: var(--event-accent);
            font-size: 10px;
            font-weight: 750;
            line-height: 1.35;
            white-space: nowrap;
          }
          @media (prefers-reduced-transparency: reduce) {
            .dripz-chat-event-art { opacity: .22; }
          }

          /* Airdrop is now real content, not a stretched background image. */
          .dripz-airdrop-card {
            position: relative;
            box-sizing: border-box;
            flex: 0 0 auto;
            isolation: isolate;
            margin: 10px 12px 0;
            padding: 13px 13px 11px;
            border: 1px solid rgba(161,149,218,.30);
            border-radius: 15px;
            background:
              radial-gradient(ellipse at 4% 0%,rgba(137,98,244,.20),transparent 64%),
              radial-gradient(ellipse at 103% 115%,rgba(78,113,193,.13),transparent 60%),
              linear-gradient(170deg,#1b1b2e 0%,#121423 48%,#10111c 100%);
            box-shadow: inset 0 1px 0 rgba(238,226,255,.12),
                        inset 0 -1px 0 rgba(2,3,9,.25),
                        0 9px 18px rgba(0,0,0,.17);
            overflow: visible;
          }
          .dripz-airdrop-grid {
            position: absolute;
            inset: 0;
            z-index: -1;
            border-radius: inherit;
            background-size: cover;
            background-position: center;
            background-repeat: no-repeat;
            opacity: .16;
            pointer-events: none;
          }
          .dripz-airdrop-card::before {
            content: "";
            position: absolute;
            z-index: -1;
            inset: 0;
            border-radius: inherit;
            background: linear-gradient(116deg,transparent 15%,rgba(224,210,255,.045) 37%,transparent 66%);
            pointer-events: none;
          }
          .dripz-airdrop-top {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 9px;
            min-width: 0;
          }
          .dripz-airdrop-identity {
            flex: 1 1 auto;
            display: flex;
            align-items: center;
            min-width: 0;
          }
          .dripz-airdrop-title {
            margin: 0;
            padding: 1px 3px 2px 0;
            color: #e3daff;
            font-size: 21px;
            font-weight: 900;
            font-style: italic;
            line-height: 1.2;
            letter-spacing: .35px;
            text-transform: uppercase;
            white-space: nowrap;
            filter: drop-shadow(0 2px 4px rgba(146,100,241,.30));
          }
          @supports ((-webkit-background-clip: text) or (background-clip: text)) {
            .dripz-airdrop-title {
              background: linear-gradient(175deg,#fff 5%,#eae2ff 42%,#c1a8f7 52%,#8e78da 100%);
              -webkit-background-clip: text;
              background-clip: text;
              color: transparent;
              -webkit-text-fill-color: transparent;
            }
          }
          .dripz-airdrop-controls {
            display: flex;
            flex-direction: column;
            align-items: stretch;
            min-width: 0;
            gap: 10px;
          }
          .dripz-airdrop-progress {
            position: relative;
            height: 5px;
            box-sizing: border-box;
            border-radius: 999px;
            overflow: hidden;
            border: 1px solid rgba(165,154,199,.13);
            background: rgba(2,5,12,.58);
            box-shadow: inset 0 1px 2px rgba(0,0,0,.30);
            pointer-events: none;
          }
          .dripz-airdrop-progress-fill {
            position: absolute;
            inset: 0 auto 0 0;
            border-radius: inherit;
            background: linear-gradient(90deg,#7958d4,#b39af6 65%,#94beec);
            box-shadow: 0 0 8px rgba(170,147,251,.35);
            transition: width .3s linear;
          }
          .dripz-airdrop-card[data-phase="JOIN"] .dripz-airdrop-progress-fill {
            background: linear-gradient(90deg,#469a89,#8be3ba);
            box-shadow: 0 0 8px rgba(115,220,175,.28);
          }
          .dripz-airdrop-unavailable {
            margin: 0;
            font-size: 11px;
            line-height: 1.4;
            color: #c4b9d0;
            overflow-wrap: anywhere;
          }
          @media (max-width: 370px) {
            .dripz-chat-header-brand { gap: 6px; }
            .dripz-chat-header-mark { width: 27px; height: 27px; flex-basis: 27px; }
            .dripz-chat-header-title { font-size: 19px; }
            .dripz-chat-header-presence { padding: 0 7px; gap: 5px; max-width: 117px; }
            .dripz-chat-header-presence-icon { width: 14px; height: 14px; flex-basis: 14px; }
            .dripz-airdrop-card { margin-inline: 10px; padding-inline: 10px; }
            .dripz-airdrop-title { font-size: 18px; }
          }

          .dripz-airdrop-amount,
          .dripz-airdrop-action,
          .dripz-airdrop-countdown {
            box-sizing: border-box;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            border-radius: 999px;
            color: #f7f5ff;
            font-family: inherit;
            white-space: nowrap;
            -webkit-backdrop-filter: blur(12px);
            backdrop-filter: blur(12px);
          }
          .dripz-airdrop-disclosure {
            position: relative;
            display: flex;
            flex: 0 1 auto;
            min-width: 0;
            max-width: 66%;
            align-items: center;
          }
          .dripz-airdrop-amount {
            height: 39px;
            flex: 0 1 auto;
            max-width: 100%;
            min-width: 0;
            padding: 0 10px;
            gap: 6px;
            font-size: 14px;
            font-weight: 850;
            font-variant-numeric: tabular-nums;
            border: 1px solid rgba(175,164,215,.30);
            background: linear-gradient(165deg,rgba(67,57,92,.88),rgba(17,18,31,.96) 63%);
            box-shadow: inset 0 1px 0 rgba(255,255,255,.15),
                        inset 0 -1px 0 rgba(0,0,0,.40),
                        0 5px 12px rgba(0,0,0,.24);
            cursor: pointer;
            transition: border-color .2s ease, box-shadow .2s ease;
          }
          .dripz-airdrop-amount:hover,
          .dripz-airdrop-amount[aria-expanded="true"] {
            border-color: rgba(212,206,255,.51);
            box-shadow: inset 0 1px 7px rgba(255,255,255,.09), 0 5px 16px rgba(0,0,0,.35);
          }
          .dripz-airdrop-amount-value {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          /* Just an icon: no separate button, circle or colored background. */
          .dripz-airdrop-chevron {
            width: 15px;
            height: 15px;
            flex: 0 0 auto;
            color: #c9c6d9;
            margin-left: 2px;
            transition: transform 230ms cubic-bezier(.2,.75,.25,1);
          }
          .dripz-airdrop-amount[aria-expanded="true"] .dripz-airdrop-chevron {
            transform: rotate(180deg);
          }
          .dripz-airdrop-amount:focus-visible,
          .dripz-airdrop-action:focus-visible {
            outline: 2px solid #d3c6ff;
            outline-offset: 2px;
          }
          /* Neutral black glass: a tight reflected highlight across the crown. */
          .dripz-airdrop-countdown {
            width: 72px;
            max-width: 100%;
            align-self: center;
            height: 34px;
            gap: 6px;
            padding: 0 5px;
            border: 1px solid rgba(255,255,255,.25);
            background:
              radial-gradient(ellipse 90% 100% at 50% -58%, rgba(255,255,255,.35), transparent 85%),
              linear-gradient(180deg, rgba(255,255,255,.12) 0%, rgba(255,255,255,.035) 47%, transparent 49%),
              linear-gradient(180deg, rgba(39,39,43,.97) 0%, rgba(13,13,15,.98) 54%, rgba(6,6,8,.98) 100%);
            box-shadow: inset 0 1px 1px rgba(255,255,255,.22),
                        inset 0 -2px 5px rgba(0,0,0,.52),
                        0 5px 12px rgba(0,0,0,.35);
            font-size: 10px;
            line-height: 1;
          }
          .dripz-airdrop-countdown-digits {
            display: inline-flex;
            align-items: center;
            font-size: 14px;
            line-height: 1.15;
            font-weight: 850;
            color: #fafafa;
            font-variant-numeric: tabular-nums;
            text-shadow: 0 0 5px rgba(255,255,255,.17);
          }
          .dripz-airdrop-digit {
            display: inline-block;
            width: .65em;
            height: 1.15em;
            line-height: 1.15em;
            overflow: hidden;
            text-align: center;
          }
          .dripz-airdrop-digit-face {
            display: block;
            width: 100%;
            height: 1.15em;
            line-height: 1.15em;
          }
          .dripz-airdrop-reel {
            display: block;
            animation: dripzAirdropDigitRoll 340ms cubic-bezier(.22,.72,.25,1) both;
          }
          .dripz-airdrop-countdown-colon {
            color: #bfbfc4;
            padding: 0 1px;
          }
          @keyframes dripzAirdropDigitRoll {
            from { transform: translateY(0); }
            to { transform: translateY(-50%); }
          }
          /* Jackpot Place Bet paint and sweep, on the smaller airdrop pill. */
          .dripz-airdrop-action {
            width: 72px;
            max-width: 100%;
            align-self: center;
            height: 34px;
            padding: 0 13px;
            position: relative;
            overflow: hidden;
            border: 1px solid #b29aff99;
            color: #fff;
            background: linear-gradient(180deg,rgba(149,122,255,.75),rgba(103,65,255,.65) 49%,rgba(103,65,255,.48));
            background-color: rgba(0,0,0,.35);
            box-shadow: inset 0 1px 0 #ffffff45,inset 0 -2px 0 #0005,0 2px 5px #0005;
            font-variant-numeric: tabular-nums;
            cursor: pointer;
            font-size: 12px;
            font-weight: 1000;
            text-shadow: 0 1px 2px #0007;
            transition: filter .16s ease,transform .13s ease,box-shadow .16s ease,border-color .16s ease;
            -webkit-tap-highlight-color: transparent;
          }
          .dripz-airdrop-action::after {
            content: "";
            position: absolute;
            inset: 0;
            border-radius: inherit;
            background: linear-gradient(115deg,transparent 30%,#ffffff24 48%,transparent 65%);
            pointer-events: none;
            transform: translateX(-120%);
            opacity: 0;
            transition: transform .45s ease,opacity .2s ease;
          }
          @media (hover: hover) and (pointer: fine) {
            .dripz-airdrop-action:hover:not(:disabled) {
              filter: brightness(1.13);
              border-color: #c5b4ff;
            }
            .dripz-airdrop-action:hover:not(:disabled)::after {
              transform: translateX(120%);
              opacity: 1;
            }
          }
          .dripz-airdrop-action:active:not(:disabled) {
            transform: translateY(1px);
            filter: brightness(.91);
            box-shadow: inset 0 2px 5px #0007;
          }
          .dripz-airdrop-action:focus-visible {
            outline: 2px solid #c5b4ff;
            outline-offset: 2px;
          }
          .dripz-airdrop-action:disabled {
            opacity: .55;
            filter: saturate(.7);
            cursor: not-allowed;
          }
          .dripz-airdrop-tip-menu {
            position: fixed;
            z-index: 2147483000;
            left: 0;
            top: 0;
            width: 112px;
            visibility: hidden;
            font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
            display: flex;
            flex-direction: column;
            align-items: stretch;
            gap: 6px;
            animation: dripzAirdropMenuIn 200ms cubic-bezier(.2,.75,.25,1) both;
            transform-origin: top right;
          }
          @keyframes dripzAirdropMenuIn {
            from { opacity: 0; transform: translateY(-5px) scale(.96); }
            to { opacity: 1; transform: translateY(0) scale(1); }
          }
          @media (prefers-reduced-motion: reduce) {
            .dripz-airdrop-reel { animation: none; transform: translateY(-50%); }
            .dripz-airdrop-tip-menu { animation: none; }
            .dripz-airdrop-progress-fill { transition: none; }
            .dripz-airdrop-amount, .dripz-airdrop-chevron, .dripz-airdrop-action,
            .dripz-airdrop-action::after { transition: none !important; animation: none !important; }
            .dripz-airdrop-action:active:not(:disabled) { transform: none; }
            .dripz-airdrop-action::after { opacity: 0 !important; }
          }

          .dripz-chat-input { font-size: 16px !important; line-height: 1 !important; }
          .dripz-chat-input img.dripz-emoji-inline,
          .dripz-chat-input img[data-emoji-token] {
            width: 1em;
            height: 1em;
            display: inline-block;
            vertical-align: -0.15em;
            object-fit: contain;
          }
        `}
      </style>

      {showOverlay && (
        <div
          style={{ ...styles.backdrop, top: navigationBottom }}
          onMouseDown={() => { chatClick(); setIsOpen(false); }}
          aria-hidden="true"
        />
      )}

      <aside className="ChatSideBar" style={{ ...styles.sidebar, top: navigationBottom + 14 }} aria-label="Chat sidebar" data-dripz-weather-region="panel">
        <SeasonalBackdrop mode="panel" />
        {/* CHAT HEADER */}
        <div data-dripz-weather-surface="chat-header" style={styles.header}>
          <div className="dripz-chat-header-brand">
            <img
              src={DEGEN_ICON_SRC}
              alt=""
              className="dripz-chat-header-mark"
              draggable={false}
              onError={(event) => {
                if (event.currentTarget.getAttribute("src") !== CHAT_ICON_SRC) {
                  event.currentTarget.src = CHAT_ICON_SRC;
                } else {
                  event.currentTarget.style.display = "none";
                }
              }}
            />
            <h2 className="dripz-chat-header-title">Chat</h2>
          </div>

          <div style={styles.headerRight}>
            <div
              className="dripz-chat-header-presence"
              aria-label={onlineAvailable ? `${onlineCount} players online` : "Online player count unavailable"}
            >
              <img
                src={ONLINE_ICON_SRC}
                alt=""
                className="dripz-chat-header-presence-icon"
                draggable={false}
                onError={(event) => { event.currentTarget.style.display = "none"; }}
              />
              <span className="dripz-chat-header-presence-count">
                {onlineAvailable ? onlineCount.toLocaleString("en-US") : "—"}
              </span>
            </div>

            <button
              style={styles.closeButton}
              onClick={() => { chatClick(); setIsOpen(false); }}
              aria-label="Close chat"
            >
              ✕
            </button>
          </div>
        </div>

        {/* AIRDROP — native glass card, driven by the existing live state */}
        <div
          data-dripz-weather-surface="airdrop-banner"
          className="dripz-airdrop-card"
          data-phase={airdropPhase}
        >
          {AIRDROP_GRID_SRC && (
            <span
              aria-hidden="true"
              className="dripz-airdrop-grid"
              style={{ backgroundImage: `url("${AIRDROP_GRID_SRC}")` }}
            />
          )}
          <div className="dripz-airdrop-controls">
            <div className="dripz-airdrop-top">
              <div className="dripz-airdrop-identity">
                <h3 className="dripz-airdrop-title">Airdrop</h3>
              </div>
              <div className="dripz-airdrop-disclosure" ref={airdropControlsRef}>
                <button
                  ref={airdropChevronRef}
                  type="button"
                  className="dripz-airdrop-amount"
                  aria-label={`${airdropAmountLabel}: ${airdropAmountSol} SOL. Airdrop options.`}
                  aria-expanded={airdropTipMenuOpen}
                  aria-controls={airdropTipMenuOpen ? "dripz-airdrop-tip-actions" : undefined}
                  onClick={() => { chatClick(); setAirdropTipMenuOpen((open) => !open); }}
                  onKeyDown={(event) => {
                    if (event.key === "Tab" && !event.shiftKey && airdropTipMenuOpen &&
                        airdropTipMenuActionRef.current && !airdropTipMenuActionRef.current.disabled) {
                      event.preventDefault();
                      airdropTipMenuActionRef.current.focus();
                    }
                  }}
                >
                  <img
                    src={SOLANA_SRC}
                    alt=""
                    draggable={false}
                    style={{ width: 20, height: 20, borderRadius: 999, flex: "0 0 auto" }}
                  />
                  <span className="dripz-airdrop-amount-value">{airdropAmountSol}</span>
                  <svg className="dripz-airdrop-chevron" aria-hidden="true" viewBox="0 0 24 24" fill="none">
                    <path d="m7 10 5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {airdropTipMenuOpen && typeof document !== "undefined" && createPortal(
                  <div ref={airdropTipMenuRef} className="dripz-airdrop-tip-menu" id="dripz-airdrop-tip-actions">
                    <AirdropCountdownPill label={airdropStatusText} />
                    <button
                      ref={airdropTipMenuActionRef}
                      type="button"
                      className="dripz-airdrop-action"
                      disabled={airdropPhase === "TIP" ? airdropTipOpenDisabled : airdropActionDisabled}
                      aria-label={airdropJoinPhase ? "Join current airdrop" : "Tip current airdrop"}
                      onKeyDown={(event) => {
                        if (event.key === "Tab" && event.shiftKey) {
                          event.preventDefault();
                          airdropChevronRef.current?.focus();
                        }
                      }}
                      onClick={() => { setAirdropTipMenuOpen(false); onAirdropActionClick(); }}
                    >
                      {airdropJoinPhase ? "Join" : "Tip"}
                    </button>
                  </div>,
                  document.body
                )}
              </div>
            </div>
            <div
              className="dripz-airdrop-progress"
              role="progressbar"
              aria-label="Airdrop progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(airdropProgressPct)}
              aria-valuetext={airdropStatusText}
            >
              <div className="dripz-airdrop-progress-fill" style={{ width: `${airdropProgressPct}%` }} />
            </div>

            {(airdropError || (airdropVerifiedAt>0 && airdropStale)) ? (
              <div role="status" className="dripz-airdrop-unavailable">
                {airdropRound || airdropConfig ? "Last verified airdrop data · reconnecting…" : "Airdrop data unavailable. Retrying automatically."}
              </div>
            ) : null}
          </div>
        </div>

{/* MESSAGES */}
        <div ref={messageScrollRef} style={styles.messages} onScroll={onMessageScroll} onLoadCapture={scrollToLatest}>
          <div ref={messageContentRef} style={styles.messageContent}>
          {chatError && <div role="status" style={styles.locked}>Chat history unavailable. Waiting to reconnect.</div>}
          {awaitingMutePreferences && <div role="status" style={styles.locked}>{moderation.error ? "Personal mute preferences unavailable. User messages are hidden until your preferences load." : "Loading your chat preferences…"} <button type="button" style={styles.nameMenuItem} onClick={moderation.refresh}>Retry</button></div>}
          {moderation.error && verified && !awaitingMutePreferences && <div role="status" style={styles.locked}>Chat moderation unavailable. Existing personal mutes are kept until refreshed.</div>}
          {chatAuthError && !restriction && !restrictionSuspected && <div role="status" style={styles.locked}>Chat session could not be verified.</div>}
          {!isLoggedIn && <div style={styles.locked}>🔒 Connect your wallet to chat</div>}
          {isLoggedIn && !verified && <div style={styles.locked}>
            {auth.busy ? "Waiting for Dripz sign-in…" : "Complete sign-in using the main login flow to send messages."}
          </div>}

          <style>{`
            .dripz-chat-message-bubble { min-width:0; padding:10px 12px; }
            .dripz-chat-message-bubble:has(.dripz-staff-bubble-pill) { margin-top:7px; padding-top:14px; min-width:64px; }
            @keyframes dripzTipSolRoll { 0%,100% {transform:translateX(-25px) rotate(0deg);opacity:0} 14% {opacity:1} 68% {transform:translateX(25px) rotate(360deg);opacity:1} 83% {transform:translateX(31px) rotate(405deg);opacity:0} 84% {transform:translateX(-25px) rotate(0deg);opacity:0} }
            @keyframes dripzTipRecipientBreathing {0%,100%{transform:scale(1)}50%{transform:scale(1.10)}}
            .dripz-tip-sol-roll {animation:dripzTipSolRoll 2.8s linear infinite}
            .dripz-tip-recipient-breathe {animation:dripzTipRecipientBreathing 3s ease-in-out infinite}
            @media(prefers-reduced-motion:reduce){.dripz-tip-sol-roll,.dripz-tip-recipient-breathe{animation:none}}
          `}</style>
          {messages.map((m) => {
            if (m.event) return <div key={m.id} style={styles.systemRow}>{renderVerifiedTip(m.event)}</div>;
            if (m.role === "system") {
              const isTipEvent = isTipEventText(m.text);

              return (
                <div key={m.id} style={styles.systemRow}>
                  {isTipEvent ? (
                    renderTipSystemMessage(m.text)
                  ) : (
                    <div style={styles.systemPill}>
                      {renderMessageText(m.text)}
                    </div>
                  )}
                </div>
              );
            }

            if (awaitingMutePreferences || (m.accountId && mutedAccounts.has(m.accountId))) return null;

            const isMine =
              m.role === "user" &&
              m.accountId &&
              walletAddress &&
              m.accountId === walletAddress;

            const acct = m.accountId ? String(m.accountId) : "";
            const cached = acct ? normalizePfpUrl(pfpByAccount[acct]) : "";
            const avatarUrl = cached || CHAT_FALLBACK_PFP;

            const liveName =
              acct && nameByAccount[acct]
                ? normalizeUsername(nameByAccount[acct])
                : "";
            const displayName = visiblePlayerName(liveName, m.displayName);

            const displayLevel = levelByAccount[acct] ?? 0;
            const ringGlow =
              displayLevel > 0
                ? hexToRgba(levelHexColor(displayLevel), 0.22)
                : "rgba(148,163,184,0.18)";

            const msgForMenu: Message = { ...m, displayName, level: displayLevel };
            const messageStaffRole = moderation.roles[acct];

            const parsed = parseReplyHeader(m.text);
            const replyMeta = parsed.reply?.accountId && mutedAccounts.has(parsed.reply.accountId) ? null : parsed.reply;
            const bodyText = parsed.body;

            const replyAcct = replyMeta?.accountId ? String(replyMeta.accountId) : "";
            const replyCached = replyAcct
              ? normalizePfpUrl(pfpByAccount[replyAcct])
              : "";
            const replyAvatarUrl = replyCached || CHAT_FALLBACK_PFP;

            return (
              <div
                key={m.id}
                style={{
                  ...styles.msgRow,
                  ...(isMine ? styles.msgRowMine : styles.msgRowOther),
                }}
              >
                {/* Left avatar for other users (CLICKABLE) */}
                {!isMine && (
                  <div style={styles.avatarCol}>
                    <button
                      type="button"
                      style={styles.avatarBtn}
                      aria-label={`Actions for ${displayName}`}
                      onClick={(e) => { chatClick(); openNameMenu(e, msgForMenu); }}
                    >
                      <div
                        style={{
                          ...styles.avatarRing,
                          boxShadow: `0 0 0 3px ${ringGlow}, 0 14px 26px rgba(0,0,0,0.35)`,
                        }}
                      >
                        {/* ✅ level pill ABOVE pfp */}
                        {displayLevel > 0 && (
                          <div
                            style={{
                              ...styles.avatarLevelPill,
                              ...levelBadgeStyle(displayLevel),
                            }}
                          >
                            Lvl {displayLevel}
                          </div>
                        )}

                        <img
                          key={`${m.id}-${avatarUrl}`}
                          src={avatarUrl}
                          alt="pfp"
                          style={styles.avatarImg}
                          draggable={false}
                          loading="eager"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onDragStart={(e) => e.preventDefault()}
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).src =
                              CHAT_FALLBACK_PFP;
                            if (acct) {
                              clearCachedPfp(acct);
                              schedulePfpRetry(acct, true);
                              void ensurePfpForAccount(acct);
                              void ensureProfileForAccount(acct, true);
                            }
                          }}
                        />
                      </div>
                    </button>
                  </div>
                )}

                <div
                  style={{
                    ...styles.bubbleStack,
                    ...(isMine ? styles.bubbleStackMine : styles.bubbleStackOther),
                  }}
                >
                  {replyMeta && (
                    <div
                      style={{
                        ...styles.replyPillAboveBubble,
                        ...(isMine
                          ? styles.replyPillAboveBubbleMine
                          : styles.replyPillAboveBubbleOther),
                      }}
                    >
                      <img
                        src={replyAvatarUrl}
                        alt="pfp"
                        style={styles.replyPillAvatar}
                        draggable={false}
                        loading="eager"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onDragStart={(e) => e.preventDefault()}
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src =
                            CHAT_FALLBACK_PFP;
                        }}
                      />
                      <div style={styles.replyPillMeta}>
                        <div style={styles.replyPillName}>
                          {visiblePlayerName(nameByAccount[replyAcct], replyMeta.displayName)}<StaffBadge role={moderation.roles[replyAcct]}/>
                        </div>
                        <div style={styles.replyPillSnippet}>
                          {renderMessageText(replyMeta.snippet)}
                        </div>
                      </div>
                      <img
                        src={REPLY_ICON_SRC}
                        alt="reply"
                        style={styles.replyPillArrow}
                        draggable={false}
                        loading="eager"
                        decoding="async"
                      />
                    </div>
                  )}

                  <div
                    className="dripz-chat-message-bubble"
                    style={{
                      ...styles.bubbleCard,
                      maxWidth: "100%",
                      ...styles.bubbleOther,
                      ...(m.pending ? styles.pendingBubble : null),
                      ...(m.failed ? styles.failedBubble : null),
                    }}
                  >
                    <div style={styles.bubbleTop}>
                      <button
                        type="button"
                        style={{
                          ...styles.nameBtnNew,
                          ...(isMine ? styles.nameBtnMine : null),
                        }}
                        aria-label={`Actions for ${displayName}`}
                        onClick={(e) => { chatClick(); openNameMenu(e, msgForMenu); }}
                      >
                        {displayName}
                      </button>
                      <StaffBadge role={messageStaffRole} placement="bubble" mine={Boolean(isMine)}/>
                    </div>

                    <div style={styles.bubbleBody}>
                      {renderMessageText(bodyText)}
                      {m.failed && (
                        <span style={styles.failedText}> (failed to send)</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Right avatar for your own messages (CLICKABLE) */}
                {isMine && (
                  <div style={styles.avatarColMine}>
                    <button
                      type="button"
                      style={styles.avatarBtnMine}
                      aria-label={`Actions for ${displayName}`}
                      onClick={(e) => { chatClick(); openNameMenu(e, msgForMenu); }}
                    >
                      <div
                        style={{
                          ...styles.avatarRingSmall,
                          boxShadow: `0 0 0 3px ${ringGlow}, 0 10px 18px rgba(0,0,0,0.24)`,
                        }}
                      >
                        {displayLevel > 0 && (
                          <div
                            style={{
                              ...styles.avatarLevelPillSmall,
                              ...levelBadgeStyle(displayLevel),
                            }}
                          >
                            Lvl {displayLevel}
                          </div>
                        )}

                        <img
                          key={`${m.id}-${avatarUrl}-mine`}
                          src={avatarUrl}
                          alt="pfp"
                          style={styles.avatarImgSmall}
                          draggable={false}
                          loading="eager"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onDragStart={(e) => e.preventDefault()}
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).src =
                              CHAT_FALLBACK_PFP;
                            if (acct) {
                              clearCachedPfp(acct);
                              schedulePfpRetry(acct, true);
                              void ensurePfpForAccount(acct);
                              void ensureProfileForAccount(acct, true);
                            }
                          }}
                        />
                      </div>
                    </button>
                  </div>
                )}
              </div>
            );
          })}

          </div>
        </div>

        {/* INPUT: keep the normal composer for every verified player. */}
        <div data-dripz-weather-surface="chat-composer" style={styles.inputWrap}>
          {!awaitingMutePreferences && replyTo && !(replyTo.accountId && mutedAccounts.has(replyTo.accountId)) && (
            <div style={styles.replyBar}>
              <img
                src={
                  replyTo.accountId
                    ? normalizePfpUrl(pfpByAccount[String(replyTo.accountId)]) ||
                      CHAT_FALLBACK_PFP
                    : CHAT_FALLBACK_PFP
                }
                alt="pfp"
                style={styles.replyBarAvatar}
                draggable={false}
                loading="eager"
                decoding="async"
                referrerPolicy="no-referrer"
                onDragStart={(e) => e.preventDefault()}
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).src = CHAT_FALLBACK_PFP;
                }}
              />
              <div style={styles.replyBarMeta}>
                <div style={styles.replyBarTop}>
                  <span style={styles.replyBarLabel}>Replying to</span>
                  <span style={styles.replyBarName}>{visiblePlayerName(replyTo.displayName)}</span>
                </div>
                <div style={styles.replyBarSnippet}>{renderMessageText(replyTo.snippet)}</div>
              </div>

              <button
                type="button"
                style={styles.replyCancel}
                onClick={() => { chatClick(); setReplyTo(null); }}
                aria-label="Cancel reply"
              >
                ✕
              </button>
            </div>
          )}

          {/* Emoji popover */}
          {emojiOpen && (
            <div
              ref={emojiPopRef}
              style={styles.emojiPopover}
              role="dialog"
              aria-label="Emojis"
            >
              {emojis.length === 0 ? (
                <div style={styles.emojiEmpty}>
                  No emojis found. Add files to <b>/src/assets/emojis</b>.
                </div>
              ) : (
                <div style={styles.emojiGrid}>
                  {emojis.map((e) => (
                    <button
                      key={e.name}
                      type="button"
                      style={styles.emojiItem}
                      onClick={() => { chatClick(); insertEmoji(e.name); }}
                      aria-label={e.label}
                    >
                      <img
                        src={e.url}
                        alt={e.label}
                        style={styles.emojiImg}
                        draggable={false}
                        onDragStart={(ev) => ev.preventDefault()}
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={styles.inputRow}>
            {/* emoji button */}
            <button
              ref={emojiBtnRef}
              type="button"
              style={{
                ...styles.emojiBtn,
                ...(emojiOpen ? styles.emojiBtnActive : null),
                opacity: isLoggedIn ? 1 : 0.55,
                cursor: isLoggedIn ? "pointer" : "not-allowed",
              }}
              disabled={!isLoggedIn}
              onClick={() => { chatClick(); setEmojiOpen((v) => !v); }}
              aria-label="Emojis"
            >
              <img
                src={EMOJI_BTN_SRC}
                alt="Emojis"
                style={styles.emojiBtnIcon}
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).style.display = "none";
                }}
              />
            </button>

            <div style={{ flex: 1, position: "relative" }}>
              <div
                style={{
                  ...styles.inputShell,
                  opacity: canEditComposer ? 1 : 0.55,
                }}
              >
                <div
                  ref={inputRef}
                  className="dripz-chat-input"
                  contentEditable={canEditComposer}
                  suppressContentEditableWarning
                  style={styles.inputEditable}
                  onInput={onComposerInput}
                  onFocus={() => {
                    setComposerFocused(true);
                    // iOS keyboard open can freeze animated emoji; bump to resume.
                    setGifTick((t) => t + 1);
                  }}
                  onBlur={onComposerBlur}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      if (canAttemptSend) void sendMessage();
                    }
                  }}
                  onPaste={(e) => {
                    // keep composer single-line
                    e.preventDefault();
                    const t = (e.clipboardData || (window as any).clipboardData)?.getData?.("text") || "";
                    document.execCommand("insertText", false, String(t).replace(/\n/g, " "));
                  }}
                  data-gramm="false"
                  spellCheck={true}
                />

                {!input && (
                  <div style={styles.inputOverlay}>
                    {renderInputOverlayText(
                      "",
                      !supabase ? "Chat not configured" : verified ? "Type a message…" : isLoggedIn ? "Complete Dripz login to chat" : "Login to chat"
                    )}
                  </div>
                )}

              </div>

              {isLoggedIn && cooldownLeft > 0 && (
                <div style={styles.cooldownPill}>
                  {(cooldownLeft / 1000).toFixed(1)}s
                </div>
              )}
            </div>

            <button
              style={{
                ...styles.sendButton,
                opacity: canAttemptSend ? 1 : 0.55,
                cursor: canAttemptSend ? "pointer" : "not-allowed",
              }}
              type="button"
              disabled={!canAttemptSend}
              onClick={()=>void sendMessage()}
              aria-label="Send"
            >
              ➤
            </button>
          </div>
        </div>
      </aside>

      {/* Name menu (Reply/Profile/Tip) */}
      {nameMenu.open && nameMenu.message && (
        <div
          ref={menuRef}
          style={{ ...styles.nameMenu, left: nameMenu.x, top: nameMenu.y, maxHeight: "calc(100dvh - 16px)", overflowY: "auto" }}
        >
          <button
            type="button"
            style={styles.nameMenuItem}
            onClick={() => { chatClick(); onClickReply(); }}
          >
            Reply
          </button>
          <button
            type="button"
            style={styles.nameMenuItem}
            disabled={!nameMenu.message.accountId}
            onClick={() => { chatClick(); openProfileModalForMessage(); }}
          >
            Profile
          </button>
          <button
            type="button"
            style={{
              ...styles.nameMenuItem,
              ...(nameMenu.message?.accountId && walletAddress && nameMenu.message.accountId !== walletAddress
                ? null
                : styles.nameMenuItemDisabled),
            }}
            disabled={
              !nameMenu.message?.accountId ||
              !walletAddress ||
              nameMenu.message.accountId === walletAddress
            }
            onClick={() => { chatClick(); openTipModalForMessage(); }}
          >
            Tip
          </button>
          {moderation.ready && nameMenu.message.accountId && nameMenu.message.accountId !== walletAddress && <>
            <button type="button" style={styles.nameMenuItem} disabled={moderation.busy} onClick={()=>{
              const target=nameMenu.message?.accountId;
              const actor=walletAddress;
              if(!target||!actor)return;
              chatClick();setNameMenu(old=>({...old,open:false}));
              void moderation.setPersonalMute(target,!mutedAccounts.has(target)).then(()=>{
                chatFeedback("uiSuccess",actor);chatNotice("success",mutedAccounts.has(target)?"Player unmuted.":"Player muted.",actor);
              }).catch(()=>chatActionError("Unable to confirm personal mute change.",actor));
            }}>{mutedAccounts.has(nameMenu.message.accountId)?"Unmute":"Mute "}</button>
            {allowedActions(staffRole,moderation.roles[nameMenu.message.accountId],false,nameMenu.message.serverId).length>0 &&
              <button type="button" style={styles.nameMenuItem} onClick={()=>{chatClick();openProfileModalForMessage();}}>Moderate</button>}
          </>}
        </div>
      )}

      {/* Shared personalized tip dialogs. Transfer addresses stay internal. */}
      {airdropTipModalOpen && (
        <TipDialog
          kind="airdrop"
          sender={{ name: visiblePlayerName(walletAddress ? nameByAccount[walletAddress] : "", "You"),
            avatar: walletAddress ? pfpByAccount[walletAddress] : undefined,
            level: walletAddress ? levelByAccount[walletAddress] : undefined }}
          recipient={{ name: "Airdrop", isAirdrop: true }}
          amount={airdropTipAmount}
          onAmount={(value) => { setAirdropTipAmount(value); if (!airdropTipRetryBlocked) setAirdropTipModalError(""); }}
          busy={airdropTipModalBusy}
          checkingAirdrop={airdropRefreshBusy && !airdropTipRetryBlocked && !airdropTipOpenDisabled &&
            walletAddress === airdropTipContextRef.current?.wallet &&
            airdropRound?.round_id === airdropTipContextRef.current?.round}
          blocked={!!sharedPending || walletTxActive || reviewBusy || airdropTipRetryBlocked || airdropActionDisabled || airdropPhase !== "TIP" ||
            !walletAddress || walletAddress !== airdropTipContextRef.current?.wallet || airdropRound?.round_id !== airdropTipContextRef.current?.round}
          unavailable={airdropPhase !== "TIP" || !walletAddress || walletAddress !== airdropTipContextRef.current?.wallet ||
            airdropRound?.round_id !== airdropTipContextRef.current?.round ? "This tipping window or wallet changed. Reopen the popup." : undefined}
          recovery={!!sharedPending || airdropTipRetryBlocked}
          reviewing={reviewBusy || walletTxActive}
          onReview={()=>void reviewWalletTransaction()}
          error={airdropTipModalError}
          success={airdropTipSuccess}
          onClose={() => { if (!airdropTipPendingRef.current) { chatClick(); setAirdropTipModalOpen(false); } }}
          onSubmit={() => void submitAirdropTip()}
        />
      )}

      {tipModalOpen && (
        <TipDialog
          kind="player"
          sender={{ name: visiblePlayerName(walletAddress ? nameByAccount[walletAddress] : "", "You"),
            avatar: walletAddress ? pfpByAccount[walletAddress] : undefined,
            level: walletAddress ? levelByAccount[walletAddress] : undefined }}
          recipient={{ name: tipTargetName || "Player", avatar: tipTargetPfp,
            level: levelByAccount[tipTargetAccountId] }}
          amount={tipAmount}
          onAmount={(value) => { setTipAmount(value); if (!tipRetryBlocked && tipProfileVerified) setTipError(""); }}
          busy={tipBusy}
          loading={tipProfileLoading}
          blocked={!!sharedPending || walletTxActive || reviewBusy || tipRetryBlocked || !tipProfileVerified || !verified || !networkReady || !walletAddress || tipSenderRef.current !== walletAddress}
          unavailable={!verified || !networkReady || !walletAddress || tipSenderRef.current !== walletAddress ? "Connect and sign in with the original wallet to send a tip." : undefined}
          recovery={!!sharedPending || tipRetryBlocked}
          reviewing={reviewBusy || walletTxActive}
          onReview={()=>void reviewWalletTransaction()}
          error={tipError}
          success={tipSuccess}
          onClose={() => { if (!tipPendingRef.current) { chatClick(); setTipModalOpen(false); } }}
          onSubmit={() => void sendTip()}
        />
      )}

      {/* Shared site-wide profile popup */}
      {selectedProfile && <PlayerProfilePopup
        accountId={selectedProfile.accountId}
        fallbackName={selectedProfile.name}
        fallbackAvatar={selectedProfile.avatar}
        fallbackLevel={selectedProfile.level}
        chatMessageId={selectedProfile.messageId}
        onClose={() => { chatClick(); setSelectedProfile(null); }}
      />}
    </>
  );
}

/* ===================== STYLES ===================== */

const tipDialogStyles: Record<string, CSSProperties> = {
  panel: { width: "min(368px, 92vw)", boxSizing: "border-box", maxHeight: "calc(100dvh - 32px)", overflowY: "auto", touchAction: "pan-y", outline: "none",
    border: "1px solid rgba(124,58,237,.34)", boxShadow: "0 24px 60px rgba(0,0,0,.65), 0 0 30px rgba(124,58,237,.10)" },
  body: { padding: "20px 16px 16px" },
  route: { display: "grid", gridTemplateColumns: "minmax(0, 1fr) 94px minmax(0, 1fr)",
    alignItems: "start", gap: 6, padding: "12px 0 6px" },
  party: { minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 8, textAlign: "center" },
  solStage: { position: "relative", width: "100%", height: 38, display: "grid", placeItems: "center", pointerEvents: "none" },
  solTrack: { position: "absolute", top: "50%", left: 5, right: 5, height: 1,
    background: "linear-gradient(90deg, transparent, rgba(124,58,237,.48), rgba(148,163,184,.26), transparent)" },
  solLogo: { position: "relative", width: 30, height: 30, objectFit: "contain", filter: "drop-shadow(0 3px 8px rgba(124,58,237,.42))", willChange: "transform, opacity" },
  amountRow: { marginTop: 12, padding: "5px 5px 5px 12px", minHeight: 48, boxSizing: "border-box", transition: "border-color .18s, box-shadow .18s" },
  send: { width: 40, height: 40, flexShrink: 0, display: "grid", placeItems: "center", padding: 0, borderRadius: 11,
    border: "1px solid rgba(124,58,237,.62)", background: "linear-gradient(145deg, rgba(124,58,237,.85), rgba(67,56,202,.74))",
    color: "#fff", cursor: "pointer", boxShadow: "0 5px 14px rgba(0,0,0,.28)", transition: "transform .15s, filter .15s" },
  sent: { background: "rgba(34,197,94,.16)", border: "1px solid rgba(34,197,94,.42)", color: "#4ade80", cursor: "default" },
};

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: "fixed",
    top: NAVBAR_HEIGHT_PX,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 2500,
    background: "rgba(0,0,0,0.25)",
    backdropFilter: "blur(2px)",
    WebkitBackdropFilter: "blur(2px)",
    touchAction: "none",
  },

  chatPill: {
    position: "fixed",
    left: 16,
    bottom: 18,
    width: 58,
    height: 46,
    padding: 0,
    boxSizing: "border-box",
    overflow: "hidden",
    borderRadius: 999,
    border: "1px solid rgba(124,58,237,0.65)",
    background: "rgba(7, 12, 24, 0.45)",
    backdropFilter: "blur(10px)",
    boxShadow: "0 16px 30px rgba(0,0,0,0.35)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    zIndex: 1000,
    userSelect: "none",
  },

  chatPillIcon: {
    width: 52,
    height: 42,
    objectFit: "contain",
    objectPosition: "center",
    display: "block",
    flexShrink: 0,
    opacity: 0.95,
    userSelect: "none",
  },

  inlineEmoji: {
    width: 22,
    height: 22,
    display: "inline-block",
    verticalAlign: "text-bottom",
    margin: "0 2px",
    borderRadius: 6,
  },

  sidebar: {
    position: "fixed",
    left: 14,
    top: NAVBAR_HEIGHT_PX + 14,
    bottom: 14,
    zIndex: 2600,
    width: "min(380px, 92vw)",
    display: "flex",
    flexDirection: "column",
    color: "#e5e7eb",
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
    borderRadius: 18,
    border: "1px solid rgba(148,163,184,0.18)",
    background:
      "radial-gradient(900px 500px at 20% 0%, rgba(124,58,237,0.18), transparent 55%), radial-gradient(700px 400px at 90% 20%, rgba(37,99,235,0.18), transparent 55%), rgba(7, 12, 24, 0.94)",
    boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
    overflow: "hidden",
    overscrollBehavior: "contain",
    touchAction: "pan-y",
  },

  header: {
    padding: "12px 13px",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
    borderBottom: "1px solid rgba(148,163,184,0.12)",
    background:
      "linear-gradient(180deg, rgba(255,255,255,0.04), rgba(255,255,255,0.00))",
  },

  headerRight: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    minWidth: 0,
    flexShrink: 0,
  },

  closeButton: {
    width: 34,
    height: 34,
    borderRadius: 12,
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(255,255,255,0.04)",
    color: "#cbd5e1",
    fontSize: 16,
    cursor: "pointer",
  },

  messages: {
    flex: 1,
    minHeight: 0,
    padding: "12px 12px 10px",
    overflowY: "auto",
    overflowAnchor: "none",
    scrollBehavior: "auto",
    WebkitOverflowScrolling: "touch",
    overscrollBehavior: "contain",
  },
  messageContent: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    minWidth: 0,
  },
  locked: {
    fontSize: 13,
    textAlign: "center",
    color: "#94a3b8",
    marginTop: 8,
    padding: "10px 12px",
    borderRadius: 14,
    border: "1px solid rgba(148,163,184,0.14)",
    background: "rgba(255,255,255,0.04)",
  },

  systemRow: {
    display: "flex",
    justifyContent: "center",
    margin: "6px 0",
  },
  tipEventCard: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    width: "min(100%, 420px)",
    margin: "0 auto",
    padding: "12px 14px",
    borderRadius: 14,
  },
  tipEventTextWrap: {
    minWidth: 0,
    display: "grid",
    gap: 3,
  },
  tipEventTitle: {
    color: "#bbf7d0",
    fontSize: 10,
    fontWeight: 900,
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  tipEventBody: {
    color: "#f0fdf4",
    fontSize: 13,
    fontWeight: 800,
    lineHeight: 1.35,
    wordBreak: "break-word",
  },
  tipEventBodyMuted: {
    color: "rgba(240,253,244,0.76)",
    fontWeight: 700,
  },
  tipEventName: {
    color: "#ffffff",
    fontWeight: 900,
  },
  tipEventAmountWrap: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    verticalAlign: "middle",
  },
  tipEventSolIcon: {
    width: 15,
    height: 15,
    objectFit: "contain",
    display: "block",
    filter: "drop-shadow(0 0 10px rgba(255,255,255,0.08))",
  },
  tipEventAmount: {
    color: "#86efac",
    fontWeight: 900,
    textShadow: "0 0 16px rgba(34,197,94,0.18)",
  },
  systemPill: {
    maxWidth: "92%",
    padding: "10px 12px",
    borderRadius: 999,
    border: "1px dashed rgba(148,163,184,0.26)",
    background: "rgba(2, 6, 23, 0.55)",
    color: "rgba(226,232,240,0.90)",
    fontSize: 13,
    fontWeight: 800,
    textAlign: "center",
  },

  msgRow: {
    display: "flex",
    alignItems: "flex-end",
    gap: 10,
  },
  msgRowOther: {
    justifyContent: "flex-start",
  },
  msgRowMine: {
    justifyContent: "flex-end",
  },

  avatarCol: {
    width: 40,
    flexShrink: 0,
    display: "flex",
    justifyContent: "center",
    alignItems: "flex-end",
  },
  avatarColMine: {
    width: 34,
    flexShrink: 0,
    display: "flex",
    justifyContent: "center",
    alignItems: "flex-end",
  },

  avatarBtn: {
    border: "none",
    background: "transparent",
    padding: 0,
    margin: 0,
    cursor: "pointer",
  },
  avatarBtnMine: {
    border: "none",
    background: "transparent",
    padding: 0,
    margin: 0,
    cursor: "pointer",
  },

  avatarRing: {
    width: 38,
    height: 38,
    borderRadius: 14,
    border: "1px solid rgba(148,163,184,0.22)",
    background: "rgba(255,255,255,0.03)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    overflow: "visible",
  },

  // ✅ level pill ABOVE pfp (poker-style)
  avatarLevelPill: {
    position: "absolute",
    right: -7,
    top: -9,
    height: 16,
    padding: "0 5px",
    borderRadius: 999,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: 9,
    fontWeight: 950,
    lineHeight: "16px",
    whiteSpace: "nowrap",
    zIndex: 10,
    pointerEvents: "none",
    boxShadow: "0 12px 22px rgba(0,0,0,0.22)",
    backdropFilter: "blur(8px)",
    WebkitBackdropFilter: "blur(8px)",
  },

  avatarImg: {
    width: 34,
    height: 34,
    borderRadius: 12,
    objectFit: "cover",
    background: "rgba(0,0,0,0.22)",
    display: "block",
  },

  avatarRingSmall: {
    width: 30,
    height: 30,
    borderRadius: 12,
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(255,255,255,0.03)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    overflow: "visible",
  },

  avatarLevelPillSmall: {
    position: "absolute",
    right: -6,
    top: -8,
    height: 14,
    padding: "0 4px",
    borderRadius: 999,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: 8,
    fontWeight: 950,
    lineHeight: "14px",
    whiteSpace: "nowrap",
    zIndex: 10,
    pointerEvents: "none",
    boxShadow: "0 10px 18px rgba(0,0,0,0.20)",
    backdropFilter: "blur(8px)",
    WebkitBackdropFilter: "blur(8px)",
  },

  avatarImgSmall: {
    width: 26,
    height: 26,
    borderRadius: 10,
    objectFit: "cover",
    background: "rgba(0,0,0,0.22)",
    display: "block",
  },

  bubbleCard: {
    position: "relative",
    maxWidth: "78%",
    borderRadius: 16,
    border: "1px solid rgba(148,163,184,0.16)",
    boxShadow: "0 14px 28px rgba(0,0,0,0.22)",
    backdropFilter: "blur(10px)",
  },
  bubbleOther: {
    background: "rgba(15, 23, 42, 0.72)",
    color: "#e5e7eb",
  },
  bubbleMine: {
    background:
      "linear-gradient(135deg, rgba(124,58,237,0.95), rgba(37,99,235,0.95))",
    color: "#fff",
    border: "1px solid rgba(255,255,255,0.14)",
  },

  bubbleTop: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-start",
    minWidth: 0,
    gap: 5,
    marginBottom: 6,
  },

  nameBtnNew: {
    border: "none",
    background: "transparent",
    padding: 0,
    margin: 0,
    textAlign: "left",
    fontSize: 12,
    fontWeight: 950,
    letterSpacing: "0.2px",
    color: "rgba(226,232,240,0.90)",
    maxWidth: 200,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    cursor: "pointer",
  },
  nameBtnMine: {
    color: "rgba(255,255,255,0.96)",
  },

  bubbleBody: {
    fontSize: 14,
    lineHeight: 1.45,
    opacity: 0.98,
    wordBreak: "break-word",
  },


  // ✅ Bubble stack so reply pill sits OUTSIDE above the bubble (not inside)
  bubbleStack: {
    maxWidth: "78%",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 6,
  },
  bubbleStackMine: { alignItems: "flex-end" },
  bubbleStackOther: { alignItems: "flex-start" },

  // ✅ Reply pill ABOVE bubble (same width as bubble)
  replyPillAboveBubble: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "6px 8px",
    borderRadius: 12,
    border: "1px solid rgba(148,163,184,0.14)",
    background: "rgba(0,0,0,0.18)",
    maxWidth: "100%",
    overflow: "hidden",
  },
  replyPillAboveBubbleMine: {
    border: "1px solid rgba(255,255,255,0.18)",
    background: "rgba(255,255,255,0.08)",
  },
  replyPillAboveBubbleOther: {
    border: "1px solid rgba(148,163,184,0.14)",
    background: "rgba(0,0,0,0.18)",
  },
  // ✅ In-message reply pill (shows who/what you replied to)
  replyPillInBubble: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "6px 8px",
    borderRadius: 12,
    border: "1px solid rgba(148,163,184,0.14)",
    background: "rgba(0,0,0,0.18)",
    marginBottom: 8,
    maxWidth: "100%",
    overflow: "hidden",
  },

  replyPillAvatar: {
    width: 18,
    height: 18,
    borderRadius: 999,
    objectFit: "cover",
    flex: "0 0 auto",
    opacity: 0.95,
  },

  replyPillMeta: {
    display: "flex",
    flexDirection: "column",
    gap: 1,
    overflow: "hidden",
    minWidth: 0,
  },

  replyPillArrow: {
    width: 14,
    height: 14,
    flex: "0 0 auto",
    opacity: 0.75,
    marginLeft: 6,
    filter: "drop-shadow(0 6px 14px rgba(0,0,0,0.35))",
  },

  replyPillName: {
    fontSize: 11,
    fontWeight: 900,
    color: "rgba(226,232,240,0.92)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },

  replyPillSnippet: {
    fontSize: 11,
    color: "rgba(203,213,225,0.78)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },

  pendingBubble: { opacity: 0.78 },
  failedBubble: { outline: "1px solid rgba(220,38,38,0.65)" },
  failedText: { opacity: 0.95, fontSize: 12 },

  inputWrap: {
    flexShrink: 0,
    borderTop: "1px solid rgba(148,163,184,0.14)",
    background:
      "linear-gradient(180deg, rgba(255,255,255,0.02), rgba(255,255,255,0.00))",
    padding: 10,
    position: "relative",
  },

  // ✅ Composer "replying to" pill (small + compact)
  replyBar: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "6px 8px",
    borderRadius: 999,
    border: "1px solid rgba(148,163,184,0.16)",
    background: "rgba(255,255,255,0.05)",
    marginBottom: 8,
    minHeight: 34,
    overflow: "hidden",
  },

  replyBarAvatar: {
    width: 22,
    height: 22,
    borderRadius: 999,
    objectFit: "cover",
    flex: "0 0 auto",
    boxShadow: "0 8px 18px rgba(0,0,0,0.35)",
  },

  replyBarMeta: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    overflow: "hidden",
    flex: "1 1 auto",
    minWidth: 0,
  },

  replyBarTop: {
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    overflow: "hidden",
    minWidth: 0,
  },

  replyBarLabel: {
    fontSize: 11,
    color: "rgba(203,213,225,0.7)",
    flex: "0 0 auto",
  },

  replyBarName: {
    fontSize: 11,
    fontWeight: 800,
    color: "#e2e8f0",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },

  replyBarSnippet: {
    fontSize: 11,
    color: "rgba(203,213,225,0.85)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },

  replyCancel: {
    width: 28,
    height: 28,
    borderRadius: 10,
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(255,255,255,0.04)",
    color: "#cbd5e1",
    cursor: "pointer",
  },

  inputRow: { display: "flex", alignItems: "center", gap: 10 },


  inputShell: {
    width: "100%",
    minHeight: 44,
    maxHeight: 112,
    borderRadius: 14,
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(2, 6, 23, 0.55)",
    position: "relative",
    overflow: "hidden",
  },

  inputOverlay: {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "flex-start",
    padding: "10px 12px",
    fontSize: 16,
    lineHeight: 1.22,
    color: "#e5e7eb",
    pointerEvents: "none",
    whiteSpace: "pre-wrap",
    overflow: "hidden",
  },

  inputPlaceholder: {
    color: "rgba(229,231,235,0.55)",
  },
  inputEditable: {
    position: "relative",
    display: "block",
    width: "100%",
    minHeight: 32,
    maxHeight: 72,
    border: "none",
    background: "transparent",
    color: "#e5e7eb",
    caretColor: "#e5e7eb",
    padding: "13px 12px",
    outline: "none",
    fontSize: 16,
    lineHeight: .9,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    overflowY: "auto",
    overflowX: "hidden",
    WebkitOverflowScrolling: "touch",
  },


  input: {
    width: "100%",
    height: 40,
    borderRadius: 14,
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(2, 6, 23, 0.55)",
    color: "#e5e7eb",
    padding: "0 12px",
    outline: "none",
    fontSize: 16,
  },

  cooldownPill: {
    position: "absolute",
    right: 8,
    top: "50%",
    transform: "translateY(-50%)",
    padding: "3px 8px",
    borderRadius: 999,
    fontSize: 12,
    fontWeight: 900,
    color: "#e5e7eb",
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(255,255,255,0.06)",
  },

  sendButton: {
    width: 42,
    height: 40,
    borderRadius: 14,
    border: "1px solid rgba(255,255,255,0.14)",
    background: "linear-gradient(135deg, #7c3aed, #2563eb)",
    color: "#fff",
    fontSize: 16,
    fontWeight: 900,
    cursor: "pointer",
    boxShadow: "0 12px 22px rgba(0,0,0,0.24)",
  },

  emojiBtn: {
    width: 40,
    height: 40,
    borderRadius: 14,
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(255,255,255,0.04)",
    color: "#fff",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "0 10px 18px rgba(0,0,0,0.16)",
  },
  emojiBtnActive: {
    border: "1px solid rgba(124,58,237,0.45)",
    boxShadow:
      "0 0 0 1px rgba(124,58,237,0.18), 0 10px 18px rgba(0,0,0,0.16)",
    background: "rgba(124,58,237,0.10)",
  },
  emojiBtnIcon: {
    width: 18,
    height: 18,
    display: "block",
    opacity: 0.95,
    userSelect: "none",
  },

  emojiPopover: {
    position: "absolute",
    left: 10,
    right: 10,
    bottom: 58,
    zIndex: 3200,
    borderRadius: 16,
    border: "1px solid rgba(124,58,237,0.35)",
    background: "rgba(7, 12, 24, 0.96)",
    boxShadow: "0 18px 44px rgba(0,0,0,0.55)",
    overflow: "hidden",
  },
  emojiEmpty: {
    padding: 12,
    fontSize: 12,
    color: "rgba(255,255,255,0.70)",
  },
  emojiGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(32px, 1fr))",
    gap: 3,
    padding: 8,
    maxHeight: 220,
    overflowY: "auto",
  },
  emojiItem: {
    width: "100%",
    height: 32,
    appearance: "none",
    border: "none",
    background: "transparent",
    boxShadow: "none",
    padding: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
  },
  emojiImg: {
    width: 22,
    height: 22,
    objectFit: "contain",
    display: "block",
  },

  nameMenu: {
    position: "fixed",
    zIndex: 999999,
    width: 168,
    borderRadius: 14,
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(7, 12, 24, 0.98)",
    boxShadow: "0 18px 40px rgba(0,0,0,0.55)",
    padding: 6,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },

  nameMenuItem: {
    width: "100%",
    padding: "10px 10px",
    borderRadius: 12,
    border: "1px solid rgba(148,163,184,0.14)",
    background: "rgba(255,255,255,0.04)",
    color: "#e5e7eb",
    fontSize: 13,
    fontWeight: 900,
    cursor: "pointer",
    textAlign: "left",
  },

  nameMenuItemDisabled: {
    opacity: 0.5,
    cursor: "not-allowed",
  },

  tipInputWrap: {
    marginTop: 14,
    display: "flex",
    alignItems: "center",
    gap: 10,
    borderRadius: 14,
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(255,255,255,0.04)",
    padding: "10px 12px",
  },

  tipSolIcon: {
    width: 18,
    height: 18,
    borderRadius: 999,
    flexShrink: 0,
  },

  tipInput: {
    width: "100%",
    background: "transparent",
    border: "none",
    outline: "none",
    color: "#fff",
    fontSize: 16,
    fontWeight: 900,
  },

  tipError: {
    marginTop: 10,
    borderRadius: 12,
    border: "1px solid rgba(248,113,113,0.25)",
    background: "rgba(248,113,113,0.08)",
    color: "#fecaca",
    padding: "10px 12px",
    fontWeight: 900,
    fontSize: 12,
  },

  tipActionsRow: {
    marginTop: 14,
    display: "flex",
    gap: 10,
    justifyContent: "flex-end",
  },

  tipActionBtn: {
    width: "auto",
    minWidth: 96,
    textAlign: "center",
  },

  tipPrimaryBtn: {
    width: "auto",
    minWidth: 96,
    textAlign: "center",
    border: "1px solid rgba(124,58,237,0.34)",
    background: "rgba(103,65,255,0.50)",
    boxShadow: "0 12px 24px rgba(0,0,0,0.26)",
  },

  tipBtnDisabled: {
    opacity: 0.6,
    cursor: "not-allowed",
  },

  modalOverlay: {
    position: "fixed",
    inset: 0,
    zIndex: 6000,
    background: "rgba(0,0,0,0.55)",
    backdropFilter: "blur(4px)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
    touchAction: "none",
  },

  modalCard: {
    width: "min(420px, 92vw)",
    borderRadius: 18,
    border: "1px solid rgba(148,163,184,0.18)",
    background:
      "radial-gradient(900px 500px at 20% 0%, rgba(124,58,237,0.18), transparent 55%), radial-gradient(700px 400px at 90% 20%, rgba(37,99,235,0.18), transparent 55%), rgba(7, 12, 24, 0.98)",
    boxShadow: "0 24px 60px rgba(0,0,0,0.65)",
    overflow: "hidden",
  },

  modalMuted: { color: "#94a3b8", fontSize: 13 },


};