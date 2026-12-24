// Read-only UI safeguards. Ranking and reward amounts remain those supplied by weekly().
export const WEEKLY_POLL_MS=30_000;
export const WEEKLY_MIN_REFRESH_MS=10_000;
export const WEEKLY_STALE_MS=90_000;
export const VOLUME_TTL_MS=120_000;
export const DISTRIBUTION_TTL_MS=120_000;
export const DISTRIBUTION_STALE_MS=180_000;
export function unsigned(value: unknown): bigint {
  if(typeof value==='number'&&(!Number.isSafeInteger(value)||value<0))throw Error('Invalid weekly integer');
  if(value===null||value===undefined||typeof value==='boolean'||Array.isArray(value))throw Error('Invalid weekly integer');
  const s=String(value);
  if(!/^\d{1,40}$/.test(s))throw Error('Invalid weekly integer');
  return BigInt(s);
}
export function weekRange(id:unknown,start:unknown,end:unknown){
  const i=unsigned(id),a=unsigned(start),b=unsigned(end);
  if(i>18446744073709551615n||a===0n||b<=a||b*1000n>8640000000000000n)throw Error('Invalid weekly range');
  return {id:i,start:a,end:b};
}
export function validateLeaders<T extends {wallet:{toBase58():string};usdMicros:unknown;payout:unknown;percent:number}>(rows:T[]):T[]{
  if(!Array.isArray(rows)||rows.length>1000)throw Error('Invalid weekly leaders');
  const wallets=new Set<string>();
  for(const row of rows){
    const wallet=row.wallet.toBase58();
    if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)||wallets.has(wallet))throw Error('Invalid or duplicate weekly player');
    wallets.add(wallet);
    unsigned(row.usdMicros);unsigned(row.payout);
    if(typeof row.percent!=='number'||!Number.isFinite(row.percent)||row.percent<0||row.percent>100)throw Error('Invalid weekly payout percent');
  }
  return rows; // Never re-rank ties or calculate different payouts.
}
export function isFresh(at:number,now:number,ttl:number):boolean{
  return Number.isFinite(at)&&at>0&&now>=at&&now-at<ttl;
}
export function shouldRefresh(now:number,lastStart:number,running:boolean,visible:boolean,minGap=WEEKLY_MIN_REFRESH_MS):boolean{
  return visible&&!running&&(!lastStart||now<lastStart||now-lastStart>=minGap);
}
export function volumeKey(epoch:string,start:string,end:string,wallet:string,score:string):string{
  return JSON.stringify([epoch,start,end,wallet,score]);
}
export function safeName(value:unknown):string{
  return typeof value==='string'&&/^[a-zA-Z0-9_-]{2,24}$/.test(value)?value:'Player';
}
export function safeLevel(value:unknown):number|null{
  return typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=100?value:null;
}
export function boundedSet<K,V>(map:Map<K,V>,key:K,value:V,capacity:number){
  map.delete(key);map.set(key,value);
  while(map.size>capacity){const first=map.keys().next();if(first.done)break;map.delete(first.value);}
}
export function claimAmount(values:readonly number[],recipientPaysFee:boolean):bigint|null{
  if(values.length!==5||!values.every(v=>Number.isSafeInteger(v)&&v>=0))return null;
  const paid=BigInt(values[0])-BigInt(values[1]);
  const received=BigInt(values[3])-BigInt(values[2])+(recipientPaysFee?BigInt(values[4]):0n);
  return paid>=0n&&paid===received?paid:null;
}
export function readDeadline<T>(promise:Promise<T>,ms=20_000):Promise<T>{
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Weekly read timed out')),ms);
    promise.then(result=>{clearTimeout(timer);resolve(result);},error=>{clearTimeout(timer);reject(error);});
  });
}
// Match credited, settled SOL entries to the authoritative USD score.
// Incomplete history is never presented as a known SOL amount.
export function matchWeeklySolVolumes(
  rounds:Array<{publicKey:{toBase58():string};account:any}>,
  week:{id:unknown;start:unknown;end:unknown},
  leaders:ReadonlyArray<{player:string;weekly_usd_micros:string}>
):Map<string,bigint>{
  const {id,start,end}=weekRange(week.id,week.start,week.end);
  const totals=new Map(leaders.map(row=>[row.player,{usd:0n,lamports:0n}]));
  const seen=new Set<string>();
  for(const {publicKey,account:r} of rounds){
    if(!r||r.state!==2||(r.kind!==0&&r.kind!==1)||unsigned(r.weekId)!==id)continue;
    const settled=unsigned(r.settledAt);
    if(settled<start||settled>=end)continue;
    const key=publicKey.toBase58();
    if(seen.has(key))continue;
    seen.add(key);
    if(!Array.isArray(r.entries))throw Error('Invalid weekly entries');
    for(const e of r.entries){
      if(e.xpCredited!==true)continue;
      const total=totals.get(e.wallet.toBase58());
      if(!total)continue;
      const usd=unsigned(e.usdMicros),lamports=unsigned(e.amount);
      if(usd<=0n||lamports<=0n)throw Error('Invalid credited wager');
      total.usd+=usd;total.lamports+=lamports;
    }
  }
  const matched=new Map<string,bigint>();
  for(const row of leaders){
    const total=totals.get(row.player)!;
    if(total.usd===unsigned(row.weekly_usd_micros))matched.set(row.player,total.lamports);
  }
  return matched;
}
