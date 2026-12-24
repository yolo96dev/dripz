import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EVENT_PREFIX,EVENT_MAX_AGE,validRoundId,parsePendingChatEvent,safeChatEndpoint,resilientSessionStorage} from '../src/lib/chatSafety.ts';
import {createSharedModerationScope} from '../src/lib/chatModerationModel.ts';
const owner='A'.repeat(32), signature='B'.repeat(88), key=EVENT_PREFIX+signature, now=EVENT_MAX_AGE+1000;
const row={owner,signature,kind:'player_tip',queuedAt:now};
test('announcement queue validates exact schema, keys, expiry and uint64 rounds',()=>{
  assert.equal(parsePendingChatEvent(key,row,now)?.signature,signature);
  assert.equal(parsePendingChatEvent(key,{...row,kind:'airdrop_tip',roundId:'17',awaitingConfirmation:true},now)?.awaitingConfirmation,true);
  for(const value of ['0','-1','1.1','01','18446744073709551616'])assert.equal(validRoundId(value),false);
  assert.equal(validRoundId('18446744073709551615'),true);
  for(const change of [{owner:'bad'},{signature:'bad'},{queuedAt:now-EVENT_MAX_AGE-1},{queuedAt:now+1},{kind:'jackpot_win'},{roundId:'1'},{awaitingConfirmation:'true'},{kind:'airdrop_tip'}])assert.equal(parsePendingChatEvent(key,{...row,...change},now),null);
  assert.equal(parsePendingChatEvent(key+'x',row,now),null);
});
test('client endpoint validation permits only HTTPS roots',()=>{
  for(const value of ['https://project.supabase.co']) assert.equal(safeChatEndpoint(value),true);
  for(const value of ['http://localhost:54321','http://127.0.0.1:54321','http://project.supabase.co','https://a:b@project.supabase.co','https://project.supabase.co/other','https://project.supabase.co?key=x','https://project.supabase.co/#x','javascript:alert(1)'])assert.equal(safeChatEndpoint(value),false);
});
test('session storage denial does not revive a removed session',()=>{
  let denied=false; const data=new Map();
  const storage=resilientSessionStorage(()=>{if(denied)throw Error('denied');return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};});
  storage.setItem('auth','first'); denied=true; assert.equal(storage.getItem('auth'),'first');
  storage.setItem('auth','new'); assert.equal(storage.getItem('auth'),'new');
  storage.removeItem('auth'); denied=false; assert.equal(storage.getItem('auth'),null);
  storage.setItem('auth','updated'); assert.equal(storage.getItem('auth'),'updated');
});
test('parallel moderation reads coalesce; cached reads expire, forced read bypasses cache',async()=>{
  let reads=0, now=1;
  const scope=createSharedModerationScope(async()=>++reads,()=>now);
  assert.deepEqual(await Promise.all([scope.read(),scope.read()]),[1,1]);
  assert.equal(await scope.read(),1);assert.equal(reads,1);
  assert.equal(await scope.read(true),2);now+=1501;assert.equal(await scope.read(),3);
});
test('moderation writes serialize and invalidate in-flight results',async()=>{
  let resolve;let reads=0;
  const scope=createSharedModerationScope(()=>{reads++;return new Promise(r=>{resolve=r;});});
  const old=scope.read();await Promise.resolve();
  assert.equal(scope.beginWrite(),true);assert.equal(scope.beginWrite(),false);
  assert.equal(await scope.read(),null);resolve('old');assert.equal(await old,null);
  scope.endWrite();
  const fresh=scope.read(true);await Promise.resolve();resolve('fresh');assert.equal(await fresh,'fresh');assert.equal(reads,2);
});
