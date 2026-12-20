-- Reporting only. Keep the original journals and stock valuations intact.
create table public.delivered_inventory_lines (
  id bigint generated always as identity primary key,
  source_id text not null check (source_id ~ '^rec[A-Za-z0-9]{14}$'),
  kind text not null check (kind in ('in','out')),
  event_date date not null check (event_date between date '2026-01-01' and date '2026-12-31'),
  amount numeric(16,2) not null,
  branch text,
  unique (source_id, kind)
);
alter table public.delivered_inventory_lines enable row level security;
revoke all on public.delivered_inventory_lines from public, anon, authenticated, service_role;
grant select on public.delivered_inventory_lines to authenticated, service_role;
create policy "Finance reads delivered inventory" on public.delivered_inventory_lines for select to authenticated
  using ((select public.current_app_role()) is not null);

create function ledger_private.refresh_delivered_inventory(p_rows jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (p_rows @> '[{"kind":"in"}]' and p_rows @> '[{"kind":"out"}]') or p_rows is null then
    raise exception 'Incomplete OPS inventory snapshot';
  end if;
  insert into public.delivered_inventory_lines as d (source_id, kind, event_date, amount, branch)
  select source_id, kind, event_date, amount, branch from jsonb_to_recordset(p_rows)
    as r(source_id text, kind text, event_date date, amount numeric, branch text)
  on conflict (source_id, kind) do update set
    event_date = excluded.event_date, amount = excluded.amount, branch = excluded.branch
  where (d.event_date,d.amount,d.branch) is distinct from (excluded.event_date,excluded.amount,excluded.branch);

  delete from public.delivered_inventory_lines d where not exists
    (select from jsonb_array_elements(p_rows) r where r->>'source_id' = d.source_id and r->>'kind' = d.kind);
end;
$$;
revoke all on function ledger_private.refresh_delivered_inventory(jsonb) from public, anon, authenticated;
grant execute on function ledger_private.refresh_delivered_inventory(jsonb) to service_role;

-- Preserve the existing invoice logic as a separate security-invoker view.
alter view public.delivered_cost_lines rename to delivered_invoice_cost_lines;
create view public.delivered_cost_lines with (security_invoker = true) as
select line_id, record_id, branch, amount, event_date, milestone from public.delivered_invoice_cost_lines
union all
select id, source_id, branch, amount, event_date, 'delivered-inventory' from public.delivered_inventory_lines;
revoke all on public.delivered_cost_lines from public, anon, authenticated, service_role;
grant select on public.delivered_cost_lines to authenticated, service_role;
notify pgrst, 'reload schema';
