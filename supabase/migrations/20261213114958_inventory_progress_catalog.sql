-- Inventory appears in the existing Progress list and uses the same journal/attempt totals.
do $migration$
declare
  definition text;
  prior text := $value$p_category not in ('','expense','payment','invoice_entry','other')$value$;
  updated text := $value$p_category not in ('','expense','payment','invoice_entry','inventory','other')$value$;
begin
  definition := pg_get_functiondef('public.get_ledger_rule_progress(date,date,text,text,text,text,text,integer,integer)'::regprocedure);
  if strpos(definition, updated) = 0 then
    if strpos(definition, prior) = 0 then raise exception 'Unrecognized Progress category filter'; end if;
    execute replace(definition, prior, updated);
  end if;
end
$migration$;

-- The rule drawer must link OPS activity to the owning base.
do $migration$
declare
  definition text;
  prior text := $value$'https://airtable.com/app0Q1UMEdUeWl538/' || a.source_table$value$;
  updated text := $value$'https://airtable.com/' ||
          case when a.source_table in ('tbluu8xLl2sH5K6Bl','tblWJa1fBZ5N3Gr2R')
            then 'appHRH3XsxSDnNc6u/' else 'app0Q1UMEdUeWl538/' end || a.source_table$value$;
begin
  definition := pg_get_functiondef('public.get_sidebar_rule_attempts(text,date,date,text,text,text,timestamptz,uuid)'::regprocedure);
  if strpos(definition, updated) = 0 then
    if strpos(definition, prior) = 0 then raise exception 'Unrecognized Progress attempt link'; end if;
    execute replace(definition, prior, updated);
  end if;
end
$migration$;
