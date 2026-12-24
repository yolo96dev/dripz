import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
const project=resolve(process.env.DRIPZ_TEST_PROJECT || process.cwd());
const source=resolve(import.meta.dirname,'../src');
const temp=mkdtempSync(join(tmpdir(),'dripz-coinflip-'));
process.on('exit',()=>rmSync(temp,{recursive:true,force:true}));
const strip=s=>stripTypeScriptTypes(s,{mode:'transform'});
const safetyFile=join(temp,'jackpotSafety.mjs'), coinFile=join(temp,'coinflip.mjs');
writeFileSync(safetyFile,strip(readFileSync(join(project,'src/lib/jackpotSafety.ts'),'utf8')));
writeFileSync(coinFile,strip(readFileSync(join(source,'lib/coinflipSafety.ts'),'utf8').replace('"./jackpotSafety"','"./jackpotSafety.mjs"')));
const safety=await import(pathToFileURL(safetyFile));
const cf=await import(pathToFileURL(coinFile));
test('decimal normalization and exact quick-add',()=>{
 assert.equal(safety.normalizeWagerInput('.01'),'0.01');
 assert.equal(cf.coinflipDraftAmount('.01'),10_000_000n);
 assert.equal(cf.addCoinflipAmount('0.000000001',.1),'0.100000001');
 assert.equal(cf.coinflipDraftAmount('1.'),1_000_000_000n);
});
test('malformed values never silently become another amount',()=>{
 for(const x of ['-1','1e2','abc','1.2.3','1,000','0.0000000001','1 2','18446744073.709551616','.'])assert.throws(()=>cf.coinflipDraftAmount(x));
 assert.throws(()=>cf.addCoinflipAmount('1e2',.1));
});
test('expired games, own games and locked games cannot be joined',()=>{
 const base={status:'PENDING',creator:'A',deadlineMs:2000};
 assert.equal(cf.canJoinCoinflip(base,'B',1999),true);
 for(const g of [base,{...base,joiner:'C'},{...base,status:'LOCKED'},{...base,deadlineMs:0}])assert.equal(cf.canJoinCoinflip(g,'A',1999),false);
 assert.equal(cf.canJoinCoinflip(base,'B',2000),false);
 assert.equal(cf.canJoinCoinflip({...base,joiner:'C'},'B',1999),false);
 assert.equal(cf.coinflipStatus(0,undefined,2000,2000),'EXPIRED');
 assert.equal(cf.coinflipStatus(1,'B',2000,3000),'LOCKED');
 assert.equal(cf.coinflipStatus(2,'B',2000,3000),'FINALIZED');
 assert.equal(cf.coinflipStatus(3,undefined,2000,3000),'CANCELLED');
 assert.equal(cf.coinflipDeadlineMs(2n),2000);
 assert.equal(cf.coinflipDeadlineMs(1n<<63n),0);
});
test('wallet, connection, network, unmount isolation',()=>{
 const expected={wallet:'A',connection:{},network:'mainnet-beta'};
 assert.equal(cf.currentSession(expected,{...expected},true),true);
 for(const changed of [{wallet:'B'},{connection:{}},{network:'wrong-cluster'}])assert.equal(cf.currentSession(expected,{...expected,...changed},true),false);
 assert.equal(cf.currentSession(expected,expected,false),false);
 assert.equal(cf.isWalletCancellation({code:4001}),true);
 assert.equal(cf.isWalletCancellation(new Error('RPC unavailable')),false);
});
// Use the actual builders (not copied logic). Stub only network/program/transaction interfaces.
const actions=readFileSync(join(source,'solana/actions.ts'),'utf8');
const multiline=actions.slice(actions.indexOf('export async function getLiveCoinflip'),actions.indexOf('export type RoundRow='));
const names=['buildFlip','buildEnter','buildClaim','buildCancelFlip'];
const selected=names.map(n=>actions.split('\n').find(line=>line.startsWith('export async function '+n+'('))).join('\n');
const code=strip(multiline+'\n'+selected).replaceAll('export async function','async function');
function harness(){
 const key=s=>({id:s,equals:o=>o?.id===s,toBase58:()=>s,toBuffer:()=>Buffer.from(s)});
 const wallet=key('maker'),other=key('joiner'),round=key('round'),calls=[];
 const config={minBet:1_000_000n,maxBet:100_000_000_000n,paused:false,pausedMask:0,activeJackpot:round};
 const row={kind:0,creator:wallet,nonce:0n,state:0,deadline:20n,wager:10_000_000n,minBet:config.minBet,maxBet:config.maxBet,entries:[{wallet,claimed:false}],winner:other};
 const c={getBalance:async()=>{calls.push('balance');return 200_000_000_000},getAccountInfo:async()=>row};
 const ix=name=>(...args)=>({accountsStrict:accounts=>({remainingAccounts:()=>({instruction:async()=>{calls.push(name);return {name,args,accounts}}}),instruction:async()=>{calls.push(name);return {name,args,accounts}}})});
 class Transaction {add(i){this.ix=i;return this;}}
 const deps={assertMainnet:async()=>{},checked:async()=>({games:{methods:{createFlip:ix('create'),enter:ix('enter'),cancelOpen:ix('cancel'),claim:ix('claim')}}}),account:async()=>row,roundKey:()=>round,gamesConfig:async()=>config,asBig:BigInt,assertWagerBounds:safety.assertWagerBounds,nonce:async()=>{calls.push('nonce');return{key:key('nonce'),n:0n}},Transaction,bn:n=>n,seed:()=>[],cfg:()=>key('config'),GAMES:key('games'),priceKey:()=>key('price'),sys:key('sys'),wagerReferralAccounts:()=>({}),claimReferralAccounts:()=>({}),nowSec:()=>10,decode:(_p,_n,data)=>data,pda:()=>key('pda'),getRound:async()=>row};
 const f=Function(...Object.keys(deps),code+'\nreturn {'+names.join(',')+',getLiveCoinflip}')( ...Object.values(deps));
 return {f,config,c,row,wallet,other,round,calls,key};
}
test('create uses current contract limits before balance, nonce or instruction',async()=>{
 const h=harness(),{f,c,wallet,config,calls}=h;
 await assert.rejects(f.buildFlip(c,wallet,10_000n,0,2_000_000n),/Minimum bet is 0.001 SOL/);
 await assert.rejects(f.buildFlip(c,wallet,500_000_000_000n,0,2_000_000n),/Maximum bet is 100 SOL/);
 assert.deepEqual(calls,[]);
 config.minBet=20_000_000n;
 await assert.rejects(f.buildFlip(c,wallet,10_000_000n,0,2_000_000n),/Minimum bet is 0.02 SOL/);
 config.paused=true;
 await assert.rejects(f.buildFlip(c,wallet,20_000_000n,0,2_000_000n),/unavailable/);
 config.paused=false;
 await assert.rejects(f.buildFlip(c,wallet,20_000_000n,2,2_000_000n),/Invalid Coinflip side/);
 assert.deepEqual(calls,[]);
 c.getBalance=async()=>1;
 await assert.rejects(f.buildFlip(c,wallet,20_000_000n,1,2_000_000n),/Insufficient/);
 assert.deepEqual(calls,[]);
 c.getBalance=async()=>1_000_000_000;
 assert.equal((await f.buildFlip(c,wallet,20_000_000n,1,2_000_000n)).ix.name,'create');
 assert.deepEqual(calls,['nonce','create']);
});
test('join validates actual live round, opponent, amount, deadline and reserve',async()=>{
 const {f,c,row,wallet,other,round,calls,key}=harness();
 await assert.rejects(f.buildEnter(c,wallet,round,row.wager,0,0n),/no longer joinable/);
 await assert.rejects(f.buildEnter(c,other,round,row.wager+1n,0,0n),/no longer joinable/);
 row.deadline=10n;
 await assert.rejects(f.buildEnter(c,other,round,row.wager,0,0n),/Betting has closed/);
 row.deadline=20n;row.entries.push({wallet:other,claimed:false});
 await assert.rejects(f.buildEnter(c,other,round,row.wager,0,0n),/no longer joinable/);
 row.entries.pop();
 await assert.rejects(f.getLiveCoinflip(c,key('wrong')),/Invalid Coinflip round/);
 assert.deepEqual(calls,[]);
 assert.equal((await f.buildEnter(c,other,round,row.wager,0,0n)).ix.name,'enter');
});
test('cancellation and claim cannot be cross-wallet or cross-kind',async()=>{
 const {f,c,row,wallet,other,round,calls}=harness();
 await assert.rejects(f.buildCancelFlip(c,other,round),/Only the creator/);
 row.entries.push({wallet:other,claimed:false});
 await assert.rejects(f.buildCancelFlip(c,wallet,round),/unmatched/);
 row.entries.pop();
 assert.equal((await f.buildCancelFlip(c,wallet,round)).ix.name,'cancel');
 row.state=3;
 await assert.rejects(f.buildClaim(c,other,round,0),/No unclaimed payout/);
 await assert.rejects(f.buildClaim(c,wallet,round,1),/No unclaimed payout/);
 assert.equal((await f.buildClaim(c,wallet,round,0)).ix.name,'claim');
 row.entries[0].claimed=true;
 await assert.rejects(f.buildClaim(c,wallet,round,0),/No unclaimed payout/);
 assert.deepEqual(calls,['cancel','claim']);
});
test('page integrates shared guard and verified replay, no cache of winners in browser storage',()=>{
 const p=readFileSync(join(source,'pages/coinflip.tsx'),'utf8');
 assert.match(p,/actionLock\.current=true;[\s\S]*?setModalWorking\(true\)/);
 assert.match(p,/checkWallet\(\);return sendTransaction/);
 assert.match(p,/fetchGame\(id,true\)/);
 assert.match(p,/const r=replayFromGame\(g\)/);
 assert.match(p,/modalAction!=="replay"/);
 assert.match(p,/\{pendingReview\}/);
 assert.doesNotMatch(p,/localStorage\.|api\.coingecko\.com|Resolve Timeout/);
});
