import assert from "node:assert/strict";
import test from "node:test";
import { linkedInvoiceUrls, reconciliationTotals, statementCents } from "./model.ts";

test("invoice links use verified-shape FIN invoice record IDs without duplicates", () => {
  assert.deepEqual(linkedInvoiceUrls(["recA1234567890123", "recA1234567890123", "https://example.com/invoice"]),
    ["https://airtable.com/app0Q1UMEdUeWl538/tbldQXuqNEp8G5pfs/recA1234567890123"]);
  assert.deepEqual(linkedInvoiceUrls(), []);
});

test("statement balances use exact signed cents", () => {
  assert.equal(statementCents("52740.50"), 5274050);
  assert.equal(statementCents("-728.2"), -72820);
  for (const value of ["", "1.005", "1e2", "Infinity", "1000000000000"]) {
    assert.throws(() => statementCents(value), RangeError);
  }
});

test("only cleared lines contribute to the statement balance", () => {
  const session = { opening_cents: 4825000, ending_cents: 5274050, cleared: {
    deposit: { amount_cents: 515832 },
  }};
  assert.deepEqual(reconciliationTotals(session), { balance: 5340832, difference: 66782, count: 1 });
  session.cleared.tax = { amount_cents: -66782 };
  assert.deepEqual(reconciliationTotals(session), { balance: 5274050, difference: 0, count: 2 });
});
