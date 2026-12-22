# Airtable and ledger triggers

[Inventory and vendor credit T-chart](inventory-t-chart.md) - Current Return PO lifecycle, COGS, AP credits and release checks.

## Current posting path

The [daily worker](../supabase/functions/ledger-daily/runner.ts) handles scheduled, dashboard
and targeted requests. See [environments](environments.md) for the different date windows.
Check the enabled catalog and deployed handlers before relying on a historical rule count.
[Start Here](start-here.md) maps the source systems and the separate inventory paths.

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

Use the [source map](../supabase/functions/_shared/ledger-links.ts) for current owning tables
and [native sender](../airtable/ledger-reversal.js) for the reversal checkbox and date. Direct
journals use Cancel Entry. A configured field alone does not prove its automation is active.
Supabase finds eligible entries by owner and writes Ledger References. This combined field
supersedes the separate Ledger Postings, Ledger Journal IDs and Reversal Journal IDs fields.
The [field guide](https://finance-platform-iota-bice.vercel.app/documentation#airtable-fields)
explains the controls and table differences.

### Historical verification

On 12 November 2026, `ledger-payment` v20, `ledger-reversal` v8, `ledger-periods` v3
(JWT verification enabled) and `ledger-daily` v12 were published; 42 downloaded runtime modules
matched local source. All five native reversal automations were reloaded ON with correct inputs
and saved scripts matching local code. Current checks passed 11 native cases, 91 disposable
checks, 56 focused checks, 17 report checks and TypeScript, plus all-five-source closed-period
approval/retry proof. Authorized live verification covered 62 Expense sources across 15 rules,
66 original journals and 66 native-checkbox reversals, verified writebacks and report
reconciliation. See the [Expense review](../docs/expense-audit.md) for coverage gaps. Scheduling was disabled at that time. See [environments](environments.md) for the current setup.

## Ledger amount changes

FIN compares the current signed amount with `Ledger Amount Snapshot` in cents. The
`Needs Ledger Amount Adjustment` formula flags a difference once there is a snapshot.
A blank snapshot has no baseline. A change to or from zero can be flagged.

The scheduled production worker and dashboard Sync Ledger handle these flags before ordinary
posting. The worker reruns the normal posting rules and compares the result with the original
journals plus their posted adjustments. Verified differences post on the Chicago processing date.
The originals stay in place, and adjustment journals link to them through `adjusts_entry_id`.
A linked payment or other settlement must meet its rule's checks before an adjustment can post.
A future-dated payment with no ledger journal does not hold a bill adjustment. The payment
continues to use its own posting date.
An AR deposit, full, or balance invoice with one linked receipt can adjust when the ordinary
receipt calculation against the revised invoice matches its posted journal. A changed receipt,
credit application, or shipment dependency requires review.

The worker saves the journal and pending Airtable writeback together. It confirms the Airtable
journal references and snapshot before clearing the writeback. A retry can finish the writeback
without repeating the journal. On an explicit reversal, the original and its adjustments must
stay together.

Finance corrects amounts in the owning FIN records. Unresolved edits appear in Periods >
Amount adjustments. Correct the source and use Sync Ledger to reevaluate it. A change to a linked
allocation that leaves the watched total unchanged may need separate review.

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

| T-Chart / runtime | Owner and trigger | Posting |
| --- | --- | --- |
| EXP-33 / EXP-33 | Active AP sales-tax invoice linked to one supported state account | At the invoice date, debit the state liability (IL 212.100, WI 212.200, MN 212.300) and credit 211.100 for the gross invoice before discounts. |
| EXP-34 / EXP-34 | Sent, uncancelled regular payment linked to an eligible sales-tax invoice | At the payment date, debit 211.100 and credit the linked payment account for the eligible share. |
| EXP-07 / PAY-10 | Eligible early-payment discount on a fully paid AP product or state sales-tax invoice | Debit 211.100 and credit 004.011. |
| EXP-28 / EXP-23 | Sent, uncancelled regular payment linked to a Fully Paid AP - Staff invoice with eligible 005.103 lines | At the payment date, debit 241.300 and credit the linked payment account for the validated 13th-month portion. Corrected historical payouts booked to 005.103 retain that account on replay. |

Sales-tax invoices, payments and discounts use the invoice branch first, then the state
identified by the linked tax account. The state can be identified by either the legacy account
or the corresponding expense account. Finance records the 13th-month accrual through
[MAN-01](#direct-manual-journals), debiting 005.103 and crediting 241.300.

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

## Inventory and expense reconciliation rules

| Activity | Source and date | Treatment |
| --- | --- | --- |
| AP Product bill | FIN invoice and related PO types | One scan. EXP-04 (internal EXP-15) debits 006.005 only for display bills. STK-04A debits 004.010 for customer goods and STK-04B debits 131.300 for stock. Both inventory rules separate billed freight into 922.000 and credit AP for their share. Mixed display and ordinary bills require review. |
| Customer return | Resolved Schedule Return Item linked to a Return Transaction | STK-08 restocks inventory. Vendor returns follow the OPS Return PO through STK-09A/B/C separately. STK-10 moves physical cost from 004.010 to 004.012 for For Disposal on Received Back Last Modified Date. |
| Manual count | OPS PO line, Inventory Adjusted | STK-12A shortage increases 009.102 and reduces 131.300. STK-12B overage does the opposite. Use the absolute quantity times Original Cost (Main), matching FIN Original Cost Extended. Hold missing or zero costs. Require approval even in open periods. |
| Delivered 2026 count | OPS line source Inventory Adjustment, Inventory Adjusted | Quantity times Original Cost (Main). Overage reduces expense. Shortage increases expense. Use quantity direction only when context is blank. |
| Warehouse disposal | Dispose Stock and Stock Disposed Date | Delivered increases 009.102 once at the storage branch. A matching shortage is the same removal. A prior overage remains a separate addition. |
| Supplier expense and payment | FIN AP invoice with expense lines, then outgoing payment | EXP-01 uses the expense account and 211.100. EXP-14 clears 211.100 against the payment account. Correct inverted source data without vendor-specific posting logic. |
| Freight and discounts | Delivered uses invoice dates | Keep freight charged, inbound freight and outbound freight separate. Combining costs is a workbook choice. Include non-expired discount lines in Delivered without changing AP settlement. |
| Salary and allowances | Verified invoice line account and applicable date | Repair missing dates or stale classifications at source. Keep separate paid invoices distinct. Historical comparison cells do not trigger journal changes. |

The [count sender](../airtable/inventory-count-adjustment.js) forwards an ID. The
[worker](../supabase/functions/ledger-inventory/count-adjustments.ts) checks the source again.
An explicitly Purchasing line cannot qualify through its parent PO. A dedicated adjustment PO
can still establish eligibility for a legacy blank source. Assigned or disposed lines cannot
generate new count journals. Check both direct transaction type fields and the return MTA link
before accepting a count. Missing linked transactions stop processing.

[Delivered inventory](../supabase/functions/ledger-mta-sales/inventory.mjs) reads each PO line
independently of journal approval. Both paths exclude linked customer returns. Original uses
posted entries at verified posting cost. Reconcile by source ID and movement before comparing
totals. Never backfill the difference automatically. See the
[inventory worker](../supabase/functions/ledger-inventory/README.md) for reversal and writeback rules.
