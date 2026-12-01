create table if not exists public.expense_maintenance_issues (
  id text primary key,
  rule_codes text[] not null,
  title text not null,
  context text not null,
  finding text not null,
  recommendation text not null,
  examples jsonb not null check (jsonb_typeof(examples) = 'array'),
  sort_order integer not null,
  notes text not null default '',
  resolved boolean not null default false,
  category text not null default 'expense' check (category in ('expense', 'invoice_entry', 'payment')),
  reviewed boolean not null default false,
  question text
);

alter table public.expense_maintenance_issues enable row level security;
revoke all on public.expense_maintenance_issues from public, anon, authenticated;
grant select, update (notes, resolved) on public.expense_maintenance_issues to authenticated;
grant select, insert, update on public.expense_maintenance_issues to service_role;

drop policy if exists "finance users read expense issues" on public.expense_maintenance_issues;
create policy "finance users read expense issues" on public.expense_maintenance_issues
for select to authenticated using ((select public.current_app_role()) is not null);

drop policy if exists "finance users edit expense issue notes" on public.expense_maintenance_issues;
create policy "finance users edit expense issue notes" on public.expense_maintenance_issues
for update to authenticated using ((select public.current_app_role()) is not null)
with check ((select public.current_app_role()) is not null);

create or replace function public.append_expense_issue_note(issue_id text, note_text text)
returns text
language sql
security invoker
set search_path = ''
as $$
  update public.expense_maintenance_issues
  set notes = case when notes = '' then '' else notes || E'\n\n' end
    || '[' || pg_catalog.to_char(clock_timestamp() at time zone 'America/Chicago', 'Mon FMDD, FMHH12:MIAM') || ']'
    || E'\n' || note_text
  where id = issue_id
    and char_length(note_text) <= 4000
    and note_text ~ '[^[:space:]]'
  returning notes;
$$;

revoke all on function public.append_expense_issue_note(text, text) from public, anon, authenticated;
grant execute on function public.append_expense_issue_note(text, text) to authenticated;
