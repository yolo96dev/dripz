import { watchDisplayAccounts } from "@/solana/liveRead";
"use client";

import { CORE, decode, pda } from "@/solana/client";
import { playerKey, cachedRounds, checked } from "@/solana/actions";
import { weekly, xpView } from "@/solana/restored";
import { sharedSolPrice, type SolPrice } from "@/solana/sharedSolPrice";
import { safeProfileImage } from "@/lib/jackpotSafety";
import { WEEKLY_POLL_MS, WEEKLY_MIN_REFRESH_MS, WEEKLY_STALE_MS, VOLUME_TTL_MS, DISTRIBUTION_TTL_MS, DISTRIBUTION_STALE_MS, unsigned, weekRange, validateLeaders, isFresh, shouldRefresh, volumeKey, safeName, safeLevel, boundedSet, claimAmount, matchWeeklySolVolumes, readDeadline } from "@/lib/weeklyLeaderboardSafety";
import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";


import { useEffect, useId, useMemo, useRef, useState } from "react";
import PlayerProfilePopup from "@/components/PlayerProfilePopup";
import { playSound, unlockAudio } from "@/audio";
import { notify } from "@/notifications/index";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey, type Connection } from "@solana/web3.js";
import SolanaImg from "@/assets/solana.png";
import DripzImg from "@/assets/dripz.png";
import WeeklyBgImg from "@/assets/bg.png";

const WEEKLY_BG_SRC = (WeeklyBgImg as any)?.src ?? WeeklyBgImg;

const SOLANA_SRC = (SolanaImg as any)?.src ?? (SolanaImg as any);
const DRIPZ_SRC = (DripzImg as any)?.src ?? (DripzImg as any);

const WEEKLY_DRIP_SHAPES = [
  "M0 0H120V16Q114 7 108 16C102 24 110 33 103 34S100 12 92 13Q83 10 79 19T70 18Q63 5 54 14C46 22 52 38 44 38S41 13 30 14Q20 9 17 23T9 23L0 16Z",
  "M0 0H120V12Q108 8 96 19T72 23Q61 23 53 15T29 13Q14 22 0 18Z",
  "M0 0H120V20Q111 7 106 18T97 22Q90 7 81 14C72 20 78 39 69 39S68 13 57 13Q47 8 42 20T32 23Q25 8 17 16T8 30L0 17Z",
  "M0 0H120V16Q112 9 106 19T94 21Q86 10 78 20T64 29Q57 29 56 19T39 15Q32 23 24 19T12 14L0 23Z",
  "M0 0H120V24Q112 10 104 20T90 28Q83 28 81 18T64 16Q54 33 43 22T25 15Q13 33 6 21L0 17Z M13 6a6 4 0 1 0 12 0a6 4 0 1 0 -12 0 M70 6a7 4 0 1 0 14 0a7 4 0 1 0 -14 0"
] as const;

function WeeklySignatureDrip({ shape }: { shape: 0 | 2 | 4 }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const path = WEEKLY_DRIP_SHAPES[shape];
  return (
    <svg className="weeklyLbSignatureDrip" viewBox="0 0 120 40" preserveAspectRatio="none" aria-hidden="true" focusable="false">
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

type WeeklyConfigView = {
  week_address?: string;
  epoch_id: string;
  start_ms: string;
  end_ms: string;
  finalized: boolean;
};
type UiRow = {
  epoch_id: string;
  player: string;
  wager_lamports: string | null;
  weekly_usd_micros: string;
  wagerSol: string;
  level: number | null;
  username: string;
  pfp_url: string | null;
  payout_lamports: string;
  payoutSol: string;
  payoutPercent: string;
  isPaidSpot: boolean;
};
function envBool(v: any, fallback = false) {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return fallback;
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

const WEEKLY_LB_COMING_SOON = envBool(
  import.meta.env.VITE_WEEKLY_LB_COMING_SOON,
  false
);

const WEEKLY_LB_COMING_SOON_TEXT =
  String(import.meta.env.VITE_WEEKLY_LB_COMING_SOON_TEXT || "Coming Soon").trim() ||
  "Coming Soon";

const WEEKLY_LB_COMING_SOON_SUBTEXT =
  String(
    import.meta.env.VITE_WEEKLY_LB_COMING_SOON_SUBTEXT ||
      "Weekly leaderboard rewards are being prepared. Check back soon."
  ).trim() || "Weekly leaderboard rewards are being prepared. Check back soon.";

type PrizeRow = {
  place: string;
  label: string;
  accent: string;
};

const prizeRows: PrizeRow[] = [
  {
    place: "1st",
    label: "Degen",
    accent: "rgba(250, 204, 21, 0.95)",
  },
  {
    place: "2nd",
    label: "Runner up",
    accent: "rgba(96, 165, 250, 0.95)",
  },
  {
    place: "3rd",
    label: "RIP",
    accent: "rgba(168, 85, 247, 0.95)",
  },
];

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
    return "—";
  }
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

function levelBadgeStyle(level: number) {
  const c = levelHexColor(level);
  return {
    color: c,
    backgroundColor: hexToRgba(c, 0.14),
    border: `1px solid ${hexToRgba(c, 0.32)}`,
  };
}

function timestampToMs(value: string): number {
  const n = Number(value || "0");
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function getCountdownParts(ms: number) {
  const left = Math.max(0, ms);
  const totalSec = Math.floor(left / 1000);

  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);

  return {
    days,
    hours,
    minutes,
  };
}

function rankAccent(idx: number) {
  if (idx === 0) return "rgba(250, 204, 21, 0.95)";
  if (idx === 1) return "rgba(96, 165, 250, 0.95)";
  if (idx === 2) return "rgba(168, 85, 247, 0.95)";
  return "rgba(255,255,255,0.18)";
}

function u64Le(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  let v = value;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function derivePda(
  seeds: Uint8Array[],
  programId: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

// Lifetime paid rewards: read canonical Week accounts and reconcile each claimed
// leader with a finalized claim_week transaction. Never count allocations as payouts.
const CLAIM_WEEK_DATA = "azzHH5KgdV1"; // Anchor discriminator: global:claim_week
const COMPUTE_BUDGET_ID = "ComputeBudget111111111111111111111111111111";
async function readDistributedWeekly(
  connection: Connection, epochId: string, weekAddress: string,
  verifiedClaims: Map<string, bigint>, active: () => boolean
): Promise<bigint> {
  const id = BigInt(epochId);
  if (id < 0n || id > 10000n) throw new Error("Weekly history range unavailable.");
  const current = new PublicKey(weekAddress);
  const deadline=Date.now()+60_000;
  function guard(){
    if(!active()||Date.now()>=deadline)throw Error("Weekly payout history read stopped.");
  }
  async function read<T>(fn:()=>Promise<T>):Promise<T>{
    guard();const value=await readDeadline(fn());guard();return value;
  }
  const owner=CORE;
  const {core}=await read(()=>checked(connection));
  const keyFor = (n: bigint) => derivePda([new TextEncoder().encode("week"), u64Le(n)], owner);
  if (!current.equals(keyFor(id))) throw new Error("Weekly vault address mismatch.");
  let total = 0n;
  for (let start = 0; start <= Number(id); start += 100) {
    const keys = Array.from({ length: Math.min(100, Number(id) - start + 1) }, (_, i) => keyFor(BigInt(start+i)));
    const infos = await read(()=>connection.getMultipleAccountsInfo(keys, "finalized"));
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i], info = infos[i];
      if (!info || !info.owner.equals(owner)) throw new Error("Weekly account history incomplete.");
      const w = decode(core, "week", info, true);
      if (!w || unsigned(w.id) !== BigInt(start+i) || !Array.isArray(w.leaders)) throw new Error("Weekly account could not be verified.");
      if (!w.finalized) continue;
      const claimed = new Set<string>();
      const allWallets=new Set<string>();
      for (const leader of w.leaders) {
        const wallet=leader.wallet.toBase58();
        if(allWallets.has(wallet)||typeof leader.claimed!=="boolean")throw Error("Invalid weekly payout roster.");
        allWallets.add(wallet);
        if(leader.claimed===true)claimed.add(wallet);
      }
      const pending = new Set<string>();
      for (const wallet of claimed) {
        const cached = verifiedClaims.get(`${key.toBase58()}:${wallet}`);
        if (cached === undefined) pending.add(wallet); else total += cached;
      }
      if (!pending.size) continue;
      let before: string | undefined;
      // Bound RPC work; incomplete/pruned history must not display a false total.
      for (let page = 0; page < 20 && pending.size; page++) {
        const signatures = await read(()=>connection.getSignaturesForAddress(key, {limit: 100, ...(before ? {before} : {})}, "finalized"));
        if (!signatures.length) break;
        before = signatures[signatures.length-1].signature;
        const good = signatures.filter(x => x.err === null);
        for (let j = 0; j < good.length && pending.size; j += 10) {
          const txs = await read(()=>connection.getParsedTransactions(good.slice(j,j+10).map(x=>x.signature), {commitment:"finalized",maxSupportedTransactionVersion:0}));
          for (const tx of txs) {
            if (!tx?.meta || tx.meta.err !== null) continue;
            const msg = tx.transaction.message;
            const instructions = msg.instructions.filter(ix => ix.programId.toBase58() !== COMPUTE_BUDGET_ID);
            if (instructions.length !== 1) continue;
            const ix = instructions[0];
            if (!ix.programId.equals(owner) || !("data" in ix) || ix.data !== CLAIM_WEEK_DATA || !ix.accounts.some(a=>a.equals(key))) continue;
            const recipients = ix.accounts.map(a=>a.toBase58()).filter(a=>pending.has(a));
            if (recipients.length !== 1) continue;
            const wallet = recipients[0];
            const wi = msg.accountKeys.findIndex(a=>a.pubkey.equals(key));
            const ri = msg.accountKeys.findIndex(a=>a.pubkey.toBase58()===wallet);
            if (wi < 0 || ri < 0 || wi === ri) continue;
            const values = [tx.meta.preBalances[wi],tx.meta.postBalances[wi],tx.meta.preBalances[ri],tx.meta.postBalances[ri],tx.meta.fee];
            const paid=claimAmount(values,ri===0);
            if(paid===null)continue;
            boundedSet(verifiedClaims,`${key.toBase58()}:${wallet}`,paid,4096);
            pending.delete(wallet); total += paid;
          }
        }
        if (signatures.length < 100) break;
      }
      if (pending.size) throw new Error("Some weekly payout transactions could not be verified.");
    }
  }
  return total;
}

type Distribution={key:string;value:bigint|null;status:"loading"|"ready"|"error";at:number};
let weeklyScopeId=0;
export default function WeeklyLeaderboard() {
  const {connection}=useConnection();
  const scopeRef=useRef<{connection:Connection;id:number}|null>(null);
  if(scopeRef.current?.connection!==connection)scopeRef.current={connection,id:++weeklyScopeId};
  const scope=scopeRef.current!;
  return <WeeklyLeaderboardView key={scope.id} connection={connection} isCurrent={()=>scopeRef.current===scope}/>;
}
function WeeklyLeaderboardView({connection,isCurrent}:{connection:Connection;isCurrent:()=>boolean}){
  const [config,setConfig]=useState<WeeklyConfigView|null>(null);
  const [budget,setBudget]=useState<string|undefined>();
  const [rows,setRows]=useState<UiRow[]>([]);
  const [loading,setLoading]=useState(!WEEKLY_LB_COMING_SOON);
  const [err,setErr]=useState("");
  const [loadedAt,setLoadedAt]=useState(0);
  const [nowMs,setNowMs]=useState(()=>Date.now());
  const [selectedPlayer,setSelectedPlayer]=useState<UiRow|null>(null);
  const [rewardDetailsOpen,setRewardDetailsOpen]=useState(false);
  const rewardDetailsRef=useRef<HTMLDivElement>(null);
  const rewardTriggerRef=useRef<HTMLButtonElement>(null);
  const rewardDetailsId=useId();
  const openRef=useRef(false);
  openRef.current=rewardDetailsOpen;
  const loadOutage=useRef(false),volumeOutage=useRef(false);
  function reportOutage(flag:{current:boolean},message:string){
    if(flag.current||WEEKLY_LB_COMING_SOON||!isCurrent()||document.hidden)return;
    flag.current=true;notify.error(message);
  }
  useEffect(()=>{
    if(WEEKLY_LB_COMING_SOON)return;
    const tick=()=>{if(!document.hidden)setNowMs(Date.now());};
    const timer=window.setInterval(tick,1000);
    document.addEventListener("visibilitychange",tick);
    return()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",tick);};
  },[]);
  function clickSound(){
    const started=performance.now();
    void unlockAudio().then(()=>{if(isCurrent()&&performance.now()-started<150)playSound("uiClick");}).catch(()=>{});
  }
  function openProfileModal(accountId:string){
    if(WEEKLY_LB_COMING_SOON||!isCurrent())return;
    const player=rows.find(row=>row.player===accountId);
    if(player){clickSound();setSelectedPlayer(player);}
  }

  // Serial, visibility-aware refresh. Profile events are coalesced into the
  // normal loop; they do not trigger their own full history reads.
  useEffect(()=>{
    if(WEEKLY_LB_COMING_SOON)return;
    let disposed=false,running=false,lastStart=0;
    let profileTimer:number|undefined;
    let weekTimer:number|undefined, unwatch:()=>void=()=>{}, watchedWeek="";
    const volumeCache=new Map<string,{at:number;value:bigint|null}>();
    type ProfileSnapshot={username:string;pfp_url:string|null;level:number|null};
    const profileCache=new Map<string,{at:number;value:ProfileSnapshot}>();
    // Refresh failure keeps the last coherent snapshot, with a stale indicator.
    const active=()=>!disposed&&isCurrent();
    const visible=()=>active()&&!document.hidden;
    async function refresh(){
      if(!shouldRefresh(Date.now(),lastStart,running,visible()))return;
      running=true;lastStart=Date.now();setLoading(true);
      const guard=()=>{if(!active())throw Error("Weekly page changed");};
      try{
        await readDeadline(checked(connection));guard();
        const result=await readDeadline(weekly(connection));guard();
        const {w,budget:rawBudget,leaders,weekAddress}=result;
        const range=weekRange(w.id,w.start,w.end);
        const walletRows=validateLeaders(leaders);
        const amountLamports=unsigned(rawBudget).toString();
        const epochId=range.id.toString(),startMs=(range.start*1000n).toString(),endMs=(range.end*1000n).toString();
        const nextConfig:WeeklyConfigView={epoch_id:epochId,start_ms:startMs,end_ms:endMs,week_address:weekAddress,finalized:w.finalized===true};
        // Profiles are optional enrichment. Cache valid snapshots briefly so an
        // unchanged podium does not need repeated profile RPCs.
        const profiles=new Map<string,ProfileSnapshot>();
        const missingProfiles=walletRows.filter(l=>{
          const wallet=l.wallet.toBase58(),cached=profileCache.get(wallet);
          if(cached&&isFresh(cached.at,Date.now(),60_000)){profiles.set(wallet,cached.value);return false;}
          return true;
        });
        const nextRows:UiRow[]=walletRows.map(l=>{
          const wallet=l.wallet.toBase58(),score=unsigned(l.usdMicros).toString(),payout=unsigned(l.payout);
          const cached=volumeCache.get(volumeKey(epochId,startMs,endMs,wallet,score));
          const value=cached&&isFresh(cached.at,Date.now(),VOLUME_TTL_MS)?cached.value:null;
          return {epoch_id:epochId,player:wallet,weekly_usd_micros:score,wager_lamports:value===null?null:value.toString(),wagerSol:value===null?"—":lamportsToSol4(value.toString()),
            ...(profiles.get(wallet)??{username:"Player",pfp_url:null,level:null}),
            payout_lamports:payout.toString(),payoutSol:lamportsToSol4(payout.toString()),payoutPercent:l.percent.toFixed(2)+"%",isPaidSpot:payout>0n};
        });
        setConfig(nextConfig);setBudget(amountLamports);setRows(nextRows);setLoadedAt(Date.now());setNowMs(Date.now());setErr("");setLoading(false);
        loadOutage.current=false;
        if(watchedWeek!==weekAddress){
          unwatch();watchedWeek=weekAddress;
          unwatch=watchDisplayAccounts(connection,[pda(CORE,'config'),new PublicKey(weekAddress)],()=>{
            if(weekTimer!==undefined)window.clearTimeout(weekTimer);
            weekTimer=window.setTimeout(()=>void refresh(),Math.max(300,WEEKLY_MIN_REFRESH_MS-(Date.now()-lastStart)));
          });
        }
        const keys=missingProfiles.map(l=>playerKey(new PublicKey(l.wallet.toBase58())));
        try{
          if(keys.length){
            const {core}=await readDeadline(checked(connection));guard();
            for(let i=0;i<keys.length;i+=100){
              if(!visible())break;
              const chunk=await readDeadline(connection.getMultipleAccountsInfo(keys.slice(i,i+100),"confirmed"));guard();
              if(chunk.length!==Math.min(100,keys.length-i))throw Error("Profile batch length mismatch");
              for(let j=0;j<chunk.length;j++){
                const wallet=missingProfiles[i+j].wallet.toBase58();
                try{
                  const p=decode(core,"player",chunk[j],true);
                  if(!p||!p.wallet.equals(new PublicKey(wallet)))continue;
                  const value={username:safeName(p.username),pfp_url:safeProfileImage(String(p.url??""))||null,level:safeLevel(xpView(p,wallet).level)};
                  profiles.set(wallet,value);
                  boundedSet(profileCache,wallet,{at:Date.now(),value},1000);
                }catch{/* Do not trust invalid profile account data. */}
              }
            }
          }
        }catch{/* A profile read outage must not hide valid rankings. */}
        guard();
        // Optional profile failures must not delay the primary standings.
        setRows(current=>current.map(row=>row.epoch_id===epochId&&profiles.has(row.player)?{...row,...profiles.get(row.player)!}:row));
        // Reuse matched scores (including unavailable results for one full poll).
        // Only request game history if at least one exact score lacks a fresh match.
        const missing=nextRows.filter(row=>{
          const cached=volumeCache.get(volumeKey(epochId,startMs,endMs,row.player,row.weekly_usd_micros));
          return !cached||!isFresh(cached.at,Date.now(),cached.value===null?WEEKLY_POLL_MS:VOLUME_TTL_MS);
        });
        if(!missing.length||!visible())return;
        try{
          const [flips,jackpots]=await readDeadline(Promise.all([cachedRounds(connection,0),cachedRounds(connection,1)]),25_000);
          guard();
          const matched=matchWeeklySolVolumes([...flips,...jackpots],range,missing);
          const at=Date.now();
          for(const row of missing){
            boundedSet(volumeCache,volumeKey(epochId,startMs,endMs,row.player,row.weekly_usd_micros),{at,value:matched.get(row.player)??null},3000);
          }
          setRows(current=>current.map(row=>{
            if(row.epoch_id!==epochId)return row;
            const cached=volumeCache.get(volumeKey(epochId,startMs,endMs,row.player,row.weekly_usd_micros));
            if(!cached)return row;
            return {...row,wager_lamports:cached.value===null?null:cached.value.toString(),wagerSol:cached.value===null?"—":lamportsToSol4(cached.value.toString())};
          }));
          volumeOutage.current=false;
        }catch{
          if(active()){
            // Never substitute USD or lifetime totals as weekly SOL.
            const at=Date.now();
            for(const row of missing)boundedSet(volumeCache,volumeKey(epochId,startMs,endMs,row.player,row.weekly_usd_micros),{at,value:null},3000);
            reportOutage(volumeOutage,"Weekly wager history unavailable. Retrying automatically.");
          }
        }
      }catch{
        if(active()){setErr("Weekly leaderboard unavailable. Retrying…");reportOutage(loadOutage,"Unable to load weekly leaderboard. Retrying automatically.");}
      }finally{running=false;if(active())setLoading(false);}
    }
    const resume=()=>{if(visible())void refresh();};
    const updated=(event:Event)=>{
      const wallet=(event as CustomEvent).detail?.accountId;
      if(typeof wallet!=="string"||!profileCache.delete(wallet)||!visible())return;
      if(profileTimer!==undefined)window.clearTimeout(profileTimer);
      profileTimer=window.setTimeout(()=>void refresh(),Math.max(2000,WEEKLY_MIN_REFRESH_MS-(Date.now()-lastStart)));
    };
    void refresh();
    const interval=window.setInterval(refresh,WEEKLY_POLL_MS);
    document.addEventListener("visibilitychange",resume);window.addEventListener("focus",resume);window.addEventListener("dripz-profile-updated",updated);
    return()=>{disposed=true;unwatch();if(weekTimer!==undefined)window.clearTimeout(weekTimer);window.clearInterval(interval);if(profileTimer!==undefined)window.clearTimeout(profileTimer);document.removeEventListener("visibilitychange",resume);window.removeEventListener("focus",resume);window.removeEventListener("dripz-profile-updated",updated);};
  },[connection]);

  // Lifetime payouts are expensive to audit. Load only when the dropdown is
  // visible. Keep verified finalized claim amounts in a bounded in-memory map.
  const [distributed,setDistributed]=useState<Distribution>({key:"",value:null,status:"loading",at:0});
  const distributionEpoch=config?.epoch_id,distributionAddress=config?.week_address;
  const distributionKey=distributionEpoch&&distributionAddress?JSON.stringify([distributionEpoch,distributionAddress]):"";
  const distRefresh=useRef<()=>void>(()=>{});
  const claimsRef=useRef(new Map<string,bigint>());
  const distributionFlight=useRef<Promise<bigint>|null>(null);
  useEffect(()=>{
    let disposed=false,lastAttempt=0,lastSuccess=0;
    const active=()=>!disposed&&isCurrent()&&openRef.current&&!document.hidden;
    setDistributed({key:distributionKey,value:null,status:"loading",at:0});
    if(WEEKLY_LB_COMING_SOON||!distributionEpoch||!distributionAddress){distRefresh.current=()=>{};return;}
    async function refresh(){
      if(!active()||!distributionEpoch||!distributionAddress||distributionFlight.current||isFresh(lastSuccess,Date.now(),DISTRIBUTION_TTL_MS)||isFresh(lastAttempt,Date.now(),WEEKLY_POLL_MS))return;
      lastAttempt=Date.now();
      const started=readDistributedWeekly(connection,distributionEpoch,distributionAddress,claimsRef.current,active);
      distributionFlight.current=started;
      try{
        const value=await started;
        if(active()){lastSuccess=Date.now();setNowMs(lastSuccess);setDistributed({key:distributionKey,value,status:"ready",at:lastSuccess});}
      }catch{
        if(active())setDistributed({key:distributionKey,value:null,status:"error",at:0});
        else if(!disposed)lastAttempt=0;
      }finally{
        if(distributionFlight.current===started)distributionFlight.current=null;
        // A stopped older epoch must not starve the new epoch.
        if(disposed&&isCurrent()&&openRef.current)distRefresh.current();
      }
    }
    distRefresh.current=()=>{void refresh();};
    if(openRef.current)void refresh();
    const timer=window.setInterval(refresh,WEEKLY_POLL_MS);
    const resume=()=>{if(!document.hidden)void refresh();};
    document.addEventListener("visibilitychange",resume);
    return()=>{disposed=true;window.clearInterval(timer);document.removeEventListener("visibilitychange",resume);distRefresh.current=()=>{};};
  },[connection,distributionKey]);
  useEffect(()=>{if(rewardDetailsOpen)distRefresh.current();},[rewardDetailsOpen]);
  const shownDistribution=distributionKey&&distributed.key===distributionKey?distributed:null;
  const distributionFresh=shownDistribution?.status==="ready"&&isFresh(shownDistribution.at,Date.now(),DISTRIBUTION_STALE_MS);

  const countdownParts=useMemo(()=>{
    const endMs=config?timestampToMs(config.end_ms):0;
    return endMs?getCountdownParts(endMs-nowMs):null;
  },[config?.end_ms,nowMs]);
  const stale=!!config&&!isFresh(loadedAt,Date.now(),WEEKLY_STALE_MS);
  const ended=!!config&&nowMs>=timestampToMs(config.end_ms);
  const rewardSol=budget===undefined?"—":lamportsToSol4(budget);

  // Share the configured, validated Pyth price with the other DRIPZ pages.
  // It is display-only; show the exact SOL pool if the USD estimate is absent.
  const [price,setPrice]=useState<SolPrice|null>(null);
  useEffect(()=>{
    if(WEEKLY_LB_COMING_SOON)return;
    let disposed=false,running=false;
    let expires:number|undefined;
    const active=()=>!disposed&&isCurrent();
    function publish(value:SolPrice|null){
      if(!active())return;
      setPrice(value);
      if(expires!==undefined)window.clearTimeout(expires);
      if(value)expires=window.setTimeout(()=>{if(active())setPrice(null);},Math.max(0,value.expiresAt-Date.now()));
    }
    async function refresh(){
      if(running||document.hidden||!active())return;
      running=true;
      try{
        const value=await readDeadline(sharedSolPrice(connection),15_000);
        if(active())publish(Date.now()<value.expiresAt?value:null);
      }catch{if(active())setPrice(previous=>previous&&Date.now()<previous.expiresAt?previous:null);}
      finally{running=false;}
    }
    void refresh();
    const interval=window.setInterval(refresh,30_000);
    const resume=()=>{if(!document.hidden)void refresh();};
    document.addEventListener("visibilitychange",resume);
    return()=>{disposed=true;window.clearInterval(interval);if(expires!==undefined)window.clearTimeout(expires);document.removeEventListener("visibilitychange",resume);};
  },[connection]);
  function formatEstimatedRewardUsd(raw:string|undefined):string{
    if(raw===undefined||!price||nowMs>=price.expiresAt)return "—";
    try{
      const value=Number(unsigned(raw))*price.usd/1e9;
      return Number.isFinite(value)?`~${new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(value)}`:"—";
    }catch{return "—";}
  }
  const rewardUsd = formatEstimatedRewardUsd(budget).replace(/^~/, "");
  useEffect(()=>{
    if(!rewardDetailsOpen)return;
    const close=()=>setRewardDetailsOpen(false);
    const outside=(event:PointerEvent)=>{if(event.target instanceof Node&&!rewardDetailsRef.current?.contains(event.target))close();};
    const keydown=(event:KeyboardEvent)=>{if(event.key==="Escape"){close();rewardTriggerRef.current?.focus({preventScroll:true});}};
    document.addEventListener("pointerdown",outside,true);document.addEventListener("keydown",keydown);
    window.addEventListener("scroll",close,{capture:true,passive:true});window.addEventListener("wheel",close,{capture:true,passive:true});window.addEventListener("touchmove",close,{capture:true,passive:true});
    return()=>{document.removeEventListener("pointerdown",outside,true);document.removeEventListener("keydown",keydown);window.removeEventListener("scroll",close,true);window.removeEventListener("wheel",close,true);window.removeEventListener("touchmove",close,true);};
  },[rewardDetailsOpen]);

  const topThree = rows.slice(0, 3);
  const firstPlace = topThree[0];
  const secondPlace = topThree[1];
  const thirdPlace = topThree[2];

  return (
    <main className="weeklyLbPage" data-dripz-weather-region="page" data-dripz-weather-position="relative">
      <SeasonalBackdrop />
      <section className="weeklyLbShell" data-dripz-weather-content>
        <div
          className={
            WEEKLY_LB_COMING_SOON
              ? "weeklyLbContent weeklyLbContentBlurred"
              : "weeklyLbContent"
          }
        >
          <section className="weeklyLbTopStack">
            <div data-dripz-weather-surface="weekly-prize" className="weeklyLbCard weeklyLbRewardsCard">
              <div className="weeklyLbCardHeader" ref={rewardDetailsRef}>
                <button type="button" ref={rewardTriggerRef} className="weeklyLbUsdHero"
                  aria-expanded={rewardDetailsOpen} aria-controls={rewardDetailsId} disabled={WEEKLY_LB_COMING_SOON}
                  title={rewardUsd==="—"?"SOL reward pool · USD estimate unavailable. Click to view totals.":"Estimated USD reward pool. Click to view SOL totals."}
                  onClick={() => { clickSound(); setRewardDetailsOpen(open => !open); }}>
                  <span>Weekly reward pool</span>
                  <strong>{rewardUsd!=="—"?rewardUsd:rewardSol!=="—"?`${rewardSol} SOL`:"—"}</strong>
                  <svg className="weeklyLbRewardChevron" viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                <div id={rewardDetailsId} className="weeklyLbHeaderTotals weeklyLbRewardDropdown" hidden={!rewardDetailsOpen}>
                  <div className="weeklyLbHeaderMetric">
                    <span>Reward pool</span>
                    <div className="weeklyLbHeaderAmount">
                      <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                      <strong>{rewardSol}</strong>
                    </div>
                  </div>
                  <div className="weeklyLbHeaderMetric">
                    <span>Distributed</span>
                    <div className="weeklyLbHeaderAmount weeklyLbDistributedAmount" title={shownDistribution?.status==="error"?"Complete payout history unavailable; retrying while open.":"Lifetime finalized weekly payouts, matched to claim transactions."} aria-live="polite">
                      <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                      <strong>{distributionFresh&&shownDistribution?.value!=null?lamportsToSol4(shownDistribution.value.toString()):distributionKey&&shownDistribution?.status==="loading"?"…":"—"}</strong>
                    </div>
                  </div>
                </div>
              </div>

              <div className="weeklyLbPodiumWrap">
                <div className="weeklyLbPodiumCol weeklyLbPodiumColSecond">
                  <div data-dripz-weather-surface="weekly-podium" className="weeklyLbPodiumUserCard weeklyLbPodiumUserCardSecond">
                    <WeeklySignatureDrip shape={2} />

                    <div className="weeklyLbPodiumRewardStack">
                      <div className="weeklyLbPodiumRewardValue" aria-label={secondPlace ? `Reward: ${secondPlace.payoutSol} SOL` : "Weekly reward: unavailable"}>
                        <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                        <span>{secondPlace?.payoutSol ?? "—"}</span>
                      </div>
                      <span className="weeklyLbPodiumRewardUsd" title="Estimated reward in USD">{formatEstimatedRewardUsd(secondPlace?.payout_lamports)}</span>
                    </div>
                    <button
                      type="button"
                      className="weeklyLbPodiumAvatarWrap weeklyLbPodiumAvatarWrapSecond weeklyLbAvatarButton"
                      onClick={() => secondPlace && openProfileModal(secondPlace.player)}
                      disabled={!secondPlace||WEEKLY_LB_COMING_SOON}
                      aria-label={secondPlace ? `View ${secondPlace.username} profile` : "2nd place"}
                    >
                      <img
                        src={secondPlace?.pfp_url || DRIPZ_SRC}
                        referrerPolicy="no-referrer"
                        alt={secondPlace?.username || "2nd place"}
                        draggable={false}
                        onError={(e) => {
                          const img = e.currentTarget as HTMLImageElement;
                          if (img.getAttribute("src")!==DRIPZ_SRC) img.src=DRIPZ_SRC;
                        }}
                      />
                      {secondPlace?.level != null && <span className="weeklyLbLevelPill" style={levelBadgeStyle(secondPlace.level)}>Lvl {secondPlace.level}</span>}
                    </button>

                    <div className="weeklyLbPodiumUserMeta">
                      <span className="weeklyLbPodiumPlaceLabel weeklyLbPodiumPlaceLabelSecond">
                        {prizeRows[1].place}
                      </span>
                      <strong>
                        {secondPlace ? secondPlace.username : prizeRows[1].label}
                      </strong>

                      <div className="weeklyLbPodiumWager" aria-label={secondPlace ? `Wagered: ${secondPlace.wagerSol} SOL` : "Wagered: unavailable"}>
                        <small>Wagered</small>
                        <div className="weeklyLbPodiumWagerValue">
                          <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                          <span>{secondPlace?.wagerSol ?? "—"}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="weeklyLbPodiumCol weeklyLbPodiumColFirst">
                  <div data-dripz-weather-surface="weekly-podium" className="weeklyLbPodiumUserCard weeklyLbPodiumUserCardFirst">
                    <WeeklySignatureDrip shape={0} />

                    <div className="weeklyLbPodiumRewardStack">
                      <div className="weeklyLbPodiumRewardValue" aria-label={firstPlace ? `Reward: ${firstPlace.payoutSol} SOL` : "Weekly reward: unavailable"}>
                        <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                        <span>{firstPlace?.payoutSol ?? "—"}</span>
                      </div>
                      <span className="weeklyLbPodiumRewardUsd" title="Estimated reward in USD">{formatEstimatedRewardUsd(firstPlace?.payout_lamports)}</span>
                    </div>
                    <button
                      type="button"
                      className="weeklyLbPodiumAvatarWrap weeklyLbPodiumAvatarWrapFirst weeklyLbAvatarButton"
                      onClick={() => firstPlace && openProfileModal(firstPlace.player)}
                      disabled={!firstPlace||WEEKLY_LB_COMING_SOON}
                      aria-label={firstPlace ? `View ${firstPlace.username} profile` : "1st place"}
                    >
                      <img
                        src={firstPlace?.pfp_url || DRIPZ_SRC}
                        referrerPolicy="no-referrer"
                        alt={firstPlace?.username || "1st place"}
                        draggable={false}
                        onError={(e) => {
                          const img = e.currentTarget as HTMLImageElement;
                          if (img.getAttribute("src")!==DRIPZ_SRC) img.src=DRIPZ_SRC;
                        }}
                      />
                      {firstPlace?.level != null && <span className="weeklyLbLevelPill" style={levelBadgeStyle(firstPlace.level)}>Lvl {firstPlace.level}</span>}
                    </button>

                    <div className="weeklyLbPodiumUserMeta">
                      <span className="weeklyLbPodiumPlaceLabel weeklyLbPodiumPlaceLabelFirst">
                        {prizeRows[0].place}
                      </span>
                      <strong>
                        {firstPlace ? firstPlace.username : prizeRows[0].label}
                      </strong>

                      <div className="weeklyLbPodiumWager" aria-label={firstPlace ? `Wagered: ${firstPlace.wagerSol} SOL` : "Wagered: unavailable"}>
                        <small>Wagered</small>
                        <div className="weeklyLbPodiumWagerValue">
                          <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                          <span>{firstPlace?.wagerSol ?? "—"}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="weeklyLbPodiumCol weeklyLbPodiumColThird">
                  <div data-dripz-weather-surface="weekly-podium" className="weeklyLbPodiumUserCard weeklyLbPodiumUserCardThird">
                    <WeeklySignatureDrip shape={4} />

                    <div className="weeklyLbPodiumRewardStack">
                      <div className="weeklyLbPodiumRewardValue" aria-label={thirdPlace ? `Reward: ${thirdPlace.payoutSol} SOL` : "Weekly reward: unavailable"}>
                        <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                        <span>{thirdPlace?.payoutSol ?? "—"}</span>
                      </div>
                      <span className="weeklyLbPodiumRewardUsd" title="Estimated reward in USD">{formatEstimatedRewardUsd(thirdPlace?.payout_lamports)}</span>
                    </div>
                    <button
                      type="button"
                      className="weeklyLbPodiumAvatarWrap weeklyLbPodiumAvatarWrapThird weeklyLbAvatarButton"
                      onClick={() => thirdPlace && openProfileModal(thirdPlace.player)}
                      disabled={!thirdPlace||WEEKLY_LB_COMING_SOON}
                      aria-label={thirdPlace ? `View ${thirdPlace.username} profile` : "3rd place"}
                    >
                      <img
                        src={thirdPlace?.pfp_url || DRIPZ_SRC}
                        referrerPolicy="no-referrer"
                        alt={thirdPlace?.username || "3rd place"}
                        draggable={false}
                        onError={(e) => {
                          const img = e.currentTarget as HTMLImageElement;
                          if (img.getAttribute("src")!==DRIPZ_SRC) img.src=DRIPZ_SRC;
                        }}
                      />
                      {thirdPlace?.level != null && <span className="weeklyLbLevelPill" style={levelBadgeStyle(thirdPlace.level)}>Lvl {thirdPlace.level}</span>}
                    </button>

                    <div className="weeklyLbPodiumUserMeta">
                      <span className="weeklyLbPodiumPlaceLabel weeklyLbPodiumPlaceLabelThird">
                        {prizeRows[2].place}
                      </span>
                      <strong>
                        {thirdPlace ? thirdPlace.username : prizeRows[2].label}
                      </strong>

                      <div className="weeklyLbPodiumWager" aria-label={thirdPlace ? `Wagered: ${thirdPlace.wagerSol} SOL` : "Wagered: unavailable"}>
                        <small>Wagered</small>
                        <div className="weeklyLbPodiumWagerValue">
                          <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                          <span>{thirdPlace?.wagerSol ?? "—"}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              {!WEEKLY_LB_COMING_SOON&&(err||stale||rows.length===0||ended)&&(
                <div className="weeklyLbPodiumStatus" role="status">
                  {err?(config?"Showing last available standings. Refreshing…":err):stale?"Standings are out of date. Refreshing…":!config?(loading?"Loading weekly leaderboard…":"Weekly leaderboard unavailable."):ended?(config.finalized?"Week finalized.":"Week ended · awaiting finalization."):(rows.length===0?"No wagers tracked yet.":"")}
                </div>
              )}
            </div>

            <div className="weeklyLbTimerLooseSection">

              <div className="weeklyLbTimerLooseBoxes">
                <div data-dripz-weather-surface="weekly-timer" className="weeklyLbTimerLooseBox">
                  <strong>{countdownParts&&!stale?countdownParts.days:"—"}</strong>
                  <span>Days</span>
                </div>

                <div data-dripz-weather-surface="weekly-timer" className="weeklyLbTimerLooseBox">
                  <strong>{countdownParts&&!stale?String(countdownParts.hours).padStart(2,"0"):"—"}</strong>
                  <span>Hours</span>
                </div>

                <div data-dripz-weather-surface="weekly-timer" className="weeklyLbTimerLooseBox">
                  <strong>{countdownParts&&!stale?String(countdownParts.minutes).padStart(2,"0"):"—"}</strong>
                  <span>Minutes</span>
                </div>
              </div>
            </div>
          </section>

          {rows.length > 3 && (
            <section data-dripz-weather-surface="weekly-positions" className="weeklyLbTableCard">
              <div className="weeklyLbTableHeader">
                <h2>Positions</h2>
              </div>

              <div className="weeklyLbRows">
                {rows.slice(3).map((row, index) => {
                  const idx = index + 3;
                  const accent = rankAccent(idx);

                  return (
                    <div
                      data-dripz-weather-surface="weekly-row" className={`weeklyLbRankRow ${row.isPaidSpot ? "weeklyLbRankRowPaid" : ""}`}
                      key={`${row.epoch_id}_${row.player}_${idx}`}
                    >
                      <div className="weeklyLbRankLeft">
                        <div
                          className="weeklyLbRankNum"
                          style={{ borderColor: accent, color: accent }}
                        >
                          #{idx + 1}
                        </div>

                        <button
                          type="button"
                          className="weeklyLbAvatar weeklyLbAvatarButton"
                          onClick={() => openProfileModal(row.player)} disabled={WEEKLY_LB_COMING_SOON}
                          aria-label={`View ${row.username} profile`}
                        >
                          <img
                            src={row.pfp_url || DRIPZ_SRC}
                        referrerPolicy="no-referrer"
                            alt={row.username}
                            draggable={false}
                            onError={(e) => {
                              const img = e.currentTarget as HTMLImageElement;
                              if (img.getAttribute("src")!==DRIPZ_SRC) img.src=DRIPZ_SRC;
                            }}
                          />
                          {row.level != null && <span className="weeklyLbLevelPill" style={levelBadgeStyle(row.level)}>Lvl {row.level}</span>}
                        </button>

                        <div className="weeklyLbPlayerMeta">
                          <strong>{row.username}</strong>
                          {row.isPaidSpot ? (
                            <span>{config?.finalized?"Reward spot":"Projected reward"} • {row.payoutPercent}</span>
                          ) : (
                            <span>Outside reward spots</span>
                          )}
                        </div>
                      </div>

                      <div className="weeklyLbRankRight weeklyLbRankRightStack">
                        <div className="weeklyLbAmountPill">
                          <span>Wagered</span>
                           <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                          <strong>{row.wagerSol}</strong>
                        </div>

                        <div
                          className={
                            row.isPaidSpot
                              ? "weeklyLbAmountPill weeklyLbPayoutPill"
                              : "weeklyLbAmountPill weeklyLbPayoutPill weeklyLbPayoutPillEmpty"
                          }
                        >
                          <span>Reward</span>
                          <img src={SOLANA_SRC} alt="SOL" draggable={false} />
                          <strong>{row.isPaidSpot ? row.payoutSol : "0.0000"}</strong>
                        </div>
                      </div>
                    </div>
                  );
                })}

              </div>
            </section>
          )}
        </div>

        {WEEKLY_LB_COMING_SOON ? (
          <div className="weeklyLbComingSoonOverlay" aria-live="polite">
            <div className="weeklyLbComingSoonCard">
              <div className="weeklyLbComingSoonPill">
                <span className="weeklyLbPulse" />
                Weekly leaderboard
              </div>
              <h2>{WEEKLY_LB_COMING_SOON_TEXT}</h2>
              <p>{WEEKLY_LB_COMING_SOON_SUBTEXT}</p>
            </div>
          </div>
        ) : null}
      {selectedPlayer && (
        <PlayerProfilePopup
          accountId={selectedPlayer.player}
          fallbackName={selectedPlayer.username}
          fallbackAvatar={selectedPlayer.pfp_url || undefined}
          fallbackLevel={selectedPlayer.level ?? undefined}
          onClose={() => { clickSound(); setSelectedPlayer(null); }}
        />
      )}

      </section>

      <style>{`
        @media (prefers-reduced-motion: reduce) { .weeklyLbPulse { animation: none !important; } .weeklyLbContent { transition: none; } }
        @media (max-width: 991px) { .weeklyLbShell { padding-bottom: calc(96px + env(safe-area-inset-bottom,0px)); } }
        .weeklyLbPage {
          min-height: 100%;
          color: rgba(255,255,255,0.95);
          box-sizing: border-box;
          background: #09090f url(${JSON.stringify(WEEKLY_BG_SRC)}) center top / cover no-repeat;
          background-attachment: fixed;
          padding: clamp(12px, 2.4vw, 24px);
          overflow-x: hidden;
        }

        .weeklyLbShell {
          position: relative;
          width: min(1180px, 100%);
          margin: 0 auto;
        }

        .weeklyLbContent {
          transition: filter 180ms ease, opacity 180ms ease, transform 180ms ease;
        }

        .weeklyLbContentBlurred {
          filter: blur(5px);
          opacity: 0.34;
          pointer-events: none;
          user-select: none;
        }

        .weeklyLbTopStack {
          display: grid;
          gap: 14px;
        }

        .weeklyLbCard,
        .weeklyLbTableCard {
          border-radius: clamp(18px, 3vw, 24px);
          border: 1px solid rgba(149, 122, 255, 0.20);
          background: linear-gradient(180deg, rgba(18,18,28,0.78), rgba(8,8,12,0.68));
          box-shadow: 0 18px 50px rgba(0,0,0,0.32), inset 0 1px 0 rgba(255,255,255,0.06);
          padding: clamp(14px, 2.4vw, 20px);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
        }

        .weeklyLbTimerLooseSection {
          display: grid;
          gap: 12px;
        }

        .weeklyLbComingSoonPill {
          display: inline-flex;
          align-items: center;
          gap: 9px;
          padding: 7px 11px;
          border-radius: 999px;
          border: 1px solid rgba(56,189,248,0.22);
          background: rgba(56,189,248,0.08);
          color: #bae6fd;
          font-size: 12px;
          font-weight: 950;
          text-transform: uppercase;
          letter-spacing: 0.12em;
        }

        .weeklyLbPulse {
          width: 8px;
          height: 8px;
          border-radius: 999px;
          background: #22c55e;
          box-shadow: 0 0 16px rgba(34,197,94,0.85);
          animation: weeklyLbPulse 1.2s ease-in-out infinite;
          flex: 0 0 auto;
        }

        .weeklyLbTimerLooseBoxes {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 12px;
        }

        .weeklyLbTimerLooseBox {
          min-width: 0;
          border-radius: 22px;
          border: 1px solid rgba(149, 122, 255, 0.18);
          background:
            radial-gradient(circle at 50% 0%, rgba(103,65,255,0.18), transparent 58%),
            rgba(255,255,255,0.055);
          padding: clamp(14px, 2.2vw, 22px) 10px;
          text-align: center;
          box-shadow:
            0 10px 28px rgba(0,0,0,0.18),
            inset 0 1px 0 rgba(255,255,255,0.06);
        }

        .weeklyLbTimerLooseBox strong {
          display: block;
          color: rgba(255,255,255,0.98);
          font-size: clamp(30px, 5vw, 56px);
          line-height: 0.95;
          font-weight: 1000;
          letter-spacing: -0.06em;
          font-variant-numeric: tabular-nums;
        }

        .weeklyLbTimerLooseBox span {
          display: block;
          margin-top: 10px;
          color: rgba(255,255,255,0.55);
          font-size: 11px;
          font-weight: 950;
          text-transform: uppercase;
          letter-spacing: 0.12em;
        }

        .weeklyLbError {
          border-radius: 16px;
          border: 1px solid rgba(248,113,113,0.28);
          background: rgba(248,113,113,0.09);
          color: #fecaca;
          font-size: 12px;
          font-weight: 800;
          padding: 10px 12px;
          white-space: pre-wrap;
        }

        .weeklyLbCardHeader {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 12px;
          color: rgba(255,255,255,0.82);
          font-weight: 1000;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          font-size: 12px;
          margin: 0 auto 14px;
          position: relative;
          width: fit-content;
          max-width: 100%;
          z-index: 10;
        }
        .weeklyLbUsdHero {display:flex;flex-direction:column;align-items:center;gap:5px;text-align:center;max-width:100%;min-width:0;text-shadow:0 2px 12px rgba(0,0,0,.9)}
        .weeklyLbUsdHero>span {font-size:10px;letter-spacing:.14em;color:rgba(255,255,255,.76)}
        .weeklyLbUsdHero>strong {font-size:clamp(28px,4.2vw,48px);line-height:1.1;letter-spacing:-.045em;color:#fff;font-weight:1000;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
        .weeklyLbHeaderTotals {display:flex;flex-wrap:wrap;justify-content:center;align-items:flex-start;gap:8px 16px;min-width:0}
        .weeklyLbUsdHero {
          appearance: none; border: 0; background: none; padding: 0 22px 4px;
          color: inherit; font: inherit; text-transform: inherit; cursor: pointer;
          position: relative;
        }
        .weeklyLbUsdHero:focus-visible { outline: 2px solid #a78bfa; outline-offset: 4px; border-radius: 8px; }
        .weeklyLbRewardChevron { position: absolute; right: 0; bottom: 12px; color: #d5caff; transition: transform 160ms ease; }
        .weeklyLbUsdHero[aria-expanded="true"] .weeklyLbRewardChevron { transform: rotate(180deg); }
        .weeklyLbRewardDropdown {
          position: absolute; top: calc(100% + 8px); left: 50%; transform: translateX(-50%);
          width: max-content; max-width: min(280px, calc(100vw - 64px)); box-sizing: border-box;
          padding: 12px; border: 1px solid rgba(149,122,255,.35); border-radius: 16px;
          background: #171522; box-shadow: 0 12px 30px #0009, inset 0 1px 0 #ffffff0d;
          z-index: 11; flex-wrap: nowrap;
          animation: weeklyLbRewardReveal 150ms ease-out;
        }
        .weeklyLbRewardDropdown[hidden] { display: none; }
        .weeklyLbRewardDropdown .weeklyLbHeaderAmount { max-width: 100%; box-sizing: border-box; }
        .weeklyLbRewardDropdown .weeklyLbHeaderAmount strong { overflow-wrap: anywhere; min-width: 0; }
        @keyframes weeklyLbRewardReveal { from { opacity: 0; transform: translate(-50%, -5px); } to { opacity: 1; transform: translate(-50%, 0); } }
        @media (prefers-reduced-motion: reduce) { .weeklyLbRewardDropdown { animation: none; } .weeklyLbRewardChevron { transition: none; } }
        .weeklyLbHeaderMetric {display:flex;flex-direction:column;align-items:center;gap:5px;min-width:0}
        .weeklyLbHeaderMetric>span {font-size:9px;letter-spacing:.04em;color:rgba(255,255,255,.76);text-align:center;text-shadow:0 1px 6px #000}
        .weeklyLbDistributedAmount {color:#86efac !important;border-color:rgba(52,211,153,.28) !important;background:rgba(52,211,153,.075) !important}
        @media(max-width:480px){.weeklyLbCardHeader{gap:9px}.weeklyLbHeaderTotals{gap:8px 12px}.weeklyLbHeaderMetric>span{font-size:8px}.weeklyLbHeaderMetric .weeklyLbHeaderAmount{gap:4px;padding:5px 7px}.weeklyLbHeaderMetric .weeklyLbHeaderAmount strong{font-size:11px}}
        .weeklyLbHeaderAmount {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 7px 10px;
          border-radius: 999px;
          border: 1px solid rgba(255,255,255,0.1);
          background: rgba(255,255,255,0.055);
          color: rgba(255,255,255,0.95);
          letter-spacing: 0;
        }

        .weeklyLbHeaderAmount img {
          width: 22px;
          height: 22px;
          object-fit: contain;
          flex: 0 0 auto;
        }

        .weeklyLbHeaderAmount strong {
          font-size: 13px;
          font-weight: 1000;
        }

        .weeklyLbRewardsCard {
          overflow: hidden;
        }

        .weeklyLbPodiumWrap {
          display: grid;
          grid-template-columns: 1fr 1.12fr 1fr;
          align-items: center;
          gap: 12px;
          min-height: 260px;
          margin-top: 12px;
          padding: 30px 0 32px;
        }

        .weeklyLbPodiumCol {
          display: flex;
          flex-direction: column;
          align-items: center;
          min-width: 0;
        }

        .weeklyLbPodiumColFirst {
          transform: translateY(-28px);
          z-index: 3;
        }

        .weeklyLbPodiumColSecond,
        .weeklyLbPodiumColThird {
          transform: translateY(28px);
          z-index: 2;
        }

        .weeklyLbPodiumUserCard {
          width: 100%;
          min-width: 0;
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          border-radius: 22px;
          border: 1px solid rgba(255,255,255,0.09);
          background:
            radial-gradient(circle at 50% 0%, rgba(255,255,255,0.08), transparent 58%),
            rgba(255,255,255,0.045);
          padding: 14px 10px;
          box-shadow: 0 14px 36px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.06);
        }

        .weeklyLbPodiumUserCardFirst {
          border-color: rgba(250, 204, 21, 0.28);
          background:
            radial-gradient(circle at 50% 0%, rgba(250, 204, 21, 0.16), transparent 58%),
            rgba(255,255,255,0.052);
          box-shadow: 0 0 34px rgba(250, 204, 21, 0.10), 0 14px 36px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.06);
        }

        .weeklyLbPodiumUserCardSecond {
          border-color: rgba(96, 165, 250, 0.24);
          background:
            radial-gradient(circle at 50% 0%, rgba(96, 165, 250, 0.14), transparent 58%),
            rgba(255,255,255,0.046);
        }

        .weeklyLbPodiumUserCardThird {
          border-color: rgba(168, 85, 247, 0.24);
          background:
            radial-gradient(circle at 50% 0%, rgba(168, 85, 247, 0.14), transparent 58%),
            rgba(255,255,255,0.046);
        }

        .weeklyLbPodiumAvatarWrap {
          border-radius: 999px;
          overflow: hidden;
          border: 2px solid rgba(255,255,255,0.16);
          background: rgba(255,255,255,0.06);
          box-shadow: 0 12px 28px rgba(0,0,0,0.28);
          flex: 0 0 auto;
        }

        .weeklyLbPodiumAvatarWrap img {
          width: 100%;
          height: 100%;
          object-fit: cover;
          display: block;
        }

        .weeklyLbPodiumAvatarWrapFirst {
          width: 76px;
          height: 76px;
          border-color: rgba(250, 204, 21, 0.95);
          box-shadow: 0 0 28px rgba(250, 204, 21, 0.18), 0 12px 28px rgba(0,0,0,0.28);
        }

        .weeklyLbPodiumAvatarWrapSecond {
          width: 64px;
          height: 64px;
          border-color: rgba(96, 165, 250, 0.95);
        }

        .weeklyLbPodiumAvatarWrapThird {
          width: 64px;
          height: 64px;
          border-color: rgba(168, 85, 247, 0.95);
        }

        .weeklyLbPodiumUserMeta {
          margin-top: 10px;
          min-width: 0;
          width: 100%;
        }

        .weeklyLbPodiumPlaceLabel {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 24px;
          padding: 0 10px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 1000;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          margin-bottom: 8px;
        }

        .weeklyLbPodiumPlaceLabelFirst {
          color: rgba(250, 204, 21, 0.98);
          border: 1px solid rgba(250, 204, 21, 0.35);
          background: rgba(250, 204, 21, 0.10);
        }

        .weeklyLbPodiumPlaceLabelSecond {
          color: rgba(96, 165, 250, 0.98);
          border: 1px solid rgba(96, 165, 250, 0.35);
          background: rgba(96, 165, 250, 0.10);
        }

        .weeklyLbPodiumPlaceLabelThird {
          color: rgba(168, 85, 247, 0.98);
          border: 1px solid rgba(168, 85, 247, 0.35);
          background: rgba(168, 85, 247, 0.10);
        }

        .weeklyLbPodiumUserMeta strong,
        .weeklyLbPodiumUserMeta small {
          display: block;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .weeklyLbPodiumUserMeta strong {
          font-size: 14px;
          font-weight: 1000;
          color: rgba(255,255,255,0.96);
        }

        .weeklyLbPodiumUserMeta small {
          margin-top: 4px;
          font-size: 11px;
          font-weight: 800;
          color: rgba(255,255,255,0.58);
        }

        .weeklyLbPodiumRewardValue {
          margin-bottom: 14px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          color: rgba(255,255,255,0.96);
          font-size: 14px;
          font-weight: 1000;
          font-variant-numeric: tabular-nums;
          width: 100%;
        }

        .weeklyLbPodiumRewardValue img {
          width: 18px;
          height: 18px;
          object-fit: contain;
          flex: 0 0 auto;
        }

        .weeklyLbPodiumWager {
          margin-top: 8px;
          min-width: 0;
        }
        .weeklyLbPodiumWagerValue {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          font-size: 12px;
          font-weight: 900;
          font-variant-numeric: tabular-nums;
          color: rgba(255,255,255,0.88);
          min-width: 0;
        }
        .weeklyLbPodiumRewardValue > span,
        .weeklyLbPodiumWagerValue > span { min-width: 0; overflow-wrap: anywhere; }
        .weeklyLbPodiumWagerValue img { width: 15px; height: 15px; object-fit: contain; flex: 0 0 auto; }
        .weeklyLbPodiumStatus { text-align: center; color: rgba(255,255,255,0.62); font-size: 12px; padding: 6px 0; }
        @media (max-width: 560px) {
          .weeklyLbPodiumWager { margin-top: 6px; }
          .weeklyLbPodiumWagerValue { font-size: 11px; gap: 3px; }
          .weeklyLbPodiumWagerValue img { width: 13px; height: 13px; }
        }

        .weeklyLbTableCard {
          margin-top: clamp(12px, 2vw, 18px);
        }

        .weeklyLbTableHeader {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 14px;
          margin-bottom: 14px;
        }

        .weeklyLbTableHeader h2 {
          margin: 0;
          font-size: clamp(20px, 2.6vw, 34px);
          line-height: 1;
          letter-spacing: -0.04em;
          font-weight: 1000;
        }






        .weeklyLbRows {
          display: grid;
          gap: 10px;
        }

        .weeklyLbRankRow {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          border-radius: 18px;
          border: 1px solid rgba(255,255,255,0.08);
          background:
            radial-gradient(520px 160px at 12% 0%, rgba(103,65,255,0.16), transparent 60%),
            rgba(255,255,255,0.045);
          padding: 12px;
          min-width: 0;
        }

        .weeklyLbRankRowTop {
          border-color: rgba(149,122,255,0.28);
          box-shadow: 0 0 24px rgba(103,65,255,0.13);
        }

        .weeklyLbRankRowPaid {
          border-color: rgba(34, 197, 94, 0.18);
        }

        .weeklyLbRankLeft {
          display: flex;
          align-items: center;
          gap: 12px;
          min-width: 0;
        }

        .weeklyLbRankNum {
          width: 46px;
          height: 46px;
          border-radius: 16px;
          display: grid;
          place-items: center;
          border: 1px solid rgba(255,255,255,0.14);
          background: rgba(0,0,0,0.22);
          font-weight: 1000;
          flex: 0 0 auto;
        }

        .weeklyLbAvatar {
          width: 44px;
          height: 44px;
          border-radius: 15px;
          overflow: hidden;
          border: 1px solid rgba(255,255,255,0.10);
          background: rgba(255,255,255,0.05);
          flex: 0 0 auto;
        }

        .weeklyLbAvatar img {
          width: 100%;
          height: 100%;
          object-fit: cover;
          display: block;
        }

        .weeklyLbPlayerMeta {
          min-width: 0;
        }

        .weeklyLbPlayerMeta strong,
        .weeklyLbPlayerMeta span {
          display: block;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .weeklyLbPlayerMeta strong {
          color: rgba(255,255,255,0.95);
          font-size: 14px;
          font-weight: 1000;
        }

        .weeklyLbPlayerMeta span {
          margin-top: 3px;
          color: rgba(255,255,255,0.56);
          font-size: 12px;
          font-weight: 800;
        }

        .weeklyLbRankRight {
          flex: 0 0 auto;
        }

        .weeklyLbRankRightStack {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 8px;
          flex-wrap: wrap;
        }

        .weeklyLbAmountPill {
          min-height: 38px;
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 0 12px;
          border-radius: 999px;
          border: 1px solid rgba(255,255,255,0.10);
          background: rgba(0,0,0,0.25);
        }

        .weeklyLbAmountPill span {
          font-size: 9px;
          font-weight: 950;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: rgba(255,255,255,0.46);
        }

        .weeklyLbAmountPill img {
          width: 18px;
          height: 18px;
          object-fit: contain;
          flex: 0 0 auto;
        }

        .weeklyLbAmountPill strong {
          font-weight: 1000;
          color: rgba(255,255,255,0.96);
          font-variant-numeric: tabular-nums;
        }

        .weeklyLbPayoutPill {
          border-color: rgba(34, 197, 94, 0.22);
          background: rgba(34, 197, 94, 0.08);
        }

        .weeklyLbPayoutPillEmpty {
          opacity: 0.55;
          border-color: rgba(255,255,255,0.08);
          background: rgba(0,0,0,0.18);
        }

        .weeklyLbEmpty {
          border-radius: 18px;
          border: 1px dashed rgba(255,255,255,0.14);
          background: rgba(255,255,255,0.035);
          padding: 18px;
          color: rgba(255,255,255,0.62);
          font-size: 13px;
          font-weight: 800;
          line-height: 1.5;
          text-align: center;
        }

        .weeklyLbEmpty code {
          color: #bae6fd;
          font-weight: 950;
        }

        .weeklyLbComingSoonOverlay {
          position: absolute;
          inset: 0;
          z-index: 5;
          display: grid;
          place-items: center;
          min-height: min(560px, calc(100vh - 120px));
          padding: 18px;
          pointer-events: auto;
        }

        .weeklyLbComingSoonCard {
          width: min(520px, 92vw);
          border-radius: 28px;
          border: 1px solid rgba(149, 122, 255, 0.26);
          background:
            radial-gradient(circle at 22% 0%, rgba(56,189,248,0.16), transparent 42%),
            linear-gradient(180deg, rgba(16,16,26,0.88), rgba(6,6,10,0.82));
          box-shadow:
            0 28px 90px rgba(0,0,0,0.62),
            0 0 80px rgba(103,65,255,0.20),
            inset 0 1px 0 rgba(255,255,255,0.08);
          padding: 26px;
          text-align: center;
          backdrop-filter: blur(18px);
          -webkit-backdrop-filter: blur(18px);
        }

        .weeklyLbComingSoonCard h2 {
          margin: 14px 0 8px;
          font-size: clamp(34px, 5vw, 62px);
          line-height: 0.95;
          letter-spacing: -0.06em;
          font-weight: 1000;
          text-shadow: 0 0 34px rgba(125,92,255,0.40);
        }

        .weeklyLbComingSoonCard p {
          margin: 0 auto;
          max-width: 390px;
          color: rgba(255,255,255,0.68);
          font-size: 14px;
          font-weight: 750;
          line-height: 1.55;
        }

        .weeklyLbAvatarButton {
          border: 0;
          padding: 0;
          cursor: pointer;
          appearance: none;
          -webkit-appearance: none;
        }

        .weeklyLbAvatarButton:disabled {
          cursor: default;
        }

        .weeklyLbAvatarButton:not(:disabled):hover {
          transform: translateY(-1px) scale(1.03);
          filter: brightness(1.08);
        }

        .weeklyLbAvatarButton:not(:disabled):active {
          transform: translateY(0) scale(0.98);
        }

        @keyframes weeklyLbPulse {
          0%, 100% { transform: scale(0.85); opacity: 0.65; }
          50% { transform: scale(1.18); opacity: 1; }
        }

        @media (max-width: 900px) {
          .weeklyLbPage {
            padding: 12px;
          }

          .weeklyLbShell {
            width: 100%;
          }

          .weeklyLbCard,
          .weeklyLbTableCard {
            padding: 14px;
          }

          .weeklyLbRewardsCard {
            padding-bottom: 12px;
          }

          .weeklyLbPodiumWrap {
            min-height: 240px;
          }

          .weeklyLbComingSoonOverlay {
            min-height: min(520px, calc(100vh - 92px));
            padding: 12px;
          }

          .weeklyLbComingSoonCard {
            border-radius: 22px;
            padding: 20px;
            width: min(460px, 94vw);
          }
        }

        @media (max-width: 560px) {

          .weeklyLbPage {
            padding: 10px;
            padding-bottom: calc(34px + env(safe-area-inset-bottom, 0px));
          }

          .weeklyLbRows {
            padding-bottom: 14px;
          }

          .weeklyLbTimerLooseBoxes {
            gap: 8px;
          }

          .weeklyLbTimerLooseBox {
            border-radius: 18px;
            padding: 14px 7px;
          }

          .weeklyLbTimerLooseBox strong {
            font-size: clamp(28px, 10vw, 40px);
          }

          .weeklyLbTimerLooseBox span {
            font-size: 9px;
            margin-top: 7px;
          }

          .weeklyLbCardHeader {
            margin-bottom: 10px;
            font-size: 10px;
          }

          .weeklyLbHeaderAmount {
            padding: 6px 9px;
          }

          .weeklyLbHeaderAmount img {
            width: 19px;
            height: 19px;
          }

          .weeklyLbPodiumWrap {
            grid-template-columns: 1fr 1fr 1fr;
            gap: 8px;
            min-height: 210px;
            padding: 22px 0 28px;
          }

          .weeklyLbPodiumColFirst {
            transform: translateY(-18px);
          }

          .weeklyLbPodiumColSecond,
          .weeklyLbPodiumColThird {
            transform: translateY(24px);
          }

          .weeklyLbPodiumUserCard {
            border-radius: 18px;
            padding: 11px 7px;
          }

          .weeklyLbPodiumAvatarWrapFirst {
            width: 62px;
            height: 62px;
          }

          .weeklyLbPodiumAvatarWrapSecond,
          .weeklyLbPodiumAvatarWrapThird {
            width: 52px;
            height: 52px;
          }

          .weeklyLbPodiumUserMeta strong {
            font-size: 12px;
          }

          .weeklyLbPodiumUserMeta small {
            font-size: 10px;
          }

          .weeklyLbPodiumPlaceLabel {
            height: 22px;
            padding: 0 8px;
            font-size: 10px;
          }

          .weeklyLbPodiumRewardValue {
            margin-bottom: 12px;
            gap: 5px;
            font-size: 12px;
          }

          .weeklyLbPodiumRewardValue img {
            width: 15px;
            height: 15px;
          }

          .weeklyLbTableHeader {
            align-items: flex-start;
            flex-direction: column;
            gap: 10px;
          }


          .weeklyLbRankRow {
            padding: 10px;
            border-radius: 16px;
            align-items: flex-start;
            flex-direction: column;
          }

          .weeklyLbRankLeft {
            gap: 9px;
            width: 100%;
          }

          .weeklyLbRankNum {
            width: 38px;
            height: 38px;
            border-radius: 13px;
            font-size: 12px;
          }

          .weeklyLbAvatar {
            width: 38px;
            height: 38px;
            border-radius: 13px;
          }

          .weeklyLbPlayerMeta strong {
            font-size: 12px;
          }

          .weeklyLbPlayerMeta span {
            font-size: 10px;
          }

          .weeklyLbRankRightStack {
            width: 100%;
            justify-content: flex-start;
          }

          .weeklyLbAmountPill {
            min-height: 34px;
            padding: 0 9px;
          }

          .weeklyLbAmountPill span {
            font-size: 8px;
          }

          .weeklyLbAmountPill img {
            width: 16px;
            height: 16px;
          }

          .weeklyLbAmountPill strong {
            font-size: 12px;
          }

          .weeklyLbComingSoonOverlay {
            align-items: start;
            padding-top: 72px;
            min-height: calc(100vh - 80px);
          }

          .weeklyLbComingSoonCard {
            width: 94vw;
            padding: 18px;
            border-radius: 20px;
          }

          .weeklyLbComingSoonCard h2 {
            font-size: clamp(32px, 12vw, 46px);
          }

          .weeklyLbComingSoonCard p {
            font-size: 13px;
            line-height: 1.45;
          }
        }

        @media (max-width: 380px) {
          .weeklyLbCard,
          .weeklyLbTableCard {
            padding: 12px;
          }

          .weeklyLbPodiumWrap {
            gap: 6px;
            min-height: 200px;
          }

          .weeklyLbPodiumColFirst {
            transform: translateY(-14px);
          }

          .weeklyLbPodiumColSecond,
          .weeklyLbPodiumColThird {
            transform: translateY(22px);
          }

          .weeklyLbPodiumAvatarWrapFirst {
            width: 56px;
            height: 56px;
          }

          .weeklyLbPodiumAvatarWrapSecond,
          .weeklyLbPodiumAvatarWrapThird {
            width: 46px;
            height: 46px;
          }
        }

        /* Level pills match chat; the avatar remains clipped to its own radius. */
        .weeklyLbAvatarButton.weeklyLbPodiumAvatarWrap,
        .weeklyLbAvatarButton.weeklyLbAvatar {
          position: relative;
          overflow: visible;
        }
        .weeklyLbAvatarButton.weeklyLbPodiumAvatarWrap > img,
        .weeklyLbAvatarButton.weeklyLbAvatar > img { border-radius: inherit; }
        .weeklyLbLevelPill {
          position: absolute; top: -8px; right: -8px; z-index: 5;
          display: inline-flex; align-items: center; justify-content: center;
          font-size: 9px; line-height: 14px; padding: 1px 6px;
          font-weight: 950; border-radius: 999px; white-space: nowrap;
          box-shadow: 0 4px 12px rgba(0,0,0,.45);
          backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
          pointer-events: none;
        }
        @media (max-width: 560px) {
          .weeklyLbLevelPill { top: -7px; right: -7px; font-size: 8px; padding: 0 5px; }
        }
        /* DRIPZ weekly podium: same sculpted liquid metal as the Jackpot tiles. */
        .weeklyLbRewardsCard {
          background-color: #11111c;
          background-image: linear-gradient(180deg, rgba(18,18,28,.78), rgba(8,8,12,.68));
          background-size: cover;
          background-position: center;
          background-repeat: no-repeat;
          backdrop-filter: none;
          -webkit-backdrop-filter: none;
        }
        .weeklyLbPodiumUserCardFirst { --weekly-accent: #facc15; --weekly-accent-soft: #facc1533; }
        .weeklyLbPodiumUserCardSecond { --weekly-accent: #60a5fa; --weekly-accent-soft: #60a5fa33; }
        .weeklyLbPodiumUserCardThird { --weekly-accent: #a855f7; --weekly-accent-soft: #a855f733; }
        .weeklyLbPodiumWrap { padding-top: 36px; padding-bottom: 40px; }
        .weeklyLbPodiumUserCard {
          position: relative;
          isolation: isolate;
          box-sizing: border-box;
          border: 2px solid var(--weekly-accent);
          border-radius: 14px;
          padding: 46px 10px 14px;
          background: radial-gradient(ellipse at 50% 12%, var(--weekly-accent-soft), transparent 65%), linear-gradient(112deg,#ffffff09,transparent 24%,transparent 75%,#ffffff08), linear-gradient(180deg,#151421,#080910 67%,#161221);
          box-shadow: inset 0 0 0 1px #ffffff70, inset 0 0 9px var(--weekly-accent), inset 0 -5px 0 #0009, 0 3px 0 #080710, 0 5px 0 var(--weekly-accent-soft), 0 0 12px var(--weekly-accent-soft);
        }
        .weeklyLbPodiumUserCard::before {
          content: ""; position: absolute; inset: 3px; border: 1px solid #ffffff38;
          border-radius: 10px; pointer-events: none; z-index: -1;
          background: linear-gradient(105deg,#ffffff18,transparent 12%,transparent 88%,#ffffff12);
        }
        .weeklyLbSignatureDrip {
          position: absolute; top: 0; left: 0; width: 100%; height: 36px;
          color: var(--weekly-accent); border-radius: 12px 12px 0 0;
          overflow: hidden; pointer-events: none; z-index: 1;
          filter: drop-shadow(0 3px 2px #000c) drop-shadow(0 0 4px var(--weekly-accent));
        }
        @media (min-width: 561px) {
          .weeklyLbPodiumWrap {
            grid-template-columns: minmax(0, 240px) minmax(0, 270px) minmax(0, 240px);
            justify-content: center;
            gap: clamp(12px, 2vw, 22px);
          }
        }
        .weeklyLbPodiumUserCard .weeklyLbPodiumAvatarWrap {
          border-radius: 50%;
          border-color: var(--weekly-accent);
          box-shadow: 0 0 0 1px #ffffff7a, 0 3px 0 #05040a, 0 0 12px var(--weekly-accent-soft);
        }
        .weeklyLbPodiumRewardValue {
          box-sizing: border-box;
          padding: 0;
          border: 0;
          border-radius: 0;
          background: none;
          box-shadow: none;
          text-shadow: 0 2px 5px #000, 0 0 12px var(--weekly-accent-soft);
        }
        @media (max-width: 560px) {
          .weeklyLbPage { background-attachment: scroll; }
          .weeklyLbPodiumWrap { padding-top: 28px; padding-bottom: 34px; }
          .weeklyLbPodiumUserCard { padding: 34px 5px 11px; border-radius: 12px; }
          .weeklyLbSignatureDrip { height: 27px; border-radius: 10px 10px 0 0; }
          .weeklyLbPodiumRewardValue { padding: 0; gap: 3px; }
        }

        /* USD estimate under each podium reward, using the shared price. */
        .weeklyLbPodiumRewardStack {
          display: flex; flex-direction: column; align-items: center;
          width: 100%; min-width: 0; gap: 3px; margin-bottom: 14px;
        }
        .weeklyLbPodiumRewardStack .weeklyLbPodiumRewardValue { margin-bottom: 0; }
        .weeklyLbPodiumRewardUsd {
          color: rgba(255,255,255,.72); font-size: 11px; font-weight: 800;
          line-height: 1.25; font-variant-numeric: tabular-nums;
          text-shadow: 0 2px 5px #000; max-width: 100%; overflow-wrap: anywhere;
        }
        @media (max-width: 560px) {
          .weeklyLbPodiumRewardStack { margin-bottom: 12px; gap: 2px; }
          .weeklyLbPodiumRewardUsd { font-size: 10px; }
        }
      `}</style>
    </main>
  );
}