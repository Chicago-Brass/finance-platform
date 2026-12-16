import { RETURN_MTA_BASE as SCHEDULE, RETURN_MTA_TABLE } from '../_shared/schedule-mta.ts';
import { CUSTOMER_MTA, CUSTOMER_MTA_SOURCE_FIELDS, customerMtaIds } from './customer-allocations.ts';

const FIN = 'app0Q1UMEdUeWl538', OPS = 'appHRH3XsxSDnNc6u';
const table = {
  bill: 'tbldQXuqNEp8G5pfs', invoiceLine: 'tblV26TC0f6CKDneL', payment: 'tblR61NG9i0giid28',
  finPo: 'tblKYrjzqdjVydWwf', account: 'tblJ2RF8vlOhNMBKR',
  transaction: 'tblKAChQnBIblK2gS',
  opsPo: 'tbluu8xLl2sH5K6Bl', line: 'tblWJa1fBZ5N3Gr2R', assignment: 'tblI12Jyi2GxrpLKo',
  finVendor: 'tblDGCN79j6WPg9nl', opsVendor: 'tblPVl7P9QsZJZ6VV', scheduleMtas: RETURN_MTA_TABLE,
};
const fields = {
  bill: ['fld14k21jz6vjaXoy','fldMZyzqDidRujeZS','fld9e6yDIv0PtBDV0','fldXwodwAuXLJt5rP','fld2YNpvvqweloE6S','fldSungTQU5nIEIvi','fldGR6gQtFWyhcXXl','fldXJoZAnIqZEogOy','fldfXz4ZPzcTJfoy6','fldm5nXoW7MrwjkhW','fldjIeCk9utD91Rq6','fldnPvmnWzmfgBq3m','fldF0uqCMkPgwuIes','fldeNFOgl9OBHPlNm','fldcIaoLYHgegP17m','fldbovm1ab4HOZDBe','fldYZBfXWpNCWd0sg','fldzBwCXyQQMSTf7p','fld0ZBBYwAzGrbVtC','fldyxP8o3WMBayaGq','fld4Fw8cDmGn7CkIV','fld77UN3hpnMagzkj','fldkYIjJT4WPz46eR','fld77J1UXfKXyeJgo','fldt5PjqGDrINUYT5','fldxrIWmy2nNlMTKo','fldxUmaAhUJjAGnrw'],
  invoiceLine: ['fldDQEYI5WrVMmmMU','fldkhhHCD2qKD71rI','fldchdpL3w2aXfm4P','fldU0H6S3D9uAFwBs','fldsFZDt02KMY4hq1','fldwr0Pfp8OHsNj5N','fldZpOBUbuVJbuaOG'],
  payment: ['fld0WzELo8ivaRfEb','fldhP2S68pT3XkZmX','fld0mYG8IMrDaNzdE','fldkiqTwLS8vopYab','fldxjaur2SnqKmRfN','fldkoW3MMQEe0Lwm1','fldRT5cjyYzDUHMmm','fldzPDwsJ1ZT2tVIs','fldnR14dyPcbdOeap','fldhPoUMiayOepHRt','fldCIQSOdytBGi91S','fldu02yC1LElzDabE','fld03L3JpNZBLauEC','fldpmVZHFDVYEhUvo','fldRvZLik2A6g0KVd','fldXsmHPdtpkNKFun','fldgbMXJ4rrKuy7Mf'],
  finPo: ['fldSjPb6jFHcEFx0E','fldMH4h278hsKVkLB','fldgac5E5fgtK4lVp','fldW7aF0WKyuJwStg','fldMh5QQRNk39EuVK','fldU7VrLhERezq4UY','fldA783xxyAAIqBYE','fldLKPkMDlN5hT8T5'],
  account: ['fldTjgAITNrJVCCWq','fldX3yLGVvOPvnV7E'],
  transaction: ['fldF3GSkEg033ncMH','fldOztVSh1VYiNzs7'],
  finVendor: ['fldMvqv6EkZBgmpvv'],
  opsVendor: ['fldr94k5LMJE2P8NH'],
  assignment: ['fldVfOdtmRdNcb3ZF','fldbNdUePgPCsBhv5','fldLSLtphWsQ4lCea','fldWSOGLwjNYdoRdT','fldrVecaSqvLq97NL','fldRSPfLfMi279MNk','fld17pnwQSIG1AiF0','fldw20FgM1LZGp6Zc','fldQmsTUmHpu9QGzW'],
  opsPo: ['fldHPzffArRiUOPQq','fldnOBGoogIDSpfOZ','fldVLpL547vSa9kLA','fldyZuyA1aVuppuhW','fldMxcusA9HqH3w1p','fldmcZJHN9rU6Hx5w','fldMn8dYlPzQrOX04','fldwQapzS10261spQ','fld2Hl3xfBE8uEvgj','fldEYG4BJwotG1Ph7','fldsjvKmBfaWuAny0','fldEZtfVQfKVR2u8j','fldcf6ZeUBCr08xxV','fldaAQ665uB9Ly26H','fldwOZ3IYWXUrUnU1','fldNRedEJfUHK6dOU'],
  line: ['fldUzdIRoms8NNaC3','fldRlZ44L2rxIIKVk','fldFqpyWo0yFpaaLV','fldLUAp5MOfd1Zh3q','fldPabsQCU720JJA8','fldRazqEU2g0dMr07','fldBs1gT2XyYW4DED','fldpESgdr8JuTzKPH','fld7nm9bfocUuT8td','fldMSFjEYFAPyvdFm','fldEMUpFMD4XupgTv','fldob6YNdYhSm7uUu','fldY9T0Qxah7Kx9iF','fldcoAGtDRAvHTtVp','fldyYtqfYSWG3k7Wn','fldS2UFUap28Lf5ho','fldLSM3z1FZcz2XJs','fldm3rV2NYqMkTa4P','fldO4j2lDldc7G7GJ','fldvzstom7nrfI7F7','fldOrNEXfUoKCrtMY','fldRxXa1h6rZ4QgYG','fldYT5FkehyvLTnqM','fldImnNYtKCGNNkY2'],
};
fields.scheduleMtas = [...Object.values(CUSTOMER_MTA), 'fldSRf9FdAFPc2rb1', 'fldVMtfm2uyHPPKp8', 'fld6y1aBBKgwSppfu', 'fldsP0Rc9OItYaNT6'];
const returnAssignments = row => ['fldvzstom7nrfI7F7', 'fldod6OlQZzdAPJ0s', 'fldFqpyWo0yFpaaLV']
  .flatMap(field => Array.isArray(row.fields[field]) ? row.fields[field] : []);
fields.line = [...new Set([...fields.line, ...CUSTOMER_MTA_SOURCE_FIELDS, 'fldpFMDdB2S7otkT3', 'fldl2P3sBpVOGyjGR', 'fldXO0mOsft92BcAA'])];
fields.opsPo.push('fldlByyUNYX9DKjfZ'); // Vendor link from the owning OPS PO.

export async function loadAirtableInventory({start,through,token,linkedToken=token,scheduleToken=linkedToken,savePart=undefined,cachedSchemas={},fetcher=fetch,log=()=>{},deadline=Infinity,invoiceIds,lineIds}) {
  const data={};
  const authorize = base => ({authorization:'Bearer '+(base===FIN?token:base===SCHEDULE?scheduleToken:linkedToken)});
  const schemas = Object.fromEntries(await Promise.all(Object.entries({fin: FIN, ops: OPS, schedule: SCHEDULE}).map(async ([key,base]) => {
    if (cachedSchemas[key]) return [key, cachedSchemas[key]];
    const r=await fetcher('https://api.airtable.com/v0/meta/bases/'+base+'/tables',
      {headers:authorize(base),signal:AbortSignal.timeout(Math.min(30000,Math.max(1,deadline-Date.now())))});
    if(!r.ok) throw Error(key+' schema '+r.status);
    const {tables}=await r.json();
    await save(key+'-schema',tables);
    return [key,tables];
  })));
  const name = (key, id) => {
    const t=[...schemas.fin,...schemas.ops,...schemas.schedule].find(t=>t.id===table[key]);
    const f=t?.fields.find(f=>f.id===id);
    if (!f) throw Error('Unknown schema field '+key+' '+id);
    return '{'+f.name+'}';
  };
  for (const [key,ids] of Object.entries(fields)) for (const id of ids) name(key,id);
  const gate = new Map();
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  async function request(base,url) {
    for (let i=0;i<7;i++){
      const next=Math.max(Date.now(),gate.get(base) ?? 0);
      if(next+1000>deadline)throw Error('Inventory source read exceeded its time budget.');
      gate.set(base,next+240);
      if(next>Date.now()) await sleep(next-Date.now());
      let r;
      try { r=await fetcher(url,{headers:authorize(base),signal:AbortSignal.timeout(Math.min(30000, Math.max(1,deadline-Date.now())))}); }
      catch(error){ if(i===6)throw error; await sleep(700*(i+1)); continue; }
      if(r.status===429 || r.status>=500){
        const retryIn=r.status===429?31000:1200*(i+1);
        if(Date.now()+retryIn>=deadline)throw Error('Inventory source read exceeded its time budget.');
        await sleep(retryIn);continue;
      }
      if(!r.ok) throw Error('Airtable '+r.status+' '+url.pathname+' '+(await r.json()).error?.message);
      return r.json();
    }
    throw Error('Airtable retries exhausted '+url.pathname);
  }
  async function list(key, formula) {
    const base=key==='scheduleMtas'?SCHEDULE:['opsPo','line','assignment','opsVendor'].includes(key)?OPS:FIN;
    const url=new URL('https://api.airtable.com/v0/'+base+'/'+table[key]);
    url.searchParams.set('returnFieldsByFieldId','true');
    if(formula)url.searchParams.set('filterByFormula',formula);
    for(const id of fields[key])url.searchParams.append('fields[]',id);
    const rows=[];
    let offset;
    do{
      if(offset)url.searchParams.set('offset',offset);
      const data=await request(base,url);
      rows.push(...data.records);
      offset=data.offset;
    }while(offset);
    return rows;
  }
  const unique = ids => [...new Set(ids.filter(id=>typeof id==='string' && /^rec[A-Za-z0-9]{14}$/.test(id)))];
  const links = (r,k) => Array.isArray(r.fields[k])?r.fields[k]:[];
  const indexes = rows => new Map(rows.map(r=>[r.id,r]));
  const asDate = s => typeof s==='string'?s.slice(0,10):'';
  const billDate = f => asDate(f.fldGR6gQtFWyhcXXl??f.fldXJoZAnIqZEogOy);
  const inside = d => d>=start&&d<=through;
  const between = f => `AND(${f},${f}>=DATETIME_PARSE("${start}"),${f}<DATEADD(DATETIME_PARSE("${through}"),1,'days'))`;
  async function byId(key, ids, known = new Map()) {
    const missing=unique(ids).filter(id=>!known.has(id));
    for(let i=0;i<missing.length;i+=60){
      const chunk=missing.slice(i,i+60);
      const rows=await list(key,`OR(${chunk.map(id=>`RECORD_ID()="${id}"`).join(',')})`);
      for(const row of rows)known.set(row.id,row);
    }
    return [...known.values()];
  }
  async function save(key, value) {
    data[key] = value;
    if (savePart) await savePart(key, value);
  }

  if (invoiceIds || lineIds) {
    const invoices = indexes(await byId('bill', invoiceIds ?? []));
    const sourceLines = await byId('line', lineIds ?? []);
    const sourceOrders = unique(sourceLines.flatMap(row => links(row, 'fld7nm9bfocUuT8td')));
    const linked = new Map();
    if (sourceOrders.length) {
      const source = name('finPo', 'fldSjPb6jFHcEFx0E');
      for (const row of await list('finPo', `OR(${sourceOrders.map(id => `${source}="${id}"`).join(',')})`)) linked.set(row.id, row);
      await byId('bill', [...linked.values()].flatMap(row => [
        ...links(row, 'fldMH4h278hsKVkLB'), ...links(row, 'fldA783xxyAAIqBYE'),
      ]), invoices);
    }
    while (true) {
      const missing = unique([...invoices.values()].flatMap(row => links(row, 'fldcIaoLYHgegP17m')))
        .filter(id => !linked.has(id));
      if (invoices.size > 80 || linked.size + missing.length > 80)
        throw Error('The linked purchase and invoice group exceeds the lookup limit.');
      if (!missing.length) break;
      const rows = await byId('finPo', missing);
      if (rows.length !== missing.length) throw Error('Missing a linked FIN purchase order.');
      for (const row of rows) linked.set(row.id, row);
      await byId('bill', rows.flatMap(row => [
        ...links(row, 'fldMH4h278hsKVkLB'), ...links(row, 'fldA783xxyAAIqBYE'),
      ]), invoices);
    }
    const bills = [...invoices.values()], finPos = [...linked.values()];
    const [opsPos, invoiceLines, transactions, finVendors] = await Promise.all([
      byId('opsPo', [...sourceOrders, ...finPos.map(row => row.fields.fldSjPb6jFHcEFx0E)]),
      byId('invoiceLine', bills.flatMap(row => links(row, 'fldF0uqCMkPgwuIes'))),
      byId('transaction', bills.flatMap(row => links(row, 'fldxUmaAhUJjAGnrw'))),
      byId('finVendor', bills.flatMap(row => links(row, 'fld77UN3hpnMagzkj'))),
    ]);
    const [opsLines, opsVendors] = await Promise.all([
      byId('line', opsPos.flatMap(row => links(row, 'fldwQapzS10261spQ')), indexes(sourceLines)),
      byId('opsVendor', opsPos.flatMap(row => links(row, 'fldlByyUNYX9DKjfZ'))),
    ]);
    const [scheduleMtas, assignments] = await Promise.all([
      byId('scheduleMtas', opsLines.flatMap(row => {
        try { return customerMtaIds(row.fields); } catch { return []; }
      })),
      byId('assignment', sourceLines.filter(row => row.fields.fldUzdIRoms8NNaC3).flatMap(returnAssignments)),
    ]);
    const jobs = new Set(transactions.map(row => row.fields.fldF3GSkEg033ncMH));
    const missingJobs = [...new Set(finPos.flatMap(row =>
      (row.fields.fldLKPkMDlN5hT8T5 ?? '').match(/\b\d+\b/g) ?? []).map(Number))].filter(number => !jobs.has(number));
    const jobField = name('transaction', 'fldF3GSkEg033ncMH');
    for (let i = 0; i < missingJobs.length; i += 60) {
      transactions.push(...await list('transaction',
        `OR(${missingJobs.slice(i, i + 60).map(number => jobField + '=' + number).join(',')})`));
    }
    return { scope: { start, through }, ap: bills, bills, finPos, opsPos, opsLines, invoiceLines, transactions,
      finVendors, opsVendors, scheduleMtas, assignments, inWindowReceipts: opsLines.filter(row => inside(asDate(row.fields.fldY9T0Qxah7Kx9iF))) };
  }

  const [ap,finPos,inWindowPayments,inWindowPos,inWindowReceipts,accounts] = await Promise.all([
    list('bill',`AND(${name('bill','fld9e6yDIv0PtBDV0')}="AP",${name('bill','fldXwodwAuXLJt5rP')}="AP - Product")`),
    list('finPo'),
    list('payment',`OR(${between(name('payment','fld0mYG8IMrDaNzdE'))},${between(name('payment','fldkiqTwLS8vopYab'))})`),
    list('opsPo',`OR(${['fldmcZJHN9rU6Hx5w','fldMn8dYlPzQrOX04','fldnOBGoogIDSpfOZ']
      .map(id=>between(name('opsPo',id))).join(',')})`),
    list('line',between(name('line','fldY9T0Qxah7Kx9iF'))),
    list('account'),
  ]);
  log({allApProduct:ap.length,finPos:finPos.length,paymentsWithDateInPeriod:inWindowPayments.length,opsPosWithActivityDateInPeriod:inWindowPos.length,receiptLinesInPeriod:inWindowReceipts.length});
  await Promise.all(Object.entries({ap,finPos,inWindowPayments,inWindowPos,inWindowReceipts,accounts}).map(([key,rows])=>save(key,rows)));

  const apById=indexes(ap);
  const paymentBills=inWindowPayments.flatMap(r=>links(r,'fldzPDwsJ1ZT2tVIs')).filter(id=>apById.has(id));
  const invoiceCohort=unique([...ap.filter(r=>inside(billDate(r.fields))).map(r=>r.id),...paymentBills]);
  const billFinPoIds=new Set(invoiceCohort.flatMap(id=>links(apById.get(id),'fldcIaoLYHgegP17m')));
  const sourcePoIds=new Set(unique([...inWindowPos.map(r=>r.id),...inWindowReceipts.flatMap(r=>links(r,'fld7nm9bfocUuT8td')),...finPos.filter(r=>billFinPoIds.has(r.id)).map(r=>r.fields.fldSjPb6jFHcEFx0E)]));
  const relatedFin=finPos.filter(r=>sourcePoIds.has(r.fields.fldSjPb6jFHcEFx0E)||billFinPoIds.has(r.id));
  const finIds=new Set(relatedFin.map(r=>r.id));
  const contextBills=unique([...invoiceCohort,...relatedFin.flatMap(r=>links(r,'fldMH4h278hsKVkLB')),...ap.filter(r=>links(r,'fldcIaoLYHgegP17m').some(id=>finIds.has(id))).map(r=>r.id)]);
  const [opsPos, bills] = await Promise.all([
    byId('opsPo',[...sourcePoIds],indexes(inWindowPos)),
    byId('bill',contextBills,indexes(ap.filter(r=>contextBills.includes(r.id)))),
  ]);
  await Promise.all([save('opsPos',opsPos),save('bills',bills),save('scope',{start,through,invoiceCohort,billFinPoIds:[...billFinPoIds],sourcePoIds:[...sourcePoIds],contextBills})]);
  const paymentIds = bills.flatMap(b=>links(b,'fldeNFOgl9OBHPlNm'));
  const knownPayments=indexes(inWindowPayments);
  const [opsLines, invoiceLines, payments] = await Promise.all([
    byId('line',opsPos.flatMap(r=>links(r,'fldwQapzS10261spQ')),indexes(inWindowReceipts)),
    byId('invoiceLine',bills.flatMap(r=>links(r,'fldF0uqCMkPgwuIes'))),
    byId('payment',paymentIds,knownPayments),
  ]);
  const productContext=new Set(bills.filter(r=>r.fields.fldXwodwAuXLJt5rP==='AP - Product').map(r=>r.id));
  const productPayments=payments.filter(r=>links(r,'fldzPDwsJ1ZT2tVIs').some(id=>productContext.has(id)) || paymentIds.includes(r.id));
  const secondLevel=await Promise.all([
    byId('payment',productPayments.flatMap(r=>[...links(r,'fldnR14dyPcbdOeap'),...links(r,'fldhPoUMiayOepHRt')]),indexes(payments)),
    byId('bill',productPayments.flatMap(r=>links(r,'fldzPDwsJ1ZT2tVIs')),indexes(bills)),
  ]);
  const [assignments, transactions, finVendors, opsVendors, scheduleMtas] = await Promise.all([
    byId('assignment', opsLines.filter(r=>r.fields.fldm3rV2NYqMkTa4P||r.fields.fldUzdIRoms8NNaC3).flatMap(returnAssignments)),
    byId('transaction', secondLevel[1].flatMap(r=>links(r,'fldxUmaAhUJjAGnrw'))),
    byId('finVendor', secondLevel[1].flatMap(r=>links(r,'fld77UN3hpnMagzkj'))),
    byId('opsVendor', opsPos.flatMap(r=>links(r,'fldlByyUNYX9DKjfZ'))),
    byId('scheduleMtas', opsLines.flatMap(row => {
      try { return customerMtaIds(row.fields); } catch { return []; }
    })),
  ]);
  const seenJobs = new Set(transactions.map(r=>r.fields.fldF3GSkEg033ncMH));
  const missingJobs = [...new Set(relatedFin.flatMap(r=>(r.fields.fldLKPkMDlN5hT8T5??'').match(/\b\d+\b/g)??[]).map(Number))]
    .filter(number=>!seenJobs.has(number));
  for (let index=0; index<missingJobs.length; index+=60) {
    const field = name('transaction','fldF3GSkEg033ncMH');
    transactions.push(...await list('transaction',`OR(${missingJobs.slice(index,index+60).map(number=>field+'='+number).join(',')})`));
  }
  await Promise.all(Object.entries({opsLines,invoiceLines,payments:secondLevel[0],bills:secondLevel[1],assignments,transactions,finVendors,opsVendors,scheduleMtas}).map(([k,rows])=>save(k,rows)));
  log({opsPos:opsPos.length,opsLines:opsLines.length,bills:secondLevel[1].length,invoiceLines:invoiceLines.length,payments:secondLevel[0].length,relatedProductPayments:productPayments.length});
  return data;
}
