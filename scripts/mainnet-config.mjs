import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PublicKey } from '@solana/web3.js';
import { loadEnv } from 'vite';
import {mainnetRpcEndpoint,isHeliusMainnetRpc,isGatewayMainnetRpc} from '../src/solana/rpcPolicy.ts';

export const GENESIS='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
export const env=()=>({...loadEnv('production',process.cwd(),'VITE_'),...Object.fromEntries(Object.entries(process.env).filter(([name])=>name.startsWith('VITE_')))});
export const value=(e,k)=>String(e[k]??'').trim();
const key=(e,k)=>{
  const v=value(e,k);let p;
  try{p=new PublicKey(v);}catch{throw Error('Missing or invalid '+k);}
  if(!v||p.toBase58()!==v||v==='11111111111111111111111111111111')throw Error('Missing or invalid '+k);
  return p;
};
const https=(e,k,root=false)=>{
  try{const u=new URL(value(e,k));if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||(root&&u.pathname!=='/')||['localhost','127.0.0.1','[::1]'].includes(u.hostname))throw Error();return u.href;}
  catch{throw Error('Missing or invalid HTTPS endpoint: '+k);}
};
function rpcEndpoint(e){
  try{return mainnetRpcEndpoint(value(e,'VITE_SOLANA_MAINNET_RPC'));}
  catch{throw Error('Set VITE_SOLANA_MAINNET_RPC to a valid HTTPS Mainnet RPC URL. For Helius use its Mainnet endpoint with a dedicated browser key.');}
}
export function programConfig(e){
  const net=value(e,'VITE_SOLANA_NETWORK');
  if(net&&net!=='mainnet-beta'&&net!=='mainnet')throw Error('Use Solana Mainnet only.');
  const core=key(e,'VITE_DRIPZ_CORE_PROGRAM_ID'),games=key(e,'VITE_DRIPZ_GAMES_PROGRAM_ID');
  if(core.equals(games))throw Error('Core and Games IDs must differ.');
  return {core,games,referrals:value(e,'VITE_DRIPZ_REFERRALS_ENABLED')==='true'};
}
export function validatePublicEnv(e){
  for(const name of Object.keys(e)){
    if(!name.startsWith('VITE_')||!e[name])continue;
    if(/(?:SECRET|PRIVATE|SERVICE_ROLE|PASSWORD|MNEMONIC|ACCESS_KEY|API_KEY|KEYPAIR|TOKEN_KEY)/i.test(name))throw Error('Do not expose '+name+' to browser builds.');
  }
  const anon=value(e,'VITE_SUPABASE_ANON_KEY');
  if(anon.startsWith('sb_secret_'))throw Error('Supabase secret key cannot appear in a browser build.');
  if(anon.split('.').length===3){
    let role;try{role=JSON.parse(Buffer.from(anon.split('.')[1],'base64url').toString()).role;}catch{}
    if(role!=='anon')throw Error('Only the Supabase anon JWT may be bundled.');
  }
}
// Validate the public site even if real-value actions are intentionally disabled.
export function publicReadConfig(e){
  validatePublicEnv(e);
  const c=programConfig(e);
  const price=key(e,'VITE_DRIPZ_PYTH_PRICE_ACCOUNT');
  const rpc=rpcEndpoint(e);
  if(!isGatewayMainnetRpc(rpc)&&!isHeliusMainnetRpc(rpc))throw Error('Use https://rpc.dripz.win or a dedicated Mainnet Helius browser endpoint.');
  if(new Set([c.core.toBase58(),c.games.toBase58(),price.toBase58()]).size!==3)throw Error('Deployment addresses must be distinct.');
  if(value(e,'VITE_DRIPZ_TOKEN_ENABLED')==='1')throw Error('Token launch is deferred.');
  if(value(e,'VITE_DRIPZ_MAINNET_TRANSACTIONS')==='1'||value(e,'VITE_DRIPZ_DAILY_CASE_ENABLED')==='1')throw Error('Public read-only release cannot enable wallet transactions.');
  return {...c,price,rpc};
}
export function fullConfig(e){
  const {core,games,referrals}=programConfig(e);
  const tokenEnabled=value(e,'VITE_DRIPZ_TOKEN_ENABLED')==='1';
  const mint=tokenEnabled?key(e,'VITE_DRIPZ_TOKEN_MINT'):null,price=key(e,'VITE_DRIPZ_PYTH_PRICE_ACCOUNT');
  const addresses=[core,games,price,...(mint?[mint]:[])];
  if(new Set(addresses.map(k=>k.toBase58())).size!==addresses.length)throw Error('Deployment addresses must be distinct.');
  const rpc=rpcEndpoint(e),db=https(e,'VITE_SUPABASE_URL',true),profile=https(e,'VITE_DRIPZ_PROFILE_API');
  if(value(e,'VITE_DRIPZ_PUBLIC_SITE')==='1'&&!isGatewayMainnetRpc(rpc)&&!isHeliusMainnetRpc(rpc))throw Error('Use https://rpc.dripz.win or a dedicated Mainnet Helius browser endpoint.');
  const anon=value(e,'VITE_SUPABASE_ANON_KEY');
  let publicKey=false;
  try{publicKey=anon.startsWith('sb_publishable_')||(anon.split('.').length===3&&JSON.parse(Buffer.from(anon.split('.')[1],'base64url').toString()).role==='anon');}catch{}
  if(!publicKey)throw Error('Only a Supabase publishable or anon key may be used in VITE_SUPABASE_ANON_KEY.');
  const archives=value(e,'VITE_DRIPZ_ARCHIVE_URLS').split(',').map(x=>x.trim()).filter(Boolean);
  if(!archives.length)throw Error('Configure the Mainnet archive.');
  archives.forEach(a=>https({archive:a},'archive'));
  if(referrals)https(e,'VITE_DRIPZ_REFERRAL_INDEX_API');
  validatePublicEnv(e);
  return {core,games,referrals,tokenEnabled,mint,price,rpc,db,anon,profile,archives};
}
function normalize(v,config){
  if(typeof v==='string'){
    if(v===config.core.toBase58())return '$CORE';
    if(v===config.games.toBase58())return '$GAMES';
    return v;
  }
  if(Array.isArray(v)){
    if(v.length===32&&v.every(n=>Number.isInteger(n)&&n>=0&&n<=255)){
      if(Buffer.from(v).equals(config.core.toBuffer()))return '$CORE_BYTES';
      if(Buffer.from(v).equals(config.games.toBuffer()))return '$GAMES_BYTES';
    }
    return v.map(x=>normalize(x,config));
  }
  if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().filter(k=>k!=='docs').map(k=>[k,normalize(v[k],config)]));
  return v;
}
const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
export function idlSpecs(c) {
 return [{source:'dripz_core.json',target:'dripz_core.json',address:c.core},{source:'dripz_games.json',target:'dripz_games.json',address:c.games}];
}
export function validateIdl(data,spec,config){
  if(data.address!==spec.address.toBase58())throw Error(spec.target+': address does not match production configuration.');
  const expected=JSON.parse(readFileSync(resolve('scripts/idl-schema',spec.target),'utf8'));
  const actual=normalize(data,config);delete actual.metadata;
  if(JSON.stringify(sorted(actual))!==JSON.stringify(sorted(expected)))throw Error(spec.target+': deployed ABI differs from the reviewed frontend interface. Review the contract and frontend together before enabling it.');
  return data;
}
export function installedIdls(c) {
  return idlSpecs(c).map(spec=>validateIdl(JSON.parse(readFileSync(resolve('src/solana/idl',spec.target),'utf8')),spec,c));
}
