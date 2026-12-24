import { readArchivedJackpot } from "@/solana/archive";
import { validateEntryEvents } from "@/solana/archive-format.mjs";
// Reconstruct individual successful wagers from the program's Entered events.
// The round account itself stores one aggregate entry per wallet.
import { Connection, PublicKey } from '@solana/web3.js';
import { Buffer } from 'buffer';
import { GAMES } from '@/solana/client';
export type JackpotTicket = {round_id:string;index:string;player:string;amount_lamports:string;entropy_hex?:string;client_seed_hex?:string;aggregate?:boolean};
const discriminator = Buffer.from('f7a415dedbb2eda0', 'hex');
export function decodeLogs(logs: readonly string[], creator: PublicKey, nonce: bigint): JackpotTicket[] {
  const stack:string[]=[]; const out:JackpotTicket[]=[];
  for(const log of logs){
    const invoke=/^Program (\S+) invoke \[\d+\]$/.exec(log);
    if(invoke){stack.push(invoke[1]);continue;}
    const end=/^Program (\S+) (?:success|failed:.*)$/.exec(log);
    if(end){if(stack[stack.length-1]!==end[1]) return [];stack.pop();continue;}
    if(stack[stack.length-1]!==GAMES.toBase58() || !log.startsWith('Program data: '))continue;
    const b=Buffer.from(log.slice(14),'base64');
    // Anchor event: discriminator, creator, nonce, wallet, amount, USD, price,
    // exponent, publish time, client seed, cumulative entropy, bet number.
    if(b.length!==182 || !b.subarray(0,8).equals(discriminator))continue;
    if(!new PublicKey(b.subarray(8,40)).equals(creator)||b.readBigUInt64LE(40)!==nonce)continue;
    const number=b.readUInt16LE(180); const amount=b.readBigUInt64LE(80);
    if(!number||!amount)continue;
    out.push({round_id:(nonce+1n).toString(),index:String(number-1),player:new PublicKey(b.subarray(48,80)).toBase58(),amount_lamports:amount.toString(),client_seed_hex:b.subarray(116,148).toString('hex'),entropy_hex:b.subarray(148,180).toString('hex')});
  }
  return out;
}
export function validateTickets(tickets: readonly JackpotTicket[], r:any): JackpotTicket[]|null {
  const count=Number(r.betCount), list=[...tickets].sort((a,b)=>Number(a.index)-Number(b.index));
  if(list.length!==count || list.some((e,i)=>Number(e.index)!==i))return null;
  const totals=new Map<string,bigint>(); let sum=0n;
  for(const e of list){const amount=BigInt(e.amount_lamports);if(amount<=0n)return null;totals.set(e.player,(totals.get(e.player)??0n)+amount);sum+=amount;}
  if(sum!==BigInt(r.pot.toString())||totals.size!==r.entries.length)return null;
  if(r.entries.some((e:any)=>totals.get(e.wallet.toBase58())!==BigInt(e.amount.toString())))return null;
  if(count && list[count-1].entropy_hex!==Buffer.from(r.entropy).toString('hex'))return null;
  return list;
}
type Cache={events:Map<string,JackpotTicket>;seen:Set<string>;pending:string[];before?:string;done:boolean; attempts:Map<string,number>;busy?:Promise<JackpotTicket[]|null>;lastScan:number};
const caches=new WeakMap<Connection,Map<string,Cache>>();
function ticketCache(c:Connection,key:PublicKey):Cache {
  let map=caches.get(c);if(!map){map=new Map();caches.set(c,map);}
  const k=key.toBase58();let state=map.get(k);if(!state){state={events:new Map(),seen:new Set(),pending:[],done:false,attempts:new Map(),lastScan:0};map.set(k,state);if(map.size>12)map.delete(map.keys().next().value!);}
  return state;
}
// Optional websocket events avoid rereading transactions that arrived while this tab was open.
export function recordJackpotLogs(c:Connection,key:PublicKey,creator:PublicKey,nonce:bigint,signature:string,logs:readonly string[]){
  const st=ticketCache(c,key);
  const events=decodeLogs(logs,creator,nonce);
  for(const e of events)st.events.set(e.index,e);
  // Only mark a signature seen when it carried an actual matching event. Logs can be truncated.
  if(events.length)st.seen.add(signature);
  return events.length;
}
export function cachedJackpotTickets(c:Connection,key:PublicKey,r:any):JackpotTicket[]|null{
  const st=ticketCache(c,key);
  return validateTickets([...st.events.values()].filter(e=>Number(e.index)<Number(r.betCount)),r);
}
export async function readJackpotTickets(c:Connection,key:PublicKey,r:any):Promise<JackpotTicket[]|null>{
  if(r.__archived){const archived=await readArchivedJackpot(c,key,'confirmed');if(!archived)throw Error('Archived ordered wagers unavailable');const rows=await validateEntryEvents(archived.supplement.entries,archived.account);return rows.map(e=>({round_id:(BigInt(r.nonce.toString())+1n).toString(),index:String(e.index),player:new PublicKey(e.wallet).toBase58(),amount_lamports:e.amount.toString(),client_seed_hex:e.clientSeed.toString('hex'),entropy_hex:e.entropy.toString('hex')}));}
  const st=ticketCache(c,key);const complete=()=>validateTickets([...st.events.values()].filter(e=>Number(e.index)<Number(r.betCount)),r);
  const already=complete();if(already)return already;
  if(st.busy)return st.busy;
  if(Date.now()-st.lastScan<3000)return null;
  st.lastScan=Date.now();
  st.busy=(async()=>{
    // Bound each pass: recover longer histories over successive refreshes, not a burst.
    if(st.pending.length===0){
      // Restart at the head after a complete pass; if new wagers arrived during
      // the scan, continue paging back until all numbered events reconcile.
      if(st.done){st.before=undefined;st.done=false;st.attempts.clear();}
      const page=await c.getSignaturesForAddress(key,{limit:50,...(st.before?{before:st.before}:{})},'confirmed');
      if(page.length){
        for(const row of page){if(row.err) {st.seen.add(row.signature);continue;}if(!st.seen.has(row.signature)&&(st.attempts.get(row.signature)??0)<2)st.pending.push(row.signature);}
        if(!st.done){st.before=page[page.length-1].signature;if(page.length<50)st.done=true;}
      }else st.done=true;
    }
    const batch=st.pending.splice(0,2);
    // Individual calls avoid requiring JSON-RPC batch support from the local gateway.
    for(const signature of batch){
      try{
        const tx=await c.getTransaction(signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});
        if(!tx?.meta){st.attempts.set(signature,(st.attempts.get(signature)??0)+1);continue;}
        if(!tx.meta.err){const logs=tx.meta.logMessages??[];for(const e of decodeLogs(logs,r.creator,BigInt(r.nonce.toString())))st.events.set(e.index,e);if(!tx.meta.logMessages){st.attempts.set(signature,2);continue;}}
        st.seen.add(signature);
      }catch{st.attempts.set(signature,(st.attempts.get(signature)??0)+1);break;}
    }
    // Requeue any remaining batch members not attempted after an RPC error.
    for(const sig of batch)if(!st.seen.has(sig)&&!st.pending.includes(sig)&&(st.attempts.get(sig)??0)<2)st.pending.push(sig);
    return complete();
  })().finally(()=>{st.busy=undefined;});
  return st.busy;
}
