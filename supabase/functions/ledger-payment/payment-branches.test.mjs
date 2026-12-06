import test from 'node:test';
import assert from 'node:assert/strict';
import { keepsProductPaymentBranches } from './payment-branches.ts';

const payable = (branch, invoice_ref) => ({ account_code: '211.100', branch, invoice_ref });

test('an amount edit cannot move a historically unassigned vendor bill to a different branch', () => {
  const prior = [payable(null, ['invoice-a', 'invoice-b'])];
  assert.equal(keepsProductPaymentBranches(prior, [payable('Chicago', ['invoice-a']), payable('Milwaukee', ['invoice-b'])]), false);
  assert.equal(keepsProductPaymentBranches(prior, [payable(null, ['invoice-a'])]), true);
});

test('branch allocations can retain the same invoice coverage across cent changes and zero restoration', () => {
  const original = [payable('Chicago', ['invoice-a', 'invoice-b']), payable('Milwaukee', ['invoice-c'])];
  const zeroDeltas = original.map(line => ({ ...line }));
  const historical = [...original, ...zeroDeltas];
  assert.equal(keepsProductPaymentBranches(historical, []), true);
  assert.equal(keepsProductPaymentBranches(historical, original), true);
  assert.equal(keepsProductPaymentBranches(historical, [payable('Chicago', ['invoice-b'])]), true);
  assert.equal(keepsProductPaymentBranches(historical, [payable('Chicago', ['invoice-c'])]), false);
  assert.equal(keepsProductPaymentBranches(historical, [payable('Chicago', ['another-invoice'])]), false);
});
