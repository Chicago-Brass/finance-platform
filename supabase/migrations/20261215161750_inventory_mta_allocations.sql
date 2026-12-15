-- Store tracked, shipped and outstanding values independently of the journal.
alter table ledger_private.inventory_commitments
  drop constraint inventory_commitments_quantity_tenths_check,
  drop constraint inventory_commitments_cents_check,
  add column shipped_quantity_tenths integer not null default 0,
  add column shipped_cents bigint not null default 0,
  add column allocation_as_of date,
  add column outstanding_quantity_tenths integer generated always as
    (case when allocation_as_of is not null then quantity_tenths - shipped_quantity_tenths end) stored,
  add column outstanding_cents bigint generated always as
    (case when allocation_as_of is not null then cents - shipped_cents end) stored,
  add constraint inventory_commitments_allocated_quantity
    check (shipped_quantity_tenths between 0 and quantity_tenths),
  add constraint inventory_commitments_allocated_cost
    check (shipped_cents between 0 and cents);
grant update on ledger_private.inventory_commitments to service_role;

-- A mixed invoice line can have one customer layer and one stock layer.
alter table ledger_private.inventory_direct_returns
  drop constraint inventory_direct_returns_invoice_record_id_line_record_id_fkey,
  add column stock boolean generated always as (false) stored;
alter table ledger_private.inventory_bill_costs
  drop constraint inventory_bill_costs_pkey,
  add primary key (invoice_record_id, line_record_id, stock);
alter table ledger_private.inventory_direct_returns
  add foreign key (invoice_record_id, line_record_id, stock)
    references ledger_private.inventory_bill_costs(invoice_record_id, line_record_id, stock) on delete cascade;

update public.ledger_rules
set debit_label='009.102 Inventory Adjustments', credit_label='004.010 Cost of Goods Sold'
where rule_code='STK-10';
