import { RETURN_MTA_BASE, RETURN_MTA_TABLE } from "../_shared/schedule-mta.ts";
import { IDs, validDate } from "./plan.ts";
import type { AirtableClient } from "../ledger-daily/airtable.ts";

// The same OPS source-ID fields used by FIN AP Product branch allocation.
export const CUSTOMER_MTA_LINKS = ["fldzO8j3mmHX4Nu8l", "fldVXGVkQpgSK6M1G"] as const;
const OPS_MTA_LINKS = ["fldvzstom7nrfI7F7", "fldod6OlQZzdAPJ0s"] as const;
export const CUSTOMER_MTA_SOURCE_FIELDS = [...CUSTOMER_MTA_LINKS, ...OPS_MTA_LINKS] as const;
export const CUSTOMER_MTA = {
  quantity: "fldHZ8qlXNldUYKLl", transaction: "fld3wDEBWG7ajWbxv",
  type: "fldQs9wL3mtaXSDC6", shipped: "fldfWjX1n4PIDUiV2",
};
// Only fixed validation messages may be shown in the maintenance dashboard.
export class AllocationError extends Error {}

export type InventorySource = { id: string; fields: Record<string, unknown> };

export function customerMtaIds(fields: InventorySource["fields"]): string[] {
  const sourceIds = CUSTOMER_MTA_LINKS.flatMap((field, index) => {
    const raw = fields[field];
    const values = raw == null || raw === "" ? [] : [raw].flat();
    const translated = values.flatMap(value => {
      if (typeof value !== "string") throw new AllocationError("The PO line's Schedule MTA lookup is invalid.");
      const ids = value.split(",").map(id => id.trim()).filter(Boolean);
      if (ids.some(id => !IDs.test(id))) throw new AllocationError("The PO line has an invalid Schedule MTA ID.");
      return ids;
    });
    const links = fields[OPS_MTA_LINKS[index]];
    if (Array.isArray(links) && new Set(translated).size < new Set(links).size)
      throw new AllocationError("The OPS line links to an MTA whose Schedule record ID is unavailable.");
    return translated;
  });
  return [...new Set(sourceIds)];
}

export function repeatedMtaLinks(lines: InventorySource[]): Set<string> {
  const owners = new Map<string, string>();
  const repeated = new Set<string>();
  for (const line of lines) {
    try {
      for (const id of customerMtaIds(line.fields)) {
        const owner = owners.get(id);
        if (owner && owner !== line.id) repeated.add(id);
        else owners.set(id, line.id);
      }
    } catch {
      // The individual allocation will hold the malformed line.
    }
  }
  return repeated;
}

export function customerAllocation(line: InventorySource, records: ReadonlyMap<string, InventorySource["fields"]>, asOf?: string,
    repeated?: ReadonlySet<string>, shippedOnly: boolean | "freeShipment" = false) {
  let assigned = 0, shipped = 0;
  for (const id of customerMtaIds(line.fields)) {
    const f = records.get(id);
    if (!f) throw new AllocationError("A linked Schedule MTA could not be read.");
    const types = [f[CUSTOMER_MTA.type]].flat();
    if (types.includes("Return Transaction")) continue;
    const rawDates = asOf === undefined ? [] : [f[CUSTOMER_MTA.shipped]].flat().filter(date => date != null && date !== "");
    const dates = [...new Set(rawDates.map(date => typeof date === "string" ? date.slice(0, 10) : ""))];
    if (dates.length > 1 || dates.some(date => !validDate(date)))
      throw new AllocationError("A linked customer MTA has conflicting or invalid ship dates.");
    if (shippedOnly && (!dates[0] || !asOf || dates[0] > asOf)) continue;
    if (repeated?.has(id)) throw new AllocationError("A customer MTA is linked to multiple PO lines without a verified split.");
    const job = f[CUSTOMER_MTA.transaction];
    const qty = f[CUSTOMER_MTA.quantity];
    const tenths = typeof qty === "number" ? Math.round(qty * 10) : NaN;
    // A dated, zero-cost shipment can release quantity without attributing dollars to a transaction.
    const freeUnlinked = shippedOnly === "freeShipment" && (job == null || (Array.isArray(job) && !job.length));
    if (!freeUnlinked && (!Array.isArray(job) || job.length !== 1 || !job.every(id => typeof id === "string" && IDs.test(id))))
      throw new AllocationError("A linked customer MTA must have exactly one transaction.");
    if (!Number.isSafeInteger(tenths) || tenths <= 0 || Math.abs(Number(qty) * 10 - tenths) > 1e-7)
      throw new AllocationError("A linked customer MTA has no verifiable quantity.");
    assigned += tenths;
    if (asOf === undefined) continue;
    if (dates[0] && dates[0] <= asOf) shipped += tenths;
  }
  if (!Number.isSafeInteger(assigned) || !Number.isSafeInteger(shipped)) throw new AllocationError("MTA allocation exceeds safe precision.");
  return { assigned, shipped };
}

export async function readCustomerMtas(client: AirtableClient, lines: InventorySource[]) {
  const ids = new Set<string>();
  for (const line of lines) {
    try {
      for (const id of customerMtaIds(line.fields)) ids.add(id);
    } catch {
      // The planner holds malformed lines individually.
    }
  }
  return client.readSourceRecords(RETURN_MTA_BASE, RETURN_MTA_TABLE, [...ids], Object.values(CUSTOMER_MTA), false);
}

export async function readSecuringBranch(client: AirtableClient, line: InventorySource, mtas: InventorySource[]) {
  const ids = customerMtaIds(line.fields);
  const assigned = mtas.filter(row => ids.includes(row.id) &&
    ![row.fields[CUSTOMER_MTA.type]].flat().includes("Return Transaction"));
  const transactionIds = assigned.flatMap(row => {
    const value = row.fields[CUSTOMER_MTA.transaction];
    return Array.isArray(value) && value.length === 1 && typeof value[0] === "string" ? value : [];
  });
  if (!assigned.length || transactionIds.length !== assigned.length) return;
  const transactionTable = "tblm091Iu5d3IPfaK";
  const securingTable = "tblUvW4Rc0iDyptEe";
  const securing = "fldNmdGKqux8wKl54";
  const branch = "fldh4fyjBIOwUcFXz";
  const transactions = await client.readSourceRecords(RETURN_MTA_BASE, transactionTable, transactionIds, [securing], false);
  if (transactions.length !== new Set(transactionIds).size) return;
  const securingIds = transactions.map(row => row.fields[securing]);
  if (securingIds.some(ids => !Array.isArray(ids) || !ids.length)) return;
  const linked = [...new Set(securingIds.flat() as string[])];
  const records = await client.readSourceRecords(RETURN_MTA_BASE, securingTable, linked, [branch], false);
  if (records.length !== linked.length || records.some(row => !Array.isArray(row.fields[branch]) || row.fields[branch].length !== 1)) return;
  const names = [...new Set(records.flatMap(row => row.fields[branch]))];
  if (names.length !== 1) return;
  const [name] = names;
  return typeof name === "string" && ["Chicago", "Milwaukee", "Minneapolis"].includes(name) ? name : undefined;
}
