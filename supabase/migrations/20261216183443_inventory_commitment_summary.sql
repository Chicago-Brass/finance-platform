-- Only the latest consolidated commitment is retained. Do not synthesize branch or historical totals.
create function public.get_inventory_commitment_summary() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('asOf',max(allocation_as_of),'cents',sum(outstanding_cents))
  from ledger_private.inventory_commitments
  where public.current_app_role() is not null
  having count(*) > 0 and count(allocation_as_of)=count(*) and min(allocation_as_of)=max(allocation_as_of)
$$;
revoke all on function public.get_inventory_commitment_summary() from public, anon;
grant execute on function public.get_inventory_commitment_summary() to authenticated;
notify pgrst, 'reload schema';
