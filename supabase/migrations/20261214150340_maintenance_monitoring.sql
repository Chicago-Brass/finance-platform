-- Monitor the posting pipeline without publishing checkpoint state or request bodies.
create table ledger_private.monitor_calls (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null,
  finished_at timestamptz not null,
  run_key text,
  trigger text not null,
  status integer not null check (status between 100 and 599)
);
create index monitor_calls_started on ledger_private.monitor_calls(started_at desc);
create index monitor_calls_run on ledger_private.monitor_calls(run_key, started_at desc);
grant insert on ledger_private.monitor_calls to service_role;

create table ledger_private.monitor_failures (
  id uuid primary key,
  first_at timestamptz not null,
  last_at timestamptz not null,
  occurrences integer not null default 1,
  resolved_at timestamptz,
  resolved_by uuid,
  note text,
  last_error text
);

create table ledger_private.monitor_resolution_events (
  id bigint generated always as identity primary key,
  failure_id uuid not null,
  changed_at timestamptz not null default now(),
  changed_by uuid not null,
  resolved boolean not null,
  note text
);
create index monitor_resolution_events_failure on ledger_private.monitor_resolution_events(failure_id,changed_at desc);

create function ledger_private.track_monitor_failure() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.outcome = 'failed' then
    if tg_op = 'UPDATE' then
      if old.outcome = 'failed' and old.occurred_at = new.occurred_at then return new; end if;
    end if;
    insert into ledger_private.monitor_failures(id,first_at,last_at,last_error) values (new.id,new.occurred_at,new.occurred_at,new.error)
    on conflict(id) do update set last_at=excluded.last_at,
      occurrences=monitor_failures.occurrences+1, resolved_at=null, resolved_by=null, note=null,last_error=excluded.last_error
    where excluded.last_at > monitor_failures.last_at;
  end if;
  return new;
end;
$$;
revoke all on function ledger_private.track_monitor_failure() from public, anon, authenticated;
create trigger track_monitor_failure after insert or update on public.ledger_rule_attempts
for each row execute function ledger_private.track_monitor_failure();

insert into ledger_private.monitor_failures(id,first_at,last_at,last_error)
select id,occurred_at,occurred_at,error from public.ledger_rule_attempts where outcome='failed'
on conflict do nothing;

create function ledger_private.monitor_trigger(p_key text,p_target boolean,p_inventory boolean,p_preview boolean)
returns text language sql immutable set search_path='' as $$
  select case
    when p_preview then 'Preview'
    when p_key like 'scheduled:dashboard:%' then 'Manual sync'
    when p_inventory then 'Inventory'
    when p_key like 'scheduled:%' then 'Nightly cron'
    when p_target then 'Targeted push'
    else 'API / unknown'
  end
$$;

create view ledger_private.monitor_runs as
select r.id, r.created_at as started_at, r.updated_at as last_at,
  coalesce((select c.trigger from ledger_private.monitor_calls c where c.run_key=r.run_key and c.status<400
    order by c.started_at limit 1),
    ledger_private.monitor_trigger(r.run_key,r.state ? 'source',r.state->>'mode'='inventory',coalesce(r.state->>'dryRun','false')='true')) as trigger,
  case when r.state ? 'source' then 'Single record'
    when r.state->>'mode'='inventory' then 'Inventory'
    else 'Rule batch' end as scope,
  case when r.state->>'done'='true' then
    case when greatest(coalesce((r.state#>>'{stats,errors}')::int,0),a.failures)>0 then 'Completed with failures' else 'Completed' end
    when r.locked_until>now() then 'Running' else 'Awaiting continuation' end as outcome,
  a.attempts, (r.state#>>'{stats,posted}')::int as posted,
  greatest(coalesce((r.state#>>'{stats,errors}')::int,0),a.failures) as failures,
  case when r.state->>'done'='true' then extract(epoch from r.updated_at-r.created_at)::int end as seconds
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

create function ledger_private.monitor_airtable_link(p_table text,p_record text)
returns text language sql immutable set search_path='' as $$
  select case when p_table ~ '^tbl[A-Za-z0-9]{14}$' and p_record ~ '^rec[A-Za-z0-9]{14}$'
    then 'https://airtable.com/' ||
      case when p_table in ('tbluu8xLl2sH5K6Bl','tblWJa1fBZ5N3Gr2R') then 'appHRH3XsxSDnNc6u' else 'app0Q1UMEdUeWl538' end
      || '/' || p_table || '/' || p_record end
$$;

create view ledger_private.monitor_errors as
select a.id,a.run_id,a.rule_code,a.source_table,a.source_record_id,
  coalesce(f.last_error,'Record posting failed.') as error,
  f.first_at,f.last_at,f.occurrences,f.resolved_at,f.resolved_by,f.note,
  (select trigger from ledger_private.monitor_runs m where m.id=r.id) as trigger
from ledger_private.monitor_failures f
join public.ledger_rule_attempts a on a.id=f.id
join public.ledger_daily_runs r on r.id=a.run_id
union all
select c.id,coalesce(r.id,c.id),null,null,null,'Sync request returned HTTP '||c.status,
  c.started_at,c.finished_at,1,f.resolved_at,f.resolved_by,f.note,c.trigger
from ledger_private.monitor_calls c left join ledger_private.monitor_failures f on f.id=c.id
left join public.ledger_daily_runs r on r.run_key=c.run_key
where c.status>=400 and c.status<>409;

create function public.set_monitor_failure_resolution(p_id uuid,p_resolved boolean,p_note text,p_seen timestamptz)
returns void language plpgsql security definer set search_path='' as $$
declare entry ledger_private.monitor_errors%rowtype;
begin
  if auth.uid() is null or coalesce(public.current_app_role(),'') <> 'admin' then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  if p_resolved is null or length(coalesce(p_note,''))>1000 or (p_resolved and nullif(btrim(coalesce(p_note,'')),'') is null) then
    raise exception 'Provide a resolution note' using errcode='22023';
  end if;
  select * into entry from ledger_private.monitor_errors where id=p_id;
  if not found or entry.last_at is distinct from p_seen then raise exception 'Failure changed' using errcode='40001'; end if;
  insert into ledger_private.monitor_failures(id,first_at,last_at,resolved_at,resolved_by,note)
  values (p_id,entry.first_at,entry.last_at,case when p_resolved then now() end,
    case when p_resolved then auth.uid() end,case when p_resolved then btrim(p_note) end)
  on conflict(id) do update set resolved_at=excluded.resolved_at,resolved_by=excluded.resolved_by,note=excluded.note
  where monitor_failures.last_at=p_seen and monitor_failures.resolved_at is not distinct from entry.resolved_at;
  if not found then raise exception 'Failure changed' using errcode='40001'; end if;
  insert into ledger_private.monitor_resolution_events(failure_id,changed_by,resolved,note)
  values(p_id,auth.uid(),p_resolved,case when p_resolved then btrim(p_note) end);
end;
$$;

create function public.read_maintenance_monitor(p_view text,p_from date,p_to date,p_key text default '',
  p_offset integer default 0,p_filter text default '')
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  starts timestamptz := p_from::timestamp at time zone 'America/Chicago';
  ends timestamptz := (p_to+1)::timestamp at time zone 'America/Chicago';
  rows jsonb := '[]';
  days jsonb := '[]';
  totals jsonb := '{}';
  selected uuid;
begin
  if auth.uid() is null or public.current_app_role() is null then
    raise exception 'Approved access required' using errcode='42501';
  end if;
  if p_from is null or p_to is null or p_to-p_from not between 0 and 365
    or p_offset not between 0 and 50000 or length(p_key)>80 or length(p_filter)>80 then
    raise exception 'Invalid monitoring filters' using errcode='22023';
  end if;

  if p_view in ('runs','day') then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (
      select * from ledger_private.monitor_runs r where r.started_at>=starts and r.started_at<ends
        and (p_filter='' or r.trigger=p_filter)
      order by r.started_at desc,r.id desc limit 51 offset p_offset
    ) x;
    select jsonb_build_object(
      'requests',(select count(*) from ledger_private.monitor_runs r where r.started_at>=starts and r.started_at<ends and (p_filter='' or r.trigger=p_filter)),
      'attempts',(select count(*) from public.ledger_rule_attempts a where a.occurred_at>=starts and a.occurred_at<ends),
      'posted',(select count(*) from public.journal_entries j where j.status='posted' and j.reverses_entry_id is null and j.posted_at>=starts and j.posted_at<ends),
      'failures',(select count(*) from ledger_private.monitor_errors e where e.resolved_at is null)
    ) into totals;
  elsif p_view='failures' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (
      select id,run_id,rule_code,source_record_id,error,first_at,last_at,occurrences,resolved_at,note,trigger,
        ledger_private.monitor_airtable_link(source_table,source_record_id) audit_link
      from ledger_private.monitor_errors e where e.last_at>=starts and e.last_at<ends
      and ((e.resolved_at is not null)=(p_filter='resolved'))
      and (p_key='' or strpos(lower(concat_ws(' ',e.error,e.source_record_id,e.rule_code,e.trigger)),lower(p_key))>0)
      order by e.last_at desc,e.id desc limit 51 offset p_offset
    ) x;
  elsif p_view='rules' then
    with a as (
      select rule_code,count(distinct run_id) requests,count(*) attempts,
        count(*) filter(where outcome='failed') failures,max(occurred_at) last_at
      from public.ledger_rule_attempts where occurred_at>=starts and occurred_at<ends group by rule_code
    ), j as (
      select e.rule_code,count(distinct e.id) posted,count(l.id) lines,max(e.posted_at) last_at,
        count(distinct (e.source_table,e.source_record_id)) filter(where e.source_record_id is not null) posted_records
      from public.journal_entries e left join public.journal_lines l on l.entry_id=e.id
      where e.status='posted' and e.reverses_entry_id is null and e.posted_at>=starts and e.posted_at<ends group by e.rule_code
    )
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (
      select r.rule_code id,r.display_code,r.trigger_name name,r.chart_family family,r.enabled,
        coalesce(a.requests,0) requests,coalesce(a.attempts,0) attempts,coalesce(a.failures,0) failures,
        coalesce(j.posted_records,0) posted_records,coalesce(j.posted,0) posted,coalesce(j.lines,0) lines,greatest(a.last_at,j.last_at) last_at
      from public.ledger_rules r left join a using(rule_code) left join j using(rule_code)
      where r.retired_at is null and (p_filter='' or strpos(lower(r.rule_code||' '||r.trigger_name),lower(p_filter))>0)
      order by coalesce(r.display_code,r.rule_code) collate "C", r.rule_code limit 51 offset p_offset
    ) x;
  elsif p_view in ('run','rule','rule-journals','failure','calls') then
    if p_view in ('run','failure','calls') then selected := p_key::uuid; end if;
    if p_view='run' then
      select to_jsonb(r) into totals from ledger_private.monitor_runs r where id=selected;
    elsif p_view='rule' then
      select jsonb_build_object('name',r.trigger_name,'enabled',r.enabled,'display_code',r.display_code,
        'all_records', (select count(distinct (e.source_table,e.source_record_id)) from public.journal_entries e
          where e.rule_code=p_key and e.status='posted' and e.reverses_entry_id is null and e.source_record_id is not null),
        'all_posted', (select count(*) from public.journal_entries e where e.rule_code=p_key and e.status='posted' and e.reverses_entry_id is null),
        'all_lines', (select count(*) from public.journal_lines l join public.journal_entries e on e.id=l.entry_id
          where e.rule_code=p_key and e.status='posted' and e.reverses_entry_id is null),
        'requests',a.requests,'attempts',a.attempts,'failures',a.failures)
      into totals from public.ledger_rules r cross join lateral (
        select count(distinct run_id) requests,count(*) attempts,count(*) filter(where outcome='failed') failures
        from public.ledger_rule_attempts where rule_code=p_key and occurred_at>=starts and occurred_at<ends
      ) a where rule_code=p_key;
    end if;
    if p_view='failure' then
      select to_jsonb(x) into totals from (select id,run_id,rule_code,source_record_id,error,first_at,last_at,occurrences,resolved_at,note,trigger,
        ledger_private.monitor_airtable_link(source_table,source_record_id) audit_link
        from ledger_private.monitor_errors where id=selected) x;
      select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (
        select id::text,changed_at as last_at,case when resolved then 'Resolved' else 'Reopened' end as outcome,note
        from ledger_private.monitor_resolution_events where failure_id=selected order by changed_at desc,id desc limit 51 offset p_offset
      ) x;
    elsif p_view='rule-journals' then
      select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (
        select e.id,e.entry_number,e.posted_at last_at,e.source_record_name,e.reference_number,e.audit_link,
          (select count(*) from public.journal_lines where entry_id=e.id) lines
        from public.journal_entries e where e.rule_code=p_key and e.status='posted' and e.reverses_entry_id is null
          and e.posted_at>=starts and e.posted_at<ends
        order by e.posted_at desc,e.entry_number desc limit 51 offset p_offset
      ) x;
    elsif p_view='calls' then
      select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (
        select c.id,c.started_at,c.finished_at,c.status from ledger_private.monitor_calls c
        where c.id=selected or c.run_key=(select r.run_key from public.ledger_daily_runs r where r.id=selected)
        order by c.started_at desc,c.id desc limit 51 offset p_offset
      ) x;
    else
      select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (
        select a.id,a.run_id,a.rule_code,a.source_record_id,a.occurred_at last_at,a.outcome,a.error,
          e.entry_number,e.source_record_name,coalesce(e.audit_link,ledger_private.monitor_airtable_link(a.source_table,a.source_record_id)) audit_link
        from public.ledger_rule_attempts a
        left join lateral (
          select j.entry_number,j.source_record_name,j.audit_link from public.journal_entries j
          where j.rule_code=a.rule_code and j.source_table=a.source_table and j.source_record_id=a.source_record_id
            and j.status='posted' and j.reverses_entry_id is null and j.posted_at<=a.occurred_at
          order by j.posted_at desc,j.entry_number desc limit 1
        ) e on a.outcome='succeeded'
        where ((p_view='run' and a.run_id=selected) or
          (p_view='rule' and a.rule_code=p_key and a.occurred_at>=starts and a.occurred_at<ends))
          and (p_filter='' or a.outcome=p_filter)
        order by a.occurred_at desc,a.id desc limit 51 offset p_offset
      ) x;
    end if;
  else raise exception 'Unknown monitoring view' using errcode='22023';
  end if;

  if p_view='day' and p_offset=0 then
    with a as (
      select extract(hour from occurred_at at time zone 'America/Chicago')::integer as hour_bucket,
        count(*) attempts,count(*) filter(where outcome='failed') failures
      from public.ledger_rule_attempts where occurred_at>=starts and occurred_at<ends group by 1
    )
    select jsonb_agg(jsonb_build_object('day',p_from,'hour',h.hour_bucket,'attempts',coalesce(a.attempts,0),
      'failures',coalesce(a.failures,0),'requests',0) order by h.hour_bucket) into days
    from generate_series(0,23) h(hour_bucket) left join a using(hour_bucket);
  elsif p_view in ('runs','rule') and p_offset=0 then
    with a as (
      select (occurred_at at time zone 'America/Chicago')::date as day_bucket,count(*) attempts,
        count(*) filter(where outcome='failed') failures
      from public.ledger_rule_attempts where occurred_at>=starts and occurred_at<ends
        and (p_view<>'rule' or rule_code=p_key) group by 1
    ), r as (
      select (started_at at time zone 'America/Chicago')::date as day_bucket,count(*) requests
      from ledger_private.monitor_runs where p_view<>'rule' and started_at>=starts and started_at<ends
      group by 1
    )
    select coalesce(jsonb_agg(jsonb_build_object('day',d.day_bucket::date,'attempts',coalesce(a.attempts,0),
      'failures',coalesce(a.failures,0),'requests',coalesce(r.requests,0)) order by d.day_bucket),'[]') into days
    from generate_series(p_from::timestamp,p_to::timestamp,'1 day'::interval) d(day_bucket)
    left join a on a.day_bucket=d.day_bucket::date left join r on r.day_bucket=d.day_bucket::date;
  end if;
  return jsonb_build_object('rows',rows,'days',days,'totals',totals,
    'canResolve',public.current_app_role()='admin',
    'trackingSince',(select min(progress_tracking_since) from public.ledger_rules));
end;
$$;

revoke all on function public.read_maintenance_monitor(text,date,date,text,integer,text) from public,anon,authenticated;
revoke all on function public.set_monitor_failure_resolution(uuid,boolean,text,timestamptz) from public,anon,authenticated;
grant execute on function public.read_maintenance_monitor(text,date,date,text,integer,text) to authenticated;
grant execute on function public.set_monitor_failure_resolution(uuid,boolean,text,timestamptz) to authenticated;
