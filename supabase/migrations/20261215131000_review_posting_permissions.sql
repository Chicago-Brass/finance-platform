-- Review approvals are a narrower privilege than opening and closing periods.
alter table public.app_users add column can_approve_postings boolean not null default false;

-- Keep the existing request, journal, source, date and transaction checks. Only
-- a reviewed posting may bypass the normal period policy, on either date.
do $$
declare
  definition text := pg_get_functiondef('public.tg_journal_entries_guard()'::regprocedure);
  old_check text := $guard$and (r.approved_entry_date is null or (new.status='posted' and exists (
            select 1 from public.accounting_periods p where p.period_month=date_trunc('month',new.entry_date::timestamp)::date and p.status='open'
          )))$guard$;
begin
  if strpos(definition, old_check)=0 then
    raise exception 'Unexpected journal approval guard';
  end if;
  execute replace(definition, old_check, $guard$and (
            (new.status='pending' and r.approved_entry_date is null)
            or (new.status='posted' and current_user='service_role' and exists (
              select 1 from public.app_users u where u.email=lower(r.reviewed_by)
                and u.active and u.can_manage_periods and u.can_approve_postings
            ))
          )$guard$);
end
$$;
