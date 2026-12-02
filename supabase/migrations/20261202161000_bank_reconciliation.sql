alter table public.journal_entries add column if not exists vendor_type text;

create or replace function ledger_private.copy_reversal_display_fields() returns trigger
language plpgsql set search_path = '' as $$
begin
  select source_record_name, client_names, vendor_names, reference_number, vendor_type
    into new.source_record_name, new.client_names, new.vendor_names, new.reference_number, new.vendor_type
    from public.journal_entries where id = new.reverses_entry_id;
  return new;
end;
$$;

create schema if not exists reconciliation_private;
revoke all on schema reconciliation_private from public;
grant usage on schema reconciliation_private to authenticated;

create table public.bank_reconciliations (
  id uuid primary key default gen_random_uuid(),
  account_code text not null references public.accounts(code) on update cascade,
  statement_start date not null,
  statement_end date not null check (statement_end >= statement_start),
  opening_cents bigint not null check (abs(opening_cents) <= 99999999999999),
  ending_cents bigint not null check (abs(ending_cents) <= 99999999999999),
  cleared jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  finished_at timestamptz,
  finished_by uuid,
  outstanding jsonb,
  unique (account_code, statement_end)
);

create unique index bank_reconciliations_one_draft
  on public.bank_reconciliations (account_code) where finished_at is null;

alter table public.bank_reconciliations enable row level security;
revoke all on table public.bank_reconciliations from public, anon, authenticated;
grant select on table public.bank_reconciliations to authenticated;
create policy reconciliation_read on public.bank_reconciliations for select to authenticated
  using ((select public.current_app_role()) is not null);

create function reconciliation_private.activity(p_session public.bank_reconciliations)
returns table (
  line_id text, entry_number bigint, entry_date date, description text,
  counterparty text, reference_number text, amount_cents bigint, audit_link text, reversal boolean,
  vendor text, client text, invoice_ids text[], payment_date date, vendor_type text
)
language sql stable security invoker set search_path = '' as $$
  select l.id::text, j.entry_number::bigint, j.entry_date, j.description,
         coalesce(nullif(array_to_string(j.vendor_names, ', '), ''), nullif(array_to_string(j.client_names, ', '), ''), ''),
         coalesce(j.reference_number, ''),
         (100 * case when a.normal_balance = 'credit' then l.credit - l.debit else l.debit - l.credit end)::bigint,
         coalesce(l.audit_link, j.audit_link), j.reverses_entry_id is not null,
         coalesce(array_to_string(j.vendor_names, ', '), ''), coalesce(array_to_string(j.client_names, ', '), ''),
         coalesce(l.invoice_ref, '{}'::text[]),
         case when j.source_table = 'tblR61NG9i0giid28' then coalesce(j.source_date, j.entry_date) end, j.vendor_type
  from public.accounts a
  join public.journal_lines l on l.account_code = a.code
  join public.journal_entries j on j.id = l.entry_id
  where a.code = p_session.account_code and j.status = 'posted'
    and j.entry_date between (case when p_session.id is null then p_session.statement_start else (
      select min(r.statement_start) from public.bank_reconciliations r where r.account_code = p_session.account_code
    ) end) and p_session.statement_end
    and l.debit <> l.credit
    and (p_session.id is null or not exists (
      select from public.bank_reconciliations r
      where r.account_code = p_session.account_code and r.statement_end < p_session.statement_end
        and r.finished_at is not null and r.cleared ? l.id::text
    ))
$$;

create function public.reconciliation_preview(p_account text)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  with recent_account as (
    select max(j.entry_date) as last_date
    from public.accounts a
    join public.journal_lines l on l.account_code = a.code
    join public.journal_entries j on j.id = l.entry_id
    where a.code = p_account and (a.is_bank or a.subtype = 'credit_card')
      and a.active and a.is_postable and j.status = 'posted'
  )
  select coalesce(jsonb_agg(to_jsonb(a) order by a.entry_date desc, a.entry_number desc, a.line_id), '[]'::jsonb)
  from (
    select activity.* from recent_account
    cross join lateral reconciliation_private.activity(
      jsonb_populate_record(null::public.bank_reconciliations,
        jsonb_build_object('account_code', p_account, 'statement_start', last_date - 29, 'statement_end', last_date))
    ) activity
    order by activity.entry_date desc, activity.entry_number desc, activity.line_id
    limit 150
  ) a
$$;

create function public.reconciliation_activity(p_id uuid)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select case when r.finished_at is null then (
    select coalesce(jsonb_agg(to_jsonb(a) order by a.entry_date desc, a.entry_number desc, a.line_id), '[]'::jsonb)
    from reconciliation_private.activity(r) a
  ) else coalesce(r.outstanding, '[]'::jsonb) || (
    select coalesce(jsonb_agg(v), '[]'::jsonb) from jsonb_each(r.cleared) val(k,v)
  ) end
  from public.bank_reconciliations r where r.id = p_id
$$;

-- All transitions are serialized and validated against the posted ledger.
create function reconciliation_private.change(
  p_action text, p_account text, p_id uuid, p_start date, p_end date,
  p_opening bigint, p_ending bigint, p_line text, p_confirmed boolean
)
returns public.bank_reconciliations
language plpgsql security definer set search_path = '' as $$
declare
  session public.bank_reconciliations;
  previous public.bank_reconciliations;
  account public.accounts;
  activity jsonb;
  line jsonb;
  total bigint;
begin
  if auth.uid() is null or coalesce(public.current_app_role(), '') not in ('finance', 'admin') then
    raise exception using errcode = '42501', message = 'Finance access is required to reconcile an account.';
  end if;
  if p_action = 'start' then
    select * into account from public.accounts a
      where a.code = p_account and a.active and a.is_postable and (a.is_bank or a.subtype = 'credit_card');
    if not found then raise exception 'Select a bank or credit card account.'; end if;
    perform pg_advisory_xact_lock(hashtextextended('bank-reconciliation:' || p_account, 0));
    if exists (select from public.bank_reconciliations where account_code = p_account and finished_at is null) then
      raise exception 'This account already has a draft reconciliation.';
    end if;
    if p_start is null or p_end is null or p_start > p_end or p_opening is null or p_ending is null
       or p_opening not between -99999999999999 and 99999999999999
       or p_ending not between -99999999999999 and 99999999999999 then
      raise exception 'Enter valid statement dates and balances.';
    end if;
    select * into previous from public.bank_reconciliations
      where account_code = p_account and finished_at is not null order by statement_end desc limit 1;
    if previous.id is not null then
      if p_start <> previous.statement_end + 1 or p_opening <> previous.ending_cents then
        raise exception 'Use the day after the last statement and its ending balance.';
      end if;
    else
      select coalesce(sum((100 * case when account.normal_balance = 'credit' then l.credit - l.debit else l.debit - l.credit end)::bigint), 0)
        into total from public.journal_lines l join public.journal_entries j on j.id = l.entry_id
        where l.account_code = p_account and j.status = 'posted' and j.entry_date < p_start;
      if total <> p_opening then
        raise exception 'The beginning balance differs from the posted ledger. Verify the first statement or enter the missing opening balance in the ledger.';
      end if;
    end if;
    insert into public.bank_reconciliations (account_code, statement_start, statement_end, opening_cents, ending_cents, created_by)
      values (p_account, p_start, p_end, p_opening, p_ending, auth.uid()) returning * into session;
    return session;
  end if;

  select * into session from public.bank_reconciliations where id = p_id for update;
  if not found or session.finished_at is not null then raise exception 'This reconciliation is no longer an open draft.'; end if;

  if p_action = 'unclear' then
    update public.bank_reconciliations set cleared = cleared - p_line where id = p_id returning * into session;
  elsif p_action = 'clear' then
    select to_jsonb(a) into line from reconciliation_private.activity(session) a where a.line_id = p_line;
    if line is null then raise exception 'This posted ledger line is no longer eligible. Reload the draft.'; end if;
    update public.bank_reconciliations set cleared = cleared || jsonb_build_object(p_line, line) where id = p_id returning * into session;
  elsif p_action = 'discard' then
    delete from public.bank_reconciliations where id = p_id;
  elsif p_action = 'finish' then
    if p_confirmed is distinct from true then raise exception 'Confirm that you checked every transaction on the statement.'; end if;
    select coalesce(jsonb_object_agg(a.line_id, to_jsonb(a)), '{}'::jsonb)
      into activity from reconciliation_private.activity(session) a;
    if exists (
      select from jsonb_each(session.cleared) x
      where activity -> x.key is null or activity -> x.key -> 'amount_cents' <> x.value -> 'amount_cents'
        or activity -> x.key -> 'entry_date' <> x.value -> 'entry_date'
    ) then raise exception 'A cleared journal changed. Reload the draft and review the affected entries.'; end if;
    select coalesce(sum((x.value ->> 'amount_cents')::bigint), 0)
      into total from jsonb_each(session.cleared) x;
    if session.opening_cents + total <> session.ending_cents then
      raise exception 'The cleared balance must match the statement ending balance.';
    end if;
    update public.bank_reconciliations set finished_at = now(), finished_by = auth.uid(),
      cleared = (select coalesce(jsonb_object_agg(x.key, x.value), '{}'::jsonb) from jsonb_each(activity) x where session.cleared ? x.key),
      outstanding = (select coalesce(jsonb_agg(x.value), '[]'::jsonb) from jsonb_each(activity) x where not (session.cleared ? x.key))
      where id = p_id returning * into session;
  else
    raise exception 'Invalid reconciliation action.';
  end if;
  return session;
end
$$;

create function public.change_bank_reconciliation(
  p_action text, p_account text default null, p_id uuid default null,
  p_start date default null, p_end date default null, p_opening bigint default null,
  p_ending bigint default null, p_line text default null, p_confirmed boolean default false
)
returns jsonb
language sql security invoker set search_path = '' as $$
  select to_jsonb(reconciliation_private.change(p_action, p_account, p_id, p_start, p_end, p_opening, p_ending, p_line, p_confirmed))
$$;

revoke all on function reconciliation_private.activity(public.bank_reconciliations) from public, anon;
revoke all on function public.reconciliation_preview(text) from public, anon;
revoke all on function public.reconciliation_activity(uuid) from public, anon;
revoke all on function reconciliation_private.change(text,text,uuid,date,date,bigint,bigint,text,boolean) from public, anon;
revoke all on function public.change_bank_reconciliation(text,text,uuid,date,date,bigint,bigint,text,boolean) from public, anon;
grant execute on function reconciliation_private.activity(public.bank_reconciliations) to authenticated;
grant execute on function public.reconciliation_preview(text) to authenticated;
grant execute on function public.reconciliation_activity(uuid) to authenticated;
grant execute on function reconciliation_private.change(text,text,uuid,date,date,bigint,bigint,text,boolean) to authenticated;
grant execute on function public.change_bank_reconciliation(text,text,uuid,date,date,bigint,bigint,text,boolean) to authenticated;
