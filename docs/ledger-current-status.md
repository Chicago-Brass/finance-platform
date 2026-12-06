# Ledger status

This page summarizes the latest verified state. The [webhook contract](ledger-webhook-contract.md),
[category matrix](ledger-payment-category-matrix.md) and actual source describe behavior.
The [initial rollout](ledger-rollout-2026-10-30.md) and the earlier rollout sections below describe
historical configurations.

## Amex, Chase and vendor discounts

- Vendor card charges and no-vendor-bill purchases post to the card selected in FIN: AMEX
  (231.101) or Chase (231.102). Card statement payments debit the single issuer identified by all
  linked mini-payments and credit the selected funding bank for the net statement payment.
- Card cashback and negative statement discounts debit the issuer and credit Misc. Income
  (010.001). Accounting records that use a bank for ordinary miscellaneous receipts stay in the
  standard AR flow. The AP discount uses its negative invoice share of the linked card payment.
- Product and sales-tax bills book the gross obligation before early-payment discounts. The
  settlement posts its net payment. The paid Discount line posts a separate AP debit and
  004.011 credit.
- New automated card postings use the issuer liabilities. The legacy clearing account remains
  available for historical reads and reversals.

- Staging treats FIN Software (151.200) as an operating expense. EXP-01 and EXP-02 include it for
  eligible AP Expense bills and settlements. The fixed-asset routes exclude it. The six Amex
  software bills and their settlements have been reconciled in staging.

## Receipt allocation and freight corrections

- INV-05 customer receipts are evaluated by accounting date, then by record ID. Each invoice
  receives its own journal line pair. An eligible receipt can post before opening AR is recorded
  when the linked invoice has a verified amount and date. Missing source data and unresolved
  earlier receipts still surface as errors.
- For overpayments of $1 or less, the full receipt posts to cash and AR. The journal notes identify
  the residual for manual adjustment. Larger verified excesses post to Customer Credits Held
  under INV-08. Historical credit applications and refunds remain manual reconciliation cases.
- EXP-04 splits billed Freight In from product COGS. Invoice-line freight takes priority. Purchase
  order freight is used only when one PO belongs to one bill and the totals agree. A normal retry
  leaves existing posted journals in place. Staging freight adjustments use the verified invoices
  dated through November 15, preserve AP, and link back to the original journals.

## November 23 environment alignment

- Production, staging and develop share the deployed ledger function source. The daily worker
  assigns depreciation to Overhead, accepts vendor AP Credit memos with or without a PO, skips
  shipments missing a transaction or linked item and reads eligible shipments by Ship Out Date.
  Vendor returns and repayments use the payment's selected account and its own date.
- Closed-period review persists pending journals, keeps them out of financial statements, and
  lets a reviewer approve the original date or choose an open-month posting date.
- The historical payment review confirmed 33 staging payments with $17,931.56 in excess card or
  bank postings. Twenty-three payments ($14,527.43) have old vendor credit memos missing the
  link to the bill they reduced. Keep the payment link and confirm the receiving bill before
  filling in **Credit Invoice Apply to What?**. The remaining ten were Amex payments ($3,404.13).
  That review led to separate [maintenance issues](https://finance-platform-git-staging-chicago-brass1.vercel.app/progress?tab=issues).
  The unique affected total counts each payment once.
- Develop was reset to zero journal entries and lines. Production owns daily scheduling and FIN
  writeback. Staging keeps its historical journals and its maintenance issues.

## Commit cleanup and migration alignment

The eight unrecorded increments from the current changes are consolidated into
`20261112195115_finalize_expense_invoice_catalog.sql`. All 22 earlier hosted migration versions
are preserved. The final migration replaces superseded settlement metadata with the approved
current-payment allocation, preserves the reviewed accounts/selector and deposit index, and
contains no journal deletion or source-data update.

The hosted state was independently checked against all 37 operating account rows, 37 selector
members, the rule selector, 16 affected catalog rows and the deposit index. Because those changes
were already applied, only their migration-history record was added. The stored full SQL hash
matches the repository file. The consolidated migration and seed passed all 102 disposable
checks; 70 focused category/report checks and frontend/Edge TypeScript also passed.

The hosted hygiene audit found no public base tables without RLS, temporary helper functions or
retired Expense/Invoice catalog rules. Only the four expected Edge functions are deployed.
AGENTS.md and knowledge-base guides now describe the current webhook and six reversal senders.
No financial or Airtable source values were cleared during cleanup. The dashboard Health and
Security Advisors report zero errors. The existing Auth warning remains: leaked-password
protection is disabled; authentication settings were not changed by ledger cleanup.

A separate policy-only migration, `20261112200004_optimize_app_user_policy.sql`, caches the
complete JWT email expression in one statement-scoped subquery. It preserves the authenticated
own-email predicate and all grants. Twelve disposable report/security checks passed, including
own-row isolation, an InitPlan proof, denied anonymous access and unchanged member report reads.
The cleanup also corrects two stale test-only privilege signatures to include the Branch argument.

## Final Expense and Invoice Entry review

The latest review checks all 37 registered rules: 30 fully implemented/enabled, two functioning
asset partials disabled, and five deferred rules disabled. All referenced FIN source fields and
six source metadata/reversal field sets exist. Vendor/client/staff/transaction/PO/state mappings,
signed amounts, accounting dates, branch attribution, journal grouping and source ownership
were traced through the shared writer and reversal code.

Corrected dynamic FIN 525300 / 922000 account translation in card purchases, prepaid use-up and
non-product invoices. The existing Operating Expense mapping already translated these identities;
all affected category outputs now use the same approved mapping. New regression cases failed
before the fix and passed afterward. No category filter or amount formula changed.

The live review removes stale extra Expense notes, records the confirmed separate Product /
Non-Product payment policy, and aligns manual webhook trigger documentation and account maps.
Deferred/red and excluded/black rows remain unchanged. Current checks passed: 109 focused
worker/category/source tests, 102 disposable database checks, 11 native reversal mocks, frontend
TypeScript and all four Edge entrypoint TypeScript checks. `ledger-daily` v24 is ACTIVE and all
29 downloaded worker modules match local source. Only seven rule metadata rows changed;
operational switches and all 235 journal headers / 470 lines were preserved. No hosted financial
test was run. A fresh workbook export verified 57 Expense cells and seven Invoice Entry cells,
including bold tags. Every unrelated value and formatting property, including deferred and
excluded rows and all other worksheets, was unchanged. Native configuration readback confirmed
all six source reversal automations ON and all replaced ledger posting automations OFF.

## Shipping deposit cap

INV-14 / Invoice Entry row 4 is fully implemented and enabled for the new FIN Shipping Records
source. It follows Transaction.Invoices to one AR Product Deposit Invoice and totals linked
MTAs.Extended Sell Price. Positive recognition is capped by that invoice's remaining posted
221.100 liability, including reversals. The database rechecks that cap under the same source
lock as deposit funding, so concurrent shipments cannot consume the same available balance.
Ambiguous transaction/deposit links stop before posting; a source without an available deposit
skips and can be retried later. Negative source amounts remain signed.

The new five source metadata/reversal fields and sixth native reversal automation are live.
The partial GIN invoice-reference index is applied. The catalog enables 22 Expense and eight
Invoice Entry rules; the two working asset partials remain disabled. `ledger-daily` v23,
`ledger-payment` v22, `ledger-reversal` v10 and `ledger-periods` v5 are ACTIVE; periods retains
JWT verification. No external scheduler was enabled.

The disposable database suite passed 102 checks, including concurrent caps, replay, reversal,
period approval and failed-writeback compensation. Another 57 focused checks, 11 native sender
checks, frontend TypeScript and all four Edge entrypoint TypeScript checks passed. A deployed
no-write preview read the new table graph successfully and skipped a shipment whose linked
deposit has no available posted balance. No hosted financial posting or checkbox reversal was
performed in this cutover. All 36 downloaded runtime files match local code; hosted journal
counts remain 235 headers and 470 lines. A fresh live workbook download verifies only Invoice
Entry row 4 content changed, with bold section tags/account labels and a white background.

## Vendor return credits

Invoice Entry row 9 (INV-08) is fully implemented and enabled. It requires Invoice Type AP,
Vendor Type AP - Credit and a nonempty Related Purchase Order. It debits Accounts Payable
211.100 and credits Inventory - Pending Return Processing 131.400. Amount is the negated
Invoice Amount, not ABS; Invoice Date, branch and reference arrays come from the source invoice.
The existing invoice-owned journal links, deduplication and dedicated reversal apply unchanged.
Price-only credits without a PO (INV-09, row 10) remain deferred and disabled.

`ledger-daily` v22 is ACTIVE, with all 28 downloaded runtime files matching local source. The
catalog enables 22 Expense and seven Invoice Entry rules. Focused category/query checks passed
34 cases; the disposable database suite passed 97 cases, including invoice-owned credit posting,
exact retry and opposite-entry reversal; TypeScript passed. No currently qualifying PO-linked
AP Credit exists in FIN, so no hosted positive posting was attempted. Three deployed GET-only
previews excluded non-PO credits and left all 235 journal headers and 470 lines unchanged.
The live row's account labels, source, sync triggers, field mapping, notes and Fully status were
read back from a fresh workbook download; bold tags and the white background were verified.
No external schedule was enabled.

## Operating expense allowlist

Expense rows 2/3 now share 37 reviewed FIN account numbers, hardcoded in
`rules/expense-accounts.ts`. Dedicated payroll, bank-fee, depreciation, income-tax and deferred
bad-debt accounts are excluded; COGS was already excluded. The 14 approved FIN checkboxes were
unchecked and read back, leaving exactly 37 checked accounts. The checkbox is not queried by sync.

EXP-01 is fully implemented and enabled. Twenty-eight missing Supabase expense accounts were
added with source identities and reporting classifications. FIN 525300 maps to 525.300 and FIN
922000 maps to 922.000 to satisfy the existing dotted account-code contract. No global writer
normalization or source amount/filter behavior changed.

The operating-expense release v21 was verified against all 28 downloaded runtime files. The focused
category/query/runner checks passed 102 cases, the disposable database suite passed 96 cases,
and TypeScript passed. Five deployed GET-only previews (three invoices and two payments) matched source accounts,
amounts and dates. The two catalog mappings and live Expense worksheet were updated. No live
journal posting or reversal test was performed for this allowlist change; existing journals and
lines were unchanged. No external scheduler was enabled.

## Current customer payment allocation

Invoice Entry rows 3/6 use current Payments.Amount multiplied by the matching invoice batch
proportions, with deterministic cent remainders across category groups. Company policy requires
repeated payments to link the same invoices with unchanged amounts. Cumulative Total Paid Amount
is no longer read by these handlers. AP and non-product payment mappings are unchanged.

The allocation release v20 was verified against all 27 downloaded worker runtime files.
Twenty-one Invoice Entry category checks, 95 disposable database checks and TypeScript passed.
Six deployed read-only previews matched independent integer allocation calculations. Existing
235 journal headers, 470 lines and the six sources' metadata remained unchanged by those previews.
The catalog, repository chart mappings and live workbook amount cells reflect the new formula.
No external schedule was enabled.

## Expense and Invoice Entry validation - 12 November 2026

The live catalog enables 21 fully implemented Expense rules and six fully implemented Invoice
Entry rules. All 44 other catalog rows remain disabled. Partial/deferred rules and Payment-sheet
rules were not part of this posting test; no external scheduler was activated.

Targeted webhook calls posted 187 actual sources across 20 rules, creating 206 original journals
and 412 lines. All 109 invoice, invoice-line and depreciation sources posted before any payment.
Twenty-six complete AP component groups cleared exactly; 21 AR pairs cleared exactly and two
retained source-supported unpaid/overpaid balances. All source journal links were read back.

Twenty-five actual Airtable Reverse Ledger checkboxes created 29 matching reversal journals.
The final test dataset contains 235 journals and 470 lines, with all originals retained. Raw
journal aggregation, trial-balance RPCs, both report builders and the production browser reports
agreed after each posting batch and each five-source reversal group. All 67 accounts appear
once in their appropriate financial report. This test dataset is not a complete Airtable ledger.

Fresh targeted replays added no journals; an exact two-journal writer replay returned duplicates,
and a changed financial packet returned HTTP 409. One actual posting writeback failure left no
orphan journal after compensation and succeeded once on retry. The JSONB request-scope comparison
was corrected to compare source/date values rather than object serialization order.

`ledger-daily` v19, `ledger-payment` v21, `ledger-reversal` v9 and `ledger-periods` v4 are ACTIVE.
All 34 unique downloaded runtime source files match local source. The existing shared secret is
reused. Final focused checks and TypeScript passed; the disposable database suite passed before
the final cache-only change. Targeted calls now retain linked-record reads within the invocation
while refreshing the owning source between category evaluations.

Live gaps remain: six full rules have no qualifying source, EXP-23's available samples lack an
open accounting period, and no eligible 401K line was found. Negative Product invoices remain
preview-only pending classification. Invoice Entry settlement rows now use current Payment Amount
times matching invoice batch proportions. Repeated payments must link the same invoices with
unchanged amounts; this replaces the cumulative Total Paid Amount calculation. Corporate remains
a stored branch, is not mapped to Overhead, and
is not offered in the report dropdown. Consolidated includes every stored branch.

Earlier dated sections below describe their own historical implementation and datasets.

## Payment mapping refresh - 7 November 2026

The current Payment changes preserve signed source amounts, use invoice-line account groups for
staff and debt payments, implement invoice-owned interest and inclusive small-balance write-offs,
and retain the three native event triggers. The workbook's daily 11 PM schedule remains a draft.
See [Payment category audit](payment-category-audit.md) for current filters, mappings, tests and
remaining scope; older sample totals below describe the earlier mapping version.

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

Journal header and line audit URLs open the same FIN table record that owns the journal IDs and
reversal controls. Audit URLs do not affect replay equality, and retries reuse the original journal.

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
| PAY-15 | Salary, W2 tax and 401k liability groups work; benefits and wire/FX fees remain excluded. |
| PAY-23 | Bank/recovery account selection remains undefined; FIN account 122.100 was missing when checked. |
| PAY-14 | Payroll category deferred. PAY-25 interest is implemented with signed Invoice Amount and invoice-owned identity. |
| PAY-16 / PAY-18 | Implemented with invoice-line principal/interest account groups. Ambiguous shared interest fails; partial payments use the chart's full line totals. |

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

## Shared automation audit - 7 November 2026

All nine Company Ledger automations were inspected live and remain ON with their current native
events, input bindings, URL and shared secret. All nine published script copies were reopened and
copied back for exact comparison with local source. Migrated categories are absent from retired
senders. The daily 11 PM Central schedule remains deferred.

The rounding/sign/account-grouping/branch fixes and explicit partial-handler comments are
published. DUAL ENTRY migrations 20261107022920 and 20261107023520 are applied and recorded;
ledger-payment's updated ledger.ts was independently read back. Existing journal/line counts,
debit/credit totals and scalar references were preserved. All business references now persist as
arrays, including state_ref; active is an account label only. No historical references were inferred.

Current checks pass: 35 disposable database posting tests, 12 report-read/security tests, 16 HTTP/
journal-detail checks, targeted native script checks, TypeScript and whitespace validation.
No historical payment/invoice checkbox was retriggered and no hosted financial posting test was run.
The temporary read-only probe found no eligible Create Entry test record and did not execute; its
source was replaced with the proper Expense script before publication.

See the [infrastructure audit](automation-infrastructure-audit.md) for the complete ownership and
implementation-state tables, possible Expense row 3 overlap, and remaining chart blockers.

Invoice Entry I5 was restored from the approved freight mapping. A fresh workbook download
confirmed I5 was the only changed cell value and J5 remained unchanged; section headings are bold.
