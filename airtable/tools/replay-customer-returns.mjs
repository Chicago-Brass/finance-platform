import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AirtableClient } from "../../supabase/functions/ledger-daily/airtable.ts";
import { loadCustomerReturnSources, prepareCustomerReturns, withCustomerDisposalCost } from "../../supabase/functions/ledger-inventory/customer-return-source.mjs";
import { planCustomerReturn } from "../../supabase/functions/ledger-inventory/customer-returns.ts";
import { validDate } from "../../supabase/functions/ledger-inventory/plan.ts";

const [output, from, through, mode = "local", recordId] = process.argv.slice(2);
if (!output || !validDate(from) || !validDate(through) || from > through || !["local", "preview", "post"].includes(mode))
  throw Error("Choose a private directory, inclusive date range and local, preview or post.");
const token = process.env.AIRTABLE_API;
if (!token) throw Error("Airtable read-only token is required.");
const client = new AirtableClient(token, Date.now() + 350_000, fetch, { readOnly: true, maxRequests: 400 });
const source = await loadCustomerReturnSources(client, recordId);
const prepared = prepareCustomerReturns(source, from, through);
const ready = [], { held } = prepared;
for (const row of prepared.ready) {
  try {
    const input = await withCustomerDisposalCost(row.input, source.lines, client);
    ready.push({ ...row, input, plan: planCustomerReturn(input) });
  } catch (error) {
    held.push({ id: row.input.id, outcome: row.input.outcome, reason: error.message });
  }
}
const results = [];
if (mode !== "local") {
  const host = process.env.DEVELOP_SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.DEVELOP_SUPABASE_SECRET_KEY;
  if (host !== "https://vaaykmqshkuunewjrxuy.supabase.co" || !key) throw Error("Explicit hosted develop credentials are required.");
  for (const item of ready) {
    const response = await fetch(host + "/functions/v1/ledger-inventory?forceFunctionRegion=us-west-2", {
      method: "POST", headers: { apikey: key, "Content-Type": "application/json", "x-region": "us-west-2" },
      body: JSON.stringify({ mode: "customer-return-" + mode, returnMta: item.input,
        runKey: `customer-returns:${from}:${through}${recordId ? ":" + recordId : ""}` }),
      signal: AbortSignal.timeout(45_000),
    });
    const result = await response.json();
    results.push({ source: item.input.id, status: response.status, result });
  }
}
await writeFile(resolve(output, "customer-returns-" + mode + ".json"),
  JSON.stringify({ from, through, ready, held, results }, null, 2) + "\n", { mode: 0o600 });
const counts = rows => Object.fromEntries([...Map.groupBy(rows, row => row.input?.outcome ?? row.outcome)].map(([k, v]) => [k, v.length]));
console.log({ scanned: source.returns.length, ready: counts(ready), held: counts(held),
  responses: Object.fromEntries([...Map.groupBy(results, r => r.status)].map(([k, v]) => [k, v.length])) });
if (results.some(row => row.status !== 200)) process.exitCode = 1;
