import { readLinkedDisplayAccounts, displayRent } from "./liveRead";
import { Buffer } from 'buffer';
import { assertTokenEnabled } from './deployment';
import { Connection, PublicKey } from '@solana/web3.js';
import { CORE, GAMES, MINT, TOKEN, pda, asBig, le64, decode } from './client';
import { account, checked, cachedRounds, getRound, playerKey } from './actions';
export const levelOf=(n:bigint)=>{let l=1;while(l<100&&100000000n*BigInt(l)**2n<=n)l++;return l;};
export function xpView(p:any,wallet:string){const n=asBig(p?.lifetimeUsdMicros??0),spent=asBig(p?.spentXpMicros??0);return {player:wallet,xp_total_milli:(n/1000n).toString(),xp_claimed_milli:(spent/1000n).toString(),xp_available_milli:((n-spent)/1000n).toString(),level:levelOf(n)};}
export function profileView(p:any,wallet:string){return p?{account_id:wallet,username:p.username||wallet,pfp_url:p.url||'',updated_at_ms:(asBig(p.updatedAt)*1000n).toString()}:null;}
export async function playerRows(c:Connection){const {core}=await checked(c);const rows=await (core.account as any).player.all();return rows.filter((r:any)=>playerKey(r.account.wallet).equals(r.publicKey)).map((r:any)=>r.account);}
export async function weekly(c:Connection){
  const {core}=await checked(c);
  const snapshot=await readLinkedDisplayAccounts(c,'weekly',[pda(CORE,'config'),pda(CORE,'weekly-bank')],values=>
    pda(CORE,'week',le64(decode(core,'config',values[0]).weekId)),key=>[key]);
  const config=decode(core,'config',snapshot.head[0]);
  const weekKey=snapshot.key!;
  const weekInfo=snapshot.linked[0],legacyInfo=snapshot.head[1];
  const w=decode(core,'week',weekInfo);
  const mode=decode(core,'weeklyBank',legacyInfo);
  if(asBig(w.id)!==asBig(config.weekId)||w.version!==3||![1,2].includes(mode.version))throw Error('Unexpected weekly account state');
  const vault=mode.version===2?weekInfo!:legacyInfo!;
  const rent=await displayRent(c,vault.data.length);
  if(!Number.isSafeInteger(vault.lamports)||vault.lamports<rent)throw Error('Invalid weekly vault balance');
  const poolBalance=BigInt(vault.lamports-rent);
  const percent=mode.version===2?(w.rewardBps===0?0:10000):w.rewardBps;
  const budget=w.finalized?asBig(w.budget):poolBalance*BigInt(percent)/10000n;
  const denom=w.splits.slice(0,w.leaders.length).reduce((a:number,b:number)=>a+b,0);
  let remaining=budget;
  const leaders=w.leaders.map((l:any,i:number)=>{const payout=denom===0?0n:i===w.leaders.length-1?remaining:budget*BigInt(w.splits[i])/BigInt(denom);remaining-=payout;return {...l,payout,percent:denom?100*w.splits[i]/denom:0};});
  return {w,budget,leaders,poolBalance,vaultMode:mode.version,weekAddress:weekKey.toBase58()};
}
export function statsFor(rows:any[],wallet:string){let wager=0n,win=0n,pnl=0n;for(const {account:r} of rows){if(r.state!==2)continue;const e=r.entries.find((e:any)=>e.wallet.toBase58()===wallet);if(!e)continue;const a=asBig(e.amount);const p=r.winner.toBase58()===wallet?asBig(r.prize):0n;wager+=a;pnl+=p-a;if(p>win)win=p;}return {total_wagered_lamports:wager.toString(),highest_payout_lamports:win.toString(),pnl_lamports:pnl.toString()};}
export async function playerStats(c:Connection,wallet:string,kind:number){return statsFor(await cachedRounds(c,kind),wallet);}
export async function rewardState(c:Connection){assertTokenEnabled();const r=await account(c,'core','rewards',pda(CORE,'rewards'));if(!r.mint.equals(MINT)||!r.tokenProgram.equals(TOKEN)||asBig(r.unit)!==1000000n)throw Error('Unexpected reward mint');return r;}
// Replay only the deterministic draw from the bytes retained in the program-owned account.
// This does not independently verify ORAO fulfillment, the entropy history, or transfers.
async function draw(key:PublicKey,r:any,tag:string,bound:bigint){if(bound<=0n||bound>=2n**64n)throw Error('Invalid draw bound');const threshold=(2n**64n)%bound;for(let i=0;i<128;i++){const counter=Buffer.alloc(4);counter.writeUInt32LE(i);const bytes=Buffer.concat([Buffer.from('DRIPZ_DRAW_V1'),GAMES.toBuffer(),key.toBuffer(),Buffer.from(r.randomness),Buffer.from(r.entropy),Buffer.from(tag),counter]);const h=Buffer.from(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes)));const x=h.readBigUInt64LE();if(x>=threshold)return x%bound;}throw Error('Draw rejection limit reached');}
export async function replay(c:Connection,input:string,kind:number){let key:PublicKey;if(kind===1&&/^#?\d+$/.test(input)){const n=BigInt(input.replace('#',''));if(n<1n)throw Error('Invalid jackpot ID');const rows=(await cachedRounds(c,1)).filter(x=>asBig(x.account.nonce)===n-1n);if(rows.length!==1)throw Error('Round not retained or ambiguous; use its PDA');key=rows[0].publicKey;}else{key=new PublicKey(input);}const r=await getRound(c,key);if(!r||r.kind!==kind)throw Error('Round not found or wrong game type');const checks:{label:string,value:string,ok?:boolean}[]=[{label:'Round account',value:key.toBase58(),ok:true},{label:'Request seed',value:Buffer.from(r.seed).toString('hex')},{label:'Entropy',value:Buffer.from(r.entropy).toString('hex')},{label:'ORAO randomness (stored)',value:Buffer.from(r.randomness).toString('hex')}];if(r.state!==2)return {ok:false,title:r.state===3?'Cancelled round':'Awaiting settlement',subtitle:'No settled outcome to replay.',checks};if(Buffer.from(r.randomness).every(x=>x===0))throw Error('No stored randomness');const add=(label:string,actual:any,expected:any)=>checks.push({label,value:`${actual} · expected ${expected}`,ok:String(actual)===String(expected)});let prize=0n;if(kind===0){const outcome=await draw(key,r,'flip',2n);add('Outcome',r.outcome,outcome);add('Winner',r.winner,r.entries[outcome===BigInt(r.side)?0:1].wallet);}else if(kind===1){const t=await draw(key,r,'jackpot',asBig(r.pot));add('Ticket',r.ticket,t);let acc=0n;const e=r.entries.find((e:any)=>{acc+=asBig(e.amount);return t<acc;});add('Winner',r.winner,e?.wallet??'none');for(let i=0;i<2;i++){const hit=await draw(key,r,`progressive-${i+1}`,asBig(r.progressiveOdds[i]))===0n;checks.push({label:`Progressive ${i+1} draw`,value:hit?'Hit':'Not hit',ok:hit||asBig(r[i===0?'progressive1':'progressive2'])===0n});}}else{const weights=r.baseWeights.map((b:any,i:number)=>{const v=asBig(b)+asBig(r.boostWeights[i])*BigInt(r.level);return v<asBig(r.maxWeights[i])?v:asBig(r.maxWeights[i]);});const t=await draw(key,r,'wheel',weights.reduce((a:bigint,b:bigint)=>a+b,0n));let a=0n;const tier=weights.findIndex((w:bigint)=>{a+=w;return t<a;});add('Ticket',r.ticket,t);add('Case tier',r.outcome,tier);add('Winner',r.winner,r.creator);prize=asBig(r.caseBalanceBefore)*BigInt(r.caseTiers[tier])/10000n;}if(kind!==2){prize=asBig(r.pot)-asBig(r.pot)*BigInt(r.feeRates.reduce((a:number,b:number)=>a+b,0)+r.feeRates[4])/10000n;if(kind===1)prize+=asBig(r.progressive1)+asBig(r.progressive2);}add('Prize (lamports)',r.prize,prize);const ok=checks.every(c=>c.ok!==false);return {ok,title:ok?'Stored outcome replay matches':'Outcome replay mismatch',subtitle:'Checks deterministic outcome against retained account data only. Independent ORAO fulfillment, entropy provenance, bank snapshots and actual payment transfers are not verified.',checks};}
