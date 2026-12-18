-- Reflect the optional coordination credit on the existing customer revenue rules.
begin;

update public.ledger_rules
set credit_label = credit_label || E'\nCoordination Fees Charged (004.002)'
where rule_code in ('INV-14', 'INV-15')
  and position('004.002' in credit_label) = 0;

insert into public.ledger_rule_lines (rule_code, side, line_order, account_code, label, is_optional)
values
  ('INV-14', 'credit', 3, '004.002', 'Coordination Fees Charged (004.002)', true),
  ('INV-15', 'credit', 3, '004.002', 'Coordination Fees Charged (004.002)', true)
on conflict (rule_code, side, line_order) do nothing;

commit;
