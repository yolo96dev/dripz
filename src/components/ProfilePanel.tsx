import { createPortal } from "react-dom";
import { ReferralStatus } from "@/components/ReferralInvite";
import { referralsEnabled } from '@/solana/client';
import { readReferralStats,buildClaimReferral } from '@/solana/referrals';
"use client";

import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";


import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useChatModeration } from "@/lib/chatModeration";
import { StaffBadge, PersonalMutePanel } from "@/components/ChatModerationControls";
import GlassDropdown from "@/components/GlassDropdown";
import ResponsiblePlayPanel from "@/components/ResponsiblePlay";
import { playSound, unlockAudio } from "@/audio";
import { notify } from "@/notifications/index";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, type Connection } from "@solana/web3.js";
import { useDripzNetwork } from "@/components/navigation";
import { uploadProfileImage, ImageUploadError } from "@/lib/imageUpload";
import { asBig, buildProfile } from "@/solana/client";
import { account, playerKey, cachedRounds, invalidateRounds, sendChecked } from "@/solana/actions";
import { useDripzAuth } from "@/lib/DripzAuthProvider";
import { pendingSubmission, submissionInFlight, checkPendingSubmission, acknowledgePendingSubmission, SUBMISSION_EVENT, WalletContextChangedError, SubmissionUncertainError } from "@/solana/submissionRecovery";
import { safeProfileImage } from "@/lib/jackpotSafety";
import { readWithTimeout, validateProfileHistory } from "@/lib/profilePopupSafety";
import { secureServiceUrl, parseProfileMetadata, sameProfile, matchesMetadata, validStoredImage, canUseReferralSnapshot, validReferralTotals, parseReferralIndex, type StoredMetadata } from "@/lib/profilePanelSafety";
import { collectProfileRounds, summarizeProfileRounds, formatProfileSol, profileChartZoom, profileChartAxis } from "@/lib/playerProfileStats";
import type { ProfileRound, ProfileGame } from "@/lib/playerProfileStats";
import DripzImg from "@/assets/dripz.png";
import SolanaImg from "@/assets/solana.png";
import BgImg from "@/assets/bg.png";

function playProfileClick() {
  const started = performance.now();
  void unlockAudio().then(() => {
    if (performance.now() - started < 150) playSound("uiClick");
  });
}

type ProfileFeedback = "uiSuccess" | "uiError";

const LOGO = DripzImg as string;
const SOL = SolanaImg as string;
const BG = BgImg as string;
const XP_UNIT = 1_000_000n;
const LEVEL_BASE = 100n * XP_UNIT;
type Identity = { username: string; url: string; total: bigint; spent: bigint };
// Public metadata is persisted by the wallet-authenticated profile API.
type ProfileExtras = { banner: string; bio: string; showReferral: boolean };
const emptyExtras = (): ProfileExtras => ({ banner: "", bio: "", showReferral: false });
const REFERRAL_BPS = 30;
import { mainnetEdgeUrl } from "@/lib/mainnetEdge";
import { readOnlyMode } from "@/solana/deployment";
const PROFILE_API = readOnlyMode ? "" : mainnetEdgeUrl(import.meta.env.VITE_DRIPZ_PROFILE_API,"dripz-profile-mainnet");
function referralLink(username: string) {
  if (!validName(username)) return "";
  const url = new URL("/", window.location.origin);
  url.searchParams.set("ref", username.trim());
  return url.toString();
}
async function profileRequest(path:string,init?:RequestInit) {
  if(!PROFILE_API)throw Error("Configure VITE_DRIPZ_PROFILE_API to enable shared profiles.");
  const base=secureServiceUrl(PROFILE_API,import.meta.env.DEV);
  if(base.search)throw Error("Invalid profile API.");
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),12_000);
  try{
    const response=await fetch(`${PROFILE_API}${path}`,{...init,signal:controller.signal,credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",cache:"no-store"});
    const data=await response.json();
    if(!response.ok)throw Error(typeof data?.error==="string"?data.error:"Profile service unavailable.");
    return data;
  } finally { clearTimeout(timer); }
}
async function getMetadata(wallet:string):Promise<StoredMetadata|null>{
  const data=await profileRequest(`/profiles/${encodeURIComponent(wallet)}`);
  return parseProfileMetadata(data?.profile,wallet,validBio);
}
async function getIdentity(connection:Connection,publicKey:PublicKey):Promise<Identity>{
  const p=await readWithTimeout(account(connection,"core","player",playerKey(publicKey),true));
  if(p&&!p.wallet.equals(publicKey))throw Error("Player account mismatch.");
  const total=asBig(p?.lifetimeUsdMicros??0),spent=asBig(p?.spentXpMicros??0);
  if(total<0n||spent<0n||spent>total)throw Error("Invalid XP totals.");
  return {username:String(p?.username??"").trim(),url:String(p?.url??"").trim(),total,spent};
}
function validBio(value: string) {
  // Plain text only; the referral URL is generated separately, never user-supplied.
  const normalized = value.normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "");
  return value.length <= 240 && !/(?:[a-z][a-z0-9+.-]*\s*:|www\s*\.|[\p{L}\p{N}-]+\s*[.。｡．]\s*[\p{L}]{2,}|@|[<>])/iu.test(normalized);
}
// Keep the existing API contract: bio is plain text and showReferral is derived
// from the player's own exact, registered referral URL typed into the editor.
function parseBio(value: string, ownLink: string) {
  const parts = value.split(/(\s+)/);
  let showReferral = false;
  const bio = parts.filter(part => {
    if (ownLink && part === ownLink) { showReferral = true; return false; }
    return true;
  }).join("").trim();
  return { bio, showReferral, valid: validBio(bio) };
}
function displayBio(bio: string, showReferral: boolean, username: string) {
  const link = referralLink(username);
  return showReferral && link ? [bio, link].filter(Boolean).join("\n") : bio;
}
type GameResult = { status: "loading" | "ready" | "error"; rows: ProfileRound[] };
type Game = Exclude<ProfileGame, "all">;
type Summary = ReturnType<typeof summarizeProfileRounds>;
const emptyGame = (): GameResult => ({ status: "loading", rows: [] });
// Only expose known, user-facing failures; raw RPC/API errors may contain credentials.
function profileErrorMessage(e: unknown, fallback: string): string {
  const message = e instanceof Error ? e.message : String(e);
  if (/user (?:rejected|declined)|wallet (?:approval|signature).*(?:reject|declin|cancel)|cancelled by user|canceled by user|denied by user|4001/i.test(message)) return "Wallet approval cancelled or rejected.";
  if (/username already taken|username.*already.*(reserved|in use)|UsernameTaken/i.test(message)) return "Username already taken. Choose another username.";
  if (/insufficient (funds|lamports|balance)/i.test(message)) return "Insufficient SOL to complete the profile update.";
  if (message === "Username availability could not be verified.") return message;
  return fallback;
}
const levelColor = (l: number) => l >= 66 ? "#ef4444" : l >= 41 ? "#f59e0b" : l >= 26 ? "#3b82f6" : l >= 10 ? "#22c55e" : "#9ca3af";
function rgba(hex: string, alpha: number) {
  return `rgba(${parseInt(hex.slice(1,3),16)},${parseInt(hex.slice(3,5),16)},${parseInt(hex.slice(5,7),16)},${alpha})`;
}
function xpText(value: bigint) {
  return `${(value / XP_UNIT).toLocaleString()}.${((value % XP_UNIT) / 1000n).toString().padStart(3,"0")}`;
}
// Same v9 lifetime-XP curve as the shared popup and solana/actions.ts.
function levelProgress(total: bigint) {
  let level = 1;
  while (level < 100 && total >= LEVEL_BASE * BigInt(level) ** 2n) level++;
  const floor = LEVEL_BASE * BigInt(level - 1) ** 2n;
  const next = LEVEL_BASE * BigInt(level) ** 2n;
  return { level, remaining: level === 100 ? 0n : next - total,
    percent: level === 100 ? 100 : Number((total - floor) * 10000n / (next - floor)) / 100 };
}
function safeAvatar(url:string){return safeProfileImage(url)||LOGO;}
function validUrl(url:string){return validStoredImage(url,safeProfileImage);}
function validName(name:string){return /^[a-zA-Z0-9_-]{2,24}$/.test(name.trim());}
function friendlyName(name:string){return validName(name)?name.trim():"Player";}
function SolValue({ value, signed = false }: { value: bigint; signed?: boolean }) {
  return <span className="dpf-sol" style={{ color: signed ? value < 0n ? "#f87171" : value > 0n ? "#36d399" : undefined : undefined }}><img src={SOL} alt="SOL" draggable={false}/><span>{formatProfileSol(value,signed)}</span></span>;
}

// Use the exact same window and right-hand scale helpers as PlayerProfilePopup.
// Resize the SVG in CSS pixels, rather than stretching its labels on a desktop.
function PerformanceChart({ stats }: { stats: Summary }) {
  const [visible,setVisible] = useState(30);
  const [selected,setSelected] = useState<number | null>(null);
  const [width,setWidth] = useState(640);
  const shell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = shell.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(160,Math.round(el.clientWidth)));
    measure();
    if (typeof ResizeObserver === "undefined") { window.addEventListener("resize",measure); return () => window.removeEventListener("resize",measure); }
    const observer = new ResizeObserver(measure); observer.observe(el); return () => observer.disconnect();
  },[]);
  const view = useMemo(()=>profileChartZoom(stats.sorted,visible),[stats.sorted,visible]);
  const axis = useMemo(()=>profileChartAxis(view.values),[view.values]);
  if(!view.rounds.length||!view.values.length||axis.max<=axis.min)return null;
  const height = width < 480 ? 206 : 270;
  const label = (n: bigint) => (n/1_000_000_000n).toString();
  const left = 8, top = 13, bottom = height-13;
  const right = Math.max(left+30,width-Math.max(43,...axis.ticks.map(n=>label(n).length*7+14)));
  const x = (i: number) => left+(right-left)*i/Math.max(1,view.values.length-1);
  const y = (n: bigint) => top+Number((axis.max-n)*1_000_000n/(axis.max-axis.min))/1_000_000*(bottom-top);
  const points = view.values.map((n,i)=>`${x(i).toFixed(2)},${y(n).toFixed(2)}`).join(" ");
  const last = view.values.length-1;
  const active = selected === null ? null : Math.min(last,Math.max(0,selected));
  const activeRound = active !== null && active > 0 ? view.rounds[active-1] : null;
  const color = view.net >= 0n ? "#36d399" : "#f87171";
  const zoom = (n: number | null) => { if(n !== null) {playProfileClick();setVisible(n);setSelected(null);} };
  const date = (at: number) => new Date(at).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});
  return <div className="dpf-chart">
    <div className="dpf-chart-head"><div><h3>Profit &amp; Loss</h3><span className="dpf-muted">{view.count === stats.count ? `${view.count.toLocaleString()} available rounds` : `Last ${view.count.toLocaleString()} rounds`}</span></div><div className="dpf-chart-actions"><SolValue value={view.net} signed/><div className="dpf-zoom" role="group" aria-label="Chart zoom"><button type="button" aria-label="Zoom out" disabled={view.zoomOutCount===null} onClick={()=>zoom(view.zoomOutCount)}>−</button><button type="button" aria-label="Zoom in" disabled={view.zoomInCount===null} onClick={()=>zoom(view.zoomInCount)}>+</button></div></div></div>
    <div className="dpf-plot-shell" ref={shell}>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="img" tabIndex={0} aria-label={`Profit and loss in SOL, ${view.count} rounds, starts at zero. Use arrow keys to inspect a round.`}
        onKeyDown={e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();setSelected(i=>Math.max(0,Math.min(last,(i??last)+(e.key==="ArrowLeft"?-1:1))));}else if(e.key==="Escape")setSelected(null);}}
        onPointerMove={e=>{if(e.pointerType!=="mouse")return;const rect=e.currentTarget.getBoundingClientRect();setSelected(Math.max(0,Math.min(last,Math.round(((e.clientX-rect.left)*width/Math.max(1,rect.width)-left)/(right-left)*last))));}}
        onPointerDown={e=>{const rect=e.currentTarget.getBoundingClientRect();setSelected(Math.max(0,Math.min(last,Math.round(((e.clientX-rect.left)*width/Math.max(1,rect.width)-left)/(right-left)*last))));}}
        onPointerLeave={()=>setSelected(null)}>
        {axis.ticks.map(n=><g key={n.toString()}><line x1={left} x2={right} y1={y(n)} y2={y(n)} stroke={n===0n?"rgba(148,163,184,.44)":"rgba(148,163,184,.13)"} strokeDasharray={n===0n?"3 4":undefined}/><text x={right+8} y={y(n)} dominantBaseline="middle" fontSize="11" fill={n===0n?"#d1d5db":"#94a3b8"}>{label(n)}</text></g>)}
        <polygon points={`${left},${y(0n)} ${points} ${x(last)},${y(0n)}`} fill={color} opacity=".10"/>
        <polyline points={points} fill="none" stroke={color} strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
        <circle cx={x(last)} cy={y(view.net)} r="3.2" fill={color}/>
        {active!==null&&<g><line x1={x(active)} x2={x(active)} y1={top} y2={bottom} stroke="#94a3b8" strokeDasharray="3 4"/><circle cx={x(active)} cy={y(view.values[active])} r="4" fill={color} stroke="#e2e8f0" strokeWidth="1.5"/></g>}
      </svg>
    </div>
    <div className="dpf-dates"><span>{date(view.rounds[0].at)}</span><span>{date(view.rounds[view.rounds.length-1].at)}</span></div>
    {activeRound&&active!==null?<div className="dpf-inspect"><span>{activeRound.game==="jackpot"?"Jackpot":"Coinflip"} · Round {view.start+active} · {date(activeRound.at)}</span><span>Result <SolValue value={activeRound.payout-activeRound.wager} signed/></span><span>Window PnL <SolValue value={view.values[active]} signed/></span></div>:active===0?<div className="dpf-inspect"><span>Start of selected window · 0.00 SOL</span></div>:null}
  </div>;
}

type Session={wallet:string;verified:boolean;connection:Connection;adapter:unknown;network:unknown;id:number};
let profileScopeId=0;
export default function ProfilePanel() {
  const {network}=useDripzNetwork();
  const {connection}=useConnection();
  const {publicKey,connected,sendTransaction,signMessage,wallet:adapter}=useWallet();
  const auth=useDripzAuth();
  const address=connected&&publicKey?publicKey.toBase58():"";
  const scopeRef=useRef<Session|null>(null);
  const known=scopeRef.current;
  if(!known||known.wallet!==address||known.verified!==auth.verified||known.connection!==connection||known.adapter!==adapter?.adapter||known.network!==network)scopeRef.current={wallet:address,verified:auth.verified,connection,adapter:adapter?.adapter,network,id:++profileScopeId};
  const scope=scopeRef.current!;
  if(!connected||!publicKey)return <div className="dpf-page" data-dripz-weather-region="page" style={{"--dpf-bg":`url(${BG})`} as CSSProperties}><style>{CSS}</style><SeasonalBackdrop/><main className="dpf-shell" data-dripz-weather-content><section data-dripz-weather-surface="profile-empty" className="dpf-card dpf-empty">Connect your Solana wallet to view your profile.</section></main></div>;
  return <ProfileDashboard key={`${network}:${scope.id}`} connection={connection} publicKey={publicKey} verified={auth.verified} isCurrent={()=>scopeRef.current===scope} sendTransaction={sendTransaction} signMessage={signMessage}/>;
}
function ProfileDashboard({connection,publicKey,verified,isCurrent,sendTransaction,signMessage}:{
  connection:Connection;publicKey:PublicKey;verified:boolean;isCurrent:()=>boolean;sendTransaction:ReturnType<typeof useWallet>["sendTransaction"];signMessage:ReturnType<typeof useWallet>["signMessage"];
}) {
  const wallet=publicKey.toBase58();
  const moderation=useChatModeration();
  const live=useRef(false);
  useLayoutEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  const current=()=>live.current&&isCurrent();
  const canWrite=()=>current()&&verified;
  const busy=useRef(false);
  const [saving,setSaving]=useState(false);
  const [uploading,setUploading]=useState(false);
  const [recovering,setRecovering]=useState(false);
  const [,submissionRevision]=useState(0);
  useEffect(()=>{
    const update=()=>submissionRevision(n=>n+1);
    window.addEventListener(SUBMISSION_EVENT,update);window.addEventListener("storage",update);
    return()=>{window.removeEventListener(SUBMISSION_EVENT,update);window.removeEventListener("storage",update);};
  },[]);
  const pending=pendingSubmission(wallet);
  const sending=submissionInFlight(wallet);
  const blockedBySubmission=!!pending||sending;
  function guard(){
    if(!canWrite())throw new WalletContextChangedError("Wallet changed. Sign in again.");
  }
  const guardedWalletSend:typeof sendTransaction=(tx,rpc,options)=>{
    guard();if(rpc!==connection)throw new WalletContextChangedError("RPC changed. Reopen your profile.");
    return sendTransaction(tx,rpc,options);
  };
  const pendingFeedback=useRef<{sound:ProfileFeedback;at:number}[]>([]);
  function feedback(sound:ProfileFeedback){
    if(!current())return;
    if(document.hidden){pendingFeedback.current.push({sound,at:Date.now()});if(pendingFeedback.current.length>5)pendingFeedback.current.shift();}
    else playSound(sound);
  }
  function reportEditError(message:string){if(current()){notify.error(message);feedback("uiError");}}
  function reportSuccess(message:string){if(current()){notify.success(message);feedback("uiSuccess");}}
  useEffect(()=>{
    const flush=()=>{if(document.hidden||!current())return;for(const item of pendingFeedback.current.splice(0))if(Date.now()-item.at<30_000)playSound(item.sound);};
    document.addEventListener("visibilitychange",flush);
    return()=>{document.removeEventListener("visibilitychange",flush);pendingFeedback.current=[];};
  },[]);
  const [profilePopup,setProfilePopup]=useState<"referrals"|"muted"|"responsible"|"">("");
  const closeProfilePopup=()=>setProfilePopup("");
  const hubRef=useRef<HTMLDivElement>(null),hubTrigger=useRef<HTMLDivElement>(null);
  const hubOpen=!!profilePopup;
  const profileOptions=()=> <div className="dpf-v3-switch">
    <GlassDropdown label="Player Hub" value={profilePopup} placeholder="Player Hub" triggerIcon="bi bi-sliders" width={280}
      className="dpf-glass-switch" options={[
        {value:"referrals",icon:"bi bi-gift",label:"Referral rewards"},
        {value:"muted",icon:"bi bi-person-slash",label:"Muted players"},
        {value:"responsible",icon:"bi bi-shield-check",label:"Responsible Play"}
      ]} onChange={value=>{playProfileClick();if(value==="referrals"||value==="muted"||value==="responsible")setProfilePopup(value);}}/>
  </div>;
  useEffect(()=>{
    if(!hubOpen)return;
    const body=document.body,old=body.style.overflow;
    body.style.overflow="hidden";
    const frame=requestAnimationFrame(()=>hubRef.current?.focus({preventScroll:true}));
    const escape=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!e.defaultPrevented&&!document.querySelector(".dripz-glass-menu"))closeProfilePopup();};
    window.addEventListener("keydown",escape);
    return()=>{
      cancelAnimationFrame(frame);window.removeEventListener("keydown",escape);
      if(body.style.overflow==="hidden")body.style.overflow=old;
      requestAnimationFrame(()=>{if(current())hubTrigger.current?.querySelector("button")?.focus({preventScroll:true});});
    };
  },[hubOpen]);

  const [refStats,setRefStats]=useState<Awaited<ReturnType<typeof readReferralStats>>|null>(null);
  const [refError,setRefError]=useState("");
  const [refBusy,setRefBusy]=useState(false);
  const [refLoading,setRefLoading]=useState(false);
  const [refRefresh,setRefRefresh]=useState(0);
  const [refCount,setRefCount]=useState<number|null>(null);
  const [refIndexedAt,setRefIndexedAt]=useState("");
  const refAt=useRef(0),manualRefRefresh=useRef(false);
  const refVisible=profilePopup==="referrals";
  const refRequest=useRef<Promise<Awaited<ReturnType<typeof readReferralStats>>>|null>(null);
  function readRef(){
    if(refRequest.current)return refRequest.current;
    const request=readWithTimeout(readReferralStats(connection,publicKey));
    refRequest.current=request;
    const clear=()=>{if(refRequest.current===request)refRequest.current=null;};
    void request.then(clear,clear);return request;
  }
  useEffect(()=>{
    const api=mainnetEdgeUrl(import.meta.env.VITE_DRIPZ_REFERRAL_INDEX_API,"dripz-referral-index-mainnet");
    if(!refVisible||!referralsEnabled||!api)return;
    const abort=new AbortController();
    const timeout=setTimeout(()=>abort.abort(),12_000);
    setRefCount(null);setRefIndexedAt("");
    void(async()=>{
      try{
        const url=secureServiceUrl(api,import.meta.env.DEV);url.searchParams.set("wallet",wallet);
        const res=await fetch(url,{signal:abort.signal,credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",cache:"no-store"});
        if(!res.ok)throw Error("Index unavailable");
        const v=parseReferralIndex(await res.json(),wallet);
        if(!abort.signal.aborted&&current()){setRefCount(v.count);setRefIndexedAt(v.indexedAt);}
      }catch{/* An unavailable count is not zero. */}
      finally{clearTimeout(timeout);}
    })();
    return()=>{clearTimeout(timeout);abort.abort();};
  },[refVisible,refRefresh,wallet]);
  useEffect(()=>{
    if(!refVisible||!referralsEnabled){manualRefRefresh.current=false;setRefLoading(false);return;}
    // Reuse a recent snapshot when switching Player Hub tabs.
    if(!manualRefRefresh.current&&refStats&&canUseReferralSnapshot(refAt.current,Date.now())){setRefLoading(false);return;}
    let active=true;setRefLoading(true);
    void readRef().then(v=>{
      if(!active||!current())return;
      if(!validReferralTotals(v))throw Error("Invalid referral totals");
      refAt.current=Date.now();setRefStats(v);setRefError("");
      if(manualRefRefresh.current)reportSuccess("Referral balances refreshed.");
    }).catch(()=>{
      if(!active||!current())return;
      refAt.current=0;setRefStats(null);setRefError("Unable to load referral balances. Please try again.");
      if(manualRefRefresh.current)reportEditError("Unable to load referral balances. Please try again.");
    }).finally(()=>{if(active&&current()){manualRefRefresh.current=false;setRefLoading(false);}});
    return()=>{active=false;};
  },[refVisible,connection,wallet,refRefresh]);
  function refreshReferral(){
    if(!current()||busy.current||refLoading||manualRefRefresh.current||!referralsEnabled)return;
    playProfileClick();refAt.current=0;manualRefRefresh.current=true;setRefLoading(true);setRefRefresh(n=>n+1);
  }
  async function claimReferral(){
    if(!canWrite()||busy.current||refLoading||!referralsEnabled||pendingSubmission(wallet)||submissionInFlight(wallet))return;
    playProfileClick();
    if(!refStats||!canUseReferralSnapshot(refAt.current,Date.now())){reportEditError("Refresh referral balances before claiming.");return;}
    if(refStats.available<=0n){reportEditError("No referral rewards available to claim.");return;}
    busy.current=true;setRefBusy(true);setRefError("");
    try{
      const tx=await buildClaimReferral(connection,publicKey);guard();
      await sendChecked(connection,publicKey,tx,guardedWalletSend);
      if(current())reportSuccess("Referral rewards successfully claimed!");
    }catch(e){
      if(current()){
        const message=e instanceof SubmissionUncertainError||pendingSubmission(wallet)
          ?"Claim status is uncertain. Check the transaction status before retrying."
          :profileErrorMessage(e,"Claim could not be confirmed. Refresh your balance before retrying.");
        setRefError(message);reportEditError(message);
      }
    }finally{
      busy.current=false;
      if(current()){refAt.current=0;setRefStats(null);setRefRefresh(n=>n+1);setRefBusy(false);}
    }
  }

  const [savedExtras,setSavedExtras]=useState<ProfileExtras>(emptyExtras);
  const [extras,setExtras]=useState<ProfileExtras>(emptyExtras);
  const [registeredName,setRegisteredName]=useState("");
  const [metadataStatus,setMetadataStatus]=useState<"loading"|"ready"|"error">("loading");
  const [hasMetadata,setHasMetadata]=useState(false);
  const [identity,setIdentity]=useState<Identity|null>(null);
  const [identityStatus,setIdentityStatus]=useState<"loading"|"ready"|"error">("loading");
  const [name,setName]=useState("");
  const [url,setUrl]=useState("");
  const [editing,setEditing]=useState(false);
  const [games,setGames]=useState<Record<Game,GameResult>>(()=>({jackpot:emptyGame(),coinflip:emptyGame()}));
  const [filter,setFilter]=useState<ProfileGame>("all");
  const [retrying,setRetrying]=useState(false);
  const loadLock=useRef(false);
  const link=referralLink(registeredName);
  const publicLink=metadataStatus==="ready"&&identityStatus==="ready"&&registeredName===identity?.username?link:"";
  const identityDirty=identity!==null&&(name.trim()!==identity.username||url!==identity.url);
  const extrasDirty=extras.banner!==savedExtras.banner||extras.bio!==savedExtras.bio||extras.showReferral!==savedExtras.showReferral;
  const dirty=identityDirty||extrasDirty||(metadataStatus==="ready"&&identity!==null&&(!hasMetadata||registeredName!==identity.username));
  const drafts=useRef({identityDirty,extrasDirty});drafts.current={identityDirty,extrasDirty};
  function applyIdentity(next:Identity,keepDraft:boolean){
    setIdentity(next);setIdentityStatus("ready");
    if(!keepDraft){setName(next.username);setUrl(next.url);}
  }
  function applyMetadata(record:StoredMetadata|null,keepDraft:boolean){
    const next=record?{...record.extras,bio:displayBio(record.extras.bio,record.extras.showReferral,record.username)}:emptyExtras();
    setSavedExtras(next);if(!keepDraft)setExtras(next);
    setRegisteredName(record?.username??"");setHasMetadata(!!record);setMetadataStatus("ready");
  }
  const generation=useRef({identity:0,metadata:0,coinflip:0,jackpot:0});
  const readingIdentity=useRef(false),readingMetadata=useRef(false);
  async function readIdentity(preserve=true){
    const version=++generation.current.identity;readingIdentity.current=true;setIdentityStatus("loading");
    try{
      const next=await getIdentity(connection,publicKey);
      if(current()&&generation.current.identity===version)applyIdentity(next,preserve&&drafts.current.identityDirty);
      return true;
    }catch{if(current()&&generation.current.identity===version)setIdentityStatus("error");return false;}
    finally{if(generation.current.identity===version)readingIdentity.current=false;}
  }
  async function readMetadata(preserve=true){
    const version=++generation.current.metadata;readingMetadata.current=true;setMetadataStatus("loading");
    try{
      const data=await getMetadata(wallet);
      if(current()&&generation.current.metadata===version)applyMetadata(data,preserve&&drafts.current.extrasDirty);
      return true;
    }catch{if(current()&&generation.current.metadata===version)setMetadataStatus("error");return false;}
    finally{if(generation.current.metadata===version)readingMetadata.current=false;}
  }
  async function readGame(game:Game,kind:number,force=false){
    const version=++generation.current[game];setGames(old=>({...old,[game]:emptyGame()}));
    try{
      if(force)invalidateRounds(connection,kind);
      const rows=validateProfileHistory(collectProfileRounds(await readWithTimeout(cachedRounds(connection,kind),25_000),wallet,game),game);
      if(current()&&generation.current[game]===version)setGames(old=>({...old,[game]:{status:"ready",rows}}));
      return true;
    }catch{if(current()&&generation.current[game]===version)setGames(old=>({...old,[game]:{status:"error",rows:[]}}));return false;}
  }
  useEffect(()=>{
    void Promise.all([readMetadata(false),readIdentity(false),readGame("coinflip",0),readGame("jackpot",1)]);
    let identityTimer:number|undefined,metadataTimer:number|undefined;
    const changed=(event:Event)=>{
      if((event as CustomEvent).detail?.accountId!==wallet||busy.current||!current())return;
      if(identityTimer!==undefined)clearTimeout(identityTimer);
      const run=()=>{if(!current()||busy.current)return;if(readingIdentity.current){identityTimer=window.setTimeout(run,700);return;}void readIdentity();};
      identityTimer=window.setTimeout(run,500);
    };
    const extrasChanged=(event:Event)=>{
      if((event as CustomEvent).detail?.accountId!==wallet||busy.current||!current())return;
      if(metadataTimer!==undefined)clearTimeout(metadataTimer);
      const run=()=>{if(!current()||busy.current)return;if(readingMetadata.current){metadataTimer=window.setTimeout(run,700);return;}void readMetadata();};
      metadataTimer=window.setTimeout(run,500);
    };
    window.addEventListener("dripz-profile-updated",changed);
    window.addEventListener("dripz-profile-extras-updated",extrasChanged);
    return()=>{
      for(const key of Object.keys(generation.current) as (keyof typeof generation.current)[])generation.current[key]++;
      clearTimeout(identityTimer);clearTimeout(metadataTimer);
      window.removeEventListener("dripz-profile-updated",changed);window.removeEventListener("dripz-profile-extras-updated",extrasChanged);
    };
  },[]);
  async function retryData(){
    if(!current()||busy.current||loadLock.current)return;
    loadLock.current=true;setRetrying(true);playProfileClick();
    try{
      const tasks:Promise<boolean>[]=[];
      if(identityStatus==="error")tasks.push(readIdentity());
      if(metadataStatus==="error")tasks.push(readMetadata());
      if(games.coinflip.status==="error")tasks.push(readGame("coinflip",0,true));
      if(games.jackpot.status==="error")tasks.push(readGame("jackpot",1,true));
      const result=await Promise.all(tasks);if(current()){if(result.every(Boolean))reportSuccess("Profile data refreshed.");else reportEditError("Some profile data is still unavailable. Please retry.");}
    }finally{loadLock.current=false;if(current())setRetrying(false);}
  }
  async function copyReferral(){
    if(!publicLink||!current())return;
    playProfileClick();
    try{await navigator.clipboard.writeText(publicLink);reportSuccess("Referral link copied.");}
    catch{reportEditError("Could not copy referral link.");}
  }
  const selected=filter==="all"?[games.coinflip,games.jackpot]:[games[filter]];
  const loading=selected.some(g=>g.status==="loading"),unavailable=selected.some(g=>g.status==="error");
  const stats=useMemo(()=>summarizeProfileRounds(filter==="all"?[...games.coinflip.rows,...games.jackpot.rows]:games[filter].rows),[games,filter]);
  const progression=useMemo(()=>identity?levelProgress(identity.total):null,[identity]);
  const level=identityStatus==="ready"?progression?.level:null;
  const accent=levelColor(level??1);
  const locked=!verified||identityStatus!=="ready"||metadataStatus!=="ready"||saving||uploading||refBusy||recovering||blockedBySubmission;
  function discard(){if(!identity||busy.current)return;playProfileClick();setName(identity.username);setUrl(identity.url);setExtras(savedExtras);setEditing(false);}
  async function upload(file:File|undefined,target:"avatar"|"banner"="avatar"){
    if(!file||locked||busy.current||!canWrite()||pendingSubmission(wallet)||submissionInFlight(wallet))return;
    if(!["image/jpeg","image/png","image/webp","image/gif"].includes(file.type)||file.size<1||file.size>5*1024*1024){reportEditError("Choose a JPG, PNG, WebP or GIF image up to 5 MB.");return;}
    busy.current=true;setUploading(true);
    try{
      const next=await uploadProfileImage(file,target,wallet,canWrite);
      guard();
      if(!validUrl(next))throw Error("Invalid uploaded image URL.");
      if(target==="banner")setExtras(old=>({...old,banner:next}));else setUrl(next);
      reportSuccess(target==="banner"?"Banner uploaded. Save changes to apply it.":"Photo uploaded. Save changes to apply it.");
    }catch(e){if(current())reportEditError(e instanceof ImageUploadError?e.message:profileErrorMessage(e,"Image upload failed. Please try again."));}
    finally{busy.current=false;if(current())setUploading(false);}
  }
  async function recoverSubmission(manual=false){
    if(!canWrite()||busy.current||submissionInFlight(wallet))return;
    busy.current=true;setRecovering(true);
    try{
      const previous=pendingSubmission(wallet);
      const status=await readWithTimeout(checkPendingSubmission(connection,wallet));
      guard();
      if(status==="pending"){
        if(!manual||!previous||previous.signature){reportEditError("Transaction status is still unknown. Review wallet history.");return;}
        const latest=pendingSubmission(wallet);
        if(!latest||latest.at!==previous.at||latest.signature!==null||submissionInFlight(wallet))return;
        if(!window.confirm("Only clear this local review marker after checking wallet history and confirming no transaction was submitted. This cannot cancel an on-chain transaction. Continue?"))return;
        guard();
        if(submissionInFlight(wallet)||pendingSubmission(wallet)?.at!==previous.at||pendingSubmission(wallet)?.signature!==null)return;
        acknowledgePendingSubmission(wallet);
      }
      const results=await Promise.all([readIdentity(),readMetadata()]);
      if(current()){
        refAt.current=0;setRefStats(null);setRefRefresh(n=>n+1);
        if(results.every(Boolean))reportSuccess("Transaction reviewed. Check your profile and balances before continuing.");
        else reportEditError("Transaction reviewed, but some profile data could not be refreshed. Retry profile data.");
      }
    }catch{if(current()){setIdentityStatus("error");refAt.current=0;setRefStats(null);reportEditError("Could not check transaction status. Try again.");}}
    finally{busy.current=false;if(current())setRecovering(false);}
  }
  async function save(){
    if(!dirty||locked||busy.current||!canWrite()||pendingSubmission(wallet)||submissionInFlight(wallet)||!identity)return;
    playProfileClick();
    const clean=name.trim();
    if(!validName(clean)){reportEditError("Username: 2–24 letters, numbers, underscores or hyphens.");return;}
    if(identityDirty&&!validUrl(url)){reportEditError("Choose a profile image using Edit photo before saving.");return;}
    if(!validStoredImage(extras.banner,safeProfileImage,true)){reportEditError("Choose a supported banner image before saving.");return;}
    const parsedBio=parseBio(extras.bio,link);
    if(!parsedBio.valid){reportEditError("Bio must be up to 240 characters of text. Only your own registered DRIPZ referral link is allowed.");return;}
    if(!signMessage){reportEditError("Wallet message signing is required.");return;}
    busy.current=true;setSaving(true);
    let chainUpdated=false,chainAttempted=false,postAttempted=false;
    const next:ProfileExtras={banner:extras.banner,bio:parsedBio.bio,showReferral:parsedBio.showReferral};
    try{
      // Treat the chain's identity as authoritative. If another tab changed it,
      // keep the user's draft but do not overwrite that newer profile blindly.
      const latest=await getIdentity(connection,publicKey);guard();
      if(!sameProfile(latest,identity)){applyIdentity(latest,identityDirty);reportEditError("Your on-chain profile changed. Review your edits before saving again.");return;}
      setIdentity(latest);
      if(clean!==registeredName||!hasMetadata){
        const availability=await profileRequest(`/referrals/${encodeURIComponent(clean)}`);guard();
        if(!availability||typeof availability!=="object"||!("referrer" in availability))throw Error("Username availability could not be verified.");
        if(availability.referrer&&availability.referrer.wallet!==wallet)throw Error("Username already taken. Choose another username.");
      }
      if(identityDirty){
        const {tx}=await buildProfile(connection,publicKey,clean,url);guard();
        chainAttempted=true;
        await sendChecked(connection,publicKey,tx,guardedWalletSend);
        chainUpdated=true;guard();
        applyIdentity({...latest,username:clean,url},false);
        window.dispatchEvent(new CustomEvent("dripz-profile-updated",{detail:{accountId:wallet,username:clean,pfp_url:url,updated_at_ms:String(Date.now())}}));
      }
      guard();
      const payload=JSON.stringify({action:"dripz-profile-mainnet-v1",network:"mainnet-beta",wallet,username:clean,...next,issuedAt:Date.now(),nonce:crypto.randomUUID()});
      const signature=await signMessage(new TextEncoder().encode(payload));guard();
      if(signature.length!==64)throw Error("Invalid wallet signature.");
      postAttempted=true;
      const result=await profileRequest("/profiles",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({payload,signature:Array.from(signature)})});
      guard();if(result?.ok!==true)throw Error("Profile save not confirmed.");
      completeSave(clean,next);
    }catch(e){
      if(!current())return;
      if(postAttempted){
        // A lost response is not a reason to repeat a signed save. Read once
        // to reconcile whether that exact shared profile is already stored.
        try{
          const stored=await getMetadata(wallet);guard();
          if(matchesMetadata(stored,clean,next)){completeSave(clean,next);return;}
          applyMetadata(stored,true);
        }catch{if(current())setMetadataStatus("error");}
      }
      if(!current())return;
      if(e instanceof SubmissionUncertainError||pendingSubmission(wallet))reportEditError("Profile transaction status is uncertain. Check transaction status before retrying.");
      else if(chainUpdated)reportEditError("On-chain profile saved. Shared profile still needs saving. Retry once the username is finalized.");
      else reportEditError(profileErrorMessage(e,chainAttempted?"Could not confirm profile transaction. Check wallet history before retrying.":"Profile save failed. Please try again."));
    }finally{busy.current=false;if(current())setSaving(false);}
  }
  function completeSave(username:string,next:ProfileExtras){
    if(!canWrite())return;
    applyMetadata({username,extras:next},false);
    window.dispatchEvent(new CustomEvent("dripz-profile-extras-updated",{detail:{accountId:wallet,banner_url:next.banner,bio:next.bio,show_referral:next.showReferral,referral_url:next.showReferral?referralLink(username):""}}));
    setEditing(false);reportSuccess("Profile saved successfully.");
  }
  return <div className="dpf-page" data-dripz-weather-region="page" style={{"--dpf-bg":`url(${BG})`,"--dpf-accent":accent,"--dpf-glow":rgba(accent,.22),"--dpf-border":rgba(accent,.35)} as CSSProperties}>
    <style>{CSS}</style><SeasonalBackdrop /><main className="dpf-shell" data-dripz-weather-content>
      <section data-dripz-weather-surface="profile-hero" className="dpf-hero dpf-card" aria-label="Your profile">
        <div className="dpf-banner-wrap"><div className="dpf-banner">
          {safeProfileImage(extras.banner)&&<img src={safeProfileImage(extras.banner)} alt="Profile banner" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.style.visibility="hidden";}} key={extras.banner}/>}
          <div className="dpf-banner-actions"><label className="dpf-photo" aria-disabled={locked}>{uploading?"Uploading…":"Edit banner"}<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" disabled={locked} onClick={playProfileClick} onChange={e=>{const file=e.target.files?.[0];e.target.value="";void upload(file,"banner");}}/></label></div>
        </div>
        <div className="dpf-hero-main"><div className="dpf-avatar-group"><div className="dpf-avatar-ring"><img key={url} src={safeAvatar(url)} alt="Profile picture" referrerPolicy="no-referrer" onError={e=>{if(e.currentTarget.getAttribute("src")!==LOGO)e.currentTarget.src=LOGO;}}/>{level!=null&&<span className="dpf-level">Lvl {level}</span>}</div><label className="dpf-photo" aria-disabled={locked}>{uploading?"Uploading…":"Edit photo"}<input type="file" accept="image/*" disabled={locked} onClick={playProfileClick} onChange={e=>{const file=e.target.files?.[0];e.target.value="";void upload(file);}}/></label></div>
          <div className="dpf-identity"><div className="dpf-name-row">{editing?<input autoFocus className="dpf-input dpf-name-input" aria-label="Display name" maxLength={24} value={name} disabled={locked} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==="Escape"){setName(identity?.username??"");setEditing(false);}if(e.key==="Enter")setEditing(false);}}/>:<h1>{identityStatus==="loading"&&!identity?"Loading…":friendlyName(name)}</h1>}<StaffBadge role={moderation.roles[wallet]}/><button className="dpf-iconbutton" type="button" aria-label={editing?"Finish editing username":"Edit username"} disabled={locked} onClick={()=>{playProfileClick();setEditing(v=>!v);}}>{editing?"✓":<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m16 3 5 5M4 20l4-1 12-12-4-4L4 15l-1 6z"/></svg>}</button></div>

          {identityStatus==="ready"&&identity&&progression?<div className="dpf-xp-progress"><div className="dpf-between"><strong>Level progression</strong><span className="dpf-muted">{level===100?"Max level":`Level ${progression.level+1}`}</span></div><div className="dpf-progress" role="progressbar" aria-label="Level progression" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progression.percent}><div style={{width:`${progression.percent}%`}}/></div><div className="dpf-between dpf-muted"><span>{level===100?"Maximum level reached":`${xpText(progression.remaining)} XP to next level`}</span><span>{progression.percent.toFixed(1)}%</span></div></div>:<div className="dpf-muted">{identityStatus==="error"?"Profile or XP data unavailable.":"Loading profile and XP…"}</div>}
          <div data-dripz-weather-surface="profile-bio" className="dpf-bio-panel">
            <div className="dpf-between"><strong>Bio</strong><span className="dpf-muted">{parseBio(extras.bio,link).bio.length}/240</span></div>
            <textarea className="dpf-input dpf-bio" aria-label="Profile bio" placeholder="Tell the DRIPZ community about yourself…" maxLength={240+(link ? link.length+1 : 0)} value={extras.bio} disabled={locked} onChange={e=>setExtras(old=>({...old,bio:e.target.value}))}/>
            {!parseBio(extras.bio,link).valid&&<div className="dpf-error" role="alert">Only your own registered DRIPZ referral link is allowed. Bio text must be 240 characters or fewer.</div>}
            <span className="dpf-muted">{metadataStatus==="error"?"Shared profile service unavailable. Retry profile data.":metadataStatus==="loading"?"Loading shared profile…":""}</span>
          </div>
          </div>
        </div>
        </div>
        <div className="dpf-popup-anchor">
          {!profilePopup&&<div className="dpf-popup-select" ref={hubTrigger}>{profileOptions()}</div>}
          {profilePopup&&createPortal(<div className="dpf-v3-overlay" onClick={e=>{e.stopPropagation();if(e.target===e.currentTarget)closeProfilePopup();}}>
            <div ref={hubRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={profilePopup==="muted"?"Muted players":profilePopup==="responsible"?"Responsible Play":"Referral rewards"} className="dpf-v3-stack" onClick={e=>e.stopPropagation()}
              onKeyDown={e=>{if(e.key!=="Tab"||!e.currentTarget.contains(document.activeElement))return;const items=Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled):not([type="hidden"]),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]')).filter(el=>el.tabIndex>=0&&el.getClientRects().length>0);const i=items.indexOf(document.activeElement as HTMLElement);if(!items.length){e.preventDefault();e.currentTarget.focus();}else if(i<0||(e.shiftKey?i===0:i===items.length-1)){e.preventDefault();items[e.shiftKey?items.length-1:0].focus();}}}>
              <div className="dpf-hub-top"><button type="button" className="dpf-iconbutton" onClick={closeProfilePopup} aria-label="Close Player Hub"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg></button>{profileOptions()}</div>
              <section className="dpf-floating-popup dpf-v3-panel" data-dripz-weather-region="panel">
            <SeasonalBackdrop mode="panel" />{profilePopup==="muted"&&<PersonalMutePanel moderation={moderation}/>}
            {profilePopup==="responsible" && <ResponsiblePlayPanel />}
            {profilePopup==="referrals"&&<div><ReferralStatus />
        <div data-dripz-weather-surface="referral-rewards" className="dpf-ref-panel" aria-label="Referral rewards">
          <div className="dpf-between"><h2>Referral rewards</h2><span className="dpf-ref-rate">{REFERRAL_BPS/100}% per game</span></div>
          <p>Commission on eligible settled wagers from referred players in Jackpot and Coinflip.</p>
          <div className="dpf-ref-copy"><input className="dpf-input" aria-label="Your referral link" readOnly value={publicLink} placeholder="Save your profile to register your referral link"/><button type="button" className="dpf-secondary" disabled={!publicLink} onClick={()=>void copyReferral()}>Copy link</button></div>
          <div className="dpf-ref-stats">{["Total referrals","Referred wager volume","Lifetime earnings","Claimable SOL"].map(label=><div key={label}><span>{label}</span><strong>{label==="Total referrals"?(refCount??"—"):refStats?<SolValue value={label==="Referred wager volume"?refStats.volume:label==="Lifetime earnings"?refStats.earned:refStats.available}/>:"—"}</strong></div>)}</div>
          {(pending||sending)&&<div className="dpf-edit-actions" role="status"><span className="dpf-muted">{sending?"Transaction in progress…":"Previous transaction needs review."}</span><button type="button" className="dpf-secondary" disabled={!verified||sending||recovering||saving||uploading||refBusy} onClick={()=>void recoverSubmission()}>{recovering?"Checking…":"Check transaction status"}</button><a className="dpf-ref-link" href={`https://explorer.solana.com/address/${wallet}`} target="_blank" rel="noopener noreferrer">Review wallet history</a>{pending?.signature===null&&<button type="button" className="dpf-secondary" disabled={!verified||sending||recovering||saving||uploading||refBusy} onClick={()=>void recoverSubmission(true)}>Clear local review marker</button>}</div>}
          <div className="dpf-between dpf-ref-footer"><span className="dpf-muted">{refError||(referralsEnabled?`Balances from Solana · ${refIndexedAt?"count indexed "+new Date(refIndexedAt).toLocaleString():"count unavailable"}`:"Referral accounting not enabled yet.")}</span><button type="button" className="dpf-secondary" disabled={!referralsEnabled||refBusy||refLoading||saving||uploading||recovering} onClick={refreshReferral}>{refLoading?"Refreshing…":"Refresh"}</button><button type="button" className="dpf-primary" disabled={!verified||!referralsEnabled||!refStats||refStats.available<=0n||refBusy||refLoading||saving||uploading||recovering||blockedBySubmission} onClick={()=>void claimReferral()}>{refBusy?"Claiming…":"Claim rewards"}</button></div>
        </div>
            </div>}
              </section>
            </div>
          </div>,document.body)}
        </div>
        {!verified&&<div className="dpf-muted" role="status">Sign in with your wallet to edit your profile.</div>}
        {(pending||sending)&&<div className="dpf-edit-actions" role="status"><span className="dpf-muted">{sending?"Transaction in progress…":"A previous transaction needs review."}</span><a className="dpf-ref-link" href={`https://explorer.solana.com/address/${wallet}`} target="_blank" rel="noopener noreferrer">Review wallet history</a><button type="button" className="dpf-secondary" disabled={!verified||sending||recovering||saving||uploading||refBusy} onClick={()=>void recoverSubmission()}>{recovering?"Checking…":"Check transaction status"}</button>{pending?.signature===null&&<button type="button" className="dpf-secondary" disabled={!verified||sending||recovering||saving||uploading||refBusy} onClick={()=>void recoverSubmission(true)}>Clear local review marker</button>}</div>}
        {(retrying||identityStatus==="error"||metadataStatus==="error"||games.jackpot.status==="error"||games.coinflip.status==="error")&&<div className="dpf-edit-actions"><button type="button" className="dpf-secondary" disabled={retrying||saving||uploading||refBusy||recovering} onClick={()=>void retryData()}>{retrying?"Retrying…":"Retry profile data"}</button></div>}
        {(dirty||saving||uploading)&&<div className="dpf-edit-actions"><span className="dpf-muted">{uploading?"Uploading image…":"Unsaved changes"}</span><button type="button" className="dpf-secondary" disabled={saving||uploading||refBusy||recovering} onClick={discard}>Discard</button><button type="button" className="dpf-primary" disabled={locked||!dirty||metadataStatus!=="ready"} onClick={()=>void save()}>{saving?"Saving…":"Save changes"}</button></div>}
      </section>

      <section className="dpf-xp-grid" aria-label="Experience points">{[{label:"Lifetime XP",tone:"purple",value:identity?.total},{label:"Available XP",tone:"cyan",value:identity?identity.total-identity.spent:undefined},{label:"Converted XP",tone:"gold",value:identity?.spent}].map(m=><div className={`dpf-card dpf-metric dpf-tone-${m.tone}`} key={m.label}><span>{m.label}</span><strong>{identityStatus==="loading"?"…":identityStatus==="ready"&&m.value!==undefined?xpText(m.value):"—"}</strong></div>)}</section>
      <section data-dripz-weather-surface="profile-performance" className="dpf-card dpf-performance" aria-label="Game performance"><div className="dpf-performance-head"><div className="dpf-filters" role="group" aria-label="Game filter">{(["all","jackpot","coinflip"] as const).map(g=><button type="button" key={g} aria-pressed={filter===g} className={filter===g?"active":""} onClick={()=>{playProfileClick();setFilter(g);}}>{g==="all"?"All":g==="jackpot"?"Jackpot":"Coinflip"}</button>)}</div></div>
        {loading?<div className="dpf-empty" role="status">Loading game history…</div>:unavailable?<div className="dpf-empty" role="status">Game history could not be loaded. {filter==="all"?"Select an individual game or retry profile data.":"Retry profile data."}</div>:<>
          <div className="dpf-game-grid">{[{label:"Wagered",tone:"cyan",value:stats.wager},{label:"Biggest win",tone:"gold",value:stats.biggest},{label:"Net PnL",tone:stats.pnl<0n?"red":stats.pnl>0n?"green":"purple",value:stats.pnl,signed:true}].map(m=><div className={`dpf-metric dpf-game-metric dpf-tone-${m.tone}`} key={m.label}><span>{m.label}</span><strong><SolValue value={m.value} signed={m.signed}/></strong></div>)}</div>
          {stats.count>0?<PerformanceChart key={filter} stats={stats}/>:<div className="dpf-empty">No settled rounds in available history.</div>}
          <div className="dpf-muted" style={{textAlign:"center",marginTop:10}}>Based on available round records.</div>
          {stats.pending>0n&&<div className="dpf-pending">Unclaimed winnings included in net PnL: <SolValue value={stats.pending}/></div>}
        </>}
      </section>
    </main></div>;
}

const CSS = `
.dpf-hub-top{display:flex;align-items:center;justify-content:space-between;gap:10px}.dpf-hub-top .dpf-iconbutton{flex:none}.dpf-v3-stack:focus{outline:none}

.dpf-page{position:relative;isolation:isolate;width:100%;min-height:100dvh;padding:28px 18px 64px;box-sizing:border-box;color:#e8e5f8;background:#090b1b;overflow-x:clip}
.dpf-page::before,.dpf-page::after{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none}
.dpf-page::before{background:var(--dpf-bg) center/cover no-repeat}
.dpf-page::after{background:radial-gradient(ellipse at 16% 12%,rgba(77,48,171,.24),transparent 55%),radial-gradient(ellipse at 88% 48%,rgba(30,98,185,.16),transparent 55%),linear-gradient(180deg,rgba(8,10,29,.58),rgba(7,10,25,.80))}
.dpf-shell{max-width:1080px;margin:auto;display:grid;gap:16px;min-width:0}
.dpf-shell *{box-sizing:border-box}
.dpf-card{min-width:0;border:1px solid rgba(154,133,244,.25);border-radius:20px;background:linear-gradient(145deg,rgba(25,26,58,.96),rgba(12,18,38,.96));box-shadow:0 16px 40px rgba(0,0,0,.24),inset 0 1px rgba(255,255,255,.045)}
.dpf-hero{padding:30px;position:relative;isolation:isolate;background:radial-gradient(ellipse at 95% 0%,rgba(133,73,245,.32),transparent 58%),radial-gradient(ellipse at 2% 95%,rgba(48,129,222,.28),transparent 60%),linear-gradient(120deg,#202b55,#211b46 62%,#171631);border-color:rgba(165,141,255,.37);box-shadow:0 20px 55px rgba(0,0,0,.32),0 0 30px rgba(104,60,213,.09),inset 0 1px rgba(255,255,255,.08)}
.dpf-hero::after{content:"";position:absolute;inset:0;z-index:-1;border-radius:inherit;background:repeating-radial-gradient(ellipse at 105% -60%,transparent 0 39px,rgba(188,168,255,.045) 40px 41px);pointer-events:none}
.dpf-hero-main{display:flex;gap:30px;align-items:center}
.dpf-avatar-group{flex:0 0 140px;display:flex;flex-direction:column;align-items:center;gap:9px}
.dpf-avatar-ring{position:relative;width:132px;height:132px;border-radius:26px;border:1px solid var(--dpf-border);box-shadow:0 0 0 3px var(--dpf-glow),0 0 24px var(--dpf-glow);padding:4px;background:#10162c}
.dpf-avatar-ring>img{width:100%;height:100%;object-fit:cover;border-radius:21px;display:block}
.dpf-level{position:absolute;right:-8px;top:-9px;z-index:1;white-space:nowrap;pointer-events:none;background:#151b31;border:1px solid var(--dpf-border);box-shadow:0 3px 12px rgba(0,0,0,.4);border-radius:999px;padding:4px 9px;font-size:11px;font-weight:900;color:var(--dpf-accent)}
.dpf-photo,.dpf-secondary,.dpf-iconbutton{font:inherit;color:#e9e1ff;cursor:pointer;border:1px solid rgba(173,151,255,.35);background:rgba(117,80,211,.20);border-radius:10px;font-size:12px;font-weight:750;padding:8px 12px;transition:background .15s,border-color .15s}
.dpf-photo:hover,.dpf-secondary:hover:not(:disabled),.dpf-iconbutton:hover:not(:disabled){background:rgba(132,91,238,.35);border-color:#b398ff}
.dpf-photo{position:relative;display:block;overflow:hidden;text-align:center;margin-top:4px}
.dpf-photo input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.dpf-photo:focus-within,.dpf-shell button:focus-visible,.dpf-shell svg:focus-visible{outline:2px solid #bda8ff;outline-offset:2px}
.dpf-photo[aria-disabled=true],.dpf-shell button:disabled{opacity:.45;cursor:not-allowed}
.dpf-identity{min-width:0;flex:1;padding-top:2px}
.dpf-name-row{display:flex;gap:10px;align-items:center;min-width:0}
.dpf-name-row h1{font-size:clamp(26px,4vw,40px);font-weight:900;letter-spacing:-.045em;line-height:1.15;margin:0;overflow-wrap:anywhere;color:#fff;min-width:0}
.dpf-iconbutton{width:34px;height:34px;display:grid;place-items:center;padding:0;flex:none}
.dpf-iconbutton svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.dpf-wallet{display:flex;align-items:center;gap:8px;background:none;color:#b8b9df;font:inherit;font-size:11px;max-width:100%;border:0;padding:8px 0 0;cursor:pointer;text-align:left}
.dpf-wallet:hover{color:#fff}.dpf-wallet span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dpf-muted{font-size:11px;color:#a8afd2;font-weight:600;line-height:1.45}
.dpf-xp-progress{margin-top:20px;max-width:680px;padding:14px 17px;border-radius:14px;border:1px solid rgba(177,157,255,.19);background:linear-gradient(115deg,rgba(12,16,40,.64),rgba(28,22,61,.62));box-shadow:inset 0 1px rgba(255,255,255,.04)}
.dpf-between{display:flex;justify-content:space-between;align-items:center;gap:8px}.dpf-between strong{font-size:12px;color:#f0eaff}
.dpf-progress{height:9px;border-radius:99px;background:rgba(140,122,209,.19);overflow:hidden;margin:11px 0 8px}
.dpf-progress>div{height:100%;border-radius:99px;background:linear-gradient(90deg,#6f65ed,#a78bfa 66%,var(--dpf-accent));box-shadow:0 0 12px rgba(167,139,250,.45);transition:width .25s ease}
.dpf-input{font:inherit;min-width:0;width:100%;border:1px solid #7865bc;background:#10162f;color:white;padding:10px 12px;border-radius:10px;font-size:14px;outline:0}.dpf-input:focus{border-color:#b59aff;box-shadow:0 0 0 3px rgba(167,139,250,.15)}
.dpf-name-input{max-width:360px;font-size:22px;font-weight:850}
.dpf-edit-actions{display:flex;align-items:center;justify-content:flex-end;gap:9px;margin-top:19px;flex-wrap:wrap}.dpf-edit-actions>.dpf-muted{margin-right:auto}
.dpf-primary{font:inherit;font-size:12px;font-weight:800;border:1px solid rgba(185,155,255,.56);border-radius:10px;padding:10px 14px;color:white;background:linear-gradient(120deg,#7552e8,#9356df);box-shadow:0 6px 18px rgba(107,58,219,.28);cursor:pointer}
.dpf-primary:hover:not(:disabled){filter:brightness(1.13)}
.dpf-error,.dpf-notice{margin-top:12px;font-size:12px;line-height:1.4;overflow-wrap:anywhere}.dpf-error{color:#fca5a5}.dpf-notice{color:#86efac}
.dpf-xp-grid,.dpf-game-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.dpf-tone-purple{--metric-color:#b9a0ff;--metric-glow:rgba(145,99,246,.18)}
.dpf-tone-cyan{--metric-color:#7dd3fc;--metric-glow:rgba(40,149,222,.16)}
.dpf-tone-gold{--metric-color:#fbd18b;--metric-glow:rgba(230,167,60,.13)}
.dpf-tone-green{--metric-color:#55dfb7;--metric-glow:rgba(35,181,136,.14)}
.dpf-tone-red{--metric-color:#fb959b;--metric-glow:rgba(235,89,104,.14)}
.dpf-metric{position:relative;overflow:hidden;padding:19px 19px 17px;display:flex;flex-direction:column;gap:9px;min-width:0;border-top:2px solid var(--metric-color);background:radial-gradient(ellipse at 100% 0%,var(--metric-glow),transparent 80%),linear-gradient(145deg,#1c2545,#11192f)}
.dpf-metric>span{font-size:11px;color:var(--metric-color);font-weight:800;letter-spacing:.025em}
.dpf-metric>span::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:7px;vertical-align:1px;background:var(--metric-color);box-shadow:0 0 10px var(--metric-color)}
.dpf-metric>strong{font-size:clamp(17px,2.5vw,25px);font-weight:900;letter-spacing:-.025em;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;color:#f8fafc}
.dpf-sol{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-width:0;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;font-weight:850}.dpf-sol img{width:16px;height:16px;object-fit:contain;flex:none}
.dpf-performance{padding:23px;background:radial-gradient(ellipse at 95% 0%,rgba(112,74,208,.14),transparent 48%),linear-gradient(145deg,rgba(23,27,58,.97),rgba(11,17,35,.97))}
.dpf-performance-head,.dpf-chart-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.dpf-filters{display:flex;gap:4px;padding:4px;border-radius:12px;background:rgba(8,11,29,.57);border:1px solid rgba(165,145,239,.25)}
.dpf-filters button{font:inherit;font-size:12px;font-weight:750;background:none;border:1px solid transparent;border-radius:8px;color:#b2b2d6;padding:8px 15px;cursor:pointer;transition:background .15s,color .15s}
.dpf-filters button:hover{color:white;background:rgba(122,92,215,.15)}
.dpf-filters .active{color:#fff;background:linear-gradient(115deg,#6751d0,#8251c9);border-color:rgba(181,154,255,.5);box-shadow:0 3px 12px rgba(98,53,210,.26)}
.dpf-game-metric{border:1px solid rgba(156,143,221,.18);border-top:2px solid var(--metric-color);border-radius:15px}
.dpf-chart{margin-top:15px;padding:18px 15px 11px;border:1px solid rgba(145,138,219,.24);border-radius:16px;background:radial-gradient(ellipse at 0% 0%,rgba(104,65,201,.13),transparent 56%),linear-gradient(145deg,#101a35,#0c1329);min-width:0;box-shadow:inset 0 1px rgba(255,255,255,.035)}
.dpf-chart-head{margin-bottom:8px}.dpf-chart-head h3{font-size:16px;font-weight:850;margin:0 0 4px;color:#f0e9ff}
.dpf-chart-actions{display:flex;gap:12px;align-items:center;min-width:0;flex-wrap:wrap}.dpf-zoom{display:flex;gap:6px}
.dpf-zoom button{width:31px;height:29px;border:1px solid rgba(170,145,255,.34);border-radius:8px;background:rgba(116,75,209,.23);color:#d7c9ff;font-family:inherit;font-weight:700;font-size:19px;line-height:1;cursor:pointer;padding:0}.dpf-zoom button:hover:not(:disabled){background:rgba(128,83,229,.45)}
.dpf-plot-shell{min-width:0;width:100%;overflow:hidden}.dpf-plot-shell svg{display:block;touch-action:pan-y;cursor:crosshair}
.dpf-dates{display:flex;justify-content:space-between;gap:8px;color:#a3acd0;font-size:10px;padding:0 8px}
.dpf-inspect{display:flex;gap:8px 20px;align-items:center;flex-wrap:wrap;min-height:34px;margin-top:10px;padding:9px 0;border-top:1px solid rgba(159,140,232,.15);color:#a8afd2;font-size:11px;line-height:1.5}.dpf-inspect>span{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.dpf-inspect .dpf-sol img{width:12px;height:12px}
.dpf-pending{display:flex;align-items:center;gap:7px;flex-wrap:wrap;color:#fbbf24;font-size:12px;margin-top:12px}
.dpf-empty{padding:28px 12px;text-align:center;font-size:13px;line-height:1.5;color:#b2b9d8;background:rgba(91,76,161,.10);border:1px solid rgba(154,133,244,.18);border-radius:13px;margin-top:12px}
@media(max-width:700px){.dpf-page{padding:18px 11px 48px}.dpf-hero{padding:22px}.dpf-hero-main{gap:18px}.dpf-avatar-group{flex-basis:102px}.dpf-avatar-ring{width:94px;height:94px;border-radius:20px}.dpf-avatar-ring>img{border-radius:16px}.dpf-performance{padding:16px}.dpf-metric{padding:13px}.dpf-metric>strong{font-size:18px}.dpf-chart{padding:13px 9px 9px}}
@media(max-width:480px){.dpf-page{padding:12px 8px 42px}.dpf-shell{gap:11px}.dpf-hero{padding:20px 14px}.dpf-hero-main{flex-direction:column;align-items:center;gap:14px}.dpf-avatar-group{flex-basis:auto}.dpf-avatar-ring{width:100px;height:100px;border-radius:22px}.dpf-avatar-ring>img{border-radius:17px}.dpf-photo{font-size:11px;padding:7px 11px}.dpf-identity{width:100%;text-align:center}.dpf-name-row{justify-content:center}.dpf-name-row h1{font-size:26px}.dpf-wallet{margin:auto;justify-content:center}.dpf-xp-progress{margin-top:16px;padding:12px;text-align:left}.dpf-between{align-items:start}.dpf-between .dpf-muted{font-size:10px}.dpf-xp-grid,.dpf-game-grid{gap:7px}.dpf-metric{padding:12px 8px;gap:7px;border-radius:13px}.dpf-metric>span>div>span{font-size:10px}.dpf-metric>span::before{width:5px;height:5px;margin-right:4px}.dpf-metric>strong{font-size:14px}.dpf-sol{gap:4px}.dpf-sol img{width:13px;height:13px}.dpf-performance{padding:13px 10px;border-radius:17px}.dpf-performance-head{gap:10px}.dpf-filters{width:100%}.dpf-filters button{flex:1;padding:8px 5px;font-size:11px}.dpf-chart-head{gap:7px}.dpf-chart-head h3{font-size:14px}.dpf-chart-actions{gap:7px;font-size:12px}.dpf-zoom button{width:28px;height:27px}.dpf-edit-actions .dpf-muted{width:100%}}
.dpf-banner{position:relative;overflow:hidden;height:clamp(125px,22vw,220px);margin-bottom:22px;border:1px solid rgba(173,151,255,.3);border-radius:15px;background:linear-gradient(120deg,#293b69,#39245c,#141a35)}
.dpf-banner>img{width:100%;height:100%;object-fit:cover;display:block}.dpf-banner-actions{position:absolute;right:12px;bottom:12px;display:flex;align-items:center;gap:8px}.dpf-banner-actions .dpf-photo{margin:0}.dpf-banner-actions>*{background:#171a35e8}
.dpf-bio-panel,.dpf-ref-panel{margin-top:18px;padding:16px;border:1px solid rgba(177,157,255,.22);border-radius:14px;background:rgba(12,16,40,.58);display:grid;gap:10px;min-width:0}.dpf-bio{resize:vertical;min-height:76px;line-height:1.5}.dpf-ref-link{color:#bba6ff;font-size:12px;overflow-wrap:anywhere}.dpf-ref-panel h2{margin:0;font-size:17px;color:#f0eaff}.dpf-ref-panel p{margin:0;color:#b8bfdc;font-size:12px;line-height:1.5}.dpf-ref-rate{font-size:11px;color:#86efac;white-space:nowrap;font-weight:800}.dpf-ref-copy{display:flex;gap:8px;min-width:0}.dpf-ref-copy input{flex:1}.dpf-ref-copy button{flex:none}.dpf-ref-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.dpf-ref-stats>div{display:grid;gap:7px;background:#151d37;border:1px solid #343354;border-radius:10px;padding:12px;min-width:0}.dpf-ref-stats span{font-size:11px;color:#a8afd2}.dpf-ref-stats strong{font-size:19px;color:#f0eaff}.dpf-ref-footer{flex-wrap:wrap}.dpf-ref-footer button{flex:none}
@media(max-width:480px){.dpf-banner{height:130px;margin-bottom:16px}.dpf-bio-panel,.dpf-ref-panel{padding:12px}.dpf-ref-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.dpf-ref-copy input{font-size:11px}.dpf-ref-copy button{padding:7px 9px}}
@media(prefers-reduced-motion:reduce){.dpf-progress>div,.dpf-photo,.dpf-secondary,.dpf-iconbutton,.dpf-filters button{transition:none}}

.dpf-banner-wrap{position:relative;isolation:isolate;overflow:hidden;border-radius:15px;padding:38px 22px 24px;min-height:220px;background:#171b38;border:1px solid rgba(173,151,255,.3)}
.dpf-banner-wrap .dpf-banner{position:absolute;inset:0;height:100%;margin:0;border:0;border-radius:0;z-index:-1;overflow:visible}
.dpf-banner-wrap .dpf-banner::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,rgba(9,12,30,.78),rgba(9,12,30,.44)),linear-gradient(0deg,rgba(9,12,30,.6),transparent);pointer-events:none}
.dpf-banner-wrap .dpf-banner-actions{z-index:3;top:8px;bottom:auto;right:8px}
.dpf-banner-wrap .dpf-hero-main{position:relative;pointer-events:none}.dpf-banner-wrap .dpf-hero-main>*{pointer-events:auto}
.dpf-banner-wrap .dpf-banner{z-index:auto}.dpf-banner-wrap .dpf-hero-main{z-index:1}.dpf-banner-wrap .dpf-banner-actions{z-index:2}
.dpf-banner-wrap .dpf-bio-panel{max-width:680px;margin-top:12px;background:rgba(12,16,40,.78);text-align:left}.dpf-banner-wrap .dpf-bio-panel>.dpf-muted:empty{display:none}.dpf-banner-wrap .dpf-name-row h1{text-shadow:0 2px 12px #000}.dpf-banner-wrap .dpf-wallet{color:#e1dafa}
@media(max-width:480px){.dpf-banner-wrap{padding:52px 10px 16px}.dpf-banner-wrap .dpf-banner{height:100%}}

.dpf-banner-wrap{padding-bottom:68px!important}
.dpf-popup-anchor{position:relative;height:0;z-index:10}
.dpf-popup-select{position:absolute;right:12px;bottom:12px;z-index:12}
.dpf-popup-select select{font:inherit;font-size:12px;font-weight:750;color:#eee8ff;background:#171a35;border:1px solid #7865bc;border-radius:10px;padding:10px 12px;cursor:pointer;max-width:100%}
.dpf-floating-popup{position:absolute;right:0;top:0;width:min(620px,100%);max-height:min(65dvh,580px);overflow:auto;overscroll-behavior:contain;padding:16px;border-radius:16px;border:1px solid #7865bc;background:linear-gradient(145deg,#242044,#11192e);box-shadow:0 20px 65px #000a;color:#f0eaff}
.dpf-floating-popup[hidden],.dpf-floating-popup [hidden]{display:none!important}
.dpf-popup-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}
.dpf-floating-popup .dpf-ref-panel{margin-top:10px}
.dpf-hero:has(.dpf-floating-popup:not([hidden])){z-index:5}
@media(max-width:600px){.dpf-floating-popup .dpf-ref-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.dpf-floating-popup{padding:10px}.dpf-ref-copy{flex-wrap:wrap}}

.dpf-v3-overlay{position:fixed;inset:0;z-index:2147481000;display:grid;place-items:center;padding:16px;box-sizing:border-box;background:rgba(4,8,20,.72);backdrop-filter:blur(7px);font-family:inherit;color:#eef0ff}
.dpf-v3-stack{width:min(620px,100%);max-height:calc(100dvh - 32px);display:flex;flex-direction:column;gap:10px;min-height:0;position:relative}
.dpf-v3-stack .dpf-v3-panel{position:relative;inset:auto;width:100%;box-sizing:border-box;max-height:calc(100dvh - 100px);overflow:auto;min-height:0;border:1px solid #49466d;background:linear-gradient(145deg,#20213a,#10192b);box-shadow:0 24px 80px #0009}
.dpf-v3-switch .dpf-glass-switch{width:100%}
.dpf-v3-switch{position:relative;z-index:30;width:230px;max-width:100%;margin-left:auto}
.dpf-v3-trigger,.dpf-v3-option{font:inherit;color:#e9e7fa;cursor:pointer;display:flex;align-items:center;gap:10px;text-align:left;width:100%;box-sizing:border-box}
.dpf-v3-trigger{padding:11px 13px;border-radius:11px;border:1px solid #62558e;background:linear-gradient(135deg,#30294d,#161e34);box-shadow:0 5px 18px #0005;font-size:12px;font-weight:800}
.dpf-v3-trigger span,.dpf-v3-option span{flex:1;min-width:0}.dpf-v3-trigger i:first-child,.dpf-v3-option>i{color:#b6a3ff;font-size:16px}
.dpf-v3-menu{position:absolute;top:calc(100% + 7px);right:0;width:280px;max-width:calc(100vw - 32px);padding:6px;box-sizing:border-box;border:1px solid #51486f;border-radius:13px;background:#151d31;box-shadow:0 15px 40px #000a;z-index:40}
.dpf-v3-option{padding:11px;border:1px solid transparent;border-radius:9px;background:transparent}.dpf-v3-option:hover,.dpf-v3-option.active{background:#30294d;border-color:#62558e}.dpf-v3-option strong{display:block;font-size:12px}.dpf-v3-option small{display:block;color:#a6adc5;font-size:10px;margin-top:4px;line-height:1.4}.dpf-v3-trigger:focus-visible,.dpf-v3-option:focus-visible{outline:2px solid #b6a3ff;outline-offset:2px}
.dpf-popup-anchor{z-index:30}.dpf-popup-select{z-index:31}
@media(max-width:991px){.dpf-page{padding-bottom:calc(96px + env(safe-area-inset-bottom,0px))}}
`;
