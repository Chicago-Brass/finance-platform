import { FIN, FIN_BASE } from "../_shared/fin-tables.ts";
export const base = FIN_BASE;
export const table = FIN.mtas;
export const fields = {
  converted: "fldiaClvqzvPXb82e",
  delivered: "fldNbSLBGLbuutyGm",
  status: "fld9CPwkdfROfucvm",
  type: "fldTM9dQBSpcme0v4",
  amount: "fldElYiiX73vjQxDC",
  cost: "fldraM5YVuATktU3m",
  freight: "fldJqOLGjAwvJ94aF",
  branch: "fldio1eQK3rm26DJW",
};
export const transactionTable = FIN.transactions;
export const transactionFields = {
  delivered: "fldBuykGHWqZ6x46e",
  amount: "fldKUdjK9ASIASiFX",
  type: "fldCRUjUEAJbxVgVf",
  branch: "fldAJSuXdZEY64gqN",
};
const excludedFeeTypes = new Set(["Return Transaction", "Display Transaction"]);
const eligibleTypes = new Set(["Standard Transaction", "Replacement Transaction", "Return Transaction"]);
const deliveredStatuses = new Set(["Order", "Delivered"]);

export function salesMilestones(record, from, to) {
  const data = record.fields;
  const types = data[fields.type] ?? [];
  const amount = data[fields.amount];
  const converted = data[fields.converted]?.slice(0, 10);
  if (!types.length || !types.every(type => eligibleTypes.has(type)) || !converted ||
      typeof amount !== "number" || !Number.isFinite(amount)) return [];
  const branches = data[fields.branch] ?? [];
  const common = { record_id: record.id, amount, branch: branches.length === 1 ? branches[0] : null };
  const delivered = data[fields.delivered]?.slice(0, 10);
  const rows = [];
  if (converted >= from && converted <= to) {
    rows.push({ ...common, event_date: converted, milestone: "converted" });
  }
  if (delivered >= from && delivered <= to && deliveredStatuses.has(data[fields.status])) {
    rows.push({ ...common, event_date: delivered, milestone: "delivered" });
  }
  return rows;
}

function deliveredAmount(recordId, milestone, date, amount, branches, from, to) {
  if (!date || date < from || date > to || typeof amount !== "number" || !Number.isFinite(amount) || (amount === 0 && milestone !== "delivered-cogs")) return [];
  return [{ record_id: recordId, milestone, event_date: date, amount, branch: branches?.length === 1 ? branches[0] : null }];
}

// FIN Delivered COGS uses signed Extended Cost, regardless of billing or sales status.
export function cogsMilestones({ id, fields: data }, from, to) {
  const date = data[fields.delivered]?.slice(0, 10);
  if (!date?.startsWith("2026-") || data[fields.type]?.includes("Display Transaction")) return [];
  return deliveredAmount(id, "delivered-cogs", date, data[fields.cost], data[fields.branch], from, to);
}

export function freightMilestones({ id, fields: data }, from, to) {
  const types = data[fields.type] ?? [];
  if (types.some(type => excludedFeeTypes.has(type))) return [];
  return deliveredAmount(id, "delivered-freight", data[fields.delivered]?.slice(0, 10), data[fields.freight], data[fields.branch], from, to);
}

export function coordinationMilestones({ id, fields: data }, from, to) {
  if (excludedFeeTypes.has(data[transactionFields.type])) return [];
  return deliveredAmount(id, "delivered-coordination", data[transactionFields.delivered]?.slice(0, 10), data[transactionFields.amount], data[transactionFields.branch], from, to);
}

// Only needed for posted lines whose original invoice predates the journal history.
export function invoiceDates(records, ids) {
  const requested = new Set(ids);
  const dates = records.map(({id, fields}) => {
    const date = fields["Invoice Date"]?.slice(0, 10);
    if (!requested.delete(id) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid FIN invoice date.");
    return { invoice_id: id, invoice_date: date };
  });
  if (requested.size) throw new Error("Missing FIN invoice.");
  return dates;
}

// Delivered is an invoice-date comparison, independent of payment eligibility.
export function deliveredDiscount(record) {
  const f = record.fields;
  if (f["Line Type"] !== "Discount" || f["Discount Line Status"] === "Expired") return [];
  const invoices = f["Linked Invoice"], dates = f["Invoice Date"];
  if (!invoices?.length && !dates?.length) return []; // Unlinked drafts have no reporting date.
  const amount = f["Line Amount "];
  if (invoices?.length !== 1 || dates?.length !== 1 || !Number.isFinite(amount) ||
      !/^\d{4}-\d{2}-\d{2}/.test(dates[0])) throw new Error("Ambiguous or incomplete FIN discount line.");
  if (!dates[0].startsWith("2026-")) return [];
  return [{ source_id: record.id, invoice_id: invoices[0], invoice_date: dates[0].slice(0, 10),
    amount, branch: f.Branch?.[0] || "Overhead", line_status: f["Discount Line Status"] ?? null }];
}

export async function readDeliveredDiscounts(token) {
  const url = new URL(`https://api.airtable.com/v0/${base}/${FIN.lines}`);
  // Refresh all 2026 invoice dates, including previously open discounts.
  url.searchParams.set("filterByFormula", "AND({Line Type}='Discount',LEFT(ARRAYJOIN({Invoice Date}),4)='2026')");
  for (const field of ["Line Type","Discount Line Status","Linked Invoice","Invoice Date","Line Amount ","Branch"]) {
    url.searchParams.append("fields[]", field);
  }
  const rows = [];
  for (;;) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`FIN discount scan failed (${response.status}).`);
    const page = await response.json();
    rows.push(...page.records.flatMap(deliveredDiscount));
    if (!page.offset) return rows;
    url.searchParams.set("offset", page.offset);
    await new Promise(resolve => setTimeout(resolve, 225));
  }
}

// Keep the source, selected fields and calculators together for each resumable phase.
const phases = {
  items: {
    table, fields,
    filter: from => `OR({Converted Date (Rollup)}>=DATETIME_PARSE('${from}'),{Delivered Date}>=DATETIME_PARSE('${from}'))`,
    rules: [salesMilestones, freightMilestones, cogsMilestones],
  },
  transactions: {
    table: transactionTable, fields: transactionFields,
    filter: from => `AND({Coordination}, {Completely Delivered Date}>=DATETIME_PARSE('${from}'))`,
    rules: [coordinationMilestones],
  },
};

export function scanPhase(phase, from, to) {
  if (!Object.hasOwn(phases, phase)) throw new Error("Unknown reporting phase.");
  const source = phases[phase];
  const url = new URL(`https://api.airtable.com/v0/${base}/${source.table}`);
  url.searchParams.set("returnFieldsByFieldId", "true");
  url.searchParams.set("pageSize", "100");
  for (const field of Object.values(source.fields)) url.searchParams.append("fields[]", field);
  url.searchParams.set("filterByFormula", source.filter(from));
  return {
    url,
    rows: records => records.flatMap(record => source.rules.flatMap(rule => rule(record, from, to))),
  };
}
