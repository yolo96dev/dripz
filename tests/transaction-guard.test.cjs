// Run from an installed frontend: node --test tests/transaction-guard.test.cjs
const {test}=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const path=require('node:path');
const ts=require('typescript');
const src=fs.readFileSync(path.join(__dirname,'../src/solana/transactionGuard.ts'),'utf8').replaceAll('import.meta.env','({})');
const compiled=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;
const mod={exports:{}};const games={equals:v=>v==='games',toBase58:()=>'games'};
const state={enabled:true,chain:true,playAllowed:true,storage:true,locked:false,pending:null};
class Uncertain extends Error{constructor(signature){super(signature?'Transaction submitted, but confirmation is not yet known. Check transaction status before retrying.':'Wallet submission status is unknown. Check wallet history before retrying.');}}
const recovery={acquireSubmission:()=>()=>{},clearSubmission:()=>{state.pending=null;},markSubmission:(w,s)=>{state.pending={signature:s};return state.storage;},SubmissionUncertainError:Uncertain,WalletContextChangedError:class extends Error{}};
const webLocks={request:async(name,opts,fn)=>fn(state.locked?null:{})};
vm.runInNewContext(compiled,{module:mod,exports:mod.exports,require:n=>n==='buffer'?require(n):n==='@solana/web3.js'?{SYSVAR_CLOCK_PUBKEY:'clock',VersionedTransaction:class{constructor(message){this.message=message}}}:n==='./client'?{GAMES:games,assertMainnet:async()=>{if(!state.chain)throw Error('wrong cluster')},getPrograms:()=>({games:{}}),decode:()=>({state:0,deadline:2000n}),asBig:BigInt}:n==='./deployment'?{assertTransactionsEnabled:()=>{if(!state.enabled)throw Error('disabled')},dailyCaseEnabled:true}:n==='./responsiblePlayGuard'?{readPlayRequest:()=>null,requireResponsiblePlay:async()=>{if(!state.playAllowed)throw Error('restricted')}}:n==='./submissionRecovery'?recovery:n==='../lib/jackpotSafety'?{confirmedStatus:s=>!s||!['confirmed','finalized'].includes(s.confirmationStatus)?'unknown':s.err?'failed':'confirmed'}:require(n),console:{info(){},error(){},warn(){}},navigator:{locks:webLocks},performance,Error});
const wallet={toBase58:()=>'wallet'},sig='1'.repeat(88);
const {readPriceHealth,checkApprovalWindow,describeFailure,guardedSend}=mod.exports;
function fixture(age=10){const data=Buffer.alloc(134);Buffer.from('22f123639d7ef4cd','hex').copy(data);data[40]=1;Buffer.from('ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d','hex').copy(data,41);data.writeBigInt64LE(5700000000n,73);data.writeBigUInt64LE(1000000n,81);data.writeInt32LE(-8,89);data.writeBigInt64LE(1000n-BigInt(age),93);const clock=Buffer.alloc(40);clock.writeBigInt64LE(1000n,32);return [{owner:{toBase58:()=> 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ'},data},{data:clock}]}
test('fresh verified price',()=>assert.equal(readPriceHealth(...fixture()).age,10n));
test('wrong owner',()=>{const a=fixture();a[0].owner={toBase58:()=> 'wrong'};assert.throws(()=>readPriceHealth(...a),/wrong receiver/)});
test('partial verification',()=>{const a=fixture();a[0].data[40]=0;assert.throws(()=>readPriceHealth(...a),/not fully verified/)});
test('wrong feed',()=>{const a=fixture();a[0].data[41]=0;assert.throws(()=>readPriceHealth(...a),/not SOL\/USD/)});
test('confidence boundary',()=>{const a=fixture();a[0].data.writeBigUInt64LE(114000000n,81);assert.equal(readPriceHealth(...a).conf,114000000n);a[0].data.writeBigUInt64LE(114000001n,81);assert.throws(()=>readPriceHealth(...a),/confidence/)});
test('future price',()=>assert.throws(()=>readPriceHealth(...fixture(-1)),/ahead/));
test('approval headroom and contract staleness',()=>{checkApprovalWindow(58n);assert.throws(()=>checkApprovalWindow(59n),/approaching expiry/);assert.throws(()=>checkApprovalWindow(61n),/stale/)});
test('round deadline headroom',()=>{checkApprovalWindow(0n,1009n,1000n);assert.throws(()=>checkApprovalWindow(0n,1008n,1000n),/closing/)});
test('anchor error translation',()=>assert.match(describeFailure({},['Error Code: Timing. Error Message: Wrong phase or deadline']),/Betting closed/));
function mocks(simError=null){const tx={instructions:[],compileMessage:()=>({})};const c={getLatestBlockhashAndContext:async()=>({context:{slot:10},value:{blockhash:'hash',lastValidBlockHeight:100}}),simulateTransaction:async()=>({context:{slot:11},value:{err:simError,logs:[],unitsConsumed:10}}),confirmTransaction:async()=>({value:{err:null}})};return {c,tx}}
test('precheck failure never invokes wallet',async()=>{const {c,tx}=mocks({InstructionError:[0,'InvalidArgument']});let sent=0;await assert.rejects(guardedSend(c,wallet,tx,async()=>{sent++;return sig}));assert.equal(sent,0)});
test('successful simulation submits exactly once with preflight enabled',async()=>{const {c,tx}=mocks();let sent=0;assert.equal(await guardedSend(c,wallet,tx,async(t,conn,opts)=>{sent++;assert.equal(opts.skipPreflight,false);assert.equal(opts.minContextSlot,11);return sig}),sig);assert.equal(sent,1)});
test('wallet failure diagnosed but never resubmitted',async()=>{const {c,tx}=mocks();let sent=0,sim=0;const original=c.simulateTransaction;c.simulateTransaction=async(...args)=>{sim++;return original(...args)};await assert.rejects(guardedSend(c,wallet,tx,async()=>{sent++;throw Error('Unexpected error')}),/Check wallet history/);assert.equal(sent,1);assert.equal(sim,1)});
test('confirmation timeout preserves unknown outcome',async()=>{const {c,tx}=mocks();c.confirmTransaction=async()=>{throw Error('timeout')};c.getSignatureStatuses=async()=>({value:[null]});await assert.rejects(guardedSend(c,wallet,tx,async()=> sig),/confirmation is not yet known/)});

test('disabled launch, wrong cluster, restriction, failed storage or cross-tab lock never opens wallet',async()=>{
 for(const [key,val] of [['enabled',false],['chain',false],['playAllowed',false],['storage',false],['locked',true]]){
   const {c,tx}=mocks();let sent=0;const previous=state[key];state[key]=val;
   try{await assert.rejects(guardedSend(c,wallet,tx,async()=>{sent++;return sig}));assert.equal(sent,0);}finally{state[key]=previous;}
 }
});
test('wallet rejection clears intent; timeout retains known transaction signature',async()=>{
 const {c,tx}=mocks();await assert.rejects(guardedSend(c,wallet,tx,async()=>{throw Object.assign(Error('User rejected'),{code:4001})}));assert.equal(state.pending,null);
 c.confirmTransaction=async()=>{throw Error('timeout')};c.getSignatureStatuses=async()=>({value:[null]});
 await assert.rejects(guardedSend(c,wallet,tx,async()=>sig));assert.equal(state.pending.signature,sig);
});
