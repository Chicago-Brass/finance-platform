-- Rule record search includes the full journal line labels shown in its sidebar.
create or replace function public.get_sidebar_rule_journals(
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
          e.reference_number,array_to_string(e.client_names,' '),array_to_string(e.vendor_names,' '))),lower(btrim(p_query))) > 0
          or exists (select from public.journal_lines search_line join public.accounts search_account on search_account.code = search_line.account_code
            where search_line.entry_id = e.id and strpos(lower(concat_ws(' ',search_line.account_code,search_account.name,
              search_line.branch,search_line.notes)),lower(btrim(p_query))) > 0))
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
