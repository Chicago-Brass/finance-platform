-- Group inbound freight in cost of goods sold and carrier delivery costs in operating expenses.
update public.accounts
set name = 'Freight In', subtype = 'cogs'
where code = '922.000' and account_type = 'expense';

update public.accounts
set name = 'Freight Out', subtype = 'opex'
where code = '004.013' and account_type = 'expense';

update public.accounts
set name = 'Freight Charged to Clients'
where code = '004.003' and account_type = 'revenue';

update public.ledger_rule_lines
set label = case account_code
  when '004.003' then 'Freight Charged to Clients (004.003)'
  when '004.013' then 'Freight Out (004.013)'
end
where account_code in ('004.003', '004.013');

update public.ledger_rules
set debit_label = replace(debit_label, 'Freight Charge (004.013)', 'Freight Out (004.013)'),
    credit_label = replace(credit_label, 'Freight Out (004.003)', 'Freight Charged to Clients (004.003)'),
    dev_notes = replace(
      replace(dev_notes, 'Supabase Freight Charge (004.013)', 'Supabase Freight Out (004.013)'),
      'Freight Out (004.003)', 'Freight Charged to Clients (004.003)')
where rule_code in ('EXP-01', 'INV-14', 'INV-15');
