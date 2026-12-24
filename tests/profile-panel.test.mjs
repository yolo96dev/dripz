import test from 'node:test';
import assert from 'node:assert/strict';
import {profileNameValid, secureServiceUrl, parseProfileMetadata, sameProfile, matchesMetadata, validStoredImage, canUseReferralSnapshot, validReferralTotals, parseReferralIndex} from '../src/lib/profilePanelSafety.ts';

const validBio = b => b.length <= 240 && !/[<>@]/.test(b);
const raw={wallet:'wallet-A',username:'SlimJim',banner:'https://images.dripz.win/banner.webp',bio:'Hello',showReferral:false};
const extras={banner:raw.banner,bio:raw.bio,showReferral:false};
test('shared profile is bound to the requested wallet and validates fields',()=>{
  assert.deepEqual(parseProfileMetadata(raw,'wallet-A',validBio),{username:'SlimJim',extras});
  assert.equal(parseProfileMetadata(null,'wallet-A',validBio),null);
  for (const row of [{...raw,wallet:'wallet-B'},{...raw,username:'A'.repeat(32)},{...raw,bio:'<a>'},{...raw,showReferral:'false'},{...raw,banner:'a'.repeat(201)},undefined]) {
    assert.throws(()=>parseProfileMetadata(row,'wallet-A',validBio));
  }
  assert.equal(profileNameValid('Slim_Jim-2'),true);
  assert.equal(profileNameValid('a'),false);
});
test('metadata reconciliation requires all intended changes',()=>{
  const parsed=parseProfileMetadata(raw,'wallet-A',validBio);
  assert.equal(matchesMetadata(parsed,'SlimJim',extras),true);
  assert.equal(matchesMetadata(null,'SlimJim',extras),false);
  assert.equal(matchesMetadata(parsed,'Different',extras),false);
  for (const extra of [{...extras,bio:'Other'},{...extras,banner:''},{...extras,showReferral:true}]) {
    assert.equal(matchesMetadata(parsed,'SlimJim',extra),false);
  }
});
test('identity reconciliation ignores unrelated XP changes, not name or photo changes',()=>{
  const original={username:'SlimJim',url:raw.banner,total:0n,spent:0n};
  assert.equal(sameProfile(original,{...original,total:1000n,spent:100n}),true);
  assert.equal(sameProfile(original,{...original,username:'NewName'}),false);
  assert.equal(sameProfile(original,{...original,url:''}),false);
  const confirmed={...original,username:'NewName'};
  assert.equal(sameProfile(confirmed,{...confirmed,total:1000n}),true);
});
test('service URL rejects insecure or misleading destinations',()=>{
  assert.equal(secureServiceUrl('https://images.dripz.win/path').hostname,'images.dripz.win');
  assert.equal(secureServiceUrl('http://localhost:5173',true).hostname,'localhost');
  for(const url of ['http://example.com','http://localhost:5173','https://u:p@example.com','javascript:alert(1)','https://example.com/#a','//example.com']){
    assert.throws(()=>secureServiceUrl(url));
  }
  assert.throws(()=>secureServiceUrl('http://localhost.example.com',true));
});
test('image writes require allowed URL, no surrounding spaces and byte limit',()=>{
  const normalize=value=>/^https:\/\/(images\.dripz\.win|i\.ibb\.co)\//.test(value)?value:'';
  assert.equal(validStoredImage(raw.banner,normalize),true);
  assert.equal(validStoredImage('https://i.ibb.co/img.webp',normalize),true);
  assert.equal(validStoredImage('',normalize,true),true);
  for(const value of ['',raw.banner+' ','https://other.invalid/foo','https://images.dripz.win/'+ 'é'.repeat(100)])assert.equal(validStoredImage(value,normalize),false);
});
test('referral snapshots expire and cannot come from the future',()=>{
  assert.equal(canUseReferralSnapshot(100,30100),true);
  assert.equal(canUseReferralSnapshot(100,30101),false);
  assert.equal(canUseReferralSnapshot(0,100),false);
  assert.equal(canUseReferralSnapshot(200,100),false);
});
test('referral total validation and index failures never become silent zeroes',()=>{
  assert.equal(validReferralTotals({volume:10n,earned:3n,available:2n}),true);
  for(const stats of [{volume:10n,earned:3n,available:4n},{volume:10n,earned:3n,available:-1n},{volume:-1n,earned:3n,available:0n},{volume:'10',earned:3n,available:0n}])assert.equal(validReferralTotals(stats),false);
  const index={count:0,indexedAt:'2026-12-24T20:00:00Z'};
  assert.deepEqual(parseReferralIndex(index,'wallet-A'),index);
  for(const item of [{...index,wallet:'wallet-B'},{...index,count:-1},{...index,count:1.1},{...index,indexedAt:'invalid'},null])assert.throws(()=>parseReferralIndex(item,'wallet-A'));
});
