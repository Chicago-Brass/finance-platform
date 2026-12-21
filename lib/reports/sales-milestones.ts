import { OPS_BASE, OPS_LINE } from "../../supabase/functions/_shared/ops-po-line";
import { FIN, FIN_BASE } from "../../supabase/functions/_shared/fin-tables";

export const salesMilestones = {
  converted: { account: "004.001", suffix: "C", label: "004.001 Product Revenue (Converted)", table: FIN.mtas, recordLabel: "MTA" },
  "converted-coordination": { account: "004.002", suffix: "C", label: "004.002 Coordination Fees Charged (Converted)", table: FIN.transactions, recordLabel: "Transaction" },
  "converted-freight": { account: "004.003", suffix: "C", label: "004.003 Freight Charged to Clients (Converted)", table: FIN.mtas, recordLabel: "MTA" },
  "converted-cogs": { account: "004.010", suffix: "C", label: "004.010 Cost of Goods Sold (Converted)", table: FIN.mtas, recordLabel: "MTA" },
  delivered: { account: "004.001", suffix: "D", label: "004.001 Product Revenue (Delivered)", table: FIN.mtas, recordLabel: "MTA" },
  "delivered-coordination": { account: "004.002", suffix: "D", label: "004.002 Coordination Fees Charged (Delivered)", table: FIN.transactions, recordLabel: "Transaction" },
  "delivered-freight": { account: "004.003", suffix: "D", label: "004.003 Freight Charged to Clients (Delivered)", table: FIN.mtas, recordLabel: "MTA" },
  "delivered-cogs": { account: "004.010", suffix: "D", label: "004.010 Cost of Goods Sold (Delivered)", table: FIN.mtas, recordLabel: "MTA" },
  "delivered-freight-in": { account: "922.000", suffix: "D", label: "922.000 Freight In (Delivered)", table: FIN.invoices, recordLabel: "Invoice" },
  "delivered-discounts": { account: "004.011", suffix: "D", label: "004.011 Purchase Discounts & Rebates (Delivered)", table: FIN.invoices, recordLabel: "Invoice" },
  "delivered-inventory": { account: "009.102", suffix: "D", label: "009.102 Inventory Adjustment (Delivered)", table: OPS_LINE, recordLabel: "PO line" },
} as const;

export function isInvoiceCost(milestone: SalesMilestone) {
  return salesMilestones[milestone].table === FIN.invoices;
}

export function isDeliveredCost(milestone: SalesMilestone) {
  return isInvoiceCost(milestone) || milestone === "delivered-inventory";
}

export type SalesMilestone = keyof typeof salesMilestones;
export const deliveredByAccount = new Map<string, SalesMilestone>();
for (const key of Object.keys(salesMilestones) as SalesMilestone[]) {
  const { account, suffix } = salesMilestones[key];
  if (suffix === "D") deliveredByAccount.set(account, key);
}

export const convertedByAccount = new Map(deliveredByAccount);
for (const key of Object.keys(salesMilestones) as SalesMilestone[]) {
  const { account, suffix } = salesMilestones[key];
  if (suffix === "C") convertedByAccount.set(account, key);
}

export function isSalesMilestone(value: unknown): value is SalesMilestone {
  return typeof value === "string" && Object.hasOwn(salesMilestones, value);
}

export function salesMilestoneSourceUrl(milestone: SalesMilestone, recordId: string) {
  return `https://airtable.com/${milestone === "delivered-inventory" ? OPS_BASE : FIN_BASE}/${salesMilestones[milestone].table}/${encodeURIComponent(recordId)}`;
}
