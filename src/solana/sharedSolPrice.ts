// Shared, coalesced price-health snapshot for pages using the configured Pyth feed.
import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { readPriceHealth } from "./transactionGuard";
import { checked } from "./actions";
export type SolPrice = { usd: number; expiresAt: number };
const prices=new WeakMap<Connection,{at:number;promise:Promise<SolPrice>}>();
export function sharedSolPrice(c:Connection):Promise<SolPrice> {
  const old=prices.get(c);
  if(old&&Date.now()-old.at<25_000)return old.promise;
  const promise=(async()=>{
    await checked(c);
    const configured=String(import.meta.env.VITE_DRIPZ_PYTH_PRICE_ACCOUNT||"").trim();
    if(!configured)throw Error("Price feed not configured");
    const requestedAt=Date.now();
    const [p,clock]=await c.getMultipleAccountsInfo([new PublicKey(configured),SYSVAR_CLOCK_PUBKEY],"confirmed");
    const h=readPriceHealth(p,clock);
    if(h.age>=60n)throw Error("Price expired");
    const usd=Number(h.price)*10**h.exponent;
    if(!Number.isFinite(usd)||usd<=0)throw Error("Invalid price");
    return {usd,expiresAt:requestedAt+(60-Number(h.age))*1000};
  })();
  prices.set(c,{at:Date.now(),promise});
  promise.catch(()=>{if(prices.get(c)?.promise===promise)prices.delete(c);});
  return promise;
}
