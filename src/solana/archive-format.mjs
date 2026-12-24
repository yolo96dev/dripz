// Shared wire format, deterministic Merkle leaves and ordered entropy validation.
// No secrets; use only the exact canonical account bytes and finalized evidence.
import { Buffer } from 'buffer';
export const PAGE_SIZE=64, PAGE_BYTES=57;
export const zero=()=>Buffer.alloc(32);
export const digest=async(...parts)=>Buffer.from(await globalThis.crypto.subtle.digest('SHA-256',new Uint8Array(Buffer.concat(parts.map(x=>Buffer.from(x))))));
export const stateDigest=(program,key,data)=>digest('DRIPZ_ARCHIVE_STATE_V2',program,key,data);
export const recordDigest=(state,supplement)=>digest('DRIPZ_ARCHIVE_RECORD_V2',state,supplement);
export const nodeDigest=(left,right)=>digest('DRIPZ_ARCHIVE_NODE_V2',left,right);
export const validHex=(s,n)=>typeof s==='string'&&s.length===n*2&&/^[0-9a-f]+$/.test(s);
export const b64=(s,max)=>{if(typeof s!=='string'||s.length>Math.ceil(max/3)*4||!(/^[A-Za-z0-9+/]*={0,2}$/).test(s))throw Error('Invalid base64');const b=Buffer.from(s,'base64');if(b.length>max||b.toString('base64')!==s)throw Error('Noncanonical base64');return b;};
export function u64(n){const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;}
export async function tree(leaves,slot=0){
 if(leaves.length!==64||!Number.isInteger(slot)||slot<0||slot>=64||leaves.some(x=>x.length!==32))throw Error('Invalid Merkle page');
 let layer=leaves.map(x=>Buffer.from(x)),i=slot;const siblings=[];
 while(layer.length>1){siblings.push(layer[i^1]);const pairs=[];for(let j=0;j<layer.length;j+=2)pairs.push(nodeDigest(layer[j],layer[j+1]));layer=await Promise.all(pairs);i>>=1;}
 return {root:layer[0],siblings};
}
export async function pathRoot(leaf,slot,siblings){if(leaf.length!==32||siblings.length!==6||slot<0||slot>=64)throw Error('Invalid path');let n=Buffer.from(leaf);for(const s of siblings){if(s.length!==32)throw Error('Invalid sibling');n=await (slot&1?nodeDigest(s,n):nodeDigest(n,s));slot>>=1;}return n;}
export async function validateEntryEvents(events,r){
 if(!Array.isArray(events)||events.length!==Number(r.betCount)||events.length>500)throw Error('Incomplete ordered wager events');
 const nonce=BigInt(r.nonce.toString()),creator=Buffer.from(r.creator.toBuffer());
 const d=Buffer.from('f7a415dedbb2eda0','hex');let entropy=zero(),pot=0n;const totals=new Map();const tickets=[];
 for(let i=0;i<events.length;i++){
  const b=b64(events[i].data,182);if(b.length!==182||!b.subarray(0,8).equals(d)||!b.subarray(8,40).equals(creator)||b.readBigUInt64LE(40)!==nonce||b.readUInt16LE(180)!==i+1)throw Error('Invalid wager event');
  const wallet=b.subarray(48,80),amount=b.readBigUInt64LE(80),usd=b.readBigUInt64LE(88),client=b.subarray(116,148);
  if(amount<=0n||usd<=0n)throw Error('Invalid entry amount');
  entropy=await digest('DRIPZ_ENTRY_V1',entropy,wallet,u64(amount),u64(usd),client);
  if(!entropy.equals(b.subarray(148,180)))throw Error('Entry entropy mismatch');
  const k=wallet.toString('hex'),v=totals.get(k)||{amount:0n,usd:0n};v.amount+=amount;v.usd+=usd;totals.set(k,v);pot+=amount;
  tickets.push({wallet:Buffer.from(wallet),amount,index:i,clientSeed:Buffer.from(client),entropy:Buffer.from(entropy)});
 }
 if(!entropy.equals(Buffer.from(r.entropy))||pot!==BigInt(r.pot.toString())||totals.size!==r.entries.length)throw Error('Entry totals mismatch');
 const list=[...totals.entries()];for(let i=0;i<list.length;i++){const [k,v]=list[i],e=r.entries[i];if(k!==Buffer.from(e.wallet.toBuffer()).toString('hex')||v.amount!==BigInt(e.amount.toString())||v.usd!==BigInt(e.usdMicros.toString()))throw Error('Wallet aggregate or order mismatch');}
 return tickets;
}
export async function summary(record){
 if(record?.version!==2||typeof record.key!=='string'||!/^\d+$/.test(record.nonce))throw Error('Invalid archive record');
 const state=b64(record.stateB64,5612),supplement=b64(record.supplementB64,400000);
 return {version:2,key:record.key,nonce:record.nonce,stateB64:state.toString('base64'),supplementHash:(await digest(supplement)).toString('hex')};
}
