# Inventory posting

[Inventory and vendor credit T-chart](../../../knowledge-base/inventory-t-chart.md) - Current Return PO lifecycle, COGS, AP credits and release checks.

The [Category - Inventory T-Chart](https://chicagobrass.sharepoint.com/:x:/r/Intranet/_layouts/15/doc2.aspx?sourcedoc=%7BF609079B-B392-421C-A170-878D5E60CD60%7D) defines the inventory rules. Hosted develop can post and replay with its service key. Production uses the ledger webhook secret for the confirmed-PO dispatcher, customer return and stock count intake, and verified bill reference refresh. The rule catalog controls which routes can post.

- STK-01 tracks all costed merchandise on confirmed standard POs, including unallocated stock.
  Exclude returns, displays and adjustment POs. Count each line once at ordered quantity times
  unit cost plus rounding. Deduct shipped Schedule MTA quantities through the cutoff at that
  line's cost, capped at the ordered quantity. Receipt and payment do not change this tracking
  balance. The nightly sync discovers confirmations and refreshes outstanding POs.
- STK-02 records the full cost of a dated receipt while its parent PO has no linked invoice.
  Debit 131.200 and credit 211.200. The live worker can resolve a missing branch from a single
  verified Securing branch across linked Schedule transactions.
- STK-03A/B clear all open receipts on each linked PO at the first vendor bill, even a partial
  bill. Debit 211.200 and credit 131.200 at the original receipt amount and branch. Subsequent
  invoices do not clear those lines again. If the bill predates an already posted receipt, clear
  the receipt on its accounting date and keep the original bill date. Both post atomically.
  Hold a release that would need more than one accounting date. STK-04A/B record only the actual bill amount
  including billed freight. Freight keeps the linked PO IDs without allocating merchandise units. Verified MTA units on the bill go to COGS at invoiced cost. The
  remaining billed merchandise goes to On-Hand Stock. For a partial bill on a mixed line, provide
  reviewed customer quantities if the other allocations do not prove the split. A consistent
  Securing Branch from FIN Transactions takes precedence over the invoice branch fallback.
- STK-05 and STK-06 track the delta from the durable stock snapshot. Fresh replays calculate
  available stock from ordered units and customer MTA quantities. The first verified stock bill
  supplies the opening snapshot for a line with MTA evidence. Stock returns restore the original
  issue cost. Production checks existing snapshots for quantity edits in the owning Schedule
  MTA, including edits that leave the OPS links unchanged. It also checks recent OPS Return to
  Stock changes for a reciprocally linked approved cancellation and a unique posted customer bill
  cost. A direct cancellation updates available quantity in the same transaction as its journal.
  The production cron invokes `ledger_private.dispatch_inventory_stock_changes()`.
- STK-07 records a whole bank or card payment against posted inventory bills using the existing product payment allocator. Bank and card payments for inventory use STK-07, including payments covering both inventory and displays. Pure display bills and payments keep EXP-15 and EXP-16 or PAY-08. Product intake checks raw Schedule quantities even when a standard PO line has an item type formula error. Only ordinary signed product corrections and customer bills without a standard PO use STK-04A. Verified vendor returns use INV-08. PAY-10 still records discounts. The writer prevents duplicate inventory and legacy bills or payments.

Receipt journals use the vendor name from the owning OPS PO. Bill journals use their linked FIN vendor names. Bank/card and discount replays resolve display names with the same helper as the daily worker. A resumed replay uses booked deductions once per source.

Run from the repository root with Node 24 or newer. Load secrets through the existing project environments. Create a private output directory and choose the inclusive accounting dates in America/Chicago.

```sh
node --env-file=/path/to/ledger.env airtable/tools/read-inventory-airtable.mjs PRIVATE_DIR YYYY-MM-DD YYYY-MM-DD
node airtable/tools/replay-inventory.mjs PRIVATE_DIR local
node --env-file=/path/to/ledger.env airtable/tools/replay-inventory.mjs PRIVATE_DIR post
node --env-file=/path/to/ledger.env airtable/tools/replay-inventory-settlements.mjs PRIVATE_DIR post --include-legacy-bills
node --env-file=/path/to/ledger.env airtable/tools/sync-inventory-stock.mjs PRIVATE_DIR post
node --test supabase/functions/ledger-inventory/plan.test.mjs
```

The replay can also accept reviewed document allocations as its third argument. It checks those against the current linked lines, gross, date and quantities. Pass `--normal-purchases` for the initial historical cohort, before Purchase For Stock was in use. `--bounded` keeps earlier source records as context and starts journal writes on the selected date. For same-day receipt and bill dates, the replay applies the bill first because Airtable stores the receipt as a date. Incomplete allocations are held while the unambiguous AP accrual can still post.

A fresh snapshot reads Schedule MTA links, quantities and shipment dates. Historical snapshots
without those fields use their original classification. Present-day MTA links alone cannot
prove a historical bill's original assignment.

Send the full linked PO history in one group so partial bills and receipts use the same chronology. Already posted receipts and releases keep their recorded amounts. A later bill can refine the merchandise split of an earlier bill with the same booked date and account totals. The existing journal retains its identity and a change to its date, amount or accounts goes to review.

Only display bills post to EXP-04 (internal EXP-15) today. To prevent reposting historical bills, the inventory writer accepts an existing legacy EXP-15 event when the date, payable and total ordinary product cost agree. The legacy journal remains the source for billed freight and branch allocation on settlement. A changed accounting date remains a review item.

The daily invoice worker recognizes existing STK-04A/B journals under the same source when
processing an EXP-15 candidate. The production `sync-bill-links` and `sync-receipt-links`
operations refresh Ledger References for up to 100 invoices with a posted inventory bill or legacy EXP-15 journal
or PO lines with a posted STK-02 journal. They default to dry run and return any IDs whose
references could not be confirmed. They write only the reference field and preserve other
environments' entries.

When STK-04A and STK-04B are enabled, the FIN worker checks ordinary product bills against their
owning OPS purchase orders before the legacy posting. Eligible invoices post under the inventory
bill rules and keep their gross payable, including freight. Multi-branch legacy bills keep their
existing allocator. An invoice with a posted receipt and unverifiable matching stays unresolved.

Publish the [OPS PO line sender](../../../airtable/inventory-po-line.js) against Received Date
and the two customer MTA link fields. The worker posts eligible unbilled receipts and values
stock movement against the billed stock and the original issue. Retries reuse the existing
journals and refresh the owning PO line’s Ledger References.

The source loader uses read-only Airtable calls. Test journals stay in develop. Each deployed environment owns its own stock checkpoints. With the quantity mirror deployed, production sync-ops-line and scheduled stock checks copy the committed available quantity to OPS [dev] Inventory Available Quantity Snapshot (fldBs1gT2XyYW4DED) after a posted or unchanged result. The stored quantity in tenths is divided by ten, including zero. Only existing Finance checkpoints with matching OPS ordered and available quantities qualify. Disposed and reversing rows are excluded. A failed writeback is retried on a later unchanged check. Never include this field in the OPS trigger or use it as a source for posting. A checkpoint alone does not establish a cost for a legacy opening.

## Customer-return disposition

The Schedule MTA drives STK-08 and STK-10. Vendor returns use the OPS Return PO.
The hourly return-po-sync scan reads the PO status and uses saved costs for existing openings.
New openings need verifiable original shipment quantities and costs. Review missing evidence.

- STK-08 restores cost from COGS to On-Hand Stock after the linked OPS line confirms Add To Stock.
  Use the item, returned quantity and unit cost on the return MTA. An original MTA link is optional.
- STK-09A opens 131.400 at creation and credits COGS. STK-09B clears it into 004.014
  when fully received. STK-09C reverses an open return on dated cancellation.
  Vendor credits affect AP and recovery separately. STK-09 is retired.
- STK-10 uses the resolved Schedule Return Item and For Disposal outcome. The OPS Return Item Handling value is ignored for disposals. Received Back Last Modified Date on the MTA sets the posting date. Stock Disposed Date still identifies the physical PO line for cost matching. It debits 004.012 Returns Disposed Of and credits 004.010 COGS using Original Cost Extended from the
  matching FIN PO lines. The linked OPS line must show Dispose Stock and an actual Stock Disposed Date.

The replay reads Schedule and OPS via Airtable, then sends verified evidence to hosted develop.
Use a private output directory. The optional final argument restricts the replay to one return MTA.

```sh
node --env-file=/path/to/ledger.env airtable/tools/replay-customer-returns.mjs PRIVATE_DIR FROM THROUGH preview
node --env-file=/path/to/ledger.env airtable/tools/replay-customer-returns.mjs PRIVATE_DIR FROM THROUGH post recReturnMtaId
```

The owning Schedule MTA stores posted journal and reversal IDs together in Ledger References.
The production sender passes the MTA ID only. The worker reloads Schedule and OPS evidence and
retries the same source without replacing its journal. The retry queue holds only MTAs submitted by
the Schedule sender, so a later OPS receipt, disposal, or transient writeback failure is picked up
without backfilling older records. The production dispatcher uses the regular ledger webhook secret.
The standard reversal sender uses the MTA
Reverse Ledger and Reverse Date fields. It reverses the original journal amounts and uses Periods
review for closed months. Reversing a ledger entry does not reopen the physical return or release
its previously resolved quantity.

Production uses the existing shared `AIRTABLE_PAT` for verified Schedule and OPS writeback, with
optional per-base overrides. It reads linked OPS evidence with `LEDGER_AP_LINKED_AIRTABLE_READ_PAT`.
The published Schedule automations own the posting and reversal signals. Posting remains subject to
the rule catalog's enablement. Develop returns its reference payload from `customer-return-post`
and `customer-return-reverse` without writing to Airtable.

## Physical inventory counts

Set the OPS PO line's Adjustment Context to Shortage or Overage and enter its Inventory Adjusted date. Use a dedicated inventory adjustment line with the count difference in Quantity and the verified unit cost in Original Cost (Main). The amount matches the absolute value of FIN Original Cost Extended (Quantity times Original Cost (Main)). A blank or zero original cost goes to review even if PO Line Cost has a value. STK-12A debits Inventory Adjustments and credits On-Hand Stock. STK-12B posts the opposite entry. Missing data and ordinary purchasing lines go to review. The date comes from Inventory Adjusted and repeating a completed adjustment returns its original journal. Use a new line for a new count.

Both STK-12A and STK-12B always enter For Review, including in open periods. The worker saves a single pending journal and its count identity together. Reports exclude the amount until approval promotes that same journal. Reopening a period does not approve the count. A retry with identical count details returns the saved journal and cannot revive a rejected count. Review a changed count against the original request before submitting a new line.

For a reviewed 2026 overage assigned after the count, a service caller can use production `stock-count-sync` with `historicalOverage: true`, one OPS `recordId`, identical `from` and `to` dates and the exact positive `expectedCents`. Start with `dryRun: true`. Both the PO and its reciprocal line must be inventory adjustments. Previous stock activity blocks staging. An identical pending count can be retried. Normal intake still excludes assigned lines. Approval recognizes the overage only. Before releasing any shipped quantity, verify the approved source and check for existing issues. A count does not create a stock bill or automatically fund STK-05.

After approval, the production service can preview one historical issue using the same count request with `mode: "release-count-overage"`. Supply the Schedule `mtaId`, `deliveredOn`, `deliveredTenths` (10 means one unit), and `releaseCents`. Only an explicit `dryRun: false` posts. The OPS line must have exactly one active customer MTA with a reciprocal PO line, matching shipment and delivery dates and a verified Securing branch. The approved STK-12B must still match the count and both account amounts. Prior movements or independent funding block the issue. The first release records STK-05 and saves remaining units in the same transaction. A repeated release is blocked. If Airtable writeback fails after posting, refresh the links and snapshot from the saved journal instead of issuing again. Further assignments require separate review.

The read-only replay evaluates the Airtable trigger and can stage eligible adjustments for review in hosted develop. An optional final argument limits it to one OPS PO line. Develop posting does not write ledger IDs to Airtable.

The PO line owns the count journal. Item No. is the source label. When the adjustment has an owning PO, the journal records that PO and its linked vendor name. Both sides of shortage and overage journals use Overhead.

The OPS count sender calls `stock-count-sync` with the line ID and Inventory Adjusted date. The worker rereads OPS and saves the verified journal in Ledger References. Reverse Ledger calls the standard reversal sender, using Reverse Date and the original journal's stored amounts. A PO line with a receipt or stock movement journal requires separate review. Only a standalone STK-12A/B journal is eligible. The field contains both original and posted reversal IDs. Reversals retain the standard period controls.

Develop uses its service-authenticated `stock-count-post` and `stock-count-reverse` operations to return the exact reference payload without writing to OPS. The live sender requires the production count rules, base access on the shared server token or an OPS override, and published Airtable automations. Metadata fields are excluded from the posting trigger.

```sh
node --env-file=/path/to/ledger.env airtable/tools/replay-inventory-counts.mjs PRIVATE_DIR FROM THROUGH preview
node --env-file=/path/to/ledger.env airtable/tools/replay-inventory-counts.mjs PRIVATE_DIR FROM THROUGH post recAdjustmentId
```

For historical cleanup, service-only sync-receipt-links accepts removedReceipts keyed by
OPS record ID with the exact deleted journal UUID as the value. Preview first. A write clears
only a sole main STK-02 receipt when the journal is gone and no current posting remains.
Other saved links are left intact and reported as pending.

### Returned stock review before initializing snapshots

Run `node airtable/tools/preview-return-stock.mjs < private-input.json` from the repository root.
The local preview has no network or write path. Supply a JSON object with an ISO accounting
date in `date` and a `rows` array. Each row contains `source` and `line` as defined by
`ReturnStock` and `ReturnedLine` in `return-stock.ts`. Quantities use tenths and values use cents.
Use the posted, unreversed STK-08 debit and matching COGS credit. Check all return destinations
and exclude any with missing location, pending reversals or ambiguous customer links before
preparing the input. Hold lines linked to vendor purchases until prior COGS is reconciled.
Use `activeStockAssignments` for the current assignment quantity. For an existing snapshot include
`baseline` and the ordered, posted movement `history`. Omit both only for verified first use.
A movement is a proposal, not a posting date or permission to write. Check historical assignment
timing before applying any proposal. A null movement means no change.

### Develop stock reconciliation

Keep mixed PO lines intact. Use ordered quantity less active Schedule assignments for available units.
Only the posted stock portion funds later STK-05 issues. An approved cancellation in either Schedule
decision field releases the allocation. Replaying an unchanged quantity produces no movement.
An original customer allocation needs separate cancellation evidence before its cost can enter stock.

The service-only develop mode `returned-stock` accepts a verified returned line, assignment date and
`expectedCents` for the full STK-08 debit. Preview is the default. Explicit `dryRun: false` posts
the movement and snapshot atomically. The caller must verify location, allocation links, disposal,
and the absence of a purchase against OPS before submitting the line. The database verifies the
unreversed journal, quantity, single destination, branch and movement history. Use the real return
MTA and OPS line IDs. The original vendor PO is unnecessary. This mode has no Airtable writeback.

### Scheduled reuse of returned stock

The production stock watcher selects single destinations of posted, unreversed STK-08 returns
even before the first stock snapshot exists. The OPS handler checks location, reversal and disposal
flags, the reciprocal Schedule reference, and the current customer assignments. It holds a purchase
link or ambiguous split for verification. On a change it rechecks the resolved return transaction,
destination, quantity and current return cost against the original debit before posting STK-05
or STK-06. The movement and snapshot share a transaction and a version check. A replay can retry
OPS link synchronization without posting the movement again. Develop uses the service-only replay
above with read-only source checks outside the hosted worker.

### Disposal reconciliation

- Count unique Schedule MTA IDs separately from absolute units. Filter on Return Transaction,
  Return Fully Resolved, When Received Back = For Disposal and a confirmed OPS disposal.
  Compare the return MTA extended cost to the original cost used by STK-10 as separate columns.
- In OPS, separate disposed lines with return references or return handling from warehouse-only
  disposals before summing values. Hold orphaned return dispositions for source review.
  Exclude ALL.STRIKE.PLATE from physical stock and keep missing costs separate from zero totals.
  A manual shortage or overage requires an explicit Adjustment Context.
- For historical STK-09 migration only, with no original link, use the current MTA cost only after confirming the matching
  quantity and fully received vendor Return PO. A missing destination stays unresolved.

### Production inventory reconciliation

The nightly commitment pass checks the calendar year containing the start date for late
confirmations. It then rereads older or skipped register rows that still have a stale cutoff,
including fully shipped POs. A cancellation, a change to Sent, Not Confirmed, or a switch to
Replacement, Display or Return PO clears the old standard commitment to zero.
A standalone disposed line with no customer assignments leaves the commitment on its Stock Disposed Date.
The disposal must be dated on or after confirmation, and Reverse Ledger must be clear. This does not create a shipment or another expense.
A free shipped item may release units without a transaction. Ignore an unpriced split copy
only when its single original already covers the units and the rounding is repeated. The register keeps its PO identity. A missing lookup does
not establish a withdrawal. Explicit previews retain their requested date bounds.

For a returned-stock movement, require a single vendor on the posted STK-08 journal. Compare
the saved plan and current Schedule vendor when present. Missing legacy lists are allowed,
but a conflicting vendor must be resolved before issuing stock. For a controlled backfill,
pause the stock watcher and preview each sync-ops-line request with dryRun set to true.
A service caller can set deferReturnLinks to true to keep OPS link writes separate from the
transaction. Verify the journal, snapshot and version before linking. Ordinary sync can retry
missing links on unchanged quantities. Resume the watcher after checking the links.

A FIN bill snapshot uses the net Invoice Amount only if the gross payable on STK-04A and
STK-04B agrees with that amount after applying Discount Lines Total. Do not include GRNI
clearing lines or replace an established snapshot on a normal retry.

## Warehouse stock disposal

STK-11 uses the OPS disposal flag and date to find a unique disposed FIN PO line. It uses
the FIN line's **Original Cost Extended** once, then debits 009.102 and credits 131.300.
The recent stock check discovers warehouse disposals. The same validation is available
for one OPS PO line through `warehouse-disposal-sync`. Finance approves the pending journal.
Missing or ambiguous FIN lines and disposals without sufficient linked stock cost wait for
source review. Placeholders, zero-cost items and customer returns are excluded from this rule.
