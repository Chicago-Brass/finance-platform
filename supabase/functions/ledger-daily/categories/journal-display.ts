import type { AirtableClient, AirtableRecord } from "../airtable.ts";
import { expenseWorkerFields } from "../definitions.ts";
import type { LedgerPaymentEvent, LedgerPosting } from "../../ledger-payment/ledger.ts";

const { TABLES, INVOICE_FIELDS } = expenseWorkerFields;
const invoiceShortField = "fld0fjHao1e7VIu76"; // Invoice ID (Short)
const clientFromTransaction = "fldhSlQE8zvp6g3KQ"; // Client from Transaction
const checkReference = "fld5kjaad4LQMjkKG"; // Check / Reference Number

function invoiceDisplayFields(client: AirtableClient, includeReferences: boolean) {
  const requested = [INVOICE_FIELDS.clients, INVOICE_FIELDS.vendors, INVOICE_FIELDS.staff, clientFromTransaction, ...(includeReferences ? [invoiceShortField] : [])];
  const fields = client.table(TABLES.invoices).fields;
  return requested.filter(id => fields.some(field => field.id === id));
}

function linkedIds(postings: LedgerPosting[], single: keyof LedgerPosting, plural: keyof LedgerPosting): string[] {
  return [...new Set(postings.flatMap(posting => [
    posting[single],
    ...(Array.isArray(posting[plural]) ? posting[plural] : []),
  ]).filter((id): id is string => typeof id === "string" && id !== ""))];
}

export async function prefetchJournalDisplay(client: AirtableClient, invoices: AirtableRecord[], includeReferences: boolean, payments: AirtableRecord[] = []) {
  await client.readRecords(TABLES.invoices, invoices.map(invoice => invoice.id), invoiceDisplayFields(client, includeReferences), "optional");
  const parties = [INVOICE_FIELDS.clients, INVOICE_FIELDS.vendors, INVOICE_FIELDS.staff];
  await client.loadLinkNames(invoices, parties.filter(id => client.table(TABLES.invoices).fields.some(field => field.id === id)), "optional");
  if (payments.length && client.table(TABLES.payments).fields.some(field => field.id === checkReference)) {
    const missing = payments.filter(payment => !payment.text(expenseWorkerFields.PAYMENT_FIELDS.reference).trim());
    await client.readRecords(TABLES.payments, missing.map(payment => payment.id), [checkReference], "optional");
  }
}

export async function addJournalDisplay(client: AirtableClient, event: LedgerPaymentEvent): Promise<LedgerPaymentEvent> {
  const source = event.source;
  if (!source) return event;

  const isPayment = source.tableId === TABLES.payments;
  const lookupMode = event.categories.some(category => ["EXP-15", "EXP-16", "PAY-08", "PAY-10", "STK-07"].includes(category.ruleCode)) ? false : "optional";
  const groups = event.categories.map(category => {
    const postings = category.postings.filter(posting => Number(posting.amount) !== 0);
    const invoices = source.tableId === TABLES.invoices ? [source.recordId]
      : linkedIds(postings, "invoiceRecordId", "invoiceRecordIds");
    return {
      category,
      invoiceIds: isPayment ? [...new Set([...invoices,
        ...linkedIds(postings, "debitInvoiceRecordId", "debitInvoiceRecordIds"),
        ...linkedIds(postings, "creditInvoiceRecordId", "creditInvoiceRecordIds"),
      ])] : invoices.length === 1 ? invoices : [],
      invoice: invoices.length === 1 ? invoices[0] : undefined,
      clients: linkedIds(postings, "clientRecordId", "clientRecordIds"),
      vendors: linkedIds(postings, "vendorRecordId", "vendorRecordIds"),
    };
  });

  const invoiceFields = client.table(TABLES.invoices).fields;
  const names = async (linkField: string, ids: string[]) => {
    const tableId = invoiceFields.find(field => field.id === linkField)?.options?.linkedTableId;
    const rows = tableId && ids.length ? await client.readRecords(tableId, ids, [], lookupMode) : [];
    return new Map(rows.filter(row => row.name !== row.id).map(row => [row.id, row.name]));
  };

  const invoices = groups.flatMap(group => group.invoiceIds);
  const displayFields = invoiceDisplayFields(client, true);
  const rows = invoices.length ? await client.readRecords(TABLES.invoices, invoices, displayFields, lookupMode) : [];
  const invoiceById = new Map(rows.map(row => [row.id, row]));
  const linked = (invoice: AirtableRecord | undefined, field: string): string[] =>
    invoice && displayFields.includes(field) ? (invoice.value(field) ?? []).map((link: { id: string }) => link.id) : [];
  const groupsWithParties = groups.map(group => {
    const invoice = group.invoice ? invoiceById.get(group.invoice) : undefined;
    const bills = group.invoiceIds.flatMap(id => invoiceById.get(id) ?? []);
    const vendors = group.vendors.length ? group.vendors : bills.flatMap(row => linked(row, INVOICE_FIELDS.vendors));
    return {
      ...group, invoice, bills, vendors,
      staff: isPayment && !vendors.length ? bills.flatMap(row => linked(row, INVOICE_FIELDS.staff)) : [],
      clients: group.clients.length ? group.clients : bills.flatMap(row => linked(row, INVOICE_FIELDS.clients)),
    };
  });
  const clients = await names(INVOICE_FIELDS.clients, groupsWithParties.flatMap(group => group.clients));
  const vendors = await names(INVOICE_FIELDS.vendors, groupsWithParties.flatMap(group => group.vendors));
  const staff = await names(INVOICE_FIELDS.staff, groupsWithParties.flatMap(group => group.staff));
  let paymentFallback: string | undefined;
  if (isPayment && !event.referenceNumber?.trim() && client.table(TABLES.payments).fields.some(field => field.id === checkReference)) {
    const [payment] = await client.readRecords(TABLES.payments, [source.recordId], [checkReference], lookupMode);
    paymentFallback = payment?.text(checkReference) || undefined;
  }
  const labels = (ids: string[], known: Map<string, string>) => [...new Set(ids.flatMap(id => known.get(id) || []))];
  for (const group of groupsWithParties) {
    const lookup = !group.clients.length && displayFields.includes(clientFromTransaction)
      ? group.bills.flatMap(row => row.value(clientFromTransaction) ?? []) : null;
    const clientNames = Array.isArray(lookup)
      ? [...new Set(lookup.filter((name): name is string => typeof name === "string" && Boolean(name.trim()) && !/^rec[a-zA-Z0-9]{14}$/.test(name)).map(name => name.trim()))]
      : [];
    group.category.display = {
      clientNames: clientNames.length === 1 ? clientNames : labels(group.clients, clients),
      vendorNames: group.vendors.length ? labels(group.vendors, vendors) : labels(group.staff, staff),
      ...(isPayment && displayFields.includes(invoiceShortField) ? {
        invoiceLabels: Object.fromEntries(group.bills.map(row => [row.id, row.text(invoiceShortField).trim()])),
      } : {}),
      referenceNumber: isPayment ? paymentFallback : displayFields.includes(invoiceShortField) ? group.invoice?.text(invoiceShortField) || undefined : undefined,
    };
  }
  return event;
}
