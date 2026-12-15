-- Search the displayed entry label alongside the original raw number and reference fields.
-- Keep the page and count predicates identical.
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
        'Entry ' || case when v.reverses_entry_id is not null then 'R' else '' end ||
          lpad(v.entry_number::text, greatest(6, length(v.entry_number::text)), '0'),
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
        'Entry ' || case when v.reverses_entry_id is not null then 'R' else '' end ||
          lpad(v.entry_number::text, greatest(6, length(v.entry_number::text)), '0'),
        v.account_number, v.account_name, v.offsetting_account_number,
        v.offsetting_account_name, v.notes, j.description, j.source_record_name, j.reference_number,
        array_to_string(j.client_names, ' '), array_to_string(j.vendor_names, ' '),
        case when v.offset_is_split then 'split multiple accounts' end)), lower(btrim(p_query))) > 0)
    order by v.date, v.entry_number, v.line_no
    limit p_take offset p_skip;
end
$function$;
