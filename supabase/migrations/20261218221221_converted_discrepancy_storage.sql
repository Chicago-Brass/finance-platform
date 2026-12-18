-- The snapshot is managed through the Storage API. App sessions can only read it.
create policy "maintenance members read Converted audit snapshots"
on storage.objects for select to authenticated
using (
  bucket_id = 'converted-discrepancy'
  and (select public.can_view_maintenance())
);
