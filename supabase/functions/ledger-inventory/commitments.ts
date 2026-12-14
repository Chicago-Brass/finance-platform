import type { Sql } from "npm:postgres@3.4.9";
import type { AirtableClient } from "../ledger-daily/airtable.ts";
import { OPS_LINE, validDate, type Commitment } from "./plan.ts";
import { InventoryAttemptRun } from "./tracking.ts";

const OPS = "appHRH3XsxSDnNc6u";
const ORDERS = "tbluu8xLl2sH5K6Bl";
const PO = { confirmed: "fldnOBGoogIDSpfOZ", type: "fldHPzffArRiUOPQq", status: "fld2Hl3xfBE8uEvgj",
  adjustment: "fldyZuyA1aVuppuhW", orders: "fldVLpL547vSa9kLA", lines: "fldwQapzS10261spQ" };
const LINE = { po: "fld7nm9bfocUuT8td", type: "fldRazqEU2g0dMr07", quantity: "fldMSFjEYFAPyvdFm",
  unitCost: "fldEMUpFMD4XupgTv", rounding: "fldob6YNdYhSm7uUu",
  returned: "fldLSM3z1FZcz2XJs", forStock: "fldm3rV2NYqMkTa4P" };
const confirmed = new Set(["Confirmed", "Fully Received"]);

type Source = { id: string; fields: Record<string, unknown> };

export function calculateCommitments(orders: Source[], lines: Source[]) {
  const lineById = new Map(lines.map(l => [l.id, l.fields]));
  const candidates: Commitment[] = [];
  const held: string[] = [];
  for (const { id, fields: f } of orders) {
    const date = f[PO.confirmed];
    const customerOrders = f[PO.orders];
    if (f[PO.type] !== "Standard PO" || !confirmed.has(String(f[PO.status])) || f[PO.adjustment] ||
        !Array.isArray(customerOrders) || customerOrders.length === 0 || typeof date !== "string" || !validDate(date)) continue;
    const ids = f[PO.lines];
    if (!Array.isArray(ids) || ids.length === 0) continue;
    let cost = 0, quantity = 0, incomplete = false;
    for (const lineId of new Set(ids)) {
      const l = lineById.get(lineId);
      const parents = l?.[LINE.po];
      if (!l || !Array.isArray(parents) || !parents.includes(id)) {
        incomplete = true;
        continue;
      }
      if (l[LINE.type] !== "Standard Item" || l[LINE.returned] || l[LINE.forStock]) continue;
      const q = Number(l[LINE.quantity]);
      const unitCost = l[LINE.unitCost];
      const cents = Math.round((q * Number(unitCost) + Number(l[LINE.rounding] ?? 0)) * 100);
      const tenths = Math.round(q * 10);
      if (typeof unitCost !== "number" || !Number.isSafeInteger(cents) || cents < 0 ||
          !Number.isSafeInteger(tenths) || tenths <= 0) {
        incomplete = true;
        continue;
      }
      cost += cents;
      quantity += tenths;
    }
    if (incomplete || !Number.isSafeInteger(cost) || !Number.isSafeInteger(quantity)) held.push(id);
    else if (cost && quantity) candidates.push({ id, date, cents: cost, quantity });
  }
  return { candidates, held };
}

export async function syncCommitmentPage(sql: Sql, client: AirtableClient, from: string, to: string, dryRun: boolean) {
  if (!validDate(from) || !validDate(to) || from > to) throw new Error("Invalid confirmed PO date range.");
  const suffix = `commitments:${from}:${to}`;
  const key = "inventory:" + suffix;
  type Checkpoint = { state: { offset?: string; inventoryDone?: boolean } };
  const [checkpoint] = dryRun ? [] : await sql<Checkpoint[]>`
    select state from public.ledger_daily_runs where run_key=${key}`;
  const offset = checkpoint?.state.offset;
  if (checkpoint?.state.inventoryDone) return { status: "done" };
  const date = await client.sourceField(OPS, ORDERS, PO.confirmed);
  const type = await client.sourceField(OPS, ORDERS, PO.type);
  const status = await client.sourceField(OPS, ORDERS, PO.status);
  const adjustment = await client.sourceField(OPS, ORDERS, PO.adjustment);
  const formula = `AND(${date}>=DATETIME_PARSE("${from}"),${date}<DATEADD(DATETIME_PARSE("${to}"),1,'days'),${type}="Standard PO",OR(${status}="Confirmed",${status}="Fully Received"),NOT(${adjustment}))`;
  const page = await client.querySourceRecords(OPS, ORDERS, formula, Object.values(PO), offset);
  const lineIds = page.records.flatMap(({ fields }) => fields[PO.lines] ?? []);
  const raw = await client.readSourceRecords(OPS, OPS_LINE, lineIds, Object.values(LINE), false);
  const { candidates, held } = calculateCommitments(page.records, raw);
  if (dryRun) return { status: "preview", candidates, held, hasMore: Boolean(page.offset) };
  return await sql.begin(async tx => {
    await tx`set local role service_role`;
    await tx`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${key},0))`;
    const [current] = await tx<Checkpoint[]>`
      select state from public.ledger_daily_runs where run_key=${key}`;
    if (current?.state.inventoryDone || current?.state.offset !== offset) return { status: "checkpoint advanced" };
    const [rule] = await tx`select enabled from public.ledger_rules where rule_code='STK-01' and active and retired_at is null for share`;
    if (!rule?.enabled) return { status: "disabled" };
    const inserted = await tx`insert into ledger_private.inventory_commitments(po_record_id, confirmed_on, quantity_tenths, cents)
      select item.id,item.date,item.quantity,item.cents
      from jsonb_to_recordset(${tx.json(candidates.map(item => ({ ...item })))})
        as item(id text,date date,quantity integer,cents bigint)
      on conflict(po_record_id) do nothing returning po_record_id`;
    await tx`insert into public.ledger_daily_runs(run_key,state)
      values (${key},${tx.json({ mode: "inventory-commitments", done: true, inventoryDone: !page.offset, ...(page.offset ? { offset: page.offset } : {}) })})
      on conflict(run_key) do update set state=excluded.state,updated_at=now()`;
    const run = new InventoryAttemptRun(suffix);
    for (const item of candidates) run.commitment(item.id);
    await run.save(tx, "succeeded");
    const review = new InventoryAttemptRun(suffix);
    for (const id of held) review.commitment(id);
    await review.save(tx, "failed");
    return { status: page.offset ? "continue" : "done", posted: inserted.length, reviewed: candidates.length, held: held.length };
  });
}
