# Inventory and vendor credits - T-chart and rollout

[Shared T-Chart](https://chicagobrass.sharepoint.com/:x:/r/Intranet/_layouts/15/doc2.aspx?sourcedoc=%7BF609079B-B392-421C-A170-878D5E60CD60%7D) | [Airtable triggers](airtable-triggers.md)

**Live in develop and production.** The Return PO controls pending inventory. The vendor credit records how much we recovered. Only the inventory rules reduce original COGS on returns. Converted and Delivered reporting remain separate.

## Who records each event

AP means Accounts Payable (211.100). GRNI means goods received but not yet invoiced (211.200). A purchase order is a PO. MTA means the item record linked to a transaction.

| Rule | Source and event | Debit | Credit |
|---|---|---|---|
| STK-01 | Confirmed standard PO line, reduce by linked shipped MTA units at line cost | 131.100 tracking increases | 131.100 tracking decreases on shipment |
| STK-02 | Unbilled units received on a PO line at receipt cost | 131.200 | GRNI |
| STK-03A | First bill clears open customer receipts on the linked PO | GRNI | 131.200 |
| STK-03B | First bill clears open stock receipts on the linked PO | GRNI | 131.200 |
| STK-04A | Vendor bill for customer goods, customer share only | 004.010 COGS and 922.000 billed freight | AP |
| STK-04B | Vendor bill for stock, stock share only | 131.300 stock and 922.000 billed freight | AP |
| STK-05 | Stock issued to a customer order | 004.010 | 131.300 |
| STK-06 | Cancelled allocation restored to stock | 131.300 | 004.010 |
| STK-07 | Sent bank or card payment for inventory, including mixed payments | AP | Bank or card |
| STK-08 | Returned customer units restocked | 131.300 | 004.010 |
| STK-09A | Return PO created for customer goods at original extended cost | 131.400 pending returns | 004.010 |
| STK-09B | Return PO fully received, same amount as opening | 004.014 unrecovered return costs | 131.400 |
| STK-09C | Open return PO cancelled, undo opening | 004.010 | 131.400 |
| STK-10 | Customer return disposed of | 004.012 | 004.010 |
| STK-11 | Approved warehouse disposal at FIN Original Cost Extended | 009.102 | 131.300 |
| STK-12A | Approved shortage | 009.102 | 131.300 |
| STK-12B | Approved overage | 131.300 | 009.102 |
| EXP-04 / EXP-15 internal | Display-only vendor bill | 006.005 | AP |
| EXP-37 | Negative AP credit or non-sales-tax expense invoice linked only to 004.011 | AP | 004.011 |
| EXP-08 / INV-08 internal | Vendor issues a return credit invoice excluding 004.011 rebates | AP on credit invoice | 004.014 |
| EXP-09 / PAY-11 internal | Apply credit to bill | AP on bill | AP on source credit |
| EXP-10 / EXP-32 internal | Direct return refund invoice without a previously booked credit | AP on refund invoice | 004.014 |
| EXP-11 / PAY-13 internal | Vendor sends cash | Linked bank | AP on refund or existing credit |

STK-01 tracks quantities outside the double-entry journal. STK-03 clears all open receipts on each linked PO at original cost on the first bill, even a partial bill. STK-04 records the actual bill once. Assign all billed freight to STK-04B if every line is stock, otherwise to STK-04A, under Overhead. Leave display-only bank and card payments on EXP-05/06 and discounts on EXP-07.

## Return lifecycle

1. Use the Return PO ID and creation date. Sum original cost for the units being returned, using the linked original item costs prorated by returned quantity. Preserve the original branch split. A customer return item alone cannot open a second STK-09. Enforce one shared quantity limit across stock, vendor and disposal. Hold previously restocked units for review because their cost already left COGS.
2. Carry the full amount while partially received. On the actual Fully Received date clear the stored opening by branch, even without a credit. Cancellation instead undoes the open amount. Reopened or redated orders need review. A receipt dated before creation closes on creation day and retains the reported date as evidence. If first seen complete, reconstruct both dated events. Review missing dates, missing costs, stock-only returns without prior COGS and conflicting quantities.
3. On the effective invoice date use the absolute return credit or negative refund invoice amount. A credit requires no PO to clear inventory. Require a Return PO or returned-item reference, or a verified return classification independent of PO status. Hold unclear credits until classified. Keep unrelated price corrections, rebates and bounced payments separate. If the vendor pays an existing credit, settle its AP directly and skip a second recovery.
4. For a sent application use the fully paid bill's Credits Applied and its linked source credits. For cash use the sent payment's allocated refund share on Payment Date. Never apply or refund more than the remaining credit. A credit before PO completion can temporarily credit 004.014. Reconcile timing by vendor and reference, without changing 131.400.

**Example** - A $100 return opens $100 pending and reduces COGS by $100. Completion clears pending and leaves $100 unrecovered. An $80 credit leaves $20 unrecovered. Apply $60 to a bill and receive $20 cash against that credit. Remaining credit is $0. Neither settlement affects COGS. With no credit, $100 remains unrecovered. A direct $80 refund instead follows EXP-10 and EXP-11 only.

## How to check a month

- The hourly production scan checks OPS Return POs created from 2026 onward at minute 17. Inventory adjustments are excluded. Missing cancellation dates outside the current and previous Chicago day require review.
- For 131.400, add openings to the previous balance and subtract completions and cancellations. Compare each remaining PO with its saved opening by branch.
- For 004.014, subtract return credits and direct recoveries from completed cost. The difference is net expense. It does not establish what suppliers owe.
- For 211.100, check the bill and credit separately. A credit application nets to zero. A bank receipt needs a sent refund or a credit marked Cash Refund. Verify bank evidence before classifying an unmarked negative payment.
- Compare gross product bills with Invoice Amount less the signed Discount Lines Total. The invoice snapshot stores the net amount. Check the discount posting independently.
- The historical migration refreshed Schedule and FIN references. New PO events store journal IDs in Supabase. The hourly PO reader does not write Schedule fields.
