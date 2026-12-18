create table public.mta_sales_milestones (
  record_id text not null check (record_id ~ '^rec[A-Za-z0-9]{14}$'),
  milestone text not null check (milestone in ('converted', 'delivered')),
  event_date date not null,
  branch text,
  amount numeric not null,
  status text not null default 'active' check (status in ('active', 'ineligible', 'reversed')),
  primary key (record_id, milestone)
);

create index mta_sales_milestones_active_date
  on public.mta_sales_milestones(event_date, milestone) where status = 'active';

create table public.mta_sales_history (
  id bigint generated always as identity primary key,
  record_id text not null,
  milestone text not null,
  recorded_at timestamptz not null default now(),
  recorded_by uuid default auth.uid(),
  previous jsonb,
  current jsonb not null,
  foreign key (record_id, milestone) references public.mta_sales_milestones
);

create index mta_sales_history_source on public.mta_sales_history(record_id, milestone, id desc);

alter table public.mta_sales_milestones enable row level security;
alter table public.mta_sales_history enable row level security;
revoke all on public.mta_sales_milestones, public.mta_sales_history from public, anon, authenticated;
grant select on public.mta_sales_milestones, public.mta_sales_history to authenticated;
create policy "finance app reads milestones" on public.mta_sales_milestones
  for select to authenticated using ((select public.current_app_role()) is not null);
create policy "finance app reads milestone history" on public.mta_sales_history
  for select to authenticated using ((select public.current_app_role()) is not null);

create function ledger_private.record_mta_sales_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.mta_sales_history(record_id, milestone, previous, current)
  values (new.record_id, new.milestone, to_jsonb(old), to_jsonb(new));
  return new;
end;
$$;
revoke all on function ledger_private.record_mta_sales_history() from public, anon, authenticated;
create trigger record_mta_sales_history after insert or update on public.mta_sales_milestones
for each row execute function ledger_private.record_mta_sales_history();

create table ledger_private.mta_sales_scans (
  id uuid primary key default gen_random_uuid(),
  date_from date not null,
  date_to date not null,
  cursor text,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  check (date_from <= date_to)
);
create unique index mta_sales_one_open_scan
  on ledger_private.mta_sales_scans ((true)) where completed_at is null;
create table ledger_private.mta_sales_scan_items (
  scan_id uuid not null references ledger_private.mta_sales_scans on delete cascade,
  record_id text not null,
  milestone text not null,
  event_date date not null,
  branch text,
  amount numeric not null,
  primary key (scan_id, record_id, milestone)
);
alter table ledger_private.mta_sales_scans enable row level security;
alter table ledger_private.mta_sales_scan_items enable row level security;
revoke all on ledger_private.mta_sales_scans, ledger_private.mta_sales_scan_items from public, anon, authenticated;
grant select, insert, update, delete on ledger_private.mta_sales_scans, ledger_private.mta_sales_scan_items to service_role;

create function ledger_private.publish_mta_sales_scan(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare scan ledger_private.mta_sales_scans;
begin
  select * into strict scan from ledger_private.mta_sales_scans where id = p_id for update;
  if scan.completed_at is not null then return; end if;
  insert into public.mta_sales_milestones as existing(record_id, milestone, event_date, branch, amount)
  select record_id, milestone, event_date, branch, amount
  from ledger_private.mta_sales_scan_items where scan_id = p_id
  on conflict (record_id, milestone) do update
    set event_date = excluded.event_date, branch = excluded.branch, amount = excluded.amount, status = 'active'
  where existing.status <> 'reversed' and (
    existing.status <> 'active' or (existing.event_date, existing.branch, existing.amount)
      is distinct from (excluded.event_date, excluded.branch, excluded.amount)
  );
  update public.mta_sales_milestones existing set status = 'ineligible'
  where existing.status = 'active' and existing.event_date between scan.date_from and scan.date_to
    and not exists (select 1 from ledger_private.mta_sales_scan_items item
      where item.scan_id = p_id and (item.record_id, item.milestone) = (existing.record_id, existing.milestone));
  update ledger_private.mta_sales_scans set completed_at = now(), cursor = null where id = p_id;
  delete from ledger_private.mta_sales_scan_items where scan_id = p_id;
end;
$$;
revoke all on function ledger_private.publish_mta_sales_scan(uuid) from public, anon, authenticated;
grant execute on function ledger_private.publish_mta_sales_scan(uuid) to service_role;

create function public.set_mta_sales_reversal(p_record_id text, p_milestone text, p_reverse boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or coalesce(public.current_app_role(), '') not in ('finance', 'admin') then
    raise exception 'Finance access is required.' using errcode = '42501';
  end if;
  update public.mta_sales_milestones
  set status = case when p_reverse then 'reversed' else 'ineligible' end
  where record_id = p_record_id and milestone = p_milestone
    and status = case when p_reverse then 'active' else 'reversed' end;
end;
$$;
revoke all on function public.set_mta_sales_reversal(text, text, boolean) from public, anon;
grant execute on function public.set_mta_sales_reversal(text, text, boolean) to authenticated;

create function public.get_mta_sales_months(p_from date, p_to date, p_branch text default null)
returns table (month date, milestone text, amount numeric)
language sql stable security invoker set search_path = '' as $$
  select date_trunc('month', event_date)::date, milestone, sum(amount)
  from public.mta_sales_milestones
  where status = 'active' and event_date between p_from and p_to
    and (p_branch is null or (p_branch = 'no-branch' and branch is null)
      or (p_branch = 'Overhead' and branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market'))
      or branch = p_branch)
  group by 1, 2;
$$;
revoke all on function public.get_mta_sales_months(date, date, text) from public, anon;
grant execute on function public.get_mta_sales_months(date, date, text) to authenticated;
