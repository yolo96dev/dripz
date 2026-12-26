import { lazy, Suspense, useEffect, useState, Component, type ReactNode } from 'react';
import { Connection } from '@solana/web3.js';
import { startupIssues, RPC, readOnlyMode } from './deployment';
import { verifyDeployment, verifyReadOnlyDeployment } from './client';
import { startupFailureMessage } from './startupDiagnostics';
import { gatewayWebSocket } from './rpcPolicy';
import { chatClient, CHAT_NETWORK } from '../lib/chat';
import Logo from '@/assets/dripz.png';
import Background from '@/assets/bg.png';
const Application=lazy(()=>import('../App'));

function LaunchScreen({message,retry}:{message:string;retry?:()=>void}){
  return <main style={{minHeight:'100dvh',display:'grid',placeItems:'center',background:`#0e0b19 url("${Background}") center / cover fixed`,color:'#e9e3ff',padding:24,boxSizing:'border-box'}}>
    <section role="status" style={{width:'min(420px,100%)',padding:32,boxSizing:'border-box',textAlign:'center',background:'#141124ec',border:'1px solid #9e82ff55',borderRadius:22,boxShadow:'0 10px 70px #140a3caa'}}>
      <img src={Logo} width={76} height={76} style={{objectFit:'contain'}} alt="DRIPZ"/>
      <h1 style={{fontSize:24,margin:'18px 0 8px'}}>DRIPZ</h1>
      <p>{message}</p>
      {retry&&<button type="button" onClick={retry} style={{border:0,borderRadius:24,padding:'10px 24px',background:'#7652db',color:'white'}}>Retry</button>}
    </section>
  </main>;
}
class StartupBoundary extends Component<{children:ReactNode},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render(){return this.state.failed?<LaunchScreen message="DRIPZ is temporarily unavailable." retry={()=>window.location.reload()}/>:this.props.children;}
}
export default function MainnetStartup(){
  const [attempt,setAttempt]=useState(0);
  const [state,setState]=useState<'checking'|'ready'|'unavailable'>('checking');
  const [failure,setFailure]=useState('Mainnet verification unavailable.');
  useEffect(()=>{
    if(startupIssues.length){setState('unavailable');return;}
    let stopped=false;
    setState('checking');
    const abort=new AbortController();
    const check=async()=>{
      const connection=new Connection(RPC,{
        commitment:'finalized',wsEndpoint:gatewayWebSocket(RPC),
        disableRetryOnRateLimit:true,
        fetch:async(url,init)=>{
          const response=await fetch(url,{...init,signal:abort.signal,redirect:'error'});
          if(!response.ok)throw Error('RPC HTTP '+response.status);
          return response;
        }
      });
      if(readOnlyMode){await verifyReadOnlyDeployment(connection);return;}
      if(!chatClient)throw Error('Production authentication unavailable');
      const [,network]=await Promise.all([verifyDeployment(connection),chatClient.rpc('dripz_chat_network_v2', {p_network: CHAT_NETWORK})]);
      if(network.error||network.data!==CHAT_NETWORK)throw Error('Mainnet database configuration mismatch');
    };
    let timer:ReturnType<typeof setTimeout>;
    const bounded=Promise.race([check(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{reject(Error('Startup timed out'));abort.abort();},20000);})]);
    void bounded.then(()=>{if(!stopped)setState('ready');},(error)=>{if(!stopped){setFailure(startupFailureMessage(error));setState('unavailable');}}).finally(()=>clearTimeout(timer));
    return()=>{stopped=true;clearTimeout(timer);abort.abort();};
  },[attempt]);
  if(state!=='ready')return <LaunchScreen message={state==='checking'?'Connecting to Solana Mainnet…':startupIssues.length?'Mainnet configuration incomplete: '+startupIssues.join(', ')+'.':failure} retry={state==='unavailable'&&!startupIssues.length?()=>setAttempt(x=>x+1):undefined}/>;
  return <StartupBoundary><Suspense fallback={<LaunchScreen message="Loading DRIPZ…"/>}><Application/></Suspense></StartupBoundary>;
}
