export const salesMilestones = {
  converted: { account: "004.001", suffix: "C", label: "004.001 Product Revenue (Converted)", table: "tblDhJAJFVYBQ4plD", recordLabel: "MTA" },
  delivered: { account: "004.001", suffix: "D", label: "004.001 Product Revenue (Delivered)", table: "tblDhJAJFVYBQ4plD", recordLabel: "MTA" },
  "delivered-coordination": { account: "004.002", suffix: "D", label: "004.002 Coordination Fees Charged (Delivered)", table: "tblKAChQnBIblK2gS", recordLabel: "Transaction" },
  "delivered-freight": { account: "004.003", suffix: "D", label: "004.003 Freight Charged to Clients (Delivered)", table: "tblDhJAJFVYBQ4plD", recordLabel: "MTA" },
  "delivered-cogs": { account: "004.010", suffix: "D", label: "004.010 Cost of Goods Sold (Delivered)", table: "tblDhJAJFVYBQ4plD", recordLabel: "MTA" },
  "delivered-freight-in": { account: "922.000", suffix: "D", label: "922.000 Freight In (Delivered)", table: "tbldQXuqNEp8G5pfs", recordLabel: "Invoice" },
  "delivered-discounts": { account: "004.011", suffix: "D", label: "004.011 Purchase Discounts & Rebates (Delivered)", table: "tbldQXuqNEp8G5pfs", recordLabel: "Invoice" },
} as const;

export function isInvoiceCost(milestone: SalesMilestone) {
  return salesMilestones[milestone].recordLabel === "Invoice";
}

export type SalesMilestone = keyof typeof salesMilestones;
export const salesMilestoneKeys = Object.keys(salesMilestones) as SalesMilestone[];

export function isSalesMilestone(value: unknown): value is SalesMilestone {
  return typeof value === "string" && Object.hasOwn(salesMilestones, value);
}

export function salesMilestoneSourceUrl(milestone: SalesMilestone, recordId: string) {
  return `https://airtable.com/app0Q1UMEdUeWl538/${salesMilestones[milestone].table}/${encodeURIComponent(recordId)}`;
}
