-- Full filtered summaries and source-specific keyset pages for shared record sidebars.
create or replace function public.get_account_activity_filtered(
  p_account text, p_from date, p_to date, p_branch text default null,
  p_query text default '', p_month text default '', p_offset text default '', p_side text default 'all',
  p_after_date date default null, p_after_entry bigint default null, p_after_line integer default null
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_account is null or p_account !~ '^\d{3}\.\d{3}$' or p_from is null or p_to is null
    or p_from > p_to or p_to - p_from > 3700 or p_query is null or length(p_query) > 200
    or p_month is null or (p_month <> '' and p_month !~ '^\d{4}-(0[1-9]|1[0-2])$')
    or p_offset is null or (p_offset not in ('', 'split', 'none') and p_offset !~ '^\d{3}\.\d{3}$')
    or p_side is null or p_side not in ('all', 'debit', 'credit')
    or num_nonnulls(p_after_date, p_after_entry, p_after_line) not in (0, 3)
    or p_after_entry < 1 or p_after_line < 1 then
    raise exception 'Invalid account activity request' using errcode = '22023';
  end if;
  return (
    with base as materialized (
      select v.date, v.entry_number, v.line_no, v.line_id, v.reverses_entry_id,
        v.debit, v.credit, v.notes, v.audit_link, v.offset_is_split,
        case when v.offset_is_split then null else v.offsetting_account_number end as offset_code,
        case when v.offset_is_split then null else v.offsetting_account_name end as offset_name,
        case when v.offset_is_split then 'split' else coalesce(v.offsetting_account_number, 'none') end as offset_key,
        case when v.offset_is_split then 'Split / multiple accounts'
          when v.offsetting_account_number is null then 'No offsetting account'
          else concat_ws(' ', v.offsetting_account_number, v.offsetting_account_name) end as offset_label,
        coalesce(j.client_names, '{}'::text[]) as client_names, coalesce(j.vendor_names, '{}'::text[]) as vendor_names,
        j.reference_number, j.source_record_name
      from public.v_ledger_reviewable v
      join public.journal_entries j on j.id = v.entry_id
      join public.journal_lines l on l.id = v.line_id
      where v.account_number = p_account and v.status = 'posted' and v.date between p_from and p_to
        and (p_branch is null or l.branch = nullif(p_branch, 'no-branch') or (p_branch = 'no-branch' and l.branch is null))
    ), matched as materialized (
      select * from base b
      where (p_month = '' or to_char(b.date, 'YYYY-MM') = p_month)
        and (p_offset = '' or b.offset_key = p_offset)
        and (p_side = 'all' or (p_side = 'debit' and b.debit <> 0) or (p_side = 'credit' and b.credit <> 0))
        and (btrim(p_query) = '' or strpos(lower(concat_ws(' ',
          (case when b.reverses_entry_id is not null then 'R' else '' end) || lpad(b.entry_number::text, 6, '0'),
          'entry', b.entry_number, b.date, b.offset_label, b.notes, array_to_string(b.client_names, ' '),
          array_to_string(b.vendor_names, ' '), b.reference_number, b.source_record_name)), lower(btrim(p_query))) > 0)
    ), page as materialized (
      select * from matched m
      where p_after_date is null or m.date < p_after_date
        or (m.date = p_after_date and m.entry_number < p_after_entry)
        or (m.date = p_after_date and m.entry_number = p_after_entry and m.line_no > p_after_line)
      order by m.date desc, m.entry_number desc, m.line_no limit 1001
    )
    select jsonb_build_object(
      'lines', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.line_id::text, 'date', p.date, 'entry', p.entry_number, 'lineNo', p.line_no,
        'isReversal', p.reverses_entry_id is not null, 'debit', (100 * p.debit)::bigint, 'credit', (100 * p.credit)::bigint,
        'offsetCode', p.offset_code, 'offsetName', p.offset_name, 'offsetSplit', coalesce(p.offset_is_split, false),
        'notes', p.notes, 'auditLink', p.audit_link, 'clientNames', p.client_names, 'vendorNames', p.vendor_names,
        'referenceNumber', p.reference_number, 'sourceRecordName', p.source_record_name
      ) order by p.date desc, p.entry_number desc, p.line_no) from (select * from page order by date desc, entry_number desc, line_no limit 1000) p), '[]'::jsonb),
      'truncated', (select count(*) > 1000 from page),
      'total', (select count(*) from matched), 'totalLines', (select count(*) from base),
      'summary', (select jsonb_build_object('debit', coalesce((100 * sum(debit))::bigint, 0), 'credit', coalesce((100 * sum(credit))::bigint, 0)) from matched),
      'months', coalesce((select jsonb_agg(jsonb_build_object('value', m.month_key, 'label', to_char(to_date(m.month_key || '-01','YYYY-MM-DD'),'FMMonth YYYY')) order by m.month_key desc)
        from (select distinct to_char(date, 'YYYY-MM') as month_key from base) m), '[]'::jsonb),
      'debitLines', (select count(*) from base where debit <> 0), 'creditLines', (select count(*) from base where credit <> 0),
      'offsets', coalesce((select jsonb_agg(jsonb_build_object('value', o.offset_key, 'label', o.offset_label) order by o.offset_label)
        from (select distinct offset_key, offset_label from base) o), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.get_account_activity_filtered(text,date,date,text,text,text,text,text,date,bigint,integer) from public, anon;
grant execute on function public.get_account_activity_filtered(text,date,date,text,text,text,text,text,date,bigint,integer) to authenticated;

create function public.get_sidebar_rule_journals(
  p_rule text, p_from date default null, p_to date default null,
  p_query text default '', p_month text default '', p_account text default '', p_side text default 'all',
  p_after_at timestamptz default null, p_after_entry bigint default null
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_rule is null or p_rule !~ '^[A-Z][A-Z0-9_-]{1,49}$' or (p_from is not null and p_to is not null and p_from > p_to)
    or p_query is null or length(p_query) > 200 or p_month is null or (p_month <> '' and p_month !~ '^\d{4}-(0[1-9]|1[0-2])$')
    or p_account is null or (p_account <> '' and p_account !~ '^\d{3}\.\d{3}$') or p_side is null or p_side not in ('all','debit','credit')
    or (p_after_at is not null and p_after_entry is null) or p_after_entry < 1 then
    raise exception 'Invalid rule journal request' using errcode = '22023';
  end if;
  return (
    with base as materialized (
      select e.* from public.journal_entries e
      where e.rule_code = p_rule and e.status = 'posted'
        and (p_from is null or e.posted_at >= p_from::timestamp at time zone 'America/Chicago')
        and (p_to is null or e.posted_at < (p_to + 1)::timestamp at time zone 'America/Chicago')
    ), matched as materialized (
      select e.* from base e
      where (p_month = '' or to_char(e.posted_at at time zone 'America/Chicago','YYYY-MM') = p_month)
        and (btrim(p_query) = '' or strpos(lower(concat_ws(' ',
          (case when e.reverses_entry_id is not null then 'R' else '' end) || lpad(e.entry_number::text,6,'0'),
          'entry',e.entry_number,e.entry_date,e.description,e.source_record_name,e.source_record_id,
          e.reference_number,array_to_string(e.client_names,' '),array_to_string(e.vendor_names,' '))),lower(btrim(p_query))) > 0)
        and ((p_account = '' and p_side = 'all') or exists (
          select from public.journal_lines l where l.entry_id = e.id
            and (p_account = '' or l.account_code = p_account)
            and (p_side = 'all' or (p_side = 'debit' and l.debit <> 0) or (p_side = 'credit' and l.credit <> 0))
        ))
    ), page as materialized (
      select * from matched e where p_after_entry is null
        or (p_after_at is not null and (e.posted_at < p_after_at or e.posted_at is null))
        or (e.posted_at is not distinct from p_after_at and e.entry_number < p_after_entry)
      order by e.posted_at desc nulls last,e.entry_number desc limit 1001
    ), shown as materialized (
      select * from page order by posted_at desc nulls last,entry_number desc limit 1000
    )
    select jsonb_build_object(
      'records',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'entryNumber',e.entry_number,'entryDate',e.entry_date,'postedAt',e.posted_at,
        'description',e.description,'sourceTable',e.source_table,'sourceRecordId',e.source_record_id,
        'auditLink',e.audit_link,'isReversal',e.reverses_entry_id is not null,
        'lines',coalesce((select jsonb_agg(jsonb_build_object(
          'lineNumber',l.line_no,'accountCode',l.account_code,'accountName',a.name,
          'debit',l.debit::text,'credit',l.credit::text,'branch',l.branch,'auditLink',l.audit_link
        ) order by l.line_no) from public.journal_lines l join public.accounts a on a.code = l.account_code where l.entry_id = e.id),'[]'::jsonb)
      ) order by e.posted_at desc nulls last,e.entry_number desc) from shown e),'[]'::jsonb),
      'total',(select count(*) from matched),
      'next',case when (select count(*) from page) > 1000 then (
        select jsonb_build_object('postedAt',e.posted_at,'entry',e.entry_number)::text from shown e
        order by e.posted_at asc nulls first,e.entry_number asc limit 1
      ) else null end,
      'summary',(select jsonb_build_object('debit',coalesce((100 * sum(l.debit))::bigint,0),
        'credit',coalesce((100 * sum(l.credit))::bigint,0)) from matched e join public.journal_lines l on l.entry_id = e.id),
      'options',jsonb_build_object(
        'months',coalesce((select jsonb_agg(jsonb_build_object('value',m.month_key,'label',to_char(to_date(m.month_key || '-01','YYYY-MM-DD'),'FMMonth YYYY')) order by m.month_key desc)
          from (select distinct to_char(posted_at at time zone 'America/Chicago','YYYY-MM') as month_key from base where posted_at is not null) m),'[]'::jsonb),
        'accounts',coalesce((select jsonb_agg(jsonb_build_object('value',a.code,'label',a.code || ' ' || a.name) order by a.code)
          from public.accounts a where exists (select from base e join public.journal_lines l on l.entry_id = e.id where l.account_code = a.code)),'[]'::jsonb)
      )
    )
  );
end;
$$;
revoke all on function public.get_sidebar_rule_journals(text,date,date,text,text,text,text,timestamptz,bigint) from public,anon;
grant execute on function public.get_sidebar_rule_journals(text,date,date,text,text,text,text,timestamptz,bigint) to authenticated;

create function public.get_sidebar_rule_attempts(
  p_rule text, p_from date default null, p_to date default null,
  p_query text default '', p_month text default '', p_outcome text default 'all',
  p_after_at timestamptz default null, p_after_id uuid default null
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_rule is null or p_rule !~ '^[A-Z][A-Z0-9_-]{1,49}$' or (p_from is not null and p_to is not null and p_from > p_to)
    or p_query is null or length(p_query) > 200 or p_month is null or (p_month <> '' and p_month !~ '^\d{4}-(0[1-9]|1[0-2])$')
    or p_outcome is null or p_outcome not in ('all','succeeded','failed','pending')
    or num_nonnulls(p_after_at,p_after_id) not in (0,2) then
    raise exception 'Invalid rule attempt request' using errcode = '22023';
  end if;
  return (
    with base as materialized (
      select a.* from public.ledger_rule_attempts a where a.rule_code = p_rule
        and (p_from is null or a.occurred_at >= p_from::timestamp at time zone 'America/Chicago')
        and (p_to is null or a.occurred_at < (p_to + 1)::timestamp at time zone 'America/Chicago')
    ), matched as materialized (
      select * from base a where (p_month = '' or to_char(a.occurred_at at time zone 'America/Chicago','YYYY-MM') = p_month)
        and (p_outcome = 'all' or a.outcome = p_outcome)
        and (btrim(p_query) = '' or strpos(lower(concat_ws(' ',a.source_table,a.source_record_id,a.outcome,a.error,
          to_char(a.occurred_at at time zone 'America/Chicago','YYYY-MM-DD'))),lower(btrim(p_query))) > 0)
    ), page as materialized (
      select * from matched a where p_after_at is null or a.occurred_at < p_after_at
        or (a.occurred_at = p_after_at and a.id < p_after_id)
      order by a.occurred_at desc,a.id desc limit 1001
    ), shown as materialized (
      select * from page order by occurred_at desc,id desc limit 1000
    )
    select jsonb_build_object(
      'records',coalesce((select jsonb_agg(jsonb_build_object(
        'id',a.id,'sourceTable',a.source_table,'sourceRecordId',a.source_record_id,'outcome',a.outcome,
        'occurredAt',a.occurred_at,'error',a.error,
        'auditLink','https://airtable.com/app0Q1UMEdUeWl538/' || a.source_table || '/' || a.source_record_id
      ) order by a.occurred_at desc,a.id desc) from shown a),'[]'::jsonb),
      'total',(select count(*) from matched),
      'next',case when (select count(*) from page) > 1000 then (
        select jsonb_build_object('at',a.occurred_at,'id',a.id)::text from shown a order by a.occurred_at,a.id limit 1
      ) else null end,
      'summary',(select jsonb_build_object('succeeded',count(*) filter (where outcome = 'succeeded'),
        'failed',count(*) filter (where outcome = 'failed'),'pending',count(*) filter (where outcome = 'pending')) from matched),
      'options',jsonb_build_object('months',coalesce((select jsonb_agg(jsonb_build_object('value',m.month_key,'label',to_char(to_date(m.month_key || '-01','YYYY-MM-DD'),'FMMonth YYYY')) order by m.month_key desc)
        from (select distinct to_char(occurred_at at time zone 'America/Chicago','YYYY-MM') as month_key from base) m),'[]'::jsonb))
    )
  );
end;
$$;
revoke all on function public.get_sidebar_rule_attempts(text,date,date,text,text,text,timestamptz,uuid) from public,anon;
grant execute on function public.get_sidebar_rule_attempts(text,date,date,text,text,text,timestamptz,uuid) to authenticated;
