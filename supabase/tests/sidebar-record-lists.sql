-- Hosted develop only. No source system calls; every synthetic record rolls back.
begin;
insert into public.app_users (email,role) values ('sidebar-record-fixture@example.com','viewer');
insert into public.accounting_periods (period_month) values ('2032-01-01') on conflict do nothing;
insert into public.accounts (code,name,account_type,normal_balance) values
  ('977.521','Sidebar record expense','expense','debit'),('977.522','Sidebar record bank','asset','debit');
insert into public.ledger_rules (rule_code,category,sort_order,trigger_name)
values ('SIDEBAR-FIXTURE','other',99999,'Disposable sidebar fixture');
with entries as (
  insert into public.journal_entries (entry_date,rule_code,description,client_names,reference_number,source_record_name)
  select '2032-01-01','SIDEBAR-FIXTURE','Sidebar record fixture ' || i,
    array[case when i = 1 then 'Beyond first page client' else 'Fixture client' end],
    'SIDEBAR-REF-' || i,'Sidebar invoice ' || i from generate_series(1,1005) i
  returning id,description
)
insert into public.journal_lines (entry_id,line_no,account_code,debit,credit,branch,notes)
select id,1,'977.521',case when description = 'Sidebar record fixture 3' then -1 else 1 end,0,
  case when description = 'Sidebar record fixture 1' then 'Chicago' end,
  case when description = 'Sidebar record fixture 1' then 'Beyond first page line note' end from entries
union all
select id,2,'977.522',0,case when description = 'Sidebar record fixture 3' then -1 else 1 end,null,null from entries;
update public.journal_entries set status = 'posted' where rule_code = 'SIDEBAR-FIXTURE';
with run as (
  insert into public.ledger_daily_runs (run_key,state) values ('sidebar-record-fixture','{}') returning id
)
insert into public.ledger_rule_attempts (run_id,rule_code,source_table,source_record_id,outcome,error,occurred_at)
select run.id,'SIDEBAR-FIXTURE','fixture-source','sidebar-attempt-' || i,
  case i % 3 when 0 then 'succeeded' when 1 then 'failed' else 'pending' end,
  case when i % 3 = 1 then 'Fixture failure' end,
  now() - i * interval '1 second' from run cross join generate_series(1,1005) i;

set local role authenticated;
select set_config('request.jwt.claims','{"email":"sidebar-record-fixture@example.com","sub":"79b60549-e436-4efe-822d-3f67ec419216"}',true);
do $$
declare first_page jsonb; next_page jsonb; filtered jsonb; after_cursor jsonb;
begin
  first_page := public.get_sidebar_rule_journals('SIDEBAR-FIXTURE');
  assert jsonb_array_length(first_page->'records') = 1000 and (first_page->>'total')::integer = 1005, 'Journal first page and full count';
  assert (first_page->'summary'->>'debit')::bigint = 100300 and (first_page->'summary'->>'credit')::bigint = 100300, 'Summary covers every matched journal, including signed amounts';
  assert jsonb_array_length(first_page->'records'->0->'lines') = 2, 'Journal records retain every line';
  assert jsonb_array_length(first_page->'options'->'accounts') = 2, 'Choices cover full source scope';
  after_cursor := (first_page->>'next')::jsonb;
  next_page := public.get_sidebar_rule_journals('SIDEBAR-FIXTURE',p_after_at=>(after_cursor->>'postedAt')::timestamptz,p_after_entry=>(after_cursor->>'entry')::bigint);
  assert jsonb_array_length(next_page->'records') = 5 and next_page->'next' = 'null'::jsonb, 'Remaining journal records are reachable';
  assert not exists (select from jsonb_array_elements(first_page->'records') a join jsonb_array_elements(next_page->'records') b on a->>'id' = b->>'id'), 'Journal cursors cannot duplicate records';
  filtered := public.get_sidebar_rule_journals('SIDEBAR-FIXTURE',p_query=>'Beyond first page client');
  assert (filtered->>'total')::integer = 1 and (filtered->'summary'->>'debit')::bigint = 100, 'Search and summary cover records beyond first page';
  filtered := public.get_sidebar_rule_journals('SIDEBAR-FIXTURE',p_query=>'Sidebar record expense');
  assert (filtered->>'total')::integer = 1005 and (filtered->'summary'->>'debit')::bigint = 100300
    and (filtered->'summary'->>'credit')::bigint = 100300, 'Nested account name search retains whole journals and full summaries';
  filtered := public.get_sidebar_rule_journals('SIDEBAR-FIXTURE',p_query=>'Beyond first page line note');
  assert (filtered->>'total')::integer = 1, 'Nested notes search covers all journal lines';
  filtered := public.get_sidebar_rule_journals('SIDEBAR-FIXTURE',p_query=>'Chicago');
  assert (filtered->>'total')::integer = 1, 'Nested branch labels are searchable';
  filtered := public.get_sidebar_rule_journals('SIDEBAR-FIXTURE',p_account=>'977.521',p_side=>'credit');
  assert (filtered->>'total')::integer = 0, 'Account and side must match the same line';
  filtered := public.get_sidebar_rule_journals('SIDEBAR-FIXTURE',p_account=>'977.522',p_side=>'credit',p_month=>to_char(now() at time zone 'America/Chicago','YYYY-MM'));
  assert (filtered->>'total')::integer = 1005, 'Rule month uses posting time, not accounting date';
  filtered := public.get_sidebar_rule_journals('SIDEBAR-FIXTURE',p_month=>'2032-01');
  assert (filtered->>'total')::integer = 0, 'Accounting month does not replace posting month';

  first_page := public.get_sidebar_rule_attempts('SIDEBAR-FIXTURE');
  assert jsonb_array_length(first_page->'records') = 1000 and (first_page->>'total')::integer = 1005, 'Attempts have no latest-20 cap';
  assert (first_page->'summary'->>'succeeded')::integer = 335 and (first_page->'summary'->>'failed')::integer = 335
    and (first_page->'summary'->>'pending')::integer = 335, 'Outcome counts cover all matched attempts';
  after_cursor := (first_page->>'next')::jsonb;
  next_page := public.get_sidebar_rule_attempts('SIDEBAR-FIXTURE',p_after_at=>(after_cursor->>'at')::timestamptz,p_after_id=>(after_cursor->>'id')::uuid);
  assert jsonb_array_length(next_page->'records') = 5 and next_page->'next' = 'null'::jsonb, 'Remaining attempts are reachable';
  assert not exists (select from jsonb_array_elements(first_page->'records') a join jsonb_array_elements(next_page->'records') b on a->>'id' = b->>'id'), 'Attempt cursors cannot duplicate records';
  filtered := public.get_sidebar_rule_attempts('SIDEBAR-FIXTURE',p_query=>'sidebar-attempt-1005');
  assert (filtered->>'total')::integer = 1, 'Attempt search covers records beyond first page';
  filtered := public.get_sidebar_rule_attempts('SIDEBAR-FIXTURE',p_outcome=>'failed',p_query=>'Fixture failure');
  assert (filtered->>'total')::integer = 335 and (filtered->'summary'->>'pending')::integer = 0, 'Search, outcome filter and summary agree';

  filtered := public.get_account_activity_filtered('977.521','2032-01-01','2032-01-31',p_query=>'Beyond first page client');
  assert (filtered->>'total')::integer = 1 and (filtered->'summary'->>'debit')::integer = 100, 'Account summary follows full filtered results';
  assert (filtered->>'totalLines')::integer = 1005, 'Legacy full-account counters remain compatible';
  assert jsonb_array_length(filtered->'months') = 1, 'Account month options cover the full scope';
  begin
    perform public.get_sidebar_rule_attempts('SIDEBAR-FIXTURE',p_after_at=>now());
    raise exception 'Incomplete attempt cursor accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.get_sidebar_rule_journals('SIDEBAR-FIXTURE',p_side=>'invalid');
    raise exception 'Invalid side accepted';
  exception when invalid_parameter_value then null; end;
  assert not has_function_privilege('anon','public.get_sidebar_rule_journals(text,date,date,text,text,text,text,timestamptz,bigint)','execute'), 'Anonymous journal reads denied';
  assert not has_function_privilege('anon','public.get_sidebar_rule_attempts(text,date,date,text,text,text,timestamptz,uuid)','execute'), 'Anonymous attempt reads denied';
end $$;
select set_config('request.jwt.claims','{"email":"unapproved-sidebar-record@example.com","sub":"79b60549-e436-4efe-822d-3f67ec419216"}',true);
do $$ begin
  assert (public.get_sidebar_rule_journals('SIDEBAR-FIXTURE')->>'total')::integer = 0, 'Unapproved journal reads denied by RLS';
  assert (public.get_sidebar_rule_attempts('SIDEBAR-FIXTURE')->>'total')::integer = 0, 'Unapproved attempt reads denied by RLS';
end $$;
rollback;
select 'Passed 1005-record cursor, filtered summary, source semantics, validation and RLS checks; all fixtures rolled back.' as result;
