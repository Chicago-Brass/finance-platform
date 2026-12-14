-- Scheduling is enabled explicitly in production after all posting workers are updated.
create table ledger_private.period_automation (
  enabled boolean primary key check (enabled)
);

create function ledger_private.period_cutoff(p_month date) returns timestamptz
language sql stable set search_path='' as $$
  select (p_month + interval '1 month 5 days') at time zone 'America/Chicago'
$$;

create function ledger_private.period_manually_opened_after_cutoff(p_month date) returns boolean
language sql stable set search_path='' as $$
  select exists (
    select 1 from public.ledger_period_history h
    where h.period_month=p_month and h.action in ('period_opened','period_reopened')
      and h.actor is distinct from 'Period automation'
      and h.created_at>=ledger_private.period_cutoff(p_month)
  )
$$;

create function ledger_private.period_accepts_posting(p_date date,p_now timestamptz default transaction_timestamp()) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare
  month_start date := date_trunc('month',p_date::timestamp)::date;
  chicago_month date := date_trunc('month',p_now at time zone 'America/Chicago')::date;
  period_status text;
begin
  select status into period_status from public.accounting_periods where period_month=month_start;
  if not exists(select 1 from ledger_private.period_automation) then return coalesce(period_status='open',false); end if;
  if period_status='closed' then return false; end if;
  if p_now>=ledger_private.period_cutoff(month_start) then
    return coalesce(period_status='open' and ledger_private.period_manually_opened_after_cutoff(month_start),false);
  end if;
  return coalesce(period_status='open',month_start<=chicago_month);
end;
$$;
revoke all on function ledger_private.period_accepts_posting(date,timestamptz) from public,anon,authenticated;
grant execute on function ledger_private.period_accepts_posting(date,timestamptz) to service_role;

create function public.period_automatic_close_at(p_month date) returns timestamptz
language sql stable security definer set search_path='' as $$
  select case when exists(select 1 from ledger_private.period_automation)
    and not ledger_private.period_manually_opened_after_cutoff(p_month)
    then ledger_private.period_cutoff(p_month) end
$$;
revoke all on function public.period_automatic_close_at(date) from public,anon,authenticated;
grant execute on function public.period_automatic_close_at(date) to authenticated,service_role;

do $$
declare
  definition text := pg_get_functiondef('public.tg_journal_entries_guard()'::regprocedure);
  updated text;
begin
  updated := replace(definition,$old$not exists (select 1 from public.accounting_periods p
      where p.period_month=date_trunc('month',new.entry_date::timestamp)::date and p.status='open')$old$,
    'not ledger_private.period_accepts_posting(new.entry_date)');
  if definition=updated then raise exception 'Could not locate the existing period guard'; end if;
  execute updated;
end;
$$;

create or replace view public.v_period_overview with (security_invoker=true) as
with months as (
 select period_month from public.accounting_periods
 union select date_trunc('month',accounting_date)::date from public.ledger_posting_requests
 union select period_month from public.journal_entries where status='posted'
)
select m.period_month,coalesce(p.status,'not_open') as status,p.closed_at,p.closed_by,p.notes,
 (select count(*) from public.journal_entries e where e.period_month=m.period_month and e.status='posted') as posted_count,
 (select count(*) from public.ledger_posting_requests r where r.accounting_date>=m.period_month
   and r.accounting_date<m.period_month+interval '1 month' and r.status='pending') as pending_count,
 (select count(*) from public.journal_entries e where e.period_month=m.period_month and e.status='posted' and e.posted_at>p.closed_at) as adjustments_after_close,
 case when p.status='open' then public.period_automatic_close_at(m.period_month) end as auto_close_at
from months m left join public.accounting_periods p using(period_month);

create function ledger_private.auto_close_accounting_periods(p_now timestamptz default transaction_timestamp()) returns integer
language plpgsql security definer set search_path='' as $$
declare
  chicago_month date := date_trunc('month',p_now at time zone 'America/Chicago')::date;
  previous_month date := (chicago_month-interval '1 month')::date;
  month_start date;
  account_balances jsonb;
  deferred_count integer;
  closed integer := 0;
  close_reason constant text := 'The five-day posting grace period ended.';
begin
  if not exists(select 1 from ledger_private.period_automation) then return 0; end if;
  foreach month_start in array array[previous_month,chicago_month] loop
    if p_now<ledger_private.period_cutoff(month_start)
      and not exists(select 1 from public.accounting_periods where period_month=month_start)
      and pg_try_advisory_xact_lock(hashtextextended('ledger period:'||to_char(month_start,'YYYY-MM'),0)) then
      insert into public.accounting_periods(period_month,status) values(month_start,'open') on conflict do nothing;
      if found then
        insert into public.ledger_period_history(period_month,action,actor,reason,created_at)
        values(month_start,'period_opened','Period automation','The accounting month opened.',p_now);
      end if;
    end if;
  end loop;
  for month_start in
    select p.period_month from public.accounting_periods p
    where p.status='open' and p_now>=ledger_private.period_cutoff(p.period_month)
    order by p.period_month
  loop
    if not pg_try_advisory_xact_lock(hashtextextended('ledger period:'||to_char(month_start,'YYYY-MM'),0)) then continue; end if;
    if ledger_private.period_manually_opened_after_cutoff(month_start) then continue; end if;
    update public.accounting_periods set status='closed',closed_at=p_now,closed_by='Period automation',notes=close_reason
    where period_month=month_start and status='open';
    if not found then continue; end if;
    select count(*) into deferred_count from public.ledger_posting_requests
    where status='pending' and accounting_date>=month_start and accounting_date<month_start+interval '1 month';
    select coalesce(jsonb_agg(to_jsonb(a) order by a.account_code),'[]') into account_balances from (
      select l.account_code,sum(l.debit)::text debit,sum(l.credit)::text credit
      from public.journal_lines l join public.journal_entries e on e.id=l.entry_id
      where e.status='posted' and e.entry_date<month_start+interval '1 month'
      group by l.account_code
    ) a;
    insert into public.ledger_period_history(period_month,action,actor,reason,details,created_at)
    values(month_start,'period_closed','Period automation',close_reason,
      jsonb_build_object('deferredPending',deferred_count,'accountBalances',account_balances),p_now);
    closed := closed+1;
  end loop;
  return closed;
end;
$$;
revoke all on function ledger_private.auto_close_accounting_periods(timestamptz) from public,anon,authenticated,service_role;
