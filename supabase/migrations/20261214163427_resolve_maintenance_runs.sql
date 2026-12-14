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
      when (a.failures>0 or c.failures>0) and a.failures=a.resolved and c.failures=c.resolved
        and coalesce((r.state#>>'{stats,errors}')::int,0)<=a.resolved then 'Resolved'
      when a.attempts>0 and a.failures=a.attempts and coalesce((r.state#>>'{stats,posted}')::int,0)=0 then 'Failed'
      when greatest(coalesce((r.state#>>'{stats,errors}')::int,0),a.failures)>0 or c.failures>0 then 'Completed with failures'
      else 'Completed' end
    when r.locked_until>now() then 'Running' else 'Awaiting continuation' end as outcome,
  a.attempts, (r.state#>>'{stats,posted}')::int as posted,
  greatest(coalesce((r.state#>>'{stats,errors}')::int,0),a.failures)+c.failures as failures,
  case when r.state->>'done'='true' and r.state->>'mode' is distinct from 'inventory'
    then extract(epoch from r.updated_at-r.created_at)::int end as seconds
from public.ledger_daily_runs r
cross join lateral (
  select count(*)::int attempts,count(*) filter(where a.outcome='failed')::int failures,
    count(*) filter(where a.outcome='failed' and f.resolved_at>=a.occurred_at)::int resolved
  from public.ledger_rule_attempts a left join ledger_private.monitor_failures f on f.id=a.id where a.run_id=r.id
) a
cross join lateral (
  select count(*)::int failures,count(*) filter(where f.resolved_at>=c.finished_at)::int resolved
  from ledger_private.monitor_calls c left join ledger_private.monitor_failures f on f.id=c.id
  where c.run_key=r.run_key and c.status>=400 and c.status<>409
) c
union all
select c.id,c.started_at,c.finished_at,c.trigger,'Single request',
  case when c.status=409 then 'Blocked'
    when c.status>=400 and f.resolved_at>=c.finished_at then 'Resolved'
    when c.status>=400 then 'Failed' when c.status=202 then 'Queued' else 'Completed' end,
  0,0,case when c.status>=400 and c.status<>409 then 1 else 0 end,
  extract(epoch from c.finished_at-c.started_at)::int
from ledger_private.monitor_calls c left join ledger_private.monitor_failures f on f.id=c.id
where not exists(select 1 from public.ledger_daily_runs r where r.run_key=c.run_key);
