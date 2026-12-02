create function public.get_pending_opening_balances(p_as_of date)
returns table (account_code text, amount numeric)
language sql stable security definer set search_path = ''
as $$
  select l.account_code,
    sum(case when l.side = 'credit' then l.amount else -l.amount end)
      * case when a.account_type in ('liability', 'equity') then 1 else -1 end
  from ledger_private.opening_balance_batches b
  join ledger_private.opening_balance_lines l on l.batch_id = b.id
  join public.accounts a on a.code = l.account_code
  where (select public.current_app_role()) is not null
    and b.journal_id is null and b.opening_date <= p_as_of
    and a.account_type in ('asset', 'liability', 'equity')
  group by l.account_code, a.account_type
  having sum(case when l.side = 'credit' then l.amount else -l.amount end) <> 0;
$$;

revoke all on function public.get_pending_opening_balances(date) from public, anon, authenticated;
grant execute on function public.get_pending_opening_balances(date) to authenticated;
