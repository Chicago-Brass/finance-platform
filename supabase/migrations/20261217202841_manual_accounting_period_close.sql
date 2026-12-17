-- Posting follows the saved period status. Calendar dates never close an open month.
create or replace function ledger_private.period_accepts_posting(
  p_date date, p_now timestamptz default transaction_timestamp()
) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1
    from public.accounting_periods
    where period_month = date_trunc('month', p_date::timestamp)::date
      and status = 'open'
  )
$$;

-- The installed cron calls this function by name. Retain automatic opening
-- of the current month and leave all closing to the dashboard.
create or replace function ledger_private.auto_close_accounting_periods(
  p_now timestamptz default transaction_timestamp()
) returns integer
language plpgsql security definer set search_path='' as $$
declare
  month_start date := date_trunc('month', p_now at time zone 'America/Chicago')::date;
begin
  if exists (select 1 from ledger_private.period_automation)
     and not exists (select 1 from public.accounting_periods where period_month = month_start)
     and pg_try_advisory_xact_lock(hashtextextended('ledger period:' || to_char(month_start, 'YYYY-MM'), 0)) then
    insert into public.accounting_periods(period_month, status)
    values (month_start, 'open') on conflict do nothing;
    if found then
      insert into public.ledger_period_history(period_month, action, actor, reason, created_at)
      values (month_start, 'period_opened', 'Period automation', 'The accounting month opened.', p_now);
    end if;
  end if;
  return 0;
end
$$;

-- Preserve the overview view's shape for older clients while suppressing the retired cutoff.
create or replace function public.period_automatic_close_at(p_month date) returns timestamptz
language sql stable security definer set search_path='' as $$
  select null::timestamptz
$$;

drop function ledger_private.period_manually_opened_after_cutoff(date);
drop function ledger_private.period_cutoff(date);
