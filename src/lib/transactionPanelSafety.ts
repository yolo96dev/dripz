// UI lifecycle and read-only claim eligibility. Contracts remain authoritative.
export type ActiveRead = () => boolean;
export class HistoryReadStopped extends Error {
  constructor(){super("History read stopped");this.name="HistoryReadStopped";}
}
export function assertHistoryActive(active:ActiveRead){
  if(!active())throw new HistoryReadStopped();
}
export async function activeRead<T>(active:ActiveRead,request:()=>Promise<T>,timeoutMs=25_000):Promise<T>{
  assertHistoryActive(active);
  const value=await new Promise<T>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("History request timed out")),timeoutMs);
    Promise.resolve().then(()=>{assertHistoryActive(active);return request();}).then(
      result=>{clearTimeout(timer);resolve(result);},
      error=>{clearTimeout(timer);reject(error);}
    );
  });
  assertHistoryActive(active);
  return value;
}
export type HistorySlot<T>={value?:T;at:number;pending?:Promise<T>;failedAt?:number;failure?:unknown};
export function newSlot<T>():HistorySlot<T>{return {at:0};}
const FAILURE_COOLDOWN_MS=10_000;
export function isFresh(at:number,now:number,ms:number):boolean{return at>0&&now>=at&&now-at<ms;}
export async function readSlot<T>(slot:HistorySlot<T>,ttl:number,active:ActiveRead,loader:()=>Promise<T>):Promise<T>{
  assertHistoryActive(active);
  if(slot.pending){
    try{const result=await slot.pending;assertHistoryActive(active);return result;}
    catch(error){
      // A prior page may have unmounted while its transport was still pending.
      // A newly opened page may retry that cancelled load, without caching a failure.
      if(error instanceof HistoryReadStopped&&active())return readSlot(slot,ttl,active,loader);
      throw error;
    }
  }
  const now=Date.now();
  if(slot.value!==undefined&&isFresh(slot.at,now,ttl))return slot.value;
  if(slot.failedAt!==undefined&&isFresh(slot.failedAt,now,FAILURE_COOLDOWN_MS))throw slot.failure;
  const pending=Promise.resolve().then(()=>{assertHistoryActive(active);return loader();}).then(value=>{
    assertHistoryActive(active);slot.value=value;slot.at=Date.now();slot.failedAt=undefined;slot.failure=undefined;
    return value;
  }).catch(error=>{
    if(!active())throw new HistoryReadStopped();
    if(!(error instanceof HistoryReadStopped)){slot.failedAt=Date.now();slot.failure=error;}
    throw error;
  });
  slot.pending=pending;
  const clear=()=>{if(slot.pending===pending)slot.pending=undefined;};
  void pending.then(clear,clear);
  return pending;
}
export type GameKey="coinflip"|"jackpot"|"spin";
export type EligibleAction={kind:GameKey;id:string;wagerLamports:string;status:"CANCEL"|"REFUND"|"PAYOUT";reason:string};
export function gameForKind(kind:number):GameKey{
  if(kind===0)return "coinflip";if(kind===1)return "jackpot";if(kind===2)return "spin";
  throw Error("Invalid game kind");
}
function integer(value:unknown):bigint{
  if(value==null||typeof value==="boolean"||Array.isArray(value)||(typeof value==="number"&&!Number.isSafeInteger(value)))throw Error("Invalid round amount");
  const s=String(value);if(!/^\d{1,40}$/.test(s))throw Error("Invalid round amount");return BigInt(s);
}
export function eligibleAction(r:any,id:string,wallet:string):EligibleAction|null{
  if(!r||r.__archived||!Array.isArray(r.entries))return null;
  const kind=gameForKind(r.kind);
  const entries=r.entries.filter((entry:any)=>entry.wallet.toBase58()===wallet);
  if(entries.length!==1||entries[0].claimed!==false)return null;
  const wager=integer(entries[0].amount),prize=integer(r.prize);
  if(r.kind===0&&r.state===0&&r.entries.length===1&&r.creator.toBase58()===wallet&&wager>0n)
    return {kind,id,wagerLamports:wager.toString(),status:"CANCEL",reason:"Cancel unmatched coinflip"};
  if(r.kind!==2&&r.state===3&&wager>0n)
    return {kind,id,wagerLamports:wager.toString(),status:"REFUND",reason:"Refund available"};
  if(r.state===2&&r.winner.toBase58()===wallet&&prize>0n&&(r.kind!==2||r.creator.toBase58()===wallet))
    return {kind,id,wagerLamports:prize.toString(),status:"PAYOUT",reason:"Unclaimed payout"};
  return null;
}
export function sameAction(a:EligibleAction|null,b:EligibleAction):boolean{
  return !!a&&a.kind===b.kind&&a.id===b.id&&a.status===b.status&&a.wagerLamports===b.wagerLamports;
}
export function localMarkerCanBeCleared(previous:{signature:string|null;at:number}|null,current:{signature:string|null;at:number}|null,inFlight:boolean):boolean{
  return !inFlight&&!!previous&&!!current&&previous.signature===null&&current.signature===null&&previous.at===current.at;
}
export function isTransactionsRoute(path:string):boolean{return /^\/transactions\/?$/i.test(path);}
