const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
// Mock only transport and public-key representation. Test actual ticket/result algorithms.
class Key { constructor(value){this.bytes=Buffer.isBuffer(value)?Buffer.from(value):Buffer.from(value,'hex');} toBase58(){return this.bytes.toString('hex');} equals(o){return this.toBase58()===o.toBase58();} }
const GAMES=new Key(Buffer.alloc(32,7)), EMPTY=new Key(Buffer.alloc(32));
const creator=new Key(Buffer.alloc(32,8)), a=new Key(Buffer.alloc(32,1)), b=new Key(Buffer.alloc(32,2));
function load(name,imports,env={VITE_DRIPZ_PYTH_PRICE_ACCOUNT:""}){const src=fs.readFileSync(path.join(__dirname,'../src/lib',name+'.ts'),'utf8').replaceAll('import.meta.env','('+JSON.stringify(env)+')');const js=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;const m={exports:{}};new Function('require','module','exports',js)(key=>imports[key]??(key==='@/solana/liveRead'?require('../src/solana/liveRead.ts'):key==='@/solana/archive'?{readArchivedJackpot:async()=>null}:key==='@/solana/archive-format.mjs'?require('../src/solana/archive-format.mjs'):key==='@/solana/referrals'?{wagerReferralAccounts:()=>({})}:key.startsWith('./')?load(key.slice(2),imports,env):require(key)),m,m.exports);return m.exports;}
const t=load('jackpotTickets',{'@solana/web3.js':{PublicKey:Key},'@/solana/client':{GAMES}});
const r=load('jackpotResults',{});
const adapter=load('jackpotSolana',{'@solana/web3.js':{PublicKey:Key},'@/solana/client':{GAMES,EMPTY,asBig:v=>BigInt(v.toString())},'@/solana/actions':{},'./jackpotTickets':t});
function event(wallet,amount,num,entropy){const raw=Buffer.alloc(182);crypto.createHash('sha256').update('event:Entered').digest().copy(raw,0,0,8);creator.bytes.copy(raw,8);raw.writeBigUInt64LE(3n,40);wallet.bytes.copy(raw,48);raw.writeBigUInt64LE(BigInt(amount),80);Buffer.alloc(32,num).copy(raw,116);Buffer.alloc(32,entropy).copy(raw,148);raw.writeUInt16LE(num,180);return `Program data: ${raw.toString('base64')}`;}
const logs=(...events)=>[`Program ${GAMES.toBase58()} invoke [1]`,...events,`Program ${GAMES.toBase58()} success`];
const entries=[{wallet:a,amount:30n},{wallet:b,amount:70n}];
const round={version:5,kind:1,creator,nonce:3n,betCount:3,pot:100n,entries,entropy:Buffer.alloc(32,3)};
const decoded=t.decodeLogs(logs(event(a,10,1,1),event(b,70,2,2),event(a,20,3,3)),creator,3n);
const aggregate=entries.map((e,i)=>({round_id:'4',index:String(i),player:e.wallet.toBase58(),amount_lamports:String(e.amount),aggregate:true}));
const now=Date.parse('2026-12-05T18:00:00Z');
const result={id:'4',status:'SETTLED',winner:a.toBase58(),ticket:'11',total_pot_lamports:'100',prize_lamports:'95',settled_at_ms:String(now-1000),wallet_totals:aggregate};
test('decode all three real-layout events, including repeat wallet',()=>{assert.equal(decoded.length,3);assert.equal(decoded[2].amount_lamports,'20');assert.equal(decoded[2].client_seed_hex,'03'.repeat(32));assert.equal(decoded[2].index,'2');});
test('ignore incorrect round and foreign program logs',()=>{assert.equal(t.decodeLogs(logs(event(a,10,1,1)),creator,4n).length,0);assert.equal(t.decodeLogs([`Program ${b.toBase58()} invoke [1]`,event(a,10,1,1),`Program ${b.toBase58()} success`],creator,3n).length,0);});
test('reconcile complete ticket history against on-chain totals and final entropy',()=>{assert.deepEqual(t.validateTickets([decoded[2],decoded[0],decoded[1]],round),decoded);assert.equal(t.validateTickets(decoded.slice(0,2),round),null);assert.equal(t.validateTickets([...decoded.slice(0,2),{...decoded[2],amount_lamports:'19'}],round),null);assert.equal(t.validateTickets([...decoded.slice(0,2),{...decoded[2],entropy_hex:'00'.repeat(32)}],round),null);});
test('draw offset inside repeated wallet selects correct derived ticket',()=>{assert.equal(r.winningTicket(result,decoded).index,'2');assert.equal(r.winningTicket({...result,ticket:'0'},decoded).index,'0');assert.equal(r.winningTicket({...result,ticket:'30',winner:b.toBase58()},decoded).index,'1');assert.equal(r.winningTicket({...result,ticket:'30'},decoded),undefined);});
test('aggregate fallback does not invent individual ticket',()=>{assert.equal(r.winningTicket(result,aggregate).aggregate,true);});
test('Degen uses aggregate wallet odds and accepts settled pending payouts',()=>{assert.equal(r.dailyRecord([result],now,'America/New_York').chancePct,30);assert.equal(r.dailyRecord([{...result,status:'CANCELLED'}],now,'America/New_York'),null);});
test('Degen compares precise shares, ignores yesterday and future rounds',()=>{const small={...result,id:'5',total_pot_lamports:'1000000',wallet_totals:[{...aggregate[0],amount_lamports:'1'}]};const smaller={...small,id:'6',total_pot_lamports:'1000001'};assert.equal(r.dailyRecord([result,small,smaller,{...smaller,id:'7',settled_at_ms:String(now-86400000)},{...smaller,id:'8',settled_at_ms:String(now+1)}],now,'America/New_York').roundId,'6');});
test('Degen resets on configured midnight',()=>{const at=Date.parse('2026-12-05T04:59:59Z');assert.equal(r.dailyRecord([{...result,settled_at_ms:String(at)}],at+2000,'America/New_York'),null);});
test('adapter exposes resolved winner before claim, hides randomness while open/locked',()=>{const base={...round,state:2,deadline:100n,jpDuration:60n,minBet:1n,maxBet:500n,feeRates:[230,50,100,20,50],house:a,settledAt:100n,requestSlot:1n,seed:Buffer.alloc(32,4),randomness:Buffer.alloc(64,5),ticket:11n,winner:a,prize:95n,housePaid:1n,devPending:0n,spinPaid:1n,weeklyPaid:1n,airdropPaid:1n,progressiveContribution:1n};let v=adapter.jackpotRoundView(base,GAMES);assert.equal(v.status,'SETTLED');assert.equal(v.paid,false);assert.equal(v.winner,a.toBase58());assert.equal(v.entries_count,'3');assert.equal(v.wallet_totals[0].aggregate,true);assert.equal(adapter.jackpotRoundView({...base,state:1},GAMES).randomness_hex,undefined);assert.equal(adapter.jackpotRoundView({...base,state:0,requestSlot:0n},GAMES).request_seed_hex,undefined);v=adapter.jackpotRoundView({...base,entries:[{...entries[0],claimed:true},entries[1]]},GAMES);assert.equal(v.status,'PAID');});
const anim=load('jackpotAnimation',{});
test('carry idle position keeps partial visible tile instead of returning to zero',()=>{assert.deepEqual(anim.carryReelOffset(-2435,160),{index:15,offset:-35});assert.deepEqual(anim.carryReelOffset(0,160),{index:0,offset:-0});});
test('visual reel stays bounded even with 500 real tickets and preserves confirmed winner',()=>{const tickets=Array.from({length:500},(_,i)=>({key:String(i),amount:i+1}));const winner=tickets[499],prefix=tickets.slice(100,107);const visual=anim.buildVisualReel(tickets,winner,prefix,7);assert.deepEqual(visual.items.slice(0,7),prefix);assert.equal(visual.items[visual.stop],winner);assert.ok(visual.items.length<=90);assert.equal(tickets.length,500);assert.ok(visual.items.length-visual.stop>=8);});
test('visual reel works with one source ticket and large viewports',()=>{const winner={key:'winning-ticket'};const v=anim.buildVisualReel([winner],winner,[],100);assert.equal(v.items[v.stop],winner);assert.ok(v.items.length<=91);});
const wait=i=>({key:`wait-${i}`,empty:true}),isWait=x=>!!x.empty;
const fill=(previous,incoming,index=0,count=3,capacity=8)=>anim.reconcileReelSlots(previous,incoming,capacity,index,count,wait,isWait);
test('new confirmed tickets fill visible waiting slots without relocating old tickets',()=>{const a={key:'a'},b={key:'b'},c={key:'c'};const initial=fill([],[],2);assert.equal(initial.length,8);const first=fill(initial,[a,b],2);assert.equal(first[3],a);assert.equal(first[4],b);const next=fill(first,[a,b,c],5);assert.equal(next[3],a);assert.equal(next[4],b);assert.equal(next[6],c);assert.equal(next.length,8);});
test('wrap around fills on-screen slots and updates amount without changing ticket location',()=>{const a={key:'a',amount:1},b={key:'b',amount:2};const first=fill([],[a],7);assert.equal(first[0],a);const changed={...a,amount:3};const next=fill(first,[changed,b],7);assert.equal(next[0],changed);assert.equal(next[1],b);});
test('full visual strip retains recent confirmed tickets without duplicate keys',()=>{const all=Array.from({length:20},(_,i)=>({key:String(i)}));const first=fill([],all.slice(0,8));const next=fill(first,all,4);assert.equal(next.length,8);assert.deepEqual(new Set(next.map(x=>x.key)),new Set(all.slice(-8).map(x=>x.key)));});
test('exact lamport boundaries match all five ticket colors',()=>{for(const [v,color] of [[0n,'gray'],[99_999_999n,'gray'],[100_000_000n,'purple'],[999_999_999n,'purple'],[1_000_000_000n,'pink'],[1_999_999_999n,'pink'],[2_000_000_000n,'red'],[9_999_999_999n,'red'],[10_000_000_000n,'gold'],[999_000_000_000n,'gold']])assert.equal(anim.ticketTier(String(v)),color);});
test('landing profiles vary but remain inside the same winning tile',()=>{const profiles=Array.from({length:100},(_,i)=>anim.landingProfile(String(i)));assert.equal(new Set(profiles.map(p=>p.easing)).size,3);assert.ok(profiles.some(p=>p.edgeFraction<0)&&profiles.some(p=>p.edgeFraction>0));assert.ok(profiles.every(p=>Math.abs(p.edgeFraction)<.5&&p.duration>=9000&&p.duration+anim.SNAP_MS<10500));});

test('confirmed event cache provides exact repeat tickets without RPC reads',()=>{const c={};t.recordJackpotLogs(c,GAMES,creator,3n,'test',logs(event(a,10,1,1),event(b,70,2,2),event(a,20,3,3)));assert.deepEqual(t.cachedJackpotTickets(c,GAMES,round),decoded);assert.equal(t.cachedJackpotTickets(c,GAMES,{...round,betCount:4}),null);});

test('known active jackpot builds from one fresh combined account read and retains deadline checks',async()=>{
  const key=creator,config=GAMES,price=b.toBase58();let combined=0,roundReads=0,instructions=0,displayReads=0;
  const fresh={...round,state:0,kind:1,deadline:99999n,minBet:1n,maxBet:500n,jpDuration:60n,feeRates:[230,50,100,20,50],house:a,requestSlot:0n,housePaid:0n,devPending:0n,spinPaid:0n,weeklyPaid:0n,airdropPaid:0n,progressiveContribution:0n};
  const g={activeJackpot:key,paused:false,pausedMask:0,nextJackpotNonce:4n};
  class Tx {add(i){this.instruction=i;return this;}}
  const sdk={games:{methods:{enter:(amount,seed)=>({accountsStrict:accounts=>({remainingAccounts:()=>({instruction:async()=>{instructions++;return {amount,seed,accounts};}})})})}}};
  const c={
    getMultipleAccountsInfoAndContext:async(keys,options)=>{
      displayReads++;
      assert.equal(options.commitment,'confirmed');
      if(displayReads===1){
        assert.deepEqual(keys,[config]);
        return {context:{slot:100},value:[g]};
      }
      assert.deepEqual(keys,[config,key]);
      assert.equal(options.minContextSlot,100);
      return {context:{slot:101},value:[g,fresh]};
    },
    getMultipleAccountsInfo:async(keys,commitment)=>{combined++;assert.deepEqual(keys,[key,config]);assert.equal(commitment,'confirmed');return [fresh,g];}};
  const j=load('jackpotSolana',{'@solana/web3.js':{PublicKey:Key,Transaction:Tx,SystemProgram:{programId:EMPTY}},'@/solana/client':{GAMES,EMPTY,asBig:v=>BigInt(v.toString()),decode:(p,name,info)=>info},'@/solana/actions':{gamesConfig:async()=>g,getRound:async()=>{roundReads++;return fresh;},checked:async()=>sdk,cfg:()=>config,roundKey:()=>key,bn:n=>n,seed:()=>Array(32).fill(1),nowSec:()=>100},'./jackpotTickets':t},{VITE_DRIPZ_PYTH_PRICE_ACCOUNT:price});
  await j.jackpotView(c,GAMES.toBase58(),'get_active_round');
  const tx=await j.buildJackpotTransaction(c,GAMES.toBase58(),a,'enter',{round_id:'4'},'10');
  assert.equal(tx.instruction.amount,10n);assert.equal(combined,1);assert.equal(roundReads,0);assert.equal(displayReads,2);assert.equal(instructions,1);
  fresh.deadline=100n;
  await assert.rejects(j.buildJackpotTransaction(c,GAMES.toBase58(),a,'enter',{round_id:'4'},'10'),/Betting has closed/);
  assert.equal(instructions,1);assert.equal(combined,2);
});
