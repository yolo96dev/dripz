// Local display, quote and refresh helpers. The program remains authoritative.
export const UNIT = 1_000_000n;
export const SCALE = 1_000_000_000_000n;
export const U64_MAX = (1n << 64n) - 1n;
export const min = (a:bigint,b:bigint) => a<b?a:b;
export type RewardMath = {cap:bigint;funded:bigint;allocated:bigint;totalStaked:bigint;index:bigint;lastCheckpoint:bigint;reserveFraction:bigint;cost:bigint[];rates:bigint[]};
export type PlayerMath = {totalXp:bigint;spentXp:bigint;staked:bigint;stakeIndex:bigint;stakeFraction:bigint;stakePending:bigint};
export function parseAmount(input:string):bigint {
  const s=input.trim();
  if(s.length>32||!/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(s))throw Error("Invalid token amount.");
  const [whole,fraction=""]=s.split(".");
  const n=BigInt(whole||"0")*UNIT+BigInt(fraction.padEnd(6,"0"));
  if(n<=0n||n>U64_MAX)throw Error("Amount must be positive and within token limits.");
  return n;
}
export function normalizeDripzAmount(value:string):string|null {
  const next=value.startsWith(".")?"0"+value:value;
  return next.length<=32&&/^\d*(?:\.\d{0,6})?$/.test(next)?next:null;
}
export function estimatedBurned(supply:bigint) {
  const initial=1_000_000n*UNIT;
  return supply>=0n&&supply<=initial?initial-supply:null;
}
// Preserve the existing Core checkpoint and staged conversion calculations.
export function projectDripzRewards(r:RewardMath,now:bigint) {
  let allocated=r.allocated,index=r.index;
  const stage=Number(min(5n,allocated/r.cap));
  const dt=now>r.lastCheckpoint?now-r.lastCheckpoint:0n;
  if(dt>0n&&stage<5&&r.totalStaked>0n&&allocated<r.funded){
    const room=min(r.cap-allocated%r.cap,r.funded-allocated);
    const delta=min(r.rates[stage]*dt*SCALE/864_000_000n,room*SCALE/r.totalStaked);
    const accrued=delta*r.totalStaked+r.reserveFraction;
    const fraction=accrued%SCALE;
    allocated+=accrued/SCALE+(fraction>0n?1n:0n)-(r.reserveFraction>0n?1n:0n);
    index+=delta;
  }
  return {...r,allocated,index};
}
export function quoteDripzConversion(r:RewardMath,available:bigint) {
  let remaining=available,allocated=r.allocated,tokens=0n,spent=0n;
  for(let i=0;i<5;i++){
    const stage=Number(min(5n,allocated/r.cap));
    if(stage>=5||allocated>=r.funded)break;
    const price=r.cost[stage]*1000n;
    const want=min(min(remaining*UNIT/price,r.cap-allocated%r.cap),r.funded-allocated);
    if(want===0n)break;
    const used=(want*price+UNIT-1n)/UNIT;
    remaining-=used;spent+=used;tokens+=want;allocated+=want;
  }
  return {tokens,spent,remaining,minimum:tokens>0n?(tokens*99n/100n||1n):0n};
}
export function conversionTerms(displayedXp:bigint,displayedMinimum:bigint,freshXp:bigint,fresh:ReturnType<typeof quoteDripzConversion>){
  if(displayedXp!==freshXp)throw Error("Your available XP changed. Review the updated quote and try again.");
  if(fresh.tokens===0n||fresh.minimum===0n)throw Error("No XP can be converted with the available reward pool.");
  if(displayedMinimum<=0n||fresh.tokens<displayedMinimum)throw Error("The conversion quote changed. Review the updated amount and try again.");
  return {maxXp:displayedXp,minimum:fresh.minimum>displayedMinimum?fresh.minimum:displayedMinimum};
}
export const TOKEN_POLL_MS=30_000;
export const TOKEN_FRESH_MS=45_000;
export const TOKEN_CACHE_MS=20_000;
export function freshSnapshot(at:number|undefined,now=Date.now(),maxAge=TOKEN_FRESH_MS){
  return typeof at==="number"&&at>0&&now>=at&&now-at<=maxAge;
}
// Fresh reads queue behind existing reads, never reuse a pre-action snapshot.
// Concurrent non-forced reads share the same result. Entries are scoped by
// connection (the caller's WeakMap) and wallet, bounded and expiring.
export function createTokenReadCache<T extends {at:number}>(now=()=>Date.now(),capacity=16){
  type Entry={value?:T;inflight?:Promise<T>;queued?:Promise<T>};
  const rows=new Map<string,Entry>();
  function trim(){
    for(const [key,row] of rows){
      if(!row.inflight&&!row.queued&&rows.size>capacity)rows.delete(key);
    }
  }
  function read(key:string,load:()=>Promise<T>,force=false):Promise<T>{
    let row=rows.get(key);
    if(!row){row={};rows.set(key,row);}
    const entry=row;
    const start=():Promise<T>=>{
      const work=Promise.resolve().then(load).then(result=>{
        if(rows.get(key)===entry)entry.value=result;
        return result;
      },error=>{
        if(rows.get(key)===entry)entry.value=undefined;
        throw error;
      });
      entry.inflight=work;
      void work.then(()=>finish(),()=>finish());
      function finish(){
        if(entry.inflight===work)entry.inflight=undefined;
        if(rows.get(key)===entry&&!entry.inflight&&!entry.queued&&!entry.value)rows.delete(key);
        trim();
      }
      return work;
    };
    if(entry.inflight){
      if(!force)return entry.queued??entry.inflight;
      if(!entry.queued){
        const old=entry.inflight;
        const queued=old.then(()=>undefined,()=>undefined).then(()=>{
          entry.queued=undefined;
          // Invalidation means this prior request must not repopulate cache.
          return rows.get(key)===entry?start():read(key,load,true);
        });
        entry.queued=queued;
      }
      return entry.queued;
    }
    if(!force&&entry.value&&freshSnapshot(entry.value.at,now(),TOKEN_CACHE_MS))return Promise.resolve(entry.value);
    if(entry.queued)return entry.queued;
    const result=start();trim();return result;
  }
  return {read,invalidate:()=>rows.clear(),get size(){return rows.size;}};
}

// Bound dashboard waiting time. Late RPC results cannot replace a newer view.
// The underlying web3 request may finish in the background.
export async function readWithDeadline<T>(read:()=>Promise<T>,ms=15000):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([
      Promise.resolve().then(read),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("DRIPZ data request timed out.")),ms);})
    ]);
  }finally{if(timer!==undefined)clearTimeout(timer);}
}
