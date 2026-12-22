import type { Sql, TransactionSql } from "npm:postgres@3.4.9";
import type { AirtableClient } from "../ledger-daily/airtable.ts";
import { OPS_BASE as OPS } from "../_shared/ops-po-line.ts";
import { OPS_LINE, IDs, orderedCents, prorate, validDate, type AllocatedCommitment } from "./plan.ts";
import { InventoryAttemptRun } from "./tracking.ts";
import { AllocationError, CUSTOMER_MTA_SOURCE_FIELDS, customerAllocation, customerMtaIds, readCustomerMtas, repeatedMtaLinks, type InventorySource } from "./customer-allocations.ts";

const ORDERS = "tbluu8xLl2sH5K6Bl";
const PO = { confirmed: "fldnOBGoogIDSpfOZ", type: "fldHPzffArRiUOPQq", status: "fld2Hl3xfBE8uEvgj",
  adjustment: "fldyZuyA1aVuppuhW", lines: "fldwQapzS10261spQ" };
const LINE = { disposed: "fldPabsQCU720JJA8", disposalDate: "fldpPlEQAO5pAQ2xY", reverse: "fldXO0mOsft92BcAA",
  split: "fld1BrGdejEp3RBAm", item: "fldO4j2lDldc7G7GJ", assigned: "fldpkCYUeVKm10Hqh",
  po: "fld7nm9bfocUuT8td", type: "fldRazqEU2g0dMr07", quantity: "fldMSFjEYFAPyvdFm",
  unitCost: "fldEMUpFMD4XupgTv", rounding: "fldob6YNdYhSm7uUu", returned: "fldLSM3z1FZcz2XJs" };
const confirmed = ["Confirmed", "Partially Received", "Fully Received"];

// OPS can leave an unpriced stock split alongside the original, fully assigned line.
// Do not charge the original units or their copied rounding twice.
function redundantSplit(fields: InventorySource["fields"], siblings: InventorySource[]) {
  const item = fields[LINE.item];
  if (!fields[LINE.split] || fields[LINE.unitCost] != null || !Array.isArray(item) || item.length !== 1 ||
      fields[LINE.assigned] !== 0 || customerMtaIds(fields).length) return false;
  const originals = siblings.filter(({ fields: other }) => {
    const items = other[LINE.item];
    return !other[LINE.split] && Array.isArray(items) && items.length === 1 && items[0] === item[0];
  });
  const original = originals[0]?.fields;
  return originals.length === 1 && original[LINE.type] === "Standard Item" && !original[LINE.returned] &&
    typeof original[LINE.unitCost] === "number" && original[LINE.assigned] === original[LINE.quantity] &&
    Number(original[LINE.quantity]) >= Number(fields[LINE.quantity]) && customerMtaIds(original).length > 0 &&
    original[LINE.rounding] === fields[LINE.rounding];
}

export function calculateCommitments(orders: InventorySource[], lines: InventorySource[], mtas: InventorySource[], asOf: string,
    onHold?: (id: string, reason: string) => void) {
  const lineById = new Map(lines.map(line => [line.id, line]));
  const mtaById = new Map(mtas.map(mta => [mta.id, mta.fields]));
  const scope = new Set(orders.map(order => order.id));
  const repeated = repeatedMtaLinks(lines.filter(({ fields }) => {
    const parents = fields[LINE.po];
    return Array.isArray(parents) && parents.some(id => scope.has(id));
  }));
  const candidates: AllocatedCommitment[] = [];
  const held: string[] = [];
  for (const { id, fields: f } of orders) {
    const confirmation = f[PO.confirmed];
    const date = typeof confirmation === "string" ? confirmation.slice(0, 10) : "";
    if (f[PO.type] !== "Standard PO" || !confirmed.includes(String(f[PO.status])) ||
        f[PO.adjustment] || !validDate(date) || date > asOf) continue;
    const ids = f[PO.lines];
    if (!Array.isArray(ids) || ids.length === 0) continue;
    const totals = { id, date, asOf, cents: 0, quantity: 0, shippedCents: 0, shippedQuantity: 0 };
    try {
      for (const lineId of new Set(ids)) {
        const line = lineById.get(lineId);
        const l = line?.fields;
        const parents = l?.[LINE.po];
        if (!line || !l || !Array.isArray(parents) || parents.length !== 1 || parents[0] !== id)
          throw new AllocationError("The confirmed PO has a missing or unrelated line.");
        if (l[LINE.type] === "Return Item" || l[LINE.type] === "Display Item" || l[LINE.returned]) continue;

        // A dated warehouse disposal retires the isolated line without reporting a customer shipment.
        const disposedOn = l[LINE.disposalDate];
        if (l[LINE.disposed] === true && !l[LINE.reverse] && typeof disposedOn === "string" &&
            validDate(disposedOn) && disposedOn >= date && disposedOn <= asOf && !customerMtaIds(l).length) continue;
        const q = Number(l[LINE.quantity] ?? 0);
        if (q === 0) continue;
        const ordered = Math.round(q * 10);
        const unitCost = l[LINE.unitCost];
        const cents = orderedCents(q, Number(unitCost), Number(l[LINE.rounding] ?? 0));
        if (!Number.isSafeInteger(ordered) || ordered <= 0 || Math.abs(q * 10 - ordered) > 1e-7)
          throw new AllocationError("The ordered PO line quantity could not be verified.");
        if (unitCost == null && redundantSplit(l, ids.flatMap(key => lineById.get(key) ?? []))) continue;
        if (typeof unitCost !== "number" || !Number.isSafeInteger(cents) || cents < 0)
          throw new AllocationError("The original PO line cost is missing or invalid.");
        // A shipment cannot consume more than this PO line contributed.
        const shipped = Math.min(ordered, customerAllocation(line, mtaById, asOf, repeated,
          unitCost === 0 && cents === 0 ? "freeShipment" : true).shipped);
        totals.quantity += ordered;
        totals.cents += cents;
        totals.shippedQuantity += shipped;
        totals.shippedCents += prorate(cents, shipped, ordered);
      }
      if (![totals.quantity, totals.cents, totals.shippedQuantity, totals.shippedCents].every(Number.isSafeInteger))
        throw new AllocationError("The PO commitment exceeds safe precision.");
      candidates.push(totals);
    } catch (error) {
      held.push(id);
      onHold?.(id, error instanceof AllocationError ? error.message : "PO commitment validation failed.");
    }
  }
  return { candidates, held };
}

export async function saveCommitments(tx: TransactionSql, candidates: AllocatedCommitment[]) {
  return tx`insert into ledger_private.inventory_commitments
      (po_record_id, confirmed_on, quantity_tenths, cents, shipped_quantity_tenths, shipped_cents, allocation_as_of)
    select item.id,item.date,item.quantity,item.cents,item."shippedQuantity",item."shippedCents",item."asOf"
    from jsonb_to_recordset(${tx.json(candidates.map(item => ({ ...item })))})
      as item(id text,date date,quantity integer,cents bigint,"shippedQuantity" integer,"shippedCents" bigint,"asOf" date)
    on conflict(po_record_id) do update set confirmed_on=excluded.confirmed_on,
      quantity_tenths=excluded.quantity_tenths,cents=excluded.cents,shipped_quantity_tenths=excluded.shipped_quantity_tenths,
      shipped_cents=excluded.shipped_cents,allocation_as_of=excluded.allocation_as_of
    where (inventory_commitments.allocation_as_of is null or inventory_commitments.allocation_as_of <= excluded.allocation_as_of)
      and row(inventory_commitments.confirmed_on,inventory_commitments.quantity_tenths,inventory_commitments.cents,
        inventory_commitments.shipped_quantity_tenths,inventory_commitments.shipped_cents,inventory_commitments.allocation_as_of)
        is distinct from row(excluded.confirmed_on,excluded.quantity_tenths,excluded.cents,
          excluded.shipped_quantity_tenths,excluded.shipped_cents,excluded.allocation_as_of)
    returning po_record_id`;
}

// A confirmation can be withdrawn after the PO has entered the tracking register.
// Never infer cancellation from missing lines, a failed lookup or a missing status.
export function withdrawnOrders(orders: InventorySource[]) {
  return orders.filter(({ fields }) =>
    fields[PO.status] === "Sent, Not Confirmed" || fields[PO.status] === "Cancelled" ||
    ["Replacement PO", "Display PO", "Return PO"].includes(String(fields[PO.type]))
  ).map(row => row.id);
}

type Checkpoint = { state: { offset?: string; refresh?: boolean; after?: string; inventoryDone?: boolean } };

export async function syncCommitmentPage(sql: Sql, client: AirtableClient, schedule: AirtableClient, from: string, to: string,
    preview?: { offset?: string; asOf?: string }) {
  if (!validDate(from) || !validDate(to) || from > to) throw new Error("Invalid confirmed PO date range.");
  const asOf = preview?.asOf ?? to;
  if (!validDate(asOf) || asOf < to || (preview?.offset !== undefined &&
      (typeof preview.offset !== "string" || preview.offset.length > 512)))
    throw new Error("Invalid commitment preview date or cursor.");
  const suffix = `commitments:${from}:${to}`;
  const key = "inventory:" + suffix;
  const [checkpoint] = preview ? [] : await sql<Checkpoint[]>`
    select state from public.ledger_daily_runs where run_key=${key}`;
  const state = checkpoint?.state;
  if (state?.inventoryDone) return { status: "done" };

  let orders: InventorySource[], offset: string | undefined, after: string | undefined;
  if (state?.refresh) {
    const due = await sql<{ po_record_id: string }[]>`
      select po_record_id from ledger_private.inventory_commitments
      where (allocation_as_of is null or allocation_as_of < ${to}::date)
        and po_record_id > ${state.after ?? ""}
      order by po_record_id limit 100`;
    orders = await client.readSourceRecords(OPS, ORDERS, due.map(row => row.po_record_id), Object.values(PO), false);
    if (due.length === 100) after = due.at(-1)?.po_record_id;
  } else {
    const date = await client.sourceField(OPS, ORDERS, PO.confirmed);
    const type = await client.sourceField(OPS, ORDERS, PO.type);
    const status = await client.sourceField(OPS, ORDERS, PO.status);
    const adjustment = await client.sourceField(OPS, ORDERS, PO.adjustment);
    const statusFilter = confirmed.map(value => `${status}="${value}"`).join(",");
    // A late confirmation can have a backdated Confirmed Date. Keep explicit previews bounded.
    const start = preview ? from : from.slice(0, 4) + "-01-01";
    const formula = `AND(${date}>=DATETIME_PARSE("${start}"),${date}<DATEADD(DATETIME_PARSE("${to}"),1,'days'),${type}="Standard PO",OR(${statusFilter}),NOT(${adjustment}))`;
    const page = await client.querySourceRecords(OPS, ORDERS, formula, Object.values(PO), preview?.offset ?? state?.offset);
    orders = page.records;
    offset = page.offset;
  }
  const lineIds = orders.flatMap(({ fields }) => {
    const links = fields[PO.lines];
    return Array.isArray(links) ? links.filter(id => typeof id === "string" && IDs.test(id)) : [];
  });
  const raw = await client.readSourceRecords(OPS, OPS_LINE, lineIds, [...Object.values(LINE), ...CUSTOMER_MTA_SOURCE_FIELDS], false);
  const mtas = await readCustomerMtas(schedule, raw);
  const review = new InventoryAttemptRun(suffix);
  const { candidates, held } = calculateCommitments(orders, raw, mtas, asOf,
    (id, reason) => review.commitment(id, reason));
  if (preview) return { status: "preview", candidates, held, hasMore: Boolean(offset), offset };
  return await sql.begin(async tx => {
    await tx`set local role service_role`;
    await tx`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${key},0))`;
    const [current] = await tx<Checkpoint[]>`
      select state from public.ledger_daily_runs where run_key=${key}`;
    if (current?.state.inventoryDone || current?.state.offset !== state?.offset ||
        current?.state.refresh !== state?.refresh || current?.state.after !== state?.after)
      return { status: "checkpoint advanced" };
    const [rule] = await tx`select enabled from public.ledger_rules where rule_code='STK-01' and active and retired_at is null for share`;
    if (!rule?.enabled) return { status: "disabled" };
    const changed = await saveCommitments(tx, candidates);
    const withdrawn = withdrawnOrders(orders);
    if (withdrawn.length) await tx`
      update ledger_private.inventory_commitments
      set quantity_tenths=0,cents=0,shipped_quantity_tenths=0,shipped_cents=0,allocation_as_of=${asOf}
      where po_record_id=any(${withdrawn}::text[]) and (allocation_as_of is null or allocation_as_of<=${asOf}::date)`;
    const done = Boolean(state?.refresh && !after);
    await tx`insert into public.ledger_daily_runs(run_key,state)
      values (${key},${tx.json({ mode: "inventory-commitments", done: true, inventoryDone: done,
        ...(offset ? { offset } : { refresh: true, ...(after ? { after } : {}) }) })})
      on conflict(run_key) do update set state=excluded.state,updated_at=now()`;
    const run = new InventoryAttemptRun(suffix);
    for (const item of candidates) run.commitment(item.id);
    await run.save(tx, "succeeded");
    await review.save(tx, "failed");
    return { status: done ? "done" : "continue", posted: changed.length, reviewed: candidates.length, held: held.length };
  });
}
