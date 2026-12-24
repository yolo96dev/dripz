// Pure presentation helpers. Never select a winner; the confirmed on-chain draw
// determines target. The full ticket list and its odds are unaffected.
export const FINAL_SPIN_MS = 9200;
export function carryReelOffset(x:number, step:number){
  if(!Number.isFinite(x)||!Number.isFinite(step)||step<=0)return {index:0,offset:0};
  const distance=Math.max(0,-x),index=Math.floor(distance/step);
  return {index,offset:-(distance-index*step)};
}
export function buildVisualReel<T>(base:readonly T[],target:T,prefix:readonly T[],viewportTiles:number){
  const visible=Math.min(20,Math.max(3,Math.ceil(viewportTiles)||3));
  const pool=base.length?base:[target];
  const items=prefix.slice(0,visible);
  // At most 34 travel tiles; sample the full source when there are many tickets.
  // This strip is decorative and does not represent the probability distribution.
  const travel=26;
  for(let i=0;i<travel;i++)items.push(pool[Math.floor(i*pool.length/travel)%pool.length]);
  const stop=items.length;items.push(target);
  for(let i=0;i<visible+2;i++)items.push(pool[i%pool.length]);
  return {items,stop};
}

// Fixed slots keep the CSS marquee's length, keys and timing stable.
// When the strip is full, retain the newest 64 confirmed entries; the full
// ledger is still rendered separately and determines the actual target.
export function reconcileReelSlots<T extends {key:string}>(old:readonly T[],incoming:readonly T[],capacity:number,visibleIndex:number,visibleCount:number,waiting:(index:number)=>T,isWaiting:(item:T)=>boolean):T[]{
  if(!Number.isSafeInteger(capacity)||capacity<1)return [];
  const unique=[...new Map(incoming.map(x=>[x.key,x])).values()].slice(-capacity);
  const remaining=new Map(unique.map(x=>[x.key,x]));
  const slots=Array.from({length:capacity},(_,i)=>{
    const prior=old[i];const retained=prior&&!isWaiting(prior)?remaining.get(prior.key):undefined;
    if(retained){remaining.delete(retained.key);return retained;}
    return waiting(i);
  });
  const start=((Math.floor(visibleIndex)+1)%capacity+capacity)%capacity;
  const count=Math.min(capacity,Math.max(1,Math.floor(visibleCount)));
  // First use fully visible empty slots, then the remaining slots in strip order.
  const order=[...Array.from({length:count},(_,i)=>(start+i)%capacity),...Array.from({length:capacity-count},(_,i)=>(start+count+i)%capacity)];
  const free=order.filter(i=>isWaiting(slots[i]));
  let i=0;for(const item of remaining.values())slots[free[i++]]=item;
  return slots;
}
export type TicketTier='gray'|'purple'|'pink'|'red'|'gold';
export function ticketTier(lamports:string):TicketTier {
  try{const n=BigInt(lamports);return n<100_000_000n?'gray':n<1_000_000_000n?'purple':n<2_000_000_000n?'pink':n<10_000_000_000n?'red':'gold';}catch{return 'gray';}
}
export const SNAP_MS=620;
// Presentation-only profiles, unrelated to the outcome, wager or wallet.
// The marker never lands on an adjacent losing tile: the entire edge/snap
// motion stays within the already-confirmed winner's bounds.
export function landingProfile(roundId:string){
  let h=0;for(const ch of roundId)h=(Math.imul(h,31)+ch.charCodeAt(0))>>>0;
  const profiles=[{duration:9000,easing:'cubic-bezier(.23,.07,.22,1)'},{duration:9400,easing:'cubic-bezier(.35,.10,.48,1)'},{duration:9600,easing:'cubic-bezier(.42,.13,.67,1)'}] as const;
  return {...profiles[h%profiles.length],edgeFraction:(h%2===0?-1:1)*(.34+(h%5)*.015)};
}
