import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLamports,validateRows,rankRows,isFresh,createLeaderboardReadCache} from '../src/lib/leaderboardSafety.ts';
const row=(id,wager,win,pnl)=>({account_id:id.repeat(32),username:id,pfp_url:null,level:1,total_wagered_lamports:String(wager),biggest_win_lamports:String(win),pnl_lamports:String(pnl)});
test('ranking uses exact integer lamports, not JS floating point',()=>{
 const a=row('A','9007199254740992',0,-1),b=row('B','9007199254740993',0,-2);
 assert.deepEqual(rankRows([a,b],'wagered'),[b,a]);
});
test('preserves original three categories including negative PNL and zero filtering',()=>{
 const a=row('A',100,0,-2),b=row('B',50,15,0),c=row('C',0,3,10);
 assert.deepEqual(rankRows([a,b,c],'wagered'),[a,b]);
 assert.deepEqual(rankRows([a,b,c],'win'),[b,c]);
 assert.deepEqual(rankRows([a,b,c],'pnl'),[c,a]);
});
test('tie ranks are deterministic and sorted arrays do not mutate source',()=>{
 const a=row('A',1,1,1),b=row('B',1,1,1);
 const input=[b,a];
 assert.deepEqual(rankRows(input,'win'),[a,b]);assert.deepEqual(input,[b,a]);
 assert.deepEqual(rankRows(input,'wagered',1),[a]);
});
test('reject invalid leaderboard amounts and duplicate wallets instead of turning into zeros',()=>{
 for(const bad of [null,1,'1.1','1e2','Infinity','', '-2'])assert.throws(()=>parseLamports(bad));
 assert.equal(parseLamports('-2',true),-2n);
 const a=row('A',1,2,3);assert.deepEqual(validateRows([a]),[a]);
 assert.throws(()=>validateRows([a,a]));
 assert.throws(()=>validateRows([{...a,pnl_lamports:'NaN'}]));
});
test('freshness rejects old or future data',()=>{
 assert.equal(isFresh(100,150,50),true);
 assert.equal(isFresh(100,151,50),false);
 assert.equal(isFresh(150,100,50),false);
 assert.equal(isFresh(0,10,50),false);
});
test('cache shares concurrent scans and uses one newer scan for a forced refresh',async()=>{
 let now=100,reads=0,resolve;
 const cache=createLeaderboardReadCache(()=>{reads++;return new Promise(r=>resolve=r);},()=>now);
 const first=cache.read(),again=cache.read(),forced=cache.read(true),forced2=cache.read(true);
 assert.equal(first,again);assert.equal(forced,forced2);
 await Promise.resolve();assert.equal(reads,1);resolve(['old']);assert.deepEqual((await first).value,['old']);
 await new Promise(r=>setImmediate(r));assert.equal(reads,2);resolve(['new']);assert.deepEqual((await forced).value,['new']);
 assert.deepEqual((await cache.read()).value,['new']);assert.equal(reads,2);
});
test('cache expires, clears failed reads and allows later success',async()=>{
 let now=100,count=0,fail=false;
 const cache=createLeaderboardReadCache(async()=>{if(fail)throw Error('RPC');return ++count;},()=>now);
 assert.equal((await cache.read()).value,1);
 now+=45001;assert.equal((await cache.read()).value,2);
 fail=true;await assert.rejects(cache.read(true));
 fail=false;assert.equal((await cache.read()).value,3);
});
