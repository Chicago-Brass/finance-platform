import { returnTransactionIds, TRANSACTION_LINK } from "./return-transactions.ts";
import type { LedgerPaymentEvent } from "../ledger-payment/ledger.ts";
import type { AirtableClient } from "../ledger-daily/airtable.ts";
import { OPS_BASE, OPS_LINE, OPS_LINE_LEDGER } from "../_shared/ops-po-line.ts";
import { cents, IDs, prorate, validDate } from "./plan.ts";

export const stockCountRules = {
  Shortage: { code: "STK-12A", name: "Confirm an inventory count shortage", debit: "009.102", credit: "131.300" },
  Overage: { code: "STK-12B", name: "Confirm an inventory count overage", debit: "131.300", credit: "009.102" },
} as const;

const PO = "tbluu8xLl2sH5K6Bl", VENDOR = "tblPVl7P9QsZJZ6VV";
const LINE = {
  name: "fldpESgdr8JuTzKPH", context: "fldayJNnIJ5RD6txl", date: "fldny3SKxnByse1Gr", origin: "fldgZAYnEEhJzv43v",
  quantity: "fldMSFjEYFAPyvdFm", originalCost: "fldNAYy2DlwsLPxKg", item: "fldO4j2lDldc7G7GJ",
  po: "fld7nm9bfocUuT8td", returned: "fldLSM3z1FZcz2XJs", disposed: "fldPabsQCU720JJA8",
  transactions: TRANSACTION_LINK, assignments: "fldvzstom7nrfI7F7", returnMta: "fldFqpyWo0yFpaaLV", reverse: OPS_LINE_LEDGER.reverse,
};
const ORDER = {
  adjustment: "fldyZuyA1aVuppuhW", type: "fldHPzffArRiUOPQq", status: "fld2Hl3xfBE8uEvgj",
  lines: "fldwQapzS10261spQ", vendors: "fldlByyUNYX9DKjfZ", originalForReturn: "fldwyupkljstNj8RR",
};
const VENDOR_NAME = "fldr94k5LMJE2P8NH";
type Context = keyof typeof stockCountRules;
export type StockCountAdjustment = {
  id: string; name?: string; item: string; context: Context; adjustedOn: string;
  quantity: number; unitCost: number; lineSource?: string; returned?: true; disposed?: true; assigned?: true;
  purchaseOrder?: { id: string; type?: string; status?: string; inventoryAdjustment?: true; linksBack: boolean; returnOrder?: true };
  vendorNames?: string[];
};

function units(value: number, places: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return NaN;
  const [digits, exponent = "0"] = String(Math.abs(value)).split("e");
  return Math.sign(value) * Math.round(Number(`${digits}e${Number(exponent) + places}`));
}

export type HistoricalOverage = { id: string; date: string; expectedCents: number };

export function historicalOverageRequest(service: boolean, input: {
  historicalOverage?: boolean; recordId?: string; from?: string; to?: string; expectedCents?: number;
}): HistoricalOverage | undefined {
  if (input.historicalOverage === undefined || input.historicalOverage === false) return;
  const { recordId, from, to, expectedCents } = input;
  if (!service || input.historicalOverage !== true || typeof recordId !== "string" || !IDs.test(recordId) ||
      typeof from !== "string" || !validDate(from) || !from.startsWith("2026-") || from !== to ||
      typeof expectedCents !== "number" || !Number.isSafeInteger(expectedCents) || expectedCents <= 0)
    throw new Error("Historical overages require service access, one OPS line, one 2026 count date and exact expected cents.");
  return { id: recordId, date: from, expectedCents };
}

export function planStockCount(input: StockCountAdjustment, historical?: HistoricalOverage) {
  if (!IDs.test(input.id) || !IDs.test(input.item) || !Object.hasOwn(stockCountRules, input.context) || !validDate(input.adjustedOn))
    throw new Error("A count adjustment requires an item, Adjustment Context and Inventory Adjusted date.");
  if (input.name?.trim().toUpperCase() === "ALL.STRIKE.PLATE")
    throw new Error("Placeholder items have no physical inventory cost.");
  const order = input.purchaseOrder;
  const dedicated = order ? IDs.test(order.id) && order.linksBack && order.type === "Standard PO" &&
    order.inventoryAdjustment === true && order.status === "Inventory Adjustment" && !order.returnOrder :
    input.lineSource === "Inventory Adjustment";
  if (historical && (input.id !== historical.id || input.adjustedOn !== historical.date || !input.assigned ||
      input.context !== "Overage" || !order || input.lineSource !== "Inventory Adjustment"))
    throw new Error("Historical review requires the specified assigned overage on a dedicated adjustment PO and line.");
  if (!dedicated || (input.lineSource && input.lineSource !== "Inventory Adjustment") || input.returned || input.disposed || (input.assigned && !historical))
    throw new Error("Record the count difference on a dedicated unassigned inventory adjustment line.");
  const signedQuantity = units(input.quantity, 1);
  const unitCostCents = units(input.unitCost, 2);
  const quantityTenths = Math.abs(signedQuantity);
  if (!Number.isSafeInteger(signedQuantity) || !quantityTenths ||
      Math.abs(input.quantity * 10 - signedQuantity) > 1e-7 ||
      (input.context === "Overage" && signedQuantity < 0))
    throw new Error("Provide the nonzero count difference with a quantity sign consistent with Adjustment Context.");
  if (!Number.isSafeInteger(unitCostCents) || unitCostCents <= 0)
    throw new Error("The count difference requires a verified positive Original Cost (Main).");
  // FIN Original Cost Extended uses OPS Original Cost (Main) times Quantity. Context sets the posting direction.
  const amountCents = prorate(unitCostCents, quantityTenths, 10);
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0)
    throw new Error("The count adjustment must round to a positive ledger amount.");
  if (historical && amountCents !== historical.expectedCents)
    throw new Error("Original Cost Extended differs from the expected overage.");
  const rule = stockCountRules[input.context];
  const event: LedgerPaymentEvent = {
    inventoryLineRecordId: input.id,
    source: { tableId: OPS_LINE, recordId: input.id, recordName: input.name },
    entryDate: input.adjustedOn, eventType: "created",
    categories: [{
      ruleCode: rule.code, entryKey: "inventory-count", transactionType: rule.name,
      display: { vendorNames: input.vendorNames },
      postings: [{
        debitAccount: { number: rule.debit }, creditAccount: { number: rule.credit },
        amount: cents(amountCents), branch: "Overhead", sourceRecordIds: [input.id], poRecordId: order?.id,
      }],
    }],
  };
  const identity = { item: input.item, context: input.context, adjustedOn: input.adjustedOn,
    quantityTenths, unitCostCents, amountCents, po: order?.id ?? null };
  return { event, identity };
}

function idFor(values: unknown) {
  return Array.isArray(values) && values.length === 1 && typeof values[0] === "string" && IDs.test(values[0]) ?
    values[0] as string : undefined;
}

export async function loadCountAdjustments(client: AirtableClient, from: string, through: string, recordId?: string, historical?: HistoricalOverage) {
  if (!validDate(from) || !validDate(through) || from > through || (recordId !== undefined && !IDs.test(recordId)))
    throw new Error("Provide an inclusive adjustment date range and an optional OPS PO line ID.");
  const context = await client.sourceField(OPS_BASE, OPS_LINE, LINE.context);
  const date = await client.sourceField(OPS_BASE, OPS_LINE, LINE.date);
  const scope = recordId ? `RECORD_ID()=${JSON.stringify(recordId)}` :
    `OR(NOT(${date}),AND(${date}>=DATETIME_PARSE("${from}"),${date}<DATEADD(DATETIME_PARSE("${through}"),1,'days')))`;
  const formula = `AND(OR(${context}="Shortage",${context}="Overage"),${scope})`;
  const rows = [];
  let offset: string | undefined;
  do {
    const page = await client.querySourceRecords(OPS_BASE, OPS_LINE, formula, Object.values(LINE), offset);
    rows.push(...page.records);
    offset = page.offset;
  } while (offset);
  const transactionIds = rows.flatMap(row => row.fields[LINE.transactions] ?? []);
  const returns = await returnTransactionIds(client, transactionIds);
  const orderIds = rows.flatMap(row => Array.isArray(row.fields[LINE.po]) ? row.fields[LINE.po] : []);
  const orders = new Map((await client.readSourceRecords(OPS_BASE, PO, orderIds, Object.values(ORDER), false)).map(row => [row.id, row.fields]));
  const vendorIds = [...orders.values()].flatMap(fields => fields[ORDER.vendors] ?? []);
  const vendors = new Map((await client.readSourceRecords(OPS_BASE, VENDOR, vendorIds, [VENDOR_NAME], false))
    .map(row => [row.id, row.fields[VENDOR_NAME]]));
  const ready = [], held = [];
  for (const row of rows) {
    const f = row.fields;
    try {
      if (f[LINE.transactions]?.some((id: string) => returns.has(id)))
        throw new Error("A return transaction belongs in the customer return workflow.");
      if (f[LINE.reverse] === true) throw new Error("Reverse Ledger is checked. Do not post this count adjustment.");
      const poId = idFor(f[LINE.po]), order = poId ? orders.get(poId) : undefined;
      if (f[LINE.po]?.length && (!poId || !order)) throw new Error("The original adjustment PO link is unresolved.");
      const input: StockCountAdjustment = {
        id: row.id, name: f[LINE.name], item: idFor(f[LINE.item]) ?? "", context: f[LINE.context], adjustedOn: f[LINE.date],
        quantity: f[LINE.quantity], unitCost: f[LINE.originalCost], lineSource: f[LINE.origin],
        returned: f[LINE.returned] || (f[LINE.returnMta]?.length ? true : undefined),
        disposed: f[LINE.disposed], assigned: f[LINE.assignments]?.length ? true : undefined,
        ...(poId && order && { purchaseOrder: { id: poId, type: order[ORDER.type], status: order[ORDER.status],
          inventoryAdjustment: order[ORDER.adjustment], linksBack: order[ORDER.lines]?.includes(row.id) === true,
          returnOrder: order[ORDER.originalForReturn]?.length ? true : undefined },
          vendorNames: (order[ORDER.vendors] ?? []).map((id: string) => vendors.get(id)).filter((name: unknown) => typeof name === "string") }),
      };
      const plan = planStockCount(input, historical);
      if (input.adjustedOn >= from && input.adjustedOn <= through) ready.push({ input, plan });
    } catch (error) {
      held.push({ id: row.id, context: f[LINE.context], reason: error instanceof Error ? error.message : String(error) });
    }
  }
  ready.sort((a, b) => a.input.adjustedOn.localeCompare(b.input.adjustedOn) || a.input.id.localeCompare(b.input.id));
  return { ready, held };
}
