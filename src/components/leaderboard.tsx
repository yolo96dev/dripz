"use client";

import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";


import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from "react";
import { playSound, unlockAudio } from "@/audio";
import { notify } from "../notifications/index";
import type { CSSProperties } from "react";
import { asBig } from "@/solana/client";
import { cachedRounds } from "@/solana/actions";
import { sharedSolPrice, type SolPrice } from "@/solana/sharedSolPrice";
import { safeProfileImage } from "@/lib/jackpotSafety";
import { createLeaderboardReadCache, validateRows, rankRows, metricLamports, isFresh, LEADERBOARD_POLL_MS, LEADERBOARD_CACHE_MS, LEADERBOARD_STALE_MS, LEADERBOARD_PROFILE_DEBOUNCE_MS, MIN_REFRESH_GAP_MS, type Row, type Mode } from "@/lib/leaderboardSafety";
import { playerRows, xpView, statsFor } from "@/solana/restored";
import { useConnection } from "@solana/wallet-adapter-react";
import PlayerProfilePopup from "@/components/PlayerProfilePopup";
import DripzImg from "@/assets/dripz.png";
import SolanaLogo from "@/assets/solana.png";
import BgImg from "@/assets/bg.png";

const DRIPZ_FALLBACK_SRC = (DripzImg as any)?.src ?? (DripzImg as any);
const SOLANA_SRC = (SolanaLogo as any)?.src ?? (SolanaLogo as any);
const BG_SRC = (BgImg as any)?.src ?? (BgImg as any);

const LEADERBOARD_DRIP_SHAPES = [
  "M0 0H120V16Q114 7 108 16C102 24 110 33 103 34S100 12 92 13Q83 10 79 19T70 18Q63 5 54 14C46 22 52 38 44 38S41 13 30 14Q20 9 17 23T9 23L0 16Z",
  "M0 0H120V12Q108 8 96 19T72 23Q61 23 53 15T29 13Q14 22 0 18Z",
  "M0 0H120V20Q111 7 106 18T97 22Q90 7 81 14C72 20 78 39 69 39S68 13 57 13Q47 8 42 20T32 23Q25 8 17 16T8 30L0 17Z",
  "M0 0H120V16Q112 9 106 19T94 21Q86 10 78 20T64 29Q57 29 56 19T39 15Q32 23 24 19T12 14L0 23Z",
  "M0 0H120V24Q112 10 104 20T90 28Q83 28 81 18T64 16Q54 33 43 22T25 15Q13 33 6 21L0 17Z M13 6a6 4 0 1 0 12 0a6 4 0 1 0 -12 0 M70 6a7 4 0 1 0 14 0a7 4 0 1 0 -14 0"
] as const;

function LeaderboardSignatureDrip({ shape }: { shape: 0 | 2 | 4 }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const path = LEADERBOARD_DRIP_SHAPES[shape];
  return (
    <svg className="leaderboardSignatureDrip" viewBox="0 0 120 40" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}-shade`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#fff" stopOpacity=".76"/><stop offset=".09" stopColor="#fff" stopOpacity=".22"/><stop offset=".24" stopColor="#000" stopOpacity=".36"/><stop offset=".44" stopColor="#fff" stopOpacity=".08"/><stop offset=".78" stopColor="#000" stopOpacity=".48"/><stop offset=".94" stopColor="#fff" stopOpacity=".2"/><stop offset="1" stopColor="#fff" stopOpacity=".65"/>
        </linearGradient>
        <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#fff"/><stop offset=".35" stopColor="#fff" stopOpacity=".25"/><stop offset=".8" stopColor="#fff" stopOpacity=".65"/><stop offset="1" stopColor="#fff"/></linearGradient>
      </defs>
      <path d={path} fill="currentColor" fillRule="evenodd" stroke="#060510" strokeOpacity=".8" strokeWidth="3" transform="translate(0 1.6)"/>
      <path d={path} fill="currentColor" fillRule="evenodd"/>
      <path d={path} fill={`url(#${id}-shade)`} fillRule="evenodd" stroke={`url(#${id}-rim)`} strokeWidth="1.5" strokeLinejoin="round"/>
      <path d={path} fill="none" stroke="#fff" strokeOpacity=".42" strokeWidth=".65" transform="translate(0 -.65)"/>
      <path d="M4 5C15 1 24 5 36 3S60 1 74 4 101 1 116 5" stroke="#fff" strokeOpacity=".87" strokeWidth="2.2" fill="none" strokeLinecap="round"/>
      <path d="M8 8Q21 4 32 7M82 7Q98 4 110 8" stroke="#fff" strokeOpacity=".35" strokeWidth="1.5" fill="none" strokeLinecap="round"/>
    </svg>
  );
}

const LAMPORTS_PER_SOL_BIGINT = 1_000_000_000n;

function lamportsToSol4(lamportsStr: string): string {
  try {
    const value = BigInt(lamportsStr || "0");
    const sign = value < 0n ? "-" : "";
    const abs = value < 0n ? -value : value;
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

function levelBadgeStyle(level: number) {
  if (level >= 66)
    return {
      background: "rgba(239,68,68,0.22)",
      color: "#fecaca",
      borderColor: "rgba(239,68,68,0.35)",
    } as const;
  if (level >= 41)
    return {
      background: "rgba(245,158,11,0.22)",
      color: "#fde68a",
      borderColor: "rgba(245,158,11,0.35)",
    } as const;
  if (level >= 26)
    return {
      background: "rgba(59,130,246,0.22)",
      color: "#bfdbfe",
      borderColor: "rgba(59,130,246,0.35)",
    } as const;
  if (level >= 10)
    return {
      background: "rgba(34,197,94,0.22)",
      color: "#bbf7d0",
      borderColor: "rgba(34,197,94,0.35)",
    } as const;
  return {
    background: "rgba(148,163,184,0.18)",
    color: "#e5e7eb",
    borderColor: "rgba(148,163,184,0.25)",
  } as const;
}

function levelPfpTheme(level: number) {
  if (level >= 66)
    return {
      border: "rgba(239,68,68,0.38)",
      glow: "rgba(239,68,68,0.26)",
    } as const;
  if (level >= 41)
    return {
      border: "rgba(245,158,11,0.38)",
      glow: "rgba(245,158,11,0.24)",
    } as const;
  if (level >= 26)
    return {
      border: "rgba(59,130,246,0.38)",
      glow: "rgba(59,130,246,0.24)",
    } as const;
  if (level >= 10)
    return {
      border: "rgba(34,197,94,0.36)",
      glow: "rgba(34,197,94,0.22)",
    } as const;
  return {
    border: "rgba(148,163,184,0.26)",
    glow: "rgba(148,163,184,0.18)",
  } as const;
}

async function buildLeaderboardRowsDirect(
  connection: ReturnType<typeof useConnection>["connection"]
): Promise<Row[]> {
  const [players,flips,jacks]=await Promise.all([playerRows(connection),cachedRounds(connection,0),cachedRounds(connection,1)]);
  return validateRows(players.map((p:any)=>{
    const wallet=p.wallet.toBase58();
    const st=statsFor([...flips,...jacks],wallet);
    return {account_id:wallet,username:typeof p.username==="string"&&p.username?p.username:wallet,pfp_url:typeof p.url==="string"?safeProfileImage(p.url)||null:null,level:xpView(p,wallet).level,total_wagered_lamports:asBig(p.lifetimeLamports).toString(),biggest_win_lamports:st.highest_payout_lamports,pnl_lamports:st.pnl_lamports};
  }));
}

type LeaderboardConnection=ReturnType<typeof useConnection>["connection"];
const reads=new WeakMap<LeaderboardConnection,ReturnType<typeof createLeaderboardReadCache<Row[]>>>();
function loadLeaderboard(connection:LeaderboardConnection,force=false){
  let cache=reads.get(connection);
  if(!cache){cache=createLeaderboardReadCache(()=>buildLeaderboardRowsDirect(connection));reads.set(connection,cache);}
  return cache.read(force);
}
function Avatar({url,lazy=false}:{url:string|null;lazy?:boolean}){
  const src=url||DRIPZ_FALLBACK_SRC;
  const [failed,setFailed]=useState<string|null>(null);
  return <img src={failed===src?DRIPZ_FALLBACK_SRC:src} alt="" loading={lazy?"lazy":"eager"} decoding="async" referrerPolicy="no-referrer" onError={()=>{if(src!==DRIPZ_FALLBACK_SRC)setFailed(src);}}/>;
}

const THEME = `
  .jpOuter{
    width:100%;
    min-height:100vh;
    display:flex;
    justify-content:center;
    padding: 68px 12px 40px;
    box-sizing:border-box;
    overflow-x:hidden;
    position:relative;
    isolation:isolate;
    background:#000;
  }

  .jpOuter::before{
    content:"";
    position:fixed;
    inset:0;
    background-image: var(--leaderboard-bg);
    background-size:cover;
    background-position:center;
    background-repeat:no-repeat;
    transform: scale(1.03);
    filter: brightness(0.45);
    z-index:-2;
    pointer-events:none;
  }

  .jpOuter::after{
    content:"";
    position:fixed;
    inset:0;
    background: linear-gradient(180deg, rgba(4,14,30,0.42) 0%, rgba(3,8,20,0.72) 100%);
    z-index:-1;
    pointer-events:none;
  }

  .jpInner{
    width:100%;
    max-width: 920px;
    display:flex;
    flex-direction:column;
    gap: 12px;
    position:relative;
    z-index:1;
  }
  .jpTopBar{
    width:100%;
    border-radius:18px;
    border:1px solid #2d254b;
    background:rgba(12,12,12,0.86);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    padding:12px 14px;
    display:flex;
    justify-content:space-between;
    align-items:center;
    position:relative;
    overflow:hidden;
    box-sizing:border-box;
  }
  .jpTopBar::after{
    content:"";
    position:absolute;
    inset:0;
    background:
      radial-gradient(circle at 10% 30%, rgba(103, 65, 255, 0.22), rgba(0,0,0,0) 55%),
      radial-gradient(circle at 90% 80%, rgba(149, 122, 255, 0.18), rgba(0,0,0,0) 60%);
    pointer-events:none;
  }
  .jpTitle{ position:relative; z-index:1; font-size:15px; font-weight:900; letter-spacing:.3px; color:#fff; }
  .jpBtn{
    position:relative; z-index:1;
    height:38px;
    border-radius:12px;
    border:1px solid rgba(149,122,255,0.28);
    background: rgba(103,65,255,0.14);
    color:#fff;
    font-weight:1000;
    padding: 0 12px;
    cursor:pointer;
  }
  .jpBtn:disabled{ opacity:.6; cursor:not-allowed; }

  .jpCard{
    width:100%;
    padding:12px 14px;
    border-radius:14px;
    background:rgba(13,13,13,0.88);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    border:1px solid #2d254b;
    position:relative;
    overflow:hidden;
    box-sizing:border-box;
  }
  .jpCard::after{
    content:"";
    position:absolute;
    inset:0;
    background: linear-gradient(90deg, rgba(103, 65, 255, 0.14), rgba(103, 65, 255, 0));
    pointer-events:none;
  }
  .jpCardInner{ position:relative; z-index:1; }

  .modeRow{
    margin-top: 4px;
    display:grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    justify-items: center;
    align-items: center;
  }
  .modePill{
    width: 100%;
    max-width: 220px;
    border-radius: 999px;
    padding: 2px;
    border: 1px solid rgba(149,122,255,0.22);
    background: rgba(103,65,255,0.06);
    cursor: pointer;
    user-select: none;
    transition: transform .14s ease, filter .14s ease, background .14s ease, border-color .14s ease;
  }
  .modePill:active{ transform: translateY(1px); }
  .modePillInner{
    height: 38px;
    border-radius: 999px;
    background: rgba(0,0,0,0.35);
    display:flex;
    align-items:center;
    justify-content:center;
    gap: 10px;
    padding: 0 12px;
    font-weight: 1000;
    color:#fff;
    letter-spacing: .12px;
    white-space: nowrap;
  }
  .modeDot{
    width: 9px;
    height: 9px;
    border-radius: 999px;
    background: var(--dot, rgba(207,200,255,0.55));
    box-shadow: 0 0 0 3px rgba(255,255,255,0.06);
    opacity: .95;
  }
  .modePill:hover{ filter: brightness(1.05); }
  .modePillActive{
    border-color: rgba(149,122,255,0.32);
    background: rgba(103,65,255,0.10);
  }
  .modeWagered{ --dot: rgba(16,185,129,0.95); }
  .modeWin{ --dot: rgba(59,130,246,0.95); }
  .modePnl{ --dot: rgba(168,85,247,0.95); }

  .lbGrid{ margin-top:12px; display:grid; gap:10px; }
  .lbRow{
    border-radius:14px;
    overflow:hidden;
    position:relative;
    padding: 12px 12px;
    background:
      radial-gradient(700px 260px at 20% 0%, rgba(103,65,255,.14), transparent 60%),
      rgba(0,0,0,0.35);
    border:1px solid rgba(149,122,255,0.18);
    display:flex;
    align-items:center;
    justify-content:space-between;
    gap:12px;
  }
  .lbRowTop{
    border-color: rgba(149,122,255,0.30);
    box-shadow: 0 0 22px rgba(103,65,255,0.20);
  }

  .lbLeft{ display:flex; align-items:center; gap:12px; min-width:0; }
  .lbRank{
    width:34px; height:34px;
    border-radius:12px;
    border:1px solid rgba(149,122,255,0.22);
    background: rgba(103,65,255,0.06);
    display:flex; align-items:center; justify-content:center;
    font-weight:1000; color:#fff; flex:0 0 auto;
  }

  .lbAvatarWrap{
    position: relative;
    width: 44px;
    height: 44px;
    flex: 0 0 auto;
  }

  .lbAvatarShell{
    width:44px; height:44px;
    border-radius:14px;
    overflow:hidden;
    background: rgba(103,65,255,0.06);
    padding:1px;
    border: 1px solid var(--pfpBorder, rgba(149,122,255,0.18));
    box-shadow:
      0 0 0 3px var(--pfpGlow, rgba(0,0,0,0)),
      0px 1.48px 0px 0px rgba(255,255,255,0.06) inset;
    transform: translateZ(0);
  }
  .lbAvatarInner{
    width:100%; height:100%;
    border-radius:13px;
    overflow:hidden;
    border:1px solid rgba(255,255,255,.08);
    background: rgba(0,0,0,0.35);
    display:flex; align-items:center; justify-content:center;
  }
  .lbAvatarInner img{ width:100%; height:100%; object-fit:cover; display:block; }
  .lbInitials{ font-weight:950; font-size:14px; color: rgba(255,255,255,.92); }

  .lbLvlPill{
    position:absolute;
    right: -7px;
    top: -9px;
    height: 16px;
    padding: 0 6px;
    border-radius: 999px;
    display:inline-flex;
    align-items:center;
    justify-content:center;
    font-size: 9px;
    font-weight: 950;
    line-height: 16px;
    white-space: nowrap;
    z-index: 5;
    pointer-events:none;
    box-shadow: 0 12px 22px rgba(0,0,0,0.22);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
  }

  .lbNameCol{ min-width:0; }
  .lbNameRow{ display:flex; align-items:center; gap:10px; min-width:0; }
  .lbName{
    font-weight:1000; color:#fff;
    overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
    min-width:0; font-size:14px;
  }

  .lbClickable{ cursor:pointer; user-select:none; }
  .lbClickable:hover{ filter: brightness(1.05); }

  .lbRight{ display:flex; flex-direction:column; align-items:flex-end; gap:8px; flex:0 0 auto; }

  .lbAmtPillOuter{
    padding: 2px;
    border-radius: 999px;
    border: 1px solid rgba(149,122,255,0.25);
    background: rgba(103,65,255,0.06);
    box-shadow: 0 10px 30px rgba(0,0,0,.25);
  }
  .lbAmtPillInner{
    display:flex;
    align-items:center;
    gap:8px;
    padding: 0 12px;
    height: 38px;
    border-radius: 999px;
    background: rgba(0,0,0,0.35);
  }
  .lbSolIcon{
    width: 18px;
    height: 18px;
    opacity: .95;
    flex: 0 0 auto;
    display:block;
  }
  .lbAmtText{
    font-weight: 1000;
    color:#fff;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }

  .jpError{
    margin-top:10px;
    border-radius:14px;
    border: 1px solid rgba(248,113,113,0.25);
    background: rgba(248,113,113,0.08);
    color: #fecaca;
    padding: 10px 12px;
    font-weight: 900;
    font-size: 13px;
    white-space: pre-wrap;
  }
  .jpMuted{
    margin-top:10px;
    font-size:12px;
    font-weight:800;
    color:#cfc8ff;
    opacity:.85;
  }

  @media (max-width: 520px){
    .jpOuter{ padding: 60px 10px 34px; }
    .jpTopBar{ padding: 10px 12px; border-radius: 16px; }
    .jpTitle{ font-size: 14px; }

    .lbRank{ width:30px; height:30px; border-radius:10px; }
    .lbAvatarWrap{ width:40px; height:40px; }
    .lbAvatarShell{ width:40px; height:40px; border-radius:12px; }
    .lbAvatarInner{ border-radius:11px; }
    .lbName{ font-size: 13px; }
    .lbLvlPill{ right: -6px; top: -8px; height: 14px; line-height: 14px; font-size: 8px; padding: 0 5px; }

    .lbAmtPillInner{ height: 34px; padding: 0 10px; }
    .lbSolIcon{ width: 16px; height: 16px; }

    .modeRow{
      display:flex;
      flex-direction: row;
      gap: 8px;
      overflow-x: auto;
      overflow-y: hidden;
      padding: 2px 2px;
      -webkit-overflow-scrolling: touch;
      scrollbar-width: none;
      white-space: nowrap;
      justify-content: center;
    }
    .modeRow::-webkit-scrollbar{ height: 0px; }

    .modePill{
      flex: 0 0 auto;
      width: auto;
      max-width: none;
    }
    .modePillInner{ height: 36px; padding: 0 12px; }

  }
`;

const LEADERBOARD_V2_CSS = `
  /* Weekly leaderboard visual system — regular leaderboard data remains unchanged. */
  .jpOuter{padding:clamp(12px,2.4vw,26px) 12px 65px;}
  .jpInner{max-width:1180px;gap:16px;}
  .weeklyStyleHero,.weeklyStylePositions{min-width:0;position:relative;border:1px solid rgba(149,122,255,.20);border-radius:clamp(18px,3vw,24px);background:linear-gradient(180deg,rgba(18,18,28,.82),rgba(8,8,12,.78));box-shadow:0 18px 50px rgba(0,0,0,.32),inset 0 1px rgba(255,255,255,.06);padding:clamp(13px,2.4vw,20px);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
  .weeklyStyleHeroHead{display:flex;align-items:center;justify-content:space-between;gap:12px;text-transform:uppercase;font-size:12px;font-weight:900;letter-spacing:.09em;color:#f5f5ff;}
  .weeklyStyleHeroHead>span{color:#a99fe1;font-size:11px;letter-spacing:.03em;text-transform:none}
  .weeklyStyleModes{margin:17px 0 8px;gap:8px;}
  .weeklyStyleModes .lbMode{align-items:center;text-align:center;justify-content:center;padding:12px 5px;border-radius:999px;background:rgba(255,255,255,.055);border:1px solid rgba(155,136,241,.2)}
  .weeklyStyleModes .lbModeActive{background:linear-gradient(110deg,rgba(103,65,255,.52),rgba(82,65,154,.34));border-color:rgba(155,136,241,.58);box-shadow:inset 0 1px rgba(255,255,255,.10)}
  .weeklyStyleModes .lbMode>span{font-size:12px}
  .weeklyStylePodium{display:grid;grid-template-columns:1fr 1.12fr 1fr;gap:12px;align-items:center;padding:32px 0 30px;min-height:260px;}
  .weeklyStylePodiumColumn{min-width:0;transform:translateY(18px)}
  .weeklyStylePlace1{transform:translateY(-16px)}
  .weeklyStylePodiumCard{display:flex;align-items:center;flex-direction:column;gap:10px;width:100%;min-width:0;padding:15px 10px;border:1px solid rgba(255,255,255,.10);border-radius:22px;background:radial-gradient(circle at 50% 0%,rgba(255,255,255,.08),transparent 60%),rgba(255,255,255,.045);box-shadow:0 14px 36px rgba(0,0,0,.25);color:white;cursor:pointer;text-align:center;transition:transform .16s,border-color .16s}
  .weeklyStylePodiumCard:hover:not(:disabled){transform:translateY(-3px);border-color:rgba(178,154,255,.65)}
  .weeklyStylePlace1 .weeklyStylePodiumCard{border-color:rgba(250,204,21,.34);background:radial-gradient(circle at 50% 0%,rgba(250,204,21,.17),transparent 62%),rgba(255,255,255,.05)}
  .weeklyStylePlace2 .weeklyStylePodiumCard{border-color:rgba(96,165,250,.30);background:radial-gradient(circle at 50% 0%,rgba(96,165,250,.14),transparent 62%),rgba(255,255,255,.045)}
  .weeklyStylePlace3 .weeklyStylePodiumCard{border-color:rgba(168,85,247,.30);background:radial-gradient(circle at 50% 0%,rgba(168,85,247,.15),transparent 62%),rgba(255,255,255,.045)}
  .weeklyStylePodiumAvatar{position:relative;display:block;width:66px;height:66px;border:2px solid #60a5fa;border-radius:50%;flex:0 0 auto;}
  .weeklyStylePlace1 .weeklyStylePodiumAvatar{width:80px;height:80px;border-color:#facc15;box-shadow:0 0 26px rgba(250,204,21,.22)}
  .weeklyStylePlace3 .weeklyStylePodiumAvatar{border-color:#a855f7}
  .weeklyStylePodiumAvatar>img{width:100%;height:100%;object-fit:cover;border-radius:50%;display:block;}
  .weeklyStyleAvatarLevel{position:absolute;bottom:-10px;left:50%;transform:translateX(-50%);border-radius:20px;font-size:9px;font-weight:900;padding:2px 7px;white-space:nowrap;z-index:2}
  .weeklyStylePlaceLabel{display:inline-flex;align-items:center;justify-content:center;border-radius:999px;border:1px solid rgba(150,150,255,.3);padding:4px 11px;font-weight:950;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#d8d2ff;}
  .weeklyStylePlace1 .weeklyStylePlaceLabel{color:#facc15;border-color:rgba(250,204,21,.36);background:rgba(250,204,21,.1)}
  .weeklyStylePlace2 .weeklyStylePlaceLabel{color:#60a5fa;border-color:rgba(96,165,250,.36);background:rgba(96,165,250,.1)}
  .weeklyStylePlace3 .weeklyStylePlaceLabel{color:#c084fc;border-color:rgba(168,85,247,.36);background:rgba(168,85,247,.1)}
  .weeklyStylePodiumName{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;}
  .weeklyStylePodiumAmount{display:flex;align-items:center;justify-content:center;gap:6px;max-width:100%;font-size:14px;font-weight:900;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;}
  .weeklyStylePodiumAmount img{height:18px;width:18px;object-fit:contain;flex:0 0 auto}
  .weeklyStyleEmpty{opacity:.5;cursor:default;min-height:150px;justify-content:center}
  .weeklyStylePositionsHead{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px;}
  .weeklyStylePositionsHead h2{margin:0;font-size:clamp(20px,2.6vw,32px);letter-spacing:-.04em;color:white}
  .weeklyStylePositionsTitle{display:inline-flex;align-items:center;gap:13px;font-size:clamp(23px,3vw,35px)!important;font-weight:950;letter-spacing:-.055em!important;line-height:1.16;background:linear-gradient(100deg,#ffffff 5%,#ddd5ff 65%,#9e8af9 100%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;}
  .weeklyStylePositionsTitle::before{content:"";width:5px;height:32px;flex:0 0 5px;border-radius:999px;background:linear-gradient(180deg,#a78bfa,#6251d8);box-shadow:0 0 15px rgba(135,101,249,.32)}
  @media(max-width:600px){.weeklyStylePositionsTitle{font-size:23px!important;gap:9px}.weeklyStylePositionsTitle::before{height:25px;width:4px;flex-basis:4px}}
  .weeklyStylePills{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
  .weeklyStylePills>span{display:flex;align-items:center;gap:7px;padding:8px 12px;border:1px solid rgba(149,122,255,.23);border-radius:999px;background:rgba(103,65,255,.09);color:#c3c3de;font-size:11px;font-weight:800}
  .weeklyStylePills strong{color:#fff}
  .weeklyStyleRows{display:grid;gap:9px;}
  .weeklyStyleRankRow{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-width:0;border:1px solid rgba(149,122,255,.13);border-radius:15px;background:rgba(255,255,255,.045);padding:13px 15px;color:#fff;text-align:left;cursor:pointer;transition:background .15s,border-color .15s}
  .weeklyStyleRankRow:hover{background:rgba(117,90,205,.14);border-color:rgba(149,122,255,.4)}
  .weeklyStyleRankTop{border-color:rgba(149,122,255,.23)}
  .weeklyStyleRankLeft{display:flex;align-items:center;gap:14px;flex:1;min-width:0}
  .weeklyStyleRankNumber{display:grid;place-items:center;flex:0 0 35px;width:35px;color:#aaafd0;font-size:12px;font-weight:900}
  .weeklyStyleNumber1{color:#facc15}.weeklyStyleNumber2{color:#60a5fa}.weeklyStyleNumber3{color:#c084fc}
  .weeklyStyleRankName{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:850}
  .weeklyStyleRankAmount{display:inline-flex;align-items:center;justify-content:flex-end;gap:7px;flex:0 1 auto;min-width:0;padding:10px 12px;background:rgba(8,9,22,.52);border:1px solid rgba(149,122,255,.13);border-radius:999px;font-variant-numeric:tabular-nums;}
  .weeklyStyleRankAmount img{width:17px;height:17px;object-fit:contain;flex:none}
  .weeklyStyleRankAmount strong{font-size:13px;overflow-wrap:anywhere;}
  .weeklyStyleMessage{text-align:center;padding:22px;color:#a7afd4;font-size:13px}
  @media(max-width:600px){.jpOuter{padding:12px 8px 48px}.jpInner{gap:12px}.weeklyStyleHero,.weeklyStylePositions{padding:12px;border-radius:17px}.weeklyStylePodium{gap:7px;padding:22px 0;min-height:0}.weeklyStylePodiumCard{border-radius:15px;padding:13px 5px;gap:8px}.weeklyStylePodiumAvatar{width:51px;height:51px}.weeklyStylePlace1 .weeklyStylePodiumAvatar{width:62px;height:62px}.weeklyStylePlaceLabel{font-size:9px;padding:4px 7px}.weeklyStylePodiumName{font-size:11px}.weeklyStylePodiumAmount{font-size:11px;gap:3px}.weeklyStylePodiumAmount img{width:13px;height:13px}.weeklyStyleAvatarLevel{font-size:8px;padding:2px 5px}.weeklyStyleModes .lbMode{padding:10px 2px}.weeklyStyleModes .lbMode>span{font-size:11px}.weeklyStyleRankRow{padding:11px 8px;gap:5px}.weeklyStyleRankLeft{gap:7px}.weeklyStyleRankNumber{width:23px;flex-basis:23px;font-size:11px}.weeklyStyleRankName{font-size:12px}.weeklyStyleRankAmount{padding:7px 8px;gap:4px}.weeklyStyleRankAmount img{height:13px;width:13px}.weeklyStyleRankAmount strong{font-size:11px}.weeklyStylePositionsHead h2{font-size:20px}.weeklyStylePills>span{font-size:9px;padding:7px 9px}}
  @media(max-width:370px){.weeklyStylePositionsHead{flex-wrap:wrap}.weeklyStylePills{width:100%;justify-content:flex-start}.weeklyStylePodium{gap:4px}.weeklyStylePodiumCard{padding:10px 3px}.weeklyStylePodiumAmount{font-size:10px}.weeklyStyleRankRow .lbRowAvatarWrap{width:34px;flex-basis:34px}.weeklyStyleRankAmount strong{font-size:10px}}
  @media(prefers-reduced-motion:reduce){.weeklyStylePodiumCard,.weeklyStyleRankRow{transition:none}}

  .jpOuter{min-height:100dvh;background:#070b17;padding:38px 18px 72px;overflow-x:clip;}
  .jpOuter::before{position:fixed;inset:0;transform:none;filter:brightness(.7);opacity:.68;background-position:center center;}
  .jpOuter::after{position:fixed;inset:0;background:linear-gradient(180deg,rgba(4,9,22,.48),rgba(4,9,22,.8));}
  .jpInner{max-width:1080px;gap:17px;min-width:0;}
  .jpTopBar{border-radius:22px;background:linear-gradient(115deg,rgba(19,29,62,.94),rgba(18,19,44,.94));padding:22px 26px;border:1px solid rgba(132,141,231,.25);box-shadow:0 16px 52px rgba(0,0,0,.23);}
  .jpTitle{font-size:clamp(21px,3vw,28px);letter-spacing:-.035em;font-weight:800;}
  .jpBtn{height:39px;border-radius:10px;background:#222e51;border-color:#394773;font-weight:750;}
  .jpBtn:hover:not(:disabled){background:#303d6a;}
  .jpCard{background:linear-gradient(140deg,rgba(12,19,41,.92),rgba(7,14,32,.96));padding:24px;border:1px solid rgba(121,137,202,.22);border-radius:22px;box-shadow:0 22px 65px rgba(0,0,0,.23);}
  .jpCard::after{display:none;}
  .lbModes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:24px;}
  .lbMode{min-width:0;text-align:left;display:flex;flex-direction:column;gap:6px;padding:17px 18px;border-radius:14px;border:1px solid #2a385b;color:#d9e3fa;background:rgba(19,31,59,.78);cursor:pointer;transition:background .15s,border-color .15s,transform .15s;}
  .lbMode>span{font-size:14px;font-weight:800;}.lbMode>small{font-size:11px;color:#8298c3;}
  .lbMode:hover{background:#223153;transform:translateY(-1px);}.lbModeActive{border-color:#887cff;background:linear-gradient(130deg,rgba(90,70,188,.42),rgba(31,43,84,.8));box-shadow:inset 0 0 0 1px rgba(170,144,255,.15);}.lbModeActive>small{color:#c1bcff;}
  .lbLeaders{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:end;gap:13px;margin:7px 0 28px;}
  .lbPodium{position:relative;min-width:0;display:flex;flex-direction:column;align-items:center;text-align:center;gap:9px;padding:25px 13px 22px;background:linear-gradient(155deg,#182646,#10182e);color:white;border:1px solid #384664;border-radius:19px;cursor:pointer;transition:transform .18s,border-color .18s;}
  .lbPodium:hover{transform:translateY(-4px);border-color:#9991ff;}
  .lbPodium1{min-height:250px;border-color:rgba(239,194,103,.55);background:linear-gradient(165deg,#2d2a39,#181b30 80%);box-shadow:0 16px 38px rgba(0,0,0,.25),0 0 33px rgba(245,176,72,.1);}
  .lbPodium2,.lbPodium3{min-height:220px;}
  .lbPodium2{border-color:rgba(144,168,206,.45);}.lbPodium3{border-color:rgba(196,138,102,.4);}
  .lbPodiumPosition{font-size:12px;letter-spacing:.12em;font-weight:900;color:#b7c5df;}.lbPodium1 .lbPodiumPosition{color:#f6cd75;}
  .lbPodiumAvatar{width:72px;height:72px;border-radius:21px;padding:3px;overflow:hidden;border:1px solid rgba(190,197,241,.35);background:#0b1224;}
  .lbPodium1 .lbPodiumAvatar{width:85px;height:85px;border-color:#e4bb63;}
  .lbPodiumAvatar img{height:100%;width:100%;object-fit:cover;border-radius:17px;}
  .lbPodiumName{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px;}
  .lbPodiumLevel{font-size:11px;color:#90a3c8;}
  .lbPodiumScore{display:flex;justify-content:center;align-items:center;gap:7px;max-width:100%;font-size:clamp(13px,1.7vw,18px);font-weight:850;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;}
  .lbPodiumScore img{height:16px;width:16px;object-fit:contain;}
  .lbListHead{display:flex;align-items:center;justify-content:space-between;gap:10px;color:#879bc2;padding:0 4px 10px;font-size:12px;font-weight:800;letter-spacing:.035em;}
  .lbGrid{margin:0;display:grid;gap:8px;}
  .lbRankRow{width:100%;text-align:left;border:1px solid rgba(103,124,175,.2);background:rgba(18,27,50,.68);border-radius:13px;padding:12px 15px;color:#fff;cursor:pointer;min-width:0;transition:background .15s,border-color .15s;}
  .lbRankRow:hover{background:#1c2b50;border-color:#6776bb;}
  .lbRankRow .lbLeft{flex:1;min-width:0;gap:15px;}.lbRankRow .lbRank{background:transparent;border:0;color:#91a5ce;width:27px;font-weight:800;}
  .lbRankRow .lbNameCol{display:flex;flex-direction:column;gap:4px;min-width:0;}.lbRankRow .lbName{max-width:100%;font-size:13px;}
  .lbRowSub{color:#7288ad;display:block;font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:230px;}
  .lbRankRow .lbRight{min-width:0;}.lbRankRow .lbAmtPillInner{height:auto;background:transparent;padding:0;gap:7px;}.lbRankRow .lbAmtText{font-size:14px;}
  .lbRankRow .lbAvatarShell{flex:0 0 44px;display:block;}.lbRankRow .lbAvatarInner{display:flex;}
  @media(max-width:700px){.jpOuter{padding:22px 12px 55px}.jpCard{padding:15px}.lbModes{gap:7px;margin-bottom:18px}.lbMode{padding:13px 10px}.lbMode>span{font-size:12px}.lbMode>small{font-size:10px}.lbPodium{padding:18px 7px;}.lbPodium1{min-height:217px}.lbPodium2,.lbPodium3{min-height:194px}.lbPodiumAvatar{height:58px;width:58px;border-radius:17px}.lbPodium1 .lbPodiumAvatar{height:69px;width:69px}.lbPodiumAvatar img{border-radius:13px}.lbPodiumName{font-size:12px}.lbPodiumScore{font-size:12px}.lbPodiumScore img{height:13px;width:13px}.lbLeaders{gap:7px;margin-bottom:20px}.lbRowSub{max-width:140px}.jpTopBar{padding:17px 18px}}
  @media(max-width:400px){.jpOuter{padding:15px 8px 50px}.jpCard{padding:11px}.lbMode{padding:11px 7px}.lbMode>small{display:none}.lbPodium{gap:7px;padding:16px 5px 13px}.lbPodium1{min-height:195px}.lbPodium2,.lbPodium3{min-height:180px}.lbPodiumAvatar{height:51px;width:51px}.lbPodium1 .lbPodiumAvatar{height:60px;width:60px}.lbPodiumLevel{font-size:9px}.lbPodiumScore{font-size:11px;gap:3px}.lbPodiumScore img{height:12px;width:12px}.lbRankRow{padding:10px 8px;gap:5px}.lbRankRow .lbLeft{gap:7px}.lbRankRow .lbRank{width:18px}.lbRankRow .lbAvatarShell{width:34px;height:34px;flex-basis:34px}.lbRankRow .lbAvatarInner{border-radius:10px}.lbRankRow .lbName{font-size:12px}.lbRowSub{max-width:90px;font-size:9px}.lbRankRow .lbAmtText{font-size:12px}.lbRankRow .lbSolIcon{width:13px;height:13px}}

  /* Show only player usernames; restore level pills on avatars. */
  .lbRowAvatarWrap{position:relative;display:inline-flex;flex:0 0 44px;width:44px;height:44px;align-items:center;justify-content:center;overflow:visible;}
  .lbRowAvatarWrap .lbAvatarShell{width:44px;height:44px;flex:0 0 44px;}
  .lbRowAvatarWrap .lbLvlPill{position:absolute;top:-9px;right:-9px;z-index:3;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,.35);}
  .lbPodiumLevel{display:inline-flex;align-items:center;justify-content:center;padding:5px 10px;border-radius:999px;border:1px solid;font-weight:850;font-size:10px;white-space:nowrap;}
  @media(max-width:400px){.lbRowAvatarWrap{width:34px;height:34px;flex-basis:34px}.lbRowAvatarWrap .lbAvatarShell{width:34px;height:34px;flex-basis:34px}.lbRowAvatarWrap .lbLvlPill{font-size:8px;top:-8px;right:-7px;padding:0 5px}}
  @media(prefers-reduced-motion:reduce){.lbMode,.lbPodium,.lbRankRow{transition:none}}
  /* Keep podium colors tied to placement; avatar stays neutral. */
  .weeklyStyleHeroHead{display:none;}
  .weeklyStylePodiumCard{transition:none;}
  .weeklyStylePlace1 .weeklyStylePodiumCard{
    border-color:rgba(250,204,21,.34);
    background:radial-gradient(circle at 50% 0%,rgba(250,204,21,.17),transparent 62%),rgba(255,255,255,.05);
    box-shadow:0 12px 28px rgba(0,0,0,.18);
  }
  .weeklyStylePlace2 .weeklyStylePodiumCard{
    border-color:rgba(96,165,250,.30);
    background:radial-gradient(circle at 50% 0%,rgba(96,165,250,.14),transparent 62%),rgba(255,255,255,.045);
    box-shadow:0 12px 28px rgba(0,0,0,.18);
  }
  .weeklyStylePlace3 .weeklyStylePodiumCard{
    border-color:rgba(168,85,247,.30);
    background:radial-gradient(circle at 50% 0%,rgba(168,85,247,.15),transparent 62%),rgba(255,255,255,.045);
    box-shadow:0 12px 28px rgba(0,0,0,.18);
  }
  .weeklyStylePodiumCard:hover:not(:disabled),.weeklyStyleRankRow:hover,
  .lbMode:hover,.lbClickable:hover,.modePill:hover,.lbPodium:hover,.lbRankRow:hover{
    transform:none;
    filter:none;
  }
  .weeklyStylePlace1 .weeklyStylePodiumCard:hover:not(:disabled){border-color:rgba(250,204,21,.34);}
  .weeklyStylePlace2 .weeklyStylePodiumCard:hover:not(:disabled){border-color:rgba(96,165,250,.30);}
  .weeklyStylePlace3 .weeklyStylePodiumCard:hover:not(:disabled){border-color:rgba(168,85,247,.30);}
  .weeklyStyleRankRow:hover{background:rgba(255,255,255,.045);border-color:rgba(149,122,255,.13);}
  .weeklyStylePlace1 .weeklyStylePodiumAvatar,
  .weeklyStylePlace2 .weeklyStylePodiumAvatar,
  .weeklyStylePlace3 .weeklyStylePodiumAvatar{
    border-color:rgba(255,255,255,.16);
    box-shadow:none;
  }
  .weeklyStylePodiumAvatar{border-width:3px;overflow:visible;}
  .weeklyStylePodiumAvatar>img{border-radius:50%;}
  .weeklyStylePodiumAvatar .weeklyStyleAvatarLevel{
    left:auto;bottom:auto;right:-14px;top:-9px;
    transform:none;z-index:3;
    font-size:10px;padding:3px 7px;
    box-shadow:0 4px 12px rgba(0,0,0,.45);
  }
  @media(max-width:600px){.weeklyStylePodiumAvatar .weeklyStyleAvatarLevel{right:-12px;top:-8px;font-size:8px;padding:2px 5px;}}

  /* Match weekly podium V1.7. No rank artwork or podium background images. */
  .jpOuter{min-height:100dvh;padding:clamp(12px,2.4vw,24px);background:#09090f var(--leaderboard-bg) center top / cover no-repeat;background-attachment:fixed;box-sizing:border-box;}
  .jpOuter::before,.jpOuter::after{display:none;}
  .jpInner{max-width:1180px;gap:14px;}
  .weeklyStyleHero{background:linear-gradient(180deg,rgba(18,18,28,.78),rgba(8,8,12,.68));background-color:#11111c;backdrop-filter:none;-webkit-backdrop-filter:none;}
  .weeklyStylePositions{background:linear-gradient(180deg,rgba(18,18,28,.78),rgba(8,8,12,.68));}
  .weeklyStyleModes{margin:0 0 12px;}
  .weeklyStyleModes .lbMode{border-radius:999px;text-align:center;align-items:center;justify-content:center;padding:12px 5px;background:rgba(255,255,255,.055);border:1px solid rgba(155,136,241,.2);}
  .weeklyStyleModes .lbModeActive{background:linear-gradient(110deg,rgba(103,65,255,.52),rgba(82,65,154,.34));border-color:rgba(155,136,241,.58);}
  .weeklyStylePodium{grid-template-columns:minmax(0,240px) minmax(0,270px) minmax(0,240px);justify-content:center;gap:clamp(12px,2vw,22px);padding:36px 0 40px;min-height:260px;}
  .weeklyStylePodiumColumn{transform:translateY(28px);}
  .weeklyStylePlace1{transform:translateY(-28px);--weekly-accent:#facc15;--weekly-accent-soft:#facc1533;}
  .weeklyStylePlace2{--weekly-accent:#60a5fa;--weekly-accent-soft:#60a5fa33;}
  .weeklyStylePlace3{--weekly-accent:#a855f7;--weekly-accent-soft:#a855f733;}
  .weeklyStylePodiumColumn .weeklyStylePodiumCard,.weeklyStylePodiumColumn .weeklyStylePodiumCard:hover:not(:disabled){
    position:relative;isolation:isolate;box-sizing:border-box;border:2px solid var(--weekly-accent);border-radius:14px;padding:46px 10px 14px;gap:10px;
    background:radial-gradient(ellipse at 50% 12%,var(--weekly-accent-soft),transparent 65%),linear-gradient(112deg,#ffffff09,transparent 24%,transparent 75%,#ffffff08),linear-gradient(180deg,#151421,#080910 67%,#161221);
    box-shadow:inset 0 0 0 1px #ffffff70,inset 0 0 9px var(--weekly-accent),inset 0 -5px 0 #0009,0 3px 0 #080710,0 5px 0 var(--weekly-accent-soft),0 0 12px var(--weekly-accent-soft);
  }
  .weeklyStylePodiumCard::before{content:"";position:absolute;inset:3px;border:1px solid #ffffff38;border-radius:10px;pointer-events:none;z-index:-1;background:linear-gradient(105deg,#ffffff18,transparent 12%,transparent 88%,#ffffff12);}
  .leaderboardSignatureDrip{position:absolute;top:0;left:0;width:100%;height:36px;color:var(--weekly-accent);border-radius:12px 12px 0 0;overflow:hidden;pointer-events:none;z-index:1;filter:drop-shadow(0 3px 2px #000c) drop-shadow(0 0 4px var(--weekly-accent));}
  .weeklyStylePodiumColumn .weeklyStylePodiumAvatar{width:64px;height:64px;border:2px solid var(--weekly-accent);border-radius:50%;box-shadow:0 0 0 1px #ffffff7a,0 3px 0 #05040a,0 0 12px var(--weekly-accent-soft);}
  .weeklyStylePlace1 .weeklyStylePodiumAvatar{width:76px;height:76px;}
  .leaderboardMetricStack{display:flex;flex-direction:column;align-items:center;width:100%;min-width:0;gap:3px;margin-bottom:4px;}
  .weeklyStylePodiumAmount{font-size:clamp(13px,1.8vw,19px);font-weight:950;text-shadow:0 2px 5px #000,0 0 12px var(--weekly-accent-soft);}
  .leaderboardMetricUsd{color:rgba(255,255,255,.72);font-size:11px;font-weight:800;line-height:1.25;font-variant-numeric:tabular-nums;text-shadow:0 2px 5px #000;max-width:100%;overflow-wrap:anywhere;}
  .weeklyStyleEmpty{opacity:.7;cursor:default;}
  .weeklyStylePodiumCard:focus-visible,.weeklyStyleModes .lbMode:focus-visible{outline:2px solid #a78bfa;outline-offset:4px;}
  @media(max-width:600px){.weeklyStylePodium{grid-template-columns:minmax(0,1fr) minmax(0,1.12fr) minmax(0,1fr);gap:7px;padding:28px 0 34px;min-height:0;}.weeklyStylePodiumColumn{transform:translateY(18px);}.weeklyStylePlace1{transform:translateY(-14px);}.weeklyStylePodiumColumn .weeklyStylePodiumCard,.weeklyStylePodiumColumn .weeklyStylePodiumCard:hover:not(:disabled){padding:34px 5px 11px;border-radius:12px;gap:8px;}.leaderboardSignatureDrip{height:27px;border-radius:10px 10px 0 0;}.weeklyStylePodiumColumn .weeklyStylePodiumAvatar{width:46px;height:46px;}.weeklyStylePlace1 .weeklyStylePodiumAvatar{width:56px;height:56px;}.weeklyStylePodiumAmount{font-size:11px;gap:3px;}.leaderboardMetricUsd{font-size:10px;}.weeklyStyleModes .lbMode{padding:10px 2px;}.jpOuter{background-attachment:scroll;padding:12px 8px 48px;}}
  @media(max-width:370px){.weeklyStylePodium{gap:5px;}.weeklyStylePodiumColumn .weeklyStylePodiumCard,.weeklyStylePodiumColumn .weeklyStylePodiumCard:hover:not(:disabled){padding-left:3px;padding-right:3px;}.weeklyStylePodiumAmount{font-size:10px;}}

`;

export default function LeaderboardPage(){
  const {connection}=useConnection();
  const scopeRef=useRef({connection,version:0});
  if(scopeRef.current.connection!==connection)scopeRef.current={connection,version:scopeRef.current.version+1};
  const scope=scopeRef.current;
  return <LeaderboardContent key={scope.version} connection={connection} isCurrent={()=>scopeRef.current===scope}/>;
}
function LeaderboardContent({connection,isCurrent}:{connection:LeaderboardConnection;isCurrent:()=>boolean}){
  const [loading,setLoading]=useState(true);
  const [refreshing,setRefreshing]=useState(false);
  const [err,setErr]=useState("");
  const [allRows,setAllRows]=useState<Row[]>([]);
  const [loadedAt,setLoadedAt]=useState(0);
  const [clock,setClock]=useState(Date.now);
  const [mode,setMode]=useState<Mode>("wagered");
  const [selectedPlayer,setSelectedPlayer]=useState<Row|null>(null);
  const selected=selectedPlayer&&allRows.find(row=>row.account_id===selectedPlayer.account_id);
  const retryRef=useRef<()=>void>(()=>{});
  useEffect(()=>{if(selectedPlayer&&!selected)setSelectedPlayer(null);},[selectedPlayer,selected]);
  const mounted=useRef(false);
  useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const current=()=>mounted.current&&isCurrent();

  function clickSound(){
    const started=performance.now();
    void unlockAudio().then(()=>{if(current()&&!document.hidden&&performance.now()-started<150)playSound("uiClick");});
  }
  function metric(row:Row){return metricLamports(row,mode);}
  useEffect(()=>{
    let disposed=false,inFlight=false,dirty=false;
    let hasData=false,lastAt=0,lastStart=0,lastFailure=false;
    let profileTimer:ReturnType<typeof setTimeout>|undefined;
    let slowTimer:ReturnType<typeof setTimeout>|undefined;
    const active=()=>!disposed&&current();
    function scheduleProfile(){
      if(profileTimer!==undefined)clearTimeout(profileTimer);
      if(!active()||document.hidden||!dirty)return;
      profileTimer=setTimeout(()=>{
        profileTimer=undefined;
        if(active()&&!document.hidden&&!inFlight&&dirty)void load("profile");
      },Math.max(LEADERBOARD_PROFILE_DEBOUNCE_MS,MIN_REFRESH_GAP_MS-(Date.now()-lastStart)));
    }
    async function load(reason:"initial"|"background"|"retry"|"profile"){
      if(!active()||inFlight||document.hidden)return;
      inFlight=true;setRefreshing(true);lastStart=Date.now();
      if(reason==="profile")dirty=false;
      if(!hasData||reason==="retry")setLoading(true);
      // Keep one underlying request, even when archive/RPC is slow. Do not
      // start duplicate scans just because the view reports a slow read.
      slowTimer=setTimeout(()=>{if(active()&&inFlight){setErr("Leaderboard refresh is taking longer than expected.");}},45000);
      try{
        const next=await loadLeaderboard(connection,reason==="retry"||reason==="profile");
        if(!active())return;
        setAllRows(next.value);lastAt=next.at;hasData=true;lastFailure=false;setLoadedAt(next.at);setClock(Date.now());setErr("");
        if(reason==="retry"&&!document.hidden){notify.success("Leaderboard refreshed successfully.");playSound("uiSuccess");}
      }catch{
        if(!active())return;
        lastFailure=true;
        const message="Unable to refresh the leaderboard. Please try again.";
        setErr(message);
        if(reason==="retry"&&!document.hidden){notify.error(message);playSound("uiError");}
      }finally{
        if(slowTimer!==undefined)clearTimeout(slowTimer);
        slowTimer=undefined;inFlight=false;
        if(active()){setLoading(false);setRefreshing(false);if(dirty)scheduleProfile();}
      }
    }
    retryRef.current=()=>{void load("retry");};
    const resume=()=>{
      if(document.hidden||!active())return;
      setClock(Date.now());
      if(dirty)scheduleProfile();
      else if(!inFlight&&(!hasData||lastFailure||!isFresh(lastAt,Date.now(),LEADERBOARD_CACHE_MS))&&Date.now()-lastStart>=MIN_REFRESH_GAP_MS)void load("background");
    };
    const poll=()=>{if(!document.hidden&&active()){setClock(Date.now());if(!inFlight)void load(dirty?"profile":"background");}};
    const profile=()=>{dirty=true;scheduleProfile();};
    const tick=()=>{if(!document.hidden&&active())setClock(Date.now());};
    if(!document.hidden)void load("initial");
    const timer=window.setInterval(poll,LEADERBOARD_POLL_MS),ageTimer=window.setInterval(tick,5000);
    document.addEventListener("visibilitychange",resume);window.addEventListener("focus",resume);window.addEventListener("online",resume);window.addEventListener("dripz-profile-updated",profile);
    return()=>{
      disposed=true;retryRef.current=()=>{};
      if(profileTimer!==undefined)clearTimeout(profileTimer);
      if(slowTimer!==undefined)clearTimeout(slowTimer);
      window.clearInterval(timer);window.clearInterval(ageTimer);
      document.removeEventListener("visibilitychange",resume);window.removeEventListener("focus",resume);window.removeEventListener("online",resume);window.removeEventListener("dripz-profile-updated",profile);
    };
  },[connection]);

  // Display-only SOL/USD from the same validated, coalesced Pyth source as Jackpot.
  // A missing or expired price never alters ranking or replaces it with zero.
  const [price,setPrice]=useState<SolPrice|null>(null);
  useEffect(()=>{
    let disposed=false,inFlight=false;
    let expires:ReturnType<typeof setTimeout>|undefined;
    let lastPrice:SolPrice|null=null;
    const active=()=>!disposed&&current();
    function publish(next:SolPrice|null){
      if(!active())return;
      lastPrice=next;setPrice(next);
      if(expires!==undefined)clearTimeout(expires);
      if(next)expires=setTimeout(()=>{if(active()){lastPrice=null;setPrice(null);}},Math.max(0,next.expiresAt-Date.now()));
    }
    async function refreshPrice(){
      if(inFlight||document.hidden||!active())return;
      inFlight=true;
      try{
        const next=await sharedSolPrice(connection);
        if(active())publish(Date.now()<next.expiresAt?next:null);
      }catch{if(active()&&(!lastPrice||Date.now()>=lastPrice.expiresAt))publish(null);}
      finally{inFlight=false;}
    }
    const resume=()=>{if(!document.hidden&&active()&&(!lastPrice||Date.now()>=lastPrice.expiresAt-15000))void refreshPrice();};
    void refreshPrice();
    const timer=window.setInterval(refreshPrice,30000);
    document.addEventListener("visibilitychange",resume);window.addEventListener("focus",resume);
    return()=>{disposed=true;window.clearInterval(timer);if(expires!==undefined)clearTimeout(expires);document.removeEventListener("visibilitychange",resume);window.removeEventListener("focus",resume);};
  },[connection]);
  function formatEstimatedUsd(raw:string):string{
    if(!price||Date.now()>=price.expiresAt)return "—";
    try{
      const value=Number(BigInt(raw))*price.usd/1e9;
      if(!Number.isFinite(value))return "—";
      return `~${new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(value)}`;
    }catch{return "—";}
  }
  const visibleRows=useMemo(()=>rankRows(allRows,mode),[allRows,mode]);
  const stale=loadedAt>0&&!isFresh(loadedAt,clock,LEADERBOARD_STALE_MS);
  const statusError=err||(stale?"Rankings are out of date.":"");
  return (
    <div
      className="jpOuter" data-dripz-weather-region="page"
      style={{ "--leaderboard-bg": `url(${BG_SRC})` } as any}
    >
      <style>{THEME + LEADERBOARD_V2_CSS}</style>
      <SeasonalBackdrop />

      <div className="jpInner" data-dripz-weather-content>
        <section data-dripz-weather-surface="leaderboard-podium-box" className="weeklyStyleHero" aria-label="Leaderboard leaders">
          <div className="lbModes weeklyStyleModes" role="group" aria-label="Leaderboard ranking category">
            {([
              { id: "wagered" as Mode, label: "Wagered" },
              { id: "win" as Mode, label: "Biggest win" },
              { id: "pnl" as Mode, label: "PNL" },
            ]).map((tab) => (
              <button type="button" key={tab.id} className={`lbMode ${mode === tab.id ? "lbModeActive" : ""}`}
                aria-pressed={mode === tab.id} onClick={() => { clickSound(); setMode(tab.id); }}>
                <span>{tab.label}</span>
              </button>
            ))}
          </div>
          {statusError ? (
            <div className="weeklyStyleMessage" role="status">
              <div>{statusError}{loadedAt>0?" Showing last loaded rankings.":""}</div>
              <button type="button" className="jpBtn" disabled={loading||refreshing}
                onClick={() => { clickSound(); retryRef.current(); }}>
                {refreshing?"Refreshing…":"Retry"}
              </button>
            </div>
          ) : null}
          <div className="weeklyStylePodium" aria-label="Top three players">
            {([1,0,2] as const).map((index) => {
              const r = visibleRows[index];
              const labels = ["1st", "2nd", "3rd"];
              return (
                <div className={`weeklyStylePodiumColumn weeklyStylePlace${index+1}`} key={index}>
                  {r ? (
                    <button type="button" data-dripz-weather-surface="leaderboard-podium" className="weeklyStylePodiumCard"
                      onClick={() => { clickSound(); setSelectedPlayer(r); }}
                      aria-label={`View ${r.username}'s profile`}>
                      <LeaderboardSignatureDrip shape={([0, 2, 4] as const)[index]} />
                      <span className="leaderboardMetricStack">
                        <span className="weeklyStylePodiumAmount"><img src={SOLANA_SRC} alt="SOL" />{lamportsToSol4(metric(r))}</span>
                        <span className="leaderboardMetricUsd" title="Estimated USD value">{formatEstimatedUsd(metric(r))}</span>
                      </span>
                      <span className="weeklyStylePodiumAvatar" >
                        <Avatar key={r.account_id} url={r.pfp_url}/>
                        <span className="weeklyStyleAvatarLevel" style={levelBadgeStyle(r.level)}>Lvl {r.level}</span>
                      </span>
                      <span className="weeklyStylePlaceLabel">{labels[index]}</span>
                      <strong className="weeklyStylePodiumName">{r.username}</strong>
                    </button>
                  ) : <div className="weeklyStylePodiumCard weeklyStyleEmpty" aria-label={`No ${labels[index]} player`}><LeaderboardSignatureDrip shape={([0, 2, 4] as const)[index]} /><span className="leaderboardMetricStack"><span className="weeklyStylePodiumAmount">—</span><span className="leaderboardMetricUsd">—</span></span><span className="weeklyStylePodiumAvatar"><img src={DRIPZ_FALLBACK_SRC} alt="" /></span><span className="weeklyStylePlaceLabel">{labels[index]}</span><strong className="weeklyStylePodiumName">{loading?"Loading":statusError&&!loadedAt?"Unavailable":"Waiting"}</strong></div>}
                </div>
              );
            })}
          </div>
        </section>
        {visibleRows.length > 3 && (
          <section data-dripz-weather-surface="leaderboard-positions" className="weeklyStylePositions" aria-label="Positions">
            <div className="weeklyStyleRows">
              {visibleRows.slice(3).map((r,i)=>{
                const rank = i + 4;
                const ring = levelPfpTheme(r.level);
                return (
                  <button type="button" data-dripz-weather-surface="leaderboard-row" className={`weeklyStyleRankRow `} key={`${r.account_id}_${mode}`}
                    onClick={()=>{ clickSound(); setSelectedPlayer(r); }}>
                    <span className="weeklyStyleRankLeft">
                      <span className="weeklyStyleRankNumber">#{rank}</span>
                      <span className="lbAvatarWrap lbRowAvatarWrap">
                        <span className="lbAvatarShell" style={{"--pfpBorder":ring.border,"--pfpGlow":ring.glow} as CSSProperties}>
                          <span className="lbAvatarInner"><Avatar url={r.pfp_url} lazy/></span>
                        </span>
                        <span className="lbLvlPill" style={levelBadgeStyle(r.level)}>Lvl {r.level}</span>
                      </span>
                      <strong className="weeklyStyleRankName">{r.username}</strong>
                    </span>
                    <span className="weeklyStyleRankAmount"><img src={SOLANA_SRC} alt="SOL" /><strong>{lamportsToSol4(metric(r))}</strong></span>
                  </button>
                );
              })}
            </div>
          </section>
        )}
        {!statusError && !loading && visibleRows.length===0 ? <div className="weeklyStyleMessage">No entries for this leaderboard yet.</div> : null}
        {loading && visibleRows.length===0 ? <div className="weeklyStyleMessage">Loading leaderboard…</div> : null}
      </div>

      {selected && (
        <PlayerProfilePopup
          accountId={selected.account_id}
          fallbackName={selected.username}
          fallbackAvatar={selected.pfp_url || undefined}
          fallbackLevel={selected.level}
          onClose={() => { clickSound(); setSelectedPlayer(null); }}
        />
      )}
    </div>
  );
}
