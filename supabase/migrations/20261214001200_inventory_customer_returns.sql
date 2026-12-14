insert into public.ledger_rules
  (rule_code, display_code, category, chart_family, sort_order, trigger_name, source_table,
   source_label, airtable_sources, debit_label, credit_label, implementation_status, reversible, active, enabled)
select code, code, 'inventory', 'Inventory', position, title, 'tblwb6hTGQddUcwv3',
  'Schedule MTAs', 'Schedule MTAs', debit, credit, 'partial', false, true, false
from (values
  ('STK-08', 10, 'Add returned customer goods to stock', '131.300', '004.010'),
  ('STK-09', 11, 'Route returned customer goods back to the vendor', '131.400', '004.010'),
  ('STK-10', 12, 'Dispose of returned customer goods', '131.300 and 009.102', '004.010 and 131.300')
) rules(code, position, title, debit, credit)
on conflict (rule_code) do nothing;

create table if not exists ledger_private.inventory_customer_returns (
  return_mta_id text primary key,
  plan jsonb not null,
  journal_id uuid not null unique references public.journal_entries(id) on delete cascade
);
alter table ledger_private.inventory_customer_returns enable row level security;
revoke all on ledger_private.inventory_customer_returns from public, anon, authenticated;
grant select, insert on ledger_private.inventory_customer_returns to service_role;
