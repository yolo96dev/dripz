import test from 'node:test';
import assert from 'node:assert/strict';
import {publicReadConfig,installedIdls} from '../scripts/mainnet-config.mjs';
const e={VITE_SOLANA_NETWORK:'mainnet-beta',VITE_SOLANA_MAINNET_RPC:'https://mainnet.helius-rpc.com/?api-key=test-browser-key',VITE_DRIPZ_CORE_PROGRAM_ID:'8CwzfcB8vJDGBuos617hMiE86H8QiJnz1uKABo1LcDU',VITE_DRIPZ_GAMES_PROGRAM_ID:'CgTmZsy8dF2w7f7EPK893asedjCUPwq1ywJGqvJD74eM',VITE_DRIPZ_PYTH_PRICE_ACCOUNT:'7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE',VITE_DRIPZ_TOKEN_ENABLED:'0',VITE_DRIPZ_MAINNET_TRANSACTIONS:'0',VITE_DRIPZ_DAILY_CASE_ENABLED:'0'};
test('public initial release verifies the actual IDLs without token, archive or DB',()=>{assert.equal(installedIdls(publicReadConfig(e)).length,2);});
test('public initial release accepts the dedicated gateway',()=>{assert.equal(installedIdls(publicReadConfig({...e,VITE_SOLANA_MAINNET_RPC:'https://rpc.dripz.win'})).length,2);});
test('public initial release rejects local or other RPC, token, invalid IDLs, writes, and unrelated credentials',()=>{
 for(const overrides of [{VITE_SOLANA_MAINNET_RPC:'https://rpc.dripz.win/other'},{VITE_SOLANA_MAINNET_RPC:'http://127.0.0.1:9897'},{VITE_SOLANA_MAINNET_RPC:'https://api.mainnet-beta.solana.com'},{VITE_DRIPZ_TOKEN_ENABLED:'1'},{VITE_DRIPZ_MAINNET_TRANSACTIONS:'1'},{VITE_DRIPZ_DAILY_CASE_ENABLED:'1'},{VITE_PYTH_API_KEY:'secret'},{VITE_DRIPZ_CORE_PROGRAM_ID:''}])assert.throws(()=>publicReadConfig({...e,...overrides}));
});
