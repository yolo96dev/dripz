import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { Connection } from "@solana/web3.js";
import { ticketTier } from "@/lib/jackpotAnimation";
import { buildReplayReel, replayChance, replayCoinAngle, replayEase, replayMultiplier, replaySol, type ReplayPlayer, type ReplayProfiles, type RoundReplayData } from "@/lib/roundReplayModel";
import "./RoundReplay.css";

const art = import.meta.glob("/src/assets/{dripz,solana,dripzheads,dripztails,winner}.png", {eager:true,query:"?url",import:"default"}) as Record<string,string>;
const logo = art["/src/assets/dripz.png"];
const solana = art["/src/assets/solana.png"];
const heads = art["/src/assets/dripzheads.png"];
const tails = art["/src/assets/dripztails.png"];
const background = art["/src/assets/winner.png"];
const DRIP_SHAPES = [
  "M0 0H120V16Q114 7 108 16C102 24 110 33 103 34S100 12 92 13Q83 10 79 19T70 18Q63 5 54 14C46 22 52 38 44 38S41 13 30 14Q20 9 17 23T9 23L0 16Z",
  "M0 0H120V12Q108 8 96 19T72 23Q61 23 53 15T29 13Q14 22 0 18Z",
  "M0 0H120V20Q111 7 106 18T97 22Q90 7 81 14C72 20 78 39 69 39S68 13 57 13Q47 8 42 20T32 23Q25 8 17 16T8 30L0 17Z",
  "M0 0H120V16Q112 9 106 19T94 21Q86 10 78 20T64 29Q57 29 56 19T39 15Q32 23 24 19T12 14L0 23Z",
  "M0 0H120V24Q112 10 104 20T90 28Q83 28 81 18T64 16Q54 33 43 22T25 15Q13 33 6 21L0 17Z M13 6a6 4 0 1 0 12 0a6 4 0 1 0 -12 0 M70 6a7 4 0 1 0 14 0a7 4 0 1 0 -14 0"
] as const;
function dripShapeIndex(key:string) {let h=2166136261;for(let i=0;i<key.length;i++)h=Math.imul(h^key.charCodeAt(i),16777619);return (h>>>0)%5;}
const DURATIONS = {0:4600,1:6800} as const;
const shorten = (wallet:string)=>wallet.slice(0,5)+"…"+wallet.slice(-4);
const nameFor = (p:ReplayPlayer,profiles:ReplayProfiles)=>profiles[p.wallet]?.name||shorten(p.wallet);
const sideName = (side:0|1)=>side===0?"Heads":"Tails";

type Props={
  data:RoundReplayData;
  connection:Connection;
  loadProfiles:(connection:Connection,data:RoundReplayData)=>Promise<ReplayProfiles>;
  onClose:()=>void;
  onVerify:()=>void;
};
function CoinAmount({amount}:{amount:bigint}) {
  return <span className="drReplayAmount">{solana&&<img src={solana} alt="" draggable={false}/>}<span>{replaySol(amount)} SOL</span></span>;
}
const Avatar=memo(function Avatar({player,profiles}:{player:ReplayPlayer;profiles:ReplayProfiles}) {
  const profile=profiles[player.wallet];
  const [broken,setBroken]=useState(false);
  const preferred=profile?.avatar||logo;
  const src=broken?logo:preferred;
  return <span className="drReplayAvatar">
    {src?<img key={src} src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false} onError={event=>{if(broken||src===logo)event.currentTarget.hidden=true;else setBroken(true);}}/>:<span aria-hidden="true">◆</span>}
    {profile?.level!==undefined&&<small>Lvl {profile.level}</small>}
  </span>;
});
const ReelCards=memo(function ReelCards({data,profiles,sequence,stop,finished}:{data:RoundReplayData;profiles:ReplayProfiles;sequence:number[];stop:number;finished:boolean}) {
  const liquidId=useId().replace(/[^a-zA-Z0-9_-]/g,"");
  return <><svg width="0" height="0" style={{position:"absolute"}} aria-hidden="true"><defs>
    <linearGradient id={`${liquidId}-shade`} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#fff" stopOpacity=".76"/><stop offset=".09" stopColor="#fff" stopOpacity=".22"/><stop offset=".24" stopColor="#000" stopOpacity=".36"/><stop offset=".44" stopColor="#fff" stopOpacity=".08"/><stop offset=".78" stopColor="#000" stopOpacity=".48"/><stop offset=".94" stopColor="#fff" stopOpacity=".2"/><stop offset="1" stopColor="#fff" stopOpacity=".65"/></linearGradient>
        <linearGradient id={`${liquidId}-rim`} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#fff"/><stop offset=".35" stopColor="#fff" stopOpacity=".25"/><stop offset=".8" stopColor="#fff" stopOpacity=".65"/><stop offset="1" stopColor="#fff"/></linearGradient>
  </defs></svg>{sequence.map((index,i)=>{
    const player=data.players[index], tier=ticketTier(player.amount.toString());
    return <div key={i} className={`drReplayTile drReplayTier-${tier}${finished&&i===stop?" drReplayLanded":""}`} aria-hidden="true">
      <svg className="drReplayDrip" viewBox="0 0 120 40" preserveAspectRatio="none" aria-hidden="true">
                  <path d={DRIP_SHAPES[dripShapeIndex(player.wallet)]} fill="currentColor" fillRule="evenodd" stroke="#060510" strokeOpacity=".8" strokeWidth="3" transform="translate(0 1.6)" />
                  <path d={DRIP_SHAPES[dripShapeIndex(player.wallet)]} fill="currentColor" fillRule="evenodd" />
                  <path d={DRIP_SHAPES[dripShapeIndex(player.wallet)]} fill={`url(#${liquidId}-shade)`} fillRule="evenodd" stroke={`url(#${liquidId}-rim)`} strokeWidth="1.5" strokeLinejoin="round" />
                  <path d={DRIP_SHAPES[dripShapeIndex(player.wallet)]} fill="none" fillRule="evenodd" stroke="#fff" strokeOpacity=".42" strokeWidth=".65" transform="translate(0 -.65)" />
                  <path d="M4 5C15 1 24 5 36 3S60 1 74 4 101 1 116 5" stroke="#fff" strokeOpacity=".87" strokeWidth="2.2" fill="none" strokeLinecap="round" />
                  <path d="M8 8Q21 4 32 7M82 7Q98 4 110 8" stroke="#fff" strokeOpacity=".35" strokeWidth="1.5" fill="none" strokeLinecap="round" />
                  {dripShapeIndex(player.wallet)===3 && <g fill="#fff" opacity=".42"><circle cx="23" cy="8" r="3"/><circle cx="85" cy="7" r="2.5"/></g>}
                </svg>
      {logo&&<img className="drReplayWatermark" src={logo} alt="" draggable={false}/>}
      <Avatar player={player} profiles={profiles}/>
      <div className="drReplayTileMeta"><b>{nameFor(player,profiles)}</b><div className="drReplayTileAmount"><CoinAmount amount={player.amount}/></div></div>
    </div>;
  })}</>;
});
function CoinFace({side,src}:{side:0|1;src?:string}) {
  const [failed,setFailed]=useState(false);
  return <div className={`drReplayCoinFace ${side===1?"drReplayCoinBack":""}`}>{src&&!failed?<img src={src} alt={sideName(side)} draggable={false} onError={()=>setFailed(true)}/>:<span>{side===0?"H":"T"}</span>}</div>;
}
const Participants=memo(function Participants({data,profiles,finished}:{data:RoundReplayData;profiles:ReplayProfiles;finished:boolean}){
  return <details className="drReplayParticipants"><summary>Round entries · {data.players.length} players</summary><div className="drReplayPlayerList">{data.players.map((player,i)=><div className={`drReplayPlayerRow ${finished&&i===data.winnerIndex?"drReplayPlayerWon":""}`} key={player.wallet}><Avatar player={player} profiles={profiles}/><div className="drReplayPlayerName"><b>{nameFor(player,profiles)}</b><small>{data.kind===0?sideName(player.side!):`Tickets ${player.start.toLocaleString("en-US")}–${player.end.toLocaleString("en-US")}`}</small></div><CoinAmount amount={player.amount}/>{data.kind===1&&<small>{replayChance(player.amount,data.pot)}</small>}</div>)}</div></details>;
});

/** Read-only historical visualization. No wallet adapter or signing calls. */
export default function RoundReplay({data,connection,loadProfiles,onClose,onVerify}:Props) {
  const uid=useId(),panel=useRef<HTMLDivElement>(null);
  const [profiles,setProfiles]=useState<ReplayProfiles>({});
  const [reduced,setReduced]=useState(()=>typeof window!=="undefined"&&window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const duration=DURATIONS[data.kind];
  const [elapsed,setElapsed]=useState(reduced?duration:0);
  const [playing,setPlaying]=useState(!reduced);
  const [speed,setSpeed]=useState(1);
  const finished=elapsed>=duration, progress=elapsed/duration;
  const reel=useMemo(()=>buildReplayReel(data.players.length,data.winnerIndex),[data]);
  const winner=data.players[data.winnerIndex];
  const isJackpot=data.kind===1;
  // Finalized profiles are an optional, live display enhancement, not proof data.
  useEffect(()=>{
    let live=true;
    void loadProfiles(connection,data).then(value=>{if(live)setProfiles(value);}).catch(()=>{});
    return ()=>{live=false;};
  },[connection,data,loadProfiles]);
  useEffect(()=>{
    const query=window.matchMedia("(prefers-reduced-motion: reduce)");
    const change=()=>{setReduced(query.matches);if(query.matches){setPlaying(false);setElapsed(duration);}};
    query.addEventListener("change",change);
    return ()=>query.removeEventListener("change",change);
  },[duration]);
  useEffect(()=>{
    if(!playing||reduced)return;
    let frame=0,last=performance.now();
    const tick=(now:number)=>{
      const delta=Math.max(0,Math.min(64,now-last));last=now;
      if(!document.hidden)setElapsed(old=>Math.min(duration,old+delta*speed));
      frame=requestAnimationFrame(tick);
    };
    const reset=()=>{last=performance.now();};
    document.addEventListener("visibilitychange",reset);
    frame=requestAnimationFrame(tick);
    return ()=>{cancelAnimationFrame(frame);document.removeEventListener("visibilitychange",reset);};
  },[playing,reduced,speed,duration]);
  useEffect(()=>{if(finished)setPlaying(false);},[finished]);
  useEffect(()=>{
    const old=document.body.style.overflow;
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    document.body.style.overflow="hidden";panel.current?.focus();
    return ()=>{document.body.style.overflow=old;if(previous?.isConnected)previous.focus({preventScroll:true});};
  },[]);
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation();onClose();}
      else if(e.key==="Tab"){
        const nodes=Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),summary,a[href],[tabindex="0"]')||[]);
        const first=nodes[0],last=nodes[nodes.length-1];
        if(!first){e.preventDefault();panel.current?.focus();}
        else if(e.shiftKey&&(document.activeElement===first||document.activeElement===panel.current||!panel.current?.contains(document.activeElement))){e.preventDefault();last.focus();}
        else if(!e.shiftKey&&(document.activeElement===last||!panel.current?.contains(document.activeElement))){e.preventDefault();first.focus();}
      }
    }
    document.addEventListener("keydown",key,true);
    return ()=>document.removeEventListener("keydown",key,true);
  },[onClose]);
  function restart(){setElapsed(reduced?duration:0);setPlaying(!reduced);}
  function toggle(){if(reduced)return;if(finished){restart();return;}setPlaying(v=>!v);}
  function reveal(){setElapsed(duration);setPlaying(false);}
  const position=reel.start+(reel.stop-reel.start)*replayEase(progress);
  return createPortal(<div className="drReplayOverlay" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}>
    <div className="drReplayDialog" role="dialog" aria-modal="true" aria-labelledby={uid} ref={panel} tabIndex={-1}>
      <header className="drReplayHeader"><div><small>Historical replay · {data.source}</small><h2 id={uid}>{isJackpot?"Jackpot":"Coinflip"} · #{data.nonce.toString()}</h2></div><button type="button" className="drReplayClose" aria-label="Close replay" onClick={onClose}>×</button></header>
      <div className="drReplayStats"><div><small>Recorded pot</small><strong><CoinAmount amount={data.pot}/></strong></div><div><small>{isJackpot?"Players":"Wager per player"}</small><strong>{isJackpot?String(data.players.length):<CoinAmount amount={data.players[0].amount}/>}</strong></div><div><small>Round version</small><strong>v{data.version}</strong></div></div>
      {isJackpot?<div className="drReplayReelScene">
        <div className="drReplayReelViewport" style={{"--replay-position":position} as CSSProperties}><div className="drReplayReelTrack"><ReelCards data={data} profiles={profiles} sequence={reel.entries} stop={reel.stop} finished={finished}/></div><span className="drReplayPointer" aria-hidden="true"/></div>
        <div className="drReplaySceneCaption">{finished?"Recorded ticket selected":"Replaying the settled draw"}</div>
      </div>:<div className="drReplayFlipScene">
        {([0,1] as const).map((side,index)=>{const player=data.players.find(p=>p.side===side)!;const won=finished&&side===Number(data.draw);return <div key={side} className={`drReplaySide drReplaySide-${side} ${won?"drReplaySideWon":""}`} style={{gridArea:index===0?"heads":"tails"}}><div className="drReplaySideAvatar"><Avatar player={player} profiles={profiles}/>{(side===0?heads:tails)&&<img className="drReplayCornerCoin" src={side===0?heads:tails} alt="" draggable={false}/>}</div><b>{nameFor(player,profiles)}</b><small>{sideName(side)}</small><CoinAmount amount={player.amount}/></div>;})}
        <div className="drReplayCoinStage"><div className="drReplayCoinShell"><div className="drReplayCoin" aria-hidden="true" style={{transform:`rotateY(${replayCoinAngle(data.draw,progress)}deg)`}}><CoinFace side={0} src={heads}/><CoinFace side={1} src={tails}/></div></div><b>{finished?sideName(Number(data.draw) as 0|1):"Recorded flip"}</b></div>
      </div>}
      <div className="drReplayTransport">
        <label className="drReplaySeek"><span>{(elapsed/1000).toFixed(1)}s</span><input type="range" aria-label="Replay position" min={0} max={duration} step={10} value={elapsed} disabled={reduced} onChange={e=>{setPlaying(false);setElapsed(Number(e.target.value));}}/><span>{(duration/1000).toFixed(1)}s</span></label>
        <div className="drReplayControls"><button type="button" onClick={toggle} disabled={reduced}>{finished?"Replay again":playing?"Pause":"Play"}</button><button type="button" onClick={restart} disabled={reduced}>Restart</button><label className="drReplaySpeed">Speed <select aria-label="Replay speed" value={speed} disabled={reduced} onChange={e=>setSpeed(Number(e.target.value))}><option value={.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option></select></label><button type="button" onClick={reveal} disabled={finished}>Show result</button></div>
      </div>
      {finished&&<section className="drReplayResult" role="status">
        {background&&<img className="drReplayResultArt" src={background} alt="" draggable={false}/>}
        <Avatar player={winner} profiles={profiles}/><div><small>Recorded winner</small><h3>{nameFor(winner,profiles)}</h3><p>{isJackpot?`Winning ticket ${data.draw.toLocaleString("en-US")}`:sideName(Number(data.draw) as 0|1)} · {replayMultiplier(data.prize,winner.amount)}</p><small>{data.payoutClaimed?"Marked claimed in round state":"Payout not marked claimed"}</small></div><div className="drReplayResultPrize"><small>Recorded prize</small><strong><CoinAmount amount={data.prize}/></strong>{data.bonus>0n&&<small>Includes {replaySol(data.bonus)} SOL progressive bonus</small>}</div>
      </section>}
      <Participants data={data} profiles={profiles} finished={finished}/>
      <footer className="drReplayFooter"><p>Visual reconstruction from the settled record, not original footage. Current profile art may differ from the original round. Full oracle and transaction checks are separate.</p><button className="drReplayVerify" type="button" onClick={onVerify}>Verify this round <span aria-hidden="true">↗</span></button></footer>
    </div>
  </div>,document.body);
}
