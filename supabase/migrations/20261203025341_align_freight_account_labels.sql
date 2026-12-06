-- Align dashboard names with their accounting purpose. Airtable source codes remain the mapping keys.
update public.accounts a
set name = labels.name
from (values
  ('004.003', 'Freight Out'),
  ('922.000', 'Freight In'),
  ('004.013', 'Freight Charge')
) as labels(code, name)
where a.code = labels.code and a.name is distinct from labels.name;

update public.ledger_rules
set debit_label = replace(debit_label, 'Freight Out (004.013)', 'Freight Charge (004.013)'),
    dev_notes = replace(
      replace(dev_notes, 'Freight Out (004.013)', 'Freight Charge (004.013)'),
      '004.013: Freight Cost -> Supabase 004.013',
      'Airtable Freight Out (004.013) -> Supabase Freight Charge (004.013)')
where rule_code = 'EXP-01';

update public.ledger_rules
set dev_notes = replace(
  replace(dev_notes, '922000: Freight and Handling In -> Supabase 922.000',
    'Airtable Freight In (922000) -> Supabase Freight In (922.000)'),
  '922000 Freight In -> Supabase 922.000',
  'Airtable Freight In (922000) -> Supabase Freight In (922.000)')
where rule_code in ('EXP-01', 'EXP-02', 'EXP-04', 'EXP-15', 'INV-10');

update public.ledger_rules
set credit_label = replace(credit_label, 'Freight Charged to Clients (004.003)', 'Freight Out (004.003)'),
    dev_notes = replace(dev_notes, 'Freight Charged to Clients (004.003)', 'Freight Out (004.003)')
where rule_code in ('INV-14', 'INV-15');
