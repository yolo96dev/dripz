import test from 'node:test';
import assert from 'node:assert/strict';
import {profileName,exactLevel,playerProgress,parsePublicMetadata,referralLink,validateProfileHistory,readWithTimeout,createPopupCache} from '../src/lib/profilePopupSafety.ts';

test('identity rejects wallet strings and malformed names; level validation is exact',()=>{
 assert.equal(profileName(' SlimJim '),'SlimJim');
 for(const bad of ['a','A'.repeat(32),'bad username','https://example.org',null])assert.equal(profileName(bad),'');
 assert.equal(exactLevel(100),100);
 for(const bad of [0,101,1.9,'20',Infinity,null])assert.equal(exactLevel(bad),null);
});
test('single-account XP matches original level thresholds and exact milli units',()=>{
 for(const level of [1,2,9,10,41,66,99]){
  const threshold=100_000_000n*BigInt(level)**2n;
  assert.deepEqual(playerProgress(threshold-1n),{level,xpMilli:(threshold-1n)/1000n});
  assert.deepEqual(playerProgress(threshold),{level:level+1,xpMilli:threshold/1000n});
 }
 assert.deepEqual(playerProgress(0n),{level:1,xpMilli:0n});
 assert.equal(playerProgress('18446744073709551615').level,100);
 assert.equal(playerProgress({toString:()=> '100000000'}).level,2);
 for(const bad of [-1,1.1,NaN,Number.MAX_SAFE_INTEGER+1,'1e10',null,1n<<128n])assert.throws(()=>playerProgress(bad));
});
test('metadata must belong to requested wallet, only matching verified username yields referral',()=>{
 const image=v=>v.startsWith('https://images.dripz.win/')?v:'';
 const p=parsePublicMetadata('A',{wallet:'A',bio:' hi ',showReferral:true,username:'SlimJim',banner:'https://images.dripz.win/banner.webp'},image);
 assert.deepEqual(p,{text:'hi',referralUsername:'SlimJim',banner:'https://images.dripz.win/banner.webp'});
 assert.equal(referralLink(p,'SlimJim'),'https://dripz.win/?ref=SlimJim');
 assert.equal(referralLink(p,''),'');assert.equal(referralLink(p,'Another'),'');
 assert.throws(()=>parsePublicMetadata('A',{wallet:'B'},image));
 assert.equal(parsePublicMetadata('A',{wallet:'A',banner:'https://other.invalid/pic'},image),null);
 assert.equal(parsePublicMetadata('A',null,image),null);
});
test('history validation rejects malformed or wrong-game data instead of inventing zero totals',()=>{
 const row={game:'jackpot',at:1700000000000,wager:1n,payout:3n};
 assert.deepEqual(validateProfileHistory([row],'jackpot'),[row]);
 assert.deepEqual(validateProfileHistory([],'coinflip'),[]);
 for(const invalid of [{...row,at:Infinity},{...row,wager:-1n},{...row,payout:'3'},{...row,game:'coinflip'}])assert.throws(()=>validateProfileHistory([invalid],'jackpot'));
});
test('read cache reuses values only within wallet, connection and TTL',async()=>{
 let now=100,calls=0;
 const cache=createPopupCache(async(_,wallet)=>wallet+':'+(++calls),20_000,2,()=>now);
 const c={},other={};
 assert.equal(await cache.read(c,'A'),'A:1');
 assert.equal(await cache.read(c,'A'),'A:1');assert.equal(await cache.read(other,'A'),'A:2');
 assert.equal(await cache.read(c,'B'),'B:3');now+=20_001;
 assert.equal(await cache.read(c,'A'),'A:4');
 assert.equal(await cache.read(c,'C'),'C:5');
});
test('forced invalidation queues one newer read; overlapping normal requests share it',async()=>{
 let reads=0,resolves=[];
 const cache=createPopupCache(()=>{reads++;return new Promise(r=>resolves.push(r));});
 const c={};const first=cache.read(c,'A');assert.equal(first,cache.read(c,'A'));
 const force=cache.read(c,'A',true);assert.equal(force,cache.read(c,'A',true));assert.equal(force,cache.read(c,'A'));
 await Promise.resolve();assert.equal(reads,1);resolves.shift()('old');assert.equal(await first,'old');
 await new Promise(r=>setImmediate(r));assert.equal(reads,2);resolves.shift()('new');assert.equal(await force,'new');assert.equal(await cache.read(c,'A'),'new');
});
test('cache handles failures, rejects new requests when all bounded slots are in flight',async()=>{
 let finish;
 const cache=createPopupCache((_,wallet)=>wallet==='A'?new Promise(r=>finish=r):Promise.reject(Error('RPC')),10000,1);
 const c={},first=cache.read(c,'A');await Promise.resolve();
 await assert.rejects(cache.read(c,'B'),/busy/);finish('A');assert.equal(await first,'A');
 await assert.rejects(cache.read(c,'B'),/RPC/);await assert.rejects(cache.read(c,'B'),/RPC/);
});
test('timed out RPC does not block UI or consume a late rejection',async()=>{
 await assert.rejects(readWithTimeout(new Promise(()=>{}),5),/timed out/);
 assert.equal(await readWithTimeout(Promise.resolve(42),20),42);
 await assert.rejects(readWithTimeout(Promise.reject(Error('RPC')),20),/RPC/);
});
