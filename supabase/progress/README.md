# Ledger progress storage

- `public.ledger_daily_runs` stores run keys, checkpoints and leases for the daily and inventory
  workers. The write path uses the service role.
- `public.ledger_rule_attempts` stores one outcome per run, rule, source table and source record.
  Retries update the same attempt. The inventory worker records attempts in the posting transaction.
- `public.ledger_rules` owns the stable rule code and display catalog. The read RPCs join catalog,
  attempts and posted journals for the dashboard.

The fresh schema includes both tables, constraints, RLS, the progress RPCs and their privileges.
Existing projects retain the incremental progress migrations. Run
`psql -X -v ON_ERROR_STOP=1 -f supabase/progress/verify.sql` to check the contract on a target.
For count semantics and dashboard access, see [Rule progress](../../docs/rule-progress.md).
