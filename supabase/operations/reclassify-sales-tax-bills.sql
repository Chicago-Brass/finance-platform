-- Run separately from account creation after reviewing the source cohort and dates.
-- Original journals, payment accounts and Airtable writeback IDs stay intact.
begin;
set local lock_timeout = '5s';

create temporary table expense_reclass_sources on commit drop as
select e.id,
       coalesce(e.adjusts_entry_id, e.id) original_id,
       e.rule_code,
       e.source_record_id,
       coalesce(e.source_date, e.entry_date) accounting_date,
       'amount-adjustment:' || coalesce(e.adjusts_entry_id, e.id) || ':expense-reclass:' || e.id || ':' || state.legacy_account entry_key,
       state.expense_account, state.legacy_account
from public.journal_entries e
join (values ('212.100', '007.008'), ('212.200', '007.009'), ('212.300', '007.010'))
  state(legacy_account, expense_account)
  on exists (select 1 from public.journal_lines l where l.entry_id = e.id and l.account_code = state.legacy_account)
where e.status = 'posted'
  and e.source_system = 'airtable'
  and e.rule_code = 'EXP-33'
  and e.reverses_entry_id is null
  and e.source_entry_key not like 'amount-adjustment:%:expense-reclass:%'
  and coalesce(e.source_date, e.entry_date) >= date '2026-01-01'
  and coalesce(e.source_date, e.entry_date) < date '2027-01-01';

do $$
declare
  source_row record;
  correction_id uuid;
  reclassified integer := 0;
begin
  -- Use the same lock order as normal posting and reversal.
  perform pg_advisory_xact_lock(hashtextextended(lock_name, 0))
  from (
    select distinct 'FIN invoice:' || source_record_id lock_name
    from pg_temp.expense_reclass_sources
    order by 1
  ) sources;
  perform pg_advisory_xact_lock_shared(hashtextextended('ledger period:' || accounting_month, 0))
  from (
    select distinct to_char(accounting_date, 'YYYY-MM') accounting_month
    from pg_temp.expense_reclass_sources
    order by 1
  ) periods;

  for source_row in
    select s.* from pg_temp.expense_reclass_sources s
    where not exists (
      select 1 from public.journal_entries posted_correction
      where posted_correction.rule_code = s.rule_code and posted_correction.source_entry_key = s.entry_key
    )
    and not exists (
      select 1 from public.journal_entries reversal
      where reversal.status = 'posted' and reversal.reverses_entry_id in (s.id, s.original_id)
    )
    order by s.accounting_date, s.id
  loop
    if not ledger_private.period_accepts_posting(source_row.accounting_date) then
      raise exception 'Accounting date % needs period approval for expense reclassification', source_row.accounting_date;
    end if;

    insert into public.journal_entries (
      entry_date, source_date, rule_code, transaction_type, source_event_type,
      description, audit_link, source_system, source_table, source_record_id,
      source_entry_key, posting_cycle, external_ref, source_record_name,
      client_names, vendor_names, reference_number, vendor_type, adjusts_entry_id
    )
    select source_row.accounting_date, source_row.accounting_date, e.rule_code, e.transaction_type, e.source_event_type,
      'Reclassify as expense for journal ' || e.entry_number, e.audit_link, e.source_system, e.source_table, e.source_record_id,
      source_row.entry_key, e.posting_cycle, e.external_ref, e.source_record_name,
      e.client_names, e.vendor_names, e.reference_number, e.vendor_type, coalesce(e.adjusts_entry_id, e.id)
    from public.journal_entries e where e.id = source_row.id
    returning id into strict correction_id;

    insert into public.journal_lines (
      entry_id, line_no, account_code, offset_account_code, debit, credit, branch, audit_link,
      vendor_ref, customer_ref, order_ref, po_ref, invoice_ref, employee_ref, state_ref, state_code,
      airtable_record_id, airtable_record_ids
    )
    select correction_id, row_number() over (order by l.line_no, leg.position),
      leg.account, leg.offset_account, leg.debit, leg.credit, l.branch, l.audit_link,
      l.vendor_ref, l.customer_ref, l.order_ref, l.po_ref, l.invoice_ref, l.employee_ref, l.state_ref, l.state_code,
      l.airtable_record_id, l.airtable_record_ids
    from public.journal_lines l
    cross join lateral (values
      (1, source_row.expense_account, l.account_code, l.debit, l.credit),
      (2, l.account_code, source_row.expense_account, l.credit, l.debit)
    ) leg(position, account, offset_account, debit, credit)
    where l.entry_id = source_row.id
      and l.account_code = source_row.legacy_account;

    update public.journal_entries set status = 'posted' where id = correction_id;
    reclassified := reclassified + 1;
  end loop;
  raise notice 'Posted % signed expense reclassifications', reclassified;
end
$$;

commit;
