-- Chicago Brass Finance schema baseline from the reconciled production deployment.
-- Fresh Supabase projects only. Apply with the reference catalog in the same transaction.

DO $fresh$
BEGIN
    IF to_regclass('public.journal_entries') IS NOT NULL
       OR to_regclass('public.accounts') IS NOT NULL
       OR to_regnamespace('ledger_private') IS NOT NULL
       OR to_regnamespace('reconciliation_private') IS NOT NULL THEN
        RAISE EXCEPTION 'Finance baseline requires an empty ledger schema';
    END IF;
END
$fresh$;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;

--
-- PostgreSQL database dump
--



SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: ledger_private; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA "ledger_private";


--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS "public";


--
-- Name: reconciliation_private; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA "reconciliation_private";


--
-- Name: account_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE "public"."account_type" AS ENUM (
    'asset',
    'liability',
    'equity',
    'revenue',
    'expense'
);


--
-- Name: balance_side; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE "public"."balance_side" AS ENUM (
    'debit',
    'credit'
);


--
-- Name: entry_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE "public"."entry_status" AS ENUM (
    'draft',
    'posted',
    'pending',
    'rejected'
);


--
-- Name: rule_category; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE "public"."rule_category" AS ENUM (
    'expense',
    'payment',
    'invoice_entry',
    'other',
    'inventory'
);


--
-- Name: copy_reversal_display_fields(); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."copy_reversal_display_fields"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  select source_record_name, client_names, vendor_names, reference_number, vendor_type
    into new.source_record_name, new.client_names, new.vendor_names, new.reference_number, new.vendor_type
    from public.journal_entries where id = new.reverses_entry_id;
  return new;
end;
$$;


SET default_tablespace = '';

SET default_table_access_method = "heap";

--
-- Name: journal_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."journal_entries" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "entry_number" bigint NOT NULL,
    "entry_date" "date" NOT NULL,
    "period_month" "date" GENERATED ALWAYS AS (("date_trunc"('month'::"text", ("entry_date")::timestamp without time zone))::"date") STORED,
    "rule_code" "text",
    "description" "text" NOT NULL,
    "notes" "text",
    "audit_link" "text",
    "status" "public"."entry_status" DEFAULT 'draft'::"public"."entry_status" NOT NULL,
    "reverses_entry_id" "uuid",
    "reversal_reason" "text",
    "source_system" "text" DEFAULT 'manual'::"text" NOT NULL,
    "source_table" "text",
    "source_record_id" "text",
    "external_ref" "text",
    "created_by" "text" DEFAULT ("auth"."jwt"() ->> 'email'::"text"),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "posted_at" timestamp with time zone,
    "posted_by" "text",
    "transaction_type" "text",
    "source_event_type" "text",
    "source_entry_key" "text" DEFAULT ''::"text" NOT NULL,
    "source_date" "date",
    "posting_request_id" "uuid",
    "posting_cycle" "uuid",
    "source_record_name" "text",
    "client_names" "text"[],
    "vendor_names" "text"[],
    "reference_number" "text",
    "vendor_type" "text",
    "adjusts_entry_id" "uuid",
    CONSTRAINT "journal_entries_not_self_reversal" CHECK ((("reverses_entry_id" IS NULL) OR ("reverses_entry_id" <> "id"))),
    CONSTRAINT "journal_entries_source_system_check" CHECK (("source_system" = ANY (ARRAY['manual'::"text", 'airtable'::"text", 'system'::"text"]))),
    CONSTRAINT "journal_entries_valid_adjustment_link" CHECK (((("adjusts_entry_id" IS NULL) OR (("reverses_entry_id" IS NULL) AND ("adjusts_entry_id" <> "id"))) AND (("reverses_entry_id" IS NOT NULL) OR ("source_entry_key" !~~ 'amount-adjustment:%'::"text") OR ("adjusts_entry_id" IS NOT NULL))))
);


--
-- Name: current_airtable_journals("text", "text"); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."current_airtable_journals"("p_table" "text", "p_record" "text") RETURNS SETOF "public"."journal_entries"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
 with originals as (
   select e.* from public.journal_entries e
   where e.source_system='airtable' and e.source_table=p_table
     and e.source_record_id=p_record and e.reverses_entry_id is null and e.status in ('posted','pending')
 ), latest as (
   select distinct on (o.rule_code) o.rule_code,o.posting_cycle
   from originals o order by o.rule_code,o.entry_number desc
 )
 select o.* from originals o join latest l
   on o.rule_code is not distinct from l.rule_code and o.posting_cycle is not distinct from l.posting_cycle
$$;


--
-- Name: dispatch_daily_ledger(timestamp with time zone); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."dispatch_daily_ledger"("p_now" timestamp with time zone DEFAULT "now"()) RETURNS bigint
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  request_id bigint;
  queued ledger_private.airtable_repost_requests%rowtype;
  endpoint text;
  secret text;
begin
  request_id := ledger_private.dispatch_ordinary_daily_ledger(p_now);
  if request_id is not null then return request_id; end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('ledger-sync:global',0)) then return null; end if;
  if exists(select 1 from public.ledger_daily_runs where ledger_private.keeps_daily_run_lock(run_key,state,locked_until,p_now)) then return null; end if;

  update ledger_private.airtable_repost_requests q
  set finished_at=p_now,
      outcome=case
        when exists(select 1 from public.journal_entries e where e.posting_cycle=q.id and e.status='posted') then 'posted'
        when exists(select 1 from public.journal_entries e where e.posting_cycle=q.id) then 'needs_review'
        else 'failed'
      end
  from public.ledger_daily_runs r
  where r.run_key=q.id::text and r.state->>'done'='true' and q.finished_at is null;

  select q.* into queued from ledger_private.airtable_repost_requests q
  where q.finished_at is null
    and (q.dispatched_at is null or q.dispatched_at<=p_now-interval '2 minutes')
    and exists(select 1 from public.ledger_daily_runs r
      where r.run_key like 'scheduled:____-__-__' and r.state->>'done'='true'
      and r.run_key >= 'scheduled:'||q.repost_on::text)
  order by q.created_at,q.id limit 1 for update skip locked;
  if not found then return null; end if;

  if not exists(select 1 from public.ledger_daily_runs r where r.run_key=queued.id::text)
     and queued.original_ids is distinct from (
       select array_agg(e.id order by e.id)
       from ledger_private.current_airtable_journals(queued.source_table,queued.source_record_id) e
       where e.rule_code=queued.rule_code
     ) then
    update ledger_private.airtable_repost_requests set finished_at=p_now,outcome='superseded' where id=queued.id;
    return null;
  end if;

  select decrypted_secret into endpoint from vault.decrypted_secrets where name='ledger_daily_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name='ledger_webhook_secret';
  if endpoint is null or secret is null then return null; end if;
  update ledger_private.airtable_repost_requests set dispatched_at=p_now where id=queued.id;
  select net.http_post(url:=endpoint,
    headers:=jsonb_build_object('Content-Type','application/json','x-ledger-secret',secret),
    body:=jsonb_build_object('runKey',queued.id::text,'repostId',queued.id::text,'dryRun',false,
      'categoryCodes',jsonb_build_array(queued.rule_code),'maxRecords',50,
      'source',jsonb_build_object('tableId',queued.source_table,'recordId',queued.source_record_id)),
    timeout_milliseconds:=120000) into request_id;
  return request_id;
end;
$$;


--
-- Name: dispatch_inventory_commitments(timestamp with time zone); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."dispatch_inventory_commitments"("p_now" timestamp with time zone DEFAULT "now"()) RETURNS bigint
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $_$
declare
  local_day date := (p_now at time zone 'America/Chicago')::date;
  start_day date := local_day - 1;
  checkpoint_key text := 'inventory:commitments:' || start_day::text || ':' || local_day::text;
  endpoint text;
  secret text;
  request_id bigint;
begin
  if extract(hour from p_now at time zone 'America/Chicago') <> 23 then return null; end if;
  if not exists(select from public.ledger_rules where rule_code='STK-01' and active and enabled and retired_at is null) then
    return null;
  end if;
  if exists(select from public.ledger_daily_runs r
            where r.run_key=checkpoint_key and r.state->>'inventoryDone'='true') then
    return null;
  end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name='ledger_daily_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name='ledger_webhook_secret';
  if endpoint is null or secret is null or endpoint !~ '/functions/v1/ledger-daily(\?.*)?$' then return null; end if;
  endpoint := regexp_replace(endpoint, '/ledger-daily(\?.*)?$', '/ledger-inventory?forceFunctionRegion=us-west-2');
  select net.http_post(url:=endpoint,
    headers:=jsonb_build_object('Content-Type','application/json','x-ledger-secret',secret,'x-region','us-west-2'),
    body:=jsonb_build_object('mode','sync-commitments','from',start_day::text,'to',local_day::text),
    timeout_milliseconds:=105000) into request_id;
  return request_id;
end;
$_$;


--
-- Name: dispatch_ordinary_daily_ledger(timestamp with time zone); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."dispatch_ordinary_daily_ledger"("p_now" timestamp with time zone DEFAULT "now"()) RETURNS bigint
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  local_day date := (p_now at time zone 'America/Chicago')::date;
  local_hour integer := extract(hour from p_now at time zone 'America/Chicago');
  run public.ledger_daily_runs%rowtype;
  request_body jsonb;
  endpoint text;
  secret text;
  request_id bigint;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('ledger-sync:global',0)) then return null; end if;
  select * into run from public.ledger_daily_runs
    where ledger_private.keeps_daily_run_lock(run_key,state,locked_until,p_now) order by created_at limit 1;
  if found then
    -- Manual runs retain ownership of the global lock and must be resumed by their caller.
    if run.run_key not like 'scheduled:%' or run.locked_until>p_now then return null; end if;
    request_body := jsonb_build_object('runKey',run.run_key,'dryRun',(run.state->>'dryRun')::boolean,
      'categoryCodes',run.state->'categoryIds','maxRecords',50,
      'fromDate',run.state#>>'{dateRange,from}','toDate',run.state#>>'{dateRange,to}');
  else
    if local_hour<>23 or local_day<date '2026-11-17' then return null; end if;
    if exists(select 1 from public.ledger_daily_runs where run_key='scheduled:'||local_day::text) then return null; end if;
    request_body := jsonb_build_object('runKey','scheduled:'||local_day::text,'dryRun',false,'maxRecords',50,
      'fromDate','2026-11-17','toDate',local_day::text);
  end if;
  if run.state ? 'createdFrom' then
    request_body := request_body || jsonb_build_object('createdFrom',run.state->>'createdFrom');
  end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name='ledger_daily_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name='ledger_webhook_secret';
  if endpoint is null or secret is null then return null; end if;
  select net.http_post(url:=endpoint,headers:=jsonb_build_object('Content-Type','application/json','x-ledger-secret',secret),
    body:=request_body,timeout_milliseconds:=120000) into request_id;
  return request_id;
end;
$$;


--
-- Name: enqueue_airtable_reposts("text", "text"); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."enqueue_airtable_reposts"("p_table" "text", "p_record" "text") RETURNS TABLE("id" "uuid", "rule_code" "text", "repost_on" "date")
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  insert into ledger_private.airtable_repost_requests as q
    (source_table,source_record_id,rule_code,original_ids,repost_on)
  select p_table,p_record,e.rule_code,array_agg(e.id order by e.id),
    (now() at time zone 'America/Chicago')::date +
      case when (now() at time zone 'America/Chicago')::time >= time '23:00' then 1 else 0 end
  from ledger_private.current_airtable_journals(p_table,p_record) e
  join public.ledger_rules r on r.rule_code=e.rule_code and r.enabled
  where p_table in ('tbldQXuqNEp8G5pfs','tblzYDob4qF6Kha8u')
  group by e.rule_code
  having bool_and(e.status='posted' and exists(
    select 1 from public.journal_entries rev where rev.reverses_entry_id=e.id and rev.status='posted'
  ))
  on conflict (source_table,source_record_id,rule_code) where finished_at is null
    do update set original_ids=q.original_ids
  returning q.id,q.rule_code,q.repost_on
$$;


--
-- Name: finish_airtable_repost("text", "text", "uuid"); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."finish_airtable_repost"("p_table" "text", "p_record" "text", "p_cycle" "uuid") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 delete from ledger_private.ledger_source_cancellations c
 where c.source_table=p_table and c.source_record_id=p_record
   and exists (
     select 1 from ledger_private.current_airtable_journals(p_table,p_record) e
     where e.posting_cycle=p_cycle and e.status='posted' and c.created_at<=e.posted_at and not exists (
       select 1 from public.journal_entries r where r.reverses_entry_id=e.id and r.status='posted'
     )
   )
$$;


--
-- Name: keeps_daily_run_lock("text", "jsonb", timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."keeps_daily_run_lock"("p_key" "text", "p_state" "jsonb", "p_locked_until" timestamp with time zone, "p_now" timestamp with time zone) RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  select coalesce(p_locked_until > p_now, false)
    or (p_state->>'done' = 'false' and not (p_state ? 'repostId')
      and not (p_key like 'airtable-post:%' and p_state ? 'source'))
$$;


--
-- Name: post_opening_balance_batch("uuid"); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."post_opening_balance_batch"("p_batch_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  batch ledger_private.opening_balance_batches%rowtype;
  line_count integer;
  debit_total numeric;
  credit_total numeric;
  new_journal_id uuid;
begin
  select * into batch from ledger_private.opening_balance_batches where id = p_batch_id for update;
  if not found then raise exception 'Opening balance batch does not exist.'; end if;
  if batch.journal_id is not null then return batch.journal_id; end if;

  select count(*), coalesce(sum(l.amount) filter (where l.side = 'debit'),0),
         coalesce(sum(l.amount) filter (where l.side = 'credit'),0)
    into line_count, debit_total, credit_total
    from ledger_private.opening_balance_lines l where l.batch_id = batch.id;
  if line_count < 2 or debit_total <> credit_total then
    raise exception 'Opening balances do not balance (debits %, credits %).', debit_total, credit_total;
  end if;
  if line_count > 32767 then raise exception 'Opening balance batch exceeds the journal line limit.'; end if;

  insert into public.journal_entries
    (entry_date, source_date, description, transaction_type, source_system, source_table, source_record_id, source_record_name)
  values
    (batch.opening_date, batch.opening_date, 'Opening balances', 'Opening balance',
     'system', 'opening_balance_batches', batch.id::text, 'Opening balances')
  returning id into new_journal_id;

  insert into public.journal_lines (entry_id, line_no, account_code, debit, credit, notes, audit_link, airtable_record_id)
  select new_journal_id, row_number() over (order by l.line_key), l.account_code,
         case when l.side = 'debit' then l.amount else 0 end,
         case when l.side = 'credit' then l.amount else 0 end,
         l.notes, l.audit_link, l.source_record_id
  from ledger_private.opening_balance_lines l where l.batch_id = batch.id;

  update public.journal_entries set status = 'posted' where id = new_journal_id;
  update ledger_private.opening_balance_batches set journal_id = new_journal_id where id = batch.id;
  return new_journal_id;
end
$$;


--
-- Name: set_amount_adjustment_original(); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."set_amount_adjustment_original"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  new.adjusts_entry_id := substring(new.source_entry_key from
    '^amount-adjustment:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):')::uuid;
  return new;
end;
$$;


--
-- Name: stage_opening_balance_line("date", "text", "text", "text", numeric, "text", "text", "text"); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."stage_opening_balance_line"("p_opening_date" "date", "p_line_key" "text", "p_account_code" "text", "p_side" "text", "p_amount" numeric, "p_notes" "text" DEFAULT NULL::"text", "p_audit_link" "text" DEFAULT NULL::"text", "p_source_record_id" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  batch ledger_private.opening_balance_batches%rowtype;
begin
  if p_amount is null or not (p_amount > 0 and p_amount < 10000000000000000 and p_amount = round(p_amount,2)) then
    raise exception 'Opening balance amount must be positive and expressed in cents.';
  end if;
  if not exists (select 1 from public.accounts a where a.code = p_account_code and a.is_postable) then
    raise exception 'Opening balance requires a postable account.';
  end if;

  insert into ledger_private.opening_balance_batches (opening_date) values (p_opening_date)
    on conflict (opening_date) do nothing;
  select * into strict batch from ledger_private.opening_balance_batches
    where opening_date = p_opening_date for update;
  if batch.journal_id is not null then
    raise exception 'The opening balance batch is already posted.';
  end if;

  insert into ledger_private.opening_balance_lines
    (batch_id, line_key, account_code, side, amount, notes, audit_link, source_record_id)
  values
    (batch.id, p_line_key, p_account_code, p_side, p_amount, p_notes, p_audit_link, p_source_record_id)
  on conflict (batch_id, line_key) do update
    set account_code = excluded.account_code, side = excluded.side, amount = excluded.amount,
        notes = excluded.notes, audit_link = excluded.audit_link, source_record_id = excluded.source_record_id;
  return batch.id;
end
$$;


--
-- Name: verify_vendor_rebate_receipt(); Type: FUNCTION; Schema: ledger_private; Owner: -
--

CREATE FUNCTION "ledger_private"."verify_vendor_rebate_receipt"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  invoice_id text;
  receipt_amount numeric;
  receipt_branch text;
  open_rebate numeric;
begin
  select l.invoice_ref[1], l.credit, l.branch into strict invoice_id, receipt_amount, receipt_branch
  from public.journal_lines l
  where l.entry_id = new.id and l.account_code = '211.100'
    and l.credit > 0 and pg_catalog.cardinality(l.invoice_ref) = 1;

  -- Use the same invoice lock as posting and reversal so two payments cannot clear one rebate.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('FIN invoice:' || invoice_id, 0));

  select sum(l.debit - l.credit) into open_rebate
  from ledger_private.current_airtable_journals('tbldQXuqNEp8G5pfs', invoice_id) e
  join public.journal_lines l on l.entry_id = e.id
  where e.rule_code = 'EXP-37' and e.status = 'posted' and e.entry_date <= new.entry_date
    and l.account_code = '211.100' and l.branch is not distinct from receipt_branch
    and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = e.id and r.status in ('posted', 'pending'));

  if open_rebate is distinct from receipt_amount then
    raise exception 'A vendor rebate receipt requires its full posted invoice amount in the same branch.';
  end if;

  if exists (
    select 1 from public.journal_entries e
    join public.journal_lines l on l.entry_id = e.id
    where e.id <> new.id and e.rule_code = 'EXP-38' and e.status in ('posted', 'pending')
      and e.reverses_entry_id is null and l.account_code = '211.100'
      and l.invoice_ref @> array[invoice_id]
      and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = e.id and r.status = 'posted')
  ) then
    raise exception 'A receipt already clears this vendor rebate invoice.';
  end if;
  return new;
end;
$$;


--
-- Name: append_expense_issue_note("text", "text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."append_expense_issue_note"("issue_id" "text", "note_text" "text") RETURNS "text"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  update public.expense_maintenance_issues
  set notes = case when notes = '' then '' else notes || E'\n\n' end
    || '[' || pg_catalog.to_char(clock_timestamp() at time zone 'America/Chicago', 'Mon FMDD, FMHH12:MIAM') || ']'
    || E'\n' || note_text
  where id = issue_id
    and char_length(note_text) <= 4000
    and note_text ~ '[^[:space:]]'
  returning notes;
$$;


--
-- Name: change_bank_reconciliation("text", "text", "uuid", "date", "date", bigint, bigint, "text", boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."change_bank_reconciliation"("p_action" "text", "p_account" "text" DEFAULT NULL::"text", "p_id" "uuid" DEFAULT NULL::"uuid", "p_start" "date" DEFAULT NULL::"date", "p_end" "date" DEFAULT NULL::"date", "p_opening" bigint DEFAULT NULL::bigint, "p_ending" bigint DEFAULT NULL::bigint, "p_line" "text" DEFAULT NULL::"text", "p_confirmed" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  select to_jsonb(reconciliation_private.change(p_action, p_account, p_id, p_start, p_end, p_opening, p_ending, p_line, p_confirmed))
$$;


--
-- Name: count_ledger("date", "date", "text", "text", "text", "text", "text", "text", numeric, numeric, "text", boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."count_ledger"("p_from" "date", "p_to" "date", "p_query" "text" DEFAULT ''::"text", "p_account" "text" DEFAULT NULL::"text", "p_offset" "text" DEFAULT NULL::"text", "p_side" "text" DEFAULT 'all'::"text", "p_account_type" "text" DEFAULT NULL::"text", "p_category" "text" DEFAULT NULL::"text", "p_min" numeric DEFAULT NULL::numeric, "p_max" numeric DEFAULT NULL::numeric, "p_branch" "text" DEFAULT NULL::"text", "p_include_pending" boolean DEFAULT false) RETURNS bigint
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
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
            or (p_branch = 'no-branch' and l.branch is null))
        and (p_account is null or l.account_code = p_account)
        and (p_account_type is null or a.account_type::text = p_account_type)
        and (p_category is null or e.rule_code = p_category)
        and (p_side = 'all' or (p_side = 'debit' and l.debit <> 0) or (p_side = 'credit' and l.credit <> 0))
        and (p_min is null or l.debit + l.credit >= p_min)
        and (p_max is null or l.debit + l.credit <= p_max)
    );
  end if;

  return (
    select count(*) from public.v_ledger_reviewable v
    where v.date between p_from and p_to
      and (v.status = 'posted' or p_include_pending is true)
      and (p_branch is null or exists (
        select 1 from public.journal_lines bl
        where bl.id = v.line_id
          and (bl.branch = nullif(p_branch, 'no-branch') or (p_branch = 'no-branch' and bl.branch is null))
      ))
      and (p_account is null or v.account_number = p_account)
      and (p_offset is null or v.offsetting_account_number = p_offset)
      and (p_account_type is null or v.account_type::text = p_account_type)
      and (p_category is null or v.rule_code = p_category)
      and (p_side = 'all' or (p_side = 'debit' and v.debit <> 0) or (p_side = 'credit' and v.credit <> 0))
      and (p_min is null or v.debit + v.credit >= p_min)
      and (p_max is null or v.debit + v.credit <= p_max)
      and (btrim(p_query) = '' or strpos(lower(concat_ws(' ', v.date::text, v.entry_number::text,
        v.account_number, v.account_name, v.offsetting_account_number,
        v.offsetting_account_name, v.notes,
        case when v.offset_is_split then 'split multiple accounts' end)), lower(btrim(p_query))) > 0)
  );
end
$_$;


--
-- Name: create_journal_entry("jsonb", "jsonb", boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."create_journal_entry"("p_entry" "jsonb", "p_lines" "jsonb", "p_post" boolean DEFAULT true) RETURNS "uuid"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare v_id uuid; v_line jsonb; v_i bigint;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'p_lines must be a JSON array with at least 2 lines';
  end if;

  insert into public.journal_entries (entry_date, rule_code, description, notes, audit_link,
                                      source_system, source_table, source_record_id, external_ref)
  values ((p_entry->>'entry_date')::date, p_entry->>'rule_code', p_entry->>'description',
          p_entry->>'notes', p_entry->>'audit_link',
          coalesce(p_entry->>'source_system','manual'), p_entry->>'source_table',
          p_entry->>'source_record_id', p_entry->>'external_ref')
  returning id into v_id;

  for v_line, v_i in select x.val, x.ord from jsonb_array_elements(p_lines) with ordinality as x(val, ord) loop
    insert into public.journal_lines (entry_id, line_no, account_code, offset_account_code, debit, credit,
                                      notes, audit_link, vendor_ref, customer_ref, order_ref, po_ref,
                                      invoice_ref, employee_ref, state_ref, state_code, airtable_record_id, airtable_record_ids, branch)
    values (v_id, v_i, v_line->>'account_code', v_line->>'offset_account_code',
            coalesce((v_line->>'debit')::numeric, 0), coalesce((v_line->>'credit')::numeric, 0),
            v_line->>'notes', coalesce(v_line->>'audit_link', p_entry->>'audit_link'),
            array(select pg_catalog.jsonb_array_elements_text(coalesce(nullif(v_line->'vendor_ref', 'null'::jsonb), '[]'::jsonb))), array(select pg_catalog.jsonb_array_elements_text(coalesce(nullif(v_line->'customer_ref', 'null'::jsonb), '[]'::jsonb))), array(select pg_catalog.jsonb_array_elements_text(coalesce(nullif(v_line->'order_ref', 'null'::jsonb), '[]'::jsonb))), array(select pg_catalog.jsonb_array_elements_text(coalesce(nullif(v_line->'po_ref', 'null'::jsonb), '[]'::jsonb))),
            array(select pg_catalog.jsonb_array_elements_text(coalesce(nullif(v_line->'invoice_ref', 'null'::jsonb), '[]'::jsonb))), array(select pg_catalog.jsonb_array_elements_text(coalesce(nullif(v_line->'employee_ref', 'null'::jsonb), '[]'::jsonb))), array(select pg_catalog.jsonb_array_elements_text(coalesce(nullif(v_line->'state_ref', 'null'::jsonb), '[]'::jsonb))), v_line->>'state_code', v_line->>'airtable_record_id', array(select pg_catalog.jsonb_array_elements_text(coalesce(nullif(v_line->'airtable_record_ids', 'null'::jsonb), '[]'::jsonb))), v_line->>'branch');
  end loop;

  if p_post then
    update public.journal_entries set status = 'posted' where id = v_id;
  end if;
  return v_id;
end $$;


--
-- Name: current_app_role(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."current_app_role"() RETURNS "text"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$ select u.role from public.app_users u where u.email = lower((select auth.jwt() ->> 'email')) and u.active $$;


--
-- Name: accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."accounts" (
    "code" "text" NOT NULL,
    "name" "text" NOT NULL,
    "account_type" "public"."account_type" NOT NULL,
    "subtype" "text",
    "normal_balance" "public"."balance_side" NOT NULL,
    "is_bank" boolean DEFAULT false NOT NULL,
    "is_postable" boolean DEFAULT true NOT NULL,
    "active" boolean DEFAULT true NOT NULL,
    "description" "text",
    "airtable_record_id" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "accounts_code_check" CHECK (("code" ~ '^\d{3}\.\d{3}$'::"text"))
);


--
-- Name: journal_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."journal_lines" (
    "id" bigint NOT NULL,
    "entry_id" "uuid" NOT NULL,
    "line_no" smallint NOT NULL,
    "account_code" "text" NOT NULL,
    "offset_account_code" "text",
    "debit" numeric(18,2) DEFAULT 0 NOT NULL,
    "credit" numeric(18,2) DEFAULT 0 NOT NULL,
    "notes" "text",
    "audit_link" "text",
    "vendor_ref" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "customer_ref" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "order_ref" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "po_ref" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "invoice_ref" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "employee_ref" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "state_code" "text",
    "airtable_record_id" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "branch" "text",
    "airtable_record_ids" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "state_ref" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    CONSTRAINT "journal_lines_one_side" CHECK ((("debit" <> (0)::numeric) <> ("credit" <> (0)::numeric))),
    CONSTRAINT "journal_lines_state_code_check" CHECK (("state_code" ~ '^[A-Z]{2}$'::"text"))
);


--
-- Name: ledger_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."ledger_rules" (
    "rule_code" "text" NOT NULL,
    "category" "public"."rule_category" NOT NULL,
    "sort_order" integer NOT NULL,
    "trigger_name" "text" NOT NULL,
    "when_to_post" "text",
    "fin_notes" "text",
    "dev_notes" "text",
    "audit_trail" "text",
    "airtable_sources" "text",
    "reversible" boolean,
    "active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "enabled" boolean DEFAULT true NOT NULL,
    "debit_label" "text",
    "credit_label" "text",
    "source_table" "text",
    "source_label" "text",
    "implementation_status" "text" DEFAULT 'not_implemented'::"text" NOT NULL,
    "chart_family" "text",
    "retired_at" timestamp with time zone,
    "progress_tracking_since" timestamp with time zone DEFAULT "now"() NOT NULL,
    "display_code" "text",
    CONSTRAINT "ledger_rules_implementation_status_check" CHECK (("implementation_status" = ANY (ARRAY['fully'::"text", 'partial'::"text", 'not_implemented'::"text", 'deferred'::"text"])))
);


--
-- Name: v_ledger_reviewable; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW "public"."v_ledger_reviewable" WITH ("security_invoker"='true') AS
 SELECT "e"."entry_date" AS "date",
    "l"."account_code" AS "account_number",
    "a"."name" AS "account_name",
        CASE
            WHEN ("l"."offset_account_code" IS NOT NULL) THEN "l"."offset_account_code"
            WHEN ("off"."n_offset_accounts" = 1) THEN "off"."top_offset_code"
            ELSE "off"."offset_codes"
        END AS "offsetting_account_number",
        CASE
            WHEN ("l"."offset_account_code" IS NOT NULL) THEN "oa_explicit"."name"
            WHEN ("off"."n_offset_accounts" = 1) THEN "oa_single"."name"
            ELSE ('Split: '::"text" || ( SELECT "string_agg"((("x"."code" || ' '::"text") || "x"."name"), '; '::"text" ORDER BY "x"."code") AS "string_agg"
               FROM "public"."accounts" "x"
              WHERE ("x"."code" = ANY ("string_to_array"("off"."offset_codes", ', '::"text")))))
        END AS "offsetting_account_name",
    "l"."debit",
    "l"."credit",
    COALESCE("l"."notes", "e"."notes", "e"."description") AS "notes",
    COALESCE("l"."audit_link", "e"."audit_link") AS "audit_link",
    (("l"."offset_account_code" IS NULL) AND ("off"."n_offset_accounts" > 1)) AS "offset_is_split",
    "e"."id" AS "entry_id",
    "e"."entry_number",
    "l"."line_no",
    "l"."id" AS "line_id",
    "e"."period_month",
    "e"."description",
    "e"."rule_code",
    "r"."category" AS "rule_category",
    "r"."trigger_name",
    "a"."account_type",
    "a"."subtype" AS "account_subtype",
    "a"."normal_balance",
    ("l"."debit" - "l"."credit") AS "net_amount",
    "e"."reverses_entry_id",
    "e"."source_system",
    "e"."source_table",
    "e"."source_record_id",
    "e"."external_ref",
    "l"."vendor_ref",
    "l"."customer_ref",
    "l"."order_ref",
    "l"."po_ref",
    "l"."invoice_ref",
    "l"."employee_ref",
    "l"."state_code",
    "e"."posted_at",
    "e"."posted_by",
    "l"."state_ref",
    "e"."status"
   FROM (((((("public"."journal_lines" "l"
     JOIN "public"."journal_entries" "e" ON ((("e"."id" = "l"."entry_id") AND ("e"."status" = ANY (ARRAY['posted'::"public"."entry_status", 'pending'::"public"."entry_status"])))))
     JOIN "public"."accounts" "a" ON (("a"."code" = "l"."account_code")))
     LEFT JOIN LATERAL ( SELECT "count"(DISTINCT "o"."account_code") AS "n_offset_accounts",
            "string_agg"(DISTINCT "o"."account_code", ', '::"text") AS "offset_codes",
            ("array_agg"("o"."account_code" ORDER BY ("o"."debit" + "o"."credit") DESC, "o"."line_no"))[1] AS "top_offset_code"
           FROM "public"."journal_lines" "o"
          WHERE (("o"."entry_id" = "l"."entry_id") AND (("o"."debit" <> (0)::numeric) <> ("l"."debit" <> (0)::numeric)))) "off" ON (true))
     LEFT JOIN "public"."accounts" "oa_explicit" ON (("oa_explicit"."code" = "l"."offset_account_code")))
     LEFT JOIN "public"."accounts" "oa_single" ON (("oa_single"."code" = "off"."top_offset_code")))
     LEFT JOIN "public"."ledger_rules" "r" ON (("r"."rule_code" = "e"."rule_code")));


--
-- Name: filter_ledger("date", "date", "text", "text", "text", "text", "text", "text", numeric, numeric, bigint, integer, "text", boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."filter_ledger"("p_from" "date", "p_to" "date", "p_query" "text" DEFAULT ''::"text", "p_account" "text" DEFAULT NULL::"text", "p_offset" "text" DEFAULT NULL::"text", "p_side" "text" DEFAULT 'all'::"text", "p_account_type" "text" DEFAULT NULL::"text", "p_category" "text" DEFAULT NULL::"text", "p_min" numeric DEFAULT NULL::numeric, "p_max" numeric DEFAULT NULL::numeric, "p_skip" bigint DEFAULT 0, "p_take" integer DEFAULT 101, "p_branch" "text" DEFAULT NULL::"text", "p_include_pending" boolean DEFAULT false) RETURNS SETOF "public"."v_ledger_reviewable"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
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
    where v.date between p_from and p_to
      and (v.status = 'posted' or p_include_pending is true)
      and (p_branch is null or exists (
        select 1 from public.journal_lines bl
        where bl.id = v.line_id
          and (bl.branch = nullif(p_branch, 'no-branch') or (p_branch = 'no-branch' and bl.branch is null))
      ))
      and (p_account is null or v.account_number = p_account)
      and (p_offset is null or v.offsetting_account_number = p_offset)
      and (p_account_type is null or v.account_type::text = p_account_type)
      and (p_category is null or v.rule_code = p_category)
      and (p_side = 'all' or (p_side = 'debit' and v.debit <> 0) or (p_side = 'credit' and v.credit <> 0))
      and (p_min is null or v.debit + v.credit >= p_min)
      and (p_max is null or v.debit + v.credit <= p_max)
      and (btrim(p_query) = '' or strpos(lower(concat_ws(' ', v.date::text, v.entry_number::text,
        v.account_number, v.account_name, v.offsetting_account_number,
        v.offsetting_account_name, v.notes,
        case when v.offset_is_split then 'split multiple accounts' end)), lower(btrim(p_query))) > 0)
    order by v.date, v.entry_number, v.line_no
    limit p_take offset p_skip;
end
$_$;


--
-- Name: get_account_activity_filtered("text", "date", "date", "text", "text", "text", "text", "text", "date", bigint, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."get_account_activity_filtered"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text" DEFAULT NULL::"text", "p_query" "text" DEFAULT ''::"text", "p_month" "text" DEFAULT ''::"text", "p_offset" "text" DEFAULT ''::"text", "p_side" "text" DEFAULT 'all'::"text", "p_after_date" "date" DEFAULT NULL::"date", "p_after_entry" bigint DEFAULT NULL::bigint, "p_after_line" integer DEFAULT NULL::integer) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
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
$_$;


--
-- Name: get_account_activity_page("text", "date", "date", "text", integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."get_account_activity_page"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text", "p_page" integer) RETURNS SETOF "public"."v_ledger_reviewable"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select v.*
  from public.v_ledger_reviewable v
  where p_page between 1 and 4
    and v.account_number = p_account
    and v.date between p_from and p_to
    and v.status = 'posted'
    and (
      p_branch is null or exists (
        select 1 from public.journal_lines l
        where l.id = v.line_id
          and (l.branch = nullif(p_branch, 'no-branch') or (p_branch = 'no-branch' and l.branch is null))
      )
    )
  order by v.date desc, v.entry_number desc, v.line_no
  limit 501 offset (greatest(p_page::bigint, 1) - 1) * 500;
$$;


--
-- Name: get_ledger_rule_journals("text", "date", "date", integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."get_ledger_rule_journals"("p_rule" "text", "p_from" "date" DEFAULT NULL::"date", "p_to" "date" DEFAULT NULL::"date", "p_page" integer DEFAULT 1) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
declare overview jsonb; result jsonb;
begin
 if p_rule is null or length(p_rule)>50 then raise exception 'Choose a rule' using errcode='22023'; end if;
 if p_page<1 or p_page>10000 then raise exception 'Invalid journal page' using errcode='22023'; end if;
 overview := public.get_ledger_rule_progress(p_from,p_to,p_rule=>p_rule,p_size=>1);
 if jsonb_array_length(overview->'rules')=0 then return null; end if;
 with entries as materialized (
  select e.* from public.journal_entries e where e.rule_code=p_rule and e.status='posted'
   and (p_from is null or e.posted_at>=p_from::timestamp at time zone 'America/Chicago')
   and (p_to is null or e.posted_at<(p_to+1)::timestamp at time zone 'America/Chicago')
 ), page as (
  select * from entries order by posted_at desc,entry_number desc limit 25 offset (p_page-1)*25
 ), recent_attempts as (
  select * from public.ledger_rule_attempts a where a.rule_code=p_rule
   and (p_from is null or a.occurred_at>=p_from::timestamp at time zone 'America/Chicago')
   and (p_to is null or a.occurred_at<(p_to+1)::timestamp at time zone 'America/Chicago')
  order by occurred_at desc,id limit 20
 )
 select jsonb_build_object(
  'rule',overview->'rules'->0,
  'journals',coalesce((select jsonb_agg(jsonb_build_object(
   'id',e.id,'entryNumber',e.entry_number,'entryDate',e.entry_date,'postedAt',e.posted_at,
   'description',e.description,'sourceTable',e.source_table,'sourceRecordId',e.source_record_id,
   'auditLink',e.audit_link,'isReversal',e.reverses_entry_id is not null,
   'lines',coalesce((select jsonb_agg(jsonb_build_object(
    'lineNumber',l.line_no,'accountCode',l.account_code,'accountName',a.name,
    'debit',l.debit::text,'credit',l.credit::text,'branch',l.branch,'auditLink',l.audit_link
   ) order by l.line_no) from public.journal_lines l join public.accounts a on a.code=l.account_code where l.entry_id=e.id),'[]'::jsonb)
  ) order by e.posted_at desc,e.entry_number desc) from page e),'[]'::jsonb),
  'total',(select count(*) from entries),'page',p_page,'pageSize',25,
  'attempts',coalesce((select jsonb_agg(jsonb_build_object(
   'id',a.id,'sourceTable',a.source_table,'sourceRecordId',a.source_record_id,
   'outcome',a.outcome,'occurredAt',a.occurred_at,'error',a.error,
   'auditLink','https://airtable.com/app0Q1UMEdUeWl538/'||a.source_table||'/'||a.source_record_id
  ) order by a.occurred_at desc,a.id) from recent_attempts a),'[]'::jsonb),
  'attemptsLimit',20,'trackingSince',overview->'trackingSince'
 ) into result;
 return result;
end $$;


--
-- Name: get_ledger_rule_progress("date", "date", "text", "text", "text", "text", "text", integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."get_ledger_rule_progress"("p_from" "date" DEFAULT NULL::"date", "p_to" "date" DEFAULT NULL::"date", "p_query" "text" DEFAULT ''::"text", "p_category" "text" DEFAULT ''::"text", "p_implementation" "text" DEFAULT ''::"text", "p_enabled" "text" DEFAULT 'all'::"text", "p_rule" "text" DEFAULT NULL::"text", "p_page" integer DEFAULT 1, "p_size" integer DEFAULT 50) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
declare result jsonb;
begin
 if p_from>p_to or p_page<1 or p_page>10000 or p_size<1 or p_size>100 or length(p_query)>200
   or p_enabled not in ('all','enabled','disabled')
   or p_category not in ('','expense','payment','invoice_entry','inventory','other')
   or p_implementation not in ('','fully','partial','not_implemented','deferred') then
  raise exception 'Invalid progress filters' using errcode='22023';
 end if;
 with selected_rules as materialized (
  select r.* from public.ledger_rules r where r.retired_at is null
   and (p_rule is null or r.rule_code=p_rule)
   and (p_category='' or r.category::text=p_category)
   and (p_implementation='' or r.implementation_status=p_implementation)
   and (p_enabled='all' or r.enabled=(p_enabled='enabled'))
   and (coalesce(p_query,'')='' or strpos(lower(coalesce(r.display_code,r.rule_code)||' '||r.trigger_name||' '||coalesce(r.chart_family,'')||' '||coalesce(r.debit_label,'')||' '||coalesce(r.credit_label,'')||' '||coalesce(r.source_label,'')),lower(p_query))>0)
 ), journals as (
  select e.rule_code,count(*) filter(where e.reverses_entry_id is null) as posted_count,
   count(*) filter(where e.reverses_entry_id is not null) as reversal_count,max(e.posted_at) last_activity
  from public.journal_entries e join selected_rules r using(rule_code)
  where e.status='posted'
   and (p_from is null or e.posted_at>=p_from::timestamp at time zone 'America/Chicago')
   and (p_to is null or e.posted_at<(p_to+1)::timestamp at time zone 'America/Chicago')
  group by e.rule_code
 ), attempts as (
  select a.rule_code,count(*) filter(where a.outcome='succeeded') succeeded_count,
   count(*) filter(where a.outcome='failed') failed_count,max(a.occurred_at) last_activity
  from public.ledger_rule_attempts a join selected_rules r using(rule_code)
  where (p_from is null or a.occurred_at>=p_from::timestamp at time zone 'America/Chicago')
   and (p_to is null or a.occurred_at<(p_to+1)::timestamp at time zone 'America/Chicago')
  group by a.rule_code
 ), pending as (
  select r.rule_code,count(distinct p.id) pending_count
  from public.ledger_posting_requests p
  cross join lateral jsonb_array_elements(coalesce(p.payload->'categories','[]'::jsonb)) c
  join selected_rules r on r.rule_code=c->>'ruleCode'
  where p.kind='posting' and (p.status='pending' or p.writeback_pending)
   and (p_from is null or p.created_at>=p_from::timestamp at time zone 'America/Chicago')
   and (p_to is null or p.created_at<(p_to+1)::timestamp at time zone 'America/Chicago')
  group by r.rule_code
 ), metrics as materialized (
  select r.*,coalesce(j.posted_count,0) posted_count,coalesce(j.reversal_count,0) reversal_count,
   coalesce(a.succeeded_count,0) succeeded_count,coalesce(a.failed_count,0) failed_count,
   coalesce(p.pending_count,0) pending_count,greatest(j.last_activity,a.last_activity) last_activity
  from selected_rules r left join journals j using(rule_code) left join attempts a using(rule_code) left join pending p using(rule_code)
 ), page as (
  select * from metrics order by coalesce(display_code,rule_code) collate "C",rule_code limit p_size offset (p_page-1)*p_size
 )
 select jsonb_build_object(
  'rules',coalesce((select jsonb_agg(jsonb_build_object(
   'ruleCode',r.rule_code,'displayCode',coalesce(r.display_code,r.rule_code),'name',r.trigger_name,'category',r.category,'family',r.chart_family,
   'sourceTable',r.source_table,'sourceLabel',coalesce(r.source_label,r.airtable_sources,'Not specified'),
   'implementationStatus',r.implementation_status,'enabled',r.enabled,
   'debitLabel',r.debit_label,'creditLabel',r.credit_label,'postedCount',r.posted_count,
   'reversalCount',r.reversal_count,'succeededCount',r.succeeded_count,'failedCount',r.failed_count,
   'pendingCount',r.pending_count,'lastActivityAt',r.last_activity,'notes',r.dev_notes
  ) order by coalesce(r.display_code,r.rule_code) collate "C",r.rule_code) from page r),'[]'::jsonb),
  'total',(select count(*) from metrics),'page',p_page,'pageSize',p_size,
  'summary',(select jsonb_build_object('rules',count(*),'enabled',count(*) filter(where enabled),
    'posted',coalesce(sum(posted_count),0),'succeeded',coalesce(sum(succeeded_count),0),'failed',coalesce(sum(failed_count),0)) from metrics),
  'trackingSince',(select min(progress_tracking_since) from public.ledger_rules where retired_at is null)
 ) into result;
 return result;
end $$;


--
-- Name: get_sidebar_rule_attempts("text", "date", "date", "text", "text", "text", timestamp with time zone, "uuid"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."get_sidebar_rule_attempts"("p_rule" "text", "p_from" "date" DEFAULT NULL::"date", "p_to" "date" DEFAULT NULL::"date", "p_query" "text" DEFAULT ''::"text", "p_month" "text" DEFAULT ''::"text", "p_outcome" "text" DEFAULT 'all'::"text", "p_after_at" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_after_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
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
        'auditLink','https://airtable.com/' ||
          case when a.source_table in ('tbluu8xLl2sH5K6Bl','tblWJa1fBZ5N3Gr2R')
            then 'appHRH3XsxSDnNc6u/' else 'app0Q1UMEdUeWl538/' end || a.source_table || '/' || a.source_record_id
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
$_$;


--
-- Name: get_sidebar_rule_journals("text", "date", "date", "text", "text", "text", "text", timestamp with time zone, bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."get_sidebar_rule_journals"("p_rule" "text", "p_from" "date" DEFAULT NULL::"date", "p_to" "date" DEFAULT NULL::"date", "p_query" "text" DEFAULT ''::"text", "p_month" "text" DEFAULT ''::"text", "p_account" "text" DEFAULT ''::"text", "p_side" "text" DEFAULT 'all'::"text", "p_after_at" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_after_entry" bigint DEFAULT NULL::bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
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
$_$;


--
-- Name: get_trial_balance("date", "date", "text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."get_trial_balance"("p_as_of" "date" DEFAULT CURRENT_DATE, "p_from" "date" DEFAULT NULL::"date", "p_branch" "text" DEFAULT NULL::"text") RETURNS TABLE("account_number" "text", "account_name" "text", "account_type" "public"."account_type", "account_subtype" "text", "normal_balance" "public"."balance_side", "total_debit" numeric, "total_credit" numeric, "balance" numeric)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select a.code, a.name, a.account_type, a.subtype, a.normal_balance,
         coalesce(sum(l.debit), 0), coalesce(sum(l.credit), 0),
         coalesce(sum(case when a.normal_balance = 'debit' then l.debit - l.credit else l.credit - l.debit end), 0)
  from public.accounts a
  left join (public.journal_lines l
             join public.journal_entries e on e.id = l.entry_id and e.status = 'posted'
                                          and e.entry_date <= p_as_of
                                          and (p_from is null or e.entry_date >= p_from))
    on l.account_code = a.code and (p_branch is null or l.branch = nullif(p_branch, 'no-branch')
      or (p_branch = 'no-branch' and l.branch is null))
  group by a.code, a.name, a.account_type, a.subtype, a.normal_balance
  order by a.code
$$;


--
-- Name: get_trial_balances("date"[], "date"[], "text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."get_trial_balances"("p_as_of" "date"[], "p_from" "date"[], "p_branch" "text" DEFAULT NULL::"text") RETURNS TABLE("period_index" integer, "accounts" "jsonb")
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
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
$$;


--
-- Name: post_journal_entry("uuid"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."post_journal_entry"("p_entry_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  update public.journal_entries set status = 'posted' where id = p_entry_id and status = 'draft';
  if not found then raise exception 'Draft entry % not found', p_entry_id; end if;
  return p_entry_id;
end $$;


--
-- Name: reconciliation_account_summaries("date"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."reconciliation_account_summaries"("p_as_of" "date") RETURNS TABLE("code" "text", "name" "text", "ledger_cents" bigint, "last_statement_end" "date", "last_ending_cents" bigint, "unreconciled_count" bigint, "unreconciled_cents" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with eligible as materialized (
    select a.code, a.name, a.normal_balance from public.accounts a
    where a.active and a.is_postable and (a.is_bank or a.subtype = 'credit_card')
  ), statement_dates as (
    select distinct on (r.account_code) r.account_code, r.statement_end, r.ending_cents,
      min(r.statement_start) over (partition by r.account_code) as first_start
    from public.bank_reconciliations r join eligible a on a.code = r.account_code
    where r.finished_at is not null
    order by r.account_code, r.statement_end desc
  ), cleared_lines as materialized (
    select distinct r.account_code, cleared.id
    from public.bank_reconciliations r join eligible a on a.code = r.account_code
    cross join lateral jsonb_object_keys(r.cleared) cleared(id)
    where r.finished_at is not null
  ), posted as (
    select a.code, l.id, l.entry_id,
      case when j.adjusts_entry_id is null then l.debit > l.credit
        else reconciliation_private.adjustment_group_debit(j.adjusts_entry_id, l.account_code, l.debit > l.credit)
      end as debit_side, j.source_table, j.source_record_id, j.reverses_entry_id,
      j.source_date, j.entry_date, j.posting_cycle, l.debit <> l.credit as nonzero,
      case when a.normal_balance = 'credit' then l.credit - l.debit else l.debit - l.credit end as amount
    from eligible a join public.journal_lines l on l.account_code = a.code
    join public.journal_entries j on j.id = l.entry_id
    where j.status = 'posted' and j.entry_date <= p_as_of
  ), classified as (
    select p.*, m.payment_record_id,
      c.id is null and p.nonzero and p.entry_date >= coalesce(s.first_start, '-infinity'::date) as is_outstanding
    from posted p left join statement_dates s on s.account_code = p.code
    left join cleared_lines c on c.account_code = p.code and c.id = p.id::text
    left join reconciliation_private.payment_links m on m.journal_entry_id = p.entry_id
  ), totals as (
    select p.code, (100 * sum(p.amount))::bigint as ledger_cents,
      count(distinct reconciliation_private.payment_group(
        case when p.payment_record_id is not null then 'tblR61NG9i0giid28' else p.source_table end,
        coalesce(p.payment_record_id, p.source_record_id), p.reverses_entry_id is not null, p.source_date,
        p.entry_date, p.posting_cycle, p.code, p.debit_side, p.id
      )) filter (where p.is_outstanding) as unreconciled_count,
      (100 * sum(p.amount) filter (where p.is_outstanding))::bigint as unreconciled_cents
    from classified p group by p.code
  )
  select a.code, a.name, coalesce(t.ledger_cents, 0), s.statement_end, s.ending_cents,
    coalesce(t.unreconciled_count, 0), coalesce(t.unreconciled_cents, 0)
  from eligible a left join totals t on t.code = a.code
  left join statement_dates s on s.account_code = a.code
  order by a.code
$$;


--
-- Name: reconciliation_activity("uuid"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."reconciliation_activity"("p_id" "uuid") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select case when r.finished_at is null then (
    select coalesce(jsonb_agg(a.payload order by a.payload ->> 'entry_date' desc, (a.payload ->> 'entry_number')::bigint desc, a.line_id), '[]'::jsonb)
    from reconciliation_private.grouped_activity(r) a
  ) else coalesce(r.outstanding, '[]'::jsonb) || (
    select coalesce(jsonb_agg(v), '[]'::jsonb) from jsonb_each(r.cleared) val(k,v)
  ) end
  from public.bank_reconciliations r where r.id = p_id
$$;


--
-- Name: reconciliation_draft("text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."reconciliation_draft"("p_account" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
declare
  app_role text := public.current_app_role();
  draft public.bank_reconciliations;
begin
  if app_role is null then return null; end if;
  select r.* into draft from public.bank_reconciliations r
  where r.account_code = p_account and r.finished_at is null;

  return jsonb_build_object(
    'canManage', app_role in ('finance', 'admin'),
    'accounts', coalesce((select jsonb_agg(to_jsonb(a)) from (
      select code, name, normal_balance from public.accounts
      where code = p_account and active and is_postable and (is_bank or subtype = 'credit_card')
    ) a), '[]'::jsonb),
    'session', case when draft.id is not null then to_jsonb(draft) - array['outstanding','created_at','created_by','finished_by'] end,
    'lines', case when draft.id is not null then public.reconciliation_activity(draft.id) else '[]'::jsonb end,
    'history', '[]'::jsonb
  );
end
$$;


--
-- Name: reconciliation_overview("date", "text", integer, integer, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."reconciliation_overview"("p_as_of" "date", "p_account" "text", "p_offset" integer, "p_limit" integer, "p_include_overview" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
declare
  app_role text := public.current_app_role();
  result jsonb;
begin
  if app_role is null then return null; end if;

  select jsonb_build_object(
    'history', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.finished_at desc, h.statement_end desc, h.id desc)
      from (
        select r.id, r.account_code, r.statement_start, r.statement_end, r.opening_cents, r.ending_cents,
          r.finished_at, r.reconciliation_basis
        from public.bank_reconciliations r
        where r.finished_at is not null and (p_account is null or r.account_code = p_account)
        order by r.finished_at desc, r.statement_end desc, r.id desc
        offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 100)
      ) h
    ), '[]'::jsonb),
    'historyCount', (select count(*) from public.bank_reconciliations r
      where r.finished_at is not null and (p_account is null or r.account_code = p_account))
  ) into result;

  if not p_include_overview then return result; end if;

  return result || jsonb_build_object(
    'canManage', app_role in ('finance', 'admin'),
    'accounts', coalesce((select jsonb_agg(to_jsonb(a) order by a.code)
      from public.reconciliation_account_summaries(p_as_of) a), '[]'::jsonb),
    'draft', (select to_jsonb(d) from (
      select r.id, r.account_code, r.statement_start, r.statement_end, r.opening_cents, r.ending_cents,
        r.finished_at, r.reconciliation_basis
      from public.bank_reconciliations r where r.finished_at is null
    ) d)
  );
end
$$;


--
-- Name: reconciliation_preview("text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."reconciliation_preview"("p_account" "text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with recent_account as (
    select max(j.entry_date) as last_date
    from public.accounts a
    join public.journal_lines l on l.account_code = a.code
    join public.journal_entries j on j.id = l.entry_id
    where a.code = p_account and (a.is_bank or a.subtype = 'credit_card')
      and a.active and a.is_postable and j.status = 'posted'
  )
  select coalesce(jsonb_agg(to_jsonb(a) order by a.entry_date desc, a.entry_number desc, a.line_id), '[]'::jsonb)
  from (
    select activity.* from recent_account
    cross join lateral reconciliation_private.activity(
      jsonb_populate_record(null::public.bank_reconciliations,
        jsonb_build_object('account_code', p_account, 'statement_start', last_date - 29, 'statement_end', last_date))
    ) activity
    order by activity.entry_date desc, activity.entry_number desc, activity.line_id
    limit 150
  ) a
$$;


--
-- Name: reverse_journal_entry("uuid", "date", "text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."reverse_journal_entry"("p_entry_id" "uuid", "p_reversal_date" "date" DEFAULT CURRENT_DATE, "p_reason" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare v_orig public.journal_entries; v_id uuid;
begin
  select * into v_orig from public.journal_entries where id = p_entry_id;
  if not found then raise exception 'Entry % not found', p_entry_id; end if;
  if v_orig.status <> 'posted' then raise exception 'Only posted entries can be reversed (draft entries can just be deleted)'; end if;
  if exists (select 1 from public.ledger_rules r where r.rule_code = v_orig.rule_code and r.reversible = false) then
    raise exception 'Rule % is marked not reversible', v_orig.rule_code;
  end if;

  insert into public.journal_entries (entry_date, rule_code, description, notes, audit_link, source_system,
                                      source_table, source_record_id, external_ref, reverses_entry_id, reversal_reason)
  values (p_reversal_date, v_orig.rule_code,
          'Reversal of JE #' || v_orig.entry_number || ': ' || v_orig.description,
          p_reason, v_orig.audit_link, v_orig.source_system, v_orig.source_table, v_orig.source_record_id,
          v_orig.external_ref, v_orig.id, p_reason)
  returning id into v_id;

  insert into public.journal_lines (entry_id, line_no, account_code, offset_account_code, debit, credit, notes, audit_link,
                                    vendor_ref, customer_ref, order_ref, po_ref, invoice_ref, employee_ref, state_ref, state_code, airtable_record_id, airtable_record_ids, branch)
  select v_id, l.line_no, l.account_code, l.offset_account_code, l.credit, l.debit, l.notes, l.audit_link,
         l.vendor_ref, l.customer_ref, l.order_ref, l.po_ref, l.invoice_ref, l.employee_ref, l.state_ref, l.state_code, l.airtable_record_id, l.airtable_record_ids, l.branch
  from public.journal_lines l where l.entry_id = p_entry_id order by l.line_no;

  update public.journal_entries set status = 'posted' where id = v_id;
  return v_id;
end $$;


--
-- Name: v_ledger; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW "public"."v_ledger" WITH ("security_invoker"='true') AS
 SELECT "e"."entry_date" AS "date",
    "l"."account_code" AS "account_number",
    "a"."name" AS "account_name",
        CASE
            WHEN ("l"."offset_account_code" IS NOT NULL) THEN "l"."offset_account_code"
            WHEN ("off"."n_offset_accounts" = 1) THEN "off"."top_offset_code"
            ELSE "off"."offset_codes"
        END AS "offsetting_account_number",
        CASE
            WHEN ("l"."offset_account_code" IS NOT NULL) THEN "oa_explicit"."name"
            WHEN ("off"."n_offset_accounts" = 1) THEN "oa_single"."name"
            ELSE ('Split: '::"text" || ( SELECT "string_agg"((("x"."code" || ' '::"text") || "x"."name"), '; '::"text" ORDER BY "x"."code") AS "string_agg"
               FROM "public"."accounts" "x"
              WHERE ("x"."code" = ANY ("string_to_array"("off"."offset_codes", ', '::"text")))))
        END AS "offsetting_account_name",
    "l"."debit",
    "l"."credit",
    COALESCE("l"."notes", "e"."notes", "e"."description") AS "notes",
    COALESCE("l"."audit_link", "e"."audit_link") AS "audit_link",
    (("l"."offset_account_code" IS NULL) AND ("off"."n_offset_accounts" > 1)) AS "offset_is_split",
    "e"."id" AS "entry_id",
    "e"."entry_number",
    "l"."line_no",
    "l"."id" AS "line_id",
    "e"."period_month",
    "e"."description",
    "e"."rule_code",
    "r"."category" AS "rule_category",
    "r"."trigger_name",
    "a"."account_type",
    "a"."subtype" AS "account_subtype",
    "a"."normal_balance",
    ("l"."debit" - "l"."credit") AS "net_amount",
    "e"."reverses_entry_id",
    "e"."source_system",
    "e"."source_table",
    "e"."source_record_id",
    "e"."external_ref",
    "l"."vendor_ref",
    "l"."customer_ref",
    "l"."order_ref",
    "l"."po_ref",
    "l"."invoice_ref",
    "l"."employee_ref",
    "l"."state_code",
    "e"."posted_at",
    "e"."posted_by",
    "l"."state_ref"
   FROM (((((("public"."journal_lines" "l"
     JOIN "public"."journal_entries" "e" ON ((("e"."id" = "l"."entry_id") AND ("e"."status" = 'posted'::"public"."entry_status"))))
     JOIN "public"."accounts" "a" ON (("a"."code" = "l"."account_code")))
     LEFT JOIN LATERAL ( SELECT "count"(DISTINCT "o"."account_code") AS "n_offset_accounts",
            "string_agg"(DISTINCT "o"."account_code", ', '::"text") AS "offset_codes",
            ("array_agg"("o"."account_code" ORDER BY ("o"."debit" + "o"."credit") DESC, "o"."line_no"))[1] AS "top_offset_code"
           FROM "public"."journal_lines" "o"
          WHERE (("o"."entry_id" = "l"."entry_id") AND (("o"."debit" <> (0)::numeric) <> ("l"."debit" <> (0)::numeric)))) "off" ON (true))
     LEFT JOIN "public"."accounts" "oa_explicit" ON (("oa_explicit"."code" = "l"."offset_account_code")))
     LEFT JOIN "public"."accounts" "oa_single" ON (("oa_single"."code" = "off"."top_offset_code")))
     LEFT JOIN "public"."ledger_rules" "r" ON (("r"."rule_code" = "e"."rule_code")));


--
-- Name: search_ledger("date", "date", "text", "text", "text", "text", bigint, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."search_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text" DEFAULT NULL::"text", "p_offset" "text" DEFAULT NULL::"text", "p_side" "text" DEFAULT 'all'::"text", "p_skip" bigint DEFAULT 0, "p_take" integer DEFAULT 101) RETURNS SETOF "public"."v_ledger"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
begin
  if p_from is null or p_to is null or p_query is null
     or char_length(btrim(p_query)) not between 1 and 200 then
    raise exception 'Dates and a search of 1 to 200 characters are required' using errcode = '22023';
  end if;
  if p_side is null or p_side not in ('all', 'debit', 'credit')
     or p_skip is null or p_skip < 0 or p_skip > 9007199254740991
     or p_take is null or p_take not between 1 and 501 then
    raise exception 'Invalid ledger side or page range' using errcode = '22023';
  end if;
  if (p_account is not null and p_account !~ '^\d{3}\.\d{3}$')
     or (p_offset is not null and p_offset !~ '^\d{3}\.\d{3}$') then
    raise exception 'Invalid ledger account code' using errcode = '22023';
  end if;

  return query
    select v.*
    from public.v_ledger v
    where v.date between p_from and p_to
      and (p_account is null or v.account_number = p_account)
      and (p_offset is null or v.offsetting_account_number = p_offset)
      and (p_side = 'all' or (p_side = 'debit' and v.debit <> 0) or (p_side = 'credit' and v.credit <> 0))
      -- strpos treats %, _ and backslash as ordinary characters, never as wildcard operators.
      and strpos(lower(concat_ws(' ', v.date::text, v.entry_number::text,
        v.account_number, v.account_name, v.offsetting_account_number,
        v.offsetting_account_name, v.notes,
        case when v.offset_is_split then 'split multiple accounts' end)), lower(btrim(p_query))) > 0
    order by v.date, v.entry_number, v.line_no
    limit p_take offset p_skip;
end
$_$;


--
-- Name: tg_journal_entries_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."tg_journal_entries_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare v_dr numeric; v_cr numeric; v_n int; v_orig_status public.entry_status;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'Journal entries must be created as draft and then posted (use public.create_journal_entry).';
    end if;
    new.posted_at := null; new.posted_by := null;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.status = 'pending' then raise exception 'Reject the pending journal through period review'; end if;
    return old;
  end if;

  if old.status in ('posted', 'rejected') then
    raise exception 'Final journal entry #% is immutable.', old.entry_number;
  end if;
  if old.status = 'pending' then
    if current_user <> 'service_role'
       or new.status not in ('posted', 'rejected')
       or (new.status='rejected' and new.entry_date is distinct from old.entry_date)
       or (to_jsonb(new) - array['status','period_month','entry_date']) is distinct from (to_jsonb(old) - array['status','period_month','entry_date']) then
      raise exception 'Pending journals can only be decided through period review';
    end if;
    if new.status = 'rejected' then
      if not exists (select 1 from public.ledger_posting_requests r
        where r.id=old.posting_request_id and r.status in ('rejected','superseded')) then
        raise exception 'Journal requires a matching rejection';
      end if;
      return new;
    end if;
  elsif new.status = 'rejected' then
    raise exception 'Only pending journals can be rejected';
  end if;

  if new.status in ('posted', 'pending') then
    select coalesce(sum(l.debit),0), coalesce(sum(l.credit),0), count(*)
      into v_dr, v_cr, v_n
      from public.journal_lines l where l.entry_id = new.id;
    if v_n < 2 then
      raise exception 'Journal entry #% needs at least 2 lines to post', new.entry_number;
    end if;
    if old.status = 'pending' and exists (
      select 1 from public.journal_lines l join public.accounts a on a.code=l.account_code
      where l.entry_id=new.id and not a.is_postable
    ) then
      raise exception 'Pending journal contains an account that is no longer postable';
    end if;
    if v_dr <> v_cr then
      raise exception 'Journal entry #% is out of balance: debits % <> credits %', new.entry_number, v_dr, v_cr;
    end if;
    if new.source_system='airtable' and new.source_record_id is not null then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
        (case new.source_table when 'tblCoBk0WB46B662R' then 'FIN manual journal:'
         when 'tblV26TC0f6CKDneL' then 'FIN invoice line:' when 'tblrnXm1HN9y6HPxY' then 'FIN shipping:' when 'tblR61NG9i0giid28' then 'FIN payment:'
         when 'tblC0dbO5UMXzHma9' then 'FIN depreciation:' when 'tbl1LgiUYt7Gc492d' then 'FIN prepay:'
         else 'FIN invoice:' end) || new.source_record_id,0));
    end if;
    perform pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('ledger period:' || to_char(new.entry_date, 'YYYY-MM'), 0));
    if new.posting_request_id is not null then
      if not exists (select 1 from public.ledger_posting_requests r
        where r.id=new.posting_request_id and ((new.status='posted' and r.status='approved' and r.approval_txid=txid_current()
          and (old.status <> 'pending' or new.id=any(r.journal_ids)))
          or (new.status='pending' and current_user='service_role' and r.status='pending'))
          and r.source_table=new.source_table and r.source_record_id=new.source_record_id
          and new.entry_date=case when new.status='posted' then coalesce(r.approved_entry_date,r.accounting_date) else r.accounting_date end
          and (r.approved_entry_date is null or (new.status='posted' and exists (
            select 1 from public.accounting_periods p where p.period_month=date_trunc('month',new.entry_date::timestamp)::date and p.status='open'
          )))
          and ((r.kind='posting' and new.reverses_entry_id is null and r.event_type=new.source_event_type
            and exists (select 1 from jsonb_array_elements(r.payload->'categories') c
              where c->>'ruleCode'=new.rule_code and coalesce(c->>'entryKey','')=new.source_entry_key))
            or (r.kind='reversal' and new.reverses_entry_id=any(r.target_journal_ids)))) then
        raise exception 'Journal requires a matching approval in this transaction';
      end if;
    elsif new.status = 'pending' then
      raise exception 'Pending journal requires a review request';
    elsif exists (select 1 from public.ledger_posting_requests r
      where r.source_table=new.source_table and r.source_record_id=new.source_record_id
        and r.status in ('pending','rejected')
        and ((r.kind='posting' and new.reverses_entry_id is null and r.event_type=new.source_event_type
          and exists (select 1 from jsonb_array_elements(r.payload->'categories') c
            where c->>'ruleCode'=new.rule_code))
          or (r.kind='reversal' and new.reverses_entry_id=any(r.target_journal_ids)))) then
      raise exception 'Source requires explicit review, even when the period is open';
    elsif not exists (select 1 from public.accounting_periods p
      where p.period_month=date_trunc('month',new.entry_date::timestamp)::date and p.status='open') then
      raise exception 'Period % is not open; submit the entry for review', to_char(new.entry_date,'YYYY-MM');
    end if;
    if new.reverses_entry_id is not null then
      select e.status into v_orig_status from public.journal_entries e where e.id = new.reverses_entry_id;
      if v_orig_status is distinct from 'posted' then
        raise exception 'Only posted entries can be reversed';
      end if;
    end if;
    if new.status = 'posted' then
      new.posted_at := now();
      new.posted_by := coalesce(auth.jwt() ->> 'email', current_user);
    else
      new.posted_at := null;
      new.posted_by := null;
    end if;
  end if;
  return new;
end $$;


--
-- Name: tg_journal_lines_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."tg_journal_lines_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare v_status public.entry_status;
begin
  if tg_op in ('UPDATE','DELETE') then
    select e.status into v_status from public.journal_entries e where e.id = old.entry_id;
    if v_status in ('posted','pending','rejected') then
      raise exception 'Journal entry % is finalized or pending; its lines cannot be changed. Post a reversing entry instead.', old.entry_id;
    end if;
  end if;
  if tg_op in ('INSERT','UPDATE') then
    select e.status into v_status from public.journal_entries e where e.id = new.entry_id;
    if v_status in ('posted','pending','rejected') then
      raise exception 'Journal entry % is finalized or pending; lines cannot be added or changed.', new.entry_id;
    end if;
    if not exists (select 1 from public.accounts a where a.code = new.account_code and a.is_postable) then
      raise exception 'Account % is not postable', new.account_code;
    end if;
    return new;
  end if;
  return old;
end $$;


--
-- Name: tg_ledger_history_immutable(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."tg_ledger_history_immutable"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin raise exception 'Period history is append-only'; end $$;


--
-- Name: tg_set_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."tg_set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin new.updated_at := now(); return new; end $$;


--
-- Name: bank_reconciliations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."bank_reconciliations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "account_code" "text" NOT NULL,
    "statement_start" "date" NOT NULL,
    "statement_end" "date" NOT NULL,
    "opening_cents" bigint NOT NULL,
    "ending_cents" bigint NOT NULL,
    "cleared" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid",
    "finished_at" timestamp with time zone,
    "finished_by" "uuid",
    "outstanding" "jsonb",
    "reconciliation_basis" "text" DEFAULT 'bank_statement'::"text" NOT NULL,
    CONSTRAINT "bank_reconciliations_check" CHECK (("statement_end" >= "statement_start")),
    CONSTRAINT "bank_reconciliations_ending_cents_check" CHECK (("abs"("ending_cents") <= '99999999999999'::bigint)),
    CONSTRAINT "bank_reconciliations_opening_cents_check" CHECK (("abs"("opening_cents") <= '99999999999999'::bigint)),
    CONSTRAINT "bank_reconciliations_reconciliation_basis_check" CHECK (("reconciliation_basis" = ANY (ARRAY['bank_statement'::"text", 'payment_date'::"text"]))),
    CONSTRAINT "bank_reconciliations_statement_creator" CHECK ((("created_by" IS NOT NULL) OR ("reconciliation_basis" = 'payment_date'::"text")))
);


--
-- Name: activity("public"."bank_reconciliations"); Type: FUNCTION; Schema: reconciliation_private; Owner: -
--

CREATE FUNCTION "reconciliation_private"."activity"("p_session" "public"."bank_reconciliations") RETURNS TABLE("line_id" "text", "entry_number" bigint, "entry_date" "date", "description" "text", "counterparty" "text", "reference_number" "text", "amount_cents" bigint, "audit_link" "text", "reversal" boolean, "vendor" "text", "client" "text", "invoice_ids" "text"[], "payment_date" "date", "vendor_type" "text")
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with previously_cleared as materialized (
    select distinct cleared.id
    from public.bank_reconciliations r
    cross join lateral jsonb_object_keys(r.cleared) cleared(id)
    where p_session.id is not null and r.account_code = p_session.account_code
      and r.statement_end < p_session.statement_end and r.finished_at is not null
  )
  select l.id::text, j.entry_number::bigint, j.entry_date, j.description,
         coalesce(nullif(array_to_string(j.vendor_names, ', '), ''), nullif(array_to_string(j.client_names, ', '), ''), ''),
         coalesce(j.reference_number, ''),
         (100 * case when a.normal_balance = 'credit' then l.credit - l.debit else l.debit - l.credit end)::bigint,
         coalesce(l.audit_link, j.audit_link), j.reverses_entry_id is not null,
         coalesce(array_to_string(j.vendor_names, ', '), ''), coalesce(array_to_string(j.client_names, ', '), ''),
         coalesce(l.invoice_ref, '{}'::text[]),
         case when j.source_table = 'tblR61NG9i0giid28' then coalesce(j.source_date, j.entry_date) end, j.vendor_type
  from public.accounts a
  join public.journal_lines l on l.account_code = a.code
  join public.journal_entries j on j.id = l.entry_id
  left join previously_cleared c on c.id = l.id::text
  where a.code = p_session.account_code and j.status = 'posted'
    and j.entry_date between (case when p_session.id is null then p_session.statement_start else (
      select min(r.statement_start) from public.bank_reconciliations r where r.account_code = p_session.account_code
    ) end) and p_session.statement_end
    and l.debit <> l.credit
    and c.id is null
$$;


--
-- Name: adjustment_group_debit("uuid", "text", boolean); Type: FUNCTION; Schema: reconciliation_private; Owner: -
--

CREATE FUNCTION "reconciliation_private"."adjustment_group_debit"("p_original" "uuid", "p_account" "text", "p_debit" boolean) RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select coalesce(
    case when bool_and(l.debit > l.credit) = bool_or(l.debit > l.credit)
      then bool_and(l.debit > l.credit) end,
    p_debit)
  from public.journal_lines l
  where l.entry_id = p_original and l.account_code = p_account and l.debit <> l.credit
$$;


--
-- Name: change("text", "text", "uuid", "date", "date", bigint, bigint, "text", boolean); Type: FUNCTION; Schema: reconciliation_private; Owner: -
--

CREATE FUNCTION "reconciliation_private"."change"("p_action" "text", "p_account" "text", "p_id" "uuid", "p_start" "date", "p_end" "date", "p_opening" bigint, "p_ending" bigint, "p_line" "text", "p_confirmed" boolean) RETURNS "public"."bank_reconciliations"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  session public.bank_reconciliations;
  previous public.bank_reconciliations;
  account public.accounts;
  activity jsonb;
  line jsonb;
  selected_ids text[];
  total bigint;
begin
  if auth.uid() is null or coalesce(public.current_app_role(), '') not in ('finance', 'admin') then
    raise exception using errcode = '42501', message = 'Finance access is required to reconcile an account.';
  end if;
  if p_action = 'start' then
    select * into account from public.accounts a
      where a.code = p_account and a.active and a.is_postable and (a.is_bank or a.subtype = 'credit_card');
    if not found then raise exception 'Select a bank or credit card account.'; end if;
    perform pg_advisory_xact_lock(hashtextextended('bank-reconciliation:' || p_account, 0));
    if exists (select from public.bank_reconciliations where account_code = p_account and finished_at is null) then
      raise exception 'This account already has a draft reconciliation.';
    end if;
    if p_start is null or p_end is null or p_start > p_end or p_opening is null or p_ending is null
       or p_opening not between -99999999999999 and 99999999999999
       or p_ending not between -99999999999999 and 99999999999999 then
      raise exception 'Enter valid statement dates and balances.';
    end if;
    select * into previous from public.bank_reconciliations
      where account_code = p_account and finished_at is not null order by statement_end desc limit 1;
    if previous.id is not null then
      if p_start <> previous.statement_end + 1 or p_opening <> previous.ending_cents then
        raise exception 'Use the day after the last statement and its ending balance.';
      end if;
    else
      select coalesce(sum((100 * case when account.normal_balance = 'credit' then l.credit - l.debit else l.debit - l.credit end)::bigint), 0)
        into total from public.journal_lines l join public.journal_entries j on j.id = l.entry_id
        where l.account_code = p_account and j.status = 'posted' and j.entry_date < p_start;
      if total <> p_opening then
        raise exception 'The beginning balance differs from the posted ledger. Verify the first statement or enter the missing opening balance in the ledger.';
      end if;
    end if;
    insert into public.bank_reconciliations (account_code, statement_start, statement_end, opening_cents, ending_cents, created_by)
      values (p_account, p_start, p_end, p_opening, p_ending, auth.uid()) returning * into session;
    return session;
  end if;

  select * into session from public.bank_reconciliations where id = p_id for update;
  if not found or session.finished_at is not null then raise exception 'This reconciliation is no longer an open draft.'; end if;

  if p_action = 'unclear' then
    update public.bank_reconciliations set cleared = cleared - p_line where id = p_id returning * into session;
  elsif p_action in ('clear', 'clear_group', 'unclear_group') then
    with eligible as materialized (select * from reconciliation_private.grouped_activity(session))
    select jsonb_object_agg(a.line_id, a.payload), array_agg(a.line_id)
      into line, selected_ids
    from eligible a
    join eligible anchor on anchor.line_id = p_line and
      (case when p_action = 'clear' then a.line_id = anchor.line_id else a.group_key = anchor.group_key end);
    if selected_ids is null then raise exception 'This posted transaction is no longer eligible. Reload the draft.'; end if;
    update public.bank_reconciliations set cleared = case when p_action = 'unclear_group'
      then cleared - selected_ids else cleared || line end
      where id = p_id returning * into session;
  elsif p_action = 'discard' then
    delete from public.bank_reconciliations where id = p_id;
  elsif p_action = 'finish' then
    if p_confirmed is distinct from true then raise exception 'Confirm that you checked every transaction on the statement.'; end if;
    select coalesce(jsonb_object_agg(a.line_id, a.payload), '{}'::jsonb)
      into activity from reconciliation_private.grouped_activity(session) a;
    if exists (
      select from jsonb_each(session.cleared) x
      where activity -> x.key is null or activity -> x.key -> 'amount_cents' <> x.value -> 'amount_cents'
        or activity -> x.key -> 'entry_date' <> x.value -> 'entry_date'
    ) then raise exception 'A cleared journal changed. Reload the draft and review the affected entries.'; end if;
    if exists (
      select from jsonb_each(activity) x
      group by x.value ->> 'group_key'
      having bool_or(session.cleared ? x.key) and not bool_and(session.cleared ? x.key)
    ) then raise exception 'A payment is partly reconciled. Review its remaining lines before finishing.'; end if;
    select coalesce(sum((x.value ->> 'amount_cents')::bigint), 0)
      into total from jsonb_each(session.cleared) x;
    if session.opening_cents + total <> session.ending_cents then
      raise exception 'The cleared balance must match the statement ending balance.';
    end if;
    update public.bank_reconciliations set finished_at = now(), finished_by = auth.uid(),
      cleared = (select coalesce(jsonb_object_agg(x.key, x.value), '{}'::jsonb) from jsonb_each(activity) x where session.cleared ? x.key),
      outstanding = (select coalesce(jsonb_agg(x.value), '[]'::jsonb) from jsonb_each(activity) x where not (session.cleared ? x.key))
      where id = p_id returning * into session;
  else
    raise exception 'Invalid reconciliation action.';
  end if;
  return session;
end
$$;


--
-- Name: grouped_activity("public"."bank_reconciliations"); Type: FUNCTION; Schema: reconciliation_private; Owner: -
--

CREATE FUNCTION "reconciliation_private"."grouped_activity"("p_session" "public"."bank_reconciliations") RETURNS TABLE("line_id" "text", "group_key" "text", "payload" "jsonb")
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select activity.line_id, k.group_key, to_jsonb(activity) || jsonb_build_object(
    'group_key', k.group_key, 'rule_code', j.rule_code,
    'payment_record_id', coalesce(links.payment_record_id, case when j.source_table = 'tblR61NG9i0giid28' then j.source_record_id end))
  from reconciliation_private.activity(p_session) activity
  join public.journal_lines l on l.id = activity.line_id::bigint
  join public.journal_entries j on j.id = l.entry_id
  left join reconciliation_private.payment_links links on links.journal_entry_id = j.id
  cross join lateral (select reconciliation_private.payment_group(
    case when links.payment_record_id is not null then 'tblR61NG9i0giid28' else j.source_table end,
    coalesce(links.payment_record_id, j.source_record_id),
    j.reverses_entry_id is not null, j.source_date, j.entry_date, j.posting_cycle,
    l.account_code,
    case when j.adjusts_entry_id is null then l.debit > l.credit
      else reconciliation_private.adjustment_group_debit(j.adjusts_entry_id, l.account_code, l.debit > l.credit)
    end, l.id) as group_key) k
$$;


--
-- Name: payment_group("text", "text", boolean, "date", "date", "uuid", "text", boolean, bigint); Type: FUNCTION; Schema: reconciliation_private; Owner: -
--

CREATE FUNCTION "reconciliation_private"."payment_group"("p_table" "text", "p_record" "text", "p_reversal" boolean, "p_source_date" "date", "p_entry_date" "date", "p_cycle" "uuid", "p_account" "text", "p_debit" boolean, "p_line" bigint) RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
  select case when p_table = 'tblR61NG9i0giid28' and p_record ~ '^rec[A-Za-z0-9]{14}$' and not p_reversal
    then concat_ws('/', 'payment', p_account, p_record,
      to_char(coalesce(p_source_date, p_entry_date), 'YYYY-MM-DD'), coalesce(p_cycle::text, '-'),
      case when p_debit then 'debit' else 'credit' end)
    else 'line/' || p_line::text end
$_$;


--
-- Name: airtable_repost_requests; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."airtable_repost_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "source_table" "text" NOT NULL,
    "source_record_id" "text" NOT NULL,
    "rule_code" "text" NOT NULL,
    "original_ids" "uuid"[] NOT NULL,
    "repost_on" "date" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "dispatched_at" timestamp with time zone,
    "finished_at" timestamp with time zone,
    "outcome" "text",
    CONSTRAINT "airtable_repost_requests_original_ids_check" CHECK (("cardinality"("original_ids") > 0)),
    CONSTRAINT "airtable_repost_requests_outcome_check" CHECK (("outcome" = ANY (ARRAY['posted'::"text", 'needs_review'::"text", 'failed'::"text", 'superseded'::"text"]))),
    CONSTRAINT "airtable_repost_requests_source_record_id_check" CHECK (("source_record_id" ~ '^rec[A-Za-z0-9]{14}$'::"text")),
    CONSTRAINT "airtable_repost_requests_source_table_check" CHECK (("source_table" = ANY (ARRAY['tbldQXuqNEp8G5pfs'::"text", 'tblzYDob4qF6Kha8u'::"text"])))
);


--
-- Name: amount_adjustment_writebacks; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."amount_adjustment_writebacks" (
    "source_table" "text" NOT NULL,
    "source_record_id" "text" NOT NULL,
    "revision" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "amount" numeric(18,2) NOT NULL
);


--
-- Name: inventory_bill_costs; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."inventory_bill_costs" (
    "invoice_record_id" "text" NOT NULL,
    "line_record_id" "text" NOT NULL,
    "quantity_tenths" integer NOT NULL,
    "cents" bigint NOT NULL,
    "stock" boolean NOT NULL,
    "journal_id" "uuid" NOT NULL,
    CONSTRAINT "inventory_bill_costs_cents_check" CHECK (("cents" > 0)),
    CONSTRAINT "inventory_bill_costs_quantity_tenths_check" CHECK (("quantity_tenths" > 0))
);


--
-- Name: inventory_commitments; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."inventory_commitments" (
    "po_record_id" "text" NOT NULL,
    "confirmed_on" "date" NOT NULL,
    "quantity_tenths" integer NOT NULL,
    "cents" bigint NOT NULL,
    CONSTRAINT "inventory_commitments_cents_check" CHECK (("cents" > 0)),
    CONSTRAINT "inventory_commitments_quantity_tenths_check" CHECK (("quantity_tenths" > 0))
);


--
-- Name: inventory_count_adjustments; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."inventory_count_adjustments" (
    "line_record_id" "text" NOT NULL,
    "identity" "jsonb" NOT NULL,
    "journal_id" "uuid" NOT NULL
);


--
-- Name: inventory_customer_returns; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."inventory_customer_returns" (
    "return_mta_id" "text" NOT NULL,
    "plan" "jsonb" NOT NULL,
    "journal_id" "uuid" NOT NULL
);


--
-- Name: inventory_direct_returns; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."inventory_direct_returns" (
    "invoice_record_id" "text" NOT NULL,
    "line_record_id" "text" NOT NULL,
    "cancellation_id" "text" NOT NULL,
    "quantity_tenths" integer NOT NULL,
    "cents" bigint NOT NULL,
    "journal_id" "uuid" NOT NULL,
    CONSTRAINT "inventory_direct_returns_cents_check" CHECK (("cents" > 0)),
    CONSTRAINT "inventory_direct_returns_quantity_tenths_check" CHECK (("quantity_tenths" > 0))
);


--
-- Name: inventory_movements; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."inventory_movements" (
    "line_record_id" "text" NOT NULL,
    "version" integer NOT NULL,
    "quantity_tenths" integer NOT NULL,
    "cents" bigint NOT NULL,
    "journal_id" "uuid" NOT NULL,
    CONSTRAINT "inventory_movements_cents_check" CHECK (("cents" > 0)),
    CONSTRAINT "inventory_movements_quantity_tenths_check" CHECK (("quantity_tenths" <> 0))
);


--
-- Name: inventory_snapshots; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."inventory_snapshots" (
    "line_record_id" "text" NOT NULL,
    "ordered_tenths" integer NOT NULL,
    "available_tenths" integer NOT NULL,
    "observed_on" "date" NOT NULL,
    "version" integer NOT NULL,
    CONSTRAINT "inventory_snapshots_check" CHECK ((("available_tenths" >= 0) AND ("available_tenths" <= "ordered_tenths"))),
    CONSTRAINT "inventory_snapshots_ordered_tenths_check" CHECK (("ordered_tenths" > 0)),
    CONSTRAINT "inventory_snapshots_version_check" CHECK (("version" >= 0))
);


--
-- Name: ledger_source_cancellations; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."ledger_source_cancellations" (
    "source_table" "text" NOT NULL,
    "source_record_id" "text" NOT NULL,
    "reversal_date" "date" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: opening_balance_batches; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."opening_balance_batches" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "opening_date" "date" NOT NULL,
    "journal_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "opening_balance_batches_opening_date_check" CHECK ("isfinite"("opening_date"))
);


--
-- Name: opening_balance_lines; Type: TABLE; Schema: ledger_private; Owner: -
--

CREATE TABLE "ledger_private"."opening_balance_lines" (
    "batch_id" "uuid" NOT NULL,
    "line_key" "text" NOT NULL,
    "account_code" "text" NOT NULL,
    "side" "text" NOT NULL,
    "amount" numeric(18,2) NOT NULL,
    "notes" "text",
    "audit_link" "text",
    "source_record_id" "text",
    CONSTRAINT "opening_balance_lines_amount_check" CHECK (("amount" > (0)::numeric)),
    CONSTRAINT "opening_balance_lines_audit_link_check" CHECK ((("audit_link" IS NULL) OR ("audit_link" ~~ 'https://%'::"text"))),
    CONSTRAINT "opening_balance_lines_line_key_check" CHECK (("btrim"("line_key") <> ''::"text")),
    CONSTRAINT "opening_balance_lines_side_check" CHECK (("side" = ANY (ARRAY['debit'::"text", 'credit'::"text"])))
);


--
-- Name: account_selector_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."account_selector_members" (
    "selector" "text" NOT NULL,
    "account_code" "text" NOT NULL
);


--
-- Name: account_selectors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."account_selectors" (
    "selector" "text" NOT NULL,
    "description" "text" NOT NULL
);


--
-- Name: accounting_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."accounting_periods" (
    "period_month" "date" NOT NULL,
    "status" "text" DEFAULT 'open'::"text" NOT NULL,
    "closed_at" timestamp with time zone,
    "closed_by" "text",
    "notes" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "accounting_periods_period_month_check" CHECK ((EXTRACT("day" FROM "period_month") = (1)::numeric)),
    CONSTRAINT "accounting_periods_status_check" CHECK (("status" = ANY (ARRAY['open'::"text", 'closed'::"text"])))
);


--
-- Name: app_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."app_users" (
    "email" "text" NOT NULL,
    "full_name" "text",
    "role" "text" NOT NULL,
    "active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "can_manage_periods" boolean DEFAULT false NOT NULL,
    CONSTRAINT "app_users_email_check" CHECK (("email" = "lower"("email"))),
    CONSTRAINT "app_users_role_check" CHECK (("role" = ANY (ARRAY['viewer'::"text", 'finance'::"text", 'admin'::"text"])))
);


--
-- Name: expense_maintenance_issues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."expense_maintenance_issues" (
    "id" "text" NOT NULL,
    "rule_codes" "text"[] NOT NULL,
    "title" "text" NOT NULL,
    "context" "text" NOT NULL,
    "finding" "text" NOT NULL,
    "recommendation" "text" NOT NULL,
    "examples" "jsonb" NOT NULL,
    "sort_order" integer NOT NULL,
    "notes" "text" DEFAULT ''::"text" NOT NULL,
    "resolved" boolean DEFAULT false NOT NULL,
    "category" "text" DEFAULT 'expense'::"text" NOT NULL,
    "reviewed" boolean DEFAULT false NOT NULL,
    "question" "text",
    CONSTRAINT "expense_maintenance_issues_category_check" CHECK (("category" = ANY (ARRAY['expense'::"text", 'invoice_entry'::"text", 'payment'::"text"]))),
    CONSTRAINT "expense_maintenance_issues_examples_check" CHECK (("jsonb_typeof"("examples") = 'array'::"text"))
);


--
-- Name: journal_entries_entry_number_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE "public"."journal_entries" ALTER COLUMN "entry_number" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."journal_entries_entry_number_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: journal_lines_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE "public"."journal_lines" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."journal_lines_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: ledger_amount_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."ledger_amount_reviews" (
    "source_table" "text" NOT NULL,
    "source_record_id" "text" NOT NULL,
    "rule_code" "text" NOT NULL,
    "reason" "text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: ledger_daily_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."ledger_daily_runs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "run_key" "text" NOT NULL,
    "state" "jsonb" NOT NULL,
    "lease_token" "uuid",
    "locked_until" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ledger_daily_runs_state_check" CHECK (("jsonb_typeof"("state") = 'object'::"text"))
);


--
-- Name: ledger_period_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."ledger_period_history" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "period_month" "date" NOT NULL,
    "action" "text" NOT NULL,
    "actor" "text",
    "reason" "text",
    "request_id" "uuid",
    "details" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ledger_period_history_details_check" CHECK (("jsonb_typeof"("details") = 'object'::"text"))
);


--
-- Name: ledger_posting_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."ledger_posting_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "kind" "text" NOT NULL,
    "source_table" "text" NOT NULL,
    "source_record_id" "text" NOT NULL,
    "event_type" "text" NOT NULL,
    "accounting_date" "date" NOT NULL,
    "fingerprint" "text" NOT NULL,
    "payload" "jsonb" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "target_journal_ids" "uuid"[] DEFAULT '{}'::"uuid"[] NOT NULL,
    "journal_ids" "uuid"[] DEFAULT '{}'::"uuid"[] NOT NULL,
    "reviewed_by" "text",
    "reviewed_at" timestamp with time zone,
    "review_reason" "text",
    "approval_txid" bigint,
    "allow_additional_categories" boolean DEFAULT false NOT NULL,
    "last_error" "text",
    "writeback_pending" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "approved_entry_date" "date",
    CONSTRAINT "ledger_posting_requests_kind_check" CHECK (("kind" = ANY (ARRAY['posting'::"text", 'reversal'::"text"]))),
    CONSTRAINT "ledger_posting_requests_payload_check" CHECK (("jsonb_typeof"("payload") = 'object'::"text")),
    CONSTRAINT "ledger_posting_requests_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'approved'::"text", 'posted'::"text", 'rejected'::"text", 'superseded'::"text"])))
);


--
-- Name: ledger_rule_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."ledger_rule_attempts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "run_id" "uuid" NOT NULL,
    "rule_code" "text" NOT NULL,
    "source_table" "text" NOT NULL,
    "source_record_id" "text" NOT NULL,
    "outcome" "text" NOT NULL,
    "error" "text",
    "occurred_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ledger_rule_attempts_check" CHECK ((("outcome" = 'failed'::"text") OR ("error" IS NULL))),
    CONSTRAINT "ledger_rule_attempts_outcome_check" CHECK (("outcome" = ANY (ARRAY['succeeded'::"text", 'failed'::"text", 'pending'::"text"])))
);


--
-- Name: ledger_rule_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."ledger_rule_lines" (
    "id" bigint NOT NULL,
    "rule_code" "text" NOT NULL,
    "side" "public"."balance_side" NOT NULL,
    "line_order" smallint NOT NULL,
    "account_code" "text",
    "account_selector" "text",
    "label" "text" NOT NULL,
    "is_optional" boolean DEFAULT false NOT NULL,
    CONSTRAINT "ledger_rule_lines_one_target" CHECK (("num_nonnulls"("account_code", "account_selector") = 1))
);


--
-- Name: ledger_rule_lines_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE "public"."ledger_rule_lines" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."ledger_rule_lines_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: v_account_monthly_activity; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW "public"."v_account_monthly_activity" WITH ("security_invoker"='true') AS
 SELECT "e"."period_month",
    "l"."account_code",
    "a"."name" AS "account_name",
    "a"."account_type",
    "a"."subtype" AS "account_subtype",
    "a"."normal_balance",
    "sum"("l"."debit") AS "total_debit",
    "sum"("l"."credit") AS "total_credit",
    "sum"(("l"."debit" - "l"."credit")) AS "net_debit",
    "sum"(
        CASE
            WHEN ("a"."normal_balance" = 'debit'::"public"."balance_side") THEN ("l"."debit" - "l"."credit")
            ELSE ("l"."credit" - "l"."debit")
        END) AS "net_natural"
   FROM (("public"."journal_lines" "l"
     JOIN "public"."journal_entries" "e" ON ((("e"."id" = "l"."entry_id") AND ("e"."status" = 'posted'::"public"."entry_status"))))
     JOIN "public"."accounts" "a" ON (("a"."code" = "l"."account_code")))
  GROUP BY "e"."period_month", "l"."account_code", "a"."name", "a"."account_type", "a"."subtype", "a"."normal_balance";


--
-- Name: v_journal_entries; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW "public"."v_journal_entries" WITH ("security_invoker"='true') AS
 SELECT "e"."id",
    "e"."entry_number",
    "e"."entry_date",
    "e"."period_month",
    "e"."status",
    "e"."rule_code",
    "r"."category" AS "rule_category",
    "r"."trigger_name",
    "e"."description",
    "e"."notes",
    "e"."audit_link",
    COALESCE("t"."total_debit", (0)::numeric) AS "total_debit",
    COALESCE("t"."total_credit", (0)::numeric) AS "total_credit",
    COALESCE("t"."line_count", (0)::bigint) AS "line_count",
    (COALESCE("t"."total_debit", (0)::numeric) = COALESCE("t"."total_credit", (0)::numeric)) AS "is_balanced",
    "e"."reverses_entry_id",
    "orig"."entry_number" AS "reverses_entry_number",
    "rev"."id" AS "reversed_by_entry_id",
    "rev"."entry_number" AS "reversed_by_entry_number",
    ("rev"."id" IS NOT NULL) AS "is_reversed",
    "e"."source_system",
    "e"."source_table",
    "e"."source_record_id",
    "e"."external_ref",
    "e"."created_by",
    "e"."created_at",
    "e"."posted_by",
    "e"."posted_at"
   FROM (((("public"."journal_entries" "e"
     LEFT JOIN "public"."ledger_rules" "r" ON (("r"."rule_code" = "e"."rule_code")))
     LEFT JOIN ( SELECT "journal_lines"."entry_id",
            "sum"("journal_lines"."debit") AS "total_debit",
            "sum"("journal_lines"."credit") AS "total_credit",
            "count"(*) AS "line_count"
           FROM "public"."journal_lines"
          GROUP BY "journal_lines"."entry_id") "t" ON (("t"."entry_id" = "e"."id")))
     LEFT JOIN "public"."journal_entries" "orig" ON (("orig"."id" = "e"."reverses_entry_id")))
     LEFT JOIN "public"."journal_entries" "rev" ON ((("rev"."reverses_entry_id" = "e"."id") AND ("rev"."status" = 'posted'::"public"."entry_status"))));


--
-- Name: v_period_overview; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW "public"."v_period_overview" WITH ("security_invoker"='true') AS
 WITH "months" AS (
         SELECT "accounting_periods"."period_month"
           FROM "public"."accounting_periods"
        UNION
         SELECT ("date_trunc"('month'::"text", ("ledger_posting_requests"."accounting_date")::timestamp with time zone))::"date" AS "date_trunc"
           FROM "public"."ledger_posting_requests"
        UNION
         SELECT "journal_entries"."period_month"
           FROM "public"."journal_entries"
          WHERE ("journal_entries"."status" = 'posted'::"public"."entry_status")
        )
 SELECT "m"."period_month",
    COALESCE("p"."status", 'not_open'::"text") AS "status",
    "p"."closed_at",
    "p"."closed_by",
    "p"."notes",
    ( SELECT "count"(*) AS "count"
           FROM "public"."journal_entries" "e"
          WHERE (("e"."period_month" = "m"."period_month") AND ("e"."status" = 'posted'::"public"."entry_status"))) AS "posted_count",
    ( SELECT "count"(*) AS "count"
           FROM "public"."ledger_posting_requests" "r"
          WHERE (("r"."accounting_date" >= "m"."period_month") AND ("r"."accounting_date" < ("m"."period_month" + '1 mon'::interval)) AND ("r"."status" = 'pending'::"text"))) AS "pending_count",
    ( SELECT "count"(*) AS "count"
           FROM "public"."journal_entries" "e"
          WHERE (("e"."period_month" = "m"."period_month") AND ("e"."status" = 'posted'::"public"."entry_status") AND ("e"."posted_at" > "p"."closed_at"))) AS "adjustments_after_close"
   FROM ("months" "m"
     LEFT JOIN "public"."accounting_periods" "p" USING ("period_month"));


--
-- Name: v_rule_conformance; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW "public"."v_rule_conformance" WITH ("security_invoker"='true') AS
 SELECT "e"."id" AS "entry_id",
    "e"."entry_number",
    "e"."entry_date",
    "e"."rule_code",
    "l"."line_no",
    "l"."account_code",
    "s"."side",
    (EXISTS ( SELECT 1
           FROM ("public"."ledger_rule_lines" "rl"
             LEFT JOIN "public"."account_selector_members" "m" ON (("m"."selector" = "rl"."account_selector")))
          WHERE (("rl"."rule_code" = "e"."rule_code") AND ("rl"."side" = "s"."side") AND (("rl"."account_code" = "l"."account_code") OR ("m"."account_code" = "l"."account_code"))))) AS "matches_rule"
   FROM (("public"."journal_entries" "e"
     JOIN "public"."journal_lines" "l" ON (("l"."entry_id" = "e"."id")))
     CROSS JOIN LATERAL ( SELECT (
                CASE
                    WHEN (("l"."debit" <> (0)::numeric) <> ("e"."reverses_entry_id" IS NOT NULL)) THEN 'debit'::"text"
                    ELSE 'credit'::"text"
                END)::"public"."balance_side" AS "side") "s")
  WHERE (("e"."rule_code" IS NOT NULL) AND ("e"."status" = 'posted'::"public"."entry_status"));


--
-- Name: v_t_chart; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW "public"."v_t_chart" AS
SELECT
    NULL::"text" AS "rule_code",
    NULL::"public"."rule_category" AS "category",
    NULL::integer AS "sort_order",
    NULL::"text" AS "trigger_name",
    NULL::"text" AS "debit_accounts",
    NULL::"text" AS "credit_accounts",
    NULL::boolean AS "reversible",
    NULL::"text" AS "airtable_sources",
    NULL::"text" AS "when_to_post",
    NULL::"text" AS "fin_notes",
    NULL::"text" AS "dev_notes",
    NULL::"text" AS "audit_trail",
    NULL::boolean AS "active";


--
-- Name: v_trial_balance; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW "public"."v_trial_balance" WITH ("security_invoker"='true') AS
 SELECT "a"."code" AS "account_number",
    "a"."name" AS "account_name",
    "a"."account_type",
    "a"."subtype" AS "account_subtype",
    "a"."normal_balance",
    COALESCE("sum"("l"."debit"), (0)::numeric) AS "total_debit",
    COALESCE("sum"("l"."credit"), (0)::numeric) AS "total_credit",
    COALESCE("sum"(
        CASE
            WHEN ("a"."normal_balance" = 'debit'::"public"."balance_side") THEN ("l"."debit" - "l"."credit")
            ELSE ("l"."credit" - "l"."debit")
        END), (0)::numeric) AS "balance"
   FROM ("public"."accounts" "a"
     LEFT JOIN ("public"."journal_lines" "l"
     JOIN "public"."journal_entries" "e" ON ((("e"."id" = "l"."entry_id") AND ("e"."status" = 'posted'::"public"."entry_status")))) ON (("l"."account_code" = "a"."code")))
  GROUP BY "a"."code", "a"."name", "a"."account_type", "a"."subtype", "a"."normal_balance";


--
-- Name: payment_links; Type: TABLE; Schema: reconciliation_private; Owner: -
--

CREATE TABLE "reconciliation_private"."payment_links" (
    "journal_entry_id" "uuid" NOT NULL,
    "payment_record_id" "text" NOT NULL,
    CONSTRAINT "payment_links_payment_record_id_check" CHECK (("payment_record_id" ~ '^rec[A-Za-z0-9]{14}$'::"text"))
);


--
-- Name: airtable_repost_requests airtable_repost_requests_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."airtable_repost_requests"
    ADD CONSTRAINT "airtable_repost_requests_pkey" PRIMARY KEY ("id");


--
-- Name: amount_adjustment_writebacks amount_adjustment_writebacks_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."amount_adjustment_writebacks"
    ADD CONSTRAINT "amount_adjustment_writebacks_pkey" PRIMARY KEY ("source_table", "source_record_id");


--
-- Name: inventory_bill_costs inventory_bill_costs_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_bill_costs"
    ADD CONSTRAINT "inventory_bill_costs_pkey" PRIMARY KEY ("invoice_record_id", "line_record_id");


--
-- Name: inventory_commitments inventory_commitments_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_commitments"
    ADD CONSTRAINT "inventory_commitments_pkey" PRIMARY KEY ("po_record_id");


--
-- Name: inventory_count_adjustments inventory_count_adjustments_journal_id_key; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_count_adjustments"
    ADD CONSTRAINT "inventory_count_adjustments_journal_id_key" UNIQUE ("journal_id");


--
-- Name: inventory_count_adjustments inventory_count_adjustments_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_count_adjustments"
    ADD CONSTRAINT "inventory_count_adjustments_pkey" PRIMARY KEY ("line_record_id");


--
-- Name: inventory_customer_returns inventory_customer_returns_journal_id_key; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_customer_returns"
    ADD CONSTRAINT "inventory_customer_returns_journal_id_key" UNIQUE ("journal_id");


--
-- Name: inventory_customer_returns inventory_customer_returns_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_customer_returns"
    ADD CONSTRAINT "inventory_customer_returns_pkey" PRIMARY KEY ("return_mta_id");


--
-- Name: inventory_direct_returns inventory_direct_returns_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_direct_returns"
    ADD CONSTRAINT "inventory_direct_returns_pkey" PRIMARY KEY ("invoice_record_id", "line_record_id", "cancellation_id");


--
-- Name: inventory_movements inventory_movements_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_movements"
    ADD CONSTRAINT "inventory_movements_pkey" PRIMARY KEY ("line_record_id", "version");


--
-- Name: inventory_snapshots inventory_snapshots_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_snapshots"
    ADD CONSTRAINT "inventory_snapshots_pkey" PRIMARY KEY ("line_record_id");


--
-- Name: ledger_source_cancellations ledger_source_cancellations_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."ledger_source_cancellations"
    ADD CONSTRAINT "ledger_source_cancellations_pkey" PRIMARY KEY ("source_table", "source_record_id");


--
-- Name: opening_balance_batches opening_balance_batches_journal_id_key; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."opening_balance_batches"
    ADD CONSTRAINT "opening_balance_batches_journal_id_key" UNIQUE ("journal_id");


--
-- Name: opening_balance_batches opening_balance_batches_opening_date_key; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."opening_balance_batches"
    ADD CONSTRAINT "opening_balance_batches_opening_date_key" UNIQUE ("opening_date");


--
-- Name: opening_balance_batches opening_balance_batches_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."opening_balance_batches"
    ADD CONSTRAINT "opening_balance_batches_pkey" PRIMARY KEY ("id");


--
-- Name: opening_balance_lines opening_balance_lines_pkey; Type: CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."opening_balance_lines"
    ADD CONSTRAINT "opening_balance_lines_pkey" PRIMARY KEY ("batch_id", "line_key");


--
-- Name: account_selector_members account_selector_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."account_selector_members"
    ADD CONSTRAINT "account_selector_members_pkey" PRIMARY KEY ("selector", "account_code");


--
-- Name: account_selectors account_selectors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."account_selectors"
    ADD CONSTRAINT "account_selectors_pkey" PRIMARY KEY ("selector");


--
-- Name: accounting_periods accounting_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."accounting_periods"
    ADD CONSTRAINT "accounting_periods_pkey" PRIMARY KEY ("period_month");


--
-- Name: accounts accounts_airtable_record_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."accounts"
    ADD CONSTRAINT "accounts_airtable_record_id_key" UNIQUE ("airtable_record_id");


--
-- Name: accounts accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."accounts"
    ADD CONSTRAINT "accounts_pkey" PRIMARY KEY ("code");


--
-- Name: app_users app_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."app_users"
    ADD CONSTRAINT "app_users_pkey" PRIMARY KEY ("email");


--
-- Name: bank_reconciliations bank_reconciliations_account_code_statement_end_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."bank_reconciliations"
    ADD CONSTRAINT "bank_reconciliations_account_code_statement_end_key" UNIQUE ("account_code", "statement_end");


--
-- Name: bank_reconciliations bank_reconciliations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."bank_reconciliations"
    ADD CONSTRAINT "bank_reconciliations_pkey" PRIMARY KEY ("id");


--
-- Name: expense_maintenance_issues expense_maintenance_issues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."expense_maintenance_issues"
    ADD CONSTRAINT "expense_maintenance_issues_pkey" PRIMARY KEY ("id");


--
-- Name: journal_entries journal_entries_entry_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_entries"
    ADD CONSTRAINT "journal_entries_entry_number_key" UNIQUE ("entry_number");


--
-- Name: journal_entries journal_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_entries"
    ADD CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id");


--
-- Name: journal_lines journal_lines_entry_id_line_no_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_lines"
    ADD CONSTRAINT "journal_lines_entry_id_line_no_key" UNIQUE ("entry_id", "line_no");


--
-- Name: journal_lines journal_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_lines"
    ADD CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id");


--
-- Name: ledger_amount_reviews ledger_amount_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_amount_reviews"
    ADD CONSTRAINT "ledger_amount_reviews_pkey" PRIMARY KEY ("source_table", "source_record_id", "rule_code");


--
-- Name: ledger_daily_runs ledger_daily_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_daily_runs"
    ADD CONSTRAINT "ledger_daily_runs_pkey" PRIMARY KEY ("id");


--
-- Name: ledger_daily_runs ledger_daily_runs_run_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_daily_runs"
    ADD CONSTRAINT "ledger_daily_runs_run_key_key" UNIQUE ("run_key");


--
-- Name: ledger_period_history ledger_period_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_period_history"
    ADD CONSTRAINT "ledger_period_history_pkey" PRIMARY KEY ("id");


--
-- Name: ledger_posting_requests ledger_posting_requests_kind_source_table_source_record_id__key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_posting_requests"
    ADD CONSTRAINT "ledger_posting_requests_kind_source_table_source_record_id__key" UNIQUE ("kind", "source_table", "source_record_id", "event_type", "fingerprint");


--
-- Name: ledger_posting_requests ledger_posting_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_posting_requests"
    ADD CONSTRAINT "ledger_posting_requests_pkey" PRIMARY KEY ("id");


--
-- Name: ledger_rule_attempts ledger_rule_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_rule_attempts"
    ADD CONSTRAINT "ledger_rule_attempts_pkey" PRIMARY KEY ("id");


--
-- Name: ledger_rule_attempts ledger_rule_attempts_run_id_rule_code_source_table_source_r_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_rule_attempts"
    ADD CONSTRAINT "ledger_rule_attempts_run_id_rule_code_source_table_source_r_key" UNIQUE ("run_id", "rule_code", "source_table", "source_record_id");


--
-- Name: ledger_rule_lines ledger_rule_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_rule_lines"
    ADD CONSTRAINT "ledger_rule_lines_pkey" PRIMARY KEY ("id");


--
-- Name: ledger_rule_lines ledger_rule_lines_rule_code_side_line_order_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_rule_lines"
    ADD CONSTRAINT "ledger_rule_lines_rule_code_side_line_order_key" UNIQUE ("rule_code", "side", "line_order");


--
-- Name: ledger_rules ledger_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_rules"
    ADD CONSTRAINT "ledger_rules_pkey" PRIMARY KEY ("rule_code");


--
-- Name: payment_links payment_links_pkey; Type: CONSTRAINT; Schema: reconciliation_private; Owner: -
--

ALTER TABLE ONLY "reconciliation_private"."payment_links"
    ADD CONSTRAINT "payment_links_pkey" PRIMARY KEY ("journal_entry_id");


--
-- Name: airtable_repost_one_open_rule; Type: INDEX; Schema: ledger_private; Owner: -
--

CREATE UNIQUE INDEX "airtable_repost_one_open_rule" ON "ledger_private"."airtable_repost_requests" USING "btree" ("source_table", "source_record_id", "rule_code") WHERE ("finished_at" IS NULL);


--
-- Name: inventory_bill_costs_by_line; Type: INDEX; Schema: ledger_private; Owner: -
--

CREATE INDEX "inventory_bill_costs_by_line" ON "ledger_private"."inventory_bill_costs" USING "btree" ("line_record_id");


--
-- Name: account_selector_members_account_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "account_selector_members_account_idx" ON "public"."account_selector_members" USING "btree" ("account_code");


--
-- Name: bank_reconciliations_one_draft; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "bank_reconciliations_one_draft" ON "public"."bank_reconciliations" USING "btree" ("account_code") WHERE ("finished_at" IS NULL);


--
-- Name: bank_reconciliations_single_draft; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "bank_reconciliations_single_draft" ON "public"."bank_reconciliations" USING "btree" ((("finished_at" IS NULL))) WHERE ("finished_at" IS NULL);


--
-- Name: journal_entries_adjusts_entry_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_entries_adjusts_entry_id_idx" ON "public"."journal_entries" USING "btree" ("adjusts_entry_id") WHERE ("adjusts_entry_id" IS NOT NULL);


--
-- Name: journal_entries_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_entries_date_idx" ON "public"."journal_entries" USING "btree" ("entry_date");


--
-- Name: journal_entries_one_reversal_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "journal_entries_one_reversal_idx" ON "public"."journal_entries" USING "btree" ("reverses_entry_id") WHERE (("reverses_entry_id" IS NOT NULL) AND ("status" <> 'rejected'::"public"."entry_status"));


--
-- Name: journal_entries_period_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_entries_period_idx" ON "public"."journal_entries" USING "btree" ("period_month");


--
-- Name: journal_entries_rule_activity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_entries_rule_activity" ON "public"."journal_entries" USING "btree" ("rule_code", "posted_at" DESC, "entry_number" DESC) WHERE ("status" = 'posted'::"public"."entry_status");


--
-- Name: journal_entries_rule_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_entries_rule_idx" ON "public"."journal_entries" USING "btree" ("rule_code");


--
-- Name: journal_entries_source_uniq_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "journal_entries_source_uniq_idx" ON "public"."journal_entries" USING "btree" ("source_system", "source_table", "source_record_id", "rule_code", "source_entry_key", "posting_cycle") NULLS NOT DISTINCT WHERE (("source_record_id" IS NOT NULL) AND ("reverses_entry_id" IS NULL) AND ("status" <> 'rejected'::"public"."entry_status"));


--
-- Name: journal_entries_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_entries_status_idx" ON "public"."journal_entries" USING "btree" ("status");


--
-- Name: journal_lines_account_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_lines_account_idx" ON "public"."journal_lines" USING "btree" ("account_code");


--
-- Name: journal_lines_branch_entry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_lines_branch_entry_idx" ON "public"."journal_lines" USING "btree" ("branch", "entry_id");


--
-- Name: journal_lines_deposit_invoice_refs_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_lines_deposit_invoice_refs_idx" ON "public"."journal_lines" USING "gin" ("invoice_ref") WHERE ("account_code" = '221.100'::"text");


--
-- Name: journal_lines_offset_account_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "journal_lines_offset_account_idx" ON "public"."journal_lines" USING "btree" ("offset_account_code");


--
-- Name: journal_review_component; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "journal_review_component" ON "public"."journal_entries" USING "btree" ("posting_request_id", "rule_code", "source_entry_key") WHERE (("posting_request_id" IS NOT NULL) AND ("reverses_entry_id" IS NULL));


--
-- Name: journal_review_reversal; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "journal_review_reversal" ON "public"."journal_entries" USING "btree" ("posting_request_id", "reverses_entry_id") WHERE (("posting_request_id" IS NOT NULL) AND ("reverses_entry_id" IS NOT NULL));


--
-- Name: ledger_amount_reviews_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ledger_amount_reviews_recent" ON "public"."ledger_amount_reviews" USING "btree" ("updated_at" DESC, "source_table", "source_record_id", "rule_code");


--
-- Name: ledger_period_history_month; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ledger_period_history_month" ON "public"."ledger_period_history" USING "btree" ("period_month", "created_at" DESC);


--
-- Name: ledger_review_period_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ledger_review_period_status" ON "public"."ledger_posting_requests" USING "btree" ("accounting_date", "status", "created_at");


--
-- Name: ledger_review_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ledger_review_source" ON "public"."ledger_posting_requests" USING "btree" ("kind", "source_table", "source_record_id", "event_type", "created_at" DESC);


--
-- Name: ledger_rule_attempts_rule_activity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ledger_rule_attempts_rule_activity" ON "public"."ledger_rule_attempts" USING "btree" ("rule_code", "occurred_at" DESC);


--
-- Name: ledger_rule_lines_account_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ledger_rule_lines_account_idx" ON "public"."ledger_rule_lines" USING "btree" ("account_code");


--
-- Name: ledger_rule_lines_selector_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ledger_rule_lines_selector_idx" ON "public"."ledger_rule_lines" USING "btree" ("account_selector");


--
-- Name: ledger_rules_display_code_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ledger_rules_display_code_unique" ON "public"."ledger_rules" USING "btree" ("display_code") WHERE ("retired_at" IS NULL);


--
-- Name: v_t_chart _RETURN; Type: RULE; Schema: public; Owner: -
--

CREATE OR REPLACE VIEW "public"."v_t_chart" WITH ("security_invoker"='true') AS
 SELECT "r"."rule_code",
    "r"."category",
    "r"."sort_order",
    "r"."trigger_name",
    COALESCE("r"."debit_label", "string_agg"("rl"."label", ' • '::"text" ORDER BY "rl"."line_order") FILTER (WHERE ("rl"."side" = 'debit'::"public"."balance_side"))) AS "debit_accounts",
    COALESCE("r"."credit_label", "string_agg"("rl"."label", ' • '::"text" ORDER BY "rl"."line_order") FILTER (WHERE ("rl"."side" = 'credit'::"public"."balance_side"))) AS "credit_accounts",
    "r"."reversible",
    "r"."airtable_sources",
    "r"."when_to_post",
    "r"."fin_notes",
    "r"."dev_notes",
    "r"."audit_trail",
    "r"."active"
   FROM ("public"."ledger_rules" "r"
     LEFT JOIN "public"."ledger_rule_lines" "rl" ON (("rl"."rule_code" = "r"."rule_code")))
  GROUP BY "r"."rule_code";


--
-- Name: accounting_periods accounting_periods_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "accounting_periods_updated_at" BEFORE UPDATE ON "public"."accounting_periods" FOR EACH ROW EXECUTE FUNCTION "public"."tg_set_updated_at"();


--
-- Name: accounts accounts_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "accounts_updated_at" BEFORE UPDATE ON "public"."accounts" FOR EACH ROW EXECUTE FUNCTION "public"."tg_set_updated_at"();


--
-- Name: journal_entries journal_amount_adjustment_link; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "journal_amount_adjustment_link" BEFORE INSERT ON "public"."journal_entries" FOR EACH ROW WHEN ((("new"."reverses_entry_id" IS NULL) AND ("new"."source_entry_key" ~~ 'amount-adjustment:%'::"text"))) EXECUTE FUNCTION "ledger_private"."set_amount_adjustment_original"();


--
-- Name: journal_entries journal_entries_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "journal_entries_guard" BEFORE INSERT OR DELETE OR UPDATE ON "public"."journal_entries" FOR EACH ROW EXECUTE FUNCTION "public"."tg_journal_entries_guard"();


--
-- Name: journal_lines journal_lines_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "journal_lines_guard" BEFORE INSERT OR DELETE OR UPDATE ON "public"."journal_lines" FOR EACH ROW EXECUTE FUNCTION "public"."tg_journal_lines_guard"();


--
-- Name: journal_entries journal_reversal_display_fields; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "journal_reversal_display_fields" BEFORE INSERT ON "public"."journal_entries" FOR EACH ROW WHEN (("new"."reverses_entry_id" IS NOT NULL)) EXECUTE FUNCTION "ledger_private"."copy_reversal_display_fields"();


--
-- Name: ledger_period_history ledger_history_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "ledger_history_immutable" BEFORE DELETE OR UPDATE ON "public"."ledger_period_history" FOR EACH ROW EXECUTE FUNCTION "public"."tg_ledger_history_immutable"();


--
-- Name: ledger_rules ledger_rules_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "ledger_rules_updated_at" BEFORE UPDATE ON "public"."ledger_rules" FOR EACH ROW EXECUTE FUNCTION "public"."tg_set_updated_at"();


--
-- Name: journal_entries verify_vendor_rebate_receipt; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "verify_vendor_rebate_receipt" BEFORE UPDATE OF "status" ON "public"."journal_entries" FOR EACH ROW WHEN ((("new"."rule_code" = 'EXP-38'::"text") AND ("new"."reverses_entry_id" IS NULL) AND ("new"."adjusts_entry_id" IS NULL) AND ("new"."status" = ANY (ARRAY['posted'::"public"."entry_status", 'pending'::"public"."entry_status"])) AND ("old"."status" IS DISTINCT FROM "new"."status"))) EXECUTE FUNCTION "ledger_private"."verify_vendor_rebate_receipt"();


--
-- Name: inventory_bill_costs inventory_bill_costs_journal_id_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_bill_costs"
    ADD CONSTRAINT "inventory_bill_costs_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "public"."journal_entries"("id") ON DELETE CASCADE;


--
-- Name: inventory_count_adjustments inventory_count_adjustments_journal_id_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_count_adjustments"
    ADD CONSTRAINT "inventory_count_adjustments_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "public"."journal_entries"("id") ON DELETE CASCADE;


--
-- Name: inventory_customer_returns inventory_customer_returns_journal_id_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_customer_returns"
    ADD CONSTRAINT "inventory_customer_returns_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "public"."journal_entries"("id") ON DELETE CASCADE;


--
-- Name: inventory_direct_returns inventory_direct_returns_invoice_record_id_line_record_id_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_direct_returns"
    ADD CONSTRAINT "inventory_direct_returns_invoice_record_id_line_record_id_fkey" FOREIGN KEY ("invoice_record_id", "line_record_id") REFERENCES "ledger_private"."inventory_bill_costs"("invoice_record_id", "line_record_id") ON DELETE CASCADE;


--
-- Name: inventory_direct_returns inventory_direct_returns_journal_id_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_direct_returns"
    ADD CONSTRAINT "inventory_direct_returns_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "public"."journal_entries"("id") ON DELETE CASCADE;


--
-- Name: inventory_movements inventory_movements_journal_id_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_movements"
    ADD CONSTRAINT "inventory_movements_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "public"."journal_entries"("id") ON DELETE CASCADE;


--
-- Name: inventory_movements inventory_movements_line_record_id_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."inventory_movements"
    ADD CONSTRAINT "inventory_movements_line_record_id_fkey" FOREIGN KEY ("line_record_id") REFERENCES "ledger_private"."inventory_snapshots"("line_record_id") ON DELETE CASCADE;


--
-- Name: opening_balance_batches opening_balance_batches_journal_id_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."opening_balance_batches"
    ADD CONSTRAINT "opening_balance_batches_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "public"."journal_entries"("id") ON DELETE RESTRICT;


--
-- Name: opening_balance_lines opening_balance_lines_account_code_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."opening_balance_lines"
    ADD CONSTRAINT "opening_balance_lines_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "public"."accounts"("code");


--
-- Name: opening_balance_lines opening_balance_lines_batch_id_fkey; Type: FK CONSTRAINT; Schema: ledger_private; Owner: -
--

ALTER TABLE ONLY "ledger_private"."opening_balance_lines"
    ADD CONSTRAINT "opening_balance_lines_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "ledger_private"."opening_balance_batches"("id") ON DELETE CASCADE;


--
-- Name: account_selector_members account_selector_members_account_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."account_selector_members"
    ADD CONSTRAINT "account_selector_members_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "public"."accounts"("code") ON UPDATE CASCADE;


--
-- Name: account_selector_members account_selector_members_selector_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."account_selector_members"
    ADD CONSTRAINT "account_selector_members_selector_fkey" FOREIGN KEY ("selector") REFERENCES "public"."account_selectors"("selector") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: bank_reconciliations bank_reconciliations_account_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."bank_reconciliations"
    ADD CONSTRAINT "bank_reconciliations_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "public"."accounts"("code") ON UPDATE CASCADE;


--
-- Name: journal_entries journal_entries_adjusts_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_entries"
    ADD CONSTRAINT "journal_entries_adjusts_entry_id_fkey" FOREIGN KEY ("adjusts_entry_id") REFERENCES "public"."journal_entries"("id");


--
-- Name: journal_entries journal_entries_posting_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_entries"
    ADD CONSTRAINT "journal_entries_posting_request_id_fkey" FOREIGN KEY ("posting_request_id") REFERENCES "public"."ledger_posting_requests"("id");


--
-- Name: journal_entries journal_entries_reverses_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_entries"
    ADD CONSTRAINT "journal_entries_reverses_entry_id_fkey" FOREIGN KEY ("reverses_entry_id") REFERENCES "public"."journal_entries"("id");


--
-- Name: journal_entries journal_entries_rule_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_entries"
    ADD CONSTRAINT "journal_entries_rule_code_fkey" FOREIGN KEY ("rule_code") REFERENCES "public"."ledger_rules"("rule_code") ON UPDATE CASCADE;


--
-- Name: journal_lines journal_lines_account_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_lines"
    ADD CONSTRAINT "journal_lines_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "public"."accounts"("code") ON UPDATE CASCADE;


--
-- Name: journal_lines journal_lines_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_lines"
    ADD CONSTRAINT "journal_lines_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE CASCADE;


--
-- Name: journal_lines journal_lines_offset_account_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."journal_lines"
    ADD CONSTRAINT "journal_lines_offset_account_code_fkey" FOREIGN KEY ("offset_account_code") REFERENCES "public"."accounts"("code") ON UPDATE CASCADE;


--
-- Name: ledger_period_history ledger_period_history_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_period_history"
    ADD CONSTRAINT "ledger_period_history_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."ledger_posting_requests"("id");


--
-- Name: ledger_rule_attempts ledger_rule_attempts_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_rule_attempts"
    ADD CONSTRAINT "ledger_rule_attempts_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."ledger_daily_runs"("id") ON DELETE CASCADE;


--
-- Name: ledger_rule_lines ledger_rule_lines_account_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_rule_lines"
    ADD CONSTRAINT "ledger_rule_lines_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "public"."accounts"("code") ON UPDATE CASCADE;


--
-- Name: ledger_rule_lines ledger_rule_lines_account_selector_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_rule_lines"
    ADD CONSTRAINT "ledger_rule_lines_account_selector_fkey" FOREIGN KEY ("account_selector") REFERENCES "public"."account_selectors"("selector") ON UPDATE CASCADE;


--
-- Name: ledger_rule_lines ledger_rule_lines_rule_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."ledger_rule_lines"
    ADD CONSTRAINT "ledger_rule_lines_rule_code_fkey" FOREIGN KEY ("rule_code") REFERENCES "public"."ledger_rules"("rule_code") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: payment_links payment_links_journal_entry_id_fkey; Type: FK CONSTRAINT; Schema: reconciliation_private; Owner: -
--

ALTER TABLE ONLY "reconciliation_private"."payment_links"
    ADD CONSTRAINT "payment_links_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE CASCADE;


--
-- Name: inventory_bill_costs; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."inventory_bill_costs" ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_commitments; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."inventory_commitments" ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_count_adjustments; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."inventory_count_adjustments" ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_customer_returns; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."inventory_customer_returns" ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_direct_returns; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."inventory_direct_returns" ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_movements; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."inventory_movements" ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_snapshots; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."inventory_snapshots" ENABLE ROW LEVEL SECURITY;

--
-- Name: ledger_source_cancellations; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."ledger_source_cancellations" ENABLE ROW LEVEL SECURITY;

--
-- Name: opening_balance_batches; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."opening_balance_batches" ENABLE ROW LEVEL SECURITY;

--
-- Name: opening_balance_lines; Type: ROW SECURITY; Schema: ledger_private; Owner: -
--

ALTER TABLE "ledger_private"."opening_balance_lines" ENABLE ROW LEVEL SECURITY;

--
-- Name: account_selector_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."account_selector_members" ENABLE ROW LEVEL SECURITY;

--
-- Name: account_selectors; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."account_selectors" ENABLE ROW LEVEL SECURITY;

--
-- Name: accounting_periods; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."accounting_periods" ENABLE ROW LEVEL SECURITY;

--
-- Name: accounts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."accounts" ENABLE ROW LEVEL SECURITY;

--
-- Name: account_selector_members admin delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin delete" ON "public"."account_selector_members" FOR DELETE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: ledger_rule_lines admin delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin delete" ON "public"."ledger_rule_lines" FOR DELETE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: account_selector_members admin insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin insert" ON "public"."account_selector_members" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: account_selectors admin insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin insert" ON "public"."account_selectors" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: accounts admin insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin insert" ON "public"."accounts" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: ledger_rule_lines admin insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin insert" ON "public"."ledger_rule_lines" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: ledger_rules admin insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin insert" ON "public"."ledger_rules" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: account_selectors admin update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin update" ON "public"."account_selectors" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text")) WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: accounts admin update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin update" ON "public"."accounts" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text")) WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: ledger_rule_lines admin update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin update" ON "public"."ledger_rule_lines" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text")) WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: ledger_rules admin update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "admin update" ON "public"."ledger_rules" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text")) WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = 'admin'::"text"));


--
-- Name: account_selector_members app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."account_selector_members" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: account_selectors app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."account_selectors" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: accounting_periods app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."accounting_periods" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: accounts app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."accounts" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: journal_entries app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."journal_entries" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: journal_lines app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."journal_lines" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: ledger_amount_reviews app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."ledger_amount_reviews" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: ledger_period_history app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."ledger_period_history" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: ledger_posting_requests app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."ledger_posting_requests" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: ledger_rule_attempts app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."ledger_rule_attempts" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: ledger_rule_lines app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."ledger_rule_lines" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: ledger_rules app users read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "app users read" ON "public"."ledger_rules" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: app_users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."app_users" ENABLE ROW LEVEL SECURITY;

--
-- Name: bank_reconciliations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."bank_reconciliations" ENABLE ROW LEVEL SECURITY;

--
-- Name: expense_maintenance_issues; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."expense_maintenance_issues" ENABLE ROW LEVEL SECURITY;

--
-- Name: journal_entries finance delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "finance delete" ON "public"."journal_entries" FOR DELETE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = ANY (ARRAY['finance'::"text", 'admin'::"text"])));


--
-- Name: journal_lines finance delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "finance delete" ON "public"."journal_lines" FOR DELETE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = ANY (ARRAY['finance'::"text", 'admin'::"text"])));


--
-- Name: journal_entries finance insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "finance insert" ON "public"."journal_entries" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = ANY (ARRAY['finance'::"text", 'admin'::"text"])));


--
-- Name: journal_lines finance insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "finance insert" ON "public"."journal_lines" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = ANY (ARRAY['finance'::"text", 'admin'::"text"])));


--
-- Name: journal_entries finance update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "finance update" ON "public"."journal_entries" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = ANY (ARRAY['finance'::"text", 'admin'::"text"]))) WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = ANY (ARRAY['finance'::"text", 'admin'::"text"])));


--
-- Name: journal_lines finance update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "finance update" ON "public"."journal_lines" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") = ANY (ARRAY['finance'::"text", 'admin'::"text"]))) WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") = ANY (ARRAY['finance'::"text", 'admin'::"text"])));


--
-- Name: expense_maintenance_issues finance users edit expense issue notes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "finance users edit expense issue notes" ON "public"."expense_maintenance_issues" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL)) WITH CHECK ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: expense_maintenance_issues finance users read expense issues; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "finance users read expense issues" ON "public"."expense_maintenance_issues" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: journal_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."journal_entries" ENABLE ROW LEVEL SECURITY;

--
-- Name: journal_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."journal_lines" ENABLE ROW LEVEL SECURITY;

--
-- Name: ledger_amount_reviews; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."ledger_amount_reviews" ENABLE ROW LEVEL SECURITY;

--
-- Name: ledger_daily_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."ledger_daily_runs" ENABLE ROW LEVEL SECURITY;

--
-- Name: ledger_period_history; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."ledger_period_history" ENABLE ROW LEVEL SECURITY;

--
-- Name: ledger_posting_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."ledger_posting_requests" ENABLE ROW LEVEL SECURITY;

--
-- Name: ledger_rule_attempts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."ledger_rule_attempts" ENABLE ROW LEVEL SECURITY;

--
-- Name: ledger_rule_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."ledger_rule_lines" ENABLE ROW LEVEL SECURITY;

--
-- Name: ledger_rules; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."ledger_rules" ENABLE ROW LEVEL SECURITY;

--
-- Name: bank_reconciliations reconciliation_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "reconciliation_read" ON "public"."bank_reconciliations" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: app_users users read own row; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "users read own row" ON "public"."app_users" FOR SELECT TO "authenticated" USING (("email" = ( SELECT "lower"(("auth"."jwt"() ->> 'email'::"text")) AS "lower")));


--
-- Name: payment_links; Type: ROW SECURITY; Schema: reconciliation_private; Owner: -
--

ALTER TABLE "reconciliation_private"."payment_links" ENABLE ROW LEVEL SECURITY;

--
-- Name: payment_links reconciliation_payment_links_read; Type: POLICY; Schema: reconciliation_private; Owner: -
--

CREATE POLICY "reconciliation_payment_links_read" ON "reconciliation_private"."payment_links" FOR SELECT TO "authenticated" USING ((( SELECT "public"."current_app_role"() AS "current_app_role") IS NOT NULL));


--
-- Name: SCHEMA "ledger_private"; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA "ledger_private" TO "service_role";


--
-- Name: SCHEMA "public"; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";


--
-- Name: SCHEMA "reconciliation_private"; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA "reconciliation_private" TO "authenticated";
GRANT USAGE ON SCHEMA "reconciliation_private" TO "service_role";


--
-- Name: FUNCTION "copy_reversal_display_fields"(); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."copy_reversal_display_fields"() FROM PUBLIC;


--
-- Name: TABLE "journal_entries"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."journal_entries" TO "service_role";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."journal_entries" TO "authenticated";


--
-- Name: FUNCTION "current_airtable_journals"("p_table" "text", "p_record" "text"); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."current_airtable_journals"("p_table" "text", "p_record" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "ledger_private"."current_airtable_journals"("p_table" "text", "p_record" "text") TO "service_role";


--
-- Name: FUNCTION "dispatch_daily_ledger"("p_now" timestamp with time zone); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."dispatch_daily_ledger"("p_now" timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION "dispatch_inventory_commitments"("p_now" timestamp with time zone); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."dispatch_inventory_commitments"("p_now" timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION "dispatch_ordinary_daily_ledger"("p_now" timestamp with time zone); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."dispatch_ordinary_daily_ledger"("p_now" timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION "enqueue_airtable_reposts"("p_table" "text", "p_record" "text"); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."enqueue_airtable_reposts"("p_table" "text", "p_record" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "ledger_private"."enqueue_airtable_reposts"("p_table" "text", "p_record" "text") TO "service_role";


--
-- Name: FUNCTION "finish_airtable_repost"("p_table" "text", "p_record" "text", "p_cycle" "uuid"); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."finish_airtable_repost"("p_table" "text", "p_record" "text", "p_cycle" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "ledger_private"."finish_airtable_repost"("p_table" "text", "p_record" "text", "p_cycle" "uuid") TO "service_role";


--
-- Name: FUNCTION "keeps_daily_run_lock"("p_key" "text", "p_state" "jsonb", "p_locked_until" timestamp with time zone, "p_now" timestamp with time zone); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."keeps_daily_run_lock"("p_key" "text", "p_state" "jsonb", "p_locked_until" timestamp with time zone, "p_now" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "ledger_private"."keeps_daily_run_lock"("p_key" "text", "p_state" "jsonb", "p_locked_until" timestamp with time zone, "p_now" timestamp with time zone) TO "service_role";


--
-- Name: FUNCTION "post_opening_balance_batch"("p_batch_id" "uuid"); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."post_opening_balance_batch"("p_batch_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "ledger_private"."post_opening_balance_batch"("p_batch_id" "uuid") TO "service_role";


--
-- Name: FUNCTION "set_amount_adjustment_original"(); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."set_amount_adjustment_original"() FROM PUBLIC;


--
-- Name: FUNCTION "stage_opening_balance_line"("p_opening_date" "date", "p_line_key" "text", "p_account_code" "text", "p_side" "text", "p_amount" numeric, "p_notes" "text", "p_audit_link" "text", "p_source_record_id" "text"); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."stage_opening_balance_line"("p_opening_date" "date", "p_line_key" "text", "p_account_code" "text", "p_side" "text", "p_amount" numeric, "p_notes" "text", "p_audit_link" "text", "p_source_record_id" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "ledger_private"."stage_opening_balance_line"("p_opening_date" "date", "p_line_key" "text", "p_account_code" "text", "p_side" "text", "p_amount" numeric, "p_notes" "text", "p_audit_link" "text", "p_source_record_id" "text") TO "service_role";


--
-- Name: FUNCTION "verify_vendor_rebate_receipt"(); Type: ACL; Schema: ledger_private; Owner: -
--

REVOKE ALL ON FUNCTION "ledger_private"."verify_vendor_rebate_receipt"() FROM PUBLIC;


--
-- Name: FUNCTION "append_expense_issue_note"("issue_id" "text", "note_text" "text"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."append_expense_issue_note"("issue_id" "text", "note_text" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."append_expense_issue_note"("issue_id" "text", "note_text" "text") TO "service_role";
GRANT ALL ON FUNCTION "public"."append_expense_issue_note"("issue_id" "text", "note_text" "text") TO "authenticated";


--
-- Name: FUNCTION "change_bank_reconciliation"("p_action" "text", "p_account" "text", "p_id" "uuid", "p_start" "date", "p_end" "date", "p_opening" bigint, "p_ending" bigint, "p_line" "text", "p_confirmed" boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."change_bank_reconciliation"("p_action" "text", "p_account" "text", "p_id" "uuid", "p_start" "date", "p_end" "date", "p_opening" bigint, "p_ending" bigint, "p_line" "text", "p_confirmed" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."change_bank_reconciliation"("p_action" "text", "p_account" "text", "p_id" "uuid", "p_start" "date", "p_end" "date", "p_opening" bigint, "p_ending" bigint, "p_line" "text", "p_confirmed" boolean) TO "service_role";
GRANT ALL ON FUNCTION "public"."change_bank_reconciliation"("p_action" "text", "p_account" "text", "p_id" "uuid", "p_start" "date", "p_end" "date", "p_opening" bigint, "p_ending" bigint, "p_line" "text", "p_confirmed" boolean) TO "authenticated";


--
-- Name: FUNCTION "count_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_account_type" "text", "p_category" "text", "p_min" numeric, "p_max" numeric, "p_branch" "text", "p_include_pending" boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."count_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_account_type" "text", "p_category" "text", "p_min" numeric, "p_max" numeric, "p_branch" "text", "p_include_pending" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."count_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_account_type" "text", "p_category" "text", "p_min" numeric, "p_max" numeric, "p_branch" "text", "p_include_pending" boolean) TO "service_role";
GRANT ALL ON FUNCTION "public"."count_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_account_type" "text", "p_category" "text", "p_min" numeric, "p_max" numeric, "p_branch" "text", "p_include_pending" boolean) TO "authenticated";


--
-- Name: FUNCTION "create_journal_entry"("p_entry" "jsonb", "p_lines" "jsonb", "p_post" boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."create_journal_entry"("p_entry" "jsonb", "p_lines" "jsonb", "p_post" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_journal_entry"("p_entry" "jsonb", "p_lines" "jsonb", "p_post" boolean) TO "service_role";
GRANT ALL ON FUNCTION "public"."create_journal_entry"("p_entry" "jsonb", "p_lines" "jsonb", "p_post" boolean) TO "authenticated";


--
-- Name: FUNCTION "current_app_role"(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."current_app_role"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."current_app_role"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."current_app_role"() TO "service_role";


--
-- Name: TABLE "accounts"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."accounts" TO "service_role";
GRANT SELECT,INSERT,UPDATE ON TABLE "public"."accounts" TO "authenticated";


--
-- Name: TABLE "journal_lines"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."journal_lines" TO "service_role";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."journal_lines" TO "authenticated";


--
-- Name: TABLE "ledger_rules"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."ledger_rules" TO "service_role";
GRANT SELECT,INSERT,UPDATE ON TABLE "public"."ledger_rules" TO "authenticated";


--
-- Name: TABLE "v_ledger_reviewable"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."v_ledger_reviewable" TO "service_role";
GRANT SELECT ON TABLE "public"."v_ledger_reviewable" TO "authenticated";


--
-- Name: FUNCTION "filter_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_account_type" "text", "p_category" "text", "p_min" numeric, "p_max" numeric, "p_skip" bigint, "p_take" integer, "p_branch" "text", "p_include_pending" boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."filter_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_account_type" "text", "p_category" "text", "p_min" numeric, "p_max" numeric, "p_skip" bigint, "p_take" integer, "p_branch" "text", "p_include_pending" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."filter_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_account_type" "text", "p_category" "text", "p_min" numeric, "p_max" numeric, "p_skip" bigint, "p_take" integer, "p_branch" "text", "p_include_pending" boolean) TO "service_role";
GRANT ALL ON FUNCTION "public"."filter_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_account_type" "text", "p_category" "text", "p_min" numeric, "p_max" numeric, "p_skip" bigint, "p_take" integer, "p_branch" "text", "p_include_pending" boolean) TO "authenticated";


--
-- Name: FUNCTION "get_account_activity_filtered"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text", "p_query" "text", "p_month" "text", "p_offset" "text", "p_side" "text", "p_after_date" "date", "p_after_entry" bigint, "p_after_line" integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."get_account_activity_filtered"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text", "p_query" "text", "p_month" "text", "p_offset" "text", "p_side" "text", "p_after_date" "date", "p_after_entry" bigint, "p_after_line" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_account_activity_filtered"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text", "p_query" "text", "p_month" "text", "p_offset" "text", "p_side" "text", "p_after_date" "date", "p_after_entry" bigint, "p_after_line" integer) TO "service_role";
GRANT ALL ON FUNCTION "public"."get_account_activity_filtered"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text", "p_query" "text", "p_month" "text", "p_offset" "text", "p_side" "text", "p_after_date" "date", "p_after_entry" bigint, "p_after_line" integer) TO "authenticated";


--
-- Name: FUNCTION "get_account_activity_page"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text", "p_page" integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."get_account_activity_page"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text", "p_page" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_account_activity_page"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text", "p_page" integer) TO "service_role";
GRANT ALL ON FUNCTION "public"."get_account_activity_page"("p_account" "text", "p_from" "date", "p_to" "date", "p_branch" "text", "p_page" integer) TO "authenticated";


--
-- Name: FUNCTION "get_ledger_rule_journals"("p_rule" "text", "p_from" "date", "p_to" "date", "p_page" integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."get_ledger_rule_journals"("p_rule" "text", "p_from" "date", "p_to" "date", "p_page" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_ledger_rule_journals"("p_rule" "text", "p_from" "date", "p_to" "date", "p_page" integer) TO "service_role";
GRANT ALL ON FUNCTION "public"."get_ledger_rule_journals"("p_rule" "text", "p_from" "date", "p_to" "date", "p_page" integer) TO "authenticated";


--
-- Name: FUNCTION "get_ledger_rule_progress"("p_from" "date", "p_to" "date", "p_query" "text", "p_category" "text", "p_implementation" "text", "p_enabled" "text", "p_rule" "text", "p_page" integer, "p_size" integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."get_ledger_rule_progress"("p_from" "date", "p_to" "date", "p_query" "text", "p_category" "text", "p_implementation" "text", "p_enabled" "text", "p_rule" "text", "p_page" integer, "p_size" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_ledger_rule_progress"("p_from" "date", "p_to" "date", "p_query" "text", "p_category" "text", "p_implementation" "text", "p_enabled" "text", "p_rule" "text", "p_page" integer, "p_size" integer) TO "service_role";
GRANT ALL ON FUNCTION "public"."get_ledger_rule_progress"("p_from" "date", "p_to" "date", "p_query" "text", "p_category" "text", "p_implementation" "text", "p_enabled" "text", "p_rule" "text", "p_page" integer, "p_size" integer) TO "authenticated";


--
-- Name: FUNCTION "get_sidebar_rule_attempts"("p_rule" "text", "p_from" "date", "p_to" "date", "p_query" "text", "p_month" "text", "p_outcome" "text", "p_after_at" timestamp with time zone, "p_after_id" "uuid"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."get_sidebar_rule_attempts"("p_rule" "text", "p_from" "date", "p_to" "date", "p_query" "text", "p_month" "text", "p_outcome" "text", "p_after_at" timestamp with time zone, "p_after_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_sidebar_rule_attempts"("p_rule" "text", "p_from" "date", "p_to" "date", "p_query" "text", "p_month" "text", "p_outcome" "text", "p_after_at" timestamp with time zone, "p_after_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."get_sidebar_rule_attempts"("p_rule" "text", "p_from" "date", "p_to" "date", "p_query" "text", "p_month" "text", "p_outcome" "text", "p_after_at" timestamp with time zone, "p_after_id" "uuid") TO "authenticated";


--
-- Name: FUNCTION "get_sidebar_rule_journals"("p_rule" "text", "p_from" "date", "p_to" "date", "p_query" "text", "p_month" "text", "p_account" "text", "p_side" "text", "p_after_at" timestamp with time zone, "p_after_entry" bigint); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."get_sidebar_rule_journals"("p_rule" "text", "p_from" "date", "p_to" "date", "p_query" "text", "p_month" "text", "p_account" "text", "p_side" "text", "p_after_at" timestamp with time zone, "p_after_entry" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_sidebar_rule_journals"("p_rule" "text", "p_from" "date", "p_to" "date", "p_query" "text", "p_month" "text", "p_account" "text", "p_side" "text", "p_after_at" timestamp with time zone, "p_after_entry" bigint) TO "service_role";
GRANT ALL ON FUNCTION "public"."get_sidebar_rule_journals"("p_rule" "text", "p_from" "date", "p_to" "date", "p_query" "text", "p_month" "text", "p_account" "text", "p_side" "text", "p_after_at" timestamp with time zone, "p_after_entry" bigint) TO "authenticated";


--
-- Name: FUNCTION "get_trial_balance"("p_as_of" "date", "p_from" "date", "p_branch" "text"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."get_trial_balance"("p_as_of" "date", "p_from" "date", "p_branch" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_trial_balance"("p_as_of" "date", "p_from" "date", "p_branch" "text") TO "service_role";
GRANT ALL ON FUNCTION "public"."get_trial_balance"("p_as_of" "date", "p_from" "date", "p_branch" "text") TO "authenticated";


--
-- Name: FUNCTION "get_trial_balances"("p_as_of" "date"[], "p_from" "date"[], "p_branch" "text"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."get_trial_balances"("p_as_of" "date"[], "p_from" "date"[], "p_branch" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_trial_balances"("p_as_of" "date"[], "p_from" "date"[], "p_branch" "text") TO "service_role";
GRANT ALL ON FUNCTION "public"."get_trial_balances"("p_as_of" "date"[], "p_from" "date"[], "p_branch" "text") TO "authenticated";


--
-- Name: FUNCTION "post_journal_entry"("p_entry_id" "uuid"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."post_journal_entry"("p_entry_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."post_journal_entry"("p_entry_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."post_journal_entry"("p_entry_id" "uuid") TO "authenticated";


--
-- Name: FUNCTION "reconciliation_account_summaries"("p_as_of" "date"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."reconciliation_account_summaries"("p_as_of" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reconciliation_account_summaries"("p_as_of" "date") TO "service_role";
GRANT ALL ON FUNCTION "public"."reconciliation_account_summaries"("p_as_of" "date") TO "authenticated";


--
-- Name: FUNCTION "reconciliation_activity"("p_id" "uuid"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."reconciliation_activity"("p_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reconciliation_activity"("p_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."reconciliation_activity"("p_id" "uuid") TO "authenticated";


--
-- Name: FUNCTION "reconciliation_draft"("p_account" "text"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."reconciliation_draft"("p_account" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reconciliation_draft"("p_account" "text") TO "service_role";
GRANT ALL ON FUNCTION "public"."reconciliation_draft"("p_account" "text") TO "authenticated";


--
-- Name: FUNCTION "reconciliation_overview"("p_as_of" "date", "p_account" "text", "p_offset" integer, "p_limit" integer, "p_include_overview" boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."reconciliation_overview"("p_as_of" "date", "p_account" "text", "p_offset" integer, "p_limit" integer, "p_include_overview" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reconciliation_overview"("p_as_of" "date", "p_account" "text", "p_offset" integer, "p_limit" integer, "p_include_overview" boolean) TO "service_role";
GRANT ALL ON FUNCTION "public"."reconciliation_overview"("p_as_of" "date", "p_account" "text", "p_offset" integer, "p_limit" integer, "p_include_overview" boolean) TO "authenticated";


--
-- Name: FUNCTION "reconciliation_preview"("p_account" "text"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."reconciliation_preview"("p_account" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reconciliation_preview"("p_account" "text") TO "service_role";
GRANT ALL ON FUNCTION "public"."reconciliation_preview"("p_account" "text") TO "authenticated";


--
-- Name: FUNCTION "reverse_journal_entry"("p_entry_id" "uuid", "p_reversal_date" "date", "p_reason" "text"); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."reverse_journal_entry"("p_entry_id" "uuid", "p_reversal_date" "date", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reverse_journal_entry"("p_entry_id" "uuid", "p_reversal_date" "date", "p_reason" "text") TO "service_role";
GRANT ALL ON FUNCTION "public"."reverse_journal_entry"("p_entry_id" "uuid", "p_reversal_date" "date", "p_reason" "text") TO "authenticated";


--
-- Name: TABLE "v_ledger"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."v_ledger" TO "service_role";
GRANT SELECT ON TABLE "public"."v_ledger" TO "authenticated";


--
-- Name: FUNCTION "search_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_skip" bigint, "p_take" integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."search_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_skip" bigint, "p_take" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."search_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_skip" bigint, "p_take" integer) TO "service_role";
GRANT ALL ON FUNCTION "public"."search_ledger"("p_from" "date", "p_to" "date", "p_query" "text", "p_account" "text", "p_offset" "text", "p_side" "text", "p_skip" bigint, "p_take" integer) TO "authenticated";


--
-- Name: FUNCTION "tg_journal_entries_guard"(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION "public"."tg_journal_entries_guard"() TO "service_role";


--
-- Name: FUNCTION "tg_journal_lines_guard"(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION "public"."tg_journal_lines_guard"() TO "service_role";


--
-- Name: FUNCTION "tg_ledger_history_immutable"(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION "public"."tg_ledger_history_immutable"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."tg_ledger_history_immutable"() TO "service_role";


--
-- Name: FUNCTION "tg_set_updated_at"(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION "public"."tg_set_updated_at"() TO "service_role";


--
-- Name: TABLE "bank_reconciliations"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."bank_reconciliations" TO "service_role";
GRANT SELECT ON TABLE "public"."bank_reconciliations" TO "authenticated";


--
-- Name: FUNCTION "activity"("p_session" "public"."bank_reconciliations"); Type: ACL; Schema: reconciliation_private; Owner: -
--

REVOKE ALL ON FUNCTION "reconciliation_private"."activity"("p_session" "public"."bank_reconciliations") FROM PUBLIC;
GRANT ALL ON FUNCTION "reconciliation_private"."activity"("p_session" "public"."bank_reconciliations") TO "authenticated";


--
-- Name: FUNCTION "adjustment_group_debit"("p_original" "uuid", "p_account" "text", "p_debit" boolean); Type: ACL; Schema: reconciliation_private; Owner: -
--

REVOKE ALL ON FUNCTION "reconciliation_private"."adjustment_group_debit"("p_original" "uuid", "p_account" "text", "p_debit" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "reconciliation_private"."adjustment_group_debit"("p_original" "uuid", "p_account" "text", "p_debit" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "reconciliation_private"."adjustment_group_debit"("p_original" "uuid", "p_account" "text", "p_debit" boolean) TO "service_role";


--
-- Name: FUNCTION "change"("p_action" "text", "p_account" "text", "p_id" "uuid", "p_start" "date", "p_end" "date", "p_opening" bigint, "p_ending" bigint, "p_line" "text", "p_confirmed" boolean); Type: ACL; Schema: reconciliation_private; Owner: -
--

REVOKE ALL ON FUNCTION "reconciliation_private"."change"("p_action" "text", "p_account" "text", "p_id" "uuid", "p_start" "date", "p_end" "date", "p_opening" bigint, "p_ending" bigint, "p_line" "text", "p_confirmed" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "reconciliation_private"."change"("p_action" "text", "p_account" "text", "p_id" "uuid", "p_start" "date", "p_end" "date", "p_opening" bigint, "p_ending" bigint, "p_line" "text", "p_confirmed" boolean) TO "authenticated";


--
-- Name: FUNCTION "grouped_activity"("p_session" "public"."bank_reconciliations"); Type: ACL; Schema: reconciliation_private; Owner: -
--

REVOKE ALL ON FUNCTION "reconciliation_private"."grouped_activity"("p_session" "public"."bank_reconciliations") FROM PUBLIC;
GRANT ALL ON FUNCTION "reconciliation_private"."grouped_activity"("p_session" "public"."bank_reconciliations") TO "authenticated";


--
-- Name: FUNCTION "payment_group"("p_table" "text", "p_record" "text", "p_reversal" boolean, "p_source_date" "date", "p_entry_date" "date", "p_cycle" "uuid", "p_account" "text", "p_debit" boolean, "p_line" bigint); Type: ACL; Schema: reconciliation_private; Owner: -
--

REVOKE ALL ON FUNCTION "reconciliation_private"."payment_group"("p_table" "text", "p_record" "text", "p_reversal" boolean, "p_source_date" "date", "p_entry_date" "date", "p_cycle" "uuid", "p_account" "text", "p_debit" boolean, "p_line" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "reconciliation_private"."payment_group"("p_table" "text", "p_record" "text", "p_reversal" boolean, "p_source_date" "date", "p_entry_date" "date", "p_cycle" "uuid", "p_account" "text", "p_debit" boolean, "p_line" bigint) TO "authenticated";


--
-- Name: TABLE "airtable_repost_requests"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE "ledger_private"."airtable_repost_requests" TO "service_role";


--
-- Name: TABLE "amount_adjustment_writebacks"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE "ledger_private"."amount_adjustment_writebacks" TO "service_role";


--
-- Name: TABLE "inventory_bill_costs"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT ON TABLE "ledger_private"."inventory_bill_costs" TO "service_role";


--
-- Name: TABLE "inventory_commitments"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT ON TABLE "ledger_private"."inventory_commitments" TO "service_role";


--
-- Name: TABLE "inventory_count_adjustments"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT ON TABLE "ledger_private"."inventory_count_adjustments" TO "service_role";


--
-- Name: TABLE "inventory_customer_returns"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT ON TABLE "ledger_private"."inventory_customer_returns" TO "service_role";


--
-- Name: TABLE "inventory_direct_returns"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT ON TABLE "ledger_private"."inventory_direct_returns" TO "service_role";


--
-- Name: TABLE "inventory_movements"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT ON TABLE "ledger_private"."inventory_movements" TO "service_role";


--
-- Name: TABLE "inventory_snapshots"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE "ledger_private"."inventory_snapshots" TO "service_role";


--
-- Name: TABLE "ledger_source_cancellations"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT,INSERT ON TABLE "ledger_private"."ledger_source_cancellations" TO "service_role";


--
-- Name: TABLE "opening_balance_batches"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT ON TABLE "ledger_private"."opening_balance_batches" TO "service_role";


--
-- Name: TABLE "opening_balance_lines"; Type: ACL; Schema: ledger_private; Owner: -
--

GRANT SELECT ON TABLE "ledger_private"."opening_balance_lines" TO "service_role";


--
-- Name: TABLE "account_selector_members"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."account_selector_members" TO "service_role";
GRANT SELECT,INSERT,DELETE ON TABLE "public"."account_selector_members" TO "authenticated";


--
-- Name: TABLE "account_selectors"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."account_selectors" TO "service_role";
GRANT SELECT,INSERT,UPDATE ON TABLE "public"."account_selectors" TO "authenticated";


--
-- Name: TABLE "accounting_periods"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."accounting_periods" TO "service_role";
GRANT SELECT ON TABLE "public"."accounting_periods" TO "authenticated";


--
-- Name: TABLE "app_users"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."app_users" TO "service_role";
GRANT SELECT ON TABLE "public"."app_users" TO "authenticated";


--
-- Name: TABLE "expense_maintenance_issues"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."expense_maintenance_issues" TO "service_role";
GRANT SELECT ON TABLE "public"."expense_maintenance_issues" TO "authenticated";


--
-- Name: COLUMN "expense_maintenance_issues"."notes"; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE("notes") ON TABLE "public"."expense_maintenance_issues" TO "authenticated";


--
-- Name: COLUMN "expense_maintenance_issues"."resolved"; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE("resolved") ON TABLE "public"."expense_maintenance_issues" TO "authenticated";


--
-- Name: SEQUENCE "journal_entries_entry_number_seq"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE "public"."journal_entries_entry_number_seq" TO "service_role";


--
-- Name: SEQUENCE "journal_lines_id_seq"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE "public"."journal_lines_id_seq" TO "service_role";


--
-- Name: TABLE "ledger_amount_reviews"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."ledger_amount_reviews" TO "service_role";
GRANT SELECT ON TABLE "public"."ledger_amount_reviews" TO "authenticated";


--
-- Name: TABLE "ledger_daily_runs"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."ledger_daily_runs" TO "service_role";


--
-- Name: TABLE "ledger_period_history"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."ledger_period_history" TO "service_role";
GRANT SELECT ON TABLE "public"."ledger_period_history" TO "authenticated";


--
-- Name: TABLE "ledger_posting_requests"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."ledger_posting_requests" TO "service_role";
GRANT SELECT ON TABLE "public"."ledger_posting_requests" TO "authenticated";


--
-- Name: TABLE "ledger_rule_attempts"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."ledger_rule_attempts" TO "service_role";
GRANT SELECT ON TABLE "public"."ledger_rule_attempts" TO "authenticated";


--
-- Name: TABLE "ledger_rule_lines"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."ledger_rule_lines" TO "service_role";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."ledger_rule_lines" TO "authenticated";


--
-- Name: SEQUENCE "ledger_rule_lines_id_seq"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE "public"."ledger_rule_lines_id_seq" TO "service_role";


--
-- Name: TABLE "v_account_monthly_activity"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."v_account_monthly_activity" TO "service_role";
GRANT SELECT ON TABLE "public"."v_account_monthly_activity" TO "authenticated";


--
-- Name: TABLE "v_journal_entries"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."v_journal_entries" TO "service_role";
GRANT SELECT ON TABLE "public"."v_journal_entries" TO "authenticated";


--
-- Name: TABLE "v_period_overview"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."v_period_overview" TO "service_role";
GRANT SELECT ON TABLE "public"."v_period_overview" TO "authenticated";


--
-- Name: TABLE "v_rule_conformance"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."v_rule_conformance" TO "service_role";
GRANT SELECT ON TABLE "public"."v_rule_conformance" TO "authenticated";


--
-- Name: TABLE "v_t_chart"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."v_t_chart" TO "service_role";
GRANT SELECT ON TABLE "public"."v_t_chart" TO "authenticated";


--
-- Name: TABLE "v_trial_balance"; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE "public"."v_trial_balance" TO "service_role";
GRANT SELECT ON TABLE "public"."v_trial_balance" TO "authenticated";


--
-- Name: TABLE "payment_links"; Type: ACL; Schema: reconciliation_private; Owner: -
--

GRANT SELECT ON TABLE "reconciliation_private"."payment_links" TO "authenticated";
GRANT INSERT ON TABLE "reconciliation_private"."payment_links" TO "service_role";


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--



--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";


--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--



--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--



--
-- PostgreSQL database dump complete
--
