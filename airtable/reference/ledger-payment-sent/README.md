# Payment Sent category logger

Historical implementation notes. The quoted output paths refer to private evidence in the original workspace.

Native Airtable automation script for FIN. One input, `paymentRecordId`, maps to the trigger's
Airtable record ID in Payments. No PAT, REST request, Supabase call or data mutation.

Source: [log-payment-categories.js](log-payment-categories.js).

The script has three sections. `CORE` contains one function per category. Each function checks
its own filters, returns early if it does not qualify, then reaches the posting TODO comments
and pushes its matched result. `UTILS` holds field IDs, native data readers and `main()`.
`HELPER` formats the results array and console report.

Both payment scripts use the same `(data, results)` function signature and result schema.
`main()` reads shared data, calls each category in order, then prints the results. Categories
are independent, so a payment can match more than one. Supabase posting remains comments only.

## Flow

1. Read and validate the payment, including the multiple-Vendor-Type guard. Stop with a zero-match
   summary if Sent is unchecked.
2. Read linked invoice filter fields and account numbers once into shared data.
3. Call each category function. It checks payment classification before its invoice conditions.
   Shipment categories share one transaction read; invoice lines load only for AR Non-Product.
4. Qualifying functions push one result with all matching invoice/line IDs and filter values.
   All invoice conditions apply to the same invoice; line conditions apply to the same line.
5. Print the payment ID, match count, categories and relevant details.

Linked records are loaded by ID in batches of at most 100. Missing linked records cause an error
instead of producing an incomplete result. Tables, fields and joins use immutable IDs. Account
filters compare the linked account records' Account Number values rather than their display names.

## Approved scope

The current source is T-Chart.xlsx, Category - Payment, column H, downloaded 2026-10-29.
White-background black-text cells whose primary event is Payments.Sent checked are included:

| Row | Category | Implementation |
|---|---|---|
| 2 | Customer deposit | AR Product, Clear to Purchase YES, shipment date blank or Payment Date on/before first shipment |
| 3 | Customer payment after shipment | AR Product, Clear to Purchase YES, Payment Date after first shipment |
| 4 | Client overpayment | AR Refund/Credit, Credit to Another Order, payment Overpaid Amount > $1 |
| 5 | Small difference | AR Product, payment Overpaid Amount > $0 and < $1 |
| 6 | Client cash refund | AR Refund/Credit, Cash Refund |
| 8 | Vendor bank payment | Regular Payment, approved bank method, AP Product, PO or vendor link |
| 9 | Vendor card payment | Regular Payment, CC Amex/Visa, AP Product, PO or vendor link |
| 10 | Card statement payment | CC Batch Payment, linked mini-payments, payment bank account |
| 14 | Vendor refund | Payment AP / AP Credit and payment bank account |
| 16 | Offshore/1099/owner staff | AP Staff, specified salary accounts, manual AP status Partially/Fully Paid |
| 17 | Loan payment | AP Expense, account 232.100 |
| 18 | Line-of-credit draw | AR Non-Product, account 231.200 |
| 19 | Line-of-credit repayment | AP Expense, account 231.200 |
| 20 | Bank transfer | AP Expense, invoice bank account, payment bank account; user confirmed |
| 21 | Owner distribution | AP Expense, account 316.100 |
| 22 | Owner contribution | AR Non-Product, account 311.200 |
| 23 | Income tax payment | AP Expense, account 242.100 or 242.200 |
| 24 | Insurance claim receipt | AR Non-Product, account 122.100 |
| 25 | Security deposit payment | AP Expense, account 143.200 |
| 28 | Card rebate | AR Non-Product, same Non-Discount invoice line linked to account 004.011 |

Green vendor-credit row 12, separate cancellation/return rows, invoice-status row 11 and reconciled
row 27 are excluded. Empty/red cases are not inferred from their business names.

## Current limits

- Rows 2/3 now use invoice field `First Ship Out Date (from Linked Transaction)`
  (`fldXs88CyaF07XyWv`) and Payments.`Payment Date` (`fld0mYG8IMrDaNzdE`). The shipment lookup
  returns one M/D/YYYY text value. It is normalized to YYYY-MM-DD and compared as a calendar day,
  without timezone conversion. Same-day payments are deposits. Blank shipment means deposit.
  AR Product and linked transaction Clear to Purchase = YES remain required. The conversion uses the confirmed one-value M/D/YYYY lookup contract. A missing payment date
  when shipment is dated still fails instead of guessing.
- Row 20 uses the three user-confirmed criteria. It does not add a different-bank-ID requirement.
- Account 122.100 is absent in the current chart. Row 24 stays defined but cannot match until a linked
  account has that number. No account or substitute is created.
- Exactly $1 matches neither row 4 nor row 5. The script preserves those strict worksheet bounds.
- Row 4's title includes payments without invoices, but its filters require a linked AR credit
  invoice. It follows the filters, not an invented no-invoice branch.
- Multiple distinct source Vendor Types cause an error before any handler runs, even when the
  displayed Vendor Type is blank or an override is set. Repeated copies of one type are allowed.
  Multiple category matches remain allowed within that single vendor classification.
- Counts are categories, not ledger rows or cash allocations. This script does not yet decide debit,
  credit, amount, webhook payloads, duplicate prevention, reversals or event history.

## Setup and verification

Target: FIN automation `wflne8pBqyMXeoYI4`, script action `wacNc5NVvasbgYrTM`.
The automation is OFF, with Sent checked as its trigger, one Run a script action and no downstream
actions. The input mapping is already configured. Keep the automation OFF unless separately asked
to enable it.

Map `paymentRecordId` to the trigger's Airtable record ID. Paste the script, verify editor diagnostics,
then test the script action only. Testing this source reads records and prints logs; it writes nothing.
Do not run the whole automation if its actions have changed since inspection.

Local check:

```sh
node airtable-automations/ledger-payment-sent/check.cjs
```

Eight current FIN samples were refreshed by read-only queries on 2026-10-29 and replayed through
native-shaped mocks. Six cover rows 6/8/9/10/16/17; two mixed-type payments now correctly
fail the new guard. Replay: `node airtable-automations/ledger-payment-sent/check-live-fixture.cjs`.
The fixture and results are under `outputs/ledger-payment-sent-2026-10-29/`; this is local evidence,
not a run of the saved Airtable automation.

Native API compatibility was checked against the Table documentation inside the FIN automation
editor: `selectRecordAsync(recordId, {fields})` and
`selectRecordsAsync({recordIds, fields})`, maximum 100 record IDs per query.

Installed 2026-10-29 after user confirmation. `paymentRecordId` is mapped to the trigger's Airtable
record ID. Applied the editor's Format Document command and copied the formatted source back here.
Added a JSDoc summary type to fix empty-array inference; reloaded the saved action to refresh the
input type. The reloaded editor has no diagnostics. Local checks and the eight-sample replay pass.
The automation remains OFF. With subsequent user authorization, tested 10 already-sent 2026
payments natively in two batches of five, covering every category with qualifying current records.
All results matched independently searched API filter expectations: nine single-category payments
and one payment matching two categories. The source was then restored to the normal input-driven
entry point and read back from the reopened editor. No test harness remains in the saved script.

Console output is now one readable report per payment: category count/names, invoice names/IDs,
and relevant filter values. Select IDs/colors and duplicate JSON summaries are omitted. Mini-payment
links are summarized by count, and displayed numeric filter values omit floating-point artifacts.
The report uses dashed dividers and PAYMENT SUMMARY, MATCH, PAYMENT FILTERS, INVOICE, INVOICE LINE,
TRANSACTION and NOTES headers. Every label/value is on its own line, including separate invoice
name and ID lines and separate lines for each linked value. This layout was saved, independently
read back and tested successfully in Airtable with the two-category Classic Brass payment.

The earlier API search covered 2,240 Sent payments with Payment Date in 2026. Nine categories had
qualifying records and nine had none; rows 2/3 were still blocked then. Native test evidence and the CSV
report are under `outputs/ledger-payment-sent-2026-10-29/`.

Business-rule finding: all 11 current row-20 bank-transfer matches have the same bank on the invoice
and payment; they are Paychex records. Matching the confirmed three conditions does not establish
a real interbank transfer. The filter remains unchanged for user review. The subsequent payment-field routing update below supersedes the earlier mixed product/credit
overlap: such payments now fail the multiple-type guard.

Shipment update, 2026-10-29: enabled rows 2/3 using the new invoice lookup and the user's date rule.
Local checks cover blank, earlier, same-day and later payments, month/year boundaries, Clear to
Purchase NO, a shared payment with different invoice shipment dates, and invalid/missing dates.
Four already-sent 2026 payments also passed in the native Airtable editor, each with one match:

| Invoice | Payment date | First shipment | Result |
|---|---|---|---|
| INV - 9655, RJA Design | 2026-10-27 | Blank | Deposit |
| INV - 9149, Brass Tacks Studio | 2026-09-30 | 2026-10-19 | Deposit |
| INV - 9378, Langlas & Associates | 2026-10-19 | 2026-10-19 | Deposit |
| INV - 9232, Berliant Builders Inc | 2026-10-19 | 2026-10-12 | After shipment |

Restored the normal input-driven entry point after these tests and read back the saved source.
The automation remains OFF and the script still only reads records and logs categories.
Evidence: `outputs/ledger-payment-sent-2026-10-29/shipment-comparison.json` and
`shipment-native-tests-dom.txt` in the same directory.

Organization update, 2026-10-29: CORE now has 20 named category functions. UTILS contains config,
shared predicates, native reads and the runner. HELPER contains only reporting functions. Category
criteria and results are unchanged. Local checks and eight saved-fixture replays pass. The native
Classic Brass test still returns rows 8 and 14. Reopened the saved source and compared it exactly
to the local file; the original input mapping and OFF state remain intact.

Main-routing rewrite, 2026-10-29: all invoice groups and category conditions now live directly in
`main()`. CORE action functions contain only the requested posting TODO comments and result
logging. The field namespaces are descriptive (`PAYMENT_FIELDS`, `INVOICE_FIELDS`, etc.). Local
checks instrument the handlers and verify that only matching handlers are called. Eight saved
fixtures and five native Sent samples keep the same classifications, including all shipment-date
boundaries and the shared payment with two matches. Final source was reopened and read back.

Payment-field routing update, 2026-10-29: T-Chart H2:H28 was updated in place using only
Invoices.Invoice Type -> Payments.Invoice Type and invoice AP/AR Vendor Type -> Payments.Vendor Type
substitutions (22 cells). Both scripts read the raw AP/AR Vendor Type rollups to reject multiple
distinct types before classification. Invoice type/vendor fields and type-based invoice groups
are removed. Other invoice, account, line and shipment conditions remain. A fresh read found
23 mixed-type records among 2,241 Sent payments with Payment Date in 2026; those now fail explicitly.
Evidence is in `multiple-payment-vendor-types.json` under the output directory.

The payment-field routing source was formatted in Airtable, saved, reopened and compared exactly
to the local source in all four automations. Editor diagnostics are clear. Native Sent tests passed
for the four shipment boundaries and an AP bank payment; the mixed AP Product/AP Credit sample
failed with the intended error before category handling. Returned, Cancelled and Reconciled
samples retained their expected 1/0/0 category counts. All four automations remain OFF.
No financial records were changed and no Supabase call was made.

Category-owned filters refactor, 2026-10-29: filters moved from `main()` into the corresponding
CORE functions. Their signatures are now `(data, results)`. Main only orchestrates shared reads,
category calls and reporting. Transaction reads are cached for the two shipment categories;
Clear to Purchase and date comparison stay inside each category. Existing routing, logs, multiple
matches, raw Vendor Type validation and read-only scope are preserved. Earlier main-routing notes
above describe the prior structure.

Saved and independently read back the category-owned filters in all four FIN automations.
Editor diagnostics are clear. Five native Sent samples retained their previous classifications;
the mixed Vendor Type sample raised the intended error. Returned/Cancelled/Reconciled samples
retained 1/0/0 matches. Local routing checks and the eight-sample fixture replay pass.
The normal input-driven entry points are restored. All four automations remain OFF;
no record writes or Supabase requests were added.

Data-based simplification, 2026-10-29: fresh reads covered all 11,268 payments, 9,311 invoices
and 119 accounts. Native inspection confirmed raw Vendor Type arrays (including null entries)
and the one-value shipment lookup. Both scripts now flatten/filter native rollup arrays directly;
CSV splitting/trimming is removed. The shipment converter reads text and split/pads its known
M/D/YYYY format, with no regex or calendar round-trip. All 6,532 populated values were valid.
Single-code account tests use equality. The unused GL Account read, tiny invoice-reader wrapper,
duplicate Sent log check and select/link ID fallback were removed. Empty-link normalization,
numeric blanks, missing payment dates, missing records and the multiple-type error remain.
The before/after replay of all payments for four events (45,072 runs) has identical results,
logs and errors. See `outputs/ledger-payment-sent-2026-10-29/data-simplification/review.md`.

The simplification is saved in all four FIN actions and was independently read back exactly.
Editor diagnostics and native sample tests pass. All four automations remain OFF; no financial
records were changed and no Supabase request was made. Normal input-driven entry points remain.
