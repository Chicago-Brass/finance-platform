drop function public.reconciliation_account_summaries(date);

create function public.reconciliation_account_summaries(p_as_of date)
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
    select count(*) as line_count,
           coalesce((100 * sum(case when a.normal_balance = 'credit' then l.credit - l.debit else l.debit - l.credit end))::bigint, 0) as amount_cents
    from public.journal_lines l
    join public.journal_entries j on j.id = l.entry_id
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

revoke all on function public.reconciliation_account_summaries(date) from public, anon;
grant execute on function public.reconciliation_account_summaries(date) to authenticated;
