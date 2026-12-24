-- Run only after the official chat schema is installed.
-- Verified provider_id is assigned by Supabase Auth, not editable user metadata.
begin;
create or replace function dripz_chat_private.check_wallet(p_network text,p_wallet text) returns void
language plpgsql security definer set search_path = '' as $$
begin
 if p_network is distinct from public.dripz_chat_network() or p_network is null then raise exception 'Chat network mismatch'; end if;
 if auth.uid() is null or p_wallet is null or p_wallet !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' or not exists (
   select 1 from auth.identities i where i.user_id=auth.uid() and i.provider='web3'
   and i.provider_id='web3:solana:' || p_wallet
 ) then raise exception 'Verify the connected Solana wallet to chat'; end if;
 if exists(select 1 from dripz_chat_private.bans b where b.network=p_network and b.wallet=p_wallet and (b.expires_at is null or b.expires_at>clock_timestamp())) then
   raise exception 'Chat access restricted';
 end if;
end $$;
revoke all on function dripz_chat_private.check_wallet(text,text) from public, anon, authenticated;
commit;
