import assert from "node:assert/strict";
import { test, after } from "node:test";
import postgres from "postgres";
import { postPayment } from "../functions/ledger-payment/ledger.ts";
import { reverseJournals } from "../functions/ledger-reversal/reversal.ts";
import { holdForReview } from "../functions/_shared/period-review.ts";
import {
  changePeriod,
  reviewRequest,
  completeWriteback,
} from "../functions/ledger-periods/service.ts";
const url = process.env.LEDGER_TEST_DATABASE_URL;
if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
  throw Error("Use the disposable database runner.");
const sql = postgres(url, { prepare: false, max: 6, onnotice: () => {} });
const manager = "period-manager@example.test",
  viewer = "period-viewer@example.test";
await sql`insert into public.app_users(email,role,can_manage_periods,can_approve_postings) values (${manager},'finance',true,true),(${viewer},'admin',false,false)`;
const id = (n) => "rec" + String(n).padStart(14, "0");
const event = (n, date = "2097-05-15") => ({
  paymentRecordId: id(n),
  eventType: "sent",
  entryDate: date,
  categories: [
    {
      ruleCode: "PAY-09",
      transactionType: "Period test",
      postings: [
        {
          debitAccount: { number: "211.100" },
          creditAccount: { number: "112.100" },
          amount: "12.34",
        },
      ],
    },
  ],
});
const month = "2097-05-01";
await sql`insert into public.accounting_periods(period_month,status) values (${month},'closed') on conflict(period_month) do update set status='closed'`;

test("closed-period journals are visible in the ledger but excluded from reports until approved on the same ID", async () => {
  const e = event(9701);
  const a = await postPayment(sql, e);
  assert.equal(a.status, "pending_review");
  e.categories[0].display = { vendorNames: ["Vendor now available"] };
  const b = await postPayment(sql, e);
  assert.equal(a.requestId, b.requestId);
  assert.deepEqual(a.journalEntryIds, b.journalEntryIds);
  assert.equal(a.journalEntryIds.length, 1);
  const check = async (status) => {
    const [header] = await sql`select status from public.journal_entries where id=${a.journalEntryIds[0]}::uuid`;
    assert.equal(header.status, status);
    const ledger = await sql`select entry_id,status from public.filter_ledger('2097-05-15','2097-05-15',p_include_pending=>true)`;
    assert.equal(ledger.length, 2);
    assert(ledger.every(row => row.entry_id === a.journalEntryIds[0] && row.status === status));
    const [counts] = await sql`select
      public.count_ledger('2097-05-15','2097-05-15',p_include_pending=>true) as inclusive,
      public.count_ledger('2097-05-15','2097-05-15',p_query=>'Period test',p_include_pending=>true) as searched,
      public.count_ledger('2097-05-15','2097-05-15') as report`;
    assert.equal(Number(counts.inclusive), 2);
    assert.equal(Number(counts.searched), 2);
    assert.equal(Number(counts.report), status === "posted" ? 2 : 0);
    const [total] = await sql`select total_debit from public.get_trial_balance('2097-05-15','2097-05-15') where account_number='211.100'`;
    assert.equal(Number(total.total_debit), status === "posted" ? 12.34 : 0);
    const [batch] = await sql`select accounts from public.get_trial_balances(array['2097-05-15'::date],array['2097-05-15'::date])`;
    assert.equal(Number(batch.accounts.find(account => account.account_number === "211.100").total_debit), Number(total.total_debit));
  };
  await check("pending");
  await changePeriod(sql, manager, "open", month, "Review late entries");
  const c = await postPayment(sql, e);
  assert.equal(c.status, "pending_review");
  assert.equal(c.requestId, a.requestId);
  await check("pending");
  const approved = await reviewRequest(
    sql,
    manager,
    a.requestId,
    "approve",
    "Reviewed source and accounts",
  );
  assert.deepEqual(approved.journalEntryIds, a.journalEntryIds);
  await check("posted");
  const retry = await reviewRequest(
    sql,
    manager,
    a.requestId,
    "approve",
    "Retry approval",
  );
  assert.equal(retry.duplicate, true);
  assert.deepEqual(approved.journalEntryIds, retry.journalEntryIds);
  assert.equal((await postPayment(sql, e)).duplicateCount, 1);
});

test("one exception posts while closed; other requests and period status stay unchanged", async () => {
  await changePeriod(
    sql,
    manager,
    "close",
    month,
    "Closing after review",
    true,
  );
  const a = await postPayment(sql, event(9702));
  const b = await postPayment(sql, event(9703));
  await reviewRequest(
    sql,
    manager,
    a.requestId,
    "approve",
    "Approved individual exception",
  );
  const [p] =
    await sql`select status from public.accounting_periods where period_month=${month}`;
  assert.equal(p.status, "closed");
  const [q] =
    await sql`select status from public.ledger_posting_requests where id=${b.requestId}`;
  assert.equal(q.status, "pending");
  const rows =
    await sql`select * from public.journal_entries where posting_request_id=${a.requestId}`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source_date.toISOString().slice(0, 10), "2097-05-15");
  await reviewRequest(sql, manager, b.requestId, "reject", "Wrong source");
  assert.equal((await postPayment(sql, event(9703))).status, "rejected");
});

test("permissions require the boolean even for admins; the user cannot self-enable it", async () => {
  await assert.rejects(
    () => changePeriod(sql, viewer, "open", month, "Unauthorized"),
    (e) => e.code === "42501",
  );
  const r = await postPayment(sql, event(9704));
  await assert.rejects(
    () => reviewRequest(sql, viewer, r.requestId, "approve", "Unauthorized"),
    (e) => e.code === "42501",
  );
  await assert.rejects(() =>
    sql.begin(async (tx) => {
      await tx`set local role authenticated`;
      await tx`select set_config('request.jwt.claims',${JSON.stringify({ email: viewer, role: "authenticated" })},true)`;
      await tx`update public.app_users set can_manage_periods=true where email=${viewer}`;
    }),
  );
});

test("changed packets need fresh review and supersede old pending packets", async () => {
  const e = event(9705);
  const a = await postPayment(sql, e);
  e.categories[0].postings[0].amount = "14.00";
  const b = await postPayment(sql, e);
  assert.notEqual(a.requestId, b.requestId);
  await assert.rejects(
    () => reviewRequest(sql, manager, a.requestId, "approve", "Old request"),
    /no longer/,
  );
  await reviewRequest(
    sql,
    manager,
    b.requestId,
    "approve",
    "Updated amount reviewed",
  );
});

test("independent rules on one closed-period source remain independently approvable", async () => {
  const e = event(9714);
  const options = { allowAdditionalCategories: true };
  const a = await postPayment(sql, e, options);
  const b = await postPayment(sql, {...e, categories: [{...e.categories[0], ruleCode: "PAY-08"}]}, options);
  const [first, second] = await Promise.all([a, b].map(held =>
    reviewRequest(sql, manager, held.requestId, "approve", "Reviewed independently")));
  assert.deepEqual(first.journalEntryIds, a.journalEntryIds);
  assert.deepEqual(second.journalEntryIds, b.journalEntryIds);
});

test("closed-period reversal waits for review, posts once and preserves original targets", async () => {
  const e = event(9706, "2097-06-15");
  await changePeriod(sql, manager, "open", "2097-06-01", "Open June");
  await postPayment(sql, e);
  const req = {
    source: { tableId: "tblR61NG9i0giid28", recordId: e.paymentRecordId },
    journalEntryIds: [],
    reversalDate: "2097-05-20",
  };
  const held = await reverseJournals(sql, req);
  assert.equal(held.status, "pending_review");
  const [pending] = await sql`select status from public.journal_entries where id=${held.reversalJournalEntryIds[0]}::uuid`;
  assert.equal(pending.status, "pending");
  const approved = await reviewRequest(sql, manager, held.requestId, "approve", "Reversal exception reviewed");
  assert.deepEqual(approved.journalEntryIds, held.reversalJournalEntryIds);
  const retry = await reverseJournals(sql, req);
  assert.equal(retry.reversedCount, 0);
  assert.equal(retry.duplicateCount, 1);
});

test("missing periods queue instead of implicitly opening, and close history is append-only", async () => {
  const r = await postPayment(sql, event(9707, "2197-05-15"));
  assert.equal(r.status, "pending_review");
  await changePeriod(sql, manager, "open", "2197-05-01", "Explicit opening");
  assert.equal(
    (await postPayment(sql, event(9707, "2197-05-15"))).status,
    "pending_review",
  );
  await assert.rejects(
    () =>
      changePeriod(sql, manager, "close", "2197-05-01", "Pending unresolved"),
    /Resolve the pending/,
  );
  await changePeriod(
    sql,
    manager,
    "close",
    "2197-05-01",
    "Explicitly deferred",
    true,
  );
  await assert.rejects(
    () =>
      sql`update public.ledger_period_history set reason='rewrite' where period_month='2197-05-01'`,
    /append-only/,
  );
  await assert.rejects(
    () =>
      sql`delete from public.ledger_period_history where period_month='2197-05-01'`,
    /append-only/,
  );
});

test("approval rollback cannot leak a closed-period bypass or an approved status", async () => {
  const r = await postPayment(sql, event(9708));
  await sql`update public.accounts set is_postable=false where code='211.100'`;
  try {
    await assert.rejects(() =>
      reviewRequest(
        sql,
        manager,
        r.requestId,
        "approve",
        "Account became blocked",
      ),
    );
  } finally {
    await sql`update public.accounts set is_postable=true where code='211.100'`;
  }
  const [request] =
    await sql`select status from public.ledger_posting_requests where id=${r.requestId}`;
  assert.equal(request.status, "pending");
  assert.equal(
    (
      await sql`select id from public.journal_entries where posting_request_id=${r.requestId} and status='pending'`
    ).length,
    1,
  );
});

test("concurrent approvals create one journal; concurrent close/post never loses a request", async () => {
  const r = await postPayment(sql, event(9709));
  const both = await Promise.all([
    reviewRequest(sql, manager, r.requestId, "approve", "A"),
    reviewRequest(sql, manager, r.requestId, "approve", "B"),
  ]);
  assert.equal(both.filter((x) => x.duplicate).length, 1);
  assert.equal(
    (
      await sql`select id from public.journal_entries where posting_request_id=${r.requestId}`
    ).length,
    1,
  );
  const m = "2197-07-01";
  await changePeriod(sql, manager, "open", m, "Race test");
  const e = event(9710, "2197-07-10");
  const [, posted] = await Promise.all([
    changePeriod(sql, manager, "close", m, "Race close", true),
    postPayment(sql, e),
  ]);
  assert.ok(posted.status === "pending_review" || posted.postedCount === 1);
  const [p] =
    await sql`select status from public.accounting_periods where period_month=${m}`;
  assert.equal(p.status, "closed");
  assert.equal(
    (await postPayment(sql, event(9711, "2197-07-11"))).status,
    "pending_review",
  );
});

test("writeback failures are repairable without creating more journals", async () => {
  const r = await postPayment(sql, event(9712));
  const approved = await reviewRequest(
    sql,
    manager,
    r.requestId,
    "approve",
    "Writeback test",
  );
  const result = await completeWriteback(
    sql,
    approved,
    "test",
    async () => new Response("denied", { status: 403 }),
  );
  assert.equal(result.writebackPending, true);
  const retried = await reviewRequest(
    sql,
    manager,
    r.requestId,
    "approve",
    "Repair only",
  );
  assert.equal(retried.duplicate, true);
  assert.equal(
    (
      await sql`select id from public.journal_entries where posting_request_id=${r.requestId}`
    ).length,
    1,
  );
});
test("direct/manual posting cannot bypass a pending review after reopening",async()=>{
 const e=event(9713,"2197-08-15");const held=await postPayment(sql,e);
 await changePeriod(sql,manager,"open","2197-08-01","Review pending entry");
 await assert.rejects(()=>sql.begin(async tx=>{
   const [entry]=await tx`insert into public.journal_entries(entry_date,source_system,source_table,source_record_id,source_event_type,rule_code,description,source_entry_key)
     values ('2197-08-15','airtable','tblR61NG9i0giid28',${e.paymentRecordId},'sent','PAY-09','Manual bypass attempt','different key') returning id`;
   await tx`insert into public.journal_lines(entry_id,line_no,account_code,debit,credit) values (${entry.id},1,'211.100',12.34,0),(${entry.id},2,'112.100',0,12.34)`;
   await tx`update public.journal_entries set status='posted' where id=${entry.id}`;
 }),/explicit review/);
 await reviewRequest(sql,manager,held.requestId,"approve","Approved through review service");
});
after(() => sql.end({ timeout: 2 }));

test("moving a pending posting preserves its journal and source date, records both dates, and permits replay", async () => {
  const source = event(9790, "2197-09-12");
  source.sourceDate = "2197-09-10";
  await changePeriod(sql, manager, "close", "2197-09-01", "Close original");
  await changePeriod(sql, manager, "open", "2197-10-01", "Open destination");
  const held = await postPayment(sql, source);
  assert.equal(held.status, "pending_review");
  await assert.rejects(() => reviewRequest(sql, manager, held.requestId, "approve", "Invalid date", "2197-02-30"), /valid posting date/);
  const approved = await reviewRequest(sql, manager, held.requestId, "approve", "Move to open month", "2197-10-05");
  assert.deepEqual(approved.journalEntryIds, held.journalEntryIds);
  assert.equal(approved.postingDate, "2197-10-05");
  const [saved] = await sql`select e.entry_date::text,e.source_date::text,r.accounting_date::text,r.approved_entry_date::text
    from public.journal_entries e join public.ledger_posting_requests r on e.posting_request_id=r.id
    where e.id=${held.journalEntryIds[0]}::uuid and e.status='posted'`;
  assert.deepEqual(saved, {entry_date:"2197-10-05",source_date:"2197-09-10",accounting_date:"2197-09-12",approved_entry_date:"2197-10-05"});
  const [history] = await sql`select details from public.ledger_period_history where request_id=${held.requestId}::uuid and action='request_approved'`;
  assert.equal(history.details.originalAccountingDate, "2197-09-12");
  assert.equal(history.details.postingDate, "2197-10-05");
  const [counts] = await sql`select public.count_ledger('2197-09-12','2197-09-12')::int as original,
    public.count_ledger('2197-10-05','2197-10-05')::int as destination`;
  assert.deepEqual(counts,{original:0,destination:2});
  assert.equal((await postPayment(sql, source)).duplicateCount, 1);
  assert.equal((await reviewRequest(sql, manager, held.requestId, "approve", "Retry", "2197-10-05")).duplicate, true);
  await assert.rejects(() => reviewRequest(sql, manager, held.requestId, "approve", "Different retry", "2197-10-06"), /already posted on a different date/);
});

test("moving a pending reversal preserves its journal and deduplicates a retry from Airtable", async () => {
  const e = event(9791, "2197-10-09");
  await postPayment(sql, e);
  const request = {
    source: {tableId:"tblR61NG9i0giid28",recordId:e.paymentRecordId},
    reversalDate:"2197-09-22",
  };
  const held = await reverseJournals(sql, request);
  assert.equal(held.status, "pending_review");
  const approved = await reviewRequest(sql, manager, held.requestId, "approve", "Move reversal", "2197-10-12");
  assert.deepEqual(approved.journalEntryIds, held.reversalJournalEntryIds);
  const retry = await reverseJournals(sql, request);
  assert.equal(retry.duplicateCount, 1);
  assert.deepEqual(retry.reversalJournalEntryIds, approved.journalEntryIds);
});


test("a legacy pending request without saved journals can post on an open date", async () => {
  const e = event(9792, "2197-09-18");
  const held = await sql.begin(tx => holdForReview(tx, {
    kind: "posting", source: {tableId:"tblR61NG9i0giid28",recordId:e.paymentRecordId},
    eventType: e.eventType, date: e.entryDate, payload: e,
  }));
  assert.deepEqual(held.journalIds, []);
  const approved = await reviewRequest(sql, manager, held.requestId, "approve", "Legacy review", "2197-10-15");
  const [row] = await sql`select entry_date::text,source_date::text from public.journal_entries where id=${approved.journalEntryIds[0]}::uuid`;
  assert.deepEqual(row,{entry_date:"2197-10-15",source_date:"2197-09-18"});
  assert.equal((await postPayment(sql, e)).duplicateCount, 1);
});

test("only an approver can post into a closed or unconfigured month without opening it", async () => {
  const other = "close-only@example.test";
  await sql`insert into public.app_users(email,role,can_manage_periods) values (${other},'finance',true)`;
  await changePeriod(sql, manager, "close", "2196-06-01", "Lock source");
  await changePeriod(sql, manager, "close", "2196-07-01", "Lock destination");
  for (const [n,date] of [[9781,"2196-06-11"],[9782,"2196-07-12"],[9783,"2297-02-01"]]) {
    const held = await postPayment(sql,event(n,"2196-06-03"));
    for (const choice of [undefined,date])
      await assert.rejects(reviewRequest(sql,other,held.requestId,"approve","No permission",choice),e=>e.code==="42501");
    const result = await reviewRequest(sql,manager,held.requestId,"approve","Reviewed",date);
    assert.deepEqual(result.journalEntryIds,held.journalEntryIds);
    const [saved]=await sql`select entry_date::text,period_month::text,status from journal_entries where id=${held.journalEntryIds[0]}::uuid`;
    assert.deepEqual(saved,{entry_date:date,period_month:date.slice(0,7)+"-01",status:"posted"});
    const periods=await sql`select status from accounting_periods where period_month=${saved.period_month}::date`;
    assert.equal(periods[0]?.status,n===9783?undefined:"closed");
  }
});

import { planStockCount } from "../functions/ledger-inventory/count-adjustments.ts";
import { stageStockCount } from "../functions/ledger-inventory/count-review.ts";

test("inventory shortages and overages always enter For Review on one stable journal", async () => {
  await sql`update public.ledger_rules set enabled=true where rule_code in ('STK-12A','STK-12B')`;
  await sql`update public.accounting_periods set status='closed' where period_month='2096-02-01'`;
  let n = 896000;
  for (const adjustedOn of ["2096-01-15", "2096-02-15"]) {
    for (const context of ["Shortage", "Overage"]) {
      const input = { id: id(++n), item: id(896100), adjustedOn, context, quantity: 2, unitCost: 5, lineSource: "Inventory Adjustment" };
      const stage = (data = input) => sql.begin(async tx => {
        await tx`set local role service_role`;
        return stageStockCount(sql, tx, planStockCount(data));
      });
      const first = await stage();
      assert.equal(first.status, "pending_review");
      assert.equal(first.journalEntryIds.length, 1);
      assert.deepEqual(await stage(), first);
      await assert.rejects(stage({...input, quantity: 3}), /already has a journal/);
      const check = async status => {
        const rows = await sql`select id,status,rule_code from public.journal_entries where source_record_id=${input.id}`;
        assert.deepEqual([...rows], [{ id: first.journalEntryIds[0], status, rule_code: context === "Shortage" ? "STK-12A" : "STK-12B" }]);
      };
      await check("pending");
      const approve = adjustedOn === "2096-01-15";
      await reviewRequest(sql, manager, first.requestId, approve ? "approve" : "reject", "Checked warehouse count");
      await check(approve ? "posted" : "rejected");
      const retry = await stage();
      assert.equal(retry.status, approve ? "duplicate" : "rejected");
      assert.deepEqual(retry.journalEntryIds, first.journalEntryIds);
    }
  }
});
