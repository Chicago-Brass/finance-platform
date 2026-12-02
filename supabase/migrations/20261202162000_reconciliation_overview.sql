-- The overview offers one shared draft. The unique index also serializes competing starts.
create unique index bank_reconciliations_single_draft
  on public.bank_reconciliations ((finished_at is null)) where finished_at is null;

create function public.reconciliation_account_summaries(p_as_of date)
returns table (code text, name text, ledger_cents bigint, last_statement_end date, last_ending_cents bigint)
language sql stable security invoker set search_path = '' as $$
  select a.code, a.name, coalesce((balance.balance * 100)::bigint, 0),
         previous.statement_end, previous.ending_cents
  from public.accounts a
  left join public.get_trial_balance(p_as_of) balance on balance.account_number = a.code
  left join lateral (
    select r.statement_end, r.ending_cents
    from public.bank_reconciliations r
    where r.account_code = a.code and r.finished_at is not null
    order by r.statement_end desc limit 1
  ) previous on true
  where a.active and a.is_postable and (a.is_bank or a.subtype = 'credit_card')
  order by a.code
$$;

revoke all on function public.reconciliation_account_summaries(date) from public, anon;
grant execute on function public.reconciliation_account_summaries(date) to authenticated;
