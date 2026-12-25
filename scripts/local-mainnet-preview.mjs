// Fixed local-only read preview. Never set production flags or write .env files.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const expected={core:'8CwzfcB8vJDGBuos617hMiE86H8QiJnz1uKABo1LcDU',games:'CgTmZsy8dF2w7f7EPK893asedjCUPwq1ywJGqvJD74eM'};
for(const [name,address] of Object.entries(expected)){
  const idl=JSON.parse(readFileSync(resolve(root,'src/solana/idl/dripz_'+name+'.json'),'utf8'));
  if(idl.address!==address)throw Error('Wrong Mainnet '+name+' IDL. No preview started.');
}
const env={...process.env,
  NODE_ENV:'development',VITE_DRIPZ_LOCAL_PREVIEW:'1',
  VITE_SOLANA_NETWORK:'mainnet-beta',VITE_SOLANA_MAINNET_RPC:'http://127.0.0.1:9897',
  VITE_DRIPZ_CORE_PROGRAM_ID:expected.core,VITE_DRIPZ_GAMES_PROGRAM_ID:expected.games,
  VITE_DRIPZ_PYTH_PRICE_ACCOUNT:'7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE',
  VITE_DRIPZ_MAINNET_TRANSACTIONS:'0',VITE_DRIPZ_DAILY_CASE_ENABLED:'0',VITE_DRIPZ_REFERRALS_ENABLED:'false',
  VITE_DRIPZ_TOKEN_ENABLED:'0',VITE_DRIPZ_TOKEN_MINT:'',VITE_DRIPZ_ARCHIVE_URLS:'',VITE_SUPABASE_URL:'',
  VITE_SUPABASE_ANON_KEY:'',VITE_DRIPZ_PROFILE_API:'',VITE_DRIPZ_REFERRAL_INDEX_API:'',
  VITE_MAINTENANCE_ENABLED:'false',
};
console.log('Local Mainnet preview: http://127.0.0.1:5174 — all wallet actions disabled.');
const child=spawn(process.execPath,[resolve(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port','5174','--strictPort'],{cwd:root,env,stdio:'inherit'});
child.on('error',()=>{console.error('Unable to start local Vite. Run npm ci first.');process.exitCode=1;});
child.on('exit',(code)=>{process.exitCode=code??0;});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>child.kill(signal));
