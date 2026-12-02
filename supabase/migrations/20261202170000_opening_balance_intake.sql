create table ledger_private.opening_balance_batches (
  id uuid primary key default gen_random_uuid(),
  opening_date date not null unique check (isfinite(opening_date)),
  journal_id uuid unique references public.journal_entries(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table ledger_private.opening_balance_lines (
  batch_id uuid not null references ledger_private.opening_balance_batches(id) on delete cascade,
  line_key text not null check (btrim(line_key) <> ''),
  account_code text not null references public.accounts(code),
  side text not null check (side in ('debit', 'credit')),
  amount numeric(18,2) not null check (amount > 0),
  notes text,
  audit_link text check (audit_link is null or audit_link like 'https://%'),
  source_record_id text,
  primary key (batch_id, line_key)
);

alter table ledger_private.opening_balance_batches enable row level security;
alter table ledger_private.opening_balance_lines enable row level security;
revoke all on ledger_private.opening_balance_batches, ledger_private.opening_balance_lines
  from public, anon, authenticated, service_role;
grant select on ledger_private.opening_balance_batches, ledger_private.opening_balance_lines to service_role;

create function ledger_private.stage_opening_balance_line(
  p_opening_date date, p_line_key text, p_account_code text, p_side text, p_amount numeric,
  p_notes text default null, p_audit_link text default null, p_source_record_id text default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  batch ledger_private.opening_balance_batches%rowtype;
begin
  if p_amount is null or not (p_amount > 0 and p_amount < 10000000000000000 and p_amount = round(p_amount,2)) then
    raise exception 'Opening balance amount must be positive and expressed in cents.';
  end if;
  if not exists (select 1 from public.accounts a where a.code = p_account_code and a.is_postable) then
    raise exception 'Opening balance requires a postable account.';
  end if;

  insert into ledger_private.opening_balance_batches (opening_date) values (p_opening_date)
    on conflict (opening_date) do nothing;
  select * into strict batch from ledger_private.opening_balance_batches
    where opening_date = p_opening_date for update;
  if batch.journal_id is not null then
    raise exception 'The opening balance batch is already posted.';
  end if;

  insert into ledger_private.opening_balance_lines
    (batch_id, line_key, account_code, side, amount, notes, audit_link, source_record_id)
  values
    (batch.id, p_line_key, p_account_code, p_side, p_amount, p_notes, p_audit_link, p_source_record_id)
  on conflict (batch_id, line_key) do update
    set account_code = excluded.account_code, side = excluded.side, amount = excluded.amount,
        notes = excluded.notes, audit_link = excluded.audit_link, source_record_id = excluded.source_record_id;
  return batch.id;
end
$$;

create function ledger_private.post_opening_balance_batch(p_batch_id uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  batch ledger_private.opening_balance_batches%rowtype;
  line_count integer;
  debit_total numeric;
  credit_total numeric;
  new_journal_id uuid;
begin
  select * into batch from ledger_private.opening_balance_batches where id = p_batch_id for update;
  if not found then raise exception 'Opening balance batch does not exist.'; end if;
  if batch.journal_id is not null then return batch.journal_id; end if;

  select count(*), coalesce(sum(l.amount) filter (where l.side = 'debit'),0),
         coalesce(sum(l.amount) filter (where l.side = 'credit'),0)
    into line_count, debit_total, credit_total
    from ledger_private.opening_balance_lines l where l.batch_id = batch.id;
  if line_count < 2 or debit_total <> credit_total then
    raise exception 'Opening balances do not balance (debits %, credits %).', debit_total, credit_total;
  end if;
  if line_count > 32767 then raise exception 'Opening balance batch exceeds the journal line limit.'; end if;

  insert into public.journal_entries
    (entry_date, source_date, description, transaction_type, source_system, source_table, source_record_id, source_record_name)
  values
    (batch.opening_date, batch.opening_date, 'Opening balances', 'Opening balance',
     'system', 'opening_balance_batches', batch.id::text, 'Opening balances')
  returning id into new_journal_id;

  insert into public.journal_lines (entry_id, line_no, account_code, debit, credit, notes, audit_link, airtable_record_id)
  select new_journal_id, row_number() over (order by l.line_key), l.account_code,
         case when l.side = 'debit' then l.amount else 0 end,
         case when l.side = 'credit' then l.amount else 0 end,
         l.notes, l.audit_link, l.source_record_id
  from ledger_private.opening_balance_lines l where l.batch_id = batch.id;

  update public.journal_entries set status = 'posted' where id = new_journal_id;
  update ledger_private.opening_balance_batches set journal_id = new_journal_id where id = batch.id;
  return new_journal_id;
end
$$;

revoke all on function ledger_private.stage_opening_balance_line(date,text,text,text,numeric,text,text,text),
  ledger_private.post_opening_balance_batch(uuid) from public, anon, authenticated, service_role;
grant execute on function ledger_private.stage_opening_balance_line(date,text,text,text,numeric,text,text,text),
  ledger_private.post_opening_balance_batch(uuid) to service_role;
