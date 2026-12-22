import { customerBillEvent } from "./inventory-bill.ts";
import { SyncBusyError } from "./run-lock.ts";
import type { Sql, TransactionSql } from "npm:postgres@3.4.9";
import { postAndSync } from "../ledger-payment/service.ts";
import { adjustInvoiceAmount, adjustSourceAmount, type LedgerPaymentCheck, type LedgerPaymentEvent, type PostingResult } from "../ledger-payment/ledger.ts";
import type { LedgerReference, LedgerStore, RunJob, RunState, RunStore, ShipmentAmountReview, SyncSource } from "./types.ts";
import { RetryableError } from "./retry.ts";
import { syncLedgerLinks } from "../_shared/ledger-links.ts";

const transientCodes = new Set(["40001", "40P01", "57014", "57P01", "57P02", "57P03", "CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECT_TIMEOUT"]);
async function service<T>(sql: Sql, operation: (tx: TransactionSql) => Promise<T>): Promise<T> {
  return sql.begin(async tx => { await tx`set local role service_role`; await tx`set local statement_timeout='10s'`; return operation(tx); }) as Promise<T>;
}

export async function enabledRuleCodes(sql: Sql): Promise<Set<string>> {
  const rules = await service(sql, tx => tx<{rule_code:string}[]>`select rule_code from public.ledger_rules where enabled`);
  return new Set(rules.map(rule => rule.rule_code));
}

export async function resolveDisplayRules(sql: Sql, codes: string[]): Promise<string[]> {
  const rows = await service(sql, tx => tx<{display_code:string;rule_code:string}[]>`
    select display_code,rule_code from public.ledger_rules where retired_at is null and display_code=any(${codes}::text[])`);
  const mapping = new Map(rows.map(row => [row.display_code,row.rule_code]));
  if (codes.some(code => !mapping.has(code))) throw new RangeError("Unknown grouped rule code.");
  return codes.map(code => mapping.get(code)!);
}

export async function enqueueSourceReposts(sql: Sql, source: SyncSource) {
  return await service(sql, tx => tx<{id:string;ruleCode:string;repostOn:string}[]>`
    select q.id::text, r.display_code as "ruleCode", q.repost_on::text as "repostOn"
    from ledger_private.enqueue_airtable_reposts(${source.tableId},${source.recordId}) q
    join public.ledger_rules r on r.rule_code=q.rule_code order by r.display_code
  `);
}

export class DatabaseRunStore implements RunStore {
  private sql: Sql;
  constructor(sql: Sql) { this.sql = sql; }
  async claim(runKey: string, initial: RunState): Promise<RunJob | null> {
    return service(this.sql, async tx => {
      const [lock] = await tx<{acquired:boolean}[]>`select pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('ledger-sync:global',0)) as acquired`;
      if(!lock.acquired) return null;
      const [unfinished] = await tx<{run_key:string}[]>`select run_key from public.ledger_daily_runs where ledger_private.keeps_daily_run_lock(run_key,state,locked_until,now()) and run_key<>${runKey} order by created_at limit 1`;
      if(unfinished) throw new SyncBusyError(unfinished.run_key);
      await tx`insert into public.ledger_daily_runs (run_key, state) values (${runKey}, ${tx.json(initial)}) on conflict (run_key) do nothing`;
      const token = crypto.randomUUID();
      const [row] = await tx<{ id: string; state: RunState }[]>`update public.ledger_daily_runs set lease_token=${token}::uuid,
        locked_until=now()+interval '3 minutes', updated_at=now()
        where run_key=${runKey} and (locked_until is null or locked_until<now()) returning id::text, state`;
      if (!row) return null;
      if (row.state.repostId !== initial.repostId || row.state.createdFrom !== initial.createdFrom || row.state.dateRange?.from !== initial.dateRange?.from || row.state.dateRange?.to !== initial.dateRange?.to || row.state.source?.tableId !== initial.source?.tableId || row.state.source?.recordId !== initial.source?.recordId || row.state.dryRun !== initial.dryRun || JSON.stringify(row.state.categoryIds) !== JSON.stringify(initial.categoryIds)) throw new RangeError("Run key already belongs to a different category scope, source or posting mode.");
      return { ...row, leaseToken: token };
    });
  }
  async lastShipmentReviewDay(before: string): Promise<string | undefined> {
    const [row] = await service(this.sql, tx => tx<{ day: string }[]>`
      select state->'dateRange'->>'to' as day from public.ledger_daily_runs
      where run_key like 'scheduled:%' and state->>'done'='true'
        and state->'shipmentAmountReview'='[]'::jsonb and state->'dateRange'->>'to'<${before}
      order by run_key desc limit 1`);
    return row?.day;
  }
  async save(job: RunJob): Promise<void> { await this.persist(job, false); }
  async release(job: RunJob): Promise<void> { await this.persist(job, true); }
  private async persist(job: RunJob, release: boolean): Promise<void> {
    const attempts = job.attempts?.slice() ?? [];
    const reviews = [...new Map(job.amountReviews?.map(review => [
      review.sourceTable + "/" + review.sourceRecordId + "/" + review.ruleCode, review,
    ])).values()];
    await service(this.sql, async tx => {
      if (attempts.length) await tx`insert into public.ledger_rule_attempts
        (run_id,rule_code,source_table,source_record_id,outcome,error,occurred_at)
        select ${job.id}::uuid,a."ruleCode",a."sourceTable",a."sourceRecordId",a.outcome,a.error,a."occurredAt"
        from jsonb_to_recordset(${tx.json(attempts)}) as a("ruleCode" text,"sourceTable" text,"sourceRecordId" text,outcome text,error text,"occurredAt" timestamptz)
        on conflict(run_id,rule_code,source_table,source_record_id) do update
        set outcome=excluded.outcome,error=excluded.error,occurred_at=excluded.occurred_at`;
      if (reviews.length) await tx`with changed as (
        select * from jsonb_to_recordset(${tx.json(reviews)}) as r("sourceTable" text,"sourceRecordId" text,"ruleCode" text,reason text)
      ), resolved as (
        delete from public.ledger_amount_reviews q using changed r
          where r.reason is null and q.source_table=r."sourceTable" and q.source_record_id=r."sourceRecordId" and q.rule_code=r."ruleCode"
      )
      insert into public.ledger_amount_reviews (source_table,source_record_id,rule_code,reason)
        select "sourceTable","sourceRecordId","ruleCode",reason from changed where reason is not null
      on conflict(source_table,source_record_id,rule_code) do update
        set reason=excluded.reason,updated_at=now()`;
      const rows = await tx`update public.ledger_daily_runs set state=${tx.json(job.state)},
        lease_token=case when ${release} then null else lease_token end,
        locked_until=case when ${release} then null else now()+interval '3 minutes' end, updated_at=now()
        where id=${job.id}::uuid and lease_token=${job.leaseToken}::uuid returning id`;
      if (!rows.length) throw new Error("Daily run lease was lost.");
    });
    job.attempts?.splice(0, attempts.length);
    job.amountReviews?.splice(0);
  }
}

export class DatabaseLedgerStore implements LedgerStore {
  private sources = new Map<string, { references: LedgerReference[]; reversed: boolean }>();
  private sql: Sql;
  private token: string;
  private fetcher: typeof fetch;
  private deadline: number;
  private writeback: boolean;
  private inventoryBill?: (event: LedgerPaymentEvent) => Promise<PostingResult | undefined>;
  constructor(sql: Sql, token: string, fetcher: typeof fetch = fetch, deadline = Date.now() + 90_000, writeback = true,
      inventoryBill?: (event: LedgerPaymentEvent) => Promise<PostingResult | undefined>) {
    this.sql = sql; this.token = token; this.fetcher = fetcher; this.deadline = deadline; this.writeback = writeback;
    this.inventoryBill = inventoryBill;
  }
  async prepareSources(tableId: string, recordIds: string[]): Promise<void> {
    this.sources.clear();
    for (const id of recordIds) this.sources.set(`${tableId}/${id}`, { references: [], reversed: false });
    const rows = await service(this.sql, tx => tx<(LedgerReference & { source_record_id: string; reversed: boolean })[]>`
      select o.rule_code as rule, o.source_entry_key as key, to_char(o.posted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as datetime, o.id::text, o.source_record_id,
        exists(select 1 from ledger_private.ledger_source_cancellations c where c.source_table=o.source_table and c.source_record_id=o.source_record_id) as reversed
      from public.journal_entries o where o.source_table=${tableId}
        and (o.source_system='airtable' or
          (o.source_system='manual' and o.source_table='tbldQXuqNEp8G5pfs' and o.rule_code='MAN-01'))
        and o.source_record_id=any(${recordIds}::text[]) and o.status='posted' and o.reverses_entry_id is null`);
    for (const row of rows) {
      const source = this.sources.get(`${tableId}/${row.source_record_id}`)!;
      source.references.push({ rule: row.rule, key: row.key, datetime: row.datetime, id: row.id });
      source.reversed ||= row.reversed;
    }
  }
  async findCategory(tableId: string, recordId: string, rule: string): Promise<LedgerReference[]> {
    const source = this.sources.get(`${tableId}/${recordId}`);
    if (!source) throw new Error("Source was not included in the bulk ledger check.");
    return source.references.filter(reference => reference.rule === rule);
  }
  async syncLinks(tableId: string, recordId: string, captureAmount = false): Promise<LedgerReference[]> {
    if (!this.writeback) throw new Error("Airtable writeback is disabled.");
    return (await syncLedgerLinks(this.sql, { tableId, recordId }, this.token, this.fetcher, this.deadline, [], undefined, false, captureAmount)).postings;
  }
  async hasReversals(tableId: string, recordId: string): Promise<boolean> {
    const source = this.sources.get(`${tableId}/${recordId}`);
    if (!source) throw new Error("Source was not included in the bulk ledger check.");
    return source.reversed;
  }
  async manualAmountCandidates(lineIds: string[], parentIds: string[]): Promise<string[]> {
    if (!lineIds.length && !parentIds.length) return [];
    const rows = await service(this.sql, tx => tx<{ id: string }[]>`
      select distinct e.source_record_id as id
      from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
      where e.source_system='airtable' and e.source_table='tblCoBk0WB46B662R' and e.rule_code='MAN-01'
        and e.status='posted' and e.reverses_entry_id is null
        and (e.source_record_id=any(${parentIds}::text[]) or l.airtable_record_ids && ${lineIds}::text[])
        and not exists (select 1 from public.journal_entries r where r.reverses_entry_id=e.id and r.status in ('posted','pending'))
        and not exists (select 1 from ledger_private.ledger_source_cancellations c
          where c.source_table=e.source_table and c.source_record_id=e.source_record_id)
      order by 1`);
    return rows.map(row => row.id);
  }
  async verifyPostedAmount(event: LedgerPaymentEvent): Promise<void> {
    if (!event.source) throw new Error("Posted journal source is missing.");
    await adjustSourceAmount(this.sql, event.source, [event], [event], { verifyOnly: true });
  }
  async shipmentAmountCandidates(itemIds: string[], transactionIds: string[], shipmentIds: string[]): Promise<ShipmentAmountReview[]> {
    if (!itemIds.length && !transactionIds.length && !shipmentIds.length) return [];
    return service(this.sql, tx => tx<ShipmentAmountReview[]>`
      with linked_transactions as (
        select distinct unnest(l.order_ref) as id
        from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
        where e.source_table='tblrnXm1HN9y6HPxY' and e.rule_code='INV-14' and e.status='posted'
          and (l.airtable_record_ids && ${itemIds}::text[] or e.source_record_id=any(${shipmentIds}::text[]))
        union select unnest(${transactionIds}::text[])
      ), affected as (
        select distinct e.source_record_id as id
        from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
        where e.source_table='tblrnXm1HN9y6HPxY' and e.rule_code='INV-14' and e.status='posted'
          and (e.source_record_id=any(${shipmentIds}::text[]) or l.airtable_record_ids && ${itemIds}::text[]
            or l.order_ref && array(select id from linked_transactions))
      ), active as (
        select e.* from affected a
        cross join lateral ledger_private.current_airtable_journals('tblrnXm1HN9y6HPxY',a.id) e
        where e.status='posted' and e.rule_code='INV-14'
          and not exists (select 1 from public.journal_entries r where r.reverses_entry_id=e.id and r.status in ('posted','pending'))
          and not exists (select 1 from ledger_private.ledger_source_cancellations c
            where c.source_table=e.source_table and c.source_record_id=e.source_record_id)
      )
      select e.source_record_id as "recordId",array_agg(distinct e.source_entry_key) as "postingKeys",
        coalesce(sum(l.debit-l.credit) filter(where l.account_code='221.100'),0)::text release,
        coalesce(sum(l.credit-l.debit) filter(where l.account_code='004.003'),0)::text freight,
        coalesce(sum(l.credit-l.debit) filter(where l.account_code='004.002'),0)::text coordination,
        coalesce(sum(l.credit-l.debit) filter(where l.account_code in ('212.100','212.200','212.300')),0)::text tax
      from active e join public.journal_lines l on l.entry_id=e.id group by 1 order by 1`);
  }
  async listAmountWritebacks(tableId: string): Promise<string[]> {
    const rows = await service(this.sql, tx => tx<{ source_record_id: string }[]>`
      select source_record_id from ledger_private.amount_adjustment_writebacks
      where source_table=${tableId} order by source_record_id`);
    return rows.map(row => row.source_record_id);
  }
  async listAmountReviews(tableId: string, ruleCodes: string[]): Promise<string[]> {
    const rows = await service(this.sql, tx => tx<{ source_record_id: string }[]>`
      select distinct source_record_id from public.ledger_amount_reviews
      where source_table=${tableId} and rule_code=any(${ruleCodes}::text[]) order by source_record_id`);
    return rows.map(row => row.source_record_id);
  }
  async amountWriteback(tableId: string, recordId: string) {
    const [row] = await service(this.sql, tx => tx<{ revision: string; amount: string }[]>`
      select revision::text, amount::text from ledger_private.amount_adjustment_writebacks
      where source_table=${tableId} and source_record_id=${recordId}`);
    return row;
  }
  async finishAmountWriteback(tableId: string, recordId: string, revision: string): Promise<void> {
    await service(this.sql, async tx => { await tx`
      delete from ledger_private.amount_adjustment_writebacks where source_table=${tableId}
      and source_record_id=${recordId} and revision=${revision}::uuid`; });
  }
  async adjustInvoiceAmount(event: LedgerPaymentEvent, baseline: string, target: string): Promise<number> {
    if (!this.writeback || !event.source) throw new Error("Airtable writeback is disabled.");
    const posted = await adjustInvoiceAmount(this.sql, event, baseline, target, true);
    await this.syncLinks(event.source.tableId, event.source.recordId);
    return posted;
  }
  async adjustPostedAmount(source: NonNullable<LedgerPaymentEvent["source"]>, events: LedgerPaymentEvent[], rules: string[],
    baseline: string, target: string, paymentChecks?: LedgerPaymentCheck[], previous: LedgerPaymentEvent[] = []): Promise<number> {
    if (!this.writeback) throw new Error("Airtable writeback is disabled.");
    const posted = await adjustSourceAmount(this.sql, source, previous, events, {
      postedRules: rules, snapshotAmount: baseline, writebackAmount: target, paymentChecks,
      ...(source.tableId === "tblR61NG9i0giid28" ? { previousCashAmount: baseline } : {}),
    });
    if (posted) await this.syncLinks(source.tableId, source.recordId);
    return posted;
  }
  async adjustEvaluatedAmount(before: LedgerPaymentEvent, after: LedgerPaymentEvent, target: string, paymentChecks?: LedgerPaymentCheck[]): Promise<number> {
    if (!this.writeback || !after.source || before.customerSettlement || after.customerSettlement)
      throw new Error("Amount adjustment requires a verified source and journal evaluation.");
    const posted = await adjustSourceAmount(this.sql, after.source, [before], [after], { writebackAmount: target, paymentChecks });
    await this.syncLinks(after.source.tableId, after.source.recordId);
    return posted;
  }
  async adjustPaymentAmount(event: LedgerPaymentEvent, baseline: string, target: string): Promise<number> {
    const [category] = event.categories;
    if (!this.writeback || !event.source || event.source.recordId !== event.paymentRecordId ||
        event.categories.length !== 1 || category.ruleCode !== "PAY-09" || category.postings.length !== 1 ||
        category.postings[0].amount !== target || event.customerSettlement)
      throw new Error("Payment is outside verified card-statement amount adjustments.");
    const previous = { ...event, categories: [{ ...category, postings: [{ ...category.postings[0], amount: baseline }] }] };
    const posted = await adjustSourceAmount(this.sql, event.source, [previous], [event], { writebackAmount: target });
    await this.syncLinks(event.source.tableId, event.source.recordId);
    return posted;
  }
  async adjustCashPayment(before: LedgerPaymentEvent[], after: LedgerPaymentEvent[], baseline: string, target: string): Promise<number> {
    const source = after[0]?.source;
    if (!this.writeback || !source)
      throw new Error("Payment is outside verified cash amount adjustments.");
    const posted = await adjustSourceAmount(this.sql, source, before, after, { writebackAmount: target, previousCashAmount: baseline });
    await this.syncLinks(source.tableId, source.recordId);
    return posted;
  }
  async post(event: LedgerPaymentEvent, sourceAmount?: number) {
    try {
      const inventory = await this.inventoryBill?.(event);
      if (inventory) return inventory;
      const routed = customerBillEvent(event, Boolean(this.inventoryBill));
      return await postAndSync(this.sql, routed, this.token, this.fetcher, { allowAdditionalCategories: true,
        deadline: this.deadline, writeback: this.writeback, sourceCalculatedShipments: true, sourceAmount,
        inventory: routed !== event || (event.categories.length === 1 && event.categories[0].ruleCode === "STK-07") });
    }
    catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (transientCodes.has(code) || code.startsWith("08")) throw new RetryableError("Transient ledger connection/transaction failure.");
      throw error;
    }
  }
}
