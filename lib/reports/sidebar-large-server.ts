import { cleanDate } from "@/lib/dates";
import type { ProgressAttempt, ProgressJournal } from "@/lib/progress/types";
import { accountActivityInput, accountActivityPageInput } from "./account-activity-server";
import type { AccountActivityLine, AccountActivityPage } from "./account-activity";
import { ledgerRead } from "./report-session";
import { cents } from "./report-utils";
import { parseSidebarFilters } from "./sidebar-records";
import type { SidebarOption, SidebarPage, SidebarSummary } from "./sidebar-records";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function cursor(params: URLSearchParams): Record<string, unknown> | null {
  const value = params.get("after");
  if (!value) return null;
  if (value.length > 1000) throw new RangeError("Invalid sidebar cursor.");
  let parsed;
  try { parsed = JSON.parse(value); } catch { throw new RangeError("Invalid sidebar cursor."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new RangeError("Invalid sidebar cursor.");
  return parsed;
}
function timestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && !!cleanDate(value.slice(0, 10), "") && Number.isFinite(Date.parse(value));
}
function optionalDate(params: URLSearchParams, key: string) {
  const value = params.get(key);
  if (!value) return null;
  const result = cleanDate(value, "");
  if (!result) throw new RangeError("Choose valid activity dates.");
  return result;
}
function safeInteger(value: number) {
  if (!Number.isSafeInteger(value)) throw new Error("Sidebar amount or count exceeds the supported range.");
  return value;
}
function checkedPage<T>(page: SidebarPage<T>): SidebarPage<T> {
  if (safeInteger(page.total) < 0) throw new Error("Invalid sidebar record count.");
  for (const [key, value] of Object.entries(page.summary)) {
    if (safeInteger(value) < 0 && ["succeeded", "failed", "pending"].includes(key)) throw new Error("Invalid sidebar outcome count.");
  }
  return page;
}

export async function readAccountSidebar(params: URLSearchParams): Promise<SidebarPage<AccountActivityLine>> {
  const input = accountActivityInput(Object.fromEntries(params)), filters = parseSidebarFilters(params), after = cursor(params);
  if (after && (Object.keys(after).some(key => !["date", "entry", "line"].includes(key))
    || typeof after.date !== "string" || typeof after.entry !== "number" || typeof after.line !== "number")) throw new RangeError("Invalid account cursor.");
  const { cursor: validated } = accountActivityPageInput(after ? {
    afterDate: String(after.date), afterEntry: String(after.entry), afterLine: String(after.line),
  } : {});
  const page = await ledgerRead(async client => {
    const { data, error } = await client.rpc("get_account_activity_filtered", {
      p_account: input.account, p_from: input.from, p_to: input.to, p_branch: input.branch ?? null,
      p_query: filters.query, p_month: filters.month, p_offset: filters.offset, p_side: filters.side,
      p_after_date: validated?.date ?? null, p_after_entry: validated?.entry ?? null, p_after_line: validated?.line ?? null,
    });
    if (error || !data) throw new Error("Account records could not be loaded.");
    return data as AccountActivityPage & { summary: SidebarSummary; months: SidebarOption[] };
  });
  for (const line of page.lines) { safeInteger(line.debit); safeInteger(line.credit); safeInteger(line.entry); }
  const accountCounts = { total: safeInteger(page.totalLines), debit: safeInteger(page.debitLines), credit: safeInteger(page.creditLines) };
  if (Object.values(accountCounts).some(count => count < 0)) throw new Error("Invalid account line count.");
  const last = page.lines.at(-1), excluded = !!filters.account && filters.account !== input.account;
  return checkedPage({
    accountCounts,
    records: excluded ? [] : page.lines, total: excluded ? 0 : page.total,
    next: !excluded && page.truncated && last ? JSON.stringify({ date: last.date, entry: last.entry, line: last.lineNo }) : null,
    summary: excluded ? { debit: 0, credit: 0 } : page.summary,
    options: { months: page.months, offsets: page.offsets },
  });
}

export async function readRuleSidebar(params: URLSearchParams): Promise<SidebarPage<ProgressJournal> | SidebarPage<ProgressAttempt>> {
  const rule = params.get("rule");
  if (!rule || !/^[A-Z][A-Z0-9_-]{1,49}$/.test(rule)) throw new RangeError("Choose a valid rule.");
  const from = optionalDate(params, "from"), to = optionalDate(params, "to");
  if (from && to && from > to) throw new RangeError("Activity start must be before the end date.");
  const filters = parseSidebarFilters(params), after = cursor(params), attempts = params.get("kind") === "attempts";
  const common = { p_rule: rule, p_from: from, p_to: to, p_query: filters.query, p_month: filters.month };
  if (attempts) {
    if (after && (Object.keys(after).some(key => !["at", "id"].includes(key)) || !timestamp(after.at) || typeof after.id !== "string" || !uuid.test(after.id))) {
      throw new RangeError("Invalid attempt cursor.");
    }
    return ledgerRead(async client => {
      const { data, error } = await client.rpc("get_sidebar_rule_attempts", {
        ...common, p_outcome: filters.outcome, p_after_at: after?.at ?? null, p_after_id: after?.id ?? null,
      });
      if (error || !data) throw new Error("Rule attempts could not be loaded.");
      return checkedPage(data as SidebarPage<ProgressAttempt>);
    });
  }
  if (after && (Object.keys(after).some(key => !["postedAt", "entry"].includes(key)) || (after.postedAt !== null && !timestamp(after.postedAt))
    || typeof after.entry !== "number" || !Number.isSafeInteger(after.entry) || after.entry < 1)) throw new RangeError("Invalid journal cursor.");
  return ledgerRead(async client => {
    const { data, error } = await client.rpc("get_sidebar_rule_journals", {
      ...common, p_account: filters.account, p_side: filters.side,
      p_after_at: after?.postedAt ?? null, p_after_entry: after?.entry ?? null,
    });
    if (error || !data) throw new Error("Rule journals could not be loaded.");
    const page = data as SidebarPage<ProgressJournal>;
    for (const journal of page.records) {
      safeInteger(journal.entryNumber);
      for (const line of journal.lines) { cents(line.debit); cents(line.credit); }
    }
    return checkedPage(page);
  });
}
