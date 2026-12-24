import test from 'node:test';
import assert from 'node:assert/strict';
import {scopeFor,profileComplete,menuPosition,createLevelCache,withReadTimeout} from '../src/lib/navigationSafety.ts';

test('wallet, RPC and verification changes produce a new scope; A-B-A never revives stale work',()=>{
 const c={},a=scopeFor(null,'A',true,c);
 assert.equal(scopeFor(a,'A',true,c),a);
 const b=scopeFor(a,'B',true,c);
 assert.notEqual(scopeFor(b,'A',true,c),a);
 assert.notEqual(scopeFor(a,'A',false,c),a);
 assert.notEqual(scopeFor(a,'A',true,{}),a);
});
test('profile completion keeps existing image references, but rejects missing profiles and invalid names',()=>{
 assert.equal(profileComplete('SlimJim','https://i.ibb.co/avatar.png'),true);
 assert.equal(profileComplete('SlimJim','ipfs://old-avatar'),true);
 assert.equal(profileComplete('x','https://i.ibb.co/avatar.png'),false);
 assert.equal(profileComplete('bad name','https://i.ibb.co/avatar.png'),false);
 assert.equal(profileComplete('SlimJim',''),false);
});
test('menu stays inside both mobile and desktop viewport, including keyboard viewport offset',()=>{
 for(const viewport of [{top:0,left:0,width:1440,height:900},{top:0,left:0,width:320,height:640},{top:120,left:30,width:260,height:230}]){
  for(const rect of [{top:10,bottom:48,right:1450},{top:viewport.top+viewport.height-56,bottom:viewport.top+viewport.height-10,right:0}]){
   const pos=menuPosition(rect,viewport);
   assert.ok(pos.top>=viewport.top+8);
   assert.ok(pos.left>=viewport.left+8);
   assert.ok(pos.left+pos.width<=viewport.left+viewport.width-8);
   assert.ok(pos.top+pos.maxHeight<=viewport.top+viewport.height-8);
  }
 }
});
test('menu can flip above a control without leaving a large gap',()=>{
 const pos=menuPosition({top:600,bottom:640,right:300},{top:0,left:0,width:340,height:650},250);
 assert.equal(pos.top,340);
 assert.equal(pos.width,302);
});
test('XP reads are coalesced, scope-isolated and expire',async()=>{
 let calls=0,now=100;
 const read=createLevelCache(async(_rpc,wallet)=>({player:wallet,level:++calls}),()=>now,30_000,2);
 const c={},other={};
 const a=read(c,'A'),b=read(c,'A');
 assert.equal(a,b);assert.equal(await a,1);
 assert.equal(await read(c,'A'),1);
 assert.equal(await read(other,'A'),2);assert.equal(await read(c,'B'),3);
 now+=30_001;assert.equal(await read(c,'A'),4);
});
test('XP invalid result and failed request can retry; cache is bounded',async()=>{
 let bad=true,calls=0;
 const read=createLevelCache(async(_c,wallet)=>{calls++;return {player:bad?'wrong':wallet,level:2};},()=>100,30_000,2);
 const c={};await assert.rejects(read(c,'A'));bad=false;
 assert.equal(await read(c,'A'),2);await read(c,'B');await read(c,'C');await read(c,'A');
 assert.equal(calls,5);
});
test('read timeout unlocks retry even if the RPC never resolves',async()=>{
 await assert.rejects(withReadTimeout(new Promise(()=>{}),5),/timed out/);
 assert.equal(await withReadTimeout(Promise.resolve(8),20),8);
 await assert.rejects(withReadTimeout(Promise.reject(Error('RPC')),20),/RPC/);
});
