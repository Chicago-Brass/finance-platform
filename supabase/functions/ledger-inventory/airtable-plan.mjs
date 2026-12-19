import { FREIGHT_IN_AIRTABLE_ACCOUNT, ownsFreightLine } from "../_shared/vendor-freight.ts";
import { buildPlan } from './plan.ts';
import { customerAllocation, repeatedMtaLinks } from './customer-allocations.ts';
import { calculateCommitments } from './commitments.ts';

export function planAirtableInventory(data, { documents = [], normalPurchases = false, postedReceipts = new Set() } = {}) {
  const { start, through } = data.scope;
  const docByBill = new Map(documents.filter(e => e.kind === 'bill' && e.allocations?.length).map(e => [e.id, e]));
  const index = rows => new Map(rows.map(r => [r.id, r.fields]));
  const fin = index(data.finPos), ops = index(data.opsPos), lines = index(data.opsLines), invoiceLines = index(data.invoiceLines);
  const finVendors = index(data.finVendors), opsVendors = index(data.opsVendors);
  const cents = value => Math.round((value ?? 0) * 100);
  const date = value => typeof value === 'string' ? value.slice(0, 10) : '';
  const unique = items => [...new Set(items)];
  const vendorNames = (ids, vendors, field) => unique((ids ?? [])
    .map(id => vendors.get(id)?.[field]?.trim()).filter(Boolean));
  const within = day => day >= start && day <= through;
  const allocationRows = data.scheduleMtas ? index(data.scheduleMtas) : undefined;
  const repeatedAllocations = allocationRows ? repeatedMtaLinks(data.opsLines) : undefined;
  const allocationHolds = [];
  const branchNames = new Set(['Chicago', 'Milwaukee', 'Minneapolis', 'Overhead']);
  const sourceBranches = f => unique([f.fldt5PjqGDrINUYT5, ...(f.fld77J1UXfKXyeJgo ?? [])].filter(value => branchNames.has(value)));
  const jobById = index(data.transactions);
  const jobsByNumber = new Map();
  for (const { fields } of data.transactions) {
    const number = fields.fldF3GSkEg033ncMH;
    const jobs = jobsByNumber.get(number) ?? [];
    jobs.push(fields);
    jobsByNumber.set(number, jobs);
  }
  const jobsForPo = id => [...(fin.get(id)?.fldLKPkMDlN5hT8T5 ?? '').matchAll(/\b\d+\b/g)]
    .flatMap(([number]) => jobsByNumber.get(Number(number)) ?? [undefined]);
  function jobBranch(jobs) {
    const branches = unique(jobs.flatMap(row => (row?.fldOztVSh1VYiNzs7 ?? [])
      .map(branch => branchNames.has(branch) ? branch : 'Overhead')));
    return branches.length === 1 && jobs.every(row => row?.fldOztVSh1VYiNzs7?.length === 1) ? branches[0] : undefined;
  }
  const finMirrors = new Map();
  for (const [id, source] of fin) {
    const po = source.fldSjPb6jFHcEFx0E;
    if (!po) continue;
    finMirrors.set(po, finMirrors.has(po) ? null : id);
  }
  const excluded = new Set(['rec361wUM7OpTkzaj', 'recMGdA8JrxuxAFeS', 'recV3DduaAU8fibUC', 'rec09TLJJNYBZozcV']);
  const byPo = new Map(), poBills = new Map(), bills = new Map(), commitments = new Map(), excludedBills = new Map();
  const allBills = index([...data.ap, ...data.bills]);
  const allExpectedBills = new Map();
  const reusedDocuments = new Set();

  for (const [id, source] of ops) {
    if (source.fldHPzffArRiUOPQq !== 'Standard PO' || source.fldyZuyA1aVuppuhW ||
        ['Inventory Adjustment', 'Cancelled'].includes(source.fld2Hl3xfBE8uEvgj)) continue;
    const rawLines = source.fldwQapzS10261spQ ?? [];
    const poExtras = [source.fldEYG4BJwotG1Ph7, source.fldsjvKmBfaWuAny0, source.fldEZtfVQfKVR2u8j, source.fldcf6ZeUBCr08xxV].reduce((sum, value) => sum + cents(value), 0);
    const group = [];
    let incompleteAllocation = false;
    for (const lineId of rawLines) {
      const field = lines.get(lineId);
      if (!field || !field.fld7nm9bfocUuT8td?.includes(id) || field.fldLSM3z1FZcz2XJs) continue;
      // A billed standard PO can still have no transaction on its unassigned units.
      // With Schedule data, validate the raw links below even when the type formula fails.
      const unresolvedType = field.fldRazqEU2g0dMr07 === 'ERROR' && ((allocationRows && field.fldEMUpFMD4XupgTv > 0) || postedReceipts.has(lineId) || field.fldm3rV2NYqMkTa4P ||
        (!source.fldwOZ3IYWXUrUnU1?.length && !fin.get(finMirrors.get(id))?.fldMH4h278hsKVkLB?.length));
      if (field.fldRazqEU2g0dMr07 !== 'Standard Item' && !unresolvedType) continue;
      const quantity = Math.round(field.fldMSFjEYFAPyvdFm * 10);
      const poCost = cents(field.fldEMUpFMD4XupgTv * field.fldMSFjEYFAPyvdFm + (field.fldob6YNdYhSm7uUu ?? 0));
      if (!Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isSafeInteger(poCost) || poCost < 0) continue;
      const receivedDate = date(field.fldY9T0Qxah7Kx9iF);
      const finPo = finMirrors.get(id) ?? undefined;
      let customerQuantity;
      if (allocationRows && !normalPurchases) {
        try {
          const assigned = customerAllocation({ id: lineId, fields: field }, allocationRows, undefined, repeatedAllocations).assigned;
          // An oversubscribed line has no stock left. Its excess demand cannot consume
          // another line's stock or increase the amount billed by the vendor.
          customerQuantity = Math.min(assigned, quantity);
        } catch (error) {
          allocationHolds.push({ id, line: lineId, error: error.message });
          incompleteAllocation = true;
          continue;
        }
      }
      const stock = customerQuantity === undefined ? !normalPurchases && Boolean(field.fldm3rV2NYqMkTa4P) : customerQuantity === 0;
      group.push({ id: lineId, po: id, finPo, quantity, poCost, poExtras, stock, customerQuantity,
        name: field.fldpESgdr8JuTzKPH, vendorNames: vendorNames(source.fldlByyUNYX9DKjfZ, opsVendors, 'fldr94k5LMJE2P8NH'),
        ...(receivedDate && (receivedDate <= through || postedReceipts.has(lineId)) ? { received: { date: receivedDate, quantity } } : {}) });
    }
    if (!group.length || incompleteAllocation) continue;
    byPo.set(id, group);
    // Without Schedule evidence a replay cannot determine shipments. Preserve existing tracking.
  }

  if (allocationRows) {
    const tracked = calculateCommitments(data.opsPos.filter(row => within(date(row.fields.fldnOBGoogIDSpfOZ))),
      data.opsLines, data.scheduleMtas, through);
    for (const row of tracked.candidates) commitments.set(row.id, row);
    for (const id of tracked.held) allocationHolds.push({ id, error: 'Confirmed PO tracking requires verifiable MTAs and ship dates.' });
  }

  for (const [id, source] of allBills) {
    const day = date(source.fldGR6gQtFWyhcXXl ?? source.fldXJoZAnIqZEogOy);
    if (!day || day > through || source.fldXwodwAuXLJt5rP !== 'AP - Product' || source.fld9e6yDIv0PtBDV0 !== 'AP' ||
        source.fldbovm1ab4HOZDBe || source.fldzBwCXyQQMSTf7p || source.fld2YNpvvqweloE6S === 'Voided' || source.fldYZBfXWpNCWd0sg) continue;
    const invoiceItems = unique(source.fldF0uqCMkPgwuIes ?? []).map(id => invoiceLines.get(id));
    const actualItems = invoiceItems.filter(row => row?.fldchdpL3w2aXfm4P === 'Non-Discount' &&
      row.fldU0H6S3D9uAFwBs !== 'Expired' && !row.fldwr0Pfp8OHsNj5N?.some(id => excluded.has(id)));
    const gross = cents(source.fldfXz4ZPzcTJfoy6) + actualItems.reduce((sum, row) => sum + cents(row.fldDQEYI5WrVMmmMU), 0);
    if (gross <= 0) continue;
    const freightItems = actualItems.filter(row => row.fldwr0Pfp8OHsNj5N?.includes(FREIGHT_IN_AIRTABLE_ACCOUNT));
    if (freightItems.some(row => !ownsFreightLine(id, row.fldZpOBUbuVJbuaOG ?? []))) {
      if (within(day)) excludedBills.set(id, { gross, reason: 'A freight invoice line must belong to exactly one bill.' });
      continue;
    }
    const explicitFreight = freightItems.reduce((sum, row) => sum + cents(row.fldDQEYI5WrVMmmMU), 0);
    const finLinks = source.fldcIaoLYHgegP17m ?? [];
    const poLinks = unique(finLinks.map(finId => fin.get(finId)?.fldSjPb6jFHcEFx0E).filter(Boolean));
    if (within(day)) allExpectedBills.set(id, gross);
    if (source.fld14k21jz6vjaXoy?.length) {
      if (within(day)) excludedBills.set(id, { gross, reason: 'Manual journal owns the bill' });
      continue;
    }
    if (!poLinks.some(po => byPo.has(po))) {
      if (within(day)) excludedBills.set(id, { gross, reason: poLinks.length ? 'Nonstandard or missing OPS PO' : 'No linked PO' });
      continue;
    }
    if (invoiceItems.some(item => !item) || !finLinks.length || poLinks.some(po => !byPo.has(po)) ||
        finLinks.some(finId => !fin.get(finId)?.fldSjPb6jFHcEFx0E)) {
      if (within(day)) excludedBills.set(id, { gross, reason: 'Incomplete invoice or mixed PO links' });
      continue;
    }
    const poLines = poLinks.flatMap(po => byPo.get(po));
    const merchandise = poLines.reduce((sum, line) => sum + line.poCost, 0);
    const [po] = poLinks;
    const plannedFreight = cents(ops.get(po).fldEYG4BJwotG1Ph7);
    const primary = fin.get(finLinks[0])?.fldMH4h278hsKVkLB ?? [];
    const other = fin.get(finLinks[0])?.fldA783xxyAAIqBYE ?? [];
    // PO fees can be billed alongside freight. Only infer freight on a single reconciled bill.
    // Fractional quantities may carry half cents until the PO total is rounded.
    const extended = cents(poLines.reduce((sum, line) => {
      const raw = lines.get(line.id);
      return sum + raw.fldEMUpFMD4XupgTv * raw.fldMSFjEYFAPyvdFm + (raw.fldob6YNdYhSm7uUu ?? 0);
    }, 0));
    const matchesPo = [merchandise, extended].some(total =>
      gross === total + plannedFreight || gross === total + poLines[0].poExtras);
    const freight = freightItems.length ? explicitFreight : (finLinks.length === 1 && matchesPo &&
      primary.length === 1 && primary[0] === id && other.every(otherId => otherId === id) ? plannedFreight : 0);
    if (freight < 0 || freight > gross) {
      if (within(day)) excludedBills.set(id, { gross, reason: 'Freight exceeds invoice' });
      continue;
    }
    const jobs = [...(source.fldxUmaAhUJjAGnrw ?? []).map(id => jobById.get(id)), ...finLinks.flatMap(jobsForPo)];
    const branch = sourceBranches(source);
    const bill = { id, date: day, lineIds: poLines.map(l => l.id), gross, freight, name: source.fldMZyzqDidRujeZS,
      vendors: source.fld77UN3hpnMagzkj, vendorNames: vendorNames(source.fld77UN3hpnMagzkj, finVendors, 'fldMvqv6EkZBgmpvv'),
      branch: jobBranch(jobs) ?? (branch.length === 1 ? branch[0] : undefined) };
    const reviewed = docByBill.get(id);
    if (reviewed?.date === day && reviewed.gross === gross && reviewed.allocations.every(a => bill.lineIds.includes(a.lineId)) &&
        reviewed.allocations.reduce((total, row) => total + row.merchandise, 0) === gross - freight) {
      bill.allocations = reviewed.allocations.map(a => ({ lineId: a.lineId, quantity: Math.round(a.quantity * 10), cents: a.merchandise,
        ...(a.customerQuantity != null && { customerQuantity: Math.round(a.customerQuantity * 10) }) }));
      reusedDocuments.add(id);
    }
    bills.set(id, { bill, poLinks });
    for (const poId of poLinks) {
      const ids = poBills.get(poId) ?? [];
      ids.push(id);
      poBills.set(poId, ids);
    }
    for (const poId of poLinks) {
      const owner = finLinks.find(finId => fin.get(finId)?.fldSjPb6jFHcEFx0E === poId);
      for (const line of byPo.get(poId)) if (owner) line.finPo = owner;
    }
  }

  // A connected group keeps every bill and its PO line history together, including shared bills.
  const groups = [];
  const seen = new Set();
  for (const po of byPo.keys()) {
    if (seen.has(po)) continue;
    const queue = [po], groupPos = [], ids = new Set();
    while (queue.length) {
      const key = queue.pop();
      if (seen.has(key)) continue;
      seen.add(key);
      groupPos.push(key);
      for (const id of poBills.get(key) ?? []) {
        if (ids.has(id)) continue;
        ids.add(id);
        queue.push(...bills.get(id).poLinks);
      }
    }
    const group = { lines: groupPos.flatMap(po => byPo.get(po)), bills: [...ids].map(id => bills.get(id).bill),
      commitments: groupPos.flatMap(po => commitments.has(po) ? [commitments.get(po)] : []) };
    if (!group.commitments.length && !group.bills.some(b => within(b.date)) && !group.lines.some(l => l.received && within(l.received.date))) continue;
    // Match the clearing branch to the original receipt; homogeneous POs inherit the known invoice branch.
    for (const line of group.lines) {
      if (!poBills.get(line.po)?.length && (ops.get(line.po)?.fldwOZ3IYWXUrUnU1?.length ||
          fin.get(line.finPo)?.fldMH4h278hsKVkLB?.length)) line.linkedInvoice = true;
      const branches = unique((poBills.get(line.po) ?? []).map(id => bills.get(id).bill.branch).filter(Boolean));
      if (branches.length === 1) line.branch = branches[0];
    }
    groups.push(group);
  }

  const prepared = [], rejectedPlans = [...allocationHolds];
  for (const group of groups) {
    try {
      prepared.push({ group, plan: buildPlan(group.lines, group.bills) });
    } catch (error) {
      // Stale document quantities must agree with all newer linked bills before posting.
      if (group.bills.some(b => b.allocations)) {
        for (const bill of group.bills) { delete bill.allocations; reusedDocuments.delete(bill.id); }
        try {
          prepared.push({ group, plan: buildPlan(group.lines, group.bills) });
          continue;
        } catch (plainError) { error = plainError; }
      }
      rejectedPlans.push({ id: group.lines[0].po, error: error.message, bills: group.bills.map(b => b.id) });
    }
  }
  // AP allocation errors must not drop confirmed stock or completed shipments.
  const included = new Set(prepared.flatMap(row => row.group.commitments.map(item => item.id)));
  for (const item of commitments.values()) {
    if (!included.has(item.id)) prepared.push({ group: { lines: [], bills: [], commitments: [item] }, plan: buildPlan([], []) });
  }
  const events = prepared.flatMap(r => r.plan.events).filter(e => within(e.entryDate));
  const byRule = {};
  for (const event of events) for (const bucket of event.categories) {
    const row = byRule[bucket.ruleCode] ??= { records: 0, cents: 0 };
    row.records++;
    row.cents += bucket.postings.reduce((total, p) => total + cents(Number(p.amount)), 0);
  }
  const matchedBills = new Map(events.filter(e => e.invoiceRecordId).map(event => [event.invoiceRecordId,
    event.categories.flatMap(r => r.postings).filter(p => p.creditAccount.number === '211.100').reduce((sum, p) => sum + cents(Number(p.amount)), 0)]));
  const mismatches = [...matchedBills].filter(([id, amount]) => amount !== allExpectedBills.get(id));
  const issues = prepared.flatMap(r => r.plan.issues);
  const affectedBills = new Set(issues.filter(r => r.kind !== 'receipt' && matchedBills.has(r.id)).map(r => r.id));
  const plannedLines = new Set(prepared.flatMap(r => r.group.lines.filter(l => l.received && within(l.received.date)).map(l => l.id)));
  const unresolvedLines = new Set(issues.filter(row => row.kind === 'receipt').map(row => row.id));
  const receiptDenominator = data.inWindowReceipts.filter(({ fields: f }) => f.fldMSFjEYFAPyvdFm > 0 &&
    Number.isFinite(f.fldEMUpFMD4XupgTv) && !f.fldLSM3z1FZcz2XJs &&
    f.fld7nm9bfocUuT8td?.some(po => byPo.has(po))).length;
  const result = {
    dates: { start, through },
    bills: { total: allExpectedBills.size, cents: [...allExpectedBills.values()].reduce((a,b) => a+b, 0),
      planned: matchedBills.size, plannedCents: [...matchedBills.values()].reduce((a,b) => a+b, 0), mismatches: mismatches.length,
      withoutMatchExceptions: matchedBills.size - affectedBills.size },
    receipts: { total: receiptDenominator, evaluated: plannedLines.size, resolved: [...plannedLines].filter(id => !unresolvedLines.has(id)).length },
    commitments: prepared.flatMap(r => r.group.commitments).length,
    byRule, groups: prepared.length, rejectedPlans: rejectedPlans.length, reviewedDocuments: reusedDocuments.size,
  };
  return { result, prepared, mismatches, rejectedPlans, excludedBills: [...excludedBills] };
}
