import test from 'node:test';
import assert from 'node:assert/strict';
import {readLinkedDisplayAccounts,displayRent,watchDisplayAccounts} from '../src/solana/liveRead.ts';
const key=id=>({toBase58:()=>id,equals:other=>other?.toBase58()===id});
const head=key('head'),a=key('a'),b=key('b'),bank=key('bank');
function fixture(){
 const calls=[];let pointer=a,slot=20,rebalance=false,fail=false;
 const c={
  async getMultipleAccountsInfoAndContext(keys,cfg){
   calls.push({keys:keys.map(k=>k.toBase58()),cfg});
   if(fail)throw Error('429');
   if(rebalance&&calls.length===2)pointer=b;
   return {context:{slot:slot++},value:keys.map(k=>k.equals(head)?{pointer}:k.toBase58())};
  }
 };
 return {c,calls,setPointer:v=>pointer=v,turn:()=>rebalance=true,fail:()=>fail=true};
}
const read=(f,ns='round')=>readLinkedDisplayAccounts(f.c,ns,[head,bank],v=>v[0].pointer,k=>[k,k]);
test('cold resolves pointer, hot uses one coherent RPC, rollover cannot reuse old linked values',async()=>{
 const f=fixture();
 const first=await read(f);assert.equal(f.calls.length,2);assert.equal(f.calls[1].cfg.minContextSlot,20);
 assert.deepEqual(first.linked,['a','a']);
 const next=await read(f);assert.equal(f.calls.length,3);assert.deepEqual(next.linked,['a','a']);
 f.setPointer(b);const later=await read(f);assert.equal(f.calls.length,5);assert.deepEqual(later.linked,['b','b']);
 assert.equal(f.calls[4].cfg.minContextSlot,23);
 f.fail();await assert.rejects(read(f),/429/); // No stale snapshot returned as fresh.
});
test('pointer changes during cold read and scopes never share hints',async()=>{
 const f=fixture();f.turn();const result=await read(f);
 assert.deepEqual(result.linked,['b','b']);assert.equal(f.calls.length,3);
 const second=fixture();await read(second);assert.equal(second.calls.length,2);
 await read(f,'weekly');assert.equal(f.calls.length,5);
 f.setPointer(null);const empty=await read(f);assert.equal(empty.key,null);assert.deepEqual(empty.linked,[]);
});
test('display rent is single-flight and failure is evicted; isolated by connection',async()=>{
 let calls=0,fail=true;
 const c={async getMinimumBalanceForRentExemption(){calls++;if(fail)throw Error('429');return 123;}};
 await assert.rejects(displayRent(c,26),/429/);fail=false;
 assert.deepEqual(await Promise.all([displayRent(c,26),displayRent(c,26)]),[123,123]);
 assert.equal(calls,2);await displayRent(c,26);assert.equal(calls,2);
 await displayRent({...c},26);assert.equal(calls,3);
});
test('WS bursts coalesce and cleanup prevents deferred updates',async()=>{
 const prior=globalThis.document;globalThis.document={hidden:false};
 try{
  let updates=0,removed=0;const callbacks=[];
  const c={onAccountChange(k,cb){callbacks.push(cb);return callbacks.length;},async removeAccountChangeListener(){removed++;}};
  const stop=watchDisplayAccounts(c,[a,a,b],()=>updates++,5);
  assert.equal(callbacks.length,2);callbacks[0]();callbacks[1]();
  await new Promise(r=>setTimeout(r,20));assert.equal(updates,1);
  callbacks[0]();stop();await new Promise(r=>setTimeout(r,20));assert.equal(updates,1);assert.equal(removed,2);
 }finally{globalThis.document=prior;}
});
test('a late or lagging context never replaces a newer verified observation',async()=>{
 let slot=100;
 const c={async getMultipleAccountsInfoAndContext(keys){return {context:{slot:slot++},value:keys.map(k=>k.equals(head)?{pointer:a}:k.toBase58())};}};
 const f={c};
 await read(f);slot=90;
 await assert.rejects(read(f),/context regressed/);
 slot=102;assert.equal((await read(f)).slot,102);
});
