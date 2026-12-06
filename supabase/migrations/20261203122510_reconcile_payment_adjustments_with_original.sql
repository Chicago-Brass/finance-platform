-- A cash decrease must stay in the original payment group even if its journal
-- line is on the opposite side. Keep the existing direction key for ordinary entries.
create function reconciliation_private.adjustment_group_debit(p_original uuid, p_account text, p_debit boolean)
returns boolean language sql stable security invoker set search_path = '' as $$
  select coalesce(
    case when bool_and(l.debit > l.credit) = bool_or(l.debit > l.credit)
      then bool_and(l.debit > l.credit) end,
    p_debit)
  from public.journal_lines l
  where l.entry_id = p_original and l.account_code = p_account and l.debit <> l.credit
$$;

revoke all on function reconciliation_private.adjustment_group_debit(uuid,text,boolean) from public, anon;
grant execute on function reconciliation_private.adjustment_group_debit(uuid,text,boolean) to authenticated, service_role;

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
    l.account_code,
    case when j.adjusts_entry_id is null then l.debit > l.credit
      else reconciliation_private.adjustment_group_debit(j.adjusts_entry_id, l.account_code, l.debit > l.credit)
    end, l.id) as group_key) k
$$;

create or replace function public.reconciliation_account_summaries(p_as_of date)
returns table (
  code text, name text, ledger_cents bigint, last_statement_end date, last_ending_cents bigint,
  unreconciled_count bigint, unreconciled_cents bigint
)
language sql stable security invoker set search_path = '' as $$
  with eligible as materialized (
    select a.code, a.name, a.normal_balance from public.accounts a
    where a.active and a.is_postable and (a.is_bank or a.subtype = 'credit_card')
  ), statement_dates as (
    select distinct on (r.account_code) r.account_code, r.statement_end, r.ending_cents,
      min(r.statement_start) over (partition by r.account_code) as first_start
    from public.bank_reconciliations r join eligible a on a.code = r.account_code
    where r.finished_at is not null
    order by r.account_code, r.statement_end desc
  ), cleared_lines as materialized (
    select distinct r.account_code, cleared.id
    from public.bank_reconciliations r join eligible a on a.code = r.account_code
    cross join lateral jsonb_object_keys(r.cleared) cleared(id)
    where r.finished_at is not null
  ), posted as (
    select a.code, l.id, l.entry_id,
      case when j.adjusts_entry_id is null then l.debit > l.credit
        else reconciliation_private.adjustment_group_debit(j.adjusts_entry_id, l.account_code, l.debit > l.credit)
      end as debit_side, j.source_table, j.source_record_id, j.reverses_entry_id,
      j.source_date, j.entry_date, j.posting_cycle, l.debit <> l.credit as nonzero,
      case when a.normal_balance = 'credit' then l.credit - l.debit else l.debit - l.credit end as amount
    from eligible a join public.journal_lines l on l.account_code = a.code
    join public.journal_entries j on j.id = l.entry_id
    where j.status = 'posted' and j.entry_date <= p_as_of
  ), classified as (
    select p.*, m.payment_record_id,
      c.id is null and p.nonzero and p.entry_date >= coalesce(s.first_start, '-infinity'::date) as is_outstanding
    from posted p left join statement_dates s on s.account_code = p.code
    left join cleared_lines c on c.account_code = p.code and c.id = p.id::text
    left join reconciliation_private.payment_links m on m.journal_entry_id = p.entry_id
  ), totals as (
    select p.code, (100 * sum(p.amount))::bigint as ledger_cents,
      count(distinct reconciliation_private.payment_group(
        case when p.payment_record_id is not null then 'tblR61NG9i0giid28' else p.source_table end,
        coalesce(p.payment_record_id, p.source_record_id), p.reverses_entry_id is not null, p.source_date,
        p.entry_date, p.posting_cycle, p.code, p.debit_side, p.id
      )) filter (where p.is_outstanding) as unreconciled_count,
      (100 * sum(p.amount) filter (where p.is_outstanding))::bigint as unreconciled_cents
    from classified p group by p.code
  )
  select a.code, a.name, coalesce(t.ledger_cents, 0), s.statement_end, s.ending_cents,
    coalesce(t.unreconciled_count, 0), coalesce(t.unreconciled_cents, 0)
  from eligible a left join totals t on t.code = a.code
  left join statement_dates s on s.account_code = a.code
  order by a.code
$$;

