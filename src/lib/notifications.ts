import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { chatClient, CHAT_NETWORK } from '@/lib/chat';

export type NavNotification = {
  id: string; title: string; body: string; image_url: string | null;
  created_at: string; read: boolean; is_pinned: boolean; is_welcome: boolean;
};
type Inbox = { items: NavNotification[]; unread_count: number; total_count: number };
type NotificationAction = 'read' | 'delete';
type NotificationDatabase = { public: {
  Tables: Record<never, never>; Views: Record<never, never>;
  Functions: {
    dripz_notifications_list: { Args: { p_network: string; p_wallet: string; p_offset: number }; Returns: Inbox };
    dripz_notifications_update: { Args: { p_network: string; p_wallet: string; p_id: string; p_action: NotificationAction }; Returns: boolean };
  }; Enums: Record<never, never>; CompositeTypes: Record<never, never>;
}};
// Only extend the type of the existing authenticated client, never create a second session.
const db = chatClient as unknown as SupabaseClient<NotificationDatabase> | null;
const EMPTY: Inbox = { items: [], unread_count: 0, total_count: 0 };
export const NOTIFICATION_PAGE_SIZE = 50;
function message(error: unknown) {
  return error instanceof Error ? error.message : String((error as { message?: unknown } | null)?.message ?? 'Notifications unavailable. Try again.');
}

export function useNotifications(wallet: string | null, verified: boolean, open: boolean) {
  const owner = verified && wallet && CHAT_NETWORK ? `${CHAT_NETWORK}:${wallet}` : null;
  const active = useRef(owner);
  active.current = owner;
  const sequence = useRef(0);
  const busyRef = useRef<{owner: string; id: string} | null>(null);
  const [pageState, setPageState] = useState<{owner: string; page: number} | null>(null);
  const page = owner && pageState?.owner === owner ? pageState.page : 0;
  const [state, setState] = useState<{owner: string; page: number; data: Inbox} | null>(null);
  const [errorState, setError] = useState<{owner: string; message: string} | null>(null);
  const [loadingState, setLoading] = useState<string | null>(null);
  const [busyState, setBusy] = useState<{owner: string; id: string} | null>(null);
  const currentData = state?.owner === owner ? state?.data ?? EMPTY : EMPTY;
  const items = state?.owner === owner && state?.page === page ? currentData.items : [];
  const setPage = useCallback((next: number) => {
    if (owner && active.current === owner) setPageState({owner,page:Math.max(0,Math.floor(next))});
  }, [owner]);

  const refresh = useCallback(async () => {
    if (!owner || !wallet || !CHAT_NETWORK || !db || active.current !== owner) return;
    const ticket = ++sequence.current;
    const valid = () => active.current === owner && sequence.current === ticket;
    setLoading(owner);
    try {
      const {data,error} = await db.rpc('dripz_notifications_list', {
        p_network: CHAT_NETWORK,p_wallet: wallet,p_offset:page*NOTIFICATION_PAGE_SIZE,
      });
      if (!valid()) return;
      if (error) throw error;
      if (!data || !Array.isArray(data.items) || !Number.isSafeInteger(data.unread_count) || !Number.isSafeInteger(data.total_count)) throw new Error('Invalid notifications response');
      setState({owner,page,data});
      setError(null);
      const lastPage = Math.max(0, Math.ceil(data.total_count/NOTIFICATION_PAGE_SIZE)-1);
      if(page>lastPage) setPageState({owner,page:lastPage});
    } catch (e) {
      if(valid()) setError({owner,message:message(e)});
    } finally {
      if(valid()) setLoading(null);
    }
  }, [owner,wallet,page]);

  useEffect(() => {
    if (!owner) { sequence.current++; setState(null); setPageState(null); setError(null); setLoading(null); return; }
    if (!db) { setError({owner,message:'Notification database is not configured.'}); return; }
    void refresh();
    const timer = window.setInterval(() => { if (!busyRef.current || busyRef.current.owner !== owner) void refresh(); }, 20000);
    const focus = () => { if (!busyRef.current || busyRef.current.owner !== owner) void refresh(); };
    window.addEventListener('focus',focus);
    return () => { sequence.current++; window.clearInterval(timer); window.removeEventListener('focus',focus); };
  }, [owner,refresh]);
  useEffect(() => { if(open && (!busyRef.current || busyRef.current.owner !== owner)) void refresh(); }, [open,owner,refresh]);

  const update = useCallback(async (id: string, action: NotificationAction) => {
    if (!owner || !wallet || !CHAT_NETWORK || !db || active.current !== owner || busyRef.current) return;
    const operation = {owner,id};
    busyRef.current = operation; setBusy(operation); setError(null);
    sequence.current++; // Discard a pre-mutation polling response.
    try {
      const {data,error} = await db.rpc('dripz_notifications_update', {p_network:CHAT_NETWORK,p_wallet:wallet,p_id:id,p_action:action});
      if (error || data !== true) throw error ?? new Error('Notification update was not confirmed.');
      if(active.current !== owner) return;
      // Reflect confirmed server write even if the subsequent refresh fails.
      setState(prev => {
        if(prev?.owner !== owner) return prev;
        const target=prev.data.items.find(item=>item.id===id);
        if(!target) return prev;
        return {...prev,data:{items:action==='delete'?prev.data.items.filter(item=>item.id!==id):prev.data.items.map(item=>item.id===id?{...item,read:true}:item),unread_count:Math.max(0,prev.data.unread_count-(target.read?0:1)),total_count:Math.max(0,prev.data.total_count-(action==='delete'?1:0))}};
      });
      await refresh();
    } catch (e) {
      if(active.current===owner) { setError({owner,message:message(e)}); setLoading(null); }
    } finally {
      if(busyRef.current===operation) {busyRef.current=null;setBusy(null);}
    }
  }, [owner,wallet,refresh]);
  return {items, unreadCount:currentData.unread_count,totalCount:currentData.total_count,page,setPage,refresh,update,
    error: errorState?.owner===owner?errorState.message:'',
    loading: !!owner && (loadingState===owner || (state?.owner!==owner && errorState?.owner!==owner)),
    busy:busyState?.owner===owner?busyState.id:null};
}
