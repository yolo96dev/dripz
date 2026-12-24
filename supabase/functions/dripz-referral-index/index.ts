import { PublicKey } from 'npm:@solana/web3.js@1.98.4';
import { createClient } from 'npm:@supabase/supabase-js@2.89.0';
Deno.serve(async req => {
 const origin=req.headers.get('Origin');
 const allowed=(Deno.env.get('DRIPZ_ALLOWED_ORIGINS')||'https://dripz.win').split(',').map(s=>s.trim());
 const headers=new Headers({'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Vary':'Origin'});
 if(origin&&allowed.includes(origin))headers.set('Access-Control-Allow-Origin',origin);
 const out=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers});
 if(origin&&!allowed.includes(origin))return out({error:'Origin not allowed'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='GET')return out({error:'Method not allowed'},405);
 if(Deno.env.get('DRIPZ_REFERRAL_INDEX_ENABLED')!=='true')return out({error:'Index disabled'},503);
 try {
  const wallet=new PublicKey(new URL(req.url).searchParams.get('wallet')||'');
  if(!PublicKey.isOnCurve(wallet.toBytes()))return out({error:'Invalid wallet'},400);
  const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
  const network=await db.rpc('dripz_chat_network');
  if(network.error||network.data!=='mainnet-beta')return out({error:'Production index unavailable'},503);
  const {data,error}=await db.from('dripz_referral_counts').select('referral_count,indexed_at').eq('referrer',wallet.toBase58()).maybeSingle();
  if(error)throw error;
  if(data&&Date.now()-Date.parse(data.indexed_at)<300000)return out({count:data.referral_count,indexedAt:data.indexed_at});
  // Public reads never trigger RPC scans.
  return data?out({count:data.referral_count,indexedAt:data.indexed_at,stale:true}):out({error:'Not indexed yet'},503);
 }catch{return out({error:'Referral index unavailable'},503);}
});
