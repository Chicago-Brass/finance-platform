import { OPS_BASE } from "../_shared/ops-po-line.ts";
import { RETURN_MTA_BASE, RETURN_MTA_TABLE } from "../_shared/schedule-mta.ts";
import type { LedgerPaymentEvent } from "../ledger-payment/ledger.ts";
import type { AirtableClient } from "../ledger-daily/airtable.ts";
import { cents, IDs, OPS_LINE, prorate, validDate } from "./plan.ts";

export const RETURN_PO = "tbluu8xLl2sH5K6Bl";
type ReturnItem = { id: string; original: string; legacyOriginal?: string; line: string; quantity: number; shipped: number;
  cents: number; branch?: string; transaction?: string; vendorNames?: string[] };
export type ReturnOrder = { id: string; name: string; date: string; status: string; endDate?: string; rawReceivedDate?: string; items: ReturnItem[] };
// The cancellation timestamp falls out of the two-day Airtable lookup window.
// Keep an already posted cancellation stable. Never invent a date for a new one.
export function sameReturnClose(order: ReturnOrder, status: string, endDate?: string) {
  return status === order.status && (endDate === order.endDate ||
    (status === "Cancelled" && !!endDate && !order.endDate));
}

export function returnEvents(order: ReturnOrder) {
  if (!IDs.test(order.id) || !validDate(order.date) || !order.items?.length || !order.status || order.status === "Inventory Adjustment")
    throw new Error("Expected a dated Return PO with verified original costs.");
  const used = new Map<string, number>();
  const lines = new Set<string>();
  for (const item of order.items) {
    const total = (used.get(item.original) ?? 0) + item.quantity;
    if (![item.line,item.id,item.original].every(id => IDs.test(id)) || lines.has(item.line + item.original) ||
        ![item.quantity,item.shipped,item.cents].every(n => Number.isSafeInteger(n) && n > 0) || total > item.shipped)
      throw new Error("Verify return quantities, original shipment and unit costs.");
    used.set(item.original, total);
    lines.add(item.line + item.original);
  }
  const event = (ruleCode: string, transactionType: string, entryDate: string, dr: string, cr: string): LedgerPaymentEvent => ({
    inventoryReturnPoId: order.id, eventType: "created", entryDate,
    source: { tableId: RETURN_PO, recordId: order.id, recordName: order.name },
    categories: [{ ruleCode, transactionType, display: { vendorNames: [...new Set(order.items.flatMap(x => x.vendorNames ?? []))] },
      postings: order.items.map(x => ({
        amount: cents(x.cents), branch: x.branch, poRecordId: order.id,
        sourceRecordIds: [x.line,x.id,x.original,...(x.legacyOriginal ? [x.legacyOriginal] : []),...(x.transaction ? [x.transaction] : [])],
        debitAccount: { number: dr }, creditAccount: { number: cr },
      })) }],
  });
  const events = [event("STK-09A","Open return to vendor",order.date,"131.400","004.010")];
  const cancelled = order.status === "Cancelled";
  if (cancelled || order.status === "Fully Received") {
    if (!order.endDate || !validDate(order.endDate) || order.endDate < order.date)
      throw new Error("Verify the effective completion or cancellation date of this Return PO.");
    events.push(cancelled ? event("STK-09C","Cancel return to vendor",order.endDate,"004.010","131.400")
      : event("STK-09B","Complete return to vendor",order.endDate,"004.014","131.400"));
  }
  return events;
}

const po = { name:"fldMxcusA9HqH3w1p", type:"fldHPzffArRiUOPQq", status:"fld2Hl3xfBE8uEvgj", created:"fldmcZJHN9rU6Hx5w",
  received:"fldPXLBteXHuGgKha", lines:"fldwQapzS10261spQ", vendor:"fldOpE8AkxTR5sK7X", adjustment:"fldyZuyA1aVuppuhW" };
const line = { po:"fld7nm9bfocUuT8td", qty:"fldMSFjEYFAPyvdFm", mta:"fld4sfs4UIR8lVfy7", handling:"fldLO5tEkjGPM9MT9" };
const mta = { qty:"fldHZ8qlXNldUYKLl", original:"fldmqQKV8BkRVqDcS", unit:"fldx28wU5LKDuLskf", branch:"fld9VswbI0f5FnIwR",
  shipped:"fldfWjX1n4PIDUiV2", delivered:"fldcnKoxVAiqvTF0r", transaction:"fld3wDEBWG7ajWbxv", action:"fld9Azgp37tOlRAGK",
  returns:"fldH3SEODWucOHrmM" };
type Row = { id: string; fields: Record<string,unknown> };
function links(f: Row["fields"], key: string) {
  const ids = f[key];
  return Array.isArray(ids) ? ids.filter(id => IDs.test(id)) as string[] : [];
}
export async function readReturnOrders(ops: AirtableClient, schedule: AirtableClient, recordId?: string, known = new Set<string>()) {
  if (recordId !== undefined && !IDs.test(recordId)) throw new Error("Expected an OPS Return PO ID.");
  const type = await ops.sourceField(OPS_BASE, RETURN_PO, po.type);
  const created = await ops.sourceField(OPS_BASE, RETURN_PO, po.created);
  const filter = `AND(${type}='Return PO',YEAR(${created})>=2026${recordId ? `,RECORD_ID()='${recordId}'` : ""})`;
  let offset: string | undefined;
  const rows: Row[] = [];
  do {
    const page = await ops.querySourceRecords(OPS_BASE, RETURN_PO, filter, Object.values(po), offset);
    rows.push(...page.records);
    offset = page.offset;
  } while (offset);
  const orders = rows.filter(r => !r.fields[po.adjustment] && r.fields[po.status] !== "Inventory Adjustment");
  const cancelled = orders.filter(r => r.fields[po.status] === "Cancelled");
  const cancelledOn = new Map<string,string>();
  // OPS has no dedicated cancellation date. Verify today's and yesterday's status edits
  // directly against Airtable in Chicago time. Older undated cancellations need review.
  if (cancelled.length) {
    const status = await ops.sourceField(OPS_BASE, RETURN_PO, po.status);
    for (const days of [0,1]) {
      const date = new Intl.DateTimeFormat("en-CA",{timeZone:"America/Chicago"}).format(Date.now()-days*86400000);
      const formula = `AND(${filter},${status}='Cancelled',DATETIME_FORMAT(SET_TIMEZONE(LAST_MODIFIED_TIME(${status}),'America/Chicago'),'YYYY-MM-DD')='${date}')`;
      const { records } = await ops.querySourceRecords(OPS_BASE,RETURN_PO,formula,[po.status]);
      for (const r of records) cancelledOn.set(r.id,date);
    }
  }
  const openings = orders.filter(r => !known.has(r.id));
  const lines = await ops.readSourceRecords(OPS_BASE, OPS_LINE, openings.flatMap(r => links(r.fields,po.lines)), Object.values(line), false);
  const returns = await schedule.readSourceRecords(RETURN_MTA_BASE, RETURN_MTA_TABLE, lines.flatMap(r => links(r.fields,line.mta)), Object.values(mta), false);
  const originals = await schedule.readSourceRecords(RETURN_MTA_BASE, RETURN_MTA_TABLE, returns.flatMap(r => links(r.fields,mta.original)), Object.values(mta), false);
  return orders.map(({id,fields:f}) => {
    const status = String(f[po.status] ?? "");
    const rawReceivedDate = status === "Fully Received" ? String(f[po.received] ?? "").slice(0,10) : undefined;
    const date = String(f[po.created]).slice(0,10);
    const endDate = rawReceivedDate && validDate(rawReceivedDate) ? [rawReceivedDate,date].sort()[1] : cancelledOn.get(id);
    const order: ReturnOrder = { id, name:String(f[po.name] ?? id),date,status,endDate,rawReceivedDate,items:[] };
    if (known.has(id)) return order;
    // Only new openings use live costs. Closing entries always use the stored allocation.
    const items: ReturnItem[] = [];
    for (const lid of links(f,po.lines)) {
      const l = lines.find(r => r.id === lid)?.fields;
      if (!l || links(l,line.po).join() !== id || l[line.handling] !== "Request Back to Vendor") return order;
      const ret = returns.find(r => r.id === links(l,line.mta).join());
      if (!ret || ret.fields[mta.action] !== "Request Back to Vendor") return order;
      const originalIds = links(ret.fields,mta.original);
      const requested = Math.round(-Number(l[line.qty])*10);
      if (!originalIds.length || requested !== Math.round(-Number(ret.fields[mta.qty])*10)) return order;
      let allocated = 0;
      for (const originalId of originalIds) {
      const original = originals.find(r => r.id === originalId);
      const quantity = originalIds.length === 1 ? requested : Math.round(Number(original?.fields[mta.qty])*10);
      allocated += quantity;
      if (!original || !links(original.fields,mta.returns).includes(ret.id) || !Number.isSafeInteger(quantity)) return order;
      const src = original.fields;
      const shipped = Math.round(Number(src[mta.qty])*10);
      const cost = Math.round(Number(src[mta.unit])*Number(src[mta.qty])*100);
      if (!(shipped >= quantity && quantity > 0 && Number.isSafeInteger(cost) && cost > 0) ||
          ![src[mta.shipped],src[mta.delivered]].flat().some(d => validDate(String(d).slice(0,10)))) return order;
      const branches = [...new Set([src[mta.branch]].flat().filter(Boolean).map(String))];
      const branch = branches.length === 1 ? (["Chicago","Milwaukee","Minneapolis"].includes(branches[0]) ? branches[0] : "Overhead") : undefined;
      items.push({id:ret.id,original:original.id,line:lid,quantity,shipped,cents:prorate(cost,quantity,shipped),branch,
        transaction:links(ret.fields,mta.transaction)[0],vendorNames:[f[po.vendor]].flat().filter(Boolean).map(String)});
      }
      if (allocated !== requested) return order;
    }
    return { ...order, items };
  });
}
