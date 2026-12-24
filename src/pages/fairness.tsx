"use client";

import SeasonalBackdrop from "@/components/seasons/SeasonalBackdrop";


import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { useSearchParams } from "react-router-dom";
import { PublicKey, type Connection } from "@solana/web3.js";
import { Buffer } from "buffer";
import { utils } from "@coral-xyz/anchor";
import { CORE, GAMES, asBig, decode, pda, le64 } from "@/solana/client";
import { checked, roundKey } from "@/solana/actions";
import { readArchivedJackpot, listArchivedJackpots } from "@/solana/archive";
import { b64, validateEntryEvents, stateDigest, recordDigest, tree, zero, summary } from "@/solana/archive-format.mjs";
import Bg from "@/assets/bg.png";
import Sol from "@/assets/solana.png";
import { parseResponseHints, retrieveResponseTransactions, auditOracleAcceptance, archivedResultScope } from "@/lib/oracleEvidence";
import RoundReplay from "@/components/RoundReplay";
import { buildRoundReplay, type ReplayKind, type ReplayProfiles, type RoundReplayData } from "@/lib/roundReplayModel";

// Read-only explanation and verification of the v9 integrated source.
// No wallet signature, wager, automatic polling, keeper call or contract write.
const U64 = 1n << 64n;
const UNIT = 1_000_000_000n;
const ORAO = new PublicKey("VRFzZoJdhFWL8rkvu87LpKM3RbcVezpMEc6X5GVDr7y");
const QUICKNET = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971";
const GENESIS = 1692803367n;
const names = ["Coinflip", "Jackpot", "Daily Case"] as const;
type Kind = 0 | 1 | 2;
type Tab = "overview" | "verify";
const tabs: { id: Tab; name: string; icon: string }[] = [
  { id: "verify", name: "Verify & replay", icon: "check" },
  { id: "overview", name: "How it works", icon: "shield" },
];
const feeTotal = (f: readonly number[]) => f.reduce((a,b)=>a+b,0)+f[4];
const feePct = (n: number) => `${(n/100).toFixed(2).replace(/\.?0+$/, "")}%`;
const fmt = (n: bigint) => n.toLocaleString("en-US");
const sol = (n: bigint) => { const a=n<0n?-n:n;const f=(a%UNIT).toString().padStart(9,"0").replace(/0+$/,"");return `${n<0n?"−":""}${fmt(a/UNIT)}${f?"."+f:""}`; };
const exp = (key: string) => `https://explorer.solana.com/address/${key}`;
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
function uint(v: unknown): bigint { const s=String(v);if(!/^\d+$/.test(s))throw Error("Invalid unsigned integer");const n=BigInt(s);if(n>=U64)throw Error("Integer exceeds u64");return n; }
function bytes(v: unknown, length: number): Buffer { if(!(Array.isArray(v)||v instanceof Uint8Array)||v.length!==length||Array.from(v).some(x=>!Number.isInteger(x)||x<0||x>255))throw Error("Invalid proof byte length or value");return Buffer.from(v); }
const hash = async (...p: (string|Uint8Array)[]) => Buffer.from(await crypto.subtle.digest("SHA-256",new Uint8Array(Buffer.concat(p.map(x=>typeof x==="string"?Buffer.from(x,"utf8"):Buffer.from(x))))));
const BPS = 10000n;
function weights(base: readonly number[],boost: readonly number[],max: readonly number[],level: number) {return base.map((b,i)=>Math.min(b+boost[i]*level,max[i]));}
function validArray(v: unknown,length: number,max: number): number[] {if(!Array.isArray(v)||v.length!==length)throw Error("Unexpected configuration layout");return v.map(x=>{const n=uint(x);if(n>BigInt(max))throw Error("Invalid configuration value");return Number(n);});}
// Exact draw used by the contract, including u64 rejection sampling and u32 LE counter.
export async function fairnessDraw(program: PublicKey,key: PublicKey,random: Uint8Array,entropy: Uint8Array,tag: string,bound: bigint) {
  if(bound<=0n||bound>=U64||random.length!==64||entropy.length!==32)throw Error("Invalid draw input");
  const threshold=U64%bound;
  for(let i=0;i<128;i++){const counter=Buffer.alloc(4);counter.writeUInt32LE(i);const h=await hash("DRIPZ_DRAW_V1",program.toBuffer(),key.toBuffer(),random,entropy,tag,counter);const x=h.readBigUInt64LE(0);if(x>=threshold)return {ticket:x%bound,hash:hex(h),counter:i,threshold};}
  throw Error("Draw rejected 128 times");
}
export function fairnessBeacon(version:number,deadline:bigint,requested:bigint,slot:bigint){
  if(![6,7,8].includes(version))throw Error("Unsupported hybrid version");
  if(version===8&&(slot===0n||requested<deadline||requested===0n))throw Error("Missing valid post-close commitment");
  const delta=(version===8?requested:deadline)+(version===6?30n:6n)-GENESIS;
  if(delta<0n||delta>((1n<<63n)-1n)-GENESIS||delta>((1n<<63n)-1n)-2n)throw Error("Invalid beacon schedule");const round=(delta+2n)/3n+1n;if(GENESIS+(round-1n)*3n>((1n<<63n)-1n))throw Error("Beacon timestamp overflow");return round;
}
async function combine(key:PublicKey,seed:Uint8Array,beacon:bigint,orao:Uint8Array,sig:Uint8Array,entropy:Uint8Array,pot:bigint){const be=Buffer.alloc(8);be.writeBigUInt64BE(beacon);const args=[GAMES.toBuffer(),key.toBuffer(),seed,be,orao,sig,entropy,le64(pot)];return Buffer.concat([await hash("DRIPZ_HYBRID_V1_A",...args),await hash("DRIPZ_HYBRID_V1_B",...args)]);}
type Check = { label:string; status:"match"|"mismatch"|"unavailable"|"not-applicable"; detail:string };
type Proof = { address:string; kind:Kind; source:string; state:"settled"|"cancelled"|"pending"; version:number; fields:{label:string;value:string}[]; checks:Check[]; evidence:Record<string,unknown> };
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
// Evidence audit: bounded finalized RPC history; no wallet, writes, or polling.
const QUICKNET_PK = "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a";
const QUICKNET_DST = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";
const COMPUTE = "ComputeBudget111111111111111111111111111111";
const HISTORY_LIMIT = 160; // explicit upper bound per address, not proof of complete history
const RPC_TIMEOUT = 15000;
function limited<T>(promise:Promise<T>):Promise<T>{return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("RPC evidence request timed out")),RPC_TIMEOUT);promise.then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});});}
async function verifyQuicknet(round:bigint,signature:Buffer){
  const {bls12_381:bls}=await import("@noble/curves/bls12-381");
  const msg=Buffer.alloc(8);msg.writeBigUInt64BE(round);const digest=await hash(msg);
  try{const s=bls.G1.ProjectivePoint.fromHex(signature);const pk=bls.G2.ProjectivePoint.fromHex(QUICKNET_PK);s.assertValidity();pk.assertValidity();if(s.equals(bls.G1.ProjectivePoint.ZERO)||pk.equals(bls.G2.ProjectivePoint.ZERO))return false;return bls.verifyShortSignature(signature,digest,QUICKNET_PK,{DST:QUICKNET_DST});}catch{return false;}
}
type TxEvidence={signature:string;tx:any};
type History={rows:TxEvidence[];complete:boolean;issues:string[]};
async function scanHistory(c:Connection,key:PublicKey,limit=HISTORY_LIMIT,minSlot?:number):Promise<History>{
  const rows:TxEvidence[]=[],issues:string[]=[];let before:string|undefined;let complete=false;let count=0;const started=Date.now();
  try{while(count<limit&&Date.now()-started<45000){const n=Math.min(50,limit-count);const batch=await limited(c.getSignaturesForAddress(key,{limit:n,...(before?{before}:{})},"finalized"));if(!batch.length){complete=true;break;}count+=batch.length;
    const relevant=batch.filter(x=>!x.err&&(minSlot===undefined||x.slot>=minSlot));
    for(let i=0;i<relevant.length;i+=4){if(Date.now()-started>45000){issues.push("History scan time budget exhausted");break;}const group=relevant.slice(i,i+4);const out=await Promise.allSettled(group.map(x=>limited(c.getParsedTransaction(x.signature,{commitment:"finalized",maxSupportedTransactionVersion:0}))));for(let j=0;j<out.length;j++){const q=out[j];if(q.status==="fulfilled"&&q.value?.meta&&!q.value.meta.err&&q.value.slot===group[j].slot)rows.push({signature:group[j].signature,tx:q.value});else issues.push(`Missing transaction ${group[j].signature}`);}if(issues.length>=8)break;}
    if(issues.length>=8||Date.now()-started>45000)break;if(minSlot!==undefined&&batch.some(x=>x.slot<minSlot)){complete=true;break;}if(batch.length<n){complete=true;break;}const next=batch[batch.length-1].signature;if(next===before)throw Error("Repeated RPC history cursor");before=next;
  }}catch(e){issues.push(errorText(e));}return {rows,complete:complete&&!issues.length,issues};
}
// Anchor events must originate from the active program, not another program's logs.
function eventsFor(tx:any,program:PublicKey,disc:Buffer):Buffer[]{
  const logs=tx.meta?.logMessages;if(!Array.isArray(logs)||logs.some((x:any)=>typeof x!=="string"||/log truncated/i.test(x)))return [];
  const stack:string[]=[],out:Buffer[]=[];for(const line of logs){const a=/^Program (\S+) invoke \[(\d+)\]$/.exec(line);if(a){if(Number(a[2])!==stack.length+1)return [];stack.push(a[1]);continue;}const b=/^Program (\S+) (?:success|failed:.*)$/.exec(line);if(b){if(stack.pop()!==b[1]||line.includes(" failed:"))return [];continue;}if(stack[stack.length-1]===program.toBase58()&&line.startsWith("Program data: ")){const value=line.slice(14);if(!/^[A-Za-z0-9+/]+={0,2}$/.test(value))continue;const raw=Buffer.from(value,"base64");if(raw.subarray(0,8).equals(disc))out.push(raw);}}
  return stack.length?[]:out;
}
const eventDisc=async(name:string)=>(await hash(`event:${name}`)).subarray(0,8);
const instructionDisc=async(name:string)=>(await hash(`global:${name}`)).subarray(0,8);
function addressOf(v:any):string{return String(v?.pubkey??v);}
function txKeys(tx:any):string[]{return (tx.transaction?.message?.accountKeys??[]).map(addressOf);}
function txInstructions(tx:any):any[]{return tx.transaction?.message?.instructions??[];}
function delta(tx:any,key:PublicKey):bigint|null{const index=txKeys(tx).indexOf(key.toBase58());const a=tx.meta?.preBalances?.[index],b=tx.meta?.postBalances?.[index];return index>=0&&Number.isSafeInteger(a)&&Number.isSafeInteger(b)?BigInt(b)-BigInt(a):null;}
function grossDelta(tx:any,key:PublicKey):bigint|null{const d=delta(tx,key);if(d===null)return null;if(txKeys(tx)[0]!==key.toBase58())return d;return Number.isSafeInteger(tx.meta?.fee)?d+BigInt(tx.meta.fee):null;}
async function ixBytes(ix:any):Promise<Buffer|null>{if(typeof ix.data!=="string")return null;const {utils}=await import("@coral-xyz/anchor");return Buffer.from(utils.bytes.bs58.decode(ix.data));}
function evidenceTx(row:TxEvidence){return {signature:row.signature,slot:row.tx.slot,blockTime:row.tx.blockTime,transaction:row.tx.transaction,meta:row.tx.meta};}
async function entryAudit(history:History,r:any,key:PublicKey){
  const disc=await eventDisc("Entered");const events:{number:number;wallet:PublicKey;amount:bigint;usd:bigint;seed:Buffer;entropy:Buffer;row:TxEvidence}[]=[];
  for(const row of history.rows){if(!txKeys(row.tx).includes(key.toBase58()))continue;for(const b of eventsFor(row.tx,GAMES,disc)){if(b.length!==182||!b.subarray(8,40).equals(r.creator.toBuffer())||b.readBigUInt64LE(40)!==uint(r.nonce))continue;events.push({number:b.readUInt16LE(180),wallet:new PublicKey(b.subarray(48,80)),amount:b.readBigUInt64LE(80),usd:b.readBigUInt64LE(88),seed:b.subarray(116,148),entropy:b.subarray(148,180),row});}}
  events.sort((a,b)=>a.number-b.number);if(events.length!==Number(r.betCount)||!events.length)return {status:"unavailable" as const,detail:`Recovered ${events.length}/${r.betCount} entry events from bounded finalized history.`,evidence:[]};
  let entropy=Buffer.alloc(32);const aggregates=new Map<string,bigint>();for(let i=0;i<events.length;i++){const e=events[i];if(e.number!==i+1)return {status:"mismatch" as const,detail:"Entry event numbering differs.",evidence:[]};const next=await hash("DRIPZ_ENTRY_V1",entropy,e.wallet.toBuffer(),le64(e.amount),le64(e.usd),e.seed);if(!next.equals(e.entropy))return {status:"mismatch" as const,detail:`Entropy mismatch at entry ${e.number}.`,evidence:[]};entropy=Buffer.from(next);const w=e.wallet.toBase58();aggregates.set(w,(aggregates.get(w)??0n)+e.amount);}
  const a=[...aggregates.entries()];const ok=entropy.equals(bytes(r.entropy,32))&&a.length===r.entries.length&&a.every(([wallet,amount],i)=>wallet===r.entries[i].wallet.toBase58()&&amount===uint(r.entries[i].amount));return {status:ok?"match" as const:"mismatch" as const,detail:`Replayed ${events.length} finalized entry events, ordered entropy and first-entry wallet aggregates.`,evidence:events.map(e=>({number:e.number,wallet:e.wallet.toBase58(),amount:String(e.amount),usdMicros:String(e.usd),clientSeed:hex(e.seed),entropy:hex(e.entropy),signature:e.row.signature,slot:e.row.tx.slot}))};
}
async function requestAudit(history:History,r:any,key:PublicKey,oraoKey:PublicKey,kind:Kind){
  const disc=await instructionDisc("request_randomness");for(const row of history.rows){for(const ix of txInstructions(row.tx)){if(addressOf(ix.programId)!==GAMES.toBase58())continue;const accounts=(ix.accounts??[]).map(addressOf);if(accounts[1]!==key.toBase58()||accounts[2]!==oraoKey.toBase58())continue;const data=await ixBytes(ix);if(!data||data.length!==40||!data.subarray(0,8).equals(disc))continue;
    const entropy=bytes(r.entropy,32),salt=data.subarray(8);const hybrid=kind===1&&r.version===8;const derived=hybrid?await hash("DRIPZ_HYBRID_CLOSE_V1",GAMES.toBuffer(),key.toBuffer(),entropy,le64(r.pot),salt):await hash("DRIPZ_REQUEST_V1",GAMES.toBuffer(),key.toBuffer(),entropy,salt);
    const slotOK=BigInt(row.tx.slot)===uint(r.requestSlot);const seedOK=derived.equals(bytes(r.seed,32));const timeOK=asBig(r.requestedAt)>=asBig(r.deadline)&&asBig(r.requestedAt)>0n;return {status:slotOK&&seedOK&&timeOK?"match" as const:"mismatch" as const,detail:`Finalized request instruction: slot ${row.tx.slot}; recorded slot ${r.requestSlot}; request seed ${seedOK?"matches":"differs"}; recorded request time ${timeOK?"at/after deadline":"before deadline or missing"}. RPC block time is informational, not Clock sysvar proof.`,evidence:{...evidenceTx(row),salt:hex(salt),derivedSeed:hex(derived)}};
  }}return {status:"unavailable" as const,detail:"Matching finalized request instruction not recovered (older hybrid layouts or bounded/pruned RPC history).",evidence:null};
}
async function paymentAudit(history:History,r:any,key:PublicKey,kind:Kind){
  const amount=uint(r.prize);if(amount===0n)return {status:"match" as const,detail:"Recorded and recomputed prize is zero; no winner transfer due.",evidence:null};
  const winner:PublicKey=r.winner;const claimDisc=await instructionDisc(kind===2?"claim_case":"claim"),settleDisc=await instructionDisc("settle_case"),claimedDisc=await eventDisc("Claimed"),settledDisc=await eventDisc("RoundSettled");
  const candidates:TxEvidence[]=[];for(const row of history.rows){const all=txInstructions(row.tx);const substantive=all.filter(ix=>addressOf(ix.programId)!==COMPUTE);if(substantive.length!==1)continue;const ix=substantive[0];if(addressOf(ix.programId)!==GAMES.toBase58())continue;const a=(ix.accounts??[]).map(addressOf);const data=await ixBytes(ix);if(!data)continue;
    const claim=data.length===8&&data.equals(claimDisc)&&a[0]===key.toBase58()&&a[1]===winner.toBase58();const direct=kind===2&&data.length===8&&data.equals(settleDisc)&&a[0]===key.toBase58()&&a[4]===winner.toBase58();if(!claim&&!direct)continue;
    const event=claim?eventsFor(row.tx,GAMES,claimedDisc).some(b=>b.length===81&&b.subarray(8,40).equals(key.toBuffer())&&b.subarray(40,72).equals(winner.toBuffer())&&b.readBigUInt64LE(72)===amount&&b[80]===0):eventsFor(row.tx,GAMES,settledDisc).some(b=>b.length===154&&b.subarray(8,40).equals(key.toBuffer())&&b[40]===kind&&b.subarray(41,73).equals(winner.toBuffer())&&b.readBigUInt64LE(73)===amount);
    if(!event)continue;const credit=grossDelta(row.tx,winner);const debit=delta(row.tx,claim?key:new PublicKey(a[2]));if(credit===amount&&debit===-amount)candidates.push(row);
  }
  if(candidates.length===1){const row=candidates[0];return {status:"match" as const,detail:`Finalized isolated DRIPZ payout instruction and event; recipient gained ${amount} lamports (fee adjusted), source lost the same amount. Transaction ${row.signature}.`,evidence:evidenceTx(row)};}
  if(candidates.length>1)return {status:"mismatch" as const,detail:"Multiple isolated transfers match the same recorded prize; review transactions.",evidence:candidates.map(evidenceTx)};
  return {status:"unavailable" as const,detail:"No isolated finalized payout with matching instruction, event and balance deltas recovered. May be unpaid, batched, or RPC history may be incomplete; claim flag is not a transfer proof.",evidence:null};
}
// Historical authority reconstruction is conditional on complete finalized RPC evidence.
// A current authority list alone is never used as proof of historical authorization.
async function historicalQuorum(c:Connection,responses:{authority:string;transaction:string;slot:number}[],xorOK:boolean){
  const unavailable=(detail:string)=>({quorumStatus:"unavailable" as const,quorum:detail,quorumEvidence:null});
  if(!xorOK||!responses.length)return unavailable("Recover and verify the complete signature set before checking historical quorum.");
  try{const config=pda(ORAO,"orao-vrf-network-configuration");const snap=await limited(c.getAccountInfoAndContext(config,"finalized"));const info=snap.value;if(!info||!info.owner.equals(ORAO))return unavailable("ORAO network configuration account unavailable.");const raw=Buffer.from(info.data);if(raw.length<84||!raw.subarray(0,8).equals((await hash("account:NetworkState")).subarray(0,8)))return unavailable("Unsupported ORAO network state layout.");const n=raw.readUInt32LE(80);if(n<1||n>10||raw.length<84+32*n)return unavailable("Invalid ORAO authority vector.");const authorities=Array.from({length:n},(_,i)=>new PublicKey(raw.subarray(84+32*i,116+32*i)).toBase58());if(new Set(authorities).size!==n)return unavailable("Duplicate configured ORAO authorities.");
    const earliest=Math.min(...responses.map(x=>x.slot));const latest=Math.max(...responses.map(x=>x.slot));if(snap.context.slot<latest)return unavailable("Configuration snapshot predates fulfillment.");
    const sigs=await limited(c.getSignaturesForAddress(config,{limit:81,minContextSlot:snap.context.slot},"finalized"));if(!sigs.some(x=>x.slot<earliest))return unavailable("Bounded network-configuration history does not reach before fulfillment. Historical authority snapshot or archival index required.");
    const relevant=sigs.filter(x=>!x.err&&x.slot>=earliest&&x.slot<=snap.context.slot);if(!responses.every(x=>relevant.some(y=>y.signature===x.transaction)))return unavailable("Network-state history does not include every recovered response transaction.");
    const safe=await Promise.all(["request","request_v2","fulfill","fulfill_v2"].map(instructionDisc));const inspected:unknown[]=[];const started=Date.now();
    for(let i=0;i<relevant.length;i+=4){if(Date.now()-started>30000)return unavailable("Historical configuration scan time budget exhausted.");const group=relevant.slice(i,i+4);const txs=await Promise.all(group.map(x=>limited(c.getParsedTransaction(x.signature,{commitment:"finalized",maxSupportedTransactionVersion:0}))));for(let j=0;j<txs.length;j++){const tx=txs[j];if(!tx?.meta||tx.meta.err||tx.slot!==group[j].slot||!tx.meta.logMessages||tx.meta.innerInstructions==null||tx.meta.logMessages.some(l=>/log truncated/i.test(l)))return unavailable("Incomplete historical configuration transaction metadata.");const all=[...txInstructions(tx),...tx.meta.innerInstructions.flatMap(x=>x.instructions)];let saw=false;for(const ix of all){if(addressOf(ix.programId)!==ORAO.toBase58()||!(('accounts' in ix)?(ix.accounts as any[]).map(addressOf):[]).includes(config.toBase58()))continue;saw=true;const data=await ixBytes(ix);if(!data||!safe.some(d=>data.subarray(0,8).equals(d)))return unavailable("An ORAO configuration-changing or unsupported instruction occurred after fulfillment began; historical configuration not reconstructed.");}if(!saw)return unavailable("Unable to classify a network configuration transaction.");inspected.push({signature:group[j].signature,slot:tx.slot,transaction:tx.transaction,meta:tx.meta});}}
    const required=Math.floor(2*n/3)+1,ok=responses.every(x=>authorities.includes(x.authority))&&responses.length>=required;return {quorumStatus:ok?"match" as const:"mismatch" as const,quorum:`${responses.length} verified distinct signatures; ${required} required of ${n} configured authorities. Finalized RPC history reaches before fulfillment and contains only recognized non-authority-changing instructions through the configuration snapshot. Conditional on RPC history completeness and the reviewed ORAO layout; historical program binary not audited.`,quorumEvidence:{config:config.toBase58(),snapshotSlot:snap.context.slot,configB64:raw.toString("base64"),authorities,required,history:sigs,inspected}};
  }catch(e){return unavailable(errorText(e));}
}
async function oraoAudit(c:Connection,oraoKey:PublicKey,seed:Buffer,random:Buffer,archivedHints?:unknown){
  const hints=parseResponseHints(archivedHints);
  const direct=hints?await retrieveResponseTransactions(hints,id=>limited(c.getParsedTransaction(id,{commitment:"finalized",maxSupportedTransactionVersion:0}))):null;
  // The authenticated archive is an immutable transaction-ID index, not a trusted RPC response.
  const history:History=direct?{rows:direct,complete:false,issues:[]}:await scanHistory(c,oraoKey,80);const disc=await eventDisc("Response");const responses=new Map<string,{sig:Buffer;row:TxEvidence}>();let conflict=false;
  for(const row of history.rows){if(!txKeys(row.tx).includes(oraoKey.toBase58()))continue;for(const b of eventsFor(row.tx,ORAO,disc)){if(b.length!==136||!b.subarray(8,40).equals(seed))continue;const authority=new PublicKey(b.subarray(40,72)).toBase58(),sig=b.subarray(72,136),old=responses.get(authority);if(old&&!old.sig.equals(sig))conflict=true;else responses.set(authority,{sig,row});}}
  const evidence=[...responses].map(([authority,v])=>({authority,signatureHex:hex(v.sig),transaction:v.row.signature,slot:v.row.tx.slot}));
  if(conflict)return {status:"mismatch" as const,detail:"Conflicting signatures for the same ORAO authority.",evidence,quorumStatus:"unavailable" as const,quorum:"Historical authority configuration not established.",quorumEvidence:null};
  if(!responses.size)return {status:"unavailable" as const,detail:"No finalized ORAO Response events available from bounded RPC history (up to 80 signatures).",evidence,quorumStatus:"unavailable" as const,quorum:"Historical authority configuration not established.",quorumEvidence:null};
  const {ed25519}=await import("@noble/curves/ed25519");const xor=Buffer.alloc(64);for(const [authority,v] of responses){if(!ed25519.verify(v.sig,seed,new PublicKey(authority).toBytes(),{zip215:false}))return {status:"mismatch" as const,detail:`Invalid Ed25519 response signature from ${authority}.`,evidence,quorumStatus:"unavailable" as const,quorum:"Historical authority configuration not established.",quorumEvidence:null};for(let i=0;i<64;i++)xor[i]^=v.sig[i];}
  const signaturesMatch=xor.equals(random);
  const config=pda(ORAO,"orao-vrf-network-configuration");
  const acceptance=await auditOracleAcceptance({rows:history.rows,responses:evidence,signaturesMatch,program:ORAO.toBase58(),configuration:config.toBase58(),request:oraoKey.toBase58(),seed,fulfillDiscriminator:await instructionDisc("fulfill_v2"),responseDiscriminator:disc,decodeInstruction:ixBytes,events:tx=>eventsFor(tx,ORAO,disc),authorityBytes:a=>new PublicKey(a).toBytes(),hexBytes:h=>Buffer.from(h,"hex")});
  const quorum=await historicalQuorum(c,evidence,signaturesMatch);
  return {status:signaturesMatch?"match" as const:"unavailable" as const,detail:signaturesMatch?`${responses.size} distinct Ed25519 signatures verified against the request seed; XOR exactly reproduces fulfillment.`:`${responses.size} recovered signatures are valid, but their XOR does not reproduce the fulfillment; response history may be incomplete.`,evidence,...quorum,acceptance};
}
function jsonEvidence(value:unknown){return JSON.stringify(value,(_k,v)=>typeof v==="bigint"?v.toString():v,2);}
async function exportArchiveEvidence(c:Connection,key:PublicKey,r:any,expectedSupplement:any){
  const nonce=uint(r.nonce),index=nonce/64n,slot=Number(nonce%64n),pageAddress=pda(GAMES,"jackpot-archive-page",le64(index));const info=await limited(c.getAccountInfo(pageAddress,"finalized"));if(!info||!info.owner.equals(GAMES))throw Error("Finalized archive page unavailable");const {games}=await checked(c);const page=decode(games,"jackpotArchivePage",info);const bitmap=uint(page.bitmap);if(page.version!==1||uint(page.pageIndex)!==index||!(bitmap&(1n<<BigInt(slot))))throw Error("Archive page identity or bitmap mismatch");
  const urls=String(import.meta.env.VITE_DRIPZ_ARCHIVE_URLS||"").split(",").map(x=>x.trim()).filter(Boolean);const errors:string[]=[];
  async function read(base:URL,path:string){const res=await fetch(new URL(path,base),{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000)});if(!res.ok)throw Error(`Archive HTTP ${res.status}`);const t=await res.text();if(t.length>600000)throw Error("Oversized archive evidence");return JSON.parse(t);}
  for(const u of urls){try{const base=new URL(u.endsWith("/")?u:u+"/");if(base.username||base.password||base.search||base.hash||base.protocol!=="https:")throw Error("Invalid archive origin");const records=await read(base,`page/${index}.json`);if(!Array.isArray(records)||records.length!==64)throw Error("Invalid archive page");const leaves=Array.from({length:64},zero);for(let i=0;i<64;i++)if(bitmap&(1n<<BigInt(i))){const s=records[i];if(!s||s.version!==2||String(s.nonce)!==String(index*64n+BigInt(i))||!/^[0-9a-fA-F]{64}$/.test(String(s.supplementHash)))throw Error("Invalid archive summary");leaves[i]=await recordDigest(await stateDigest(GAMES.toBuffer(),new PublicKey(s.key).toBuffer(),b64(s.stateB64,5612)),Buffer.from(s.supplementHash,"hex"));}if(!(await tree(leaves)).root.equals(Buffer.from(page.root)))throw Error("Archive root mismatch");const record=await read(base,`round/${key.toBase58()}.json`);const s=await summary(record);if(s.key!==key.toBase58()||s.key!==records[slot]?.key||String(s.nonce)!==String(nonce)||s.stateB64!==records[slot].stateB64||s.supplementHash!==records[slot].supplementHash)throw Error("Round record not authenticated by page");const supplement=JSON.parse(b64(record.supplementB64,400000).toString("utf8"));if(jsonEvidence(supplement)!==jsonEvidence(expectedSupplement))throw Error("Exported supplement differs from verified supplement");return {pageAddress:pageAddress.toBase58(),pageAccountDataB64:Buffer.from(info.data).toString("base64"),root:hex(Buffer.from(page.root)),bitmap:String(bitmap),nonce:String(nonce),slot,leaves:leaves.map(hex),record};}catch(e){errors.push(errorText(e));}}
  throw Error(errors.join("; ")||"No configured archive mirrors");
}

async function progressiveTransferAudit(history:History,r:any,key:PublicKey,i:number){
 const bank=pda(GAMES,"bank",Buffer.from([i+1]));const bonus=uint(i===0?r.progressive1:r.progressive2),contribution=uint(r.progressiveContribution),expected=contribution-bonus;const settleDisc=await instructionDisc("settle"),event=await eventDisc("RoundSettled");const candidates:TxEvidence[]=[];
 for(const row of history.rows){const ix=txInstructions(row.tx).filter(x=>addressOf(x.programId)!==COMPUTE);if(ix.length!==1||addressOf(ix[0].programId)!==GAMES.toBase58())continue;const a=(ix[0].accounts??[]).map(addressOf);if(a[2]!==key.toBase58()||a[6+i]!==bank.toBase58())continue;const data=await ixBytes(ix[0]);if(!data?.equals(settleDisc))continue;if(!eventsFor(row.tx,GAMES,event).some(b=>b.length===154&&b.subarray(8,40).equals(key.toBuffer())&&b[40]===1&&b.subarray(41,73).equals(r.winner.toBuffer())&&b.readBigUInt64LE(73)===uint(r.prize)))continue;candidates.push(row);}
 if(candidates.length!==1)return {status:"unavailable" as const,detail:"Exactly one isolated settlement transaction was not recovered.",evidence:null};const row=candidates[0],d=delta(row.tx,bank);if(d===null)return {status:"unavailable" as const,detail:"Vault balance metadata unavailable.",evidence:null};return {status:d===expected?"match" as const:"mismatch" as const,detail:`Vault net change ${d} lamports; recorded contribution minus bonus ${expected}. This does not prove the historical rent-exempt minimum.`,evidence:evidenceTx(row)};
}

// Supplement evidence is committed by the archive operator. Do not relabel stored
// transaction metadata as independently finalized RPC or as a historical state proof.
async function replayRetainedEvidence(p:Proof,r:any,key:PublicKey,oraoKey:PublicKey,seed:Buffer,random:Buffer|null|undefined,s:any){
  if(s?.version!==1||s.trust!=="operator-observed-finalized-rpc")return;
  const add=(label:string,status:Check["status"],detail:string)=>p.checks.push({label,status,detail});
  const rows=(v:any):History=>({rows:Array.isArray(v)?v.filter((t:any)=>t?.meta&&!t.meta.err&&typeof t.signature==="string"&&t.transaction?.signatures?.[0]===t.signature).map((t:any)=>({signature:t.signature,tx:t})):[],complete:false,issues:[]});
  let retainedSignaturesMatch=false;
  if(random){try{const {ed25519}=await import("@noble/curves/ed25519");const seen=new Set<string>(),xor=Buffer.alloc(64);const responses=s.responses;if(!Array.isArray(responses)||!responses.length||responses.length>10)throw Error("No complete retained response set");for(const v of responses){if(!/^[0-9a-f]{64}$/.test(v.publicKeyHex)||!/^[0-9a-f]{128}$/.test(v.signatureHex)||seen.has(v.publicKeyHex))throw Error("Malformed or duplicate retained response");seen.add(v.publicKeyHex);const sig=Buffer.from(v.signatureHex,"hex"),pk=Buffer.from(v.publicKeyHex,"hex");if(!ed25519.verify(sig,seed,pk,{zip215:false})){add("Retained ORAO signature replay","mismatch","An archived signature is invalid.");return;}for(let i=0;i<64;i++)xor[i]^=sig[i];}retainedSignaturesMatch=xor.equals(random);add("Retained ORAO signature replay",retainedSignaturesMatch?"match":"unavailable",xor.equals(random)?`${seen.size} distinct retained signatures verified; XOR reproduces fulfillment without transaction-history RPC. Authority membership remains a separate check.`:"Retained signatures do not reproduce fulfillment; set may be incomplete.");}catch(e){add("Retained ORAO signature replay","unavailable",errorText(e));}}
  try{const h=rows(s.roundTransactions);const req=await requestAudit(h,r,key,oraoKey,1);const pay=await paymentAudit(h,r,key,1);for(const [label,result] of [["Retained request record",req],["Retained payout record",pay]] as const){add(label,result.status==="match"?"match":result.status,result.status==="match"?`Operator-committed RPC record is internally consistent. Not an independent consensus proof. ${result.detail}`:result.detail);}}catch(e){add("Retained transaction replay","unavailable",errorText(e));}
  // Check whether the retained authority snapshot is internally consistent with
  // all retained response signers and its retained history, without upgrading
  // historical authority verification to a trustless pass.
  try{if(!retainedSignaturesMatch)throw Error("Complete retained oracle signatures were not verified");const cfg=s.configuration;if(!cfg?.reachesBefore||!Array.isArray(cfg.history)||!Array.isArray(cfg.inspected)||!Array.isArray(s.responses)||!s.responses.length)throw Error("Historical configuration interval was not retained completely");const raw=b64(cfg.dataB64,32768),config=pda(ORAO,"orao-vrf-network-configuration");if(cfg.address!==config.toBase58()||raw.length<84||!raw.subarray(0,8).equals((await hash("account:NetworkState")).subarray(0,8)))throw Error("Unexpected retained configuration layout");const n=raw.readUInt32LE(80);if(n<1||n>10||raw.length<84+n*32)throw Error("Invalid authority vector");const authorities=Array.from({length:n},(_,i)=>hex(raw.subarray(84+32*i,116+32*i)));if(new Set(authorities).size!==n)throw Error("Duplicate authorities");const earliest=Math.min(...s.responses.map((x:any)=>x.slot)),latest=Math.max(...s.responses.map((x:any)=>x.slot));if(!Number.isSafeInteger(cfg.slot)||cfg.slot<latest)throw Error("Snapshot predates responses");if(!Number.isSafeInteger(cfg.boundary?.slot)||cfg.boundary.slot>=earliest)throw Error("Retained history boundary missing or invalid");const safe=await Promise.all(["request","request_v2","fulfill","fulfill_v2"].map(instructionDisc));const history=cfg.history.filter((x:any)=>!x.err);if(!s.responses.every((x:any)=>history.some((y:any)=>y.signature===x.transaction&&y.slot===x.slot)))throw Error("Response history incomplete");for(const h of history){if(h.slot<earliest||h.slot>cfg.slot)throw Error("Invalid history interval");const t=cfg.inspected.find((t:any)=>t.signature===h.signature&&t.slot===h.slot&&t.transaction?.signatures?.[0]===h.signature);if(!t?.meta||t.meta.err||!Array.isArray(t.meta.innerInstructions)||!Array.isArray(t.meta.logMessages)||t.meta.logMessages.some((l:string)=>/log truncated/i.test(l)))throw Error("Missing inspected transaction");let saw=false;for(const ix of [...txInstructions(t),...t.meta.innerInstructions.flatMap((x:any)=>x.instructions)]){if(addressOf(ix.programId)!==ORAO.toBase58()||!(ix.accounts??[]).map(addressOf).includes(cfg.address))continue;saw=true;const data=await ixBytes(ix);if(!data||!safe.some(d=>data.subarray(0,8).equals(d)))throw Error("Configuration-changing or unrecognized instruction");}if(!saw)throw Error("Unclassified configuration transaction");}const responseDisc=await eventDisc("Response");for(const response of s.responses){const tx=cfg.inspected.find((t:any)=>t.signature===response.transaction&&t.slot===response.slot);if(!tx||!eventsFor(tx,ORAO,responseDisc).some(b=>b.length===136&&b.subarray(8,40).equals(seed)&&hex(b.subarray(40,72))===response.publicKeyHex&&hex(b.subarray(72))===response.signatureHex))throw Error("Retained response event missing or inconsistent");}const ok=new Set(s.responses.map((x:any)=>x.publicKeyHex)).size===s.responses.length&&s.responses.length>=Math.floor(2*n/3)+1&&s.responses.every((x:any)=>authorities.includes(x.publicKeyHex));add("Retained ORAO configuration consistency",ok?"match":"mismatch",`${s.responses.length} retained signers; ${Math.floor(2*n/3)+1} required of ${n}. Operator-committed snapshot and inspected records only; historical RPC completeness is not independently proven.`);}catch(e){add("Retained ORAO configuration consistency","unavailable",errorText(e));}
}

async function readFinalizedRound(c:Connection,key:PublicKey,kind:Kind){
  const {games}=await checked(c);
  const info=await c.getAccountInfo(key,"finalized");
  const archived=!info&&kind===1?await readArchivedJackpot(c,key,"finalized"):null;
  if(info&&!info.owner.equals(GAMES))throw Error("Round account owner mismatch");
  const r=info?decode(games,"round",info):archived?.account;
  if(!r)throw Error("No finalized round found. Check the address, network or archive availability.");
  if(r.kind!==kind||!roundKey(kind,r.creator,r.nonce).equals(key)||!(kind===1?[5,6,7,8]:[5]).includes(r.version))throw Error("Unexpected game type, version or round address");
  if(![0,1,2,3].includes(r.state))throw Error("Unsupported round state");
  return {r,info,archived};
}

type RecentJackpot = { address:string; nonce:string; pot:bigint; prize:bigint; players:number; source:string };
type RecentJackpotsResult = { rows:RecentJackpot[]; issue:string };
const RECENT_SCAN_LIMIT=12;
function validatedRecentRound(r:any,key:PublicKey,nonce:bigint){
  if(!r||r.kind!==1||![5,6,7,8].includes(r.version)||![0,1,2,3].includes(r.state)||
    uint(r.nonce)!==nonce||!roundKey(1,r.creator,r.nonce).equals(key))throw Error("Unexpected Jackpot round identity");
  return r;
}
// Exact nonce fallback covers keeper rotation and archived rounds without scanning every game.
async function findRecentJackpotByNonce(c:Connection,games:any,nonce:bigint){
  const filters=[
    {memcmp:{offset:0,bytes:utils.bytes.bs58.encode(Buffer.from([87,127,165,51,73,78,116,174]))}},
    {memcmp:{offset:9,bytes:utils.bytes.bs58.encode(Buffer.from([1]))}},
    {memcmp:{offset:43,bytes:utils.bytes.bs58.encode(le64(nonce))}}
  ];
  const live=await limited(c.getProgramAccounts(GAMES,{commitment:"finalized",filters}));
  const archived=await limited(listArchivedJackpots(c,nonce,"finalized"));
  const found=new Map<string,{key:PublicKey;r:any;source:string}>();
  for(const {pubkey,account} of live){
    if(!account.owner.equals(GAMES))throw Error("Unexpected Jackpot account owner");
    const r=validatedRecentRound(decode(games,"round",account),pubkey,nonce);
    found.set(pubkey.toBase58(),{key:pubkey,r,source:"Finalized on-chain state"});
  }
  for(const row of archived){
    const key=row.publicKey;
    if(found.has(key.toBase58()))continue;
    // Reuse the existing finalized Merkle-authenticated reader, not the index alone.
    const proof=await limited(readArchivedJackpot(c,key,"finalized"));
    if(!proof)throw Error("Indexed archive record could not be authenticated");
    const r=validatedRecentRound(proof.account,key,nonce);
    found.set(key.toBase58(),{key,r,source:"Authenticated archive"});
  }
  if(found.size>1)throw Error("Ambiguous Jackpot round nonce");
  return found.values().next().value as {key:PublicKey;r:any;source:string}|undefined;
}
async function loadRecentJackpots(c:Connection):Promise<RecentJackpotsResult>{
  const rows:RecentJackpot[]=[];
  try{
    const {games}=await checked(c);
    const info=await limited(c.getAccountInfo(pda(GAMES,"config"),"finalized"));
    if(!info||!info.owner.equals(GAMES))throw Error("Finalized Games config unavailable");
    const config=decode(games,"gamesConfig",info);
    if(config.version!==5)throw Error("Unsupported Games configuration");
    const active:PublicKey=config.activeJackpot;
    if(!active||active.toBase58()==="11111111111111111111111111111111")
      return {rows,issue:"No finalized active round during rollover. Refresh shortly."};
    const head=await limited(readFinalizedRound(c,active,1));
    const nonce=uint(head.r.nonce);
    const candidates=Array.from({length:RECENT_SCAN_LIMIT-1},(_,i)=>nonce-BigInt(i+1)).filter(n=>n>=0n)
      .map(n=>({nonce:n,key:roundKey(1,head.r.creator,n)}));
    const accounts=candidates.length?await limited(c.getMultipleAccountsInfo(candidates.map(x=>x.key),"finalized")):[];
    let fallbackCount=0;
    for(let i=-1;i<candidates.length&&rows.length<2;i++){
      let key:PublicKey,r:any,source:string;
      if(i===-1){key=active;r=validatedRecentRound(head.r,key,nonce);source=head.archived?"Authenticated archive":"Finalized on-chain state";}
      else{
        const item=candidates[i],account=accounts[i];key=item.key;
        if(account){
          if(!account.owner.equals(GAMES))throw Error("Unexpected Jackpot account owner");
          r=validatedRecentRound(decode(games,"round",account),key,item.nonce);
          source="Finalized on-chain state";
        }else{
          // Try the likely archived PDA first. Bound costly fallback lookups.
          const archive=await limited(readArchivedJackpot(c,key,"finalized"));
          if(archive){r=validatedRecentRound(archive.account,key,item.nonce);source="Authenticated archive";}
          else{
            if(++fallbackCount>2)throw Error("Earlier round lookup limit reached");
            const found=await findRecentJackpotByNonce(c,games,item.nonce);
            if(!found){
              // Don't present older results as latest if an intervening record is missing.
              if(item.nonce===0n&&rows.length>0)break;
              throw Error("Round #"+item.nonce+" could not be located");
            }
            ({r,key,source}=found);
          }
        }
      }
      if(r.state!==2)continue;
      const pot=uint(r.pot),prize=uint(r.prize);
      if(pot<=0n||!prize||!Array.isArray(r.entries)||r.entries.length<2||r.entries.length>100)
        throw Error("Incomplete settled round record");
      rows.push({address:key.toBase58(),nonce:String(r.nonce),pot,prize,players:r.entries.length,source});
    }
    return {rows,issue:rows.length<2?"Fewer than two settled rounds were found in the recent window.":""};
  }catch(e){return {rows,issue:errorText(e)};}
}

// Fast, read-only replay loading. The full verifier below remains unchanged:
// this confirms recorded draw arithmetic, not independent oracle/transaction evidence.
async function loadRoundReplay(c:Connection,key:PublicKey,kind:ReplayKind):Promise<RoundReplayData>{
  const {r,archived}=await readFinalizedRound(c,key,kind);
  if(r.state!==2)throw Error(r.state===3?"Cancelled rounds do not have a settled draw.":"Round has not settled yet.");
  const seed=bytes(r.randomness,64),entropy=bytes(r.entropy,32),pot=uint(r.pot);
  if(seed.every(v=>v===0))throw Error("Missing stored randomness");
  const draw=await fairnessDraw(GAMES,key,seed,entropy,kind===1?"jackpot":"flip",kind===1?pot:2n);
  const fees=validArray(r.feeRates,5,500);
  if(kind===0&&fees[4]!==0)throw Error("Invalid Coinflip fee rates");
  let bonus=0n;
  if(kind===1){
    for(let i=0;i<2;i++){
      const reward=uint(i===0?r.progressive1:r.progressive2);
      const pd=await fairnessDraw(GAMES,key,seed,entropy,`progressive-${i+1}`,uint(r.progressiveOdds[i]));
      if(reward>0n&&pd.ticket!==0n)throw Error("Recorded progressive bonus does not match the draw");
      bonus+=reward;
    }
  }
  if(!Array.isArray(r.entries))throw Error("Missing round entries");
  return buildRoundReplay({
    address:key.toBase58(),kind,source:archived?"Authenticated archive":"Finalized on-chain state",
    nonce:r.nonce,version:r.version,state:r.state,creator:r.creator.toBase58(),creatorSide:r.side,wager:r.wager,
    entries:r.entries.map((e:any)=>({wallet:e.wallet.toBase58(),amount:String(e.amount),claimed:!!e.claimed})),
    pot:r.pot,prize:r.prize,bonus,feeBps:feeTotal(fees),winner:r.winner.toBase58(),
    recordedDraw:kind===1?r.ticket:r.outcome,recomputedDraw:draw.ticket
  });
}

// At most one batched account request (100 players); current display data only.
async function loadReplayProfiles(c:Connection,data:RoundReplayData):Promise<ReplayProfiles>{
  const {core}=await checked(c);
  const wallets=data.players.map(p=>new PublicKey(p.wallet));
  const accounts=await limited(c.getMultipleAccountsInfo(wallets.map(w=>pda(CORE,"player",w.toBuffer())),"finalized"));
  const profiles:ReplayProfiles={};
  for(let i=0;i<wallets.length;i++){
    const info=accounts[i],wallet=wallets[i];if(!info||!info.owner.equals(CORE))continue;
    try{
      const r=decode(core,"player",info,true);
      if(!r||!r.wallet.equals(wallet))continue;
      let avatar="";
      try{const u=new URL(String(r.url||""));if(u.protocol==="https:"&&!u.username&&!u.password)avatar=u.href;}catch{}
      let level=1;const xp=asBig(r.lifetimeUsdMicros??0);
      while(level<100&&100000000n*BigInt(level)**2n<=xp)level++;
      profiles[wallet.toBase58()]={name:String(r.username||"").trim().slice(0,48),avatar,level};
    }catch{/* profile unavailable: use the recorded wallet label and default logo */}
  }
  return profiles;
}
async function verifyRound(c:Connection,key:PublicKey,kind:Kind):Promise<Proof>{
  const {r,archived}=await readFinalizedRound(c,key,kind);
  const p:Proof={address:key.toBase58(),kind,source:archived?"Merkle-authenticated archive (finalized root)":"Finalized program-owned account",state:r.state===2?"settled":r.state===3?"cancelled":"pending",version:r.version,fields:[],checks:[],evidence:{}};
  // The account read establishes identity/state only. Never assemble proof data for a live or cancelled game.
  if(p.state!=="settled")return p;
  const field=(label:string,value:unknown)=>p.fields.push({label,value:String(value)});
  const check=(label:string,ok:boolean,detail:string)=>p.checks.push({label,status:ok?"match":"mismatch",detail});
  const missing=(label:string,detail:string)=>p.checks.push({label,status:"unavailable",detail});
  field("Total pot",`${sol(uint(r.pot))} SOL`);field("Bet count",r.betCount);
  const seed=bytes(r.seed,32),entropy=bytes(r.entropy,32),stored=bytes(r.randomness,64),pot=uint(r.pot);
  if(stored.every(x=>x===0))throw Error("Missing stored randomness");
  const entries:{wallet:PublicKey;amount:bigint;claimed:boolean}[]=r.entries.map((e:any)=>({wallet:e.wallet,amount:uint(e.amount),claimed:!!e.claimed}));
  if(!entries.length||entries.length>100||new Set(entries.map(e=>e.wallet.toBase58())).size!==entries.length)throw Error("Invalid round entries");
  const total=entries.reduce((s,e)=>s+e.amount,0n);
  check("Wager totals",total===pot,`Sum of retained wallet aggregates: ${fmt(total)} lamports; stored pot: ${fmt(pot)}.`);
  field("Stored winner",r.winner.toBase58());field("Recorded prize",`${sol(uint(r.prize))} SOL`);
  let expectedWinner:PublicKey,prize=0n;let draw:Awaited<ReturnType<typeof fairnessDraw>>;
  if(kind===0){
    if(entries.length!==2||!entries[0].wallet.equals(r.creator)||![0,1].includes(r.side)||entries.some(e=>e.amount===0n||e.amount!==uint(r.wager)))throw Error("Invalid Coinflip entries");
    draw=await fairnessDraw(GAMES,key,stored,entropy,"flip",2n);expectedWinner=entries[Number(draw.ticket)===r.side?0:1].wallet;
    check("Coin side",Number(draw.ticket)===r.outcome,`Recomputed ${draw.ticket===0n?"Heads":"Tails"}; recorded ${r.outcome===0?"Heads":r.outcome===1?"Tails":"invalid"}.`);
  }else if(kind===1){
    if(entries.length<2||entries.some(e=>e.amount===0n)||total!==pot)throw Error("Invalid Jackpot aggregates");
    draw=await fairnessDraw(GAMES,key,stored,entropy,"jackpot",pot);let acc=0n;const win=entries.find(e=>{acc+=e.amount;return draw.ticket<acc;});if(!win)throw Error("Ticket is outside the pot");expectedWinner=win.wallet;
    check("Winning ticket",draw.ticket===uint(r.ticket),`Recomputed ${fmt(draw.ticket)}; recorded ${fmt(uint(r.ticket))}.`);
    for(let i=0;i<2;i++){const pd=await fairnessDraw(GAMES,key,stored,entropy,`progressive-${i+1}`,uint(r.progressiveOdds[i]));const reward=uint(i===0?r.progressive1:r.progressive2);check(`Progressive ${i+1}`,pd.ticket===0n||reward===0n,`${pd.ticket===0n?"Hit":"Not hit"}; recorded bonus ${sol(reward)} SOL. Historical vault balance not verified.`);}
  }else{
    if(entries.length!==1||!entries[0].wallet.equals(r.creator)||pot!==0n||!Number.isInteger(r.level)||r.level<1||r.level>100)throw Error("Invalid Daily Case entries");
    const w=weights(validArray(r.baseWeights,5,1e6),validArray(r.boostWeights,5,10000),validArray(r.maxWeights,5,1e6),r.level).map(BigInt);
    draw=await fairnessDraw(GAMES,key,stored,entropy,"wheel",w.reduce((a,b)=>a+b,0n));let acc=0n;const tier=w.findIndex(v=>{acc+=v;return draw.ticket<acc;});if(tier<0)throw Error("Invalid tier");
    check("Weighted ticket",draw.ticket===uint(r.ticket),`Recomputed ${draw.ticket}; recorded ${r.ticket}.`);check("Reward tier",tier===r.outcome,`Recomputed tier ${tier}; recorded tier ${r.outcome}.`);expectedWinner=r.creator;
    prize=uint(r.caseBalanceBefore)*BigInt(validArray(r.caseTiers,5,5000)[tier])/BPS;
  }
  if(kind!==2){const fees=validArray(r.feeRates,5,500);const fee=feeTotal(fees);if(fee>500||(kind===0&&fees[4]!==0))throw Error("Invalid round fee rates");prize=pot-pot*BigInt(fee)/BPS+(kind===1?uint(r.progressive1)+uint(r.progressive2):0n);field("Recorded fee rate",feePct(fee));}
  check("Winner",expectedWinner.equals(r.winner),`Recomputed ${expectedWinner.toBase58()}.`);
  check("Prize arithmetic",prize===uint(r.prize),`Calculated ${sol(prize)} SOL using recorded fee and pool inputs.`);
  field("Recomputed draw",fmt(draw.ticket));
  const winnerEntry=entries.find(e=>e.wallet.equals(r.winner));field("Claim status",winnerEntry?.claimed?(uint(r.prize)===0n?"No payout due":"Marked claimed in round state"):"Not marked claimed / payout pending");
  // Separate arithmetic from independent cryptographic and transaction evidence.
  const oraoKey=pda(ORAO,"orao-vrf-randomness-request",seed);
  let oracleRandom:Buffer|null=null;
  try{
    const raw=archived?b64(archived.supplement.oraoData,32768):await (async()=>{const a=await c.getAccountInfo(oraoKey,"finalized");if(!a)throw Error("Finalized ORAO account unavailable");if(!a.owner.equals(ORAO))throw Error("ORAO account owner mismatch");return Buffer.from(a.data);})();
    const disc=(await hash("account:RandomnessV2")).subarray(0,8);
    if(raw.length<137||raw[8]!==1||!raw.subarray(0,8).equals(disc)||!raw.subarray(41,73).equals(seed))throw Error("Unsupported or mismatched fulfilled ORAO layout");
    const orao=raw.subarray(73,137);oracleRandom=orao;
    if(kind===1&&r.version>=6){
      const beacon=fairnessBeacon(r.version,asBig(r.deadline),asBig(r.requestedAt),uint(r.requestSlot));
      if(r.version===8)check("Stored post-close beacon schedule",asBig(r.requestedAt)>=asBig(r.deadline)&&GENESIS+(beacon-1n)*3n>=asBig(r.requestedAt)+6n&&GENESIS+(beacon-1n)*3n<asBig(r.requestedAt)+9n,"The recorded request time selects the first scheduled Quicknet beacon at or after +6 seconds.");
      const body=archived?archived.supplement.quicknet:await (async()=>{const response=await fetch(`https://api.drand.sh/${QUICKNET}/public/${beacon}`,{signal:AbortSignal.timeout(10000),redirect:"error"});if(!response.ok)throw Error(`drand HTTP ${response.status}`);return response.json();})();
      if(!body||String(body.round)!==String(beacon)||typeof body.signature!=="string"||!/^[a-fA-F0-9]{96}$/.test(body.signature))throw Error("Invalid committed beacon response");
      const signature=Buffer.from(body.signature,"hex");const combined=await combine(key,seed,beacon,orao,signature,entropy,pot);check("Hybrid randomness",combined.equals(stored),"Recombined ORAO and committed drand signature with the round inputs.");
      try{check("Independent drand BLS signature",await verifyQuicknet(beacon,signature),"BLS12-381 G1 signature, pinned Quicknet G2 public key, SHA-256 of u64 big-endian beacon, RFC 9380 G1 domain. No on-chain witness is trusted for this check.");}catch(e){missing("Independent drand BLS signature",errorText(e));}
      if(typeof body.randomness==="string")check("Published drand randomness",body.randomness.toLowerCase()===hex(await hash(signature)),"SHA-256 of the signature compared with the published randomness.");
    }else check("ORAO randomness",Buffer.from(orao).equals(stored),"Fulfilled request bytes match stored randomness. See the separate ORAO signature and historical quorum checks below.");
  }catch(e){missing("Oracle source check",errorText(e));}
  if(kind===1&&r.version>=6&&!p.checks.some(x=>x.label==="Independent drand BLS signature"))missing("Independent drand BLS signature","Required beacon or oracle evidence could not be obtained.");
  const add=(label:string,v:{status:Check["status"];detail:string;evidence:unknown})=>{p.checks.push({label,status:v.status,detail:v.detail});if(label==="Payment transfer audit"&&v.status==="match"){const signature=(v.evidence as {signature?:unknown}|null)?.signature;if(typeof signature==="string")p.evidence[label]={signature};}};
  
  if(archived){try{const events=await validateEntryEvents(archived.supplement.entries,r);check("Archived ordered entry entropy",true,`${events.length} archived entry events recomputed into the committed entropy and wallet totals.`);}catch(e){check("Archived ordered entry entropy",false,errorText(e));}
    try{await exportArchiveEvidence(c,key,r,archived.supplement);check("Exportable archive commitment",true,"The selected raw archive record matches the finalized page account commitment.");}catch(e){missing("Exportable archive commitment",errorText(e));}
  }
  const history=await scanHistory(c,key);
  try{if(kind===2&&Number(r.betCount)===0)missing("Finalized entry provenance","Daily Case opening uses a separate zero-wager path; entry event evidence is not retained in this layout.");else add("Finalized entry provenance",await entryAudit(history,r,key));}catch(e){missing("Finalized entry provenance",errorText(e));}
  try{if(kind===1&&r.version>=6&&r.version<8)missing("Request transaction and commitment timing","Legacy hybrid request timing differs; the v8 post-close request audit is not applied to older layouts.");else add("Request transaction and commitment timing",await requestAudit(history,r,key,oraoKey,kind));}catch(e){missing("Request transaction and commitment timing",errorText(e));}
  try{add("Payment transfer audit",await paymentAudit(history,r,key,kind));}catch(e){missing("Payment transfer audit",errorText(e));}
  if(archived?.supplement?.evidence){try{await replayRetainedEvidence(p,r,key,oraoKey,seed,oracleRandom,archived.supplement.evidence);}catch(e){missing("Retained evidence replay",errorText(e));}}
  if(oracleRandom){try{const committed=p.checks.some(c=>c.label==="Exportable archive commitment"&&c.status==="match")&&p.checks.some(c=>c.label==="Retained ORAO signature replay"&&c.status==="match");const result=await oraoAudit(c,oraoKey,seed,oracleRandom,committed?archived?.supplement?.evidence?.responses:undefined);add("Independent ORAO Ed25519 and XOR",result);p.checks.push({label:"Historical ORAO authority quorum",status:result.quorumStatus,detail:result.quorum});if("acceptance" in result&&result.acceptance)add("Finalized oracle program acceptance",result.acceptance);else missing("Finalized oracle program acceptance","Complete finalized oracle signature evidence unavailable.");}catch(e){missing("Independent ORAO Ed25519 and XOR",errorText(e));missing("Historical ORAO authority quorum","Required signatures or historical configuration unavailable.");missing("Finalized oracle program acceptance","Finalized oracle acceptance evidence unavailable.");}}else{missing("Independent ORAO Ed25519 and XOR","No authenticated fulfillment bytes available.");missing("Historical ORAO authority quorum","No fulfillment evidence available.");missing("Finalized oracle program acceptance","No fulfillment evidence available.");}
  if(kind===1){for(let i=0;i<2;i++){const bonus=uint(i===0?r.progressive1:r.progressive2);const pd=await fairnessDraw(GAMES,key,stored,entropy,`progressive-${i+1}`,uint(r.progressiveOdds[i]));if(pd.ticket!==0n&&bonus===0n)p.checks.push({label:`Progressive ${i+1} vault amount`,status:"not-applicable",detail:"No progressive hit; no vault payout due."});else {try{add(`Progressive ${i+1} vault transfer`,await progressiveTransferAudit(history,r,key,i));if(archived?.supplement?.evidence?.roundTransactions){const h:History={rows:archived.supplement.evidence.roundTransactions.filter((t:any)=>t?.meta&&!t.meta.err&&t.transaction?.signatures?.[0]===t.signature).map((t:any)=>({signature:t.signature,tx:t})),complete:false,issues:[]};const v=await progressiveTransferAudit(h,r,key,i);add(`Retained progressive ${i+1} transfer`,{...v,detail:`Operator-committed record only. ${v.detail}`});}}catch(e){missing(`Progressive ${i+1} vault transfer`,errorText(e));}missing(`Progressive ${i+1} vault amount`,"Historical rent-exempt minimum is not independently authenticated; transfer consistency does not prove the entire available vault was paid.");}}}
  if(kind===2)missing("Historical spendable Case pool","Prize arithmetic uses the snapshotted balance; historical rent-exempt balance has not been independently reconstructed.");
  return p;
}

function Icon({name,size=20}:{name:string;size?:number}){const paths:Record<string,ReactNode>={shield:<><path d="M12 22s8-3 8-10V5l-8-3-8 3v7c0 7 8 10 8 10Z"/><path d="m8 12 3 3 5-6"/></>,ticket:<><path d="M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4Z"/><path d="M14 6v2m0 3v2m0 3v2"/></>,coin:<><circle cx="12" cy="12" r="9"/><path d="M9 8v8m6-8v8m-6-4h6"/></>,gift:<><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v9h14v-9M12 8v13M12 8H8a3 3 0 1 1 3-3l1 3Zm0 0h4a3 3 0 1 0-3-3l-1 3Z"/></>,math:<><rect x="5" y="3" width="14" height="18" rx="3"/><path d="M8 7h8M8 11h2m4 0h2m-8 4h2m4 0h2m-8 3h2m4 0h2"/></>,check:<><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></>,hash:<><path d="m5 9 14 0M4 15h14M10 3 7 21M17 3l-3 18"/></>,lock:<><rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"/></>,network:<><circle cx="12" cy="5" r="3"/><circle cx="5" cy="18" r="3"/><circle cx="19" cy="18" r="3"/><path d="m10 8-4 7m8-7 4 7M8 18h8"/></>,arrow:<path d="M4 12h16m-6-6 6 6-6 6"/>,external:<><path d="M14 3h7v7m0-7L10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/></>};return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]||paths.shield}</svg>;}
function Panel({title,children,eyebrow}:{title?:string;children:ReactNode;eyebrow?:string}){return <section data-dripz-weather-surface="fairness-card" className="dfairCard">{eyebrow&&<div className="dfairEyebrow">{eyebrow}</div>}{title&&<h2>{title}</h2>}{children}</section>;}
function Stat({label,value,detail}:{label:string;value:ReactNode;detail?:string}){return <div data-dripz-weather-surface="fairness-metric" className="dfairStat"><span>{label}</span><strong>{value}</strong>{detail&&<small>{detail}</small>}</div>;}
function Coin({value}:{value:string}){return <span className="dfairSol"><img src={Sol} alt="SOL"/>{value}</span>;}
// Only these labels/values are permitted to leave the internal verifier.
// A completed game can still be checked independently through its public chain record.
type PublicProof = {
  address:string; kind:Kind; state:Proof["state"]; source:string; version:number;
  fields:Proof["fields"]; checks:Check[]; payoutSignature?:string;
};
const PUBLIC_RESULT_FIELDS: Readonly<Record<string,string>> = {
  "Total pot":"Total pot",
  "Bet count":"Recorded bets",
  "Stored winner":"Recorded winner",
  "Recorded prize":"Recorded prize",
  "Recorded fee rate":"Recorded game fee",
  "Recomputed draw":"Recomputed draw",
  "Claim status":"Claim status",
};
const PUBLIC_CHECKS: Readonly<Record<string,string>> = {
  "Wager totals":"Wager totals",
  "Winning ticket":"Winning ticket",
  "Coin side":"Coin side",
  "Weighted ticket":"Reward draw",
  "Reward tier":"Reward tier",
  "Progressive 1":"First progressive draw",
  "Progressive 2":"Second progressive draw",
  "Winner":"Winner",
  "Prize arithmetic":"Prize calculation",
  "Stored post-close beacon schedule":"Post-close randomness commitment",
  "Hybrid randomness":"Combined randomness",
  "ORAO randomness":"Oracle randomness",
  "Independent drand BLS signature":"Independent beacon signature",
  "Published drand randomness":"Published beacon randomness",
  "Oracle source check":"Oracle evidence",
  "Archived ordered entry entropy":"Archived entry commitment",
  "Exportable archive commitment":"Authenticated archive commitment",
  "Finalized entry provenance":"Finalized game entries",
  "Request transaction and commitment timing":"Randomness request commitment",
  "Payment transfer audit":"Payout transfer",
  "Independent ORAO Ed25519 and XOR":"Independent oracle signatures",
  "Historical ORAO authority quorum":"Historical oracle authorization",
  "Finalized oracle program acceptance":"Finalized oracle program acceptance",
  "Retained ORAO signature replay":"Retained oracle signatures",
  "Retained request record":"Retained request record",
  "Retained payout record":"Retained payout record",
  "Retained ORAO configuration consistency":"Retained oracle authorization",
  "Retained transaction replay":"Retained transaction evidence",
  "Retained evidence replay":"Retained evidence",
  "Progressive 1 vault amount":"First progressive pool amount",
  "Progressive 2 vault amount":"Second progressive pool amount",
  "Progressive 1 vault transfer":"First progressive transfer",
  "Progressive 2 vault transfer":"Second progressive transfer",
  "Retained progressive 1 transfer":"Retained first progressive transfer",
  "Retained progressive 2 transfer":"Retained second progressive transfer",
  "Historical spendable Case pool":"Historical Case pool",
};
function publicCheck(c:Check):Check {
  const label=Object.prototype.hasOwnProperty.call(PUBLIC_CHECKS,c.label)?PUBLIC_CHECKS[c.label]:"Additional verification check";
  let detail:string;
  if(c.status==="mismatch")detail="The recovered evidence does not match the recorded result. Review the underlying chain records.";
  else if(c.status==="unavailable"){
    if(c.label==="Historical ORAO authority quorum")detail="The historical oracle authorization could not be independently established from the available records.";
    else if(c.label==="Payment transfer audit")detail="The payout transfer could not be independently confirmed. A claim status alone is not transfer proof.";
    else if(c.label==="Historical spendable Case pool"||c.label.endsWith("vault amount"))detail="The historical available pool balance could not be independently established.";
    else detail="The evidence needed for this check is unavailable or incomplete.";
  }else if(c.status==="not-applicable")detail="Not required for this recorded outcome.";
  else if(c.label.startsWith("Retained ")&&(c.label!=="Retained ORAO signature replay"))detail="Retained evidence is internally consistent; it is not an independent consensus proof.";
  else if(c.label==="Historical ORAO authority quorum")detail="The recovered authorization agrees with the checked history, subject to its completeness.";
  else if(c.label==="Finalized oracle program acceptance")detail="Finalized transactions show the oracle program accepted the independently verified responses. This does not independently reconstruct the historical authority list.";
  else if(c.label==="Payment transfer audit")detail=c.detail.startsWith("Recorded and recomputed prize is zero")?"No payout was due.":"The recovered finalized payout matches the recorded prize.";
  else if(c.label==="Exportable archive commitment")detail="The selected archive record matches the finalized on-chain commitment.";
  else if(/^Progressive [12]$/.test(c.label))detail="The recorded draw is consistent with the result. The historical pool balance is a separate check.";
  else detail="The recovered evidence matches this check.";
  return {label,status:c.status,detail};
}
function toPublicProof(proof:Proof):PublicProof {
  if(proof.state!=="settled")return {address:proof.address,kind:proof.kind,state:proof.state,source:"",version:0,fields:[],checks:[]};
  const fields=proof.fields.filter(f=>Object.prototype.hasOwnProperty.call(PUBLIC_RESULT_FIELDS,f.label)).map(f=>({label:PUBLIC_RESULT_FIELDS[f.label],value:f.label==="Recomputed draw"&&proof.kind===0?(f.value==="0"?"Heads":f.value==="1"?"Tails":"Unknown"):f.value}));
  const retainedAuthorization=proof.checks.some(c=>c.label==="Exportable archive commitment"&&c.status==="match")&&proof.checks.some(c=>c.label==="Retained ORAO signature replay"&&c.status==="match")&&proof.checks.some(c=>c.label==="Retained ORAO configuration consistency"&&c.status==="match");
  const checks=proof.checks.map(c=>c.label==="Historical ORAO authority quorum"&&c.status==="unavailable"&&retainedAuthorization
    ? {...publicCheck(c),detail:"The committed archive contains matching retained oracle signatures and authorization records. Independent historical RPC evidence is unavailable."}
    : publicCheck(c));
  // Only a successfully matched payment for this round may produce an explorer link.
  const signature=(proof.evidence["Payment transfer audit"] as {signature?:unknown}|null)?.signature;
  const payoutSignature=proof.checks.some(c=>c.label==="Payment transfer audit"&&c.status==="match")&&typeof signature==="string"&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)?signature:undefined;
  return {address:proof.address,kind:proof.kind,state:"settled",source:proof.source,version:proof.version,fields,checks,...(payoutSignature?{payoutSignature}:{})};
}
function publicReport(proof:PublicProof){
  if(proof.state!=="settled")return null;
  // The public report is intentionally not a raw or independently replayable proof file.
  return {format:"dripz-verification-report-v1",network:"mainnet-beta",address:proof.address,game:names[proof.kind],source:proof.source,exportedAt:new Date().toISOString(),fields:proof.fields.map(({label,value})=>({label,value})),checks:proof.checks.map(({label,status,detail})=>({label,status,detail})),...(proof.payoutSignature?{payoutSignature:proof.payoutSignature}:{}),note:"A summary of completed browser checks. Consult the original finalized chain and archive records to reproduce the checks. Missing evidence is not a pass."};
}
function downloadPublicReport(proof:PublicProof){
  const report=publicReport(proof);if(!report)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download=`dripz-verification-${proof.address}.json`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function publicLoadError(e:unknown,mode:"verify"|"replay"){
  const message=e instanceof Error?e.message:"";
  if(message==="Round has not settled yet.")return "This game is not settled yet. Try again after the result is finalized.";
  if(message==="Cancelled rounds do not have a settled draw.")return "This game was cancelled and has no result to replay.";
  if(message==="No finalized round found. Check the address, network or archive availability.")return "No finalized game was found. Check the round address and try again.";
  if(message==="Unexpected game type, version or round address")return "This address does not match a supported game of the selected type.";
  if(message==="Invalid round address")return "Enter a valid Solana round address.";
  return mode==="replay"?"The completed game could not be replayed. Check the address or try again later.":"The result could not be checked. Check the round address or try again later.";
}
function ProofResult({proof,busy,onReplay}:{proof:PublicProof;busy:boolean;onReplay:()=>void}){
  if(proof.state!=="settled")return <Panel title={proof.state==="cancelled"?"Game cancelled":"Game not settled"}><p role="status">{proof.state==="cancelled"?"There is no completed draw to verify for this game.":"Verification becomes available when the game is finalized."}</p></Panel>;
  const matched=proof.checks.filter(c=>c.status==="match").length;
  const mismatches=proof.checks.filter(c=>c.status==="mismatch").length;
  const unavailable=proof.checks.filter(c=>c.status==="unavailable").length;
  const scoped=archivedResultScope(proof.checks);
  const status=mismatches?"Verification mismatch":scoped?"Archived result checks matched · independent roster unavailable":unavailable?"Verification · incomplete evidence":matched?"All implemented checks matched":"No checks available";
  const priority=proof.checks.map((c,i)=>({c,i})).filter(({c})=>c.status==="mismatch"||c.status==="unavailable");
  const others=proof.checks.map((c,i)=>({c,i})).filter(({c})=>c.status!=="mismatch"&&c.status!=="unavailable");
  const renderCheck=({c,i}:{c:Check;i:number})=><div key={i} className="dfairCheck"><span className={`dfairCheckMark ${c.status}`}>{c.status==="match"?"✓":c.status==="mismatch"?"!":"—"}</span><div><b>{c.label}</b><small>{c.status==="match"?"Matched":c.status==="mismatch"?"Mismatch":c.status==="unavailable"?"Evidence unavailable":"Not applicable"}</small><p>{c.detail}</p></div></div>;
  return <Panel title={status}>
    <div className="dfairProofStatus" role="status">{names[proof.kind]} · {proof.source}</div>
    <div className="dfairStats"><Stat label="Matched checks" value={String(matched)}/><Stat label="Mismatches" value={String(mismatches)}/><Stat label="Unavailable evidence" value={String(unavailable)}/></div>
    {priority.length>0&&<div className="dfairChecks">{priority.map(renderCheck)}</div>}
    {others.length>0&&<details className="dfairDetails"><summary>View other checks ({others.length})</summary><div className="dfairChecks">{others.map(renderCheck)}</div></details>}
    {proof.fields.length>0&&<details className="dfairDetails"><summary>Completed game details</summary><dl>{proof.fields.map(f=><div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl></details>}
    <p className="dfairFine">A match applies only to the named check. Missing evidence is not a pass. Results depend on available finalized records and do not constitute an independent security audit.</p>
    <div className="dfairPills">{proof.kind!==2&&<button type="button" disabled={busy} onClick={onReplay}>Round replay</button>}<button type="button" onClick={()=>downloadPublicReport(proof)}>Download report</button></div>
    {proof.payoutSignature&&<a className="dfairLink" target="_blank" rel="noreferrer" href={`https://explorer.solana.com/tx/${proof.payoutSignature}`}>View payout transaction <Icon name="external" size={14}/></a>}
    <a className="dfairLink" href={exp(proof.address)} target="_blank" rel="noreferrer">View round on Solana Explorer <Icon name="external" size={14}/></a>
  </Panel>;
}

function RecentJackpots({connection,busy,onSelect}:{connection:Connection;busy:boolean;onSelect:(row:RecentJackpot,mode:"replay"|"verify")=>void}){
  const [result,setResult]=useState<RecentJackpotsResult|null>(null);
  const [loading,setLoading]=useState(true);
  const request=useRef(0);
  // Mount fetch plus explicit refresh. Do not poll game history.
  async function refresh(){
    const token=++request.current;setLoading(true);
    const value=await loadRecentJackpots(connection);
    if(request.current===token){setResult({rows:value.rows,issue:value.issue?"unavailable":""});setLoading(false);}
  }
  useEffect(()=>{setResult(null);void refresh();return()=>{request.current++;};},[connection]);
  return <div className="dfairRecentJackpots">
    <div className="dfairRecentHead"><h3>Recent settled Jackpots</h3><button type="button" disabled={loading||busy} onClick={()=>void refresh()}>{loading?"Loading…":"Refresh"}</button></div>
    {result?.rows.length?<div className="dfairRecentGrid">{result.rows.map(row=><article key={row.address} className="dfairRecentCard">
      <div className="dfairRecentMeta"><b>Jackpot #{row.nonce}</b><span>{row.players} players</span></div>
      <div className="dfairRecentPrize"><small>Recorded prize</small><strong><Coin value={sol(row.prize)}/></strong></div>
      <div className="dfairRecentPot"><span>Pot <Coin value={sol(row.pot)}/></span><small>{row.source}</small></div>
      <div className="dfairRecentActions"><button type="button" disabled={busy||loading} onClick={()=>onSelect(row,"replay")}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4Z" strokeLinejoin="round"/></svg>Replay</button><button type="button" disabled={busy||loading} onClick={()=>onSelect(row,"verify")}>Verify</button></div>
    </article>)}</div>:!loading&&<p className="dfairFine">No recent settled rounds available.</p>}
    {result?.issue&&<p className="dfairFine" role="status">{result.rows.length>0?"Some recent records may be unavailable. Showing only the completed games located.":"Recent results are temporarily unavailable. Try refreshing."}</p>}
  </div>;
}

function Verifier({connection,initialKind,initialAddress}:{connection:Connection;initialKind:Kind;initialAddress:string}){
  const [kind,setKind]=useState<Kind>(initialKind);
  const [address,setAddress]=useState(initialAddress);
  const [busy,setBusy]=useState<""|"verify"|"replay">("");
  const [replay,setReplay]=useState<RoundReplayData|null>(null);
  const [err,setErr]=useState("");
  const [proof,setProof]=useState<PublicProof|null>(null);
  const lock=useRef(false),alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  async function run(mode:"verify"|"replay"="verify",target?:{address:string;kind:Kind}){
    const selectedKind=target?.kind??kind,selectedAddress=target?.address??address;
    if(lock.current||mode==="replay"&&selectedKind===2)return;
    lock.current=true;setBusy(mode);setErr("");setReplay(null);
    if(target){setKind(selectedKind);setAddress(selectedAddress);}
    if(mode==="verify"||target)setProof(null);
    try{
      let key:PublicKey;try{key=new PublicKey(selectedAddress.trim());}catch{throw Error("Invalid round address");}
      if(mode==="replay"){
        const result=await loadRoundReplay(connection,key,selectedKind as ReplayKind);
        if(alive.current)setReplay(result);
      }else{
        const result=toPublicProof(await verifyRound(connection,key,selectedKind));
        if(alive.current)setProof(result);
      }
    }catch(e){if(alive.current)setErr(publicLoadError(e,mode));}
    finally{lock.current=false;if(alive.current)setBusy("");}
  }
  return <>
    <Panel title="Verify a completed game">
      <p>Replay a recent Jackpot or enter the round account address from your game history. Verification checks finalized game records. No wallet connection is required.</p>
      <RecentJackpots connection={connection} busy={Boolean(busy)} onSelect={(row,mode)=>void run(mode,{address:row.address,kind:1})}/>
      <div className="dfairPills" aria-label="Game type">{([1,0,2] as Kind[]).map(k=><button type="button" key={k} disabled={Boolean(busy)} aria-pressed={kind===k} onClick={()=>{setKind(k);setReplay(null);setProof(null);setErr("");}}>{names[k]}</button>)}</div>
      <form className="dfairVerifyForm" onSubmit={e=>{e.preventDefault();void run();}}>
        <label className="dfairField"><span>Round account address</span><input autoComplete="off" spellCheck={false} maxLength={64} value={address} disabled={Boolean(busy)} onChange={e=>{setAddress(e.target.value);setReplay(null);setProof(null);setErr("");}} placeholder="Solana round address (PDA)" required/></label>
        <div className="dfairReplayActions">{kind!==2&&<button type="button" disabled={Boolean(busy)||!address.trim()} onClick={()=>void run("replay")}>{busy==="replay"?"Loading replay…":<> <Icon name="coin" size={17}/>Round replay</>}</button>}<button type="submit" className="dfairPrimary" disabled={Boolean(busy)||!address.trim()}>{busy==="verify"?"Checking result…":"Verify result"}<Icon name="arrow" size={17}/></button></div>
      </form>
      {err&&<div role="alert" className="dfairNote dfairBad">{err}</div>}
    </Panel>
    {replay&&<RoundReplay key={replay.address} data={replay} connection={connection} loadProfiles={loadReplayProfiles} onClose={()=>setReplay(null)} onVerify={()=>{setReplay(null);void run("verify");}}/>}
    {proof&&<ProofResult proof={proof} busy={Boolean(busy)} onReplay={()=>void run("replay")}/>}
  </>;
}

export default function FairnessPage(){const {connection}=useConnection();const session=useRef({connection,generation:0});if(session.current.connection!==connection)session.current={connection,generation:session.current.generation+1};return <FairnessSession key={session.current.generation} connection={connection}/>;}
function FairnessSession({connection}:{connection:Connection}){
  const [params,setParams]=useSearchParams();
  const requestedTab=params.get("tab");
  // Legacy game/mathematics links lead to the simplified overview; round links always work.
  const tab:Tab=requestedTab==="overview"||["jackpot","coinflip","case","math"].includes(requestedTab??"")?"overview":"verify";
  const requestedGame=params.get("game");
  const initialKind:Kind=requestedGame==="coinflip"?0:requestedGame==="case"||requestedGame==="spin"?2:1;
  const initialAddress=(params.get("round")??"").trim().slice(0,64);
  function setTab(next:Tab){
    if(next===tab)return;
    setParams(previous=>{const updated=new URLSearchParams(previous);updated.set("tab",next);return updated;});
  }
  return <div className="dfairOuter" data-dripz-weather-region="page" style={{"--dfair-bg":`url(${Bg})`} as CSSProperties}>
    <style>{CSS}</style><SeasonalBackdrop/>
    <main className="dfairMain" data-dripz-weather-content>
      <header data-dripz-weather-surface="fairness-heading" className="dfairHero">
        <div className="dfairHeroIcon"><Icon name="shield" size={35}/></div>
        <div><h1>Fairness & verification</h1><p>Check completed game results against the recorded blockchain evidence.</p></div>
      </header>
      <nav className="dfairNav" aria-label="Fairness sections">{tabs.map(t=><button type="button" key={t.id} aria-pressed={tab===t.id} onClick={()=>setTab(t.id)}><Icon name={t.icon} size={17}/>{t.name}</button>)}</nav>
      <div className="dfairContent" key={tab}>
        {tab==="verify"&&<Verifier key={`${initialKind}:${initialAddress}`} connection={connection} initialKind={initialKind} initialAddress={initialAddress}/>}
        {tab==="overview"&&<>
          <Panel title="How DRIPZ determines results">
            <div className="dfairThree">{[
              {icon:"lock",title:"Committed entries",text:"Accepted game entries are recorded before the draw."},
              {icon:"network",title:"Verifiable randomness",text:"Game outcomes use external oracle randomness according to the applicable game rules."},
              {icon:"check",title:"Recorded results",text:"After settlement, results can be checked against the available finalized game records."},
            ].map(c=><div key={c.title} className="dfairPrinciple"><span className="dfairStep"><Icon name={c.icon}/></span><h3>{c.title}</h3><p>{c.text}</p></div>)}</div>
          </Panel>
          <Panel title="Our games">
            {[{icon:"ticket",title:"Jackpot",text:"Each player's chance is proportional to their share of eligible wagers. The recorded draw determines the winner."},{icon:"coin",title:"Coinflip",text:"Two matching wagers, opposite sides and a 50/50 draw."},{icon:"gift",title:"Daily Case",text:"Eligible players receive a recorded outcome based on the applicable case reward rules."}].map(g=><div className="dfairGameInfo" key={g.title}><span className="dfairStep"><Icon name={g.icon}/></span><div><h3>{g.title}</h3><p>{g.text}</p></div></div>)}
            <p className="dfairFine">Check the applicable fees and game rules before participating. Prior results do not predict future outcomes.</p>
          </Panel>
          <Panel title="What verification means">
            <p>Verification compares the recorded outcome with the available game, randomness and payout evidence. Replays illustrate the recorded result; they do not choose a new one.</p>
            <p>Missing evidence is reported separately from mismatches. Verification is not an independent smart contract audit or a guarantee against loss.</p>
            <button className="dfairOutline" onClick={()=>setTab("verify")}>Verify a completed game <Icon name="arrow" size={16}/></button>
          </Panel>
        </>}
      </div>
      <footer className="dfairFooter">Solana Mainnet · Read-only verification</footer>
    </main>
  </div>;
}

const CSS=`
.dfairPrinciple{display:grid;gap:8px;padding:13px;border:1px solid rgba(185,198,225,.12);border-radius:14px;background:rgba(7,12,23,.28)}
.dfairPrinciple p{font-size:12px}
.dfairGameInfo{display:flex;align-items:center;gap:13px;padding:13px;border:1px solid rgba(185,198,225,.12);border-radius:14px;background:rgba(7,12,23,.28)}
.dfairGameInfo>div{display:grid;gap:4px}
.dfairCheckMark.unavailable{color:#f5cf89;background:#e3b34e20}
.dfairNav button{flex:1}
@media(max-width:700px){.dfairNav button{flex:1}}

.dfairRecentJackpots{display:grid;gap:10px;margin:4px 0 16px;padding:12px;border:1px solid #b29de72c;background:linear-gradient(145deg,#181626,#0d0d17);border-radius:15px}
.dfairRecentHead{display:flex;align-items:center;justify-content:space-between;gap:10px}.dfairRecentHead h3{font-size:14px;font-weight:800;margin:0}.dfairRecentHead button,.dfairRecentActions button{font:inherit;font-size:12px;font-weight:750;color:#f5edff;border:1px solid #957aff40;background:#957aff16;border-radius:9px;padding:8px 12px;cursor:pointer}.dfairRecentHead button:disabled,.dfairRecentActions button:disabled{opacity:.5;cursor:default}.dfairRecentHead button:hover:not(:disabled),.dfairRecentActions button:hover:not(:disabled){background:#957aff30;border-color:#957aff85}
.dfairRecentGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
.dfairRecentCard{min-width:0;display:grid;gap:9px;padding:12px;border:1px solid #9683b847;border-radius:12px;background:radial-gradient(ellipse at 90% 10%,#795ab92a,transparent 65%),linear-gradient(145deg,#252133,#10111b);box-shadow:inset 0 1px 0 #ffffff15}
.dfairRecentMeta,.dfairRecentPot{display:flex;align-items:center;justify-content:space-between;gap:7px;flex-wrap:wrap}.dfairRecentMeta b{font-size:13px;color:#f1e8ff}.dfairRecentMeta span,.dfairRecentPot small,.dfairRecentPrize small{font-size:10px;color:#b8aecb}.dfairRecentPrize{display:grid;gap:3px}.dfairRecentPrize strong{font-size:21px;color:#f5e6c5;font-weight:850}.dfairRecentPot{font-size:11px;color:#c9c1db}
.dfairRecentActions{display:flex;gap:7px}.dfairRecentActions button{flex:1;display:flex;align-items:center;justify-content:center;gap:5px}.dfairRecentActions button:first-child{background:linear-gradient(145deg,#8970d8,#513b99);border-color:#ba9fff70;box-shadow:inset 0 1px 0 #fff3}
@media(max-width:530px){.dfairRecentGrid{grid-template-columns:1fr}}
.dfairReplayActions{display:flex;gap:7px;flex-wrap:wrap;align-items:center;justify-content:flex-end}.dfairReplayActions button{white-space:nowrap}@media(max-width:700px){.dfairReplayActions{width:100%}.dfairReplayActions button{flex:1}}

.dfairOuter{position:relative;isolation:isolate;min-height:100%;width:100%;padding:clamp(12px,3vw,32px);box-sizing:border-box;color:#edf0fa;background:#090d17;font:inherit;font-variant-numeric:tabular-nums}.dfairOuter:before{content:"";position:fixed;inset:0;background:linear-gradient(155deg,rgba(8,12,23,.75),rgba(8,12,23,.93)),var(--dfair-bg) center/cover no-repeat;z-index:-1;pointer-events:none}.dfairOuter *{box-sizing:border-box;min-width:0}.dfairMain{max-width:1040px;margin:auto;display:flex;flex-direction:column;gap:14px}.dfairHero,.dfairCard,.dfairConfig{border:1px solid rgba(186,201,235,.17);background:linear-gradient(140deg,rgba(34,40,61,.68),rgba(14,19,32,.79));backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border-radius:22px;box-shadow:0 15px 40px rgba(0,0,0,.19),inset 0 1px 0 rgba(255,255,255,.045)}.dfairHero{display:flex;align-items:center;gap:18px;padding:clamp(18px,4vw,35px);background:radial-gradient(ellipse at top left,rgba(122,92,200,.19),transparent 68%),linear-gradient(145deg,rgba(29,34,53,.86),rgba(11,16,28,.91))}.dfairHero>div:nth-child(2){flex:1}.dfairHeroIcon,.dfairStep{display:grid;place-items:center;flex:none;background:rgba(161,137,221,.11);border:1px solid rgba(185,167,237,.19);color:#c9b6fc;border-radius:16px;width:44px;height:44px}.dfairHeroIcon{width:65px;height:65px;border-radius:21px}.dfairOuter h1,.dfairOuter h2,.dfairOuter h3,.dfairOuter p{margin:0}.dfairHero h1{font-size:clamp(27px,5vw,44px);font-weight:850;line-height:1.16;letter-spacing:-.045em;margin:6px 0 8px}.dfairOuter h2{font-size:19px;font-weight:800;letter-spacing:-.025em;line-height:1.35}.dfairOuter h3{font-size:14px;font-weight:750;line-height:1.3}.dfairOuter p{font-size:13px;line-height:1.65;color:#b8c3d8;overflow-wrap:anywhere}.dfairEyebrow{font-size:10px;font-weight:800;letter-spacing:.13em;color:#bcade9;text-transform:uppercase}.dfairOuter button{appearance:none;font:inherit;font-size:12px;font-weight:750;line-height:1.3;cursor:pointer;min-height:38px;border-radius:999px;padding:10px 17px;border:1px solid rgba(189,200,229,.18);background:rgba(165,180,220,.08);color:#eef1fa;display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:background .18s,border-color .18s,transform .18s}.dfairOuter button:hover:not(:disabled){background:rgba(161,180,224,.16);border-color:rgba(190,205,238,.4)}.dfairOuter button:active:not(:disabled){transform:translateY(1px)}.dfairOuter button:disabled{opacity:.5;cursor:not-allowed}.dfairOuter button:focus-visible,.dfairOuter a:focus-visible,.dfairOuter summary:focus-visible,.dfairOuter input:focus-visible{outline:2px solid #c9c5ef;outline-offset:3px}.dfairOuter .dfairPrimary,.dfairNav button[aria-pressed=true],.dfairPills button[aria-pressed=true]{background:linear-gradient(135deg,rgba(112,79,183,.66),rgba(68,52,119,.8));border-color:rgba(194,167,251,.38);color:white}.dfairPrimary svg{flex:none}.dfairNav{display:flex;flex-wrap:wrap;gap:7px;align-items:center;padding:3px}.dfairNav button{flex:1 0 auto;white-space:nowrap}.dfairConfig{border-radius:16px;padding:11px 14px;display:flex;align-items:center;justify-content:space-between;gap:12px}.dfairConfig>div{display:flex;flex-direction:column;gap:4px}.dfairConfig b{font-size:12px}.dfairConfig small,.dfairFine{font-size:11px!important;line-height:1.5;color:#a3b0c7!important}.dfairConfig button{flex:none}.dfairContent{display:flex;flex-direction:column;gap:14px;animation:dfairAppear .24s ease-out both}.dfairCard{padding:clamp(15px,2.7vw,23px);display:flex;flex-direction:column;gap:14px}.dfairThree,.dfairStats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.dfairTile h2{font-size:15px}.dfairTile p{font-size:12px}.dfairOuter .dfairGame{display:flex;width:100%;text-align:left;justify-content:flex-start;border-radius:16px;background:rgba(9,14,25,.39);padding:11px;gap:12px}.dfairGame>span:nth-child(2){flex:1;display:flex;flex-direction:column;gap:5px}.dfairGame b{font-size:14px}.dfairGame small{font-size:11px;color:#acb8cf;font-weight:500}.dfairOutline{align-self:flex-start}.dfairFlow{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:0}.dfairFlow li{display:flex;gap:15px;position:relative;padding:10px 0 17px}.dfairFlow li:not(:last-child):before{content:"";position:absolute;left:21px;top:53px;bottom:0;border-left:1px solid rgba(183,169,224,.24)}.dfairFlow small{font-size:10px;color:#b6a5ed;font-weight:800}.dfairFlow h3{margin:3px 0 5px}.dfairFormula{border:1px solid rgba(178,191,224,.14);background:rgba(7,11,21,.53);border-radius:12px;padding:13px;color:#d6cdf6;font:12px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}.dfairFields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.dfairField{display:flex;flex-direction:column;gap:7px;font-size:12px;color:#b7c3d8;font-weight:650}.dfairField>span:first-child{display:flex;justify-content:space-between}.dfairField small{font-size:10px}.dfairInput{display:flex;align-items:center;gap:8px;padding:10px 13px;border-radius:999px;background:rgba(6,10,21,.45);border:1px solid rgba(185,198,225,.2)}.dfairInput:focus-within{border-color:#aab7d2}.dfairInput img,.dfairSol img{width:17px;height:17px;object-fit:contain;flex:none}.dfairOuter .dfairField input:not([type=range]){background:rgba(6,10,21,.45);border:1px solid rgba(185,198,225,.2);border-radius:999px;color:#f3f5fb;font:inherit;font-size:13px;padding:11px 14px;width:100%;box-shadow:none!important;outline:none}.dfairOuter .dfairInput input:not([type=range]){background:transparent!important;border:0!important;padding:0;outline:none!important;box-shadow:none!important;font-size:17px}.dfairOuter .dfairField>input:focus{border-color:#aab7d2}.dfairOuter input[type=range]{width:100%;accent-color:#a78bfa;min-height:35px}.dfairStrip{height:13px;border-radius:999px;overflow:hidden;display:flex;gap:1px;background:rgba(255,255,255,.07)}.dfairStrip span{flex-basis:0}.dfairTableWrap{overflow-x:auto;max-width:100%;border-radius:12px;border:1px solid rgba(174,191,225,.1)}.dfairOuter table{border-collapse:collapse;width:100%;text-align:left;font-size:12px;line-height:1.4;color:#e1e7f2;background:rgba(7,12,23,.3)}.dfairOuter th,.dfairOuter td{padding:11px 12px;border-bottom:1px solid rgba(174,191,225,.1);white-space:nowrap}.dfairOuter tr:last-child td{border-bottom:0}.dfairOuter th{font-size:10px;letter-spacing:.035em;color:#acb8cf;text-transform:uppercase;background:rgba(158,174,216,.065);font-weight:750}.dfairDot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:8px}.dfairStat{border:1px solid rgba(182,198,230,.12);background:rgba(7,12,23,.32);padding:13px;border-radius:15px;display:flex;flex-direction:column;gap:6px}.dfairStat>span{font-size:11px;color:#b2bed5;font-weight:650}.dfairStat>strong{font-size:clamp(15px,2vw,21px);line-height:1.25;overflow-wrap:anywhere;letter-spacing:-.025em}.dfairStat>small{font-size:10px;line-height:1.4;color:#a5b1c7}.dfairSol{display:inline-flex;align-items:center;gap:6px;vertical-align:middle;max-width:100%;overflow-wrap:anywhere}.dfairDetails{background:rgba(7,12,23,.28);border:1px solid rgba(185,198,225,.12);border-radius:13px;padding:12px}.dfairDetails summary{cursor:pointer;font-size:13px;font-weight:750;color:#dfe5f3;line-height:1.5}.dfairDetails[open]>:not(summary){margin-top:11px}.dfairDetails dl{margin:0}.dfairDetails dl>div{padding:9px 0;border-bottom:1px solid rgba(174,191,225,.1)}.dfairDetails dt{font-size:11px;color:#aab7ce}.dfairDetails dd{margin:5px 0 0;font-size:12px;font-family:ui-monospace,monospace;overflow-wrap:anywhere}.dfairPills{display:flex;flex-wrap:wrap;gap:8px}.dfairVerifyForm{display:flex;align-items:flex-end;gap:10px}.dfairVerifyForm>label{flex:1}.dfairVerifyForm button{flex:none}.dfairNote{border:1px solid rgba(185,198,225,.16);background:rgba(9,14,25,.45);padding:12px;border-radius:12px;overflow-wrap:anywhere;font-size:12px}.dfairBad{color:#f4a9b7!important}.dfairProofStatus{font-size:12px;color:#bdc9df}.dfairChecks{display:flex;flex-direction:column;gap:8px}.dfairCheck{display:flex;gap:12px;border:1px solid rgba(185,198,225,.11);background:rgba(8,12,23,.25);padding:11px;border-radius:12px}.dfairCheckMark{display:grid;place-items:center;width:29px;height:29px;border-radius:50%;background:rgba(174,191,225,.1);color:#c7cfdd;flex:none;font-weight:800}.dfairCheckMark.match{color:#a3e5c7;background:rgba(68,153,110,.14)}.dfairCheckMark.mismatch{color:#f1a3b4;background:rgba(173,77,97,.16)}.dfairCheck b,.dfairCheck small{display:block;font-size:12px}.dfairCheck small{font-size:10px;color:#b2bfd4;margin:3px 0}.dfairCheck p{font-size:11px}.dfairOuter a{color:#cbbcf8;text-decoration:none}.dfairOuter a:hover{text-decoration:underline}.dfairLink{display:inline-flex;align-items:center;gap:6px;align-self:flex-start;font-size:12px}.dfairContracts{display:flex;flex-direction:column;gap:8px}.dfairContracts a{display:flex;align-items:center;justify-content:space-between;gap:10px;background:rgba(7,12,23,.32);border:1px solid rgba(185,198,225,.12);padding:12px;border-radius:12px}.dfairContracts b{font-size:12px;display:block}.dfairContracts code{font-size:11px;color:#aab7ce;overflow-wrap:anywhere;display:block;margin-top:4px}.dfairContracts svg{flex:none}.dfairFooter{text-align:center;font-size:11px;color:#92a0b8;padding:8px}.dfairOuter svg{flex-shrink:0}@keyframes dfairAppear{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}@media(max-width:700px){.dfairHero{flex-wrap:wrap;gap:12px}.dfairHero>div:nth-child(2){flex:1 1 180px}.dfairHero>.dfairPrimary{width:100%}.dfairThree{grid-template-columns:1fr}.dfairStats{grid-template-columns:repeat(2,minmax(0,1fr))}.dfairNav button{flex:1 0 28%;padding:8px 10px}.dfairVerifyForm{flex-direction:column;align-items:stretch}.dfairConfig{flex-wrap:wrap}.dfairConfig button{align-self:flex-start}.dfairHeroIcon{width:49px;height:49px}.dfairOuter th,.dfairOuter td{padding:9px 8px}}@media(max-width:360px){.dfairFields,.dfairStats{grid-template-columns:1fr}.dfairNav button{flex:1 0 45%}.dfairHero h1{font-size:26px}}@media(prefers-reduced-motion:reduce){.dfairOuter *{animation:none!important;transition:none!important}}
`;
