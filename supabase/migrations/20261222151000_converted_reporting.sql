alter table public.mta_sales_milestones
  drop constraint mta_sales_milestones_milestone_check,
  add constraint mta_sales_milestones_milestone_check check (milestone in (
    'converted', 'converted-coordination', 'converted-freight', 'converted-cogs',
    'delivered', 'delivered-coordination', 'delivered-freight', 'delivered-cogs'
  ));

alter table public.app_users add column can_view_original boolean not null default false;
create function public.can_view_original() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.app_users u
    where u.email = lower(auth.jwt()->>'email') and u.active and u.can_view_original
  );
$$;
revoke all on function public.can_view_original() from public, anon;
grant execute on function public.can_view_original() to authenticated;
