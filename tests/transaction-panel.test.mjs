import test from 'node:test';
import assert from 'node:assert/strict';
import { activeRead, HistoryReadStopped, readSlot, newSlot, eligibleAction, sameAction, localMarkerCanBeCleared, isTransactionsRoute, isFresh } from '../src/lib/transactionPanelSafety.ts';
const A='A', B='B', id='round1', pk=wallet=>({toBase58:()=>wallet});
const entry=(wallet,amount=5n,claimed=false)=>({wallet:pk(wallet),amount,claimed});
const round=(kind=0,state=0,entries=[entry(A)],overrides={})=>({kind,state,entries,creator:pk(A),winner:pk(A),prize:20n,...overrides});
test('the panel only activates on the actual transaction route',()=>{
  for(const path of ['/transactions','/transactions/','/Transactions'])assert.equal(isTransactionsRoute(path),true);
  for(const path of ['/','/jackpot','/coinflip','/profile','/weekly-claims','/transactions-other','/transactions/other'])assert.equal(isTransactionsRoute(path),false);
});
test('leaving the page stops new reads and discards late results',async()=>{
  let active=true,calls=0,finish;
  const last=activeRead(()=>active,()=>{calls++;return new Promise(r=>finish=r);},1000);
  await Promise.resolve();active=false;finish(42);
  await assert.rejects(last,HistoryReadStopped);
  await assert.rejects(activeRead(()=>active,async()=>{calls++;return 1;}),HistoryReadStopped);
  assert.equal(calls,1);
});
test('no automatic retry after an RPC rejection; bounded timeout',async()=>{
  let calls=0;
  await assert.rejects(activeRead(()=>true,async()=>{calls++;throw Error('429');}),/429/);
  assert.equal(calls,1);
  await assert.rejects(activeRead(()=>true,()=>new Promise(()=>{}),5),/timed out/);
});
test('slot deduplicates simultaneous explicit reads and reuses fresh results',async()=>{
  const slot=newSlot();let calls=0,finish;
  const loader=()=>{calls++;return new Promise(r=>finish=r);};
  const a=readSlot(slot,30000,()=>true,loader),b=readSlot(slot,30000,()=>true,loader);
  await Promise.resolve();assert.equal(calls,1);finish(10);
  assert.equal(await a,10);assert.equal(await b,10);
  assert.equal(await readSlot(slot,30000,()=>true,loader),10);assert.equal(calls,1);
  assert.equal(isFresh(100,99,1000),false);
});
test('re-entering the page may recover a previously cancelled shared read',async()=>{
  const slot=newSlot();let oldActive=true,finish,calls=0;
  const old=readSlot(slot,0,()=>oldActive,()=>new Promise(r=>finish=r));
  const handled=assert.rejects(old,HistoryReadStopped);
  await Promise.resolve();oldActive=false;
  const fresh=readSlot(slot,0,()=>true,async()=>{calls++;return 2;});
  finish(1);await handled;assert.equal(await fresh,2);
  assert.equal(calls,1);assert.equal(slot.value,2);assert.equal(slot.failedAt,undefined);
});
test('only the creator of an unmatched live Coinflip can cancel',()=>{
  assert.deepEqual(eligibleAction(round(),id,A),{kind:'coinflip',id,wagerLamports:'5',status:'CANCEL',reason:'Cancel unmatched coinflip'});
  assert.equal(eligibleAction(round(),id,B),null);
  assert.equal(eligibleAction(round(0,0,[entry(A),entry(B)]),id,A),null);
  assert.equal(eligibleAction(round(0,0,[entry(A)],{creator:pk(B)}),id,A),null);
  assert.equal(eligibleAction(round(0,0,[entry(A,5n,true)]),id,A),null);
});
test('refund requires exact wallet, eligible live round and unclaimed positive amount',()=>{
  assert.equal(eligibleAction(round(1,3),id,A).status,'REFUND');
  assert.equal(eligibleAction(round(2,3),id,A),null);
  assert.equal(eligibleAction(round(1,3,[entry(A,0n)]),id,A),null);
  assert.equal(eligibleAction(round(1,3,[entry(A,5n,true)]),id,A),null);
  assert.equal(eligibleAction(round(1,3,[entry(A),entry(A)]),id,A),null);
  assert.equal(eligibleAction(round(1,3,[entry(A)],{__archived:true}),id,A),null);
  assert.throws(()=>eligibleAction(round(1,3,[entry(A,-1n)]),id,A));
});
test('payout is exclusively the unclaimed winning wallet and exact selected amount',()=>{
  const r=round(1,2,[entry(A),entry(B)]);
  const claim=eligibleAction(r,id,A);
  assert.equal(claim.status,'PAYOUT');assert.equal(claim.wagerLamports,'20');
  assert.equal(eligibleAction(r,id,B),null);
  assert.equal(eligibleAction(round(2,2,[entry(A)],{creator:pk(B)}),id,A),null);
  assert.equal(sameAction(claim,{...claim}),true);
  for(const changed of [{...claim,id:'other'},{...claim,kind:'coinflip'},{...claim,wagerLamports:'21'},{...claim,status:'REFUND'}])assert.equal(sameAction(claim,changed),false);
});
test('known pending signatures or replaced markers cannot be cleared locally',()=>{
  const a={signature:null,at:10};
  assert.equal(localMarkerCanBeCleared(a,{...a},false),true);
  assert.equal(localMarkerCanBeCleared(a,{...a,at:11},false),false);
  assert.equal(localMarkerCanBeCleared(a,{...a,signature:'known'},false),false);
  assert.equal(localMarkerCanBeCleared({...a,signature:'known'},{...a,signature:'known'},false),false);
  assert.equal(localMarkerCanBeCleared(a,a,true),false);
  assert.equal(localMarkerCanBeCleared(null,null,false),false);
});
test('component uses guarded on-demand reads, without recurring polling',async()=>{
  const {readFileSync}=await import('node:fs');
  const page=readFileSync(new URL('../src/components/TransactionsPanel.tsx',import.meta.url),'utf8');
  assert.doesNotMatch(page,/\bsetInterval\s*\(/);
  assert.doesNotMatch(page,/\bonAccountChange\s*\(/);
  assert.match(page,/if\(!route\)return null/);
  assert.match(page,/const active=useCallback\(\(\)=>mounted\.current&&isCurrent\(\)&&!!accountId/);
  assert.match(page,/kind===1\?cachedRetainedJackpots\(connection\):cachedRounds\(connection,kind\)/);
  assert.match(page,/await activeRead\(active,\(\) => connection\.getParsedTransaction/);
  assert.match(page,/account\(connection,"games","round",key,true\)/);
  assert.match(page,/if\(!sameAction\(latest,item\)\)throw/);
});
