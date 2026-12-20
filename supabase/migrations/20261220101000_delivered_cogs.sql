alter table public.mta_sales_milestones
  drop constraint mta_sales_milestones_milestone_check,
  add constraint mta_sales_milestones_milestone_check
    check (milestone in ('converted', 'delivered', 'delivered-coordination', 'delivered-freight', 'delivered-cogs'));
