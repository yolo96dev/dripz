import test from 'node:test';
import assert from 'node:assert/strict';
import {UNIT,SCALE,U64_MAX,parseAmount,normalizeDripzAmount,estimatedBurned,projectDripzRewards,quoteDripzConversion,conversionTerms,createTokenReadCache,freshSnapshot,readWithDeadline} from '../src/lib/dripzTokenSafety.ts';
const pool=(overrides={})=>({cap:100n*UNIT,funded:500n*UNIT,allocated:0n,totalStaked:0n,index:0n,lastCheckpoint:100n,reserveFraction:0n,cost:[1000n,2000n,3000n,4000n,5000n],rates:[100n,100n,100n,100n,100n],...overrides});
test('precise decimal and u64 boundary, no coerced malformed amounts',()=>{
 assert.equal(normalizeDripzAmount('.01'),'0.01');assert.equal(parseAmount('.01'),10000n);
 assert.equal(parseAmount('1.'),UNIT);assert.equal(parseAmount('0.000001'),1n);
 assert.equal(parseAmount('18446744073709.551615'),U64_MAX);
 for(const s of ['0','-1','+1','1e2','1,000','1.2.3','0.0000001','18446744073709.551616','.','Infinity',' NaN '])assert.throws(()=>parseAmount(s));
 for(const s of ['1e2','1..0','-.1','0.0000001'])assert.equal(normalizeDripzAmount(s),null);
});
test('baseline supply is an estimate, unavailable beyond baseline',()=>{
 assert.equal(estimatedBurned(999999n*UNIT),UNIT);assert.equal(estimatedBurned(1000001n*UNIT),null);
});
test('conversion crosses stages while conserving XP and respecting available funding',()=>{
 const r=pool({allocated:99n*UNIT,funded:101n*UNIT});
 const q=quoteDripzConversion(r,3n*UNIT);
 assert.equal(q.tokens,2n*UNIT);assert.equal(q.spent,3n*UNIT);assert.equal(q.remaining,0n);assert.equal(q.minimum,1980000n);
 assert.equal(quoteDripzConversion(pool({funded:0n}),100n*UNIT).tokens,0n);
});
test('conversion cannot silently spend a different XP amount or accept a worse quote',()=>{
 const q=quoteDripzConversion(pool(),3n*UNIT);
 assert.deepEqual(conversionTerms(3n*UNIT,q.minimum,3n*UNIT,q),{maxXp:3n*UNIT,minimum:q.minimum});
 assert.throws(()=>conversionTerms(3n*UNIT,q.minimum,4n*UNIT,q),/available XP changed/);
 assert.throws(()=>conversionTerms(3n*UNIT,q.tokens+1n,3n*UNIT,q),/quote changed/);
 assert.throws(()=>conversionTerms(3n*UNIT,0n,3n*UNIT,q),/quote changed/);
});
test('staking projection preserves no-stake and no-time cases; rate and pool cap use integer math',()=>{
 const r=pool({totalStaked:100n*UNIT});
 assert.equal(projectDripzRewards(r,100n).allocated,0n);
 const projected=projectDripzRewards(r,86500n);
 assert.equal(projected.allocated,UNIT);
 assert.equal(projected.index,SCALE/100n);
 assert.equal(projectDripzRewards({...r,funded:500000n},86500n).allocated,500000n);
 assert.equal(projectDripzRewards(pool(),200000n).allocated,0n);
});
test('freshness rejects missing, expired, and future timestamps',()=>{
 assert(freshSnapshot(1,45001));assert(!freshSnapshot(1,45002));assert(!freshSnapshot(2,1));assert(!freshSnapshot(undefined,1));
});
test('read cache coalesces reads and never uses a pre-action in-flight snapshot for forced refresh',async()=>{
 let count=0,resolve;let now=100;
 const c=createTokenReadCache(()=>now);
 const loader=()=>{count++;return new Promise(r=>{resolve=r;})};
 const a=c.read('walletA',loader),b=c.read('walletA',loader),fresh=c.read('walletA',loader,true),fresh2=c.read('walletA',loader,true);
 assert.equal(a,b);assert.equal(fresh,fresh2);
 await Promise.resolve();assert.equal(count,1);resolve({at:now,balance:1});
 assert.equal((await a).balance,1);await new Promise(r=>setImmediate(r));assert.equal(count,2);resolve({at:now,balance:2});
 assert.equal((await fresh).balance,2);assert.equal((await c.read('walletA',loader)).balance,2);
 now+=20001;
 const p=c.read('walletA',loader);await Promise.resolve();resolve({at:now,balance:3});assert.equal((await p).balance,3);
});
test('cache is wallet scoped, bounded, invalidatable, and retries rejected reads',async()=>{
 let n=0;const c=createTokenReadCache(()=>100,2);
 const load=async()=>({at:100,balance:++n});
 assert.equal((await c.read('A',load)).balance,1);
 assert.equal((await c.read('B',load)).balance,2);
 assert.equal((await c.read('C',load)).balance,3);assert.equal(c.size,2);
 c.invalidate();assert.equal(c.size,0);
 await assert.rejects(c.read('A',async()=>{throw Error('RPC offline')}));
 assert.equal((await c.read('A',load)).balance,4);
});
test('dashboard deadline rejects a stalled read and returns completed reads',async()=>{
 assert.equal(await readWithDeadline(async()=>2,50),2);
 await assert.rejects(readWithDeadline(()=>new Promise(()=>{}),5),/timed out/);
});
