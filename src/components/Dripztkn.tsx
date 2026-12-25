"use client";

import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";


import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction, SYSVAR_CLOCK_PUBKEY, type Connection } from "@solana/web3.js";
import { Buffer } from "buffer";
import { playSound, unlockAudio } from "@/audio";
import { notify } from "../notifications/index";
import { assertTokenEnabled, tokenEnabled } from '@/solana/deployment';
import { CORE, MINT, TOKEN, ATA, pda, decode } from "@/solana/client";
import { playerKey, buildReward, sendChecked, checked } from "@/solana/actions";
import DripzImg from "@/assets/dripz.png";
import BgImg from "@/assets/bg.png";

import { UNIT, SCALE, min, parseAmount, normalizeDripzAmount, estimatedBurned, projectDripzRewards, quoteDripzConversion, conversionTerms, createTokenReadCache, readWithDeadline, freshSnapshot, TOKEN_POLL_MS, TOKEN_CACHE_MS, type RewardMath, type PlayerMath } from "@/lib/dripzTokenSafety";
import { pendingSubmission, submissionInFlight, checkPendingSubmission, SUBMISSION_EVENT, SubmissionUncertainError, WalletContextChangedError } from "@/solana/submissionRecovery";
export { normalizeDripzAmount, estimatedBurned, projectDripzRewards, quoteDripzConversion } from "@/lib/dripzTokenSafety";
const LOGO = DripzImg as string;
const BG = BgImg as string;
const uint = (v: unknown): bigint => { const s = String(v); if (!/^\d{1,39}$/.test(s)) throw Error("Invalid reward account amount"); return BigInt(s); };
const ataFor = (wallet: PublicKey) => pda(ATA,wallet.toBuffer(),TOKEN.toBuffer(),MINT.toBuffer());
function format(n: bigint, decimals = 6, places = 4) {
  const base = 10n ** BigInt(decimals);
  const whole = (n / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const f = (n % base).toString().padStart(decimals,"0").slice(0,places).replace(/0+$/,"");
  if (n > 0n && n < base / 10n ** BigInt(places)) return `<0.${"0".repeat(places-1)}1`;
  return whole + (f ? `.${f}` : "");
}
function exact(n: bigint, decimals = 6) { const base=10n**BigInt(decimals); return `${n/base}.${(n%base).toString().padStart(decimals,"0")}`; }
function percent(n: bigint,d: bigint) { return d>0n ? Number(min(n,d)*10000n/d)/100 : 0; }

type Snapshot = { mintingEnabled: boolean; reward: RewardMath; player: PlayerMath; balance: bigint; supply: bigint; ataExists: boolean; paused: number; now: bigint; at: number };
const emptyPlayer = ():PlayerMath => ({totalXp:0n,spentXp:0n,staked:0n,stakeIndex:0n,stakeFraction:0n,stakePending:0n});
async function readDashboard(c:Connection,wallet:PublicKey|null):Promise<Snapshot>{
  assertTokenEnabled();
  const at=Date.now();
  const {core}=await checked(c);
  const keys=[pda(CORE,"config"),pda(CORE,"rewards"),MINT,SYSVAR_CLOCK_PUBKEY];
  if(wallet)keys.push(playerKey(wallet),ataFor(wallet));
  const a=await c.getMultipleAccountsInfo(keys,"confirmed");
  const config=decode(core,"config",a[0]),r=decode(core,"rewards",a[1]);
  const paused=Number(config.pausedMask);if(!Number.isSafeInteger(paused)||paused<0)throw Error("Invalid DRIPZ pause state.");
  if(r.version!==2 || !r.mint.equals(MINT)||!r.tokenProgram.equals(TOKEN)||uint(r.unit)!==UNIT)throw Error("Unexpected DRIPZ reward configuration.");
  const mint=a[2],clock=a[3];
  if(!mint||!mint.owner.equals(TOKEN)||mint.data.length!==82||mint.data[44]!==6||mint.data[45]!==1||![0,1].includes(mint.data.readUInt32LE(0)))throw Error("Unexpected DRIPZ mint.");
  if(!clock||clock.data.length!==40||clock.owner.toBase58()!=="Sysvar1111111111111111111111111111111111111"||clock.data.readBigInt64LE(32)<=0n)throw Error("Unable to read Solana clock.");
  const reward:RewardMath={cap:uint(r.stageCap),funded:uint(r.funded),allocated:uint(r.allocated),totalStaked:uint(r.totalStaked),index:uint(r.index),lastCheckpoint:BigInt(String(r.lastCheckpoint)),reserveFraction:uint(r.reserveFraction),cost:r.cost.map(uint),rates:r.rates.map(uint)};
  if(reward.cap===0n||reward.funded>reward.cap*5n||reward.allocated>reward.funded||reward.cost.length!==5||reward.cost.some(v=>v===0n)||reward.rates.length!==5||reward.reserveFraction>=SCALE)throw Error("Invalid DRIPZ distribution state.");
  let player=emptyPlayer(),balance=0n,ataExists=false;
  if(wallet){
    const p=decode(core,"player",a[4],true);
    if(p){if(!p.wallet.equals(wallet))throw Error("Player wallet mismatch.");player={totalXp:uint(p.lifetimeUsdMicros),spentXp:uint(p.spentXpMicros),staked:uint(p.staked),stakeIndex:uint(p.stakeIndex),stakeFraction:uint(p.stakeFraction),stakePending:uint(p.stakePending)};if(player.spentXp>player.totalXp||player.stakeIndex>reward.index||player.stakeFraction>=SCALE)throw Error("Invalid player reward state.");}
    const t=a[5];if(t){if(!t.owner.equals(TOKEN)||t.data.length!==165||![1,2].includes(t.data[108])||!new PublicKey(t.data.subarray(0,32)).equals(MINT)||!new PublicKey(t.data.subarray(32,64)).equals(wallet))throw Error("Unexpected DRIPZ token account.");balance=t.data.readBigUInt64LE(64);ataExists=true;}
  }
  return {mintingEnabled: mint.data.readUInt32LE(0)!==0,reward,player,balance,supply:mint.data.readBigUInt64LE(36),ataExists,paused,now:clock.data.readBigInt64LE(32),at};
}
const cache=new WeakMap<Connection,ReturnType<typeof createTokenReadCache<Snapshot>>>();
function loadSnapshot(c:Connection,w:PublicKey|null,force=false){
  let map=cache.get(c);if(!map){map=createTokenReadCache<Snapshot>();cache.set(c,map);}
  return map.read(w?.toBase58()||"public",()=>readWithDeadline(()=>readDashboard(c,w)),force);
}
function invalidateSnapshot(c:Connection){cache.get(c)?.invalidate();}
function Token({value,large=false}:{value:string;large?:boolean}){return <span className={`drxToken${large?" drxTokenLarge":""}`}><img src={LOGO} alt="$DRIPZ" draggable={false}/><span>{value}</span></span>;}
function Icon({kind}:{kind:string}){const paths:Record<string,ReactNode>={convert:<><path d="M3 7h17l-4-4M21 17H4l4 4M20 7l-4 4M4 17l4-4"/></>,stake:<><path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/></>,burn:<path d="M12 22c-5 0-8-3-8-7 0-4 3-6 5-9 0 3 2 4 3 4 2-3 3-6 2-8 5 4 6 8 6 12 0 5-3 8-8 8Z"/>,distribution:<><path d="M4 20V11h3v9M10 20V7h3v13M16 20V3h3v17M3 20h18"/></>,wallet:<><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M21 10h-5a2 2 0 0 0 0 4h5"/></>,arrow:<path d="M4 12h16m-6-6 6 6-6 6"/>,check:<path d="m5 12 5 5L20 7"/>};return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind]||paths.wallet}</svg>;}
function Metric({label,children}:{label:string;children:ReactNode}){return <div data-dripz-weather-surface="token-stat" className="drxMetric"><span>{label}</span><strong>{children}</strong></div>;}
function Progress({label,value,detail}:{label:string;value:number;detail:string}){return <div className="drxProgress"><div><span>{label}</span><b>{value.toFixed(2)}%</b></div><div className="drxTrack" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}><i style={{width:`${value}%`}}/></div><small>{detail}</small></div>;}
type Modal = "convert"|"staking"|"distribution"|"stake"|"unstake"|"burn";
type Action = "convert"|"stake"|"unstake"|"burn"|"claim"|"register";
export default function DripzRewardsPanel(){
  const {connection}=useConnection();const {publicKey,connected,sendTransaction}=useWallet();
  const wallet=connected?publicKey:null;const address=wallet?.toBase58()||"public";
  const current=useRef({address,connection,version:0});
  if(current.current.address!==address||current.current.connection!==connection)current.current={address,connection,version:current.current.version+1};
  const scope=current.current;
  return <Dashboard key={scope.version} connection={connection} wallet={wallet} sendTransaction={sendTransaction} isCurrent={()=>current.current===scope}/>;
}
function Dashboard({connection,wallet,sendTransaction,isCurrent}:{connection:Connection;wallet:PublicKey|null;sendTransaction:ReturnType<typeof useWallet>["sendTransaction"];isCurrent:()=>boolean}){
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);const [loading,setLoading]=useState(true);const [error,setError]=useState("");const [busy,setBusy]=useState<Action|null>(null);const [modal,setModal]=useState<Modal|null>(null);const [input,setInput]=useState("");
  const outer=useRef<HTMLDivElement>(null);
  const lock=useRef(false),active=useRef(true),seq=useRef(0),dialog=useRef<HTMLDivElement>(null),focusBefore=useRef<HTMLElement|null>(null);
  // Wallet approval can temporarily hide the tab; defer outcome audio until it returns.
  const currentRef=useRef(isCurrent);currentRef.current=isCurrent;
  const loadFailed=useRef(false);
  const lastSnapshot=useRef<Snapshot|null>(null);
  const refreshing=useRef(false);
  const [now,setNow]=useState(Date.now);
  const [reviewing,setReviewing]=useState(false),reviewLock=useRef(false);
  const [,setSubmissionVersion]=useState(0);
  const walletId=wallet?.toBase58()??null;
  const unresolved=walletId?pendingSubmission(walletId):null;
  const inFlight=walletId?submissionInFlight(walletId):false;
  useEffect(()=>{
    const update=()=>setSubmissionVersion(v=>v+1);
    window.addEventListener(SUBMISSION_EVENT,update);
    window.addEventListener("storage",update);
    return()=>{window.removeEventListener(SUBMISSION_EVENT,update);window.removeEventListener("storage",update);};
  },[]);
  const queuedNotices=useRef<{kind:"success"|"error";message:string;at:number}[]>([]);
  const showNotice=useCallback((kind:"success"|"error",message:string)=>{
    if(!active.current||!currentRef.current())return;
    if(document.hidden){queuedNotices.current=[...queuedNotices.current.slice(-7),{kind,message,at:Date.now()}];return;}
    notify[kind](message);
  },[]);
  const queuedSound=useRef<"uiSuccess"|"uiError"|null>(null);
  const feedback=useCallback((sound:"uiSuccess"|"uiError")=>{
    if(!active.current||!currentRef.current())return;
    if(document.hidden){queuedSound.current=sound;return;}
    queuedSound.current=null;
    playSound(sound);
  },[]);
  useEffect(()=>{
    const flush=()=>{
      if(document.hidden)return;
      const pending=queuedNotices.current.splice(0);
      if(active.current&&currentRef.current())for(const item of pending){if(Date.now()-item.at<30_000)notify[item.kind](item.message);}
      if(!queuedSound.current)return;
      const sound=queuedSound.current;queuedSound.current=null;
      void unlockAudio().then(()=>{if(active.current&&currentRef.current()){if(document.hidden)queuedSound.current=sound;else playSound(sound);}});
    };
    document.addEventListener("visibilitychange",flush);
    return()=>{document.removeEventListener("visibilitychange",flush);queuedSound.current=null;queuedNotices.current=[];};
  },[]);
  const refresh=useCallback(async(force=false,audible=false,internal=false)=>{
    if(!active.current||!currentRef.current()||(!internal&&(lock.current||reviewLock.current)))return;
    if(refreshing.current&&!internal)return;
    refreshing.current=true;
    const n=++seq.current;
    if(force||!lastSnapshot.current)setLoading(true);
    const current=()=>active.current&&currentRef.current()&&n===seq.current;
    try{
      const next=await loadSnapshot(connection,wallet,force);
      if(!freshSnapshot(next.at))throw Error("Stale reward data.");
      if(current()){lastSnapshot.current=next;setSnapshot(next);setNow(Date.now());setError("");loadFailed.current=false;if(audible){feedback("uiSuccess");showNotice("success","DRIPZ balances refreshed successfully.");}}
    }catch{
      if(current()){
        const message="Unable to load DRIPZ data. Please retry.";
        setError(message);
        if(audible)feedback("uiError");
        if(audible||!loadFailed.current)showNotice("error",message);
        loadFailed.current=true;
      }
    }finally{if(current()){refreshing.current=false;setLoading(false);}}
  },[connection,wallet,feedback,showNotice]);
  useLayoutEffect(()=>{active.current=true;return()=>{active.current=false;seq.current++;refreshing.current=false;};},[]);
  useEffect(()=>{
    void refresh();
    const tick=()=>{if(!document.hidden)setNow(Date.now());};
    const resume=()=>{if(!document.hidden){tick();if(!freshSnapshot(lastSnapshot.current?.at,Date.now(),TOKEN_CACHE_MS)||loadFailed.current)void refresh();}};
    const poll=()=>{if(!document.hidden){tick();void refresh();}};
    const timer=window.setInterval(poll,TOKEN_POLL_MS),clock=window.setInterval(tick,5000);
    document.addEventListener("visibilitychange",resume);window.addEventListener("focus",resume);window.addEventListener("online",resume);
    return()=>{window.clearInterval(timer);window.clearInterval(clock);document.removeEventListener("visibilitychange",resume);window.removeEventListener("focus",resume);window.removeEventListener("online",resume);};
  },[refresh]);
  const wasBlocked=useRef(false);
  const blocked=!!unresolved||inFlight;
  useEffect(()=>{
    if(wasBlocked.current&&!blocked&&!lock.current&&!reviewLock.current&&!document.hidden){
      invalidateSnapshot(connection);void refresh(true);
    }
    wasBlocked.current=blocked;
  },[blocked,connection,refresh]);
  useEffect(()=>{
    const el=outer.current;if(!el)return;
    // Keep the page inside the visible shell, without changing global body or chat scrolling.
    const fit=()=>{
      const top=Math.max(0,el.getBoundingClientRect().top);
      const height=Math.max(0,Math.floor((window.visualViewport?.height??window.innerHeight)-top));
      el.style.setProperty("--drx-space",`${height}px`);
    };
    fit();window.addEventListener("resize",fit);window.visualViewport?.addEventListener("resize",fit);
    const observer=typeof ResizeObserver!=="undefined"?new ResizeObserver(fit):null;
    if(el.parentElement)observer?.observe(el.parentElement);
    return()=>{window.removeEventListener("resize",fit);window.visualViewport?.removeEventListener("resize",fit);observer?.disconnect();};
  },[]);

  useEffect(()=>{if(!modal)return;focusBefore.current=document.activeElement instanceof HTMLElement?document.activeElement:null;dialog.current?.focus({preventScroll:true});const key=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!lock.current&&!e.repeat){playSound("uiClick");setModal(null);}if(e.key==="Tab"&&dialog.current){const a=Array.from(dialog.current.querySelectorAll<HTMLElement>("button:not(:disabled),input:not(:disabled)"));if(!a.length){e.preventDefault();dialog.current.focus();return;}if(a.length&&(!a.includes(document.activeElement as HTMLElement)||(e.shiftKey?document.activeElement===a[0]:document.activeElement===a[a.length-1]))){e.preventDefault();(e.shiftKey?a[a.length-1]:a[0]).focus();}}};document.addEventListener("keydown",key);return()=>{document.removeEventListener("keydown",key);if(focusBefore.current?.isConnected)focusBefore.current.focus({preventScroll:true});};},[modal]);
  useEffect(()=>{
    if(!modal)return;
    const overlay=dialog.current?.parentElement;if(!overlay)return;
    const fit=()=>{
      const viewport=window.visualViewport;
      overlay.style.setProperty("--drx-modal-space",`${viewport?.height??window.innerHeight}px`);
      overlay.style.top=`${viewport?.offsetTop??0}px`;
      overlay.style.bottom="auto";
      overlay.style.height="var(--drx-modal-space)";
    };
    fit();window.addEventListener("resize",fit);window.visualViewport?.addEventListener("resize",fit);window.visualViewport?.addEventListener("scroll",fit);
    return()=>{window.removeEventListener("resize",fit);window.visualViewport?.removeEventListener("resize",fit);window.visualViewport?.removeEventListener("scroll",fit);};
  },[modal]);
  const s=snapshot,p=s?.player,r=s?projectDripzRewards(s.reward,s.now):null;
  const available=p?p.totalXp-p.spentXp:0n;const quote=r?quoteDripzConversion(r,available):null;
  const pending=p&&r?p.stakePending+((r.index-p.stakeIndex)*p.staked+p.stakeFraction)/SCALE:0n;
  const stage=r?Number(min(5n,r.allocated/r.cap)):0;
  const stale=!!s&&!freshSnapshot(s.at,now);
  const disabled=!wallet||!s||stale||loading||!!busy||!!error||!!unresolved||inFlight||reviewing;
  const token=(n:bigint|undefined)=> <Token value={n===undefined?"—":format(n)}/>;
  const open=(kind:Modal)=>{playSound("uiClick");setInput("");setModal(kind);};
  const modalMax=modal==="unstake"?p?.staked??0n:s?.balance??0n;
  async function act(action:Action,raw?:bigint){
    if(!tokenEnabled)return;
    if(!wallet||!walletId||!s||loading||error||lock.current||reviewLock.current||!isCurrent())return;
    if(pendingSubmission(walletId)||submissionInFlight(walletId)){showNotice("error","Review the previous wallet transaction before continuing.");return;}
    if(!freshSnapshot(s.at)){showNotice("error","Balances are being refreshed. Try again shortly.");void refresh(true);return;}
    lock.current=true;setBusy(action);
    try{
      // Never submit using a cached balance or quote. Wallet approval still required.
      const fresh=await loadSnapshot(connection,wallet,true).catch(()=>{if(active.current&&isCurrent())setError("Unable to load DRIPZ data. Please retry.");throw Error("Unable to load DRIPZ data. Please retry.");});if(!active.current||!isCurrent())return;
      if(!freshSnapshot(fresh.at)){setError("DRIPZ data is stale. Please retry.");throw Error("DRIPZ data is stale. Please retry.");}
      lastSnapshot.current=fresh;setSnapshot(fresh);setNow(Date.now());setError("");
      const fp=fresh.player,fr=projectDripzRewards(fresh.reward,fresh.now);let tx:Transaction;
      if(action==="convert"){
        if(fresh.paused&8)throw Error("XP conversion is currently paused.");
        const maxXp=fp.totalXp-fp.spentXp;const q=quoteDripzConversion(fr,maxXp);
        const terms=conversionTerms(available,quote?.minimum??0n,maxXp,q);
        tx=await buildReward(connection,wallet,"redeemXp",terms.maxXp,terms.minimum);
      }else if(action==="stake"||action==="unstake"){
        if(action==="stake"&&(fresh.paused&16))throw Error("Staking is currently paused.");
        if(!raw||raw<=0n||raw>(action==="stake"?fresh.balance:fp.staked))throw Error("Amount exceeds your current balance.");
        tx=await buildReward(connection,wallet,action,raw);
      }else if(action==="claim"){
        const due=fp.stakePending+((fr.index-fp.stakeIndex)*fp.staked+fp.stakeFraction)/SCALE;
        if(due===0n)throw Error("No staking rewards are available yet.");tx=await buildReward(connection,wallet,"claimStake");
      }else if(action==="burn"){
        if(!raw||raw<=0n||raw>fresh.balance||!fresh.ataExists)throw Error("Amount exceeds your current DRIPZ balance.");
        const data=Buffer.alloc(10);data[0]=15;data.writeBigUInt64LE(raw,1);data[9]=6;
        tx=new Transaction().add(new TransactionInstruction({programId:TOKEN,keys:[{pubkey:ataFor(wallet),isSigner:false,isWritable:true},{pubkey:MINT,isSigner:false,isWritable:true},{pubkey:wallet,isSigner:true,isWritable:false}],data}));
      }else{
        if(fresh.ataExists){feedback("uiSuccess");showNotice("success","Token account is ready.");return;}
        tx=new Transaction().add(new TransactionInstruction({programId:ATA,keys:[{pubkey:wallet,isSigner:true,isWritable:true},{pubkey:ataFor(wallet),isSigner:false,isWritable:true},{pubkey:wallet,isSigner:false,isWritable:false},{pubkey:MINT,isSigner:false,isWritable:false},{pubkey:SystemProgram.programId,isSigner:false,isWritable:false},{pubkey:TOKEN,isSigner:false,isWritable:false}],data:Buffer.from([1])}));
      }
      if(!active.current||!isCurrent())return;
      await sendChecked(connection,wallet,tx,(transaction,c,options)=>{
        if(!active.current||!isCurrent()||c!==connection)throw new WalletContextChangedError("Wallet changed. Reopen the action with your current wallet.");
        if(!freshSnapshot(fresh.at))throw new WalletContextChangedError("DRIPZ data expired before wallet approval. Refresh and try again.");
        return sendTransaction(transaction,c,options);
      });
      invalidateSnapshot(connection);
      if(!active.current||!isCurrent())return;
      feedback("uiSuccess");
      setModal(action==="stake"||action==="unstake"||action==="claim"?"staking":null);showNotice("success",({convert:"XP conversion confirmed",stake:"Stake confirmed",unstake:"Unstake confirmed",burn:"Burn confirmed",claim:"Staking reward claimed",register:"Token account ready"})[action]);await refresh(true,false,true);
    }catch(e){if(active.current&&isCurrent()){feedback("uiError");const rawMessage=e instanceof Error?e.message:"";
      const known=["Unable to load DRIPZ data. Please retry.","Your available XP changed. Review the updated quote and try again.","DRIPZ data is stale. Please retry.","XP conversion is currently paused.","No XP can be converted with the available reward pool.","The conversion quote changed. Review the updated amount and try again.","Staking is currently paused.","Amount exceeds your current balance.","No staking rewards are available yet.","Amount exceeds your current DRIPZ balance.","Wallet changed. Reopen the action with your current wallet."];
      const ambiguous=e instanceof SubmissionUncertainError||!!pendingSubmission(walletId);
      const message=ambiguous?"Transaction status is unknown. Review the previous transaction before continuing.":known.includes(rawMessage)?rawMessage:/user (?:rejected|declined|cancelled|canceled|denied)|(?:request|signature) rejected by (?:the )?user/i.test(rawMessage)?"Wallet approval cancelled or rejected.":"Action could not be completed. Check your wallet and refresh.";
      if(!ambiguous&&!known.includes(rawMessage)){invalidateSnapshot(connection);await refresh(true,false,true);}
      showNotice("error",message);}}
    finally{lock.current=false;if(active.current&&isCurrent())setBusy(null);}
  }
  async function reviewTransaction(){
    if(!walletId||!active.current||!isCurrent()||lock.current||reviewLock.current||submissionInFlight(walletId))return;
    reviewLock.current=true;setReviewing(true);
    try{
      const result=await checkPendingSubmission(connection,walletId);
      if(!active.current||!isCurrent())return;
      if(result==="pending"){
        showNotice("error","Status is still unknown. Check wallet history. If no signature was returned, use Jackpot transaction recovery for manual review.");
        return;
      }
      // Any recovered result can change balances or pool allocation.
      invalidateSnapshot(connection);setModal(null);
      await refresh(true,false,true);
      showNotice(result==="failed"?"error":"success",result==="confirmed"?"Previous transaction confirmed. Do not repeat it.":result==="failed"?"Previous transaction failed.":"No unresolved transaction remains.");
    }catch{showNotice("error","Could not check transaction status. Try again later.");}
    finally{reviewLock.current=false;if(active.current&&isCurrent())setReviewing(false);}
  }
  const recoveryNotice=unresolved?<div className="drxNotice" role="status"><span>Previous wallet transaction needs review.</span><button type="button" disabled={inFlight||!!busy||reviewing} onClick={()=>void reviewTransaction()}>{reviewing?"Checking…":"Check status"}</button></div>:null;
  function confirm(){if(lock.current)return;playSound("uiClick");try{if(modal!=="stake"&&modal!=="unstake"&&modal!=="burn")return;const raw=parseAmount(input);if(raw>modalMax)throw Error("Amount exceeds available balance.");void act(modal,raw);}catch(e){feedback("uiError");showNotice("error",e instanceof Error?e.message:"Invalid amount");}}
  const viewAmount=(n:bigint|undefined)=>n===undefined?"—":format(n,6,6);
  const burnt=s?estimatedBurned(s.supply):null;
  const amountModal=modal==="stake"||modal==="unstake"||modal==="burn";
  const modalTitle=modal==="convert"?"Convert XP":modal==="staking"?"Staking":modal==="distribution"?"Distribution":modal==="burn"?"Burn $DRIPZ":modal==="unstake"?"Unstake $DRIPZ":"Stake $DRIPZ";
  return <div ref={outer} className="drxOuter" data-dripz-weather-region="page" style={{"--drx-bg":`url(${BG})`} as CSSProperties}><style>{CSS}</style><SeasonalBackdrop /><main className="drxMain" data-dripz-weather-content>
    <section data-dripz-weather-surface="token-overview" className="drxOverview" aria-label="Token overview">
      <Metric label="Total supply">{token(s?.supply)}</Metric>
      <Metric label="Estimated burned">{token(burnt??undefined)}<small className="drxBurnNote">{!s?"Awaiting mint data":burnt===null?"Supply exceeds original baseline":s.mintingEnabled?"Net supply change · minting enabled":"Based on 1M initial supply"}</small></Metric>
    </section>
    <section data-dripz-weather-surface="token-balance" className="drxBalance"><div><span className="drxLabel">Balance</span><Token value={wallet?viewAmount(s?.balance):"—"} large/><small>{wallet?`${wallet.toBase58().slice(0,6)}…${wallet.toBase58().slice(-5)}`:"Connect your wallet to manage tokens"}</small></div><button className="drxDanger" disabled={disabled||!s?.balance} onClick={()=>open("burn")}><Icon kind="burn"/> Burn</button></section>
    <nav data-dripz-weather-surface="token-actions" className="drxNav" aria-label="Token actions">
      {([ ["convert","Convert","XP to $DRIPZ","convert"], ["staking","Staking","Manage tokens & rewards","stake"], ["distribution","Distribution","Reward pool & stages","distribution"] ] as const).map(([id,label,detail,icon])=><button type="button" key={id} disabled={!!busy||reviewing} onClick={()=>open(id)}><span className="drxIcon"><Icon kind={icon}/></span><span><strong>{label}</strong><small>{detail}</small></span><Icon kind="arrow"/></button>)}
    </nav>
    {wallet&&s&&!s.ataExists&&<button className="drxRegister" disabled={disabled} onClick={()=>{playSound("uiClick");void act("register");}}>{busy==="register"?"Creating…":"Create token account"}</button>}
    {!modal&&recoveryNotice}
    {stale&&!error&&!loading&&<div className="drxNotice" role="status"><span>Balances need refreshing.</span><button type="button" disabled={!!busy||reviewing} onClick={()=>void refresh(true,true)}>Refresh</button></div>}
    {loading&&<div className="drxStatus" role="status"><span className="drxSpinner"/> {s?"Updating balances…":"Loading on-chain balances…"}</div>}
    {error&&<div className="drxNotice" role="status"><span>{error} {s?"Showing last loaded values. Actions disabled until refreshed.":""}</span><button type="button" onClick={()=>{playSound("uiClick");void refresh(true,true);}} disabled={loading||!!busy}>Retry</button></div>}
    <footer className="drxFooter"></footer>
  </main>{modal&&typeof document!=="undefined"&&createPortal(<div className="drxOverlay" onMouseDown={e=>{if(e.target===e.currentTarget&&!lock.current){playSound("uiClick");setModal(null);}}}><div className="drxDialog" data-dripz-weather-region="panel" data-dripz-weather-position="relative" ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="drx-dialog-title">
      <SeasonalBackdrop mode="panel" /><div data-dripz-weather-surface="token-dialog-header" className="drxHead"><span className="drxIcon"><Icon kind={modal==="burn"?"burn":modal==="convert"?"convert":modal==="distribution"?"distribution":"stake"}/></span><h2 id="drx-dialog-title">{modalTitle}</h2><button className="drxClose" type="button" aria-label="Close" disabled={!!busy} onClick={()=>{playSound("uiClick");setModal(null);}}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      {modal==="convert"&&<><div className="drxExchange"><div><span>Available XP</span><strong>{wallet&&p?format(available,6,6):"—"}<small> XP</small></strong></div><span className="drxArrow"><Icon kind="arrow"/></span><div><span>Estimated receive</span><strong><Token value={wallet&&quote?format(quote.tokens,6,6):"—"}/></strong></div></div><div className="drxMetrics"><Metric label="Lifetime XP">{wallet&&p?format(p.totalXp,6,6):"—"}</Metric><Metric label="Converted XP">{wallet&&p?format(p.spentXp,6,6):"—"}</Metric></div>{quote&&wallet&&quote.tokens>0n&&<div className="drxQuote"><span>Minimum receive <Token value={exact(quote.minimum)}/></span><span>Estimated XP used: {format(quote.spent,6,6)}</span>{quote.remaining>0n&&<span>Estimated XP remaining: {format(quote.remaining,6,6)}</span>}</div>}<button className="drxPrimary" disabled={disabled||!quote||quote.tokens===0n||!!((s?.paused??0)&8)} onClick={()=>{playSound("uiClick");void act("convert");}}>{busy==="convert"?"Confirming conversion…":"Convert all XP"}<Icon kind="arrow"/></button><p className="drxNote">{s&&(s.paused&8)?"Conversions paused.":""}</p></>}
      {modal==="staking"&&<><div className="drxStakeBalance"><span>Your staked balance</span><Token value={wallet?viewAmount(p?.staked):"—"} large/></div><div className="drxMetrics"><Metric label="Estimated claimable">{token(wallet&&s?pending:undefined)}</Metric><Metric label="Network staked">{token(r?.totalStaked)}</Metric></div><div className="drxRate"><span>Configured daily rate</span><b>{r?(stage<5&&r.funded>r.allocated?format(r.rates[stage],2,2) : "0") : "—"}{r?"%":""}</b></div><div className="drxButtons"><button className="drxPrimary" disabled={disabled||!s?.balance||!!((s?.paused??0)&16)} onClick={()=>open("stake")}>Stake</button><button disabled={disabled||!p?.staked} onClick={()=>open("unstake")}>Unstake</button></div><button className="drxClaim" disabled={disabled||pending===0n} onClick={()=>{playSound("uiClick");void act("claim");}}>{busy==="claim"?"Claiming…":"Claim staking rewards"}<Icon kind="arrow"/></button><p className="drxNote"></p></>}
      {modal==="distribution"&&<><div className="drxStageBadge">{r?stage===5?"Complete":`Stage ${stage+1} / 5`:"Awaiting pool data"}</div><div className="drxStages">{[0,1,2,3,4].map(i=>{const allocated=r?min(r.cap,r.allocated>r.cap*BigInt(i)?r.allocated-r.cap*BigInt(i):0n):0n;return <div key={i} className={`drxStage ${r&&i===stage?"drxStageActive":""} ${r&&i<stage?"drxStageDone":""}`}><span>{r&&i<stage?<Icon kind="check"/>:String(i+1).padStart(2,"0")}</span><div><b>Stage {i+1}</b><small>{r?`${format(r.cost[i]*1000n)} XP / DRIPZ · ${format(r.rates[i],2,2)}% daily`:"—"}</small></div><div className="drxStageTrack"><i style={{width:`${r?percent(allocated,r.cap):0}%`}}/></div></div>;})}</div><Progress label="Overall allocation" value={r?percent(r.allocated,r.cap*5n):0} detail={r?`${format(r.allocated)} / ${format(r.cap*5n)} DRIPZ allocated`:"Awaiting pool data"}/><div className="drxMetrics"><Metric label="Funded pool remaining">{token(r?r.funded-r.allocated:undefined)}</Metric><Metric label="Current stage remaining">{token(r?stage===5?0n:r.cap-r.allocated%r.cap:undefined)}</Metric></div><p className="drxNote"></p></>}
      {amountModal&&<>
        <p className="drxNote">{modal==="burn"?"Burning permanently removes tokens from your wallet and reduces supply. This cannot be undone.":""}</p>
        <div className="drxAmountLabel"><span>Available</span><Token value={exact(modalMax)}/></div>
        <div className="drxAmount"><img src={LOGO} alt="DRIPZ"/><input aria-label="Token amount" value={input} onChange={e=>{const next=normalizeDripzAmount(e.target.value);if(next!==null){setInput(next);}}} placeholder="0.00" inputMode="decimal" disabled={!!busy} maxLength={32}/><button type="button" disabled={!!busy||modalMax===0n} onClick={()=>{playSound("uiClick");setInput(exact(modalMax));}}>MAX</button></div>
        <button className={modal==="burn"?"drxDanger":"drxPrimary"} disabled={disabled||!input||!!(modal==="stake"&&((s?.paused??0)&16))} onClick={confirm}>{busy?"Confirming…":modal==="burn"?"Permanently burn tokens":`Confirm ${modal}`}</button>
        {modal!=="burn"&&<button type="button" disabled={!!busy} onClick={()=>open("staking")}>Back to staking</button>}
      </>}
      {recoveryNotice}
      {stale&&!error&&<div className="drxNotice" role="status"><span>Balances need refreshing.</span><button type="button" disabled={loading||!!busy||reviewing} onClick={()=>void refresh(true,true)}>Refresh</button></div>}
      {error&&<div className="drxNote" role="status">{error}<button type="button" disabled={loading||!!busy} onClick={()=>{playSound("uiClick");void refresh(true,true);}}>Retry</button></div>}
      {!wallet&&modal!=="distribution"&&<p className="drxNote">Connect your wallet to use this feature.</p>}
    </div></div>,document.body)}</div>;
}
const CSS = `
.drxOuter{--drx-space:calc(100dvh - 70px);position:relative;isolation:isolate;height:var(--drx-space);min-height:0;width:100%;box-sizing:border-box;padding:clamp(10px,2vh,22px) clamp(10px,2vw,24px);background:#080b13;color:#f2f3f8;display:flex;justify-content:center;align-items:flex-start;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.drxOuter:before,.drxOuter:after{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none}.drxOuter:before{background:var(--drx-bg) center/cover no-repeat}.drxOuter:after{background:linear-gradient(180deg,rgba(5,9,20,.34),rgba(5,9,20,.68))}
.drxMain,.drxDialog{font-family:inherit;font-variant-numeric:tabular-nums;color:#f2f3f8}.drxMain *, .drxDialog *{box-sizing:border-box}.drxMain{width:min(100%,760px);min-width:0;display:flex;flex-direction:column;gap:12px;margin-block:auto;flex:none}
.drxOverview,.drxBalance,.drxNav>button,.drxNotice{background:linear-gradient(135deg,rgba(29,36,55,.68),rgba(12,17,30,.72));border:1px solid rgba(193,207,239,.16);box-shadow:inset 0 1px 0 rgba(255,255,255,.055),0 14px 35px rgba(0,0,0,.22);backdrop-filter:blur(18px) saturate(125%);-webkit-backdrop-filter:blur(18px) saturate(125%)}
.drxOverview{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));padding:18px 10px;border-radius:24px;animation:drxAppear .35s ease-out both}.drxOverview>.drxMetric{padding:3px 18px;background:none;border:none;border-radius:0}.drxOverview>.drxMetric+.drxMetric{border-left:1px solid rgba(192,207,239,.13)}.drxOverview .drxMetric>strong{font-size:clamp(17px,3vw,27px);display:flex;flex-direction:column;gap:5px}.drxBurnNote{display:block;font-size:10px;color:#a4aec3;font-weight:500;line-height:1.35}
.drxBalance{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:20px 24px;border-radius:24px;animation:drxAppear .42s ease-out both}.drxBalance>div{min-width:0;display:flex;flex-direction:column;gap:7px}.drxLabel,.drxBalance small{font-size:12px;color:#adb8ce}.drxBalance small{font-size:11px;overflow-wrap:anywhere}.drxToken{display:inline-flex;align-items:center;gap:7px;max-width:100%;min-width:0;vertical-align:middle}.drxToken img{width:18px;height:18px;object-fit:contain;flex:none}.drxToken>span{overflow-wrap:anywhere;min-width:0}.drxTokenLarge{font-size:clamp(22px,4vw,32px);letter-spacing:-.03em;font-weight:850}.drxTokenLarge img{width:28px;height:28px}
.drxMain button,.drxDialog button{appearance:none;font:inherit;font-size:13px;font-weight:750;cursor:pointer;color:#eff2fa;border:1px solid rgba(185,198,225,.22);border-radius:999px;background:rgba(164,180,217,.09);padding:9px 17px;min-height:40px;transition:background .18s,border-color .18s,transform .18s;max-width:100%;line-height:1.3}.drxMain button:hover:not(:disabled),.drxDialog button:hover:not(:disabled){background:rgba(177,191,222,.18);border-color:rgba(190,205,238,.42)}.drxMain button:active:not(:disabled),.drxDialog button:active:not(:disabled){transform:translateY(1px)}.drxMain button:disabled,.drxDialog button:disabled{opacity:.4;cursor:not-allowed}.drxMain button:focus-visible,.drxMain a:focus-visible,.drxDialog button:focus-visible{outline:2px solid #c6d4e9;outline-offset:3px}.drxMain .drxDanger,.drxDialog .drxDanger{display:flex;justify-content:center;align-items:center;gap:7px;background:rgba(155,70,84,.12);border-color:rgba(222,139,151,.3);color:#f4b9c0}.drxMain .drxDanger:hover:not(:disabled),.drxDialog .drxDanger:hover:not(:disabled){background:rgba(155,70,84,.23);border-color:#d58d97}.drxDanger svg{width:16px;height:16px;flex:none}
.drxNav{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}.drxNav>button{display:flex;align-items:center;text-align:left;gap:10px;position:relative;padding:10px 13px;min-width:0;min-height:67px;border-radius:999px;animation:drxAppear .48s ease-out both}.drxNav>button>span:nth-child(2){display:flex;flex:1;flex-direction:column;gap:4px;min-width:0}.drxNav strong{font-size:14px;color:#f0f2fa;letter-spacing:-.02em}.drxNav small{font-size:10px;color:#aab5ca;font-weight:500;line-height:1.3}.drxNav>button>svg{width:15px;height:15px;flex:none;color:#aab6cb}.drxIcon{display:grid;place-items:center;flex:none;width:37px;height:37px;background:rgba(175,191,224,.08);border:1px solid rgba(185,198,225,.15);color:#c0cce4;border-radius:50%}.drxIcon svg{width:19px;height:19px}
.drxRegister{align-self:center}.drxFooter{text-align:center;font-size:10px;color:#9ca9bf;padding:3px}.drxStatus{font-size:12px;display:flex;align-items:center;justify-content:center;gap:8px;color:#b7c3d8}.drxSpinner{width:13px;height:13px;border:2px solid rgba(190,204,230,.2);border-top-color:#c0cce4;border-radius:50%;animation:drxSpin .7s linear infinite}.drxNotice{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 14px;border-radius:18px;font-size:12px;overflow-wrap:anywhere}.drxNotice a{color:#cfdbf3}.drxNotice button{min-height:30px;padding:4px 12px;flex:none}.drxError,.drxDialogError{color:#f4b4bf}.drxSuccess{color:#b0dec8;border-color:rgba(128,181,160,.2)}
.drxOverlay{position:fixed;inset:0;z-index:100000;display:flex;align-items:flex-start;justify-content:center;background:rgba(3,6,13,.65);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);padding:12px;box-sizing:border-box;color:#f1f0f6;overflow:auto;overscroll-behavior:contain}.drxDialog{width:min(470px,100%);flex:none;max-height:calc(var(--drx-modal-space,100dvh) - 24px);overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box;display:flex;flex-direction:column;gap:12px;padding:19px;margin-block:auto;border:1px solid rgba(201,215,244,.21);background:linear-gradient(145deg,rgba(33,41,62,.88),rgba(12,17,30,.92));backdrop-filter:blur(24px) saturate(130%);-webkit-backdrop-filter:blur(24px) saturate(130%);border-radius:25px;box-shadow:inset 0 1px 0 rgba(255,255,255,.07),0 26px 90px rgba(0,0,0,.48);outline:none;animation:drxAppear .22s ease-out both;scrollbar-width:thin}.drxDialog>*{flex-shrink:0}.drxHead{display:flex;align-items:center;gap:10px}.drxHead h2{margin:0;flex:1;font-size:19px;letter-spacing:-.025em}.drxDialog .drxClose{display:flex;align-items:center;justify-content:center;width:34px;height:34px;min-height:34px;min-width:34px;padding:0;flex:none;border-radius:50%;line-height:1;box-sizing:border-box}.drxDialog .drxClose svg{display:block;width:18px;height:18px;flex:none}
.drxMetric{display:flex;flex-direction:column;gap:6px;background:rgba(7,12,23,.29);border:1px solid rgba(185,198,225,.11);border-radius:15px;padding:11px;min-width:0}.drxMetric>span{font-size:11px;font-weight:650;color:#adb9cf}.drxMetric>strong{font-size:15px;min-width:0;overflow-wrap:anywhere}.drxMetrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.drxExchange{display:grid;grid-template-columns:minmax(0,1fr) 24px minmax(0,1fr);align-items:center;gap:8px;padding:13px 11px;background:rgba(7,12,23,.35);border:1px solid rgba(185,198,225,.13);border-radius:16px}.drxExchange>div{display:flex;flex-direction:column;gap:7px;min-width:0}.drxExchange>div>span,.drxStakeBalance>span:first-child{font-size:11px;color:#adb9cf}.drxExchange strong{font-size:18px;overflow-wrap:anywhere;min-width:0}.drxExchange strong small{font-size:11px;color:#adb9cf}.drxArrow{display:grid;place-items:center;color:#b9c6df}.drxQuote{display:flex;flex-direction:column;gap:5px;font-size:11px;color:#b5bfd1}.drxQuote>span:first-child,.drxRate,.drxProgress>div:first-child{display:flex;align-items:center;justify-content:space-between;gap:8px}.drxDialog .drxPrimary{background:linear-gradient(110deg,rgba(102,117,158,.68),rgba(72,87,126,.75));border-color:rgba(191,207,242,.3);color:#fff;display:flex;align-items:center;justify-content:center;gap:8px}.drxDialog .drxPrimary:hover:not(:disabled){background:linear-gradient(110deg,rgba(125,143,186,.75),rgba(87,104,148,.8))}.drxNote{margin:0;font-size:11px;line-height:1.45;color:#b0bdd1}.drxStakeBalance{padding:13px;background:rgba(7,12,23,.35);border:1px solid rgba(185,198,225,.13);border-radius:16px;display:flex;flex-direction:column;gap:7px}.drxRate{font-size:12px;color:#b4bed0}.drxRate b{color:#eeeef5}.drxButtons{display:grid;grid-template-columns:1fr 1fr;gap:9px}.drxClaim{display:flex;align-items:center;justify-content:center;gap:8px}
.drxStageBadge{font-size:12px;color:#c1cce2}.drxStages{display:flex;flex-direction:column;gap:5px}.drxStage{display:grid;grid-template-columns:26px minmax(0,1fr) 42px;align-items:center;gap:8px;padding:7px;border:1px solid rgba(185,198,225,.11);border-radius:12px;background:rgba(7,12,23,.24)}.drxStage>span{display:grid;place-items:center;border-radius:50%;height:26px;background:rgba(185,198,225,.1);color:#c0cce2;font-size:11px;font-weight:800}.drxStage>span svg{width:15px;height:15px}.drxStage>div:nth-child(2){display:flex;flex-direction:column;gap:3px;min-width:0}.drxStage b{font-size:12px}.drxStage small{font-size:10px;color:#aebbd0;overflow-wrap:anywhere}.drxStageActive{border-color:rgba(185,198,225,.4);background:rgba(185,198,225,.075)}.drxStageActive>span{background:rgba(133,153,197,.45);color:#fff}.drxStageDone>span{color:#b0dec8}.drxStageTrack,.drxTrack{height:5px;overflow:hidden;background:rgba(255,255,255,.09);border-radius:999px}.drxStageTrack i,.drxTrack i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#788cae,#becbe2)}.drxProgress{display:flex;flex-direction:column;gap:5px;font-size:12px;color:#c6d0e2}.drxProgress small{font-size:11px;color:#a9b7cc}.drxTrack{height:7px}
.drxAmountLabel{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:12px;color:#b6c2d5}.drxAmount{display:flex;align-items:center;gap:10px;border:1px solid rgba(177,193,220,.22);background:rgba(5,10,20,.38);border-radius:999px;padding:9px 12px;box-shadow:none;transition:border-color .18s,background .18s}.drxAmount:focus-within{border-color:rgba(198,214,237,.52);background:rgba(5,10,20,.48);box-shadow:none}.drxAmount img{width:23px;height:23px;object-fit:contain;flex:none}.drxDialog .drxAmount input,.drxDialog .drxAmount input:focus,.drxDialog .drxAmount input:focus-visible{appearance:none;min-width:0;width:100%;background:transparent!important;border:0!important;box-shadow:none!important;outline:0!important;filter:none!important;font:inherit;font-size:21px;line-height:1.35;color:#f5f7fb;padding:0;margin:0;caret-color:#e1e9f8}.drxDialog .drxAmount input::placeholder{color:#8492ab}.drxAmount button{min-height:29px;padding:5px 12px;font-size:11px;flex:none}.drxDialogError{font-size:12px;line-height:1.4;overflow-wrap:anywhere}.drxDialogError button{margin-left:8px}
@keyframes drxSpin{to{transform:rotate(360deg)}}@keyframes drxAppear{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}
@media(max-width:650px){.drxMain{gap:10px}.drxOverview{padding:14px 3px;border-radius:20px}.drxOverview>.drxMetric{padding:3px 10px}.drxOverview .drxMetric>strong{font-size:clamp(14px,4vw,21px)}.drxBalance{padding:15px;border-radius:20px}.drxNav{gap:7px}.drxNav>button{flex-direction:column;justify-content:center;align-items:center;text-align:center;gap:5px;min-height:76px;padding:9px 5px}.drxNav>button>span:nth-child(2){flex:none}.drxNav strong{font-size:12px}.drxNav small,.drxNav>button>svg{display:none}.drxNav .drxIcon{width:30px;height:30px}.drxNav .drxIcon svg{width:17px;height:17px}.drxDialog{padding:15px;gap:10px}.drxDialog .drxMetric{padding:9px}.drxDialog .drxToken{gap:5px}.drxDialog .drxToken img{width:15px;height:15px}.drxDialog .drxTokenLarge img{width:23px;height:23px}.drxExchange strong{font-size:16px}}
@media(max-height:720px){.drxOuter{padding-block:10px}.drxMain{gap:9px}.drxOverview{padding-block:12px}.drxBalance{padding-block:13px}.drxDialog{gap:9px;padding:15px}.drxStages{gap:4px}.drxStage{padding:5px 7px}.drxStage>span{height:24px}.drxDialog .drxMetric{padding:8px 10px}.drxProgress{gap:4px}.drxDialog .drxNote{line-height:1.35}}
@media(max-height:560px){.drxOuter{padding-block:6px}.drxMain{gap:6px}.drxOverview{padding-block:9px}.drxBalance{padding-block:9px}.drxNav>button{min-height:53px}.drxFooter{padding:1px}.drxOverlay{padding:7px}.drxDialog{max-height:calc(var(--drx-modal-space,100dvh) - 14px);gap:7px;padding:12px}.drxStage{padding:4px 6px}.drxStage>span{height:22px}.drxDialog .drxMetric{gap:3px;padding:7px}.drxHead h2{font-size:17px}}
@media(prefers-reduced-motion:reduce){.drxOuter *,.drxDialog,.drxDialog *{animation:none!important;transition:none!important}}
`;
