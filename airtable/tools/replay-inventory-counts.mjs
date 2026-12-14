import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AirtableClient } from "../../supabase/functions/ledger-daily/airtable.ts";
import { loadCountAdjustments } from "../../supabase/functions/ledger-inventory/count-adjustments.ts";

const [directory, from, through, mode = "local", recordId] = process.argv.slice(2);
if (!directory || !["local", "preview", "post"].includes(mode))
  throw Error("Provide a private directory, inclusive dates, and local, preview or post.");
const token = process.env.AIRTABLE_API;
if (!token) throw Error("Airtable read-only token is required.");
const client = new AirtableClient(token, Date.now() + 180_000, fetch, { readOnly: true, maxRequests: 160 });
const { ready, held } = await loadCountAdjustments(client, from, through, recordId);
const results = [];
if (mode !== "local") {
  const url = process.env.DEVELOP_SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.DEVELOP_SUPABASE_SECRET_KEY;
  if (url !== "https://vaaykmqshkuunewjrxuy.supabase.co" || !key) throw Error("Explicit hosted develop credentials are required.");
  for (const { input } of ready) {
    const response = await fetch(url + "/functions/v1/ledger-inventory?forceFunctionRegion=us-west-2", {
      method: "POST", headers: { apikey: key, "Content-Type": "application/json", "x-region": "us-west-2" },
      body: JSON.stringify({ mode: "stock-count-" + mode, adjustment: input,
        runKey: `stock-count:${from}:${through}${recordId ? ":" + recordId : ""}` }),
      signal: AbortSignal.timeout(45_000),
    });
    results.push({ source: input.id, status: response.status, result: await response.json() });
  }
}
await writeFile(resolve(directory, "inventory-counts-" + mode + ".json"),
  JSON.stringify({ from, through, ready, held, results }, null, 2) + "\n", { mode: 0o600 });
console.log({ ready: ready.length, held: held.length, successful: results.filter(row => row.status === 200).length });
if (results.some(row => row.status !== 200)) process.exitCode = 1;
