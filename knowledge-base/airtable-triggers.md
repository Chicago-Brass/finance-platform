# Airtable and ledger triggers

## Current posting path

Expense, Invoice Entry and Payment posting use the shared `ledger-daily` webhook. Production
starts at 11 PM America/Chicago and resumes batches automatically. Scheduled ordinary posting
uses the November 17, 2026 accounting and creation floors. The amount phase also catches older
flagged records. Manual callers can supply a date range or target one owner with
`source: {tableId, recordId}`. See [environments](environments.md) for the rule catalog.

The six superseded native posting automations are OFF: Expense Invoice Create Entry,
Depreciation Created, Pre-pay Amortization Created, Invoice Full Paid, Invoice Entry Invoice
Created and Invoice Entry Invoice Create Entry. Their configuration links below are retained
as deployment references. Payment native posting automations are also OFF. Source-owned
reversal automations stay ON, including Shipping Records.

See [webhook contract](../supabase/functions/ledger-daily/README.md),
[enablement](../docs/category-enablement.md), [Expense](../docs/expense-audit.md), and
[Invoice Entry](../docs/invoice-entry-audit.md). Older native descriptions below document the
retained scripts and links, not an alternate current posting path for those two sheets.

# Airtable ledger automation reference

The [ledger sync webhook](../supabase/functions/ledger-daily/README.md) contains Payment,
Expense and Invoice Entry categories for an external/manual caller. It has a global run lock and
a no-write test mode. It replaces their superseded native posting triggers. Airtable automation
URLs remain production URLs; development must not write FIN posting metadata.

Reversal uses the same `airtable/ledger-reversal.js` in seven ON checkbox automations:
Payments, Invoices, Invoice Lines, Prepay Expenses Log, Depreciation Table, Shipping Records and Direct Journal Entries (Cancel Entry). It stamps a blank
manual Reverse Date once, then sends only `{source: {tableId, recordId}, reversalDate}` to the
separate `ledger-reversal` endpoint. It does not read or rewrite cached journal IDs. Unchecking
does nothing; restoration remains deferred. See the [reversal guide](../docs/ledger-reversal.md)
for field maps and the automation links.

Posting and reversal receivers maintain the `Ledger References` JSON on the owning source.
It includes the environment's posting keys, original and adjustment IDs, and any reversal
links. They use server-only `AIRTABLE_PAT`, share the source lock and read back the references
after writing. Production updates preserve references belonging to other environments.

On 12 November 2026, `ledger-payment` v20, `ledger-reversal` v8, `ledger-periods` v3
(JWT verification enabled) and `ledger-daily` v12 were published; 42 downloaded runtime modules
matched local source. All five native reversal automations were reloaded ON with correct inputs
and saved scripts matching local code. Current checks passed 11 native cases, 91 disposable
checks, 56 focused checks, 17 report checks and TypeScript, plus all-five-source closed-period
approval/retry proof. Authorized live verification covered 62 Expense sources across 15 rules,
66 original journals and 66 native-checkbox reversals, verified writebacks and report
reconciliation. See the [Expense review](../docs/expense-audit.md) for the November 12 evidence.

## Ledger amount changes

### Who owns the correction

- Finance owns the source in Airtable. Correct a bill or payroll line when the amount owed
  changes. Correct a payment when the cash amount changes. If both are wrong, save both
  corrections, including any allocation that the payment rule reads. A legitimate partial
  payment leaves the remaining amount on the bill.
- Airtable detects a change by comparing the source's signed amount with its last posted snapshot
  in cents. A blank snapshot means there is no baseline. Zero is a real value for comparison.
  Notes, dates, accounts and branches by themselves do not raise the amount flag.
- Each ledger rule owns its usual entry. An invoice-line rule adjusts expense and AP. A payment
  rule adjusts settlement. Both can use their existing rules when the source records are complete.
  When two rules matched the same record, each compares its own journal group and produces its
  own difference. A matching group with no change posts nothing.
  An invoice being marked paid is not itself a reason to hold its normal accrual. Rules for
  discounts, loan payments or other settlements still need the links those rules depend on.
- When a payment rule cannot account for the full bank or card amount, send the payment to
  review with the allocation reason and leave its posted cash and snapshot in place. Finance
  corrects the source or records the actual transaction through the appropriate workflow.
  Classify an inconsistent source as a staff workflow exception. Treat a valid source whose
  regular rule calculates correctly but cannot post the expected difference as a ledger defect.

For example, correcting a payroll allowance and the corresponding payment from $1,000 to
$1,060 produces two $60 differences. The invoice line debits expense and credits AP.
The payment debits AP and credits bank. Verify both owners' journals and writebacks when
testing this workflow. A payment-only test can pass while the expense is still wrong.

### Detection, posting and recovery

FIN Invoices uses `Ledger Amount Snapshot` to store the signed amount last verified by the
ledger and `Needs Ledger Amount Adjustment` to compare it with the live `Invoice Amount` in cents.
The adjustment phase of the daily sync reads flagged invoices even outside the ordinary posting
date window. New eligible postings write the snapshot with the journal references. Backfill
historical snapshots only for sources with active production journals and a verifiable posted
amount. Evaluate changed owners and the records their normal rules need. Check balances and
reports independently during testing.

The worker also replays product bills, full or balance customer invoices, prepaid expense
bills, sales tax bills, fixed asset bills, non-product customer invoices, customer deposit
invoices, and security deposit bills for amount-only edits. It compares each resulting
account and branch with the net of the original journal and any prior adjustments. This
keeps a separately booked early-payment discount from reducing the gross bill again and
preserves a fixed freight split. For an AP invoice with linked cash payments, the worker
first checks that each payment still matches its complete posted allocation. If all linked
payments match, it posts only the invoice difference. Changed or unverified allocations,
credits, shipments, prepaid expense use and loan journals stay flagged for review.
Paychex bills replay the existing invoice lines. Their original line groups must still be present,
and the posted and replayed payable totals must match the old snapshot and current invoice amount.
Standalone vendor refund invoices can also post a difference. If the refund has
a linked payment or the ledger shows a settlement, it goes to review. Vendor
credit memos can post a difference while the amount stays negative, the method
is Credit to Another Order, and neither Airtable nor the ledger shows that the
credit is funded or applied. An applied credit goes to review with its bill.

The worker evaluates the normal rules for the changed source and compares like posting groups.
Use the owning record's journal references and the active original journals plus prior adjustments
to identify what the ledger already holds. The amount snapshot detects edits and does not contain
the accounts or allocations. Compare the effective debits and credits by group, including groups
that were added or removed when the current rules fully explain the change. The worker checks the
accounts, branch and source against the posted journal and posts the signed difference on the
Chicago posting date.
Each adjustment links to its original through `adjusts_entry_id`. The original journal keeps
its accounting date and amount. Explicit reversal of a source covers its current journals and
adjustments together. A single-journal reversal cannot split an active adjustment group.

The ledger transaction saves a pending writeback record alongside the adjustment. The worker
reads back the Airtable journal links and requires confirmation of the exact saved snapshot
before clearing that record. A retry can repair the writeback even if the amount returned to its old value and the
Airtable flag cleared. A change to or from zero posts the difference when replay proves the
original rule groups and the current result. Unverified zero amounts and changed financial mappings,
closed periods and other unsupported changes stay flagged for review. A pending amount adjustment stops
normal posting from creating a new full journal for the same source. Explicit
reversal and repost requests keep their existing paths.

The snapshot belongs to the source record. Advance it only after the applicable rule groups
for that source are handled. When a payment is split across rules, verify the combined cash
movement against Airtable while keeping each rule's difference attached to its own journal.

FIN Payments has the same two fields. The nightly worker can adjust credit card statement
payments and supported cash payment rules. For a split cash payment, it replays the matching
rules and verifies that the entire amount stays on one bank or card account in the same
direction. An expense payment and its card rebate can move in opposite directions
when the original and updated journals each net to the full payment on the same
card. Owner payments and contributions use their linked bank. An insurance payout
adjusts automatically only when its linked bank agrees with the rule's Fifth
Third account. A receipt against one full or balance invoice can post its cash
and AR difference after the worker verifies the invoice's open balance. An
overpayment, credit application, multiple invoice allocation, or later receipt
requires review. A customer cash refund can post a difference only against the
same verified credit and bank account, with enough credit left after other
applications. For line-derived payroll and tax payments, the normal payment calculation must
cover the full recorded cash amount. A payment-only edit that leaves a mismatch stays in review.
Overpayments and vendor credit applications still require their settlement checks. Reconciliation
groups a decrease with the original payment. Cleared payments,
changes that would cross an active statement cutoff, and incomplete allocations stay flagged
for review. When a new payment posts across several rules, the worker saves its first
snapshot after verifying that the posted cash covers the full payment. Older payments with
blank snapshots remain outside this flow until backfilled.

Invoice Lines use the signed line amount. The worker can replay tech allowances,
W2 and other payroll lines, offshore payroll, bonuses, and income-tax accruals once
the snapshot and flag fields exist. It compares the line with its own original
journal. Parent credits, inconsistent ownership, or a changed account or branch can require
review. An early-payment discount can adjust when one bill and one sent payment cover the full
current net amount, the payment matches the amount already posted, and the discount difference
clears the payable. Split or unexplained settlements and loan repayments go to review.
Signed line amounts are saved after verified normal posting once the snapshot fields exist.
While the fields are absent, the nightly worker uses edits
to Line Amount (Manual), Line Type or Linked Invoice to recheck existing settlement
journals and record any differences under PAY-10 or PAY-16.
Loan Records enter review under their funding rule when their amount flag is set.
The review keeps the funding or opening journal and linked principal repayments
together. Shipment release uses linked MTA Extended Sell Price and the deposit's
cumulative release cap, so the Shipping Record's Total Unit Price cannot serve as
its adjustment snapshot. The nightly worker finds recently edited item prices or
shipment links and replays posted shipments on those transactions using the
existing rule. It takes no ledger action when the deposit and freight amounts
still match. A changed release or an unverifiable link produces an INV-14 review
with the original journal intact. For Direct Journal Entries, a changed Journal
Line triggers a replay of the parent in read-only review mode. If the current
lines differ from the posted journal, the worker records a MAN-01 review outcome
on the parent. The entry is kept available for an explicit correction decision.

### Amount-edit outcomes by rule

The table describes rule eligibility using stored rule codes, which can differ from the codes
shown in the T-Chart. Verify coverage against the deployed worker. Automatic rows still require
an original journal and matching account, branch, accounting date, and allocation. When a check
fails, the worker keeps the source flagged and records an item in **Periods > Amount adjustments**
with the reason and an Airtable link. After the source is corrected, Sync Ledger or the nightly run
rechecks it using the normal rules. Verified resolutions clear the queue item. Rule Progress retains
the individual attempts.

| Source | Rules eligible to post a difference | Rules that need review |
|---|---|---|
| Invoices | EXP-01, EXP-03, EXP-11, EXP-15, EXP-32, EXP-33, EXP-35, INV-07, INV-08, INV-10, INV-12, INV-15, PAY-32 | PAY-28 uses the separate Credits Applied rollup and needs the credit and receiving invoice reviewed together. |
| Payments | EXP-02, EXP-14, EXP-16, EXP-17, EXP-18, EXP-19, EXP-20, EXP-21, EXP-23, EXP-26, EXP-27, EXP-34, EXP-36, INV-13, INV-16, INV-17, INV-18, PAY-08, PAY-09, PAY-12, PAY-13, PAY-20, PAY-21, PAY-23, PAY-24, PAY-27, PAY-29, PAY-30 | A line-derived payment with incomplete allocations needs review. PAY-03 and PAY-11 need the linked credits reviewed. |
| Invoice Lines | EXP-05, EXP-06, EXP-07, EXP-09, EXP-13, PAY-10 | PAY-10 with split or incomplete settlements and PAY-16 need review with the linked payment. |
| Depreciation and Prepay Expenses/Bad Debt | EXP-10, EXP-04 | A changed account, branch or posting date needs review of the original posting. |
| Shipping Records | | INV-14 compares the release with the posted deposit and freight and sends changed allocations to review. |
| Direct Journal Entries | | MAN-01 compares the current lines with the posted parent journal. Finance reviews any mismatch. |
| Loan Records | | PAY-31 and PAY-33 require review of the funding or opening journal and its linked repayments. |

The seven OTH codes are T-Chart guidance for corrections to a closed month. They have no executable
posting rules. Finance handles vendor price increases (OTH-01 through OTH-04), vendor credits for sold
goods (OTH-05), customer price increases (OTH-06), and account corrections (OTH-07) through an
explicit review of the original transaction and its accounting period.

## Ownership and specification

[T-Chart.xlsx](https://chicagobrass.sharepoint.com/:x:/r/Intranet/_layouts/15/Doc.aspx?sourcedoc=%7BF609079B-B392-421C-A170-878D5E60CD60%7D&file=T-Chart.xlsx&action=default&mobileredirect=true)
contains Category - Payments, Category - Invoice Entry and Category - Expenses. Official Actual
Triggers, Debit and Credit mappings define intended behavior. Do not infer missing conditions,
account direction or amount splits from informal wording.

[FIN](https://airtable.com/app0Q1UMEdUeWl538) owns Invoices, Payments and Chart of Accounts. AR/AP
interfaces can be synced/filtered mirrors. Scripts read native FIN records, not a REST mirror.

| Table | ID |
| --- | --- |
| Invoices | `tbldQXuqNEp8G5pfs` |
| Payments | `tblR61NG9i0giid28` |
| Chart of Accounts | `tblJ2RF8vlOhNMBKR` |
| Depreciation Table | `tblC0dbO5UMXzHma9` |
| Prepay Expenses Log | `tbl1LgiUYt7Gc492d` |
| Invoice Lines | `tblV26TC0f6CKDneL` |
| Shipping Records | `tblrnXm1HN9y6HPxY` |

## Expense worker scope

The updated Expense worker uses source-owned invoice, invoice-line, payment and log rules.
See the [current Expense implementation](../docs/expense-audit.md) for its 26-code registry and
account mappings. The native automation inventory below describes retained older senders. Current
Invoice Entry rules are documented separately. Current Payment implementation is in the
[Payment category matrix](../docs/ledger-payment-category-matrix.md): 18 retained source-owned
rules replace the old Sent/Cancelled/Reconciled routing. Eleven fully implemented Payment switches
are enabled; two working overlaps and five blocked partials are disabled. The native posting senders below
remain OFF; only source-owned reversal automations remain active.

## Retained native automation and source map

Editor links identify the owning automation. They do not establish its current publication or
ON/OFF state. Read the native trigger, saved code, inputs and secret before changing a deployment.

| Automation | Native event | Source and category scope |
| --- | --- | --- |
| [Payment Sent](https://airtable.com/app0Q1UMEdUeWl538/wflne8pBqyMXeoYI4/wacNc5NVvasbgYrTM?editorMode=configuration) | Payments.Sent checked | `payment-sent.js`; payment categories plus invoice-owned PAY-04 shortfall, PAY-10/11/25/27 |
| [Payment Cancelled](https://airtable.com/app0Q1UMEdUeWl538/wfluW7C3S57rkjJtx/wacPDqO7qTjFV8l1w?editorMode=configuration) | Payments.Cancel Payment checked | `payment-events.js`, eventType=cancelled; PAY-06/12 |
| [Payment Reconciled](https://airtable.com/app0Q1UMEdUeWl538/wflpe86TWSqVn68YP/wacUZxjsdXeCqgEGe?editorMode=configuration) | Payments.Reconciled checked | `payment-events.js`, eventType=reconciled; PAY-26 |
| [Invoice Entry - Create Entry](https://airtable.com/app0Q1UMEdUeWl538/wflGhhBFp5RFocKAC/wacOwcm9tAerUy2NA?editorMode=configuration) | Invoices.Create Entry checked | `invoice-entry.js`; INV-01/03/04/06/07/08/09/10 |
| [Invoice Entry - Invoice Created](https://airtable.com/app0Q1UMEdUeWl538/wflau6oB4awz7O23T/wacuGxuK7B716rxgH?editorMode=configuration) | Invoice record created | `invoice-created.js`; INV-05 |
| [Expense - Invoice Create Entry](https://airtable.com/app0Q1UMEdUeWl538/wfljsMLxiID5vnmsg/wac4oanK56ColQUF7?editorMode=configuration) | Invoices.Create Entry checked | `expense-entry.js`; EXP-01/03/05/06/07/09/12/13; benefits excluded |
| [Invoice Full Paid](https://airtable.com/app0Q1UMEdUeWl538/wflDvBP1auBa9c9PN/waceuIg4lkutXpjmv?editorMode=configuration) | Payment Invoice Status Fully Paid | `expense-fully-paid.js`; EXP-02/11 |
| [Depreciation Created](https://airtable.com/app0Q1UMEdUeWl538/wflncSEohUJfvRn8m/wacJduHfXZZAbR4uF?editorMode=configuration) | Depreciation Table created | `depreciation-created.js`; EXP-10 |
| [Prepaid Use Created](https://airtable.com/app0Q1UMEdUeWl538/wflknpQ6mJixShE5w/wacwerzCdBCGBAAgY) | Prepay Expenses Log created | `prepay-created.js`; EXP-04 |

Invoice Paid and standalone Payment Returned are retired senders. Payment Sent owns settlement
handlers and AP returns via Return Payment (AP). Do not recreate an extra sender without checking
category ownership and duplication risk.

### Historical native deployments

The Expense senders and receiver were published on 7 November 2026. Prepaid bills moved to
Create Entry and the old Expense Invoice Created automation was deleted. Depreciation and
prepaid use-up retain their own native record-created events. No live posting tests were run.

Invoice Entry was refreshed on 7 November 2026. Row 4 uses the new invoice PO status/receipt
rollups, row 5 posts Freight, row 10 credits COGS 004.010, and signed amounts are preserved.
Daily 11 PM Central is a documentation draft only; native triggers remain unchanged until the
posted-invoice selection rule is defined. Rows 3/12 are deferred. Row 6 uses its three approved AP expense/account filters without a vendor restriction.

## Inputs and transport

Payment scripts receive `paymentRecordId`; invoice scripts receive `invoiceRecordId`.
Depreciation and prepaid-use scripts receive `depreciationRecordId` and `prepayLogRecordId` respectively. The event
script also receives its fixed `eventType`. All receive `ledgerWebhookUrl`:
`https://inzobaubbikyiekcfarj.supabase.co/functions/v1/ledger-payment`.

`input.secret('Dual Ledger Webhook Secret')` supplies `x-ledger-secret`, checked against the Edge
runtime's `LEDGER_WEBHOOK_SECRET`. Values never belong in source, ordinary inputs or logs.
Field constants use IDs with readable comments. Recheck live field ownership/types before edits.

## Category behavior

- Each invoice's Linked Chart of Accounts identifies one account. Each invoice line also has one
  account; an invoice can contain several lines with different accounts. Sum matching line amounts
  by account and create one journal per account. Invoice-amount categories use the full invoice amount.
- Payment categories are owned by the Invoice, Invoice Line or Payment specified in the chart.
  Row 8 vendor credits are payment-owned; rows 7/19 discounts/rebates are line-owned.
- Payment rows 3/4/8/11 negate their designated source amounts by explicit approval. Other
  functioning Payment rows preserve their signed source amounts.
- Payment row 9 handles only Sent AP returns. No new cancellation or reconciliation posting
  route is registered. Reverse Ledger remains a separate explicit action.
- CC batch mini-payment invoices provide branch/reference context, not extra filters.
- Expense row 12 / EXP-11 posts Invoice Amount once, debit 007.002 and credit the bank on Linked
  Payments -> Account to Pay/Receive. FIN 112.100 maps to 112.100; FIN 0747 maps to 112.300. All
  payments must identify the same supported bank. Missing/mixed banks fail; no Sent filter or
  payment-amount allocation is added. The primary event is now invoice Fully Paid, not Create Entry.
- Every applicable category is evaluated. Unresolved matches fail before posting prepared packets.

## Explicit implementation limits

| Handler | Unresolved mapping or restriction |
| --- | --- |
| PAY-15 | Working salary/payroll-tax/401k liability groups; wire/FX fees and benefits excluded |
| PAY-23 | Bank/recovery component split and account mapping |
| PAY-14 | Deferred payroll category |
| PAY-16/18 | Invoice-line groups supported; ambiguous shared interest fails |
| Invoice rows 3/12 | Primary mappings absent |
| EXP-06 | W2 salary/payroll-tax/401k groups implemented; employee benefits 241.600 excluded |
| Overlapping freight/product rows | Broad AP Product filters can match multiple handlers |

PAY-25 uses the full signed Invoice Amount on an AR Non-Product invoice linked to 010.003,
debit 112.200 and credit 010.003, with invoice-owned identity. PAY-15/16/18 use signed invoice-line
totals and one keyed journal per source account. Payment movements and reconciliation retain
their source sign. Native triggers remain Sent/Cancelled/Reconciled; the daily 11 PM schedule is
only in the workbook draft. See the [Payment audit](../docs/payment-category-audit.md).
See [source documentation](../airtable/README.md) and the [webhook contract](../docs/ledger-webhook-contract.md).

The fresh T-Chart (100) resolves Utilities, Tech Allowance, reserve and tax mappings. PTO remains
deferred. Same-account lines sum into one pair/journal using entryKey; all source lines persist.
Branch persists on both legs, with Branch Employee for Tech Allowance. Depreciation stays NULL;
prepaid use reads linked invoice branches. Empty or mixed attribution stays NULL. Accounts 009.002,
009.006 and 005.102 were created and verified in DUAL ENTRY. See the [Expense audit](../docs/expense-audit.md).

## Workbook formatting

Actual Trigger contains `[Primary]` and `[Filters]`, one field comparison per line. Field Mapping
lists Amount/Date/Debit/Credit sources on separate lines. Separate `[Account Mapping]` with a blank
line and list FIN-to-ledger identities there. `[Clarification]` contains direct unresolved questions
or risks, one bullet per item with space between items. Done distinguishes Fully, Partially (a
handler works with exclusions or throws for an unresolved mapping), and Not yet (no handler). Edit only the authorized workbook columns.

Current cross-automation review: [infrastructure audit](../docs/automation-infrastructure-audit.md).
Business references persist as arrays, and all line categories sum four-decimal source values
before rounding each invoice/account subtotal to cents. Signed amounts are preserved.

## Current Invoice Entry worker

The 12 November Invoice Entry revision uses Invoices, Payments and Shipping Record as distinct
source owners. Deposit and full/balance invoice kinds require AR - Product; AR - Non-Product is
separate and credits its single invoice-linked account. The deposit pair is AR / Deposits Held on
invoicing, then selected payment account / AR on payment. Payments post their full signed amount.
Shipping sums linked MTA Extended Sell Price, without a deposit cap yet. Asset rules currently
qualify 143.300 and exclude prepaid invoices. See [Invoice Entry rules](../docs/invoice-entry-audit.md)
for current rows, source fields, deferred rows and deployment limits. At the time of that historical review, no daily scheduler or native
posting cutover is activated by this revision.

## Direct manual journals

Approved Direct Journal Entries are posted by MAN-01 in the shared daily webhook, one journal
per parent with all its Journal Lines. [Manual Journal | Cancel Entry](https://airtable.com/app0Q1UMEdUeWl538/wfl7tuVmVFiIqk0dt/wacrRJYNIu8ZkFRSl)
is the parent-owned reversal automation, using Cancel Entry and the existing production endpoint.
Ordinary T-Charts exclude manual-linked invoices and their whole payments.
See [the manual journal contract](../docs/manual-journals.md).
