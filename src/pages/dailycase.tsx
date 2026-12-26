import { displayRent, watchDisplayAccounts } from "@/solana/liveRead";
import { dailyCaseEnabled } from "@/solana/deployment";
import { CORE, GAMES, EMPTY, pda, asBig, assertMainnet, decode, amount as formatChainAmount } from "@/solana/client";
import { account, checked, roundKey, buildCase, sendChecked, invalidateRounds, listRounds } from "@/solana/actions";
"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { playSound, unlockAudio } from "@/audio";
import { notify } from "@/notifications/index";
import PlayerProfilePopup from "@/components/PlayerProfilePopup";
import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";
import DripzImg from "@/assets/dripz.png";
import { landingProfile, SNAP_MS } from "@/lib/jackpotAnimation";
import { safeProfileImage } from "@/lib/jackpotSafety";
import { caseEligibility, caseDailyWager, caseLevel, casePreviewFresh, readCaseClock, canDiscardCaseReference } from "@/lib/dailyCaseSafety";
import { pendingSubmission, submissionInFlight, checkPendingSubmission, acknowledgePendingSubmission, SUBMISSION_EVENT, WalletContextChangedError, SubmissionUncertainError } from "@/solana/submissionRecovery";
import { Buffer } from "buffer";

function playWheelClick() {
  const started = performance.now();
  void unlockAudio().then(() => {
    if (performance.now() - started < 150) playSound("uiClick");
  });
}
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  type Connection,
} from "@solana/web3.js";
import WheelBgPng from "@/assets/bg.png";
import SolanaImg from "@/assets/solana.png";
import CaseNoRewardImg from "@/assets/case0.png";
import CaseSingleCoinImg from "@/assets/case1.png";
import CaseStackCoinsImg from "@/assets/case2.png";
import CasePileCoinsImg from "@/assets/case3.png";
import CaseVaultCoinsImg from "@/assets/case4.png";

const WHEEL_BG_SRC = (WheelBgPng as any)?.src ?? (WheelBgPng as any);
const SOLANA_SRC = (SolanaImg as any)?.src ?? (SolanaImg as any);
const CASE_NO_REWARD_SRC = (CaseNoRewardImg as any)?.src ?? (CaseNoRewardImg as any);
const CASE_SINGLE_COIN_SRC = (CaseSingleCoinImg as any)?.src ?? (CaseSingleCoinImg as any);
const CASE_STACK_COINS_SRC = (CaseStackCoinsImg as any)?.src ?? (CaseStackCoinsImg as any);
const CASE_PILE_COINS_SRC = (CasePileCoinsImg as any)?.src ?? (CasePileCoinsImg as any);
const CASE_VAULT_COINS_SRC = (CaseVaultCoinsImg as any)?.src ?? (CaseVaultCoinsImg as any);

// Optional owner-supplied images in public/ (e.g. /daily-wheel/tier4.webp).
const DAILY_ART = {
  panel: String(import.meta.env.VITE_DAILY_PANEL_BG || ""),
  wheel: String(import.meta.env.VITE_DAILY_WHEEL_BG || WHEEL_BG_SRC),
  tiers: [import.meta.env.VITE_DAILY_TIER0_BG, import.meta.env.VITE_DAILY_TIER1_BG,
    import.meta.env.VITE_DAILY_TIER2_BG, import.meta.env.VITE_DAILY_TIER3_BG,
    import.meta.env.VITE_DAILY_TIER4_BG],
};
function dailyImage(url: string) { return `url(${JSON.stringify(url)})`; }
function dailyTierArt(tier: number): string { return DAILY_ART.tiers[tier] || tierImageSrc(tier); }

/* ---------------- Config ---------------- */

const DEFAULT_SPIN_PROGRAM = GAMES.toBase58();
const caseMemory = new Map<string,{key:PublicKey;expiry:number|null;submissionAt:number|null}>();
const caseStorageFailed = new Set<string>();

// ✅ Bigger wheel tiles (DESKTOP BASE)
const WHEEL_ITEM_W = 138;
// ✅ Mobile tile width MUST match @media (max-width: 520px) below
const WHEEL_ITEM_W_MOBILE = 138;
const WHEEL_MOBILE_BP = 520;

const WHEEL_GAP = 10;
const WHEEL_PAD_LEFT = 10;

// Same deployment timing controls as Jackpot.
const slowStep = Number(import.meta.env.VITE_WHEEL_SLOW_STEP_MS);
const slowGap = Number(import.meta.env.VITE_WHEEL_SLOW_GAP_MS);
const WHEEL_SLOW_TILE_MS = Math.max(160,
  (Number.isFinite(slowStep) && slowStep > 0 ? slowStep : 420) +
  (Number.isFinite(slowGap) && slowGap >= 0 ? slowGap : 80)) * 10;
const CASE_PULLBACK_MS = 4000;
const CASE_PULLBACK_TILES = 3;
const CASE_LAUNCH_MS = 180;
const resetMs = Number(import.meta.env.VITE_WHEEL_RESET_MS);
const RESET_AFTER_MS = Number.isFinite(resetMs) && resetMs > 0 ? resetMs : 10000;

// poll last_result after spin
const RESULT_POLL_MS = 2500;
const RESULT_POLL_MAX_MS = 120_000;

/* ---------------- Helpers ---------------- */

const LAMPORTS = 1_000_000_000n;
const ZERO = 0n;

function lamportsToSol4(lamportsStr: string): string {
  try {
    const value = BigInt(String(lamportsStr || "0"));
    const sign = value < ZERO ? "-" : "";
    const abs = value < ZERO ? -value : value;
    const whole = abs / LAMPORTS;
    const frac = (abs % LAMPORTS).toString().padStart(9, "0").slice(0, 4);
    return `${sign}${whole.toString()}.${frac}`;
  } catch {
    return "0.0000";
  }
}

// Display-only shortening. Rank using exact lamports, never this rounded-down display.
// Never present a tiny positive prize as a zero reward.
function formatLastCaseAmount(amount: string): string {
  const [whole, fraction = ""] = amount.split(".");
  const cents = fraction.padEnd(2, "0").slice(0, 2);
  if (whole === "0" && cents === "00" && /[1-9]/.test(fraction)) return "<0.01";
  return `${whole}.${cents}`;
}

const BIGGEST_CASE_WINDOW_SECONDS = 86_400n;
const BIGGEST_CASE_CLOCK_REFRESH_MS = 300_000;

type CaseCandidate = {
  id: string;
  wallet: string;
  prize: bigint;
  settledAt: bigint;
  sequence: bigint;
  tier: number;
  level: number;
  paid: boolean;
};

// Keep ranking in integer lamports. Equal rewards prefer the most recent
// on-chain settlement, then the contract's monotonic case sequence.
function selectBiggestCase<T extends Pick<CaseCandidate, "prize" | "settledAt" | "sequence">>(
  candidates: readonly T[], now: bigint,
): T | null {
  const cutoff = now - BIGGEST_CASE_WINDOW_SECONDS;
  let best: T | null = null;
  for (const candidate of candidates) {
    if (candidate.settledAt <= 0n || candidate.settledAt <= cutoff ||
        candidate.settledAt > now || candidate.prize < 0n) continue;
    if (!best || candidate.prize > best.prize ||
        (candidate.prize === best.prize && (candidate.settledAt > best.settledAt ||
          (candidate.settledAt === best.settledAt && candidate.sequence > best.sequence)))) {
      best = candidate;
    }
  }
  return best;
}

function clamp(n: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, n));
}

function fmtPct(p: number) {
  if (!Number.isFinite(p)) return "0.00%";
  return `${p.toFixed(p >= 10 ? 1 : 2)}%`;
}

function safeNum(x: any, fallback = 0) {
  const n = Number(x);
  return Number.isFinite(n) ? n : fallback;
}

function wrapWidthPx(ref: React.RefObject<HTMLDivElement>, fallback = 520) {
  return ref.current?.clientWidth || fallback;
}

function translateToCenter(index: number, wrapW: number, itemW: number, step: number) {
  const tileCenter = WHEEL_PAD_LEFT + index * step + itemW / 2;
  return Math.round(wrapW / 2 - tileCenter);
}

function tierAccent(tier: number) {
  if (tier >= 4) return { c: "#ef4444", bg: "rgba(239,68,68,0.10)", b: "rgba(239,68,68,0.24)" };
  if (tier >= 3) return { c: "#f59e0b", bg: "rgba(245,158,11,0.10)", b: "rgba(245,158,11,0.22)" };
  if (tier >= 2) return { c: "#3b82f6", bg: "rgba(59,130,246,0.10)", b: "rgba(59,130,246,0.22)" };
  if (tier >= 1) return { c: "#22c55e", bg: "rgba(34,197,94,0.10)", b: "rgba(34,197,94,0.22)" };
  return { c: "#9ca3af", bg: "rgba(148,163,184,0.08)", b: "rgba(148,163,184,0.18)" };
}

function tierImageSrc(tier: number) {
  if (tier >= 4) return CASE_VAULT_COINS_SRC;
  if (tier >= 3) return CASE_PILE_COINS_SRC;
  if (tier >= 2) return CASE_STACK_COINS_SRC;
  if (tier >= 1) return CASE_SINGLE_COIN_SRC;
  return CASE_NO_REWARD_SRC;
}

function clampInt(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function parseLevel(v: unknown, fallback = 1): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.trunc(n)));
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
    boxShadow: `0 0 0 1px ${hexToRgba(c, 0.18)}, 0 10px 20px rgba(0,0,0,0.24)`,
  };
}

function normalizePfpUrl(url: string | null | undefined) {
  return safeProfileImage(String(url || ""));
}

function normalizeUsername(name: string | null | undefined) {
  return String(name || "").trim();
}

/* Display-only cooldown reel, using the existing on-chain deadline. */
function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
}

function CaseRollingDigit({ digit }: { digit: string }) {
  const [reel, setReel] = useState(() => ({ current: digit, previous: digit, revision: 0 }));
  if (reel.current !== digit) {
    setReel({ current: digit, previous: reel.current, revision: reel.revision + 1 });
  }
  return (
    <span className="dailyCaseDigit" aria-hidden="true">
      {reel.revision === 0 ? (
        <span className="dailyCaseDigitFace">{reel.current}</span>
      ) : (
        <span key={reel.revision} className="dailyCaseDigitReel">
          <span className="dailyCaseDigitFace">{reel.previous}</span>
          <span className="dailyCaseDigitFace">{reel.current}</span>
        </span>
      )}
    </span>
  );
}

function CaseRollingCountdown({ label }: { label: string }) {
  const groups = label.split(":");
  return (
    <span className="dailyCaseCountdownDigits" role="timer" aria-live="off" aria-label={`Ready in ${label}`}>
      <span className="dailyCaseDigitGroups" aria-hidden="true">
        {groups.map((group, groupIndex) => (
          <React.Fragment key={groupIndex}>
            {groupIndex > 0 && <span className="dailyCaseCountdownColon">:</span>}
            {Array.from(group).map((digit, index) => (
              <CaseRollingDigit key={group.length - index} digit={digit} />
            ))}
          </React.Fragment>
        ))}
      </span>
    </span>
  );
}

/* ---------------- Types ---------------- */

type TierRow = {
  tier: 0 | 1 | 2 | 3 | 4;
  label: string; // hidden
  rewardLamports: string;
  chancePct: number; // list shows this
};

type SpinPreview = {
  can_spin: boolean;
  minimum_daily_lamports?: string;
  daily_wager_lamports?: string;
  eligibility_reason?: string;
  pending?: boolean;
  target_slot?: number;
  next_spin_ts_ms?: number;
  tiers: TierRow[];
  level: number;
  balance_lamports: string;
  cooldown_ms: number;
};

type SpinConfig = {
  owner: string;
  xp_program: string;
  paused: boolean;
  cooldown_ms: string;
  tiers_bps: string[];
  base_weights: number[];
  boost_per_level: number[];
  max_weights: number[];
  min_payout_lamports: string;
  max_payout_lamports: string;
};

function computeWeightsAndChances(cfg: SpinConfig, level: number) {
  const lvl = clamp(Math.trunc(level || 1), 1, 100000);

  const weights: number[] = [];
  for (let i = 0; i < 5; i++) {
    let w = Math.max(0, safeNum(cfg.base_weights[i], 0));
    w = w + Math.max(0, safeNum(cfg.boost_per_level[i], 0)) * lvl;
    const cap = Math.max(0, safeNum(cfg.max_weights[i], 0));
    w = Math.min(w, cap);
    weights.push(Math.max(0, Math.floor(w)));
  }

  const sum = weights.reduce((a, b) => a + b, 0);
  const chancePct = weights.map((w) => (sum > 0 ? (w / sum) * 100 : 0));
  return { chancePct };
}

/* ---------------- Spinner strip ---------------- */

function TierSpinner(props: {
  titleLeft: React.ReactNode;
  titleRight: React.ReactNode;
  base: TierRow[];
  reel: TierRow[];
  slowSpin: boolean;
  slowMsPerTile: number;
  translateX: number;
  transition: string;
  onTransitionEnd: (e: React.TransitionEvent<HTMLDivElement>) => void;
  wrapRef: React.RefObject<HTMLDivElement>;
  // result mode (mobile render fix)
  resultMode: boolean;
  highlightIndex: number | null;
  stepPx: number;
  reelInnerRef: React.RefObject<HTMLDivElement>;
}) {
  const {
    titleLeft,
    titleRight,
    base,
    reel,
    slowSpin,
    slowMsPerTile,
    translateX,
    transition,
    onTransitionEnd,
    wrapRef,
    resultMode,
    highlightIndex,
    stepPx,
    reelInnerRef,
  } = props;

  const slowMode = slowSpin && reel.length === 0;
  const isMoving = slowMode || (!resultMode && reel.length > 0);

  const showing = useMemo(() => {
    if (reel.length > 0) return reel;
    if (!slowMode) return base;
    // Extra presentation copies prevent a gap on the wider page.
    return [...base, ...base, ...base, ...base, ...base];
  }, [reel, slowMode, base]);

  const baseLen = Math.max(1, base.length);
  const distPx = Math.round(baseLen * stepPx);
  const durationMs = Math.max(1800, slowMsPerTile * baseLen);

  const reelStyle: any = useMemo(() => {
    if (slowMode) {
      return {
        transform: `translate3d(0px,0,0)`,
        WebkitTransform: `translate3d(0px,0,0)`,
        transition: "none",
        animation: `spinSlowMarquee ${durationMs}ms linear infinite`,
        ["--spinMarqueeDist" as any]: `${distPx}px`,
        willChange: "transform",
      };
    }

    // ✅ Mobile flash fix: keep the reel on `transform` even after landing.
    // Switching from transform→left on the transition boundary can cause a 1-frame blank/flash on iOS.
    // We already compact the reel after landing, so keeping transform here stays stable + prevents culling.
    if (resultMode && reel.length > 0) {
      return {
        transform: `translate3d(${translateX}px,0,0)`,
        WebkitTransform: `translate3d(${translateX}px,0,0)`,
        transition: "none",
        willChange: "transform",
      };
    }

    return {
      transform: `translate3d(${translateX}px,0,0)`,
      WebkitTransform: `translate3d(${translateX}px,0,0)`,
      transition,
      willChange: "transform",
    };
  }, [slowMode, durationMs, distPx, translateX, transition, resultMode, reel.length]);
  const [wheel3D, setWheel3D] = useState(() =>
    String(import.meta.env.VITE_DAILY_SPINNER_MODE ?? "3d").trim().toLowerCase() === "3d");
  const cylinderRef = useRef<HTMLDivElement>(null);
  // Reuse a bounded pool of presentation cards. Never rebuild the cylinder
  // merely because a preview poll returns a new array or the winner changes.
  useLayoutEffect(() => {
    const wrap = wrapRef.current, track = reelInnerRef.current, layer = cylinderRef.current;
    if (!wheel3D || !wrap || !track || !layer) return;
    type Slot = { card: HTMLElement; signature: string; index: number; used: boolean };
    const pool: Slot[] = [];
    let frame = 0, stopped = false, dirty = true;
    let firstSeen: Element | null = null;
    let geometry: { w: number; h: number; width: number; height: number; step: number; left: number; radius: number; camera: number } | null = null;
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => { dirty = true; }) : null;
    resize?.observe(wrap);
    const markDirty = () => { dirty = true; };
    window.addEventListener("resize", markDirty);
    const paint = () => {
      if (stopped) return;
      try {
        const first = track.children[0] as HTMLElement | undefined;
        if (!first) { frame = requestAnimationFrame(paint); return; }
        if (first !== firstSeen) {
          if (firstSeen) resize?.unobserve(firstSeen);
          resize?.observe(first);
          firstSeen = first; dirty = true;
        }
        // All geometry reads precede DOM writes. Only the moving track's
        // position is sampled every frame; static sizes are cached.
        if (dirty || !geometry) {
          const w = wrap.clientWidth, h = wrap.clientHeight;
          const width = first.offsetWidth, height = first.offsetHeight;
          const second = track.children[1] as HTMLElement | undefined;
          const step = second ? second.offsetLeft - first.offsetLeft : stepPx;
          if (!w || !width || step <= 0) { frame = requestAnimationFrame(paint); return; }
          geometry = { w, h, width, height, step, left: first.offsetLeft,
            radius: Math.max(step * 1.9, w * .64), camera: Math.max(480, w * 1.35) };
          dirty = false;
        }
        const { w, h, width, height, step, left, radius, camera } = geometry;
        const center = w / 2, arc = 1.20;
        const origin = track.getBoundingClientRect().left - wrap.getBoundingClientRect().left - wrap.clientLeft + left + width / 2;
        const middle = (center - origin) / step, reach = radius * arc / step;
        const visible: { index: number; theta: number; source: HTMLElement; signature: string; winner: boolean; slot?: Slot }[] = [];
        for (let index = Math.max(0, Math.floor(middle - reach)); index <= Math.min(track.children.length - 1, Math.ceil(middle + reach)); index++) {
          const theta = (origin + index * step - center) / radius;
          if (Math.abs(theta) > arc) continue;
          const source = track.children[index] as HTMLElement;
          const winner = source.classList.contains("spnWheelItemHit");
          // Includes the current artwork, amount and winner styling.
          const signature = `${source.className}|${source.getAttribute("style")}|${source.textContent}`;
          visible.push({ index, theta, source, signature, winner });
        }
        for (const slot of pool) slot.used = false;
        // Reserve existing matches first, then reuse equivalent cards at the
        // marquee seam (where indices jump by one whole cycle).
        for (const item of visible) {
          const slot = pool.find(s => !s.used && s.index === item.index && s.signature === item.signature);
          if (slot) { slot.used = true; item.slot = slot; }
        }
        for (const item of visible) {
          let slot = item.slot || pool.find(s => !s.used && s.signature === item.signature);
          if (!slot) {
            slot = pool.find(s => !s.used);
            if (!slot) {
              const card = item.source.cloneNode(true) as HTMLElement;
              card.classList.add("spnCylinderCard");
              layer.appendChild(card);
              slot = { card, signature: item.signature, index: item.index, used: false };
              pool.push(slot);
            } else {
              // Only refresh content when a genuinely different tile enters.
              slot.card.className = `${item.source.className} spnCylinderCard`;
              slot.card.style.cssText = item.source.style.cssText;
              slot.card.replaceChildren(...Array.from(item.source.childNodes, node => node.cloneNode(true)));
              slot.signature = item.signature;
            }
          }
          slot.used = true; slot.index = item.index;
          const card = slot.card, theta = item.theta;
          card.style.visibility = "visible";
          card.style.left = `${center - width / 2}px`;
          card.style.top = `${(h - height) / 2}px`;
          card.style.setProperty("--spn-cylinder-transform", `perspective(${camera}px) translate3d(${radius * Math.sin(theta)}px,0,${radius * (Math.cos(theta)-1)}px) rotateY(${theta}rad) scale(${item.winner ? 1.14 : 1})`);
          card.style.zIndex = String(1000 - Math.round(Math.abs(theta) * 100));
          card.style.opacity = String(Math.min(1, (arc - Math.abs(theta)) / .16));
        }
        for (const slot of pool) if (!slot.used) slot.card.style.visibility = "hidden";
        if (visible.length) { if (wrap.dataset.cylinderReady !== "true") wrap.dataset.cylinderReady = "true"; }
        else delete wrap.dataset.cylinderReady;
        frame = requestAnimationFrame(paint);
      } catch { delete wrap.dataset.cylinderReady; layer.replaceChildren(); setWheel3D(false); }
    };
    paint();
    return () => {
      stopped = true; cancelAnimationFrame(frame); resize?.disconnect();
      window.removeEventListener("resize", markDirty);
      delete wrap.dataset.cylinderReady; layer.replaceChildren();
    };
  }, [wheel3D, wrapRef, reelInnerRef, stepPx]);
  return (
    <div className="spnWheelOuter">
      <div className="spnWheelHeader">
        <div className="spnWheelTitleLeft">{titleLeft}</div>
        <div className="spnWheelTitleRight">{titleRight}</div>
      </div>

      <div className={`spnWheelWrap ${isMoving ? "spnWheelWrapMoving" : ""}`} ref={wrapRef}>
        <div className="spnWheelWatermark" aria-hidden="true" />
        {wheel3D && <div className="spnCylinderLayer" ref={cylinderRef} aria-hidden="true" />}
        <div className="spnWheelMarkerArrow" aria-hidden="true" />

        <div className="spnWheelReelWrap">
          <div ref={reelInnerRef} className="spnWheelReel" style={reelStyle} onTransitionEnd={onTransitionEnd}>
            {showing.map((t, idx) => {
              const a = tierAccent(t.tier);
              const isHit = highlightIndex !== null && idx === highlightIndex;

              return (
                <div
                  key={`${t.tier}_${idx}_${slowMode ? "dup" : "x"}`}
                  className={`spnWheelItem ${isHit ? "spnWheelItemHit" : ""}`}
                  style={
                    {
                      ["--tierBg" as any]: a.bg,
                      ["--tierB" as any]: a.b,
                      ["--tierImg" as any]: dailyImage(dailyTierArt(t.tier)),
                      ["--tierArtSize" as any]: DAILY_ART.tiers[t.tier] ? "cover" : "contain",
                    } as any
                  }
                >
                  <div className="spnTierMeta">
                    <div className="spnTierName spnTierNameHidden">{t.label}</div>
                    <div className="spnTierSub">
                      <span className="spnToken">
                        <img src={SOLANA_SRC} alt="SOL" className="spnTokenIcon" draggable={false} />
                        <span className="spnAmt">{lamportsToSol4(t.rewardLamports)}</span>
                      </span>
                    </div>
                  </div>
                  <div className="spnTierEdgeGlow" aria-hidden="true" />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Component ---------------- */

export default function DailyCasePage(props: { spinProgramId?: string }) {
  const { connection } = useConnection();
  const { publicKey, connected } = useWallet();
  const walletAddress = connected ? publicKey?.toBase58() ?? "" : "";
  const session = useRef({ connection, walletAddress, generation: 0 });
  if (session.current.connection !== connection || session.current.walletAddress !== walletAddress)
    session.current = { connection, walletAddress, generation: session.current.generation + 1 };
  return <DailyCaseSession key={`${session.current.generation}:${connection.rpcEndpoint}:${walletAddress || "guest"}:${props.spinProgramId ?? DEFAULT_SPIN_PROGRAM}`} {...props} liveContext={session} />;
}

function DailyCaseSession({
  spinProgramId = DEFAULT_SPIN_PROGRAM, liveContext,
}: {
  spinProgramId?: string;
  liveContext: React.MutableRefObject<{ connection: Connection; walletAddress: string; generation: number }>;
}) {
  const { connection } = useConnection();
  const { publicKey: adapterKey, connected, sendTransaction } = useWallet();
  const publicKey = connected ? adapterKey : null;
  const walletAddress = publicKey?.toBase58() ?? "";
  const isLoggedIn = Boolean(publicKey);
  const generation = liveContext.current.generation;

  // The routed page is active for its entire mounted lifetime.
  const isOpen = true;

  // ✅ detect mobile layout for correct tile math (must match CSS breakpoint)
  const [wheelMobile, setWheelMobile] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth <= WHEEL_MOBILE_BP;
  });

  // ✅ freeze resize reactions while spinning
  const modeRef = useRef<"SLOW" | "SPIN" | "RESULT">("SLOW");
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      if (modeRef.current === "SPIN") return;
      setWheelMobile(window.innerWidth <= WHEEL_MOBILE_BP);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const ITEM_W = wheelMobile ? WHEEL_ITEM_W_MOBILE : WHEEL_ITEM_W;
  const STEP = ITEM_W + WHEEL_GAP;

  const fallbackTiers: TierRow[] = useMemo(
    () => [
      { tier: 0, label: "", rewardLamports: "0", chancePct: 0 },
      { tier: 1, label: "", rewardLamports: "0", chancePct: 0 },
      { tier: 2, label: "", rewardLamports: "0", chancePct: 0 },
      { tier: 3, label: "", rewardLamports: "0", chancePct: 0 },
      { tier: 4, label: "", rewardLamports: "0", chancePct: 0 },
    ],
    []
  );

  const [config, setConfig] = useState<SpinConfig | null>(null);

  const [preview, setPreview] = useState<SpinPreview>({
    can_spin: false,
    pending: (()=>{ if(!publicKey)return false;const key="dripz-mainnet-case:"+GAMES.toBase58()+":"+walletAddress;try{return caseStorageFailed.has(key)?caseMemory.has(key):!!localStorage.getItem(key);}catch{return caseMemory.has(key);} })(),
    tiers: fallbackTiers,
    level: 1,
    balance_lamports: "0",
    cooldown_ms: 86_400_000,
  });

  const [loading, setLoading] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const previewErrorShown = useRef(false);
  const [casePhase, setCasePhase] = useState<"idle" | "approval" | "waiting">("idle");
  const caseLock = useRef(false);
  const alive = useRef(true);
  const [previewAt, setPreviewAt] = useState(0);
  const previewInFlight = useRef<Promise<void> | null>(null);
  const [recoveryReview, setRecoveryReview] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [submissionVersion, setSubmissionVersion] = useState(0);
  const [payoutPending, setPayoutPending] = useState(false);
  const resultRound = useRef<{ wallet: PublicKey; key: PublicKey } | null>(null);
  const sessionActive = () => alive.current && liveContext.current.connection === connection &&
    liveContext.current.generation === generation && liveContext.current.walletAddress === walletAddress;
  const unresolved = walletAddress ? pendingSubmission(walletAddress) : null;
  const sharedInFlight = walletAddress ? submissionInFlight(walletAddress) : false;
  // Re-render when shared guards update, including changes from another tab.
  useEffect(() => {
    const update = () => setSubmissionVersion(v => v + 1);
    window.addEventListener(SUBMISSION_EVENT, update);
    window.addEventListener("storage", update);
    return () => { window.removeEventListener(SUBMISSION_EVENT, update); window.removeEventListener("storage", update); };
  }, []);
  void submissionVersion;
  const autoResumed = useRef(false);
  const previewSeq = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; previewSeq.current++; }; }, []);
  useEffect(() => { if (!isOpen) autoResumed.current = false; }, [isOpen]);

  // ✅ live clock for countdown overlay
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isOpen) return;
    const tick = () => { if (!document.hidden) setNowMs(Date.now()); };
    const id = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", tick); };
  }, [isOpen]);

  const nextMs = Number(preview?.next_spin_ts_ms || 0);
  const leftMs = nextMs > 0 ? Math.max(0, nextMs - nowMs) : 0;
  const countdownLabel =
    preview.pending || spinning || modeRef.current === "SPIN" ? "" : leftMs > 0 ? fmtCountdown(leftMs) : "";

  // wheel animation state
  const wrapRef = useRef<HTMLDivElement>(null);
  const reelInnerRef = useRef<HTMLDivElement>(null);

  const [mode, setMode] = useState<"SLOW" | "SPIN" | "RESULT">("SLOW");
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const [reel, setReel] = useState<TierRow[]>([]);

  // ✅ keep latest reel in a ref (used for mobile compaction without stale closures)
  const reelRef = useRef<TierRow[]>([]);
  useEffect(() => {
    reelRef.current = reel;
  }, [reel]);

  // ✅ Mobile: compact huge reel after landing to avoid Safari culling
  const compactedRef = useRef<boolean>(false);
  const [translateX, setTranslateX] = useState(0);
  const [transition, setTransition] = useState("none");

  // ✅ highlight ONLY the landed tile (index)
  const [highlightIndex, setHighlightIndex] = useState<number | null>(null);

  const stopIndexRef = useRef<number>(0);
  const spinGeomRef = useRef<{ wrapW: number; itemW: number; step: number } | null>(null);

  // ✅ 2-phase landing: main -> settle (to center of SAME tile)
  const phaseRef = useRef<"PULLBACK" | "MAIN" | "SETTLE" | "DONE">("DONE");
  const centerTranslateRef = useRef<number>(0);
  const rewardSoundRef = useRef(false);
  const resultSoundTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingFeedback = useRef<"uiSuccess" | "uiError" | null>(null);
  const openRef = useRef(isOpen);
  openRef.current = isOpen;

  function wheelFeedback(sound: "uiSuccess" | "uiError") {
    if (!alive.current || !openRef.current) return;
    if (document.hidden) { pendingFeedback.current = sound; return; }
    pendingFeedback.current = null;
    void unlockAudio().then(() => {
      if (alive.current && openRef.current && !document.hidden) playSound(sound);
    });
  }
  useEffect(() => {
    const flush = () => {
      if (!document.hidden && pendingFeedback.current && openRef.current) {
        wheelFeedback(pendingFeedback.current);
      }
    };
    document.addEventListener("visibilitychange", flush);
    return () => document.removeEventListener("visibilitychange", flush);
  }, []);
  useEffect(() => {
    if (!isOpen) pendingFeedback.current = null;
    if (!isOpen || casePhase !== "waiting") return;
    const timer = window.setInterval(() => {
      if (sessionActive() && openRef.current && !document.hidden && modeRef.current !== "SPIN") playSound("jpWaiting");
    }, 2400);
    return () => window.clearInterval(timer);
  }, [isOpen, casePhase]);

  // Follow the Daily Case's own rendered reel; the Jackpot hook uses .jp* selectors.
  useEffect(() => {
    if (!isOpen || mode !== "SPIN") return;
    let frame = 0;
    let previous: number | null = null;
    let previousPhase = "";
    let lastTick = -Infinity;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const phase = phaseRef.current;
      if (document.hidden || (phase !== "PULLBACK" && phase !== "MAIN")) {
        previous = null; previousPhase = phase; return;
      }
      const track = reelInnerRef.current;
      const first = track?.children[0];
      const second = track?.children[1];
      const marker = wrapRef.current?.querySelector(".spnWheelMarkerArrow");
      if (!first || !second || !marker) { previous = null; return; }
      const a = first.getBoundingClientRect(), b = second.getBoundingClientRect();
      const m = marker.getBoundingClientRect();
      const step = b.left - a.left;
      if (step <= 0) { previous = null; return; }
      const position = (m.left + m.width / 2 - a.left - a.width / 2) / step;
      if (previous !== null && previousPhase === phase && Math.abs(position - previous) < 12 &&
          (phase === "PULLBACK" ? position < previous : position > previous) &&
          Math.round(position) !== Math.round(previous) && now - lastTick >= 55) {
        playSound("jpSpinning"); lastTick = now;
      }
      previous = position; previousPhase = phase;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [isOpen, mode]);
  useEffect(() => () => {
    if (resultSoundTimer.current !== null) clearTimeout(resultSoundTimer.current);
  }, []);

  const transitionEndedRef = useRef<boolean>(false);

  const resetTimerRef = useRef<any>(null);
  function clearResetTimer() {
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }
  const animationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function clearAnimationTimer() { if (animationTimer.current !== null) clearTimeout(animationTimer.current); animationTimer.current = null; }
  const animationFrames = useRef(new Set<number>());
  function scheduleFrame(fn: () => void) {
    const id = requestAnimationFrame(() => {
      animationFrames.current.delete(id);
      if (sessionActive()) fn();
    });
    animationFrames.current.add(id);
  }
  function cancelFrames() {
    for (const id of animationFrames.current) cancelAnimationFrame(id);
    animationFrames.current.clear();
  }
  const pollSleep = useRef<{ timer: ReturnType<typeof setTimeout>; wake: () => void } | null>(null);
  function waitPoll(ms: number) {
    if (!sessionActive()) return Promise.resolve();
    return new Promise<void>(resolve => {
      const wake = () => { pollSleep.current = null; resolve(); };
      pollSleep.current = { timer: setTimeout(wake, ms), wake };
    });
  }
  useEffect(() => () => {
    clearResetTimer(); clearAnimationTimer(); cancelFrames();
    if (pollSleep.current) { clearTimeout(pollSleep.current.timer); pollSleep.current.wake(); }
  }, []);

  // ✅ Mobile Safari fix: shrink the reel to a small window around the landing tile.
  // This prevents WebKit from culling the entire transformed strip when other UI updates occur.
  function compactReelForResult() {
    if (compactedRef.current) return;

    const geom = spinGeomRef.current;
    if (!geom) return;

    const stop = stopIndexRef.current;
    const r = reelRef.current;

    if (!Array.isArray(r) || r.length < 2) return;
    if (!Number.isFinite(stop) || stop < 0 || stop >= r.length) return;

    const visibleTiles = Math.ceil(geom.wrapW / geom.step) + 8;
    const pre = Math.max(8, Math.min(32, Math.floor(visibleTiles * 0.65)));
    const post = Math.max(10, Math.min(44, visibleTiles));

    const start = Math.max(0, stop - pre);
    const end = Math.min(r.length - 1, stop + post);

    const slice = r.slice(start, end + 1);
    if (slice.length < 2) return;

    const newStop = stop - start;

    compactedRef.current = true;
    stopIndexRef.current = newStop;

    // Freeze + re-center using the compact slice
    setTransition("none");
    setReel(slice);
    setHighlightIndex(newStop);

    const center = translateToCenter(newStop, wrapWidthPx(wrapRef, geom.wrapW), geom.itemW, geom.step);
    setTranslateX(center);
  }

  function buildReelForTier(base: TierRow[], targetTier: 0 | 1 | 2 | 3 | 4, stepPx: number) {
    const baseLen = Math.max(1, base.length);
    const targetIdx = Math.max(0, base.findIndex((t) => t.tier === targetTier));

    const repeats = 12;
    const long: TierRow[] = [];
    for (let rep = 0; rep < repeats; rep++) {
      for (let j = 0; j < base.length; j++) long.push({ ...base[j] });
    }

    const stopIndex = baseLen * (repeats - 1) + targetIdx;

    const wrapWNow = wrapWidthPx(wrapRef);
    const tailCount = Math.ceil(wrapWNow / stepPx) + 8;
    for (let k = 0; k < tailCount; k++) long.push({ ...base[k % base.length] });

    return { long, stopIndex, baseLen };
  }

  function startSpinAnimation(base: TierRow[], targetTier: 0 | 1 | 2 | 3 | 4) {
    clearResetTimer();
    clearAnimationTimer();
    cancelFrames();

    transitionEndedRef.current = false;
    phaseRef.current = "PULLBACK";
    if (resultSoundTimer.current !== null) clearTimeout(resultSoundTimer.current);
    rewardSoundRef.current = asBig(base.find(t => t.tier === targetTier)?.rewardLamports ?? "0") > 0n;
    setHighlightIndex(null);
    modeRef.current = "SPIN";
    setMode("SPIN");

    compactedRef.current = false;

    // ✅ freeze geometry for THIS spin
    const wrapW = wrapWidthPx(wrapRef, spinGeomRef.current?.wrapW || 520);
    const itemW = ITEM_W;
    const step = STEP;
    spinGeomRef.current = { wrapW, itemW, step };

    const { long, stopIndex, baseLen } = buildReelForTier(base, targetTier, step);
    setReel(long);

    const cyclesToTravel = 7;
    // Carry the current marquee phase into an equivalent position in the long reel.
    // Leave enough preceding tiles for the reverse motion.
    let oldX = 0;
    try { const transform = getComputedStyle(reelInnerRef.current!).transform;
      if (transform !== "none") oldX = new DOMMatrixReadOnly(transform).m41;
    } catch {}
    const cyclePx = baseLen * step;
    const phaseX = ((-oldX % cyclePx) + cyclePx) % cyclePx;
    const startIndex = Math.max(1, Math.floor((stopIndex - baseLen * cyclesToTravel) / baseLen));

    stopIndexRef.current = stopIndex;

    // compute exact center of winning tile (this is where we ALWAYS finish after settle)
    const centerTranslate = translateToCenter(stopIndex, wrapW, itemW, step);
    centerTranslateRef.current = centerTranslate;

    // Reuse Jackpot's landing duration, easing and edge profile (cosmetic only).
    const profile = landingProfile(`daily:${walletAddress}:${Date.now()}`);
    const offsetPx = clamp(itemW * profile.edgeFraction, -itemW / 2 + 10, itemW / 2 - 10);
    const mainEndTranslate = centerTranslate + offsetPx;
    const mainMs = profile.duration;

    setTransition("none");

    const startTranslate = -(Math.max(2, startIndex) * cyclePx + phaseX);
    setTranslateX(startTranslate);
    if (document.hidden || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      phaseRef.current = "SETTLE";
      setTranslateX(centerTranslate);
      animationTimer.current = setTimeout(advanceLanding, 0);
      return;
    }

    // Recover if a backgrounded tab suppresses the launch frames.
    animationTimer.current = setTimeout(() => {
      if (!sessionActive() || phaseRef.current !== "PULLBACK") return;
      phaseRef.current = "SETTLE";
      setTransition("none");
      setTranslateX(centerTranslate);
      advanceLanding();
    }, 1500);
    scheduleFrame(() => {
      // force layout for iOS Safari
      try {
        reelInnerRef.current?.getBoundingClientRect();
        // eslint-disable-next-line no-unused-expressions
        (reelInnerRef.current as any)?.offsetWidth;
      } catch {}

      scheduleFrame(() => {
        if (!sessionActive() || phaseRef.current !== "PULLBACK") return;
        clearAnimationTimer();
        setTransition(`transform ${CASE_PULLBACK_MS}ms cubic-bezier(.25,.20,.75,.80)`);
        setTranslateX(startTranslate + CASE_PULLBACK_TILES * step);
        animationTimer.current = setTimeout(() => {
          if (!sessionActive() || phaseRef.current !== "PULLBACK") return;
          animationTimer.current = setTimeout(() => {
            if (!sessionActive() || phaseRef.current !== "PULLBACK") return;
            phaseRef.current = "MAIN";
            setTransition(`transform ${mainMs}ms ${profile.easing}`);
            setTranslateX(mainEndTranslate);
            animationTimer.current = setTimeout(advanceLanding, mainMs + 350);
          }, CASE_LAUNCH_MS);
        }, CASE_PULLBACK_MS);
      });
    });
  }

  function onTransitionEnd(e: React.TransitionEvent<HTMLDivElement>) {
    if (e.target !== reelInnerRef.current) return;
    if (e.propertyName !== "transform") return;
    if (phaseRef.current !== "MAIN" && phaseRef.current !== "SETTLE") return;
    advanceLanding();
  }

  function advanceLanding() {
    if (!sessionActive() || modeRef.current !== "SPIN") return;
    if (phaseRef.current !== "MAIN" && phaseRef.current !== "SETTLE") return;
    clearAnimationTimer();

    // Phase 1 finished: snap back to CENTER of SAME tile
    if (phaseRef.current === "MAIN") {
      phaseRef.current = "SETTLE";

      // lock frame then settle next frame (prevents Safari flicker)
      setTransition("none");
      animationTimer.current = setTimeout(() => {
        if (!sessionActive() || phaseRef.current !== "SETTLE") return;
        setTranslateX(centerTranslateRef.current);
        advanceLanding();
      }, SNAP_MS + 850);

      scheduleFrame(() => {
        try {
          reelInnerRef.current?.getBoundingClientRect();
          // eslint-disable-next-line no-unused-expressions
          (reelInnerRef.current as any)?.offsetWidth;
        } catch {}

        scheduleFrame(() => {
          if (!sessionActive() || phaseRef.current !== "SETTLE") return;
          clearAnimationTimer();
          setTransition(`transform ${SNAP_MS}ms cubic-bezier(.20,.75,.25,1)`);
          const geom = spinGeomRef.current;
          setTranslateX(geom ? translateToCenter(stopIndexRef.current, wrapWidthPx(wrapRef, geom.wrapW), geom.itemW, geom.step) : centerTranslateRef.current);
          animationTimer.current = setTimeout(advanceLanding, SNAP_MS + 300);
        });
      });

      return;
    }

    if (phaseRef.current === "SETTLE") {
      if (transitionEndedRef.current) return;
      transitionEndedRef.current = true;
      phaseRef.current = "DONE";

      // lock final frame
      setTransition("none");

      // ✅ iOS Safari flash fix: let the browser paint the final settled transform frame,
      // then apply the RESULT-mode UI updates on the next animation frame.
      const landedIdx = stopIndexRef.current;
      const present = () => {
        if (!sessionActive() || modeRef.current !== "SPIN") return;
        clearAnimationTimer();
        cancelFrames();
        modeRef.current = "RESULT";
        setMode("RESULT");
        if (openRef.current && !document.hidden) {
          playSound("jpLanding");
          if (rewardSoundRef.current && !document.hidden) {
            resultSoundTimer.current = setTimeout(() => {
              resultSoundTimer.current = null;
              if (sessionActive() && openRef.current && !document.hidden && modeRef.current === "RESULT") playSound("jpWinner");
            }, 200);
          }
        }

        // highlight the winning tile index (always correct tile)
        setHighlightIndex(Number.isFinite(landedIdx) ? landedIdx : null);

        // ✅ Mobile: shrink reel around the landing tile BEFORE any further UI updates
        // (prevents iOS Safari from culling the entire transformed strip).
        compactReelForResult();

        clearResetTimer();
      };
      if (document.hidden) present();
      else {
        scheduleFrame(present);
        animationTimer.current = setTimeout(present, 500);
      }
    }
  }

  // Only read the canonical case account. Unlike jackpot, cases have no
  // authenticated archive reader and must not fall back to jackpot mirrors.
  const pendingCaseKey = (w:PublicKey) => `dripz-mainnet-case:${GAMES.toBase58()}:${w.toBase58()}`;
  function savedCase(w:PublicKey) {
    const k=pendingCaseKey(w);
    if (caseStorageFailed.has(k)) return caseMemory.get(k)?.key ?? null;
    try { const raw=localStorage.getItem(k); return raw ? new PublicKey(raw) : null; }
    catch { return caseMemory.get(k)?.key ?? null; }
  }
  function saveCase(w:PublicKey,key:PublicKey|null) {
    const k = pendingCaseKey(w);
    const previous = savedCase(w);
    if (key) {
      if (!previous?.equals(key)) caseMemory.set(k,{key,expiry:null,submissionAt:null});
      else if (!caseMemory.has(k)) caseMemory.set(k,{key,expiry:savedExpiry(w),submissionAt:savedSubmissionAt(w)});
    } else caseMemory.delete(k);
    try {
      if (key) {
        if (!previous?.equals(key)) { localStorage.removeItem(k+":expiry"); localStorage.removeItem(k+":submissionAt"); }
        localStorage.setItem(k,key.toBase58());
        // Repair partially failed metadata writes if storage has recovered.
        const record=caseMemory.get(k);
        if(caseStorageFailed.has(k)&&record){
          if(record.expiry!==null)localStorage.setItem(k+":expiry",String(record.expiry));
          if(record.submissionAt!==null)localStorage.setItem(k+":submissionAt",String(record.submissionAt));
        }
      } else { localStorage.removeItem(k); localStorage.removeItem(k+":expiry"); localStorage.removeItem(k+":submissionAt"); }
      caseStorageFailed.delete(k);
      // Keep memory only while a storage failure needs a fallback.
      caseMemory.delete(k);
    } catch { caseStorageFailed.add(k); }
  }
  function readSavedNumber(w: PublicKey, suffix: string, fallback: number | null) {
    if (caseStorageFailed.has(pendingCaseKey(w))) return fallback;
    try { const raw=localStorage.getItem(pendingCaseKey(w)+suffix); const n=raw && /^\d+$/.test(raw)?Number(raw):NaN; return Number.isSafeInteger(n)?n:null; }
    catch { return fallback; }
  }
  function savedExpiry(w:PublicKey){return readSavedNumber(w,":expiry",caseMemory.get(pendingCaseKey(w))?.expiry??null);}
  function savedSubmissionAt(w:PublicKey){return readSavedNumber(w,":submissionAt",caseMemory.get(pendingCaseKey(w))?.submissionAt??null);}
  function saveIntent(w: PublicKey, key: PublicKey, height: number | undefined) {
    saveCase(w,key);
    const k = pendingCaseKey(w), at = pendingSubmission(w.toBase58())?.at ?? null, expiry = height ?? null;
    caseMemory.set(k,{key,expiry,submissionAt:at});
    try {
      if (expiry !== null) localStorage.setItem(k+":expiry",String(expiry));
      if (at !== null) localStorage.setItem(k+":submissionAt",String(at));
      if (!caseStorageFailed.has(k)) caseMemory.delete(k);
    } catch {caseStorageFailed.add(k);}
  }
  function clearMatchingCase(w: PublicKey, key: PublicKey) { if (savedCase(w)?.equals(key)) saveCase(w,null); }
  function sameSession(w:PublicKey){return sessionActive()&&walletAddress===w.toBase58();}
  // Clear a recovered result only after its landing is visible. Reloading
  // before that point will recover the same canonical result, never reroll it.
  useEffect(() => {
    if (mode !== "RESULT") return;
    let frame = 0;
    const seen = () => {
      if (document.hidden || !sessionActive()) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (document.hidden || !sessionActive() || modeRef.current !== "RESULT") return;
        if(resultRound.current){
          const {wallet,key} = resultRound.current;
          clearMatchingCase(wallet,key); resultRound.current = null;
          setPreview(p=>({...p,pending:false}));
          if (payoutPending) void readCase(wallet,key).then(r=>{
            if (sameSession(wallet) && modeRef.current==="RESULT" && r?.state===2 && r.entries[0].claimed) setPayoutPending(false);
          }).catch(()=>{});
        }
        // Restart normal idle after a hidden landing, too.
        if (resetTimerRef.current) clearResetTimer();
        resetTimerRef.current = setTimeout(() => {
          if (!sessionActive() || document.hidden || modeRef.current !== "RESULT") return;
          setReel([]); setPayoutPending(false); setTranslateX(0); setTransition("none"); setHighlightIndex(null);
          modeRef.current="SLOW"; setMode("SLOW"); spinGeomRef.current=null; transitionEndedRef.current=false; phaseRef.current="DONE";
        },RESET_AFTER_MS);
      });
    };
    seen();
    document.addEventListener("visibilitychange",seen);
    return () => {cancelAnimationFrame(frame);document.removeEventListener("visibilitychange",seen);};
  },[mode]);
  async function readCase(w:PublicKey,key:PublicKey,commitment: "confirmed" | "finalized" = "confirmed"){
    const r=commitment==="confirmed"?await account(connection,'games','round',key,true):
      decode((await checked(connection)).games,"round",await connection.getAccountInfo(key,"finalized"),true);
    if(r&&(r.kind!==2||!r.creator.equals(w)||!roundKey(2,r.creator,r.nonce).equals(key)||!r.entries[0]?.wallet.equals(w)))throw Error('Case owner or round identity mismatch');
    return r;
  }
  // If an uncertain wallet intent is linked to this exact case and the
  // canonical round is finalized, the case request is no longer ambiguous.
  // Do not release another transaction's marker or rely on mere RPC absence.
  async function resolveLinkedIntent(w: PublicKey, key: PublicKey) {
    const wallet=w.toBase58(), intent=pendingSubmission(wallet), at=savedSubmissionAt(w);
    if (!intent || at===null || intent.at!==at || submissionInFlight(wallet)) return;
    try {
      const r=await readCase(w,key,"finalized");
      if (r && sameSession(w) && savedCase(w)?.equals(key) && pendingSubmission(wallet)?.at===at && !submissionInFlight(wallet))
        acknowledgePendingSubmission(wallet,intent.at);
    } catch { /* keep the shared record for explicit review */ }
  }
  async function readSpinState(w:PublicKey){
    const state=await account(connection,'games','spinState',pda(GAMES,'spin',w.toBuffer()),true);
    if(state&&!state.wallet.equals(w))throw Error('Case state wallet mismatch');
    return state;
  }
  async function readEligibility(w: PublicKey | null, commitment: "confirmed" | "finalized" = "confirmed", display=false) {
    const programs = await checked(connection);
    const keys = [pda(GAMES,"config"),SYSVAR_CLOCK_PUBKEY];
    if (w) keys.push(pda(GAMES,"spin",w.toBuffer()),pda(CORE,"player",w.toBuffer()));
    if(display)keys.push(pda(GAMES,"bank",Buffer.from([0])));
    const values = await connection.getMultipleAccountsInfo(keys,commitment);
    const g = decode(programs.games,"gamesConfig",values[0]);
    const now = readCaseClock(values[1]);
    const state = w ? decode(programs.games,"spinState",values[2],true) : null;
    const player = w ? decode(programs.core,"player",values[3],true) : null;
    if (w && ((state && !state.wallet.equals(w)) || (player && !player.wallet.equals(w)))) throw Error("Case wallet mismatch");
    const total = asBig(player?.lifetimeUsdMicros??0);
    const pending = state && !state.pending.equals(EMPTY) ? state.pending as PublicKey : null;
    const next = asBig(state?.nextEligible??0);
    const paused = !!(g.paused || (g.pausedMask&4));
    const minimum = asBig(g.minCaseXpMicros);
    const dailySettlementDay = player ? asBig(player.dailySettlementDay) : 0n;
    const dailyWagerLamports = player ? asBig(player.dailyWagerLamports) : 0n;
    const minimumDailyLamports = asBig(g.minCaseDailyLamports);
    let balance=0n;
    if(display){
      const bank=values.at(-1);
      if(!bank||decode(programs.games,'bank',bank).kind!==0)throw Error('Bank mismatch');
      balance=BigInt(Math.max(0,bank.lamports-await displayRent(connection,bank.data.length)));
    }
    return { g, now, state, total, pending, next, paused, minimum, dailySettlementDay, dailyWagerLamports, minimumDailyLamports, balance };
  }
  function loadPreview(): Promise<void> {
    if (!sessionActive() || caseLock.current || modeRef.current !== "SLOW" || document.hidden) return Promise.resolve();
    if (previewInFlight.current) return previewInFlight.current;
    const seq=++previewSeq.current;
    const current=()=>sessionActive()&&seq===previewSeq.current&&!caseLock.current&&modeRef.current==="SLOW";
    setLoading(true);
    const task=(async()=>{
      try {
        // Read eligibility and the Clock in one confirmed account batch.
        const elig=await readEligibility(publicKey,"confirmed",true);
        const {balance}=elig;
        if(!current())return;
        const {g,now,pending,next,paused,total,minimum}=elig;
        const cfg:SpinConfig={owner:g.admin.toBase58(),xp_program:CORE.toBase58(),paused,cooldown_ms:(asBig(g.spinCooldown)*1000n).toString(),tiers_bps:g.caseTiers.map(String),base_weights:g.baseWeights.map(Number),boost_per_level:g.boostWeights.map(Number),max_weights:g.maxWeights.map(Number),min_payout_lamports:'0',max_payout_lamports:'0'};
        const pendingKey=pending??(publicKey?savedCase(publicKey):null);
        const pendingRound=pendingKey&&publicKey?await readCase(publicKey,pendingKey):null;
        if(!current())return;
        // A missing account is not a failed transaction. Keep the recovery
        // reference until a result/cancellation or explicit safe review.
        if (pending && publicKey) saveCase(publicKey,pending);
        const level=pendingRound?.level??caseLevel(total);
        const weights=pendingRound?{...cfg,base_weights:pendingRound.baseWeights.map(Number),boost_per_level:pendingRound.boostWeights.map(Number),max_weights:pendingRound.maxWeights.map(Number),tiers_bps:pendingRound.caseTiers.map(String)}:cfg;
        const {chancePct}=computeWeightsAndChances(weights,level);
        const tiers:TierRow[]=([0,1,2,3,4] as const).map(tier=>({tier,label:'',rewardLamports:((balance*BigInt(weights.tiers_bps[tier]))/10000n).toString(),chancePct:chancePct[tier]}));
        const browserNow=Date.now();
        const cooldown=next>now?Number((next-now)*1000n):0;
        const eligibilityReason=caseEligibility({...elig, pending:!!pendingKey,totalMicros:total,minimumMicros:minimum,nextEligible:0n});
        let dailyWager: bigint | undefined;
        try { dailyWager=caseDailyWager(elig); } catch { /* Fail closed; pending cases remain recoverable. */ }
        const canOpen=!!publicKey&&!eligibilityReason;
        previewErrorShown.current=false;
        setPreviewAt(browserNow);setNowMs(browserNow);
        setConfig(cfg);setPreview({can_spin:canOpen,minimum_daily_lamports:dailyWager===undefined?undefined:elig.minimumDailyLamports.toString(),daily_wager_lamports:dailyWager?.toString(),eligibility_reason:eligibilityReason??undefined,pending:!!pendingKey,next_spin_ts_ms:cooldown?browserNow+cooldown:undefined,tiers,level,balance_lamports:balance.toString(),cooldown_ms:Number(cfg.cooldown_ms)});
      } catch(e:any) { if(current()) {
        if(openRef.current&&!previewErrorShown.current){previewErrorShown.current=true;notify.error(e?.message||'Failed to load Daily Case');}
        setPreviewAt(0);
        setPreview(p=>({...p,can_spin:false,pending:p.pending||!!(publicKey&&savedCase(publicKey))}));
      }} finally { if(current())setLoading(false); }
    })();
    previewInFlight.current=task;
    void task.finally(()=>{if(previewInFlight.current===task)previewInFlight.current=null;});
    return task;
  }
  useEffect(() => {
    if (!isOpen) return;
    previewErrorShown.current=false;
    let stopped=false,running=false,dirty=false,lastStart=0;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const update=async()=>{
      if(stopped||document.hidden)return;
      if(running){dirty=true;return;}
      clearTimeout(timer);
      const wait=1500-(Date.now()-lastStart);
      if(wait>0){timer=setTimeout(()=>void update(),wait);return;}
      running=true;dirty=false;lastStart=Date.now();
      try{await loadPreview();}finally{running=false;if(!stopped)timer=setTimeout(()=>void update(),dirty?300:12000);}
    };
    const visible=()=>{if(!document.hidden){setNowMs(Date.now());void update();}};
    const keys=[pda(GAMES,"config"),pda(GAMES,"bank",Buffer.from([0]))];
    if(publicKey)keys.push(pda(GAMES,"spin",publicKey.toBuffer()),pda(CORE,"player",publicKey.toBuffer()));
    const unwatch=watchDisplayAccounts(connection,keys,()=>void update());
    void update();
    document.addEventListener("visibilitychange",visible);window.addEventListener("online",visible);
    return ()=>{stopped=true;clearTimeout(timer);unwatch();document.removeEventListener("visibilitychange",visible);window.removeEventListener("online",visible);previewSeq.current++;previewInFlight.current=null;};
  },[isOpen,walletAddress,spinProgramId,connection,mode]);

  // Global biggest settled case in the rolling 24-hour window (on-chain data only).
  const [lastCase, setLastCase] = useState<{ id: string; wallet: string; amount: string; tier: number; level: number; name: string; avatar: string; paid: boolean } | null>(null);
  const [lastCaseStatus, setLastCaseStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const [lastCaseProfile, setLastCaseProfile] = useState<typeof lastCase>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const rulesMenuRef = useRef<HTMLDivElement>(null);
  const rulesButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!rulesOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rulesMenuRef.current?.contains(event.target)) setRulesOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setRulesOpen(false);
        rulesButtonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [rulesOpen]);
  useEffect(() => {
    if (!isOpen) { setLastCaseProfile(null); return; }
    let cancelled = false, busy = false;
    let lastHead: string | undefined;
    let lastId = "";
    let profileAt = 0;
    let candidates: CaseCandidate[] = [];
    let clockAnchor: { unix: bigint; monotonicMs: number } | null = null;
    let refreshClock = true;
    setLastCase(null);
    setLastCaseStatus("loading");
    setLastCaseProfile(null);
    const revealing = () => caseLock.current || modeRef.current === "SPIN";
    // Anchor the rolling window to the same Solana Clock sysvar used by
    // settle_case, rather than trusting the browser's wall-clock setting.
    const chainNow = () => clockAnchor
      ? clockAnchor.unix + BigInt(Math.floor(Math.max(0, performance.now() - clockAnchor.monotonicMs) / 1000))
      : null;
    const candidateView = (c: CaseCandidate) => ({
      id: c.id, wallet: c.wallet,
      amount: `${c.prize / LAMPORTS}.${(c.prize % LAMPORTS).toString().padStart(9, "0")}`.replace(/0+$/, "").replace(/\.$/, ""),
      tier: c.tier, level: c.level, name: "Player", avatar: "", paid: c.paid,
    });
    const choose = () => {
      const now = chainNow();
      return now === null ? null : selectBiggestCase(candidates, now);
    };
    const updateCachedView = (best: CaseCandidate | null) => {
      if (!best) {
        lastId = "";
        setLastCase(null);
      } else {
        const next = candidateView(best);
        setLastCase(current => current?.id === best.id
          ? (current.paid === best.paid ? current : { ...current, paid: best.paid })
          : next);
        if (lastId !== best.id) lastId = ""; // retry on-chain profile reads after an outage
      }
    };
    const refresh = async () => {
      if (cancelled || busy || document.hidden || revealing()) return;
      busy = true;
      try {
        await assertMainnet(connection);
        // Preserve the existing lightweight polling scheme: read one bank
        // cursor, scan retained case accounts only on open or a cursor change.
        const bank = await account(connection, "games", "bank", pda(GAMES, "bank", Buffer.from([0])));
        if (bank.kind !== 0 || bank.nextCaseToSettle == null) throw Error("Case bank unavailable");
        const head = asBig(bank.nextCaseToSettle).toString();
        if (cancelled || revealing()) return;
        const scanNeeded = head !== lastHead;
        const clockNeeded = refreshClock || !clockAnchor || scanNeeded ||
          performance.now() - clockAnchor.monotonicMs >= BIGGEST_CASE_CLOCK_REFRESH_MS;
        const [rows, clock] = await Promise.all([
          scanNeeded ? listRounds(connection, 2) : Promise.resolve(null),
          clockNeeded ? connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed") : Promise.resolve(null),
        ]);
        if (cancelled || revealing()) return;
        if (clockNeeded) {
          if (!clock || clock.data.byteLength !== 40 ||
              clock.owner.toBase58() !== "Sysvar1111111111111111111111111111111111111") {
            throw Error("Solana Clock unavailable");
          }
          const unix = new DataView(clock.data.buffer, clock.data.byteOffset, clock.data.byteLength).getBigInt64(32, true);
          if (unix <= 0n) throw Error("Invalid Solana Clock");
          clockAnchor = { unix, monotonicMs: performance.now() };
          refreshClock = false;
        }
        if (scanNeeded) {
          if (!rows) throw Error("Case history unavailable");
          // Retained rounds cannot be closed within seven days of settlement
          // under the current contract, so this covers the entire last 24h.
          candidates = rows.filter(({account:r,publicKey:key}) =>
            r.kind === 2 && r.state === 2 && r.creator.equals(r.winner) &&
            r.entries[0]?.wallet.equals(r.creator) && roundKey(2,r.creator,r.nonce).equals(key) &&
            Number.isInteger(r.outcome) && r.outcome >= 0 && r.outcome <= 4 &&
            asBig(r.prize) >= 0n && asBig(r.settledAt) > 0n
          ).map(({account:r,publicKey:key}) => ({
            id:key.toBase58(), wallet:r.creator.toBase58(), prize:asBig(r.prize),
            settledAt:asBig(r.settledAt), sequence:asBig(r.caseSequence),
            tier:r.outcome as number, level:parseLevel(r.level), paid:!!r.entries[0].claimed,
          }));
          lastHead = head;
        }
        // Re-evaluate even when no new case has opened, so old leaders expire.
        const now = chainNow();
        if (now !== null) candidates = candidates.filter(c => c.settledAt > now - BIGGEST_CASE_WINDOW_SECONDS);
        const best = choose();
        // A payout claim does not move the bank's settlement cursor.
        if (best && !best.paid && best.prize > 0n && !scanNeeded) {
          const r = await readCase(new PublicKey(best.wallet),new PublicKey(best.id));
          if (cancelled || revealing()) return;
          if (r?.state === 2 && asBig(r.prize) === best.prize) best.paid=!!r.entries[0].claimed;
        }
        updateCachedView(best);
        setLastCaseStatus("ready");
        if (best && (best.id !== lastId || performance.now() - profileAt > 300_000)) {
          const next = candidateView(best);
          try {
            const wallet = new PublicKey(best.wallet);
            const player = await account(connection,"core","player",pda(CORE,"player",wallet.toBuffer()),true);
            if (player && !player.wallet.equals(wallet)) throw Error("Profile wallet mismatch");
            if (cancelled || revealing() || choose()?.id !== best.id) return;
            setLastCase({...next, name:normalizeUsername(player?.username) || "Player", avatar:normalizePfpUrl(player?.url), level:player ? caseLevel(asBig(player.lifetimeUsdMicros)) : next.level});
            lastId = best.id;profileAt=performance.now();
          } catch { /* Keep the result; retry the optional profile separately. */ }
        }
      } catch {
        if (!cancelled && !revealing()) {
          // Never present expired data as today's record. An RPC outage is
          // explicitly marked as cached/unavailable rather than a fresh result.
          updateCachedView(choose());
          setLastCaseStatus("unavailable");
          refreshClock = true;
        }
      } finally { busy = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 20_000);
    const visible = () => { if (!document.hidden) { refreshClock = true; void refresh(); } };
    document.addEventListener("visibilitychange", visible);
    return () => { cancelled = true; window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [isOpen, connection]);

  const tiersForWheel = preview.tiers?.length ? preview.tiers : fallbackTiers;

  const tiersForList = useMemo(() => {
    const arr = [...tiersForWheel];
    arr.sort((a, b) => (b.tier as number) - (a.tier as number));
    return arr;
  }, [tiersForWheel]);

  async function onSpin(resumeOnly = false) {
    if(!publicKey||caseLock.current||reviewBusy||modeRef.current!=="SLOW"||!isOpen||!sessionActive())return;
    const w=publicKey;caseLock.current=true;autoResumed.current=true;previewSeq.current++;
    setLoading(false);setSpinning(true);setRecoveryReview(false);
    let key:PublicKey|null=null;
    let invokedWallet=false;
    let submissionError="";
    try {
      // Recovery needs no fresh config, price feed or wallet signature.
      const state=await readSpinState(w);
      if(!sameSession(w))return;
      key=state&&!state.pending.equals(EMPTY)?state.pending:savedCase(w);
      if(!key){
        if(resumeOnly)return;
        if(!dailyCaseEnabled)throw Error("New Daily Case openings are temporarily unavailable.");
        if(!casePreviewFresh(previewAt,Date.now()))throw Error("Daily Case availability is being refreshed. Try again shortly.");
        if(pendingSubmission(walletAddress)||submissionInFlight(walletAddress))throw Error("A previous wallet transaction needs review.");
        const eligibility=await readEligibility(w);
        if(!sameSession(w))return;
        if(eligibility.pending){key=eligibility.pending;}
        else {
          const reason=caseEligibility({...eligibility,pending:false,totalMicros:eligibility.total,minimumMicros:eligibility.minimum,nextEligible:eligibility.next});
          if(reason)throw Error(reason);
          setCasePhase("approval");
          const tx=await buildCase(connection,w);
          const ix=tx.instructions.find(i=>i.programId.equals(GAMES));
          if(!ix||ix.keys.length!==8||!ix.keys[0].pubkey.equals(w)||!ix.keys[3].pubkey.equals(pda(GAMES,"spin",w.toBuffer())))throw Error("Invalid case instruction");
          const expected=ix.keys[5].pubkey;
          key=expected;
          if(!sameSession(w))return;
          try {
            await sendChecked(connection,w,tx,(transaction,c,options)=>{
              if(!sameSession(w)||c!==connection)throw new WalletContextChangedError("Wallet changed. Open the case with your current wallet.");
              saveIntent(w,expected,transaction.lastValidBlockHeight);invokedWallet=true;
              return sendTransaction(transaction,c,options);
            });
            if(sameSession(w)){notify.success("Daily Case transaction confirmed. Waiting for result.");wheelFeedback("uiSuccess");}
          } catch(e:any) {
            const message=e?.message||"Daily Case transaction failed";
            // The shared guard, not a broad error-message regex, decides if
            // broadcast/confirmation is uncertain. It retains that intent.
            if(!invokedWallet||(!(e instanceof SubmissionUncertainError)&&!pendingSubmission(w.toBase58()))){
              if(invokedWallet)clearMatchingCase(w,expected);
              throw Error(message);
            }
            submissionError=message;
          }
        }
      }
      if(!key||!sameSession(w))return;
      saveCase(w,key);
      setCasePhase("waiting");setPreview(p=>({...p,pending:true,can_spin:false}));
      const deadline=Date.now()+RESULT_POLL_MAX_MS;
      let failures=0;
      while(sameSession(w)&&Date.now()<deadline){
        if(document.hidden){await waitPoll(5000);continue;}
        let r:Awaited<ReturnType<typeof readCase>>;
        try{r=await readCase(w,key);failures=0;}catch(e:any){
          if(/owner or round identity mismatch/i.test(e?.message||""))throw e;
          failures++;await waitPoll(Math.min(10_000,RESULT_POLL_MS*2**Math.min(2,failures)));continue;
        }
        if(!sameSession(w))return;
        if(r){
          if(r.state===3){clearMatchingCase(w,key);invalidateRounds(connection,2);setPreview(p=>({...p,pending:false}));throw Error("Case cancelled on-chain. You can open again when eligible.");}
          if(r.state===2){
            if(!r.winner.equals(w))throw Error("Invalid settled case winner");
            const tier=r.outcome as 0|1|2|3|4;
            const prize=asBig(r.prize);
            if(![0,1,2,3,4].includes(tier)||prize<0n)throw Error("Invalid case outcome");
            const settledBalance=asBig(r.caseBalanceBefore);
            const weights={base_weights:r.baseWeights.map(Number),boost_per_level:r.boostWeights.map(Number),max_weights:r.maxWeights.map(Number)} as SpinConfig;
            const {chancePct}=computeWeightsAndChances(weights,r.level);
            const actual:TierRow[]=([0,1,2,3,4] as const).map(t=>({tier:t,label:"",rewardLamports:(t===tier?prize:settledBalance*BigInt(r.caseTiers[t])/10000n).toString(),chancePct:chancePct[t]}));
            // A reserved prize is a valid result, not proof of payment.
            await resolveLinkedIntent(w,key);
            if(!sameSession(w))return;
            resultRound.current={wallet:w,key};
            setPayoutPending(prize>0n&&!r.entries[0].claimed);
            invalidateRounds(connection,2);setPreview(p=>({...p,pending:true,can_spin:false,tiers:actual,level:r.level}));
            startSpinAnimation(actual,tier);return;
          }
          if(r.state!==0&&r.state!==1)throw Error("Unexpected case status");
        }
        await waitPoll(RESULT_POLL_MS);
      }
      if(sameSession(w)&&openRef.current){setRecoveryReview(true);notify.error(submissionError||"Still waiting for the keeper or randomness. Resume your saved case without signing again.",{duration:8000});}
    }catch(e:any){if(sameSession(w)){
      if(savedCase(w))setRecoveryReview(true);
      if(openRef.current)notify.error(e?.message||"Daily Case failed");
      if(!resumeOnly)wheelFeedback("uiError");
    }}
    finally{caseLock.current=false;if(sameSession(w)){setCasePhase("idle");setSpinning(false);if(modeRef.current==="SLOW")void loadPreview();}}
  }
  // Explicit recovery is read-only. Only a finalized absence after expiration
  // can release a stale local reference, and never while a wallet prompt is active.
  async function reviewCase(discard=false) {
    if(!publicKey||caseLock.current||reviewBusy||!sessionActive())return;
    const w=publicKey;caseLock.current=true;setReviewBusy(true);previewSeq.current++;setLoading(false);
    try{
      if(submissionInFlight(walletAddress))throw Error("A wallet transaction is still in progress.");
      const status=await checkPendingSubmission(connection,walletAddress);
      if(!sameSession(w))return;
      const state=await readSpinState(w);
      const key=state&&!state.pending.equals(EMPTY)?state.pending:savedCase(w);
      if(!sameSession(w))return;
      if(key){
        const r=await readCase(w,key);
        if(!sameSession(w))return;
        if(r||state&&!state.pending.equals(EMPTY)){
          saveCase(w,key);
          if(r)await resolveLinkedIntent(w,key);
          if(!sameSession(w))return;
          setPreview(p=>({...p,pending:true}));setRecoveryReview(false);
          notify.success("Case found. Select Resume to recover the result.");
          return;
        }
        if(!discard){setRecoveryReview(true);notify.error("The case is not visible on-chain yet. Check wallet history before clearing a saved request.");return;}
        const expiry=savedExpiry(w);
        const intentAt=savedSubmissionAt(w);
        const programs=await checked(connection);
        const [values,height]=await Promise.all([
          connection.getMultipleAccountsInfo([pda(GAMES,"spin",w.toBuffer()),key],"finalized"),
          connection.getBlockHeight("finalized")
        ]);
        const finalizedState=decode(programs.games,"spinState",values[0],true);
        if(finalizedState&&!finalizedState.wallet.equals(w))throw Error("Case state wallet mismatch.");
        if(!sameSession(w)||!savedCase(w)?.equals(key))return;
        if(!canDiscardCaseReference({hasRound:!!values[1],chainPending:!!finalizedState&&!finalizedState.pending.equals(EMPTY),expiry,finalizedHeight:height,submissionInFlight:submissionInFlight(walletAddress)}))throw Error("The case may still be active. Wait and check again.");
        const shared=pendingSubmission(walletAddress);
        if(shared&&(shared.at!==intentAt||shared.signature!==null&&status==="pending"))throw Error("Another or unresolved signed transaction needs review first.");
        if(!window.confirm("Only clear this local case reference after checking wallet history. This cannot cancel a blockchain transaction or recover an old result. Continue?"))return;
        if(!sameSession(w)||!savedCase(w)?.equals(key)||submissionInFlight(walletAddress))return;
        // A legacy reference without expiry is never auto-cleared. If a
        // shared wallet intent exists, only release the linked expired intent.
        if(shared){
          if(expiry===null||pendingSubmission(walletAddress)?.at!==shared.at)throw Error("Wallet submission cannot be safely released here.");
          acknowledgePendingSubmission(walletAddress);
        }
        clearMatchingCase(w,key);setRecoveryReview(false);setPreview(p=>({...p,pending:false,can_spin:false}));
        notify.success("Local case reference cleared. Eligibility will be checked again.");
      }else if(status==="pending"){
        notify.error("Wallet transaction status is still unknown. Review wallet history and use Jackpot's transaction recovery if necessary.");
      }else notify.success(status==="failed"?"Previous transaction failed.":status==="confirmed"?"Previous transaction confirmed.":"No pending transaction found.");
    }catch(e:any){if(sameSession(w))notify.error(e?.message||"Unable to check case status.");}
    finally{caseLock.current=false;if(sameSession(w)){setReviewBusy(false);void loadPreview();}}
  }
  useEffect(()=>{
    if(isOpen&&publicKey&&preview.pending&&!caseLock.current&&!autoResumed.current&&modeRef.current==="SLOW"&&!document.hidden)void onSpin(true);
  },[isOpen,preview.pending,walletAddress,connection,mode,nowMs]);

  const canSpin = isLoggedIn && mode==="SLOW" && !spinning && !reviewBusy &&
    (preview.pending || (dailyCaseEnabled && !loading && !unresolved && !sharedInFlight && casePreviewFresh(previewAt,nowMs) && preview.can_spin && leftMs===0));

  const lastCaseColor = tierAccent(lastCase?.tier ?? 0).c;
  const lastCasePill = (
    <section className="spnLastCase" aria-label={lastCaseStatus === "unavailable" ? "Cached biggest case in the last 24 hours" : "Biggest case in the last 24 hours"}
      style={{
        "--case-color": lastCaseColor,
        "--case-glow": hexToRgba(lastCaseColor, lastCase ? .24 : .08),
        "--case-border": hexToRgba(lastCaseColor, lastCase ? .50 : .22),
        "--case-tint": hexToRgba(lastCaseColor, lastCase ? .16 : .04),
      } as CSSProperties}>
      <span className="spnLastCaseHistory" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 3h8v5a4 4 0 0 1-8 0V3ZM8 5H4v3a4 4 0 0 0 4 4m8-7h4v3a4 4 0 0 1-4 4M12 12v5m-5 4h10l-1-4H8l-1 4Z" />
        </svg>
      </span>
      {lastCase ? (
        <>
          <button className="spnLastCaseAvatar" type="button"
            aria-label={`View ${lastCase.name} profile`}
            onClick={() => { playWheelClick(); setLastCaseProfile(lastCase); }}
            style={{ borderColor: hexToRgba(levelHexColor(lastCase.level), .5) }}>
            <img src={lastCase.avatar || DripzImg} alt="" referrerPolicy="no-referrer" draggable={false}
              onError={e => { if (e.currentTarget.getAttribute("src") !== DripzImg) e.currentTarget.src = DripzImg; }} />
            <span className="spnLastCaseLevel" style={{ ...levelBadgeStyle(lastCase.level), backgroundColor: "#151827" }}>Lvl {lastCase.level}</span>
          </button>
          <div className="spnLastCaseIdentity">
            {lastCaseStatus === "unavailable" && <span className="spnLastCaseWindow">Cached</span>}
            {lastCase.amount !== "0" && !lastCase.paid && <span className="spnLastCaseWindow">Payout pending</span>}
            <span className="spnLastCaseName">{lastCase.name}</span>
          </div>
          <div className="spnLastCasePrize"
            aria-label={`Reward: ${lastCase.amount} SOL${lastCase.paid || lastCase.amount === "0" ? "" : " · payout pending"}`}>
            <div><img src={SOLANA_SRC} alt="" /><span>{formatLastCaseAmount(lastCase.amount)}</span></div>
          </div>
          <img className="spnLastCaseArt" src={dailyTierArt(lastCase.tier)} alt="" draggable={false}
            onError={event => { event.currentTarget.style.visibility = "hidden"; }} />
        </>
      ) : (
        <span className="spnLastCaseEmpty">
          {lastCaseStatus === "loading" ? "Loading…" : lastCaseStatus === "unavailable" ? "24h results unavailable" : "No cases in the last 24h"}
        </span>
      )}
    </section>
  );

  const caseButtonStatus = !isLoggedIn ? "Connect your wallet to open a case." :
    casePhase === "approval" ? "Confirm the request in your wallet." :
    mode === "SPIN" ? "Opening case…" :
    spinning || preview.pending ? "Your pending case can be recovered without signing again." :
    unresolved ? "A previous wallet transaction needs review." :
    !dailyCaseEnabled ? "New case openings are temporarily unavailable." :
    !casePreviewFresh(previewAt,nowMs) ? "Case availability is being refreshed." :
    previewErrorShown.current ? "Case availability could not be refreshed." :
    !config || loading ? "Checking availability…" :
    config.paused ? "Daily Case is paused." :
    countdownLabel ? `Ready in ${countdownLabel}` :
    canSpin ? "Ready to open." : preview.eligibility_reason || "Not eligible yet.";

  const headerRight = (
    <div className="dailyCaseRulesAnchor" ref={rulesMenuRef}>
      <button ref={rulesButtonRef} type="button" className="dailyCaseRulesButton" aria-label="Daily Case rules"
        aria-expanded={rulesOpen} aria-controls={rulesOpen ? "daily-case-rules" : undefined}
        onClick={() => { playWheelClick(); setRulesOpen(open => !open); }}>
        ?
      </button>
      {rulesOpen && (
        <div className="dailyCaseRulesDropdown" id="daily-case-rules">
          <span className="dailyCaseRulesLabel">Daily Case eligibility</span>
          {casePreviewFresh(previewAt,nowMs) && preview.minimum_daily_lamports !== undefined && (
            <>
              <span className="dailyCaseRulesLabel">Minimum settled wagers today</span>
              <span className="dailyCaseRulesAmount">{formatChainAmount(BigInt(preview.minimum_daily_lamports),9)} SOL</span>
              {isLoggedIn && <span className="dailyCaseRulesNote">Credited today: {formatChainAmount(BigInt(preview.daily_wager_lamports ?? "0"),9)} SOL</span>}
              <span className="dailyCaseRulesNote">Daily eligibility resets at 00:00 UTC. The case cooldown still applies.</span>
            </>
          )}
          <span className="dailyCaseRulesNote">{dailyCaseEnabled ? "Open when the contract eligibility and cooldown requirements are met. Rewards depend on the case outcome and available pool." : "New openings are temporarily unavailable. Existing cases can still be recovered."}</span>
        </div>
      )}
    </div>
  );

  return (
    <>
      <style>{`
        @keyframes dripzPulse {
          0%   { transform: scale(1);   opacity: 1; box-shadow: 0 0 0 0 rgba(124,58,237,0.45); }
          70%  { transform: scale(1);   opacity: 1; box-shadow: 0 0 0 10px rgba(124,58,237,0.00); }
          100% { transform: scale(1);   opacity: 1; box-shadow: 0 0 0 0 rgba(124,58,237,0.00); }
        }

        @keyframes spinSlowMarquee {
          from { transform: translate3d(calc(var(--spinMarqueeDist) * -1),0,0); }
          to   { transform: translate3d(calc(var(--spinMarqueeDist) * -2),0,0); }
        }

        /* ✅ iOS/mobile flicker hardening */
        .dailyCaseRecovery{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;color:#c6c3e2;font-size:12px;margin:6px auto 0;}
        .dailyCaseRecovery button{font:inherit;color:#e4dcff;background:#ffffff0c;border:1px solid #ffffff20;border-radius:999px;padding:5px 10px;cursor:pointer;}
        .dailyCaseRecovery button:disabled{opacity:.5;cursor:default;}
        .dailyCaseRecovery button:focus-visible{outline:2px solid #bb9bff;outline-offset:2px;}
        .spnWheelWrap,
        .spnWheelReelWrap,
        .spnWheelReel,
        .spnWheelItem,
        .spnTierMeta,
        .spnTierSub,
        .spnToken,
        .spnTokenIcon,
        .spnAmt{
          -webkit-transform: translateZ(0);
          transform: translateZ(0);
          -webkit-backface-visibility: hidden;
          backface-visibility: hidden;
        }
        .spnWheelWrap{
          isolation: isolate;
          perspective: 1000px;
          -webkit-perspective: 1000px;
          transform: translateZ(0);
          -webkit-transform: translateZ(0);

          /* ✅ IMPORTANT: iOS Safari paint-bug fix (prevents tiles vanishing after transform settle) */
          -webkit-mask-image: -webkit-radial-gradient(white, black);
          contain: paint;
        }

        /* ✅ IMPORTANT: allow hit glow to render full (contain/paint clips box-shadows on some mobile browsers) */
        .spnWheelReelWrap,
        .spnWheelReel{
          overflow: visible;
          contain: none;
        }

        .spnWheelReel{
          will-change: transform;
          transform-style: flat;
          -webkit-transform-style: flat;

          /* ✅ IMPORTANT: avoid iOS flex-gap + transform “disappearing tiles” bug */
          display: inline-flex;
          flex-wrap: nowrap;
          white-space: nowrap;
        }

        .spnWheelOuter{ width:100%; }
        .spnWheelHeader{
          width: 100%;
          display:flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          margin-bottom: 8px;
        }
        .spnWheelTitleLeft, .spnWheelTitleRight{
          font-size: 12px;
          font-weight: 950;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: rgba(207,200,255,0.92);
          opacity: 0.92;
        }

        .spnHeaderRightWrap{
          display:flex;
          align-items:center;
          justify-content:flex-end;
          gap: 10px;
          min-width: 0;
        }
        .spnHeaderRightBlocked{
          visibility: hidden;
          white-space: nowrap;
        }
        .spnHeaderRightActual{
          white-space: nowrap;
        }

        .spnWheelWrap{
          width: 100%;
          height: 170px;
          min-height: 170px;
          border-radius: 18px;
          border: 1px solid rgba(149, 122, 255, 0.25);
          background: rgba(103, 65, 255, 0.05);
          position: relative;
          overflow: hidden;
          box-sizing: border-box;
        }

        .spnWheelWatermark{
          position:absolute;
          inset: 0;
          background-image: ${dailyImage(DAILY_ART.wheel)};
          background-repeat: no-repeat;
          background-position: center;
          background-size: 100% 100%;
          opacity: 0.10;
          pointer-events: none;
          z-index: 0;
        }
        @media (max-width: 520px){
          .spnWheelWrap{ height: 160px; min-height: 160px; }
          .spnWheelWatermark{ background-size: 100% 100%; opacity: 0.09; }
        }

        .spnWheelMarkerArrow{
          position:absolute;
          top: 2px;
          left:50%;
          transform: translateX(-50%) translateZ(0);
          width:0; height:0;
          border-left: 14px solid transparent;
          border-right: 14px solid transparent;
          border-top: 22px solid rgba(149, 122, 255, 0.52);
          filter:
            drop-shadow(0 0 0.8px rgba(255,255,255,0.28))
            drop-shadow(0 2px 10px rgba(149,122,255,0.18))
            drop-shadow(0 0 16px rgba(149,122,255,0.12));
          z-index: 6;
          pointer-events:none;
        }
        .spnWheelMarkerArrow::before{
          content:"";
          position:absolute;
          left:50%;
          top:-18px;
          transform: translateX(-54%);
          width:0; height:0;
          border-left: 12px solid transparent;
          border-right: 12px solid transparent;
          border-top: 18px solid rgba(255,255,255,0.14);
          opacity: 0.75;
          pointer-events:none;
        }

        .spnWheelReelWrap{
          position:absolute;
          left:${WHEEL_PAD_LEFT}px;
          right: 0;
          top: 50%;
          transform: translateY(-50%) translateZ(0);
          height: 128px; /* ✅ more headroom so hit glow/scale isn't clipped */
          display:flex;
          align-items:center;
          pointer-events:none;
          z-index: 2;
        }

        /* ✅ IMPORTANT: remove flex-gap on the moving reel (iOS paint bug)
           We space tiles using margin-right instead, which keeps math identical (STEP = ITEM_W + WHEEL_GAP). */
        .spnWheelReel{
          align-items:center;
          pointer-events:auto;
          gap: 0px; /* (do not use) */
        }

        .spnWheelItem{
          width:${WHEEL_ITEM_W}px;
          height: 104px;
          border-radius: 16px;
          border: 1px solid var(--tierB, rgba(149,122,255,0.22));
          background:
            linear-gradient(180deg, rgba(2,6,23,0.30), rgba(2,6,23,0.76)),
            radial-gradient(260px 160px at 50% 20%, var(--tierBg, rgba(103,65,255,0.10)), rgba(0,0,0,0) 66%);
          display:flex;
          align-items:flex-end;
          justify-content:center;
          padding: 12px 14px;
          box-sizing: border-box;
          position: relative;
          overflow: hidden;
          text-align: center;

          /* ✅ ensure tiles never shrink/collapse on mobile flex layout */
          flex: 0 0 auto;

          /* ✅ spacing (replaces flex gap) */
          margin-right: ${WHEEL_GAP}px;

          transform: translateZ(0) scale(1);
          -webkit-transform: translateZ(0) scale(1);
          transform-origin: center center;

          transition:
            transform 220ms cubic-bezier(0.18, 0.95, 0.2, 1),
            box-shadow 220ms ease,
            border-color 220ms ease,
            filter 220ms ease;
        }

        .spnWheelItem::before{
          content:"";
          position:absolute;
          inset: 0;
          background-image: var(--tierImg);
          background-repeat: no-repeat;
          background-position: center 43%;
          background-size: 118px auto;
          opacity: 0.9;
          filter: none;
          pointer-events:none;
          z-index: 0;
          transform: translateZ(0);
          -webkit-transform: translateZ(0);
        }

        .spnWheelItem::after{
          content:"";
          position:absolute;
          inset:0;
          background:
            radial-gradient(240px 150px at 50% 22%, rgba(255,255,255,0.10), rgba(0,0,0,0) 44%),
            linear-gradient(180deg, rgba(0,0,0,0.04) 0%, rgba(0,0,0,0.10) 48%, rgba(0,0,0,0.76) 100%),
            radial-gradient(260px 160px at 18% 22%, var(--tierBg, rgba(103,65,255,0.10)), rgba(0,0,0,0) 66%);
          pointer-events:none;
          z-index: 1;
        }
        .spnWheelItem > *{ position: relative; z-index: 3; }

        /* ✅ Performance mode while the reel is moving.
           Case images, drop shadows, and glass blur are expensive across a long transformed strip,
           especially on mobile. We simplify only during motion, then restore full visuals when stopped. */
        .spnWheelWrapMoving .spnWheelWatermark{
          opacity: 0.06;
        }

        .spnWheelWrapMoving .spnWheelItem{
          box-shadow: none !important;
          filter: none !important;
        }

        .spnWheelWrapMoving .spnWheelItem::before{
          opacity: 0.42;
          background-size: 92px auto;
          filter: none !important;
        }

        .spnWheelWrapMoving .spnWheelItem::after{
          background:
            linear-gradient(180deg, rgba(0,0,0,0.02) 0%, rgba(0,0,0,0.12) 48%, rgba(0,0,0,0.72) 100%),
            radial-gradient(220px 130px at 50% 22%, var(--tierBg, rgba(103,65,255,0.10)), rgba(0,0,0,0) 66%);
        }

        .spnWheelWrapMoving .spnTierEdgeGlow{
          box-shadow: inset 0 0 0 1px rgba(255,255,255,0.04);
        }

        .spnWheelWrapMoving .spnToken{
          backdrop-filter: none !important;
          -webkit-backdrop-filter: none !important;
          box-shadow: none !important;
          background: rgba(2,6,23,0.74);
        }

        .spnTierEdgeGlow{
          position:absolute;
          inset: -1px;
          border-radius: 16px;
          box-shadow: inset 0 0 0 1px rgba(255,255,255,0.06);
          pointer-events:none;
          z-index: 1;
        }

        /* ✅ landed tile expands and stays bigger */
        .spnWheelItemHit{
          z-index: 10;
          transform: translateZ(0) scale(1.14);
          -webkit-transform: translateZ(0) scale(1.14);
          border-color: rgba(255,255,255,0.42) !important;
          box-shadow:
            0 0 0 1px rgba(149,122,255,0.38),
            0 0 26px rgba(103,65,255,0.22),
            0 16px 32px rgba(0,0,0,0.32);
          filter: saturate(1.03);
          will-change: transform;
        }

/* ✅ Mobile Safari: avoid nested transforms on the winning tile (prevents other tiles disappearing) */
@media (max-width: 520px){
  .spnWheelItemHit{ transform: none !important; }
}

        .spnTierMeta{
          width: 100%;
          display:flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 8px;
        }

        .spnTierName{
          font-size: 13px;
          font-weight: 1000;
          color: #fff;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          max-width: 100%;
          line-height: 16px;
          height: 16px;
        }
        .spnTierNameHidden{ visibility: hidden; }

        .spnTierSub{
          display:flex;
          align-items:center;
          justify-content:center;
          width: 100%;
        }

        .spnToken{
          display:inline-flex;
          align-items:center;
          justify-content:center;
          gap: 8px;
          padding: 8px 10px;
          border-radius: 999px;
          border: 1px solid rgba(255,255,255,0.12);
          background: rgba(2,6,23,0.66);
          box-shadow: 0 10px 24px rgba(0,0,0,0.28), inset 0 1px 0 rgba(255,255,255,0.07);
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
        }

        .spnTokenIcon{
          width: 18px;
          height: 18px;
          border-radius: 999px;
          display:block;
          opacity: 0.98;
          box-shadow: 0 0 0 1px rgba(255,255,255,0.10);
          flex: 0 0 auto;
        }

        .spnAmt{
          font-size: 19px;
          font-weight: 1000;
          letter-spacing: 0.2px;
          color: rgba(255,255,255,0.98);
          font-variant-numeric: tabular-nums;
          line-height: 1;
        }

        @media (max-width: 520px){
          .spnWheelItem{ width: ${WHEEL_ITEM_W_MOBILE}px; height: 96px; }
          .spnWheelItem::before{ background-size: 104px auto; background-position: center 41%; }
          .spnWheelWrapMoving .spnWheelItem::before{ background-size: 82px auto; opacity: 0.36; }
          .spnTierName{ font-size: 12px; line-height: 14px; height: 14px; }
          .spnTokenIcon{ width: 17px; height: 17px; }
          .spnAmt{ font-size: 18px; }
          .spnToken{
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
          }
        }
        /* Daily Case 3D + compact square reward grid. */
        .spnWheelWrap { perspective:none; -webkit-perspective:none; }
        .spnWheelReel { width:max-content; }
        .spnWheelWrap[data-cylinder-ready="true"] .spnWheelReelWrap { opacity:0; }
        .spnCylinderLayer { position:absolute; inset:0; z-index:3; overflow:hidden; pointer-events:none; isolation:isolate; contain:layout paint; }
        .spnCylinderLayer .spnCylinderCard { position:absolute!important; margin:0!important; transform:var(--spn-cylinder-transform)!important; -webkit-transform:var(--spn-cylinder-transform)!important; transition:none!important; backface-visibility:hidden; }
        .spnWheelItem { width:138px; height:132px; border-radius:10px; padding:7px; background:linear-gradient(150deg,#222336,#0a0d18 80%); box-shadow:inset 0 1px 1px #ffffff25; }
        .spnWheelItem::before,.spnWheelWrapMoving .spnWheelItem::before { background-size:var(--tierArtSize,contain); background-position:center; opacity:.88; }
        .spnWheelItem::after,.spnWheelWrapMoving .spnWheelItem::after { background:linear-gradient(180deg,transparent 35%,#080b15e8 100%); }
        .spnWheelWatermark,.spnWheelWrapMoving .spnWheelWatermark { background-size:cover; opacity:${DAILY_ART.wheel === WHEEL_BG_SRC ? .12 : .65}; }
        .spnToken { border-radius:7px; padding:6px; gap:5px; }
        .spnAmt { font-size:14px; }
        .spnTokenIcon { width:15px; height:15px; }
        .spnTierNameHidden { display:none; }
        /* Responsive reward grid within the main page (not a fixed-height sidebar). */
        .spnRewardSpace { min-width:0; }
        .spnRewardGrid { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:12px; width:100%; margin:0 auto; }
        .spnRewardGrid > div { aspect-ratio:1; min-width:0; }
        @container dailycase (max-width:640px) {
          .spnRewardGrid { grid-template-columns:repeat(6,minmax(0,1fr)); gap:8px; }
          .spnRewardGrid > div { grid-column:span 2; }
          .spnRewardGrid > div:nth-child(4) { grid-column:2 / span 2; }
          .spnRewardGrid > div:nth-child(5) { grid-column:4 / span 2; }
        }
        @media(max-width:520px) {
          .spnRewardGrid { grid-template-columns:repeat(6,minmax(0,1fr)); gap:8px; }
          .spnRewardGrid > div { grid-column:span 2; }
          .spnRewardGrid > div:nth-child(4) { grid-column:2 / span 2; }
          .spnRewardGrid > div:nth-child(5) { grid-column:4 / span 2; }
        }
        .spnRewardAmount { font-size:clamp(10px, 2.9vw, 13px); overflow-wrap:anywhere; text-align:center; }
        .spnLastCase {
          position:relative; isolation:isolate; display:flex; align-items:center; gap:11px;
          min-width:0; max-width:100%; box-sizing:border-box; padding:9px 12px;
          border-radius:17px; border:1px solid var(--case-border);
          background:radial-gradient(ellipse at 95% 10%,var(--case-tint),transparent 78%),linear-gradient(155deg,#252537,#11131e 75%);
          box-shadow:inset 0 1px 0 #ffffff20, inset 0 0 20px var(--case-tint),0 0 18px var(--case-glow),0 7px 18px #0004;
          text-transform:none; letter-spacing:normal;
        }
        .spnLastCaseAvatar { position:relative; width:38px; height:38px; flex:0 0 38px; padding:2px; box-sizing:border-box; border:1px solid; border-radius:50%; background:#151827; cursor:pointer; overflow:visible; }
        .spnLastCaseAvatar > img { width:100%; height:100%; border-radius:50%; object-fit:cover; display:block; }
        .spnLastCaseLevel { position:absolute; top:-6px; right:-7px; font-size:8px; font-weight:900; line-height:12px; border-radius:999px; padding:0 4px; white-space:nowrap; }
        .spnLastCaseIdentity { display:flex; flex-direction:column; gap:3px; min-width:0; max-width:135px; }
        .spnLastCaseHistory { display:grid; place-items:center; flex:0 0 23px; width:23px; height:23px; color:var(--case-color); border-radius:50%; border:1px solid var(--case-border); background:var(--case-tint); box-shadow:inset 0 1px 0 #ffffff16; }
        .spnLastCaseHistory svg { width:14px; height:14px; display:block; }

        .spnLastCaseWindow { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:9px; line-height:10px; font-weight:750; color:var(--case-color); }
        .spnLastCaseName { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; line-height:16px; font-weight:850; color:#f3f1fa; }
        .spnLastCasePrize { flex:0 0 auto; color:var(--case-color); border-left:1px solid var(--case-border); padding-left:11px; font-size:14px; font-weight:900; font-variant-numeric:tabular-nums; white-space:nowrap; }
        .spnLastCasePrize > div { display:flex; align-items:center; gap:5px; }
        .spnLastCasePrize img { width:15px; height:15px; object-fit:contain; }
        .spnLastCaseArt { width:34px; height:34px; object-fit:contain; flex:0 0 34px; filter:drop-shadow(0 0 5px var(--case-glow)); }
        .spnLastCaseEmpty { padding:4px 11px; color:#b3aec6; font-size:11px; font-weight:650; text-align:center; }
        @media(prefers-reduced-motion:reduce) { .spnWheelReel {animation:none!important;} }
        @media(max-height:700px) { .spnWheelWrap {height:142px;min-height:142px;} .spnWheelItem {height:110px;} }
        @media(max-height:570px) { .spnWheelWrap {height:112px;min-height:112px;} .spnWheelItem {height:86px;} .spnWheelHeader {margin-bottom:4px;} }
        .dailyCasePage { box-sizing:border-box; position:relative; isolation:isolate; width:100%; min-height:100%; padding:clamp(14px,3vw,32px); min-width:0; color:#e6e5f3; background-color:#090b16; background-repeat:no-repeat; background-position:center top; background-size:cover; }
        .dailyCaseContent { position:relative; z-index:1; box-sizing:border-box; width:100%; max-width:996px; min-width:0; margin:0 auto; container:dailycase / inline-size; }
        .dailyCaseSpinSection { position:relative; display:flex; flex-direction:column; gap:10px; min-width:0; }
        .dailyCaseLatest { display:flex; align-items:center; justify-content:flex-end; min-width:0; width:100%; padding:3px 1px; box-sizing:border-box; }
        .dailyCaseSpinnerCard { position:relative; isolation:isolate; }
        .dailyCaseSpinnerCard[data-rules-open="true"] { z-index:30; }
        /* Keep the rules control visually inside the spinner, but outside
           the wheel's overflow/paint mask so its dropdown is never clipped. */
        .dailyCasePage .spnWheelOuter { position:relative; }
        .dailyCasePage .spnWheelHeader { display:flex; align-items:center; justify-content:flex-end; position:absolute; top:8px; right:8px; width:auto; z-index:20; gap:0; margin:0; }
        .dailyCasePage .spnWheelTitleLeft { display:none; }
        .dailyCasePage .spnWheelTitleRight { flex:0 0 auto; min-width:0; display:flex; opacity:1; }
        .dailyCaseRulesAnchor { position:relative; }
        .dailyCaseRulesButton { display:grid; place-items:center; width:28px; height:28px; padding:0; flex-shrink:0; border-radius:50%; border:1px solid #b8a9e447; background:linear-gradient(145deg,#26253bd9,#0d101be8); backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px); box-shadow:inset 0 1px 0 #ffffff12,0 3px 9px #0003; color:#ddd6f5; font-family:inherit; font-size:14px; font-weight:800; line-height:1; cursor:pointer; transition:background .18s ease,border-color .18s ease,box-shadow .18s ease; }
        .dailyCaseRulesButton:hover { background:linear-gradient(145deg,#38344ddf,#161927f2); border-color:#c4b4f085; box-shadow:inset 0 1px 0 #ffffff26,0 3px 12px #8c71d52a; }
        .dailyCaseRulesButton:focus-visible,.spnLastCaseAvatar:focus-visible,.dailyCaseOpenButton:focus-visible { outline:2px solid #cbb5ff; outline-offset:3px; }
        .dailyCaseRulesDropdown {
          position:absolute; z-index:30; top:calc(100% + 7px); right:0; box-sizing:border-box;
          width:min(218px,calc(100vw - 66px)); padding:13px 14px; display:grid; gap:7px;
          border-radius:14px; border:1px solid #c5b4fa4d; color:#f2eef9;
          background:linear-gradient(155deg,#333045 0%,#151622 70%); 
          box-shadow:inset 0 1px 0 #ffffff28,0 10px 30px #000a;
          text-transform:none; letter-spacing:normal;
          animation:dailyCaseRulesIn .16s ease-out both; transform-origin:top right;
        }
        @keyframes dailyCaseRulesIn { from { opacity:0; transform:translateY(-5px) scale(.97); } to { opacity:1; transform:translateY(0) scale(1); } }
        .dailyCaseRulesLabel { color:#d8d3e9; font-size:11px; font-weight:700; }
        .dailyCaseRulesAmount { display:flex; align-items:center; gap:7px; font-size:19px; font-weight:900; font-variant-numeric:tabular-nums; }
        .dailyCaseRulesAmount img { width:17px; height:17px; object-fit:contain; }
        .dailyCaseRulesNote { font-size:10px; line-height:1.4; font-weight:550; color:#b7adca; }
        /* Match Navigation's actual mobile game-nav breakpoint. Keep the
           normal AppShell scroll pane; this bottom padding remains scrollable
           underneath the rewards, even with Safari's browser chrome visible. */
        @media(max-width:991px) {
          .dailyCasePage { padding-bottom:calc(112px + env(safe-area-inset-bottom, 0px)); }
          @supports (height:100dvh) {
            .dailyCasePage { padding-bottom:calc(112px + env(safe-area-inset-bottom, 0px) + max(0px, 100vh - 100dvh)); }
          }
        }
        @container dailycase (max-width:340px) {
          .spnLastCase { gap:8px; padding:7px 9px; }
          .spnLastCaseAvatar { width:30px; height:30px; flex-basis:30px; }
          .spnLastCaseHistory { width:19px; height:19px; flex-basis:19px; }
          .spnLastCaseHistory svg { width:12px; height:12px; }
          .spnLastCasePrize { padding-left:6px; font-size:11px; }
          .spnLastCasePrize img { width:11px; height:11px; }
          .spnLastCaseName { font-size:11px; }
          .spnLastCaseArt { width:25px; height:25px; flex-basis:25px; }
          .spnLastCaseIdentity { min-width:0; flex:1 1 auto; }
        }
        .dailyCaseSectionTitle {margin:0 0 12px; font-size:17px; font-weight:800; letter-spacing:-.01em;}
        .dailyCasePage .spnWheelWrap {height:222px; min-height:222px;}
        .dailyCasePage .spnWheelItem {height:156px;}
        .dailyCasePage .spnWheelReelWrap {height:190px;}
        .dailyCasePage .spnRewardAmount {font-size:clamp(11px,1.8vw,16px);}
        .dailyCaseOpenRow {display:flex; width:min(100%,228px); margin:16px auto 2px; justify-content:center;}
        @media(min-width:992px) {
          @container dailycase (min-width:680px) {
            .dailyCaseLatest {
              position:absolute;
              right:15px;
              bottom:17px;
              height:50px;
              width:calc((100% - 228px) / 2 - 27px);
              padding:0;
              justify-content:flex-start;
              z-index:2;
            }
            .dailyCaseLatest .spnLastCase {
              height:50px; max-width:100%; min-width:0; padding:7px 9px; gap:8px;
              border-radius:14px;
            }
            .dailyCaseLatest .spnLastCaseAvatar { width:30px; height:30px; flex-basis:30px; }
            .dailyCaseLatest .spnLastCaseIdentity { flex:1 1 auto; min-width:0; max-width:88px; }
            .dailyCaseLatest .spnLastCaseName { font-size:11px; }
            .dailyCaseLatest .spnLastCasePrize { padding-left:7px; font-size:12px; }
            .dailyCaseLatest .spnLastCasePrize img { width:12px; height:12px; }
            .dailyCaseLatest .spnLastCaseArt { display:none; }
          }
          @container dailycase (min-width:860px) {
            .dailyCaseLatest .spnLastCaseArt { display:block; width:28px; height:28px; flex-basis:28px; }
            .dailyCaseLatest .spnLastCaseIdentity { max-width:120px; }
          }
        }
        .dailyCaseOpenButton {
          position:relative; isolation:isolate; display:flex; align-items:center; justify-content:center;
          height:50px; width:100%; box-sizing:border-box; border-radius:999px; overflow:hidden;
          border:1px solid #b5a0f8a6; color:#fff; font-family:inherit; font-size:17px;
          font-weight:850; letter-spacing:.15px; text-shadow:0 1px 3px #0007;
          background:linear-gradient(180deg,#a990f5b8,#7544e6b0 49%,#5932b9b5);
          box-shadow:inset 0 1px 0 #ffffff60,inset 0 -2px 5px #12072f86,0 5px 18px #5829b943;
          cursor:pointer; transition:filter .18s ease,transform .18s ease,border-color .18s ease,box-shadow .18s ease;
          -webkit-tap-highlight-color:transparent;
        }
        .dailyCaseOpenButton::before { content:""; position:absolute; z-index:-1; inset:0; border-radius:inherit; background:linear-gradient(180deg,#ffffff20,transparent 49%); pointer-events:none; }
        .dailyCaseOpenButton::after { content:""; position:absolute; inset:0; border-radius:inherit; background:linear-gradient(115deg,transparent 30%,#ffffff2c 48%,transparent 65%); opacity:0; transform:translateX(-120%); transition:transform .45s ease,opacity .2s ease; pointer-events:none; }
        @media(hover:hover) and (pointer:fine) {
          .dailyCaseOpenButton:enabled:hover { filter:brightness(1.13); border-color:#d1bfff; box-shadow:inset 0 1px 0 #ffffff70,0 7px 20px #7248db66; }
          .dailyCaseOpenButton:enabled:hover::after { transform:translateX(120%); opacity:1; }
        }
        .dailyCaseOpenButton:enabled:active { transform:translateY(1px); filter:brightness(.94); }
        .dailyCaseOpenButton:disabled { cursor:not-allowed; }
        .dailyCaseOpenButton:disabled:not([data-countdown="true"]):not([aria-busy="true"]) { filter:saturate(.55); opacity:.60; }
        .dailyCaseOpenLabel { position:relative; z-index:1; }
        .dailyCaseOpenButton[data-countdown="true"] .dailyCaseOpenLabel { filter:blur(4px); opacity:.2; }
        .dailyCaseCountdownOverlay {
          position:absolute; inset:0; z-index:2; display:grid; place-items:center; pointer-events:none;
          background:linear-gradient(180deg,#262034c7,#140e24eb); 
          backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px);
          box-shadow:inset 0 1px 0 #ffffff2b,inset 0 -2px 5px #0005;
        }
        .dailyCaseCountdownDigits { display:inline-flex; align-items:center; color:#fff; font-size:24px; line-height:1.15; font-weight:900; font-variant-numeric:tabular-nums; letter-spacing:0; text-shadow:0 1px 8px #c1a0ff4d; }
        .dailyCaseDigitGroups { display:inline-flex; align-items:center; }
        .dailyCaseDigit { display:inline-block; width:.64em; height:1.15em; line-height:1.15em; overflow:hidden; text-align:center; }
        .dailyCaseDigitFace { display:block; width:100%; height:1.15em; line-height:1.15em; }
        .dailyCaseDigitReel { display:block; animation:dailyCaseDigitRoll .34s cubic-bezier(.22,.72,.25,1) both; }
        .dailyCaseCountdownColon { color:#d0c3eb; padding:0 .075em; }
        @keyframes dailyCaseDigitRoll { from { transform:translateY(0); } to { transform:translateY(-50%); } }
        .dailyCaseOpenButton[aria-busy="true"] .dailyCaseOpenLabel { opacity:.6; }
        .dailyCaseOpenSpinner { position:absolute; right:18px; width:15px; height:15px; box-sizing:border-box; border:2px solid #ffffff35; border-top-color:#fff; border-radius:50%; animation:dailyCaseBusy 0.85s linear infinite; }
        @keyframes dailyCaseBusy { to { transform:rotate(360deg); } }
        .dailyCaseSrOnly { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
        @media(max-width:520px) {
          .dailyCaseLatest { justify-content:center; }
          .dailyCasePage .spnWheelWrap {height:178px;min-height:178px;}
          .dailyCasePage .spnWheelItem {height:120px;}
          .dailyCasePage .spnWheelReelWrap {height:150px;}
        }
        @media(prefers-reduced-motion:reduce) {
          .dailyCaseOpenButton,.dailyCaseOpenButton::after {transition:none;}
          .dailyCaseDigitReel { animation:none; transform:translateY(-50%); }
          .dailyCaseOpenSpinner,.dailyCaseRulesDropdown { animation:none; }
        }

      `}</style>

      <main className="dailyCasePage" aria-label="Daily Case"
        style={{ backgroundImage: `linear-gradient(180deg,rgba(7,9,20,.36),rgba(7,9,20,.68)), ${dailyImage(WHEEL_BG_SRC)}` }}>
        <SeasonalBackdrop />
        <div className="dailyCaseContent" style={styles.body}>
          <div className="dailyCaseSpinSection">
          <div className="dailyCaseSpinnerCard" data-rules-open={rulesOpen} data-dripz-weather-surface="spinner" style={{ ...styles.card, ...(DAILY_ART.panel ? { backgroundImage: `linear-gradient(#080b15b8,#080b15d9), ${dailyImage(DAILY_ART.panel)}`, backgroundSize: "cover", backgroundPosition: "center" } : {}) }}>
            <TierSpinner
              titleLeft={null}
              titleRight={headerRight}
              base={tiersForWheel}
              reel={reel}
              resultMode={mode === "RESULT"}
              slowSpin={mode === "SLOW" && reel.length === 0}
              slowMsPerTile={WHEEL_SLOW_TILE_MS}
              translateX={translateX}
              transition={transition}
              onTransitionEnd={onTransitionEnd}
              wrapRef={wrapRef}
              highlightIndex={mode === "RESULT" ? highlightIndex : null}
              stepPx={STEP}
              reelInnerRef={reelInnerRef}
            />

            <div className="dailyCaseOpenRow">
              <button
                type="button"
                className="dailyCaseOpenButton"
                data-countdown={Boolean(countdownLabel)}
                aria-busy={casePhase === "approval" || spinning || mode === "SPIN"}
                aria-label={preview.pending && !spinning && mode !== "SPIN" ? "Resume pending Daily Case" : "Open Daily Case"}
                aria-describedby="daily-case-open-status"
                disabled={!canSpin}
                onClick={() => { playWheelClick(); void onSpin(); }}
              >
                <span className="dailyCaseOpenLabel" aria-hidden={!!countdownLabel}>{preview.pending && mode === "SLOW" && !spinning ? "Resume" : "Open"}</span>
                {countdownLabel && (
                  <span className="dailyCaseCountdownOverlay">
                    <CaseRollingCountdown label={countdownLabel} />
                  </span>
                )}
                {!countdownLabel && (casePhase === "approval" || spinning || mode === "SPIN") &&
                  <span className="dailyCaseOpenSpinner" aria-hidden="true" />}
              </button>
            </div>
            <span id="daily-case-open-status" className="dailyCaseSrOnly" role="status">
              {countdownLabel ? "Daily Case cooldown active." : caseButtonStatus}
            </span>
            {mode === "RESULT" && payoutPending && <div className="dailyCaseRecovery" role="status">Reward recorded · payout pending</div>}
            {mode === "SLOW" && !spinning && (recoveryReview || unresolved) && isLoggedIn && (
              <div className="dailyCaseRecovery" role="status">
                <span>{preview.pending ? "Saved case needs review" : "Previous wallet transaction needs review"}</span>
                <button type="button" disabled={reviewBusy || sharedInFlight} onClick={()=>void reviewCase()}>Check status</button>
                {recoveryReview && preview.pending && <button type="button" disabled={reviewBusy || sharedInFlight} onClick={()=>void reviewCase(true)}>Clear stale reference</button>}
              </div>
            )}
          </div>
            <div className="dailyCaseLatest">{lastCasePill}</div>
          </div>

          <div className="spnRewardSpace">
          <h2 className="dailyCaseSectionTitle">Possible rewards</h2>
          <div className="spnRewardGrid">
            {tiersForList.map((t) => {
              const a = tierAccent(t.tier);
              return (
                <div
                  key={t.tier}
                  data-dripz-weather-surface="reward"
                  style={{
                    ...styles.tierPill,
                    borderColor: a.b,
                    backgroundImage: `linear-gradient(180deg,#0b10202a 0%,#090c17d9 62%,#090c17f5 100%), ${dailyImage(dailyTierArt(t.tier))}`,
                    backgroundSize: DAILY_ART.tiers[t.tier] ? "cover" : "auto, 78% auto",
                    backgroundPosition: "center, center 18%", backgroundRepeat: "no-repeat",
                    boxShadow: `inset 0 1px 0 #ffffff19, 0 4px 12px ${a.bg}`,
                  }}
                >
                  <div style={styles.tierAmtRowLeft}>
                    <img src={SOLANA_SRC} alt="SOL" style={styles.solanaIcon} draggable={false} />
                    <div className="spnRewardAmount" style={styles.tierAmtBig}>{lamportsToSol4(t.rewardLamports)}</div>
                  </div>
                  <div
                    style={{
                      ...styles.pctPill,
                      color: a.c,
                      background: a.bg,
                      borderColor: a.b,
                      boxShadow: `0 0 0 1px ${a.b}, 0 10px 18px rgba(0,0,0,0.16)`,
                    }}
                  >
                    {fmtPct(t.chancePct)}
                  </div>
                </div>
              );
            })}
          </div>
          </div>
        </div>
      </main>
      {lastCaseProfile && <PlayerProfilePopup accountId={lastCaseProfile.wallet} fallbackName={lastCaseProfile.name} fallbackAvatar={lastCaseProfile.avatar} fallbackLevel={lastCaseProfile.level} onClose={()=>{playWheelClick();setLastCaseProfile(null);}} />}
    </>
  );
}

/* ---------------- Styles ---------------- */

const styles: Record<string, CSSProperties> = {
  body: {
    display: "flex",
    flexDirection: "column",
    gap: 20,
    minWidth: 0,
    paddingTop: 0,
  },

  errorBox: {
    padding: "10px 12px",
    borderRadius: 14,
    border: "1px solid rgba(248,113,113,0.25)",
    background: "rgba(248,113,113,0.08)",
    color: "#fecaca",
    fontWeight: 900,
    fontSize: 13,
  },

  card: {
    borderRadius: 18,
    border: "1px solid rgba(148,163,184,0.16)",
    background: "rgba(2, 6, 23, 0.45)",
    boxShadow: "0 14px 28px rgba(0,0,0,0.22)",
    padding: 14,
    overflow: "visible",
    flexShrink: 0,
  },

  miniMeta: {
    marginTop: 8,
    fontSize: 12,
    fontWeight: 900,
    color: "rgba(207,200,255,0.78)",
    textAlign: "center",
  },

  blockedText: { visibility: "hidden" },

  tierPill: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    flexDirection: "column",
    gap: 3,
    padding: 4,
    boxSizing: "border-box",
    borderRadius: 9,
    border: "1px solid rgba(148,163,184,0.14)",
    background: "rgba(255,255,255,0.04)",
    boxShadow: "0 10px 18px rgba(0,0,0,0.14)",
  },

  tierAmtRowLeft: { display: "flex", alignItems: "center", justifyContent: "center", gap: 3, minWidth: 0, maxWidth: "100%" },

  solanaIcon: {
    width: 13,
    height: 13,
    borderRadius: 999,
    display: "block",
    opacity: 0.98,
    boxShadow: "0 0 0 1px rgba(255,255,255,0.10)",
    flexShrink: 0,
  },

  tierAmtBig: {
    fontWeight: 1000,
    color: "#fff",
    fontVariantNumeric: "tabular-nums",
    letterSpacing: "0.2px",
  },

  // % pill (chance) — same vibe as your glowing multiplier pill
  pctPill: {
    height: 18,
    padding: "0 5px",
    borderRadius: 999,
    border: "1px solid rgba(148,163,184,0.18)",
    background: "rgba(255,255,255,0.06)",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: 11,
    fontWeight: 1000,
    letterSpacing: "0.2px",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
    flexShrink: 0,
    boxSizing: "border-box",
  },
};