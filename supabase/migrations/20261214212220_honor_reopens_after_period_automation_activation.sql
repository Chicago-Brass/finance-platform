-- Older setup opens were recorded before there was an automatic close policy.
alter table ledger_private.period_automation add column enabled_at timestamptz;
update ledger_private.period_automation
set enabled_at=coalesce((
  select min(created_at) from public.ledger_period_history where actor='Period automation'
), transaction_timestamp());
alter table ledger_private.period_automation
  alter column enabled_at set default transaction_timestamp(),
  alter column enabled_at set not null;

create or replace function ledger_private.period_manually_opened_after_cutoff(p_month date) returns boolean
language sql stable set search_path='' as $$
  select exists (
    select 1 from public.ledger_period_history h
    where h.period_month=p_month and h.action in ('period_opened','period_reopened')
      and h.actor is distinct from 'Period automation'
      and h.created_at>=greatest(ledger_private.period_cutoff(p_month),
        (select enabled_at from ledger_private.period_automation))
  )
$$;
