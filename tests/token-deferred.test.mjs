import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {readFileSync} from 'node:fs';
import {fullConfig} from '../scripts/mainnet-config.mjs';
import {tokenFeatureEnabled,tokenFeaturesPaused} from '../src/solana/launchPolicy.ts';
const addr=n=>new PublicKey(Buffer.alloc(32,n)).toBase58();
const env={VITE_SOLANA_NETWORK:'mainnet-beta',VITE_SOLANA_MAINNET_RPC:'https://rpc.example.org',VITE_DRIPZ_CORE_PROGRAM_ID:addr(2),VITE_DRIPZ_GAMES_PROGRAM_ID:addr(3),VITE_DRIPZ_PYTH_PRICE_ACCOUNT:addr(4),VITE_SUPABASE_URL:'https://db.example.org',VITE_SUPABASE_ANON_KEY:'sb_publishable_test',VITE_DRIPZ_PROFILE_API:'https://db.example.org/profile',VITE_DRIPZ_ARCHIVE_URLS:'https://archive.example.org'};
test('token is separate, explicit and disabled by default',()=>{
 assert.equal(tokenFeatureEnabled(undefined),false);
 assert.equal(tokenFeatureEnabled('0'),false);
 assert.equal(tokenFeatureEnabled('1',true),false);
 assert.equal(tokenFeatureEnabled('1'),true);
 assert.equal(fullConfig({...env,VITE_DRIPZ_TOKEN_ENABLED:'0'}).mint,null);
 assert.throws(()=>fullConfig({...env,VITE_DRIPZ_TOKEN_ENABLED:'1'}),/MINT/);
 assert.equal(fullConfig({...env,VITE_DRIPZ_TOKEN_ENABLED:'1',VITE_DRIPZ_TOKEN_MINT:addr(5)}).mint.toBase58(),addr(5));
 assert.throws(()=>fullConfig({...env,VITE_DRIPZ_TOKEN_ENABLED:'0',VITE_DRIPZ_ARCHIVE_URLS:''}),/archive/);
});
test('conversion and staking can stay off while non-token features are enabled',()=>{
 assert.equal(tokenFeaturesPaused(31),true);
 assert.equal(tokenFeaturesPaused(24),true);
 for(const mask of [0,7,8,16,32,null,'24'])assert.equal(tokenFeaturesPaused(mask),false);
});
test('XP credit ABI is independent of token and rewards accounts',()=>{
 const core=JSON.parse(readFileSync('src/solana/idl/dripz_core.json'));
 const games=JSON.parse(readFileSync('src/solana/idl/dripz_games.json'));
 for(const [idl,name] of [[core,'record_wager'],[core,'record_jackpot_wager'],[games,'credit_xp']]){
  const instruction=idl.instructions.find(i=>i.name===name);
  assert.ok(instruction);
  assert.ok(instruction.accounts.every(a=>!/mint|token|reward/.test(a.name)));
 }
});
