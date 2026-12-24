import { PublicKey, SystemProgram } from '@solana/web3.js';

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
export const RPC = secureUrl(import.meta.env.VITE_SOLANA_MAINNET_RPC,'Mainnet RPC') || 'https://api.mainnet-beta.solana.com';
export const CORE = publicKey(import.meta.env.VITE_DRIPZ_CORE_PROGRAM_ID,'Core program');
export const GAMES = publicKey(import.meta.env.VITE_DRIPZ_GAMES_PROGRAM_ID,'Games program');
export const MINT = publicKey(import.meta.env.VITE_DRIPZ_TOKEN_MINT,'DRIPZ token mint');
export const PYTH_PRICE = publicKey(import.meta.env.VITE_DRIPZ_PYTH_PRICE_ACCOUNT,'Pyth price account');
if(new Set([CORE,GAMES,MINT,PYTH_PRICE].map(k=>k.toBase58())).size!==4)issues.push('Distinct deployment addresses');
secureUrl(import.meta.env.VITE_SUPABASE_URL,'Production Supabase URL',true);
secureUrl(import.meta.env.VITE_DRIPZ_PROFILE_API,'Production profile API');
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
export const referralsEnabled=import.meta.env.VITE_DRIPZ_REFERRALS_ENABLED==='true';
if(referralsEnabled)secureUrl(import.meta.env.VITE_DRIPZ_REFERRAL_INDEX_API,'Production referral index API');
export const transactionsEnabled=import.meta.env.VITE_DRIPZ_MAINNET_TRANSACTIONS==='1';
export const dailyCaseEnabled=transactionsEnabled && import.meta.env.VITE_DRIPZ_DAILY_CASE_ENABLED==='1';
export const deploymentIssues=Object.freeze([...new Set(issues)]);
export function assertConfigured(){
  if(deploymentIssues.length)throw Error('Mainnet deployment configuration is incomplete.');
}
export function assertTransactionsEnabled(){
  assertConfigured();
  if(!transactionsEnabled)throw Error('Mainnet wallet transactions are temporarily unavailable. No transaction submitted.');

}
