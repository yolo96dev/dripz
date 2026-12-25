import test from 'node:test';
import assert from 'node:assert/strict';
import {allowLocalPreview,closedPreviewConfig} from '../src/solana/previewPolicy.ts';
const env={VITE_DRIPZ_LOCAL_PREVIEW:'1',VITE_DRIPZ_MAINNET_TRANSACTIONS:'0',VITE_DRIPZ_DAILY_CASE_ENABLED:'0',VITE_DRIPZ_REFERRALS_ENABLED:'false'};
test('preview only works in local Vite development with every integration disabled',()=>{
  assert.equal(allowLocalPreview(true,'127.0.0.1',env),true);
  assert.equal(allowLocalPreview(false,'127.0.0.1',env),false);
  assert.equal(allowLocalPreview(true,'dripz.win',env),false);
  for(const changes of [{VITE_DRIPZ_LOCAL_PREVIEW:'0'},{VITE_DRIPZ_MAINNET_TRANSACTIONS:'1'},{VITE_DRIPZ_DAILY_CASE_ENABLED:'1'},{VITE_DRIPZ_REFERRALS_ENABLED:'true'},{VITE_DRIPZ_TOKEN_MINT:'some-mint'},{VITE_SUPABASE_URL:'https://example.com'},{VITE_SUPABASE_ANON_KEY:'any'},{VITE_DRIPZ_ARCHIVE_URLS:'https://example.com'},{VITE_DRIPZ_PROFILE_API:'https://example.com'},{VITE_DRIPZ_REFERRAL_INDEX_API:'https://example.com'}])
    assert.equal(allowLocalPreview(true,'localhost',{...env,...changes}),false);
});
test('read-only preview requires exact closed config versions and registration',()=>{
  const c={version:2,pausedMask:31},g={version:5,paused:true,pausedMask:7},r={enabled:true};
  assert.equal(closedPreviewConfig(c,g,r),true);
  assert.equal(closedPreviewConfig({...c,pausedMask:0},g,r),false);
  assert.equal(closedPreviewConfig(c,{...g,paused:false},r),false);
  assert.equal(closedPreviewConfig(c,{...g,pausedMask:0},r),false);
  assert.equal(closedPreviewConfig(c,g,{enabled:false}),false);
});
