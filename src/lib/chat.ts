import { createClient, type User } from '@supabase/supabase-js';
import { readOnlyMode } from '../solana/deployment';
import { safeChatEndpoint, resilientSessionStorage } from './chatSafety';

export type ChatNetwork = 'mainnet-beta';
export const CHAT_NETWORK: ChatNetwork = 'mainnet-beta';
export const CHAT_GENESIS: Record<ChatNetwork,string> = {
  'mainnet-beta': '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
};
export const CHAT_TABLE = 'dripz_chat_messages' as const;
export const CHAT_NETWORK_LABEL = 'Mainnet';
export type ChatDbRow = {id: string; network: ChatNetwork; created_at: string; account_id: string; display_name: string; level: number; text: string};
export type ChatEventRow = {
  id: string; network: ChatNetwork; event_type: 'player_tip' | 'airdrop_tip' | 'jackpot_win' | 'coinflip_win';
  signature: string; sender_wallet: string; recipient_wallet: string | null;
  amount_lamports: string; game_round_id: string | null; airdrop_round_id: string | null; created_at: string;
};
export const CHAT_EVENTS_TABLE = 'dripz_chat_events' as const;
type ChatDatabase = {public: {Tables: {dripz_chat_events: {Row: ChatEventRow; Insert: never; Update: never; Relationships: []}; dripz_chat_messages: {Row: ChatDbRow; Insert: never; Update: never; Relationships: []}}; Views: Record<never,never>; Functions: {
  dripz_chat_network_v2: {Args: {p_network: ChatNetwork}; Returns: string | null};
  dripz_chat_send: {Args: {p_network: string; p_wallet: string; p_text: string; p_reply_id: string | null}; Returns: ChatDbRow};
  dripz_chat_heartbeat: {Args: {p_network: string; p_wallet: string}; Returns: boolean};
  dripz_chat_online: {Args: {p_network: string}; Returns: number};
}; Enums: Record<never,never>; CompositeTypes: Record<never,never>}};
const url = String(import.meta.env.VITE_SUPABASE_URL || '').trim();
const key = String(import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();
function createChatClient() {
  if (readOnlyMode || !CHAT_NETWORK || !url || !key || key.startsWith('sb_secret_')) return null;
  // Reject legacy JWT service-role keys as well as modern secret keys.
  try {
    if (key.split('.').length === 3) {
      const payload = key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      if (JSON.parse(atob(payload)).role !== 'anon') return null;
    } else if (!key.startsWith('sb_publishable_')) return null;
    if (!safeChatEndpoint(url)) return null;
    const parsed = new URL(url);
    return createClient<ChatDatabase>(url, key, {auth: {
      storageKey: `dripz-chat-auth-v1-${CHAT_NETWORK}-${parsed.host}`,
      storage: resilientSessionStorage(() => window.sessionStorage),
      persistSession: true, autoRefreshToken: true, detectSessionInUrl: false,
    }});
  } catch { return null; }
}
export const chatClient = createChatClient();
// This only controls UI readiness. SQL independently verifies auth.identities.
export function hasWalletIdentity(user: User | null | undefined, wallet: string | null): boolean {
  // Supabase Auth serializes the verified provider_id as identity.id, not identity_id.
  // The provider ID contains the exact case-sensitive address authenticated by SIWS.
  // Never use user_metadata or app-supplied wallet metadata as proof of ownership.
  if (!wallet || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet) || !user) return false;
  const providerId = `web3:solana:${wallet}`;
  return !!user.identities?.some(i => i.provider === 'web3' && i.id === providerId && i.user_id === user.id);
}
