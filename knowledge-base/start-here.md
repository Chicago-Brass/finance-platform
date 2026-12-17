# Start here | Chicago Brass Finance

Chicago Brass records business activity in Airtable. Supabase turns eligible activity into
accounting entries. The finance app shows those entries and gives authorized staff tools to
review, reconcile and monitor them. This repository contains the dashboard, the posting
services, database migrations and the Airtable sender scripts.

**First task for a new agent** - Read [AGENTS.md](../AGENTS.md), check your working tree and
identify the environment. Pick the row below that matches the task. Trace a record or screen
before proposing a change. A report can accurately show an incomplete ledger.

## Where to go

| Need | Open |
| --- | --- |
| Learn the system visually | [Interactive ledger guide](https://finance-platform-iota-bice.vercel.app/documentation) or [public guide with sample data](https://chicago-brass-ledger-guide.paperycalf35.chatgpt.site/) |
| Find the accounting decision | [Official T-Chart workbook](https://chicagobrass.sharepoint.com/:x:/r/Intranet/_layouts/15/doc2.aspx?sourcedoc=%7BF609079B-B392-421C-A170-878D5E60CD60%7D) and [dashboard rule catalog](https://finance-platform-iota-bice.vercel.app/t-chart) |
| Find a source record | [FIN](https://airtable.com/app0Q1UMEdUeWl538) for invoices, lines, payments, assets and manual entries, [Schedule](https://airtable.com/appUmNWk9Fry1AB5g) for transaction items and returns, [OPS](https://airtable.com/appHRH3XsxSDnNc6u) for purchase orders, lines and counts |
| Inspect a posting | [General Ledger](https://finance-platform-iota-bice.vercel.app/general-ledger), [Periods](https://finance-platform-iota-bice.vercel.app/periods), [Monitoring](https://finance-platform-iota-bice.vercel.app/progress), [Issues](https://finance-platform-iota-bice.vercel.app/progress?tab=issues) |
| Find the source or website release | [GitHub](https://github.com/Chicago-Brass/finance-platform), [Vercel deployments](https://vercel.com/chicago-brass1/finance-platform/deployments), [production dashboard](https://finance-platform-iota-bice.vercel.app/) |
| Test changes | [Local dashboard](http://localhost:3100), [hosted Supabase develop](https://supabase.com/dashboard/project/vaaykmqshkuunewjrxuy), [develop functions](https://supabase.com/dashboard/project/vaaykmqshkuunewjrxuy/functions) |
| Inspect production | [Supabase main](https://supabase.com/dashboard/project/inzobaubbikyiekcfarj), [tables](https://supabase.com/dashboard/project/inzobaubbikyiekcfarj/editor), [functions and logs](https://supabase.com/dashboard/project/inzobaubbikyiekcfarj/functions), [Cron](https://supabase.com/dashboard/project/inzobaubbikyiekcfarj/integrations/cron/jobs) |

The workbook describes the intended rule. The dashboard catalog describes configured rules.
Check the enabled flag, deployed handler, source evidence and saved entries to determine what
actually happened. A chart display code can differ from the internal rule code. Match the
trigger and source too. Old audits and deployment dates are historical evidence.

## Follow one record

```mermaid
flowchart TD
    A[Airtable source and linked evidence] --> D[Supabase rule checks]
    N[11 PM Chicago schedule] --> D
    S[Dashboard sync or single record request] --> D
    D --> F[Calculate each matching rule]
    F --> W[Validate account pairs and period]
    W --> P[Posted journals and lines]
    W --> R[Pending review]
    R -->|Approved| P
    P -->|References and verified snapshots| A
    P --> V[Reports, account drawers and exports]
    D --> M[Maintenance monitoring]
    R --> X[Periods]
```

1. **Find the owner.** Start with the Airtable base, table and record ID. A payment, invoice,
   invoice line and shipment may reference each other but have separate posting histories.
   Synced copies can have different IDs. The name or invoice number alone cannot identify a source.
2. **Identify the run.** Production's scheduler starts a nightly run at 11 PM Chicago time.
   New ordinary nightly searches start November 17, 2026 and also filter the creation time of
   the owner. Dashboard **Sync Ledger** starts January 1, 2026 through today in Chicago without
   that creation filter. Both use the scheduled workflow, including supported amount checks.
   **Manual Post** requests one owner and still applies rule checks. Inventory also has its
   own events. A saved run resumes with its original dates and position.
3. **Check each rule.** The worker checks supported edits, then searches by rule. A filter
   finds candidates. The handler reads linked evidence, determines eligibility, calculates
   amounts and assigns accounts, dates, parties and branches. One record can match multiple
   rules. One rule can create multiple lines. A zero result, excluded record and failed attempt
   have different meanings.
4. **Save once.** The ordinary scan uses saved rule markers to skip completed work. The writer
   checks the source, rule and posting identity in Supabase too. Exact retries reuse existing
   work. Each journal has an entry number and ID. Its lines hold the debit, credit, account,
   branch and references. A balanced journal can still have the wrong account or branch.
5. **Check status.** A normally open month allows eligible entries through the first five
   Chicago days after month end. The normal cutoff is midnight on the sixth. Explicit closure,
   reopening and missing periods matter. Late postings and inventory count adjustments can
   require approval. Pending entries can have IDs before they count in financial reports.
   Check [period management](../docs/period-management.md) and the [automatic close migration](../supabase/migrations/20261214211639_auto_close_accounting_periods.sql).
6. **Follow the link back.** Supabase writes Ledger References on the owning record.
   On supported records a verified Ledger Amount Snapshot gives the comparison amount.
   If a writeback fails, inspect the saved journal and retry the link before attempting a new
   posting. See [Airtable fields](https://finance-platform-iota-bice.vercel.app/documentation#airtable-fields).

### Example - three journals, one vendor bill

An $80 delivery for a customer was recorded before the bill. The supplier then bills $100,
including another $20 for stock. Assume there are no other open receipts, taxes or freight.
The inventory worker saves the required clearing and bill postings together.

| Rule | Debit | Credit | Effect on the vendor bill |
| --- | --- | --- | ---: |
| STK-03A | Received, unbilled liability $80 | Received inventory $80 | $0 |
| STK-04A | Cost of goods sold $80 | Accounts payable $80 | $80 |
| STK-04B | Inventory on hand $20 | Accounts payable $20 | $20 |

The vendor is owed $100. Summing all three journal amounts would count the receipt twice.
Payment is another event owned by the payment record. For a real case, check the original
receipt allocation, PO lines and assigned quantities in the [inventory guide](../supabase/functions/ledger-inventory/README.md).

### Changes, late entries and reversals

- **Amount edit** - Airtable flags a change against a saved snapshot, including a change to
  zero. Each supported rule recalculates its share and compares it with its own active
  original and adjustments. A $100 bill corrected to $125 creates a $25 difference. A later
  change to $110 reduces it by $15. The original stays visible. Successful processing
  refreshes the snapshot. A note edit alone does not start an amount correction.
- **Source mismatch** - If a payment cannot be explained by its required allocation, inspect
  the source and Periods > Amount adjustments. Preserve valid partial payments. Do not invent
  an allocation or assume every staff data issue is a code bug.
- **Reversal** - Reverse Ledger requests offsets for eligible entries owned by that source.
  A direct journal uses Cancel Entry. A separate payment stays separate. Some inventory
  rules disallow ordinary reversal. Clearing a checkbox does not undo an offset. See
  [source reversal](../supabase/functions/ledger-reversal/reversal.ts).
- **Manual or historical work** - Direct Journal Entries own their linked lines and use the
  approved date. Manual-linked invoices and their settlements have exclusions to prevent
  double posting. Check opening balances and historical manual entries before calling an
  older record missing. A software fix does not rewrite past data. Scope historical cleanup
  separately and do not create reversals for cleanup without explicit instructions.

## Where a change belongs

| Task | Start in the repository | Check next |
| --- | --- | --- |
| Run dates, batching or duplicate checks | [Dashboard sync](../app/api/ledger-update/route.ts), [runner](../supabase/functions/ledger-daily/runner.ts), [filters](../supabase/functions/ledger-daily/queries.ts) | [Run contract](../supabase/functions/ledger-daily/README.md), saved checkpoint and rule flags |
| Rule eligibility, money or branch | [Rule definitions](../supabase/functions/ledger-daily/rules/), [calculations](../supabase/functions/ledger-daily/categories/) | Owning Airtable fields and linked records, workbook, account mapping and matching tests |
| Inventory, deposits or changes | [Inventory](../supabase/functions/ledger-inventory/), [shipment cap](../supabase/functions/_shared/shipping-deposit.ts), [amount checks](../supabase/functions/ledger-daily/amount-adjustments.ts) | Quantities and billed cost, prior receipts, prior releases or effective posted amount |
| Journal writes or links | [Shared writer](../supabase/functions/ledger-payment/ledger.ts), [Airtable links](../supabase/functions/_shared/ledger-links.ts), [snapshots](../supabase/functions/_shared/posted-amount-snapshot.ts) | [Database contracts](database.md), source identity, journal status, writeback result |
| Review, close or reverse | [Period checks](../supabase/functions/_shared/period-review.ts), [approval service](../supabase/functions/ledger-periods/service.ts), [reversal](../supabase/functions/ledger-reversal/), [Airtable senders](../airtable/) | User permissions, accounting date, stored lines and linked adjustments |
| Dashboard or exports | [Report layout](../app/(reports)/layout.tsx), [screen selection](../components/ReportApplication.tsx), [API routes](../app/api/), [report builders](../lib/reports/) | Filters in the URL, shared controls, response cache, account grouping and full export |
| Documentation | [Standalone guide](../public/documentation/), [Maintenance tab](../components/MaintenanceTabs.tsx) | [Publication instructions](../docs/maintenance-monitoring.md) and the public guide |

## How the app reads the ledger

1. Supabase Auth identifies the user. [Middleware](../middleware.ts) checks the session,
   active membership and extra Maintenance access. Data reads use the user's permissions.
   Period management and posting approvals have independent permissions.
2. The report layout starts initial reads. The URL selects a workspace and its filters.
   [ReportData](../components/ReportData.tsx) shares pending requests and caches successful
   reads per user. A stale screen and an incorrect posting require different fixes.
3. Income Statement shows activity across dates. Balance Sheet shows cumulative balances.
   Trial Balance compares debits and credits. General Ledger lets you open one journal and
   inspect all its lines. Consolidated includes unassigned branches. A specific branch
   excludes blank lines. Check the same account, period, branch and status across views.
4. Reconciliation groups supported bank or card activity for a statement. Periods separates
   posted activity, pending approvals, amount reviews and history. Maintenance shows sync
   requests, attempts, failures and rules. Issues holds follow-up decisions. A successful
   attempt can mean the entry already existed.
5. For a missing amount, trace **source → matching rule → attempt → journal status → lines →
   report**. Search by owner and rule before retrying. Compare each account and branch in
   cents by date, then roll up by month. A matching grand total can hide two offsetting errors.

## Start locally and release safely

- Run `git status -sb` and check the current branch, remote and active worktrees. Preserve
  unrelated edits. Use [environment setup](environments.md) for the ignored local settings.
  Point the app at hosted develop. Git branch selection alone never selects a database.
- Use Node 20 or newer, `npm ci` in a fresh checkout, then `npm run dev -- --port 3100`
  if that server is free. Reuse a running server only if it serves the correct checkout.
  Keep live dispatch, production writeback credentials and production journal IDs out of tests.
- Use read-only access first. Keep Airtable tokens and Supabase server keys in approved
  secret storage. Never paste them into chat, the public guide, browser code or Git.
  Use synthetic fixtures for screenshots. A sync, reversal, test button or approval can write.
- Run the checks for the change in [testing](testing.md). For dashboard changes use
  `npm run typecheck`, relevant Node tests, a production build and browser inspection.
  For posting changes, test the rule, replay, edge cases and dependent entries in isolation.
  Verify account totals and source links against a saved baseline before a scoped backfill.
- **Website** - Review on develop, then release approved changes to main. Confirm the
  Vercel production alias points to the intended commit and open the changed path.
  Keep main and develop aligned when releasing. The public guide has a separate deployment.
- **Ledger** - Compare deployed Supabase functions, migrations, rule catalog and schedules
  separately. Test in hosted develop, then deploy only the approved changes to production.
  Check the target project explicitly. Never activate live schedules on develop.
- **Airtable** - Editing a local sender changes no live automation. Verify the actual
  published trigger, inputs, owning fields and destination separately. Confirm the exact
  write scope before changing live records.

Continue with the [knowledge base index](README.md) for component contracts, security,
runbooks and verification. If evidence disagrees, report the exact source, rule, environment
and observation before changing business behavior.
