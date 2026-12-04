-- The posting paths use permanent rule codes, independent of the displayed T-Chart codes.
update public.ledger_rules
set implementation_status = 'fully'
where retired_at is null
  and implementation_status = 'partial'
  and rule_code in ('EXP-06', 'EXP-14', 'EXP-15', 'EXP-16', 'EXP-19', 'INV-14', 'PAY-08');
