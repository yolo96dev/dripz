import { Connection, PublicKey } from '@solana/web3.js';
const required = n => {if(!process.env[n])throw Error(`Missing ${n}`);return process.env[n];};
const c=new Connection(required('DRIPZ_REFERRAL_RPC'),'finalized');
const url=required('SUPABASE_URL').replace(/\/$/,'');
const secret=required('SUPABASE_SERVICE_ROLE_KEY');
const parsed=new URL(url);
if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.search||parsed.hash||parsed.pathname!=='/')throw Error('Use the isolated Mainnet Supabase HTTPS origin.');
const net=await fetch(url+'/rest/v1/rpc/dripz_chat_network',{method:'POST',headers:{apikey:secret,Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:'{}',redirect:'error',signal:AbortSignal.timeout(15000)});
if(!net.ok||await net.json()!=='mainnet-beta')throw Error('Refusing to write to a non-Mainnet database.');
const program=new PublicKey(required('DRIPZ_GAMES_PROGRAM_ID'));
if(await c.getGenesisHash()!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')throw Error('Wrong cluster');
const disc=Buffer.from([22,207,5,244,67,215,130,156]);
const rows=await c.getProgramAccounts(program,{commitment:'finalized',filters:[{dataSize:73}]});
const counts=new Map();
for(const {pubkey,account} of rows){
 const d=account.data;
 if(!d.subarray(0,8).equals(disc))continue;
 if(d[8]!==1||!account.owner.equals(program))throw Error('Invalid binding');
 const wallet=new PublicKey(d.subarray(9,41)),referrer=new PublicKey(d.subarray(41,73));
 if(wallet.equals(referrer)||!PublicKey.isOnCurve(wallet.toBytes())||!PublicKey.isOnCurve(referrer.toBytes())||!PublicKey.findProgramAddressSync([Buffer.from('referral-binding'),wallet.toBuffer()],program)[0].equals(pubkey))throw Error('Invalid binding identity');
 const key=referrer.toBase58();counts.set(key,(counts.get(key)||0)+1);
}
const indexed_at=new Date().toISOString();
const records=[...counts].map(([referrer,referral_count])=>({referrer,referral_count,indexed_at}));
for(let i=0;i<records.length;i+=200){
 const res=await fetch(`${url}/rest/v1/dripz_referral_counts?on_conflict=referrer`,{method:'POST',headers:{apikey:secret,Authorization:`Bearer ${secret}`,'Content-Type':'application/json',Prefer:'resolution=merge-duplicates'},body:JSON.stringify(records.slice(i,i+200))});
 if(!res.ok)throw Error(`Index write failed: HTTP ${res.status}`);
}
console.log(`Indexed ${records.length} referrers, ${[...counts.values()].reduce((a,b)=>a+b,0)} bindings`);
