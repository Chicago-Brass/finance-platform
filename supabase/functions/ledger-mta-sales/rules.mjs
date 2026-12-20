export const base = "app0Q1UMEdUeWl538";
export const table = "tblDhJAJFVYBQ4plD";
export const fields = {
  converted: "fldiaClvqzvPXb82e",
  delivered: "fldNbSLBGLbuutyGm",
  status: "fld9CPwkdfROfucvm",
  type: "fldTM9dQBSpcme0v4",
  amount: "fldElYiiX73vjQxDC",
  freight: "fldJqOLGjAwvJ94aF",
  branch: "fldio1eQK3rm26DJW",
};
export const transactionTable = "tblKAChQnBIblK2gS";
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

function deliveredFee(recordId, milestone, date, amount, branches, from, to) {
  if (!date || date < from || date > to || typeof amount !== "number" || !Number.isFinite(amount) || amount === 0) return [];
  return [{ record_id: recordId, milestone, event_date: date, amount, branch: branches?.length === 1 ? branches[0] : null }];
}

export function freightMilestones({ id, fields: data }, from, to) {
  const types = data[fields.type] ?? [];
  if (types.some(type => excludedFeeTypes.has(type))) return [];
  return deliveredFee(id, "delivered-freight", data[fields.delivered]?.slice(0, 10), data[fields.freight], data[fields.branch], from, to);
}

export function coordinationMilestones({ id, fields: data }, from, to) {
  if (excludedFeeTypes.has(data[transactionFields.type])) return [];
  return deliveredFee(id, "delivered-coordination", data[transactionFields.delivered]?.slice(0, 10), data[transactionFields.amount], data[transactionFields.branch], from, to);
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
