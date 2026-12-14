create or replace view ledger_private.monitor_runs as
select r.id, r.created_at as started_at, r.updated_at as last_at,
  coalesce((select c.trigger from ledger_private.monitor_calls c where c.run_key=r.run_key and c.status<400
    order by c.started_at limit 1),
    ledger_private.monitor_trigger(r.run_key,r.state ? 'source',r.state->>'mode'='inventory',coalesce(r.state->>'dryRun','false')='true')) as trigger,
  case when r.state ? 'source' then 'Single record'
    when r.state->>'mode'='inventory' then 'Inventory'
    else 'Rule batch' end as scope,
  case when r.state->>'done'='true' then
    case
      when a.attempts>0 and a.failures=a.attempts and coalesce((r.state#>>'{stats,posted}')::int,0)=0 then 'Failed'
      when greatest(coalesce((r.state#>>'{stats,errors}')::int,0),a.failures)>0 then 'Completed with failures'
      else 'Completed' end
    when r.locked_until>now() then 'Running' else 'Awaiting continuation' end as outcome,
  a.attempts, (r.state#>>'{stats,posted}')::int as posted,
  greatest(coalesce((r.state#>>'{stats,errors}')::int,0),a.failures) as failures,
  case when r.state->>'done'='true' and r.state->>'mode' is distinct from 'inventory'
    then extract(epoch from r.updated_at-r.created_at)::int end as seconds
from public.ledger_daily_runs r
cross join lateral (select count(*)::int attempts,count(*) filter(where outcome='failed')::int failures
  from public.ledger_rule_attempts where run_id=r.id) a
union all
select c.id,c.started_at,c.finished_at,c.trigger,'Single request',
  case when c.status=409 then 'Blocked' when c.status>=400 then 'Failed' when c.status=202 then 'Queued' else 'Completed' end,
  0,0,case when c.status>=400 and c.status<>409 then 1 else 0 end,
  extract(epoch from c.finished_at-c.started_at)::int
from ledger_private.monitor_calls c
where not exists(select 1 from public.ledger_daily_runs r where r.run_key=c.run_key);

create or replace function ledger_private.monitor_airtable_link(p_table text,p_record text)
returns text language sql immutable set search_path='' as $$
  select case when p_table ~ '^tbl[A-Za-z0-9]{14}$' and p_record ~ '^rec[A-Za-z0-9]{14}$'
    then 'https://airtable.com/' ||
      case
        when p_table='tblwb6hTGQddUcwv3' then 'appUmNWk9Fry1AB5g'
        when p_table in ('tbluu8xLl2sH5K6Bl','tblWJa1fBZ5N3Gr2R') then 'appHRH3XsxSDnNc6u'
        else 'app0Q1UMEdUeWl538'
      end
      || '/' || p_table || '/' || p_record end
$$;
