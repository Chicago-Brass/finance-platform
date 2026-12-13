insert into public.accounts(code, name, account_type, subtype, normal_balance)
values ('131.200', 'Inventory - Received Not Invoiced', 'asset', 'inventory', 'debit')
on conflict (code) do nothing;

insert into public.ledger_rules
  (rule_code, display_code, category, chart_family, sort_order, trigger_name, source_table,
   source_label, airtable_sources, debit_label, credit_label, implementation_status, reversible, active, enabled)
select code, code, 'inventory', 'Inventory', position, title, table_id, label, label, debit, credit, 'partial', false, true, posting
from (values
  ('STK-01', 1, 'Confirm a PO for a customer order', 'tbluu8xLl2sH5K6Bl', 'OPS Purchase Orders', '131.100 (tracking)', null, false),
  ('STK-02', 2, 'Goods arrive before the vendor bill', 'tblWJa1fBZ5N3Gr2R', 'OPS PO Lines', '131.200', '211.200', true),
  ('STK-03A', 3, 'Vendor bills received goods for a customer order', 'tbldQXuqNEp8G5pfs', 'FIN Invoices', '211.200', '131.200', true),
  ('STK-03B', 4, 'Vendor bills received goods purchased for stock', 'tbldQXuqNEp8G5pfs', 'FIN Invoices', '211.200', '131.200', true),
  ('STK-04A', 5, 'Vendor bills goods for a customer order', 'tbldQXuqNEp8G5pfs', 'FIN Invoices', '004.010', '211.100', true),
  ('STK-04B', 6, 'Vendor bills goods purchased for stock', 'tbldQXuqNEp8G5pfs', 'FIN Invoices', '131.300', '211.100', true),
  ('STK-05', 7, 'Purchase from stock for a customer order', 'tblWJa1fBZ5N3Gr2R', 'OPS PO Lines', '004.010', '131.300', true),
  ('STK-06', 8, 'Return cancelled order quantities to stock', 'tblWJa1fBZ5N3Gr2R', 'OPS PO Lines', '131.300', '004.010', true),
  ('STK-07', 9, 'Pay the vendor by bank or company card', 'tblR61NG9i0giid28', 'FIN Payments', '211.100', 'Bank or company card', false)
) rules(code, position, title, table_id, label, debit, credit, posting)
on conflict (rule_code) do nothing;

create table ledger_private.inventory_commitments (
  po_record_id text primary key,
  confirmed_on date not null,
  quantity_tenths integer not null check (quantity_tenths > 0),
  cents bigint not null check (cents > 0)
);

create table ledger_private.inventory_bill_costs (
  invoice_record_id text not null,
  line_record_id text not null,
  quantity_tenths integer not null check (quantity_tenths > 0),
  cents bigint not null check (cents > 0),
  stock boolean not null,
  journal_id uuid not null references public.journal_entries(id) on delete cascade,
  primary key (invoice_record_id, line_record_id)
);
create index inventory_bill_costs_by_line on ledger_private.inventory_bill_costs(line_record_id);

create table ledger_private.inventory_snapshots (
  line_record_id text primary key,
  ordered_tenths integer not null check (ordered_tenths > 0),
  available_tenths integer not null check (available_tenths between 0 and ordered_tenths),
  observed_on date not null,
  version integer not null check (version >= 0)
);

create table ledger_private.inventory_movements (
  line_record_id text not null references ledger_private.inventory_snapshots(line_record_id) on delete cascade,
  version integer not null,
  quantity_tenths integer not null check (quantity_tenths <> 0),
  cents bigint not null check (cents > 0),
  journal_id uuid not null references public.journal_entries(id) on delete cascade,
  primary key (line_record_id, version)
);

create table ledger_private.inventory_direct_returns (
  invoice_record_id text not null,
  line_record_id text not null,
  cancellation_id text not null,
  quantity_tenths integer not null check (quantity_tenths > 0),
  cents bigint not null check (cents > 0),
  journal_id uuid not null references public.journal_entries(id) on delete cascade,
  primary key (invoice_record_id, line_record_id, cancellation_id),
  foreign key (invoice_record_id, line_record_id)
    references ledger_private.inventory_bill_costs(invoice_record_id, line_record_id) on delete cascade
);

alter table ledger_private.inventory_commitments enable row level security;
alter table ledger_private.inventory_bill_costs enable row level security;
alter table ledger_private.inventory_snapshots enable row level security;
alter table ledger_private.inventory_movements enable row level security;
alter table ledger_private.inventory_direct_returns enable row level security;

revoke all on ledger_private.inventory_commitments, ledger_private.inventory_bill_costs, ledger_private.inventory_snapshots,
  ledger_private.inventory_movements, ledger_private.inventory_direct_returns from public, anon, authenticated;
grant select, insert on ledger_private.inventory_commitments, ledger_private.inventory_bill_costs,
  ledger_private.inventory_movements, ledger_private.inventory_direct_returns to service_role;
grant select, insert, update on ledger_private.inventory_snapshots to service_role;
