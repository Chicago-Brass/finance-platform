# Application and integration architecture

## Data flow

```text
External/manual call -> ledger-daily -> filtered FIN reads -> category pairs + references
    -> shared ledger-payment writer -> atomic journal_entries + journal_lines
    -> verified Airtable metadata writeback
    -> user-scoped report reads -> report builders -> tables, analytics and drawers
```

The T-Chart defines category behavior. The sync worker owns current Expense/Invoice Entry
classification and calculations; the shared writer validates and records the final pairs. Airtable
owns source data and native reversal requests. Production runs the private daily dispatcher;
develop keeps dispatch disabled. See [environments](environments.md). The frontend reads
posted data and never repairs source records.

## Runtime and source map

The app uses Next.js App Router, React, TypeScript and Supabase SSR clients. Vercel serves the app;
`vercel.json` selects `pdx1`. `package.json` and the lockfile define dependency versions.

| Source | Responsibility |
| --- | --- |
| `airtable/ledger-reversal.js` | Current source/date-only native reversal sender |
| `airtable/*.js` | Retained native posting senders; superseded Expense/Invoice senders are OFF |
| `supabase/functions/ledger-daily/` | Current filtered discovery, category calculations, batching and writeback |
| `supabase/functions/ledger-payment/` | HTTP authorization, validation and transactional persistence |
| `supabase/migrations/`, `supabase/seed.sql` | Schema history and reference catalogs |
| `middleware.ts`, `lib/supabase/` | Session validation, approved-user access and scoped clients |
| `lib/reports/report-session.ts` | Request-scoped verified JWT context and fresh RLS reads |
| `components/ReportApplication.tsx` | URL-driven selection of the active report workspace |
| `components/ReportNavigation.tsx` | Financial navigation, refresh and progress |
| `lib/reports/report-routes.ts` | Validated options and canonical JSON request keys |
| `components/ReportData.tsx`, `lib/reports/report-data-client.ts` | Private per-user cache and shared requests |
| `lib/reports/statement-loaders.ts`, `statement-data.ts` | Batched reads and local view construction |
| `lib/reports/income-statement.ts`, `balance-sheet.ts`, `analytics.ts` | Grouping, totals and comparisons |
| `components/StatementWorkspace.tsx`, `LedgerWorkspaces.tsx` | Headers, controls, loading and report panels |
| `components/ReportView.tsx`, `LedgerTable.tsx`, `PostingRulesTable.tsx` | Tables and exports |
| `components/FilterControls.tsx`, `SearchableSelect.tsx`, `DismissibleMenu.tsx` | Shared accessible controls |
| `components/AccountDrawer.tsx`, `DetailDrawer.tsx`, `JournalEntryDrawer.tsx` | Account activity and full journals |
| `lib/reports/export-excel.ts`, `lib/format.ts` | Export and currency formatting |

## Routes and access

`/` is the public sign-in landing; authenticated visitors continue to `/income-statement`.
`/login` redirects to `/`. Microsoft sign-in is configuration-controlled. Signup and custom
attempt/cooldown rules are not implemented. `/account` contains password changes.

Protected report routes are `/income-statement`, `/balance-sheet`, `/trial-balance`,
`/general-ledger`, `/t-chart`, `/reconciliation` and `/periods`. Maintenance at `/progress`
and its standalone `/documentation` page also require `can_view_maintenance`.
Middleware validates the live user and `current_app_role` in
parallel; both must succeed. Report reads also verify JWT claims and execute with the user's RLS
context. No server/service secret is used by report clients.

## Rendering and requests

The report layout owns one persistent client application. Financial page files provide metadata
and return null. Middleware forwards the actual request path, overwriting any inbound value.
The layout starts the existing authenticated GET readers and streams their promises into the
private provider cache alongside the headers and controls. Initial data needs no second browser
request. Later uncached reads use the JSON APIs. Financial links use Next's patched native history so the URL and
destination controls change without waiting for report data. Other routes use the Next router.

| Endpoint | Read |
| --- | --- |
| `/api/reports/data` | Income, balance, trial, ledger, rules or account metadata |
| `/api/reports/account-activity` | Independent summary and lines for a selected account/range |
| `/api/reports/journal-entry?entry=<number>` | One posted entry and every associated journal line |

APIs authenticate before reads, return sanitized errors and use `private, no-store`. Successful
report JSON lives in a private layout cache for five minutes, up to 32 ready keys. In-flight reads
are shared; errors are not cached. Refresh, sign-out and account changes invalidate the cache.
Ordinary report streams overlap the maintenance navigation check. Maintenance data still waits for access.
Navigation warms the same private keys on deliberate mouse hover (150 ms), keyboard focus or pointer down.
Server financial reads remain uncached. Stale responses cannot overwrite newer filter state.

View and Summary/Details changes build from the loaded statement window without another read.
Date, Ledger account/offset/side/search and page parameters change the request key. Ledger search
commits on Enter or blur. Account-choice metadata loads independently of Ledger lines.

## Bank and card reconciliation

The `/reconciliation` overview shows eligible bank and card accounts with their most recent
completed statement, current posted ledger balance, and the count and net amount of posted items
still unreconciled. Cash - Fidelity (112.200) and Credit Card Payable (231.100) are excluded from
the accounts table and history filter; their ledger data and saved statements remain available.
The outstanding totals start at the first completed statement's start date, or
include all posted history if the account has no completed statement. Draft selections stay in the
totals until completion. Completed history is sorted by completion
date, filterable by account, and opens a drawer with the saved cleared transaction snapshots.
Historical payment-date runs label the source of their calculated balances. Their bank statement
comparison remains pending. The overview header renders immediately and its data uses the shared private request cache. Overview refreshes and
draft loads each use one authenticated read. History filters reuse the loaded history when it fits on one page; larger histories page separately
from the account balances. Balance summaries read posted lines and cleared IDs in sets.

Bank and card lines from the same FIN Payment, account, source date, direction and posting cycle
appear as one transaction. Reconcile and Undo update the group atomically, while history keeps the
ledger line snapshots and amounts. Loan repayment journals carry the verified settlement Payment ID
in reconciliation metadata so a split across invoice-line and payment sources can be grouped.
Reversals and sources without a verified payment identity remain separate. The accounts table
counts these same groups and totals their posted amounts.

Finance and admin users start or resume one shared draft from the account row. The database enforces the one-draft
limit across all accounts. The start dialog carries forward the previous ending balance and the
next statement start date. The draft workspace saves each clear or undo immediately and resumes
after refresh. Finish requires a zero difference and explicit confirmation. Cancel removes the draft
and its selections. Outstanding lines carry forward. Journal posting and period-close state remain
independent. Vendor Type is copied from the FIN payment when available.

## Reports and interaction

The report header uses the shared navy with light navigation, refresh and account controls. Its
active-route underline sits below the link text. The header's white transparent logo preserves the
official mark's alpha exactly; exports retain the original dark logo for white pages.

- Income Statement uses selected full months across start and end years, with monthly, quarterly
  or annual columns. `year`/`from` and optional `toYear`/`to` preserve the range in URLs, data-cache
  keys and account drawers. Each year has separate period keys and headings; comparisons shift
  the entire selected range back one year. Ranges allow up to 99 months within one batched read. It includes
  revenue, COGS, gross profit, operating groups, net other income/expense, taxes and net income.
- Balance Sheet uses cumulative snapshots and classified asset/liability blocks. Each column has
  its own prior-year earnings baseline. Annual columns are snapshots, never summed.
  The consolidated balance sheet displays outstanding commitments as 131.100 first under
  Inventory, aligned with the other accounts and excluded from Total inventory. The authenticated `get_inventory_commitment_summary` read returns only the sum
  and the common snapshot date. Mixed refresh dates, branch filters and earlier report dates
  omit the row. Its sidebar shows the snapshot date and contributing purchase orders, with
  the same account navigation as posted balances. Assets and earnings stay unchanged.
- Account search on Income Statement, Balance Sheet and Trial Balance shows matching account
  rows without section/subtotal/grand-total rows or full-report success summaries. Clearing the
  search restores them. Excel and direct PDF downloads use the same visible statement rows, branch, dates,
  view and display settings. Search exports omit totals. Collapsed sections preserve statement totals.
  PDF generation loads on demand in the browser. Wide reports repeat account labels across column groups.
  Other display filters keep
  their existing totals; Trial Balance account-type filtering alone preserves all-account totals.
- General Ledger uses 100 lines per page and one lookahead, sorted by date, entry and line number.
  `filter_ledger` applies global search, account/offset, side, account type, T-Chart rule and inclusive
  line-amount limits before pagination. The thin footer shows the displayed range and the full
  matching line count. `count_ledger` and account/category choices share one request independently
  of the row page; its private client cache key excludes page number. The three database reads
  run in parallel. Search includes journal entry numbers. The Filters menu owns transaction category and minimum/maximum amounts.
  URLs and pagination preserve every active scope. Split offsets render one account pill per line
  using the returned offset codes and existing account catalog, without another data request.
  Account names stay on one line with ellipsis and a full-name hover title.
- T-Chart renders reference rules and plain account pills. Trial Balance accounts link to Ledger.

Search comes first, followed by period/as-of, account type where available, account/offset and
view controls. General Ledger keeps entry side last. Trial Balance always includes zero accounts
and has no activity toggle. Date menus share a responsive width, one row of quick presets above
the date fields, and consistent input spacing. Filters sit together at the left; centered reset
actions sit at the right. Statements have a
text-only Filters menu beside Reset. Outside pointer/focus and Escape dismiss menus. Searchable
lists remain inside their owning menu or modal. Table and analytics scrolling stay inside the
viewport; narrow layouts wrap/stack and print expands tables into document flow.
ReportScrollbars keeps horizontal thumbs visible while content overflows. Vertical thumbs
fade after two idle seconds. Hovering or dragging pauses the timer. Desktop thumbs have an
18px target around a 4px line. Touch scrolling stays native.
The statement analytics sidebar collapses to a thin rail using its top left-border toggle. The
table takes the freed width; expanding restores the selected Position or Movement tab.

Paginated record drawers share `useSidebarRecords`, filter controls and loading states.
Account, rule journals/attempts, completed statements, payment groups and review
postings use `/api/reports/sidebar`. Account and saved statement sidebars start with up to 150 records. Saved statement filters and
totals cover the full saved snapshot before slicing. The review drawer builds its first line page
from the existing authorized details with the same mapper used for cursor reads. Journal headers
include up to 500 ordered lines and larger journals continue by entry ID. Later account batches
and other sources load up to 1,000 records with a stable cursor and append near the end of the list. A Load more button supports keyboard use; failures retain
the rows already shown. Search commits on Enter or blur. Every filter applies to the full source
before paging. The list footer reports matching counts independently of loaded rows.
Full account balances, journal balancing and saved statement differences remain separate context.

The existing private provider caches in-flight and successful reads for five minutes, bounded to
32 ready keys. Keys include source identity, date/branch scope, filters and cursor. Refresh,
mutations, sign-out and identity changes invalidate it. Closing one drawer does not abort a shared
read, and stale results cannot append after scope changes. New posts ahead of the cursor appear
after refresh. Large ledger/rule sources filter in SQL; complete saved snapshots and proposed
postings filter on the server without reconstructing historical data from the live ledger.
The account drawer uses about three quarters of the viewport. Journals use up to 768px.
Both share modal focus and dismissal behavior.

General Ledger and Periods share the ledger-line table and the journal drawer. Its compact entry
overview leads into the full line table and totals. Source record, party names and notes follow
the table. Pending Review adds only its posting panel above the same entry body. Vertical wheel
movement over the table chains into the drawer, and horizontal movement stays in the table.

## Local setup

Run `npm ci`, then `npm run dev -- --port 3010`; use `http://localhost:3010`.
`npm run build` and `npm start -- --port 3011` provide production-mode verification. Build in an
isolated directory or stop the owning dev process first: concurrent builds must not replace its
`.next` output. Keep credentials in approved local/runtime storage, never committed files.

`lib/supabase/config.ts` defines public defaults and these overrides:
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
`NEXT_PUBLIC_ALLOWED_EMAIL_DOMAIN`, `NEXT_PUBLIC_ENABLE_MICROSOFT_LOGIN`.
Public configuration does not bypass authentication, the allowlist or RLS.

## Period controls

`/periods` uses the existing report layout with its own paginated user-scoped read API and shared journal/detail drawers. User actions call the `ledger-periods` Edge endpoint using the signed-in JWT; the server checks `can_manage_periods` from the live app-user record. Closing and reopening do not approve pending records. Review approval also requires `can_approve_postings`. The reviewer may keep the original date or choose another date without opening either period. See [Period management](../docs/period-management.md).

## Branch report scope

Income Statement, Balance Sheet, Trial Balance and General Ledger share the Branch dropdown:
Consolidated, Chicago, Minneapolis, Milwaukee and Overhead. Consolidated has no branch predicate.
Named branches match `journal_lines.branch` exactly. Totals, comparative analytics, exports, account
drill-downs and ledger pagination preserve the selected branch. Full journal detail continues to
show every line in the journal. Branch choices are static and require no metadata request.

### Detail drawer links and exports

Statements keep the analytics tab and collapsed state in the URL. They use `detailAccount` and the account drawer's `detailQuery`, `detailMonth`,
`detailOffset` and `detailSide` parameters. General Ledger uses `entry` and optional
`line`. Periods uses `entry`, `review` or `periodAction` with the corresponding month and
request identifiers. Paginated record drawers share `detailQuery`, `detailMonth`, `detailLineAccount`,
`detailOffset`, `detailSide` and `detailOutcome` for relevant filters. Cursors stay out of shareable
URLs. Maintenance Progress uses `rule` and the activity tab
and date range. Opening a drawer adds a history entry. The URL can restore its detail view
after reload or navigation.

**Export Current View** walks the same filtered cursor pages to completion, including matches not
yet loaded onscreen. It rejects duplicate or changing results and stops delivery after close or
scope changes. The workbook lists the filters and totals matching rows. Maintenance exports use
the selected activity tab rather than a limited journal page or latest-attempt sample. Each
export has fixed columns. Empty fields remain blank. Journal rows use short Airtable and Ledger
hyperlinks, with Ledger links pointing to the environment the export came from. Titles and filter
context span the table, and the export uses wrapped text, native date cells and styled totals.

### Phone reports

At widths up to 760px, the Reports menu uses the same permission-filtered links as desktop.
Statement and ledger filter summaries expand the existing fields. Position and Movement
share the statement viewport on phones. Ledger, account activity and reconciliation account
rows use the same data and actions as desktop with stacked fields in mobile-reports.css.
