import test from "node:test";
import assert from "node:assert/strict";
import { postInventoryBill, customerBillEvent } from "./inventory-bill.ts";

const bill = {
  invoiceRecordId: "recINVTEST0000001", eventType: "entry_requested", entryDate: "2026-12-15",
  categories: [{ ruleCode: "EXP-15", postings: [
    { debitAccount: { number: "004.010" }, creditAccount: { number: "211.100" }, amount: "71.35", branch: "Chicago" },
    { debitAccount: { number: "922.000" }, creditAccount: { number: "211.100" }, amount: "8.65", branch: "Overhead" },
  ] }],
};

test("the standard product posting uses the inventory journal after its links are saved", async () => {
  const journal = { journalEntryIds: ["journal"], duplicateCount: 0, postedCount: 1 };
  const post = postInventoryBill("https://inventory.invalid", "test-secret", Date.now() + 90_000, async (_, options) => {
    assert.deepEqual(JSON.parse(options.body), {
      mode: "sync-vendor-bill", recordId: bill.invoiceRecordId, entryDate: bill.entryDate,
      grossCents: 8000, branch: "Chicago", dryRun: false,
    });
    return Response.json({ status: "complete", result: journal });
  });
  assert.deepEqual(await post(bill), journal);
});

test("legacy and unverified sources preserve their existing paths", async () => {
  let calls = 0;
  const post = postInventoryBill("https://inventory.invalid", "test-secret", Date.now() + 90_000,
    async () => ++calls === 1 ? Response.json({ status: "legacy" }) : Response.json({ status: "waiting", reason: "Invoice allocation" }));
  const display = structuredClone(bill);
  display.categories[0].postings[0].debitAccount.number = "006.005";
  assert.equal(await post(display), undefined);
  assert.equal(await post({ ...bill, repostId: "prior" }), undefined);
  assert.equal(calls, 0);
  assert.equal(await post(bill), undefined);
  await assert.rejects(() => post(bill), /Invoice allocation/);
});

test("FIN customer and credit bills use inventory codes without changing the signed lines", () => {
  for (const amount of ["41.20", "-41.20"]) {
    const invoice = structuredClone(bill);
    invoice.categories[0].postings[0].amount = amount;
    const routed = customerBillEvent(invoice);
    assert.equal(routed.eventType, "created");
    assert.equal(routed.categories[0].ruleCode, "STK-04A");
    assert.deepEqual(routed.categories[0].postings, invoice.categories[0].postings);
    assert.equal(invoice.categories[0].ruleCode, "EXP-15");
  }
  const display = structuredClone(bill);
  display.categories[0].postings[0].debitAccount.number = "006.005";
  assert.throws(() => customerBillEvent(display), /Separate ordinary/);
  display.categories[0].postings.pop();
  assert.equal(customerBillEvent(display, false), display);
  assert.equal(customerBillEvent(display), display);
});

test("ordinary bills cannot fall back to display when inventory is disabled", () => {
  assert.throws(() => customerBillEvent(bill, false), /Enable STK-04A/);
  const freight = structuredClone(bill);
  freight.categories[0].postings.shift();
  assert.throws(() => customerBillEvent(freight, false), /Enable STK-04A/);
});
