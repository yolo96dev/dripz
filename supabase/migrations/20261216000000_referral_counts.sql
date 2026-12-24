create table if not exists public.dripz_referral_counts (
 referrer text primary key,
 referral_count integer not null check (referral_count >= 0),
 indexed_at timestamptz not null default now()
);
alter table public.dripz_referral_counts enable row level security;
revoke all on public.dripz_referral_counts from anon, authenticated;
grant select, insert, update on public.dripz_referral_counts to service_role;
