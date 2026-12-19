import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";

const [directory] = process.argv.slice(2);
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;
if (!directory || !url || !key || new URL(url).hostname !== "inzobaubbikyiekcfarj.supabase.co") {
  throw new Error("Use an extract directory and the production read credentials.");
}
const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
await mkdir(directory, { recursive: true, mode: 0o700 });

async function extract(name, select) {
  const records = [];
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const { data, error } = await select().range(offset, offset + size - 1);
    if (error) throw new Error(`${name}: ${error.message}`);
    records.push(...data);
    if (data.length < size) break;
  }
  await writeFile(join(directory, `${name}.json`), JSON.stringify(records), { mode: 0o600 });
  console.log(`${name}: ${records.length} rows`);
}
const accounts = [
  "004.002", "004.003", "004.010", "004.011", "004.012",
  "005.001", "005.002", "005.003", "005.004", "005.005", "005.006", "005.101", "005.102", "005.103", "005.201", "005.301", "005.302", "525.300",
  "006.001", "006.002", "006.003", "006.004", "006.005",
  "007.001", "007.002", "007.003", "007.011", "007.012", "008.001", "008.003", "008.004",
  "009.001", "009.002", "009.003", "009.004", "009.005", "009.006", "009.007", "009.008", "009.009", "009.011", "009.012", "009.013",
  "009.101", "009.102", "010.001", "010.003", "151.200", "922.000",
];
await Promise.all([
  extract("statement-lines", () => client.from("journal_lines")
    .select("id,account_code,debit,credit,notes,audit_link,airtable_record_id,airtable_record_ids,invoice_ref,order_ref,entry:journal_entries!inner(entry_number,entry_date,status,source_record_name,reference_number,description,audit_link,source_record_id,rule_code)")
    .eq("entry.status", "posted").in("account_code", accounts).order("id")),
  extract("statement-converted", () => client.from("mta_sales_milestones")
    .select("record_id,event_date,amount,status").eq("milestone", "converted").eq("status", "active").order("record_id")),
  extract("statement-accounts", () => client.from("accounts").select("code,name").in("code", accounts).order("code")),
  extract("statement-invoice-postings", () => client.from("journal_entries")
    .select("source_record_id,entry_date,rule_code").eq("status", "posted")
    .in("rule_code", ["INV-12", "INV-15"]).order("id")),
  extract("statement-rules", () => client.from("ledger_rules").select("rule_code,display_code,trigger_name").order("rule_code")),
]);
