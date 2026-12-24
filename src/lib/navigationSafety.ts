// Small, independently testable helpers for navigation UI state.
export type NavScope<C> = { wallet: string | null; verified: boolean; connection: C };
export function scopeFor<C>(previous: NavScope<C> | null, wallet: string | null, verified: boolean, connection: C): NavScope<C> {
  return previous && previous.wallet === wallet && previous.verified === verified && previous.connection === connection
    ? previous : { wallet, verified, connection };
}
export function profileComplete(username: string, storedImage: string): boolean {
  return /^[a-zA-Z0-9_-]{2,24}$/.test(username) && storedImage.trim().length >= 6;
}
export type MenuPos = { top: number; left: number; maxHeight: number; width: number };
export function menuPosition(r: {top:number;bottom:number;right:number}, v: {top:number;left:number;width:number;height:number}, menuHeight = 500): MenuPos {
  const pad = 8, gap = 10;
  const width = Math.max(0, Math.min(302, v.width - 2*pad));
  const left = Math.max(v.left+pad, Math.min(r.right-width, v.left+v.width-width-pad));
  const low = v.top+pad, high = Math.max(low, v.top+v.height-pad);
  const belowTop = Math.max(low, Math.min(r.bottom+gap, high));
  const aboveEnd = Math.max(low, Math.min(r.top-gap, high));
  const below = high-belowTop, above = aboveEnd-low;
  const flip = below < 180 && above > below;
  const maxHeight = Math.floor(flip ? Math.min(above,menuHeight) : below);
  return { top: flip ? Math.max(low, aboveEnd-Math.min(menuHeight,maxHeight)) : belowTop, left, width, maxHeight };
}
export function createLevelCache<C extends object>(read: (connection:C,wallet:string)=>Promise<{player:string;level:unknown}>, now = Date.now, ttl = 30_000, limit = 64) {
  type Entry = { at:number; pending:boolean; promise:Promise<number> };
  const caches = new WeakMap<C,Map<string,Entry>>();
  return (connection:C,wallet:string):Promise<number> => {
    const cache=caches.get(connection) ?? new Map<string,Entry>();
    caches.set(connection,cache);
    for(const [key,value] of cache) if(!value.pending && (now()<value.at || now()-value.at>ttl)) cache.delete(key);
    const existing=cache.get(wallet);
    if(existing)return existing.promise;
    const entry:Entry={at:0,pending:true,promise:Promise.resolve().then(()=>read(connection,wallet)).then(result=>{
      const level=Number(result.level);
      if(result.player!==wallet || !Number.isInteger(level) || level<1 || level>100)throw Error("Invalid player level");
      entry.at=now();entry.pending=false;return level;
    }).catch(error=>{if(cache.get(wallet)===entry)cache.delete(wallet);throw error;})};
    while(cache.size>=limit) {
      const oldest=cache.keys().next().value;
      if(oldest===undefined)break;
      cache.delete(oldest);
    }
    cache.set(wallet,entry);return entry.promise;
  };
}

// A timeout releases the UI; a late RPC response cannot update the caller.
export function withReadTimeout<T>(read:Promise<T>, ms=15_000):Promise<T> {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("Profile read timed out")),ms);
    read.then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});
  });
}
