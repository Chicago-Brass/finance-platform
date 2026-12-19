# Maintenance monitoring

Monitoring replaces the Progress workspace at `/progress`. The Issues tab keeps its existing URL.
Documentation opens the standalone guide at `/documentation` in a new tab. The guide and its
direct HTML path require the same Maintenance access as the tab. Sync the public Site distribution
by copying its index.html and documentation/ assets into public/documentation/ (assets alongside
index.html). Use full dashboard screenshots with synthetic data, excluding browser controls. Check every preview at normal size and enlarged. The guide runs locally in the
browser and never calls the finance APIs.

The workspace has compact daily activity and summary metrics followed by Sync requests, Failures
and Rules tables. Entries drill into the shared right drawer. Chart buckets and date boundaries use
America/Chicago. Requests count logical runs plus standalone calls. Retries with the same run key
appear under Calls, and record/rule outcomes appear under Attempts. Posted journals and journal
lines are counted from actual posted ledger rows in the Rules view. Related journals link to the
General Ledger when there is a matching already-posted entry for the same source and rule.

The migration exposes only sanitized rows through authenticated RPCs. Recording calls stores time,
HTTP status, trigger and correlation key. It does not store headers or payloads. The daily worker
recognizes dashboard and scheduled run keys. A caller already authenticated to the ledger webhook
can set `x-ledger-trigger: manual-record` for a targeted manual push or
`x-ledger-trigger: airtable-automation` for an automation. Earlier unlabelled targeted runs remain
Targeted push. Inventory checkpoints contribute to the view where already recorded. Call telemetry
starts when the updated daily worker is deployed, and calls the worker cannot record do not appear.

An administrator can resolve an error with a note or reopen it. The change affects the monitoring
queue only. The recorded outcome is preserved, and a newer failed occurrence reopens the item.
Resolution events keep the actor, note and timestamp independently of posting.
A completed sync with failures shows Resolved once its recorded failures are all resolved.
Its historical failure count and attempt history remain available.

Release order: apply the monitoring migration, deploy the daily worker, then release the web app.

## Discrepancy Report

The standalone `/discrepancy-reports` page opens from Maintenance and compares the OLD and NEW cards in Airtable’s Converted (FOR AUDIT)
income statement. The date in the app identifies the snapshot. All Time follows
the scope of the source cards, including cards whose view is already limited
to the current year. The source record list for each reason adds to its signed
contribution to New minus Old.

Build a fresh snapshot with `scripts/build-converted-discrepancy.py` and the
current read-only Airtable extracts. Provide `chart-cards.json` in the extract
directory with `[[oldAll, newAll], [oldYtd, newYtd]]` values in cents by section.
Keep source extracts and generated files outside Git. Use
`scripts/publish-converted-discrepancy.mjs` to verify and upload detail files
under a new version before updating the private summary. Test with synthetic
data in develop and use the existing Maintenance role for access.

The NEW discount chart uses paid invoice lines marked Discount and Applied and linked to
004.011. Include `Discount Line Status` in the `new-lines.json` extract. For the discount
comparison, an optional private `verified-manual-discounts.json`
extract can identify the manual credits and rebates verified during the AP
migration. Supply the audit’s FIN invoice IDs, invoice line IDs, manual discount
amount and NEW chart magnitude. The report classifies the item only when the line
IDs and amount still agree with the snapshot.

The Ledger Discrepancy Report compares the NEW chart totals with posted
Income Statement activity. Converted sales uses the same active sales
milestones as the Income Statement. Journal amounts use the mapped accounts
and reporting dates. The section note describes mixed-account mappings and
the separate disposal and inventory-adjustment scopes. The NEW vs Ledger report covers year to date.

Read each comparison separately. Payroll includes Workers Compensation and
Operating Expenses includes Shipping Insurance. These rows cannot be added to
produce a statement total. Use the NEW year-to-date card when available. Inventory YTD comes from the adjustment date because Airtable shows a single all-time sum.

- Split 922.000 by the source invoice's operating category. The remainder goes
  to Freight In. Count repeat freight within each period by shared purchase order.
- Compare customer freight at the transaction level using the item's transaction
  and the invoice linked from the ledger line. Distribute fractional cents by
  transaction first. Carrier costs have no equivalent NEW card.
- Compare COGS at the transaction level when both the item and the vendor bill
  identify a single transaction. Keep stock movements and multi-transaction
  bills in separate reasons. The chart and journal can use different dates.
- Use posted INV-12 and INV-15 invoice headers when breaking down unmatched
  customer freight. A posted deposit does not itself recognize freight.
- Group STK-10 and direct warehouse stock disposals with Trashed Product.
  Other 009.102 postings belong to Inventory Adjustments.
- Check that the two shares of each split account sum to its full posted balance.
  Only source links establish matches. Different reporting dates and different
  units of comparison can leave unmatched rows without any posting error.

Capture Finance data with `scripts/read-discrepancy-ledger.mjs`, then build
the private report with `scripts/build-ledger-discrepancy.py`. Publish using
the `ledger` argument on `scripts/publish-converted-discrepancy.mjs`. Both
reports use the existing Maintenance permission.

For historical Freight In reviews with supplier documents, the optional argument after the version in the ledger snapshot builder is a private evidence JSON file for the
same snapshot date. It carries verified supplier invoice amounts, affected
purchase orders, journal references, and the remaining exceptions. The build
checks those amounts against the chart population and requires them to add up
before writing the report. Keep supplier documents and evidence out of Git.

A second private evidence JSON file may supply verified disposal links and
prior-year conversions matched to posted vendor bills. The builder checks
the affected journals and dollar amounts, reports the net differences, and
keeps unallocated COGS separate. Both evidence files must use the same date
as the report snapshot.
