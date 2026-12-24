// Local recovery metadata only. Chain status remains authoritative.
import type { Connection } from "@solana/web3.js";
import { GAMES, assertMainnet } from "./client";
import { confirmedStatus } from "../lib/jackpotSafety";

export const SUBMISSION_EVENT = "dripz:submission-change";
export type PendingSubmission = { signature: string | null; at: number; };
const active = new Set<string>();
const memory = new Map<string, PendingSubmission>();
const storageFailed = new Set<string>();
const keyFor = (wallet: string) => "dripz:mainnet:submission:v1:" + GAMES.toBase58() + ":" + wallet;
const changed = () => { if (typeof window !== "undefined") window.dispatchEvent(new Event(SUBMISSION_EVENT)); };
function read(wallet: string): PendingSubmission | null {
  const key = keyFor(wallet);
  if(storageFailed.has(key))return memory.get(key)??null;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const p = JSON.parse(raw);
      if (Number.isFinite(p.at) && p.at > 0 && (p.signature === null || /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(p.signature))) return p;
    }
    // A storage event clearing an entry in another tab should clear memory, too.
    if (raw === null && !active.has(key)) memory.delete(key);
  } catch {/* storage may be unavailable */}
  return memory.get(key) ?? null;
}
export const pendingSubmission = read;
export const submissionInFlight = (wallet: string) => active.has(keyFor(wallet));
function write(wallet: string, p: PendingSubmission | null) {
  const key=keyFor(wallet);
  if(p) memory.set(key,p); else memory.delete(key);
  try { if(p)localStorage.setItem(key,JSON.stringify(p));else localStorage.removeItem(key); storageFailed.delete(key); } catch {storageFailed.add(key);}
  changed();
  return !storageFailed.has(key);
}
export function acquireSubmission(wallet: string) {
  const key=keyFor(wallet);
  if(active.has(key)) throw Error("A transaction is already in progress.");
  if(read(wallet)) throw Error("A previous transaction needs review. Open Jackpot and check its transaction status before retrying.");
  active.add(key); changed();
  return () => {active.delete(key);changed();};
}
export function markSubmission(wallet: string, signature: string | null) {
  return write(wallet,{signature,at:read(wallet)?.at??Date.now()});
}
export function clearSubmission(wallet: string) { write(wallet,null); }
export class WalletContextChangedError extends Error {}
export class SubmissionUncertainError extends Error {
  constructor(public readonly signature: string | null) {
    super(signature ? "Transaction submitted, but confirmation is not yet known. Check transaction status before retrying." : "Wallet submission status is unknown. Check wallet history before retrying.");
    this.name="SubmissionUncertainError";
  }
}
export async function checkPendingSubmission(c: Connection, wallet: string): Promise<"none"|"pending"|"confirmed"|"failed"> {
  if(submissionInFlight(wallet)) return "pending";
  const p=read(wallet);
  if(!p)return "none";
  if(!p.signature)return "pending";
  await assertMainnet(c);
  const values=await c.getSignatureStatuses([p.signature],{searchTransactionHistory:true});
  const status=confirmedStatus(values.value[0]);
  if(status==="unknown")return "pending";
  const latest=read(wallet);
  if(!submissionInFlight(wallet)&&latest?.at===p.at&&latest.signature===p.signature)clearSubmission(wallet);
  return status;
}
export function acknowledgePendingSubmission(wallet: string, provenCaseIntentAt?: number) {
  if(submissionInFlight(wallet))throw Error("Transaction is still in progress.");
  const pending=read(wallet);
  if(pending?.signature && pending.at!==provenCaseIntentAt)throw Error("Known transaction signature must be checked before clearing.");
  clearSubmission(wallet);
}
