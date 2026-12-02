alter table public.bank_reconciliations
  add column reconciliation_basis text not null default 'bank_statement'
    check (reconciliation_basis in ('bank_statement', 'payment_date')),
  alter column created_by drop not null,
  add constraint bank_reconciliations_statement_creator
    check (created_by is not null or reconciliation_basis = 'payment_date');
