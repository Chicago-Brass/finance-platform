-- Read-only ledger progress contract check. Run using the database owner.
DO $check$
BEGIN
    IF to_regclass('public.ledger_daily_runs') IS NULL
       OR to_regclass('public.ledger_rule_attempts') IS NULL
       OR to_regprocedure('public.get_ledger_rule_progress(date,date,text,text,text,text,text,integer,integer)') IS NULL
       OR to_regprocedure('public.get_ledger_rule_journals(text,date,date,integer)') IS NULL THEN
        RAISE EXCEPTION 'Ledger progress schema is incomplete';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_class
        WHERE oid IN ('public.ledger_daily_runs'::regclass, 'public.ledger_rule_attempts'::regclass)
          AND NOT relrowsecurity
    ) OR has_table_privilege('anon', 'public.ledger_daily_runs', 'SELECT')
       OR has_table_privilege('anon', 'public.ledger_rule_attempts', 'SELECT')
       OR has_table_privilege('authenticated', 'public.ledger_daily_runs', 'SELECT')
       OR has_table_privilege('authenticated', 'public.ledger_rule_attempts', 'INSERT,UPDATE,DELETE')
       OR NOT has_table_privilege('service_role', 'public.ledger_daily_runs', 'INSERT')
       OR NOT has_table_privilege('service_role', 'public.ledger_rule_attempts', 'INSERT') THEN
        RAISE EXCEPTION 'Ledger progress permissions do not match the writer and dashboard contract';
    END IF;
END
$check$;
