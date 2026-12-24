import { readArchivedJackpot } from "@/solana/archive";
import { b64, validateEntryEvents } from "@/solana/archive-format.mjs";
// On-demand, read-only verification. No wallet, transaction, or polling needed.
import { PublicKey, type Connection } from '@solana/web3.js';
import { Buffer } from 'buffer';
import { assertMainnet, getPrograms, decode, GAMES, asBig, pda, le64 } from '@/solana/client';
import { QUICKNET_CHAIN, committedHybridBeacon, isHybridVersion, proofBytes, proofHash, proofHex, combineHybrid, reproduceJackpotDraw, winnerFromAggregates } from './jackpotResults';
const ORAO=new PublicKey('VRFzZoJdhFWL8rkvu87LpKM3RbcVezpMEc6X5GVDr7y');
export type ProofSnapshot={id:string;version?:number;round_address?:string;randomness_hex?:string;ticket?:string;winner?:string;entropy_hash_hex:string;total_pot_lamports:string};
export type ProofResult={status:'match'|'mismatch'|'unavailable';message:string;oraoAddress?:string;oraoHex?:string;signature?:string;combinedHex?:string;ticket?:string;winner?:string};
const bytes=(x:number[]|Uint8Array)=>Uint8Array.from(x);
const equal=(a:Uint8Array,b:Uint8Array)=>proofHex(a)===proofHex(b);
// ORAO RequestV2: Anchor discriminator, enum tag, client, seed, randomness.
// Reject unknown layouts rather than guessing. The legacy Dripz v5 instruction
// also uses RequestV2; unsupported archived requests are reported unavailable.
export async function decodeOraoV2(data:Uint8Array,seed:Uint8Array){
  const disc=(await proofHash(new TextEncoder().encode('account:RandomnessV2'))).slice(0,8);
  if(data.length<73||!equal(data.slice(0,8),disc)||!equal(data.slice(41,73),seed))throw Error('Unsupported or mismatched ORAO request');
  if(data[8]===0)throw Error('ORAO request is still pending');
  if(data[8]!==1||data.length<137)throw Error('Unsupported ORAO fulfillment layout');
  return data.slice(73,137);
}
export async function verifyJackpotResult(connection:Connection,expected:ProofSnapshot):Promise<ProofResult>{
  const details:Omit<ProofResult,'status'|'message'>={};
  try{
    if(!expected.round_address||!expected.randomness_hex||expected.ticket===undefined||!expected.winner)throw Error('Settled round data is incomplete');
    await assertMainnet(connection);
    const key=new PublicKey(expected.round_address),{games}=getPrograms(connection);
    const info=await connection.getAccountInfo(key,'finalized');
    const archived=info?null:await readArchivedJackpot(connection,key,'finalized');
    const r=info?decode(games,'round',info):archived?.account;
    if(!r||r.state!==2)throw Error('Finalized settled account is not available yet or was archived');
    if(r.kind!==1||![5,6,7,8].includes(r.version)||!pda(GAMES,'round',Buffer.from([1]),r.creator.toBuffer(),le64(r.nonce)).equals(key))throw Error('Unsupported or invalid round account');
    if((asBig(r.nonce)+1n).toString()!==expected.id||r.version!==expected.version||proofHex(bytes(r.randomness))!==expected.randomness_hex||r.winner.toBase58()!==expected.winner||r.ticket.toString()!==expected.ticket||proofHex(bytes(r.entropy))!==expected.entropy_hash_hex||r.pot.toString()!==expected.total_pot_lamports)return {status:'mismatch',message:'Displayed result differs from the finalized round. Refresh before verifying.'};
    const seed=bytes(r.seed),entropy=bytes(r.entropy),stored=bytes(r.randomness),pot=asBig(r.pot);
    const oraoKey=pda(ORAO,'orao-vrf-randomness-request',Buffer.from(seed));details.oraoAddress=oraoKey.toBase58();
    const oraoInfo=archived?null:await connection.getAccountInfo(oraoKey,'finalized');
    if(!archived&&(!oraoInfo||!oraoInfo.owner.equals(ORAO)))throw Error('Finalized ORAO account is missing or has the wrong owner');
    if(archived)await validateEntryEvents(archived.supplement.entries,r);
    const orao=await decodeOraoV2(archived?b64(archived.supplement.oraoData,32768):oraoInfo!.data,seed);details.oraoHex=proofHex(orao);
    let random=orao;
    if(isHybridVersion(r.version)){
      const schedule=committedHybridBeacon(asBig(r.deadline),r.version,asBig(r.requestedAt),asBig(r.requestSlot));
      if(!schedule)throw Error('Missing frozen beacon commitment');
      const {round}=schedule;
      let body:any;
      if(archived){body=archived.supplement.quicknet;if(!body||String(body.round)!==String(round))throw Error('Archived Quicknet round mismatch');}
      else{const response=await fetch(`https://api.drand.sh/${QUICKNET_CHAIN}/public/${round}`,{signal:AbortSignal.timeout(10000),redirect:'error'});if(!response.ok)throw Error(`Quicknet HTTP ${response.status}`);body=await response.json();if(typeof body.round!=='number'||!Number.isSafeInteger(body.round)||BigInt(body.round)!==round)throw Error('Unexpected Quicknet response');}
      if(typeof body.signature!=='string')throw Error('Missing Quicknet signature');
      const sig=proofBytes(body.signature,48);details.signature=proofHex(sig);
      random=await combineHybrid(GAMES.toBytes(),key.toBytes(),seed,round,orao,sig,entropy,pot);details.combinedHex=proofHex(random);
    }
    if(!equal(random,stored))return {...details,status:'mismatch',message:'Recomputed randomness does not match the finalized contract value.'};
    const ticket=await reproduceJackpotDraw(GAMES.toBytes(),key.toBytes(),random,entropy,pot);
    details.ticket=ticket.toString();details.winner=winnerFromAggregates(ticket,pot,r.entries.map((e:any)=>({player:e.wallet.toBase58(),amount_lamports:e.amount.toString()})));
    if(ticket!==asBig(r.ticket)||details.winner!==r.winner.toBase58())return {...details,status:'mismatch',message:'Recomputed ticket or winner differs from the finalized result.'};
    return {...details,status:'match',message:isHybridVersion(r.version)?'Combined hash, ticket and winner match finalized state. BLS verification was performed on-chain; this browser does not rerun the pairing or ORAO quorum proof.':'ORAO account randomness, ticket and winner match finalized state. ORAO quorum signatures were not independently verified in this browser.'};
  }catch(e){return {...details,status:'unavailable',message:e instanceof Error?e.message:String(e)};}
}
