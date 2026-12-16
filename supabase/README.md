# Supabase ledger

The dashboard repository owns ledger database definitions, the reference catalog, posting
functions and progress storage. [Airtable](../airtable/README.md) owns source records and native
triggers. [Environments](../knowledge-base/environments.md) defines live targets and credentials.

| Folder | Purpose |
| --- | --- |
| [Bootstrap](bootstrap) | One schema migration and a reference catalog for a fresh Supabase project |
| [Migrations](migrations) | Incremental and historical SQL for existing environments |
| [Functions](functions) | Daily sync, inventory, posting, reversals and period review |
| [Progress](progress) | Run checkpoints, rule attempts, dashboard queries and a verification check |
| [Operations](operations) | Explicit, environment-specific ledger operations |
| [Tests](tests) | Disposable database and posting regressions |

## Fresh project

Supply a database connection through the usual libpq environment or a service definition.
Provision the Supabase project and its platform roles first. The schema migration expects the
platform's `auth` functions. The production dispatch functions use `pg_net` and Vault. Install
their platform extensions before enabling dispatch. Schedule jobs and runtime credentials are
provisioned separately.

```sh
psql -X -v ON_ERROR_STOP=1 --single-transaction \
  -f supabase/bootstrap/20261214094603_ledger_baseline.sql \
  -f supabase/bootstrap/reference-catalog.sql \
  -f supabase/migrations/20261214094935_link_prepaid_asset_to_fin.sql \
  -f supabase/migrations/20261214102310_align_ledger_report_filters.sql \
  -f supabase/migrations/20261215153500_search_displayed_ledger_numbers.sql \
  -f supabase/migrations/20261215161000_account_activity_entry_relations.sql \
  -f supabase/progress/verify.sql
```

The command above restores the initial snapshot. Before enabling workers, review every
later migration in timestamp order, skipping the four already listed. Apply the maintenance,
period, inventory and rule catalog updates for the target. Keep production cron schedules
and writeback credentials out of development. Check that the current catalog contains
EXP-37, EXP-38 and PAY-33 and that STK-01 tracks shipment releases. The two December 16
catalog migrations align rule descriptions and account mappings. The separate legacy
`seed.sql` is exercised by the disposable test runner and should never be replayed on a
hosted ledger.

The migration checks that the ledger is empty. The catalog contains accounts, selectors,
posting rules and account mappings. Financial entries, app users and progress history start
empty. Add approved users, open the accounting periods needed for the target, and configure
the target's secrets before running a write workflow.

## Existing environments

Production and develop have pre-existing migration history with some environment-specific
version numbers. Deploy schema changes as reviewed incremental SQL and verify the resulting
objects and catalog. The fresh-project baseline represents a dated production snapshot, with
managed platform objects and environment-specific scheduling excluded. Keep the older migration
files available for audit and upgrade work. A fresh project restored from this baseline starts
with later migrations only.

Deploy a named function through the Supabase API from this directory's repository root, using
the function's checked-in JWT setting.

```sh
supabase functions deploy ledger-daily --project-ref "$LEDGER_PROJECT_REF" --use-api
```

Use the same reviewed source bundle in both environments and verify function versions and live
read-only behavior after release. Deployment updates runtime code. Airtable native action
configuration, rule enablement and production scheduling each have their own live state.
