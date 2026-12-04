# Page performance verification

Production benchmark on 2026-12-03 UTC at
https://finance-platform-iota-bice.vercel.app.

## Method

Three direct document loads per report, measured in signed-in desktop Chrome from the same
connection. The timer starts before navigation and stops when the destination table/cards and
all requested data are ready. Each load replaces the layout's in-memory data cache; browser
assets and server instances may already be warm. These are application readiness timings,
not Lighthouse scores or an empty-browser download benchmark. Network CDP events independently
recorded document/API completion, status and Server-Timing. First meaningful paint was unavailable
on some samples and was excluded.

Use the default consolidated 2026 report range, with an as-of date of December 3, 2026, and the
default current-month Periods selection. Keep those dates fixed when repeating the comparison.
The initial post-deployment samples are included: Trial Balance took 2.52 seconds and Income
Statement took 2.33 seconds. Do not interpret the medians as a cold-start guarantee.

## Direct report loads

| Page | Before median | After median | Reduction |
| --- | ---: | ---: | ---: |
| Income Statement | 2.021 s | 1.331 s | 34% |
| Balance Sheet | 1.836 s | 1.339 s | 27% |
| Trial Balance | 1.653 s | 1.110 s | 33% |
| General Ledger | 2.036 s | 0.874 s | 57% |
| Reconciliation | 1.353 s | 1.054 s | 22% |
| Periods | 1.360 s | 1.074 s | 21% |
| Maintenance / Progress | 1.825 s | 1.160 s | 36% |
| Maintenance / Issues | 2.267 s | 1.286 s | 43% |
| Legacy T-Chart | 1.662 s | 1.083 s | 35% |

The mean of these nine page medians fell from 1.779 to 1.146 seconds, a 36% reduction. Each
optimized direct report visit used zero initial browser JSON requests; data arrived in the
authenticated page stream. Financial amounts, filters, approved-user checks and RLS are unchanged.

## Cached navigation and remaining pages

After loading each navigation destination once, cached visits to the seven main report pages
took 59-84 ms with no API or RSC requests. Maintenance's two tabs use the same native-history
navigation and disable automatic RSC prefetch. The legacy T-Chart is not linked in the main nav.
General Ledger's first uncached client visit uses two parallel requests instead of four; changing
pages reuses totals and choices and requests only rows.

The final deployment check confirmed that Issues/Progress tab switches took 99-122 ms when cached,
with no API or RSC requests. Ledger page 2 requested only its row page; a filtered direct visit
streamed the matching rows and full count without another JSON request. Fresh deployment checks
still reached 2.7-3.0 seconds on first reads, reinforcing the cold-start limitation above.

The account and authentication pages do not use financial data streaming. Three signed-in browser
loads gave Change password medians of 0.601 seconds before and 0.989 seconds after, and Access
not approved medians of 0.730 and 0.350 seconds. Their product code was unchanged in this pass;
the variability does not establish a speed improvement or regression.

Anonymous HTTP document reads, including redirects but excluding asset rendering, were also
sampled three times: `/` was 0.811 seconds before and 0.402 after; `/login` was 1.237 and 1.581;
`/not-authorized` was 0.714 and 0.380. These paths were not optimized, and their readings are not
comparable to the signed-in report readiness measurements. Signed-in `/` and `/login` still
redirected successfully to Income Statement. No sign-in, sign-out or password submission was run.

## Implementation and limits

The layout starts the existing read handlers while rendering the page shell. It passes streamed
promises to the existing private five-minute cache, avoiding the former page-then-JSON sequence.
Middleware overwrites the internal path header and preserves refreshed session cookies. The
read handlers still authenticate, validate parameters and execute as the signed-in user.
Ledger totals and both filter catalogs share one parallel request independently of row loading.

Focused tests cover initial request keys, shared in-flight reads, refresh races, identity isolation,
failed reads, cookie forwarding and React's streamed thenables. Type checking, production build
and live anonymous authorization checks passed. No financial records or rule states were changed.

This was a single desktop connection and user, with three samples per page. There was no
concurrency/load test, mobile network simulation or authentication credential change. API reads
for new filter scopes still incur network and live authorization latency. A middleware Node.js
runtime trial was rejected because it did not consistently improve the measurements.

## Shared record sidebars - December 4, 2026

Three engineering reviews converged on one shared list hook, filter/summary controls and the
existing private cache, with small source-specific readers. No additional caching dependency or
virtualization framework was added. Lists fetch 1,000 records and render 100 at first, revealing
cached records before fetching another batch. Summaries and exports cover the full filter scope.

The same signed-in Chrome flow opened Trial Balance account 211.100 for January 1 through
December 3, 2026. Fresh means a document reload discarded the application cache; assets and
server instances may remain warm. The timer stops when both rows and account context appear.

| Account sidebar | Before median | Final median | Final samples |
| --- | ---: | ---: | --- |
| Fresh open | 1.852 s | 1.631 s | 2.138 / 1.631 / 1.527 s |
| Cached reopen | 0.192 s | 0.085 s | 0.094 / 0.079 / 0.085 s |

Cached reopening and an 85ms reopen after switching reports made no network requests. Scrolling
revealed cached rows without a request, then fetched the next 1,000 at the batch boundary.
One beyond-first-batch search took 1.462 seconds; a single sample does not establish a search
latency guarantee. The earlier rule drawer fetched only 25 journals, so its timing is not a
like-for-like comparison with the complete 1,000-record reader.

An intermediate implementation rebuilt all 1,000 rows on every reopen. Three cached cycles
used 0.697 seconds of script time; progressive rendering reduced that to 0.206 seconds. It also
reduced measured layout time from 0.090 to 0.022 seconds. The browser connection later needed
recovery after its download-event waiter stalled; final measurements above were repeated in a
fresh working tab. Earlier degraded-session samples remain excluded from these final medians.

These are small, same-connection samples with ongoing production posting, not a load test or a
mobile-network benchmark. They show cache and rendering improvements, not uniform latency for
every new filter or source. No financial writes were exercised. Browser coverage and export
checks are recorded in [shared sidebar records](sidebar-records.md).

## Sidebar readiness on develop

Three runs per path in signed-in desktop Chrome on localhost connected to hosted Supabase develop.
The timer started before the open action and stopped at the first visible data row. Each first
open followed a page reload. A cached reopen followed dismissal on the same page. Timings include
browser automation overhead and development-server variability. Compare medians within this run.

| Sidebar | First open before | First open after | Cached before | Cached after |
| --- | ---: | ---: | ---: | ---: |
| Income Statement account | 2.561 s | 0.947 s | 0.806 s | 0.811 s |
| Balance Sheet account | 1.852 s | 0.920 s | 0.786 s | 0.799 s |
| Trial Balance account | 2.811 s | 1.534 s | 0.782 s | 0.729 s |
| General Ledger journal | 1.844 s | 1.610 s | 0.792 s | 0.107 s |
| Periods posted journal | 2.013 s | 1.509 s | 0.730 s | 0.073 s |
| Maintenance rule journals | 1.290 s | 0.949 s | 0.807 s | 0.127 s |
| Completed reconciliation | 2.423 s | 1.260 s | 0.743 s | 0.121 s |

The average of the seven first-open medians fell from 2.113 to 1.247 seconds. The Balance Sheet
sample's first account RPC payload fell from 605,535 to 92,114 uncompressed JSON bytes. It still
reported 2,767 matches, returned 150 lines on the first page and 1,000 on the continuation,
with no overlap between pages.

Journal lines, original-entry lookup and reversal availability can load in parallel after the
journal header. Direct journal and period-review links start their drawer reads alongside page
data. Completed reconciliation includes the statement metadata and records in one response.
Cached lists can render on their first React pass. Develop had no pending review or active
reconciliation draft available for a populated drawer timing.

After the changes, Maintenance Attempts reached its results state in 0.846 seconds on first
switch and 0.095 seconds when cached. Report analytics expanded from preloaded data in about
0.033 seconds with keyboard activation. These two paths have no before sample in this run.
