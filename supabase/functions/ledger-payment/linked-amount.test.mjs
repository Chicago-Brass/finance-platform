import assert from "node:assert/strict";
import test from "node:test";
import { adjustSourceAmount, postPayment } from "./ledger.ts";

const invoice = { tableId: "tbldQXuqNEp8G5pfs", recordId: "rec00000000000101" };
const payment = { tableId: "tblR61NG9i0giid28", recordId: "rec00000000000102" };
const today = "2026-12-09";
const bill = {
  source: invoice, entryDate: "2026-11-30", eventType: "entry_requested",
  categories: [{ ruleCode: "EXP-33", transactionType: "Sales tax bill", postings: [{
    debitAccount: { number: "212.100" }, creditAccount: { number: "211.100" },
    amount: "95.00", invoiceRecordId: invoice.recordId,
  }] }],
};
const original = {
  id: "original", status: "posted", rule_code: "EXP-33", source_table: invoice.tableId,
  source_record_id: invoice.recordId, source_system: "airtable", source_entry_key: "",
  source_event_type: bill.eventType, source_date: bill.entryDate, entry_date: bill.entryDate,
  transaction_type: "Sales tax bill", posting_cycle: null,
};
const context = {
  invoice_ref: [invoice.recordId], branch: null, offset_account_code: null, vendor_ref: [],
  customer_ref: [], order_ref: [], po_ref: [], employee_ref: [], state_ref: [], state_code: null,
  airtable_record_id: null, airtable_record_ids: [],
};

test("a future payment without a ledger journal allows only the bill difference", async () => {
  for (const [date, hasJournal, expected] of [
    ["2026-12-18", false, true], [today, false, false],
    ["2026-12-08", false, false], ["2026-12-18", true, false],
  ]) {
    const locks = [], writes = [];
    const tx = (parts, ...values) => {
      if (!("raw" in parts)) return parts;
      const query = parts.join("?");
      if (query.includes("pg_advisory_xact_lock")) locks.push(values[0]);
      if (query.includes("as unposted")) {
        assert(locks.some(key => key.includes(payment.recordId)));
        assert(query.includes("not exists (select 1 from public.journal_entries"));
        assert.equal(values[0], date);
        return [{ unposted: date > today && !hasJournal }];
      }
      if (query.includes("current_airtable_journals")) return [original];
      if (query.includes("from public.accounts")) return ["211.100", "212.100"].map(code => ({ code, is_postable: true }));
      if (query.includes("where entry_id=any")) return [
        { ...context, entry_id: original.id, account_code: "212.100", debit: "100.00", credit: "0.00" },
        { ...context, entry_id: original.id, account_code: "211.100", debit: "0.00", credit: "100.00" },
      ];
      if (query.includes("clock_timestamp()")) return [{ date: today }];
      if (query.includes("insert into public.journal_entries")) {
        assert.equal(values[11], invoice.recordId);
        return [{ id: "difference" }];
      }
      if (query.includes("insert into public.journal_lines")) writes.push(...values[0]);
      return [];
    };
    const db = { begin: action => action(tx) };
    const attempt = adjustSourceAmount(db, invoice, [], [bill], {
      postedRules: ["EXP-33"], snapshotAmount: "100.00", writebackAmount: "95.00",
      paymentChecks: [{ source: payment, date, amount: "95.00", events: [] }],
    });
    if (!expected) {
      await assert.rejects(attempt, /linked payment has no complete posting calculation/);
      assert.equal(writes.length, 0);
      continue;
    }
    assert.equal(await attempt, 1);
    assert.deepEqual(writes.map(({ account_code, debit, credit }) => [account_code, debit, credit]), [
      ["212.100", "0.00", "5.00"], ["211.100", "5.00", "0.00"],
    ]);
  }
});

test("a reclassified sales-tax bill changes only the new expense and regular AP when its amount changes", async () => {
  const adjustment = {
    ...original, id: "state-tax-reclass", adjusts_entry_id: original.id,
    source_entry_key: "amount-adjustment:original:expense-reclass:original:212.100",
  };
  const request = { ...bill, categories: bill.categories.map(category => ({
    ...category, postings: category.postings.map(posting => ({ ...posting, debitAccount: { number: "007.008" } })),
  })) };
  const item = (entry_id, account_code, offset_account_code, debit, credit) =>
    ({ ...context, entry_id, account_code, offset_account_code, debit, credit });
  const writes = [];
  const tx = (parts, ...values) => {
    if (!("raw" in parts)) return parts;
    const query = parts.join("?");
    if (query.includes("current_airtable_journals")) return [original, adjustment];
    if (query.includes("from public.accounts")) return ["211.100", "212.100", "007.008"].map(code => ({ code, is_postable: true }));
    if (query.includes("where entry_id=any")) return [
      item(original.id, "212.100", "211.100", "100.00", "0.00"),
      item(original.id, "211.100", "212.100", "0.00", "100.00"),
      item(adjustment.id, "212.100", "007.008", "0.00", "100.00"),
      item(adjustment.id, "007.008", "212.100", "100.00", "0.00"),
    ];
    if (query.includes("clock_timestamp()")) return [{ date: today }];
    if (query.includes("insert into public.journal_entries")) return [{ id: "difference" }];
    if (query.includes("insert into public.journal_lines")) writes.push(...values[0]);
    return [];
  };
  assert.equal(await adjustSourceAmount({ begin: action => action(tx) }, invoice, [], [request], {
    postedRules: ["EXP-33"], snapshotAmount: "100.00", writebackAmount: "95.00",
  }), 1);
  assert.deepEqual(writes.map(({ account_code, debit, credit }) => [account_code, debit, credit]), [
    ["007.008", "0.00", "5.00"], ["211.100", "5.00", "0.00"],
  ]);
});

test("a directly expensed historical payroll payment replays and keeps its expense account", async () => {
  const event = {
    source: payment, paymentRecordId: payment.recordId, entryDate: "2026-12-15", eventType: "sent",
    categories: [{ ruleCode: "EXP-23", transactionType: "Offshore bonus payment", postings: [{
      debitAccount: { number: "241.300" }, creditAccount: { number: "112.300" },
      amount: "100.00", invoiceRecordId: invoice.recordId,
    }] }],
  };
  const posted = {
    ...original, id: "payroll", rule_code: "EXP-23", source_table: payment.tableId,
    source_record_id: payment.recordId, source_event_type: event.eventType,
    source_date: event.entryDate, entry_date: event.entryDate, transaction_type: event.categories[0].transactionType,
    notes: null, external_ref: null,
  };
  const lines = [
    { ...context, entry_id: posted.id, account_code: "005.103", debit: "100.00", credit: "0.00" },
    { ...context, entry_id: posted.id, account_code: "112.300", debit: "0.00", credit: "100.00" },
  ].map(line => ({ ...line, notes: null, audit_link: null }));
  const writes = [];
  const tx = (parts, ...values) => {
    if (!("raw" in parts)) return parts;
    const query = parts.join("?");
    if (query.includes("current_airtable_journals") || query.includes("ledger_posting_requests r on")) return [posted];
    if (query.includes("from public.ledger_rules")) return [{ rule_code: "EXP-23", enabled: true }];
    if (query.includes("from public.accounts")) return ["005.103", "112.300", "241.300"].map(code => ({ code, is_postable: true, is_bank: code === "112.300" }));
    if (query.includes("from public.journal_lines where entry_id") ||
        query.includes("from public.journal_lines") && query.includes("where entry_id=any")) return lines;
    if (query.includes("clock_timestamp()")) return [{ date: "2026-12-17" }];
    if (query.includes("insert into public.journal_entries")) return [{ id: "difference" }];
    if (query.includes("insert into public.journal_lines")) writes.push(...values[0]);
    return [];
  };
  const db = { begin: action => action(tx) };
  assert.equal((await postPayment(db, event)).duplicateCount, 1);
  assert.equal(writes.length, 0);

  const revised = structuredClone(event);
  revised.categories[0].postings[0].amount = "95.00";
  assert.equal(await adjustSourceAmount(db, payment, [], [revised], {
    postedRules: ["EXP-23"], snapshotAmount: "100.00", writebackAmount: "95.00",
  }), 1);
  assert.deepEqual(writes.map(({ account_code, debit, credit }) => [account_code, debit, credit]), [
    ["005.103", "0.00", "5.00"], ["112.300", "5.00", "0.00"],
  ]);
});
