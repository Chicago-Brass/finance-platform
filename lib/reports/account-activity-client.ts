import type { AccountActivityLine, AccountActivityLines, AccountActivityParts, ActivityCursor, ActivityFilters, DrillRange } from "./account-activity";

export type AccountActivityCache = Map<string, AccountActivityParts[keyof AccountActivityParts]>;

/** The owning report keeps this cache only until its data/range changes or it unmounts. */
export async function readAccountActivity<K extends keyof AccountActivityParts>(
  cache: AccountActivityCache, input: DrillRange & { account: string; filters?: ActivityFilters; cursor?: ActivityCursor }, section: K, signal: AbortSignal,
): Promise<AccountActivityParts[K]> {
  const { branch, filters, cursor, ...range } = input;
  const params = new URLSearchParams({ ...range, ...(branch ? { branch } : {}), section });
  if (section === "lines") {
    if (filters) for (const [key, value] of Object.entries({ q: filters.query, month: filters.month, offset: filters.offset, side: filters.side })) {
      if (value && value !== "all") params.set(key, value);
    }
    if (cursor) for (const [key, value] of Object.entries({ afterDate: cursor.date, afterEntry: cursor.entry, afterLine: cursor.line })) params.set(key, String(value));
  }
  const key = params.toString();
  if (cache.has(key)) return cache.get(key) as AccountActivityParts[K];
  const response = await fetch(`/api/reports/account-activity?${params}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Account details could not be loaded.");
  const data: AccountActivityParts[K] = await response.json();
  if (!signal.aborted) cache.set(key, data);
  return data;
}


/** Read each page separately to stay within the web host's response size limit. */
export async function readAccountActivityExport(input: DrillRange & { account: string }, signal: AbortSignal) {
  const { branch, ...range } = input;
  const params = new URLSearchParams({ ...range, ...(branch ? { branch } : {}), section: "export" });
  const rows: AccountActivityLine[] = [];
  const seen = new Set<string>();
  for (let page = 1; ; page++) {
    params.set("page", String(page));
    const response = await fetch(`/api/reports/account-activity?${params}`, { signal, cache: "no-store" });
    if (!response.ok) throw new Error("Account export could not be loaded.");
    const { lines, truncated }: AccountActivityLines = await response.json();
    for (const line of lines) {
      if (seen.has(line.id)) throw new Error("Account activity changed during export.");
      seen.add(line.id);
      rows.push(line);
    }
    if (!truncated) break;
    if (!lines.length) throw new Error("Account export page was empty.");
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date) || b.entry - a.entry || a.lineNo - b.lineNo);
}
