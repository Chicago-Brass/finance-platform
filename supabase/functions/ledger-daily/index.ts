import { readCustomerBalance } from "../_shared/customer-credit.ts";
import { readLoanOpening } from "../_shared/loan-record.ts";
// Scheduler-neutral webhook. Airtable or Make owns when to invoke it.
import { createCategoryEvaluator } from "./categories/index.ts";
import { inventoryPaymentOwner, readProductHistory } from "./categories/product-history.ts";
import { addJournalDisplay } from "./categories/journal-display.ts";
import postgres from "npm:postgres@3.4.9";
import { handleDailyRequest } from "./handler.ts";
import { AirtableClient } from "./airtable.ts";
import { DatabaseLedgerStore, DatabaseRunStore, enabledRuleCodes, enqueueSourceReposts, resolveDisplayRules } from "./store.ts";
import { testLedgerSync } from "./test-mode.ts";
import { runLedgerSync } from "./runner.ts";
import { inDatabaseRegion } from "../_shared/database-region.ts";

// An isolated history import reads FIN but owns only its Supabase journals.
const readOnlyToken = Deno.env.get("LEDGER_AIRTABLE_READ_PAT");
const linkedSourceReadToken = Deno.env.get("LEDGER_AP_LINKED_AIRTABLE_READ_PAT");
const ignorePostingMarkers = Boolean(readOnlyToken);
const environment = {
  repostEnabled: !ignorePostingMarkers && Deno.env.get("LEDGER_REPOST_ENABLED") === "true",
  databaseUrl: Deno.env.get("SUPABASE_DB_URL") ?? "",
  webhookSecret: Deno.env.get("LEDGER_WEBHOOK_SECRET") ?? "",
  airtableToken: readOnlyToken || (Deno.env.get("AIRTABLE_PAT") ?? ""),
};
let sql: ReturnType<typeof postgres> | undefined;
function database() {
  return sql ??= postgres(environment.databaseUrl, { prepare: false, max: 1, idle_timeout: 20, connect_timeout: 10, ssl: { rejectUnauthorized: true } });
}
const region = { projectUrl: Deno.env.get("SUPABASE_URL") ?? "", executionRegion: Deno.env.get("SB_REGION") ?? "", webhookSecret: environment.webhookSecret };
Deno.serve(request => inDatabaseRegion(request, "ledger-daily", region, request => handleDailyRequest(request, environment, async ({ runKey, state, maxRecords }) => {
  sql = database();
  const deadline = Date.now() + 90_000;
  const client = new AirtableClient(environment.airtableToken, deadline, fetch, { dateRange: state.dateRange, ignorePostingMarkers, linkedSourceReadToken });
  let writebackMs = 0, writebackRequests = 0;
  const writebackFetch: typeof fetch = async (url, options) => {
    const start = performance.now();
    writebackRequests++;
    try { return await client.fetch(url, options); }
    finally { writebackMs += performance.now() - start; }
  };
  const enabled = await enabledRuleCodes(sql!);
  const evaluate = createCategoryEvaluator(client, readCustomerBalance(sql!), readLoanOpening(sql!), readProductHistory(sql!),
    enabled.has("STK-07") ? inventoryPaymentOwner(sql!) : undefined);
  const result = await runLedgerSync(runKey, state, {
    client,
    runs: new DatabaseRunStore(sql!),
    ledger: new DatabaseLedgerStore(sql!, environment.airtableToken, writebackFetch, deadline, !ignorePostingMarkers),
    enabledRuleCodes: enabled,
    deadline,
    evaluate: async (category, source, repost) => {
      const event = await evaluate(category, source, repost);
      return event && !state.dryRun ? await addJournalDisplay(client, event) : event;
    },
  }, maxRecords);
  if ("timing" in result) {
    console.log("Ledger writeback timing", { runKey, writebackMs, writebackRequests });
    return { ...result, timing: { ...result.timing, writebackMs, writebackRequests } };
  }
  return result;
}, async options => {
  const client = new AirtableClient(environment.airtableToken, Date.now()+90_000, fetch, {readOnly:true,dateRange:options.dateRange,ignorePostingMarkers,linkedSourceReadToken});
  const db = database();
  const enabled = await enabledRuleCodes(db);
  return testLedgerSync(client, options, createCategoryEvaluator(client, readCustomerBalance(db), readLoanOpening(db), readProductHistory(db),
    enabled.has("STK-07") ? inventoryPaymentOwner(db) : undefined));
}, codes => resolveDisplayRules(database(),codes), source => enqueueSourceReposts(database(), source))));
