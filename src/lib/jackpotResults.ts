import type { JackpotTicket } from './jackpotTickets';
export type ResultRound = {id:string;status:string;winner?:string;prize_lamports?:string;cum_jp1_payout_lamports?:string;cum_jp2_payout_lamports?:string;paid?:boolean;settled_at_ms?:string;paid_at_ms?:string;total_pot_lamports:string;wallet_totals?:JackpotTicket[];ticket?:string};
export type DailyRecord = {roundId:string;accountId:string;chancePct:number;winnerTotalLamports:string;potLamports:string;prizeLamports?:string;setAtMs:number;windowEndMs:number};
export function winnerShare(r:ResultRound){
  const pot=BigInt(r.total_pot_lamports||'0');
  const total=(r.wallet_totals??[]).filter(e=>e.player===r.winner).reduce((n,e)=>n+BigInt(e.amount_lamports),0n);
  if(pot<=0n||total<=0n||total>pot)return null;
  return {chancePct:Number(total)/Number(pot)*100,winnerTotalLamports:total.toString(),potLamports:pot.toString()};
}
export function dailyRecord(rows:readonly ResultRound[],now:number,tz:string):DailyRecord|null{
  let format:Intl.DateTimeFormat;
  try{format=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'});}catch{format=new Intl.DateTimeFormat('en-CA',{timeZone:'UTC',year:'numeric',month:'2-digit',day:'2-digit'});}
  const today=format.format(now);let best:DailyRecord|null=null;
  for(const r of rows){
    if(!['SETTLED','PAID'].includes(r.status)||!r.winner||BigInt(r.prize_lamports??'0')<=0n)continue;
    const at=Number(r.settled_at_ms??r.paid_at_ms??0);
    if(!Number.isSafeInteger(at)||at<=0||at>now||format.format(at)!==today)continue;
    const c=winnerShare(r);if(!c)continue;
    if(best){const a=BigInt(c.winnerTotalLamports)*BigInt(best.potLamports),b=BigInt(best.winnerTotalLamports)*BigInt(c.potLamports);if(a>b||(a===b&&(at>best.setAtMs||(at===best.setAtMs&&BigInt(r.id)>=BigInt(best.roundId)))))continue;}
    best={roundId:r.id,accountId:r.winner,...c,prizeLamports:r.prize_lamports,setAtMs:at,windowEndMs:0};
  }
  return best;
}
// Contract draws against wallet aggregates in first-entry order. Mapping its
// offset within that wallet to original bet-number order is a UI derivation.
export function winningTicket(r:ResultRound,tickets:readonly JackpotTicket[]):JackpotTicket|undefined{
  if(r.ticket===undefined||!r.winner)return;
  let offset=BigInt(r.ticket);if(offset<0n||offset>=BigInt(r.total_pot_lamports))return;
  for(const aggregate of r.wallet_totals??[]){const size=BigInt(aggregate.amount_lamports);if(offset>=size){offset-=size;continue;}
    if(aggregate.player!==r.winner)return;
    for(const e of tickets.filter(e=>e.player===r.winner)){const a=BigInt(e.amount_lamports);if(offset<a)return e;offset-=a;}return;
  }
}

// Contract v6/v7 schedule and draw. The browser recomputes the result; BLS pairing
// and ORAO quorum verification are performed by their on-chain programs.
const BEACON_GENESIS=1692803367n;
const MAX_I64=(1n<<63n)-1n;
const U64=1n<<64n;
export const QUICKNET_CHAIN='52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971';
export function isHybridVersion(version:unknown):version is 6|7|8{return version===6||version===7||version===8;}
export function hybridBeaconSchedule(deadline:bigint,version:number){
  if(!isHybridVersion(version))throw Error('Unsupported hybrid version');
  const lead=version===6?30n:6n;
  const delta=deadline+lead-BEACON_GENESIS;
  if(delta<0n||deadline+lead>MAX_I64||delta>MAX_I64-2n)throw Error('Invalid hybrid deadline');
  const round=(delta+2n)/3n+1n,time=BEACON_GENESIS+(round-1n)*3n;
  if(time>MAX_I64)throw Error('Beacon time overflow');
  return {round,time};
}
export function committedHybridBeacon(deadline:bigint,version:number,requestedAt:bigint,requestSlot:bigint){
  if(version===8){
    if(requestSlot===0n)return null;
    if(requestedAt<deadline||requestedAt<=0n)throw Error('Invalid frozen request time');
    return hybridBeaconSchedule(requestedAt,version);
  }
  return hybridBeaconSchedule(deadline,version);
}
export function proofHex(bytes:Uint8Array){return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');}
export function proofBytes(hex:string,length:number){
  if(hex.length!==length*2||!/^[0-9a-f]+$/i.test(hex))throw Error('Invalid proof bytes');
  return Uint8Array.from({length},(_,i)=>parseInt(hex.slice(i*2,i*2+2),16));
}
export function proofU64(n:bigint,little=true){
  if(n<0n||n>=U64)throw Error('Invalid u64');
  const b=new Uint8Array(8);new DataView(b.buffer).setBigUint64(0,n,little);return b;
}
export async function proofHash(...parts:Uint8Array[]){
  const all=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let pos=0;
  for(const p of parts){all.set(p,pos);pos+=p.length;}
  return new Uint8Array(await crypto.subtle.digest('SHA-256',all.buffer));
}
const ascii=(s:string)=>new TextEncoder().encode(s);
export async function combineHybrid(program:Uint8Array,key:Uint8Array,seed:Uint8Array,beacon:bigint,orao:Uint8Array,sig:Uint8Array,entropy:Uint8Array,pot:bigint){
  if([program.length,key.length,seed.length,orao.length,sig.length,entropy.length].join(',')!=='32,32,32,64,48,32')throw Error('Invalid hybrid input lengths');
  const parts=[program,key,seed,proofU64(beacon,false),orao,sig,entropy,proofU64(pot)];
  const [a,b]=await Promise.all([proofHash(ascii('DRIPZ_HYBRID_V1_A'),...parts),proofHash(ascii('DRIPZ_HYBRID_V1_B'),...parts)]);
  const out=new Uint8Array(64);out.set(a);out.set(b,32);return out;
}
export async function reproduceJackpotDraw(program:Uint8Array,key:Uint8Array,random:Uint8Array,entropy:Uint8Array,pot:bigint){
  if(program.length!==32||key.length!==32||random.length!==64||entropy.length!==32||pot<=0n||pot>=U64)throw Error('Invalid draw inputs');
  const threshold=(U64-pot)%pot;
  for(let i=0;i<128;i++){
    const counter=new Uint8Array(4);new DataView(counter.buffer).setUint32(0,i,true);
    const h=await proofHash(ascii('DRIPZ_DRAW_V1'),program,key,random,entropy,ascii('jackpot'),counter);
    const x=new DataView(h.buffer,h.byteOffset,h.byteLength).getBigUint64(0,true);
    if(x>=threshold)return x%pot;
  }
  throw Error('Draw rejection limit reached');
}
export function winnerFromAggregates(ticket:bigint,pot:bigint,entries:readonly {player:string;amount_lamports:string}[]){
  if(ticket<0n||ticket>=pot)throw Error('Ticket outside pot');
  let total=0n,winner='';const seen=new Set<string>();
  for(const e of entries){const amount=BigInt(e.amount_lamports);if(amount<=0n||!e.player||seen.has(e.player))throw Error('Invalid aggregate entries');seen.add(e.player);total+=amount;if(!winner&&ticket<total)winner=e.player;}
  if(total!==pot||!winner)throw Error('Aggregate totals do not match pot');return winner;
}

// Latest independently recorded positive progressive awards, not pool balances.
export function latestProgressiveWinner(rows:readonly ResultRound[], tier:1|2) {
  let best: {roundId:string;accountId:string;prizeLamports:string;chancePct?:number;paid:boolean}|null=null;
  for(const r of rows){
    if(!['SETTLED','PAID'].includes(r.status)||!r.winner)continue;
    const raw=tier===1?r.cum_jp1_payout_lamports:r.cum_jp2_payout_lamports;
    if(raw===undefined)continue;
    try {
      const amount=BigInt(raw), total=BigInt(r.prize_lamports??'0'), nonce=BigInt(r.id);
      if(amount<=0n||nonce<=0n||amount>total)continue;
      if(best&&nonce<BigInt(best.roundId))continue;
      if(best&&nonce===BigInt(best.roundId)&&best.paid)continue;
      best={roundId:r.id,accountId:r.winner,prizeLamports:amount.toString(),chancePct:winnerShare(r)?.chancePct,paid:r.status==='PAID'||r.paid===true};
    }catch{continue;}
  }
  return best;
}
