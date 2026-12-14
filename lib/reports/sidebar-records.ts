import type { StatementActivity, StatementSummary } from "@/lib/reconciliation/model";
import { cleanDate } from "@/lib/dates";
import { ledgerAccountParam } from "@/components/ledger-table-utils";

export type SidebarFilters = {
  query: string; month: string; account: string; offset: string;
  side: "all" | "debit" | "credit";
  outcome: "all" | "succeeded" | "failed" | "pending";
};
export const EMPTY_SIDEBAR_FILTERS: SidebarFilters = { query: "", month: "", account: "", offset: "", side: "all", outcome: "all" };
export type SidebarSummary = { debit?: number; credit?: number; net?: number; succeeded?: number; failed?: number; pending?: number };
export type SidebarOption = { value: string; label: string };
export type SidebarOptions = { months: SidebarOption[]; accounts?: SidebarOption[]; offsets?: SidebarOption[] };
export type SidebarAccountCounts = { total: number; debit: number; credit: number };
export type SidebarPage<T> = { accountCounts?: SidebarAccountCounts; statement?: StatementSummary & { difference: number; transactionCount: number; activityCounts: Record<StatementActivity, { count: number; amount: number }> }; records: T[]; total: number; next: string | null; summary: SidebarSummary; options: SidebarOptions };

export function parseSidebarFilters(params: Pick<URLSearchParams, "get">): SidebarFilters {
  const filters = { query: params.get("q")?.trim() ?? "", month: params.get("month") ?? "", account: params.get("lineAccount") ?? "",
    offset: params.get("offset") ?? "", side: params.get("side") || "all", outcome: params.get("outcome") || "all" };
  if (filters.query.length > 200 || (filters.month && (!/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month) || !cleanDate(`${filters.month}-01`, "")))
    || (filters.account && !ledgerAccountParam(filters.account))
    || (filters.offset && !["split", "none"].includes(filters.offset) && !ledgerAccountParam(filters.offset))
    || !["all", "debit", "credit"].includes(filters.side) || !["all", "succeeded", "failed", "pending"].includes(filters.outcome)) {
    throw new RangeError("Choose valid sidebar filters.");
  }
  return filters as SidebarFilters;
}

export function appendSidebarFilters(baseUrl: string, filters: SidebarFilters) {
  const url = new URL(baseUrl, "https://finance.internal");
  for (const [key, value] of Object.entries({ q: filters.query.trim(), month: filters.month, lineAccount: filters.account,
    offset: filters.offset, side: filters.side, outcome: filters.outcome })) {
    if (value && value !== "all") url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  url.searchParams.delete("after");
  return url.pathname + (url.searchParams.size ? `?${url.searchParams}` : "");
}

export function sidebarFiltered(filters: SidebarFilters) {
  return !!(filters.query.trim() || filters.month || filters.account || filters.offset || filters.side !== "all" || filters.outcome !== "all");
}
