insert into public.ledger_rules
  (rule_code, display_code, category, chart_family, sort_order, trigger_name, source_table,
   source_label, airtable_sources, debit_label, credit_label, implementation_status, reversible, active, enabled)
select code, code, 'inventory', 'Inventory', position, title, 'tblWJa1fBZ5N3Gr2R',
  'OPS PO Lines', 'OPS PO Lines', debit, credit, 'partial', false, true, false
from (values
  ('STK-12A', 13, 'Confirm an inventory count shortage', '009.102', '131.300'),
  ('STK-12B', 14, 'Confirm an inventory count overage', '131.300', '009.102')
) rules(code, position, title, debit, credit)
on conflict (rule_code) do nothing;

create table if not exists ledger_private.inventory_count_adjustments (
  line_record_id text primary key,
  identity jsonb not null,
  journal_id uuid not null unique references public.journal_entries(id) on delete cascade
);
alter table ledger_private.inventory_count_adjustments enable row level security;
revoke all on ledger_private.inventory_count_adjustments from public, anon, authenticated;
grant select, insert on ledger_private.inventory_count_adjustments to service_role;
