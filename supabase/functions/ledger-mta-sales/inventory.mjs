import { OPS_BASE, OPS_LINE } from "../_shared/ops-po-line.ts";

const locations = "tblTYMHZYO90ZnldI";
const filter = "OR(AND({Line Source}='Inventory Adjustment',YEAR({Inventory Adjusted})=2026),AND({Dispose Stock},YEAR({Stock Disposed Date})=2026))";
const fields = ["Line Source", "Inventory Adjusted", "Dispose Stock", "Stock Disposed Date",
  "Reference MTA for Returns", "Location", "Quantity", "Original Cost (Main)"];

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
  const added = f["Line Source"] === "Inventory Adjustment" && f["Inventory Adjusted"]?.startsWith("2026-");
  const removed = f["Dispose Stock"] && f["Stock Disposed Date"]?.startsWith("2026-") && !f["Reference MTA for Returns"]?.length;
  if (!added && !removed) return [];
  const cost = f["Original Cost (Main)"];
  if (!Number.isFinite(cost) || !Number.isFinite(f.Quantity)) throw new Error("Missing OPS valuation for " + id);
  const amount = Math.round(f.Quantity * cost * 100) / 100;
  if (!amount) return [];
  const rows = [];
  // Count adjustments follow STK-12B. A later warehouse disposal is a separate event.
  if (added) rows.push({ source_id: id, kind: "in", event_date: f["Inventory Adjusted"], amount: -amount, branch: "Overhead" });
  if (removed) rows.push({ source_id: id, kind: "out", event_date: f["Stock Disposed Date"], amount, location: f.Location?.[0] });
  return rows;
}

export async function readDeliveredInventory(token) {
  const rows = (await read(token, OPS_LINE, filter, fields)).flatMap(inventoryActivity);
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
