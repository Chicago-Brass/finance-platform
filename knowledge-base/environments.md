# Finance environments

## Targets

| Use | Supabase branch | Project reference | Scheduling / Airtable |
| --- | --- | --- | --- |
| Production reporting and operational testing | main | `inzobaubbikyiekcfarj` | Daily 11 PM America/Chicago; all FIN automations target this project |
| Local development and isolated tests | develop (persistent) | `vaaykmqshkuunewjrxuy` | Five inactive cron definitions and no production FIN writeback credentials |

Production is in an approximately two-month testing period as of 17 November 2026. It is still
separate from development. Do not reset production as part of ordinary development checks.
Accounts, rules, selectors, users and migrations are configuration, not disposable journal data.
The authorized clean start removed test journals, lines, review/history/checkpoint data and test
period states; it retained the reference catalog and users and opened the current month.

Production: [Supabase](https://supabase.com/dashboard/project/inzobaubbikyiekcfarj) and
[finance app](https://finance-platform-iota-bice.vercel.app).
Develop: [Supabase](https://supabase.com/dashboard/project/vaaykmqshkuunewjrxuy).
Supabase branches and Git branches are separate; a Git feature branch does not select a database.
Develop stages separate data, not a different implementation. Apply code, schema and rule-catalog
changes to both Supabase branches and verify both; keep their journal data, Auth, credentials and
production scheduling separate.

Mirror the job names, schedules and private function calls from production in develop.
Keep all five jobs inactive there, including period close. When adding a job, schedule it
and set active to false in one transaction before commit. Check cron.job on both targets
after a release. Never copy Vault values or enable live dispatch on develop.

Both finance databases use Oregon (`us-west-2`). The daily, posting and reversal entrypoints
forward authenticated requests from other regions to the same project's Oregon runtime before
opening a transaction. Existing webhook URLs remain valid. `x-region: us-west-2` avoids the
forwarding hop. Recheck the shared `database-region.ts` constant if the databases move regions.
An unavailable pinned region returns an error; it must not retry a potentially completed posting.

## Local configuration

The gitignored `.env.development.local` contains the develop URL and its public publishable key.
The development config fails with a clear error when either is missing; it cannot silently use
production defaults. Restart the Next.js dev server after changing these public values.
Production builds retain their existing public configuration and Vercel overrides.

Backend tooling uses `DEVELOP_SUPABASE_URL` and `DEVELOP_SUPABASE_SECRET_KEY` in the shared,
gitignored scripts environment. Unprefixed `SUPABASE_URL`, `SUPABASE_SECRET_KEY` and
`LEDGER_WEBHOOK_SECRET` continue to identify production. Check the target before a write.
Never expose a secret/server key through `NEXT_PUBLIC_` or commit any credentials.

## Sign-in lifetime

Production and develop use Supabase Auth's native absolute session limit of seven days
(`sessions_timebox: 168` hours in the Management API Auth configuration). A token refresh does
not restart this clock. Users must sign in again after the session expires. Supabase checks the
limit when refreshing tokens; an already-issued access token can remain valid for up to the
existing one-hour JWT lifetime. Changing the limit does not immediately revoke existing tokens.
Keep both hosted Auth configurations aligned; Git merges and database migrations do not apply it.

See [Supabase session limits](https://supabase.com/docs/guides/auth/sessions).

Develop has its own Auth users, sessions and finance app memberships. The December 4, 2026 refresh
copied a point-in-time snapshot of production finance data, including journals, reconciliations
and the account, selector and rule catalogs. Develop kept its existing sign-ins and memberships.
Subsequent ledger writes are independent.

Do not add production `AIRTABLE_PAT` or `LEDGER_WEBHOOK_SECRET` to develop Edge secrets.
Develop currently has no custom Edge secrets and rejects sync with 503 before reading/writing FIN.
Use disposable fixtures for writeback tests, or explicitly configure a separate Airtable test base
before enabling a development writer. Production FIN metadata must contain production journal IDs.

## Production scheduling

Production rule enablement is recorded in the hosted rule catalog and mirrored in
`supabase/operations/enable-fully-implemented.sql`. Reapply the reviewed selection after a
catalog seed or migration that changes enablement. Reversal remains available for stored originals.

The Schedule and OPS native automations submit individual customer-return MTAs and count
adjustment PO lines. The production-only `inventory-return-retries` job runs every five minutes.
It retries MTAs already submitted by Schedule when the linked OPS disposition or Airtable
writeback arrives later. It does not scan historical return records.

The production-only `ledger-daily-dispatch` pg_cron job wakes every minute. Its private dispatcher
starts one full posting run during the 23:00 hour in America/Chicago, keyed by the Chicago date.
Subsequent ticks resume that same checkpoint until complete, including after midnight. Completed
days do not restart. A manual unfinished run retains ownership; its caller must resume it.
An active three-minute worker lease prevents overlap. The webhook remains usable manually.

Each new scheduled run freezes an accounting-date window from November 17, 2026 through its
Chicago day. This fixed start replaces the earlier rolling 30-day window; it does not move forward.
An existing scheduled checkpoint resumes with its original dates rather than changing scope mid-run.
The production cron additionally requires the owning Airtable record's `CREATED_TIME()` to be on
or after November 17, 2026 at 12:00 AM America/Chicago (`2026-11-17T06:00:00.000Z`). This fixed
`createdFrom` is included on every start and continuation; it is separate from accounting dates.
The API has no creation floor when that parameter is omitted, and explicit fromDate/toDate
still allow older accounting dates. This guard applies to the primary owner only, not its linked
invoice/payment/transaction records. Updating ledger metadata does not change its creation time.

New dashboard runs started with **Sync Ledger** use January 1, 2026 through the current Chicago
date. The [dashboard route](../app/api/ledger-update/route.ts) creates a `scheduled:dashboard:`
run key, so the [runner](../supabase/functions/ledger-daily/runner.ts) includes the supported
amount checks. A targeted request has its own scope. Dashboard runs started before this change resume with their original November 17 start date.

Each batch posts at most 50 sources and uses the existing runtime/request budgets. Resume preserves
the mode, dates and category order; a failed source is reported while other sources continue.
Successful posting and reversal keep the existing verified source-owned Airtable metadata contract.

Vault holds `ledger_daily_url` and a copy of the existing `ledger_webhook_secret`; no shared secret
was rotated. Both branches have the dispatcher definition and clock-alignment migrations.
Supabase manages pg_net queue ACLs; its queue is outside exposed Data API schemas (verified
with an anonymous request returning 406). Headers temporarily contain the shared secret, so do
not expose `net` or add arbitrary-SQL RPCs for app users. See
[Supabase's managed pg_net permissions](https://supabase.com/kb/troubleshooting/revoking-access-to-pg_net-objects-has-no-effect-0bbc16). The dispatcher is invoker-only in
`ledger_private`; browser and service roles cannot execute it. Migrations install definitions, never a job or credentials. Develop must have no active scheduled job.

Inspect `cron.job`, `cron.job_run_details`, `net._http_response` and `ledger_daily_runs` when checking
operation. A successful cron tick only confirms dispatch logic ran; after 11 PM also verify the
Edge response, completed checkpoint, posted journals and Airtable writeback. A cron 200 response
can still contain per-source errors. Preserve the existing webhook authentication and RLS.

## Converted and delivered revenue sync

The production-only `ledger-mta-sales-sync` dispatcher starts an Airtable FIN MTA scan during the
11 PM Chicago hour and resumes unfinished scans every minute. Sync Ledger starts the same scan on
demand. Each scan publishes the year's findings together after all Airtable pages are read.

For 2026, the Income Statement defaults to Delivered. Converted is available to all statement users.
Only active users with can_view_original may select Original (posted amounts) or view other years.
The selected basis also controls drilldowns, totals, analytics and exports. The prior-year comparison
uses posted amounts. Both reporting views share Freight In, Discounts and Inventory Adjustments.

Delivered 009.102 replaces posted activity only for 2026. The sales sync reads OPS PO lines.
Dated Inventory Adjustment lines use Quantity times Original Cost (Main) on Inventory Adjusted.
Overage reduces expense and Shortage increases it. A shortage on the same disposed line counts once on Stock Disposed Date. Unclassified counts retain the quantity sign convention. Warehouse disposals increase expense on Stock Disposed Date.
Exclude both events for lines linked through Reference MTA for Returns or a direct Return Transaction. Additions use Overhead
and disposals use the storage branch except Milwaukee journal 39. Customer disposals
remain in 004.012. This comparison does not post inventory or change opening balances.

Product Revenue (004.001) and COGS (004.010) use FIN MTA Extended Price and Extended Cost.
Exclude Display and include signed returns. Converted uses Converted Date (Rollup).
Delivered uses Delivered Date. Delivered Product Revenue also requires a nonblank Converted
Date (Rollup), even if it falls outside the reporting period. Delivered COGS requires no
conversion date. Neither account filters by status or return reason.
For a full 2026 comparison the reporting date runs from January 1 through
December 31 inclusive. Scheduled scans run through the current Chicago date.

Coordination (004.002) uses FIN Transactions.Coordination once per transaction, by Clear to Purchase
(Converted) or Completely Delivered Date. Client freight (004.003) uses FIN MTAs.Freight per MTA by
the corresponding item date. For both fees, exclude Display and Return transactions. Converted
uses positive fees only. Delivered keeps signed nonzero fees. Each basis has a separate source
history and reversal state. The worker publishes items and transactions together.

The MTA and Transaction rows link to their FIN records and reporting history. Finance and admin users
can reverse an individual milestone. Sync preserves that exclusion until Allow resync makes it eligible
for the next scan. This action never reverses a journal or changes an Airtable record. The two
invoice-date comparisons link to FIN Invoices and have no milestone reversal. Journal reversals
use the original owning source and its stored lines.

Use `_shared/fin-tables.ts` for FIN reporting table IDs, `ledger-mta-sales/rules.mjs` for scan phases
and calculators, and `lib/reports/sales-milestones.ts` for statement overrides and drawer links.
Only tables in `supabase/functions/_shared/ledger-sources.ts` own journal writebacks.
Schedule return MTAs and FIN reporting MTAs use separate bases and record IDs.
Develop runs can replay Airtable read snapshots through the rule calculator and the develop database
without using production credentials or writing to FIN.

### Invoice-date comparisons

In Delivered mode, 004.010 uses Delivered COGS.
The existing MTA scan reads FIN Extended Cost by Delivered Date, with no invoice,
converted date or order status requirement. Exclude Display Transaction and retain
signed returns once. This changes displayed profit only in Delivered mode.

All Income Statement bases exclude state sales tax expenses 007.008, 007.009 and
007.010 from rows, totals, comparisons and exports. Posted journals and the Balance
Sheet retain those amounts. State income tax 011.002 remains in the statement.

In all Income Statement bases, Freight Out (004.013) follows Freight In (922.000)
in cost of goods sold. Freight Out retains its posted amounts and dates. This moves
the expense out of general operating expenses without changing net income.

The Income Statement shows Freight In (922.000) and Purchase Discounts & Rebates
(004.011) by invoice date in Delivered mode. The read-only
`delivered_cost_lines` view uses posted debits less credits by stored branch and
line ID. Only for 2026 invoice dates, the Delivered discount row also includes FIN Invoice Lines
with Line Type Discount and Discount Line Status other than Expired, including Open
and unpaid lines. Each scan replaces the eligible set by line ID after all pages succeed.
A posted PAY-10 line supplies its booked splits instead of also counting the FIN amount.
Unposted discounts use the line branch or Overhead when unassigned. Standalone
rebates remain sourced from posted invoices. The original FIN bill's source date determines the month, including for
payment discounts. Delivered values affect reported profit without changing payable balances. The journal rules and payment eligibility checks still use their original dates.

For bills predating the journal history, populate `report_invoice_dates` with
verified FIN Invoices.Invoice Date keyed by invoice ID. The sales sync checks for
missing dates at the start of each phase and reads up to 75 invoice dates per
check. Develop has no scheduled FIN access. Check for unresolved links with
`select line_id, record_id from public.delivered_cost_lines where event_date is null`.
A missing or ambiguous invoice link needs review. No payment-date fallback is used.
