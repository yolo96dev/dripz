import { chatClient, CHAT_NETWORK } from "@/lib/chat";
import { emptyGuideRecord, guideStorageKey, legacyGuideStorageKey, isTerminal, mergeGuideRecords, nextGuideRecord, validGuideRecord, validStatus, type GuideAction, type GuideRecord } from "./gettingStartedModel";

const memory = new Map<string, GuideRecord>();
export function readGuideRecord(network: string, wallet: string): GuideRecord {
  const key = guideStorageKey(network,wallet);
  let result = memory.get(key) ?? emptyGuideRecord();
  try {
    const legacy = window.localStorage.getItem(legacyGuideStorageKey(network,wallet));
    if (validStatus(legacy) && isTerminal(legacy)) result=mergeGuideRecords(result,{status:legacy,viewed:true});
    const raw = window.localStorage.getItem(key);
    if (raw) {
      const value: unknown=JSON.parse(raw);
      if (validGuideRecord(value)) result=mergeGuideRecords(result,value);
    }
  } catch { /* Optional local fallback; server remains authoritative for opening. */ }
  return result;
}
export function rememberGuideRecord(network: string,wallet: string,record: GuideRecord): GuideRecord {
  const key=guideStorageKey(network,wallet);
  const result=mergeGuideRecords(readGuideRecord(network,wallet),record);
  memory.set(key,result);
  try {
    const serialized=JSON.stringify(result);
    if (window.localStorage.getItem(key)!==serialized) window.localStorage.setItem(key,serialized);
  } catch { /* Memory only if storage is disabled. */ }
  return result;
}
export function rememberGuideAction(network: string,wallet: string,action: GuideAction): GuideRecord {
  return rememberGuideRecord(network,wallet,nextGuideRecord(readGuideRecord(network,wallet),action));
}
export async function guideRpc(network: string,wallet: string,action: GuideAction): Promise<GuideRecord> {
  if (!chatClient || network!==CHAT_NETWORK) throw Error("Onboarding database unavailable");
  const rpc=chatClient as unknown as {rpc(name:string,args:Record<string,string>):PromiseLike<{data:unknown;error:unknown}>};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result=await Promise.race([
      Promise.resolve(rpc.rpc("dripz_guide_state_v2",{p_network:network,p_wallet:wallet,p_action:action})),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("Onboarding request timed out")),5000);}),
    ]);
    if (result.error || !validGuideRecord(result.data) || result.data.status==="none") throw Error("Onboarding database unavailable");
    return {status:result.data.status,viewed:result.data.viewed};
  } finally { if (timer!==undefined) clearTimeout(timer); }
}
// A successful registration/read is required before showing an unseen guide.
// Locally observed views and terminal actions are retried until acknowledged.
export async function reconcileGuide(network: string,wallet: string,action: GuideAction): Promise<GuideRecord | null> {
  const local=rememberGuideAction(network,wallet,action);
  try {
    const effective: GuideAction=isTerminal(local.status) ? local.status : local.viewed ? "viewed" : "register";
    const remote=await guideRpc(network,wallet,effective);
    return rememberGuideRecord(network,wallet,remote);
  } catch { return null; }
}
