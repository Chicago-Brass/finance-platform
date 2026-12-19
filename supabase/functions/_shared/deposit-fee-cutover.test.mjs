import assert from "node:assert/strict";
import test from "node:test";
import { subtractPrepostedFees } from "./deposit-fee-cutover.ts";

const pair = (number, amount) => ({ debitAccount: { number: "221.100" }, creditAccount: { number }, amount });
test("2026 cutover removes only already released fee cents from a shipment", () => {
  const product = pair("004.001", "288.00");
  const values = [product, pair("004.002", "10.50"), pair("004.003", "24.05")];
  assert.deepEqual(subtractPrepostedFees(values, 1050n, 1500n), [product, pair("004.003", "9.05")]);
  assert.deepEqual(subtractPrepostedFees(values, 1050n, 2405n), [product]);
  assert.deepEqual(subtractPrepostedFees([product], 1050n, 2405n), [product]);
  assert.throws(() => subtractPrepostedFees(values, 1051n, 0n), /smaller/);
});
