-- Roll legacy source branches into Overhead at report time and preserve original journal attribution.
-- Search journal metadata and match amount filters against line magnitude for signed entries.

CREATE OR REPLACE FUNCTION public.count_ledger(p_from date, p_to date, p_query text DEFAULT ''::text, p_account text DEFAULT NULL::text, p_offset text DEFAULT NULL::text, p_side text DEFAULT 'all'::text, p_account_type text DEFAULT NULL::text, p_category text DEFAULT NULL::text, p_min numeric DEFAULT NULL::numeric, p_max numeric DEFAULT NULL::numeric, p_branch text DEFAULT NULL::text, p_include_pending boolean DEFAULT false)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if p_from is null or p_to is null or p_query is null or char_length(p_query) > 200
     or p_side is null or p_side not in ('all', 'debit', 'credit') then
    raise exception 'Invalid ledger dates or search' using errcode = '22023';
  end if;
  if (p_account is not null and p_account !~ '^\d{3}\.\d{3}$')
     or (p_offset is not null and p_offset !~ '^\d{3}\.\d{3}$')
     or (p_account_type is not null and p_account_type not in ('asset', 'liability', 'equity', 'revenue', 'expense'))
     or (p_category is not null and p_category !~ '^[A-Z][A-Z0-9_-]{0,49}$') then
    raise exception 'Invalid ledger account type, category or account code' using errcode = '22023';
  end if;
  if (p_min is not null and (p_min < 0 or p_min > 90071992547409.91 or p_min <> round(p_min, 2)))
     or (p_max is not null and (p_max < 0 or p_max > 90071992547409.91 or p_max <> round(p_max, 2))) then
    raise exception 'Amount limits must be nonnegative amounts with at most two decimal places' using errcode = '22023';
  end if;

  -- Most counts need no offset-name lookup or journal-line hydration.
  if btrim(p_query) = '' and p_offset is null then
    return (
      select count(*) from public.journal_lines l
      join public.journal_entries e on e.id = l.entry_id and (e.status = 'posted' or (p_include_pending is true and e.status = 'pending'))
      join public.accounts a on a.code = l.account_code
      where e.entry_date between p_from and p_to
        and (p_branch is null or l.branch = nullif(p_branch, 'no-branch')
          or (p_branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market')
              and l.branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market'))
            or (p_branch = 'no-branch' and l.branch is null))
        and (p_account is null or l.account_code = p_account)
        and (p_account_type is null or a.account_type::text = p_account_type)
        and (p_category is null or e.rule_code = p_category)
        and (p_side = 'all' or (p_side = 'debit' and l.debit <> 0) or (p_side = 'credit' and l.credit <> 0))
        and (p_min is null or abs(l.debit + l.credit) >= p_min)
        and (p_max is null or abs(l.debit + l.credit) <= p_max)
    );
  end if;

  return (
    select count(*) from public.v_ledger_reviewable v
    left join public.journal_entries j on btrim(p_query) <> '' and j.id = v.entry_id
    where v.date between p_from and p_to
      and (v.status = 'posted' or p_include_pending is true)
      and (p_branch is null or exists (
        select 1 from public.journal_lines bl
        where bl.id = v.line_id
          and (bl.branch = nullif(p_branch, 'no-branch')
          or (p_branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market')
              and bl.branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market'))
          or (p_branch = 'no-branch' and bl.branch is null))
      ))
      and (p_account is null or v.account_number = p_account)
      and (p_offset is null or v.offsetting_account_number = p_offset)
      and (p_account_type is null or v.account_type::text = p_account_type)
      and (p_category is null or v.rule_code = p_category)
      and (p_side = 'all' or (p_side = 'debit' and v.debit <> 0) or (p_side = 'credit' and v.credit <> 0))
      and (p_min is null or abs(v.debit + v.credit) >= p_min)
      and (p_max is null or abs(v.debit + v.credit) <= p_max)
      and (btrim(p_query) = '' or strpos(lower(concat_ws(' ', v.date::text, v.entry_number::text,
        v.account_number, v.account_name, v.offsetting_account_number,
        v.offsetting_account_name, v.notes, j.description, j.source_record_name, j.reference_number,
        array_to_string(j.client_names, ' '), array_to_string(j.vendor_names, ' '),
        case when v.offset_is_split then 'split multiple accounts' end)), lower(btrim(p_query))) > 0)
  );
end
$function$;

CREATE OR REPLACE FUNCTION public.filter_ledger(p_from date, p_to date, p_query text DEFAULT ''::text, p_account text DEFAULT NULL::text, p_offset text DEFAULT NULL::text, p_side text DEFAULT 'all'::text, p_account_type text DEFAULT NULL::text, p_category text DEFAULT NULL::text, p_min numeric DEFAULT NULL::numeric, p_max numeric DEFAULT NULL::numeric, p_skip bigint DEFAULT 0, p_take integer DEFAULT 101, p_branch text DEFAULT NULL::text, p_include_pending boolean DEFAULT false)
 RETURNS SETOF public.v_ledger_reviewable
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if p_from is null or p_to is null or p_query is null or char_length(p_query) > 200
     or p_side is null or p_side not in ('all', 'debit', 'credit')
     or p_skip is null or p_skip < 0 or p_skip > 9007199254740991
     or p_take is null or p_take not between 1 and 501 then
    raise exception 'Invalid ledger dates, search or page bounds' using errcode = '22023';
  end if;
  if (p_account is not null and p_account !~ '^\d{3}\.\d{3}$')
     or (p_offset is not null and p_offset !~ '^\d{3}\.\d{3}$')
     or (p_account_type is not null and p_account_type not in ('asset', 'liability', 'equity', 'revenue', 'expense'))
     or (p_category is not null and p_category !~ '^[A-Z][A-Z0-9_-]{0,49}$') then
    raise exception 'Invalid ledger account type, category or account code' using errcode = '22023';
  end if;
  if (p_min is not null and (p_min < 0 or p_min > 90071992547409.91 or p_min <> round(p_min, 2)))
     or (p_max is not null and (p_max < 0 or p_max > 90071992547409.91 or p_max <> round(p_max, 2))) then
    raise exception 'Amount limits must be nonnegative amounts with at most two decimal places' using errcode = '22023';
  end if;

  return query
    select v.* from public.v_ledger_reviewable v
    left join public.journal_entries j on btrim(p_query) <> '' and j.id = v.entry_id
    where v.date between p_from and p_to
      and (v.status = 'posted' or p_include_pending is true)
      and (p_branch is null or exists (
        select 1 from public.journal_lines bl
        where bl.id = v.line_id
          and (bl.branch = nullif(p_branch, 'no-branch')
          or (p_branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market')
              and bl.branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market'))
          or (p_branch = 'no-branch' and bl.branch is null))
      ))
      and (p_account is null or v.account_number = p_account)
      and (p_offset is null or v.offsetting_account_number = p_offset)
      and (p_account_type is null or v.account_type::text = p_account_type)
      and (p_category is null or v.rule_code = p_category)
      and (p_side = 'all' or (p_side = 'debit' and v.debit <> 0) or (p_side = 'credit' and v.credit <> 0))
      and (p_min is null or abs(v.debit + v.credit) >= p_min)
      and (p_max is null or abs(v.debit + v.credit) <= p_max)
      and (btrim(p_query) = '' or strpos(lower(concat_ws(' ', v.date::text, v.entry_number::text,
        v.account_number, v.account_name, v.offsetting_account_number,
        v.offsetting_account_name, v.notes, j.description, j.source_record_name, j.reference_number,
        array_to_string(j.client_names, ' '), array_to_string(j.vendor_names, ' '),
        case when v.offset_is_split then 'split multiple accounts' end)), lower(btrim(p_query))) > 0)
    order by v.date, v.entry_number, v.line_no
    limit p_take offset p_skip;
end
$function$;

CREATE OR REPLACE FUNCTION public.get_account_activity_filtered(p_account text, p_from date, p_to date, p_branch text DEFAULT NULL::text, p_query text DEFAULT ''::text, p_month text DEFAULT ''::text, p_offset text DEFAULT ''::text, p_side text DEFAULT 'all'::text, p_after_date date DEFAULT NULL::date, p_after_entry bigint DEFAULT NULL::bigint, p_after_line integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  batch_size integer := case when p_after_date is null then 150 else 1000 end;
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
        and (p_branch is null or l.branch = nullif(p_branch, 'no-branch')
          or (p_branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market')
              and l.branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market'))
          or (p_branch = 'no-branch' and l.branch is null))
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
      order by m.date desc, m.entry_number desc, m.line_no limit (batch_size + 1)
    )
    select jsonb_build_object(
      'lines', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.line_id::text, 'date', p.date, 'entry', p.entry_number, 'lineNo', p.line_no,
        'isReversal', p.reverses_entry_id is not null, 'debit', (100 * p.debit)::bigint, 'credit', (100 * p.credit)::bigint,
        'offsetCode', p.offset_code, 'offsetName', p.offset_name, 'offsetSplit', coalesce(p.offset_is_split, false),
        'notes', p.notes, 'auditLink', p.audit_link, 'clientNames', p.client_names, 'vendorNames', p.vendor_names,
        'referenceNumber', p.reference_number, 'sourceRecordName', p.source_record_name
      ) order by p.date desc, p.entry_number desc, p.line_no) from (select * from page order by date desc, entry_number desc, line_no limit batch_size) p), '[]'::jsonb),
      'truncated', (select count(*) > batch_size from page),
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
$function$;

CREATE OR REPLACE FUNCTION public.get_trial_balance(p_as_of date DEFAULT CURRENT_DATE, p_from date DEFAULT NULL::date, p_branch text DEFAULT NULL::text)
 RETURNS TABLE(account_number text, account_name text, account_type public.account_type, account_subtype text, normal_balance public.balance_side, total_debit numeric, total_credit numeric, balance numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select a.code, a.name, a.account_type, a.subtype, a.normal_balance,
         coalesce(sum(l.debit), 0), coalesce(sum(l.credit), 0),
         coalesce(sum(case when a.normal_balance = 'debit' then l.debit - l.credit else l.credit - l.debit end), 0)
  from public.accounts a
  left join (public.journal_lines l
             join public.journal_entries e on e.id = l.entry_id and e.status = 'posted'
                                          and e.entry_date <= p_as_of
                                          and (p_from is null or e.entry_date >= p_from))
    on l.account_code = a.code and (p_branch is null or l.branch = nullif(p_branch, 'no-branch')
          or (p_branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market')
              and l.branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market'))
      or (p_branch = 'no-branch' and l.branch is null))
  group by a.code, a.name, a.account_type, a.subtype, a.normal_balance
  order by a.code
$function$;

CREATE OR REPLACE FUNCTION public.get_trial_balances(p_as_of date[], p_from date[], p_branch text DEFAULT NULL::text)
 RETURNS TABLE(period_index integer, accounts jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if p_as_of is null or p_from is null or cardinality(p_as_of) <> cardinality(p_from) then
    raise exception 'p_as_of and p_from must be arrays of the same length' using errcode = '22023';
  end if;
  if cardinality(p_as_of) > 100 then
    raise exception 'At most 100 trial balances per call' using errcode = '22023';
  end if;
  if array_position(p_as_of, null) is not null then
    raise exception 'Every trial balance needs an as-of date' using errcode = '22023';
  end if;
  return query
    with requests as (
      select request.as_of, request.from_date, request.ord::integer as ord
      from unnest(p_as_of, p_from) with ordinality as request(as_of, from_date, ord)
    ), activity as materialized (
      select l.account_code, e.entry_date, l.debit, l.credit
      from public.journal_entries e
      join public.journal_lines l on l.entry_id = e.id
      where e.status = 'posted'::public.entry_status
        and (p_branch is null or l.branch = nullif(p_branch, 'no-branch')
          or (p_branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market')
              and l.branch in ('Overhead', 'Corporate', 'Operations', 'Out of Market'))
          or (p_branch = 'no-branch' and l.branch is null))
        and e.entry_date <= (select max(r.as_of) from requests r)
        and ((select bool_or(r.from_date is null) from requests r)
             or e.entry_date >= (select min(r.from_date) from requests r))
    ), totals as (
      select r.ord, l.account_code, sum(l.debit) as debit, sum(l.credit) as credit
      from requests r join activity l on l.entry_date <= r.as_of
        and (r.from_date is null or l.entry_date >= r.from_date)
      group by r.ord, l.account_code
    )
    select r.ord, coalesce(jsonb_agg(jsonb_build_object(
      'account_number', a.code, 'account_name', a.name,
      'account_type', a.account_type, 'account_subtype', a.subtype,
      'normal_balance', a.normal_balance,
      'total_debit', coalesce(t.debit, 0), 'total_credit', coalesce(t.credit, 0),
      'balance', case when a.normal_balance = 'debit'
        then coalesce(t.debit, 0) - coalesce(t.credit, 0)
        else coalesce(t.credit, 0) - coalesce(t.debit, 0) end
    ) order by a.code) filter (where a.code is not null), '[]'::jsonb)
    from requests r left join public.accounts a on true
    left join totals t on t.ord = r.ord and t.account_code = a.code
    group by r.ord order by r.ord;
end
$function$;
