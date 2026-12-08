-- ============================================================================
-- KibangouTV - Schéma PostgreSQL / Supabase (Production)
-- Exécuter ce script une seule fois dans : Supabase Dashboard -> SQL Editor
-- ============================================================================

create table if not exists public.kib_kv_store (
  key text primary key,
  value jsonb not null,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.kib_users (
  email text primary key,
  referral_code text,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists idx_kib_users_referral_code on public.kib_users (referral_code);

create table if not exists public.kib_wallets (
  email text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.kib_wallet_txns (
  id text primary key,
  email text not null,
  ref text unique,
  ts bigint not null default 0,
  data jsonb not null default '{}'::jsonb
);
create index if not exists idx_kib_wallet_txns_email_ts on public.kib_wallet_txns (email, ts desc);

create table if not exists public.kib_user_sync (
  email text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.kib_referrals (
  sponsor_email text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.kib_sub_shares (
  owner_email text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.kib_ambassador_payouts (
  email text primary key,
  data jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

-- Sécurité Zero-Trust : bloquer tout accès anonyme public (seul le serveur Vercel via service_role y accède)
alter table public.kib_kv_store enable row level security;
alter table public.kib_users enable row level security;
alter table public.kib_wallets enable row level security;
alter table public.kib_wallet_txns enable row level security;
alter table public.kib_user_sync enable row level security;
alter table public.kib_referrals enable row level security;
alter table public.kib_sub_shares enable row level security;
alter table public.kib_ambassador_payouts enable row level security;

-- Fonction ACID idempotente pour créditer des Kibangou Coins sans race condition
create or replace function public.kib_credit_coins_idempotent(
  p_id text,
  p_email text,
  p_amount integer,
  p_type text,
  p_note text,
  p_ref text,
  p_ts bigint
)
returns boolean
language plpgsql
security definer
as $$
declare
  clean_email text := lower(trim(coalesce(p_email, '')));
  clean_ref text := nullif(trim(coalesce(p_ref, '')), '');
  txn_payload jsonb;
  prev_data jsonb;
  next_coins integer;
  next_earned integer;
begin
  if clean_email = '' or coalesce(p_amount, 0) <= 0 then
    return false;
  end if;

  txn_payload := jsonb_build_object(
    'id', p_id,
    'email', clean_email,
    'type', coalesce(p_type, 'reward'),
    'coins', p_amount,
    'amount', p_amount,
    'note', coalesce(p_note, ''),
    'description', coalesce(p_note, ''),
    'ref', clean_ref,
    'ts', p_ts,
    'date', p_ts
  );

  if clean_ref is not null then
    insert into public.kib_wallet_txns (id, email, ref, ts, data)
    values (p_id, clean_email, clean_ref, p_ts, txn_payload)
    on conflict (ref) do nothing;
    if not found then
      return false;
    end if;
  else
    insert into public.kib_wallet_txns (id, email, ref, ts, data)
    values (p_id, clean_email, null, p_ts, txn_payload);
  end if;

  select data into prev_data
  from public.kib_wallets
  where email = clean_email
  for update;

  if prev_data is null then
    prev_data := jsonb_build_object(
      'coins', 0,
      'earned', 0,
      'spent', 0,
      'viewingMinutes', 0,
      'dailyAdsWatched', 0,
      'dailyAdsDate', ''
    );
  end if;

  next_coins := coalesce((prev_data->>'coins')::integer, 0) + p_amount;
  next_earned := coalesce((prev_data->>'earned')::integer, 0) + p_amount;

  insert into public.kib_wallets (email, data, updated_at)
  values (
    clean_email,
    prev_data || jsonb_build_object('coins', next_coins, 'earned', next_earned),
    now()
  )
  on conflict (email) do update
  set data = excluded.data,
      updated_at = now();

  return true;
end;
$$;
