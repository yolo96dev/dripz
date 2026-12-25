"use client";

import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";


import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, MouseEvent as ReactMouseEvent } from "react";
import { useLocation } from "react-router-dom";
import { activeRead, assertHistoryActive, HistoryReadStopped, newSlot, readSlot, isFresh, eligibleAction, sameAction, gameForKind, localMarkerCanBeCleared, isTransactionsRoute, type HistorySlot, type ActiveRead, type EligibleAction } from "@/lib/transactionPanelSafety";
import { playSound, unlockAudio } from "@/audio";
import { notify } from "@/notifications/index";

type TransactionFeedback = "uiSuccess" | "uiError";
function playTransactionClick() {
  const started = performance.now();
  void unlockAudio().then(() => {
    if (performance.now() - started < 150) playSound("uiClick");
  }).catch(()=>{});
}
function transactionClickCapture(event: ReactMouseEvent<HTMLDivElement>) {
  if (!(event.target instanceof Element)) return;
  const control = event.target.closest('button, a[href]');
  if (!control || !event.currentTarget.contains(control) || control.closest(':disabled, [aria-disabled="true"]')) return;
  playTransactionClick();
}
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, type Connection } from "@solana/web3.js";
import { utils } from "@coral-xyz/anchor";
import { useDripzNetwork } from "@/components/navigation";
import { tokenEnabled } from "@/solana/deployment";
import { asBig, amount, CORE, MINT, TOKEN, pda, le64, decode } from "@/solana/client";
import { pendingSubmission, submissionInFlight, checkPendingSubmission, acknowledgePendingSubmission, SUBMISSION_EVENT, WalletContextChangedError, SubmissionUncertainError } from "@/solana/submissionRecovery";
import { cachedRounds, cachedRetainedJackpots, account, roundKey, sendChecked, buildClaim, buildCaseClaim, buildCancelFlip, invalidateRounds, checked, playerKey, tokenAccount } from "@/solana/actions";
import SolanaImg from "@/assets/solana.png";
import DripzImg from "@/assets/dripz.png";
import BgImg from "@/assets/bg.png";

const SOLANA_SRC = (SolanaImg as any)?.src ?? SolanaImg;
const DRIPZ_SRC = (DripzImg as any)?.src ?? DripzImg;
const BG_SRC = (BgImg as any)?.src ?? BgImg;
const PAGE_SIZE = 10;
const EMPTY_TXS: Tx[] = [];
const EMPTY_CLAIMS: RefundableItem[] = [];
const LAMPORTS_PER_SOL_BIGINT = 1_000_000_000n;
type GameKey = "coinflip" | "jackpot" | "spin";
type TokenRewardKey = "xp" | "stake" | "unstake" | "burn" | "stakeReward";
type RewardKey = "weekly" | TokenRewardKey;
function isTokenReward(key: string): key is TokenRewardKey {
  return key === "xp" || key === "stake" || key === "unstake" || key === "burn" || key === "stakeReward";
}
type ActivityKey = GameKey | RewardKey;
type TabKey = "all" | GameKey | "weekly" | "dripz";
type FilterKey = TabKey | "refunds";
type TxStatus = "pending" | "win" | "loss" | "refunded" | "cancelled" | "paid" | "claimable" | "converted" | "staked" | "unstaked" | "burned";
type Tx = {
  hash: string; game: ActivityKey; signature?: string; status: TxStatus;
  amountLamports: string; timestampMs?: number;
  coinflipGameId?: string; jackpotRoundId?: string; spinId?: string;
  spinSeq?: string; spinTier?: string;
  weekId?: string; weekPlace?: number; tokenUnits?: string; xpLimitMicros?: string;
};
type RefundableItem = EligibleAction;
const GAME_NAMES: Record<ActivityKey, string> = { coinflip: "Coinflip", jackpot: "Jackpot", spin: "Daily Case", weekly: "Leaderboard Rewards", xp: "XP Conversion", stake: "Staking", unstake: "Unstaking", burn: "Burning", stakeReward: "Staking Reward" };
const FILTER_OPTIONS: { group: string; items: { value: FilterKey; label: string; detail: string }[] }[] = [
  { group: "Overview", items: [ { value: "all", label: "All Transactions", detail: "" }, { value: "refunds", label: "Refunds", detail: "Claims & refunds" } ] },
  { group: "Games", items: [ { value: "coinflip", label: "Coinflip", detail: "" }, { value: "jackpot", label: "Jackpot", detail: "" } ] },
  { group: "Rewards", items: [ { value: "spin", label: "Daily Cases", detail: "" }, { value: "weekly", label: "Leaderboard Rewards", detail: "" }, ...(tokenEnabled?[{ value: "dripz" as const, label: "$DRIPZ", detail: "" }]:[]) ] },
];

const PULSE_CSS = `
@keyframes dripzPulse {
  0% {
    transform: scale(1);
    box-shadow: 0 0 0 0 rgba(124, 58, 237, 0.45);
    opacity: 1;
  }
  70% {
    transform: scale(1.08);
    box-shadow: 0 0 0 10px rgba(124, 58, 237, 0);
    opacity: 1;
  }
  100% {
    transform: scale(1);
    box-shadow: 0 0 0 0 rgba(124, 58, 237, 0);
    opacity: 1;
  }
}
.dripzPulseDot {
  animation: dripzPulse 1.4s ease-out infinite;
}
`;

// Dripz transaction center theme
const TX_JP_THEME_CSS = `
  .txOuter{
    width: 100%;
    min-height: 100vh;
    display:flex;
    justify-content:center;
    padding: 12px 12px 40px;
    box-sizing:border-box;
    overflow-x:hidden;
    position: relative;
    isolation: isolate;
    background:#000;
  }

  .txOuter::before{
    content:"";
    position: fixed;
    inset: 0;
    background-image: var(--transactions-bg);
    background-size: cover;
    background-position: center;
    background-repeat: no-repeat;
    transform: scale(1.03);
    filter: brightness(0.45);
    z-index: -2;
    pointer-events: none;
  }

  .txOuter::after{
    content:"";
    position: fixed;
    inset: 0;
    background: linear-gradient(180deg, rgba(4,14,30,0.42) 0%, rgba(3,8,20,0.72) 100%);
    z-index: -1;
    pointer-events: none;
  }
  .txInner{
    width: 100%;
    max-width: 920px;
    display:flex;
    flex-direction:column;
    align-items:center;
    gap: 12px;
  }

  .txTopBar{
    width: 100%;
    max-width: 520px;
    border-radius: 18px;
    border: 1px solid #2d254b;
    background: rgba(12,12,12,0.86);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    padding: 12px 14px;
    display:flex;
    justify-content:space-between;
    align-items:center;
    position:relative;
    overflow:hidden;
  }
  .txTopBar::after{
    content:"";
    position:absolute;
    inset:0;
    background:
      radial-gradient(circle at 10% 30%, rgba(103, 65, 255, 0.22), rgba(0,0,0,0) 55%),
      radial-gradient(circle at 90% 80%, rgba(149, 122, 255, 0.18), rgba(0,0,0,0) 60%);
    pointer-events:none;
  }
  .txTopLeft{ position:relative; z-index:1; display:flex; flex-direction:column; line-height:1.1; }
  .txTitle{
    font-size: 15px;
    font-weight: 900;
    letter-spacing: 0.3px;
    color:#fff;
  }
  .txSub{
    font-size: 12px;
    opacity: 0.85;
    color:#cfc8ff;
    margin-top: 3px;
    font-weight: 800;
  }
  .txTopRight{ position:relative; z-index:1; display:flex; align-items:center; gap: 10px; }

  .txPill{
    display:flex;
    align-items:center;
    gap: 8px;
    font-size: 12px;
    color:#cfc8ff;
    opacity: 0.95;
    padding: 7px 10px;
    border-radius: 12px;
    border: 1px solid rgba(149, 122, 255, 0.30);
    background: rgba(103, 65, 255, 0.06);
    font-weight: 900;
    user-select:none;
    white-space:nowrap;
  }
  .txPillDot{
    width: 9px;
    height: 9px;
    border-radius: 999px;
    background: linear-gradient(135deg, #7c3aed, #2563eb);
    box-shadow: 0 0 0 3px rgba(124,58,237,0.18);
  }


  /* Modern refunds dialog */
  .txRefundOverlay{position:fixed;inset:0;z-index:12000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(2,2,10,.78);backdrop-filter:blur(11px);-webkit-backdrop-filter:blur(11px)}
  .txRefundModal{width:min(100%,650px);max-height:min(86vh,790px);display:flex;flex-direction:column;overflow:hidden;border:1px solid rgba(173,151,255,.26);border-radius:25px;background:linear-gradient(145deg,#19152a 0%,#0e0d17 63%,#121025 100%);box-shadow:0 32px 90px rgba(0,0,0,.7),0 0 48px rgba(100,55,216,.15);color:#fff}
  .txRefundTop{display:flex;justify-content:space-between;gap:16px;padding:27px 28px 20px;border-bottom:1px solid rgba(163,137,255,.1)}
  .txRefundHeadingWrap{display:flex;gap:15px;align-items:flex-start;min-width:0}
  .txRefundIcon{display:grid;place-items:center;width:46px;height:46px;flex:none;font-size:28px;font-weight:700;color:#d6c5ff;border-radius:15px;background:linear-gradient(145deg,rgba(132,87,255,.38),rgba(78,49,160,.18));border:1px solid rgba(168,134,255,.28)}
  .txRefundEyebrow{color:#a995ed;font-size:10px;font-weight:900;letter-spacing:.18em;margin-bottom:7px}
  .txRefundTop h2{font-size:22px;font-weight:850;margin:0 0 7px;letter-spacing:-.035em}
  .txRefundTop p{margin:0;color:#aaa5bf;font-size:12px;line-height:1.6;max-width:410px}
  .txRefundClose{flex:none;width:34px;height:34px;border-radius:11px;border:1px solid rgba(171,148,255,.16);background:rgba(255,255,255,.045);color:#bdb7d6;cursor:pointer;font-size:14px}
  .txRefundClose:hover{background:rgba(145,100,255,.2);color:white}
  .txRefundStats{display:grid;grid-template-columns:1fr 1.3fr 1fr;gap:10px;padding:17px 25px}
  .txRefundStat{display:flex;flex-direction:column;gap:8px;min-width:0;padding:15px;border-radius:14px;border:1px solid rgba(166,141,255,.13);background:rgba(116,89,195,.065)}
  .txRefundStat>span{font-size:10px;color:#aca5c5;font-weight:750}
  .txRefundStat strong{font-size:17px;font-weight:900;min-width:0;overflow:hidden;text-overflow:ellipsis}
  .txRefundStat .txSolIcon{width:15px;height:15px}
  .txRefundListHead{display:flex;align-items:center;justify-content:space-between;gap:15px;padding:5px 27px 12px;color:#a79fbd;font-size:10px;letter-spacing:.13em;font-weight:850}
  .txRefundRefresh{background:rgba(136,92,255,.1);border:1px solid rgba(168,140,255,.22);border-radius:10px;padding:8px 12px;color:#d8cbff;font-weight:800;font-size:11px;cursor:pointer}
  .txRefundRefresh:disabled{opacity:.5;cursor:not-allowed}
  .txRefundList{overflow-y:auto;min-height:110px;max-height:360px;padding:0 25px 17px;scrollbar-width:thin;scrollbar-color:#57447c transparent}
  .txRefundEmpty{min-height:145px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;padding:24px;color:#aaa6bf;background:rgba(111,88,181,.055);border:1px dashed rgba(164,138,255,.19);border-radius:15px;font-size:12px}
  .txRefundEmpty strong{color:#f8f6ff;font-size:15px}
  .txRefundEmptyIcon{display:grid;place-items:center;width:38px;height:38px;border-radius:50%;font-size:19px;color:#b5f3c9;background:rgba(36,185,104,.12)}
  .txRefundGame{display:flex;align-items:center;justify-content:space-between;gap:14px;background:rgba(139,104,239,.065);border:1px solid rgba(165,142,255,.14);padding:15px;border-radius:15px;margin-bottom:9px}
  .txRefundGameInfo{min-width:0;display:flex;flex-direction:column;gap:6px}
  .txRefundGameTitle{font-size:13px;font-weight:900}.txRefundGameTitle span{color:#b3a9d2;font-size:11px;font-weight:700}
  .txRefundGameReason{font-size:11px;color:#a79fbd}.txRefundGameAmount{font-size:14px;font-weight:900}
  .txRefundAction{flex:none;padding:11px 14px;color:#fff;background:linear-gradient(135deg,#8f5bfc,#6335c4);border:1px solid #a37aff;border-radius:11px;font-weight:850;font-size:11px;cursor:pointer}
  .txRefundAction:hover{filter:brightness(1.12)}.txRefundAction:disabled{opacity:.5;cursor:wait}
  .txRefundFooter{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:15px 26px;border-top:1px solid rgba(163,137,255,.1);color:#8e89a6;font-size:10px;line-height:1.5}
  .txRefundFooter button{flex:none;border:1px solid rgba(155,122,250,.27);background:rgba(127,91,218,.14);color:#eee6ff;border-radius:10px;padding:9px 15px;cursor:pointer;font-weight:800}
  @media(prefers-reduced-motion:reduce){.dripzPulseDot{animation:none!important}}
  @media(max-width:991px){.txInner{padding-bottom:calc(96px + env(safe-area-inset-bottom,0px))}}
  @media(max-width:520px){.txRefundOverlay{padding:10px;align-items:center}.txRefundModal{max-height:90vh;border-radius:19px}.txRefundTop{padding:19px 16px 15px}.txRefundTop h2{font-size:19px}.txRefundIcon{width:39px;height:39px}.txRefundStats{padding:12px;gap:6px}.txRefundStat{padding:10px 8px}.txRefundStat strong{font-size:12px}.txRefundBlock{display:none}.txRefundStats{grid-template-columns:1fr 1.4fr}.txRefundListHead{padding:5px 15px 12px}.txRefundList{padding:0 12px 13px}.txRefundGame{flex-wrap:wrap}.txRefundFooter{padding:12px 15px}.txRefundFooter span{max-width:70%}}
  /* ✅ Tabs */
  .txTabs{
    width: 100%;
    max-width: 520px;
    display:flex;
    gap: 8px;
    align-items:center;
    justify-content:space-between;
    padding: 4px 2px 2px;
    overflow-x:auto;
    overflow-y:hidden;
    scrollbar-width:none;
    -webkit-overflow-scrolling:touch;
  }
  .txTabs::-webkit-scrollbar{ height:0; }
  .txTabBtn{
    flex: 1 0 auto;
    height: 38px;
    border-radius: 14px;
    border: 1px solid rgba(149, 122, 255, 0.26);
    background: rgba(103, 65, 255, 0.06);
    color: rgba(207,200,255,0.92);
    font-weight: 1000;
    letter-spacing: 0.2px;
    cursor: pointer;
    box-shadow: 0 10px 18px rgba(0,0,0,0.18);
    user-select:none;
    white-space: nowrap;
  }
  .txTabBtnActive{
    border: 1px solid rgba(149, 122, 255, 0.34);
    background: rgba(103, 65, 255, 0.52);
    color:#fff;
    box-shadow: 0 12px 22px rgba(0,0,0,0.24);
  }
  .txTabBtn:disabled{ opacity: 0.75; cursor: not-allowed; }

  /* Card base */
  .txCard{
    width: 100%;
    max-width: 520px;
    padding: 12px 14px;
    border-radius: 14px;
    background: rgba(13,13,13,0.88);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    border: 1px solid #2d254b;
    position: relative;
    overflow: hidden;
    box-sizing:border-box;
  }
  .txCard::after{
    content:"";
    position:absolute;
    inset:0;
    background: linear-gradient(90deg, rgba(103, 65, 255, 0.14), rgba(103, 65, 255, 0));
    pointer-events:none;
  }
  .txCardInner{ position:relative; z-index:1; }

  .txCardTop{
    display:flex;
    justify-content:space-between;
    align-items:flex-start;
    gap: 12px;
    flex-wrap: wrap;
  }
  .txCardTitle{
    font-size: 12px;
    color: #a2a2a2;
    font-weight: 900;
    margin-bottom: 2px;
    letter-spacing: 0.18px;
  }
  .txCardSub{
    margin-top: 6px;
    font-size: 12px;
    line-height: 1.35;
    color: #cfc8ff;
    opacity: 0.88;
    font-weight: 800;
  }
  .txMutedSmall{ color: rgba(207,200,255,0.70); font-size: 12px; font-weight: 800; margin-top: 6px; }
  .txStrong{ font-weight: 1000; color:#fff; }

  .txActions{ display:flex; gap: 8px; align-items:center; }

  .txBtn{
    height: 38px;
    padding: 0 12px;
    border-radius: 12px;
    border: 1px solid rgba(149, 122, 255, 0.28);
    background: rgba(103, 65, 255, 0.12);
    color: #fff;
    font-weight: 1000;
    cursor: pointer;
    white-space: nowrap;
  }
  .txBtn:disabled{ opacity: 0.55; cursor: not-allowed; }

  .txBtnPrimary{
    height: 38px;
    padding: 0 12px;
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
  .txBtnPrimary::after{
    content:"";
    position:absolute;
    inset: -40px -40px auto -40px;
    height: 120px;
    background: radial-gradient(circle, rgba(255,255,255,0.22), rgba(0,0,0,0) 70%);
    pointer-events:none;
    opacity: 0.45;
  }
  .txBtnPrimary:disabled{ opacity: 0.55; cursor: not-allowed; }

  .txError{
    margin-top: 12px;
    font-size: 12px;
    color: #fecaca;
    background: rgba(248,113,113,0.08);
    border: 1px solid rgba(248,113,113,0.25);
    padding: 10px 12px;
    border-radius: 14px;
    font-weight: 900;
  }

  .txScrollBox{
    margin-top: 12px;
    border-radius: 16px;
    border: 1px solid rgba(149, 122, 255, 0.18);
    background: rgba(103, 65, 255, 0.04);
    max-height: 260px;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .txRefRow{
    display:flex;
    justify-content:space-between;
    align-items:center;
    gap: 12px;
    padding: 12px 12px;
    border-top: 1px solid rgba(149, 122, 255, 0.12);
  }
  .txRefRow:first-child{ border-top: none; }
  .txRefLeft{
    min-width: 0;
    flex: 1;
    display:flex;
    flex-direction:column;
    gap: 6px;
  }
  .txRefTopLine{
    display:flex;
    align-items:center;
    gap: 10px;
    min-width: 0;
  }
  .txRefGameId{
    font-size: 13px;
    font-weight: 1000;
    color: #fff;
    white-space: nowrap;
  }
  .txRefPill{
    font-size: 11px;
    font-weight: 1000;
    padding: 6px 10px;
    border-radius: 999px;
    border: 1px solid rgba(149, 122, 255, 0.22);
    background: rgba(103, 65, 255, 0.07);
    color: #cfc8ff;
    letter-spacing: 0.08em;
    white-space: nowrap;
  }
  .txRefSubLine{
    display:flex;
    gap: 10px;
    align-items:center;
    flex-wrap: wrap;
  }

  .txEmpty{
    width: 100%;
    max-width: 520px;
    font-size: 12px;
    color: rgba(207,200,255,0.82);
    font-weight: 900;
    padding: 10px 2px 4px;
  }

  /* Sections */
  .txSection{
    width: 100%;
    max-width: 520px;
    margin-top: 6px;
  }
  .txSectionHeader{
    display:flex;
    justify-content:space-between;
    align-items:baseline;
    gap: 10px;
    margin-bottom: 10px;
    padding: 0 2px;
  }
  .txSectionTitle{
    font-size: 12px;
    font-weight: 1000;
    color: #cfc8ff;
    opacity: 0.95;
  }
  .txSectionHint{
    font-size: 12px;
    color: rgba(207,200,255,0.70);
    font-weight: 800;
  }

  .txListCard{
    border-radius: 14px;
    border: 1px solid #2d254b;
    background: rgba(13,13,13,0.88);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    position: relative;
    overflow:hidden;
  }
  .txListCard::after{
    content:"";
    position:absolute;
    inset:0;
    background: linear-gradient(90deg, rgba(103, 65, 255, 0.14), rgba(103, 65, 255, 0));
    pointer-events:none;
  }
  .txListInner{ position:relative; z-index:1; }

  .txItemRow{
    display:flex;
    justify-content:space-between;
    align-items:center;
    gap: 12px;
    padding: 12px 14px;
    border-top: 1px solid rgba(149, 122, 255, 0.12);
  }
  .txItemRow:first-child{ border-top: none; }

  .txItemLeft{
    display:flex;
    align-items:center;
    gap: 10px;
    min-width: 0;
    flex: 1;
  }
  .txItemMain{
    min-width: 0;
    display:flex;
    flex-direction:column;
    gap: 4px;
  }
  .txItemRight{
    display:flex;
    flex-direction:column;
    align-items:flex-end;
    gap: 6px;
    flex-shrink: 0;
  }

  .txTs{
    font-size: 11px;
    color: rgba(207,200,255,0.65);
    white-space: nowrap;
    font-weight: 800;
  }
  .txAmount{
    font-size: 13px;
    font-weight: 1000;
    color: #fff;
    white-space: nowrap;
  }
  .txGameTag{
    font-size: 11px;
    font-weight: 1000;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: rgba(207,200,255,0.55);
  }

  .txLabelPlain{
    font-size: 13px;
    font-weight: 1000;
    color: #fff;
    opacity: 0.95;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 340px;
  }

  .txSolInline{
    display:inline-flex;
    align-items:center;
    gap: 7px;
    white-space:nowrap;
  }
  .txSolIcon{
    width: 15px;
    height: 15px;
    opacity: .95;
    display:block;
    flex: 0 0 auto;
    filter: drop-shadow(0px 2px 0px rgba(0,0,0,0.45));
  }
  .txSolAmt{
    font-size: 13px;
    font-weight: 1000;
    color: #fff;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }

  .txVerifyRow{
    display:flex;
    align-items:center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .txVerifyLabel{
    font-size: 11px;
    font-weight: 950;
    color: rgba(207,200,255,0.72);
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .txVerifyValue{
    font-size: 11px;
    font-weight: 950;
    color: rgba(255,255,255,0.92);
    background: rgba(103,65,255,0.08);
    border: 1px solid rgba(149,122,255,0.18);
    padding: 6px 8px;
    border-radius: 10px;
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
  }
  .txCopyBtn{
    height: 30px;
    border-radius: 10px;
    border: 1px solid rgba(149, 122, 255, 0.22);
    background: rgba(103, 65, 255, 0.12);
    color: #fff;
    font-weight: 1000;
    font-size: 12px;
    cursor: pointer;
    padding: 0 10px;
    white-space: nowrap;
  }
  .txCopyBtn:disabled{ opacity: 0.6; cursor: not-allowed; }

  .txDot{
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex-shrink: 0;
  }
  .txDotWin{ background: #22c55e; box-shadow: 0 0 0 6px rgba(34,197,94,0.12); }
  .txDotLoss{ background: #ef4444; box-shadow: 0 0 0 6px rgba(239,68,68,0.12); }
  .txDotRefund{ background: #a78bfa; box-shadow: 0 0 0 6px rgba(167,139,250,0.12); }
  .txDotPending{ background: #64748b; box-shadow: 0 0 0 6px rgba(100,116,139,0.12); }

  .txBadge{
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    white-space: nowrap !important;
    word-break: keep-all !important;
    overflow-wrap: normal !important;
    line-height: 1 !important;
    min-width: 58px;
    text-align: center;

    font-size: 11px;
    font-weight: 1000;
    padding: 6px 10px;
    border-radius: 999px;
    border: 1px solid rgba(149, 122, 255, 0.18);
    background: rgba(103, 65, 255, 0.06);
    letter-spacing: 0.08em;
    color: #cfc8ff;
  }
  .txBadgeWin{ color:#22c55e; background: rgba(34,197,94,0.10); border-color: rgba(34,197,94,0.25); }
  .txBadgeLoss{ color:#ef4444; background: rgba(239,68,68,0.10); border-color: rgba(239,68,68,0.25); }
  .txBadgeRefund{ color:#a78bfa; background: rgba(167,139,250,0.10); border-color: rgba(167,139,250,0.25); }
  .txBadgePending{ color: rgba(207,200,255,0.70); background: rgba(100,116,139,0.10); border-color: rgba(100,116,139,0.22); }

  .txPager{
    display:flex;
    justify-content:space-between;
    align-items:center;
    gap: 10px;
    padding: 12px;
    border-top: 1px solid rgba(149, 122, 255, 0.12);
  }
  .txPagerBtn{
    border: 1px solid rgba(149, 122, 255, 0.28);
    background: rgba(103, 65, 255, 0.12);
    color: #fff;
    padding: 10px 12px;
    border-radius: 14px;
    font-size: 13px;
    font-weight: 1000;
    cursor: pointer;
    min-width: 52px;
  }
  .txPagerBtn:disabled{ opacity: 0.55; cursor: not-allowed; }
  .txPagerText{
    font-size: 12px;
    font-weight: 800;
    color: rgba(207,200,255,0.70);
    text-align:center;
    flex: 1;
  }

  @media (max-width: 520px){
    .txOuter{ padding: 12px 10px 34px; }
    .txTopBar, .txCard, .txSection{ max-width: 520px; }
    .txLabelPlain{ max-width: 220px; }
    .txVerifyValue{ max-width: 220px; }

    .txBadge{
      min-width: 54px;
      font-size: 10px;
      padding: 6px 9px;
      letter-spacing: 0.07em;
    }

    .txSolIcon{ width: 14px; height: 14px; }
    .txSolAmt{ font-size: 12px; }
  }

/* 2026 DRIPZ TRANSACTION CENTER · responsive visual refresh */
.txOuter { padding: 12px 20px 60px; min-height: 100dvh; }
.txInner { max-width: 1110px; align-items: stretch; gap: 18px; }
.txTopBar,.txCard,.txSection,.txTabs,.txEmpty { max-width: none; }
.txTopBar,.txCard,.txListCard { border-color: rgba(167,139,250,.18); background: linear-gradient(135deg,rgba(18,19,37,.94),rgba(9,11,23,.91)); box-shadow: 0 18px 48px rgba(0,0,0,.22); }
.txTopBar { border-radius: 22px; padding: 22px 26px; min-height: 92px; }
.txTitle { font-size: clamp(22px,2.5vw,29px); letter-spacing: -.035em; }
.txSub { font-size: 13px; font-weight: 600; margin-top: 7px; }
.txPill { background: rgba(34,197,94,.07); border-color: rgba(34,197,94,.2); border-radius: 99px; }
.txPillDot { background: #22c55e; box-shadow: 0 0 0 4px rgba(34,197,94,.12); }
.txTabs { max-width: none; justify-content: flex-start; flex-wrap: wrap; padding: 2px 0; gap: 9px; }
.txTabBtn { flex: 0 0 auto; padding: 0 16px; min-width: 85px; background: rgba(19,19,37,.83); border: 1px solid rgba(163,144,252,.22); font-size: 12px; font-weight: 850; border-radius: 12px; box-shadow: none; transition: background .18s ease,border-color .18s ease; }
.txTabBtn:hover:not(:disabled) { background: rgba(96,68,180,.24); }
.txTabBtnActive { background: linear-gradient(120deg,#6d35e3,#5c47c8); border-color: rgba(198,178,255,.52); box-shadow: 0 8px 22px rgba(99,52,212,.23); }
.txCard { padding: 18px 21px; border-radius: 19px; }
.txCard::after,.txListCard::after { opacity: .32; }
.txSection { margin: 0; }
.txSectionTitle { font-size: 14px; color: #f1eeff; }
.txSectionHint { font-weight: 600; }
.txListCard { border-radius: 19px; }
.txItemRow { padding: 17px 20px; transition: background .18s ease; }
.txItemRow:hover { background: rgba(103,65,255,.075); }
.txBadge { letter-spacing: .02em; font-weight: 850; }
.txUpcoming { min-height: 290px; padding: 38px 26px; border-radius: 20px; border: 1px dashed rgba(159,140,244,.28); background: radial-gradient(circle at 20% 10%,rgba(103,65,255,.15),transparent 45%),rgba(12,13,28,.9); display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; gap: 12px; }
.txUpcomingMark { display:grid; place-items:center; width:48px; height:48px; border:1px solid rgba(172,151,255,.3); border-radius: 15px; background:rgba(108,72,224,.13); color:#bcaaff; font-size:26px; }
.txUpcomingKicker { font-size: 10px; letter-spacing:.16em; color:#a99dd3; font-weight:900; }
.txUpcoming h2 { color:#fff; font-size: 22px; margin:0; }
.txUpcoming p { color:#bbb6d0; font-size: 13px; line-height:1.6; max-width:440px; margin:0; }
.txUpcomingInfo { color:#958bb9; font-size: 11px; padding: 10px 14px; border-radius:10px; border:1px solid rgba(169,150,240,.14); margin-top:8px; max-width:510px; }
@media(max-width: 700px){
 .txOuter { padding: 12px 11px 60px; }
 .txTopBar { padding: 16px; min-height:74px; }
 .txTitle { font-size: 22px; }
 .txPill { padding: 6px 8px; font-size: 10px; }
 .txCard { padding: 14px; }
 .txTabs { flex-wrap:nowrap; overflow-x:auto; padding: 2px 0 8px; scroll-snap-type:x proximity; }
 .txTabBtn { scroll-snap-align:start; height:39px; }
 .txItemRow { padding: 14px 12px; }
 .txUpcoming { min-height: 260px; }
}

.txFilterBar{width:100%;display:flex;align-items:end;justify-content:space-between;gap:22px;padding:25px 28px;border-radius:23px;border:1px solid rgba(167,139,250,.22);background:linear-gradient(125deg,rgba(29,23,55,.96),rgba(11,13,28,.95));box-shadow:0 18px 45px rgba(0,0,0,.25);box-sizing:border-box}
.txFilterLead{min-width:0}.txFilterEyebrow{font-size:10px;letter-spacing:.19em;font-weight:900;color:#a899d4}.txFilterName{font-weight:900;color:#fff;font-size:clamp(21px,3vw,30px);letter-spacing:-.035em;margin-top:7px}.txFilterHint{font-size:12px;color:#bab3d3;margin-top:7px}
.txFilterControls{display:flex;flex-direction:column;gap:8px;width:min(100%,335px)}.txFilterLabel{font-size:10px;color:#c1b2ef;font-weight:900;letter-spacing:.12em}.txFilterSelect{display:block;width:100%;min-height:45px;border:1px solid rgba(174,148,255,.38);border-radius:13px;padding:0 34px 0 14px;color:#fff;background:#241d3b;font-size:13px;font-weight:700;font-family:inherit;cursor:pointer;outline:none}.txFilterSelect:focus{border-color:#b59aff;box-shadow:0 0 0 3px rgba(124,58,237,.2)}
.txActivityLegend{font-size:12px;color:#bdb4d7}.txActivityGame{display:inline-block;color:#b8a3ff;font-weight:800;font-size:10px;text-transform:uppercase;letter-spacing:.08em}
@media(max-width:650px){.txFilterBar{padding:19px 16px;flex-direction:column;align-items:stretch;gap:18px}.txFilterControls{width:100%}}

/* Compact custom category picker: styled menu rather than browser-native options */
.txFilterBar{padding:0;border:none;background:transparent;box-shadow:none;border-radius:0;overflow:visible;justify-content:flex-start;position:relative;z-index:25}
.txFilterControls{position:relative;width:min(100%,360px);gap:9px}
.txFilterLabel{font-size:10px;letter-spacing:.13em;color:#a79bc8;font-weight:800}
.txFilterTrigger{display:flex;align-items:center;gap:12px;width:100%;min-height:52px;padding:8px 14px;border-radius:15px;border:1px solid rgba(165,139,255,.27);color:#f7f3ff;background:linear-gradient(110deg,#221c38,#141527);box-shadow:0 10px 26px rgba(0,0,0,.22);font:700 13px inherit;cursor:pointer;text-align:left;transition:border-color .2s ease,box-shadow .2s ease}
.txFilterTrigger:hover,.txFilterTriggerOpen{border-color:rgba(175,147,255,.64);box-shadow:0 11px 30px rgba(66,37,139,.2)}
.txFilterTrigger:focus-visible{outline:2px solid #b69cff;outline-offset:3px}
.txFilterTriggerIcon{display:grid;place-items:center;flex-shrink:0;width:31px;height:31px;border-radius:9px;background:rgba(128,90,236,.18);color:#bda8ff;font-size:19px}
.txFilterTriggerText{min-width:0;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:800}
.txFilterChevron{flex-shrink:0;color:#bda8ff;transition:transform .2s ease}
.txFilterTriggerOpen .txFilterChevron{transform:rotate(180deg)}
.txFilterMenu{position:absolute;left:0;right:0;top:calc(100% + 9px);z-index:50;max-height:min(440px,60vh);overflow-y:auto;overscroll-behavior:contain;padding:7px;border-radius:18px;border:1px solid rgba(168,142,250,.3);background:#151325;box-shadow:0 23px 65px rgba(0,0,0,.52),0 0 24px rgba(92,58,174,.1);scrollbar-width:thin;scrollbar-color:#584677 transparent}
.txFilterMenuGroup+.txFilterMenuGroup{border-top:1px solid rgba(172,152,244,.12);margin-top:6px;padding-top:6px}
.txFilterGroupLabel{padding:11px 12px 6px;font-size:10px;text-transform:uppercase;letter-spacing:.14em;color:#9689b9;font-weight:900}
.txFilterOption{display:flex;width:100%;align-items:center;justify-content:space-between;gap:10px;text-align:left;border:1px solid transparent;background:transparent;color:#e9e4fa;cursor:pointer;border-radius:11px;padding:10px 12px;font-family:inherit;transition:background .15s,border-color .15s}
.txFilterOption:hover,.txFilterOption:focus-visible{background:rgba(124,87,221,.16);outline:none}
.txFilterOptionActive{background:rgba(112,78,210,.23);border-color:rgba(167,139,250,.23)}
.txFilterOptionContent{display:flex;flex-direction:column;gap:4px;min-width:0}
.txFilterOptionContent strong{font-size:13px;font-weight:800}
.txFilterOptionContent small{font-size:11px;color:#9e96b9;font-weight:500}
.txFilterCheck{display:grid;place-items:center;flex-shrink:0;width:22px;height:22px;border-radius:50%;background:#6c46db;color:#fff;font-size:12px;font-weight:900}
@media(max-width:650px){.txFilterBar{padding:0;gap:0}.txFilterControls{width:100%}.txFilterMenu{max-height:min(430px,58vh)}}


/* Solana address and action controls within the original layout. */
.txFilterBar,.txListCard,.txRefundModal{color:#fff}
.txVerifyValue{min-width:0;max-width:min(320px,100%)}
.txVerifyRow{min-width:0}
.txRefundGameInfo{overflow-wrap:anywhere}
.txRefundGameTitle span{overflow-wrap:anywhere}
.txRefundModal .txError{margin:0 25px 10px}
.txSectionHeader{flex-wrap:wrap}
.txCopyBtn:focus-visible,.txRefundAction:focus-visible,.txRefundClose:focus-visible{outline:2px solid #b69cff;outline-offset:2px}
@media(max-width:520px){.txItemLeft{gap:8px;flex-wrap:wrap}.txItemMain{flex:1 1 100%;width:100%}.txVerifyValue{max-width:min(220px,100%)}.txItemRight{align-self:flex-start}.txRefundModal .txError{margin:0 12px 10px}}
`;

function safeString(value: any): string {
  return String(value ?? "").trim();
}

function safeBigInt(value: any): bigint {
  try {
    return BigInt(safeString(value) || "0");
  } catch {
    return 0n;
  }
}

function lamportsToSol4(value: string): string {
  try {
    const lamports = BigInt(value || "0");
    const sign = lamports < 0n ? "-" : "";
    const abs = lamports < 0n ? -lamports : lamports;
    const whole = abs / LAMPORTS_PER_SOL_BIGINT;
    const frac = (abs % LAMPORTS_PER_SOL_BIGINT)
      .toString()
      .padStart(9, "0")
      .slice(0, 4);
    return `${sign}${whole.toString()}.${frac}`;
  } catch {
    return "0.0000";
  }
}

function formatTimestamp(ms?: number) {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "";
  }
}

function txKey(tx: Tx) {
  return isTokenReward(tx.game) ? tx.hash : tx.signature || tx.hash;
}

function mergeUniqueTxs(rows: Tx[]): Tx[] {
  const map = new Map<string, Tx>();
  for (const row of rows) {
    const key = txKey(row);
    const prev = map.get(key);
    map.set(key, prev ? { ...prev, ...row } : row);
  }

  return [...map.values()].sort((a, b) => {
    const A = Number(a.timestampMs || 0);
    const B = Number(b.timestampMs || 0);
    if (A !== B) return B - A;
    return txKey(b).localeCompare(txKey(a));
  });
}

function isDisplayReceipt(tx: Tx) {
  return ["win", "loss", "refunded", "pending", "cancelled", "paid", "claimable", "converted", "staked", "unstaked", "burned"].includes(tx.status);
}

function statusMeta(status: TxStatus) {
  if (status === "staked") return { label: "STAKED", badge: "txBadge txBadgeRefund", dot: "txDot txDotRefund" };
  if (status === "unstaked") return { label: "UNSTAKED", badge: "txBadge txBadgeWin", dot: "txDot txDotWin" };
  if (status === "burned") return { label: "BURNED", badge: "txBadge txBadgeLoss", dot: "txDot txDotLoss" };
  if (status === "paid" || status === "converted") return { label: status === "paid" ? "PAID" : "CONVERTED", badge: "txBadge txBadgeWin", dot: "txDot txDotWin" };
  if (status === "claimable") return { label: "CLAIMABLE", badge: "txBadge txBadgeRefund", dot: "txDot txDotRefund" };
  if (status === "cancelled") return { label: "CANCELLED", badge: "txBadge txBadgeRefund", dot: "txDot txDotRefund" };
  if (status === "win") {
    return { label: "WIN", badge: "txBadge txBadgeWin", dot: "txDot txDotWin" };
  }
  if (status === "loss") {
    return { label: "LOSS", badge: "txBadge txBadgeLoss", dot: "txDot txDotLoss" };
  }
  if (status === "refunded") {
    return {
      label: "REFUND",
      badge: "txBadge txBadgeRefund",
      dot: "txDot txDotRefund",
    };
  }
  return {
    label: "PENDING",
    badge: "txBadge txBadgePending",
    dot: "txDot txDotPending",
  };
}


async function copyTextToClipboard(text: string) {
  const value = safeString(text);
  if (!value) return false;

  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {}

  try {
    const el = document.createElement("textarea");
    el.value = value;
    el.setAttribute("readonly", "true");
    el.style.position = "fixed";
    el.style.left = "-9999px";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}


// Reward history is read-only. Core token actions are verified against their exact SPL CPI;
// wallet-authorized burns are verified against parsed SPL burn instructions.
const WEEK_DISC = [189,31,84,251,1,211,185,155];
const CORE_TOKEN_ACTIONS = [
  { game: "xp", status: "converted", bytes: 24, disc: [31,146,30,36,41,7,218,17] },
  { game: "stake", status: "staked", bytes: 16, disc: [206,176,202,18,200,209,179,108] },
  { game: "unstake", status: "unstaked", bytes: 16, disc: [90,95,107,42,205,124,50,225] },
  { game: "stakeReward", status: "paid", bytes: 8, disc: [62,145,133,242,244,59,53,139] },
] as const;
// Bound the cold scan; older pages are fetched only when requested.
const XP_SCAN_SIZE = 10;
const GAME_CACHE_MS = 30_000;
const WEEK_CACHE_MS = 120_000;
const TOKEN_CACHE_MS = 60_000;
const FAILURE_COOLDOWN_MS = 10_000;
const MAX_RECEIPT_CACHE = 2_000;
const XP_RPC_DELAY_MS = 250;
const waitForXpRpc = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Never render the RPC's raw error: it can contain a private endpoint/API key.
function xpRpcFailure(error: unknown): { message: string; retryable: boolean } {
  const e = error as { code?: unknown; message?: unknown; status?: unknown } | null;
  const raw = String(e?.message ?? error ?? "");
  const code = String(e?.code ?? e?.status ?? "");
  if (code === "429" || /429|rate.limit|too many requests/i.test(raw)) return { message: "RPC rate limit reached", retryable: true };
  if (code === "-32601" || /method not found|not supported|does not support|unsupported method|not allowed|disabled|not permitted/i.test(raw)) return { message: "RPC does not support this history request", retryable: false };
  if (code === "401" || code === "403" || /\b(?:401|403)\b|unauthorized|forbidden|access denied/i.test(raw)) return { message: "RPC access denied for history requests", retryable: false };
  if (/non-mainnet/i.test(raw)) return { message: "RPC is not connected to Mainnet", retryable: false };
  if (/\b(?:500|502|503|504)\b|timeout|timed out|network|temporarily unavailable|failed to fetch|fetch failed|socket|ECONN/i.test(raw)) return { message: "RPC temporarily unavailable", retryable: true };
  return { message: "RPC history request failed", retryable: false };
}
type GameHistory = { rows: Tx[]; warning: string };
type RefundHistory = { rows:Tx[];claims:RefundableItem[];checkedAt:number;warning:string };
type TokenReceipt = { rows: Tx[]; incomplete: boolean };
type TokenHistory = { rows: Tx[]; before?: string; warning: string; incomplete: boolean; retryOlder?: string; headSignature?: string; headAt: number; scanFailed: boolean; exhausted: boolean };
type HistoryCache = {
  games: HistorySlot<GameHistory>; refunds: HistorySlot<RefundHistory>; weekly: HistorySlot<Tx[]>; tokens: HistorySlot<TokenHistory>;
  receipts: Map<string, TokenReceipt>;
};
// Memory only: no wallet history or endpoint credentials written to browser storage.
const historyCaches = new WeakMap<Connection, Map<string, HistoryCache>>();
function historyCache(connection: Connection, wallet: string): HistoryCache {
  let wallets = historyCaches.get(connection);
  if (!wallets) { wallets = new Map(); historyCaches.set(connection, wallets); }
  let cache = wallets.get(wallet);
  if (!cache) {
    cache = { games: newSlot(), refunds: newSlot(), weekly: newSlot(), tokens: newSlot(), receipts: new Map() };
    wallets.set(wallet, cache);
    if (wallets.size > 8) {
      const first = wallets.keys().next().value;
      if (first !== undefined) wallets.delete(first);
    }
  }
  else { wallets.delete(wallet); wallets.set(wallet,cache); }
  return cache;
}
function rememberReceipt(cache: Map<string, TokenReceipt>, signature: string, receipt: TokenReceipt) {
  cache.set(signature, receipt);
  if (cache.size > MAX_RECEIPT_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}
async function readWeeklyRewardHistory(connection: Connection, wallet: PublicKey, active:ActiveRead): Promise<Tx[]> {
  const { core } = await activeRead(active,()=>checked(connection));
  const accounts = await activeRead(active,()=>connection.getProgramAccounts(CORE, { commitment: "confirmed", filters: [
    { memcmp: { offset: 0, bytes: utils.bytes.bs58.encode(Uint8Array.from(WEEK_DISC)) } },
  ] }));
  const rows: Tx[] = [];
  for (const { pubkey, account: info } of accounts) {
    const week = decode(core, "week", info);
    if (!week.finalized) continue;
    if (!pda(CORE, "week", le64(week.id)).equals(pubkey)) throw Error("Invalid weekly reward account");
    if(!Array.isArray(week.leaders))throw Error("Invalid weekly reward roster");
    const matching=week.leaders.filter((leader:any)=>leader.wallet.equals(wallet));
    if(matching.length>1)throw Error("Duplicate weekly reward entry");
    const index=week.leaders.findIndex((leader:any)=>leader.wallet.equals(wallet));
    if (index < 0) continue;
    const budget = asBig(week.budget);
    if (budget < 0n) throw Error("Invalid weekly reward budget");
    if (budget === 0n) continue;
    const count = week.leaders.length;
    const splits: bigint[] = week.splits.slice(0, count).map((value: number) => BigInt(value));
    const denom = splits.reduce((sum, split) => sum + split, 0n);
    if (splits.length !== count || denom <= 0n || splits.some(split => split < 0n)) throw Error("Invalid weekly reward splits");
    const payout = index === count - 1
      ? budget - splits.slice(0, index).reduce((sum, split) => sum + budget * split / denom, 0n)
      : budget * splits[index] / denom;
    if(payout<0n||typeof week.leaders[index].claimed!=="boolean")throw Error("Invalid weekly payout state");
    if (payout === 0n) continue;
    rows.push({ hash: pubkey.toBase58(), game: "weekly", status: week.leaders[index].claimed ? "paid" : "claimable",
      amountLamports: payout.toString(), timestampMs: Number(asBig(week.end)) * 1000,
      weekId: week.id.toString(), weekPlace: index + 1 });
  }
  return rows;
}

function readU64At(bytes: Uint8Array, offset: number): bigint {
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(bytes[offset+i]);
  return value;
}
function tokenReceipts(tx: Awaited<ReturnType<Connection["getParsedTransaction"]>>, signature: string, wallet: PublicKey): { rows: Tx[]; incomplete: boolean } {
  const rows: Tx[] = [];
  let incomplete = false;
  if (!tokenEnabled || !tx || !tx.meta || tx.meta.err) return { rows, incomplete };
  const meta = tx.meta;
  const message = tx.transaction.message;
  const owner = wallet.toBase58();
  if (!message.accountKeys.some(key => key.signer && key.pubkey.equals(wallet))) return { rows, incomplete };
  const player = playerKey(wallet);
  const rewards = pda(CORE, "rewards");
  const mint = MINT.toBase58();
  const ata = tokenAccount(wallet).toBase58();
  const timestampMs = tx.blockTime == null ? undefined : tx.blockTime * 1000;
  type Instruction = typeof message.instructions[number];
  function readBurn(ix: Instruction, id: string) {
    if (!ix.programId.equals(TOKEN) || !("parsed" in ix)) return;
    const parsed = ix.parsed;
    const info = parsed?.info;
    if ((parsed?.type !== "burnChecked" && parsed?.type !== "burn") || info?.mint !== mint || info?.authority !== owner) return;
    // The app burns from the wallet's canonical ATA. Other owned accounts are
    // accepted only with matching pre-transaction owner/mint metadata.
    const sourceIndex = message.accountKeys.findIndex(key => key.pubkey.toBase58() === info.account);
    const owned = info.account === ata || meta.preTokenBalances?.some(balance =>
      balance.accountIndex === sourceIndex && balance.mint === mint && balance.owner === owner && balance.uiTokenAmount.decimals === 6);
    if (!owned) return;
    const raw = String(parsed.type === "burnChecked" ? info.tokenAmount?.amount ?? "" : info.amount ?? "");
    if ((parsed.type === "burnChecked" && info.tokenAmount?.decimals !== 6) || !/^\d+$/.test(raw) || BigInt(raw) <= 0n) { incomplete = true; return; }
    rows.push({ hash: `${signature}:${id}`, signature, game: "burn", status: "burned", amountLamports: "0", tokenUnits: raw, timestampMs });
  }
  message.instructions.forEach((ix, index) => {
    readBurn(ix, String(index));
    if (!ix.programId.equals(CORE) || !("data" in ix) || !("accounts" in ix)) return;
    try {
      const bytes = utils.bytes.bs58.decode(ix.data);
      const action = CORE_TOKEN_ACTIONS.find(item => item.disc.every((b,i) => bytes[i] === b));
      if (!action || !ix.accounts[1]?.equals(wallet)) return;
      const staking = action.game === "stake" || action.game === "unstake";
      const vault = pda(CORE, staking ? "stake-vault" : "reward-vault");
      if (bytes.length !== action.bytes || ix.accounts.length !== 8 || !ix.accounts[0].equals(pda(CORE,"config")) ||
          !ix.accounts[2].equals(player) || !ix.accounts[3].equals(rewards) || !ix.accounts[4].equals(MINT) ||
          !ix.accounts[5].equals(vault) || !ix.accounts[7].equals(TOKEN)) { incomplete = true; return; }
      const userTokens = ix.accounts[6].toBase58();
      const source = action.game === "stake" ? userTokens : vault.toBase58();
      const destination = action.game === "stake" ? vault.toBase58() : userTokens;
      const authority = action.game === "stake" ? owner : rewards.toBase58();
      const inner = meta.innerInstructions?.find(group => group.index === index)?.instructions ?? [];
      let units = 0n;
      for (const transfer of inner) {
        if (!transfer.programId.equals(TOKEN) || !("parsed" in transfer)) continue;
        const parsed = transfer.parsed;
        const info = parsed?.info;
        if (parsed?.type !== "transferChecked" || info?.source !== source || info?.destination !== destination ||
            info?.mint !== mint || info?.authority !== authority || info?.tokenAmount?.decimals !== 6) continue;
        const raw = String(info.tokenAmount.amount ?? "");
        if (/^\d+$/.test(raw)) units += BigInt(raw);
      }
      if (units <= 0n || (staking && units !== readU64At(bytes,8))) { incomplete = true; return; }
      rows.push({ hash: `${signature}:${index}`, signature, game: action.game, status: action.status,
        amountLamports: "0", tokenUnits: units.toString(), timestampMs,
        ...(action.game === "xp" ? { xpLimitMicros: readU64At(bytes,8).toString() } : {}) });
    } catch { incomplete = true; }
  });
  // Also include wallet-authorized SPL burns performed inside another instruction.
  for (const group of meta.innerInstructions ?? []) {
    group.instructions.forEach((ix, index) => readBurn(ix, `${group.index}:inner:${index}`));
  }
  return { rows, incomplete };
}
async function readXpRewardHistory(connection: Connection, wallet: PublicKey, cache: HistoryCache, active:ActiveRead, before?: string): Promise<TokenHistory> {
  await activeRead(active,()=>checked(connection));
  const previous = cache.tokens.value;
  const rows: Tx[] = [];
  let incomplete = previous?.incomplete ?? false;
  let cursor = before;
  let headSignature = before ? previous?.headSignature : undefined;
  let reachedPriorHead = false;
  let warning = "";
  const signatures = await activeRead(active,() => connection.getSignaturesForAddress(
    wallet, { limit: XP_SCAN_SIZE, ...(before ? { before } : {}) }, "finalized"
  )).catch(error => { if(error instanceof HistoryReadStopped)throw error; throw new Error(`Signature lookup: ${xpRpcFailure(error).message}`); });
  for (const entry of signatures) {
    assertHistoryActive(active);
    const existing = cache.receipts.get(entry.signature);
    if (!before && entry.signature === previous?.headSignature) reachedPriorHead = true;
    if (existing) {
      headSignature ??= entry.signature;
      rows.push(...existing.rows);
      cursor = entry.signature;
      continue;
    }
    if (entry.err) { rememberReceipt(cache.receipts, entry.signature, { rows: [], incomplete: false }); headSignature ??= entry.signature; cursor = entry.signature; continue; }
    // Only unseen finalized signatures need a parsed transaction lookup.
    await waitForXpRpc(XP_RPC_DELAY_MS);
    assertHistoryActive(active);
    let tx: Awaited<ReturnType<Connection["getParsedTransaction"]>>;
    try {
      tx = await activeRead(active,() => connection.getParsedTransaction(entry.signature, {
        commitment: "finalized", maxSupportedTransactionVersion: 0,
      }));
    } catch (error) {
      if(error instanceof HistoryReadStopped||!active())throw new HistoryReadStopped();
      warning = `${xpRpcFailure(error).message}. Verified token activity is retained; retry to continue.`;
      break;
    }
    if (!tx || !tx.meta) {
      // Stop at unavailable evidence; never move the cursor past it silently.
      warning="A finalized transaction could not be loaded. Retry to continue.";
      break;
    } else {
      try {
        const verified = tokenReceipts(tx, entry.signature, wallet);
        rows.push(...verified.rows); incomplete ||= verified.incomplete;
        // Cache negative matches too, but never cache unavailable/incomplete metadata.
        if (!verified.incomplete) rememberReceipt(cache.receipts, entry.signature, verified);
      } catch { incomplete = true; }
    }
    headSignature ??= entry.signature;
    cursor = entry.signature;
  }
  // Reuse the old tail only when the refreshed page actually reaches its prior
  // head, and does not already extend past its old cursor. Cached receipts from
  // unrelated, non-contiguous scans are not evidence of complete coverage.
  const reuseTail = !before && !warning && reachedPriorHead && previous &&
    (previous.exhausted || (previous.before !== undefined && !signatures.some(entry => entry.signature === previous.before)));
  const exhausted = !warning && (reuseTail ? Boolean(previous?.exhausted) : signatures.length < XP_SCAN_SIZE);
  const next = warning ? cursor : exhausted ? undefined : reuseTail ? previous?.before : cursor;
  return { rows: mergeUniqueTxs([...(previous?.rows ?? []), ...rows]), before: next, incomplete,
    headSignature, headAt: before ? previous?.headAt ?? 0 : Date.now(), scanFailed: Boolean(warning), exhausted,
    warning: [warning, incomplete ? "Some historical transactions could not be verified; only verified token activity is shown." : ""].filter(Boolean).join(" "),
    ...(warning && before ? { retryOlder: cursor ?? before } : {}) };

}

function displayIdForTx(tx: Tx) {
  if (tx.game === "weekly") return `Week #${tx.weekId} · Place #${tx.weekPlace}`;
  if (tx.game === "xp") return "XP to $DRIPZ Conversion";
  if (isTokenReward(tx.game)) return GAME_NAMES[tx.game];
  if (tx.game === "spin") return tx.spinSeq ? `Case #${tx.spinSeq}` : "Daily Case";
  return tx.game === "jackpot" ? `Jackpot • Round ${tx.hash.slice(0,8)}…` : `Game ${tx.hash.slice(0,8)}…`;
}
function getVerifyValue(tx: Tx) { return tx.signature || tx.hash; }
function SolInlineLamports({lamports, sign}: {lamports:string; sign:"+"|"-"|null}) {
  return <span className="txSolInline"><img src={SOLANA_SRC} className="txSolIcon" alt="SOL" draggable={false}/><span className="txSolAmt">{sign || ""}{lamportsToSol4(lamports)}</span></span>;
}


// The menu selects categories; individual receipts retain their action types.
function filterActivityRows(tab: TabKey, games: Tx[], weekly: Tx[], tokens: Tx[]): Tx[] {
  if (tab === "all") return mergeUniqueTxs([...games, ...weekly, ...tokens]);
  if (tab === "weekly") return weekly.filter(row => row.game === "weekly").slice().sort((a,b)=>(b.timestampMs??0)-(a.timestampMs??0));
  if (tab === "dripz") return mergeUniqueTxs(tokens.filter(row => isTokenReward(row.game)));
  return games.filter(row => row.game === tab);
}

type RoundRow={ publicKey:PublicKey; account:any };
function rowsFromRounds(rows:readonly RoundRow[],accountId:string):Tx[]{
  const result:Tx[]=[];
  for(const {publicKey:key,account:r} of rows){
    const e=r.entries.find((entry:any)=>entry.wallet.toBase58()===accountId);
    if(!e)continue;
    const id=key.toBase58(),game=gameForKind(r.kind);
    const prize=asBig(r.prize),wager=asBig(e.amount);
    if(prize<0n||wager<0n)throw Error("Invalid round amount");
    const won=r.state===2&&r.winner.toBase58()===accountId&&prize>0n;
    const status:TxStatus=r.state===3?(r.kind===2?"cancelled":e.claimed?"refunded":"pending"):r.state===2?(won?(e.claimed?"win":"pending"):"loss"):"pending";
    const ts=asBig(r.settledAt)>0n?asBig(r.settledAt):asBig(r.created);
    result.push({hash:id,game,status,amountLamports:(status==="win"?prize:status==="refunded"&&r.kind!==2?wager:0n).toString(),timestampMs:Number(ts)*1000,coinflipGameId:r.kind===0?id:undefined,jackpotRoundId:r.kind===1?id:undefined,spinId:r.kind===2?id:undefined,spinSeq:r.kind===2?r.caseSequence.toString():undefined,spinTier:r.kind===2&&r.state===2?String(r.outcome):undefined});
  }
  return result;
}
async function readGameHistory(connection:Connection,accountId:string,active:ActiveRead,previous?:GameHistory):Promise<GameHistory>{
  let archiveUnavailable=false;
  const groups=await Promise.allSettled([0,1,2].map(async kind=>{
    try{return rowsFromRounds(await activeRead(active,()=>cachedRounds(connection,kind)),accountId);}
    catch(error){
      if(error instanceof HistoryReadStopped||!active())throw new HistoryReadStopped();
      if(kind!==1)throw error;
      const retained=await activeRead(active,()=>cachedRetainedJackpots(connection));
      archiveUnavailable=true;
      return rowsFromRounds(retained,accountId);
    }
  }));
  assertHistoryActive(active);
  const result=groups.flatMap(group=>group.status==="fulfilled"?group.value:[]);
  const failedKinds=groups.flatMap((group,index)=>group.status==="rejected"?[gameForKind(index)]:[]);
  if(previous){
    const present=new Set(result.map(row=>row.hash));
    result.push(...previous.rows.filter(row=>!present.has(row.hash)&&(failedKinds.includes(row.game as GameKey)||(archiveUnavailable&&row.game==="jackpot"))));
  }
  return {rows:mergeUniqueTxs(result),warning:failedKinds.length?`Unable to refresh ${failedKinds.map(kind=>GAME_NAMES[kind]).join(", ")} history.`:archiveUnavailable?"Older Jackpot history is temporarily unavailable.":""
  };
}
// Refunds require retained, live accounts only. Never scan an archive to find
// an outstanding claim or treat an unavailable game kind as having no refunds.
async function readRefundHistory(connection:Connection,accountId:string,active:ActiveRead):Promise<RefundHistory>{
  const groups=await Promise.allSettled([0,1,2].map(async kind=>{
    const rounds=await activeRead(active,()=>kind===1?cachedRetainedJackpots(connection):cachedRounds(connection,kind));
    const claims:RefundableItem[]=[];
    for(const {publicKey,account:r} of rounds){
      if(r.kind!==kind||!roundKey(kind,r.creator,r.nonce).equals(publicKey))throw Error("Invalid live round");
      const item=eligibleAction(r,publicKey.toBase58(),accountId);
      if(item)claims.push(item);
    }
    return {claims,rows:rowsFromRounds(rounds,accountId)};
  }));
  assertHistoryActive(active);
  const failed=groups.flatMap((group,index)=>group.status==="rejected"?[gameForKind(index)]:[]);
  if(failed.length)return {rows:[],claims:[],checkedAt:0,warning:`Unable to verify ${failed.map(kind=>GAME_NAMES[kind]).join(", ")} eligible actions. Refresh to try again.`};
  const results=groups.flatMap(group=>group.status==="fulfilled"?[group.value]:[]);
  const claims=results.flatMap(group=>group.claims);
  if(new Set(claims.map(item=>item.id)).size!==claims.length)throw Error("Duplicate live round");
  return {rows:mergeUniqueTxs(results.flatMap(group=>group.rows)),claims,checkedAt:Date.now(),warning:""};
}
let transactionScopeId=0;
type TransactionScope={connection:Connection;accountId:string;network:unknown;adapter:unknown;route:boolean;id:number};
export default function TransactionsPanel(){
  const {connection}=useConnection();
  const {publicKey,connected,sendTransaction,wallet}=useWallet();
  const {network}=useDripzNetwork();
  const {pathname}=useLocation();
  const route=isTransactionsRoute(pathname);
  const accountId=connected?publicKey?.toBase58()||"":"";
  const scopeRef=useRef<TransactionScope|null>(null);
  const prior=scopeRef.current;
  if(!prior||prior.connection!==connection||prior.accountId!==accountId||prior.network!==network||prior.adapter!==wallet?.adapter||prior.route!==route)
    scopeRef.current={connection,accountId,network,adapter:wallet?.adapter,route,id:++transactionScopeId};
  const scope=scopeRef.current!;
  const isCurrent=useCallback(()=>scopeRef.current===scope&&scope.route,[scope]);
  if(!route)return null;
  return <TransactionCenter key={scope.id} connection={connection} accountId={accountId} publicKey={connected?publicKey:null} sendTransaction={sendTransaction} isCurrent={isCurrent}/>;
}
type CenterProps={connection:Connection;accountId:string;publicKey:PublicKey|null;sendTransaction:ReturnType<typeof useWallet>["sendTransaction"];isCurrent:()=>boolean};
function TransactionCenter({connection,accountId,publicKey,sendTransaction,isCurrent}:CenterProps){
  const [activeTab,setActiveTab] = useState<TabKey>("all");
  const [filterOpen,setFilterOpen] = useState(false);
  const [refundModalOpen,setRefundModalOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const refundDialogRef=useRef<HTMLElement>(null);
  const cache = useMemo(() => historyCache(connection, accountId), [connection, accountId]);
  const mounted=useRef(false);
  useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const active=useCallback(()=>mounted.current&&isCurrent()&&!!accountId,[isCurrent,accountId]);
  const pendingFeedback = useRef<{ sound: TransactionFeedback; at: number }[]>([]);
  const feedback = useCallback((sound: TransactionFeedback, message: string) => {
    if (!active()) return;
    if (sound === "uiSuccess") notify.success(message);
    else notify.error(message);
    if (document.hidden) pendingFeedback.current.push({ sound, at: Date.now() });
    else playSound(sound);
  }, [active]);
  useEffect(() => {
    const flush = () => {
      if (document.hidden || !active()) return;
      const queued = pendingFeedback.current.splice(0);
      for (const item of queued) if (Date.now() - item.at < 30_000) playSound(item.sound);
    };
    document.addEventListener("visibilitychange", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      pendingFeedback.current = [];
    };
  }, [active]);
  const [gameHistory,setGameHistory] = useState<GameHistory | undefined>(() => cache.games.value);
  const [refundHistory,setRefundHistory]=useState<RefundHistory|undefined>(()=>cache.refunds.value);
  const [refundLoading,setRefundLoading]=useState(false);
  const [refundReadError,setRefundReadError]=useState("");
  const [weeklyRows,setWeeklyRows] = useState<Tx[]>(() => cache.weekly.value ?? []);
  const [tokenHistory,setTokenHistory] = useState<TokenHistory | undefined>(() => cache.tokens.value);
  const [weeklyError,setWeeklyError] = useState("");
  const [tokenError,setTokenError] = useState("");
  const [weeklyLoading,setWeeklyLoading] = useState(false);
  const [tokenLoading,setTokenLoading] = useState(false);
  const [page,setPage] = useState(0);
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState(() => cache.games.value?.warning ?? "");
  const [actionError,setActionError] = useState("");
  const [refundingKey,setRefundingKey] = useState<string|null>(null);
  const actionLock = useRef(false);
  const [,setSubmissionRevision]=useState(0);
  const [checkingSubmission,setCheckingSubmission]=useState(false);
  useEffect(()=>{
    const change=()=>setSubmissionRevision(v=>v+1);
    window.addEventListener(SUBMISSION_EVENT,change);window.addEventListener("storage",change);
    return()=>{window.removeEventListener(SUBMISSION_EVENT,change);window.removeEventListener("storage",change);};
  },[]);
  const pending=accountId?pendingSubmission(accountId):null;
  const reviewingPending=!!pending&&!submissionInFlight(accountId);
  const selectedFilterLabel=FILTER_OPTIONS.flatMap(g=>g.items).find(i=>i.value===activeTab)?.label||"All Transactions";
  const refresh=useCallback(async(manual=false)=>{
    if(!active()||actionLock.current)return;
    setLoading(true);setError("");
    try{
      const snapshot=await readSlot(cache.games,cache.games.value?.warning?FAILURE_COOLDOWN_MS:manual?15_000:GAME_CACHE_MS,active,
        ()=>readGameHistory(connection,accountId,active,cache.games.value));
      if(active()){setGameHistory(snapshot);setError(snapshot.warning);}
    }catch(e){if(active()&&!(e instanceof HistoryReadStopped))setError("Unable to load Solana history. Retry to refresh.");}
    finally{if(active())setLoading(false);}
  },[connection,accountId,cache,active]);
  const refreshRefunds=useCallback(async(afterAction=false,kind?:GameKey)=>{
    if(!active()||(!afterAction&&actionLock.current))return;
    setRefundLoading(true);setRefundReadError("");
    try{
      if(afterAction){
        // Ensure an older in-flight read cannot overwrite a confirmed update.
        await Promise.allSettled([cache.games.pending,cache.refunds.pending].filter(Boolean));
        assertHistoryActive(active);
        cache.refunds.at=0;cache.refunds.failedAt=undefined;cache.games.at=0;
        invalidateRounds(connection,kind===undefined?undefined:kind==="coinflip"?0:kind==="jackpot"?1:2);
      }
      const snapshot=await readSlot(cache.refunds,afterAction?0:cache.refunds.value?.warning?FAILURE_COOLDOWN_MS:15_000,active,
        ()=>readRefundHistory(connection,accountId,active));
      if(!active())return;
      setRefundHistory(snapshot);
      setRefundReadError(snapshot.warning);
      if(!snapshot.warning&&afterAction&&cache.games.value){
        // Reconcile the live receipts without throwing away earlier archived history.
        const old=cache.games.value;
        const updated={...old,rows:mergeUniqueTxs([...old.rows,...snapshot.rows])};
        cache.games.value=updated;
        setGameHistory(updated);
      }
    }catch(e){if(active()&&!(e instanceof HistoryReadStopped))setRefundReadError("Unable to check eligible actions. Refresh to try again.");}
    finally{if(active())setRefundLoading(false);}
  },[connection,accountId,cache,active]);
  async function reviewSubmission(){
    if(!active()||actionLock.current||submissionInFlight(accountId))return;
    actionLock.current=true;setCheckingSubmission(true);
    try{
      const status=await activeRead(active,()=>checkPendingSubmission(connection,accountId));
      if(status==="confirmed"){feedback("uiSuccess","Transaction confirmed.");await refreshRefunds(true);}
      else if(status==="failed"){feedback("uiError","Transaction failed on-chain.");await refreshRefunds(true);}
      else if(status==="pending")feedback("uiError","Confirmation is still unavailable. Check wallet history.");
      else feedback("uiSuccess","No pending transaction to review.");
    }catch(e){if(active()&&!(e instanceof HistoryReadStopped))feedback("uiError","Unable to check transaction status.");}
    finally{actionLock.current=false;if(active())setCheckingSubmission(false);}
  }
  function dismissSubmission(){
    if(!active()||actionLock.current)return;
    const previous=pendingSubmission(accountId);
    if(!localMarkerCanBeCleared(previous,previous,submissionInFlight(accountId)))return;
    if(!window.confirm("Only clear this local marker after checking wallet history and confirming no transaction was submitted. This cannot cancel an on-chain transaction."))return;
    if(!active()||!localMarkerCanBeCleared(previous,pendingSubmission(accountId),submissionInFlight(accountId)))return;
    try{acknowledgePendingSubmission(accountId);void refreshRefunds(true);}catch{feedback("uiError","Transaction is still in progress.");}
  }
  const refreshWeekly=useCallback(async(manual=false)=>{
    if(!active())return;
    setWeeklyLoading(true);setWeeklyError("");
    try{
      const snapshot=await readSlot(cache.weekly,manual?30_000:WEEK_CACHE_MS,active,()=>readWeeklyRewardHistory(connection,new PublicKey(accountId),active));
      if(active())setWeeklyRows(snapshot);
    }catch(e){if(active()&&!(e instanceof HistoryReadStopped))setWeeklyError(`Weekly reward history: ${xpRpcFailure(e).message}. Retry to refresh.`);}
    finally{if(active())setWeeklyLoading(false);}
  },[connection,accountId,cache,active]);
  const tokenLock=useRef(false);
  const refreshTokens=useCallback(async(manual=false,olderBefore?:string)=>{
    if(!tokenEnabled||!active()||tokenLock.current)return;
    tokenLock.current=true;setTokenLoading(true);setTokenError("");
    try{
      const previous=cache.tokens.value,ttl=manual?15_000:TOKEN_CACHE_MS,now=Date.now();
      const useCached=previous&&!cache.tokens.pending&&(
        (previous.scanFailed&&isFresh(cache.tokens.at,now,FAILURE_COOLDOWN_MS))||
        (!olderBefore&&!previous.scanFailed&&isFresh(previous.headAt,now,ttl)));
      const snapshot=useCached?previous:await readSlot(cache.tokens,0,active,
        ()=>readXpRewardHistory(connection,new PublicKey(accountId),cache,active,olderBefore));
      if(active())setTokenHistory(snapshot);
    }catch(e){if(active()&&!(e instanceof HistoryReadStopped))setTokenError(`DRIPZ token history: ${xpRpcFailure(e).message}. Retry to refresh.`);}
    finally{tokenLock.current=false;if(active())setTokenLoading(false);}
  },[connection,accountId,cache,active]);

  // No intervals, websocket subscriptions, visibility refreshes or focus polling.
  // A source loads once per route/wallet scope, then only on requested actions.
  const openedSources=useRef({games:false,weekly:false,tokens:false});
  useEffect(()=>{
    if(!active())return;
    if((activeTab==="all"||activeTab==="coinflip"||activeTab==="jackpot"||activeTab==="spin")&&!openedSources.current.games){
      openedSources.current.games=true;void refresh();
    }
    if((activeTab==="all"||activeTab==="weekly")&&!openedSources.current.weekly){
      openedSources.current.weekly=true;void refreshWeekly();
    }
    if(tokenEnabled&&(activeTab==="all"||activeTab==="dripz")&&!openedSources.current.tokens){
      // Delay only the initial token scan; cleanup cancels an unstarted scan.
      const timer=window.setTimeout(()=>{
        if(!active()||openedSources.current.tokens)return;
        openedSources.current.tokens=true;void refreshTokens();
      },activeTab==="all"?350:0);
      return()=>window.clearTimeout(timer);
    }
  },[activeTab,active,refresh,refreshWeekly,refreshTokens]);
  const rows=gameHistory?.rows??EMPTY_TXS;
  const refundableItems=refundHistory?.claims??EMPTY_CLAIMS;
  const xpRows=tokenHistory?.rows??EMPTY_TXS;
  const xpBefore=tokenHistory?.before;
  const rewardIssues={weekly:weeklyError,xp:tokenError||tokenHistory?.warning||""};
  const rewardLoading=tokenLoading;
  const refundError=refundReadError||refundHistory?.warning||(!refundHistory&&!refundLoading?"Refresh to check eligible actions.":"");
  useEffect(()=>{
    if(!filterOpen)return;
    const pointer=(event:PointerEvent)=>{if(!filterMenuRef.current?.contains(event.target as Node))setFilterOpen(false);};
    const key=(event:KeyboardEvent)=>{if(event.key==="Escape"){playTransactionClick();setFilterOpen(false);filterButtonRef.current?.focus();}};
    document.addEventListener("pointerdown",pointer);document.addEventListener("keydown",key);
    return()=>{document.removeEventListener("pointerdown",pointer);document.removeEventListener("keydown",key);};
  },[filterOpen]);
  useEffect(()=>{
    if(!refundModalOpen)return;
    const root=refundDialogRef.current;
    const oldOverflow=document.body.style.overflow;document.body.style.overflow="hidden";
    root?.querySelector<HTMLButtonElement>(".txRefundClose")?.focus();
    const key=(event:KeyboardEvent)=>{
      if(event.key==="Escape"){event.preventDefault();playTransactionClick();setRefundModalOpen(false);}
      else if(event.key==="Tab"){
        const items=Array.from(root?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],[tabindex="0"]')??[]);
        const first=items[0],last=items[items.length-1];
        if(first&&last&&(event.shiftKey?(document.activeElement===first||!root?.contains(document.activeElement)):(document.activeElement===last||!root?.contains(document.activeElement)))){event.preventDefault();(event.shiftKey?last:first).focus();}
      }
    };
    window.addEventListener("keydown",key);return()=>{window.removeEventListener("keydown",key);if(document.body.style.overflow==="hidden")document.body.style.overflow=oldOverflow;filterButtonRef.current?.focus();};
  },[refundModalOpen]);
  const claim=useCallback(async(item:RefundableItem)=>{
    if(!active()||!publicKey||actionLock.current||refundLoading||refundError||pendingSubmission(accountId)||submissionInFlight(accountId))return;
    actionLock.current=true;setRefundingKey(item.id);setActionError("");
    try{
      const key=new PublicKey(item.id);
      // Use the program-owned live account only, never archive fallback, and
      // compare exact eligible action, wallet, amount and round PDA before building.
      const r=await activeRead(active,()=>account(connection,"games","round",key,true));
      if(!r||r.__archived||!roundKey(r.kind,r.creator,r.nonce).equals(key))throw Error("Round no longer available.");
      const latest=eligibleAction(r,key.toBase58(),accountId);
      if(!sameAction(latest,item))throw Error("Eligible action changed. Refresh refunds.");
      const transaction=await activeRead(active,()=>item.status==="CANCEL"?buildCancelFlip(connection,publicKey,key):r.kind===2?buildCaseClaim(connection,publicKey,key):buildClaim(connection,publicKey,key));
      assertHistoryActive(active);
      await sendChecked(connection,publicKey,transaction,(tx,c,opts)=>{
        if(!active()||c!==connection)throw new WalletContextChangedError("Wallet changed. Try again.");
        return sendTransaction(tx,c,opts);
      });
      if(active()){
        feedback("uiSuccess",item.status==="CANCEL"?"Game cancelled successfully.":item.status==="PAYOUT"?"Payout claimed successfully.":"Refund claimed successfully.");
        await refreshRefunds(true,item.kind);
      }
    }catch(e:any){if(active()){
      const raw=String(e?.message??"");
      const message=e instanceof SubmissionUncertainError||pendingSubmission(accountId)?"Transaction status is uncertain. Check status before retrying.":
        ["Round no longer available.","Eligible action changed. Refresh refunds."].includes(raw)?raw:
        /user (?:rejected|declined)|cancelled by user|canceled by user|4001/i.test(raw)?"Transaction approval cancelled or rejected.":"Unable to confirm transaction. Check your wallet and refresh before retrying.";
      if(raw==="Round no longer available."||raw==="Eligible action changed. Refresh refunds."){
        cache.refunds.at=0;cache.refunds.failedAt=undefined;
        invalidateRounds(connection,item.kind==="coinflip"?0:item.kind==="jackpot"?1:2);
        setRefundReadError("Eligible action changed. Refresh refunds.");
      }
      setActionError(message);feedback("uiError",message);
    }}finally{actionLock.current=false;if(active())setRefundingKey(null);}
  },[active,connection,accountId,publicKey,sendTransaction,refreshRefunds,refundLoading,refundError,feedback,cache]);
  const refundableTotalLamports=useMemo(()=>refundableItems.reduce((sum,item)=>sum+safeBigInt(item.wagerLamports),0n).toString(),[refundableItems]);
  const activeTxs=useMemo(()=>filterActivityRows(activeTab, rows, weeklyRows, xpRows),[activeTab,rows,weeklyRows,xpRows]);
  const showWeekly = activeTab === "all" || activeTab === "weekly";
  const showXp = tokenEnabled && (activeTab === "all" || activeTab === "dripz");
  const showGameHistory = activeTab === "all" || activeTab === "coinflip" || activeTab === "jackpot" || activeTab === "spin";
  // One silent notification per continuous failure, per history source.
  // Ignore temporary clearing of error state while a retry is in progress.
  const historyFailures = useRef({ games: false, weekly: false, tokens: false });
  useEffect(() => {
    if (!active()||document.hidden) return;
    const report = (source: keyof typeof historyFailures.current, busy: boolean, issue: string, relevant: boolean) => {
      if (busy) return;
      if (!issue) { historyFailures.current[source] = false; return; }
      if (!relevant || historyFailures.current[source]) return;
      historyFailures.current[source] = true;
      notify.error(issue);
    };
    report("games", loading, error, showGameHistory || refundModalOpen);
    report("weekly", weeklyLoading, rewardIssues.weekly, showWeekly);
    report("tokens", tokenLoading, rewardIssues.xp, showXp);
  }, [active, loading, error, showGameHistory, refundModalOpen, weeklyLoading, rewardIssues.weekly, showWeekly, tokenLoading, rewardIssues.xp, showXp]);
  const historyLoading = (showGameHistory && loading) || (showWeekly && weeklyLoading) || (showXp && tokenLoading);
  const refreshHistory = () => { if (showGameHistory) void refresh(true); if (showWeekly) void refreshWeekly(true); if (showXp) void refreshTokens(true); };
  useEffect(()=>{setPage(p=>Math.min(p,Math.max(0,Math.ceil(activeTxs.length/PAGE_SIZE)-1)));},[activeTxs.length]);
  const title=activeTab==="all"?"Transactions":activeTab==="jackpot"?"Jackpot Games":activeTab==="coinflip"?"Coinflip Games":activeTab==="weekly"?"Leaderboard Rewards":activeTab==="dripz"?"$DRIPZ":"Daily Cases";
  if(!accountId)return <div className="txOuter" data-dripz-weather-region="page" style={{"--transactions-bg":`url(${BG_SRC})`} as any}><style>{PULSE_CSS+TX_JP_THEME_CSS}</style><SeasonalBackdrop /><div className="txInner" data-dripz-weather-content><div data-dripz-weather-surface="transaction-header" className="txTopBar"><div className="txTopLeft"><div className="txTitle">Activity history</div><div className="txSub">Connect your wallet to view history.</div></div><div className="txTopRight"><div className="txPill" style={{opacity:.75}}><span className="txPillDot" style={{opacity:.55}}/>Disconnected</div></div></div><div data-dripz-weather-surface="transaction-empty" className="txCard"><div className="txCardInner"><div style={{color:"#a2a2a2",fontWeight:900,fontSize:12}}>Connect wallet to see transactions.</div></div></div></div></div>;
  return (
    <div className="txOuter" data-dripz-weather-region="page" onClickCapture={transactionClickCapture} style={{"--transactions-bg":`url(${BG_SRC})`} as any}>
      <style>{PULSE_CSS+TX_JP_THEME_CSS}</style><SeasonalBackdrop />
      <div className="txInner" data-dripz-weather-content>
        <div data-dripz-weather-surface="transaction-filters" className="txFilterBar">
          <div className="txFilterControls" ref={filterMenuRef}>
            <label className="txFilterLabel" id="dripz-history-label"></label>
            <button ref={filterButtonRef} type="button" className={`txFilterTrigger${filterOpen?" txFilterTriggerOpen":""}`} aria-expanded={filterOpen} aria-labelledby="dripz-history-label dripz-history-value" onClick={()=>setFilterOpen(v=>!v)}>
              <span className="txFilterTriggerIcon" aria-hidden="true">▦</span><span id="dripz-history-value" className="txFilterTriggerText">{selectedFilterLabel}</span><svg className="txFilterChevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
            </button>
            {filterOpen&&<div className="txFilterMenu" aria-label="Transaction category">
              {FILTER_OPTIONS.map(group=><div className="txFilterMenuGroup" key={group.group}><div className="txFilterGroupLabel">{group.group}</div>{group.items.map(item=><button type="button" key={item.value} className={`txFilterOption${activeTab===item.value?" txFilterOptionActive":""}`} aria-pressed={item.value!=="refunds"?activeTab===item.value:undefined} onClick={()=>{setFilterOpen(false);if(item.value==="refunds"){setActionError("");setRefundModalOpen(true);void refreshRefunds();return;}setActiveTab(item.value);setPage(0);filterButtonRef.current?.focus();}}><span className="txFilterOptionContent"><strong>{item.label}</strong>{item.detail&&<small>{item.detail}</small>}</span>{activeTab===item.value&&<span className="txFilterCheck" aria-hidden="true">✓</span>}</button>)}</div>)}
            </div>}
          </div>
        </div>
        {showGameHistory&&error&&<div className="txSectionHint" role="status">Game history unavailable or incomplete. <button className="txCopyBtn" disabled={loading} onClick={()=>void refresh(true)}>Retry</button></div>}
        {showWeekly&&rewardIssues.weekly&&<div className="txSectionHint" role="status">Weekly reward history unavailable. <button type="button" className="txCopyBtn" disabled={weeklyLoading} onClick={()=>void refreshWeekly(true)}>Retry</button></div>}
        {showXp&&rewardIssues.xp&&<div className="txSectionHint" role="status">DRIPZ token history unavailable or incomplete. <button type="button" className="txCopyBtn" disabled={rewardLoading} onClick={()=>void refreshTokens(true,tokenHistory?.retryOlder)}>Retry</button></div>}
        {<HistorySection title={title} txs={activeTxs} page={page} loading={historyLoading} hint={activeTab==="weekly"?"Finalized weekly rewards · dates show the week end, not the claim date":activeTab==="dripz"?"Finalized DRIPZ activity · up to 10 wallet transactions per scan":activeTab==="all"?"Available on-chain game and reward history · refresh on demand":"Retained on-chain game history"} onPrev={()=>setPage(p=>Math.max(0,p-1))} onNext={()=>setPage(p=>Math.min(Math.max(0,Math.ceil(activeTxs.length/PAGE_SIZE)-1),p+1))} onRefresh={refreshHistory} onFeedback={feedback}/> }
        {activeTab==="all"&&<div className="txSectionHint"><a className="txCopyBtn" href="/airdrop">Claim earlier airdrop rewards</a></div>}
        {showXp&&xpBefore&&<div className="txSectionHint"><button type="button" className="txCopyBtn" disabled={rewardLoading} onClick={()=>void refreshTokens(true,xpBefore)}>{rewardLoading?"Scanning…":"Scan older token activity"}</button></div>}
        {refundModalOpen&&<div className="txRefundOverlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget){playTransactionClick();setRefundModalOpen(false);}}}>
          <section ref={refundDialogRef} data-dripz-weather-region="panel" data-dripz-weather-position="relative" className="txRefundModal" role="dialog" aria-modal="true" aria-labelledby="txRefundHeading">
            <SeasonalBackdrop mode="panel" /><div data-dripz-weather-surface="refund-header" className="txRefundTop"><div className="txRefundHeadingWrap"><span className="txRefundIcon" aria-hidden="true">↺</span><div><h2 id="txRefundHeading">Refunds</h2><p>Claim available payouts and refunds.</p></div></div><button autoFocus className="txRefundClose" type="button" onClick={()=>setRefundModalOpen(false)} aria-label="Close refunds">✕</button></div>
            <div className="txRefundStats"><div data-dripz-weather-surface="refund-stat" className="txRefundStat"><span>Eligible games</span><strong>{refundLoading?"…":refundError?"—":refundableItems.length}</strong></div><div data-dripz-weather-surface="refund-stat" className="txRefundStat"><span>Available amount</span><strong>{refundLoading?"…":refundError?"—":<SolInlineLamports lamports={refundableTotalLamports} sign={null}/>}</strong></div><div className="txRefundStat txRefundBlock"><span>Last checked</span><strong>{!refundError&&refundHistory?.checkedAt ? new Date(refundHistory.checkedAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) : "—"}</strong></div></div>
            <div className="txRefundListHead"><span>ELIGIBLE CLAIMS &amp; REFUNDS</span><button type="button" className="txRefundRefresh" disabled={refundLoading||!!refundingKey||checkingSubmission} onClick={()=>{setActionError("");void refreshRefunds();}}>{refundLoading?"Checking…":"↻ Refresh"}</button></div>
            {reviewingPending&&<div className="txSectionHint" role="status" style={{padding:"0 25px 10px"}}>
              Previous transaction needs review. {pending?.signature&&<a href={`https://explorer.solana.com/tx/${pending.signature}`} target="_blank" rel="noopener noreferrer">View transaction</a>}
              <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:8}}><button type="button" className="txRefundRefresh" onClick={()=>void reviewSubmission()} disabled={checkingSubmission}>Check status</button>{pending?.signature===null&&<><a href={`https://explorer.solana.com/address/${accountId}`} target="_blank" rel="noopener noreferrer">Review wallet history</a><button type="button" className="txRefundRefresh" onClick={dismissSubmission} disabled={checkingSubmission}>Clear local marker</button></>}</div>
            </div>}
            {actionError&&!reviewingPending&&<div className="txSectionHint" role="status" style={{padding:"0 25px 10px"}}>{actionError}</div>}
            <div className="txRefundList">{refundLoading?<div className="txRefundEmpty">Checking your eligible games…</div>:refundError?<div className="txRefundEmpty">Unable to verify eligible actions. Refresh to try again.</div>:refundableItems.length===0?<div className="txRefundEmpty"><span className="txRefundEmptyIcon">✓</span><strong>All caught up</strong><span>No eligible claims or refunds are available at this time.</span></div>:refundableItems.map(item=><div key={item.id} className="txRefundGame"><div className="txRefundGameInfo"><div className="txRefundGameTitle">{GAME_NAMES[item.kind]} <span title={item.id}>Game {item.id.slice(0,8)}…</span></div><div className="txRefundGameReason">{item.reason} · {item.status}</div><div className="txRefundGameAmount"><SolInlineLamports lamports={item.wagerLamports} sign={null}/></div></div><button type="button" className="txRefundAction" disabled={!!refundingKey||!!pending||checkingSubmission||submissionInFlight(accountId)} onClick={()=>void claim(item)}>{refundingKey===item.id?"Processing…":item.status==="CANCEL"?"Cancel game":item.status==="PAYOUT"?"Claim payout":"Claim refund"}</button></div>)}</div>
          </section>
        </div>}
      </div>
    </div>
  );
}

function HistorySection({title,txs,page,loading,hint,onPrev,onNext,onRefresh,onFeedback}:{title:string;txs:Tx[];page:number;loading:boolean;hint:string;onPrev:()=>void;onNext:()=>void;onRefresh:()=>void;onFeedback:(sound:TransactionFeedback,message:string)=>void}) {
  const displayTxs=useMemo(()=>txs.filter(isDisplayReceipt),[txs]);
  const totalPages=Math.max(1,Math.ceil(displayTxs.length/PAGE_SIZE));
  const safePage=Math.min(page,totalPages-1);
  const visible=displayTxs.slice(safePage*PAGE_SIZE,(safePage+1)*PAGE_SIZE);
  return <div data-dripz-weather-surface="transaction-section" className="txSection"><div className="txSectionHeader"><div><div className="txSectionTitle">{title}</div><div className="txSectionHint" style={{marginTop:6}}>{hint}</div></div><button type="button" className="txCopyBtn" onClick={onRefresh} disabled={loading}>{loading?"Refreshing…":"Refresh"}</button></div>
  <div data-dripz-weather-surface="transaction-list" className="txListCard"><div className="txListInner">{visible.length===0?<div className="txEmpty" style={{padding:20}}>{loading?"Loading recent activity…":"No transaction history available yet."}</div>:visible.map(tx=>{
    const meta=statusMeta(tx.status);const verify=getVerifyValue(tx);const ts=formatTimestamp(tx.timestampMs);
    const amountNode:ReactNode=isTokenReward(tx.game)?<span className="txSolInline"><img src={DRIPZ_SRC} className="txSolIcon" alt="DRIPZ" draggable={false}/><span className="txSolAmt">{tx.game==="stake"||tx.game==="burn"?"-":"+"}{amount(BigInt(tx.tokenUnits ?? "0"),6)}</span></span>:tx.status==="win"||tx.status==="refunded"||tx.status==="paid"||tx.status==="claimable"?<SolInlineLamports lamports={tx.amountLamports} sign={tx.status==="claimable"?null:"+"}/>:(tx.status==="loss"||tx.status==="cancelled")?<span style={{opacity:.85}}>—</span>:<span style={{opacity:.75}}>…</span>;
    return <div key={txKey(tx)} data-dripz-weather-surface="transaction-row" className="txItemRow"><div className="txItemLeft"><span className={meta.dot}/><span className={meta.badge}>{meta.label}</span><div className="txItemMain"><div className="txLabelPlain" title={tx.hash}>{displayIdForTx(tx)}</div><div className="txTs">{tx.game==="weekly"?"Week ended: ":""}{ts||"Date unavailable"}</div>{tx.game==="xp"&&tx.xpLimitMicros&&<div className="txTs">Requested maximum: {amount(BigInt(tx.xpLimitMicros),6)} XP</div>}{tx.game==="spin"&&tx.spinTier!==undefined&&<div className="txTs">Tier {tx.spinTier}</div>}
    <div className="txVerifyRow"><span className="txVerifyLabel">Verify</span><span className="txVerifyValue" title={verify}>{verify}</span><button type="button" className="txCopyBtn" onClick={async()=>{if(await copyTextToClipboard(verify)){onFeedback("uiSuccess", "Transaction ID copied.");}else onFeedback("uiError", "Unable to copy transaction ID.");}}>Copy</button>{tx.game!=="weekly"&&!isTokenReward(tx.game)&&<button type="button" className="txCopyBtn" onClick={()=>window.dispatchEvent(new CustomEvent("dripz-open-verify",{detail:{mode:tx.game,input:verify}}))}>Verify</button>}{tx.game==="weekly"&&tx.status==="claimable"&&<a className="txCopyBtn" href={`/weekly-claims?week=${encodeURIComponent(tx.weekId||"")}`} style={{textDecoration:"none",display:"inline-flex",alignItems:"center"}}>Claim rewards</a>}<a className="txCopyBtn" href={`https://solscan.io/${isTokenReward(tx.game)?"tx":"account"}/${encodeURIComponent(verify)}`} target="_blank" rel="noreferrer" style={{textDecoration:"none",display:"inline-flex",alignItems:"center"}}>Solscan</a></div></div></div><div className="txItemRight"><div className="txAmount">{amountNode}</div><span className="txActivityGame">{GAME_NAMES[tx.game]}</span></div></div>;
  })}{totalPages>1&&<div className="txPager"><button className="txPagerBtn" type="button" onClick={onPrev} disabled={safePage===0}>◀</button><div className="txPagerText">Page {safePage+1} of {totalPages}</div><button className="txPagerBtn" type="button" onClick={onNext} disabled={safePage>=totalPages-1}>▶</button></div>}</div></div></div>;
}
