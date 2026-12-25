// Read-only check of the public HTTPS gateway and the exact deployed account layout.
// This never constructs, signs or sends a transaction.
import {Connection,PublicKey} from '@solana/web3.js';
import {Program} from '@coral-xyz/anchor';
import {GENESIS,publicReadConfig,installedIdls} from './mainnet-config.mjs';
const origin='https://dripz.win';
const pda=(program,...seeds)=>PublicKey.findProgramAddressSync(seeds.map(s=>typeof s==='string'?Buffer.from(s):s),program)[0];
const decode=(p,n,i)=>{if(!i||!i.owner.equals(p.programId))throw Error('Missing or wrong owner: '+n);return p.coder.accounts.decode(n,i.data);};
const config=publicReadConfig({VITE_SOLANA_MAINNET_RPC:'https://rpc.dripz.win',VITE_SOLANA_NETWORK:'mainnet-beta',VITE_DRIPZ_CORE_PROGRAM_ID:'8CwzfcB8vJDGBuos617hMiE86H8QiJnz1uKABo1LcDU',VITE_DRIPZ_GAMES_PROGRAM_ID:'CgTmZsy8dF2w7f7EPK893asedjCUPwq1ywJGqvJD74eM',VITE_DRIPZ_PYTH_PRICE_ACCOUNT:'7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE',VITE_DRIPZ_TOKEN_ENABLED:'0',VITE_DRIPZ_MAINNET_TRANSACTIONS:'0',VITE_DRIPZ_DAILY_CASE_ENABLED:'0'});
let stage='gateway health';
try{
 const health=await fetch(new URL('/health',config.rpc),{headers:{Origin:origin},redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!health.ok)throw Error('HTTP '+health.status);
 const h=await health.json();
 if(h.cluster!=='mainnet-beta'||h.readOnly!==true||!h.ok||!h.upstreamVerifiedAtStartup||h.availableProviders<1)throw Error('Gateway not healthy, verified and read-only.');
 if(health.headers.get('access-control-allow-origin')!==origin)throw Error('Browser origin not allowed.');
 console.log('PASS: Public HTTPS gateway is healthy and read-only.');
 stage='browser CORS preflight';
 const preflight=await fetch(config.rpc,{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type,solana-client'},redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!preflight.ok||preflight.headers.get('access-control-allow-origin')!==origin||!preflight.headers.get('access-control-allow-methods')?.includes('POST'))throw Error('Browser RPC preflight rejected.');
 console.log('PASS: Browser RPC CORS.');
 stage='genesis and program accounts';
 const boundedFetch=(url,opts)=>{const headers=new Headers(opts?.headers);headers.set('Origin',origin);return fetch(url,{...opts,headers,signal:AbortSignal.timeout(20000),redirect:'error'});};
 const connection=new Connection(config.rpc,{commitment:'finalized',fetch:boundedFetch,disableRetryOnRateLimit:true});
 if(await connection.getGenesisHash()!==GENESIS)throw Error('Wrong Solana cluster.');
 const [ci,gi]=installedIdls(config);
 const core=new Program(ci,{connection}),games=new Program(gi,{connection});
 const keys=[config.core,config.games,pda(config.core,'config'),pda(config.games,'config'),pda(config.core,'game',config.games.toBuffer()),pda(config.core,'weekly-bank'),pda(config.core,'airdrop-bank'),...[0,1,2].map(k=>pda(config.games,'bank',Buffer.from([k])))];
 const [cp,gp,co,ga,r,w,a,...banks]=await connection.getMultipleAccountsInfo(keys,'finalized');
 const loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
 if(!cp?.executable||!gp?.executable||!cp.owner.equals(loader)||!gp.owner.equals(loader))throw Error('Program executable missing or wrong loader.');
 const c=decode(core,'config',co),g=decode(games,'gamesConfig',ga),reg=decode(core,'registration',r);
 if(c.version!==2||g.version!==5||!reg.enabled||!reg.program.equals(config.games)||!w?.owner.equals(config.core)||!a?.owner.equals(config.core))throw Error('Configuration or core banks mismatch.');
 banks.forEach((b,i)=>{if(decode(games,'bank',b).kind!==i)throw Error('Invalid game bank');});
 if(c.pausedMask!==31||g.paused!==true||g.pausedMask!==7)throw Error('Expected closed Mainnet deployment before launch.');
 console.log('PASS: Mainnet genesis, executable accounts, IDLs, game registration, banks and paused configuration.');
 stage='public secure WebSocket';
 await new Promise((resolve,reject)=>{
  const url=new URL(config.rpc);url.protocol='wss:';
  const socket=new WebSocket(url);
  const timer=setTimeout(()=>{socket.close();reject(Error('Handshake timed out'));},15000);
  socket.addEventListener('open',()=>{clearTimeout(timer);socket.close();resolve();},{once:true});
  socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('WebSocket handshake failed'));},{once:true});
 });
 console.log('PASS: Public secure WebSocket handshake.');
 console.log('Public read-only site preflight complete. Keeper, archive, database and transaction launch are separate.');
}catch(e){console.error('FAILED AT '+stage+': '+e.message);process.exitCode=1;}
