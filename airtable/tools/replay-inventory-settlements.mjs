import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AirtableClient } from '../../supabase/functions/ledger-daily/airtable.ts';
import { createCategoryEvaluator, sourceFields } from '../../supabase/functions/ledger-daily/categories/index.ts';
import { addJournalDisplay } from '../../supabase/functions/ledger-daily/categories/journal-display.ts';
import { EXPENSE_CATEGORIES } from '../../supabase/functions/ledger-daily/rules/expenses.ts';
import { PAYMENT_CATEGORIES } from '../../supabase/functions/ledger-daily/rules/payments.ts';
import { expenseWorkerFields as E, paymentWorkerFields as P, POSTING_FIELDS } from '../../supabase/functions/ledger-daily/definitions.ts';

const [root, mode = 'preview', ...options] = process.argv.slice(2);
const fullYear = options.includes('--include-legacy-bills');
const resume = options.includes('--resume');
const token = process.env.AIRTABLE_API;
if (!root || !token || !['preview','post'].includes(mode)) throw Error('Pass the private source directory, replay mode and Airtable read token.');
const load = name => readFile(resolve(root, name + '.json'), 'utf8').then(JSON.parse);
const { result, prepared } = await load('inventory-plan');
const previous = resume ? await load('inventory-settlement-post') : null;
const previousLegacy = resume ? await load('inventory-legacy-bills-post') : null;
const alreadySettled = new Set(previous?.posted.map(row=>row.id));
const alreadyLegacy = new Set(previousLegacy?.posted.map(row=>row.id));
const [paymentSource, invoicesSource] = await Promise.all([load('inWindowPayments'), load('ap')]);
const { start, through } = result.dates;
const within = date => date >= start && date <= through;
const categories = new Map([...EXPENSE_CATEGORIES, ...PAYMENT_CATEGORIES].map(rule => [rule.code, rule]));
const { TABLES: T, INVOICE_FIELDS: I, PAYMENT_FIELDS: F, LINE_FIELDS: L } = P;
const asCents = value => Math.round(Number(value) * 100);
const unique = values => [...new Set(values)];
const history = new Map();
const bookedSources = new Set();
const booked = new Set();
const inventoryBills = new Set();
const cashRules = new Set(['EXP-16','PAY-08','STK-07']);
const historyKey = (invoice, source, rule) => [invoice, source, cashRules.has(rule) ? 'cash' : rule].join('/');
function add(id, source, rule, account, branch, cents) {
  if (!id) return;
  const rows = history.get(id) ?? [];
  rows.push({ source, rule, account, branch: branch ?? null, cents });
  history.set(id, rows);
}
for (const { plan } of prepared) for (const event of plan.events) {
  if (!event.invoiceRecordId) continue;
  for (const row of event.categories.filter(row => ['STK-04A','STK-04B'].includes(row.ruleCode))) {
    if (!fullYear || within(event.entryDate)) {
      booked.add(event.invoiceRecordId);
      inventoryBills.add(event.invoiceRecordId);
    }
    for (const posting of row.postings) add(event.invoiceRecordId, event.invoiceRecordId, row.ruleCode,
      posting.debitAccount.number, posting.branch, asCents(posting.amount));
  }
}
if (resume) {
  const target = 'vaaykmqshkuunewjrxuy';
  if (new URL(process.env.DEVELOP_SUPABASE_URL ?? '').hostname !== target+'.supabase.co' || !process.env.SUPABASE_ACCESS_TOKEN)
    throw Error('Resuming requires read access to hosted develop.');
  const query = `select l.invoice_ref[1] as invoice, e.source_record_id as source, e.rule_code as rule,l.account_code as account,l.branch,
      (sum(l.debit-l.credit)*100)::bigint::text as cents
    from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
    where e.status='posted' and e.reverses_entry_id is null and e.source_record_id not like 'recSTKDEV%'
      and cardinality(l.invoice_ref)=1 and not exists (select from public.journal_entries r where r.reverses_entry_id=e.id and r.status='posted')
      and ((e.rule_code in ('EXP-15','STK-04A','STK-04B') and l.account_code in ('004.010','922.000','143.300','131.300'))
        or (e.rule_code in ('STK-07','EXP-16','PAY-08','PAY-10','PAY-11','PAY-12','PAY-30') and l.account_code='211.100'))
    group by 1,2,3,4,5`;
  const response = await fetch('https://api.supabase.com/v1/projects/'+target+'/database/query', {
    method:'POST', headers:{Authorization:'Bearer '+process.env.SUPABASE_ACCESS_TOKEN,'Content-Type':'application/json'},
    body:JSON.stringify({query,read_only:true}), signal:AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw Error('Unable to read the posted develop settlement history.');
  history.clear();
  for (const row of await response.json()) {
    add(row.invoice,row.source,row.rule,row.account,row.branch,Number(row.cents));
    bookedSources.add(historyKey(row.invoice,row.source,row.rule));
    if (row.rule==='EXP-15' && Number(row.cents)>0) booked.add(row.invoice);
  }
}
const productIds = new Set(invoicesSource.map(row => row.id));
const paymentRows = paymentSource.map(({id, fields}) => ({
  id, date: (fields[F.date] ?? fields.fldkiqTwLS8vopYab ?? '').slice(0, 10),
  method: fields[F.method], kind: fields[F.recordType], sent: Boolean(fields[F.sent]),
  cancelled: Boolean(fields[F.cancelled] || fields.fldRvZLik2A6g0KVd),
  isBatch: Boolean(fields.fldgbMXJ4rrKuy7Mf || fields[F.recordType] === 'CC Batch Payment' || fields[F.miniPayments]?.length),
  cents: Math.abs(asCents(fields[F.amount] ?? 0)), billIds: fields[F.invoices] ?? [], accountIds: fields[F.accounts] ?? [],
}));
const candidates = paymentRows.filter(row => within(row.date) && row.billIds.some(id => productIds.has(id)) &&
  row.sent && !row.cancelled && !row.isBatch && row.cents > 0 &&
  ['Nickel Check','Wise','Our ACH / Wire','Vendor ACH / Wire','Paper Check','Credit Card'].includes(row.method) &&
  !['Return Payment','Repayment'].includes(row.kind));
const client = new AirtableClient(token, Date.now() + (fullYear ? 1_500_000 : 600_000), fetch, {
  ignorePostingMarkers: true, maxRequests: 2000, dateRange: { from: start, to: through },
});
await client.initialize();
const toEvaluate = candidates.filter(row=>!alreadySettled.has(row.id));
const payments = new Map((await client.readRecords(T.payments, toEvaluate.map(row => row.id), unique([
  ...sourceFields(categories.get('PAY-08')), ...sourceFields(categories.get('EXP-16'))]), false)).map(row => [row.id, row]));
const invoiceIds = unique(candidates.flatMap(p => p.billIds));
const invoices = await client.readRecords(T.invoices, invoiceIds, unique([...Object.values(I), ...Object.values(E.INVOICE_FIELDS),
  'fldxrIWmy2nNlMTKo']), false);
const links = (record, field) => (record.value(field) ?? []).map(link => link.id);
const [invoiceById, accounts] = [new Map(invoices.map(row => [row.id, row])), unique(candidates.flatMap(p => p.accountIds))];
const lineIds = unique(invoices.flatMap(row => links(row, I.lines)));
const lines = await client.readRecords(T.lines, lineIds, unique([...sourceFields(categories.get('PAY-10')), ...Object.values(L)]), false);
await client.readRecords(T.accounts, accounts, Object.values(P.ACCOUNT_FIELDS), false);
await client.readRecords(T.payments, unique(invoices.flatMap(row => links(row,I.payments))), [F.date, F.invoices, F.amount, F.sent,
  F.cancelled, F.recordType, POSTING_FIELDS[T.payments].reverse, POSTING_FIELDS[T.payments].reverseDate], false);
const evaluate = createCategoryEvaluator(client, undefined, undefined, async id => history.get(id) ?? []);
const endpoint = process.env.DEVELOP_SUPABASE_URL?.replace(/\/$/, '');
const key = process.env.DEVELOP_SUPABASE_SECRET_KEY;
if (mode === 'post' && (endpoint !== 'https://vaaykmqshkuunewjrxuy.supabase.co' || !key)) throw Error('Explicit hosted develop credentials are required.');
async function submit(operation, event) {
  const response = await fetch(endpoint + '/functions/v1/ledger-inventory?forceFunctionRegion=us-west-2', { method:'POST',
    headers: { apikey: key, 'Content-Type':'application/json', 'x-region':'us-west-2' }, body: JSON.stringify({ mode:operation, event }),
    signal: AbortSignal.timeout(45_000) });
  const output = await response.json();
  if (!response.ok) throw Error(output.error);
  return output;
}
const legacy = { candidates:0,zero:0,verified:(previousLegacy?.verified??[]).filter(row=>alreadyLegacy.has(row.id)),
  posted:previousLegacy?.posted??[],issues:[] };
if (fullYear) {
  const rawLines = new Map((await load('invoiceLines')).map(row => [row.id,row.fields]));
  const excluded = new Set(['rec361wUM7OpTkzaj','recMGdA8JrxuxAFeS','recV3DduaAU8fibUC','rec09TLJJNYBZozcV']);
  const remaining = invoicesSource.filter(({id,fields:f})=>!inventoryBills.has(id) &&
    within((f.fldGR6gQtFWyhcXXl??f.fldXJoZAnIqZEogOy??'').slice(0,10)) &&
    !f.fldbovm1ab4HOZDBe && !f.fldzBwCXyQQMSTf7p && f.fld2YNpvvqweloE6S!=='Voided' &&
    !f.fldYZBfXWpNCWd0sg && !(f.fld14k21jz6vjaXoy??[]).length);
  const billRule = categories.get('EXP-15');
  const sources = new Map((await client.readRecords(T.invoices, remaining.filter(row=>!alreadyLegacy.has(row.id)).map(row=>row.id), sourceFields(billRule), false))
    .map(row=>[row.id,row]));
  const requests = [];
  for (const {id,fields:f} of remaining) {
    const rows=(f.fldF0uqCMkPgwuIes??[]).map(id=>rawLines.get(id));
    const gross=asCents(f.fldfXz4ZPzcTJfoy6??0)+rows.filter(l=>l?.fldchdpL3w2aXfm4P==='Non-Discount' &&
      l.fldU0H6S3D9uAFwBs!=='Expired' && !(l.fldwr0Pfp8OHsNj5N??[]).some(id=>excluded.has(id)))
      .reduce((n,l)=>n+asCents(l.fldDQEYI5WrVMmmMU??0),0);
    legacy.candidates++;
    if (!gross && rows.every(Boolean)) { legacy.zero++; continue; }
    if (alreadyLegacy.has(id)) continue;
    try {
      const invoice=sources.get(id);
      if (!invoice || rows.some(row=>!row)) throw Error('Incomplete source bill or invoice lines.');
      const event=await evaluate(billRule,invoice);
      const postings=event?.categories.flatMap(c=>c.postings)??[];
      const postedCents=postings.filter(p=>p.creditAccount.number==='211.100').reduce((n,p)=>n+asCents(p.amount),0);
      if (!event || postedCents!==gross) throw Error('Legacy posting differs from the independently calculated gross.');
      legacy.verified.push({id,cents:gross});
      requests.push({id,event:await addJournalDisplay(client,event),postings,gross});
    } catch(error) { legacy.issues.push({id,error:error.message}); }
  }
  for (let i=0;i<requests.length;i+=10) await Promise.all(requests.slice(i,i+10).map(async ({id,event,postings,gross})=>{
    try {
      if (mode==='post') {
        const written=await submit('legacy-bill',event);
        legacy.posted.push({id,cents:gross,posted:written.postedCount,duplicate:written.duplicateCount});
      }
      if (gross>0) booked.add(id);
      if (!bookedSources.has(historyKey(id,id,'EXP-15'))) {
        for (const posting of postings) add(id,id,'EXP-15',posting.debitAccount.number,
          Array.isArray(posting.branch)?posting.branch[0]:posting.branch,asCents(posting.amount));
      }
    } catch(error) { legacy.issues.push({id,error:error.message}); }
  }));
  await writeFile(resolve(root,'inventory-legacy-bills-'+mode+'.json'),JSON.stringify(legacy),{mode:0o600});
  console.log(JSON.stringify({legacyBills:legacy.candidates,zero:legacy.zero,verified:legacy.verified.length,posted:legacy.posted.length,issues:legacy.issues.length}));
}
const expected = new Map(candidates.map(row => [row.id, row]));
const valid = new Map((previous?.valid??[]).map(row=>[row.id,row]));
const issues = [], posted = previous?.posted??[];
const discounts = new Map((previous?.discounts??[]).map(row=>[row.id,row]));
const postingQueue = [];
const replay = [
  ...toEvaluate.map(row => ({ date: row.date, id: row.id, source: payments.get(row.id), payment: true })),
  ...lines.filter(row => !alreadySettled.has(row.id) && row.text(L.type) === 'Discount' && row.text(L.discountStatus) === 'Applied' &&
    links(row,L.invoices).some(id => booked.has(id))).map(row => ({ date: row.text(L.appliedDate).slice(0,10), id: row.id, source: row, payment: false })),
].filter(row => row.payment || within(row.date))
  .sort((a,b) => a.date.localeCompare(b.date) || Number(a.payment) - Number(b.payment) || a.id.localeCompare(b.id));

for (const row of replay) {
  try {
    if (!row.source) throw Error('Payment is missing.');
    const match = expected.get(row.id);
    const code = row.payment ? match.method === 'Credit Card' ? 'PAY-08' : 'EXP-16' : 'PAY-10';
    const event = await evaluate(categories.get(code), row.source);
    if (!event) throw Error('Existing rule skipped this source.');
    const postings = event.categories.flatMap(category => category.postings);
    if (row.payment) {
      const paid = postings.filter(p => p.debitAccount.number === '211.100').reduce((total, p) => total + asCents(p.amount), 0);
      if (paid !== match.cents || !postings.every(p => p.debitAccount.number === '211.100'))
        throw Error('AP postings differ from the raw cash or card amount.');
      const linked = match.billIds.map(id => invoiceById.get(id));
      if (linked.some(invoice => !invoice || invoice.text(I.date).slice(0,10) > row.date))
        throw Error('Payment was sent before its linked bill or the bill is missing.');
      valid.set(row.id,{ id: row.id, cents: paid });
    } else {
      discounts.set(row.id,{ id: row.id, cents: postings.reduce((total,p) => total + asCents(p.amount), 0) });
    }
    const ownsPayment = fullYear && row.payment && match.billIds.every(id => inventoryBills.has(id));
    const selected = ownsPayment ? 'STK-07' : code;
    if (ownsPayment) {
      event.categories[0].ruleCode = selected;
      event.categories[0].transactionType = 'Pay the vendor by bank or company card';
    }
    if (postings.every(p => booked.has(p.invoiceRecordId ?? p.debitInvoiceRecordId)) &&
        (!row.payment || match.billIds.every(id => booked.has(id))))
      postingQueue.push({ row, event:await addJournalDisplay(client,event), rule:selected, cents:postings.reduce((n,p)=>n+asCents(p.amount),0) });
    for (const p of postings) {
      const id = p.invoiceRecordId ?? p.debitInvoiceRecordId;
      if (!bookedSources.has(historyKey(id,row.id,selected))) {
        add(id, row.id, selected, '211.100', Array.isArray(p.branch) ? p.branch[0] : p.branch, asCents(p.amount));
      }
    }
  } catch (error) {
    issues.push({ id: row.id, payment: row.payment, error: error.message });
  }
}
if (mode === 'post') {
  for (let i=0;i<postingQueue.length;i+=10) await Promise.all(postingQueue.slice(i,i+10).map(async ({row,event,rule,cents})=>{
    try {
      const result=await submit('settlement',event);
      posted.push({id:row.id,rule,journals:result.journalEntryIds,cents,posted:result.postedCount,duplicates:result.duplicateCount});
    } catch(error) { issues.push({id:row.id,payment:row.payment,error:error.message}); }
  }));
}
const summary = { dates: { start, through }, total: candidates.length, totalCents: candidates.reduce((sum, row) => sum + row.cents, 0),
  verified: valid.size, verifiedCents: [...valid.values()].reduce((sum,row) => sum + row.cents, 0), discounts: discounts.size,
  discountCents: [...discounts.values()].reduce((sum,row) => sum + row.cents, 0),
  postedPayments: posted.filter(row => row.rule !== 'PAY-10').length, postedDiscounts: posted.filter(row => row.rule === 'PAY-10').length,
  requests: client.requests };
await writeFile(resolve(root,'inventory-settlement-' + mode + '.json'),JSON.stringify({ summary, valid:[...valid.values()], posted, discounts:[...discounts.values()], issues }),{ mode:0o600 });
console.log(JSON.stringify(summary));
