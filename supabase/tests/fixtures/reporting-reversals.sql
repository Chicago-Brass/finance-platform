-- Disposable database only. A report exclusion must never reverse a journal.
begin;
insert into public.app_users(email, role, active) values ('report-fixture@chicagobrass.com','finance',true);
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","email":"report-fixture@chicagobrass.com"}';

do $$
declare
  item constant text := 'rec00000000000001';
  scan uuid;
  journal_count bigint := (select count(*) from public.journal_entries);
begin
  insert into public.mta_sales_milestones(record_id,milestone,event_date,amount)
  values (item,'converted','2026-03-12',100), (item,'delivered','2026-04-10',100);
  perform public.set_mta_sales_reversal(item,'delivered',true);
  insert into ledger_private.mta_sales_scans(date_from,date_to,phase)
  values ('2026-01-01','2026-12-31','transactions') returning id into scan;
  insert into ledger_private.mta_sales_scan_items(scan_id,record_id,milestone,event_date,amount)
  values (scan,item,'delivered','2026-04-10',125), (scan,item,'delivered-cogs','2026-04-10',-15);
  perform ledger_private.publish_mta_sales_scan(scan);
  perform ledger_private.publish_mta_sales_scan(scan);
  if not exists (select from public.mta_sales_milestones where record_id=item and milestone='converted' and status='ineligible')
    or not exists (select from public.mta_sales_milestones where record_id=item and milestone='delivered' and status='reversed' and amount=100)
    or not exists (select from public.get_mta_sales_months('2026-01-01','2026-12-31',null) where milestone='delivered-cogs' and amount=-15)
  then raise exception 'Scan did not preserve exclusions, remove stale conversion or retain signed COGS'; end if;

  perform public.set_mta_sales_reversal(item,'delivered',false);
  insert into ledger_private.mta_sales_scans(date_from,date_to,phase)
  values ('2026-01-01','2026-12-31','transactions') returning id into scan;
  insert into ledger_private.mta_sales_scan_items(scan_id,record_id,milestone,event_date,amount)
  values (scan,item,'delivered','2026-04-10',125);
  perform ledger_private.publish_mta_sales_scan(scan);
  if not exists (select from public.get_mta_sales_months('2026-01-01','2026-12-31',null) where milestone='delivered' and amount=125)
    or (select count(*) from public.mta_sales_history where record_id=item and milestone='delivered') <> 4
    or (select count(*) from public.journal_entries) <> journal_count
  then raise exception 'Reporting resync, history or journal isolation failed'; end if;
end $$;
rollback;
