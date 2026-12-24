import type { PublicKey, Transaction } from "@solana/web3.js";
import { GAMES } from "./client";
import { authorizePlay } from "@/lib/responsiblePlay";

// The deployed Games instruction wire layout, checked against the Anchor IDL.
// enter: amount at byte 8; create_flip: nonce at 8, amount at 16;
// create_spin: free case (zero SOL wager). All three use wallet as first signer.
const entryKinds={
  "8b31d172585b4d86":{action:"enter",length:48,offset:8},
  "5eb345b2ec2258c8":{action:"create_flip",length:57,offset:16},
  "35dabbfebacbc912":{action:"create_spin",length:48,offset:-1}
} as const;
// Only the known non-entry instructions used by the player UI are exempt.
// They never reserve spending allowance or require a Supabase request.
const recovery=new Set(["2354e1f0bbe407e8", "dc44e3b4e3521d63", "05408cdedfae5e18", "ce6333cf58f3a270", "3ec6d6c1d59f6cd2", "c6e4947c27c86812", "dbf712943ff770c6", "307b6ba8e068fbf5", "76b146544b93ade7", "5f8fa41c7cafad77", "d505ada625ec1f12", "af2ab957908366d4", "dee943c8a7dd74d8", "11732c139549212c"]);
export type PlayRequest={action:"enter"|"create_flip"|"create_spin";amount:bigint};
export function readPlayRequest(wallet:PublicKey,tx:Transaction,gameId:PublicKey=GAMES):PlayRequest|null {
  let entry:PlayRequest|null=null;
  for(const ix of tx.instructions){
    if(!ix.programId.equals(gameId))continue;
    const d=ix.data.subarray(0,8).toString("hex");
    if(recovery.has(d))continue;
    const kind=entryKinds[d as keyof typeof entryKinds];
    if(!kind)throw Error("Unrecognized Games instruction. No transaction submitted.");
    if(entry||ix.data.length!==kind.length||!ix.keys[0]?.isSigner||!ix.keys[0].pubkey.equals(wallet))throw Error("Invalid play instruction. No transaction submitted.");
    const amount=kind.offset<0?0n:ix.data.readBigUInt64LE(kind.offset);
    if(kind.offset>=0&&amount===0n)throw Error("Invalid zero wager. No transaction submitted.");
    entry={action:kind.action,amount};
  }
  return entry;
}
export async function requireResponsiblePlay(wallet:PublicKey,tx:Transaction) {
  const request=readPlayRequest(wallet,tx);
  if(request)await authorizePlay(wallet.toBase58(),request.action,request.amount);
}
