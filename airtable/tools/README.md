# Airtable ledger tools

Run these from the dashboard repository root with Node 24 or later. Inject `AIRTABLE_API` from
the operator's secret store for read-only scripts. Write modes in the replay tools target hosted
develop and require its own `DEVELOP_SUPABASE_URL` and `DEVELOP_SUPABASE_SECRET_KEY`.

- `read-inventory-airtable.mjs` collects FIN and OPS evidence into a private directory.
- `replay-inventory.mjs`, `replay-inventory-settlements.mjs`, and `sync-inventory-stock.mjs`
  test purchase flows, settlements, and stock quantities.
- `replay-customer-returns.mjs` and `replay-inventory-counts.mjs` test returns and adjustments.
- `inspect-ledger-sync.mjs` checks the current posting rules against source records.

See [inventory posting](../../supabase/functions/ledger-inventory/README.md) for the replay
arguments and [environments](../../knowledge-base/environments.md) for target ownership.
