-- A legacy bill may predate the ledger. Only cache its verified FIN date, never its amount.
create table public.report_invoice_dates (
  invoice_id text primary key check (invoice_id ~ '^rec[A-Za-z0-9]{14}$'),
  invoice_date date not null
);
alter table public.report_invoice_dates enable row level security;
revoke all on public.report_invoice_dates from public, anon, authenticated;
grant select on public.report_invoice_dates to authenticated;
grant select, insert on public.report_invoice_dates to service_role;
create policy "Finance reads invoice dates" on public.report_invoice_dates for select to authenticated
  using ((select public.current_app_role()) is not null);

-- One row per posted line, even for split bills, signed corrections and reused invoice IDs.
create view public.delivered_cost_lines with (security_invoker = true) as
with bills as (
  select source_record_id, min(source_date) invoice_date
  from public.journal_entries
  where source_table = 'tbldQXuqNEp8G5pfs' and status = 'posted'
  group by source_record_id having count(distinct source_date) = 1
), costs as (
  select l.id line_id, l.account_code, l.branch, l.debit - l.credit amount,
    case when e.source_table = 'tbldQXuqNEp8G5pfs' then e.source_record_id
         when cardinality(l.invoice_ref) = 1 then l.invoice_ref[1] end invoice_id
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
  where e.status = 'posted' and l.account_code in ('922.000','004.011')
)
select c.line_id, c.invoice_id record_id, c.branch, c.amount,
       coalesce(b.invoice_date, f.invoice_date) event_date,
       case c.account_code when '922.000' then 'delivered-freight-in' else 'delivered-discounts' end milestone
from costs c left join bills b on b.source_record_id = c.invoice_id
left join public.report_invoice_dates f on f.invoice_id = c.invoice_id;
revoke all on public.delivered_cost_lines from public, anon, authenticated;
grant select on public.delivered_cost_lines to authenticated, service_role;

create or replace function public.get_mta_sales_months(p_from date, p_to date, p_branch text default null)
returns table (month date, milestone text, amount numeric)
language sql stable security invoker set search_path = '' as $$
  select date_trunc('month', event_date)::date, milestone, sum(amount)
  from (
    select event_date, milestone, branch, amount from public.mta_sales_milestones where status = 'active'
    union all
    select event_date, milestone, branch, amount from public.delivered_cost_lines
  ) records
  where event_date between p_from and p_to
    and (p_branch is null or (p_branch = 'no-branch' and branch is null)
      or (p_branch = 'Overhead' and branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market'))
      or branch = p_branch)
  group by 1, 2;
$$;
notify pgrst, 'reload schema';
