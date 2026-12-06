# Release verification

## 4 December 2026 ledger amount adjustments

The four Finance Edge Functions were deployed from one verified source bundle. Each function
was downloaded from production and develop and its runtime modules compared with the release.

| Function | Production version | Hosted develop version |
| --- | ---: | ---: |
| ledger-daily | 119 | 196 |
| ledger-payment | 61 | 129 |
| ledger-periods | 41 | 110 |
| ledger-reversal | 29 | 97 |

Production retains the 11 PM America/Chicago dispatcher and the native Airtable reversal
endpoints. Develop has no cron. The seven Airtable amount formulas were read back, including
zero detection. The worker validates the amount returned by the snapshot update before clearing
pending writeback. Rule progress records successful evaluation for each matched rule, while
the journal itself identifies which rule and entry key produced a difference.

The independently reviewed hosted matrix passed 291 lifecycle cases using the release source,
mocked Airtable and real rollback-only database transactions. Cases covered first posting,
exact journal ownership in split payments, repeated changes, writeback recovery, date and branch
review, cleared cash, explicit reversal and repost. A separate 203-case contract pass covered the
enabled rule catalog, including review outcomes and guidance-only codes. All 307 local automation
tests and Edge type checks passed. Temporary QA functions were removed. Both environments were
checked for leftover fixture journals, cancellation rows, posting requests and reconciliations.

Read-only production previews returned the expected ordinary product payment. Two historical
product payments include negative vendor credits directly on the payment. The bill-only rule
returned the gross bills for those payments while the existing journals and new snapshots
retained the net cash. Continue to reconcile those historical credit applications through the
existing manual process. Production previews made no database or Airtable writes. An actual
production amount correction remains to be observed.

## 18 November 2026

The Progress and Period Management release was merged through
[PR 6](https://github.com/Chicago-Brass/finance-platform/pull/6). Vercel confirmed main commit
`149704c` Ready in Production and assigned it to the live finance URL. Signed-in browser reads
loaded both Progress and Periods with their current catalog and journal data.

Production and develop Auth both read back a seven-day session timebox (168 hours), with the
existing one-hour access-token lifetime. Auth health checks returned 200 on both projects.

Independent security reviews covered Auth/API authorization, database grants/RLS, posting and
reversal endpoints, browser data handling, exports and dependencies. Confirmed signout and
cancellation defects received separate reproductions, minimal fixes and a second review. The
cancellation migration was applied to both databases; financial rows, period states and rule
activation remained unchanged. Private cancellation metadata is not accessible to browser roles.

The follow-up checks passed: 197 app/report/auth tests, 142 disposable financial database tests,
11 native reversal checks, TypeScript, whitespace checks and an isolated production build.
Independent database reproductions also confirmed that cancellation prevents stale first posts
and later approval of withdrawn pending postings. No live financial entries, period changes or
Airtable writes were used for this security verification. Credential changes are a separate
operation; a source review does not rotate credentials.

## Historical report cleanup - 6 November 2026


Date: 2026-11-06. Scope: current local `develop` report/UI changes.

## Result

Source review, automated checks, production build and both statement exports pass. Final all-page
visual sign-off remains incomplete because browser control intermittently returns stale captures
and then times out. This document does not certify a remote deployment or hosted schema state.

## Cleanup

- Statements require `get_trial_balances`; missing RPCs surface a data error instead of invoking
  the obsolete per-period retry path.
- Balance Sheet builders require each snapshot year's prior-year baseline. Missing baselines
  fail explicitly rather than assuming a zero baseline.
- Removed the sample-data flag and its unused UI/export branches, the whole-dollar formatter,
  the retired Trial Balance activity option, unused T-Chart date props and unused styles/assets.
- TypeScript now rejects unused locals and parameters.
- Active input validation, financial guards, auth/error boundaries and the public `/login`
  bookmark redirect remain. Applied schema history and existing database APIs were not deleted.
  The current application does not call the older `search_ledger` or posting/reversal RPCs.

## Export verification

Excel and PDF buttons exist on Income Statement and Balance Sheet. Trial Balance, General Ledger
and T-Chart have no export buttons; this pass does not add new export features.

- Excel uses the same visible rows as the report, retaining the report's complete financial
  totals. Hidden detail rows are disclosed in the workbook.
- Text remains literal inline strings; monetary/percentage values remain numeric, and missing
  values remain blank. Invalid XML controls are removed. Long labels wrap.
- The independent synthetic workbook read checked 120 rows, 14 columns, cents, percentages,
  blanks, frozen panes, repeated headers, the logo and absence of formulas.
- Real Chrome downloads for both statements were opened as ZIP/XML. The Income Statement's
  13 numeric columns matched its displayed final net. All 11 monthly Balance Sheet columns
  reconciled assets to liabilities plus equity.
- Native Chrome PDF previews were inspected for full-year monthly Income Statement details
  (3 pages) and monthly Balance Sheet details (6 pages). All columns were present and table
  headers repeated. The skip link no longer overlays printed rows. Navigation, filters and
  analytics are hidden. Chrome's own header/footer settings remain user-controlled.

## Checks

| Check | Result |
| --- | --- |
| App, component, report, export and middleware tests | 148 passed |
| Edge HTTP/auth/error tests | 9 passed |
| Disposable database reporting/security tests | 11 passed |
| Disposable database direct-posting tests | 26 passed |
| Airtable mock validators | All 5 runners passed; no live events |
| TypeScript, including unused-code checks | Passed |
| Whitespace check | Passed |
| Isolated optimized Next.js production build | Passed |
| Independent final source review | No release blocker found |

The disposable database runners loaded the migration chain and reference seed, and removed their
own containers. They did not reset a shared database or write hosted journal records.

## Browser coverage and remaining limits

Chrome used the Jeric profile and the signed-in account. Checks covered the navy header,
Income Statement annual view and prior-year Movement, Balance Sheet date presets, annual
snapshots and prior-quarter Movement, analytics collapse/restore, and account drilldown totals.
The optimized build was served separately from the development server for export verification.

The current Trial Balance loaded 61 accounts and its balanced totals. Remaining checks are a
complete General Ledger/T-Chart interaction pass, narrow-layout review, and reliable console/network
inspection. Native control timed out during the final Trial Balance interaction, so cleanup of
the remaining agent QA tab could not be verified. Do not describe these unfinished checks as passed.

No commit, push, hosted schema change, Airtable publication or Vercel deployment was performed.

## Release preflight

Authenticated live reads against DUAL ENTRY verified `get_trial_balances`, `filter_ledger` and
`count_ledger` with their current input signatures. Full counts match the independent ledger
view, and journal search plus account-type/amount filtering match their counts. No missing
runtime database update was found. The management token is expired, so this check establishes
deployed reporting behavior rather than a fresh migration-history or full-schema comparison.

The verification above preceded the separately authorized main release. Its browser limits
remain applicable; merging or deployment does not turn unfinished visual checks into passed ones.
