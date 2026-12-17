-- One read for the whole memo, independent of journal pagination and PostgREST row limits.
create function public.get_inventory_commitment_details() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'asOf', max(allocation_as_of),
    'cents', sum(outstanding_cents),
    'orders', coalesce(jsonb_agg(jsonb_build_object(
      'id', po_record_id, 'date', confirmed_on, 'ordered', cents, 'shipped', shipped_cents,
      'remaining', outstanding_cents, 'units', outstanding_quantity_tenths
    ) order by outstanding_cents desc, confirmed_on desc, po_record_id)
      filter (where quantity_tenths > 0), '[]'::jsonb)
  )
  from ledger_private.inventory_commitments
  where public.current_app_role() is not null
  having count(*) > 0 and count(allocation_as_of) = count(*) and min(allocation_as_of) = max(allocation_as_of)
$$;
revoke all on function public.get_inventory_commitment_details() from public, anon;
grant execute on function public.get_inventory_commitment_details() to authenticated;
comment on function public.get_inventory_commitment_details() is
  'Consolidated commitment memo by PO. Amounts are cents and remaining units are tenths. Excludes withdrawn zero-quantity placeholders.';
notify pgrst, 'reload schema';
