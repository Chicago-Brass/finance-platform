alter table public.app_users add column can_view_maintenance boolean not null default true;

create function public.can_view_maintenance() returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and exists (
    select 1 from public.app_users u
    where u.email=lower(auth.jwt()->>'email') and u.active and u.can_view_maintenance
  );
$$;
revoke all on function public.can_view_maintenance() from public,anon,authenticated;
grant execute on function public.can_view_maintenance() to authenticated;

create policy "maintenance members read attempts" on public.ledger_rule_attempts
as restrictive for select to authenticated using ((select public.can_view_maintenance()));
create policy "maintenance members read issues" on public.expense_maintenance_issues
as restrictive for select to authenticated using ((select public.can_view_maintenance()));
create policy "maintenance members update issues" on public.expense_maintenance_issues
as restrictive for update to authenticated using ((select public.can_view_maintenance()))
with check ((select public.can_view_maintenance()));
create policy "maintenance members update rules" on public.ledger_rules
as restrictive for update to authenticated using ((select public.can_view_maintenance()))
with check ((select public.can_view_maintenance()));

-- Preserve each RPC's existing security mode and validation.
do $$
declare procedure_name regprocedure; definition text; gated text;
begin
  foreach procedure_name in array array[
    'public.read_maintenance_monitor(text,date,date,text,integer,text)'::regprocedure,
    'public.set_monitor_failure_resolution(uuid,boolean,text,timestamp with time zone)'::regprocedure,
    'public.get_ledger_rule_progress(date,date,text,text,text,text,text,integer,integer)'::regprocedure
  ] loop
    definition := pg_get_functiondef(procedure_name);
    gated := replace(definition,E'\nbegin\n',E'\nbegin\n  if not public.can_view_maintenance() then raise exception \'Maintenance access required\' using errcode=\'42501\'; end if;\n');
    if definition=gated then raise exception 'Could not add access check to %',procedure_name; end if;
    execute gated;
  end loop;
end;
$$;
