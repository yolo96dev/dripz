/** Finalized transaction evidence, not a historical authority account-state proof. */
export type ResponseHint = { transaction:string; slot:number; publicKeyHex:string; signatureHex:string };
export type ResponseEvidence = { transaction:string; slot:number; authority:string; signatureHex:string };
export type Acceptance = {status:"match"|"mismatch"|"unavailable"; detail:string; evidence:unknown};
export type EvidenceRow = {signature:string;tx:any};
const address = (v:any):string => String(v?.pubkey ?? v);
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const pubKey = /^[0-9a-f]{64}$/;
const sigHex = /^[0-9a-f]{128}$/;
const instructionSysvar = "Sysvar1nstructions1111111111111111111111111";
const bytesEqual = (a:Uint8Array,b:Uint8Array) => a.length===b.length&&a.every((v,i)=>v===b[i]);

/** Immutable archive IDs are lookup hints; never treat archived metadata as live RPC. */
export function parseResponseHints(value:unknown):ResponseHint[]|null {
  if(!Array.isArray(value)||value.length<1||value.length>10)return null;
  const keys=new Set<string>(), slots=new Map<string,number>();
  const result:ResponseHint[]=[];
  for(const h of value){
    if(!h||typeof h!=="object"||typeof h.transaction!=="string"||!signature.test(h.transaction)||!Number.isSafeInteger(h.slot)||h.slot<0||typeof h.publicKeyHex!=="string"||!pubKey.test(h.publicKeyHex)||typeof h.signatureHex!=="string"||!sigHex.test(h.signatureHex)||keys.has(h.publicKeyHex))return null;
    if(slots.has(h.transaction)&&slots.get(h.transaction)!==h.slot)return null;
    keys.add(h.publicKeyHex);slots.set(h.transaction,h.slot);
    result.push({transaction:h.transaction,slot:h.slot,publicKeyHex:h.publicKeyHex,signatureHex:h.signatureHex});
  }
  return result;
}
export async function retrieveResponseTransactions(hints:ResponseHint[],fetchFinalized:(signature:string)=>Promise<any>):Promise<EvidenceRow[]|null>{
  const ids=[...new Map(hints.map(h=>[h.transaction,h.slot])).entries()];
  const rows:EvidenceRow[]=[];
  for(let i=0;i<ids.length;i+=4){
    const group=ids.slice(i,i+4);
    const found=await Promise.allSettled(group.map(async([id,slot])=>{
      const tx=await fetchFinalized(id);
      if(!tx?.meta||tx.meta.err!==null||tx.slot!==slot||tx.transaction?.signatures?.[0]!==id)return null;
      return {signature:id,tx};
    }));
    for(const f of found){if(f.status!=="fulfilled"||!f.value)return null;rows.push(f.value);}
  }
  return rows;
}

/** Independently validate exact finalized successful fulfillment instructions and
 * ORAO response logs for all already-cryptographically-verified response signers.
 * This confirms program acceptance, conditional on RPC and deployed program behavior.
 * It does not establish the historic authority vector or audit deployed bytecode. */
export async function auditOracleAcceptance(opts:{
  rows:EvidenceRow[]; responses:ResponseEvidence[]; signaturesMatch:boolean;
  program:string; configuration:string; request:string; seed:Uint8Array;
  fulfillDiscriminator:Uint8Array; responseDiscriminator:Uint8Array;
  decodeInstruction:(ix:any)=>Promise<Uint8Array|null>;
  events:(tx:any)=>Uint8Array[];
  authorityBytes:(address:string)=>Uint8Array;
  hexBytes:(hex:string)=>Uint8Array;
}):Promise<Acceptance>{
  const unavailable=(detail:string):Acceptance=>({status:"unavailable",detail,evidence:null});
  if(!opts.signaturesMatch||opts.responses.length<1||opts.responses.length>10||opts.seed.length!==32)return unavailable("A complete verified oracle signature set is required.");
  const unique=new Set(opts.responses.map(r=>r.authority));
  if(unique.size!==opts.responses.length)return {status:"mismatch",detail:"Duplicate oracle signer.",evidence:null};
  // Require an unambiguous supported top-level fulfill_v2 invocation for each transaction.
  // Inner ORAO invocations or multiple ORAO instructions are intentionally unavailable.
  const checked=new Set<string>();
  try{
    for(const r of opts.responses){
      const row=opts.rows.find(x=>x.signature===r.transaction),tx=row?.tx;
      if(!tx?.meta||tx.meta.err!==null||tx.slot!==r.slot||tx.transaction?.signatures?.[0]!==r.transaction||!Array.isArray(tx.meta.innerInstructions)||!Array.isArray(tx.meta.logMessages)||tx.meta.logMessages.some((l:any)=>typeof l!=="string"||/log truncated/i.test(l)))return unavailable("Finalized fulfillment transaction metadata unavailable.");
      if(!checked.has(r.transaction)){
        const outer=tx.transaction?.message?.instructions,inner=tx.meta.innerInstructions.flatMap((x:any)=>x.instructions??[]);
        if(!Array.isArray(outer)||inner.some((ix:any)=>address(ix.programId)===opts.program))return unavailable("Unsupported nested oracle invocation.");
        const oracles=outer.filter((ix:any)=>address(ix.programId)===opts.program);
        if(oracles.length!==1)return unavailable("Oracle fulfillment instruction was not uniquely identified.");
        const ix=oracles[0],a=Array.isArray(ix.accounts)?ix.accounts.map(address):[],data=await opts.decodeInstruction(ix);
        if(!data||!bytesEqual(data,opts.fulfillDiscriminator)||a.length!==6||a[1]!==instructionSysvar||a[2]!==opts.configuration||a[3]!==opts.request||a[5]!=="11111111111111111111111111111111")return unavailable("Unsupported or mismatched oracle fulfillment instruction.");
        const keys=(tx.transaction?.message?.accountKeys??[]).map(address);
        if(!keys.includes(opts.configuration)||!keys.includes(opts.request)||!keys.includes(opts.program))return unavailable("Finalized transaction does not bind the oracle request and configuration.");
        const invocations=tx.meta.logMessages.filter((l:string)=>l===`Program ${opts.program} invoke [1]`);
        if(invocations.length!==1)return unavailable("Oracle invocation logs are ambiguous.");
        checked.add(r.transaction);
      }
      const authority=opts.authorityBytes(r.authority),sig=opts.hexBytes(r.signatureHex);
      if(authority.length!==32||sig.length!==64)return unavailable("Malformed response evidence.");
      const events=opts.events(tx).filter(b=>b.length===136&&bytesEqual(b.subarray(0,8),opts.responseDiscriminator)&&bytesEqual(b.subarray(8,40),opts.seed)&&bytesEqual(b.subarray(40,72),authority)&&bytesEqual(b.subarray(72),sig));
      if(events.length!==1)return unavailable("Finalized response event is missing or ambiguous.");
    }
    return {status:"match",detail:"The verified responses were accepted by the oracle program in finalized transactions for this request. Historical authority membership and quorum reconstruction are separate; deployed program bytecode was not audited.",evidence:{transactionCount:checked.size,responseCount:opts.responses.length}};
  }catch{return unavailable("Finalized oracle acceptance evidence could not be checked.");}
}

export function archivedResultScope(checks:readonly {label:string;status:string}[]):boolean{
  // This changes wording only, never the evidence count or the status of a check.
  const matches=(label:string)=>checks.some(c=>c.label===label&&c.status==="match");
  const unavailable=checks.filter(c=>c.status==="unavailable");
  return !checks.some(c=>c.status==="mismatch")&&unavailable.length===1&&unavailable[0].label==="Historical oracle authorization"&&["Authenticated archive commitment","Retained oracle signatures","Retained oracle authorization","Independent oracle signatures","Finalized oracle program acceptance"].every(matches);
}
