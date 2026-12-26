import { readLinkedDisplayAccounts, displayRent } from "@/solana/liveRead";
import { wagerReferralAccounts } from '@/solana/referrals';
// Compatibility layer for the existing Jackpot UI, backed by program-owned PDAs.
import { Connection, PublicKey, Transaction, SystemProgram } from '@solana/web3.js';
import { Buffer } from 'buffer';
import { asBig, GAMES, EMPTY, decode, getPrograms, pda } from '@/solana/client';
import { buildClaim, getRound, listRounds, cachedRounds, checked, cfg, roundKey, bn, seed, nowSec } from '@/solana/actions';
import { assertWagerBounds } from './jackpotSafety';
import { committedHybridBeacon, isHybridVersion } from './jackpotResults';
import { readJackpotTickets, cachedJackpotTickets, type JackpotTicket } from './jackpotTickets';
const s=(v:any)=>v.toString();
const id=(r:any)=>(asBig(r.nonce)+1n).toString();
const ms=(v:any)=>(asBig(v)*1000n).toString();
const hex=(bytes:number[])=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
export function jackpotRoundView(r:any,key:PublicKey){
  if(![5,6,7,8].includes(r.version)||r.kind!==1||![0,1,2,3].includes(r.state))throw Error('Unsupported jackpot version or state');
  const hybrid=isHybridVersion(r.version);
  const frozen=r.version===8&&asBig(r.requestSlot)>0n;
  const beacon=hybrid&&r.entries.length>=2?committedHybridBeacon(asBig(r.deadline),r.version,asBig(r.requestedAt),asBig(r.requestSlot)):null;
  const settled=r.state===2, paid=settled&&r.entries.some((e:any)=>e.wallet.equals(r.winner)&&e.claimed);
  const rid=id(r), aggregate:(JackpotTicket & {claimed:boolean})[]=r.entries.map((e:any,i:number)=>({round_id:rid,index:s(i),player:e.wallet.toBase58(),amount_lamports:s(e.amount),claimed:!!e.claimed,aggregate:Number(r.betCount)!==r.entries.length}));
  const deadline=r.entries.length>=2?ms(r.deadline):'0';
  return {id:rid,version:r.version,frozen,unmatched_expires_at_ms:hybrid&&r.entries.length<2?ms(r.deadline):undefined,beacon_round:beacon?.round.toString(),beacon_at_ms:beacon?ms(beacon.time):undefined,oracle_overdue_at_ms:hybrid&&r.entries.length>=2?ms((frozen?asBig(r.requestedAt):asBig(r.deadline))+asBig(r.oracleTimeout)):undefined,status:r.state===3?'CANCELLED':paid?'PAID':settled?'SETTLED':r.state===1?'LOCKED':'OPEN',started_at_ms:r.entries.length>=2?ms(asBig(r.deadline)-asBig(r.jpDuration)):'0',ends_at_ms:deadline,
    paid_at_ms:paid?ms(r.settledAt):undefined,settled_at_ms:settled?ms(r.settledAt):undefined,cancelled_at_ms:r.state===3?ms(r.settledAt):undefined,
    min_entry_lamports:s(r.minBet),max_entry_lamports:s(r.maxBet),fee_bps:s(r.feeRates.reduce((a:number,b:number)=>a+b,0)+r.feeRates[4]),fee_account:r.house.toBase58(),total_pot_lamports:s(r.pot),entries_count:s(r.betCount),distinct_players_count:s(r.entries.length),entropy_hash_hex:hex(r.entropy),
    round_address:key.toBase58(),round_creator:r.creator.toBase58(),request_seed_hex:asBig(r.requestSlot)>0n?hex(r.seed):undefined,request_slot:asBig(r.requestSlot)>0n?s(r.requestSlot):undefined,
    randomness_hex:settled?hex(r.randomness):undefined,ticket:settled?s(r.ticket):undefined,winner:settled?r.winner.toBase58():undefined,prize_lamports:settled?s(r.prize):undefined,cum_jp1_payout_lamports:settled&&r.progressive1!=null?s(r.progressive1):undefined,cum_jp2_payout_lamports:settled&&r.progressive2!=null?s(r.progressive2):undefined,paid,
    fee_lamports:s(asBig(r.housePaid)+asBig(r.devPending)+asBig(r.spinPaid)+asBig(r.weeklyPaid)+asBig(r.airdropPaid)+2n*asBig(r.progressiveContribution)),wallet_totals:aggregate};
}
const cache=new WeakMap<Connection,{at:number;promise:Promise<{g:any;key:PublicKey;r:any}>}>();
const history=new WeakMap<Connection,Map<string,{at:number;promise:ReturnType<typeof listRounds>}>>();
const known=new WeakMap<Connection,Map<string,PublicKey>>();
function remember(c:Connection,r:any,key:PublicKey){let m=known.get(c);if(!m){m=new Map();known.set(c,m);}m.set(id(r),key);if(m.size>64)m.delete(m.keys().next().value!);}
async function active(c:Connection){
  const old=cache.get(c);if(old&&Date.now()-old.at<1000)return old.promise;
  const promise=(async()=>{
    const {games}=await checked(c);
    const view=await readLinkedDisplayAccounts(c,'jackpot',[cfg(GAMES)],values=>{
      const g=decode(games,'gamesConfig',values[0]);
      return g.activeJackpot.equals(EMPTY)?null:g.activeJackpot;
    },key=>[key]);
    const g=decode(games,'gamesConfig',view.head[0]),key:PublicKey=g.activeJackpot;
    const r=view.key?decode(games,'round',view.linked[0],true):null;
    if(view.key&&(!r||r.kind!==1||!roundKey(1,r.creator,r.nonce).equals(key)))throw Error('Active jackpot unavailable');
    if(r)remember(c,r,key);
    return {g,key,r};
  })();
  const entry={at:Infinity,promise};cache.set(c,entry);
  void promise.then(()=>{entry.at=Date.now();},()=>{if(cache.get(c)===entry)cache.delete(c);});
  return promise;
}
export function invalidateJackpot(c:Connection,activeOnly=false){cache.delete(c);if(!activeOnly)history.delete(c);}
async function byId(c:Connection,roundId:any){const n=BigInt(String(roundId));if(n<=0n)return null;const a=cache.get(c);if(a&&Date.now()-a.at<1000){const snapshot=await a.promise;if(snapshot.r&&id(snapshot.r)===String(n))return {publicKey:snapshot.key,account:snapshot.r};}let map=history.get(c);if(!map){map=new Map();history.set(c,map);}let row=map.get(String(n));if(!row||Date.now()-row.at>1500){const key=known.get(c)?.get(String(n));const promise=key?getRound(c,key).then(r=>r?[{publicKey:key,account:r}]:listRounds(c,1,n-1n)):listRounds(c,1,n-1n);row={at:Date.now(),promise};map.set(String(n),row);const target=row;promise.catch(()=>{if(map?.get(String(n))===target)map.delete(String(n));});if(map.size>32)map.delete(map.keys().next().value!);}const rows=await row.promise;if(rows.length>1)throw Error('Duplicate jackpot nonce');if(rows[0])remember(c,rows[0].account,rows[0].publicKey);return rows[0]??null;}
// A confirmed account subscription carries the same program-owned bytes as
// a confirmed RPC read. Validate the owner, discriminator, PDA and version.
export function confirmedJackpotResult(c:Connection,key:PublicKey,info:NonNullable<Parameters<typeof decode>[2]>){
  const r=decode(getPrograms(c).games,'round',info);
  if(r.kind!==1||r.state!==2||!roundKey(1,r.creator,r.nonce).equals(key))return null;
  const view=jackpotRoundView(r,key);
  remember(c,r,key);
  history.get(c)?.delete(view.id);
  return view;
}
export async function jackpotHistory(c:Connection){return (await cachedRounds(c,1)).map(row=>{remember(c,row.account,row.publicKey);return jackpotRoundView(row.account,row.publicKey);});}
export async function jackpotSnapshot(c:Connection) {
  const {g,r,key}=await active(c);
  return {id:r?id(r):(asBig(g.nextJackpotNonce)+1n).toString(),round:r?jackpotRoundView(r,key):null,paused:g.paused||!!(g.pausedMask&2)};
}
export async function jackpotView(c:Connection,programId:string,method:string,args:Record<string,any>={}):Promise<any>{
  if(programId!==GAMES.toBase58())throw Error('Wrong Games program');
  if(['get_active_round_id','get_active_round','get_paused','get_cumulative_jackpots'].includes(method)){
    const {g,r,key}=await active(c);
    switch(method){case 'get_active_round_id':return r?id(r):(asBig(g.nextJackpotNonce)+1n).toString();case 'get_active_round':return r?jackpotRoundView(r,key):null;case 'get_paused':return g.paused||!!(g.pausedMask&2);case 'get_cumulative_jackpots':{
      const {games}=await checked(c);
      const values=await c.getMultipleAccountsInfo([1,2].map(kind=>pda(GAMES,'bank',Buffer.from([kind]))),'confirmed');
      const [a,b]=await Promise.all(values.map(async(info,i)=>{
        if(!info||decode(games,'bank',info).kind!==i+1)throw Error('Bank mismatch');
        const rent=await displayRent(c,info.data.length);return BigInt(Math.max(0,info.lamports-rent));
      }));
      return {enabled:true,jp1_pool_lamports:s(a),jp2_pool_lamports:s(b),jp1_odds:s(g.progressiveOdds[0]),jp2_odds:s(g.progressiveOdds[1])};}}
  }
  if(method==='list_entries_cached'){
    // No network read: only use a matching active snapshot already retrieved by refreshAll.
    const current=cache.get(c);if(!current)return [];
    const {r,key}=await current.promise;
    if(!r||id(r)!==String(args.round_id))return [];
    return cachedJackpotTickets(c,key,r)??[];
  }
  const row=await byId(c,args.round_id);const rr=row?.account;
  switch(method){
    case 'get_round':return rr?jackpotRoundView(rr,row!.publicKey):null;
    case 'get_round_verify':return rr?jackpotRoundView(rr,row!.publicKey):null;
    case 'list_entries':{if(!rr)return [];const v=jackpotRoundView(rr,row!.publicKey);if(Number(rr.betCount)===rr.entries.length)return v.wallet_totals.slice(Number(args.from_index??0),Number(args.from_index??0)+Number(args.limit??600));let individual:JackpotTicket[]|null=null;try{individual=await readJackpotTickets(c,row!.publicKey,rr);}catch{/* Retain verified aggregate totals; never invent ticket history. */}return (individual??v.wallet_totals).slice(Number(args.from_index??0),Number(args.from_index??0)+Number(args.limit??600));}
    case 'get_player_total':return s(rr?.entries.find((e:any)=>e.wallet.toBase58()===(args.account_id??args.player))?.amount??0);
    case 'get_refund_claimed':{const e=rr?.entries.find((e:any)=>e.wallet.toBase58()===(args.account_id??args.player));if(!rr||rr.state!==3||!e)throw Error('Refund status unavailable');return !!e.claimed;}
    default:throw Error(`Unsupported jackpot view ${method}`);
  }
}
// Match the existing buildEnter validation, but fetch both accounts at one
// confirmed context instead of two serial reads (and no redundant round fetch).
async function buildFreshJackpotEnter(c:Connection,wallet:PublicKey,key:PublicKey,amount:bigint){
  const {games}=await checked(c);
  const config=cfg(GAMES);
  const [ri,gi]=await c.getMultipleAccountsInfo([key,config],'confirmed');
  const r=decode(games,'round',ri,true),g=decode(games,'gamesConfig',gi);
  if(!r||r.kind!==1||![5,6,7,8].includes(r.version)||!roundKey(1,r.creator,r.nonce).equals(key)||r.state!==0||(r.version===8&&asBig(r.requestSlot)>0n)||g.paused||(g.pausedMask&2))throw Error('Round is not accepting new entries');
  if(!g.activeJackpot.equals(key))throw Error('Jackpot changed. Refresh before wagering.');
  assertWagerBounds(amount,asBig(r.minBet),asBig(r.maxBet));
  if((isHybridVersion(r.version)||r.entries.length>0)&&BigInt(nowSec())>=asBig(r.deadline))throw Error('Betting has closed');
  const price=String(import.meta.env.VITE_DRIPZ_PYTH_PRICE_ACCOUNT||'').trim();
  if(!price)throw Error('Wagers require a fresh configured Pyth SOL/USD price account.');
  return new Transaction().add(await games.methods.enter(bn(amount),seed()).accountsStrict({player:wallet,config,round:key,price:new PublicKey(price),systemProgram:SystemProgram.programId,...wagerReferralAccounts(key,wallet)}).remainingAccounts(r.version===8&&ri&&ri.data.length<5612?[{pubkey:pda(GAMES,'jackpot-rent',Buffer.from(r.creator.toBuffer())),isSigner:false,isWritable:true}]:[]).instruction());
}
export async function buildJackpotTransaction(c:Connection,programId:string,wallet:PublicKey,method:string,args:Record<string,any>,lamports:string):Promise<Transaction>{if(programId!==GAMES.toBase58())throw Error('Wrong Games program');if(method==='enter'){const key=known.get(c)?.get(String(args.round_id))??(await byId(c,args.round_id))?.publicKey;if(!key)throw Error('Jackpot changed; refresh first');return buildFreshJackpotEnter(c,wallet,key,BigInt(lamports));}if(method==='claim_refund'){const a=await byId(c,args.round_id);if(!a||a.account.state!==3)throw Error('Refund unavailable');return buildClaim(c,wallet,a.publicKey);}throw Error('Unsupported jackpot transaction');}
