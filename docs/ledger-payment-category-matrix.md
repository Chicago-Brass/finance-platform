# Payment category implementation

The reordered live Category - Payment sheet is the accounting source of truth. `ledger-daily`
uses one named handler per retained category in `categories/payments.js`; `rules/payments.ts`
owns filtered discovery. The shared writer, verified source writeback and dedicated reversal
endpoint are unchanged. Production runs the private daily dispatcher; develop stays unscheduled.

The ledger supports three loan rules. Their public codes are PAY-04 (cash funding), PAY-05
(direct financed purchase), and PAY-06 (monthly repayment). The permanent posting IDs remain
PAY-31 and PAY-16 for the original two rules, and PAY-33 identifies financed purchases.
Loan funding writes unified Ledger References on the FIN Loan Record and reverses on its
Reverse Ledger checkbox. Clearing Make Active never reverses a journal.

| Row | Rule | Source | Status | Mapping or blocker |
| --- | --- | --- | --- | --- |
| 2 | PAY-03 | Invoice | Fully | Negated credit Invoice Amount; debit the single account from Linked Payments, credit 221.300. No Sent filter. |
| 3 | PAY-28 | Invoice | Fully | Negated Credits Applied; debit 221.300, credit 121.100. Source credit Method of Application qualifies. |
| 4 | PAY-29 | Payment | Fully | Cash Refund invoice; negated Payment Amount, debit 221.300, credit selected account. |
| 5 | PAY-08 | Payment | Fully | AP Product paid by card; debit AP, credit the selected Amex (231.101) or Chase (231.102) liability. The ordinary product payment rule excludes both cards. |
| 6 | PAY-09 | Payment | Fully | CC Batch Payment; debit the single Amex or Chase account shared by the linked mini-payments, and credit the funding bank selected on the batch. Use the net batch payment amount. |
| 7 | PAY-10 | Invoice Line | Fully | Applied product or sales-tax Discount line; debit AP 211.100 and credit 004.011 for the negated line amount. Both invoice rules accrue gross before discounts, and the payment records the net amount. |
| 8 | PAY-11 | Payment | Fully | Negated bill Credits Applied; debit bill AP, credit source-credit AP. Zero-cash payments qualify without a bank. |
| 9 | PAY-12 (PAY-02) | Payment | Fully | Sent AP Return Payment. Negate Payment Amount, debit its selected payment account, and credit AP. Use its own Payment Date and the linked invoice branch, with the linked transaction fallback. |
| 10 | PAY-30 (PAY-03) | Payment | Fully | Sent AP Repayment. Debit AP, credit its selected payment account, and use its own Payment Amount and Payment Date. |
| 11 | PAY-13 | Payment | Fully | AP Refund invoice; negated Payment Amount, debit selected account, credit AP. |
| Payments 5 | PAY-31 | Loan Record | Fully | Active cash-received loan; debit Fifth Third 112.100, credit the linked liability. |
| Payments 6 | PAY-33 | Loan Record | Fully | Active directly financed purchase; debit the linked Asset Account, credit the linked liability. |
| Payments 7 | PAY-16 | Invoice Line | Fully | Fully paid monthly loan invoice. Debit the line principal or interest account; use the linked settlement bank and date. |
| 14 | PAY-20 | Payment | Fully | AP expense invoice account 316.100; debit 316.100, credit selected account. |
| 15 | PAY-21 | Payment | Fully | AR Non-Product account 311.200; debit selected account, credit 311.200. Invoice Entry rows 11/12 exclude 311.200. |
| 16 | PAY-23 | Payment | Fully | AR Non-Product invoice account 004.004; Payment Amount, debit Fifth Third 112.100, credit 004.004. Invoice Entry rows 11/12 exclude 004.004. |
| 17 | PAY-32 | Invoice | Fully | AP Asset account 143.200; debit 143.200, credit AP. |
| 18 | PAY-24 | Payment | Fully | Pay the AP Asset 143.200 invoice; debit AP, credit selected account. |
| 19 | PAY-27 | Payment | Fully | Sent Amex or Chase payment linked to a fully paid Misc. Income (010.001) cashback invoice or negative AP statement discount. Debit the selected card and credit Misc. Income for the allocated cashback or negated AP discount share. Generic AR rules exclude card-linked Misc. Income rebates. |

## Amounts, references and reversal

Invoice-filtered Payment Amount rules use the shared invoice allocation: apply Payment Proportion
For Batch Allocation to the current payment and sum only invoice allocations matching that rule.
The complete linked batch must have finite proportions totaling 100%. Exact decimal weights and
deterministic whole-cent remainders conserve the full signed allocation. A rule's filtered subset
can exceed 100% when the rule excludes negative items. The historical vendor credit and Amex
cases are tracked in [ledger status](ledger-current-status.md).
Refund rules negate the allocated amount. Card statements, returns and repayments record their
whole payment movement; line discounts and bill-credit applications retain their own source amounts.

The explicit approved negations apply only to rows 3, 4, 8 and 11. Other functioning rows preserve
signed source amounts. Each line-owned category uses that line's amount and the latest eligible
linked Sent payment's date. Linked-payment discovery uses Payment Date, so an older invoice paid
in the current window is not missed.

Invoice-owned rules use Invoice Date and Branch. Payment-owned rules use Payment Date and
matching invoice references/branches. The CC batch reads its mini-payments' invoice contexts.
Vendor, client, staff, transaction, PO and state references remain arrays. No notes are pushed.
Vendor-credit settlement retains separate debit bill and credit memo invoice references; source
credit amounts determine allocation, summed before rounding, with deterministic cent remainders.

The source owns the unified `Ledger References` field. Invoice, Invoice
Line and Payment Reverse Ledger automations call the existing dedicated endpoint. Reversal uses
stored journals and amounts, including negative amounts; it does not rerun category calculations.
Exact retries reuse journals and reversals. Unchecking Reverse Ledger does not restore them.

Native Payment Sent/Cancelled/Reconciled posting automations remain OFF. Their local files are
historical deployment copies, not an alternative posting engine; do not re-enable them.

## Row 2 finalization

PAY-03 is fully implemented and enabled. It owns the AR Refund/Credit invoice, uses its Invoice
Date and Branch, negates Invoice Amount, debits the single account identified by Linked Payments
and credits 221.300. It does not require Sent. Missing or conflicting payment-account links fail
that source rather than infer a bank. Zero credit amounts are a no-op. The existing invoice-owned
writeback, exact-replay protection and stored-journal reversal apply unchanged.

## Verification

`node --test supabase/functions/ledger-daily/*.test.mjs supabase/functions/ledger-daily/categories/*.test.mjs`
checks the current handlers, discovery and worker boundaries. `sh supabase/tests/check-payment-posting.sh`
uses a disposable database to verify the catalog, actual category packets, replay, writeback,
rollback, period review and reversal. Bounded live Airtable previews are read-only; no source
amount, status or account is adjusted to manufacture a sample.

Verified publication on 17 November 2026: all 28 downloaded `ledger-daily` runtime files matched
local source. The hosted catalog contains the 18 retained enabled/reversible rules and 36 current
mapping lines; all category metadata matched the live chart. Migration history contains the exact
local `20261117004333_realign_payment_categories.sql` text. Checks passed: 137 worker cases,
116 disposable database cases, and six deployed no-write previews with matching account/amount
pairs. Twelve functioning category packets were posted, replayed and reversed in the disposable
database. No hosted journals were posted or reversed during this task. The approved stale-marker
cleanup changed and verified only the three ledger metadata fields on 81 Payments and three
Invoices with no hosted journals.

## Receipt-owned AR credits

| Display | Stored | Source and posting |
| --- | --- | --- |
| INV-05 | INV-16 | Sent regular receipt against a Full or Balance AR invoice. Debit the receipt account and credit AR for its posted open balance at most. |
| INV-08 | PAY-03 | The same receipt event credits 221.300 for the excess. A linked credit invoice can identify the funds when they are used. It does not trigger cash posting. |
| INV-09 | PAY-28 | Recipient AR invoice with one explicitly linked funded AR credit using Credit to Another Order. Debit 221.300 and credit AR for the allocated amount. Verify the same customer and source transaction branch. Use the recipient invoice accounting date until FIN supplies an application date. |
| INV-10 | PAY-29 | Sent negative refund payment linked to one funded AR credit using Cash Refund. Debit 221.300 and credit the refund account. Use the linked transaction branch and the refund date. |

The receipt route supports same-customer Full/Balance batches with a verified common branch
when there is excess. Mixed batches keep their existing proportional allocations within open AR.
Receipts without an invoice need a separate explicit customer anchor. Unclear source allocations,
cross-branch applications and disputed historical cash entries require manual review. The writer checks
that the credit was funded by the application or refund date. Staging uses the receipt-owned route.
Production still uses the previous workflow.

## Historical AP credit applications

Use the original vendor statement, bill, credit memo and cleared payment to identify the exact
bill allocation. For a memo already posted to vendor AP, the manual application debits AP on the
bill and credits AP on the memo for the verified amount. Match the separate bank or card settlement
to actual cash, and correct an existing overstated payment before adding any new cash posting.
Historical corrections do not require rewriting FIN links. The automatic vendor-credit rule uses
explicit bill links, the AP Credit type, and the Credit to Another Order application method.
