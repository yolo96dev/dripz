import { useEffect, useRef, useState } from "react";
import { useDripzAuth } from "@/lib/DripzAuthProvider";
import { fmtSol, parseLimit, playState, restrictionText, savePlayLimit, startPlayPause, type PlayState } from "@/lib/responsiblePlay";
import GlassDropdown from "./GlassDropdown";

const coolingOptions=[{value:"24h",label:"24 hours"},{value:"7d",label:"7 days"},{value:"30d",label:"30 days"}];
const exclusionOptions=[{value:"6m",label:"6 months"},{value:"1y",label:"1 year"},{value:"indefinite",label:"Indefinite"}];
const time=(v:string|null)=>v?new Date(v).toLocaleString():"";
type Confirmation={kind:"cooling"|"exclusion";period:string;label:string}|{kind:"limit";period:"daily"|"weekly";value:string|null;label:string};

export default function ResponsiblePlayRestrictions({wallet,network}:{wallet:string;network:string}){
  const auth=useDripzAuth();
  const [state,setState]=useState<PlayState|null>(null);
  const [daily,setDaily]=useState("");
  const [weekly,setWeekly]=useState("");
  const [cooling,setCooling]=useState("");
  const [exclusion,setExclusion]=useState("");
  const [confirm,setConfirm]=useState<Confirmation|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [success,setSuccess]=useState("");
  const generation=useRef(0);
  const mounted=useRef(true);
  const pending=useRef(false);
  const ready=!!wallet&&auth.verified&&network==="mainnet-beta";
  useEffect(()=>{
    mounted.current=true;
    return()=>{mounted.current=false;generation.current++;};
  },[]);
  useEffect(()=>{
    setState(null);setError("");setSuccess("");setConfirm(null);
    if(!ready)return;
    let active=true;
    let initialized=false;
    const refresh=async()=>{
      if(pending.current)return;
      const seq=++generation.current;
      try{
        const s=await playState(wallet);
        if(!active||seq!==generation.current)return;
        setState(s);setError("");
        if(!initialized){initialized=true;setDaily(s.daily_limit===null?"":fmtSol(s.daily_limit));setWeekly(s.weekly_limit===null?"":fmtSol(s.weekly_limit));}
      }catch(e){if(active&&seq===generation.current){setState(null);setError(e instanceof Error?e.message:"Responsible Play unavailable.");}}
    };
    void refresh();
    const interval=setInterval(()=>{if(!document.hidden)void refresh();},30000);
    const focus=()=>{if(!document.hidden)void refresh();};
    window.addEventListener("focus",focus);
    return()=>{active=false;generation.current++;clearInterval(interval);window.removeEventListener("focus",focus);};
  },[ready,wallet,network]);
  function proposeLimit(period:"daily"|"weekly",input:string,remove=false){
    if(!state||busy)return;
    try{
      const value=remove?null:parseLimit(input);
      const prior=period==="daily"?state.daily_limit:state.weekly_limit;
      const loosen=prior!==null&&(value===null||BigInt(value)>BigInt(prior));
      setConfirm({kind:"limit",period,value,label:(value===null?`Remove the ${period} limit`:`Set the ${period} limit to ${fmtSol(value)} SOL`)+(loosen?". This increase or removal takes effect after 24 hours.":". This takes effect immediately.")});
      setError("");
    }catch(e){setError(e instanceof Error?e.message:"Invalid limit.");}
  }
  const proposePause=(kind:"cooling"|"exclusion",period:string)=>{
    if(!state||busy||!period)return;
    const options=kind==="cooling"?coolingOptions:exclusionOptions;
    if(!options.some(x=>x.value===period))return;
    setConfirm({kind,period,label:options.find(x=>x.value===period)!.label});
  };
  async function apply(){
    if(!ready||!state||!confirm||pending.current)return;
    pending.current=true;setBusy(true);setError("");setSuccess("");const seq=++generation.current;
    const action=confirm;
    try{
      const s=action.kind==="limit"?await savePlayLimit(wallet,action.period,action.value):await startPlayPause(wallet,action.kind,action.period);
      if(!mounted.current||seq!==generation.current)return;
      setState(s);setConfirm(null);
      if(action.kind==="limit"){
        if(action.period==="daily")setDaily(s.daily_limit===null?"":fmtSol(s.daily_limit));
        else setWeekly(s.weekly_limit===null?"":fmtSol(s.weekly_limit));
        setSuccess((action.period==="daily"?s.daily_change_at:s.weekly_change_at)?"Limit change scheduled. The current limit remains in force until then.":"Play limit updated.");
      }else{setCooling("");setExclusion("");setSuccess("Your play restriction is now active.");}
    }catch(e){if(mounted.current&&seq===generation.current){setState(null);setConfirm(null);setError(e instanceof Error?e.message:"Change could not be confirmed. Reopen this panel to refresh.");}}
    finally{pending.current=false;if(mounted.current)setBusy(false);}
  }
  const locked=!ready||!state||busy;
  const restricted=state?restrictionText(state):"";
  return <>
    <style>{CSS}</style>
    {!ready&&<div className="dripz-rp-pending" role="status"><i className="bi bi-shield-lock"/><span>Verify your connected wallet to manage website play restrictions.</span></div>}
    {ready&&!state&&!error&&<p className="dripz-rp-status" role="status">Checking your play settings…</p>}
    {error&&<p className="dripz-rp-status dripz-rp-error" role="alert">{error}</p>}
    {success&&<p className="dripz-rp-status dripz-rp-ok" role="status">{success}</p>}
    {restricted&&<div className="dripz-rp-pending" role="status"><i className="bi bi-shield-lock"/><span>{restricted} Existing claims and refunds are still available.</span></div>}
    <section className="dripz-rp-section">
      <div className="dripz-rp-section-heading"><div><h3><i className="bi bi-sliders"/> Wager limits</h3></div></div>
      <div className="dripz-rp-limit-grid">
        {(["daily","weekly"] as const).map(period=>{
          const limit=state?.[period==="daily"?"daily_limit":"weekly_limit"]??null;
          const used=state?.[period==="daily"?"daily_authorized":"weekly_authorized"];
          const next=state?.[period==="daily"?"next_daily":"next_weekly"]??null;
          const at=state?.[period==="daily"?"daily_change_at":"weekly_change_at"];
          return <div className="dripz-rp-limit" key={period}>
            <label htmlFor={"rp-limit-"+period}>{period==="daily"?"Daily limit":"Weekly limit"}</label>
            <span className="dripz-rp-input-unit"><input id={"rp-limit-"+period} type="text" inputMode="decimal" placeholder="Not set" value={period==="daily"?daily:weekly} disabled={locked} onChange={e=>period==="daily"?setDaily(e.target.value):setWeekly(e.target.value)}/><span>SOL</span></span>
            <small>Current: {limit===null?"Not set":fmtSol(limit)+" SOL"} · Authorized: {used===undefined?"—":fmtSol(used)+" SOL"}</small>
            {at&&<small>Scheduled: {next===null?"Remove limit":fmtSol(next)+" SOL"} · {time(at)}</small>}
            <div className="dripz-rp-actions"><button className="dripz-rp-btn" type="button" disabled={locked} onClick={()=>proposeLimit(period,period==="daily"?daily:weekly)}>Save</button><button className="dripz-rp-btn secondary" type="button" disabled={locked||limit===null} onClick={()=>proposeLimit(period,"",true)}>Remove</button></div>
          </div>;
        })}
      </div>
    </section>
    <section className="dripz-rp-section">
      <div className="dripz-rp-section-heading"><div><h3><i className="bi bi-hourglass-split"/> Cooling-off period</h3></div></div>
      <div className="dripz-rp-field"><label htmlFor="rp-cooling-period">Take a break</label><GlassDropdown id="rp-cooling-period" label="Take a break" value={cooling} placeholder="Choose a period" options={coolingOptions} onChange={setCooling} disabled={locked}/></div>
      <div className="dripz-rp-actions end"><button type="button" className="dripz-rp-btn" disabled={locked||!cooling} onClick={()=>proposePause("cooling",cooling)}>Start break</button></div>
    </section>
    <section className="dripz-rp-section dripz-rp-exclusion">
      <div className="dripz-rp-section-heading"><div><h3><i className="bi bi-shield-lock"/> Self-exclusion</h3></div></div>
      <div className="dripz-rp-field"><label htmlFor="rp-exclusion-period">Exclusion period</label><GlassDropdown id="rp-exclusion-period" label="Exclusion period" value={exclusion} placeholder="Choose a period" options={exclusionOptions} onChange={setExclusion} disabled={locked}/></div>
      <div className="dripz-rp-actions end"><button type="button" className="dripz-rp-btn danger" disabled={locked||!exclusion} onClick={()=>proposePause("exclusion",exclusion)}>Start exclusion</button></div>
    </section>
    {confirm&&<section className="dripz-rp-confirm" role="group" aria-label="Confirm play setting">
      <strong>{confirm.kind==="limit"?"Confirm limit change":confirm.kind==="cooling"?"Confirm cooling-off":"Confirm self-exclusion"}</strong>
      <p>{confirm.kind==="limit"?confirm.label:`Start ${confirm.label.toLowerCase()} of restricted play? Your existing restriction, if longer, will not be shortened. New wagers and new Daily Case openings will be unavailable.`}</p>
      <div className="dripz-rp-actions"><button type="button" className="dripz-rp-btn secondary" disabled={busy} onClick={()=>setConfirm(null)}>Go back</button><button type="button" className="dripz-rp-btn" disabled={locked} onClick={()=>void apply()}>{busy?"Saving…":"Confirm"}</button></div>
    </section>}
  </>;
}
const CSS=`
.dripz-rp-limit>label{font-size:12px;font-weight:800;color:#ded9ef}
.dripz-rp-actions{display:flex;gap:7px;flex-wrap:wrap}
.dripz-rp-actions.end{justify-content:flex-end;margin-top:12px}
.dripz-rp-btn{font:inherit;font-size:12px;font-weight:800;border:1px solid #a59acc66;border-radius:999px;padding:8px 15px;background:linear-gradient(145deg,#574786,#2b2850);color:#f6f2ff;cursor:pointer;transition:filter .22s,transform .22s}
.dripz-rp-btn.secondary{background:#ffffff08;border-color:#ffffff25;color:#d1cce1}
.dripz-rp-btn.danger{background:linear-gradient(145deg,#643342,#302332);border-color:#e9a4ae45}
.dripz-rp-btn:not(:disabled):hover{filter:brightness(1.18);transform:translateY(-1px)}
.dripz-rp-btn:disabled{opacity:.45;cursor:not-allowed}
.dripz-rp-btn:focus-visible{outline:2px solid #c9c9de;outline-offset:2px}
.dripz-rp-status{font-size:12px;margin:0;color:#c3c0d8}
.dripz-rp-error{color:#f0b5a7}.dripz-rp-ok{color:#99e5b6}
.dripz-rp-confirm{position:sticky;bottom:0;z-index:2;padding:13px;border-radius:14px;border:1px solid #bbacce70;background:linear-gradient(145deg,#2b2c43,#171b2e);box-shadow:0 8px 28px #0008}
.dripz-rp-confirm strong{font-size:13px}.dripz-rp-confirm p{font-size:12px;line-height:1.5;color:#d8d3e7;margin:6px 0 12px}
`;
