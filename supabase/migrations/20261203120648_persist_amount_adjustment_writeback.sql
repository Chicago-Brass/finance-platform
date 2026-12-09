create table ledger_private.amount_adjustment_writebacks (
  source_table text not null,
  source_record_id text not null,
  revision uuid not null default gen_random_uuid(),
  amount numeric(18, 2) not null,
  primary key (source_table, source_record_id)
);

revoke all on ledger_private.amount_adjustment_writebacks from public, anon, authenticated;
grant select, insert, delete on ledger_private.amount_adjustment_writebacks to service_role;
