-- ============================================================================
-- KibangouTV - Migration 002 : Durcissement sécurité, débits ACID, audit & paiements
-- Exécuter dans Supabase SQL Editor (idempotent)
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

-- Fonction ACID idempotente pour débiter des Kibangou Coins sans solde négatif ni double dépense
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
