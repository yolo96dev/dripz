import type { Connection } from "@solana/web3.js";
import {chatClient,CHAT_NETWORK,CHAT_GENESIS,hasWalletIdentity} from './chat';
import {confirmedStatus} from './jackpotSafety';
import {EVENT_PREFIX as prefix,MAX_QUEUED_EVENTS,parsePendingChatEvent,isChatWallet,type ChatEventRequest,type PendingChatEvent} from './chatSafety';
const memory=new Map<string,PendingChatEvent>();
const failures=new Set<string>();
const retryAfter=new Map<string,number>();
const active=new Set<string>();
let verifiedConnection:Connection|null=null;
function remove(key:string){retryAfter.delete(key);memory.delete(key);try{localStorage.removeItem(key);failures.delete(key);}catch{failures.add(key);}}
function store(key:string,item:PendingChatEvent){memory.set(key,item);try{localStorage.setItem(key,JSON.stringify(item));failures.delete(key);}catch{failures.add(key);}}
function snapshot(){
  const pending=new Map(memory);
  try{
    // Copy keys first: removing one while enumerating storage skips entries.
    const keys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).filter((k):k is string=>!!k&&k.startsWith(prefix));
    for(const key of pending.keys())if(!keys.includes(key)&&!failures.has(key)){pending.delete(key);memory.delete(key);}
    for(const key of keys){
      if(failures.has(key))continue;
      try {
        const item=parsePendingChatEvent(key,JSON.parse(localStorage.getItem(key)||'null'));
        if(item){pending.set(key,item);memory.set(key,item);}else{pending.delete(key);remove(key);}
      }catch{pending.delete(key);remove(key);}
    }
  }catch{}
  for(const [key,item] of pending)if(!parsePendingChatEvent(key,item)){pending.delete(key);remove(key);}
  const entries=[...pending].sort((a,b)=>b[1].queuedAt-a[1].queuedAt);
  // Bound announcement metadata, never the separate transaction recovery lock.
  for(const [key] of entries.slice(MAX_QUEUED_EVENTS)){pending.delete(key);remove(key);}
  return pending;
}
export function queueChatEvent(owner:string,request:ChatEventRequest,awaitingConfirmation=false):void{
  if(CHAT_NETWORK!=='mainnet-beta')return;
  const key=prefix+request.signature;
  const old=snapshot().get(key);
  if(old&&old.owner!==owner)return;
  const item=parsePendingChatEvent(key,{...request,owner,queuedAt:old?.queuedAt??Date.now(),awaitingConfirmation});
  if(!item)return;
  store(key,item);
  snapshot();
}
// Announcement retry only; this module cannot send a Solana transaction.
export async function flushChatEvents(owner:string,connection?:Connection,isCurrent:()=>boolean=()=>true):Promise<void>{
  const db=chatClient;
  if(!db||CHAT_NETWORK!=='mainnet-beta'||!isChatWallet(owner)||active.has(owner)||!isCurrent())return;
  active.add(owner);
  try{
    const all=[...snapshot()].filter(([key,item])=>item.owner===owner&&(retryAfter.get(key)??0)<=Date.now()).sort((a,b)=>a[1].queuedAt-b[1].queuedAt);
    const items=[...all.filter(([,item])=>!item.awaitingConfirmation).slice(0,10),...all.filter(([,item])=>item.awaitingConfirmation).slice(0,10)];
    if(!items.length)return;
    const {data,error}=await db.auth.getUser();
    if(error||!isCurrent()||!hasWalletIdentity(data.user,owner))return;
    const awaiting=items.filter(([,item])=>item.awaitingConfirmation);
    if(awaiting.length&&connection){
      try{
        if(verifiedConnection!==connection){
          if(await connection.getGenesisHash()!==CHAT_GENESIS["mainnet-beta"])return;
          verifiedConnection=connection;
        }
        const statuses=await connection.getSignatureStatuses(awaiting.map(([,item])=>item.signature),{searchTransactionHistory:true});
        if(!isCurrent())return;
        awaiting.forEach(([key,item],i)=>{
          const status=confirmedStatus(statuses.value[i]);
          if(status==='failed')remove(key);
          else if(status==='confirmed'){
            item.awaitingConfirmation=false;
            store(key,item);
          }
        });
      }catch{/* Keep uncertain signatures for later; confirmed items can proceed. */}
    }
    const latest=snapshot();
    let published=0;
    for(const [key] of items){
      if(!isCurrent())return;
      // Re-read in case another tab or RPC status check changed the entry.
      const item=latest.get(key);
      if(!item||item.owner!==owner||item.awaitingConfirmation)continue;
      // Bind each invocation to the verified session's access token rather
      // than allowing a wallet switch to silently select a different JWT.
      const session=await db.auth.getSession();
      if(!isCurrent()||session.error||session.data.session?.user.id!==data.user.id||!session.data.session?.access_token)return;
      if(published++>=10)break;
      const {error:failure}=await db.functions.invoke('dripz-chat-event-mainnet',{
        headers:{Authorization:'Bearer '+session.data.session.access_token},
        body:{signature:item.signature,kind:item.kind,roundId:item.roundId}
      });
      if(!failure)remove(key);
      else retryAfter.set(key,Date.now()+60000);
      // A rejected announcement may not be finalized yet; retain with backoff.
    }
  }catch{/* No payment retry. */}
  finally{active.delete(owner);}
}
