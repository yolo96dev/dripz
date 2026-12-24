import { chatClient, CHAT_NETWORK } from "@/lib/chat";

export type PlayState = {
  version:1; network:string; wallet:string;
  daily_limit:string|null; weekly_limit:string|null;
  daily_authorized:string; weekly_authorized:string;
  next_daily:string|null; next_weekly:string|null;
  daily_change_at:string|null; weekly_change_at:string|null;
  cool_until:string|null; excluded_until:string|null; excluded_indefinite:boolean;
  server_now:string; day_reset:string; week_reset:string;
};
type Result=PlayState & {allowed?:boolean;reason?:string|null};
type Rpc = {rpc(name:string,args:Record<string,unknown>):PromiseLike<{data:unknown;error:unknown}>};
const digits=(v:unknown):v is string=>typeof v==="string"&&/^\d{1,30}$/.test(v);
const date=(v:unknown):v is string=>typeof v==="string"&&Number.isFinite(Date.parse(v));
export function parsePlayState(value:unknown,wallet:string,network:string):Result {
  if(!value||typeof value!=="object")throw Error("Responsible Play returned an invalid response.");
  const s=value as Record<string,unknown>;
  if(s.version!==1||s.wallet!==wallet||s.network!==network||typeof s.excluded_indefinite!=="boolean")throw Error("Responsible Play wallet or network mismatch.");
  for(const k of ["daily_limit","weekly_limit","next_daily","next_weekly"])if(s[k]!==null&&!digits(s[k]))throw Error("Invalid play limit.");
  for(const k of ["daily_authorized","weekly_authorized"])if(!digits(s[k]))throw Error("Invalid play usage.");
  for(const k of ["daily_change_at","weekly_change_at","cool_until","excluded_until"])if(s[k]!==null&&!date(s[k]))throw Error("Invalid restriction date.");
  for(const k of ["server_now","day_reset","week_reset"])if(!date(s[k]))throw Error("Invalid database clock.");
  return s as Result;
}
async function request(name:string,wallet:string,args:Record<string,unknown>={}):Promise<Result>{
  if(!chatClient||CHAT_NETWORK!=="mainnet-beta")throw Error("Responsible Play is not configured for this network. No new wager was submitted.");
  const result=await (chatClient as unknown as Rpc).rpc(name,{p_network:CHAT_NETWORK,p_wallet:wallet,...args});
  if(result.error)throw Error("Responsible Play could not be verified. Confirm your wallet login and try again. No new wager was submitted.");
  return parsePlayState(result.data,wallet,CHAT_NETWORK);
}
export const playState=(wallet:string)=>request("dripz_play_state_v1",wallet);
export const savePlayLimit=(wallet:string,period:"daily"|"weekly",lamports:string|null)=>request("dripz_play_limit_v1",wallet,{p_period:period,p_limit:lamports});
export const startPlayPause=(wallet:string,kind:"cooling"|"exclusion",period:string)=>request("dripz_play_pause_v1",wallet,{p_kind:kind,p_period:period});
export function fmtSol(lamports:string|null) {
  if(lamports===null)return "Not set";
  const n=BigInt(lamports), fraction=(n%1000000000n).toString().padStart(9,"0").replace(/0+$/,"");
  return (n/1000000000n).toString()+(fraction?"."+fraction:"");
}
export function parseLimit(input:string) {
  const raw=input.trim();
  if(!/^\d{1,7}(\.\d{1,9})?$/.test(raw))throw Error("Enter a SOL amount with up to 9 decimal places.");
  const [whole,frac=""]=raw.split(".");
  const n=BigInt(whole)*1000000000n+BigInt(frac.padEnd(9,"0")||"0");
  if(n>1000000000000000n)throw Error("Limit exceeds maximum supported amount.");
  return n.toString();
}
export function restrictionText(s:PlayState,reason?:string|null) {
  const display=(v:string|null)=>v?new Date(v).toLocaleString():"";
  const now=Date.parse(s.server_now);
  if(reason==="self_exclusion"||s.excluded_indefinite||Boolean(s.excluded_until&&Date.parse(s.excluded_until)>now))return s.excluded_indefinite?"Self-exclusion is active indefinitely. New play is unavailable.":`Self-exclusion is active until ${display(s.excluded_until)}. New play is unavailable.`;
  if(reason==="cooling_off"||Boolean(s.cool_until&&Date.parse(s.cool_until)>now))return `Cooling-off is active until ${display(s.cool_until)}. New play is unavailable.`;
  if(reason==="daily_limit")return `Daily play limit reached. Resets ${display(s.day_reset)}.`;
  if(reason==="weekly_limit")return `Weekly play limit reached. Resets ${display(s.week_reset)}.`;
  return "";
}
export async function authorizePlay(wallet:string,action:"enter"|"create_flip"|"create_spin",amount:bigint) {
  const s=await request("dripz_play_authorize_v1",wallet,{p_action:action,p_amount:amount.toString()});
  if(s.allowed!==true)throw Error((restrictionText(s,s.reason)||"Responsible Play did not authorize this request.")+" No transaction submitted.");
  return s;
}
