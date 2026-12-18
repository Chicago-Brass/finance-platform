export const base = "app0Q1UMEdUeWl538";
export const table = "tblDhJAJFVYBQ4plD";
export const fields = {
  converted: "fldiaClvqzvPXb82e",
  delivered: "fldNbSLBGLbuutyGm",
  status: "fld9CPwkdfROfucvm",
  type: "fldTM9dQBSpcme0v4",
  amount: "fldElYiiX73vjQxDC",
  branch: "fldio1eQK3rm26DJW",
};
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
  if (converted <= to && delivered >= from && delivered <= to && deliveredStatuses.has(data[fields.status])) {
    rows.push({ ...common, event_date: delivered, milestone: "delivered" });
  }
  return rows;
}
