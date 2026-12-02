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
    select a.code, l.id, l.entry_id, l.debit > l.credit as debit_side, j.source_table, j.source_record_id, j.reverses_entry_id,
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

create function public.reconciliation_overview(
  p_as_of date, p_account text, p_offset integer, p_limit integer, p_include_overview boolean
)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  app_role text := public.current_app_role();
  result jsonb;
begin
  if app_role is null then return null; end if;

  select jsonb_build_object(
    'history', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.finished_at desc, h.statement_end desc, h.id desc)
      from (
        select r.id, r.account_code, r.statement_start, r.statement_end, r.opening_cents, r.ending_cents,
          r.finished_at, r.reconciliation_basis
        from public.bank_reconciliations r
        where r.finished_at is not null and (p_account is null or r.account_code = p_account)
        order by r.finished_at desc, r.statement_end desc, r.id desc
        offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 100)
      ) h
    ), '[]'::jsonb),
    'historyCount', (select count(*) from public.bank_reconciliations r
      where r.finished_at is not null and (p_account is null or r.account_code = p_account))
  ) into result;

  if not p_include_overview then return result; end if;

  return result || jsonb_build_object(
    'canManage', app_role in ('finance', 'admin'),
    'accounts', coalesce((select jsonb_agg(to_jsonb(a) order by a.code)
      from public.reconciliation_account_summaries(p_as_of) a), '[]'::jsonb),
    'draft', (select to_jsonb(d) from (
      select r.id, r.account_code, r.statement_start, r.statement_end, r.opening_cents, r.ending_cents,
        r.finished_at, r.reconciliation_basis
      from public.bank_reconciliations r where r.finished_at is null
    ) d)
  );
end
$$;

create or replace function reconciliation_private.activity(p_session public.bank_reconciliations)
returns table (
  line_id text, entry_number bigint, entry_date date, description text,
  counterparty text, reference_number text, amount_cents bigint, audit_link text, reversal boolean,
  vendor text, client text, invoice_ids text[], payment_date date, vendor_type text
)
language sql stable security invoker set search_path = '' as $$
  with previously_cleared as materialized (
    select distinct cleared.id
    from public.bank_reconciliations r
    cross join lateral jsonb_object_keys(r.cleared) cleared(id)
    where p_session.id is not null and r.account_code = p_session.account_code
      and r.statement_end < p_session.statement_end and r.finished_at is not null
  )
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
  left join previously_cleared c on c.id = l.id::text
  where a.code = p_session.account_code and j.status = 'posted'
    and j.entry_date between (case when p_session.id is null then p_session.statement_start else (
      select min(r.statement_start) from public.bank_reconciliations r where r.account_code = p_session.account_code
    ) end) and p_session.statement_end
    and l.debit <> l.credit
    and c.id is null
$$;

create function public.reconciliation_draft(p_account text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  app_role text := public.current_app_role();
  draft public.bank_reconciliations;
begin
  if app_role is null then return null; end if;
  select r.* into draft from public.bank_reconciliations r
  where r.account_code = p_account and r.finished_at is null;

  return jsonb_build_object(
    'canManage', app_role in ('finance', 'admin'),
    'accounts', coalesce((select jsonb_agg(to_jsonb(a)) from (
      select code, name, normal_balance from public.accounts
      where code = p_account and active and is_postable and (is_bank or subtype = 'credit_card')
    ) a), '[]'::jsonb),
    'session', case when draft.id is not null then to_jsonb(draft) - array['outstanding','created_at','created_by','finished_by'] end,
    'lines', case when draft.id is not null then public.reconciliation_activity(draft.id) else '[]'::jsonb end,
    'history', '[]'::jsonb
  );
end
$$;

revoke all on function public.reconciliation_overview(date,text,integer,integer,boolean) from public, anon;
grant execute on function public.reconciliation_overview(date,text,integer,integer,boolean) to authenticated;
revoke all on function public.reconciliation_draft(text) from public, anon;
grant execute on function public.reconciliation_draft(text) to authenticated;
