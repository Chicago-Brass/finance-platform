# Shared sidebar records

Drag the left edge to resize an expanded sidebar. The edge snaps near preset widths. You can
also focus it and use the arrow keys, or double-click it to restore the default width.
The browser remembers separate widths for account activity, record details and report analytics.
Journal, reconciliation, rule activity and period review drawers share the record detail width.
On phones the drawers fill the screen and analytics stacks under the report.

Every record sidebar uses the same URL filters, private request cache, matching summary, initial
1,000-record batch, infinite loading, retry and full filtered export behavior. Source-specific
headers, financial context and actions remain intact. Action forms without record lists retain
their existing controls.

The browser initially renders 100 records and reveals another 100 near the end of the list.
These reveals use the already cached 1,000-record batch; another request starts only when that
batch is exhausted. The footer distinguishes shown, loaded and matching counts. Rendering a
small first group avoids rebuilding thousands of table cells whenever a cached drawer opens.

| Sidebar | Authoritative records | Matching summary |
| --- | --- | --- |
| Income, Balance Sheet and Trial Balance account | Posted account lines | Count, debit and credit cents |
| Rule journals | Complete matching posted journals | Count and all lines' debit/credit cents |
| Rule attempts | Stored rule outcomes | Count and succeeded/failed/pending counts |
| Journal entry / saved review journal | Complete entry lines | Filtered line count and debit/credit cents |
| Completed reconciliation | Saved cleared transaction snapshot | Count and natural signed amount |
| Payment breakdown | Members of the selected reconciliation group | Count and natural signed amount |
| Proposed or reversal review | Proposed posting pairs or reversed source lines | Count and debit/credit cents |

Search commits on Enter or blur. Month and relevant account, offset, side or outcome filters run
on the full authoritative dataset before paging. Options cover the full source scope. The matching
summary covers every match, not only the records currently loaded. Rule account/side filters
select journals containing a matching line; complete journals and their total amounts remain intact.
Rule months retain the existing Chicago posting-time semantics.

Actual account opening/closing balances and prior-year comparisons, complete journal balancing,
and saved reconciliation differences are separate full-scope context. A filtered net must never
be presented as the actual closing balance. Saved statement rows are not rebuilt from current
ledger data, and proposed postings need not have an existing journal.

`detailQuery`, `detailMonth`, `detailLineAccount`, `detailOffset`, `detailSide` and `detailOutcome`
store relevant committed filters in the URL. The record scope, tab, dates and branch are also
part of request keys. Pagination cursors stay internal; a shared URL begins with the first batch.

`ReportDataProvider` owns the cache: five-minute expiry, shared pending reads, at most 32 ready
keys, and invalidation after Refresh data, relevant mutations, sign-out or identity changes.
Closing or changing one drawer invalidates its state subscription without aborting other users
of the same pending browser read. Failed reads are not cached. Stable keyset cursors and duplicate
guards prevent overlapping batches; a failed next read keeps existing rows and offers reload.
If a later batch reports a different matching count, it also offers reload instead of appending
records and summaries from different result sets while new ledger activity arrives.

Exports follow the same filtered cursor source to completion. They check total consistency and
record/cursor uniqueness, prevent repeated downloads, and suppress delivery after close or scope
changes. No new dependency, persistence layer or cross-user server cache is used.

Synthetic regression checks cover matches beyond record 1,000, whole-result summaries, exact
signed cents, cursor ordering, stale responses, cache reuse and invalidation, export completeness,
saved snapshots and proposed records. Run `supabase/tests/sidebar-record-lists.sql` only in hosted
develop; its 1,005 journal/attempt fixtures roll back. Finish implementation with Browser Use
functional and visual review, fix small issues found, and recheck the affected flows.

## Browser verification on December 4, 2026

Production Chrome checks exercised account search beyond the first 1,000 records, side filters,
empty results, URL restoration, scrolling through the next server batch, and cache reuse after
switching reports. Rule checks covered nested account search, complete journal sums, attempt
counts and outcome filters. Journal filters preserved complete balancing context; statement
month filters preserved the saved ending balance. Desktop and 390px layouts were inspected.

The production account export contained all 6,776 matching lines, with exactly $4,004,970.85
debits and $4,074,542.91 credits. A filtered journal export contained the selected credit line.
These figures describe that read, not a permanent production record count.

No pending reviews or active reconciliation drafts existed in production during verification.
Their actual components were exercised with temporary read-only local fixtures: 1,004 proposed
lines, 1,006 saved journal lines and 1,005 payment members. Search found records beyond the first
batch, scrolling reached the final page, filtered summaries retained full journal context, and
the proposed export contained all 1,004 lines and $627.50 on each side. Reversal proposals
preserved their swapped debit and credit amounts. All fixture writes were disabled.

Visual review found and corrected wrapping currency amounts, low-contrast journal headings,
and an extra statement-header line. The corrected views were reviewed again in the browser.
See [page performance](page-performance.md) for measurements and their limits.
