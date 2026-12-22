# Category enablement

`public.ledger_rules.enabled` controls new journals. The writer checks it inside the posting
transaction; the worker also checks it before discovery. The separate `active` field is a label.

## Current configuration

Operating Expense rows 2/3 share a reviewed 37-account hardcoded allowlist. Dedicated payroll,
bank-fee, depreciation, income-tax and deferred bad-debt accounts are excluded. COGS 004.010
is also excluded. The FIN checkbox is a review aid and is never queried by the worker.

- The reviewed set has 84 rules. It includes 29 Expense, 11 Invoice Entry, 19 Payment,
  17 Inventory, one Manual and seven Other rules.
- EXP-37 handles qualifying 004.011 rebate credits. INV-08 excludes these credits.
- STK-09A opens a return PO, STK-09B clears it on completion and STK-09C reverses
  an open return on cancellation. The old STK-09 stays retired.
- STK-11, STK-12A and STK-12B still require approval. Enabling them allows review requests.
  See the [inventory T-chart](../knowledge-base/inventory-t-chart.md) for the account pairs.
- Six superseded native Expense/Invoice posting automations are OFF. Reversal stays ON.
- Production runs the 11 PM Chicago dispatcher; develop keeps the same jobs disabled and has no production writer secrets.
  Full and single-record sync use the same webhook. See [environments](../knowledge-base/environments.md).

Disabling rejects a new packet atomically, including a mixed packet with another enabled category.
Exact replays and dedicated reversals remain available. A newly disabled category is skipped on
resume, even if its candidate IDs were captured earlier. Enable it and start a new run to rediscover.
A switch does not cancel an already running transaction.

`test:true` does not consult operational switches; shipping reads posted deposit availability. Use explicit
categoryCodes to preview a selected scope. The test still enforces source/category filters and
accounting-date bounds; it cannot confirm database account postability or open periods.

The current catalog migrations update Expense/Invoice Entry controls and the reordered Payment
category metadata. The seed retains catalog cleanup defaults. The hosted operational selection is captured in
`supabase/operations/enable-fully-implemented.sql` and must be reapplied after reseeding. Migration replay does not
delete journals. Retired referenced rules remain disabled for historical reversal. Raw debit/credit labels match the reviewed workbook; structured
account associations remain available for conformance.

See the [webhook contract](../supabase/functions/ledger-daily/README.md) for source selection,
date overrides, lock/resume and writeback. Checks include `finalized-catalog.test.mjs`, the
worker/handler tests and `sh supabase/tests/check-payment-posting.sh`, which uses a disposable
local database only.

The earlier finalization readback verified 37 current Expense/Invoice definitions, 27 enabled and eight
obsolete/black rows absent. Payment/Other switches were unchanged. Financial counts remained
132 journal headers and 264 lines. `ledger-daily` version 15 was downloaded and all 27 runtime
files matched the repo; invalid authentication returned 401. No hosted posting or reversal test
was run in this finalization. The default 30-day window and explicit date/source overrides remain.

### Shipped item sales tax

TAX-01 runs during the existing nightly ledger-mta-sales scan, outside invoice discovery.
FIN MTAs own the source IDs. The worker uses Shipped Out Date, Ordered or Delivered status,
one Illinois, Wisconsin or Minnesota state link, and nonzero signed MTA Sales Tax Amount.
It reads the item branch separately from the state. Billing, payment and exemption labels
do not override the signed source amount. Returns swap the debit and credit.
Full and deposit billing defer tax in 212.900. Shipping releases only pretax deposit revenue.
An eligible MTA debits 212.900 and credits the state payable. State bills and payments keep
their existing accounts. Review unmatched deferred balances by transaction.

Only a finished scan can publish tax. A unique item key and serialized publishing protect
against duplicate scans. The posted amount is the change in the rounded state-month sum,
in ship-date and item-ID order within each new batch. A zero-cent item retains its source
for rounding without creating an empty journal. Closed dates wait for reopening. Check
ledger_private.shipped_tax_sources where issue is not null for closed, changed, missing
or reversed items. Review source changes before replacing any posted data. The link is
stored on the journal. FIN MTAs have no Ledger References field.
