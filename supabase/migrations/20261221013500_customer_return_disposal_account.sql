-- Only the customer return disposition changes. Warehouse disposals remain in 009.102.
do $$
begin
  if not exists (select 1 from public.accounts where code = '004.012' and is_postable)
    or not exists (select 1 from public.ledger_rule_lines
                   where rule_code = 'STK-10' and side = 'credit' and account_code = '004.010') then
    raise exception 'Check the customer return disposal accounts';
  end if;
  update public.ledger_rules
     set debit_label = '004.012 Returns Disposed Of'
   where rule_code = 'STK-10';
  update public.ledger_rule_lines
     set account_code = '004.012', label = 'Returns Disposed Of (004.012)'
   where rule_code = 'STK-10' and side = 'debit' and account_code in ('009.102', '004.012');
  if not found then
    raise exception 'Unexpected STK-10 debit mapping';
  end if;
end $$;
