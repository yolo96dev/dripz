import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
const root=new URL("../src/",import.meta.url);
const tmp=mkdtempSync(join(tmpdir(),"dripz-hardening-"));
const compile=(file)=>stripTypeScriptTypes(readFileSync(new URL(file,root),"utf8"),{mode:"transform"});
writeFileSync(join(tmp,"safety.mjs"),compile("lib/jackpotSafety.ts"));
const {parseWagerLamports:parse,formatWagerLamports:format,safeProfileImage:img,freshness,refundFor,confirmedStatus,ExpiringMap}=await import(pathToFileURL(join(tmp,"safety.mjs")));
test("exact amounts and 1-lamport quick-add",()=>{
  assert.equal(parse(".1"),100000000n);
  assert.equal(parse("1."),1000000000n);
  assert.equal(parse("0.000000001"),1n);
  assert.equal(format(parse("0.1")+1n),"0.100000001");
  assert.equal(format(parse("10")),"10");
  assert.equal(parse("18446744073.709551615"),(1n<<64n)-1n);
});
test("reject malformed wager, precision overflow and u64 overflow",()=>{
  for(const input of ["-0.1","+1","1e2","1.2.3","1,000","0.0000000001","0","abc","NaN","Infinity","18446744073.709551616","1".repeat(120),".","1 2"])assert.throws(()=>parse(input),input);
  assert.equal(parse("0",true),0n);
});
test("freshness boundary",()=>{assert.equal(freshness(1,15001),true);assert.equal(freshness(1,15002),false);assert.equal(freshness(2,1),false);assert.equal(freshness(0,1),false);});
test("refund is wallet and round bound and requires explicit unclaimed state",()=>{
 const row={id:"5",status:"CANCELLED",wallet_totals:[{round_id:"5",player:"A",amount_lamports:"123",claimed:false}]};
 assert.equal(refundFor(row,"A"),"123");
 for(const r of [{...row,id:"6"},{...row,status:"PAID"},{...row,wallet_totals:[{...row.wallet_totals[0],claimed:true}]},{...row,wallet_totals:[{...row.wallet_totals[0],claimed:undefined}]}])assert.equal(refundFor(r,"A"),"0");
 assert.equal(refundFor(row,"B"),"0");
});
test("R2 and ImgBB accepted; other hosts, insecure and spoofed URLs rejected",()=>{
 assert.equal(img("https://images.dripz.win/a.webp"),"https://images.dripz.win/a.webp");
 assert.equal(img("https://i.ibb.co/a.jpg"),"https://i.ibb.co/a.jpg");
 for(const url of ["https://images.dripz.win.evil.com/x","https://evil.com/x","http://images.dripz.win/x","https://images.dripz.win@evil.com/x","https://evil@images.dripz.win/x","data:image/svg+xml,x","javascript:alert(1)","https://images.dripz.win:444/a"])assert.equal(img(url),"");
});
test("confirmation only accepts confirmed/finalized, never missing or processed",()=>{
 assert.equal(confirmedStatus(null),"unknown");
 assert.equal(confirmedStatus({confirmationStatus:"processed",err:{foo:1}}),"unknown");
 assert.equal(confirmedStatus({confirmationStatus:"processed",err:null}),"unknown");
 assert.equal(confirmedStatus({confirmationStatus:"confirmed",err:null}),"confirmed");
 assert.equal(confirmedStatus({confirmationStatus:"finalized",err:{foo:1}}),"failed");
});
test("bounded cache and expiration incl. negative entries",()=>{
 const original=Date.now;let now=1000;Date.now=()=>now;
 try{
  const c=new ExpiringMap(2,100,10);c.set("a",null);c.set("b",2);
  now=1011;assert.equal(c.has("a"),false);assert.equal(c.get("b"),2);
  c.set("c",3);c.set("d",4);assert.equal(c.size,2);assert.equal(c.get("b"),undefined);
  now=1112;assert.equal(c.get("c"),undefined);assert.equal(c.has("d"),false);
 }finally{Date.now=original;}
});
// Integration-level mock of the recovery state machine. Only RPC and browser
// storage are stubbed; the real recovery module is transformed unchanged otherwise.
writeFileSync(join(tmp,"client.mjs"),'export const GAMES={toBase58:()=>"test-program"};export async function assertMainnet(){}');
writeFileSync(join(tmp,"recovery.mjs"),compile("solana/submissionRecovery.ts").replaceAll('"./client"','"./client.mjs"').replaceAll('"../lib/jackpotSafety"','"./safety.mjs"'));
const recovery=await import(pathToFileURL(join(tmp,"recovery.mjs")));
const memory=new Map();
globalThis.localStorage={getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)};
test("duplicate, unknown, wallet isolation and confirmed recovery",async()=>{
 const wallet="A";const signature="1".repeat(88);
 const release=recovery.acquireSubmission(wallet);
 assert.throws(()=>recovery.acquireSubmission(wallet));
 recovery.markSubmission(wallet,null);
 assert.throws(()=>recovery.acknowledgePendingSubmission(wallet));
 assert.equal(recovery.pendingSubmission("B"),null);
 recovery.markSubmission(wallet,signature);release();
 assert.throws(()=>recovery.acquireSubmission(wallet));
 const rpc=status=>({getSignatureStatuses:async()=>({value:[status]})});
 for(const status of [null,{confirmationStatus:"processed",err:null},{confirmationStatus:"processed",err:{a:1}}]){
  assert.equal(await recovery.checkPendingSubmission(rpc(status),wallet),"pending");
  assert.equal(recovery.pendingSubmission(wallet).signature,signature);
 }
 assert.equal(await recovery.checkPendingSubmission(rpc({confirmationStatus:"confirmed",err:null}),wallet),"confirmed");
 assert.equal(recovery.pendingSubmission(wallet),null);
 const next=recovery.acquireSubmission(wallet);next();
});
test("unknown without signature never clears automatically; failure clears only when confirmed",async()=>{
 const release=recovery.acquireSubmission("C");recovery.markSubmission("C",null);release();
 assert.equal(await recovery.checkPendingSubmission({},"C"),"pending");
 recovery.acknowledgePendingSubmission("C");assert.equal(recovery.pendingSubmission("C"),null);
 const another=recovery.acquireSubmission("C");recovery.markSubmission("C","2".repeat(85));another();
 assert.equal(await recovery.checkPendingSubmission({getSignatureStatuses:async()=>({value:[{confirmationStatus:"finalized",err:{a:1}}]})},"C"),"failed");
 assert.equal(recovery.pendingSubmission("C"),null);
});
test("blocked storage retains in-memory unknown until explicit review",()=>{
 const old=globalThis.localStorage;
 globalThis.localStorage={getItem(){throw Error("disabled");},setItem(){throw Error("disabled");},removeItem(){throw Error("disabled");}};
 try{
  const release=recovery.acquireSubmission("D");recovery.markSubmission("D",null);release();
  assert.ok(recovery.pendingSubmission("D"));
  assert.throws(()=>recovery.acquireSubmission("D"));
  recovery.acknowledgePendingSubmission("D");assert.equal(recovery.pendingSubmission("D"),null);
 }finally{globalThis.localStorage=old;}
});
test.after(()=>{rmSync(tmp,{recursive:true,force:true});});
