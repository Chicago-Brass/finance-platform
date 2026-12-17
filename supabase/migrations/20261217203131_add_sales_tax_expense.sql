insert into public.accounts (code, name, account_type, subtype, normal_balance, is_bank, is_postable, active)
values
  ('007.008', 'Illinois Sales Tax Expense', 'expense', 'opex', 'debit', false, true, true),
  ('007.009', 'Wisconsin Sales Tax Expense', 'expense', 'opex', 'debit', false, true, true),
  ('007.010', 'Minnesota Sales Tax Expense', 'expense', 'opex', 'debit', false, true, true)
on conflict (code) do nothing;

insert into public.ledger_rule_lines (rule_code, side, line_order, account_code, label, is_optional)
select r.rule_code, 'debit', state.position, a.code, a.name || ' (' || a.code || ')', state.position > 1
from public.ledger_rules r
cross join (values (1, '007.008'), (2, '007.009'), (3, '007.010')) state(position, code)
join public.accounts a on a.code = state.code
where r.rule_code = 'EXP-33'
on conflict (rule_code, side, line_order)
do update set account_code = excluded.account_code, label = excluded.label,
  account_selector = null, is_optional = excluded.is_optional;

delete from public.ledger_rule_lines
where rule_code = 'EXP-33' and side = 'debit'
  and account_code in ('212.100', '212.200', '212.300');
