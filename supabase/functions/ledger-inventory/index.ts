import { readReturnOrders, sameReturnClose } from "./return-po.ts";
import { postReturnOrder } from "./return-po-store.ts";
import { readCountRelease } from "./count-release.ts";
import { checkHistoricalOverage, stageStockCount } from "./count-review.ts";
import { readReturnedStock } from "./returned-source.ts";
import postgres, { type TransactionSql } from "npm:postgres@3.4.9";
import { postPayment, type LedgerPaymentEvent, type PostingResult } from "../ledger-payment/ledger.ts";
import { buildPlan, releaseDate, cents, FIN_INVOICE, IDs, lineEvent, OPS_LINE, prorate, validDate, type Bill, type AllocatedCommitment, type Commitment, type Line, type PostedInventory } from "./plan.ts";
import { returnedMovement } from "./returned-movement.ts";
import { checkObservation, stockDelta, type Observation, type Snapshot } from "./stock.ts";
import { InventoryAttemptRun } from "./tracking.ts";
import { AirtableClient } from "../ledger-daily/airtable.ts";
import { calculateCommitments, saveCommitments, syncCommitmentPage } from "./commitments.ts";
import { loadAirtableInventory } from "./airtable-source.mjs";
import { planAirtableInventory } from "./airtable-plan.mjs";
import { isCustomerReturnCandidate, loadCustomerReturnSources, prepareCustomerReturns, withCustomerDisposalCost } from "./customer-return-source.mjs";
import { RETURN_MTA_TABLE } from "../_shared/schedule-mta.ts";
import { ledgerWritebackToken } from "../_shared/ledger-writeback-token.ts";
import { planCustomerReturn, type CustomerReturn } from "./customer-returns.ts";
import { historicalOverageRequest, loadCountAdjustments, planStockCount, type HistoricalOverage, type StockCountAdjustment } from "./count-adjustments.ts";
import { mirrorStockSnapshot, readDevelopLedgerReferences, syncInventorySourceLinks, syncLedgerLinks } from "../_shared/ledger-links.ts";
import { reverseJournals } from "../ledger-reversal/reversal.ts";
import { accountingDate } from "../_shared/accounting-date.ts";
import { readSecuringBranch, type InventorySource } from "./customer-allocations.ts";
import { cancelledAssignment, currentStock, RETURN_TO_STOCK, RETURN_TO_STOCK_ON, stockCheckDeadline } from "./stock-intake.ts";
import { OPS_BASE } from "../_shared/ops-po-line.ts";
import { loadWarehouseDisposal, planWarehouseDisposal, recentWarehouseDisposals, WAREHOUSE_DISPOSAL } from "./warehouse-disposal.ts";

const url = Deno.env.get("SUPABASE_URL")?.replace(/\/$/, "");
const dbUrl = Deno.env.get("SUPABASE_DB_URL");
const serviceKeys: Record<string, string> = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
const legacyKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const develop = url === "https://vaaykmqshkuunewjrxuy.supabase.co";
const production = url === "https://inzobaubbikyiekcfarj.supabase.co";
const sql = (develop || production) && dbUrl
  ? postgres(dbUrl, { prepare: false, max: 1, idle_timeout: 20, ssl: { rejectUnauthorized: true } })
  : undefined;

function db() {
  if (!sql) throw new Error("Inventory database is unavailable.");
  return sql;
}

async function lock(tx: TransactionSql, ids: string[]) {
  await tx`set local role service_role`;
  for (const id of [...new Set(ids)].sort()) {
    await tx`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${"inventory:" + id}, 0))`;
  }
}

function requirePosted(result: PostingResult) {
  if (result.status || result.results.some(row => !row.journalEntryId))
    throw new Error("Inventory journals require an open accounting period and a posted source.");
}

async function developReferences(tableId: string, recordId: string) {
  return db().begin(async tx => {
    await tx`set local role service_role`;
    return readDevelopLedgerReferences(tx, { tableId, recordId });
  });
}

async function postStockCount(run: InventoryAttemptRun, input: StockCountAdjustment, historical?: HistoricalOverage) {
  const { event, identity } = planStockCount(input, historical);
  run.event(event);
  return await db().begin(async tx => {
    await lock(tx, [input.id]);
    if (historical) await checkHistoricalOverage(tx, input.id, identity);
    return stageStockCount(db(), tx, { event, identity });
  });
}

const componentReview = "The return item and unit cost differ from the original assembly. Match the component to the vendor credit.";

async function postCustomerReturn(run: InventoryAttemptRun, input: CustomerReturn, componentConflict = false) {
  if (input.outcome === "Request Back to Vendor") throw new Error("Use the Return PO instead.");
  const planned = planCustomerReturn(input);
  run.event(planned.event);
  return await db().begin(async tx => {
    await lock(tx, [input.id, ...input.originals.map(row => row.id)]);
    const [saved] = await tx<{ same: boolean; journal_id: string; status: string }[]>`
      select r.plan->'input'=${tx.json(input)}::jsonb or
        (${input.outcome}='For Disposal' and
          ((r.plan->'input')-'disposalVendors'::text)=(${tx.json(input)}::jsonb-'disposalVendors'::text)) or
        (${input.outcome}='For Disposal' and not (r.plan->'input' ? 'disposalCost') and
          ((r.plan->'input')-'disposalVendors'::text)=(${tx.json(input)}::jsonb-'disposalVendors'::text-'disposalCost'::text)) or
        (${input.outcome}='Add To Stock' and
          ((r.plan->'input') #- '{stockDisposition,vendorNames}') =
          (${tx.json(input)}::jsonb #- '{stockDisposition,vendorNames}')) or
        (not (r.plan->'input' ? 'vendorDisposition') and r.plan->'input'=(${tx.json(input)}::jsonb-'vendorDisposition'::text)) or
        (${input.outcome}='Add To Stock' and not (r.plan->'input' ? 'stockDisposition') and
          ((r.plan->'input')-'originals'::text)=(${tx.json(input)}::jsonb-'originals'::text-'stockDisposition'::text)) or
        (${input.outcome}='Add To Stock' and r.plan ? 'manualCostEvidence' and
          j.entry_date=${planned.event.entryDate}::date and
          r.plan->'input' @> ${tx.json({
            id: input.id, item: input.item, transaction: input.transaction, quantity: input.quantity, outcome: input.outcome,
            destinations: input.destinations.map(({ line, handling }) => ({ line, handling })),
          })}::jsonb) as same,
        r.journal_id::text, j.status
      from ledger_private.inventory_customer_returns r join public.journal_entries j on j.id=r.journal_id
      where return_mta_id=${input.id}`;
    if (saved) {
      if (!saved.same || saved.status !== "posted")
        throw new Error("The return MTA already has a different posted disposition. Review its journal.");
      return { status: "duplicate", journalEntryIds: [saved.journal_id] };
    }
    if (componentConflict) throw new Error(componentReview);
    if (input.outcome === "For Disposal" && !input.disposalCost)
      throw new Error("The disposal needs FIN Original Cost Extended before posting.");
    const originals = input.originals.map(row => row.id);
    const prior = await tx<{ original: string; quantity: number }[]>`
      select a.original, sum(a.quantity)::integer as quantity
      from ledger_private.inventory_customer_returns r
      cross join lateral jsonb_to_recordset(r.plan->'allocations') as a(original text, quantity integer)
      where a.original=any(${originals}::text[]) group by a.original`;
    const vendor = await tx`select item->>'original' as original,item->>'id' as id,(item->>'quantity')::integer as qty
      from ledger_private.return_po_events e cross join lateral jsonb_array_elements(e.evidence->'items') item
      where e.evidence->>'status'<>'Cancelled' and (item->>'original'=any(${originals}::text[]) or item->>'id'=${input.id})`;
    if (vendor.some(item => item.id === input.id)) throw new Error("The return is already on a vendor Return PO.");
    const used = new Map(prior.map(row => [row.original, row.quantity]));
    for (const row of vendor) used.set(row.original,(used.get(row.original) ?? 0) + row.qty);
    const { event, allocations } = planCustomerReturn(input, used);
    const result = await postPayment(db(), event, { transaction: tx, inventory: true });
    requirePosted(result);
    if (result.postedCount !== 1 || result.journalEntryIds.length !== 1)
      throw new Error("The existing return journal is missing its disposition record.");
    await tx`insert into ledger_private.inventory_customer_returns(return_mta_id,plan,journal_id)
      values (${input.id},${tx.json({ input, allocations })},${result.journalEntryIds[0]}::uuid)`;
    return { status: "posted", journalEntryIds: result.journalEntryIds, allocations };
  });
}

async function readPosted(tx: TransactionSql, lines: Line[], bills: Bill[]): Promise<PostedInventory> {
  const posted: PostedInventory = { receipts: new Map(), releases: new Map() };
  const history = await tx<{ source: string; date: string; rule: string; refs: string[]; branch: string | null; cents: string }[]>`
    select j.source_record_id as source, j.entry_date::text as date, j.rule_code as rule,
      l.airtable_record_ids as refs, l.branch, (abs(l.credit-l.debit)*100)::bigint::text as cents
    from public.journal_entries j join public.journal_lines l on l.entry_id=j.id
    where j.status='posted' and j.reverses_entry_id is null and l.account_code='211.200'
      and ((j.rule_code='STK-02' and j.source_table=${OPS_LINE} and j.source_record_id=any(${lines.map(line => line.id)}::text[]))
        or (j.rule_code in ('STK-03A','STK-03B') and j.source_table=${FIN_INVOICE} and j.source_record_id=any(${bills.map(bill => bill.id)}::text[])))
      and not exists (select 1 from public.journal_entries r where r.reverses_entry_id=j.id and r.status='posted')`;
  for (const row of history) {
    if (row.rule === "STK-02") {
      if (posted.receipts.has(row.source)) throw new Error("The PO line has multiple active receipt accruals.");
      posted.receipts.set(row.source, { cents: Number(row.cents), date: row.date, branch: row.branch ?? undefined });
    } else {
      if (row.refs.length !== 1) throw new Error("A posted GRNI release must identify its PO line.");
      const releases = posted.releases.get(row.source) ?? [];
      releases.push({ line: row.refs[0], cents: Number(row.cents), rule: row.rule });
      posted.releases.set(row.source, releases);
    }
  }
  return posted;
}

async function applyPlan(run: InventoryAttemptRun, lines: Line[], bills: Bill[], commitments: (Commitment | AllocatedCommitment)[],
    from?: string, onlySource?: string) {
  return await db().begin(async tx => {
    await lock(tx, lines.map(line => line.id));
    const posted = await readPosted(tx, lines, bills);
    const plan = buildPlan(lines, bills, posted, from);
    const linesById = new Map(lines.map(line => [line.id, line]));
    const results: PostingResult[] = [];
    for (const event of plan.events) {
      if ((from && event.entryDate < from) || (onlySource && event.source?.recordId !== onlySource)) continue;
      run.event(event);
      const clearingDate = releaseDate(event, posted);
      if (clearingDate !== event.entryDate) {
        const [open] = await tx`select 1 from public.accounting_periods
          where period_month=date_trunc('month',${clearingDate}::date)::date and status='open' for share`;
        if (!open) throw new Error("The receipt clearing period is not open.");
      }
      // For a replay the shared writer checks exact journal identity. For a new release,
      // prove the original receipt exists in this database before clearing its GRNI.
      if (event.invoiceRecordId) {
        const release = event.categories.filter(row => row.ruleCode.startsWith("STK-03"));
        const byLine = new Map<string, number>();
        for (const posting of release.flatMap(row => row.postings)) {
          const [line] = posting.sourceRecordIds!;
          byLine.set(line, (byLine.get(line) ?? 0) + Math.round(Number(posting.amount) * 100));
        }
        for (const [line, required] of byLine) {
          const [balance] = await tx<{ cents: string }[]>`
            select coalesce(sum((l.credit-l.debit)*100),0)::bigint::text as cents
            from public.journal_lines l join public.journal_entries j on j.id=l.entry_id
            where j.status='posted' and j.rule_code in ('STK-02','STK-03A','STK-03B')
              and l.account_code='211.200' and j.entry_date<=${clearingDate}
              and l.airtable_record_ids @> ${[line]}::text[]`;
          if (Number(balance.cents) < required) throw new Error("The matched receipt GRNI is not open in this ledger.");
        }
      }
      const result = await postPayment(db(), event, { transaction: tx, inventory: true, inventoryReleaseDate: clearingDate, allowAdditionalCategories: true });
      requirePosted(result);
      results.push(result);
      for (const cost of plan.costs.filter(cost => cost.bill === event.invoiceRecordId)) {
        const journal = result.results.find(row => row.ruleCode === (cost.stock ? "STK-04B" : "STK-04A"));
        await tx`insert into ledger_private.inventory_bill_costs
          (invoice_record_id, line_record_id, quantity_tenths, cents, stock, journal_id)
          values (${cost.bill}, ${cost.line}, ${cost.quantity}, ${cost.cents}, ${cost.stock}, ${journal!.journalEntryId!}::uuid)
          on conflict do nothing`;
        const line = linesById.get(cost.line)!;
        if (cost.stock && line.customerQuantity !== undefined) {
          await tx`insert into ledger_private.inventory_snapshots
            (line_record_id,ordered_tenths,available_tenths,observed_on,version)
            values (${line.id},${line.quantity},${line.quantity - line.customerQuantity},${event.entryDate},0)
            on conflict(line_record_id) do nothing`;
        }
      }
    }
    for (const po of commitments) {
      if (!IDs.test(po.id) || !validDate(po.date) || !Number.isSafeInteger(po.quantity) || po.quantity < 0 ||
          !Number.isSafeInteger(po.cents) || po.cents < 0) throw new Error("Invalid confirmed customer PO.");
      run.commitment(po.id);
      if ("asOf" in po) {
        if (!validDate(po.asOf) || po.date > po.asOf || !Number.isSafeInteger(po.shippedQuantity) ||
            po.shippedQuantity < 0 || po.shippedQuantity > po.quantity || !Number.isSafeInteger(po.shippedCents) ||
            po.shippedCents < 0 || po.shippedCents > po.cents)
          throw new Error("Invalid shipped customer commitment.");
        await saveCommitments(tx, [po]);
      } else {
        if (!po.quantity || !po.cents) throw new Error("Invalid legacy confirmed customer PO.");
        await tx`insert into ledger_private.inventory_commitments(po_record_id, confirmed_on, quantity_tenths, cents)
          values (${po.id}, ${po.date}, ${po.quantity}, ${po.cents}) on conflict do nothing`;
      }
    }
    await run.save(tx, "succeeded");
    return { issues: plan.issues, results, commitments: commitments.length };
  });
}

async function syncVendorBill(input: { recordId: string; entryDate: string; grossCents: number; branch?: string; dryRun?: boolean; runKey?: string }) {
  if (typeof input.recordId !== "string" || !IDs.test(input.recordId) || !validDate(input.entryDate) ||
      !Number.isSafeInteger(input.grossCents) || input.grossCents <= 0) throw new Error("Provide a FIN product bill, its date and its payable in cents.");
  const token = Deno.env.get("AIRTABLE_PAT");
  const linkedToken = Deno.env.get("LEDGER_AP_LINKED_AIRTABLE_READ_PAT") ?? token;
  if (!token || !linkedToken) throw new Error("FIN or OPS read access is unavailable.");
  const scheduleToken = ledgerWritebackToken(RETURN_MTA_TABLE, production) ?? linkedToken;
  const deadline = Date.now() + 70_000;
  const data: { opsLines?: InventorySource[] } = await loadAirtableInventory({ start: input.entryDate, through: input.entryDate, token, linkedToken,
    scheduleToken, deadline, invoiceIds: [input.recordId], lineIds: undefined });
  // Keep stock receipts identifiable after a bill is linked even without a customer transaction.
  const sourceLines = (data.opsLines ?? []).map(line => line.id);
  const postedReceipts = new Set<string>();
  if (sourceLines.length) {
    const records = await db().begin(async tx => {
      await tx`set local role service_role`;
      return await tx<{ source_record_id: string }[]>`select j.source_record_id from public.journal_entries j
        where j.source_table=${OPS_LINE} and j.source_record_id=any(${sourceLines}::text[]) and j.rule_code='STK-02'
          and j.status='posted' and j.reverses_entry_id is null
          and not exists (select 1 from public.journal_entries r where r.reverses_entry_id=j.id and r.status='posted')`;
    });
    for (const row of records) postedReceipts.add(row.source_record_id);
  }
  const { prepared } = planAirtableInventory(data, { postedReceipts });
  const selected = prepared.find(row => row.group.bills.some(bill => bill.id === input.recordId));
  const bill = selected?.group.bills.find(row => row.id === input.recordId);
  const draft = selected?.plan.events.find(event => event.invoiceRecordId === input.recordId);
  if (!selected || !bill || !draft) {
    const lines = (data.opsLines ?? []).map(line => line.id);
    const [receipts] = lines.length ? await db().begin(async tx => {
      await tx`set local role service_role`;
      return await tx<{ accrued: boolean }[]>`select exists(select from public.journal_entries
        where source_table=${OPS_LINE} and source_record_id=any(${lines}::text[]) and rule_code='STK-02'
          and status='posted' and reverses_entry_id is null) as accrued`;
    }) : [];
    if (receipts?.accrued) return { status: "waiting", reason: "Resolve the invoice allocation against its posted receipt." };
    return { status: "legacy" };
  }
  if (bill.date !== input.entryDate || bill.gross !== input.grossCents)
    return { status: "waiting", reason: "The PO-linked vendor bill differs from the verified FIN date or payable." };
  if (input.branch) {
    if (!["Chicago", "Milwaukee", "Minneapolis", "Overhead"].includes(input.branch))
      throw new Error("Invalid FIN branch.");
    if (draft.categories.some(row => row.ruleCode === "STK-04A" && row.postings.some(posting =>
      posting.debitAccount.number === "004.010" && posting.branch && posting.branch !== input.branch)))
      return { status: "waiting", reason: "The linked PO and FIN vendor bill have different branch evidence." };
    bill.branch ??= input.branch;
  }
  if (input.dryRun !== false) {
    const { lines, bills } = selected.group;
    const posted = await db().begin(async tx => {
      await tx`set local role service_role`;
      return await readPosted(tx, lines, bills);
    });
    const preview = buildPlan(lines, bills, posted, bill.date).events.find(event => event.invoiceRecordId === bill.id);
    if (!preview) return { status: "waiting", reason: "The bill could not be matched against the posted receipts." };
    return { status: "ready", categories: preview.categories.map(row => row.ruleCode), cents: bill.gross,
      releaseDate: releaseDate(preview, posted) };
  }
  const run = new InventoryAttemptRun(input.runKey);
  try {
    const { results } = await applyPlan(run, selected.group.lines, selected.group.bills, [], bill.date, bill.id);
    if (results.length !== 1) throw new Error("The inventory bill did not produce one posting event.");
    const result = results[0];
    const links = await syncLedgerLinks(db(), { tableId: FIN_INVOICE, recordId: bill.id }, token, fetch, deadline,
      [], undefined, false, true);
    if (result.journalEntryIds.some(id => !links.journalEntryIds.includes(id))) throw new Error("The vendor bill journal links could not be confirmed.");
    return { status: "complete", result };
  } catch (error) {
    await run.finish(db(), "failed").catch(() => console.error("Inventory attempt tracking failed."));
    throw error;
  }
}

async function postReturnedMovement(attempt: InventoryAttemptRun, line: Parameters<typeof returnedMovement>[1],
  date: string, expectedCents: number, dryRun: boolean, version?: number) {
  return db().begin(async tx => {
    await lock(tx, [line.id, ...line.returnIds]);
    if (version !== undefined) {
      const [current] = await tx`select version from ledger_private.inventory_snapshots where line_record_id=${line.id}`;
      if ((current?.version ?? 0) !== version) return { status: "retry" };
    }
    const plan = await returnedMovement(tx, line, date, expectedCents);
    if (!plan) return { status: "unchanged" };
    if (dryRun) return { status: "ready", ...plan };
    return saveStockMovement(tx, attempt, line.id, plan);
  });
}

async function saveStockMovement(tx: TransactionSql, attempt: InventoryAttemptRun, lineId: string,
  plan: NonNullable<Awaited<ReturnType<typeof returnedMovement>>>) {
  const { event, move, next } = plan;
  attempt.event(event);
  const result = await postPayment(db(), event, { transaction: tx, inventory: true, allowAdditionalCategories: true });
  requirePosted(result);
  if (result.postedCount !== 1) throw new Error("Expected one new stock movement.");
  await tx`insert into ledger_private.inventory_snapshots values
    (${lineId}, ${next.ordered}, ${next.available}, ${next.date}, ${next.version})
    on conflict (line_record_id) do update set available_tenths=excluded.available_tenths,
    observed_on=excluded.observed_on,version=excluded.version`;
  await tx`insert into ledger_private.inventory_movements values
    (${lineId}, ${next.version}, ${move.quantity}, ${move.cents}, ${result.journalEntryIds[0]}::uuid)`;
  await attempt.save(tx, "succeeded");
  return { status: "posted", move, journalEntryIds: result.journalEntryIds };
}

async function syncOpsLine(recordId: string, dryRun: boolean, runKey?: string, deadline = Date.now() + 80_000, deferReturnLinks = false) {
  const result = await processOpsLine(recordId, dryRun, runKey, deadline, deferReturnLinks);
  if (production && !dryRun && !deferReturnLinks && (result.status === "posted" || result.status === "unchanged")) {
    // Re-read after commit under the same line lock. A failed mirror can retry on an unchanged pass.
    await db().begin(async tx => {
      await lock(tx, [recordId]);
      const [row] = await tx<{ ordered: number; available: number }[]>`
        select ordered_tenths as ordered, available_tenths as available
        from ledger_private.inventory_snapshots where line_record_id=${recordId}`;
      if (row) await mirrorStockSnapshot(recordId, row.ordered, row.available, ledgerWritebackToken(OPS_LINE, true), deadline);
    });
  }
  return result;
}

async function processOpsLine(recordId: string, dryRun: boolean, runKey: string | undefined, deadline: number, deferReturnLinks: boolean) {
  if (typeof recordId !== "string" || !IDs.test(recordId)) throw new Error("Provide one OPS PO line ID.");
  const token = Deno.env.get("AIRTABLE_PAT");
  const linkedToken = Deno.env.get("LEDGER_AP_LINKED_AIRTABLE_READ_PAT") ?? token;
  const opsToken = ledgerWritebackToken(OPS_LINE, production);
  if (!token || !linkedToken || !opsToken) throw new Error("FIN or OPS ledger access is unavailable.");
  const scheduleToken = ledgerWritebackToken(RETURN_MTA_TABLE, production) ?? linkedToken;
  const through = accountingDate(new Date().toISOString());
  const returns = await db().begin(async tx => {
    await tx`set local role service_role`;
    return tx<{ mta: string; assigned: number; version: number; observed?: string }[]>`
      select r.return_mta_id mta, s.observed_on::text observed, coalesce(s.ordered_tenths-s.available_tenths,0) assigned, coalesce(s.version,0) version
      from ledger_private.inventory_customer_returns r join public.journal_entries j on j.id=r.journal_id
      left join ledger_private.inventory_snapshots s on s.line_record_id=${recordId}
      where j.rule_code='STK-08' and j.status='posted'
        and r.plan#>'{input,destinations}' @> jsonb_build_array(jsonb_build_object('line',${recordId}::text))
        and not exists(select from public.journal_entries x where x.reverses_entry_id=j.id and x.status in ('posted','pending'))`;
  });
  if (returns.length) {
    if (returns.length !== 1) return { status: "waiting" };
    const source = returns[0];
    const read = (pat: string) => new AirtableClient(pat, deadline, fetch, { readOnly: true });
    const candidate = await readReturnedStock(read(opsToken), read(scheduleToken), recordId, source.mta, through, source.assigned, source.observed);
    if (candidate.status !== "ready") {
      // Retry link writeback after a successful transaction even when quantity has not changed.
      if (!dryRun && !deferReturnLinks && candidate.status === "unchanged" && source.version > 0)
        await syncLedgerLinks(db(), { tableId: OPS_LINE, recordId }, opsToken, fetch, deadline);
      return candidate;
    }
    const result = await postReturnedMovement(new InventoryAttemptRun(runKey), candidate.line, candidate.date,
      candidate.expectedCents, dryRun, source.version);
    if (!dryRun && !deferReturnLinks && result.status === "posted") await syncLedgerLinks(db(), { tableId: OPS_LINE, recordId }, opsToken, fetch, deadline);
    return result;
  }
  if (deferReturnLinks) throw new Error("Deferred links require an existing return source.");
  const data: { opsLines?: InventorySource[]; bills?: InventorySource[]; assignments?: InventorySource[];
    scheduleMtas?: InventorySource[] } = await loadAirtableInventory({ start: "0001-01-01", through, token, linkedToken,
    scheduleToken, deadline, lineIds: [recordId], invoiceIds: undefined });
  const raw = data.opsLines?.find(row => row.id === recordId);
  if (!raw || raw.fields.fldXO0mOsft92BcAA) return { status: "skipped" };
  const { prepared } = planAirtableInventory(data);
  const selected = prepared.find(row => row.group.lines.some(line => line.id === recordId));
  const line = selected?.group.lines.find(line => line.id === recordId);
  if (!selected || !line) return { status: "skipped" };
  if (!line.branch) {
    const schedule = new AirtableClient(scheduleToken, deadline, fetch, { readOnly: true });
    line.branch = await readSecuringBranch(schedule, raw, data.scheduleMtas ?? []);
  }
  const [snapshot] = await db().begin(async tx => {
    await tx`set local role service_role`;
    return await tx<Snapshot[]>`select ordered_tenths as ordered, available_tenths as available, version, observed_on::text as date
      from ledger_private.inventory_snapshots where line_record_id=${recordId}`;
  });
  const run = new InventoryAttemptRun(runKey);
  let changed = false;
  const cancelled = cancelledAssignment(raw, data.assignments ?? []);
  if (cancelled) {
    const costs = await db().begin(async tx => {
      await tx`set local role service_role`;
      return tx<{ invoice: string; processed: boolean }[]>`
        select c.invoice_record_id as invoice, exists(
          select from ledger_private.inventory_direct_returns r where r.line_record_id=c.line_record_id
            and r.invoice_record_id=c.invoice_record_id and r.cancellation_id=${cancelled.cancellation}
        ) as processed
        from ledger_private.inventory_bill_costs c join public.journal_entries j on j.id=c.journal_id
        where c.line_record_id=${line.id} and not c.stock and c.quantity_tenths >= ${cancelled.quantity}
          and j.entry_date<=${cancelled.date} and j.status='posted'
          and not exists (select from public.journal_entries r where r.reverses_entry_id=j.id and r.status in ('posted','pending'))`;
    });
    if (costs.length === 1 && !costs[0].processed) {
      const { available } = currentStock(raw, data.scheduleMtas ?? [], line, through, snapshot);
      const baseline = snapshot?.available ?? 0;
      if (available - baseline !== cancelled.quantity)
        return { status: "waiting", reason: "The approved cancellation does not match the newly available stock quantity." };
      if (dryRun) return { status: "ready", rule: "STK-06", date: cancelled.date, quantity: cancelled.quantity };
      const result = await returnDirect(run, { line, invoice: costs[0].invoice, ...cancelled,
        initialize: !snapshot, expectedVersion: snapshot?.version });
      const links = await syncLedgerLinks(db(), { tableId: OPS_LINE, recordId }, opsToken, fetch, deadline);
      return { status: result.status, journalEntryIds: links.journalEntryIds };
    }
    if (costs.length !== 1) return { status: "waiting", reason: "The approved cancellation has no unique posted bill cost." };
  }
  if (snapshot && line.customerQuantity !== undefined) {
    const observation = currentStock(raw, data.scheduleMtas ?? [], line, through, snapshot);
    if (observation.available !== snapshot.available) {
      const result = await observe(run, observation, dryRun);
      if (dryRun) return result;
      changed = result.status === "posted";
    }
  } else if (line.received && !selected.group.bills.length && !(data.bills ?? []).some(row =>
    row.fields.fld9e6yDIv0PtBDV0 === "AP" && row.fields.fld2YNpvvqweloE6S !== "Voided" && !row.fields.fldbovm1ab4HOZDBe)) {
    if (dryRun) {
      const receipt = buildPlan(selected.group.lines, selected.group.bills).events.find(event => event.source?.recordId === recordId &&
        event.categories.some(category => category.ruleCode === "STK-02"));
      return receipt ? { status: "ready", rule: "STK-02", date: line.received.date, receipt } : { status: "skipped" };
    }
    const result = await applyPlan(run, selected.group.lines, selected.group.bills, [], line.received.date, recordId);
    changed = result.results.some(row => row.postedCount > 0);
  }
  const existing = dryRun ? undefined : await syncLedgerLinks(db(), { tableId: OPS_LINE, recordId }, opsToken, fetch, deadline);
  return { status: changed ? "posted" : "unchanged", journalEntryIds: existing?.journalEntryIds ?? [] };
}

async function observe(run: InventoryAttemptRun, input: Observation, dryRun = false) {
  checkObservation(input);
  return await db().begin(async tx => {
    const line = input.line.id;
    if (dryRun) await tx`set local role service_role`;
    else await lock(tx, [line]);
    const [snapshot] = await tx<Snapshot[]>`
      select ordered_tenths as ordered, available_tenths as available, version, observed_on::text as date
      from ledger_private.inventory_snapshots where line_record_id=${line}`;
    if (!snapshot) {
      if (dryRun || input.expectedVersion !== undefined) throw new Error("The stock snapshot has not been initialized.");
      await tx`insert into ledger_private.inventory_snapshots values (${line}, ${input.ordered}, ${input.available}, ${input.date}, 0)`;
      return { status: "initialized", version: 0 };
    }
    const { available, ordered, date } = input;
    if (snapshot.available === available && snapshot.ordered === ordered && snapshot.date === date && snapshot.version === (input.expectedVersion ?? -1) + 1)
      return { status: "duplicate", version: snapshot.version };
    const [booked] = await tx<{ quantity: number; cents: string }[]>`
      select coalesce(sum(c.quantity_tenths),0)::integer as quantity, coalesce(sum(c.cents),0)::text as cents
      from (
        select quantity_tenths, cents, journal_id from ledger_private.inventory_bill_costs where line_record_id=${line} and stock
        union all
        select quantity_tenths, cents, journal_id from ledger_private.inventory_direct_returns where line_record_id=${line}
      ) c join public.journal_entries j on j.id=c.journal_id
      where j.status='posted' and j.entry_date<=${date}
        and not exists (select 1 from public.journal_entries r where r.reverses_entry_id=j.id and r.status='posted')`;
    const history = await tx<{ quantity: number; cents: string }[]>`
      select m.quantity_tenths as quantity, m.cents::text
      from ledger_private.inventory_movements m join public.journal_entries j on j.id=m.journal_id
      where line_record_id=${line} and j.status='posted'
        and not exists (select 1 from public.journal_entries r where r.reverses_entry_id=j.id and r.status='posted')
      order by version`;
    const move = stockDelta(input, snapshot, { ...booked, cents: Number(booked.cents) },
      history.map(row => ({ ...row, cents: Number(row.cents) })));
    if (!move.quantity) return { status: "unchanged", version: snapshot.version };
    const version = snapshot.version + 1;
    const issue = move.quantity > 0;
    if (dryRun) return { status: "ready", rule: issue ? "STK-05" : "STK-06", date,
      quantity: Math.abs(move.quantity), cents: move.cents };
    const entry = lineEvent({ ...input.line, quantity: ordered, poCost: 0, stock: true }, date, issue ? "STK-05" : "STK-06",
      issue ? "004.010" : "131.300", issue ? "131.300" : "004.010", move.cents, "stock-" + version);
    run.event(entry);
    const result = await postPayment(db(), entry, { transaction: tx, inventory: true, allowAdditionalCategories: true });
    requirePosted(result);
    await tx`insert into ledger_private.inventory_movements values (${line}, ${version}, ${move.quantity}, ${move.cents}, ${result.journalEntryIds[0]}::uuid)`;
    await tx`update ledger_private.inventory_snapshots set available_tenths=${available}, observed_on=${date}, version=${version} where line_record_id=${line}`;
    await run.save(tx, "succeeded");
    return { status: "posted", version, ...move, journalEntryIds: result.journalEntryIds };
  });
}

interface Cancellation {
  line: Line; invoice: string; cancellation: string; date: string; quantity: number;
  initialize?: boolean; expectedVersion?: number;
}
async function returnDirect(run: InventoryAttemptRun, input: Cancellation) {
  const { line, invoice, cancellation, date, quantity } = input;
  if (!IDs.test(line.id) || !IDs.test(line.po) || !IDs.test(invoice) || !IDs.test(cancellation) || !validDate(date) ||
      !Number.isSafeInteger(quantity) || quantity <= 0) throw new Error("A direct return requires the cancelled assignment and its billed line.");
  return await db().begin(async tx => {
    await lock(tx, [line.id]);
    const [replay] = await tx<{ quantity_tenths: number; entry_date: string; journal_id: string }[]>`
      select r.quantity_tenths, j.entry_date::text, r.journal_id::text
      from ledger_private.inventory_direct_returns r join public.journal_entries j on j.id=r.journal_id
      where invoice_record_id=${invoice} and line_record_id=${line.id} and cancellation_id=${cancellation}`;
    if (replay) {
      if (quantity !== replay.quantity_tenths || date !== replay.entry_date) throw new Error("The cancelled assignment already posted with different details.");
      return { status: "duplicate", journalEntryIds: [replay.journal_id] };
    }
    const [bill] = await tx<{ quantity: number; cents: string; returned: number }[]>`
      select c.quantity_tenths as quantity, c.cents::text, coalesce(sum(r.quantity_tenths),0)::integer as returned
      from ledger_private.inventory_bill_costs c join public.journal_entries j on j.id=c.journal_id
      left join ledger_private.inventory_direct_returns r using (invoice_record_id, line_record_id, stock)
      where c.invoice_record_id=${invoice} and c.line_record_id=${line.id} and not c.stock and j.status='posted'
        and j.entry_date<=${date} and not exists (
          select 1 from public.journal_entries reversal where reversal.reverses_entry_id=j.id and reversal.status='posted')
      group by c.quantity_tenths,c.cents`;
    if (!bill || bill.returned + quantity > bill.quantity) throw new Error("Cancellation exceeds the customer order's posted bill quantity.");
    const [snapshot] = await tx<Snapshot[]>`
      select ordered_tenths as ordered,available_tenths as available,observed_on::text as date,version
      from ledger_private.inventory_snapshots where line_record_id=${line.id}`;
    if (input.expectedVersion !== undefined && snapshot?.version !== input.expectedVersion)
      throw new Error("The stock snapshot changed. Refresh the source before retrying.");
    if (snapshot && date < snapshot.date)
      throw new Error("The cancellation predates the stock snapshot. Verify whether the snapshot already includes those units.");
    if (input.initialize && snapshot)
      throw new Error("The stock snapshot changed. Refresh the source before retrying.");
    if (input.initialize && (!Number.isSafeInteger(line.quantity) || line.quantity < quantity))
      throw new Error("The returned units exceed the ordered quantity.");
    if (snapshot && snapshot.available + quantity > snapshot.ordered)
      throw new Error("The direct cancellation units already appear to be available in stock.");

    const cost = Number(bill.cents);
    const amount = prorate(cost, bill.returned + quantity, bill.quantity) - prorate(cost, bill.returned, bill.quantity);
    if (!amount) throw new Error("Cancellation rounds to zero cost.");
    const entry = lineEvent(line, date, "STK-06", "131.300", "004.010", amount, `return-${invoice}-${cancellation}`);
    entry.categories[0].postings[0].invoiceRecordId = invoice;
    run.event(entry);
    const result = await postPayment(db(), entry, { transaction: tx, inventory: true, allowAdditionalCategories: true });
    requirePosted(result);
    await tx`insert into ledger_private.inventory_direct_returns
      (invoice_record_id,line_record_id,cancellation_id,quantity_tenths,cents,journal_id) values (${invoice}, ${line.id}, ${cancellation},
      ${quantity}, ${amount}, ${result.journalEntryIds[0]}::uuid)`;
    if (snapshot) {
      await tx`update ledger_private.inventory_snapshots
        set available_tenths=available_tenths+${quantity},observed_on=${date},version=version+1
        where line_record_id=${line.id}`;
    }
    if (input.initialize) {
      await tx`insert into ledger_private.inventory_snapshots
        (line_record_id,ordered_tenths,available_tenths,observed_on,version)
        values (${line.id},${line.quantity},${quantity},${date},0)`;
    }
    await run.save(tx, "succeeded");
    return { status: "posted", quantity, amount: cents(amount), journalEntryIds: result.journalEntryIds };
  });
}

async function syncWarehouseDisposal(client: AirtableClient, recordId: string, dryRun: boolean) {
  const source = await loadWarehouseDisposal(client, recordId);
  if (!source) return { status: "skipped" };
  const ids = [source.id, ...(source.parent ? [source.parent] : [])];
  return await db().begin(async tx => {
    await lock(tx, [...ids, source.finId]);
    const prior = await tx<{ id: string; status: string; rule: string | null; source: string | null }[]>`
      select distinct j.id::text, j.status, j.rule_code as rule, j.source_record_id as source
      from public.journal_entries j join public.journal_lines l on l.entry_id=j.id
      where j.status in ('posted','pending') and j.reverses_entry_id is null
      and l.account_code='009.102' and l.debit>0 and (
        j.source_record_id=${source.id} or l.airtable_record_ids && array[${source.id},${source.finId}]::text[]
        or l.airtable_record_id in (${source.id},${source.finId})
        or (j.rule_code='MAN-01' and j.entry_date=${source.date}::date and l.debit=${source.amountCents}::numeric/100.0)
      )`;
    if (prior.some(row => row.rule !== WAREHOUSE_DISPOSAL || row.source !== source.id))
      return { status: "waiting", reason: "A linked disposal or possible manual match already exists." };
    if (prior.length && dryRun) return { status: prior[0].status, journalEntryIds: prior.map(row => row.id) };
    const basis = await tx<{ branch: string | null; amount: string }[]>`
      select l.branch, (sum(case when j.status='posted' then l.debit else 0 end-l.credit)*100)::text as amount
      from public.journal_lines l join public.journal_entries j on j.id=l.entry_id
      where l.account_code='131.300' and j.status in ('posted','pending') and j.entry_date<=${source.date}::date
      and (j.source_record_id=any(${ids}::text[]) or l.airtable_record_ids && ${ids}::text[]
        or l.airtable_record_id=any(${ids}::text[]))
      group by l.branch having sum(case when j.status='posted' then l.debit else 0 end-l.credit)>0`;
    if (!prior.length && (basis.length !== 1 || Number(basis[0].amount) < source.amountCents))
      return { status: "waiting", reason: "Verify the booked on-hand stock cost before disposing this line.", amountCents: source.amountCents };
    // Replays use the saved branch even after the pending disposal has reserved the prior stock.
    const [saved] = prior.length ? await tx<{ branch: string | null }[]>`
      select branch from public.journal_lines where entry_id=${prior[0].id}::uuid and account_code='009.102'` : [];
    const event = planWarehouseDisposal(source, (saved ? saved.branch : basis[0]?.branch) ?? undefined);
    if (dryRun) return { status: "ready", event };
    const result = await postPayment(db(), event, { transaction: tx, inventory: true, allowAdditionalCategories: true });
    return { status: result.status ?? (result.duplicateCount ? "duplicate" : "posted"), journalEntryIds: result.journalEntryIds };
  });
}

async function syncStockChanges(dryRun: boolean) {
  const started = Date.now();
  const token = ledgerWritebackToken(OPS_LINE, production);
  if (!token) throw new Error("OPS ledger access is unavailable.");
  const client = new AirtableClient(Deno.env.get("AIRTABLE_PAT") ?? token, stockCheckDeadline(started), fetch,
    { readOnly: true, linkedSourceReadToken: token });
  const [returnFlag, returnDate] = await Promise.all([
    client.sourceField(OPS_BASE, OPS_LINE, RETURN_TO_STOCK),
    client.sourceField(OPS_BASE, OPS_LINE, RETURN_TO_STOCK_ON),
  ]);
  const after = new Date(Date.now() - 3 * 86400000).toISOString();
  const disposals = await recentWarehouseDisposals(client, after.slice(0, 10));
  const candidates = [...disposals];
  let offset: string | undefined;
  do {
    const page = await client.querySourceRecords(OPS_BASE, OPS_LINE,
      `AND(${returnFlag},IS_AFTER(${returnDate},DATETIME_PARSE("${after}")))`, [RETURN_TO_STOCK], offset);
    candidates.push(...page.records.map(row => row.id));
    offset = page.offset;
  } while (offset);
  const selected = await db().begin(async tx => {
    await tx`set local role service_role`;
    await tx`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('inventory:stock-check',0))`;
    const ids = await tx<{ id: string }[]>`
      select l.id from (
        select line_record_id as id from ledger_private.inventory_snapshots
        union select r.plan#>>'{input,destinations,0,line}' from ledger_private.inventory_customer_returns r
          join public.journal_entries j on j.id=r.journal_id
          where j.rule_code='STK-08' and j.status='posted' and r.plan#>>'{input,destinations,0,line}' is not null
            and r.plan#>'{input,destinations,1}' is null
            and not exists(select from public.journal_entries x where x.reverses_entry_id=j.id and x.status in ('posted','pending'))
        union select unnest(${candidates}::text[])
      ) l left join ledger_private.inventory_stock_checks c on c.line_record_id=l.id
      where c.checked_at is null or c.checked_at < now() - interval '10 minutes'
      order by c.checked_at nulls first,l.id limit 5`;
    if (!dryRun && ids.length) await tx`
      insert into ledger_private.inventory_stock_checks(line_record_id,checked_at)
      select unnest(${ids.map(row => row.id)}::text[]),now()
      on conflict (line_record_id) do update set checked_at=excluded.checked_at`;
    return ids;
  });
  const results: Record<string, number> = {};
  // The watcher shares Airtable's request budget with native hooks.
  for (const { id } of selected) {
    try {
      const { status } = disposals.has(id) ? await syncWarehouseDisposal(client, id, dryRun)
        : await syncOpsLine(id, dryRun, undefined, stockCheckDeadline(started));
      results[status] = (results[status] ?? 0) + 1;
    } catch (error) {
      console.error("Inventory stock check failed", { id, error: error instanceof Error ? error.message : "Unknown error" });
      results.failed = (results.failed ?? 0) + 1;
    }
  }
  return { checked: selected.length, candidates: candidates.length, results };
}

async function returnRetry(recordId: string, complete: boolean) {
  await db().begin(async tx => {
    await tx`set local role service_role`;
    if (complete) {
      await tx`delete from ledger_private.inventory_return_retries where record_id=${recordId}`;
    } else {
      await tx`insert into ledger_private.inventory_return_retries (record_id,retry_at)
        values (${recordId},now() + interval '2 hours') on conflict (record_id) do nothing`;
    }
  });
}

async function claimReturnRetry() {
  return db().begin(async tx => {
    await tx`set local role service_role`;
    const [retry] = await tx<{ record_id: string }[]>`with due as (
      select record_id from ledger_private.inventory_return_retries where retry_at <= now()
      order by retry_at,record_id limit 1 for update skip locked
    ) update ledger_private.inventory_return_retries r set retry_at=now() + interval '2 hours'
      from due where r.record_id=due.record_id returning r.record_id`;
    return retry;
  });
}

async function syncCustomerReturn(recordId: string, token: string, opsToken: string, dryRun: boolean, runKey?: unknown) {
  const deadline = Date.now() + 90_000;
  const client = new AirtableClient(token, deadline, fetch, { readOnly: true });
  const ops = new AirtableClient(opsToken, deadline, fetch, { readOnly: true });
  // Register before reading Airtable so a temporary API or writeback failure can be retried.
  if (!dryRun) await returnRetry(recordId, false);
  const evidence = await loadCustomerReturnSources(client, recordId, ops);
  if (!isCustomerReturnCandidate(evidence.returns[0]) || evidence.returns[0]?.fields.fld9Azgp37tOlRAGK === "Request Back to Vendor") {
    if (!dryRun) await returnRetry(recordId, true);
    return { status: "skipped", reason: "No resolved customer return outcome, or Reverse Ledger is checked." };
  }
  const { ready, held } = prepareCustomerReturns(evidence, "0001-01-01", "9999-12-31");
  if (!ready.length) return { status: "waiting", reason: held[0]?.reason ?? "The owning return and OPS disposition are incomplete." };
  const candidate = ready[0];
  if (dryRun && candidate.componentConflict) return { status: "waiting", reason: componentReview };
  let input = candidate.input as CustomerReturn;
  if (input.outcome === "For Disposal") {
    const financeToken = Deno.env.get("AIRTABLE_PAT");
    if (!financeToken) throw new Error("FIN disposal cost access is unavailable.");
    const finance = new AirtableClient(financeToken, deadline, fetch, { readOnly: true });
    try {
      input = await withCustomerDisposalCost(input, evidence.lines, finance);
    } catch (error) {
      const [legacy] = await db().begin(async tx => {
        await tx`set local role service_role`;
        return tx`select 1 from ledger_private.inventory_customer_returns r join public.journal_entries j on j.id=r.journal_id
          where r.return_mta_id=${recordId} and j.status='posted' and not (r.plan->'input' ? 'disposalCost')`;
      });
      if (!legacy) return { status: "waiting", reason: error instanceof Error ? error.message : "FIN disposal cost is unavailable." };
    }
  }
  if (dryRun) {
    const { event } = planCustomerReturn(input);
    return { status: "ready", rule: event.categories[0].ruleCode, date: event.entryDate,
      ...(input.disposalCost && { amountCents: input.disposalCost.amountCents }) };
  }
  const run = new InventoryAttemptRun(runKey);
  try {
    const result = await postCustomerReturn(run, input, candidate.componentConflict);
    const links = await syncLedgerLinks(db(), { tableId: RETURN_MTA_TABLE, recordId }, token, fetch, deadline);
    await run.finish(db(), "succeeded");
    await returnRetry(recordId, true);
    return { ...result, ledgerPostings: links.postings };
  } catch (error) {
    await run.finish(db(), "failed").catch(() => console.error("Inventory attempt tracking failed."));
    throw error;
  }
}

Deno.serve(async request => {
  if (!sql && !production) return Response.json({ error: "Inventory is unavailable in this project." }, { status: 404 });
  const key = request.headers.get("apikey");
  const service = Boolean((key && Object.values(serviceKeys).includes(key)) ||
    (legacyKey && request.headers.get("authorization") === `Bearer ${legacyKey}`));
  const webhookSecret = Deno.env.get("LEDGER_WEBHOOK_SECRET");
  const scheduler = Boolean(production && webhookSecret && request.headers.get("x-ledger-secret") === webhookSecret);
  if (!service && !scheduler)
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  if (request.method !== "POST") return Response.json({ error: "Use POST." }, { status: 405 });
  let run: InventoryAttemptRun | undefined;
  try {
    const text = await request.text();
    if (text.length > 300_000) return Response.json({ error: "Inventory request exceeds the size limit." }, { status: 413 });
    const input = JSON.parse(text);
    if (develop && service && input.mode === "return-po-post")
      return Response.json(await postReturnOrder(sql!, input.order, input.dryRun !== false));
    if (production && input.mode === "return-po-sync") {
      const token = Deno.env.get("LEDGER_AP_LINKED_AIRTABLE_READ_PAT");
      const schedule = ledgerWritebackToken(RETURN_MTA_TABLE, production);
      if (!token || !schedule) throw new Error("Missing linked source access for Return POs.");
      const deadline = Date.now() + 85_000;
      // Read settled IDs once. New or changing orders still take the per-PO transaction lock.
      const saved = await sql!.begin(async tx => {
        await tx`set local role service_role`;
        return await tx`select po_id, opening_id, closing_id, evidence->>'date' as opened,
          evidence->>'status' as status, evidence->>'endDate' as closed from ledger_private.return_po_events`;
      });
      const known = new Map(saved.map(row => [String(row.po_id),row]));
      const orders = await readReturnOrders(new AirtableClient(token,deadline,fetch,{readOnly:true}),
        new AirtableClient(schedule,deadline,fetch,{readOnly:true}), input.recordId, new Set(known.keys()));
      const results = [];
      for (const order of orders) {
        try {
          const prior = known.get(order.id);
          if (prior?.closing_id && prior.opened === order.date && sameReturnClose(order, prior.status, prior.closed)) {
            results.push({id:order.id,status:"duplicate",journalEntryIds:[prior.opening_id,prior.closing_id]});
            continue;
          }
          results.push({id:order.id,...await postReturnOrder(sql!,order,input.dryRun !== false)});
        } catch (error) {
          results.push({id:order.id,status:"waiting",reason:error instanceof Error ? error.message : "Review the Return PO."});
        }
      }
      return Response.json({checked:results.length,results});
    }
    if (input.mode === "sync-commitments" && production) {
      const token = Deno.env.get("LEDGER_AP_LINKED_AIRTABLE_READ_PAT") ?? Deno.env.get("AIRTABLE_PAT");
      if (!token) return Response.json({ error: "OPS read access is unavailable." }, { status: 503 });
      const deadline = Date.now() + 85_000;
      const client = new AirtableClient(token, deadline, fetch, { readOnly: true });
      const scheduleToken = ledgerWritebackToken(RETURN_MTA_TABLE, production) ?? token;
      const schedule = scheduleToken === token ? client : new AirtableClient(scheduleToken, deadline, fetch, { readOnly: true });
      const preview = input.dryRun === true ? { offset: input.offset, asOf: input.asOf } : undefined;
      return Response.json(await syncCommitmentPage(db(), client, schedule, input.from, input.to, preview));
    }
    if (["sync-bill-links", "sync-receipt-links", "sync-return-links"].includes(input.mode) && production) {
      const ids: unknown = input.recordIds;
      if (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
          ids.some(id => typeof id !== "string" || !IDs.test(id))) throw new Error("Provide up to 100 Airtable record IDs.");
      const tableId = input.mode === "sync-bill-links" ? FIN_INVOICE
        : input.mode === "sync-return-links" ? RETURN_MTA_TABLE : OPS_LINE;
      const token = ledgerWritebackToken(tableId, production);
      if (!token) return Response.json({ error: "Inventory ledger writeback is unavailable." }, { status: 503 });
      const deadline = Date.now() + 85_000;
      const dryRun = input.dryRun !== false;
      const client = new AirtableClient(token, deadline, fetch, { readOnly: dryRun });
      const removed = input.removedReceipts;
      if (removed !== undefined && (!service || tableId !== OPS_LINE || !removed || typeof removed !== "object" ||
          ids.some(id => typeof removed[id] !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(removed[id]))))
        return Response.json({ error: "Receipt cleanup requires service access and exact removed journal IDs." }, { status: 400 });
      return Response.json(await syncInventorySourceLinks(db(), tableId, ids, token, client.fetch.bind(client), deadline, dryRun, removed));
    }
    if (input.mode === "sync-vendor-bill" && production) return Response.json(await syncVendorBill(input));
    if (input.mode === "warehouse-disposal-sync") {
      const token = Deno.env.get("AIRTABLE_PAT");
      const opsToken = Deno.env.get("LEDGER_AP_LINKED_AIRTABLE_READ_PAT") ?? token;
      if (!token || !opsToken) return Response.json({ error: "FIN or OPS read access is unavailable." }, { status: 503 });
      const client = new AirtableClient(token, Date.now() + 80_000, fetch, { readOnly: true, linkedSourceReadToken: opsToken });
      return Response.json(await syncWarehouseDisposal(client, input.recordId, input.dryRun === true));
    }
    if (input.mode === "sync-stock-changes" && production) return Response.json(await syncStockChanges(input.dryRun === true));
    if (input.mode === "sync-ops-line" && production) {
      if (input.deferReturnLinks && !service) return Response.json({ error: "Service access required." }, { status: 403 });
      return Response.json(await syncOpsLine(input.recordId, input.dryRun === true, input.runKey, undefined,
        input.deferReturnLinks === true));
    }
    if (!service && !["stock-count-sync", "customer-return-sync", "customer-return-retries", "preview-source"].includes(input.mode)) return Response.json({ error: "Unauthorized." }, { status: 401 });
    if (input.mode === "preview-source" && production) {
      const { from: start, to: through } = input;
      if (!validDate(start) || !validDate(through) || start > through)
        throw new Error("Provide a valid inventory date range.");
      const invoiceIds: unknown = input.recordIds;
      if (invoiceIds !== undefined && (!Array.isArray(invoiceIds) || !invoiceIds.length || invoiceIds.length > 20 ||
        invoiceIds.some(id => typeof id !== "string" || !IDs.test(id)))) throw new Error("Provide up to 20 invoice IDs for source comparison.");
      if (!service && !invoiceIds) return Response.json({ error: "Use service authentication for a full source preview." }, { status: 401 });
      const token = Deno.env.get("AIRTABLE_PAT");
      const linkedToken = Deno.env.get("LEDGER_AP_LINKED_AIRTABLE_READ_PAT") ?? token;
      if (!token || !linkedToken) return Response.json({ error: "FIN or OPS read access is unavailable." }, { status: 503 });
      const scheduleToken = ledgerWritebackToken(RETURN_MTA_TABLE, production) ?? linkedToken;
      const data = await loadAirtableInventory({ start, through, token, linkedToken, scheduleToken, invoiceIds,
        lineIds: undefined, deadline: Date.now() + 115_000 });
      const { result, mismatches, rejectedPlans, prepared, excludedBills } = planAirtableInventory(data);
      if (!invoiceIds) return Response.json({ result, mismatches, rejectedPlans });
      const requested = new Set(invoiceIds);
      const matched = prepared.flatMap(row => row.plan.events).filter(row => requested.has(row.invoiceRecordId));
      const receipts = prepared.filter(row => row.group.bills.some(bill => requested.has(bill.id)))
        .flatMap(row => row.plan.events.filter(event => event.categories.some(category => category.ruleCode === "STK-02")));
      return Response.json({ result, mismatches, rejectedPlans, matched, receipts, excludedBills: excludedBills.filter(([id]) => requested.has(id)) });
    }
    if (input.mode === "preview") {
      if (!Array.isArray(input.lines) || !Array.isArray(input.bills)) throw new Error("Provide the OPS lines and their complete bill history.");
      return Response.json(buildPlan(input.lines, input.bills));
    }
    if (input.mode === "release-count-overage" && production) {
      const count = historicalOverageRequest(service, input);
      if (!count) throw new Error("Explicit historical overage review is required.");
      const token = ledgerWritebackToken(OPS_LINE, production);
      const scheduleToken = ledgerWritebackToken(RETURN_MTA_TABLE, production);
      if (!token || !scheduleToken) throw new Error("OPS and Schedule access required.");
      const deadline = Date.now() + 90_000;
      const read = (pat: string) => new AirtableClient(pat, deadline, fetch, { readOnly: true });
      const plan = await readCountRelease(read(token), read(scheduleToken), count, input);
      const dryRun = input.dryRun !== false;
      const attempt = new InventoryAttemptRun(input.runKey);
      if (!dryRun) run = attempt;
      const result = await db().begin(async tx => {
        await lock(tx, [count.id, input.mtaId]);
        if (await checkHistoricalOverage(tx, count.id, plan.identity, true) === "waiting")
          return { status: "waiting", reason: "The inventory count is awaiting approval." };
        if (dryRun) return { status: "ready", ...plan };
        return saveStockMovement(tx, attempt, count.id, plan);
      });
      if (result.status === "posted") {
        await syncLedgerLinks(db(), { tableId: OPS_LINE, recordId: count.id }, token, fetch, deadline);
        await mirrorStockSnapshot(count.id, plan.next.ordered, plan.next.available, token, deadline);
      }
      return Response.json(result);
    }
    if (input.mode === "stock-count-sync" && production) {
      const token = ledgerWritebackToken(OPS_LINE, production);
      if (!token) return Response.json({ error: "OPS ledger writeback is unavailable." }, { status: 503 });
      if (typeof input.recordId !== "string" || !IDs.test(input.recordId)) throw new Error("Provide one OPS PO line ID.");
      const deadline = Date.now() + 90_000;
      const client = new AirtableClient(token, deadline, fetch, { readOnly: true });
      if (input.historicalOverage && !service) return Response.json({ error: "Service access required." }, { status: 403 });
      const historical = historicalOverageRequest(service, input);
      const { ready, held } = await loadCountAdjustments(client, input.from, input.to, input.recordId, historical);
      if (historical && input.dryRun === true && ready.length) await db().begin(async tx => {
        await lock(tx, [historical.id]);
        await checkHistoricalOverage(tx, historical.id, ready[0].plan.identity);
      });
      if (input.dryRun === true && service) return Response.json(ready.length ? {
        status: "ready", rule: ready[0].plan.event.categories[0].ruleCode, date: ready[0].input.adjustedOn, amountCents: ready[0].plan.identity.amountCents,
      } : { status: "skipped", reason: held[0]?.reason ?? "No eligible OPS count adjustment in the date range." });
      if (input.dryRun === true) return Response.json({ error: "Use service authentication for a preview." }, { status: 401 });
      if (held.length || !ready.length) throw new Error(held[0]?.reason ?? "The OPS line has no eligible count adjustment in this date range.");
      run = new InventoryAttemptRun(input.runKey);
      const result = await postStockCount(run, ready[0].input, historical);
      if (result.status === "rejected") {
        await run.finish(db(), "succeeded");
        return Response.json(result);
      }
      const links = await syncLedgerLinks(db(), { tableId: OPS_LINE, recordId: input.recordId }, token, fetch, deadline);
      await run.finish(db(), "succeeded");
      return Response.json({ ...result, ledgerPostings: links.postings });
    }
    if (["customer-return-sync", "customer-return-retries"].includes(input.mode) && production) {
      const token = ledgerWritebackToken(RETURN_MTA_TABLE, production);
      const opsToken = Deno.env.get("LEDGER_AP_LINKED_AIRTABLE_READ_PAT");
      if (!token || !opsToken) return Response.json({ error: "Schedule writeback or OPS read access is unavailable." }, { status: 503 });
      if (input.mode === "customer-return-retries") {
        const retry = await claimReturnRetry();
        if (!retry) return Response.json({ checked: 0 });
        const { status } = await syncCustomerReturn(retry.record_id, token, opsToken, false);
        return Response.json({ checked: 1, status });
      }
      if (typeof input.recordId !== "string" || !IDs.test(input.recordId)) throw new Error("Provide one Schedule return MTA ID.");
      if (input.dryRun === true && !service) return Response.json({ error: "Use service authentication for a preview." }, { status: 401 });
      return Response.json(await syncCustomerReturn(input.recordId, token, opsToken, input.dryRun === true, input.runKey));
    }
    if (production) return Response.json({ error: "Production inventory is available for preview." }, { status: 409 });
    if (input.mode === "commitments-preview") {
      if (!validDate(input.asOf) || !Array.isArray(input.orders) || !Array.isArray(input.lines) || !Array.isArray(input.mtas))
        throw new Error("Provide a valid date and the PO, PO line and MTA records.");
      return Response.json(calculateCommitments(input.orders, input.lines, input.mtas, input.asOf));
    }
    if (input.mode === "customer-return-preview") return Response.json(planCustomerReturn(input.returnMta));
    if (input.mode === "stock-count-preview") return Response.json(planStockCount(input.adjustment));
    if (input.mode === "stock-count-reverse" || input.mode === "customer-return-reverse") {
      const tableId = input.mode === "stock-count-reverse" ? OPS_LINE : RETURN_MTA_TABLE;
      const result = await reverseJournals(db(), {
        source: { tableId, recordId: input.recordId }, reversalDate: input.reversalDate,
      });
      return Response.json({ ...result, ledgerReferences: await developReferences(tableId, input.recordId) });
    }
    run = new InventoryAttemptRun(input.runKey);
    if (input.mode === "customer-return-post") {
      const result = await postCustomerReturn(run, input.returnMta);
      await run.finish(db(), "succeeded");
      return Response.json({ ...result, ledgerReferences: await developReferences(RETURN_MTA_TABLE, input.returnMta.id) });
    }
    if (input.mode === "stock-count-post") {
      const result = await postStockCount(run, input.adjustment);
      await run.finish(db(), "succeeded");
      return Response.json({ ...result, ledgerReferences: await developReferences(OPS_LINE, input.adjustment.id) });
    }
    if (input.mode === "stock-state") {
      const ids = input.lineIds as string[];
      if (!Array.isArray(ids) || ids.length > 200 || ids.some(id => !IDs.test(id))) throw new Error("Provide up to 200 OPS PO line IDs.");
      const states = await db().begin(async tx => {
        await tx`set local role service_role`;
        return await tx`select line_record_id as id, version from ledger_private.inventory_snapshots
          where line_record_id=any(${ids}::text[])`;
      });
      return Response.json(states);
    }
    if (input.mode === "returned-stock") {
      const { line, date, expectedCents } = input;
      return Response.json(await postReturnedMovement(run, line, date, expectedCents, input.dryRun !== false));
    }
    if (input.mode === "observe") return Response.json(await observe(run, input.observation, input.dryRun === true));
    if (input.mode === "return") return Response.json(await returnDirect(run, input.cancellation));
    if (input.mode === "legacy-bill") {
      const event = input.event as LedgerPaymentEvent;
      if (event?.eventType !== "entry_requested" || !IDs.test(event.invoiceRecordId ?? "") ||
          event.categories?.length !== 1 || event.categories[0].ruleCode !== "EXP-15")
        throw new Error("Provide one evaluated legacy vendor bill.");
      return Response.json(await db().begin(async tx => {
        const result = await postPayment(db(), event, { transaction: tx });
        requirePosted(result);
        return result;
      }));
    }
    if (input.mode === "settlement") {
      const event = input.event as LedgerPaymentEvent;
      const category = event?.categories?.[0];
      const discount = category?.ruleCode === "PAY-10" && event.eventType === "entry_requested" && IDs.test(event.invoiceLineRecordId ?? "");
      const payment = ["STK-07", "EXP-16", "PAY-08"].includes(category?.ruleCode ?? "") && event?.eventType === "sent" && IDs.test(event.paymentRecordId ?? "");
      if (event?.categories?.length !== 1 || (!discount && !payment)) throw new Error("Provide one existing AP Product settlement event.");
      const attempt = run;
      attempt.event(event);
      return Response.json(await db().begin(async tx => {
        await tx`set local role service_role`;
        const invoices = [...new Set(category.postings.map(p => p.invoiceRecordId ?? p.debitInvoiceRecordId ?? ""))];
        if (!invoices.length || invoices.some(id => !IDs.test(id)) ||
            category.postings.some(p => p.debitAccount.number !== "211.100"))
          throw new Error("Vendor settlement requires the payable and its invoice identity.");
        const payables = await tx<{ id: string }[]>`
          select distinct j.source_record_id as id from public.journal_entries j
          join public.journal_lines l on l.entry_id=j.id and l.account_code='211.100' and l.credit>0
          where j.source_table=${FIN_INVOICE} and j.source_record_id=any(${invoices}::text[])
            and j.rule_code in ('STK-04A','STK-04B','EXP-15') and j.status='posted' and j.reverses_entry_id is null
            and j.entry_date<=${event.entryDate}::date and not exists (
              select 1 from public.journal_entries r where r.reverses_entry_id=j.id and r.status='posted')`;
        if (payables.length !== invoices.length) throw new Error("A linked vendor bill has no posted payable by the settlement date.");
        const result = await postPayment(db(), event, { transaction: tx, inventory: true, allowAdditionalCategories: true });
        requirePosted(result);
        await attempt.save(tx, "succeeded");
        return result;
      }));
    }
    if (!Array.isArray(input.lines) || !Array.isArray(input.bills)) throw new Error("Provide the OPS lines and their complete bill history.");
    if (input.mode === "post") {
      if (input.from !== undefined && !validDate(input.from)) throw new Error("Use a valid replay start date.");
      return Response.json(await applyPlan(run, input.lines, input.bills, input.commitments ?? [], input.from));
    }
    return Response.json({ error: "Invalid inventory operation." }, { status: 400 });
  } catch (error) {
    if (sql && run) {
      try { await run.finish(sql, "failed"); }
      catch { console.error("Inventory attempt tracking failed."); }
    }
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 422 });
  }
});
