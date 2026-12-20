-- Reporting snapshot only. PAY-10 continues to control booked discounts.
create table public.delivered_discount_lines (
  id bigint generated always as identity primary key,
  source_id text not null unique check (source_id ~ '^rec[A-Za-z0-9]{14}$'),
  invoice_id text not null check (invoice_id ~ '^rec[A-Za-z0-9]{14}$'),
  invoice_date date not null check (invoice_date between date '2026-01-01' and date '2026-12-31'),
  amount numeric(16,2) not null,
  branch text not null,
  line_status text check (line_status is distinct from 'Expired')
);
alter table public.delivered_discount_lines enable row level security;
revoke all on public.delivered_discount_lines from public, anon, authenticated, service_role;
grant select on public.delivered_discount_lines to authenticated, service_role;
create policy "Finance reads delivered discounts" on public.delivered_discount_lines for select to authenticated
  using ((select public.current_app_role()) is not null);

create function ledger_private.refresh_delivered_discounts(p_rows jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(jsonb_array_length(p_rows),0) = 0 then
    raise exception 'Missing FIN discount snapshot';
  end if;
  insert into public.delivered_discount_lines as d (source_id, invoice_id, invoice_date, amount, branch, line_status)
  select source_id, invoice_id, invoice_date, amount, branch, line_status
  from jsonb_to_recordset(p_rows) as r(source_id text, invoice_id text, invoice_date date,
    amount numeric, branch text, line_status text)
  on conflict (source_id) do update set
    invoice_id = excluded.invoice_id, invoice_date = excluded.invoice_date,
    amount = excluded.amount, branch = excluded.branch, line_status = excluded.line_status
  where (d.invoice_id,d.invoice_date,d.amount,d.branch,d.line_status) is distinct from
    (excluded.invoice_id,excluded.invoice_date,excluded.amount,excluded.branch,excluded.line_status);

  delete from public.delivered_discount_lines d where not exists
    (select from jsonb_array_elements(p_rows) r where r->>'source_id' = d.source_id);
end;
$$;
revoke all on function ledger_private.refresh_delivered_discounts(jsonb) from public, anon, authenticated;
grant execute on function ledger_private.refresh_delivered_discounts(jsonb) to service_role;

create or replace view public.delivered_cost_lines with (security_invoker = true) as
with bills as (
  select source_record_id, min(source_date) invoice_date
  from public.journal_entries
  where source_table = 'tbldQXuqNEp8G5pfs' and status = 'posted'
  group by source_record_id having count(distinct source_date) = 1
), costs as (
  select l.id line_id, e.rule_code, e.source_record_id, l.account_code, l.branch, l.debit - l.credit amount,
    case when e.source_table = 'tbldQXuqNEp8G5pfs' then e.source_record_id
         when cardinality(l.invoice_ref) = 1 then l.invoice_ref[1] end invoice_id
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
  where e.status = 'posted' and l.account_code in ('922.000','004.011')
)
select c.line_id, coalesce(d.invoice_id,c.invoice_id) record_id, c.branch, c.amount,
       coalesce(d.invoice_date,b.invoice_date, f.invoice_date) event_date,
       case c.account_code when '922.000' then 'delivered-freight-in' else 'delivered-discounts' end milestone
from costs c left join bills b on b.source_record_id = c.invoice_id
left join public.report_invoice_dates f on f.invoice_id = c.invoice_id
left join public.delivered_discount_lines d on c.account_code = '004.011' and c.rule_code = 'PAY-10' and d.source_id = c.source_record_id
  and coalesce(b.invoice_date,f.invoice_date,d.invoice_date) between date '2026-01-01' and date '2026-12-31'
where c.account_code <> '004.011' or c.rule_code is distinct from 'PAY-10' or d.source_id is not null
   or (coalesce(b.invoice_date,f.invoice_date) between date '2026-01-01' and date '2026-12-31') is not true
union all
-- Negative IDs keep unposted comparison rows distinct from actual journal lines.
select -d.id, d.invoice_id, d.branch, d.amount, d.invoice_date, 'delivered-discounts'
from public.delivered_discount_lines d
where not exists (select from costs c where c.account_code = '004.011' and c.rule_code = 'PAY-10' and c.source_record_id = d.source_id);
notify pgrst, 'reload schema';
