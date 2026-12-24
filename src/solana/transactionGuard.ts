import { acquireSubmission, clearSubmission, markSubmission, SubmissionUncertainError, WalletContextChangedError } from "./submissionRecovery";
import { confirmedStatus } from "../lib/jackpotSafety";
const debugTx = import.meta.env.DEV && import.meta.env.VITE_DRIPZ_TX_DEBUG === "1";
import { assertTransactionsEnabled, dailyCaseEnabled } from "./deployment";
import { readPlayRequest } from "./responsiblePlayGuard";

import { requireResponsiblePlay } from "./responsiblePlayGuard";
import { Buffer } from "buffer";
import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY, Transaction, VersionedTransaction, type AccountInfo } from "@solana/web3.js";
import { GAMES, assertMainnet, decode, getPrograms, asBig } from "./client";

// Matches the original Pyth Core receiver used by the deployed Games v0.5 source
// (pyth-solana-receiver-sdk 1.2.0 without the pro-compatible feature).
const RECEIVER = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const PRICE_DISCRIMINATOR = "22f123639d7ef4cd";
const PRICE_MAX_AGE = 60n;
const APPROVAL_HEADROOM = 2n;
const ROUND_HEADROOM = 8n;

export function readPriceHealth(info: AccountInfo<Buffer> | null, clock: AccountInfo<Buffer> | null) {
  if (!clock || clock.data.length < 40) throw Error("Unable to read Solana chain time. Try again shortly.");
  const now = clock.data.readBigInt64LE(32);
  if (!info) throw Error("Pyth SOL/USD price account is missing. Operator must restore the price feed.");
  if (info.owner.toBase58() !== RECEIVER) throw Error("Pyth price account has the wrong receiver program owner.");
  const data = info.data;
  if (data.length < 133 || data.subarray(0,8).toString("hex") !== PRICE_DISCRIMINATOR) throw Error("Invalid Pyth PriceUpdateV2 account.");
  // Borsh enum: Partial = 0 (+ num_signatures byte), Full = 1 (no payload).
  if (data[40] !== 1) throw Error("Pyth SOL/USD price is not fully verified.");
  if (data.subarray(41,73).toString("hex") !== SOL_FEED) throw Error("Configured Pyth account is not SOL/USD.");
  const price = data.readBigInt64LE(73), conf = data.readBigUInt64LE(81), exponent = data.readInt32LE(89), publish = data.readBigInt64LE(93);
  const age = now-publish;
  if (price <= 0n || exponent < -18 || exponent > 0 || conf*100n > price*2n) throw Error("Pyth SOL/USD price or confidence is outside contract limits.");
  if (age < 0n) throw Error("Pyth price timestamp is ahead of Solana chain time. Wait for the next update.");
  return {age, now, price, conf, exponent, publish};
}

export function checkApprovalWindow(age: bigint, deadline?: bigint, now?: bigint, roundHeadroom = ROUND_HEADROOM) {
  if (age > PRICE_MAX_AGE) throw Error(`SOL/USD price is stale (${age}s). Wait for a fresh oracle update. No transaction submitted.`);
  if (age > PRICE_MAX_AGE-APPROVAL_HEADROOM) throw Error(`SOL/USD price is approaching expiry (${age}s). Wait for the next price update before wagering.`);
  if (deadline !== undefined && now !== undefined && deadline-now <= roundHeadroom) throw Error("Betting is closing or closed. Wait for the next round before wagering.");
}

function wagerInstruction(tx: Transaction) {
  const instructions = tx.instructions.filter(ix=>ix.programId.equals(GAMES));
  for(const ix of instructions) {
    const discriminator=ix.data.subarray(0,8).toString("hex");
    if(discriminator === "8b31d172585b4d86") {
      if(!ix.keys[2] || !ix.keys[3]) throw Error("Invalid enter instruction accounts.");
      return {price:ix.keys[3].pubkey,round:ix.keys[2].pubkey};
    }
    if(discriminator === "5eb345b2ec2258c8") {
      if(!ix.keys[4]) throw Error("Invalid create_flip instruction accounts.");
      return {price:ix.keys[4].pubkey,round:null};
    }
  }
  return null;
}

export function describeFailure(error: unknown, logs: string[]=[]): string {
  const msg=error instanceof Error?error.message:typeof error==="string"?error:JSON.stringify(error)??"Unknown error";
  const all=msg+"\n"+logs.join("\n");
  const anchor=logs.find(l=>l.includes("Error Message:"));
  const reason=anchor?.split("Error Message:").pop()?.trim();
  if(/PriceTooOld|price update is too old|price is too old/i.test(all))return "SOL/USD price expired. Wait for a fresh Pyth update.";
  if(/MismatchedFeedId|InsufficientVerificationLevel/i.test(all))return "Pyth price feed configuration or verification is invalid.";
  if(/Error Code: Timing|Wrong phase or deadline/i.test(all))return "Betting closed or the round changed. Wait for the next round.";
  if(/Error Code: BetLimit|Error Code: PlayerLimit/i.test(all))return "The round entry or player limit has been reached.";
  if(/insufficient (funds|lamports)|InsufficientFundsForRent|InsufficientFundsForFee/i.test(all))return "Insufficient SOL for the wager, fees or account rent.";
  if(/BlockhashNotFound|block height exceeded|blockhash.*expired/i.test(all))return "Transaction blockhash expired. Check wallet history before retrying.";
  if(/429|too many requests/i.test(all))return "RPC is rate limited. Wait briefly before retrying.";
  return reason || msg;
}

// No automatic resubmission. A wallet error can occur after broadcast.
export async function guardedSend(c: Connection,wallet:PublicKey,tx:Transaction,send:(tx:Transaction,c:Connection,opts:any)=>Promise<string>):Promise<string>{
  assertTransactionsEnabled();
  // Browser-wide lock prevents two tabs opening concurrent approval prompts.
  // Real-value sends require persistent recovery storage and Web Locks support.
  if(typeof navigator === "undefined" || !navigator.locks)throw Error("Secure transaction locking is unavailable. Use an updated browser.");
  return navigator.locks.request("dripz:mainnet:transaction:"+GAMES.toBase58()+":"+wallet.toBase58(),{ifAvailable:true},async lock=>{
    if(!lock)throw Error("A transaction is already in progress in another tab.");
    return sendOnce(c,wallet,tx,send);
  });
}
async function sendOnce(c: Connection,wallet:PublicKey,tx:Transaction,send:(tx:Transaction,c:Connection,opts:any)=>Promise<string>):Promise<string>{
  assertTransactionsEnabled();
  const play=readPlayRequest(wallet,tx);
  if(play && ["1","true","yes","on"].includes(String(import.meta.env.VITE_MAINTENANCE_ENABLED??"").toLowerCase()))throw Error("New play is unavailable during maintenance.");
  if(play?.action==="create_spin"&&!dailyCaseEnabled)throw Error("New Daily Case openings are temporarily unavailable.");
  const walletId=wallet.toBase58();
  const release=acquireSubmission(walletId);
  try {
  await assertMainnet(c);
  const start=performance.now();
  const wager=wagerInstruction(tx);
  // Fetch price and Clock from the same confirmed context. The existing round PDA is
  // checked too, before a blockhash is assigned or the wallet is invoked.
  let minContextSlot:number|undefined;
  if(wager){
    const keys=[wager.price,SYSVAR_CLOCK_PUBKEY,...(wager.round?[wager.round]:[])];
    const {context,value}=await c.getMultipleAccountsInfoAndContext(keys,{commitment:"confirmed"});
    minContextSlot=context.slot;
    const health=readPriceHealth(value[0],value[1]);
    let deadline:bigint|undefined;
    let roundHeadroom = ROUND_HEADROOM;
    if(wager.round){
      const r=decode(getPrograms(c).games,"round",value[2]??null);
      if(r.state!==0)throw Error("Round is no longer accepting entries.");
      deadline=asBig(r.deadline);
      if(r.kind===1) roundHeadroom=0n;
    }
    if(debugTx)console.info("[DRIPZ TX] price health",{ageSeconds:Number(health.age),slot:context.slot,roundSecondsRemaining:deadline===undefined?undefined:(deadline-health.now).toString()});
    checkApprovalWindow(health.age,deadline,health.now,roundHeadroom);
  }
  const latest=await c.getLatestBlockhashAndContext({commitment:"confirmed",minContextSlot});
  tx.feePayer=wallet;
  tx.recentBlockhash=latest.value.blockhash;
  tx.lastValidBlockHeight=latest.value.lastValidBlockHeight;
  const message=tx.compileMessage();
  const unsigned=new VersionedTransaction(message);
  const simulation=await c.simulateTransaction(unsigned,{commitment:"confirmed",sigVerify:false,replaceRecentBlockhash:false,minContextSlot:latest.context.slot});
  if(simulation.value.err){
    if(debugTx)console.error("[DRIPZ TX] PRECHECK_FAILED",{error:simulation.value.err,logs:simulation.value.logs});
    throw Error(describeFailure(simulation.value.err,simulation.value.logs??[]));
  }
  if(debugTx)console.info("[DRIPZ TX] PRECHECK_OK",{ms:Math.round(performance.now()-start),slot:simulation.context.slot,units:simulation.value.unitsConsumed});
  // Final website-level authorization; do not ask for wallet approval if denied.
  await requireResponsiblePlay(wallet,tx);
  let signature:string;
  // Persist the intent immediately before invoking the wallet. If the tab closes,
  // leave it for manual review rather than assuming it was never broadcast.
  if(!markSubmission(walletId,null)){clearSubmission(walletId);throw Error("Transaction recovery storage is unavailable. Enable browser storage before continuing.");}
  try{
    signature=await send(tx,c,{preflightCommitment:"confirmed",skipPreflight:false,minContextSlot:simulation.context.slot,maxRetries:3});
  }catch(error){
    const e=error as {code?:number;message?:string;cause?:{code?:number;message?:string}};
    const message=e?.message??String(error);
    if(error instanceof WalletContextChangedError || e?.code===4001 || e?.cause?.code===4001 ||
      /user (?:rejected|declined|cancelled|canceled|denied)|(?:request|signature) rejected by (?:the )?user/i.test(message)) {
      clearSubmission(walletId);throw error;
    }
    if(debugTx)console.warn("[DRIPZ TX] wallet submission needs review");
    throw new SubmissionUncertainError(null);
  }
  if(typeof signature!=="string"||!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature))throw new SubmissionUncertainError(null);
  markSubmission(walletId,signature);
  if(debugTx)console.info("[DRIPZ TX] SUBMITTED",{signature});
  let confirmed;
  try{confirmed=await c.confirmTransaction({signature,...latest.value},"confirmed");}
  catch{
    const status=await c.getSignatureStatuses([signature],{searchTransactionHistory:true}).then(v=>v.value[0]).catch(()=>null);
    const result=confirmedStatus(status);
    if(result==="failed"){
      clearSubmission(walletId);
      const details=await c.getTransaction(signature,{commitment:"confirmed",maxSupportedTransactionVersion:0}).catch(()=>null);
      throw Error(`${describeFailure(status!.err,details?.meta?.logMessages??[])} (${signature})`);
    }
    if(result==="confirmed"){clearSubmission(walletId);return signature;}
    if(debugTx)console.warn("[DRIPZ TX] confirmation needs review",{signature});
    throw new SubmissionUncertainError(signature);
  }
  clearSubmission(walletId);
  if(confirmed.value.err){
    const details=await c.getTransaction(signature,{commitment:"confirmed",maxSupportedTransactionVersion:0}).catch(()=>null);
    if(debugTx)console.error("[DRIPZ TX] ON_CHAIN_FAILED",{signature,error:confirmed.value.err,logs:details?.meta?.logMessages});
    throw Error(`${describeFailure(confirmed.value.err,details?.meta?.logMessages??[])} (${signature})`);
  }
  if(debugTx)console.info("[DRIPZ TX] CONFIRMED",{signature,ms:Math.round(performance.now()-start)});
  return signature;
  } finally { release(); }
}
