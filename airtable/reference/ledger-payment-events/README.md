# Other payment event loggers

Historical implementation notes. The quoted output paths refer to private evidence in the original workspace.

[log-payment-events.js](log-payment-events.js) is one native, read-only Airtable script used by
FIN's Payment Cancelled, Payment Returned and Payment Reconciled automations. The existing Sent
script stays separate. Nothing is written to Airtable or sent to Supabase.

Map `paymentRecordId` to the triggering payment's Airtable record ID. Set `eventType` to the fixed
string for the automation:

| Automation | eventType | Category |
|---|---|---|
| Payment Cancelled | cancelled | Row 13 for AP; row 7 for Sent AR / AR Product payments |
| Payment Returned | returned | Row 13 for AP |
| Payment Reconciled | reconciled | Row 27 when Reconciled Amount Discrepancy is nonzero |

The matching event checkbox must still be checked. A run never evaluates a different event merely
because that payment has other checkboxes checked. Positive and negative reconciliation differences
qualify; zero does not. AP cancellation/return uses Payments.Invoice Type, as specified in T-Chart.
AR cancellation uses Payments.Vendor Type. No invoice query is needed for any event in this script.
The raw AP/AR Vendor Type rollups reject multiple distinct types before any handler runs, even
when the displayed Vendor Type is blank or overridden. Missing payment identities fail the run.

`CORE` contains one function per category. Each checks its filters and returns early when it
does not qualify. Qualifying functions reach the posting TODO comments and push their results.
`UTILS` holds field IDs, the shared payment reader and `main()`. Main calls the three category
functions in order, using the same `(data, results)` signature as the Sent script. `HELPER`
formats the results and display-only no-match reasons.

`loadPaymentData()` returns the payment and its classification as one object. There is no
rule-definition array, eligible-category loop or generic router. Supabase posting remains TODO
comments only, after each category's filters.

The client-cancellation reversal account is still unresolved between Customer Deposits 221.100 and
AR 121.100. The script logs that note without choosing an account. Discount/manual-status and
credit-link events, payroll and Fidelity events are outside this script's three automations.

Local check: `node airtable-automations/ledger-payment-events/check.cjs`.
Keep the automations OFF unless the user separately asks to enable them. Test the script action
only after checking that its saved source and any downstream actions still match this read-only scope.

## Installed and verified 2026-10-29

| Automation | Automation ID | Script action ID |
|---|---|---|
| Payment Cancelled | wfluW7C3S57rkjJtx | wacPDqO7qTjFV8l1w |
| Payment Returned | wfl5cPAfilrCy5Cmk | wac5PnIaMbNo8Alu1 |
| Payment Reconciled | wflpe86TWSqVn68YP | wacUZxjsdXeCqgEGe |

Each action has the same script source, a trigger Airtable-record-ID mapping and its fixed eventType.
All three saved sources were reopened and compared exactly to the local file. All automations
remain OFF. No record data, trigger conditions or other automation actions were changed.

Native read-only tests passed:

| Event | Payment | Result |
|---|---|---|
| returned | rec5NY728M60IBf12 | One match, row 13 |
| reconciled | rec02fW9lcBE8oGtf | Zero matches, discrepancy is zero |
| cancelled | rec3sUH4CLPgXasO9 | Zero matches, Invoice Type is blank |

Read-only searches found no current qualifying AP/AR cancellations or nonzero reconciled
discrepancies, including without a payment-year restriction. Positive cancellation and positive/
negative discrepancy branches were checked locally; a native positive sample is not claimed.
Payment Invoice Type rolls up the Master Invoice Table link, so cancellation payments without
that link can have no type and do not satisfy the approved category filters. No fallback is invented.

Source backups, schema, sample searches, test DOM evidence and screenshots are in
`outputs/ledger-payment-sent-2026-10-29/` at the repository root.

Main-routing rewrite, 2026-10-29: each event/category condition is visible in an independent `if`
in `main()`. CORE handlers are action placeholders with posting TODO comments and matched-result
logging. Both scripts now share the same result schema and formatter. Local checks verify that
nonmatching handlers are never called. The three native test samples above retain the same results;
all three persisted sources were reopened and compared to the local source. All remain OFF.

Payment-field routing update, 2026-10-29: classification uses only Payments.Invoice Type and
Payments.Vendor Type. Invoice classification fields, linked-invoice reads and their reader helper
are removed. Local checks verify payment-level classification, zero invoice queries, rejection
of mixed source Vendor Types, and allowance for repeated copies of one type.

The payment-field routing source was formatted in Airtable, saved, reopened and compared exactly
to the local source in all four automations. Editor diagnostics are clear. Native Sent tests passed
for the four shipment boundaries and an AP bank payment; the mixed AP Product/AP Credit sample
failed with the intended error before category handling. Returned, Cancelled and Reconciled
samples retained their expected 1/0/0 category counts. All four automations remain OFF.
No financial records were changed and no Supabase call was made.

Category-owned filters refactor, 2026-10-29: filters now live in the three CORE functions.
Main validates the configured event, loads the payment, calls each function and prints results.
All conditions, event isolation, no-match messages and the multiple-Vendor-Type guard are preserved.
Earlier main-routing notes above describe the prior structure.

Saved and independently read back the category-owned filters in all four FIN automations.
Editor diagnostics are clear. Five native Sent samples retained their previous classifications;
the mixed Vendor Type sample raised the intended error. Returned/Cancelled/Reconciled samples
retained 1/0/0 matches. Local routing checks and the eight-sample fixture replay pass.
The normal input-driven entry points are restored. All four automations remain OFF;
no record writes or Supabase requests were added.

Data-based simplification, 2026-10-29: both raw Vendor Type fields are native arrays on all
11,268 payments. Array flattening/null filtering replaces CSV splitting and trimming. The
unused Master Invoice Table field read, invoice-name map, link reader and invoice/line/
transaction/mini-payment logging branches are removed. Logged fields are native checkboxes,
select objects or numbers, so the formatter handles those values directly. Classification,
event checks, missing identities and multiple-Vendor-Type validation remain. All 45,072
before/after snapshot runs (all payments, four events) have identical results, logs and errors.
See `outputs/ledger-payment-sent-2026-10-29/data-simplification/review.md`.

The simplification is saved in all four FIN actions and was independently read back exactly.
Editor diagnostics and native sample tests pass. All four automations remain OFF; no financial
records were changed and no Supabase request was made. Normal input-driven entry points remain.
