import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { AirtableClient } from '../../supabase/functions/ledger-daily/airtable.ts';
import { billedProductFreight } from '../../supabase/functions/ledger-daily/categories/product-branches.ts';
import { expenseWorkerFields as fields, paymentWorkerFields } from '../../supabase/functions/ledger-daily/definitions.ts';

const [output, year = '2026'] = process.argv.slice(2);
if (!output || !/^20\d{2}$/.test(year)) throw Error('Pass a private output directory and a year.');
const url = process.env.DEVELOP_SUPABASE_URL;
if (!url || new URL(url).hostname !== 'vaaykmqshkuunewjrxuy.supabase.co' || !process.env.DEVELOP_SUPABASE_SECRET_KEY)
  throw Error('Hosted develop credentials are required.');
if (!process.env.AIRTABLE_API) throw Error('The Airtable read token is required.');
const db = createClient(url, process.env.DEVELOP_SUPABASE_SECRET_KEY);
const { data: accounts, error } = await db.from('accounts').select('code,active,is_postable').in('code',['004.010','922.000','211.100']);
if (error || accounts.length !== 3 || accounts.some(account=>!account.active||!account.is_postable))
  throw Error('Develop posting accounts are unavailable.');

const { INVOICE_FIELDS: I, TABLES: T } = fields;
const L = paymentWorkerFields.LINE_FIELDS;
const PO = { primary: fields.PURCHASE_ORDER_FIELDS.invoices, secondary: 'fldA783xxyAAIqBYE', type: fields.PURCHASE_ORDER_FIELDS.type };
const links = (record, field) => (record.value(field) ?? []).map(link => link.id);
const unique = values => [...new Set(values)];
const fixed = (value, factor) => Math.sign(value) * Math.round(Math.abs(value) * factor + 1e-9);
const airtable = new AirtableClient(process.env.AIRTABLE_API,Date.now()+480_000,fetch,{
  readOnly:true,maxRequests:350,dateRange:{from:year+'-01-01',to:year+'-12-31'},
});
await airtable.initialize();
const date = airtable.field(T.invoices,I.date);
const formula = `AND({Related Purchase Order},${airtable.eq(T.invoices,I.type,'AP')},${date}>=DATETIME_PARSE("${year}-01-01"),${date}<DATEADD(DATETIME_PARSE("${year}-12-31"),1,'days'))`;
const invoiceFields = [I.name,I.date,I.vendorType,I.cancelled,I.status,I.amount,I.discountTotal,I.lines,I.purchaseOrders,I.lineFreight,I.poFreight,I.poTotal];
const rows = [];
let offset = null;
do {
  const page = await airtable.queryRecords(T.invoices,formula,invoiceFields,offset);
  const products = page.records.filter(bill => bill.text(I.vendorType)==='AP - Product');
  await airtable.readRecords(T.purchaseOrders,unique(products.flatMap(bill=>links(bill,I.purchaseOrders))),Object.values(PO),false);
  const explicit = products.filter(bill=>bill.value(I.lineFreight)||bill.value(I.poFreight));
  await airtable.readRecords(T.lines,unique(explicit.flatMap(bill=>links(bill,I.lines))),[L.accounts,L.invoices,L.amount],false);
  for (const bill of page.records) {
    const record = { id: bill.id, date: bill.text(I.date), vendorType: bill.text(I.vendorType) };
    if (bill.value(I.cancelled) || bill.text(I.status)==='Voided' || record.vendorType!=='AP - Product') {
      rows.push({ ...record,outcome:'outside product bill rule' });
      continue;
    }
    const gross = fixed((fixed(bill.value(I.amount),10_000)-fixed(bill.value(I.discountTotal)??0,10_000))/10_000,100);
    if (!gross) {
      rows.push({ ...record,outcome:'zero gross' });
      continue;
    }
    try {
      const poIds = links(bill,I.purchaseOrders);
      const orders = await airtable.readRecords(T.purchaseOrders,poIds,Object.values(PO),false);
      if (orders.some(po=>['Display PO','Return PO'].includes(po.text(PO.type)))) {
        rows.push({ ...record,outcome:'display or return workflow' });
        continue;
      }
      const freight = await billedProductFreight(airtable,bill,gross,orders);
      if (freight && (Math.sign(freight)!==Math.sign(gross)||Math.abs(freight)>Math.abs(gross))) throw Error('Billed freight exceeds gross.');
      const rollup = fixed(bill.value(I.poFreight)??0,100);
      const shared = orders.some(po=>unique([...links(po,PO.primary),...links(po,PO.secondary)]).length>1);
      const outcome = freight ? (bill.value(I.lineFreight) ? 'verified freight lines' : 'single reconciled PO') :
        shared && rollup ? 'shared PO rollup skipped' : 'no freight';
      rows.push({...record,outcome,gross,freight,product:gross-freight,rollup});
    } catch (cause) {
      rows.push({...record,outcome:'needs review',message:cause.message,gross});
    }
  }
  offset = page.offset;
} while (offset);
const counts = Object.groupBy(rows,row=>row.outcome);
const totals = Object.fromEntries(Object.entries(counts).map(([outcome,group])=>[outcome,{
  count:group.length,freightCents:group.reduce((sum,row)=>sum+(row.freight??0),0),
}]));
await mkdir(output,{recursive:true,mode:0o700});
await writeFile(join(output,'po-freight-audit.json'),JSON.stringify({year,project:new URL(url).hostname,totals,rows}),{mode:0o600});
console.log(JSON.stringify({year,records:rows.length,totals}));
