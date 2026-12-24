// Read-only helpers for the player popup; no changes to game accounting.
export const PROFILE_READ_TIMEOUT = 15_000;
export type PublicMetadata = { text: string; referralUsername: string; banner: string };

export function profileName(value: unknown): string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{2,24}$/.test(value.trim()) ? value.trim() : '';
}
export function exactLevel(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100 ? value : null;
}
export function playerProgress(raw: unknown): {level: number; xpMilli: bigint} {
  const text = typeof raw === 'bigint' || typeof raw === 'string' ||
    (typeof raw === 'number' && Number.isSafeInteger(raw)) ? String(raw) :
    raw !== null && typeof raw === 'object' ? String(raw) : '';
  if (!/^\d{1,39}$/.test(text)) throw Error('Invalid lifetime XP');
  const total = BigInt(text);
  if (total > (1n<<128n)-1n) throw Error('Lifetime XP outside supported range');
  // Identical to xp() in solana/actions.ts: 100 * level² USD in micros.
  let level = 1;
  while (level < 100 && 100_000_000n * BigInt(level)**2n <= total) level++;
  return {level, xpMilli:total/1000n};
}
export function parsePublicMetadata(wallet:string, raw:unknown, image:(v:string)=>string):PublicMetadata|null {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object') throw Error('Invalid profile metadata');
  const p = raw as Record<string,unknown>;
  if (p.wallet !== wallet) throw Error('Profile metadata wallet mismatch');
  const text = typeof p.bio === 'string' ? p.bio.trim().slice(0,240) : '';
  const referralUsername = p.showReferral === true ? profileName(p.username) : '';
  const banner = typeof p.banner === 'string' ? image(p.banner) : '';
  return text || referralUsername || banner ? {text,referralUsername,banner} : null;
}
export function referralLink(metadata:PublicMetadata|null, verifiedName:string):string {
  const username=metadata?.referralUsername;
  return username && username===profileName(verifiedName) ? `https://dripz.win/?ref=${encodeURIComponent(username)}` : '';
}
export function validateProfileHistory<T extends {game:string;at:number;wager:bigint;payout:bigint}>(rows:T[],game:string):T[] {
  for(const row of rows) {
    if(row.game!==game || !Number.isFinite(row.at) || row.at<0 || row.at>8.64e15 ||
       typeof row.wager!=='bigint' || typeof row.payout!=='bigint' || row.wager<0n || row.payout<0n) throw Error('Invalid game history');
  }
  return rows;
}
export function readWithTimeout<T>(read:Promise<T>,ms=PROFILE_READ_TIMEOUT):Promise<T> {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Read timed out')),ms);
    read.then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});
  });
}
// Per-connection, bounded successful cache. Concurrent reads share one promise;
// forced refreshes queue at most one new read after an existing request.
export function createPopupCache<C extends object,T>(load:(scope:C,key:string)=>Promise<T>, ttl=20_000, max=64, clock=Date.now) {
  type Entry={cached?:{at:number;value:T};inflight?:Promise<T>;queued?:Promise<T>};
  const scopes=new WeakMap<C,Map<string,Entry>>();
  function read(scope:C,key:string,force=false):Promise<T>{
    const map=scopes.get(scope)??new Map<string,Entry>();
    scopes.set(scope,map);
    let entry=map.get(key);
    if(!entry){
      while(map.size>=Math.max(1,max)){
        const oldest=Array.from(map.entries()).find(([,v])=>!v.inflight&&!v.queued);
        if(!oldest)break;
        map.delete(oldest[0]);
      }
      // Never evict in-flight work or grow an unbounded map.
      if(map.size>=Math.max(1,max))return Promise.reject(Error('Profile read queue is busy'));
      entry={};map.set(key,entry);
    }
    const current=entry;
    if(current.queued)return current.queued;
    if(current.inflight){
      if(!force)return current.inflight;
      const next=current.inflight.then(()=>undefined,()=>undefined).then(()=>{
        current.queued=undefined;return read(scope,key,true);
      });
      current.queued=next;return next;
    }
    const at=current.cached?.at;
    if(!force&&current.cached&&at!==undefined&&clock()>=at&&clock()-at<=ttl)return Promise.resolve(current.cached.value);
    const promise=Promise.resolve().then(()=>load(scope,key)).then(value=>{
      current.cached={at:clock(),value};return value;
    },error=>{current.cached=undefined;throw error;});
    current.inflight=promise;
    const finish=()=>{if(current.inflight===promise)current.inflight=undefined;};
    void promise.then(finish,finish);
    return promise;
  }
  return {read};
}
