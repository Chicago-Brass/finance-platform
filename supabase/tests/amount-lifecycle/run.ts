import type { Sql, TransactionSql } from "npm:postgres@3.4.9";
import { AMOUNT_SNAPSHOT_FIELDS } from "../../functions/_shared/posted-amount-snapshot.ts";
import { amountWatches, runAmountAdjustments } from "../../functions/ledger-daily/amount-adjustments.ts";
import type { AirtableClient, AirtableRecord } from "../../functions/ledger-daily/airtable.ts";
import { createCategoryEvaluator } from "../../functions/ledger-daily/categories/index.ts";
import { expenseWorkerFields as E, invoiceWorkerFields as AR, POSTING_FIELDS } from "../../functions/ledger-daily/definitions.ts";
import { CATEGORIES } from "../../functions/ledger-daily/queries.ts";
import { initialState } from "../../functions/ledger-daily/runner.ts";
import { DatabaseLedgerStore } from "../../functions/ledger-daily/store.ts";
import type { RunJob, RunStore, SyncSource } from "../../functions/ledger-daily/types.ts";
import { reverseJournals } from "../../functions/ledger-reversal/reversal.ts";
import type { Case } from "./matrix.ts";

const { TABLES: T, INVOICE_FIELDS: I, LINE_FIELDS: L, PAYMENT_FIELDS: P, ACCOUNT_FIELDS: A } = E;
const flags: Record<string, string> = { [T.invoices]: "fldO3NIp5kPjP9kyy", [T.lines]: "fld23JoyIOZ4QgfJd", [T.payments]: "fldqFxmVmcIpSXCVl" };
const id = () => "recQAAMT" + crypto.randomUUID().replaceAll("-", "").slice(0, 9);
const links = (...ids: string[]) => ids.map(id => ({ id, name: id }));
const cents = (value: number) => Math.round(value * 100);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
function exact<T>(actual: T, expected: T, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(label + ": " + JSON.stringify({ expected, actual }));
}
function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw new Error(label);
}
function control(table: string) { return POSTING_FIELDS[table as keyof typeof POSTING_FIELDS]; }

type Fields = Record<string, unknown>;
type Journal = { id: string; owner: string; rule: string; date: string; key: string; parent: string | null;
  reversal: string | null; lines: { account: string; cents: number; invoice: string[] }[] };
type Buckets = Map<string, number>;
function add(buckets: Buckets, owner: string, rule: string, account: string, amount: number) {
  const key = JSON.stringify([owner, rule, account]);
  buckets.set(key, (buckets.get(key) ?? 0) + amount);
}
const amounts = (buckets: Buckets) => [...buckets.entries()].filter(([, amount]) => amount !== 0).sort();
function ledgerAmounts(rows: Journal[]) {
  const buckets: Buckets = new Map();
  for (const row of rows) for (const line of row.lines) add(buckets, row.owner, row.rule, line.account, line.cents);
  return amounts(buckets);
}

export async function runCase(sql: Sql, tx: TransactionSql, { profile, scenario }: Case) {
  const [calendar] = await tx<{ today: string; prior_day: string; open: boolean }[]>`
    select posting_day::text as today, greatest(posting_day - 1,date_trunc('month',posting_day)::date)::text as prior_day,
      exists(select 1 from public.accounting_periods
      where period_month=date_trunc('month',posting_day)::date and status='open') as open
    from (select (clock_timestamp() at time zone 'America/Chicago')::date as posting_day) calendar`;
  check(calendar.open, "Hosted develop needs an open current test period");
  const date = calendar.prior_day;
  const data = new Map<string, { table: string; fields: Fields }>();
  let displayName = "Disposable amount lifecycle test";
  const put = (table: string, fields: Fields = {}) => {
    const record = id();
    data.set(record, { table, fields });
    return record;
  };
  const account = (number: string) => put(T.accounts, { [A.number]: number });
  const payroll = profile.shape === "line";
  const invoice = put(T.invoices, {
    [I.type]: profile.shape === "ar" ? "AR" : "AP", [I.date]: date, [I.vendorType]: profile.vendor ?? (payroll ? "AP - Staff" : "AP - Expenses (Non-Sales Tax)"),
    [I.branch]: { name: "Overhead" }, [I.employeeBranch]: ["Overhead"], [I.status]: payroll ? "Fully Paid" : "Fully Unpaid",
    [I.amount]: sum(profile.legs.map(leg => leg.cents)) / 100, [I.lineFreight]: (profile.freight ?? 0)/100,
    [AR.INVOICE_FIELDS.vendorTypeAR]: "AR - Product", [AR.INVOICE_FIELDS.kind]: profile.kind,
    [I.accounts]: links(account(profile.legs[0].sourceAccount)),
  });
  const fields = (record: string) => data.get(record)!.fields;
  const lineIds = payroll ? profile.legs.map(leg => put(T.lines, {
    [L.invoices]: links(invoice), [L.accounts]: links(account(leg.sourceAccount)), [L.amount]: leg.cents / 100,
  })) : [];
  fields(invoice)[I.lines] = links(...lineIds);
  const payment = payroll ? put(T.payments, {
    [P.sent]: true, [P.recordType]: "Regular Payment", [P.date]: date, [P.invoices]: links(invoice),
    [P.accounts]: links(account(profile.bank!)), [P.amount]: sum(profile.legs.map(leg => leg.cents)) / 100,
  }) : null;
  if (payment) fields(invoice)[I.payments] = links(payment);
  const owners = payment ? [...lineIds,payment] : [invoice];
  const initial = profile.legs.map(leg => leg.cents);
  const primary = payroll ? lineIds[0] : invoice;
  const codes = [...new Set(profile.legs.flatMap(leg => leg.payment ? [leg.rule,leg.payment] : [leg.rule]))];
  const rules = CATEGORIES.filter(rule => codes.includes(rule.code));
  const sourceOf = (recordId: string): SyncSource => ({ tableId: data.get(recordId)!.table, recordId });
  const spec = (record: string) => AMOUNT_SNAPSHOT_FIELDS[data.get(record)!.table];
  const sourceAmount = (record: string) => fields(record)[spec(record).amount] as number;
  const snapshot = (record: string) => fields(record)[spec(record).snapshot];
  const pending = async () => tx<{ owner: string; amount: string }[]>`
    select source_record_id owner,amount::text from ledger_private.amount_adjustment_writebacks
    where source_record_id=any(${owners}::text[])`;
  const isDirty = (record: string) => {
    const baseline = snapshot(record);
    return typeof baseline === "number" && cents(baseline) !== cents(sourceAmount(record));
  };
  const setAmount = (record: string, amount: number) => { fields(record)[spec(record).amount] = amount / 100; };
  const row = (table: string, record: string, requested?: readonly string[]) => {
    const saved = data.get(record);
    if (!saved || saved.table !== table) return null;
    return {
      id: record, name: displayName,
      value(field: string) {
        if (requested?.length && !requested.includes(field)) return null;
        if (flags[table] === field) return isDirty(record) ? 1 : 0;
        return saved.fields[field] ?? null;
      },
      text(field: string) {
        const value = this.value(field);
        return typeof value === "object" && value && "name" in value ? String(value.name) : value == null ? "" : String(value);
      },
    } as AirtableRecord;
  };
  let failSnapshot = false;
  const client = {
    table(table: string) { return { fields: table===T.lines ? [
      { id:AMOUNT_SNAPSHOT_FIELDS[table].snapshot, name:"Ledger Amount Snapshot", type:"currency" },
      { id:flags[table], name:"Needs Ledger Amount Adjustment", type:"formula" },
    ] : [] }; },
    clearRecordCache(){}, requireWritebackBudget(){},
    eq(_table: string, field: string, value: number){ return field+"="+value; },
    async queryIds(table: string, formula: string) {
      exact(formula, flags[table]+"=1", "unexpected dirty query");
      return { ids:owners.filter(record=>data.get(record)?.table===table && isDirty(record)), offset:null };
    },
    async readRecord(table: string, record: string, wanted?: string[]) { return row(table,record,wanted); },
    async readRecords(table: string, records: string[], wanted?: string[]) { return records.map(record=>row(table,record,wanted)).filter(Boolean); },
    async withAmount<T>(source: SyncSource, field: string, amount: number, evaluate: () => Promise<T>) {
      const values = fields(source.recordId), previous = values[field];
      values[field] = amount;
      try { return await evaluate(); }
      finally { values[field] = previous; }
    },
    async update(table: string, updates: {id:string;fields:Fields}[]) {
      for (const update of updates) {
        check(owners.includes(update.id) && data.get(update.id)?.table===table, "writeback escaped test fixture");
        if (failSnapshot && update.id===primary && Object.hasOwn(update.fields,spec(primary).snapshot))
          throw new Error("Simulated snapshot writeback failure");
        Object.assign(fields(update.id),update.fields);
      }
    },
  };
  const mockFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    check(url.origin==="https://api.airtable.com", "unexpected mock origin");
    const table = url.pathname.split("/").at(-1)!;
    if(init?.method==="PATCH"){
      const updates=JSON.parse(String(init.body)).records;
      await client.update(table,updates);
      return Response.json({records:updates});
    }
    const record = url.searchParams.get("filterByFormula")?.split('"')[1] ?? "";
    check(owners.includes(record) && data.get(record)?.table===table, "link read escaped test fixture");
    return Response.json({records:[{id:record,fields:fields(record)}]});
  };
  const scopedSql = new Proxy(tx, { get(target, property, receiver) {
    return property==="begin" ? (callback: (scope:TransactionSql)=>unknown)=>target.savepoint(callback) : Reflect.get(target,property,receiver);
  } }) as unknown as Sql;
  const ledger = new DatabaseLedgerStore(scopedSql, "offline-fixture", mockFetch);
  ledger.listAmountWritebacks = async table => (await pending()).filter(item=>sourceOf(item.owner).tableId===table).map(item=>item.owner);
  const airtable = client as unknown as AirtableClient;
  const evaluate = createCategoryEvaluator(airtable);
  async function post(owner: string, repostId?: string, historicalNote?: string) {
    let posted = 0;
    for (const rule of rules.filter(rule=>rule.tableId===sourceOf(owner).tableId)) {
      const event = await evaluate(rule,row(rule.tableId,owner)!,!!repostId);
      if (!event) continue;
      if (repostId) event.repostId = repostId;
      if (historicalNote) event.categories[0].notes = historicalNote;
      posted += (await ledger.post(event,sourceAmount(owner))).postedCount;
    }
    return posted;
  }
  for(const owner of owners)
    check(await post(owner,undefined,scenario==="notes only" && owner===primary ? "Historical journal memo" : undefined)>0,
      "initial ordinary rule did not post");
  for (const owner of owners) exact(snapshot(owner),sourceAmount(owner),"normal posting snapshot");
  const journals = () => tx<Journal[]>`
    select e.id::text,e.source_record_id owner,e.rule_code rule,e.entry_date::text date,e.source_entry_key key,
      e.adjusts_entry_id::text parent,e.reverses_entry_id::text reversal,
      jsonb_agg(jsonb_build_object('account',l.account_code,'cents',((l.debit-l.credit)*100)::int,
        'invoice',l.invoice_ref) order by l.line_no) lines
    from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
    where e.source_record_id=any(${owners}::text[]) and e.status='posted'
    group by e.id order by e.entry_number`;
  const originals = await journals();
  const journalLinks = (owner: string, expected: Journal[]) => {
    const saved = JSON.parse(String(fields(owner)[control(sourceOf(owner).tableId).reference])).entries;
    for (const journal of expected.filter(journal=>journal.owner===owner))
      check(saved.some((link: {id: string; reverses?: string}) => link.id===journal.id &&
        (!journal.reversal || link.reverses===journal.reversal)),"missing or mislinked reference");
  };
  const want = (accrual: number[], cash: number[]) => {
    const expected: Buckets = new Map();
    for (const [i, leg] of profile.legs.entries()) {
      const owner = payroll ? lineIds[i] : invoice;
      add(expected,owner,leg.rule,leg.debitAccount,accrual[i]-(profile.freight??0));
      if (profile.freight) add(expected,owner,leg.rule,"922.000",profile.freight);
      add(expected,owner,leg.rule,leg.creditAccount,-accrual[i]);
      if (payment) {
        add(expected,payment,leg.payment!,"211.100",cash[i]);
        add(expected,payment,leg.payment!,profile.bank!,-cash[i]);
      }
    }
    return amounts(expected);
  };
  exact(ledgerAmounts(originals),want(initial,initial),"initial account/rule amounts");
  for (const owner of owners) journalLinks(owner,originals);

  async function run() {
    const state=initialState(codes,false);
    const attempts: { rule:string; owner:string; result:string }[] = [];
    const errors: { rule:string; owner:string; message:string }[] = [];
    const count=await runAmountAdjustments({
      client:airtable, ledger, amountRules:rules, watches:amountWatches(airtable,ledger,state,rules,true),
      job:{id:"disposable-lifecycle",state,leaseToken:"fixture"} as RunJob,
      runs:{async save(){}} as unknown as RunStore, evaluate, maxRecords:20, deadline:Date.now()+120000,
      recordAttempt(_job, rule, owner, result){attempts.push({rule:rule.code,owner,result});},
      recordError(_state, rule, owner, message){errors.push({rule:rule.code,owner,message});},
      safeAttemptError:e=>String(e), log(){}, runKey:"scheduled:disposable-lifecycle",
    });
    return { count, errors, attempts, posted:state.stats.posted };
  }
  function edit(values: number[], editCash = true) {
    if (payroll) lineIds.forEach((id,i)=>setAmount(id,values[i]));
    else setAmount(invoice,values[0]);
    if (payment && editCash) setAmount(payment,sum(values));
  }
  async function verify(expected: number[], cash = expected, withWriteback = true) {
    const rows=await journals();
    exact(rows.slice(0,originals.length),originals,"original journals changed");
    exact(ledgerAmounts(rows),want(expected,cash),"effective account totals by owner and rule");
    for (const row of rows.slice(originals.length)) {
      const parent=originals.find(original=>original.owner===row.owner && original.rule===row.rule && original.id===row.parent);
      check(parent && !row.reversal,"adjustment points outside its original rule / source");
      exact(row.date,calendar.today,"Chicago posting date");
      exact(sum(row.lines.map(line=>line.cents)),0,"adjustment is not balanced");
      check(row.lines.every(line=>line.invoice.includes(invoice)),"adjustment lost the original invoice reference");
    }
    if(withWriteback) {
      for (const owner of owners) journalLinks(owner,rows);
      exact((await pending()).length,0,"completed source still has pending writeback");
    }
    return rows;
  }
  const appendedSince = async (earlier: Journal[], before: number[], after: number[], cashBefore = before, cashAfter = after) => {
    const expected: Buckets = new Map();
    const parentIds = new Set<string>();
    const expect = (owner: string, rule: string, key: string, left: string, right: string, delta: number) => {
      if (!delta) return;
      const original = originals.find(row=>row.owner===owner && row.rule===rule && row.key===key);
      check(original,"missing exact original fixture group");
      add(expected,original.id,rule,left,delta);
      add(expected,original.id,rule,right,-delta);
    };
    for (const [i, leg] of profile.legs.entries()) {
      expect(payroll ? lineIds[i] : invoice,leg.rule,"",leg.debitAccount,leg.creditAccount,after[i]-before[i]);
      if (payment) {
        const withholding = profile.legs.some(part=>part.payment===leg.payment && part.sourceAccount==="005.004" && part.cents<0);
        expect(payment,leg.payment!,invoice+":"+(withholding?"net-payroll":leg.sourceAccount),"211.100",profile.bank!,
          cashAfter[i]-cashBefore[i]);
      }
    }
    for (const [key] of amounts(expected)) parentIds.add((JSON.parse(key) as string[])[0]);
    const current=await journals();
    const added=current.slice(earlier.length);
    exact(current.slice(0,earlier.length),earlier,"prior journal changed during this edit");
    exact(added.length,parentIds.size,"unexpected changes to unchanged or duplicate groups");
    const actual: Buckets = new Map();
    for (const row of added) for (const line of row.lines) add(actual,row.parent!,row.rule,line.account,line.cents);
    exact(amounts(actual),amounts(expected),"difference linked to the wrong original group");
  };
  async function ok() {
    const result=await run();
    exact(result.errors,[],"unexpected For Review");
    return result;
  }
  async function quiet() {
    const before=await journals();
    exact((await ok()).posted,0,"retry duplicated a journal");
    exact(await journals(),before,"quiet run changed the journal");
  }
  async function inReview(owner: string, message: RegExp) {
    const result=await run();
    exact(result.errors.length,1,"unexpected additional review");
    check(result.errors[0].owner===owner && message.test(result.errors[0].message),"missing expected review: "+JSON.stringify(result.errors));
    check(result.attempts.some(attempt=>attempt.owner===owner && attempt.result==="failed" &&
      originals.some(original=>original.owner===owner && original.rule===attempt.rule)),"review omitted original rule");
  }
  async function reverse(targets: string[]) {
    const before=await journals();
    for (const owner of targets) {
      const request={source:sourceOf(owner),reversalDate:date};
      const reversed=await reverseJournals(sql,request,{transaction:tx});
      exact(reversed.reversedCount,before.filter(row=>row.owner===owner).length,"source-wide reversal did not include all entries");
      const retry=await reverseJournals(sql,request,{transaction:tx});
      exact(retry.reversedCount,0,"explicit reversal was duplicated on retry");
      await ledger.syncLinks(sourceOf(owner).tableId,owner);
    }
    const current=await journals();
    exact(ledgerAmounts(current),ledgerAmounts(before.filter(row=>!targets.includes(row.owner))),"reversal did not net to zero");
    for(const owner of targets) journalLinks(owner,current);
  }

  let changed=[...initial];
  changed[0]+=scenario==="decrease"?-301:scenario==="one cent"?1:735;
  switch(scenario) {
    case "notes only":
      displayName="Edited descriptive label";
      await quiet();
      break;
    case "missing baseline":
      delete fields(primary)[spec(primary).snapshot];
      setAmount(primary,changed[0]);
      exact(isDirty(primary),false,"missing snapshot was mistaken for zero");
      await quiet();
      return;
    case "detect zero": {
      setAmount(primary,0);
      exact(isDirty(primary),true,"real zero edit was not detected");
      const primaryOriginals = originals.filter(row => row.owner === primary);
      exact((await ok()).posted,primaryOriginals.length,"zero did not adjust every original group");
      exact(snapshot(primary),0,"zero writeback did not save a real snapshot");
      const rows = await journals();
      exact(rows.slice(0,originals.length),originals,"zero edit changed the original journal");
      exact(ledgerAmounts(rows),ledgerAmounts(originals.filter(row => row.owner !== primary)),"zero failed to leave other owners intact");
      for (const adjustment of rows.slice(originals.length)) {
        check(primaryOriginals.some(original => original.id === adjustment.parent),"zero adjustment lost its original");
        exact(adjustment.date,calendar.today,"zero adjustment date");
      }
      journalLinks(primary,rows);
      exact((await pending()).length,0,"zero adjustment did not finish writeback");
      await quiet();
      setAmount(primary,initial[0]);
      exact((await ok()).posted,primaryOriginals.length,"restore did not adjust every original group");
      await verify(initial);
      await quiet();
      return;
    }
    case "reverse before editing":
      await reverse([primary]);
      { const reversed=await journals(); setAmount(primary,changed[0]);
        await inReview(primary,/posting status|reversed/i);
        exact(await journals(),reversed,"edit reposted a reversed source"); }
      return;
    case "review date change":
    case "review branch change":
      setAmount(primary,changed[0]);
      if(scenario==="review date change") fields(invoice)[I.date]="2026-01-03";
      else {
        fields(invoice)[I.branch]={name:"Milwaukee"};
        fields(invoice)[I.employeeBranch]=["Milwaukee"];
      }
      await inReview(primary,/mapping|allocations|branch|date/i);
      exact(await journals(),originals,"mixed financial edit changed the ledger");
      return;
    case "payment only goes to review":
      setAmount(payment!,sum(changed));
      await inReview(payment!,/entire amount|withholding/i);
      exact(await journals(),originals,"payment with a bad allocation changed the ledger");
      exact(snapshot(payment!),sum(initial)/100,"invalid cash update advanced its snapshot");
      return;
    case "accrual only":
      edit(changed,false);
      await ok();
      await verify(changed,initial);
      await appendedSince(originals,initial,changed,initial,initial);
      exact(snapshot(payment!),sum(initial)/100,"accrual edit changed the payment snapshot");
      return;
    case "cleared cash review":
      await tx`insert into public.bank_reconciliations
        (account_code,statement_start,statement_end,opening_cents,ending_cents,created_by,finished_at,cleared)
        select l.account_code, e.entry_date,'4099-11-28'::date,0,0,'00000000-0000-0000-0000-000000000001',now(),
          jsonb_build_object(l.id::text,'{}'::jsonb)
        from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
        where e.source_record_id=${payment!} and l.account_code=${profile.bank!} limit 1`;
      edit(changed);
      await inReview(payment!,/reconciled|cleared/i);
      await verify(changed,initial);
      await appendedSince(originals,initial,changed,initial,initial);
      exact(snapshot(payment!),sum(initial)/100,"cleared cash snapshot advanced");
      return;
    case "both groups change": changed[1]-=240; break;
    case "second group only": changed=[...initial]; changed[1]+=501; break;
    case "signed deduction changes": changed=[...initial]; changed[1]-=125; break;
    case "closed period review":
      await tx`update public.accounting_periods set status='closed' where period_month=date_trunc('month',${calendar.today}::date)::date`;
      edit(changed);
      await inReview(primary,/period|closed/i);
      exact(await journals(),originals,"closed adjustment changed the ledger");
      exact(snapshot(primary),initial[0]/100,"closed adjustment advanced the snapshot");
      return;
    default: break;
  }

  edit(changed);
  if (["retry snapshot writeback","restore old amount before retry"].includes(scenario)) {
    failSnapshot=true;
    await inReview(primary,/Simulated snapshot writeback failure/);
    const open=await pending();
    exact(open.map(row=>row.owner),[primary],"committed delta did not retain writeback state");
    exact(snapshot(primary),initial[0]/100,"snapshot incorrectly advanced before writeback");
    const withPending=await verify(changed,changed,false);
    await appendedSince(originals,initial,changed);
    failSnapshot=false;
    const beforeRetry=changed;
    if(scenario==="restore old amount before retry") { changed=[...initial]; edit(changed); }
    await ok();
    await verify(changed);
    await appendedSince(withPending,beforeRetry,changed);
  } else {
    await ok();
    await verify(changed);
    await appendedSince(originals,initial,changed);
  }
  for (const owner of owners) exact(snapshot(owner),sourceAmount(owner),"amount snapshot did not advance");
  if (["second edit","revert to prior amount","reverse after two edits"].includes(scenario)) {
    const earlier=await journals();
    const before=changed;
    changed=scenario==="revert to prior amount" ? [...initial] : changed.map((value,i)=>i===0?value-123:value);
    edit(changed);
    await ok();
    await verify(changed);
    await appendedSince(earlier,before,changed);
  }
  if (scenario==="idempotent nightly retry")
    for (const owner of owners) exact(await post(owner),0,"ordinary posting replay created a duplicate");
  if (["reverse after two edits","explicit repost"].includes(scenario)) {
    const owned=await journals();
    for (const row of [owned.find(journal=>journal.owner===primary && !journal.parent),owned.find(journal=>journal.owner===primary && journal.parent)]) {
      check(row,"missing reversal test target");
      try {
        await tx.savepoint(scope=>reverseJournals(sql,{source:sourceOf(primary),reversalDate:date,journalEntryId:row.id},{transaction:scope}));
        throw new Error("single journal reversal unexpectedly succeeded");
      } catch(error) { check(String(error).includes("Reverse the entire Airtable source"),String(error)); }
    }
    await reverse(owners);
    if (scenario==="explicit repost") {
      exact(await post(primary,crypto.randomUUID()),1,"explicit repost did not create a new cycle");
      exact(ledgerAmounts(await journals()),want(changed,changed),"repost did not restore current amount");
    }
  }
  await quiet();
}
