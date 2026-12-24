-- Dripz official notifications. Run as project owner AFTER official chat setup.
-- Reuses the verified Solana auth session and the existing project network lock.
begin;
do $$ begin
  if to_regprocedure('public.dripz_chat_network()') is null or public.dripz_chat_network() is null then
    raise exception 'Install official chat and configure its network before notifications';
  end if;
end $$;
create schema if not exists dripz_notifications_private;
revoke all on schema dripz_notifications_private from public, anon, authenticated;

-- Administrator-managed broadcast catalog (one row per announcement).
create table if not exists public.dripz_notification_announcements (
  id uuid primary key default gen_random_uuid(),
  network text not null default public.dripz_chat_network() check (network = 'mainnet-beta'),
  title text not null check (char_length(btrim(title)) between 1 and 150),
  body text not null check (char_length(btrim(body)) between 1 and 5000),
  image_url text check (image_url is null or (char_length(image_url)<=2048 and image_url ~ '^https://')),
  created_at timestamptz not null default now(),
  is_active boolean not null default true,
  is_pinned boolean not null default false,
  is_welcome boolean not null default false,
  unique(network,id)
);
create unique index if not exists dripz_notification_one_welcome on public.dripz_notification_announcements(network) where is_welcome;
create index if not exists dripz_notification_catalog_idx on public.dripz_notification_announcements(network,is_active,is_pinned desc,created_at desc,id desc);

-- Sparse state: no row needed until the user reads or dismisses a notification.
-- Deleted is a durable tombstone, NOT deletion of the broadcast itself.
create table if not exists dripz_notifications_private.receipts (
  network text not null,
  wallet text not null check (wallet ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  notification_id uuid not null,
  read_at timestamptz,
  deleted_at timestamptz,
  primary key(network,wallet,notification_id),
  foreign key(network,notification_id) references public.dripz_notification_announcements(network,id) on delete cascade
);
alter table public.dripz_notification_announcements enable row level security;
alter table dripz_notifications_private.receipts enable row level security;
revoke all on public.dripz_notification_announcements from public, anon, authenticated;
revoke all on dripz_notifications_private.receipts from public, anon, authenticated;

-- Seed exactly one welcome template per network. Never overwrite the operator's text.
insert into public.dripz_notification_announcements(network,title,body,is_welcome,is_pinned)
values(public.dripz_chat_network(),'Welcome to Dripz!',
'Welcome to Dripz! Explore our games, earn XP and discover your rewards. Good luck and have fun!',true,true)
on conflict (network) where is_welcome do nothing;

-- Do NOT call the chat ban check: a chat ban must not block account notices.
-- The identity check uses the trusted provider ID, never editable user metadata.
create or replace function dripz_notifications_private.require_wallet(p_network text,p_wallet text)
returns timestamptz language plpgsql stable security definer set search_path='' as $$
declare signup_at timestamptz;
begin
  if p_network is null or p_network is distinct from public.dripz_chat_network() then
    raise exception 'Notification network mismatch';
  end if;
  if auth.uid() is null or p_wallet is null or p_wallet !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then
    raise exception 'Sign in with your Solana wallet to view notifications';
  end if;
  select min(i.created_at) into signup_at from auth.identities i
    where i.user_id=auth.uid() and i.provider='web3' and i.provider_id='web3:solana:' || p_wallet;
  if signup_at is null then raise exception 'Verified Solana wallet required'; end if;
  return signup_at;
end $$;
revoke all on function dripz_notifications_private.require_wallet(text,text) from public,anon,authenticated;

-- All active broadcasts are visible to every verified wallet, including new signups.
-- The welcome template appears as one personal inbox item with the identity creation date.
-- Counts include every visible page, not merely the current 50 rows.
create or replace function public.dripz_notifications_list(p_network text,p_wallet text,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare signup_at timestamptz; result jsonb;
begin
  signup_at := dripz_notifications_private.require_wallet(p_network,p_wallet);
  if p_offset is null or p_offset < 0 then raise exception 'Invalid notification offset'; end if;
  with visible as (
    select a.id,a.title,a.body,a.image_url,
      case when a.is_welcome then signup_at else a.created_at end as created_at,
      a.is_pinned,a.is_welcome,(r.read_at is not null) as read
    from public.dripz_notification_announcements a
    left join dripz_notifications_private.receipts r on r.network=a.network and r.notification_id=a.id and r.wallet=p_wallet
    where a.network=p_network and a.is_active and r.deleted_at is null
  ), page as (
    select * from visible order by is_pinned desc,created_at desc,id desc limit 50 offset p_offset
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(to_jsonb(page) order by is_pinned desc,created_at desc,id desc) from page),'[]'::jsonb),
    'unread_count',(select count(*) from visible where not read),
    'total_count',(select count(*) from visible)
  ) into result;
  return result;
end $$;
revoke all on function public.dripz_notifications_list(text,text,integer) from public,anon,authenticated;
grant execute on function public.dripz_notifications_list(text,text,integer) to authenticated;

-- Idempotent operations; deletion cannot be undone by a concurrent mark-read.
create or replace function public.dripz_notifications_update(p_network text,p_wallet text,p_id uuid,p_action text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  perform dripz_notifications_private.require_wallet(p_network,p_wallet);
  if p_action is null or p_action not in ('read','delete') or p_id is null then raise exception 'Invalid notification action'; end if;
  if not exists(select 1 from public.dripz_notification_announcements a where a.network=p_network and a.id=p_id and a.is_active) then
    raise exception 'Notification is no longer available';
  end if;
  insert into dripz_notifications_private.receipts as r(network,wallet,notification_id,read_at,deleted_at)
  values(p_network,p_wallet,p_id,now(),case when p_action='delete' then now() else null end)
  on conflict(network,wallet,notification_id) do update set
    read_at=coalesce(r.read_at,excluded.read_at),deleted_at=coalesce(r.deleted_at,excluded.deleted_at);
  return true;
end $$;
revoke all on function public.dripz_notifications_update(text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.dripz_notifications_update(text,text,uuid,text) to authenticated;
notify pgrst, 'reload schema';
commit;

select public.dripz_chat_network() as network,
  (select count(*) from public.dripz_notification_announcements where network=public.dripz_chat_network() and is_welcome) as welcome_templates,
  has_function_privilege('authenticated','public.dripz_notifications_list(text,text,integer)','EXECUTE') as signed_in_can_read,
  has_function_privilege('anon','public.dripz_notifications_list(text,text,integer)','EXECUTE') as guest_can_read,
  has_table_privilege('authenticated','public.dripz_notification_announcements','INSERT') as player_can_publish,
  has_table_privilege('authenticated','dripz_notifications_private.receipts','UPDATE') as player_can_directly_edit_receipts;
