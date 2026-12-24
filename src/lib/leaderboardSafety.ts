// Read-only presentation helpers. On-chain game accounting stays unchanged.
export type Mode="wagered"|"win"|"pnl";
export type Row={
  account_id:string;username:string;pfp_url:string|null;level:number;
  total_wagered_lamports:string;biggest_win_lamports:string;pnl_lamports:string;
};
export const LEADERBOARD_POLL_MS=60_000;
export const LEADERBOARD_CACHE_MS=45_000;
export const LEADERBOARD_STALE_MS=120_000;
export const LEADERBOARD_PROFILE_DEBOUNCE_MS=2000;
export const MIN_REFRESH_GAP_MS=10000;
export function parseLamports(value:unknown,signed=false):bigint{
  if(typeof value!=="string"||!(signed?/^-?\d{1,40}$/:/^\d{1,40}$/).test(value))throw Error("Invalid leaderboard amount");
  return BigInt(value);
}
export function metricLamports(row:Row,mode:Mode):string{
  return mode==="wagered"?row.total_wagered_lamports:mode==="win"?row.biggest_win_lamports:row.pnl_lamports;
}
export function rankRows(rows:readonly Row[],mode:Mode,limit=50):Row[]{
  const parsed=rows.map(row=>({row,amount:parseLamports(metricLamports(row,mode),mode==="pnl")}));
  return parsed.filter(({amount})=>mode==="pnl"?amount!==0n:amount>0n).sort((a,b)=>{
    if(a.amount!==b.amount)return a.amount>b.amount?-1:1;
    // Deterministic tie ordering, independent of unstable RPC response order.
    return a.row.account_id<b.row.account_id?-1:a.row.account_id>b.row.account_id?1:0;
  }).slice(0,limit).map(v=>v.row);
}
export function validateRows(rows:Row[]):Row[]{
  const wallets=new Set<string>();
  for(const row of rows){
    if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.account_id)||wallets.has(row.account_id)||!Number.isSafeInteger(row.level)||row.level<0)
      throw Error("Invalid or duplicate leaderboard player");
    wallets.add(row.account_id);
    parseLamports(row.total_wagered_lamports);
    parseLamports(row.biggest_win_lamports);
    parseLamports(row.pnl_lamports,true);
  }
  return rows;
}
export function isFresh(at:number,now:number,maxAge:number):boolean{
  return at>0&&now>=at&&now-at<=maxAge;
}
export function createLeaderboardReadCache<T>(load:()=>Promise<T>,clock=()=>Date.now()){
  let cached:{at:number;value:T}|undefined;
  let inflight:Promise<{at:number;value:T}>|undefined;
  let queued:Promise<{at:number;value:T}>|undefined;
  function read(force=false):Promise<{at:number;value:T}>{
    if(inflight){
      if(!force)return queued??inflight;
      if(!queued){
        queued=inflight.then(()=>undefined,()=>undefined).then(()=>{queued=undefined;return read(true);});
      }
      return queued;
    }
    if(queued)return queued;
    if(!force&&cached&&isFresh(cached.at,clock(),LEADERBOARD_CACHE_MS))return Promise.resolve(cached);
    const started=clock();
    const p=Promise.resolve().then(load).then(value=>{
      const result={at:started,value};cached=result;return result;
    },error=>{cached=undefined;throw error;});
    inflight=p;
    const clear=()=>{if(inflight===p)inflight=undefined;};
    void p.then(clear,clear);
    return p;
  }
  return {read};
}
