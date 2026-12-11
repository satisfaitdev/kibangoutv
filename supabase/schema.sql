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


-- ============================================================================
-- Synced from migrations/002_security_hardening_and_audit.sql
-- ============================================================================

create table if not exists public.kib_audit_logs (
  id text primary key,
  action text not null,
  actor text not null,
  target text not null default '',
  detail text not null default '',
  severity text not null default 'info',
  ts bigint not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists idx_kib_audit_logs_ts on public.kib_audit_logs (ts desc);

create table if not exists public.kib_payment_events (
  id text primary key,
  payment_id text not null,
  event_type text not null,
  status text not null default '',
  verified boolean not null default false,
  payload jsonb not null default '{}'::jsonb,
  ts bigint not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists idx_kib_payment_events_pid on public.kib_payment_events (payment_id, ts desc);

create table if not exists public.kib_delivered_payments (
  payment_id text primary key,
  email text not null,
  plan_id text not null,
  amount_fcfa numeric not null default 0,
  currency text not null default 'XAF',
  metadata jsonb not null default '{}'::jsonb,
  delivered_at timestamptz not null default now()
);

alter table public.kib_audit_logs enable row level security;
alter table public.kib_payment_events enable row level security;
alter table public.kib_delivered_payments enable row level security;

create or replace function public.kib_debit_coins_idempotent(
  p_id text,
  p_email text,
  p_amount integer,
  p_type text,
  p_note text,
  p_ref text,
  p_ts bigint
)
returns jsonb
language plpgsql
security definer
as $$
declare
  clean_email text := lower(trim(coalesce(p_email, '')));
  clean_ref text := nullif(trim(coalesce(p_ref, '')), '');
  txn_payload jsonb;
  prev_data jsonb;
  cur_coins integer;
  next_coins integer;
  next_spent integer;
begin
  if clean_email = '' or coalesce(p_amount, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'Paramètres invalides.');
  end if;

  select data into prev_data
  from public.kib_wallets
  where email = clean_email
  for update;

  cur_coins := coalesce((prev_data->>'coins')::integer, 0);
  if cur_coins < p_amount then
    return jsonb_build_object('ok', false, 'new_balance', cur_coins, 'error', 'Solde insuffisant.');
  end if;

  txn_payload := jsonb_build_object(
    'id', p_id,
    'email', clean_email,
    'type', coalesce(p_type, 'spend'),
    'coins', -p_amount,
    'amount', -p_amount,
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
      return jsonb_build_object('ok', false, 'duplicate', true, 'new_balance', cur_coins, 'error', 'Opération déjà exécutée.');
    end if;
  else
    insert into public.kib_wallet_txns (id, email, ref, ts, data)
    values (p_id, clean_email, null, p_ts, txn_payload);
  end if;

  next_coins := greatest(0, cur_coins - p_amount);
  next_spent := coalesce((prev_data->>'spent')::integer, 0) + p_amount;

  update public.kib_wallets
  set data = coalesce(prev_data, '{}'::jsonb) || jsonb_build_object('coins', next_coins, 'spent', next_spent),
      updated_at = now()
  where email = clean_email;

  return jsonb_build_object('ok', true, 'new_balance', next_coins);
end;
$$;
