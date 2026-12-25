import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useChatModeration } from '@/lib/chatModeration';
import { StaffBadge, PlayerChatControls } from '@/components/ChatModerationControls';
import { playSound } from '@/audio';
import { notify } from '../notifications/index';
import { createPortal } from 'react-dom';
import { useConnection } from '@solana/wallet-adapter-react';
import { PublicKey, type Connection } from '@solana/web3.js';
import { account, playerKey, cachedRounds, invalidateRounds } from '@/solana/actions';
import { safeProfileImage } from '@/lib/jackpotSafety';
import { profileName, exactLevel, playerProgress, parsePublicMetadata, referralLink, validateProfileHistory, readWithTimeout, createPopupCache, type PublicMetadata } from '@/lib/profilePopupSafety';
import DripzImg from '@/assets/dripz.png';
import SolanaImg from '@/assets/solana.png';
import { collectProfileRounds, summarizeProfileRounds, formatProfileSol, profileChartZoom, profileChartAxis } from '@/lib/playerProfileStats';
import type { ProfileRound, ProfileGame } from '@/lib/playerProfileStats';

export type PlayerProfilePopupProps = {
  accountId: string;
  onClose: () => void;
  fallbackName?: string;
  fallbackAvatar?: string;
  fallbackLevel?: number;
  chatMessageId?: string;
};
type GameResult = { state: 'loading' | 'ready' | 'error'; rows: ProfileRound[] };
type Identity = { name: string; avatar: string; level: number | null; xpMilli: bigint | null; verifiedName: string };
import { mainnetEdgeUrl } from "@/lib/mainnetEdge";
import { readOnlyMode } from "@/solana/deployment";
const PROFILE_API = readOnlyMode ? "" : mainnetEdgeUrl(import.meta.env.VITE_DRIPZ_PROFILE_API,"dripz-profile-mainnet");
function validWallet(value:string):string|null {
  try { const wallet=new PublicKey(value).toBase58();return wallet===value?wallet:null; } catch { return null; }
}
async function readPublicMetadata(wallet:string):Promise<PublicMetadata|null> {
  if(!PROFILE_API)return null;
  const url=new URL(PROFILE_API);
  if((url.protocol!=='https:'&&!(import.meta.env.DEV&&url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname)))||url.username||url.password||url.search||url.hash)throw Error('Invalid profile API');
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10_000);
  try {
    const response=await fetch(`${PROFILE_API}/profiles/${encodeURIComponent(wallet)}`,{signal:controller.signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store'});
    if(!response.ok)throw Error('Shared profile unavailable');
    const raw=await response.json();
    return parsePublicMetadata(wallet,raw?.profile,safeProfileImage);
  } finally {clearTimeout(timer);}
}
const metadataCache=createPopupCache<Connection,PublicMetadata|null>((_c,wallet)=>readPublicMetadata(wallet),30_000);
const identityCache=createPopupCache<Connection,Identity>(async(connection,wallet)=>{
  const key=new PublicKey(wallet);
  const p=await readWithTimeout(account(connection,'core','player',playerKey(key),true));
  if(!p)return {name:'Player',avatar:logo,level:1,xpMilli:0n,verifiedName:''};
  if(!p.wallet?.equals(key))throw Error('Profile wallet mismatch');
  const progress=playerProgress(p.lifetimeUsdMicros);
  const verifiedName=profileName(p.username);
  return {name:verifiedName||'Player',avatar:avatarOf(p.url),...progress,verifiedName};
});
// Scope the dialog to the RPC as well as the target wallet; changing either
// discards all visible data, timers, chart selection and pending UI results.
const connectionIds=new WeakMap<Connection,number>();
let nextConnectionId=0;
function connectionId(connection:Connection):number {
  const existing=connectionIds.get(connection);
  if(existing!==undefined)return existing;
  const id=++nextConnectionId;connectionIds.set(connection,id);return id;
}
const emptyGame = (): GameResult => ({ state: 'loading', rows: [] });
const logo = DripzImg as string;
const sol = SolanaImg as string;
const nameOf = (v?: string) => profileName(v) || 'Player';
const avatarOf = (v?: unknown) => typeof v==='string' ? safeProfileImage(v)||logo : logo;
function colorFor(level: number) { return level >= 66 ? '#ef4444' : level >= 41 ? '#f59e0b' : level >= 26 ? '#3b82f6' : level >= 10 ? '#22c55e' : '#9ca3af'; }
function rgba(hex: string, a: number) { return `rgba(${parseInt(hex.slice(1,3),16)},${parseInt(hex.slice(3,5),16)},${parseInt(hex.slice(5,7),16)},${a})`; }


function SolValue({ value, signed = false, color }: { value: bigint; signed?: boolean; color?: string }) {
  return <span className="dpp-sol" style={{color}}><img src={sol} alt="SOL"/><span title={`${value.toString()} lamports`}>{formatProfileSol(value,signed)}</span></span>;
}
function PnlChart({ stats }: { stats: ReturnType<typeof summarizeProfileRounds> }) {
  const [visibleCount,setVisibleCount] = useState(30);
  const [selected,setSelected] = useState<number | null>(null);
  const window = useMemo(() => profileChartZoom(stats.sorted,visibleCount),[stats.sorted,visibleCount]);
  const axis = useMemo(() => profileChartAxis(window.values),[window.values]);
  if (!window.rounds.length || !window.values.length || axis.max<=axis.min) return null;
  const left=7, top=12, bottom=124;
  const tickLabel = (v: bigint) => (v/1_000_000_000n).toString();
  // Reserve space for the longest label, including the minus sign.
  const labelWidth = Math.max(35,...axis.ticks.map(v=>tickLabel(v).length*6+12));
  const right = Math.max(left+40,320-labelWidth);
  const y = (v: bigint) => top + Number((axis.max-v)*1_000_000n/(axis.max-axis.min))/1_000_000*(bottom-top);
  const points = window.values.map((v,i)=>({x:left+(right-left)*i/Math.max(1,window.values.length-1),y:y(v)}));
  const zeroY=y(0n);
  const line=points.map(p=>`${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
  const lastIndex=points.length-1;
  const last=points[lastIndex];
  const active=selected===null?null:Math.max(0,Math.min(lastIndex,selected));
  const activeRound=active!==null&&active>0?window.rounds[active-1]:null;
  const resultColor=(v:bigint)=>v<0n?'#f87171':v>0n?'#36d399':undefined;
  const zoom=(count:number|null)=>{if(count!==null){playSound('uiClick');setVisibleCount(count);setSelected(null);}};
  const selectAt=(svg:SVGSVGElement,clientX:number)=>{
    const rect=svg.getBoundingClientRect();
    if(rect.width<=0)return;
    const svgX=(clientX-rect.left)*320/rect.width;
    setSelected(Math.max(0,Math.min(lastIndex,Math.round((svgX-left)/(right-left)*lastIndex))));
  };
  const color=window.net>=0n?'#36d399':'#f87171';
  const date=(at:number)=>new Date(at).toLocaleDateString(undefined,{month:'short',day:'numeric'});
  return <section data-dripz-weather-surface="player-chart" className="dpp-chart">
    <div className="dpp-section-head"><span>PnL</span><SolValue value={window.net} signed color={color}/></div>
    <div className="dpp-chart-nav">
      <span className="dpp-caption" aria-live="polite">{window.count===stats.count?`${window.count} available rounds`:`Last ${window.count} rounds`}</span>
      <div className="dpp-chart-controls" role="group" aria-label="Performance chart zoom">
        <button type="button" aria-label="Zoom out" title="Zoom out to show more rounds" disabled={window.zoomOutCount===null} onClick={()=>zoom(window.zoomOutCount)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 10h10"/></svg></button>
        <button type="button" aria-label="Zoom in" title="Zoom in to show fewer rounds" disabled={window.zoomInCount===null} onClick={()=>zoom(window.zoomInCount)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 10h10M10 5v10"/></svg></button>
      </div>
    </div>
    <svg viewBox="0 0 320 137" role="img" tabIndex={0} aria-label={`Net result over rounds ${window.start+1} to ${window.end}: ${formatProfileSol(window.net,true)} SOL. Use arrow keys to inspect a round.`} className="dpp-plot"
      onPointerMove={e=>{if(e.pointerType==='mouse')selectAt(e.currentTarget,e.clientX);}}
      onPointerDown={e=>selectAt(e.currentTarget,e.clientX)}
      onPointerLeave={e=>{if(e.pointerType==='mouse')setSelected(null);}}
      onPointerCancel={()=>setSelected(null)}
      onBlur={()=>setSelected(null)}
      onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setSelected(i=>Math.max(0,Math.min(lastIndex,(i??lastIndex)+(e.key==='ArrowLeft'?-1:1))));}else if(e.key==='Home'||e.key==='End'){e.preventDefault();setSelected(e.key==='Home'?0:lastIndex);}}}>
      {axis.ticks.map(v=><g key={v.toString()}><line x1={left} x2={right} y1={y(v)} y2={y(v)} stroke={v===0n?'rgba(148,163,184,.44)':'rgba(148,163,184,.13)'} strokeDasharray={v===0n?'3 4':undefined}/><text x={right+7} y={y(v)} dominantBaseline="middle" fill={v===0n?'#d1d5db':'#94a3b8'} fontSize="10" fontWeight={v===0n?700:500}>{tickLabel(v)}</text></g>)}
      <polygon points={`${points[0].x},${zeroY} ${line} ${last.x},${zeroY}`} fill={color} opacity=".10"/>
      <polyline points={line} fill="none" stroke={color} strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
      <circle cx={last.x} cy={last.y} r="3.2" fill={color}/>
      {active!==null&&<g pointerEvents="none"><line x1={points[active].x} x2={points[active].x} y1={top} y2={bottom} stroke="#94a3b8" strokeDasharray="3 4"/><circle cx={points[active].x} cy={points[active].y} r="4" fill={color} stroke="#e2e8f0" strokeWidth="1.5"/></g>}
    </svg>
    <div className="dpp-section-head dpp-caption"><span>{date(window.rounds[0].at)}</span><span></span><span>{date(window.rounds[window.rounds.length-1].at)}</span></div>
    <div className={`dpp-inspect${active===null?' dpp-inspect-idle':''}`} aria-hidden={active===null}>
      {activeRound&&active!==null?<>
        <div className="dpp-inspect-round">{activeRound.game==='jackpot'?'Jackpot':'Coinflip'} · Round {window.start+active} · {new Date(activeRound.at).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})}</div>
        <div className="dpp-inspect-values"><span>Result <SolValue value={activeRound.payout-activeRound.wager} signed color={resultColor(activeRound.payout-activeRound.wager)}/></span><span>Window PnL <SolValue value={window.values[active]} signed color={resultColor(window.values[active])}/></span></div>
      </>:active===0?<><div className="dpp-inspect-round">Start of selected window</div><div className="dpp-inspect-values"><span>Window PnL <SolValue value={0n}/></span></div></>:null}
    </div>
  </section>;
}

// Use this component anywhere inside the site's Wallet/Connection provider.
// No additional RPC polling: loads only when opened or explicitly retried.
export default function PlayerProfilePopup(props: PlayerProfilePopupProps) {
  const {connection}=useConnection();
  return <PlayerProfileDialog key={`${connectionId(connection)}:${props.accountId}`} connection={connection} {...props}/>;
}
type LoadState='loading'|'ready'|'error';
type LoadPlan={identity:boolean;metadata:boolean;jackpot:boolean;coinflip:boolean};
const initialPlan=():LoadPlan=>({identity:true,metadata:true,jackpot:true,coinflip:true});
function PlayerProfileDialog({ accountId, onClose, fallbackName, fallbackAvatar, fallbackLevel, chatMessageId, connection }: PlayerProfilePopupProps & {connection:Connection}) {
  const wallet=useMemo(()=>validWallet(accountId),[accountId]);
  const moderation=useChatModeration(!!wallet);
  const [identity,setIdentity]=useState<Identity>(()=>({name:nameOf(fallbackName),avatar:avatarOf(fallbackAvatar),level:exactLevel(fallbackLevel),xpMilli:null,verifiedName:''}));
  const [metadata,setMetadata]=useState<PublicMetadata|null>(null);
  const [metadataState,setMetadataState]=useState<LoadState>('loading');
  const [identityState,setIdentityState]=useState<LoadState>('loading');
  const [games,setGames]=useState<{jackpot:GameResult;coinflip:GameResult}>(()=>({jackpot:emptyGame(),coinflip:emptyGame()}));
  const [filter,setFilter]=useState<ProfileGame>('all');
  const [attempt,setAttempt]=useState(0);
  const [retrying,setRetrying]=useState(false);
  const retryPending=useRef(false);
  const planRef=useRef<LoadPlan>(initialPlan());
  const forceRef=useRef<LoadPlan>({identity:false,metadata:false,jackpot:false,coinflip:false});
  const lastRetry=useRef(0);
  const retry=()=>{
    if(retryPending.current || !wallet || Date.now()-lastRetry.current<2000)return;
    lastRetry.current=Date.now();
    planRef.current={identity:identityState!=='ready',metadata:metadataState!=='ready',jackpot:games.jackpot.state!=='ready',coinflip:games.coinflip.state!=='ready'};
    forceRef.current={identity:identityState==='error',metadata:metadataState==='error',jackpot:games.jackpot.state==='error',coinflip:games.coinflip.state==='error'};
    retryPending.current=true;setRetrying(true);playSound('uiClick');setAttempt(n=>n+1);
  };
  const panel=useRef<HTMLDivElement>(null);
  const closeRef=useRef(onClose);closeRef.current=onClose;
  useEffect(()=>{
    let cancelled=false;
    let identityGeneration=0, metadataGeneration=0;
    let identityTimer:number|undefined,metadataTimer:number|undefined;
    let lastIdentity=0,lastMetadata=0;
    const controllerCurrent=()=>!cancelled;
    const finishRetry=(ok:boolean,message:string)=>{
      if(cancelled||!retryPending.current)return;
      retryPending.current=false;setRetrying(false);
      playSound(ok?'uiSuccess':'uiError');
      if(ok)notify.success(message);else notify.error(message);
    };
    if(!wallet){
      setIdentityState('error');setMetadataState('error');
      setGames({jackpot:{state:'error',rows:[]},coinflip:{state:'error',rows:[]}});
      finishRetry(false,'Invalid player wallet address.');return;
    }
    const target=wallet;
    const loadIdentity=async(force=false)=>{
      const generation=++identityGeneration;lastIdentity=Date.now();setIdentityState('loading');
      try{
        const value=await identityCache.read(connection,target,force);
        if(controllerCurrent()&&generation===identityGeneration){setIdentity(value);setIdentityState('ready');}
        return true;
      }catch{
        if(controllerCurrent()&&generation===identityGeneration){
          // Previously established display identity is still useful, but never
          // present stale XP or a referral as fresh verified data.
          setIdentity(old=>({...old,xpMilli:null,verifiedName:''}));setIdentityState('error');
        }
        return false;
      }
    };
    const loadMetadata=async(force=false)=>{
      const generation=++metadataGeneration;lastMetadata=Date.now();setMetadataState('loading');
      try{
        const value=await metadataCache.read(connection,target,force);
        if(controllerCurrent()&&generation===metadataGeneration){setMetadata(value);setMetadataState('ready');}
        return true;
      }catch{
        if(controllerCurrent()&&generation===metadataGeneration){setMetadata(null);setMetadataState('error');}
        return false;
      }
    };
    const loadGame=async(game:'jackpot'|'coinflip',kind:number,force=false)=>{
      setGames(old=>({...old,[game]:emptyGame()}));
      try {
        if(force)invalidateRounds(connection,kind);
        const raw=await readWithTimeout(cachedRounds(connection,kind),25_000);
        const rows=validateProfileHistory(collectProfileRounds(raw,target,game),game);
        if(controllerCurrent())setGames(old=>({...old,[game]:{state:'ready',rows}}));
        return true;
      } catch {
        if(controllerCurrent())setGames(old=>({...old,[game]:{state:'error',rows:[]}}));
        return false;
      }
    };
    const pending: [string,Promise<boolean>][]=[];
    const plan=attempt===0?initialPlan():planRef.current;
    if(plan.identity)pending.push(['profile and XP',loadIdentity(attempt>0&&forceRef.current.identity)]);
    if(plan.metadata)pending.push(['profile details',loadMetadata(attempt>0&&forceRef.current.metadata)]);
    if(plan.jackpot)pending.push(['Jackpot history',loadGame('jackpot',1,attempt>0&&forceRef.current.jackpot)]);
    if(plan.coinflip)pending.push(['Coinflip history',loadGame('coinflip',0,attempt>0&&forceRef.current.coinflip)]);
    void Promise.all(pending.map(async([label,p])=>await p?'':label)).then(results=>{
      const failures=results.filter(Boolean);
      finishRetry(!failures.length,failures.length?`Unable to load ${failures.join(', ')}. Please retry.`:'Player data refreshed successfully.');
    });
    // Other pages' events only invalidate data; never trust their payload.
    // Debounce and coalesce events, including those arriving during a read.
    const identityUpdated=(event:Event)=>{
      if((event as CustomEvent).detail?.accountId!==target)return;
      if(identityTimer!==undefined)window.clearTimeout(identityTimer);
      identityTimer=window.setTimeout(()=>{identityTimer=undefined;if(!cancelled)void loadIdentity(true);},Math.max(250,2000-(Date.now()-lastIdentity)));
    };
    const metadataUpdated=(event:Event)=>{
      if((event as CustomEvent).detail?.accountId!==target)return;
      if(metadataTimer!==undefined)window.clearTimeout(metadataTimer);
      metadataTimer=window.setTimeout(()=>{metadataTimer=undefined;if(!cancelled)void loadMetadata(true);},Math.max(250,2000-(Date.now()-lastMetadata)));
    };
    window.addEventListener('dripz-profile-updated',identityUpdated);
    window.addEventListener('dripz-profile-extras-updated',metadataUpdated);
    return ()=>{
      cancelled=true;
      if(identityTimer!==undefined)window.clearTimeout(identityTimer);
      if(metadataTimer!==undefined)window.clearTimeout(metadataTimer);
      window.removeEventListener('dripz-profile-updated',identityUpdated);
      window.removeEventListener('dripz-profile-extras-updated',metadataUpdated);
    };
  },[connection,wallet,attempt]);
  useEffect(()=>{
    const before=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const node=panel.current;
    node?.focus({preventScroll:true});
    // Preserve existing locks owned by another panel.
    const body=document.body, previousOverflow=body.style.overflow;
    if(previousOverflow!=='hidden')body.style.overflow='hidden';
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape'&&(node?.contains(document.activeElement)||document.activeElement===document.body)){
        e.preventDefault();e.stopPropagation();closeRef.current();
      }
    };
    window.addEventListener('keydown',key,true);
    return ()=>{
      window.removeEventListener('keydown',key,true);
      if(previousOverflow!=='hidden'&&body.style.overflow==='hidden')body.style.overflow=previousOverflow;
      if(before?.isConnected&&(node?.contains(document.activeElement)||document.activeElement===document.body))before.focus({preventScroll:true});
    };
  },[]);
  const referralUrl=metadataState==='ready'&&identityState==='ready'?referralLink(metadata,identity.verifiedName):'';
  const selected=filter==='all'?[games.jackpot,games.coinflip]:[games[filter]];
  const loading=selected.some(g=>g.state==='loading');
  const unavailable=selected.some(g=>g.state==='error');
  const stats=useMemo(()=>summarizeProfileRounds(filter==='all'?[...games.jackpot.rows,...games.coinflip.rows]:games[filter].rows),[games,filter]);
  const accent=colorFor(identity.level??1);
  const level=identity.level;
  // Match the v9 level curve: level L begins at 100*(L-1)^2 XP.
  const floor=level?100000n*BigInt(level-1)**2n:0n;
  const ceiling=level?100000n*BigInt(level)**2n:1n;
  const progress=level===100?100:level!==null&&identity.xpMilli!==null?Math.max(0,Math.min(100,Number((identity.xpMilli-floor)*10000n/(ceiling-floor))/100)):0;
  return createPortal(<div className="dpp-overlay" onClick={e=>{if(e.target===e.currentTarget)onClose();}}>
    <style>{css}</style>
    <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`${identity.name} player profile`} className="dpp-card" data-dripz-weather-region="panel" data-dripz-weather-position="relative" style={{'--dpp-accent':accent,'--dpp-glow':rgba(accent,.22),'--dpp-border':rgba(accent,.35)} as CSSProperties}
      onKeyDown={e=>{if(e.key!=='Tab')return;const items=Array.from(e.currentTarget.querySelectorAll<HTMLElement | SVGSVGElement>('button:not(:disabled), select:not(:disabled), textarea:not(:disabled), input:not(:disabled):not([type="hidden"]), a[href], .dpp-plot[tabindex="0"]')).filter(item=>item.getClientRects().length>0&&item.getAttribute('aria-disabled')!=='true'&&item.tabIndex>=0);if(!items.length){e.preventDefault();e.currentTarget.focus();return;}const first=items[0],last=items[items.length-1];if(!items.some(item=>item===document.activeElement)||(e.shiftKey?document.activeElement===first:document.activeElement===last)){e.preventDefault();(e.shiftKey?last:first).focus();}}}>
      <SeasonalBackdrop mode="panel" />
      <div data-dripz-weather-surface="player-hero" className={`dpp-hero${metadata?.banner ? ' dpp-hero-banner' : ''}`}>
        {metadata?.banner && <img key={metadata.banner} className="dpp-banner-image" src={metadata.banner} alt="" aria-hidden="true" draggable={false} referrerPolicy="no-referrer" onError={e=>{e.currentTarget.style.visibility='hidden';}}/>}
        <div className="dpp-avatar-ring" style={{boxShadow:`0 0 0 3px ${rgba(accent,.18)}, 0 14px 26px rgba(0,0,0,.35)`}}>
          {level!==null&&<span className="dpp-level" style={{color:accent,backgroundColor:rgba(accent,.14),border:`1px solid ${rgba(accent,.32)}`}}>Lvl {level}</span>}
          <img key={identity.avatar} src={identity.avatar} alt="" draggable={false} referrerPolicy="no-referrer" onError={e=>{if(e.currentTarget.getAttribute('src')!==logo)e.currentTarget.src=logo;}}/>
        </div>
        <div className="dpp-identity"><div className="dpp-name">{identity.name}{wallet&&<StaffBadge role={moderation.roles[wallet]}/>}</div>{identityState!=='ready'&&<div className="dpp-caption">{identityState==='loading'?'Loading player…':'Profile data unavailable'}</div>}</div>
        <button type="button" className="dpp-close" aria-label="Close profile" title="Close profile" onClick={()=>closeRef.current()}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15"/></svg></button>
      </div>
      {identityState==='ready'&&identity.xpMilli!==null&&level!==null&&<section className="dpp-xp"><div className="dpp-section-head"><span>Level progression</span><span className="dpp-caption">{level===100?'Max level':`Level ${level+1}`}</span></div><div role="progressbar" aria-label="Level progression" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)} className="dpp-bar"><div style={{width:`${progress}%`,background:accent}}/></div><div className="dpp-section-head dpp-caption"><span>{(identity.xpMilli/1000n).toLocaleString()} XP</span><span>{level===100?'100%':`${progress.toFixed(1)}%`}</span></div></section>}
      {metadata && (metadata.text || referralUrl) && <section data-dripz-weather-surface="player-bio" className="dpp-bio" aria-label="About me">
        <div className="dpp-section-head"><span>Bio</span></div>
        {metadata.text && <div className="dpp-bio-text">{metadata.text}</div>}
        {referralUrl && <a className="dpp-bio-link" onClick={()=>playSound('uiClick')} href={referralUrl} target="_blank" rel="noopener noreferrer">{referralUrl}</a>}
      </section>}
      {metadataState==='error'&&wallet&&<div className="dpp-caption" role="status" style={{marginBottom:8}}>Profile details unavailable.</div>}
      {wallet&&<PlayerChatControls key={`${moderation.wallet??"public"}:${wallet}:${chatMessageId??""}`} moderation={moderation} target={wallet} name={identity.name} messageId={chatMessageId}/>}
      <div className="dpp-section-head dpp-history-head"><span></span><div className="dpp-filters" role="group" aria-label="Game filter">{(['all','jackpot','coinflip'] as const).map(g=><button key={g} type="button" aria-pressed={filter===g} className={filter===g?'active':''} onClick={()=>{playSound('uiClick');setFilter(g);}}>{g==='all'?'All':g==='jackpot'?'Jackpot':'Coinflip'}</button>)}</div></div>
      {loading?<div className="dpp-empty" role="status">Loading game history…</div>:unavailable?<div className="dpp-empty" role="status">Game history unavailable. {filter==='all'?'Try an individual game or retry.':'Retry when RPC and archives are available.'}</div>:<>
        <div className="dpp-stats">{[{label:'Wagered',v:stats.wager},{label:'Biggest win',v:stats.biggest},{label:'Net PnL',v:stats.pnl,signed:true}].map(s=><div data-dripz-weather-surface="player-metric" className="dpp-stat" key={s.label}><span className="dpp-caption">{s.label}</span><SolValue value={s.v} signed={s.signed} color={s.signed?(s.v<0n?'#f87171':s.v>0n?'#36d399':undefined):undefined}/></div>)}</div>
        {stats.count>0?<PnlChart key={filter} stats={stats}/>:<div className="dpp-empty">No settled rounds in available history.</div>}
        <div className="dpp-caption" style={{textAlign:'center',margin:'4px 0 8px'}}>Based on available round records.</div>
        {stats.pending>0n&&<div className="dpp-pending">Unclaimed winnings included in net result: <SolValue value={stats.pending}/></div>}
      </>}
      {wallet&&(retrying||identityState==='error'||metadataState==='error'||games.jackpot.state==='error'||games.coinflip.state==='error')&&<button className="dpp-retry" type="button" disabled={retrying} onClick={retry}>{retrying?'Retrying…':'Retry profile data'}</button>}
    </div>
  </div>,document.body);
}
const css = `
.dpp-close{width:30px;height:30px;flex:0 0 30px;display:grid;place-items:center;align-self:flex-start;border-radius:10px;background:rgba(255,255,255,.05);border:1px solid rgba(148,163,184,.18);color:#c4b5fd;cursor:pointer;padding:0}
.dpp-close svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round}
.dpp-close:hover{background:rgba(103,65,255,.22);color:white}.dpp-close:focus-visible{outline:2px solid #a78bfa;outline-offset:2px}

.dpp-hero.dpp-hero-banner{position:relative;isolation:isolate;overflow:hidden;min-height:120px;padding:22px 14px;margin-bottom:9px;border-radius:13px;border:1px solid rgba(148,163,184,.22);background:#151b30}
.dpp-banner-image{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:center;z-index:-2;pointer-events:none}
.dpp-hero-banner::after{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(90deg,rgba(7,12,24,.72),rgba(7,12,24,.35)),linear-gradient(0deg,rgba(7,12,24,.48),transparent);pointer-events:none}
.dpp-hero-banner .dpp-name{color:#fff;text-shadow:0 2px 8px #000}.dpp-hero-banner .dpp-caption{color:#e2e8f0}

.dpp-bio{padding:11px 12px;border:1px solid rgba(148,163,184,.14);border-radius:13px;background:rgba(255,255,255,.025);margin-bottom:9px;display:grid;gap:7px;min-width:0}
.dpp-bio-text{font-size:12px;line-height:1.55;color:#d1d5db;white-space:pre-wrap;overflow-wrap:anywhere}
.dpp-bio-link{font-size:12px;line-height:1.45;color:#c4b5fd;overflow-wrap:anywhere;text-decoration:underline;text-underline-offset:2px}
.dpp-bio-link:focus-visible{outline:2px solid #a78bfa;outline-offset:2px;border-radius:3px}

.dpp-overlay{position:fixed;inset:0;z-index:6000;background:rgba(0,0,0,.55);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;touch-action:pan-y;color:#e5e7eb;font-family:inherit}
.dpp-card{width:min(448px,92vw);max-height:calc(100dvh - 32px);overflow:auto;overscroll-behavior:contain;touch-action:pan-y;box-sizing:border-box;border-radius:18px;border:1px solid var(--dpp-border);background:radial-gradient(900px 500px at 20% 0%,rgba(124,58,237,.18),transparent 55%),radial-gradient(700px 400px at 90% 20%,rgba(37,99,235,.18),transparent 55%),rgba(7,12,24,.98);box-shadow:0 24px 60px rgba(0,0,0,.65),0 0 26px var(--dpp-glow);padding:19px 16px 15px;outline:none;animation:dpp-enter .2s ease-out both;scrollbar-width:thin;scrollbar-color:#39425a transparent}
.dpp-card *{box-sizing:border-box}.dpp-hero{display:flex;align-items:center;gap:15px;padding:8px 5px 16px}.dpp-avatar-ring{width:64px;height:64px;flex:0 0 64px;border-radius:14px;border:1px solid rgba(148,163,184,.22);background:rgba(255,255,255,.03);display:flex;align-items:center;justify-content:center;position:relative;overflow:visible}.dpp-avatar-ring>img{width:60px;height:60px;border-radius:12px;object-fit:cover;display:block;background:rgba(0,0,0,.22)}.dpp-level{position:absolute;right:-7px;top:-9px;height:16px;padding:0 5px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-size:9px;font-weight:950;line-height:16px;white-space:nowrap;z-index:10;pointer-events:none;box-shadow:0 12px 22px rgba(0,0,0,.22);backdrop-filter:blur(8px)}.dpp-identity{min-width:0;flex:1}.dpp-name{font-size:19px;font-weight:950;overflow-wrap:anywhere;line-height:1.2;margin-bottom:4px}.dpp-caption{font-size:11px;color:#94a3b8;line-height:1.45;font-weight:600}.dpp-section-head{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;font-weight:800;min-width:0}.dpp-xp,.dpp-chart{padding:11px 12px;border:1px solid rgba(148,163,184,.14);border-radius:13px;background:rgba(255,255,255,.025);margin-bottom:9px}.dpp-bar{height:6px;display:flex;overflow:hidden;border-radius:999px;background:rgba(148,163,184,.14);margin:9px 0 6px}.dpp-bar>div{border-radius:999px;transition:width .3s ease}.dpp-history-head{margin:14px 0 9px;flex-wrap:wrap}.dpp-filters{display:flex;gap:3px;background:rgba(0,0,0,.23);border:1px solid rgba(148,163,184,.14);border-radius:9px;padding:3px}.dpp-filters button,.dpp-retry{font:inherit;color:#94a3b8;border:1px solid transparent;background:transparent;border-radius:6px;cursor:pointer;padding:5px 8px;font-size:11px}.dpp-filters button.active{color:#e5e7eb;background:rgba(103,65,255,.24);border-color:rgba(124,58,237,.34)}.dpp-filters button:focus-visible,.dpp-retry:focus-visible{outline:2px solid #a78bfa;outline-offset:2px}.dpp-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin-bottom:9px}.dpp-stat{padding:10px 8px;border-radius:12px;border:1px solid rgba(148,163,184,.14);background:rgba(255,255,255,.04);min-width:0}.dpp-stat>.dpp-caption{display:block;margin-bottom:6px}.dpp-sol{display:inline-flex;align-items:center;gap:4px;font-size:13px;font-weight:950;font-variant-numeric:tabular-nums;max-width:100%;overflow-wrap:anywhere;min-width:0}.dpp-sol img{width:13px;height:13px;object-fit:contain;flex:0 0 13px}.dpp-chart-nav{display:flex;justify-content:space-between;align-items:center;gap:6px;margin:8px 0 2px}.dpp-chart-controls{display:flex;align-items:center;gap:7px}.dpp-chart-controls button{display:grid;place-items:center;width:28px;height:26px;padding:0;border:1px solid rgba(148,163,184,.2);border-radius:7px;color:#c4b5fd;background:rgba(103,65,255,.14);cursor:pointer}.dpp-chart-controls button svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.dpp-chart-controls button:hover:not(:disabled){background:rgba(103,65,255,.3)}.dpp-chart-controls button:disabled{opacity:.3;cursor:default}.dpp-chart-controls button:focus-visible{outline:2px solid #a78bfa;outline-offset:2px}.dpp-plot{display:block;width:100%;height:auto;margin:6px 0 3px;cursor:crosshair;touch-action:pan-y}.dpp-plot:focus-visible{outline:2px solid #a78bfa;outline-offset:2px;border-radius:6px}.dpp-inspect{margin-top:7px;padding:7px 0 0;border-top:1px solid rgba(148,163,184,.14);min-height:51px;display:flex;flex-direction:column;gap:5px;color:#94a3b8;font-size:10px;line-height:1.4;pointer-events:none}.dpp-inspect-idle{visibility:hidden}.dpp-inspect-round{color:#d1d5db;font-weight:700;overflow-wrap:anywhere}.dpp-inspect-values{display:flex;gap:5px 12px;align-items:center;flex-wrap:wrap}.dpp-inspect-values>span{display:inline-flex;align-items:center;gap:4px;min-width:0}.dpp-inspect .dpp-sol{font-size:11px}.dpp-inspect .dpp-sol img{width:11px;height:11px;flex-basis:11px}@media(max-width:360px){.dpp-inspect{min-height:68px}}.dpp-empty{padding:25px 12px;text-align:center;color:#94a3b8;font-size:12px;background:rgba(255,255,255,.025);border:1px solid rgba(148,163,184,.14);border-radius:13px;margin-bottom:9px}.dpp-pending{display:flex;gap:6px;align-items:center;flex-wrap:wrap;color:#fbbf24;font-size:11px;margin:6px 0}.dpp-retry{display:block;margin:10px auto 0;border-color:rgba(124,58,237,.34);background:rgba(103,65,255,.16);color:#c4b5fd}@keyframes dpp-enter{from{opacity:0;transform:translateY(8px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}@media(prefers-reduced-motion:reduce){.dpp-card{animation:none}.dpp-bar>div{transition:none}}@media(max-width:360px){.dpp-card{padding:15px 10px}.dpp-stat{padding:8px 5px}.dpp-sol{font-size:12px}.dpp-history-head{gap:5px}}
`;
