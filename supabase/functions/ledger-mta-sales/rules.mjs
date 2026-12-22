import { FIN, FIN_BASE } from "../_shared/fin-tables.ts";
export const base = FIN_BASE;
export const table = FIN.mtas;
export const fields = {
  shipped: "fldm01jlIaq2lpt0a", tax: "fldEAPvvg68gTnHff",
  states: "fldUDSoJo5Iu3Yx1G", transactions: "fld6RupcJ9OHRhYIz",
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
  converted: "fld6zv1M7GFaLw5gp",
  delivered: "fldBuykGHWqZ6x46e",
  amount: "fldKUdjK9ASIASiFX",
  type: "fldCRUjUEAJbxVgVf",
  branch: "fldAJSuXdZEY64gqN",
};
const excludedFeeTypes = new Set(["Return Transaction", "Display Transaction"]);

// Each view uses its own event date. Preserve signed sales and costs, including returns.
function events({ id, fields: data }, source, suffix, amount, from, to) {
  if (!Number.isFinite(amount)) return [];
  const branches = data[source.branch];
  const branch = branches?.length === 1 ? branches[0] : null;
  const rows = [];
  for (const basis of ["converted", "delivered"]) {
    const date = data[source[basis]]?.slice(0, 10);
    if (!date || date < from || date > to) continue;
    if (suffix && !date.startsWith("2026-") && (basis === "converted" || suffix === "-cogs")) continue;
    if (suffix === "-freight" || suffix === "-coordination") {
      if (basis === "converted" ? amount <= 0 : amount === 0) continue;
    }
    rows.push({ record_id: id, milestone: basis + suffix, event_date: date, amount, branch });
  }
  return rows;
}

export function salesMilestones(record, from, to) {
  if (record.fields[fields.type]?.includes("Display Transaction")) return [];
  // A conversion qualifies the sale even when it predates the delivery window.
  if (!record.fields[fields.converted]) return [];
  return events(record, fields, "", record.fields[fields.amount], from, to);
}

export function cogsMilestones(record, from, to) {
  if (record.fields[fields.type]?.includes("Display Transaction")) return [];
  return events(record, fields, "-cogs", record.fields[fields.cost], from, to);
}

export function freightMilestones(record, from, to) {
  if (record.fields[fields.type]?.some(type => excludedFeeTypes.has(type))) return [];
  return events(record, fields, "-freight", record.fields[fields.freight], from, to);
}

export function coordinationMilestones(record, from, to) {
  if (excludedFeeTypes.has(record.fields[transactionFields.type])) return [];
  return events(record, transactionFields, "-coordination", record.fields[transactionFields.amount], from, to);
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
    filter: from => `OR({Shipped Out Date}>=DATETIME_PARSE('${from}'),{Converted Date (Rollup)}>=DATETIME_PARSE('${from}'),{Delivered Date}>=DATETIME_PARSE('${from}'))`,
    rules: [salesMilestones, freightMilestones, cogsMilestones],
  },
  transactions: {
    table: transactionTable, fields: transactionFields,
    filter: from => `AND({Coordination},OR({Completely Delivered Date}>=DATETIME_PARSE('${from}'),{Clear to Purchase (Converted)}>=DATETIME_PARSE('${from}')))`,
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

// FIN state link IDs differ from the AP mirror. Never infer a state from branch.
const taxStates = new Set(["recBmKx69AVyxG2zq", "recXE4yWfx0BOo2r8", "recVTQDzEPNrhDfze"]);
export function shippedTax({id, fields: f}, from, to) {
  const shipped = f[fields.shipped];
  if (!shipped || shipped < from || shipped > to || !["Ordered", "Delivered"].includes(f[fields.status])) return [];
  const states = f[fields.states] ?? [];
  const tax = f[fields.tax];
  if (!states.some(state => taxStates.has(state)) || tax == null || tax === 0) return [];
  const sales = f[fields.transactions] ?? [];
  const branches = f[fields.branch] ?? [];
  if (states.length !== 1 || sales.length > 1 || branches.length > 1 || !Number.isFinite(tax) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(shipped)) throw new Error("Ambiguous FIN tax item " + id);
  const branch = branches[0];
  return [{item:id, shipped, state_id:states[0], tax, sale:sales[0] ?? null,
    branch: !branch ? null : ["Chicago","Milwaukee","Minneapolis"].includes(branch) ? branch : "Overhead"}];
}
