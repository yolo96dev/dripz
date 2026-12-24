import test from 'node:test';
import assert from 'node:assert/strict';
import {unsigned,weekRange,validateLeaders,isFresh,shouldRefresh,volumeKey,safeName,safeLevel,boundedSet,claimAmount,matchWeeklySolVolumes,readDeadline} from '../src/lib/weeklyLeaderboardSafety.ts';

const A='1'.repeat(32), B='2'.repeat(32), pk=s=>({toBase58:()=>s});
const leader=(wallet,payout=5n,score=10n,percent=50)=>({wallet:pk(wallet),usdMicros:score,payout,percent});
test('integer and chain-week validation rejects malformed and unsafe values',()=>{
  assert.equal(unsigned('18446744073709551615'),18446744073709551615n);
  assert.equal(unsigned({toString:()=> '42'}),42n);
  for(const bad of [null,undefined,true,[1],-1,'-1','1.2','1e5',Number.MAX_SAFE_INTEGER+1,NaN,' 1','x1'])assert.throws(()=>unsigned(bad));
  assert.deepEqual(weekRange('2','100','200'),{id:2n,start:100n,end:200n});
  for(const args of [[-1,100,200],[1,100,100],[1,100,99],[1,0,200],[1,1,9000000000000n]])assert.throws(()=>weekRange(...args));
});
test('authoritative order is preserved; no payout or scores rewritten',()=>{
  const leaders=[leader(B,3n,10n,30),leader(A,7n,10n,70)];
  assert.equal(validateLeaders(leaders),leaders);
  assert.deepEqual(leaders.map(l=>l.wallet.toBase58()),[B,A]);
  assert.throws(()=>validateLeaders([leader(A),leader(A)]));
  assert.throws(()=>validateLeaders([leader('invalid')]));
  assert.throws(()=>validateLeaders([leader(A,-1n)]));
  assert.throws(()=>validateLeaders([leader(A,1n,1n,101)]));
  assert.throws(()=>validateLeaders([leader(A,1n,1n,NaN)]));
});
test('refresh gate and freshness handle hidden pages, running reads and expiry',()=>{
  assert.equal(shouldRefresh(30000,0,false,true),true);
  assert.equal(shouldRefresh(30000,0,true,true),false);
  assert.equal(shouldRefresh(30000,0,false,false),false);
  assert.equal(shouldRefresh(30000,25000,false,true),false);
  assert.equal(shouldRefresh(30000,20000,false,true),true);
  assert.equal(isFresh(100,200,101),true);
  assert.equal(isFresh(100,200,100),false);
  assert.equal(isFresh(100,99,1000),false);
});
test('volume cache keys cannot mix week, score, wallet or range',()=>{
  const key=volumeKey('1','10','20',A,'10');
  for(const args of [['2','10','20',A,'10'],['1','11','20',A,'10'],['1','10','21',A,'10'],['1','10','20',B,'10'],['1','10','20',A,'11']])assert.notEqual(volumeKey(...args),key);
  const map=new Map();
  boundedSet(map,'a',1,2);boundedSet(map,'b',2,2);boundedSet(map,'a',3,2);boundedSet(map,'c',4,2);
  assert.deepEqual([...map],[['a',3],['c',4]]);
});
test('credited settled entries are reconciled exactly, excluding duplicates and other weeks',()=>{
  const week={id:1n,start:100n,end:200n};
  const entry=(wallet,usdMicros,amount,xpCredited=true)=>({wallet:pk(wallet),usdMicros,amount,xpCredited});
  const round=(key,opts={})=>({publicKey:pk(key),account:{state:2,kind:1,weekId:1n,settledAt:150n,entries:[entry(A,10n,500n),entry(B,9n,900n)],...opts}});
  const r=round('round1');
  const matched=matchWeeklySolVolumes([r,r,round('r2',{weekId:2n}),round('r3',{settledAt:200n}),round('r4',{state:1}),round('r5',{entries:[entry(A,5n,100n,false)]})],week,[{player:A,weekly_usd_micros:'10'},{player:B,weekly_usd_micros:'10'}]);
  assert.deepEqual([...matched],[[A,500n]]);
  assert.equal(matchWeeklySolVolumes([],week,[{player:A,weekly_usd_micros:'10'}]).has(A),false);
  assert.throws(()=>matchWeeklySolVolumes([round('bad',{entries:[entry(A,10n,-1n)]})],week,[{player:A,weekly_usd_micros:'10'}]));
});
test('claim reconciliation matches exact balance changes and only adjusts recipient fee',()=>{
  assert.equal(claimAmount([1000,500,100,600,10],false),500n);
  assert.equal(claimAmount([1000,500,100,590,10],true),500n);
  assert.equal(claimAmount([1000,500,100,590,10],false),null);
  assert.equal(claimAmount([1000,1001,100,99,0],false),null);
  assert.equal(claimAmount([Number.MAX_SAFE_INTEGER+1,500,100,600,10],false),null);
});
test('profile fallbacks do not display arbitrary names or invalid levels',()=>{
  assert.equal(safeName('SlimJim'),'SlimJim');assert.equal(safeName(A),'Player');assert.equal(safeName('<script>'),'Player');
  assert.equal(safeLevel(10),10);
  for(const bad of [0,101,'10',NaN,Infinity,1.2])assert.equal(safeLevel(bad),null);
});
test('read deadline returns errors instead of leaving UI indefinitely pending',async()=>{
  assert.equal(await readDeadline(Promise.resolve(5),10),5);
  await assert.rejects(readDeadline(Promise.reject(Error('RPC')),10),/RPC/);
  await assert.rejects(readDeadline(new Promise(()=>{}),5),/timed out/);
});
