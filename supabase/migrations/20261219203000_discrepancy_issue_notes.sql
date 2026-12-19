create table if not exists public.discrepancy_issue_notes (
  report text not null check (report in ('ledger', 'converted')),
  section text not null check (section ~ '^[a-z0-9-]{1,64}$'),
  reason text not null check (reason ~ '^[a-z0-9-]{1,64}$'),
  note text not null check (char_length(note) <= 4000),
  primary key (report, section, reason)
);

alter table public.discrepancy_issue_notes enable row level security;
revoke all on public.discrepancy_issue_notes from public, anon, authenticated;
grant select, insert, update on public.discrepancy_issue_notes to authenticated;
drop policy if exists "maintenance reads discrepancy notes" on public.discrepancy_issue_notes;
drop policy if exists "maintenance adds discrepancy notes" on public.discrepancy_issue_notes;
drop policy if exists "maintenance edits discrepancy notes" on public.discrepancy_issue_notes;
create policy "maintenance reads discrepancy notes" on public.discrepancy_issue_notes
  for select to authenticated using ((select public.can_view_maintenance()));
create policy "maintenance adds discrepancy notes" on public.discrepancy_issue_notes
  for insert to authenticated with check ((select public.can_view_maintenance()));
create policy "maintenance edits discrepancy notes" on public.discrepancy_issue_notes
  for update to authenticated using ((select public.can_view_maintenance()))
  with check ((select public.can_view_maintenance()));
