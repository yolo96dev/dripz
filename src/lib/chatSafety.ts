// Pure helpers for local client state. RPC/SQL remain authoritative.
export const EVENT_PREFIX = "dripz-mainnet-chat-event-v1:";
export const MAX_QUEUED_EVENTS = 100;
export const EVENT_MAX_AGE = 7 * 86400000;
export const isChatWallet = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
export const isChatSignature = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(v);
export type ChatEventRequest = {signature:string;kind:"player_tip"|"airdrop_tip";roundId?:string};
export type PendingChatEvent = ChatEventRequest & {owner:string;queuedAt:number;awaitingConfirmation?:boolean};
export function validRoundId(v:unknown):v is string {
  return typeof v === "string" && /^[1-9][0-9]{0,19}$/.test(v) && BigInt(v) <= 18446744073709551615n;
}
export function parsePendingChatEvent(key:string, value:unknown, now=Date.now()):PendingChatEvent|null {
  if (!value || typeof value!=="object" || Array.isArray(value)) return null;
  const r=value as Partial<PendingChatEvent>;
  if (!isChatWallet(r.owner)||!isChatSignature(r.signature)||key!==EVENT_PREFIX+r.signature||
    !Number.isSafeInteger(r.queuedAt)||r.queuedAt!>now||now-r.queuedAt!>EVENT_MAX_AGE||r.queuedAt!<=0||
    (r.awaitingConfirmation!==undefined&&typeof r.awaitingConfirmation!=="boolean")) return null;
  if(r.kind==="player_tip" && r.roundId===undefined)return {signature:r.signature,kind:r.kind,owner:r.owner,queuedAt:r.queuedAt!,awaitingConfirmation:r.awaitingConfirmation};
  if(r.kind==="airdrop_tip" && validRoundId(r.roundId))return {signature:r.signature,kind:r.kind,roundId:r.roundId,owner:r.owner,queuedAt:r.queuedAt!,awaitingConfirmation:r.awaitingConfirmation};
  return null;
}
export function safeChatEndpoint(value:string):boolean {
  try {
    const u=new URL(value);
    return !u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==="/"&&
      u.protocol==="https:";
  }catch{return false;}
}
// No fallback to localStorage (a different session namespace). On storage
// failure continue in memory, including failed removals as tombstones.
export function resilientSessionStorage(getStorage:()=>Pick<Storage,"getItem"|"setItem"|"removeItem">) {
  const fallback=new Map<string,string|null>();
  const failed=new Set<string>();
  return {
    getItem(key:string):string|null{
      if(failed.has(key))return fallback.get(key)??null;
      try{const v=getStorage().getItem(key);fallback.set(key,v);return v;}catch{return fallback.get(key)??null;}
    },
    setItem(key:string,value:string) {
      fallback.set(key,value);
      try{getStorage().setItem(key,value);failed.delete(key);}catch{failed.add(key); }
    },
    removeItem(key:string) {
      fallback.set(key,null);
      try{getStorage().removeItem(key);failed.delete(key);}catch{failed.add(key); }
    }
  };
}
