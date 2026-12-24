import { useEffect, useRef, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { Link, useSearchParams } from 'react-router-dom';
import { PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js';
import { CORE, asBig, amount, decode, pda, le64 } from '@/solana/client';
import { checked, buildWeekClaim, buildAirdrop, sendChecked } from '@/solana/actions';
import { transactionsEnabled } from '@/solana/deployment';
import { pendingSubmission, submissionInFlight, checkPendingSubmission, WalletContextChangedError, SUBMISSION_EVENT } from '@/solana/submissionRecovery';
import Background from '@/assets/bg.png';
import '@/solana/panel.css';

type Claim = {id:bigint; eligible:boolean; message:string};
const validId=(v:string)=>/^\d{1,20}$/.test(v)&&BigInt(v)>0n&&BigInt(v)<2n**64n;

export default function RecoveryClaims({kind}:{kind:'weekly'|'airdrop'}){
  const {connection}=useConnection();
  const {publicKey,connected,sendTransaction}=useWallet();
  const wallet=connected?publicKey?.toBase58()??'':'';
  // Remount the entire session on wallet or claim type change; old responses cannot
  // authorize payment after switching wallets.
  return <ClaimSession key={kind+':'+wallet} kind={kind} wallet={wallet} connection={connection} sender={sendTransaction}/>;
}
function ClaimSession({kind,wallet,connection,sender}:{
  kind:'weekly'|'airdrop';wallet:string;connection:ReturnType<typeof useConnection>['connection'];sender:ReturnType<typeof useWallet>['sendTransaction'];
}){
  const [params]=useSearchParams();
  const [id,setId]=useState(params.get(kind==='weekly'?'week':'round')??'');
  const [result,setResult]=useState<Claim|null>(null);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [,changed]=useState(0);
  const scope=useRef({connection,wallet,sender});
  if(scope.current.connection!==connection||scope.current.wallet!==wallet||scope.current.sender!==sender)scope.current={connection,wallet,sender};
  const mounted=useRef(true),lock=useRef(false);
  useEffect(()=>{mounted.current=true;const update=()=>changed(x=>x+1);window.addEventListener(SUBMISSION_EVENT,update);window.addEventListener('storage',update);return()=>{mounted.current=false;window.removeEventListener(SUBMISSION_EVENT,update);window.removeEventListener('storage',update);};},[]);
  const pending=wallet?pendingSubmission(wallet):null;
  async function read(w:PublicKey,n:bigint):Promise<Claim>{
    const {core}=await checked(connection);
    if(kind==='weekly'){
      const key=pda(CORE,'week',le64(n));
      const info=await connection.getAccountInfo(key,'finalized');
      if(!info)return {id:n,eligible:false,message:'Week not found.'};
      const week=decode(core,'week',info);
      if(week.version!==3||asBig(week.id)!==n||!Array.isArray(week.leaders))throw Error('Unexpected weekly account.');
      if(!week.finalized)return {id:n,eligible:false,message:'Week is not finalized.'};
      const matches=week.leaders.filter((l:any)=>l.wallet.equals(w));
      if(matches.length!==1||matches[0].claimed!==false)return {id:n,eligible:false,message:'No unclaimed weekly reward for this wallet.'};
      const splits:bigint[]=week.splits.slice(0,week.leaders.length).map((v:number)=>BigInt(v));
      const budget=asBig(week.budget),denom=splits.reduce((s,x)=>s+x,0n),index=week.leaders.indexOf(matches[0]);
      if(budget<=0n||denom<=0n||splits.length!==week.leaders.length||splits.some(x=>x<0n))return {id:n,eligible:false,message:'No payable reward.'};
      const prize=index===splits.length-1?budget-splits.slice(0,index).reduce((s,x)=>s+budget*x/denom,0n):budget*splits[index]/denom;
      return {id:n,eligible:prize>0n,message:prize>0n?'Available reward: '+amount(prize,9)+' SOL':'No payable reward.'};
    }
    const round=pda(CORE,'airdrop',le64(n)),ticket=pda(CORE,'airdrop-ticket',round.toBuffer(),w.toBuffer());
    const [ri,ti,clock]=await connection.getMultipleAccountsInfo([round,ticket,SYSVAR_CLOCK_PUBKEY],'finalized');
    if(!ri||!ti)return {id:n,eligible:false,message:'No airdrop ticket for this wallet.'};
    const r=decode(core,'airdropRound',ri),t=decode(core,'airdropTicket',ti);
    if(asBig(r.id)!==n||!t.wallet.equals(w)||!t.round.equals(round)||!clock||clock.data.length<40)throw Error('Unexpected airdrop account.');
    const eligible=t.claimed===false&&asBig(t.weight)>0n&&asBig(r.weight)>0n&&asBig(r.pot)>asBig(r.paid)&&clock.data.readBigInt64LE(32)>=asBig(r.joinEnd);
    return {id:n,eligible,message:eligible?'Airdrop reward is available to claim.':'No unclaimed airdrop reward available yet.'};
  }
  async function run(claim:boolean){
    if(!wallet||!validId(id)||lock.current)return;
    const expected=scope.current, n=BigInt(id),w=new PublicKey(wallet);
    const current=()=>mounted.current&&scope.current===expected;
    lock.current=true;setBusy(true);setMessage('');setResult(null);
    try{
      const next=await read(w,n);
      if(!current())return;
      setResult(next);
      if(!claim||!next.eligible)return;
      if(!transactionsEnabled||pendingSubmission(wallet)||submissionInFlight(wallet))throw Error('Wallet transaction unavailable. Review any pending transaction first.');
      const tx=kind==='weekly'?await buildWeekClaim(connection,w,n):await buildAirdrop(connection,w,n,'claim');
      if(!current())return;
      await sendChecked(connection,w,tx,(transaction,rpc,opts)=>{
        if(!current()||rpc!==expected.connection)throw new WalletContextChangedError('Wallet or connection changed.');
        return expected.sender(transaction,rpc,opts);
      });
      if(!current())return;
      setMessage('Claim confirmed.');
      setResult(null);
    }catch(e){if(current())setMessage(e instanceof Error?e.message:'Unable to check reward.');}
    finally{lock.current=false;if(current())setBusy(false);}
  }
  async function review(){
    if(!wallet||lock.current)return;
    const expected=scope.current;lock.current=true;setBusy(true);
    try{const s=await checkPendingSubmission(connection,wallet);if(mounted.current&&scope.current===expected)setMessage(s==='pending'?'Transaction status is still unknown. Review wallet history.':'Transaction reviewed. Check reward again.');}
    catch{if(mounted.current&&scope.current===expected)setMessage('Unable to verify transaction. Try again.');}
    finally{lock.current=false;if(mounted.current&&scope.current===expected)setBusy(false);}
  }
  return <main className="dn" style={{background:`url(${Background}) center/cover`,paddingBottom:'calc(80px + env(safe-area-inset-bottom))'}}>
    <header><h1>{kind==='weekly'?'Weekly rewards':'Airdrop rewards'}</h1><Link to="/transactions">Transactions</Link></header>
    <section className="dn-card"><h2>Claim an earlier reward</h2>
      {!wallet?<p>Connect your wallet to check your reward.</p>:<>
        <label>{kind==='weekly'?'Week ID':'Airdrop round ID'}<input inputMode="numeric" value={id} disabled={busy} onChange={e=>{setId(e.target.value);setResult(null);setMessage('');}}/></label>
        <div className="dn-actions">
          <button type="button" disabled={busy||!validId(id)} onClick={()=>void run(false)}>{busy?'Checking…':'Check reward'}</button>
          <button type="button" disabled={busy||!validId(id)||!result?.eligible||!!pending||submissionInFlight(wallet)||!transactionsEnabled} onClick={()=>void run(true)}>Claim</button>
        </div>
        {result&&<p role="status">{result.message}</p>}
        {pending&&<p role="status">Previous transaction requires review. <button type="button" disabled={busy} onClick={()=>void review()}>Check status</button>{pending.signature&&<a href={`https://explorer.solana.com/tx/${pending.signature}`} target="_blank" rel="noreferrer"> View transaction</a>}</p>}
        {message&&<p role="status">{message}</p>}
      </>}
    </section>
  </main>;
}
