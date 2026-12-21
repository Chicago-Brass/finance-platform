-- A verified cleanup can leave only disposals. Refuse scans that lose all existing additions.
create or replace function ledger_private.refresh_delivered_inventory(p_rows jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_rows is null or not (p_rows @> '[{"kind":"out"}]')
    or (not (p_rows @> '[{"kind":"in"}]') and exists (
      select 1 from public.delivered_inventory_lines where kind = 'in'
    )) then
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
