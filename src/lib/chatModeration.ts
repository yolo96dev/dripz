import { useEffect, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { chatClient, CHAT_NETWORK } from "@/lib/chat";
import { useDripzAuth } from "@/lib/DripzAuthProvider";
import { allowedActions, durations, isWallet, parseModerationState, createSharedModerationScope, type ModerationAction, type ModerationState, type StaffRole } from "./chatModerationModel";

// OFF by default until the matching database migration and RPC permissions are installed.
export const moderationEnabled = import.meta.env.VITE_DRIPZ_CHAT_MODERATION === "1";
const CHANGE = "dripz-chat-moderation-changed-v1";
type Rpc = {rpc(name:string,args:Record<string,unknown>):PromiseLike<{data:unknown;error:unknown}>};
async function rpc(name:string,args:Record<string,unknown>) {
  if(!moderationEnabled||!chatClient||!CHAT_NETWORK) throw Error("Chat moderation unavailable");
  const result=await (chatClient as unknown as Rpc).rpc(name,args);
  if(result.error) throw Error("Moderation request could not be confirmed.");
  return result.data;
}

type SharedScope=ReturnType<typeof createSharedModerationScope<ModerationState>>;
const shared=new Map<string,{queue:SharedScope;users:number}>();
function acquireScope(scope:string,network:string,wallet:string|null){
  let entry=shared.get(scope);
  if(!entry){
    entry={users:0,queue:createSharedModerationScope(async()=>parseModerationState(await rpc("dripz_chat_moderation_state_v1",{p_network:network,p_wallet:wallet}),network,wallet))};
    shared.set(scope,entry);
  }
  entry.users++;
  const current=entry;
  const dispose=()=>{if(current.users===0&&!current.queue.writing&&shared.get(scope)===current)shared.delete(scope);};
  return {queue:current.queue,release:()=>{current.users--;dispose();},dispose};
}

export function useChatModeration(active=true, pollMs=30000) {
  const {publicKey,connected}=useWallet();
  const auth=useDripzAuth();
  const wallet=connected&&auth.verified ? publicKey?.toBase58()??null : null;
  const scope=active&&moderationEnabled&&CHAT_NETWORK ? CHAT_NETWORK+":"+(wallet??"public") : "";
  const [snapshot,setSnapshot]=useState<{scope:string;state:ModerationState;fresh:boolean}|null>(null);
  const [failure,setFailure]=useState("");
  const [busy,setBusy]=useState(false);
  const scopeRef=useRef(scope); scopeRef.current=scope;
  const writeLock=useRef(false);
  const groupRef=useRef<{scope:string;group:ReturnType<typeof acquireScope>}|null>(null);
  const generation=useRef(0);
  const refresh=useRef<()=>Promise<ModerationState|null>>(async()=>null);
  useEffect(()=>{
    const initialScope=scope;
    if(!initialScope||!CHAT_NETWORK) return;
    const network=CHAT_NETWORK;
    let stopped=false;
    const group=acquireScope(initialScope,network,wallet);
    groupRef.current={scope:initialScope,group};
    const available=()=>!stopped&&scopeRef.current===initialScope&&!writeLock.current&&!group.queue.writing;
    const load=async(force=false)=>{
      if(!available())return null;
      const current=++generation.current;
      const revision=group.queue.revision;
      const value=await group.queue.read(force);
      if(!available()||current!==generation.current||revision!==group.queue.revision)return null;
      if(value){setSnapshot({scope:initialScope,state:value,fresh:true});setFailure("");return value;}
      setSnapshot(old=>old?.scope===initialScope?{...old,fresh:false}:null);
      setFailure("Chat moderation is temporarily unavailable.");
      return null;
    };
    refresh.current=()=>load(true);
    const visible=()=>{if(!document.hidden)void load();};
    const resume=()=>{if(!document.hidden)void load(true);};
    window.addEventListener(CHANGE,resume);
    window.addEventListener("online",resume);
    window.addEventListener("focus",visible);
    document.addEventListener("visibilitychange",resume);
    const timer=window.setInterval(visible,pollMs);
    void load();
    return()=>{
      stopped=true;refresh.current=async()=>null;group.release();
      if(groupRef.current?.group===group)groupRef.current=null;
      window.clearInterval(timer);
      window.removeEventListener(CHANGE,resume);
      window.removeEventListener("online",resume);
      window.removeEventListener("focus",visible);
      document.removeEventListener("visibilitychange",resume);
    };
  },[scope,wallet,pollMs]);

  const state=snapshot?.scope===scope&&scope ? snapshot.state : null;
  const fresh=Boolean(state&&snapshot?.fresh);
  const ready=Boolean(fresh&&wallet&&state?.wallet===wallet);
  const role=ready&&wallet ? state?.roles[wallet] : undefined;
  const roles:Partial<Record<string,StaffRole>>=fresh&&state ? state.roles : {};
  const muted=new Set(state?.personalMutes.map(m=>m.wallet)??[]);

  async function mutate(name:string, params:Record<string,unknown>, verify?:(s:ModerationState)=>boolean){
    if(!ready||!wallet||!CHAT_NETWORK||scopeRef.current!==scope||writeLock.current)throw Error("Sign in and wait for moderation to become available.");
    const network=CHAT_NETWORK, originalScope=scope;
    const group=groupRef.current;
    if(!group||group.scope!==scope||!group.group.queue.beginWrite())throw Error("Another moderation action is in progress.");
    writeLock.current=true; setBusy(true); ++generation.current;
    try{
      const data=await rpc(name,{p_network:network,p_wallet:wallet,...params});
      const next=parseModerationState(data,network,wallet);
      if(verify&&!verify(next))throw Error("Moderation change was not confirmed.");
      if(scopeRef.current!==originalScope||groupRef.current!==group)throw Error("Wallet changed. Reopen the moderation controls.");
      setSnapshot({scope:originalScope,state:next,fresh:true});setFailure("");
      return next;
    }catch(e){
      if(scopeRef.current===originalScope&&groupRef.current===group)setSnapshot(old=>old?.scope===originalScope?{...old,fresh:false}:null);
      throw e;
    }finally{
      group.group.queue.endWrite();group.group.dispose();
      writeLock.current=false;setBusy(false);
      window.dispatchEvent(new Event(CHANGE));
    }
  }
  return {
    enabled:moderationEnabled&&Boolean(CHAT_NETWORK),
    wallet, ready, role, roles, muted, state, busy, error:scope&&!fresh?failure:"",
    refresh:()=>refresh.current(),
    async setPersonalMute(target:string,value:boolean){
      if(!isWallet(target)||target===wallet)throw Error("Invalid player.");
      await mutate("dripz_chat_personal_mute_v1",{p_target:target,p_muted:value},s=>s.personalMutes.some(m=>m.wallet===target)===value);
    },
    async moderate(target:string, action:ModerationAction, reason:string, minutes:number|null, messageId?:string){
      const clean=reason.trim();
      if(!isWallet(target)||!allowedActions(role,roles[target],target===wallet,messageId).includes(action)||!clean||clean.length>500)throw Error("This moderation action is not available.");
      const choices=durations(action,role);
      if(choices.length?!choices.some(c=>c.minutes===minutes):minutes!==null)throw Error("Invalid duration.");
      await mutate("dripz_chat_moderate_v1",{p_target:target,p_action:action,p_reason:clean,p_duration_minutes:minutes,p_message_id:action==="delete_message"?messageId:null});
    }
  };
}
export type ChatModeration = ReturnType<typeof useChatModeration>;
