import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceWorkerFields as F, POSTING_FIELDS } from '../definitions.ts';
import { createCategories } from './invoice-entry.js';
import { createCategoryEvaluator, sourceFields } from './index.ts';
import { INVOICE_CATEGORIES } from '../rules/invoice-entry.ts';
import { candidateFormula } from '../queries.ts';
import { sourceDateFilter } from '../scope.ts';
const {TABLES:T,INVOICE_FIELDS:I,PAYMENT_FIELDS:P,SHIPPING_FIELDS:S,MTA_FIELDS:M,ACCOUNT_FIELDS:A}=F;
const links=(...ids)=>ids.map(id=>({id,name:id}));
const id=n=>'rec'+String(n).padStart(14,'0');
class Record {
 constructor(tableId,id,fields){this.tableId=tableId;this.id=id;this.name=tableId===T.transactions?String(Number(id.slice(3))):id;this.fields=fields;}
 value(f){return this.fields[f]??null;}
 text(f){const v=this.value(f);return v===null?'':Array.isArray(v)?v.map(v=>v?.name??v).join(', '):typeof v==='object'?v.name:String(v);}
}
function fixture(){
 const rows=new Map();const put=(t,n,f)=>{const r=new Record(t,n,f);rows.set(t+'/'+n,r);return r;};
 let next=10;const account=code=>{const a=id(next++);put(T.accounts,a,{[A.number]:code});return a;};
 const invoice=put(T.invoices,id(1),{[I.type]:{name:'AR'},[I.kind]:{name:'Deposit Invoice'},[I.vendorTypeAR]:{name:'AR - Product'},[I.amount]:-123.45,[I.paymentProportion]:1,[I.date]:'2026-11-01',[I.branch]:{name:'Chicago'},[I.clients]:links(id(9)),[I.accounts]:links(account('004.002'))});
 const payment=put(T.payments,id(2),{[P.sent]:true,[P.recordType]:{name:'Regular Payment'},[P.amount]:-60.25,[P.date]:'2026-11-02',[P.invoices]:links(invoice.id),[P.accounts]:links(account('0747')),[P.reference]:'Synthetic payment'});
 const mta=put(T.mtas,id(3),{[M.amount]:10.005,[M.branch]:[{name:'Chicago'}],[M.states]:links(id(8)),[M.transactions]:links(id(7))});
 const mta2=put(T.mtas,id(4),{[M.amount]:10.005,[M.branch]:[{name:'Chicago'}],[M.transactions]:links(id(7))});
 const shipping=put(T.shipping,id(5),{[S.shipped]:true,[S.date]:'2026-11-03T06:00:00Z',[S.mtas]:links(mta.id,mta2.id),[S.transactions]:links(id(7))});
 const client={field(_table,field){return '{'+field+'}';},async queryRecords(table){
   return{records:[...rows.values()].filter(row=>row.tableId===table&&row.value(S.shipped)),offset:null};
 },async readRecord(t,n){return rows.get(t+'/'+n)??null;},async readRecords(t,ids){return ids.map(n=>{const r=rows.get(t+'/'+n);assert(r,'Missing fixture '+t+'/'+n);return r;});}};
 const customerBalance={receivable:async invoiceId=>Math.round(Math.abs(rows.get(T.invoices+'/'+invoiceId).value(I.amount))*100)};
 put(T.transactions,id(7),{[F.TRANSACTION_FIELDS.invoices]:links(invoice.id)});
 const evaluate=async (code,record)=>{const c=INVOICE_CATEGORIES.find(c=>c.code===code);const source=record??(c.tableId===T.payments?payment:c.tableId===T.shipping?shipping:invoice);return createCategoryEvaluator(client,customerBalance)(c,source);};
 const addShipment=(item,amount,ship,shipDate)=>{
  const row=put(T.mtas,id(item),{[M.amount]:amount,[M.branch]:[{name:'Chicago'}],[M.transactions]:links(id(7))});
  return put(T.shipping,id(ship),{[S.shipped]:true,[S.date]:shipDate,[S.mtas]:links(row.id),[S.transactions]:links(id(7))});
 };
 return{invoice,payment,shipping,mta,mta2,client,account,evaluate,put,addShipment,customerBalance};
}
const cases=[['INV-12','121.100','221.100','-123.45'],['INV-13','0747','121.100','-60.25'],['INV-15','121.100','004.001','-123.45'],['INV-16','0747','121.100','-60.25'],['INV-07','143.300','211.100','-123.45'],['INV-17','211.100','0747','-60.25'],['INV-10','121.100','004.002','-123.45'],['INV-18','0747','121.100','-60.25']];
for(const[code,debit,credit,amount]of cases)test('current Invoice Entry mapping '+code,async()=>{
 const f=fixture();if(['INV-15','INV-16'].includes(code))f.invoice.fields[I.kind]={name:'Full Invoice'};
 if(['INV-07','INV-17'].includes(code)){f.invoice.fields[I.type]={name:'AP'};f.invoice.fields[I.vendorTypeAP]={name:'AP - Assets'};f.invoice.fields[I.accounts]=links('rec212rPWpVSmXh8X');}
 if(['INV-10','INV-18'].includes(code))f.invoice.fields[I.vendorTypeAR]={name:'AR - Non-Product'};
 const packet=await f.evaluate(code);assert(packet);const p=packet.categories[0].postings[0];
 assert.equal(p.debitAccount.number,debit);assert.equal(p.creditAccount.number,credit);assert.equal(p.amount,amount);
 assert.equal(packet.source.recordId,code==='INV-13'||code==='INV-16'||code==='INV-17'||code==='INV-18'?f.payment.id:f.invoice.id);
 assert.deepEqual(p.clientRecordIds,[id(9)]);assert(!packet.categories.some(c=>c.notes));
 assert.equal(packet.entryDate,packet.paymentRecordId?'2026-11-02':'2026-11-01');
});
test('vendor returns normalize either source sign to a positive credit and retain ownership and references',async()=>{
 const f=fixture(),category=INVOICE_CATEGORIES.find(c=>c.code==='INV-08');
 f.put('tblKYrjzqdjVydWwf',id(33),{fldU7VrLhERezq4UY:{name:'Return PO'}});
 f.invoice.fields[I.transactionTypes]=['Return Transaction'];
 f.invoice.fields[I.type]={name:'AP'};f.invoice.fields[I.vendorTypeAP]={name:'AP - Credit'};
 f.invoice.fields[I.vendors]=links(id(30));f.invoice.fields[I.staff]=links(id(31));f.invoice.fields[I.transactions]=links(id(32));f.invoice.fields[I.purchaseOrders]=links(id(33));f.invoice.fields[I.states]=links(id(34));
 for(const [source,amount]of [[-123.45,'123.45'],[123.45,'123.45']]){
  f.invoice.fields[I.amount]=source;
  const packet=await createCategoryEvaluator(f.client)(category,f.invoice),p=packet.categories[0].postings[0];
  assert.equal(packet.source.tableId,T.invoices);assert.equal(packet.source.recordId,f.invoice.id);assert.equal(packet.invoiceRecordId,f.invoice.id);assert.equal(packet.paymentRecordId,undefined);
  assert.equal(packet.entryDate,'2026-11-01');assert.equal(p.amount,amount);assert.equal(p.debitAccount.number,'211.100');assert.equal(p.creditAccount.number,'004.014');
  assert.deepEqual(p.vendorRecordIds,[id(30)]);assert.deepEqual(p.clientRecordIds,[id(9)]);assert.deepEqual(p.staffRecordIds,[id(31)]);assert.deepEqual(p.transactionRecordIds,[id(32)]);assert.deepEqual(p.poRecordIds,[id(33)]);assert.deepEqual(p.stateRecordIds,[id(34)]);assert.deepEqual(p.branch,['Chicago']);
 }
 for(const mutate of [()=>f.invoice.fields[I.type]={name:'AR'},()=>{f.invoice.fields[I.type]={name:'AP'};f.invoice.fields[I.vendorTypeAP]={name:'AP - Product'};},()=>{f.invoice.fields[I.vendorTypeAP]={name:'AP - Credit'};f.invoice.fields[I.cancelled]=true;}]){
  mutate();assert.equal(await createCategoryEvaluator(f.client)(category,f.invoice),null);
 }
 f.invoice.fields[I.cancelled]=false;f.invoice.fields[I.purchaseOrders]=[];assert.equal((await createCategoryEvaluator(f.client)(category,f.invoice)).categories[0].postings[0].creditAccount.number,'004.014');f.invoice.fields[I.purchaseOrders]=links(id(33));
 const q={field:(_t,f)=>'{'+f+'}',eq:(_t,f,v)=>'{'+f+'}='+JSON.stringify(v),includes:(_t,f,v)=>'FIND('+JSON.stringify(v)+',{'+f+'})>0'};assert.equal(category.status,'implemented');assert(!category.filter(q).includes(I.purchaseOrders));assert(category.filter(q).includes('AP - Credit'));
 f.invoice.fields[I.amount]=0;assert.equal(await createCategoryEvaluator(f.client)(category,f.invoice),null);
 f.invoice.fields[I.amount]=null;await assert.rejects(()=>createCategoryEvaluator(f.client)(category,f.invoice),/Invoice Amount/);
});

test('shipment sums billed extended prices before rounding and owns its journal',async()=>{
 const f=fixture();f.invoice.fields[I.amount]=5000;
 const packet=await f.evaluate('INV-14');assert.equal(packet.depositInvoiceAmountCents,undefined);assert.equal(packet.shippingRecordId,f.shipping.id);assert.equal(packet.invoiceRecordId,undefined);assert.equal(packet.paymentRecordId,undefined);assert.equal(packet.eventType,'created');assert.equal(packet.entryDate,'2026-11-03');
 const p=packet.categories[0].postings[0];assert.equal(p.amount,'20.01');assert.equal(p.debitAccount.number,'221.100');assert.equal(p.creditAccount.number,'004.001');assert.deepEqual(p.branch,[]);assert.deepEqual(p.transactionRecordIds,[id(7)]);assert.deepEqual(p.stateRecordIds,[id(8)]);
 f.mta.fields[M.amount]=-10.005;await assert.rejects(()=>f.evaluate('INV-14'),/Negative shipped item/);
});
test('AR product invoice and payment use the Securing branch, Overhead, or blank',async()=>{
 const f=fixture();
 for(const [source,expected] of [[['Milwaukee'],['Milwaukee']],[['Corporate'],['Overhead']],[[],[]]]){
  f.invoice.fields[I.securingBranch]=source;
  for(const rule of ['INV-12','INV-13'])assert.deepEqual((await f.evaluate(rule)).categories[0].postings[0].branch,expected);
 }
 f.invoice.fields[I.securingBranch]=['Chicago'];
 f.invoice.fields[I.paymentProportion]=0.5;
 const other=f.put(T.invoices,id(40),{...f.invoice.fields,[I.securingBranch]:['Operations']});
 f.payment.fields[P.invoices]=links(f.invoice.id,other.id);
 const {categories}=await f.evaluate('INV-13');
 assert.equal(categories.length,1);
 assert.deepEqual(categories[0].postings.map(p=>p.branch),[['Chicago'],['Overhead']]);
 assert.equal(categories[0].postings.reduce((sum,p)=>sum+Math.round(Number(p.amount)*100),0),-6025);
});

test('AR non-product postings normalize the resolved invoice branch to Overhead',async()=>{
 const f=fixture();
 f.invoice.fields[I.vendorTypeAR]={name:'AR - Non-Product'};
 f.invoice.fields[I.securingBranch]=['Minneapolis'];
 const cases=[
  ['Corporate',['Chicago'],['Overhead']],
  ['Chicago',['Operations'],['Chicago']],
  [null,['Operations'],['Overhead']],
  [null,['Milwaukee'],['Milwaukee']],
  [null,[],[]],
  [null,['Chicago','Milwaukee'],[]],
 ];
 for(const [explicit,linked,expected] of cases){
  f.invoice.fields[I.branch]=explicit ? {name:explicit} : null;
  f.invoice.fields[I.transactionBranch]=linked;
  for(const rule of ['INV-10','INV-18']){
   const packet=await f.evaluate(rule);
   assert.deepEqual(packet.categories[0].postings[0].branch,expected,rule);
  }
 }
});

test('shipping caps against the linked deposit and fails ambiguous relationships before posting',async()=>{
 const f=fixture();f.invoice.fields[I.amount]=25;f.addShipment(60,10,70,'2026-11-02');
 let packet=await f.evaluate('INV-14'),p=packet.categories[0].postings[0];
 assert.equal(p.amount,'15.00');assert.equal(p.invoiceRecordId,f.invoice.id);assert.deepEqual(p.invoiceRecordIds,[f.invoice.id]);
 assert.deepEqual(JSON.parse(packet.categories[0].entryKey),[f.invoice.id,2001,'airtable-history']);
 f.invoice.fields[I.amount]=10;assert.equal(await f.evaluate('INV-14'),null);
 f.invoice.fields[I.amount]=9;assert.equal(await f.evaluate('INV-14'),null);
 f.invoice.fields[I.amount]=25;f.invoice.fields[I.kind]={name:'Full Invoice'};assert.equal(await f.evaluate('INV-14'),null);
 f.invoice.fields[I.kind]={name:'Deposit Invoice'};f.invoice.fields[I.cancelled]=true;assert.equal(await f.evaluate('INV-14'),null);f.invoice.fields[I.cancelled]=false;
 f.shipping.fields[S.transactions].push(...links(id(8)));await assert.rejects(()=>f.evaluate('INV-14'),/exactly one Transaction/);f.shipping.fields[S.transactions]=links(id(7));
 const second=f.put(T.invoices,id(40),{...f.invoice.fields});f.put(T.transactions,id(7),{[F.TRANSACTION_FIELDS.invoices]:links(f.invoice.id,second.id)});
 await assert.rejects(()=>f.evaluate('INV-14'),/exactly one deposit invoice/);
});

test('partial shipments consume one deposit across multiple balance invoices',async()=>{
 const f=fixture();
 f.invoice.fields[I.amount]=5000;
 f.invoice.fields[I.freight]=550;
 f.invoice.fields[I.securingBranch]=['Milwaukee'];
 const first=f.put(T.invoices,id(40),{...f.invoice.fields,[I.kind]:{name:'Balance Invoice'},[I.amount]:2500});
 const second=f.put(T.invoices,id(41),{...first.fields});
 f.put(T.transactions,id(7),{[F.TRANSACTION_FIELDS.invoices]:links(f.invoice.id,first.id,second.id)});
 f.shipping.fields[S.shipped]=false;
 for(const [offset,shipped,release] of [[0,300,'300.00'],[1,1000,'1000.00'],[2,4000,'3150.00']]){
  const record=f.addShipment(60+offset,shipped,70+offset,'2026-11-0'+(3+offset));
  const {categories}=await f.evaluate('INV-14',record);
  const postings=categories[0].postings;
  const totalByAccount=postings.map(posting=>[posting.creditAccount.number,posting.amount]);
  assert.deepEqual(totalByAccount,offset===0?[['004.003','550.00'],['004.001',release]]:[['004.001',release]]);
  assert(postings.every(posting=>posting.invoiceRecordIds[0]===f.invoice.id));
 }
 const late=f.addShipment(63,400,73,'2026-11-07');assert.equal(await f.evaluate('INV-14',late),null);
});

test('filters reject unsent, canceled, wrong kinds and unrelated asset accounts',async()=>{
 const f=fixture();f.payment.fields[P.sent]=false;assert.equal(await f.evaluate('INV-13'),null);f.payment.fields[P.sent]=true;
 f.invoice.fields[I.cancelled]=true;assert.equal(await f.evaluate('INV-12'),null);assert.equal(await f.evaluate('INV-13'),null);f.invoice.fields[I.cancelled]=false;
 f.invoice.fields[I.kind]={name:'Balance Invoice'};assert.equal(await f.evaluate('INV-12'),null);assert(await f.evaluate('INV-15'));
 f.invoice.fields[I.type]={name:'AP'};f.invoice.fields[I.vendorTypeAP]={name:'AP - Assets'};assert.equal(await f.evaluate('INV-07'),null);
 f.invoice.fields[I.accounts]=links('rec212rPWpVSmXh8X');f.invoice.fields[I.prepaid]=true;assert.equal(await f.evaluate('INV-07'),null);assert.equal(await f.evaluate('INV-17'),null);
});
test('asset bills and payments normalize the invoice branch and retain blanks',async()=>{
 const f=fixture();
 f.invoice.fields[I.type]={name:'AP'};
 f.invoice.fields[I.vendorTypeAP]={name:'AP - Assets'};
 f.invoice.fields[I.accounts]=links('rec212rPWpVSmXh8X');
 f.invoice.fields[I.transactionBranch]=['Milwaukee'];
 for(const [branch,expected] of [[{name:'Chicago'},['Chicago']],[{name:'Corporate'},['Overhead']],[null,[]]]){
  f.invoice.fields[I.branch]=branch;
  for(const code of ['INV-07','INV-17']){
   assert.deepEqual((await f.evaluate(code)).categories[0].postings[0].branch,expected,code);
  }
 }
});

test('fixed asset rules match exact FIN account IDs and exclude dedicated asset flows',async()=>{
 const f=fixture();
 f.invoice.fields[I.type]={name:'AP'};
 f.invoice.fields[I.vendorTypeAP]={name:'AP - Assets'};
 const allowed={
  recFJ4VqOAF9ywdrJ:'143.100',rec212rPWpVSmXh8X:'143.300',
  recMMetXo1rbkC23L:'151.100',
 };
 for(const [recordId,number] of Object.entries(allowed)){
  f.invoice.fields[I.accounts]=[{id:recordId,name:'Renamed account'}];
  const invoice=await f.evaluate('INV-07');
  assert.deepEqual(invoice.categories[0].postings[0].debitAccount,{number,recordId});
  assert(await f.evaluate('INV-17'));
 }
 for(const id of ['rec9dmL357HF378Pa','rec8JHlBdV2gi5u35','recPZsGTz6PUrL96B','recNggwhS1raGAbd9',f.account('143.300')]){
  f.invoice.fields[I.accounts]=links(id);
  assert.equal(await f.evaluate('INV-07'),null);
  assert.equal(await f.evaluate('INV-17'),null);
 }
});

test('non-product credit is dynamic and a payment matching every linked invoice retains its amount',async()=>{
 const f=fixture();f.invoice.fields[I.vendorTypeAR]={name:'AR - Non-Product'};f.invoice.fields[I.accounts]=links(f.account('010.003'));assert.equal((await f.evaluate('INV-10')).categories[0].postings[0].creditAccount.number,'010.003');
 f.invoice.fields[I.accounts].push(...links(f.account('004.002')));await assert.rejects(()=>f.evaluate('INV-10'),/exactly one/);
 f.invoice.fields[I.accounts]=links(f.account('010.003'));
 f.invoice.fields[I.paymentProportion]=0.5;f.payment.fields[P.invoices].push(...links(f.put(T.invoices,id(6),{...f.invoice.fields}).id));const p=await f.evaluate('INV-18');assert.equal(p.categories[0].postings.length,1);assert.equal(p.categories[0].postings[0].amount,'-60.25');
});
test('cashback invoices and their payments are excluded from generic non-product entries',async()=>{
 const f=fixture();f.invoice.fields[I.vendorTypeAR]={name:'AR - Non-Product'};f.invoice.fields[I.accounts]=links(f.account('004.011'));
 assert.equal(await f.evaluate('INV-10'),null);assert.equal(await f.evaluate('INV-18'),null);
 const q={field:(_t,id)=>'{'+id+'}',eq:(_t,id,v)=>'{'+id+'}='+JSON.stringify(v),includes:(_t,id,v)=>'FIND('+JSON.stringify(v)+',{'+id+'})>0'};
 assert(INVOICE_CATEGORIES.find(c=>c.code==='INV-10').filter(q).includes('NOT(FIND("004.011"'));
 assert(INVOICE_CATEGORIES.find(c=>c.code==='INV-18').related.filter(q).includes('NOT(FIND("004.011"'));
 f.invoice.fields[I.accounts]=links(f.account('004.002'));assert(await f.evaluate('INV-10'));assert(await f.evaluate('INV-18'));
});
test('mixed deposit and balance payment allocates the current payment once',async()=>{
 const f=fixture();f.payment.fields[P.amount]=2043;f.invoice.fields[I.amount]=1883;f.invoice.fields[I.paymentProportion]=1883/2043;
 const balance=f.put(T.invoices,id(6),{...f.invoice.fields,[I.kind]:{name:'Full Invoice'},[I.amount]:160,[I.paymentProportion]:160/2043});
 f.payment.fields[P.invoices]=links(f.invoice.id,balance.id);
 const deposit=await f.evaluate('INV-13'),paidBalance=await f.evaluate('INV-16');
 assert.equal(deposit.categories[0].postings[0].amount,'1883.00');assert.equal(paidBalance.categories[0].postings[0].amount,'160.00');
 assert.deepEqual(deposit.categories[0].postings[0].invoiceRecordIds,[f.invoice.id]);assert.deepEqual(paidBalance.categories[0].postings[0].invoiceRecordIds,[balance.id]);
 assert.equal(Number(deposit.categories[0].postings[0].amount)+Number(paidBalance.categories[0].postings[0].amount),2043);
 assert.deepEqual(await f.evaluate('INV-13'),deposit);assert.deepEqual(await f.evaluate('INV-16'),paidBalance);
});
test('separate payments against the same invoice post only their current amount',async()=>{
 const f=fixture();f.invoice.fields.fldjIeCk9utD91Rq6=500;
 f.payment.fields[P.amount]=200;assert.equal((await f.evaluate('INV-13')).categories[0].postings[0].amount,'200.00');
 f.payment.fields[P.amount]=300;assert.equal((await f.evaluate('INV-13')).categories[0].postings[0].amount,'300.00');
});
for(const[code,kind]of [['INV-13','Deposit Invoice'],['INV-16','Balance Invoice']])test('matching proportions sum before cent allocation: '+code,async()=>{
 const f=fixture();f.payment.fields[P.amount]=0.01;f.invoice.fields[I.amount]=100;f.invoice.fields[I.kind]={name:kind};f.invoice.fields[I.paymentProportion]=0.3;
 const second=f.put(T.invoices,id(6),{...f.invoice.fields,[I.kind]:{name:code==='INV-16'?'Full Invoice':kind}}),unmatched=f.put(T.invoices,id(7),{...f.invoice.fields,[I.vendorTypeAR]:{name:'AR - Non-Product'},[I.paymentProportion]:0.2});
 const cancelled=f.put(T.invoices,id(8),{...f.invoice.fields,[I.cancelled]:true,[I.paymentProportion]:0.2});
 f.payment.fields[P.invoices]=links(f.invoice.id,second.id,unmatched.id,cancelled.id);
 const p=(await f.evaluate(code)).categories[0].postings[0];assert.equal(p.amount,'0.01');assert.deepEqual(p.invoiceRecordIds,code==='INV-16'?[f.invoice.id]:[f.invoice.id,second.id].sort());
 f.payment.fields[P.amount]=-0.01;assert.equal((await f.evaluate(code)).categories[0].postings[0].amount,'-0.01');
});
test('all invoice payment routes validate their batch proportions',async()=>{
 const f=fixture();f.invoice.fields[I.paymentProportion]=null;await assert.rejects(()=>f.evaluate('INV-13'),/Payment Proportion/);
 f.invoice.fields[I.kind]={name:'Full Invoice'};f.invoice.fields[I.amount]=120;f.payment.fields[P.amount]=60.25;
 assert.equal((await f.evaluate('INV-16')).categories[0].postings[0].amount,'60.25');
 const second=f.put(T.invoices,id(92),{...f.invoice.fields,[I.paymentProportion]:0.1});
 f.payment.fields[P.invoices]=links(f.invoice.id,second.id);
 await assert.rejects(()=>f.evaluate('INV-16'),/Payment Proportion/);
 f.invoice.fields[I.paymentProportion]=0.8;await assert.rejects(()=>f.evaluate('INV-16'),/100%/);
 f.payment.fields[P.amount]=0;assert.equal(await f.evaluate('INV-16'),null);f.payment.fields[P.amount]=-60.25;
 f.payment.fields[P.invoices]=links(f.invoice.id);f.invoice.fields[I.vendorTypeAR]={name:'AR - Non-Product'};await assert.rejects(()=>f.evaluate('INV-18'),/100%/);f.invoice.fields[I.paymentProportion]=1;assert.equal((await f.evaluate('INV-18')).categories[0].postings[0].amount,'-60.25');
});
test('repeated payments against the same five invoices keep each category allocation separate',async()=>{
 const f=fixture();f.invoice.fields[I.amount]=100;f.invoice.fields[I.paymentProportion]=0.2;
 const invoices=[f.invoice,...[6,7,8,9].map((n,index)=>f.put(T.invoices,id(n),{...f.invoice.fields,[I.kind]:{name:index<2?'Deposit Invoice':'Full Invoice'}}))];
 f.payment.fields[P.invoices]=links(...invoices.map(i=>i.id));
 for(const [amount,deposit,balance]of [[200,'120.00','80.00'],[300,'180.00','120.00']]){
  f.payment.fields[P.amount]=amount;assert.equal((await f.evaluate('INV-13')).categories[0].postings[0].amount,deposit);assert.equal((await f.evaluate('INV-16')).categories[0].postings.reduce((sum,p)=>sum+Number(p.amount),0).toFixed(2),balance);
 }
});
test('mixed category cent remainders are deterministic for positive and negative payments',async()=>{
 const f=fixture();f.invoice.fields[I.amount]=120;f.invoice.fields[I.paymentProportion]=0.5;const balance=f.put(T.invoices,id(6),{...f.invoice.fields,[I.kind]:{name:'Full Invoice'}});
 f.payment.fields[P.invoices]=links(balance.id,f.invoice.id);
 for(const amount of [0.01,-0.01]){f.payment.fields[P.amount]=amount;assert.equal(Number((await f.evaluate('INV-13')).categories[0].postings[0].amount),amount);assert.equal(await f.evaluate('INV-16'),null);}
 f.invoice.fields[I.paymentProportion]=1.2;balance.fields[I.paymentProportion]=-0.2;f.payment.fields[P.amount]=100;
 assert.equal((await f.evaluate('INV-13')).categories[0].postings[0].amount,'120.00');await assert.rejects(()=>f.evaluate('INV-16'),/allocations exceed/);
});
test('AR non-product invoices do not also qualify for the product invoice-kind rules',async()=>{
 const f=fixture();f.invoice.fields[I.vendorTypeAR]={name:'AR - Non-Product'};
 assert.equal(await f.evaluate('INV-12'),null);assert.equal(await f.evaluate('INV-13'),null);
 f.invoice.fields[I.kind]={name:'Full Invoice'};assert.equal(await f.evaluate('INV-15'),null);assert.equal(await f.evaluate('INV-16'),null);
 assert(await f.evaluate('INV-10'));assert(await f.evaluate('INV-18'));
});
test('shipping skips incomplete links and still refuses missing prices on linked items',async()=>{
 const f=fixture();f.shipping.fields[S.shipped]=false;assert.equal(await f.evaluate('INV-14'),null);f.shipping.fields[S.shipped]=true;f.invoice.fields[I.amount]=500;
 f.mta.fields[M.amount]=null;await assert.rejects(()=>f.evaluate('INV-14'),/Extended Price/);
 f.shipping.fields[S.transactions]=[];assert.equal(await f.evaluate('INV-14'),null);
 f.shipping.fields[S.transactions]=links(id(7));f.shipping.fields[S.mtas]=[];assert.equal(await f.evaluate('INV-14'),null);
});
test('source selection, dates, linked discovery and retired/deferred routes follow the new sheet',async()=>{
 const q={field:(_t,f)=>'{'+f+'}',eq:(_t,f,v)=>'{'+f+'}='+JSON.stringify(v),includes:(_t,f,v)=>'FIND('+JSON.stringify(v)+',{'+f+'})>0'};
 for(const c of INVOICE_CATEGORIES.filter(c=>c.status!=='deferred')){const fields=sourceFields(c);for(const id of Object.values(POSTING_FIELDS[c.tableId]))assert(fields.includes(id));assert(candidateFormula(c,q).includes(c.code));}
 const ship=INVOICE_CATEGORIES.find(c=>c.code==='INV-14');assert(sourceDateFilter(ship,q).includes(S.date));assert(ship.filter(q).includes(S.shipped));assert(ship.filter(q).includes(S.transactions));assert(ship.filter(q).includes(S.mtas));
 for(const code of ['INV-13','INV-16','INV-17','INV-18']){const c=INVOICE_CATEGORIES.find(c=>c.code===code);assert.equal(c.related.tableId,T.invoices);assert.equal(c.related.linksFieldId,I.payments);assert(candidateFormula(c,q).includes('{'+P.amount+'}!=0'));}
 for(const code of ['INV-01','INV-03','INV-04','INV-05','INV-06'])assert(!INVOICE_CATEGORIES.some(c=>c.code===code));
 const f=fixture();for(const c of INVOICE_CATEGORIES.filter(c=>c.status==='deferred'))await assert.rejects(()=>createCategories(f.client).evaluate(c.code,f.invoice.id),/Not yet implemented/);
});

test('dynamic non-product accounts preserve approved FIN account identities',async()=>{
 for(const [source,ledger] of [['525300','525.300'],['922000','922.000']]){
  const f=fixture();f.invoice.fields[I.vendorTypeAR]={name:'AR - Non-Product'};
  f.invoice.fields[I.accounts]=links(f.account(source));
  const packet=await f.evaluate('INV-10');
  assert.equal(packet.categories[0].postings[0].creditAccount.number,ledger);
 }
});

for(const code of ['INV-13','INV-16','INV-17','INV-18'])test('Invoice Entry payment allocates its qualifying invoice subset: '+code,async()=>{
 const f=fixture();f.payment.fields[P.amount]=100;f.invoice.fields[I.paymentProportion]=0.4;
 if(code==='INV-16'){f.invoice.fields[I.kind]={name:'Full Invoice'};f.invoice.fields[I.amount]=100;}
 if(code==='INV-17'){f.invoice.fields[I.type]={name:'AP'};f.invoice.fields[I.vendorTypeAP]={name:'AP - Assets'};f.invoice.fields[I.accounts]=links('rec212rPWpVSmXh8X');}
 if(code==='INV-18')f.invoice.fields[I.vendorTypeAR]={name:'AR - Non-Product'};
 const other=f.put(T.invoices,id(90),{...f.invoice.fields,[I.vendorTypeAP]:{name:'Unrelated'},[I.vendorTypeAR]:{name:'Unrelated'},[I.paymentProportion]:0.6});f.payment.fields[P.invoices].push(...links(other.id));
 const packet=await f.evaluate(code);assert.equal(packet.categories[0].postings[0].amount,'40.00');assert.deepEqual(packet.categories[0].postings[0].invoiceRecordIds,[f.invoice.id]);
});

test('one receipt posts the open AR and residual customer credit atomically',async()=>{
 const f=fixture();f.invoice.fields[I.kind]={name:'Full Invoice'};
 f.invoice.fields[I.amount]=468.2964;f.payment.fields[P.amount]=5619.56;
 const packet=await f.evaluate('INV-16');
 assert.deepEqual(packet.categories.map(c=>[c.ruleCode,c.postings[0].creditAccount.number,c.postings[0].amount]),[
  ['INV-16','121.100','468.30'],['PAY-03','221.300','5151.26'],
 ]);
 assert.deepEqual(await f.evaluate('PAY-03'),packet);
 assert.equal(packet.source.recordId,f.payment.id);
 f.customerBalance.receivable=async()=>40;
 assert.deepEqual((await f.evaluate('INV-16')).categories.map(c=>c.postings[0].amount),['0.40','5619.16']);
 f.customerBalance.receivable=async()=>null;
 await assert.rejects(()=>f.evaluate('INV-16'),/verify the linked customer invoice balance/);
 f.invoice.fields[I.amount]=0;
 f.customerBalance.receivable=async()=>0;
 assert.deepEqual((await f.evaluate('INV-16')).categories.map(c=>[c.ruleCode,c.postings[0].amount]),[['PAY-03','5619.56']]);
});


test('a small overpayment stays on invoice AR and is marked for manual adjustment',async()=>{
 const f=fixture(); f.invoice.fields[I.kind]={name:'Full Invoice'};
 f.invoice.fields[I.amount]=100; f.payment.fields[P.amount]=101;
 const packet=await f.evaluate('INV-16');
 assert.deepEqual(packet.categories.map(c=>[c.ruleCode,c.postings[0].amount]),[['INV-16','101.00']]);
 assert.match(packet.categories[0].notes,/1.00.*manual adjustment/);
 assert.equal(await f.evaluate('PAY-03'),null);
 f.payment.fields[P.amount]=101.01;
 assert.deepEqual((await f.evaluate('INV-16')).categories.map(c=>[c.ruleCode,c.postings[0].amount]),[
  ['INV-16','100.00'],['PAY-03','1.01'],
 ]);
 delete f.invoice.fields[I.date];
 await assert.rejects(()=>f.evaluate('INV-16'),/accounting date is missing/);
});

test('zero-dollar full invoices neither post nor take freight from a later billable invoice',async()=>{
 const f=fixture();
 Object.assign(f.invoice.fields,{[I.kind]:{name:'Full Invoice'},[I.amount]:0,[I.transactions]:links(id(7)),[I.freight]:41.1697,[I.date]:'2026-11-01'});
 assert.equal(await f.evaluate('INV-15'),null);
 const next=f.put(T.invoices,id(40),{...f.invoice.fields,[I.amount]:100,[I.date]:'2026-11-02'});
 f.put(T.transactions,id(7),{[F.TRANSACTION_FIELDS.invoices]:links(f.invoice.id,next.id)});
 const packet=await f.evaluate('INV-15',next);
 assert.deepEqual(packet.categories[0].postings.map(p=>[p.creditAccount.number,p.amount]),[['004.003','41.17'],['004.001','58.83']]);
 next.fields[I.amount]=25;
 await assert.rejects(f.evaluate('INV-15',next),/fit on the first customer invoice/);
});

test('the first full invoice credits both customer charges without increasing receivables', async () => {
 const f=fixture();
 Object.assign(f.invoice.fields,{[I.kind]:{name:'Full Invoice'},[I.amount]:20383.96,
   [I.transactions]:links(id(7)),[I.freight]:500,[I.coordination]:[1200]});
 const postings=(await f.evaluate('INV-15')).categories[0].postings;
 assert.deepEqual(postings.map(p=>[p.debitAccount.number,p.creditAccount.number,p.amount]),[
   ['121.100','004.003','500.00'],['121.100','004.002','1200.00'],['121.100','004.001','18683.96'],
 ]);
 f.invoice.fields[I.coordination]=[22000];
 await assert.rejects(()=>f.evaluate('INV-15'),/must both fit/);
 f.invoice.fields[I.coordination]=[1200];
 f.invoice.fields[I.kind]={name:'Balance Invoice'};
 assert.deepEqual((await f.evaluate('INV-15')).categories[0].postings.map(p=>[p.creditAccount.number,p.amount]),[['004.001','20383.96']]);
});

test('only the first positive shipment releases freight and coordination within the deposit cap', async () => {
 const f=fixture();
 Object.assign(f.invoice.fields,{[I.amount]:10000,[I.freight]:4113.58,[I.coordination]:[3704]});
 f.shipping.fields[S.shipped]=false;
 const first=f.addShipment(60,500,70,'2026-11-03');
 const second=f.addShipment(61,2500,71,'2026-11-04');
 const third=f.addShipment(62,1,72,'2026-11-05');
 const postings=(await f.evaluate('INV-14',first)).categories[0].postings;
 assert.deepEqual(postings.map(p=>[p.debitAccount.number,p.creditAccount.number,p.amount]),[
   ['221.100','004.003','4113.58'],['221.100','004.002','3704.00'],['221.100','004.001','500.00'],
 ]);
 assert.deepEqual((await f.evaluate('INV-14',second)).categories[0].postings.map(p=>[p.creditAccount.number,p.amount]),[['004.001','1682.42']]);
 assert.equal(await f.evaluate('INV-14',third),null);
 f.invoice.fields[I.amount]=7500;
 await assert.rejects(()=>f.evaluate('INV-14',first),/must both fit/);
});

function taxableOrder(state, kind = 'Full Invoice') {
 const f=fixture();
 Object.assign(f.invoice.fields,{[I.kind]:{name:kind},[I.amount]:10100,[I.salesTax]:700,
   [I.transactions]:links(id(7)),[I.freight]:100,[I.coordination]:[300]});
 f.put(T.transactions,id(7),{[F.TRANSACTION_FIELDS.invoices]:links(f.invoice.id),[F.TRANSACTION_FIELDS.taxState]:state});
 return f;
}
const creditsOf=packet=>packet.categories[0].postings.map(p=>[p.creditAccount.number,p.amount]);
for(const [state,account] of [['IL','212.900'],['WI','212.900'],['MN','212.900'],['MI',null],['IN',null]]){
 test('full invoice defers applicable tax by transaction state '+state+' once and leaves AR gross',async()=>{
  const f=taxableOrder(state);
  const packet=await f.evaluate('INV-15');
  assert.deepEqual(creditsOf(packet),[['004.003','100.00'],['004.002','300.00'],
   ...(account?[[account,'700.00']]:[]),['004.001',account?'9000.00':'9700.00']]);
  assert.ok(packet.categories[0].postings.every(p=>p.debitAccount.number==='121.100'));
  f.payment.fields[P.amount]=10100;
  assert.deepEqual(creditsOf(await f.evaluate('INV-16')),[['121.100','10100.00']]);
  f.invoice.fields[I.kind]={name:'Balance Invoice'};
  assert.deepEqual(creditsOf(await f.evaluate('INV-15')),[['004.001','10100.00']]);
 });
}
test('deposit defers tax once, balance excludes tax and shipment releases only fees and product up to the net deposit',async()=>{
 const f=taxableOrder('IL','Deposit Invoice');
 f.invoice.fields[I.amount]=5050;
 const balance=f.put(T.invoices,id(55),{...f.invoice.fields,[I.kind]:{name:'Balance Invoice'}});
 f.put(T.transactions,id(7),{[F.TRANSACTION_FIELDS.invoices]:links(balance.id,f.invoice.id),[F.TRANSACTION_FIELDS.taxState]:'IL'});
 const deposit=await f.evaluate('INV-12');
 assert.deepEqual(creditsOf(deposit),[['221.100','4350.00'],['212.900','700.00']]);
 assert.deepEqual(creditsOf(await f.evaluate('INV-15',balance)),[['004.001','5050.00']]);
 f.payment.fields[P.amount]=5050;
 assert.deepEqual(creditsOf(await f.evaluate('INV-13')),[['121.100','5050.00']]);
 f.shipping.fields[S.shipped]=false;
 const first=f.addShipment(60,1200,70,'2026-11-03');
 const second=f.addShipment(61,7800,71,'2026-11-04');
 const third=f.addShipment(62,20,72,'2026-11-05');
 assert.deepEqual(creditsOf(await f.evaluate('INV-14',first)),[['004.003','100.00'],['004.002','300.00'],['004.001','1200.00']]);
 assert.deepEqual(creditsOf(await f.evaluate('INV-14',second)),[['004.001','2750.00']]);
 assert.equal(await f.evaluate('INV-14',third),null);
});
test('conflicting deposits and missing tax state require source review',async()=>{
 const f=taxableOrder('WI','Deposit Invoice');
 const second=f.put(T.invoices,id(55),{...f.invoice.fields});
 f.put(T.transactions,id(7),{[F.TRANSACTION_FIELDS.invoices]:links(f.invoice.id,second.id),[F.TRANSACTION_FIELDS.taxState]:'WI'});
 await assert.rejects(f.evaluate('INV-12'),/multiple deposit/);
 await assert.rejects(f.evaluate('INV-12',second),/multiple deposit/);
 await assert.rejects(taxableOrder('').evaluate('INV-15'),/missing its sales tax state/);
 f.invoice.fields[I.kind]={name:'Balance Invoice'};
 assert.deepEqual(creditsOf(await f.evaluate('INV-12',second)),[['221.100','9400.00'],['212.900','700.00']]);
});
test('tax rounds to cents, skips zero invoices, excludes negative coordination and preserves signed credits',async()=>{
 const f=taxableOrder('MN');
 Object.assign(f.invoice.fields,{[I.amount]:0,[I.salesTax]:80.975,[I.coordination]:[-300]});
 assert.equal(await f.evaluate('INV-15'),null);
 f.invoice.fields[I.amount]=200;
 assert.deepEqual(creditsOf(await f.evaluate('INV-15')),[['004.003','100.00'],['212.900','80.98'],['004.001','19.02']]);
 Object.assign(f.invoice.fields,{[I.amount]:-200,[I.salesTax]:-80.975,[I.coordination]:[],[I.freight]:0});
 assert.deepEqual(creditsOf(await f.evaluate('INV-15')),[['212.900','-80.98'],['004.001','-119.02']]);
});

test('a signed product return has one owner, while linked non-return credits retain their account',async()=>{
 const f=fixture(),rule=INVOICE_CATEGORIES.find(c=>c.code==='INV-08');
 f.invoice.fields[I.type]={name:'AP'};
 f.invoice.fields[I.vendorTypeAP]={name:'AP - Product'};
 f.invoice.fields[I.creditOrders]=links(id(33));
 f.put('tblKYrjzqdjVydWwf',id(33),{fldU7VrLhERezq4UY:{name:'Return PO'}});
 const p=(await f.evaluate('INV-08')).categories[0].postings[0];
 assert.equal(p.creditAccount.number,'004.014');assert.deepEqual(p.poRecordIds,[id(33)]);
 assert.equal(await createCategoryEvaluator(f.client,null,null,async()=>[{rule:'STK-04A'}])(rule,f.invoice),null);
 f.invoice.fields[I.creditOrders]=[];
 f.invoice.fields[I.vendorTypeAP]={name:'AP - Credit'};
 await assert.rejects(()=>f.evaluate('INV-08'),/classification/);
 f.invoice.fields[I.accounts]=links(f.account('143.300'));
 assert.equal((await f.evaluate('INV-08')).categories[0].postings[0].creditAccount.number,'143.300');
 f.invoice.fields[I.accounts]=links(f.account('004.011'));
 assert.equal(await f.evaluate('INV-08'),null);
 f.invoice.fields[I.creditOrders]=links(id(33));
 assert.equal(await f.evaluate('INV-08'),null);
});
