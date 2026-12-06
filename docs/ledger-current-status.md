# Ledger status - 4 November 2026

This page summarizes the latest verified state. The [webhook contract](ledger-webhook-contract.md),
[category matrix](ledger-payment-category-matrix.md) and actual source describe behavior.
The [initial rollout](ledger-rollout-2026-10-30.md) is historical evidence, not current deployment state.

## Local financial reports - 4 November

The develop branch connects Income Statement and Balance Sheet to authenticated, posted
Supabase trial balances. Account groups use the live chart of accounts, including contra-account
signs and interest below operating income. Dynamic years/dates replace workbook/forecast cutoffs;
branch filters are removed for now. The shared report renderer and exports keep their contract.

The current goal is correct page queries, field mappings, account groupings and filters against
the existing database dataset. Airtable synchronization and business-data completeness are outside
this frontend work.

Twelve focused report checks and TypeScript passed. Independent journal-line SQL matches 2026
net income/current-year earnings of -43.16, prior unclosed earnings of -87.45, and both Balance Sheet
sides at 26084.00. Browser checks covered 2025/2026, annual summary and quarterly as-of balances.
Trial Balance matched all 61 accounts at 2025-12-31 and 2026-11-03. General Ledger matched all
64 lines for 2025 and 128 lines for 2026, including displayed fields and 2026 audit links.
T-Chart matched all 58 catalog rules and their displayed mappings. Export downloads were not retested.

Migration 20261103214849_add_journal_line_branch is applied and recorded in the hosted migration
history. All 192 existing branch values remain NULL; 85 journal headers and debit/credit totals
are unchanged. There is no branch attribution/backfill, posting-rule change, or hosted frontend
deployment in this work. See [report data and mappings](ledger-reporting.md).

## Logging fixes - 4 November

Payment Sent prints its match summary before the first webhook. Its shared sender prints each
acknowledgement immediately, including journal IDs, before moving to another invoice packet.
Responses are no longer buffered until the whole run succeeds. A later failure still fails the
run; already acknowledged packets remain visible in the console. Posting payloads and retries
are unchanged.

ledger-payment version 7 is ACTIVE. Unexpected service failures log a sanitized error code and
the valid FIN source record ID, when present. Raw error messages, stacks, credentials, headers
and payloads are not logged. Client responses and the posting service are unchanged.

Forty-eight Sent/settlement checks, seventeen fixture payment replays, the existing payment
checks and nine HTTP checks passed. New regressions cover a later failed cash/credit or invoice
request and safe server logging. The deployed Edge sources match the four local modules.
No financial records were changed or production failures triggered for testing.

## Invoice Entry trigger migration - 4 November

T-chart notes were updated first and downloaded for verification: ten H/I cells changed.
After implementation K2/K4 were marked Fully. Final comparison found only these twelve
meaningful value changes, plus trailing whitespace in H6, with no out-of-scope style changes.
Rows 2/4/5/7/8/9/10/11 now use Create Entry checked.
The new invoice-entry.js uses automation wflGhhBFp5RFocKAC, action wacOwcm9tAerUy2NA.
Inputs are native trigger invoiceRecordId and ledgerWebhookUrl, with the existing secret.
The source uses invoice-owned entry_requested packets, supported by the existing receiver.
Saved source, inputs, secret and OFF state were read back. The old ON script also matched local
after removal. The live catalog contains INV-01/03 and active/postable 132.100/211.100/211.200.

Rows 2 and 4 are implemented with the native currency rollup Total Received Not Yet Invoiced
(fldUFz9w6y184Sn7h), > 0 / = 0 respectively. Amount is Invoice Amount, date is Invoice Date;
accounts are Dr 211.200 / Cr 211.100 and Dr 132.100 / Cr 211.100. Row 5 retains the chart's
AP Product filter and may match alongside either row; no freight-only filter was invented.
Row 10 retains its known filters and explicit unresolved credit-account error.

The old Invoice Created source now contains only row 6's unresolved outbound-shipping handler.
Rows 3/12 remain unmapped. Nineteen focused native mock checks and eight receiver HTTP checks
passed. No invoice checkbox was toggled and no hosted journal was posted for testing.
Historical created-event INV entries may conflict if re-requested under entry_requested;
source/rule identity is retained and historical journals were not changed.

## Expense Create Entry - 4 November

The user-approved first phase covers only Invoices.Create Entry, in automation
`wfljsMLxiID5vnmsg`, action `wac4oanK56ColQUF7` (Expense | Invoice Create Entry).
`airtable/expense-entry.js` contains eight isolated CORE category handlers, cached native FIN reads,
one supplied-pair webhook sender and display-only HELPER functions. Invoice Date supplies the entry
date for every category. Invoice IDs and line/account joins use fresh verified field IDs.

Rows 8 and 10 implement EXP-07 offshore/1099/owner payroll and EXP-09 bonus/commission, using each
matching line amount and source-line reference. Rows 2/6/7/12/13/14 have explicit Not yet implemented
errors for their chart clarifications. All category preparation finishes before POST, so a matching
blocker cannot leave a partially posted invoice. Rows 3/4 use different primary events and are deferred.

ledger-payment version 6 is ACTIVE and accepts the invoice-owned entry_requested event. Downloaded
deployed sources match all four local runtime files. This is a generic invoice event extension;
there is no new accounting router, database posting function, schema change or catalog write.
The EXP catalog rules already exist. Only 005.102 is absent in the hosted account catalog; FIN's
missing-account clarifications remain blocked as requested even where the ledger account exists.

Thirteen new sender checks, the existing thirteen invoice-created checks, eight HTTP checks and
twenty-six disposable database checks passed. The database test proves created and entry_requested
can coexist on one invoice with independent category sets, exact retries, concurrent deduplication,
source validation, line refs, invoice audit URLs and no generated notes.

All four pre-existing automation scripts were read through their browser editors and matched the
local sources. Their source code was not replaced. The payment automations and Invoice Created were
observed ON; the new Expense Create Entry automation remains OFF. No financial record, checkbox or
hosted journal was changed or posted for testing. Evidence is under
`scripts/outputs/expense-ledger-implementation-2026-11-04/`.

## Runtime and automation ownership

The following runtime and installation details describe the preceding October rollout; the
expense section above and the current Airtable state supersede its version/state statements.

DUAL ENTRY is Supabase project inzobaubbikyiekcfarj. ledger-payment version 5 is ACTIVE. The
downloaded deployment matched all four local runtime files after publication. It authenticates
with the existing shared webhook secret, validates supplied pairs and writes directly in one
transaction. No new posting RPC, automatic reversal or category router is involved.

| Automation | Source | Primary trigger | State at latest saved-source verification |
| --- | --- | --- | --- |
| Payment Sent | airtable/payment-sent.js | Sent checked | ON, one script action |
| Payment Cancelled | airtable/payment-events.js | Cancel Payment checked; eventType cancelled | ON, one script action |
| Payment Reconciled | airtable/payment-events.js | Reconciled checked; eventType reconciled | ON, one script action |
| Invoice Entry Create Entry | airtable/invoice-entry.js | Create Entry checked | OFF, saved source verified |
| Invoice Created | airtable/invoice-created.js | Invoices record created | ON; row 6 blocked |

Invoice Paid and the standalone Payment Returned automations were deleted after consolidation.
Sent owns payment movements and invoice-owned credit/rebate totals. AP returns use Sent plus
Return Payment (AP). The event script rejects unsupported eventType inputs; returned remains valid
metadata at the generic receiver boundary, but has no separate active automation.

All scripts retain CORE category handlers, UTILS for reads/calculations/transport and HELPER for
logs. The senders use native FIN reads only, select stable field IDs and do not write Airtable records.

## Names, notes and audit links

Invoice and source-credit queries select Invoice ID, the primary display field fldMZyzqDidRujeZS.
A native read-only probe reproduced Unnamed record without that field and returned the correct
names with it for all four vendor-credit invoices from the live test. Mock checks reproduce the
same selection dependency. This affects new descriptions and invoice/source-credit logs;
existing posted descriptions remain unchanged on replay.

Airtable does not generate or send notes. Supabase retains optional header/line notes support.
Structured reference IDs and plural arrays remain in the payload. Current journal reference
columns store singular IDs; plural-reference and branch persistence are still deferred.

Every payment-triggered journal header and line audit URL opens the triggering FIN payment. Invoice references
and invoice-owned duplicate identity remain separate. Audit URLs do not affect replay equality;
retries retain their original stored URLs and descriptions. Posted journals are not backfilled.

## Invoice-entry implementation - 31 October (historical; superseded above)

The current chart resolves sheet rows 5/7/8/9/11: INV-04/06/07/08/10. They use Invoice Amount
(absolute value for row 9) and Invoice Date. Each category owns its filters, native reads use FIN
field/table IDs, and the generic Edge writer receives the final account pairs. Invoice-created
events identify invoiceRecordId, have eventType created and open the invoice as their audit link;
they never supply a fabricated payment ID. Payment-triggered invoice totals retain payment links.
No database schema, catalog, payment script or Airtable financial record was changed.

Invoice Created automation wflau6oB4awz7O23T has one action wacuGxuK7B716rxgH, with dynamic
invoiceRecordId, the existing webhook URL and Dual Ledger Webhook Secret. The saved code exactly
matches local source. It remains OFF. Row 6 throws until its freight-cost source is specified.
Row 10 has its AP Credit plus empty Related Purchase Order filter and a TODO, then throws until
the COGS/original-expense account choice is defined. Rows 2-4 and 12 remain unmapped.

Thirteen mocked native-script checks and 25 disposable-database tests passed, including all five
resolved invoice pairs, zero/no-op behavior, source validation, strict changed replay conflicts,
invoice audit attribution, concurrent duplicate delivery and existing payment cases. The HTTP
layer's eight checks and existing payment sender checks passed. No live invoice was posted.
No existing AP Assets or Related Purchase Order-linked AP Credit samples matched the fresh
bounded read. Record-created triggers can include initially empty invoices; the script evaluates
current fields once and does not re-run on later completion edits.

Evidence: scripts/outputs/invoice-entry-implementation-2026-10-31/, including the latest workbook,
live schema/catalog, saved Airtable code, automation screenshot and downloaded Edge sources.

## Latest live Sent test

The approved reset deleted the backed-up 24 old journals and 58 lines. Exact source IDs were
checked under a database lock before clearing both journal tables. Accounts, rules, periods,
schema, sequences and guard triggers were preserved.

Category-filtered discovery selected 25 unique payments using Payment Date: 22 from 2025 and
three from January-April 2026. No sample was later than July 31, 2026. Only Sent was toggled off/on.
Every flag was restored and financial dates, amounts and links were independently read back unchanged.

All 28 webhook requests returned HTTP 200 on version 4, with no runtime errors recorded. All
27 expected unique journals and 72 lines were verified against the current sender calculation,
including accounts, exact cents, date, scalar references, payment audit URLs, posted status,
balance and null notes. An invoice-owned credit correctly deduplicated across sample payments.

| Category | Payment samples | Unique journals |
| --- | ---: | ---: |
| PAY-01 Customer deposit | 3 | 3 |
| PAY-02 Payment after shipment | 3 | 3 |
| PAY-05 Client refund | 3 | 3 |
| PAY-07 Vendor bank payment | 3 | 3 |
| PAY-08 Vendor card payment | 3 | 3 |
| PAY-09 Card statement payment | 3 | 3 |
| PAY-11 Vendor credits applied | 3 | 4 |
| PAY-13 Vendor refund | 2 | 2 |
| PAY-16 Loan principal/interest | 3 | 3 |

One sampled vendor payment matched both PAY-07 and PAY-11. It posted the bank settlement and two
separate vendor credits, without another bank movement for those credits.

These tests preceded the invoice-name selection fix. The name fix has a separate native read-only
probe and mock regression coverage; it did not retrigger payments or rewrite the 27 posted journals.

## Blockers and untested scope

| Categories | Current boundary |
| --- | --- |
| PAY-10 | Discount Lines Total is known; bank/discount credit scope and split remain undefined. |
| PAY-15 | Salary/fee split remains undefined. |
| PAY-23 | Bank/recovery account selection remains undefined; FIN account 122.100 was missing when checked. |
| PAY-14 / PAY-25 | Payroll/Fidelity primary trigger and amount mappings remain undefined; handlers are not routed. |
| PAY-16 / PAY-18 | Implemented for separate single-account principal/interest invoices. Multiple accounts or shared interest between both principal types fail explicitly. |

No qualifying sample was found in the bounded date/category searches for PAY-03, PAY-04, PAY-12,
PAY-17, PAY-18, PAY-19, PAY-20, PAY-21, PAY-22, PAY-24 or PAY-27. This is a coverage limit, not proof
that those categories have no records anywhere. PAY-13 had only two usable samples. Cancelled
and Reconciled were intentionally not triggered in this run.

A matching blocked category aborts the run before posting. Category preparation precedes the first
webhook, but a later packet/network failure can occur after an earlier packet committed. Exact
retries deduplicate; financial changes require review. No correction policy is implemented.

## Verification evidence

Evidence is under the scripts workspace at /Users/jeric/Documents/GitHub/scripts/outputs/:

- ledger-payment-audit-link-2026-10-30/: version-4 download comparison, 23 database checks,
  eight HTTP checks and TypeScript checking.
- ledger-clean-retest-2026-10-30/: reset backup, selected-payments.csv, execution manifest,
  Sent write/readback logs, per-journal verification, Supabase invocation metadata and run history.
- ledger-invoice-name-fix-2026-10-30/: primary-field schema, four fresh invoice names,
  native before/after name probe and saved-source readbacks.

Local checks: node airtable/check.cjs and node airtable/check-invoice-settlement.cjs. The latter
has 46 behavior checks and replays 17 historical fixtures through a mocked fetch. No local check
posts to the hosted function. Live state must be reread before later changes.

## Prepaid expense creation - 4 November 2026

Expense | Invoice Created (wflkMzEKAzYbWQtMt) now runs expense-created.js and is ON. Its native trigger
is a new FIN Invoice; the category qualifies AP + AP - Expenses (Non-Sales Tax) + Mark as Prepaid
Expense? checked. Row 4 / EXP-03 posts Invoice Amount, Dr 135.000 / Cr 211.100, dated Invoice Date.
The input uses the native trigger record ID and the existing ledger URL/shared secret. The generic
receiver and active account/rule catalog already support this path; no Supabase changes were needed.

Six focused mocked checks passed, and saved source/input/secret/ON configuration was read back.
No live financial posting test was run. Chart H4/I4 already matched; the obsolete J4 missing-FIN-account
clarification was cleared because fixed ledger codes do not require FIN account links. Original A:G
notes remain unchanged. Evidence: scripts/outputs/prepaid-expense-implementation-2026-11-04/.

The separate ON Invoice Entry created automation still has its unresolved row 6 freight-cost handler
matching AP expense invoices. That independent handler was not changed by this prepaid installation.

## Bank-fee invoice entry - 5 November 2026

Expense | Invoice Create Entry (wfljsMLxiID5vnmsg, wac4oanK56ColQUF7) is ON with the published
expense-entry.js. Row 12 / EXP-11 keeps Create Entry + AP + invoice account 007.002. It uses the full
Invoice Amount and Invoice Date, Dr 007.002 / Cr the bank selected through Linked Payments ->
Account to Pay/Receive. FIN 112.100 maps to ledger 112.100; FIN 0747 maps to ledger 112.300.
All linked payments must identify the same supported bank; missing/mixed bank sources stop before
posting. The amount is posted once, independently of the linked payment amounts or Sent flags.

Row 2's generic placeholder skips a matched bank-fee category. No other category was implemented,
and existing blockers still abort the complete invoice run. Existing native invoiceRecordId input,
webhook URL and Dual Ledger Webhook Secret were retained. No receiver, schema or catalog change.

Nineteen native mocked behavior checks passed, including both bank mappings, same-bank multiple
payments, cents/no-op behavior, missing/ambiguous bank failures and existing category regressions.
Chart row 12 retains its primary filters, mapping is updated, resolved clarification is cleared,
and Done? is Fully. The final downloaded workbook is on Desktop. Evidence is in
scripts/outputs/expense-bank-fees-implementation-2026-11-05/. No live financial test was triggered.

## Reserve and tax invoice entries - 5 November 2026

Expense | Invoice Create Entry (wfljsMLxiID5vnmsg, wac4oanK56ColQUF7) is ON with published
expense-entry.js for rows 13/14. Row 13 / EXP-12 uses AP + account 007.005, Dr 007.005 / Cr 121.900.
Row 14 / EXP-13 uses AP non-sales-tax expense + one tax liability: federal 011.001/242.100 or
state 011.002/242.200. Each posts the full Invoice Amount once on Invoice Date, without payments.
An invoice with both tax liabilities fails. The generic operating placeholder skips these specific
matches. Other categories and blockers retain their prior behavior.

Fresh read-only catalog checks confirmed all six ledger accounts are active/postable and EXP-12/13
exist. FIN holds the filter accounts 007.005/242.100/242.200; missing fixed counterparts do not block
number-based resolution. No account, schema or Edge Function changes were required.

Twenty-four native mocked checks passed, including exact pairs/cents, no-payment behavior, source
refs, date handling, wrong filters, invalid amounts, zero no-ops, both-tax rejection and earlier
bank/payroll regressions. Saved source, unchanged inputs/shared secret and published ON state were
verified after reload. Chart rows 13/14 mappings agree, clarifications are cleared, and Done? is Fully.
No live record was toggled or hosted posting run. Evidence: scripts/outputs/expense-reserve-tax-implementation-2026-11-05/.
Development and documentation are in the isolated develop worktree finance-platform-expense;
the dashboard-controls checkout was not modified by this cohort.

## Payment vendor-refund bank - 6 November 2026

PAY-13 / Category - Payment row 14 now debits Payments.Account to Pay/Receive rather than fixed
112.100, and credits 211.100. Sent/AP/AP - Credit/supported-bank filters, Payment Date, amount
magnitude, source refs, allocation and webhook infrastructure are retained. The deployed Sent source
was compared with local before replacement; saved/published source and ON state were checked after.

Three fresh refund snapshots replayed locally: Tydix $806.30 and $170.18 to Fifth Third, Baldwin
$533.39 to Nickel. The sender carries FIN 0747 and the existing receiver resolves it to 112.300.
Fidelity is covered by mock regression; no qualifying real sample was returned. Existing payment
checks and 48 settlement checks/17 historical fixture replays passed. No live financial test or
historical journal update ran; changed-bank retries of previously posted entries require review.

The chart's row-14 Debit/Mapping are updated and its fixed-bank clarification is cleared. Unresolved
new payment cancellation/deletion-system notes were added to rows 7/13. No cancellation code,
cleanup automation, record data, schema or Edge Function was changed in this task. Evidence:
scripts/outputs/payment-refund-bank-fix-2026-11-06/. Local source remains in finance-platform-expense.

## Card expense row 3 - 6 November 2026

Expense row 3 / EXP-02 is installed in Invoice Full Paid (wflDvBP1auBa9c9PN), ON after a fresh
reload. Native trigger and CORE use computed Payment Invoice Status = Fully Paid. Inputs are the
native invoiceRecordId and ledgerWebhookUrl, with existing Dual Ledger Webhook Secret attached.
Saved source matches airtable/expense-paid.js. AP excludes Product/Credit; a linked payment must
use CC - Amex or CC - Visa. It posts full Invoice Amount once, on Invoice Date, debit the single
invoice account and credit 231.100. It does not add a Sent or manual-status requirement.

The generic receiver now accepts invoice eventType paid, separate from created/entry_requested.
No migration or category-specific database function was added. Management API access returned 401;
the signed-in dashboard was used. Published source was downloaded and compared exactly after
correcting an initial editor append; all other receiver files were verified unchanged. An unauthenticated
request reaches the authentication handler and returns 401. No hosted financial request was made.

Nine native checks, nine HTTP-handler checks and 27 disposable-database integration tests pass.
Six current card-invoice snapshots replayed offline, including Adobe 008.001. FIN 009.002 Travel
and 009.006 Dues are absent from the hosted catalog; no substitute or new account was created.
These remain the row's catalog clarification. No source invoices/payments were changed or retriggered.

## Posted-date correction clarification - 6 November 2026

Invoice Entry row 5 tracks a deferred correction question: changing Override Invoice Date after
posting does not synchronize the existing Supabase journal. The active invoice-entry.js includes
the same comment and footer note. This is a documentation-only change; filters, date field, payload,
retry conflicts and posted-journal immutability are unchanged. No date correction workflow is added.
