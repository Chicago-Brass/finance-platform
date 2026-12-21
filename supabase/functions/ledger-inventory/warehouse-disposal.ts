import { returnTransactionIds, TRANSACTION_LINK } from "./return-transactions.ts";
import type { AirtableClient } from "../ledger-daily/airtable.ts";
import type { LedgerPaymentEvent } from "../ledger-payment/ledger.ts";
import { OPS_BASE, OPS_LINE, OPS_LINE_LEDGER } from "../_shared/ops-po-line.ts";
import { IDs, cents, orderedCents, validDate } from "./plan.ts";

export const WAREHOUSE_DISPOSAL = "STK-11";
const FIN = "app0Q1UMEdUeWl538", FIN_LINES = "tblenG3gmoYXO8Gh9";
const OPS_FIELDS = {
  item: "fldpESgdr8JuTzKPH", quantity: "fldMSFjEYFAPyvdFm", disposed: "fldPabsQCU720JJA8",
  date: "fldpPlEQAO5pAQ2xY", parent: "fldyYtqfYSWG3k7Wn", po: "fld7nm9bfocUuT8td",
  returned: "fldSvEPicygzboQKb", returnMta: "fldFqpyWo0yFpaaLV", assigned: "fldvzstom7nrfI7F7",
  transactions: TRANSACTION_LINK, reverse: OPS_LINE_LEDGER.reverse,
};
const FIN_FIELDS = {
  item: "fld0gkcKgroc1Xfg0", quantity: "fldMDeTzAvhUyvw4u", date: "fldcEmKOVopXllgfx",
  disposed: "fldsEvu86HjdDkU22", cost: "fldHmNBEZDm1lD2cF",
};
type Disposal = { id: string; item: string; date: string; parent?: string; po?: string; finId: string; amountCents: number };

export async function recentWarehouseDisposals(client: AirtableClient, from: string) {
  const [disposed, date] = await Promise.all([
    client.sourceField(OPS_BASE, OPS_LINE, OPS_FIELDS.disposed),
    client.sourceField(OPS_BASE, OPS_LINE, OPS_FIELDS.date),
  ]);
  const ids = new Set<string>();
  let offset: string | undefined;
  do {
    const page = await client.querySourceRecords(OPS_BASE, OPS_LINE,
      `AND(${disposed},${date},${date}>=DATETIME_PARSE("${from}"))`, [OPS_FIELDS.date], offset);
    for (const row of page.records) ids.add(row.id);
    offset = page.offset;
  } while (offset);
  return ids;
}

export async function loadWarehouseDisposal(client: AirtableClient, id: string): Promise<Disposal | undefined> {
  if (!IDs.test(id)) throw new Error("Provide one OPS PO line ID.");
  const [row] = await client.readSourceRecords(OPS_BASE, OPS_LINE, [id], Object.values(OPS_FIELDS));
  const f = row.fields;
  if (f[OPS_FIELDS.disposed] !== true || f[OPS_FIELDS.reverse] || f[OPS_FIELDS.returned] !== "No" ||
      f[OPS_FIELDS.returnMta]?.length || f[OPS_FIELDS.assigned]?.length) return;
  if ((await returnTransactionIds(client, f[OPS_FIELDS.transactions] ?? [])).size) return;
  const item = f[OPS_FIELDS.item], quantity = f[OPS_FIELDS.quantity], date = f[OPS_FIELDS.date];
  if (typeof item !== "string" || !item.trim() || item.trim().toUpperCase() === "ALL.STRIKE.PLATE") return;
  if (!validDate(date) || typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0)
    throw new Error("Warehouse disposal needs a valid date and positive disposed quantity.");
  const { amountCents, finId } = await readFinDisposalCost(client, item, quantity, date);
  if (!amountCents) return;
  const link = (values: string[] | undefined) => {
    if (!values?.length) return undefined;
    if (values.length !== 1 || !IDs.test(values[0])) throw new Error("Warehouse disposal has ambiguous PO links.");
    return values[0];
  };
  return { id, item, date, parent: link(f[OPS_FIELDS.parent]), po: link(f[OPS_FIELDS.po]), finId, amountCents };
}

export async function readFinDisposalCost(client: AirtableClient, item: string, quantity: number, date: string) {
  if (!item.trim() || !Number.isFinite(quantity) || quantity <= 0 || !validDate(date))
    throw new Error("A disposal match needs an item, positive quantity and disposal date.");
  const [sku, qty, disposedOn, disposed] = await Promise.all(
    [FIN_FIELDS.item, FIN_FIELDS.quantity, FIN_FIELDS.date, FIN_FIELDS.disposed]
      .map(field => client.sourceField(FIN, FIN_LINES, field)));
  const mirror = await client.querySourceRecords(FIN, FIN_LINES,
    `AND(${disposed},${sku}=${JSON.stringify(item)},ABS(${qty})=${quantity},DATETIME_FORMAT(${disposedOn},"YYYY-MM-DD")="${date}")`,
    Object.values(FIN_FIELDS));
  if (mirror.offset || mirror.records.length !== 1)
    throw new Error("A unique disposed FIN PO line could not be verified.");
  const [fin] = mirror.records;
  const raw = fin.fields[FIN_FIELDS.cost];
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0)
    throw new Error("The FIN disposal does not have a valid Original Cost Extended.");
  const amountCents = orderedCents(1, raw);
  if (!Number.isSafeInteger(amountCents)) throw new Error("The disposal amount exceeds ledger precision.");
  return { amountCents, finId: fin.id };
}

export function planWarehouseDisposal(source: Disposal, branch?: string): LedgerPaymentEvent {
  return {
    inventoryLineRecordId: source.id,
    source: { tableId: OPS_LINE, recordId: source.id, recordName: source.item },
    eventType: "created", entryDate: source.date,
    categories: [{
      ruleCode: WAREHOUSE_DISPOSAL, entryKey: "warehouse-disposal", transactionType: "Warehouse stock disposal",
      postings: [{
        debitAccount: { number: "009.102" }, creditAccount: { number: "131.300" }, amount: cents(source.amountCents),
        branch, poRecordId: source.po, sourceRecordIds: [source.id, source.finId, ...(source.parent ? [source.parent] : [])],
      }],
    }],
  };
}
