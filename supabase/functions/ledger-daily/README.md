# Ledger sync webhook

`ledger-daily` is the authenticated, scheduler-neutral discovery endpoint in DUAL ENTRY. It reads
Airtable, evaluates named category functions and calls the shared generic journal writer. The
writer receives final signed account pairs; it does not categorize or allocate amounts.

Endpoint: `https://inzobaubbikyiekcfarj.supabase.co/functions/v1/ledger-daily`

Send POST JSON with `Content-Type: application/json` and `x-ledger-secret` set to the existing
Dual Ledger Webhook Secret. Server credentials remain `AIRTABLE_PAT`, `SUPABASE_DB_URL` and
`LEDGER_WEBHOOK_SECRET`. Invalid secrets return 401. No new secret or scheduler is required.
Production now uses a private pg_cron dispatcher at 11 PM America/Chicago, with continuation
ticks until its checkpoint completes. Manual callers still use this same endpoint. Develop is
unscheduled and has no FIN writer credentials. See [environments](../../../knowledge-base/environments.md).

Authenticated ledger requests arriving outside Oregon are forwarded once to the same project's
`us-west-2` runtime, beside its database. Existing webhook URLs, bodies and secrets remain valid.
Callers can avoid that extra hop with `x-region: us-west-2`, or
`?forceFunctionRegion=us-west-2`. Posting, reversal and discovery share this routing; the global
lock and source transactions still execute once. A lost forwarding response is not automatically
retried. Retry the same payload and run key, as with other uncertain webhook responses.

## Current category controls

Expense and Invoice Entry enable their fully implemented rules: 22 Expense and eight Invoice
Entry. Two working partials and five red deferred rules are disabled. Three black rules are
excluded from the registry. Five replaced Invoice Entry rules are also removed from discovery.
Unreferenced obsolete/black catalog rows are deleted; referenced historical rules are retained
inactive/disabled so their journals and reversals remain valid.

Sixteen fully implemented Payment rules are enabled. Two blocked loan categories remain disabled. Payment black rows 20-33 are excluded. See
[Payment mappings](../../../docs/ledger-payment-category-matrix.md). Other rules remain disabled.
The six replaced native Expense/Invoice Entry posting automations are OFF; reversal remains ON.
MAN-01 separately posts approved Direct Journal Entries as one parent journal with all linked
Journal Lines. It uses Date Approved and parent Branch, writes Posted Entry on success and reverses
through Cancel Entry. Ordinary invoice-linked T-Charts skip manual-owned invoices and whole
payments. See [manual journals](../../../docs/manual-journals.md).
Production scheduling is active; its definition migrations never enable a job on develop. Shipping uses the current Shipping Records, Transactions and MTAs tables. Its deposit cap is
rechecked atomically against the deposit invoice amount less net posted releases before posting.
Discovery skips shipments with no linked transaction or items and sorts eligible records by Ship Out Date.
Shipments with multiple linked transactions or eligible deposit invoices require a source correction.

`ledger_rules.enabled` is checked before normal discovery and again inside the posting transaction.
`active` remains a descriptive label. Exact journal replay and dedicated reversal still work when
a category is disabled. See [category enablement](../../../docs/category-enablement.md).

Operating Expense invoice and payment rules share the operating-account allowlist in
`rules/expense-accounts.ts`. The FIN Operating Expense Account Triggers checkbox is a review aid,
not a runtime dependency. Dedicated Expense categories stay outside this allowlist.

Grouped EXP-04 (stored EXP-15) splits gross product bills between COGS and Freight In
without changing total AP. Use Invoices.Freight from Lines first. Use the PO freight rollup
only when a single PO has one linked bill and its total matches the gross bill.
EXP-05 settles the actual payment as before.

Payment routing uses FIN `Payment Record Type`: `Regular Payment` for ordinary postings,
`CC Batch Payment` for PAY-09, `Return Payment` for PAY-12 and `Repayment` for PAY-30.
Blank or unknown types do not post. The old return and repayment checkboxes are not used by this
worker. Linked payments qualifying discount lines must be Regular Payment. Cashback is owned by its
Regular Payment and uses that payment's amount and date.
PAY-12 negates the signed return Payment Amount; ordinary payments and repayments retain it.

## Requests

| Parameter | Behavior |
| --- | --- |
| `test` | Default false. True means no-write preview; shipping also reads previously posted shipment releases. |
| `dryRun` | Default true. False permits posting. A normal dry run still saves run checkpoints. |
| `rules` | Optional nonempty array of up to 60 grouped display codes, such as `EXP-01` or `EXP-02`. Resolves through the current database catalog. Normal runs apply enabled switches. |
| `categoryCodes` | Existing option for permanent posting IDs. Do not combine with `rules`. Omit both to use all enabled categories. |
| `source` | Optional `{tableId, recordId}`. Restricts discovery and processing to that owning record. |
| `fromDate`, `toDate` | Optional inclusive YYYY-MM-DD date bounds. Missing bounds use their normal defaults. |
| `createdFrom` | Optional inclusive owning-record creation timestamp in ISO UTC. Omitted means no creation-date floor. New scheduled runs omit it. Legacy checkpoints keep their original scope. |
| `maxRecords` | Sources per invocation, default 25, range 1-50. |
| `runKey` | Optional stable run identity. Reuse only for the same source, dates, categories and mode. |
| `cursor` | Test-only continuation, supplied through `requestForResume`. |

A full sync omits `source`. A single-record sync uses the same rules, writer and global lock:

```json
{
  "dryRun": false,
  "rules": ["EXP-01"],
  "fromDate": "2026-01-01",
  "toDate": "2026-11-18",
  "source": {
    "tableId": "tbldQXuqNEp8G5pfs",
    "recordId": "<actual FIN Airtable record ID>"
  }
}
```

Omit `source` to migrate the entire selected rule/date range. `rules:["EXP-02"]` selects the
grouped Operating Expense Paid rule (permanent posting identity EXP-14), not the old EXP-02
card-purchase identity. A continuation preserves the grouped `rules` selection. These filters
do not bypass validation, enabled switches, periods, cancellation or duplicate protection.

Supported owners are Invoices, Payments, Invoice Lines, Shipping Record, Prepay Expenses Log,
Depreciation Table and Direct Journal Entries. Each category is evaluated only for its defined owner. An invoice request
will not implicitly post its linked payments or invoice lines; request those owners separately.
Single-record mode queries `RECORD_ID()` directly and lets the category handler read its linked
records. It never scans an entire related table merely to locate that named source.

Fresh requests with `createdFrom` query the owning table first. Scheduled rules with a direct accounting date use that table even without `createdFrom`.
The date, lifecycle and posted-rule filters run in Airtable before linked records are fetched.
Only returned owners' linked graphs are loaded. Unbounded manual discovery and already-started
related-query checkpoints retain their existing query order.

Within one targeted invocation, the owning source is refreshed between category evaluations,
while linked invoices, lines and accounts are reused. The linked graph is an invocation snapshot;
it is not cached across requests. Full-sync batches retain their normal full-cache invalidation.

Manual calls keep the last-30-UTC-calendar-days safety window by default. The scheduled dispatcher
explicitly sends `fromDate:"2026-11-17"` and its Chicago day as `toDate`, so the scheduled start
does not move forward. Existing checkpoints retain their original date scope. Accounting dates,
not Created Time, determine this range. Override it explicitly when reviewing an older record:

```json
{
  "test": true,
  "source": {
    "tableId": "tbldQXuqNEp8G5pfs",
    "recordId": "<actual FIN Airtable record ID>"
  },
  "fromDate": "2025-01-01",
  "toDate": "2025-12-31"
}
```

The override applies to direct queries, linked discovery and the final calculated date check.
`createdFrom` separately filters Airtable `CREATED_TIME()` on the owning source, not linked parents
or accounting dates. New scheduled runs omit it. Resumptions retain the scope of their checkpoint.
It does not bypass category filters, Sent/cancellation/reversal guards, duplicate protection,
account validation, or closed-period review. Full and manual calls are otherwise identical.

`test:true` does not consult database enablement or period/account state. Shipping alone reads
the posted balance of 221.100 for its linked deposit invoice using a read-only transaction. To preview just the
current enabled categories, supply their categoryCodes. It returns proposed source/rule/date,
accounts and signed amount. Test cursor data is validated against the original source and dates;
it cannot inject another record into a single-source preview.

## Lock, continuation and failure behavior

Every posting/dry-run invocation acquires the same global run lock, including single-record calls.
An active three-minute renewable lease blocks competing runs with HTTP 409. An unfinished full
sync keeps its checkpoint and blocks new runs. A record-specific Airtable Manual Post or a queued
repost yields once its lease is released or expires and can still resume with the same
`requestForResume`. Reusing a run key for different options is rejected. Completed keys remain completed.

An explicit `source` checks that record against the same business, date and lifecycle filters,
but does not trust its Airtable posting cache to exclude it. The database still deduplicates the
rule and writes back the complete source journal links. This permits a targeted retry after an
incomplete metadata save. Ordinary full runs keep their fast per-rule posting-cache exclusion.
Test previews do not inspect existing database journals, including for a targeted source.

The dashboard **Update Ledger** button runs the enabled rules for the same accounting window as
the nightly job. Set the existing production `LEDGER_WEBHOOK_SECRET` as a server-only app
environment variable. The button appears on the production reports header when configured.
`POST /api/ledger-update` requires an approved session and a same-origin request. It derives the
accounting window on the server and keeps the run key across batches. Dashboard run keys use
the dispatcher's scheduled prefix so production can resume the run if the dashboard closes.
**Refresh data** only reloads posted reports.

The Airtable marker excludes the current rule only. A source already posted by one rule can
still post through a different rule. Supabase checks history only for candidate table/record IDs
in each batch. Its unique source/rule/component index protects against duplicate journals even
when an Airtable marker is empty or stale.

The application budget is 90 seconds and 80 Airtable requests per invocation. Discovery snapshots
candidate IDs before writeback changes their filters. Sources are loaded in small batches and the
database checks existing source journals in bulk. One source's linked graph must fit an invocation.
For scheduled rules that query their owning table, discovery checks groups of rules
that share an owning table. An empty group skips its individual queries. A group with a match
continues through the normal per-rule queries. Manual scopes and stored checkpoints retain
their discovery behavior. Batches prefetch linked invoices and accounts. Missing links are still
validated per source, so one bad link does not fail its neighboring sources.

Use the Edge Function logs to search for `Ledger batch finished` by runKey. Each invocation logs
the checkpoint, source counts, skipped discovery queries and timings. `Ledger source failed` includes
the table, source ID, rule and failure stage. `Ledger writeback timing` reports the request count
and duration of the Airtable writeback transport. The webhook response exposes the same batch
timings. Posting time includes writeback, so those two measurements should not be added.

All 17 invoice-filtered Payment Amount routes across Expense, Invoice Entry and Payment use
`categories/payment-allocation.ts`. It allocates the current payment across all linked invoices
using Payment Proportion For Batch Allocation, then sums only the qualifying invoice allocations. For AP payments with credits applied to linked bills, settlement instead uses each bill's Invoice Amount To Pay and checks their combined net against Payment Amount. The separate AP credit rule records the credit application. A vendor credit included in a cash payment requires an application link to a bill in that payment.
Proportions must be finite and total 100%. Exact decimal weights, signed credit shares and stable
invoice-ID remainders conserve cents across disjoint filters. An invoice matching overlapping
rules still needs its filter ownership corrected; allocation alone does not make overlaps valid.
Payroll/allowance/tax line totals, vendor-credit amounts, statement payments and return/repayment
movements keep their documented source amounts. Reversals use stored lines, not a recalculation.
New journals also keep the source primary label, linked client and vendor names, and a
reference number. Payments use Reference Number. Other entries use Invoice ID (Short) when
there is one attributable invoice. Missing display data stays null, including when Airtable
lookups are unavailable. Reversals copy those fields, and replay ignores the new display values.

Existing journals are immutable; deployment does not rewrite historical amounts.

Each source stores its journal and reversal IDs in Airtable's `Ledger References` field. Existing
categories are not posted twice. New journals are recorded atomically, then the owning source's
unified field is written and read back. If a lost response is confirmed absent, only that
source's new unreferenced journals are rolled back. An uncertain read or partial write retains
journals and reports an unconfirmed outcome. Other sources continue; no prior journals are deleted.
Writeback allows up to three PATCH attempts, with independent verification before retrying the
same metadata. HTTP 429 waits 30 seconds; permanent permission/validation failures do not retry.
The time budget can stop retries early. Twelve request slots are reserved before posting, and
safe errors identify the failed operation, status, attempt and reason without raw response data.

Reversal uses the separate `ledger-reversal` endpoint with the same source format. It reverses all
stored journals for that owner, preserving accounts, signed amounts, references and branch. Native
scripts stamp a missing manual Reverse Date once before calling it. Disabled posting categories
remain reversible. Unchecking the checkbox does not restore or repost a reversed source.

## Implementation map

| File | Responsibility |
| --- | --- |
| `rules/expenses.ts`, `rules/invoice-entry.ts`, `rules/payments.ts` | Category filters and linked-record discovery |
| `rules/chart.ts` | Current row identity, filters, mappings and issues |
| `categories/expenses.js`, `categories/invoice-entry.js`, `categories/payments.js` | Named handlers and final calculations |
| `categories/index.ts`, `definitions.ts` | Source identity, fields and writer packets |
| `scope.ts`, `queries.ts` | Accounting-date bounds and lifecycle/duplicate exclusions |
| `airtable.ts` | Schema resolution, filtered reads, pacing and request budget |
| `../_shared/database-region.ts` | Authenticated routing beside the finance database |
| `runner.ts`, `store.ts`, `run-lock.ts` | Discovery, source processing, checkpoints and lock |
| `test-mode.ts` | No-write preview using the same runner and category handlers |
| `handler.ts`, `index.ts` | Authentication, request validation and runtime wiring |

See [Expense rules](../../../docs/expense-audit.md),
[Invoice Entry rules](../../../docs/invoice-entry-audit.md),
[reversal](../../../docs/ledger-reversal.md), and
[testing](../../../knowledge-base/testing.md). Category and boundary tests use synthetic inputs;
`sh supabase/tests/check-payment-posting.sh` uses a disposable loopback database only.

## Repost and consolidated references

FIN's Manual Post checkbox runs this webhook immediately for the source table and record.
Request Repost is available only on Invoices and Loan Records. It calls the same webhook with
`{ enqueueRepost: true, source: { tableId, recordId } }`. The webhook queues enabled rules whose
current journals all have posted reversals, with one open request per source and rule. The
production dispatcher processes requests after the normal daily sync. A request accepted after
11 PM Chicago time waits for the following daily sync. Repost retries reuse the queue UUID.

An explicit repost uses the same source, rule evaluation and posting service as a manual post.
Supply exactly one rule, one source, `dryRun:false`, and a UUID shared by `runKey` and `repostId`.
The current journals for that rule must already be reversed. The UUID makes a retry of that
operation idempotent. An explicit date range can still narrow the request. When omitted, the
source accounting date is used and normal period controls apply.

The replacement does not point to the old original or reversal. Both remain in Supabase.
Verified writeback lists the current journals for the source, so the replacement rule's old
links disappear. Other rules' current links remain. The old cancellation and reverse controls
clear only after writeback is verified. A newer cancellation stays in place.

All eight source tables use `Ledger References`. Discovery resolves the field ID to its current
name for Airtable formulas and matches the exact `main:<internal rule>` token in `postedKeys`.
A reversal keeps the original rule token and references the original journal ID. Production
rebuilds its own entries from Supabase and preserves entries for other environments. Staging
and develop remain read-only against shared FIN.

Enable `LEDGER_REPOST_ENABLED` only after verifying the reversal endpoint resolves the current
source journals. Production owns the queue execution and FIN writeback.
