-- Run only in an empty disposable ledger after migrations.
begin;
insert into public.app_users(email,role,active) values ('memo@example.test','finance',true);
insert into ledger_private.inventory_commitments
  (po_record_id,confirmed_on,quantity_tenths,cents,shipped_quantity_tenths,shipped_cents,allocation_as_of)
select 'rec'||lpad(i::text,14,'0'), date '2026-01-01',20,1000,10,500,date '2026-01-15'
from generate_series(1,1005) i;
insert into ledger_private.inventory_commitments
  (po_record_id,confirmed_on,quantity_tenths,cents,shipped_quantity_tenths,shipped_cents,allocation_as_of)
values ('rec00000000009998','2026-01-01',10,500,10,500,'2026-01-15'),
       ('rec00000000009999','2026-01-01',0,0,0,0,'2026-01-15');
do $$ begin
  if has_function_privilege('anon','public.get_inventory_commitment_details()','execute') then
    raise exception 'Unexpected anonymous access';
  end if;
end $$;
set local role authenticated;
set local request.jwt.claims = '{"email":"unknown@example.test"}';
do $$ begin
  if public.get_inventory_commitment_details() is not null then raise exception 'Not an app user'; end if;
end $$;
set local request.jwt.claims = '{"email":"memo@example.test"}';
do $$ declare detail jsonb := public.get_inventory_commitment_details(); begin
  if detail is null or detail - 'orders' is distinct from public.get_inventory_commitment_summary()
    or jsonb_array_length(detail->'orders') <> 1006
    or (detail->>'cents')::bigint <> 502500
    or (select sum((r->>'remaining')::bigint) from jsonb_array_elements(detail->'orders') r) <> 502500
  then raise exception 'Wrong commitment details'; end if;
end $$;
reset role;
update ledger_private.inventory_commitments set allocation_as_of='2026-01-16' where po_record_id='rec00000000009998';
set local role authenticated;
do $$ begin
  if public.get_inventory_commitment_details() is not null then raise exception 'Mixed dates'; end if;
end $$;
rollback;
