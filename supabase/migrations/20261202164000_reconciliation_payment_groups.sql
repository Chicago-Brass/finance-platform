-- The loan rule is sourced from an invoice line, so its verified settlement is recorded separately.
create table if not exists reconciliation_private.payment_links (
  journal_entry_id uuid primary key references public.journal_entries(id) on delete cascade,
  payment_record_id text not null check (payment_record_id ~ '^rec[A-Za-z0-9]{14}$')
);
alter table reconciliation_private.payment_links enable row level security;
create policy reconciliation_payment_links_read on reconciliation_private.payment_links for select to authenticated
  using ((select public.current_app_role()) is not null);
revoke all on table reconciliation_private.payment_links from public, anon, authenticated;
grant select on table reconciliation_private.payment_links to authenticated;
grant usage on schema reconciliation_private to service_role;
grant insert on table reconciliation_private.payment_links to service_role;

-- A payment can touch two statement accounts or have activity in both directions.
create or replace function reconciliation_private.payment_group(
  p_table text, p_record text, p_reversal boolean, p_source_date date, p_entry_date date,
  p_cycle uuid, p_account text, p_debit boolean, p_line bigint
)
returns text language sql immutable security invoker set search_path = '' as $$
  select case when p_table = 'tblR61NG9i0giid28' and p_record ~ '^rec[A-Za-z0-9]{14}$' and not p_reversal
    then concat_ws('/', 'payment', p_account, p_record,
      to_char(coalesce(p_source_date, p_entry_date), 'YYYY-MM-DD'), coalesce(p_cycle::text, '-'),
      case when p_debit then 'debit' else 'credit' end)
    else 'line/' || p_line::text end
$$;

create or replace function reconciliation_private.grouped_activity(p_session public.bank_reconciliations)
returns table (line_id text, group_key text, payload jsonb)
language sql stable security invoker set search_path = '' as $$
  select activity.line_id, k.group_key, to_jsonb(activity) || jsonb_build_object(
    'group_key', k.group_key, 'rule_code', j.rule_code,
    'payment_record_id', coalesce(links.payment_record_id, case when j.source_table = 'tblR61NG9i0giid28' then j.source_record_id end))
  from reconciliation_private.activity(p_session) activity
  join public.journal_lines l on l.id = activity.line_id::bigint
  join public.journal_entries j on j.id = l.entry_id
  left join reconciliation_private.payment_links links on links.journal_entry_id = j.id
  cross join lateral (select reconciliation_private.payment_group(
    case when links.payment_record_id is not null then 'tblR61NG9i0giid28' else j.source_table end,
    coalesce(links.payment_record_id, j.source_record_id),
    j.reverses_entry_id is not null, j.source_date, j.entry_date, j.posting_cycle,
    l.account_code, l.debit > l.credit, l.id) as group_key) k
$$;

revoke all on function reconciliation_private.payment_group(text,text,boolean,date,date,uuid,text,boolean,bigint) from public, anon;
grant execute on function reconciliation_private.payment_group(text,text,boolean,date,date,uuid,text,boolean,bigint) to authenticated;
revoke all on function reconciliation_private.grouped_activity(public.bank_reconciliations) from public, anon;
grant execute on function reconciliation_private.grouped_activity(public.bank_reconciliations) to authenticated;

create or replace function public.reconciliation_activity(p_id uuid)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select case when r.finished_at is null then (
    select coalesce(jsonb_agg(a.payload order by a.payload ->> 'entry_date' desc, (a.payload ->> 'entry_number')::bigint desc, a.line_id), '[]'::jsonb)
    from reconciliation_private.grouped_activity(r) a
  ) else coalesce(r.outstanding, '[]'::jsonb) || (
    select coalesce(jsonb_agg(v), '[]'::jsonb) from jsonb_each(r.cleared) val(k,v)
  ) end
  from public.bank_reconciliations r where r.id = p_id
$$;

create or replace function reconciliation_private.change(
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
  selected_ids text[];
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
  elsif p_action in ('clear', 'clear_group', 'unclear_group') then
    with eligible as materialized (select * from reconciliation_private.grouped_activity(session))
    select jsonb_object_agg(a.line_id, a.payload), array_agg(a.line_id)
      into line, selected_ids
    from eligible a
    join eligible anchor on anchor.line_id = p_line and
      (case when p_action = 'clear' then a.line_id = anchor.line_id else a.group_key = anchor.group_key end);
    if selected_ids is null then raise exception 'This posted transaction is no longer eligible. Reload the draft.'; end if;
    update public.bank_reconciliations set cleared = case when p_action = 'unclear_group'
      then cleared - selected_ids else cleared || line end
      where id = p_id returning * into session;
  elsif p_action = 'discard' then
    delete from public.bank_reconciliations where id = p_id;
  elsif p_action = 'finish' then
    if p_confirmed is distinct from true then raise exception 'Confirm that you checked every transaction on the statement.'; end if;
    select coalesce(jsonb_object_agg(a.line_id, a.payload), '{}'::jsonb)
      into activity from reconciliation_private.grouped_activity(session) a;
    if exists (
      select from jsonb_each(session.cleared) x
      where activity -> x.key is null or activity -> x.key -> 'amount_cents' <> x.value -> 'amount_cents'
        or activity -> x.key -> 'entry_date' <> x.value -> 'entry_date'
    ) then raise exception 'A cleared journal changed. Reload the draft and review the affected entries.'; end if;
    if exists (
      select from jsonb_each(activity) x
      group by x.value ->> 'group_key'
      having bool_or(session.cleared ? x.key) and not bool_and(session.cleared ? x.key)
    ) then raise exception 'A payment is partly reconciled. Review its remaining lines before finishing.'; end if;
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

create or replace function public.reconciliation_account_summaries(p_as_of date)
returns table (
  code text, name text, ledger_cents bigint, last_statement_end date, last_ending_cents bigint,
  unreconciled_count bigint, unreconciled_cents bigint
)
language sql stable security invoker set search_path = '' as $$
  select a.code, a.name, coalesce((balance.balance * 100)::bigint, 0),
         previous.statement_end, previous.ending_cents, remaining.line_count, remaining.amount_cents
  from public.accounts a
  left join public.get_trial_balance(p_as_of) balance on balance.account_number = a.code
  left join lateral (
    select r.statement_end, r.ending_cents, min(r.statement_start) over () as first_statement_start
    from public.bank_reconciliations r
    where r.account_code = a.code and r.finished_at is not null
    order by r.statement_end desc limit 1
  ) previous on true
  cross join lateral (
    select count(distinct reconciliation_private.payment_group(
             case when links.payment_record_id is not null then 'tblR61NG9i0giid28' else j.source_table end,
             coalesce(links.payment_record_id, j.source_record_id),
             j.reverses_entry_id is not null, j.source_date, j.entry_date, j.posting_cycle,
             l.account_code, l.debit > l.credit, l.id)) as line_count,
           coalesce((100 * sum(case when a.normal_balance = 'credit' then l.credit - l.debit else l.debit - l.credit end))::bigint, 0) as amount_cents
    from public.journal_lines l
    join public.journal_entries j on j.id = l.entry_id
    left join reconciliation_private.payment_links links on links.journal_entry_id = j.id
    where l.account_code = a.code and j.status = 'posted'
      and j.entry_date between coalesce(previous.first_statement_start, '-infinity'::date) and p_as_of
      and l.debit <> l.credit
      and not exists (
        select from public.bank_reconciliations r
        where r.account_code = a.code and r.finished_at is not null and r.cleared ? l.id::text
      )
  ) remaining
  where a.active and a.is_postable and (a.is_bank or a.subtype = 'credit_card')
  order by a.code
$$;

