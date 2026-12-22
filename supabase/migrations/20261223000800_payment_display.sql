-- Display-only metadata. Keep the source links, bank references and immutable postings intact.
create table public.payment_display (
  entry_id uuid primary key references public.journal_entries(id) on delete cascade,
  invoice_labels jsonb not null check (jsonb_typeof(invoice_labels) = 'object'),
  vendor_names text[]
);
alter table public.payment_display enable row level security;
revoke all on public.payment_display from public, anon, authenticated;
grant select on public.payment_display to authenticated;
grant select, insert on public.payment_display to service_role;
create policy "Read visible payment details" on public.payment_display for select to authenticated
  using ((select public.current_app_role()) is not null);

create function ledger_private.copy_payment_display() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.payment_display (entry_id, invoice_labels, vendor_names)
    select new.id, invoice_labels, vendor_names from public.payment_display where entry_id = new.reverses_entry_id;
  return new;
end;
$$;
revoke all on function ledger_private.copy_payment_display() from public;
create trigger copy_payment_display after insert on public.journal_entries
  for each row when (new.reverses_entry_id is not null)
  execute function ledger_private.copy_payment_display();

-- Keep one row per journal line, including both sides of a credit application.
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
        coalesce(j.client_names, '{}'::text[]) as client_names, coalesce(nullif(j.vendor_names, '{}'::text[]), pd.vendor_names, '{}'::text[]) as vendor_names,
        j.reference_number, j.source_record_name,
        case when pd.entry_id is not null then (
          select string_agg(distinct pd.invoice_labels ->> inv, ', ' order by pd.invoice_labels ->> inv)
          from unnest(l.invoice_ref) inv
        ) end as invoice_reference,
        case when j.adjusts_entry_id is not null or j.reverses_entry_id is not null then
          (select case when j.adjusts_entry_id is not null then 'Adjustment to ' else 'Reversal of ' end ||
             lpad(original.entry_number::text, greatest(6, length(original.entry_number::text)), '0')
           from public.journal_entries original
           where original.id = coalesce(j.adjusts_entry_id, j.reverses_entry_id) and original.status = 'posted')
        end as entry_relation
      from public.v_ledger_reviewable v
      join public.journal_entries j on j.id = v.entry_id
      join public.journal_lines l on l.id = v.line_id
      left join public.payment_display pd on pd.entry_id = j.id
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
          array_to_string(b.vendor_names, ' '), b.reference_number, b.invoice_reference, b.source_record_name, b.entry_relation)), lower(btrim(p_query))) > 0)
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
        'referenceNumber', p.reference_number, 'invoiceReference', p.invoice_reference, 'sourceRecordName', p.source_record_name, 'entryRelation', p.entry_relation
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
