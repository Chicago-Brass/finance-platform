import { accountingDate } from "../_shared/accounting-date.ts";
import { customerAllocation, customerMtaIds, type InventorySource } from "./customer-allocations.ts";
import { validDate, type Line } from "./plan.ts";
import type { Snapshot } from "./stock.ts";

export const RETURN_TO_STOCK = "fldUzdIRoms8NNaC3";
export const RETURN_TO_STOCK_ON = "fldRlZ44L2rxIIKVk";

// The dispatcher allows 115 seconds. Leave time for the response and share the
// budget across the batch. AirtableClient reserves 20 seconds before each read.
export function stockCheckDeadline(started: number, now = Date.now()) {
  return Math.min(started + 105_000, now + 45_000);
}

function links(fields: InventorySource["fields"], keys: string[]) {
  const ids = keys.flatMap(key => Array.isArray(fields[key]) ? fields[key] as string[] : []);
  return [...new Set(ids)];
}

export function cancelledAssignment(raw: InventorySource, assignments: InventorySource[]) {
  const returned = raw.fields[RETURN_TO_STOCK_ON];
  if (raw.fields[RETURN_TO_STOCK] !== true || raw.fields.fldm3rV2NYqMkTa4P || raw.fields.fldPabsQCU720JJA8 ||
      !raw.fields.fldY9T0Qxah7Kx9iF || typeof returned !== "string") return;
  const date = accountingDate(returned);
  const ids = links(raw.fields, ["fldvzstom7nrfI7F7", "fldod6OlQZzdAPJ0s", "fldFqpyWo0yFpaaLV"]);
  const approved = assignments.filter(({ id, fields }) => ids.includes(id) && fields.fldVfOdtmRdNcb3ZF === "Success" &&
    typeof fields.fldbNdUePgPCsBhv5 === "string" && accountingDate(fields.fldbNdUePgPCsBhv5) <= date &&
    typeof fields.fldLSLtphWsQ4lCea === "string" && fields.fldLSLtphWsQ4lCea.startsWith("Approved") &&
    links(fields, ["fldRSPfLfMi279MNk", "fld17pnwQSIG1AiF0", "fldWSOGLwjNYdoRdT"]).includes(raw.id));
  if (approved.length !== 1) return;
  const qty = approved[0].fields.fldrVecaSqvLq97NL;
  if (typeof qty !== "number") return;
  const quantity = Math.round(qty * 10);
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || Math.abs(qty * 10 - quantity) > 1e-7) return;
  return { cancellation: approved[0].id, date, quantity };
}

export function currentStock(raw: InventorySource, mtas: InventorySource[], line: Line, through: string, snapshot?: Snapshot) {
  const { assigned, changedOn } = activeStockAssignments(raw, new Map(mtas.map(row => [row.id, row.fields])));
  const available = line.quantity - assigned;
  const dates = changedOn.filter((value): value is string => typeof value === "string" && Boolean(value))
    .map(accountingDate).filter(date => validDate(date) && date <= through);
  const latest = dates.sort().at(-1);
  const date = latest && snapshot && latest > snapshot.date ? latest : through;
  return { line, date, ordered: line.quantity, available, expectedVersion: snapshot?.version,
    assignmentQuantities: assigned ? [assigned] : [] };
}

// OPS excludes an approved cancellation in either Cancel or Cancel Decision.
export function activeStockAssignments(raw: InventorySource, records: ReadonlyMap<string, InventorySource["fields"]>, repeated?: ReadonlySet<string>) {
  // A cancelled assignment can outlive its transaction. Only active rows consume stock.
  const active: string[] = [];
  const changedOn: unknown[] = [raw.fields.fldpFMDdB2S7otkT3, raw.fields.fldl2P3sBpVOGyjGR];
  for (const id of customerMtaIds(raw.fields)) {
    const fields = records.get(id);
    if (!fields) throw new Error("A linked Schedule MTA could not be read.");
    changedOn.push(fields.fldSRf9FdAFPc2rb1, fields.fldsP0Rc9OItYaNT6);
    const decisions = [fields.fldVMtfm2uyHPPKp8, fields.fld6y1aBBKgwSppfu];
    if (decisions.some(value => value === "Approved - Leave on Schedule" || value === "Approved - Delete off Schedule"))
      continue;
    active.push(id);
  }
  const { assigned } = customerAllocation({ id: raw.id, fields: { fldzO8j3mmHX4Nu8l: active } }, records, undefined, repeated);
  return { assigned, changedOn };
}
