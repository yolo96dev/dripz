import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {caseEligibility, caseLevel, casePreviewFresh, readCaseClock, canDiscardCaseReference} from "../src/lib/dailyCaseSafety.ts";
const ready={paused:false,pending:false,totalMicros:100000000n,minimumMicros:100000000n,nextEligible:1000n,now:1000n,dailySettlementDay:0n,dailyWagerLamports:50000000n,minimumDailyLamports:50000000n};
test("eligibility uses exact contract XP threshold and chain cooldown",()=>{
 assert.equal(caseEligibility(ready),null);
 assert.match(caseEligibility({...ready,totalMicros:99999999n}),/eligibility/);
 assert.match(caseEligibility({...ready,now:999n}),/cooldown/);
 assert.match(caseEligibility({...ready,paused:true}),/paused/);
 assert.match(caseEligibility({...ready,pending:true}),/recovered/);
 assert.match(caseEligibility({...ready,minimumMicros:-1n}),/unavailable/);
});
test("daily settled wagers use UTC day and exact on-chain minimum",()=>{
 assert.equal(caseEligibility(ready),null);
 assert.match(caseEligibility({...ready,dailyWagerLamports:49999999n}),/minimum/);
 assert.match(caseEligibility({...ready,now:86400n}),/minimum/);
 assert.equal(caseEligibility({...ready,now:86400n,dailySettlementDay:1n}),null);
 assert.match(caseEligibility({...ready,dailySettlementDay:1n}),/unavailable/);
 assert.match(caseEligibility({...ready,minimumDailyLamports:0n}),/unavailable/);
 assert.match(caseEligibility({...ready,dailyWagerLamports:-1n}),/unavailable/);
});
test("freshness expires and rejects backward timestamps",()=>{
 assert.equal(casePreviewFresh(1000,31000),true);
 assert.equal(casePreviewFresh(1000,31001),false);
 assert.equal(casePreviewFresh(1000,999),false);
 assert.equal(casePreviewFresh(0,1000),false);
});
test("Clock is validated by owner, length and positive unix time",()=>{
 const owner={toBase58:()=> "Sysvar1111111111111111111111111111111111111"};
 const data=new Uint8Array(40);new DataView(data.buffer).setBigInt64(32,1234567890n,true);
 assert.equal(readCaseClock({owner,data}),1234567890n);
 assert.throws(()=>readCaseClock(null));
 assert.throws(()=>readCaseClock({owner:{toBase58:()=>"bad"},data}));
 assert.throws(()=>readCaseClock({owner,data:new Uint8Array(39)}));
 assert.throws(()=>readCaseClock({owner,data:new Uint8Array(40)}));
});
test("level computation preserves existing core XP formula and cap",()=>{
 assert.equal(caseLevel(0n),1);
 assert.equal(caseLevel(99999999n),1);
 assert.equal(caseLevel(100000000n),2);
 assert.equal(caseLevel(400000000n),3);
 assert.equal(caseLevel(10n**20n),100);
 assert.throws(()=>caseLevel(-1n));
});
test("discard requires finalized absence, strict expiry and no active submission",()=>{
 const s={hasRound:false,chainPending:false,expiry:100,finalizedHeight:101,submissionInFlight:false};
 assert.equal(canDiscardCaseReference(s),true);
 for(const override of [{hasRound:true},{chainPending:true},{submissionInFlight:true},{finalizedHeight:100},{finalizedHeight:99},{finalizedHeight:NaN},{expiry:-1}])
   assert.equal(canDiscardCaseReference({...s,...override}),false);
 // Legacy non-expiring references still require explicit operator/user review in the page.
 assert.equal(canDiscardCaseReference({...s,expiry:null}),true);
});
test("integration wiring: on-chain daily wager check, guarded sends and resume-only return",()=>{
 const page=readFileSync(new URL("../src/pages/dailycase.tsx",import.meta.url),"utf8");
 assert.match(page,/g\.minCaseDailyLamports/);
 assert.match(page,/player\.dailySettlementDay/);
 assert.match(page,/player\.dailyWagerLamports/);
 assert.match(page,/caseEligibility\(\{\.\.\.eligibility/);
 assert.match(page,/if\(!dailyCaseEnabled\)throw Error/);
 assert.match(page,/if\(resumeOnly\)return;/);
 assert.match(page,/await sendChecked\(connection,w,tx/);
 assert.match(page,/saveIntent\(w,expected,transaction.lastValidBlockHeight\)/);
 assert.match(page,/mode !== "RESULT"\) return/);
 assert.match(page,/clearMatchingCase\(wallet,key\); resultRound.current = null/);
 assert.match(page,/getBlockHeight\("finalized"\)/);
 assert.doesNotMatch(page,/sendRewardsInstruction|SYSVAR_SLOT_HASHES_PUBKEY/);
});
