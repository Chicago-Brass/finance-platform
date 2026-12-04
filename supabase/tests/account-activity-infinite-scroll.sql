-- Run only on hosted develop. All synthetic records roll back.
begin;
insert into public.app_users (email,role) values ('sidebar-fixture@example.com','viewer');
insert into public.accounting_periods (period_month) values ('2032-01-01') on conflict do nothing;
insert into public.accounts (code,name,account_type,normal_balance) values
  ('977.511','Sidebar test expense','expense','debit'),
  ('977.512','Sidebar test bank','asset','debit'),
  ('977.513','Sidebar test card','liability','credit');

with entries as (
  insert into public.journal_entries (entry_date,description,client_names,vendor_names,reference_number,source_record_name)
  select '2032-01-01', 'Sidebar fixture ' || i, array[case when i = 1 then 'Beyond first page client' else 'Fixture client' end],
    array['Fixture vendor'], 'REF-' || i, 'Fixture invoice ' || i from generate_series(1,1005) i
  returning id,description
)
insert into public.journal_lines (entry_id,line_no,account_code,debit,credit,branch)
select id,1,'977.511',case when description = 'Sidebar fixture 3' then -1 else 1 end,0,
  case when description = 'Sidebar fixture 1' then 'Chicago' when description = 'Sidebar fixture 2' then 'Milwaukee' end from entries
union all
select id,2,'977.512',0,case when description = 'Sidebar fixture 3' then -1 when description = 'Sidebar fixture 4' then 0.5 else 1 end,null from entries
union all
select id,3,'977.513',0,0.5,null from entries where description = 'Sidebar fixture 4';
update public.journal_entries set status='posted' where description like 'Sidebar fixture %';

set local role authenticated;
select set_config('request.jwt.claims','{"email":"sidebar-fixture@example.com","sub":"1aeb2ce0-a9f7-4799-9932-df7eb5180178"}',true);
do $$
declare first_page jsonb; next_page jsonb; last_line jsonb; filtered jsonb;
begin
  first_page := public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31');
  assert jsonb_array_length(first_page->'lines') = 150, 'First page should be sized for the initial render';
  assert (first_page->>'totalLines')::integer = 1005 and (first_page->>'debitLines')::integer = 1005, 'Counts must cover the whole account';
  assert (first_page->>'truncated')::boolean, 'Next page must be available';
  last_line := first_page->'lines'->149;
  next_page := public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31',
    p_after_date=>(last_line->>'date')::date,p_after_entry=>(last_line->>'entry')::bigint,p_after_line=>(last_line->>'lineNo')::integer);
  assert jsonb_array_length(next_page->'lines') = 855 and not (next_page->>'truncated')::boolean, 'All remaining lines must be reachable';
  assert not exists (select from jsonb_array_elements(first_page->'lines') a join jsonb_array_elements(next_page->'lines') b on a->>'id'=b->>'id'), 'Pages must not repeat lines';
  filtered := public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31',p_query=>'Beyond first page client');
  assert (filtered->>'total')::integer = 1 and filtered->'lines'->0->>'referenceNumber' = 'REF-1', 'Search must find a client beyond the first page';
  filtered := public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31',p_offset=>'split');
  assert (filtered->>'total')::integer = 1 and (filtered->'lines'->0->>'offsetSplit')::boolean, 'Split offsets must filter server-side';
  filtered := public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31',p_branch=>'no-branch');
  assert (filtered->>'total')::integer = 1003, 'No branch must exclude named branches';
  filtered := public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31',p_branch=>'Chicago',p_month=>'2032-01',p_side=>'debit');
  assert (filtered->>'total')::integer = 1, 'Month, branch and side must combine';
  filtered := public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31',p_side=>'credit');
  assert (filtered->>'total')::integer = 0, 'Negative debits must not become credits';
  filtered := public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31',p_query=>'REF-3');
  assert exists (select from jsonb_array_elements(filtered->'lines') l where (l->>'debit')::integer = -100), 'Signed cents must be preserved';
  begin
    perform public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31',p_after_date=>'2032-01-01');
    raise exception 'An incomplete cursor was accepted';
  exception when invalid_parameter_value then null; end;
  assert not has_function_privilege('anon','public.get_account_activity_filtered(text,date,date,text,text,text,text,text,date,bigint,integer)','execute'), 'Anonymous callers must not execute';
end $$;
select set_config('request.jwt.claims','{"email":"unapproved-sidebar@example.com","sub":"1aeb2ce0-a9f7-4799-9932-df7eb5180178"}',true);
do $$ begin
  assert (public.get_account_activity_filtered('977.511','2032-01-01','2032-01-31')->>'total')::integer = 0, 'An unapproved user must not read the ledger';
end $$;
rollback;
select 'Passed pagination, full search, offsets, branch, month, signed cents, cursor validation and RLS checks; fixture rolled back.' as result;
