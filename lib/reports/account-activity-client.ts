import type { AccountActivityParts, ActivityFilters, DrillRange } from "./account-activity";

type ActivityScope = DrillRange & { account: string };
type ActivityPage = { filters: ActivityFilters; cursor?: string | null };
type CacheEntry = { data: AccountActivityParts[keyof AccountActivityParts]; expiresAt: number };
export type AccountActivityCache = Map<string, CacheEntry>;

function activityParams(input: ActivityScope, section: keyof AccountActivityParts, page?: ActivityPage) {
  const { branch, ...range } = input;
  const params = new URLSearchParams({ ...range, ...(branch ? { branch } : {}), section });
  if (section === "lines" && page) {
    const { query, month, offset, side } = page.filters;
    if (query.trim()) params.set("q", query.trim());
    if (month) params.set("month", month);
    if (offset) params.set("offset", offset);
    if (side !== "all") params.set("side", side);
    if (page.cursor) params.set("cursor", page.cursor);
  }
  return params;
}

export function cachedAccountActivity<K extends keyof AccountActivityParts>(
  cache: AccountActivityCache, input: ActivityScope, section: K, page?: ActivityPage,
) {
  const key = activityParams(input, section, page).toString();
  const entry = cache.get(key);
  if (!entry) return undefined;
  cache.delete(key);
  if (entry.expiresAt <= Date.now()) return undefined;
  cache.set(key, entry);
  return entry.data as AccountActivityParts[K];
}

/** Bound pages to the report's private cache and expire them after five minutes. */
export async function readAccountActivity<K extends keyof AccountActivityParts>(
  cache: AccountActivityCache, input: ActivityScope, section: K, signal: AbortSignal, page?: ActivityPage,
): Promise<AccountActivityParts[K]> {
  const existing = cachedAccountActivity(cache, input, section, page);
  if (existing) return existing;
  const params = activityParams(input, section, page);
  const response = await fetch(`/api/reports/account-activity?${params}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Account details could not be loaded.");
  const data: AccountActivityParts[K] = await response.json();
  if (!signal.aborted) {
    cache.set(params.toString(), { data, expiresAt: Date.now() + 5 * 60_000 });
    if (cache.size > 24) cache.delete(cache.keys().next().value!);
  }
  return data;
}
