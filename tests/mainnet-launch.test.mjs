import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Connection,PublicKey} from '@solana/web3.js';
import anchor from '@coral-xyz/anchor';
const {BN, Program} = anchor;
import {programConfig,fullConfig,validateIdl,idlSpecs,validatePublicEnv,GENESIS} from '../scripts/mainnet-config.mjs';
const address=n=>new PublicKey(Buffer.alloc(32,n)).toBase58();
const config={
 VITE_DRIPZ_TOKEN_ENABLED:'1',
 VITE_SOLANA_NETWORK:'mainnet-beta',
 VITE_DRIPZ_CORE_PROGRAM_ID:address(2),VITE_DRIPZ_GAMES_PROGRAM_ID:address(3),
 VITE_DRIPZ_TOKEN_MINT:address(4),VITE_DRIPZ_PYTH_PRICE_ACCOUNT:address(5),
 VITE_SOLANA_MAINNET_RPC:'https://rpc.example.org',
 VITE_SUPABASE_URL:'https://database.example.org',
 VITE_SUPABASE_ANON_KEY:'sb_publishable_testfixture',
 VITE_DRIPZ_PROFILE_API:'https://database.example.org/functions/v1/dripz-profile',
 VITE_DRIPZ_ARCHIVE_URLS:'https://archive.example.org'
};
test('Mainnet configuration requires distinct real addresses, secure services and public credentials',()=>{
 assert.equal(GENESIS,'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d');
 assert.equal(fullConfig(config).core.toBase58(),address(2));
 for(const overrides of [{VITE_SOLANA_NETWORK:'incorrect'},{VITE_DRIPZ_CORE_PROGRAM_ID:''},{VITE_DRIPZ_TOKEN_MINT:address(2)},{VITE_SOLANA_MAINNET_RPC:'http://localhost:8899'},{VITE_SUPABASE_ANON_KEY:'sb_secret_unsafe'},{VITE_DRIPZ_ARCHIVE_URLS:''},{VITE_DRIPZ_REFERRALS_ENABLED:'true'},{VITE_PRIVATE_KEY:'unsafe'}])
  assert.throws(()=>fullConfig({...config,...overrides}));
 assert.throws(()=>validatePublicEnv({VITE_SUPABASE_ANON_KEY:'sb_secret_unsafe'}));
});
function materialize(v,c){
 if(v==='$CORE')return c.core.toBase58();
 if(v==='$GAMES')return c.games.toBase58();
 if(v==='$CORE_BYTES')return [...c.core.toBytes()];
 if(v==='$GAMES_BYTES')return [...c.games.toBytes()];
 if(Array.isArray(v))return v.map(x=>materialize(x,c));
 if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,materialize(x,c)]));
 return v;
}
test('canonical IDLs require exact reviewed ABI and configured deployment address',()=>{
 for(const referrals of ['false','true']){
  const c=programConfig({...config,VITE_DRIPZ_REFERRALS_ENABLED:referrals});
  for(const spec of idlSpecs(c)){
   const data=materialize(JSON.parse(readFileSync('scripts/idl-schema/'+spec.target)),c);
   assert.equal(validateIdl(data,spec,c),data);
   assert.throws(()=>validateIdl({...data,address:address(9)},spec,c),/address/);
   assert.throws(()=>validateIdl({...data,instructions:[]},spec,c),/ABI/);
  }
 }
});
test('actual generated Mainnet IDLs validate with referrals on or off',()=>{
 const actualCore=JSON.parse(readFileSync('src/solana/idl/dripz_core.json'));
 const actualGames=JSON.parse(readFileSync('src/solana/idl/dripz_games.json'));
 for(const referrals of ['false','true']){
  const c=programConfig({...config,VITE_DRIPZ_CORE_PROGRAM_ID:actualCore.address,VITE_DRIPZ_GAMES_PROGRAM_ID:actualGames.address,VITE_DRIPZ_REFERRALS_ENABLED:referrals});
  const specs=idlSpecs(c);
  assert.deepEqual(specs.map(s=>s.target),['dripz_core.json','dripz_games.json']);
  validateIdl(actualCore,specs[0],c);validateIdl(actualGames,specs[1],c);
  for(const ix of ['enter','create_flip','claim']){
   assert.ok(actualGames.instructions.find(i=>i.name===ix).accounts.some(a=>a.name==='referral_wager'));
  }
  assert.ok(!actualGames.instructions.find(i=>i.name==='claim_case').accounts.some(a=>a.name==='referral_wager'));
 }
});
test('actual Anchor IDLs construct the expected wager, claim and daily case instructions offline',async()=>{
 const c=new Connection('http://127.0.0.1:8899');
 const core=new Program(JSON.parse(readFileSync('src/solana/idl/dripz_core.json')),{connection:c});
 const games=new Program(JSON.parse(readFileSync('src/solana/idl/dripz_games.json')),{connection:c});
 assert.ok(core.account.player);
 assert.ok(games.methods.configureDailyCaseMinimum);
 const k=i=>new PublicKey(Buffer.alloc(32,i)), seed=Array(32).fill(0);
 const binding=k(7),referralWager=k(8);
 for(const [builder,accounts,keys] of [
  [games.methods.createFlip(new BN(1),new BN(50000000),0,seed),{creator:k(1),config:k(2),round:k(3),nonceState:k(4),price:k(5),systemProgram:k(6),binding,referralWager},8],
  [games.methods.enter(new BN(50000000),seed),{player:k(1),config:k(2),round:k(3),price:k(5),systemProgram:k(6),binding,referralWager},7],
  [games.methods.claim(),{round:k(3),wallet:k(1),referralWager},3],
  [games.methods.claimCase(),{round:k(3),wallet:k(1)},2],
  [games.methods.createSpin(new BN(1),seed),{player:k(1),config:k(2),corePlayer:k(9),spinState:k(10),nonceState:k(4),round:k(3),wheelBank:k(11),systemProgram:k(6)},8]
 ]){
  const ix=await builder.accountsStrict(accounts).instruction();
  assert.equal(ix.keys.length,keys);
  assert.ok(ix.programId.equals(games.programId));
  assert.ok(ix.keys[0].pubkey.equals(Object.values(accounts)[0]));
  assert.deepEqual(ix.keys.map(x=>x.pubkey.toBase58()),Object.values(accounts).map(x=>x.toBase58()));
 }
});
test('static worker does not expose a fake API; navigation receives protected HTML',async()=>{
 const {default:worker}=await import('../worker/index.js');
 const assets={fetch:async req=>new URL(req.url).pathname==='/index.html'?new Response('<p>OK</p>',{headers:{'Content-Type':'text/html'}}):new Response('missing',{status:404})};
 for(const [path,method,status] of [['/api/solana','GET',404],['/api','POST',405],['/unknown.png','GET',404],['/transactions','GET',200]]){
  const response=await worker.fetch(new Request('https://dripz.win'+path,{method,headers:{Accept:'text/html'}}),{ASSETS:assets});
  assert.equal(response.status,status);
  assert.equal(response.headers.get('X-Frame-Options'),'DENY');
  if(status===200)assert.match(response.headers.get('Cache-Control'),/no-cache/);
 }
});
