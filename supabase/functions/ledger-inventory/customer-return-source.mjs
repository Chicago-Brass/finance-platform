import { customerReturnRules, planCustomerReturn, RETURN_MTA_BASE, RETURN_MTA_TABLE } from "./customer-returns.ts";
import { RETURN_MTA_LEDGER } from "../_shared/schedule-mta.ts";
import { IDs, validDate } from "./plan.ts";
import { readFinDisposalCost } from "./warehouse-disposal.ts";

const OPS = "appHRH3XsxSDnNc6u";
const TRANSACTIONS = "tblm091Iu5d3IPfaK", PO_MIRROR = "tblU59IITh1ncOA2w";
const OPS_LINE = "tblWJa1fBZ5N3Gr2R", OPS_PO = "tbluu8xLl2sH5K6Bl", VENDOR = "tblPVl7P9QsZJZ6VV";
const mta = {
  name: "fldfAUeCeUaxuaWFX", transaction: "fld3wDEBWG7ajWbxv", type: "fldQs9wL3mtaXSDC6",
  itemType: "fldGOESdXzjrFmPxQ", outcome: "fld9Azgp37tOlRAGK", resolved: "fldaGWW00TpeFLgRu", received: "fldxMrPazbw0tt2jQ",
  receivedDate: "fldVGXv4qNnPqXclc", selectedOn: "fldeMVt4lK0lCwzWG", quantity: "fldHZ8qlXNldUYKLl",
  original: "fldmqQKV8BkRVqDcS", returns: "fldH3SEODWucOHrmM", item: "fldlYs4e6iXippxXG",
  officialVendor: "fldrlzQ7EQA7mPsmo", unitCost: "fldx28wU5LKDuLskf", vendorLine: "fldBDfEedYyxiSuI5", destination: "fldRXVl0j8qUyuvMN",
  shipped: "fldfWjX1n4PIDUiV2", delivered: "fldcnKoxVAiqvTF0r", branch: "fld9VswbI0f5FnIwR",
};
const tx = { type: "fldZz3X8otDZ5yShV", items: "fldaXDqn6jU5sHSdO" };
const mirror = { opsId: "fldl2VLRmAYt4BqHX", returns: "fldiGhXnLJGTJ0pDC" };
const line = { po: "fld7nm9bfocUuT8td", quantity: "fldMSFjEYFAPyvdFm", outcome: "fldLO5tEkjGPM9MT9",
  item: "fldpESgdr8JuTzKPH", disposed: "fldPabsQCU720JJA8", disposedOn: "fldpPlEQAO5pAQ2xY", received: "fldY9T0Qxah7Kx9iF" };
const po = { type: "fldHPzffArRiUOPQq", status: "fld2Hl3xfBE8uEvgj", vendor: "fldlByyUNYX9DKjfZ" };
const vendorName = "fldr94k5LMJE2P8NH";
const day = value => typeof value === "string" ? value.slice(0, 10) : "";
const distinct = values => [...new Set(values)];
const links = (record, field) => (record?.fields[field] ?? []).filter(id => typeof id === "string" && IDs.test(id));
const all = (records, field) => distinct(records.flatMap(record => links(record, field)));
const one = values => values.length === 1 ? values[0] : undefined;
const qty = raw => typeof raw === "number" ? Math.round(raw * 10) : 0;

export function stockVendors(poVendors, official) {
  if (poVendors.length) return poVendors;
  return distinct([official].flat().filter(value => typeof value === "string" && value.trim()).map(value => value.trim()));
}

export function isCustomerReturnCandidate(row) {
  return row?.fields[mta.resolved] === true && !row.fields[RETURN_MTA_LEDGER.reverse] &&
    Object.hasOwn(customerReturnRules, row.fields[mta.outcome]);
}

export function prepareCustomerReturns({ returns, originals, transactions, mirrors, lines, orders, vendors }, from, through) {
  const sources = records => new Map(records.map(row => [row.id, row]));
  const originalById = sources(originals), transactionById = sources(transactions), mirrorById = sources(mirrors);
  const lineById = sources(lines), orderById = sources(orders), vendorById = sources(vendors);
  const ready = [], held = [];
  for (const row of returns) {
    const f = row.fields;
    const action = f[mta.outcome];
    if (!Object.hasOwn(customerReturnRules, action) || f[RETURN_MTA_LEDGER.reverse]) continue;
    const receivedDate = one(distinct((f[mta.receivedDate] ?? []).map(day).filter(validDate)));
    try {
      const transactionId = one(links(row, mta.transaction));
      const transaction = transactionById.get(transactionId);
      if (!transaction?.fields[tx.items]?.includes(row.id) || transaction.fields[tx.type] !== "Return Transaction" ||
          !f[mta.received]?.includes(true) || !receivedDate || qty(f[mta.quantity]) >= 0)
        throw new Error("The return transaction, physical receipt or returned quantity could not be verified.");
      const disposal = action === "For Disposal";
      if (disposal && f[mta.itemType] !== "Return Item")
        throw new Error("Only a return item can be posted as a customer disposal.");
      const destinationSources = links(row, mta.destination).map(id => {
        const sync = mirrorById.get(id);
        const op = lineById.get(sync?.fields[mirror.opsId]);
        if (!sync?.fields[mirror.returns]?.includes(row.id) || !op || (!disposal && op.fields[line.outcome] !== action))
          throw new Error("The Schedule return line has no matching OPS disposition.");
        const parent = orderById.get(one(links(op, line.po)));
        return { op, parent };
      });
      const returnQuantity = -qty(f[mta.quantity]);
      const confirmedVendorQuantity = action === "Request Back to Vendor"
        ? destinationSources.filter(({ parent }) =>
          parent?.fields[po.type] === "Return PO" && parent.fields[po.status] === "Fully Received")
          .reduce((sum, { op }) => sum + Math.abs(qty(op.fields[line.quantity])), 0)
        : 0;
      // A placeholder cannot represent a second physical return when the received Return PO already covers the full MTA.
      const destinations = destinationSources.filter(({ op }) =>
        confirmedVendorQuantity !== returnQuantity || links(op, line.po).length || validDate(day(op.fields[line.received])))
        .map(({ op, parent }) => {
          const vendorReturn = parent?.fields[po.type] === "Return PO";
          const routeDate = [receivedDate, day(f[mta.selectedOn]), day(op.createdTime), day(op.fields[line.received])]
            .filter(validDate).sort().at(-1);
          return { line: op.id, handling: action,
            date: action === "For Disposal" ? day(op.fields[line.disposedOn]) : routeDate,
            disposed: op.fields[line.disposed] === true, vendorReturn,
            ...(vendorReturn && { returnPoStatus: parent.fields[po.status] }),
          };
        });
      const originalItems = (action === "Add To Stock" ? [] : links(row, mta.original)).map(id => {
        const original = originalById.get(id);
        if (!original?.fields[mta.returns]?.includes(row.id) || links(original, mta.transaction).includes(transactionId))
          throw new Error("The original MTA does not link back to this customer return.");
        const raw = original.fields;
        const item = one(links(original, mta.item));
        const originalLine = lineById.get(mirrorById.get(one(links(original, mta.vendorLine)))?.fields[mirror.opsId]);
        const originalPo = orderById.get(one(links(originalLine, line.po)));
        const branches = distinct((raw[mta.branch] ?? []).filter(Boolean).map(value =>
          ["Chicago", "Milwaukee", "Minneapolis", "Overhead"].includes(value) ? value : "Overhead"));
        const shipped = [day(raw[mta.delivered]), ...(raw[mta.shipped] ?? []).map(day)].filter(validDate).sort()[0];
        return { id, item, shipmentDate: shipped, quantity: qty(raw[mta.quantity]),
          costCents: typeof raw[mta.unitCost] === "number" ? Math.round(raw[mta.unitCost] * raw[mta.quantity] * 100) : 0,
          po: originalPo?.id, line: originalLine?.id, branch: one(branches),
          vendorNames: links(originalPo, po.vendor).map(id => vendorById.get(id)?.fields[vendorName]).filter(Boolean),
        };
      });
      const disposalVendors = action === "For Disposal" && !originalItems.some(row => row.vendorNames.length)
        ? stockVendors([], f[mta.officialVendor]) : [];
      const dispositionLines = destinations.map(dest => lineById.get(dest.line));
      const dispositionPos = distinct(dispositionLines.flatMap(op => links(op, line.po)));
      const branches = distinct((f[mta.branch] ?? []).filter(Boolean).map(value =>
        ["Chicago", "Milwaukee", "Minneapolis", "Overhead"].includes(value) ? value : "Overhead"));
      const disposition = {
        branch: one(branches),
        po: one(dispositionPos),
        vendorNames: distinct(dispositionPos.flatMap(id => links(orderById.get(id), po.vendor))
          .map(id => vendorById.get(id)?.fields[vendorName]).filter(Boolean)),
      };
      const stockDisposition = action === "Add To Stock" ? {
        ...disposition,
        vendorNames: stockVendors(disposition.vendorNames, f[mta.officialVendor]),
        unitCostCents: typeof f[mta.unitCost] === "number" ? Math.round(f[mta.unitCost] * 100) : 0,
      } : undefined;
      const vendorDisposition = action === "Request Back to Vendor" ? {
        ...disposition,
        ...(!originalItems.length && typeof f[mta.unitCost] === "number" &&
          { unitCostCents: Math.round(f[mta.unitCost] * 100) }),
        quantity: distinct(destinations.map(dest => dest.line)).length === destinations.length &&
          dispositionLines.every(op => qty(op?.fields[line.quantity]) !== 0)
          ? dispositionLines.reduce((sum, op) => sum + Math.abs(qty(op.fields[line.quantity])), 0) : 0,
      } : undefined;
      const input = { id: row.id, name: f[mta.name], transaction: transactionId, transactionType: transaction.fields[tx.type],
        item: one(links(row, mta.item)), receivedDate, resolved: f[mta.resolved] === true,
        ...(disposal && { disposalDecisionDate: day(f[mta.selectedOn]) }),
        outcome: action, quantity: returnQuantity, originals: originalItems, destinations,
        ...(disposalVendors.length && { disposalVendors }),
        ...(stockDisposition && { stockDisposition }), ...(vendorDisposition && { vendorDisposition }),
      };
      // A knob or other returned component can point to the complete assembly.
      // Preserve the normal saved input for duplicate checks and review conflicting costs before posting.
      const original = originalItems.length === 1 ? originalItems[0] : undefined;
      const componentConflict = action === "Request Back to Vendor" && original && original.item !== input.item &&
        typeof f[mta.unitCost] === "number" && f[mta.unitCost] > 0 &&
        Math.round(f[mta.unitCost] * 100) !== Math.round(original.costCents * 10 / original.quantity);
      const plan = planCustomerReturn(input);
      if (plan.event.entryDate >= from && plan.event.entryDate <= through) ready.push({ input, plan, ...(componentConflict && { componentConflict: true }) });
    } catch (error) {
      const relevant = receivedDate ?? day(f[mta.selectedOn]);
      if (relevant >= from && relevant <= through) held.push({ id: row.id, outcome: action, reason: error.message });
    }
  }
  ready.sort((a, b) => a.plan.event.entryDate.localeCompare(b.plan.event.entryDate) || a.input.id.localeCompare(b.input.id));
  return { ready, held };
}

export async function withCustomerDisposalCost(input, opsLines, financeClient) {
  if (input.outcome !== "For Disposal") return input;
  const sourceLines = new Map(opsLines.map(row => [row.id, row.fields]));
  const disposed = input.destinations.map(({ line: id, date }) => {
    const fields = sourceLines.get(id);
    return { item: fields?.[line.item], quantity: Math.abs(qty(fields?.[line.quantity])), date };
  });
  if (new Set(input.destinations.map(dest => dest.line)).size !== disposed.length ||
      disposed.some(row => typeof row.item !== "string" || !row.quantity) ||
      disposed.reduce((sum, row) => sum + row.quantity, 0) !== input.quantity)
    throw new Error("The disposed PO line quantities must cover this customer return exactly.");
  const costs = [];
  for (const { item, quantity, date } of disposed)
    costs.push(await readFinDisposalCost(financeClient, item, quantity / 10, date));
  const finIds = costs.map(cost => cost.finId).sort();
  const amountCents = costs.reduce((sum, cost) => sum + cost.amountCents, 0);
  if (!amountCents || new Set(finIds).size !== costs.length)
    throw new Error("The returned goods need a unique positive Original Cost Extended.");
  return { ...input, disposalCost: { amountCents, finIds } };
}

export async function loadCustomerReturnSources(client, recordId, opsClient = client) {
  if (recordId !== undefined && !IDs.test(recordId)) throw new Error("Provide a Schedule return MTA record ID.");
  const fields = [...Object.values(mta), RETURN_MTA_LEDGER.reverse];
  const returns = recordId ? await client.readSourceRecords(RETURN_MTA_BASE, RETURN_MTA_TABLE, [recordId], fields, false)
    : await listResolvedReturns(client, fields);
  const get = (base, table, ids, fields) => (base === OPS ? opsClient : client).readSourceRecords(base, table, ids, fields, false);
  const schedule = (table, ids, fields) => get(RETURN_MTA_BASE, table, ids, fields);
  const [originals, transactions] = await Promise.all([
    schedule(RETURN_MTA_TABLE, all(returns.filter(row => row.fields[mta.outcome] !== "Add To Stock"), mta.original), Object.values(mta)),
    schedule(TRANSACTIONS, all(returns, mta.transaction), Object.values(tx)),
  ]);
  const mirrors = await schedule(PO_MIRROR, distinct([...all(originals, mta.vendorLine), ...all(returns, mta.destination)]), Object.values(mirror));
  const lines = await get(OPS, OPS_LINE, distinct(mirrors.map(row => row.fields[mirror.opsId]).filter(id => typeof id === "string" && IDs.test(id))), Object.values(line));
  const orders = await get(OPS, OPS_PO, all(lines, line.po), Object.values(po));
  const vendors = await get(OPS, VENDOR, all(orders, po.vendor), [vendorName]);
  return { returns, originals, transactions, mirrors, lines, orders, vendors };
}

async function listResolvedReturns(client, fields) {
  const type = await client.sourceField(RETURN_MTA_BASE, RETURN_MTA_TABLE, mta.type);
  const resolved = await client.sourceField(RETURN_MTA_BASE, RETURN_MTA_TABLE, mta.resolved);
  const outcome = await client.sourceField(RETURN_MTA_BASE, RETURN_MTA_TABLE, mta.outcome);
  const conditions = [`ARRAYJOIN(${type})="Return Transaction"`, resolved, outcome];
  const formula = `AND(${conditions.join(",")})`;
  const returns = [];
  let offset;
  do {
    const page = await client.querySourceRecords(RETURN_MTA_BASE, RETURN_MTA_TABLE, formula, fields, offset);
    offset = page.offset;
    returns.push(...page.records);
  } while (offset);
  return returns;
}
