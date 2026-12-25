import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js';
import { Program } from '@coral-xyz/anchor';
import { createHash } from 'node:crypto';
import {GENESIS,env,fullConfig,installedIdls} from './mainnet-config.mjs';
const token=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const receiver=new PublicKey('rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ');
const orao=new PublicKey('VRFzZoJdhFWL8rkvu87LpKM3RbcVezpMEc6X5GVDr7y');
const pda=(p,...seeds)=>PublicKey.findProgramAddressSync(seeds.map(s=>typeof s==='string'?Buffer.from(s):s),p)[0];
const big=x=>BigInt(x.toString());
const decode=(p,n,i)=>{if(!i||!i.owner.equals(p.programId))throw Error('Missing or wrong owner: '+n);return p.coder.accounts.decode(n,i.data);};
try{
 const cfg=fullConfig(env());const [ci,gi]=installedIdls(cfg);
 const c=new Connection(cfg.rpc,'finalized');
 if(await c.getGenesisHash()!==GENESIS)throw Error('Wrong Solana cluster.');
 const core=new Program(ci,{connection:c}),games=new Program(gi,{connection:c});
 const keys=[cfg.core,cfg.games,pda(cfg.core,'config'),pda(cfg.games,'config'),pda(cfg.core,'game',cfg.games.toBuffer()),orao,cfg.price,SYSVAR_CLOCK_PUBKEY];
 if(cfg.tokenEnabled)keys.push(cfg.mint,pda(cfg.core,'rewards'));
 const [cp,gp,co,ga,regr,op,price,clock,mint,re]=await c.getMultipleAccountsInfo(keys,'finalized');
 if(!cp?.executable||!gp?.executable||!op?.executable)throw Error('Core, Games, or ORAO executable program unavailable.');
 const cc=decode(core,'config',co),gc=decode(games,'gamesConfig',ga),reg=decode(core,'registration',regr);
 if(cc.version!==2||gc.version!==5||!reg.enabled||!reg.program.equals(cfg.games))throw Error('Mainnet deployment configuration mismatch.');
 if(cfg.tokenEnabled){
   if(!mint||!mint.owner.equals(token)||mint.data.length!==82||mint.data[44]!==6||mint.data[45]!==1)throw Error('Token mint owner/layout/decimals mismatch.');
   const r=decode(core,'rewards',re);
   if(r.version!==2||!r.mint.equals(cfg.mint)||!r.tokenProgram.equals(token)||big(r.unit)!==1000000n)throw Error('Token rewards configuration mismatch.');
   console.log('PASS: Token mint and rewards.');
 }else{
   if((cc.pausedMask&24)!==24)throw Error('Core conversion and staking must stay paused while token is disabled.');
   console.log('PASS: Token features disabled and paused; XP accounting remains independent.');
 }
 console.log('PASS: Genesis, executable programs, program-owned configuration and registration.');
 if(!price||!clock||clock.data.length<40||!price.owner.equals(receiver))throw Error('Pyth price or Clock unavailable.');
 const d=price.data,disc=createHash('sha256').update('account:PriceUpdateV2').digest().subarray(0,8);
 if(d.length<133||!d.subarray(0,8).equals(disc)||d[40]!==1||d.subarray(41,73).toString('hex')!=='ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d')throw Error('Pyth SOL/USD account layout or verification mismatch.');
 const quote=d.readBigInt64LE(73),confidence=d.readBigUInt64LE(81),exp=d.readInt32LE(89),age=clock.data.readBigInt64LE(32)-d.readBigInt64LE(93);
 if(quote<=0n||confidence*100n>quote*2n||exp>0||exp< -18||age<0n||age>58n)throw Error('Pyth quote is stale or outside contract limits.');
 console.log('PASS: Verified Pyth price quote.');
 const headers={apikey:cfg.anon,'Content-Type':'application/json',...(cfg.anon.startsWith('eyJ')?{Authorization:'Bearer '+cfg.anon}:{})};
 const res=await fetch(new URL('rest/v1/rpc/dripz_chat_network_v2',cfg.db),{method:'POST',headers,body:JSON.stringify({p_network:'mainnet-beta'}),signal:AbortSignal.timeout(15000),redirect:'error'});
 if(!res.ok||await res.json()!=='mainnet-beta')throw Error('Production Supabase network check failed.');
 console.log('PASS: Supabase reports Mainnet.');
 console.log('READ-ONLY PREFLIGHT COMPLETE. This does not test wallet approval, server permissions, keeper settlement, archive completeness, daily eligibility, or regulatory readiness.');
}catch(e){console.error('CHECK FAILED:',e.message);process.exitCode=1;}
