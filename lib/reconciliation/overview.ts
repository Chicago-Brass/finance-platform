import type { createClient } from "@/lib/supabase/server";
import { todayChicago } from "@/lib/dates";
import { historyPageSize } from "./model";

export function parseReconciliationHistory(account: string | null, value: string | null) {
  const page = Number(value ?? 1);
  if ((account && !/^[\d.]{1,20}$/.test(account)) || !Number.isSafeInteger(page) || page < 1 || page > 1000000) return null;
  return { account: account || null, page };
}

export function readReconciliationOverview(client: Awaited<ReturnType<typeof createClient>>, filter: { account: string | null; page: number }, includeOverview: boolean) {
  return client.rpc("reconciliation_overview", {
    p_as_of: todayChicago(), p_account: filter.account, p_offset: (filter.page - 1) * historyPageSize,
    p_limit: historyPageSize, p_include_overview: includeOverview,
  });
}
