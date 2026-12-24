export type StaffRole = "owner" | "admin" | "mod";
export type ModerationAction = "warn" | "delete_message" | "mute" | "ban" | "set_admin" | "set_mod" | "remove_staff";
export const isWallet = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
export const isMessageId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const isRole = (v: unknown): v is StaffRole => v === "owner" || v === "admin" || v === "mod";

export function allowedActions(actor: StaffRole | undefined, target: StaffRole | undefined, self: boolean, messageId?: string): ModerationAction[] {
  if (!actor || self || target === "owner") return [];
  if (actor !== "owner" && (target === "admin" || (actor === "mod" && target === "mod"))) return [];
  const actions: ModerationAction[] = ["warn", "mute"];
  if (isMessageId(messageId)) actions.splice(1, 0, "delete_message");
  if (actor !== "mod") actions.push("ban");
  if (actor === "owner") {
    if (target !== "admin") actions.push("set_admin");
    if (target !== "mod") actions.push("set_mod");
    if (target) actions.push("remove_staff");
  }
  return actions;
}

export function durations(action: ModerationAction, actor: StaffRole | undefined): {label:string; minutes:number|null}[] {
  if (action !== "mute" && action !== "ban") return [];
  const choices = [{label:"5 minutes",minutes:5},{label:"15 minutes",minutes:15},{label:"1 hour",minutes:60},{label:"6 hours",minutes:360},{label:"24 hours",minutes:1440}];
  if (actor === "mod") return action === "mute" ? choices : [];
  if (!actor) return [];
  return [...choices,{label:"7 days",minutes:10080},{label:"30 days",minutes:43200},...(action === "ban" ? [{label:"Permanent",minutes:null}] : [])];
}
export type ModerationState = {
  network: string; wallet:string|null; roles:Partial<Record<string,StaffRole>>;
  personalMutes:{wallet:string; name:string|null}[];
  restriction:{kind:"mute"|"ban"; reason:string; expiresAt:string|null}|null;
  warnings:{id:string;reason:string;createdAt:string}[];
};
const object = (v: unknown): Record<string,unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("Invalid moderation response");
  return v as Record<string,unknown>;
};
const list = (v: unknown, limit: number): unknown[] => {
  if (!Array.isArray(v) || v.length > limit) throw Error("Invalid moderation response");
  return v;
};
const reason = (v:unknown):string => {
  if(typeof v!=="string" || !v.trim() || v.length>500) throw Error("Invalid moderation reason");
  return v;
};
const timestamp = (v:unknown):string => {
  if(typeof v!=="string" || !Number.isFinite(Date.parse(v))) throw Error("Invalid moderation timestamp");
  return v;
};
export function parseModerationState(raw:unknown, network:string, wallet:string|null):ModerationState {
  const data=object(raw);
  if(data.version!==1 || data.network!==network || data.wallet!==wallet) throw Error("Moderation scope mismatch");
  const roles:Record<string,StaffRole>=Object.create(null);
  for(const item of list(data.roles,1000)) {
    const r=object(item);
    if(!isWallet(r.wallet)||!isRole(r.role)||roles[r.wallet]) throw Error("Invalid staff directory");
    roles[r.wallet]=r.role;
  }
  const seen=new Set<string>();
  const personalMutes=list(data.personal_mutes,1000).map(item=>{
    const m=object(item);
    if(!wallet||!isWallet(m.wallet)||m.wallet===wallet||seen.has(m.wallet)) throw Error("Invalid personal mute");
    seen.add(m.wallet);
    if(m.name!==null&&(typeof m.name!=="string"||m.name.length>100)) throw Error("Invalid muted name");
    return {wallet:m.wallet,name:m.name as string|null};
  });
  let restriction:ModerationState["restriction"]=null;
  if(data.restriction!==null){
    const r=object(data.restriction);
    if(!wallet||(r.kind!=="mute"&&r.kind!=="ban")||(r.kind==="mute"&&r.expires_at===null))throw Error("Invalid restriction");
    restriction={kind:r.kind, reason:reason(r.reason), expiresAt:r.expires_at===null?null:timestamp(r.expires_at)};
  }
  const warnings=list(data.warnings,50).map(item=>{
    const w=object(item);
    if(!wallet||!isMessageId(w.id))throw Error("Invalid warning");
    return {id:w.id,reason:reason(w.reason),createdAt:timestamp(w.created_at)};
  });
  return {network,wallet,roles,personalMutes,restriction,warnings};
}
export function activeRestriction(state:ModerationState|null,now=Date.now()){
  const r=state?.restriction;
  return r && (r.expiresAt===null||Date.parse(r.expiresAt)>now) ? r : null;
}

export type ChatRestriction = NonNullable<ModerationState["restriction"]>;

// The state RPC supplies only the current wallet's effective restriction.
// Normalize its timestamp so repeated reads don't cause duplicate notices.
export function restrictionNoticeKey(restriction: ChatRestriction): string {
  return JSON.stringify([restriction.kind, restriction.expiresAt === null ? null : Date.parse(restriction.expiresAt), restriction.reason]);
}

export function formatRestrictionNotice(restriction: ChatRestriction, locale?: string): string {
  const label = restriction.kind === "ban" ? "You are banned from chat." : "You are muted in chat.";
  const expiry = restriction.expiresAt === null
    ? "Permanent ban — no expiration."
    : "Expires: " + new Date(restriction.expiresAt).toLocaleString(locale, {
      year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
    }) + ".";
  return label + " " + expiry + " Reason: " + restriction.reason;
}

// Keep one automatic notice per effective restriction. A deliberate Send attempt
// always gets feedback even immediately after an automatic notice. Only
// repeated manual clicks within 750 ms are coalesced.
export type RestrictionNoticeRecord = {wallet:string; key:string; at:number; manual?:boolean};
export function shouldNotifyRestriction(last: RestrictionNoticeRecord|null, wallet:string, restriction:ChatRestriction, force=false, now=Date.now()): boolean {
  if (!last || last.wallet !== wallet || last.key !== restrictionNoticeKey(restriction)) return true;
  return force && (!last.manual || now-last.at>=750);
}

export function isNearChatBottom(scrollTop:number, scrollHeight:number, clientHeight:number, threshold=32):boolean {
  return Math.max(0,scrollHeight-clientHeight-scrollTop)<=threshold;
}

// One scoped read at a time. A forced refresh must not reuse an older read;
// this matters when a new sanction was applied between that read and Send.
export function createModerationReadQueue<T>(read:()=>Promise<T|null>, available:()=>boolean): (force?:boolean)=>Promise<T|null> {
  let inflight:Promise<T|null>|null=null;
  let queued:Promise<T|null>|null=null;
  const load=(force=false):Promise<T|null>=>{
    if(!available())return Promise.resolve(null);
    if(inflight){
      if(!force)return inflight;
      if(!queued)queued=inflight.then(()=>{
        queued=null;
        return load(false);
      });
      return queued;
    }
    const pending=Promise.resolve().then(()=>available()?read():null).then(value=>available()?value:null).catch(()=>null);
    inflight=pending;
    void pending.then(()=>{if(inflight===pending)inflight=null;});
    return pending;
  };
  return load;
}


// Input availability and permission to publish are separate concerns. A
// restricted wallet can edit a local draft and attempt Send, even while the
// history transport is reconnecting. The authenticated send RPC still decides
// whether a message can be posted.
export function chatComposerAccess(flags: {
  configured:boolean; verified:boolean; networkReady:boolean; sending:boolean;
  moderationEnabled:boolean; restrictionKnown:boolean; restrictionSuspected:boolean;
  hasDraft:boolean; cooldownActive:boolean;
}): {canEdit:boolean; canAttemptSend:boolean} {
  const available=flags.configured&&flags.verified&&!flags.sending;
  const canEdit=available&&(flags.networkReady||flags.moderationEnabled);
  // A restricted account has the same empty-draft button behavior as any
  // other account. Once text is entered, its Send attempt can explain the
  // restriction without publishing a message.
  const canAttemptSend=available&&flags.hasDraft&&(
    flags.restrictionKnown||flags.restrictionSuspected||
    flags.moderationEnabled||(flags.networkReady&&!flags.cooldownActive)
  );
  return {canEdit,canAttemptSend};
}

// First observation of a restriction (login, reconnect or return to a hidden
// tab) is silent. Only a newly observed sanction during a visible, continuous
// session produces an unsolicited notification.
export type RestrictionObservation = {wallet:string; key:string|null};
export function observeRestriction(previous:RestrictionObservation|null,wallet:string,restriction:ChatRestriction|null) {
  const key=restriction?restrictionNoticeKey(restriction):null;
  return {
    next:{wallet,key},
    notify:previous!==null&&previous.wallet===wallet&&key!==null&&previous.key!==key,
  };
}

// Optional staff graphics are selected solely by authenticated staff role,
// never by a username, profile field or user-supplied URL.
export function staffIconUrl(assets:Readonly<Record<string,string>>,role:StaffRole|undefined,failedSource?:string|null):string|null {
  if(!role)return null;
  const url=assets["../assets/"+role+".png"];
  return typeof url==="string"&&url.length>0&&url!==failedSource ? url : null;
}
export function staffBubbleCorner(mine:boolean):{left:number}|{right:number} {
  return mine?{left:-7}:{right:-7};
}

// One shared read queue per mounted network/wallet scope. Writes invalidate
// pre-write reads across all panels; forced reads queue behind older reads.
export function createSharedModerationScope<T>(read:()=>Promise<T|null>, now=()=>Date.now()) {
  let revision=0,writing=false;
  let cached:{at:number;value:T}|null=null;
  const queue=createModerationReadQueue(async()=>{
    const version=revision;
    const value=await read();
    if(writing||version!==revision||value===null)return null;
    cached={at:now(),value};return value;
  },()=>!writing);
  return {
    get writing(){return writing;},
    get revision(){return revision;},
    read(force=false){
      if(writing)return Promise.resolve(null);
      if(!force&&cached&&now()>=cached.at&&now()-cached.at<=1500)return Promise.resolve(cached.value);
      return queue(force);
    },
    beginWrite(){
      if(writing)return false;
      writing=true;revision++;cached=null;return true;
    },
    endWrite(){writing=false;revision++;cached=null;}
  };
}
