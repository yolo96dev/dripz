import { PublicKey, SystemProgram } from '@solana/web3.js';
import { allowLocalPreview } from './previewPolicy';
import { tokenFeatureEnabled } from './launchPolicy';
import { mainnetRpcEndpoint } from './rpcPolicy';
import { mainnetEdgeUrl } from '../lib/mainnetEdge';

export const NETWORK = 'mainnet-beta' as const;
export const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const missing = SystemProgram.programId;
const issues: string[] = [];
const value=(v:unknown)=>String(v??'').trim();
function publicKey(raw:unknown,label:string):PublicKey {
  try {
    const key = new PublicKey(value(raw));
    if (key.equals(missing) || key.toBase58() !== value(raw)) throw Error('Invalid key');
    return key;
  } catch { issues.push(label); return missing; }
}
function secureUrl(raw:unknown,label:string,root=false):string {
  try {
    const u=new URL(value(raw));
    if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||
      ['localhost','127.0.0.1','[::1]'].includes(u.hostname)||(root&&u.pathname!=='/'))throw Error('Invalid endpoint');
    return u.href;
  } catch { issues.push(label); return ''; }
}
const requestedNetwork=value(import.meta.env.VITE_SOLANA_NETWORK);
if(requestedNetwork && requestedNetwork!==NETWORK && requestedNetwork!=='mainnet')issues.push('Solana network');
export const localReadOnlyPreview=import.meta.env.DEV && allowLocalPreview(
  true, typeof window==='undefined'?'':window.location.hostname, import.meta.env);
function configuredRpc():string {
  try{return mainnetRpcEndpoint(import.meta.env.VITE_SOLANA_MAINNET_RPC);}
  catch {issues.push('Mainnet RPC');return 'https://api.mainnet-beta.solana.com';}
}
export const RPC = localReadOnlyPreview?'http://127.0.0.1:9897':configuredRpc();
export const CORE = publicKey(import.meta.env.VITE_DRIPZ_CORE_PROGRAM_ID,'Core program');
export const GAMES = publicKey(import.meta.env.VITE_DRIPZ_GAMES_PROGRAM_ID,'Games program');
export const PYTH_PRICE = publicKey(import.meta.env.VITE_DRIPZ_PYTH_PRICE_ACCOUNT,'Pyth price account');
if(new Set([CORE,GAMES,PYTH_PRICE].map(k=>k.toBase58())).size!==3)issues.push('Distinct deployment addresses');
export const tokenEnabled=tokenFeatureEnabled(import.meta.env.VITE_DRIPZ_TOKEN_ENABLED,localReadOnlyPreview);
export const MINT = tokenEnabled?publicKey(import.meta.env.VITE_DRIPZ_TOKEN_MINT,'DRIPZ token mint'):missing;
if(tokenEnabled&&new Set([CORE,GAMES,MINT,PYTH_PRICE].map(k=>k.toBase58())).size!==4)issues.push('Distinct deployment addresses');
const readIssues=Object.freeze([...new Set(issues)]);
export const transactionsEnabled=!localReadOnlyPreview && import.meta.env.VITE_DRIPZ_MAINNET_TRANSACTIONS==='1';
export const readOnlyMode=!transactionsEnabled;
secureUrl(import.meta.env.VITE_SUPABASE_URL,'Production Supabase URL',true);
if(!mainnetEdgeUrl(import.meta.env.VITE_DRIPZ_PROFILE_API,'dripz-profile-mainnet'))issues.push('Production Mainnet profile API');
const anon=value(import.meta.env.VITE_SUPABASE_ANON_KEY);
let publicAnon=false;
try {
  publicAnon=anon.startsWith('sb_publishable_') ||
    (anon.split('.').length===3 && JSON.parse(atob(anon.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).role==='anon');
} catch {/* reject */}
if(!publicAnon)issues.push('Production Supabase publishable key');
const archives=value(import.meta.env.VITE_DRIPZ_ARCHIVE_URLS).split(',').map(s=>s.trim()).filter(Boolean);
if(!archives.length)issues.push('Production archive endpoint');
for(const url of archives)secureUrl(url,'Production archive endpoint');
export const referralsEnabled=transactionsEnabled&&import.meta.env.VITE_DRIPZ_REFERRALS_ENABLED==='true';
if(referralsEnabled&&!mainnetEdgeUrl(import.meta.env.VITE_DRIPZ_REFERRAL_INDEX_API,'dripz-referral-index-mainnet'))issues.push('Production Mainnet referral index API');
export const dailyCaseEnabled=transactionsEnabled && import.meta.env.VITE_DRIPZ_DAILY_CASE_ENABLED==='1';
export const deploymentIssues=Object.freeze([...new Set(issues)]);
export const startupIssues=readOnlyMode?readIssues:deploymentIssues;
export function assertConfigured(){
  if(startupIssues.length)throw Error('Mainnet deployment configuration is incomplete.');
}
export function assertTransactionsEnabled(){
  assertConfigured();
  if(!transactionsEnabled)throw Error('Mainnet wallet transactions are temporarily unavailable. No transaction submitted.');

}

export function assertTokenEnabled(){if(!tokenEnabled)throw Error('DRIPZ token features are not available yet.');}
