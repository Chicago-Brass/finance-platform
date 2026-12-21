import { OPS_BASE, OPS_LINE, OPS_TRANSACTION, isReturnTransaction } from "../_shared/ops-po-line.ts";

const locations = "tblTYMHZYO90ZnldI";
const filter = "OR(AND({Line Source}='Inventory Adjustment',YEAR({Inventory Adjusted})=2026),AND({Dispose Stock},YEAR({Stock Disposed Date})=2026))";
const fields = ["Line Source", "Inventory Adjusted", "Dispose Stock", "Stock Disposed Date",
  "Reference MTA for Returns", "Adjustment Context", "Transactions", "Location", "Quantity", "Original Cost (Main)"];

async function read(token, table, formula, names) {
  const url = new URL("https://api.airtable.com/v0/" + OPS_BASE + "/" + table);
  url.searchParams.set("filterByFormula", formula);
  for (const name of names) url.searchParams.append("fields[]", name);
  const records = [];
  for (;;) {
    const response = await fetch(url, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("OPS inventory scan failed (" + response.status + ").");
    const page = await response.json();
    records.push(...page.records);
    if (!page.offset) return records;
    url.searchParams.set("offset", page.offset);
    await new Promise(resolve => setTimeout(resolve, 225));
  }
}

export function inventoryActivity({ id, fields: f }) {
  // Return MTAs already account for restocking or disposal in their own workflow.
  if (f["Reference MTA for Returns"]?.length) return [];
  const counted = f["Line Source"] === "Inventory Adjustment" && f["Inventory Adjusted"]?.startsWith("2026-");
  const removed = f["Dispose Stock"] && f["Stock Disposed Date"]?.startsWith("2026-");
  if (!counted && !removed) return [];
  const cost = f["Original Cost (Main)"];
  if (!Number.isFinite(cost) || !Number.isFinite(f.Quantity)) throw new Error("Missing OPS valuation for " + id);
  const amount = Math.round(f.Quantity * cost * 100) / 100;
  if (!amount) return [];
  const rows = [];
  // A count shortage reduces stock even if the quantity was entered as positive.
  if (counted) {
    const shortage = f["Adjustment Context"] === "Shortage" || (!f["Adjustment Context"] && amount < 0);
    // A disposal already records this shortage on its physical date and branch.
    // A real overage followed by disposal still has two distinct movements.
    if (!(shortage && removed)) rows.push({ source_id: id, kind: shortage ? "out" : "in", event_date: f["Inventory Adjusted"],
      amount: shortage ? Math.abs(amount) : -Math.abs(amount), branch: "Overhead" });
  }
  if (removed) rows.push({ source_id: id, kind: "out", event_date: f["Stock Disposed Date"], amount: Math.abs(amount), location: f.Location?.[0] });
  return rows;
}

export async function readDeliveredInventory(token) {
  const lines = await read(token, OPS_LINE, filter, fields);
  const transactions = [...new Set(lines.flatMap(line => line.fields.Transactions ?? []))];
  const returns = new Set();
  for (let i = 0; i < transactions.length; i += 50) {
    const batch = transactions.slice(i, i + 50);
    const formula = "OR(" + batch.map(id => "RECORD_ID()='" + id + "'").join(",") + ")";
    const records = await read(token, OPS_TRANSACTION, formula, ["Transaction Type", "Return Transaction?"]);
    if (records.length !== batch.length) throw new Error("Incomplete OPS transaction scan.");
    for (const { id, fields: f } of records) {
      if (isReturnTransaction(f["Transaction Type"], f["Return Transaction?"])) returns.add(id);
    }
  }
  const rows = lines.filter(line => !line.fields.Transactions?.some(id => returns.has(id))).flatMap(inventoryActivity);
  const ids = [...new Set(rows.map(row => row.location).filter(Boolean))];
  const branches = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const formula = "OR(" + ids.slice(i, i + 50).map(id => "RECORD_ID()='" + id + "'").join(",") + ")";
    for (const { id, fields } of await read(token, locations, formula, ["Branch"])) {
      branches.set(id, fields.Branch?.startsWith("Chicago ") ? "Chicago" : fields.Branch);
    }
  }
  return rows.map(({ location, branch, ...row }) => {
    // MAN-01 journal 39 is allocated to Milwaukee despite the Chicago storage bin.
    if (row.kind === "out" && row.source_id === "rec9lqhwfQzQy1Dgn") return { ...row, branch: "Milwaukee" };
    return { ...row, branch: branch ?? branches.get(location) ?? null };
  });
}
