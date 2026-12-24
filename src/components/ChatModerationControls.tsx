import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { account, playerKey } from "@/solana/actions";
import logo from "@/assets/dripz.png";
import { useState, useRef, useEffect } from "react";
import type { CSSProperties } from "react";
import { playSound } from "@/audio";
import { notify } from "@/notifications/index";
import type { ChatModeration } from "@/lib/chatModeration";
import { allowedActions, durations, isWallet, staffIconUrl, staffBubbleCorner, type ModerationAction, type StaffRole } from "@/lib/chatModerationModel";

const colors:Record<StaffRole,string>={owner:"#f5c76a",admin:"#fb7185",mod:"#c4a3ff"};
// Literal optional Vite globs: a missing PNG is not a required import and does
// not fail the build. Add any of these files and the matching role uses it.
const staffIcons=import.meta.glob<string>([
  "../assets/owner.png",
  "../assets/admin.png",
  "../assets/mod.png",
],{eager:true,query:"?url",import:"default"});

export function StaffBadge({role,placement="inline",mine=false}:{role?:StaffRole;placement?:"inline"|"bubble";mine?:boolean}){
  const [failedSource,setFailedSource]=useState<string|null>(null);
  if(!role)return null;
  const label=role==="mod"?"Moderator":role==="admin"?"Administrator":"Owner";
  const icon=staffIconUrl(staffIcons,role,failedSource);
  if(icon){
    return <img src={icon} alt={label} title={label} draggable={false}
      onError={()=>setFailedSource(icon)}
      style={{display:"inline-block",width:18,height:18,objectFit:"contain",flexShrink:0,verticalAlign:"middle",marginInlineStart:placement==="bubble"?0:5}}/>;
  }
  const color=colors[role];
  const bubbleStyle:CSSProperties=placement==="bubble"?{
    position:"absolute",top:-9,...staffBubbleCorner(mine),marginInlineStart:0,height:17,padding:"0 7px",
    lineHeight:"15px",backgroundColor:"#172035",boxShadow:"0 3px 8px rgba(0,0,0,.32)",zIndex:2,pointerEvents:"none",
  }:{};
  return <span className={placement==="bubble"?"dripz-staff-bubble-pill":undefined} title={label} style={{display:"inline-flex",alignItems:"center",flexShrink:0,whiteSpace:"nowrap",verticalAlign:"middle",padding:"2px 7px",marginInlineStart:5,borderRadius:999,fontSize:9,fontWeight:900,lineHeight:1.45,letterSpacing:".035em",backgroundColor:color+"20",border:"1px solid "+color+"66",color,...bubbleStyle}}>{role.toUpperCase()}</span>;
}
const box:CSSProperties={display:"grid",gap:10,padding:13,borderRadius:13,background:"rgba(13,17,37,.68)",border:"1px solid rgba(148,131,235,.23)",color:"#f0eaff",minWidth:0};
const button:CSSProperties={font:"inherit",fontSize:12,fontWeight:750,padding:"8px 12px",borderRadius:9,cursor:"pointer",background:"rgba(121,83,222,.22)",border:"1px solid rgba(173,151,255,.4)",color:"#ede9fe"};
const field:CSSProperties={...button,width:"100%",boxSizing:"border-box",cursor:"auto",background:"#15172c",fontWeight:500};
const muted:CSSProperties={fontSize:12,color:"#b2aec9",lineHeight:1.5,overflowWrap:"anywhere"};
const heading:CSSProperties={fontSize:14,fontWeight:850,margin:0};
const actions:Record<ModerationAction,string>={warn:"Issue warning",delete_message:"Remove selected message",mute:"Temporarily mute",ban:"Ban from chat",set_admin:"Assign admin",set_mod:"Assign moderator",remove_staff:"Remove staff role"};

function playerName(name:string|null,wallet:string){const n=name?.trim()||"";return /^[a-zA-Z0-9_-]{2,24}$/.test(n)&&n!==wallet?n:"Player";}
function PlayerIdentity({wallet,name}:{wallet:string;name:string|null}){
  const {connection}=useConnection();
  const [profile,setProfile]=useState<{wallet:string;name:string;url:string}|null>(null);
  useEffect(()=>{let live=true;void(async()=>{try{const w=new PublicKey(wallet);const p=await account(connection,"core","player",playerKey(w),true);if(!live||!p?.wallet.equals(w))return;const raw=String(p.url??"").trim();const url=raw.startsWith("ipfs://")?"https://ipfs.io/ipfs/"+raw.slice(7).replace(/^ipfs\//,""):raw.startsWith("https://")?raw:logo;setProfile({wallet,name:playerName(String(p.username??""),wallet),url});}catch{/* fallback */}})();return()=>{live=false;};},[connection,wallet]);
  const current=profile?.wallet===wallet?profile:null;
  return <span style={{display:"inline-flex",alignItems:"center",gap:9,minWidth:0}}><img key={current?.url||logo} src={current?.url||logo} alt="" referrerPolicy="no-referrer" onError={e=>{if(e.currentTarget.getAttribute("src")!==logo)e.currentTarget.src=logo;}} style={{width:36,height:36,borderRadius:10,objectFit:"cover",flexShrink:0}}/><strong style={{overflowWrap:"anywhere"}}>{current?.name||playerName(name,wallet)}</strong></span>;
}
function feedback(ok:boolean,message:string){playSound(ok?"uiSuccess":"uiError");if(ok)notify.success(message);else notify.error(message);}

export function PlayerChatControls({moderation:m,target,name,messageId}:{moderation:ChatModeration;target:string;name:string;messageId?:string}){
  const [expanded,setExpanded]=useState(true);
  const [action,setAction]=useState<ModerationAction|"">("");
  const [duration,setDuration]=useState("5");
  const [reason,setReason]=useState("");
  const [review,setReview]=useState<ProfileModerationIntent|null>(null);
  const [status,setStatus]=useState<{ok:boolean;message:string}|null>(null);
  const [submitting,setSubmitting]=useState(false);
  const lock=useRef(false);

  // No personal-mute control or empty panel on ordinary player profiles.
  // The live verified role is required to render and execute staff actions.
  const options=profileModerationOptions(m,target,messageId);
  if(!options.length||!m.role)return null;
  const selected:ModerationAction|""=action&&options.includes(action)?action:"";
  const choices=selected?durations(selected,m.role):[];
  const ready=m.ready&&!m.busy&&!submitting;
  const intent=profileModerationIntent(m,target,selected,duration,reason,messageId);
  const confirmed=review!==null&&intent!==null&&review.key===intent.key;
  const isReview=review!==null&&confirmed;
  const roleLabel=m.role==="owner"?"Owner":m.role==="admin"?"Admin":"Mod";
  const roleColor=colors[m.role];
  const chatOptions=options.filter(a=>a==="warn"||a==="delete_message"||a==="mute"||a==="ban");
  const roleOptions=options.filter(a=>a==="set_admin"||a==="set_mod"||a==="remove_staff");

  function choose(next:ModerationAction){
    if(!ready||lock.current||!options.includes(next))return;
    setAction(next);setDuration("5");setReason("");setReview(null);setStatus(null);
    playSound("uiClick");
  }
  function cancel(){
    if(lock.current)return;
    setAction("");setReason("");setDuration("5");setReview(null);setStatus(null);
    playSound("uiClick");
  }
  async function submit(){
    // The first deliberate submit only opens review. Every confirmation
    // revalidates the current verified role, wallet, target, reason and duration.
    if(!ready||lock.current||!intent)return;
    if(!confirmed){
      setReview(intent);setStatus(null);playSound("uiClick");return;
    }
    lock.current=true;setSubmitting(true);setStatus(null);
    try{
      await m.moderate(intent.target,intent.action,intent.reason,intent.minutes,intent.messageId);
      setReview(null);setAction("");setReason("");setDuration("5");
      const message=profileActionSuccess[intent.action];
      setStatus({ok:true,message});feedback(true,message);
    }catch{
      const message="Could not confirm the action. Check the moderation log before retrying.";
      setReview(null);setStatus({ok:false,message});feedback(false,message);
    }finally{lock.current=false;setSubmitting(false);}
  }
  const renderChoices=(list:ModerationAction[])=> <div className="dpm-actions">
    {list.map(a=><button key={a} type="button" disabled={!ready} aria-pressed={selected===a}
      className={selected===a?"dpm-action dpm-active":"dpm-action"}
      style={{"--dpm-action-color":profileActionMeta[a].color} as CSSProperties}
      onClick={()=>choose(a)}>
      <span className="dpm-action-icon" aria-hidden="true"><i className={profileActionMeta[a].icon}/></span>
      <span className="dpm-action-name">{profileActionMeta[a].title}</span>
    </button>)}
  </div>;

  return <section className="dpm-panel" style={{"--dpm-role":roleColor} as CSSProperties} aria-label="Staff moderation">
    <style>{profileModerationCss}</style>
    <button type="button" className="dpm-header" aria-expanded={expanded} disabled={submitting}
      onClick={()=>{setExpanded(v=>!v);playSound("uiClick");}}>
      <span className="dpm-header-mark" aria-hidden="true"><i className="bi bi-shield-check"/></span>
      <span className="dpm-head-title">Moderation<span className="dpm-head-sub">Chat and staff permissions</span></span>
      <span className="dpm-access">{roleLabel}</span>
      <i aria-hidden="true" className={expanded?"bi bi-chevron-up dpm-chevron":"bi bi-chevron-down dpm-chevron"}/>
    </button>
    {expanded&&<div className="dpm-body">
      <div className="dpm-target"><span>Player</span><PlayerIdentity wallet={target} name={name}/></div>
      {!!chatOptions.length&&<div className="dpm-group"><span className="dpm-group-label">Chat actions</span>{renderChoices(chatOptions)}</div>}
      {!!roleOptions.length&&<div className="dpm-group"><span className="dpm-group-label">Staff roles</span>{renderChoices(roleOptions)}</div>}
      {selected&&<form className="dpm-form" onSubmit={e=>{e.preventDefault();void submit();}}>
        <div className="dpm-form-heading">
          <strong>{isReview?"Review action":actions[selected]}</strong>
          <button className="dpm-link" type="button" disabled={!ready} onClick={isReview?()=>setReview(null):cancel}>{isReview?"Edit":"Cancel"}</button>
        </div>
        {isReview&&intent?<>
          <div className="dpm-review">
            <div className="dpm-review-row"><span>Action</span><strong style={{color:profileActionMeta[intent.action].color}}>{actions[intent.action]}</strong></div>
            <div className="dpm-review-row"><span>Target</span><PlayerIdentity wallet={target} name={name}/></div>
            {(intent.action==="mute"||intent.action==="ban")&&<div className="dpm-review-row"><span>Duration</span><strong>{intent.minutes===null?"Permanent":choices.find(c=>c.minutes===intent.minutes)?.label}</strong></div>}
            <div className="dpm-review-reason"><span>Reason</span><p>{intent.reason}</p></div>
          </div>
          <p className="dpm-context">{profileActionMeta[intent.action].description} The action is recorded in the moderation log.</p>
        </>:<>
          {choices.length>0&&<fieldset className="dpm-duration">
            <legend>Duration</legend>
            <div className="dpm-duration-grid">{choices.map(c=>{
              const value=c.minutes===null?"permanent":String(c.minutes);
              return <button key={value} type="button" aria-pressed={duration===value} disabled={!ready}
                className={duration===value?"dpm-time dpm-time-active":"dpm-time"}
                onClick={()=>{setDuration(value);setReview(null);}}>{c.label}</button>;
            })}</div>
          </fieldset>}
          <label className="dpm-reason-label">
            <span>Reason <span className="dpm-required">*</span><small>{reason.length}/500</small></span>
            <textarea style={{...field,background:"#10192b",border:"1px solid rgba(148,163,184,.24)",borderRadius:10,padding:"10px 11px",color:"#f1f5f9",fontSize:12,lineHeight:1.5,resize:"vertical",minHeight:74}} rows={3}
              required maxLength={500} disabled={!ready} value={reason} placeholder="Explain the reason for this action…"
              onChange={e=>{setReason(e.target.value);setReview(null);}}/>
          </label>
          <p className="dpm-context">{profileActionMeta[selected].description}</p>
        </>}
        <button className={isReview?"dpm-submit dpm-confirm":"dpm-submit"} type="submit"
          style={{"--dpm-action-color":profileActionMeta[selected].color} as CSSProperties}
          disabled={!ready||!intent}>{submitting?"Submitting…":isReview?`Confirm ${profileActionMeta[selected].title.toLowerCase()}`:"Review action"}</button>
      </form>}
      {status&&<div role="status" className={status.ok?"dpm-status dpm-ok":"dpm-status dpm-error"}>{status.message}</div>}
    </div>}
  </section>;
}

type ProfileModerationIntent={
  key:string;target:string;action:ModerationAction;reason:string;minutes:number|null;messageId?:string;
};

// A single role-derived action list controls visibility, selection and submission.
// Supabase still independently enforces the original wallet-scoped permissions.
function profileModerationOptions(m:ChatModeration,target:string,messageId?:string):ModerationAction[]{
  if(!m.enabled||!m.ready||!m.role||!m.wallet||!isWallet(target)||target===m.wallet)return [];
  return allowedActions(m.role,m.roles[target],target===m.wallet,messageId);
}
function profileModerationIntent(m:ChatModeration,target:string,action:ModerationAction|"",duration:string,reason:string,messageId?:string):ProfileModerationIntent|null{
  const clean=reason.trim();
  if(m.busy||!m.wallet||!m.role||!action||!profileModerationOptions(m,target,messageId).includes(action)||!clean||clean.length>500)return null;
  const permitted=durations(action,m.role);
  const choice=permitted.find(c=>(c.minutes===null?"permanent":String(c.minutes))===duration);
  if(permitted.length&&!choice)return null;
  const minutes=choice?.minutes??null;
  const selectedMessage=action==="delete_message"?messageId:undefined;
  return {key:JSON.stringify([m.wallet,m.role,target,action,minutes,clean,selectedMessage??null]),target,action,reason:clean,minutes,messageId:selectedMessage};
}
const profileActionMeta:Record<ModerationAction,{title:string;icon:string;color:string;description:string}>={
  warn:{title:"Warn",icon:"bi bi-exclamation-circle",color:"#f5c76a",description:"Issue a chat warning visible to this player."},
  delete_message:{title:"Remove message",icon:"bi bi-trash3",color:"#fb7185",description:"Remove only the selected public chat message."},
  mute:{title:"Mute",icon:"bi bi-mic-mute",color:"#c4b5fd",description:"Temporarily prevent this player from sending chat messages."},
  ban:{title:"Ban",icon:"bi bi-slash-circle",color:"#f87171",description:"Restrict this player from chat for the selected duration."},
  set_admin:{title:"Assign admin",icon:"bi bi-shield-check",color:"#fb7185",description:"Grant the administrator chat moderation role to this wallet."},
  set_mod:{title:"Assign mod",icon:"bi bi-shield",color:"#c4b5fd",description:"Grant the moderator chat role to this wallet."},
  remove_staff:{title:"Remove role",icon:"bi bi-person-dash",color:"#94a3b8",description:"Remove this wallet’s staff role."},
};
const profileActionSuccess:Record<ModerationAction,string>={
  warn:"Warning recorded.",delete_message:"Message removal recorded.",mute:"Chat mute recorded.",ban:"Chat ban recorded.",set_admin:"Admin role assigned.",set_mod:"Moderator role assigned.",remove_staff:"Staff role removed.",
};
const profileModerationCss=`
.dpm-panel{margin:10px 0 14px;border:1px solid rgba(148,163,184,.19);border-radius:14px;min-width:0;color:#e5e7eb;background:linear-gradient(150deg,rgba(95,74,180,.12),transparent 48%),#0d1528;box-shadow:0 8px 24px rgba(0,0,0,.18);overflow:hidden;font-size:12px}
.dpm-panel button{font:inherit;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.dpm-panel button:disabled{opacity:.48;cursor:not-allowed}
.dpm-panel button:focus-visible,.dpm-panel textarea:focus-visible{outline:2px solid #a78bfa;outline-offset:2px}
.dpm-header{padding:12px;display:flex;gap:10px;width:100%;align-items:center;border:0;background:transparent;color:#eef2ff;text-align:left}
.dpm-header:hover:not(:disabled){background:rgba(148,163,184,.055)}
.dpm-header-mark{display:grid;place-items:center;flex:0 0 33px;height:33px;border-radius:9px;border:1px solid color-mix(in srgb,var(--dpm-role) 35%,transparent);background:color-mix(in srgb,var(--dpm-role) 13%,transparent);color:var(--dpm-role);font-size:18px}
.dpm-head-title{font-size:14px;font-weight:850;flex:1;min-width:0;line-height:1.3}.dpm-head-sub{display:block;font-size:10px;font-weight:500;color:#94a3b8;margin-top:3px}
.dpm-access{font-size:10px;font-weight:800;text-transform:uppercase;color:var(--dpm-role);padding:4px 7px;border:1px solid color-mix(in srgb,var(--dpm-role) 30%,transparent);background:color-mix(in srgb,var(--dpm-role) 10%,transparent);border-radius:6px}
.dpm-chevron{color:#94a3b8;font-size:11px}.dpm-body{padding:0 12px 12px;display:grid;gap:11px;min-width:0}
.dpm-target{display:flex;gap:7px;align-items:center;flex-wrap:wrap;padding:7px 9px;background:rgba(255,255,255,.026);border:1px solid rgba(148,163,184,.11);border-radius:8px}.dpm-target>span{color:#94a3b8;font-size:10px}.dpm-target>strong{font-size:12px;flex:1;min-width:0;overflow-wrap:anywhere}.dpm-wallet{font-variant-numeric:tabular-nums}
.dpm-group{display:grid;gap:6px;min-width:0}.dpm-group-label{font-size:11px;font-weight:800;color:#aab6ca}
.dpm-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.dpm-action{display:flex;align-items:center;gap:7px;text-align:left;min-width:0;min-height:41px;border:1px solid rgba(148,163,184,.16);border-radius:9px;background:rgba(255,255,255,.035);color:#dce3ee;padding:7px 8px;font-size:11px;font-weight:760}
.dpm-action:hover:not(:disabled),.dpm-action.dpm-active{border-color:color-mix(in srgb,var(--dpm-action-color) 52%,transparent);background:color-mix(in srgb,var(--dpm-action-color) 10%,#111a2e)}
.dpm-action.dpm-active{box-shadow:inset 2px 0 var(--dpm-action-color);color:#fff}
.dpm-action-icon{width:25px;height:25px;flex:0 0 25px;display:grid;place-items:center;color:var(--dpm-action-color);background:color-mix(in srgb,var(--dpm-action-color) 12%,transparent);border-radius:7px;font-size:14px}
.dpm-action-name{font-size:11px;font-weight:800;line-height:1.2;overflow-wrap:anywhere}
.dpm-form{min-width:0;display:grid;gap:10px;padding:11px;background:rgba(4,8,18,.42);border:1px solid rgba(148,163,184,.16);border-radius:11px}
.dpm-form-heading{display:flex;align-items:center;justify-content:space-between;gap:9px}.dpm-form-heading strong{font-size:13px;font-weight:850}.dpm-link{color:#b7c2d6;background:none;border:0;padding:4px;font-size:11px;text-decoration:underline;text-underline-offset:3px}
.dpm-duration{min-width:0;padding:0;margin:0;border:0}.dpm-duration legend{font-size:11px;font-weight:760;color:#cbd5e1;margin-bottom:6px;float:none;width:auto}.dpm-duration-grid{display:flex;flex-wrap:wrap;gap:5px}
.dpm-time{white-space:nowrap;min-height:30px;padding:5px 8px;border:1px solid rgba(148,163,184,.2);background:#111a2e;color:#aeb8cc;border-radius:7px;font-size:11px}
.dpm-time:hover:not(:disabled),.dpm-time.dpm-time-active{border-color:rgba(167,139,250,.6);background:rgba(124,58,237,.22);color:#f3eaff}
.dpm-reason-label{display:grid;gap:6px}.dpm-reason-label>span{font-size:11px;font-weight:760;color:#cbd5e1}.dpm-required{color:#fb7185}.dpm-reason-label small{float:right;font-size:10px;font-weight:500;color:#94a3b8}
.dpm-reason-label textarea::placeholder{color:#748197}.dpm-context{font-size:11px;line-height:1.45;color:#94a3b8;margin:0;overflow-wrap:anywhere}
.dpm-submit{min-height:38px;padding:9px 10px;border-radius:8px;font-size:12px;font-weight:850;color:#f4efff;border:1px solid rgba(167,139,250,.38);background:linear-gradient(145deg,#6146ac,#382b71)}
.dpm-submit:hover:not(:disabled){filter:brightness(1.12)}.dpm-confirm{background:color-mix(in srgb,var(--dpm-action-color) 20%,#141b2c);border-color:color-mix(in srgb,var(--dpm-action-color) 60%,transparent);color:#fff}
.dpm-review{display:grid;gap:7px;padding:9px;border-radius:8px;background:rgba(255,255,255,.026);border:1px solid rgba(148,163,184,.13);min-width:0}.dpm-review-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px}.dpm-review-row>span,.dpm-review-reason>span{color:#94a3b8;font-size:11px}.dpm-review-row>strong{font-size:11px;text-align:right;overflow-wrap:anywhere;min-width:0}.dpm-review-reason{display:grid;gap:6px;padding-top:6px;border-top:1px solid rgba(148,163,184,.13)}.dpm-review-reason p{margin:0;font-size:12px;line-height:1.45;color:#e2e8f0;white-space:pre-wrap;overflow-wrap:anywhere}
.dpm-status{padding:7px 9px;border-radius:7px;font-size:11px;line-height:1.4}.dpm-ok{color:#86efac;background:rgba(34,197,94,.08)}.dpm-error{color:#fda4af;background:rgba(244,63,94,.09)}
@media(max-width:360px){.dpm-body{padding:0 9px 9px}.dpm-header{padding:9px}.dpm-action{padding:6px;gap:5px}.dpm-action-icon{width:21px;height:21px;flex-basis:21px}.dpm-head-sub{font-size:9px}.dpm-wallet{width:100%}}
@media(prefers-reduced-motion:reduce){.dpm-panel button{transition:none}}
`;

export function PersonalMutePanel({moderation:m}:{moderation:ChatModeration}){
  const [pending,setPending]=useState<string|null>(null);
  const [error,setError]=useState("");
  const lock=useRef(false);
  if(!m.enabled)return <div style={muted}>Chat moderation is unavailable.</div>;
  const list=m.state?.personalMutes??[];
  async function unmute(wallet:string){
    if(lock.current||!m.ready||m.busy)return;
    lock.current=true;setPending(wallet);setError("");
    try{await m.setPersonalMute(wallet,false);feedback(true,"Player unmuted for you.");}
    catch{setError("Could not confirm the change. Refresh and try again.");feedback(false,"Unable to confirm unmute.");}
    finally{lock.current=false;setPending(null);}
  }
  return <section style={box} aria-label="Muted players">
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}><h2 style={heading}>Muted Players{m.ready?" · "+list.length:""}</h2><button type="button" style={button} onClick={m.refresh} disabled={m.busy}>Refresh</button></div>
    {!m.wallet?<div style={muted}>Complete DRIPZ sign-in to manage muted players.</div>:!m.ready?<div style={muted}>{m.error||"Loading muted players…"}</div>:list.length===0?<div style={muted}>You haven’t muted any players.</div>:list.map(p=><div key={p.wallet} style={{display:"flex",alignItems:"center",gap:10,justifyContent:"space-between",padding:"9px 0",borderTop:"1px solid rgba(148,131,235,.16)"}}><PlayerIdentity wallet={p.wallet} name={p.name}/><button type="button" style={button} disabled={m.busy||pending!==null} onClick={()=>void unmute(p.wallet)}>{pending===p.wallet?"Unmuting…":"Unmute"}</button></div>)}
    {error&&<div role="alert" style={{...muted,color:"#fda4af"}}>{error}</div>}
  </section>;
}
