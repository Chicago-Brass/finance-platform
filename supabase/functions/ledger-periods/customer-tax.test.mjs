import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewRequest } from './service.ts';

test('pending customer approvals cannot promote an old direct sales tax allocation', async () => {
  for (const [rule_code,account_code] of [['INV-12','212.100'],['INV-14','212.200'],['INV-15','212.300'],['INV-14','212.900']]) {
    const tx = strings => {
      const sql = strings.join('?');
      if (sql.includes('from public.app_users')) return [{can_approve_postings:true}];
      if (sql.includes('select source_table')) return [{source_table:'tbldQXuqNEp8G5pfs',source_record_id:'rec00000000000001',accounting_date:'2026-11-19'}];
      if (sql.includes('as reviewed_posting_date')) return [{
        status:'pending',kind:'posting',journal_ids:['journal'],
        payload:rule_code==='INV-14'?{shippingRecordId:'rec00000000000001'}:{invoiceRecordId:'rec00000000000001'}
      }];
      if (sql.includes('select distinct e.rule_code')) return [{rule_code,account_code}];
      if (sql.includes('update public.journal_entries')) throw Error('Unexpected approval');
      return [];
    };
    await assert.rejects(reviewRequest({begin:fn=>fn(tx)},'manager@example.invalid','0'.repeat(36),'approve','test'),/Customer invoices defer tax/);
  }
});
