import type { AirtableClient } from "../ledger-daily/airtable.ts";
import { OPS_BASE, OPS_LINE } from "../_shared/ops-po-line.ts";
import { RETURN_MTA_BASE, RETURN_MTA_TABLE } from "../_shared/schedule-mta.ts";
import { CUSTOMER_MTA, CUSTOMER_MTA_SOURCE_FIELDS, customerMtaIds, readSecuringBranch } from "./customer-allocations.ts";
import { loadCountAdjustments, type HistoricalOverage } from "./count-adjustments.ts";
import { IDs, lineEvent, validDate } from "./plan.ts";
import { activeStockAssignments, RETURN_TO_STOCK } from "./stock-intake.ts";
import { stockDelta } from "./stock.ts";

type Release = { mtaId: string; deliveredOn: string; deliveredTenths: number; releaseCents: number };
const delivered = "fldi8l7XV7d9Zng3b", status = "fld6HHxBloaQyFyur", poLine = "fldBDfEedYyxiSuI5";
const mirrorTable = "tblU59IITh1ncOA2w", opsLineId = "fldl2VLRmAYt4BqHX";

// Only the first issue from a historical count with a single delivered assignment is supported.
export async function readCountRelease(ops: AirtableClient, schedule: AirtableClient, count: HistoricalOverage, request: Release) {
  const { id, date } = count;
  const { mtaId, deliveredOn, deliveredTenths, releaseCents } = request;
  if (typeof mtaId !== "string" || !IDs.test(mtaId) || typeof deliveredOn !== "string" || !validDate(deliveredOn) ||
      deliveredOn < date || !deliveredOn.startsWith("2026-") || !Number.isSafeInteger(deliveredTenths) || deliveredTenths <= 0 ||
      !Number.isSafeInteger(releaseCents) || releaseCents <= 0)
    throw new Error("Provide one Schedule MTA, delivery date, delivered tenths and exact release cents.");
  const { ready } = await loadCountAdjustments(ops, date, date, id, count);
  if (ready.length !== 1) throw new Error("The count no longer matches the reviewed overage.");
  const { input, plan: { identity } } = ready[0];
  const [line] = await ops.readSourceRecords(OPS_BASE, OPS_LINE, [id], [...CUSTOMER_MTA_SOURCE_FIELDS, RETURN_TO_STOCK], false);
  if (!line || line.id !== id || line.fields[RETURN_TO_STOCK] || customerMtaIds(line.fields).join() !== mtaId)
    throw new Error("Verify the single customer assignment on the original count line.");
  const [mta] = await schedule.readSourceRecords(RETURN_MTA_BASE, RETURN_MTA_TABLE, [mtaId],
    [...Object.values(CUSTOMER_MTA), delivered, status, poLine, "fldVMtfm2uyHPPKp8", "fld6y1aBBKgwSppfu"], false);
  const f = mta?.fields;
  const mirrors = f?.[poLine];
  if (!mta || mta.id !== mtaId || f[status] !== "Delivered" ||
      !["Standard Transaction", "Replacement Transaction"].includes([f[CUSTOMER_MTA.type]].flat().join()) ||
      [f[delivered]].flat().join() !== deliveredOn || [f[CUSTOMER_MTA.shipped]].flat().join() !== deliveredOn ||
      !Array.isArray(mirrors) || mirrors.length !== 1 || !IDs.test(mirrors[0]))
    throw new Error("Verify the delivered customer MTA, shipment date and original PO line.");
  const [mirror] = await schedule.readSourceRecords(RETURN_MTA_BASE, mirrorTable, mirrors, [opsLineId], false);
  const { assigned } = activeStockAssignments(line, new Map([[mtaId, f]]));
  const ordered = identity.quantityTenths;
  if (mirror?.id !== mirrors[0] || mirror.fields[opsLineId] !== id || assigned !== deliveredTenths || assigned > ordered)
    throw new Error("Delivered quantity or reciprocal PO line differs from the reviewed issue.");
  const branch = await readSecuringBranch(schedule, line, [mta]);
  if (!branch) throw new Error("Verify the Securing branch before releasing the count.");
  const next = { ordered, available: ordered - assigned, date: deliveredOn, version: 1 };
  const move = stockDelta({ ...next, expectedVersion: 0 }, { ordered, available: ordered, date, version: 0 },
    { quantity: ordered, cents: identity.amountCents }, []);
  if (move.cents !== releaseCents) throw new Error("The count cost differs from the expected release.");
  const event = lineEvent({ id, po: input.purchaseOrder!.id, quantity: ordered, stock: true, poCost: 0,
    branch, name: input.name, vendorNames: input.vendorNames }, deliveredOn, "STK-05", "004.010", "131.300", move.cents, "stock-1");
  event.categories[0].postings[0].sourceRecordIds = [id, mtaId];
  return { identity, event, next, move };
}
