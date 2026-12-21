export type DiscrepancyPeriod = "ytd" | "all";

export type DiscrepancyReason = {
  id: string;
  label: string;
  description: string;
  action?: string;
  referenceNote?: string;
  columns?: string[];
  count: number;
  cents: number;
  resolved?: boolean;
  pending?: "shipment" | "decision" | "ram" | "verification";
};

export type DiscrepancySection = {
  id: string;
  title: string;
  oldCents: number | null;
  newCents: number | null;
  differenceCents: number | null;
  reviewed?: true;
  roundingCents?: number;
  note?: string;
  mapping?: string;
  reasons: DiscrepancyReason[];
};

export type DiscrepancySnapshot = {
  version: string;
  asOf: string;
  year: number;
  periods: { ytd: DiscrepancySection[]; all?: DiscrepancySection[] };
};

export type DiscrepancyRecord = {
  id: string;
  label: string;
  date: string | null;
  side: "OLD" | "NEW" | "Ledger";
  kind: string;
  sourceCents: number;
  cents: number;
  table?: string;
  sourceUrl?: string;
  entry?: number;
  transactionNumbers?: string[];
  invoiceNumbers?: string[];
  counterpart?: { id: string; table: string };
};

export type WorkbookReference = { id: string; table: string; values: string[] };
export type DiscrepancyRecordPage = { records: DiscrepancyRecord[] };

export const AIRTABLE_CONVERTED = "https://airtable.com/app0Q1UMEdUeWl538/pagGuHQC3VQ1EgZmX/edit";
export const DISCREPANCY_PAGE_SIZE = 50;
