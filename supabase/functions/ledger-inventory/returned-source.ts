import { accountingDate } from "../_shared/accounting-date.ts";
import type { AirtableClient } from "../ledger-daily/airtable.ts";
import { OPS_BASE } from "../_shared/ops-po-line.ts";
import { RETURN_MTA_BASE, RETURN_MTA_TABLE } from "../_shared/schedule-mta.ts";
import { CUSTOMER_MTA, CUSTOMER_MTA_SOURCE_FIELDS, customerMtaIds } from "./customer-allocations.ts";
import { activeStockAssignments } from "./stock-intake.ts";
import { loadCustomerReturnSources, prepareCustomerReturns } from "./customer-return-source.mjs";
import { OPS_LINE, prorate } from "./plan.ts";

const fields = [...CUSTOMER_MTA_SOURCE_FIELDS, "fldpESgdr8JuTzKPH", "fld7nm9bfocUuT8td", "fldMSFjEYFAPyvdFm",
  "fldRxXa1h6rZ4QgYG", "fldl2P3sBpVOGyjGR", "fldPabsQCU720JJA8", "fldLO5tEkjGPM9MT9",
  "fld4sfs4UIR8lVfy7", "fldXO0mOsft92BcAA"];

// Stock created by a customer return has no purchase order. Its only cost basis is the posted return.
export async function readReturnedStock(ops: AirtableClient, schedule: AirtableClient, id: string,
  mta: string, through: string, previousAssigned: number, observedOn?: string) {
  const [raw] = await ops.readSourceRecords(OPS_BASE, OPS_LINE, [id], fields, false);
  const f = raw?.fields, refs = f?.fld4sfs4UIR8lVfy7;
  if (!f || f.fldXO0mOsft92BcAA || f.fldPabsQCU720JJA8 || f.fld7nm9bfocUuT8td ||
      !Array.isArray(f.fldRxXa1h6rZ4QgYG) || !f.fldRxXa1h6rZ4QgYG.length ||
      f.fldLO5tEkjGPM9MT9 !== "Add To Stock" || !Array.isArray(refs) || refs.length !== 1 || refs[0] !== mta)
    return { status: "waiting" } as const;
  const ids = customerMtaIds(f);
  const assignments = ids.length ? await schedule.readSourceRecords(RETURN_MTA_BASE, RETURN_MTA_TABLE, ids,
    [...Object.values(CUSTOMER_MTA), "fldVMtfm2uyHPPKp8", "fld6y1aBBKgwSppfu", "fldBDfEedYyxiSuI5", "fldSRf9FdAFPc2rb1", "fldsP0Rc9OItYaNT6"]) : [];
  if (assignments.some(({ fields }) => Array.isArray(fields.fldBDfEedYyxiSuI5) && fields.fldBDfEedYyxiSuI5.length > 1))
    return { status: "waiting" } as const;
  const { assigned, changedOn } = activeStockAssignments(raw, new Map(assignments.map(row => [row.id, row.fields])));
  if (assigned === previousAssigned) return { status: "unchanged" } as const;
  const evidence = await loadCustomerReturnSources(schedule, mta, ops);
  const { ready } = prepareCustomerReturns(evidence, "0001-01-01", through);
  const input = ready[0]?.input;
  if (!input?.resolved || input.outcome !== "Add To Stock" || input.id !== mta ||
      input.destinations.length !== 1 || input.destinations[0].line !== id ||
      typeof f.fldMSFjEYFAPyvdFm !== "number" || Math.abs(f.fldMSFjEYFAPyvdFm * 10 - input.quantity) > 1e-7)
    return { status: "waiting" } as const;
  const latest = changedOn.filter(value => typeof value === "string" && value).map(accountingDate).sort().at(-1);
  if (latest && latest > through) return { status: "waiting" } as const;
  const date = latest && latest >= ready[0].plan.event.entryDate && (!observedOn || latest > observedOn) ? latest : through;
  return { status: "ready", date, expectedCents: prorate(input.stockDisposition.unitCostCents, input.quantity, 10),
    line: { id, name: String(f.fldpESgdr8JuTzKPH ?? id), returnIds: [mta] as string[], quantity: input.quantity,
      assigned, vendorNames: input.stockDisposition.vendorNames, disposed: false, hasPurchaseCost: false } } as const;
}
