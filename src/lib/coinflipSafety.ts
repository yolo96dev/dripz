// Coinflip presentation guards. On-chain instructions remain authoritative.
import { parseWagerLamports, formatWagerLamports } from "./jackpotSafety";
export function coinflipDraftAmount(input: string): bigint {
  return parseWagerLamports(input, true);
}
export function addCoinflipAmount(input: string, delta: number): string {
  return formatWagerLamports(coinflipDraftAmount(input || "0") + parseWagerLamports(String(delta)));
}
export function coinflipDeadlineMs(deadlineSeconds: bigint): number {
  const n=deadlineSeconds*1000n;
  return n>0n&&n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):0;
}
export function canJoinCoinflip(game: { status:string; creator:string; joiner?:string; deadlineMs?:number } | null, wallet: string | null, now: number): boolean {
  return !!game&&!!wallet&&game.creator!==wallet&&!game.joiner&&game.status==="PENDING"&&
    Number.isSafeInteger(game.deadlineMs)&&game.deadlineMs!>now;
}
export function coinflipStatus(state:number, joiner:string|undefined, deadlineMs:number, now:number) {
  if(state===3)return "CANCELLED" as const;
  if(state===2)return "FINALIZED" as const;
  if(state===1)return "LOCKED" as const;
  if(state!==0)throw Error("Unsupported Coinflip round state");
  return joiner?"JOINED" as const:deadlineMs>now?"PENDING" as const:"EXPIRED" as const;
}
export function isWalletCancellation(error:unknown) {
  const e=error as {code?:number;message?:string;cause?:{code?:number}};
  return e?.code===4001||e?.cause?.code===4001||
    /user (?:rejected|declined|cancelled|canceled|denied)|(?:request|signature) rejected by (?:the )?user/i.test(e?.message??"");
}
export function currentSession(expected:{connection:unknown;wallet:string|null;network:string}, actual:{connection:unknown;wallet:string|null;network:string}, mounted:boolean) {
  return mounted&&expected.connection===actual.connection&&expected.wallet===actual.wallet&&expected.network===actual.network;
}
