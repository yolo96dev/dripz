import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign,verify,createPublicKey} from 'node:crypto';
import {parseResponseHints,retrieveResponseTransactions,auditOracleAcceptance,archivedResultScope} from '../src/lib/oracleEvidence.ts';
const program='ORAO-program',configuration='ORAO-config',request='ORAO-request';
const disc=x=>createHash('sha256').update(x).digest().subarray(0,8);
const fulfill=disc('global:fulfill_v2'),response=disc('event:Response');
const seed=Buffer.alloc(32,17);
const signatureId=i=>String(i+2).repeat(88);
function fixture(){
  const keys=new Map(),hints=[],rows=[],responses=[],xor=Buffer.alloc(64);
  for(let i=0;i<3;i++){
    const {privateKey,publicKey}=generateKeyPairSync('ed25519');
    const raw=publicKey.export({type:'spki',format:'der'}).subarray(-32),sig=sign(null,seed,privateKey),authority=raw.toString('hex');
    keys.set(authority,raw);for(let j=0;j<64;j++)xor[j]^=sig[j];
    const id=signatureId(i),slot=10000+i,event=Buffer.concat([response,seed,raw,sig]);
    hints.push({transaction:id,slot,publicKeyHex:authority,signatureHex:sig.toString('hex')});
    responses.push({transaction:id,slot,authority,signatureHex:sig.toString('hex')});
    rows.push({signature:id,tx:{slot,transaction:{signatures:[id],message:{accountKeys:[program,configuration,request],instructions:[{programId:program,accounts:['payer','Sysvar1nstructions1111111111111111111111111',configuration,request,'client','11111111111111111111111111111111'],data:fulfill.toString('hex')}]}},meta:{err:null,innerInstructions:[],logMessages:[`Program ${program} invoke [1]`,`Program data: ${event.toString('base64')}`,`Program ${program} success`]}}});
  }
  const signaturesMatch=responses.every(r=>verify(null,seed,createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),keys.get(r.authority)]),format:'der',type:'spki'}),Buffer.from(r.signatureHex,'hex')));
  const opts={rows,responses,signaturesMatch,program,configuration,request,seed,fulfillDiscriminator:fulfill,responseDiscriminator:response,decodeInstruction:async ix=>Buffer.from(ix.data,'hex'),events:tx=>tx.meta.logMessages.filter(l=>l.startsWith('Program data: ')).map(l=>Buffer.from(l.slice(14),'base64')),authorityBytes:a=>keys.get(a),hexBytes:h=>Buffer.from(h,'hex')};
  return {opts,hints,rows,xor};
}
test('old archive resolves exact finalized transaction IDs, independent of recent history',async()=>{
  const {opts,hints,rows}=fixture();let calls=0;
  const parsed=parseResponseHints(hints);assert.ok(parsed);
  const resolved=await retrieveResponseTransactions(parsed,async id=>{calls++;return rows.find(r=>r.signature===id)?.tx;});
  assert.equal(calls,3);assert.equal(resolved.length,3);
  assert.equal((await auditOracleAcceptance({...opts,rows:resolved})).status,'match');
});
test('archive metadata is not a substitute for finalized RPC; missing, failed, wrong slot or wrong ID rejected',async()=>{
  const {hints,rows}=fixture();const parsed=parseResponseHints(hints);
  for(const change of [()=>null,t=>({...t,slot:t.slot+1}),t=>({...t,meta:{...t.meta,err:{InstructionError:[0,'error']}}}),t=>({...t,transaction:{...t.transaction,signatures:[signatureId(5)]}})]){
    assert.equal(await retrieveResponseTransactions(parsed,async id=>change(rows.find(r=>r.signature===id).tx)),null);
  }
});
test('malformed or duplicate response hints cannot select arbitrary RPC targets',()=>{
  const {hints}=fixture();assert.equal(parseResponseHints([...hints,hints[0]]),null);
  assert.equal(parseResponseHints([{...hints[0],transaction:'https://example.com'}]),null);
  assert.equal(parseResponseHints([{...hints[0],slot:-1}]),null);
  assert.equal(parseResponseHints(Array(11).fill(hints[0])),null);
});
test('wrong configuration, request, discriminator, missing or ambiguous log/fulfill cannot pass',async()=>{
  const changes=[
    t=>t.transaction.message.instructions[0].accounts[2]='wrong',
    t=>t.transaction.message.instructions[0].accounts[3]='wrong',
    t=>t.transaction.message.instructions[0].data='0000000000000000',
    t=>t.meta.logMessages.splice(1,1),
    t=>t.meta.logMessages.push('Log truncated'),
    t=>t.meta.innerInstructions.push({instructions:[{programId:program}]}),
    t=>t.transaction.message.instructions.push(t.transaction.message.instructions[0]),
    t=>t.meta.logMessages.splice(2,0,t.meta.logMessages[1]),
  ];
  for(const change of changes){const {opts,rows}=fixture();change(rows[0].tx);assert.equal((await auditOracleAcceptance(opts)).status,'unavailable');}
});
test('no verified signatures or wrong seed cannot pass',async()=>{
  const {opts}=fixture();assert.equal((await auditOracleAcceptance({...opts,signaturesMatch:false})).status,'unavailable');assert.equal((await auditOracleAcceptance({...opts,seed:Buffer.alloc(32,99)})).status,'unavailable');
});
test('scoped archive headline never changes unavailable check or masks any mismatch',()=>{
  const checks=['Authenticated archive commitment','Retained oracle signatures','Retained oracle authorization','Independent oracle signatures','Finalized oracle program acceptance'].map(label=>({label,status:'match'}));
  checks.push({label:'Historical oracle authorization',status:'unavailable'});
  assert.equal(archivedResultScope(checks),true);assert.equal(checks.at(-1).status,'unavailable');
  assert.equal(archivedResultScope([...checks,{label:'Payout transfer',status:'unavailable'}]),false);
  assert.equal(archivedResultScope([...checks,{label:'Winner',status:'mismatch'}]),false);
  assert.equal(archivedResultScope(checks.filter(c=>c.label!=='Finalized oracle program acceptance')),false);
});
