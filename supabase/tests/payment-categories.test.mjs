import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import postgres from 'postgres';
import {fixture} from '../functions/ledger-daily/categories/payment-fixture.mjs';
import {paymentWorkerFields as F} from '../functions/ledger-daily/definitions.ts';
import {PAYMENT_CATEGORIES} from '../functions/ledger-daily/rules/payments.ts';
import {CHART} from '../functions/ledger-daily/rules/chart.ts';
import {postPayment} from '../functions/ledger-payment/ledger.ts';
import {reverseJournals} from '../functions/ledger-reversal/reversal.ts';
const url=process.env.LEDGER_TEST_DATABASE_URL;
if(!url||!['127.0.0.1','localhost'].includes(new URL(url).hostname))throw Error('Use the disposable ledger test runner.');
const sql=postgres(url,{prepare:false,max:1,onnotice(){}});after(()=>sql.end());
const {INVOICE_FIELDS:I,PAYMENT_FIELDS:P,LINE_FIELDS:L,TABLES:T}=F;
const links=(...ids)=>ids.map(id=>({id,name:id}));
const changes={
 'PAY-28':f=>{f.invoice.fields[I.type]={name:'AR'};f.invoice.fields[I.creditsApplied]=-20;f.invoice.fields[I.sourceCredits]=links('credit');f.put(T.invoices,'credit',{[I.type]:{name:'AR'},[I.vendorTypeAR]:{name:'AR - Refund/Credit'},[I.application]:{name:'Credit to Another Order'},[I.clients]:links('client'),[I.transactions]:links('transaction'),[I.transactionBranch]:['Chicago'],[I.originalCreditPayment]:links('origin')});},
 'PAY-29':f=>{f.invoice.fields[I.originalCreditPayment]=links('origin');f.invoice.fields[I.branch]={name:'Milwaukee'};f.invoice.fields[I.type]={name:'AR'};f.invoice.fields[I.vendorTypeAR]={name:'AR - Refund/Credit'};f.invoice.fields[I.application]={name:'Cash Refund'};},
 'PAY-08':f=>{f.payment.fields.fldJlmVZzUf5tuz0m='AP - Product';f.invoice.fields[I.vendorTypeAP]={name:'AP - Product'};f.payment.fields[P.accounts]=links(f.account('231.101'));},
 'PAY-09':f=>{f.payment.fields[P.invoices]=[];f.payment.fields[P.miniPayments]=links('mini');f.put(T.payments,'mini',{[P.amount]:f.payment.fields[P.amount],[P.invoices]:links('invoice'),[P.accounts]:links(f.account('231.102'))});f.payment.fields[P.recordType]={name:'CC Batch Payment'};},
 'PAY-10':f=>{f.line.fields[L.discountStatus]={name:'Applied'};f.line.fields[L.amount]=-3;f.invoice.fields[I.vendorTypeAP]={name:'AP - Product'};f.payment.fields[P.amount]=97;f.invoice.fields[I.amount]=97;f.invoice.fields[I.discountTotal]=-3;f.line.fields[L.type]={name:'Discount'};},
 'PAY-11':f=>{f.payment.fields[P.amount]=0;f.payment.fields[P.accounts]=[];f.invoice.fields[I.creditsApplied]=-10.01;f.invoice.fields[I.sourceCredits]=links('credit');f.put(T.invoices,'credit',{[I.type]:{name:'AP'},[I.vendorTypeAP]:{name:'AP - Credit'},[I.application]:{name:'Credit to Another Order'},[I.creditAvailable]:-10.01});},
 'PAY-12':f=>{f.payment.fields[P.recordType]={name:'Return Payment'};},
 'PAY-30':f=>{f.payment.fields[P.recordType]={name:'Repayment'};},
 'PAY-13':f=>{f.invoice.fields[I.vendorTypeAP]={name:'AP - Refund'};},
 'PAY-20':f=>{f.invoice.fields[I.vendorTypeAP]={name:'AP - Expenses (Non-Sales Tax)'};f.invoice.fields[I.accounts]=links(f.account('316.100'));},
 'PAY-21':f=>{f.invoice.fields[I.type]={name:'AR'};f.invoice.fields[I.accounts]=links(f.account('311.200'));},
 'PAY-23':f=>{f.invoice.fields[I.type]={name:'AR'};f.invoice.fields[I.accounts]=links(f.account('004.004'));},
 'PAY-32':()=>{},'PAY-24':()=>{},
 'PAY-27':f=>{f.invoice.fields[I.type]={name:'AR'};f.invoice.fields[I.accounts]=links(f.account('010.001'));f.payment.fields[P.accounts]=links(f.account('231.101'));f.payment.fields[P.amount]=500;},
};
for(const [code,change]of Object.entries(changes))test('current category posts once and reverses its stored signed pairs: '+code,async()=>{
 const f=fixture();change(f);let event=await f.evaluate(code);assert(event);
 const owner=event.source.recordId,id='rec'+String(7000+Number(code.slice(4))).padStart(14,'0');
 event=JSON.parse(JSON.stringify(event,(_k,v)=>v===owner?id:v));
 if(code==='PAY-28'||code==='PAY-29'){
  const origin='rec'+String(7800+Number(code.slice(4))).padStart(14,'0');
  event.customerSettlement.credit.originId=origin;
  await postPayment(sql,{paymentRecordId:origin,eventType:'sent',entryDate:'2026-11-01',categories:[{ruleCode:'PAY-03',transactionType:'Customer overpayment',postings:[{debitAccount:{number:'112.100'},creditAccount:{number:'221.300'},amount:'1000.00'}]}]});
  if(code==='PAY-28') await postPayment(sql,{invoiceRecordId:id,eventType:'entry_requested',entryDate:'2026-11-01',categories:[{ruleCode:'INV-15',transactionType:'Open AR',postings:[{debitAccount:{number:'121.100'},creditAccount:{number:'004.001'},amount:'1000.00',invoiceRecordId:id}]}]});
 }
 const first=await postPayment(sql,event,{allowAdditionalCategories:true});assert.equal(first.postedCount,event.categories.length);
 if(code==='PAY-27'){
  assert.equal(event.source.tableId,T.payments);assert.equal(event.paymentRecordId,id);assert.equal(event.invoiceRecordId,undefined);
  const [stored]=await sql`select source_table,source_record_id from public.journal_entries where source_record_id=${id}`;
  assert.equal(stored.source_table,T.payments);assert.equal(stored.source_record_id,id);
 }
 const second=await postPayment(sql,event,{allowAdditionalCategories:true});assert.equal(second.postedCount,0);assert.equal(second.duplicateCount,event.categories.length);
 const original=await sql`select l.* from public.journal_lines l join public.journal_entries e on e.id=l.entry_id where e.source_record_id=${id}`;
 const total=original.reduce((n,l)=>n+Number(l.debit)-Number(l.credit),0);assert(Math.abs(total)<0.000001);
 const reversed=await reverseJournals(sql,{source:event.source,reversalDate:'2026-11-03'});assert.equal(reversed.reversedCount,event.categories.length+Number(code==='PAY-28'));
 const retry=await reverseJournals(sql,{source:event.source,reversalDate:'2026-11-03'});assert.equal(retry.reversedCount,0);
 const net=await sql`select account_code,sum(l.debit-l.credit) as net from public.journal_lines l join public.journal_entries e on e.id=l.entry_id where e.source_record_id=${id} group by account_code`;
 assert(net.every(r=>Number(r.net)===0),'Original and reversal net to zero by account.');
});
test('all current Payment handlers retain their codes after presentation families move sheets',async()=>{
 const codes=PAYMENT_CATEGORIES.map(c=>c.code).sort();
 const rows=await sql`select rule_code,category,sort_order,enabled,active,reversible from public.ledger_rules where rule_code in ${sql(codes)} order by rule_code`;
 assert.equal(rows.length,18);assert(!codes.includes('PAY-03'));assert.deepEqual(rows.map(r=>r.rule_code),codes);
 assert(rows.every(r=>r.reversible));
 for(const row of rows){const chart=CHART[row.rule_code];assert.equal(row.sort_order,chart.row+Number(['PAY-13','PAY-24','PAY-32'].includes(row.rule_code)),row.rule_code);assert.equal(row.category,chart.sheet==='Category - Expenses'?'expense':chart.sheet==='Category - Invoice Entry'?'invoice_entry':'payment');}
});
test('Payment catalog replay preserves current journals and line identities',async()=>{
 const migration=fs.readFileSync(new URL('../migrations/20261117004333_realign_payment_categories.sql',import.meta.url),'utf8');
 const snapshot=async()=>({entries:await sql`select * from public.journal_entries order by id`,lines:await sql`select * from public.journal_lines order by id`,pairs:[...await sql`select * from public.ledger_rule_lines where rule_code like 'PAY-%' order by id`]});
 const current=await snapshot();
 await sql.unsafe(fs.readFileSync(new URL('../seed.sql',import.meta.url),'utf8'));
 assert.deepEqual(await snapshot(),current,'Current catalog replay preserves all payment lines');
 // The 2026-11-17 migration predates additional payment legs and explicitly removes them.
 // Verify its original line identities separately, in this suite's disposable catalog.
 const before=await snapshot();
 const later=before.pairs.filter(row=>row.line_order>1);
 assert(later.every(row=>['PAY-12','PAY-16'].includes(row.rule_code)));
 before.pairs=before.pairs.filter(row=>row.line_order===1);
 await sql.unsafe(migration);
 for(const file of ['20261117154803_finalize_client_credit_invoice.sql','20261117161119_split_product_card_payments.sql','20261117163113_gross_product_invoice_and_discount.sql','20261117165116_finalize_vendor_return_repayment.sql','20261117170408_align_cashback_invoice_source.sql','20261117170653_route_cashback_exclusively.sql','20261117171614_route_payments_by_record_type.sql','20261117173507_route_cashback_from_payment.sql','20261117180046_route_owner_contribution_exclusively.sql','20261117181253_align_insurance_claim_account.sql'])await sql.unsafe(fs.readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
 await sql.unsafe(fs.readFileSync(new URL('../migrations/20261117225315_align_grouped_tchart_catalog.sql',import.meta.url),'utf8'));
 assert.deepEqual(await snapshot(),before);
});
