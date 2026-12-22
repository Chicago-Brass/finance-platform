import { isSalesTaxPayable } from "../_shared/sales-tax-accounts.ts";
import { postedDepositFees, subtractPrepostedFees, verifyDepositFeeCutover } from "../_shared/deposit-fee-cutover.ts";
import { verifyCustomerSettlement, type CustomerSettlement } from "../_shared/customer-credit.ts";
// FIN journal service: Airtable supplies final debit/credit pairs; this service validates and writes them atomically.
import type { Sql, TransactionSql } from "npm:postgres@3.4.9";
import { PostingError } from "./errors.ts";
import { keepsProductPaymentBranches } from "./payment-branches.ts";
export { PostingError } from "./errors.ts";
import { holdForReview, lockLedgerSource, recordPendingJournals } from "../_shared/period-review.ts";
import { LOAN_TABLE, postedLoanOpeningLines } from "../_shared/loan-record.ts";
import { MANUAL_TABLE } from "../_shared/manual-journal.ts";
import { DIRECT_INVOICE_AMOUNT_RULES, INVOICE_AMOUNT_RULES, INVOICE_LINE_AMOUNT_RULES, INVOICE_LINE_PAYMENT_AMOUNT_RULES } from "../_shared/invoice-amount-rules.ts";
import { customerReturnRules, RETURN_MTA_BASE, RETURN_MTA_TABLE } from "../ledger-inventory/customer-returns.ts";
import { stockCountRules } from "../ledger-inventory/count-adjustments.ts";

interface AccountReference { recordId?: string; number?: string }
interface LedgerSource { tableId: string; recordId: string; recordName?: string }
export interface LedgerPaymentCheck { source: LedgerSource; events: LedgerPaymentEvent[]; amount: string | null; date?: string }
export interface LedgerPosting {
  debitAccount: AccountReference;
  creditAccount: AccountReference;
  amount: string;
  invoiceRecordId?: string;
  debitInvoiceRecordId?: string;
  creditInvoiceRecordId?: string;
  vendorRecordId?: string;
  clientRecordId?: string;
  staffRecordId?: string;
  transactionRecordId?: string;
  poRecordId?: string;
  sourceRecordId?: string;
  sourceRecordIds?: string[];
  vendorRecordIds?: string[];
  clientRecordIds?: string[];
  staffRecordIds?: string[];
  transactionRecordIds?: string[];
  poRecordIds?: string[];
  invoiceRecordIds?: string[];
  debitInvoiceRecordIds?: string[];
  creditInvoiceRecordIds?: string[];
  stateRecordIds?: string[];
  stateCode?: string;
  notes?: string;
  branch?: string | string[];
  creditBranch?: string | string[];
  [key: string]: unknown;
}
interface JournalDisplayFields {
  invoiceLabels?: Record<string, string>;
  clientNames?: string[];
  vendorNames?: string[];
  referenceNumber?: string;
}

export interface LedgerPaymentEvent {
  inventoryLineRecordId?: string;
  inventoryReturnRecordId?: string;
  inventoryReturnPoId?: string;
  paymentRecordId?: string;
  invoiceRecordId?: string;
  invoiceLineRecordId?: string;
  depreciationRecordId?: string;
  prepayLogRecordId?: string;
  shippingRecordId?: string;
  depositInvoiceAmountCents?: number;
  depositFeeCutoverJournalId?: string;
  manualJournalRecordId?: string;
  loanRecordId?: string;
  source?: LedgerSource;
  eventType: "sent" | "cancelled" | "returned" | "reconciled" | "created" | "entry_requested" | "paid";
  entryDate: string;
  sourceDate?: string;
  customerSettlement?: CustomerSettlement;
  repostId?: string;
  paymentName?: string;
  vendorType?: string;
  referenceNumber?: string;
  paymentAmount?: string | null;
  paymentAccount?: AccountReference | null;
  categories: { ruleCode: string; entryKey?: string; transactionType: string; postings: LedgerPosting[]; notes?: string; reconciliationPaymentId?: string; display?: JournalDisplayFields }[];
  [key: string]: unknown;
}
export interface PostingResult {
  inventoryReturnPoId?: string;
  status?: "pending_review" | "rejected";
  requestId?: string;
  paymentRecordId?: string;
  invoiceRecordId?: string;
  invoiceLineRecordId?: string;
  depreciationRecordId?: string;
  prepayLogRecordId?: string;
  shippingRecordId?: string;
  loanRecordId?: string;
  eventType: string;
  results: { ruleCode: string; entryKey?: string; status: "posted" | "duplicate" | "noop"; journalEntryId?: string; reason?: string }[];
  journalEntryIds: string[];
  postedCount: number;
  duplicateCount: number;
}


interface Account { code: string; airtable_record_id: string | null; is_postable: boolean; is_bank?: boolean; subtype?: string | null }
interface Rule { rule_code: string; enabled: boolean }
interface Catalog { accounts: Map<string, Account>; sourceAccounts: Map<string, Account>; rules: Map<string, Rule> }
interface JournalHeader {
  id?: string;
  entry_date: string;
  requested_entry_date?: string;
  adjusts_entry_id?: string | null;
  source_date?: string;
  posting_request_id?: string | null;
  rule_code: string | null;
  transaction_type: string | null;
  source_event_type: string | null;
  description: string;
  notes: string | null;
  audit_link: string | null;
  source_system: string;
  source_table: string;
  source_record_id: string;
  source_entry_key: string;
  posting_cycle?: string | null;
  external_ref: string | null;
  source_record_name?: string | null;
  reconciliation_payment_record_id?: string;
  vendor_type?: string | null;
  client_names?: string[] | null;
  vendor_names?: string[] | null;
  invoice_labels?: Record<string, string>;
  reference_number?: string | null;
  status?: string;
  reverses_entry_id?: string | null;
}
interface JournalLine {
  account_code: string;
  offset_account_code: string | null;
  debit: string;
  credit: string;
  notes: string | null;
  audit_link: string | null;
  vendor_ref: string[];
  customer_ref: string[];
  order_ref: string[];
  po_ref: string[];
  invoice_ref: string[];
  employee_ref: string[];
  state_ref: string[];
  state_code: string | null;
  airtable_record_id: string | null;
  airtable_record_ids: string[];
  branch: string | null;
}

const PAYMENT_TABLE = "tblR61NG9i0giid28";
const INVOICE_TABLE = "tbldQXuqNEp8G5pfs";
const INVENTORY_LINE_TABLE = "tblWJa1fBZ5N3Gr2R";
const inventoryLineRules = new Set(["STK-02", "STK-05", "STK-06", "STK-11", ...Object.values(stockCountRules).map(rule => rule.code)]);
const inventoryBillRules = new Set(["STK-03A", "STK-03B", "STK-04A", "STK-04B"]);
const RETURN_PO_TABLE = "tbluu8xLl2sH5K6Bl";
const returnPoPairs = new Map([
  ["STK-09A", ["131.400", "004.010"]],
  ["STK-09B", ["004.014", "131.400"]],
  ["STK-09C", ["004.010", "131.400"]],
]);
const inventoryReturnRules = new Set<string>(Object.values(customerReturnRules).map(rule => rule.code));
const LEGACY_AMOUNT_ADJUSTMENT_PREFIX = "invoice-amount-adjustment:";
const AMOUNT_ADJUSTMENT_PREFIX = "amount-adjustment:";
const INVOICE_LINE_TABLE = "tblV26TC0f6CKDneL";
const DEPRECIATION_TABLE = "tblC0dbO5UMXzHma9";
const PREPAY_TABLE = "tbl1LgiUYt7Gc492d";
const SHIPPING_TABLE = "tblrnXm1HN9y6HPxY";
const FIN_URL = "https://airtable.com/app0Q1UMEdUeWl538";
const LINE_COLUMNS = ["entry_id", "line_no", "account_code", "offset_account_code", "debit", "credit", "notes", "audit_link", "vendor_ref", "customer_ref", "order_ref", "po_ref", "invoice_ref", "employee_ref", "state_ref", "state_code", "airtable_record_id", "airtable_record_ids", "branch"] as const;

// ==================== SERVICE ====================

/** Airtable owns category decisions and final account pairs. This transaction stores its complete event. */
export async function postPayment(sql: Sql, event: LedgerPaymentEvent, options: { allowAdditionalCategories?: boolean; transaction?: TransactionSql; approvalRequestId?: string; approvalEntryDate?: string; inventory?: boolean; inventoryReleaseDate?: string } = {}): Promise<PostingResult> {
  if (event.repostId !== undefined && (typeof event.repostId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(event.repostId)
      || !Array.isArray(event.categories) || !event.categories.length || new Set(event.categories.map(c => c?.ruleCode)).size !== 1))
    throw new PostingError("A repost requires one rule and a UUID.");
  const paymentId = optionalText(event.paymentRecordId);
  const invoiceId = optionalText(event.invoiceRecordId);
  const invoiceLineId = optionalText(event.invoiceLineRecordId);
  const depreciationId = optionalText(event.depreciationRecordId);
  const prepayLogId = optionalText(event.prepayLogRecordId);
  const shippingId = optionalText(event.shippingRecordId);
  const manualId = optionalText(event.manualJournalRecordId);
  const loanId = optionalText(event.loanRecordId);
  const inventoryLineId = optionalText(event.inventoryLineRecordId);
  const returnPoId = optionalText(event.inventoryReturnPoId);
  const inventoryReturnId = optionalText(event.inventoryReturnRecordId);
  if (loanId && !/^rec[A-Za-z0-9]{14}$/.test(loanId)) throw new PostingError("loanRecordId must be a FIN Airtable record ID.");
  if (manualId && !/^rec[A-Za-z0-9]{14}$/.test(manualId)) throw new PostingError("manualJournalRecordId must be a FIN Airtable record ID.");
  if (shippingId && !/^rec[A-Za-z0-9]{14}$/.test(shippingId)) throw new PostingError("shippingRecordId must be a FIN Airtable record ID.");
  if ([invoiceLineId, depreciationId, prepayLogId, shippingId, manualId, loanId, inventoryLineId, inventoryReturnId, returnPoId].filter(Boolean).length > 1) throw new PostingError("A record event must identify only one source record type.");
  const recordTable = returnPoId ? RETURN_PO_TABLE : inventoryReturnId ? RETURN_MTA_TABLE : inventoryLineId ? INVENTORY_LINE_TABLE : loanId ? LOAN_TABLE : manualId ? MANUAL_TABLE : invoiceLineId ? INVOICE_LINE_TABLE : depreciationId ? DEPRECIATION_TABLE : prepayLogId ? PREPAY_TABLE : shippingId ? SHIPPING_TABLE : null;
  const invoiceEvent = !recordTable && ["created", "entry_requested", "paid"].includes(event.eventType);
  if (manualId) {
    if (event.eventType !== "entry_requested" || paymentId || invoiceId) throw new PostingError("A manual journal requires eventType entry_requested and its own source identity.");
    if (!Array.isArray(event.categories) || event.categories.length !== 1 || event.categories[0]?.ruleCode !== "MAN-01" || event.categories[0]?.entryKey || !Array.isArray(event.categories[0]?.postings) || !event.categories[0].postings.length) throw new PostingError("A manual entry must contain one whole MAN-01 journal with its line pairs.");
  } else if (invoiceLineId) {
    if (!/^rec[A-Za-z0-9]{14}$/.test(invoiceLineId)) throw new PostingError("invoiceLineRecordId must be a FIN Airtable record ID.");
    if (event.eventType !== "entry_requested" || paymentId || invoiceId) throw new PostingError("An invoice-line event requires eventType entry_requested and must not supply paymentRecordId or invoiceRecordId; put the parent invoice on posting references.");
  } else if (recordTable) {
    if (event.eventType !== "created" || paymentId || invoiceId) throw new PostingError("A loan, depreciation, prepay-log or shipping-record event requires eventType created and must not supply paymentRecordId or invoiceRecordId.");
  } else if (invoiceEvent) {
    if (!invoiceId) throw new PostingError("invoiceRecordId is required for an invoice event.");
    if (paymentId) throw new PostingError("An invoice event must not supply paymentRecordId.");
  } else {
    if (!paymentId) throw new PostingError("paymentRecordId is required.");
    if (invoiceId) throw new PostingError("Use source for a payment-triggered invoice packet; invoiceRecordId is reserved for invoice events.");
  }
  validateDate(event.entryDate);
  if (event.sourceDate) validateDate(event.sourceDate);
  if (!["sent", "cancelled", "returned", "reconciled", "created", "entry_requested", "paid"].includes(event.eventType)) throw new PostingError("Unsupported ledger event type.");
  if (!Array.isArray(event.categories)) throw new PostingError("categories must be an array.");
  if (returnPoId || event.categories.some(c => returnPoPairs.has(c?.ruleCode))) {
    const [category] = event.categories;
    if (!options.inventory || !returnPoId || !/^rec[A-Za-z0-9]{14}$/.test(returnPoId) ||
        event.categories.length !== 1 || !returnPoPairs.has(category?.ruleCode) || category.entryKey || event.repostId)
      throw new PostingError("A Return PO requires one inventory transition with its own PO identity.");
  }
  if (event.categories.some(c => c?.ruleCode === "STK-09"))
    throw new PostingError("Vendor returns require a Return PO instead of a return MTA.");
  const inventoryBill = event.categories.some(category => inventoryBillRules.has(category?.ruleCode));
  const inventoryPayment = event.categories.some(category => category?.ruleCode === "STK-07");
  if (inventoryPayment && (!options.inventory || !paymentId || recordTable || event.eventType !== "sent" ||
      event.categories.length !== 1 || event.categories[0].entryKey))
    throw new PostingError("STK-07 requires one verified whole vendor payment.");
  if (inventoryLineId && (!options.inventory || !/^rec[A-Za-z0-9]{14}$/.test(inventoryLineId) ||
      event.categories.length !== 1 || !inventoryLineRules.has(event.categories[0]?.ruleCode)))
    throw new PostingError("Inventory line postings require a verified OPS PO line.");
  if (event.categories.some(category => inventoryLineRules.has(category?.ruleCode)) && !inventoryLineId)
    throw new PostingError("Inventory line categories require an OPS PO line source.");
  if (inventoryReturnId && (!options.inventory || !/^rec[A-Za-z0-9]{14}$/.test(inventoryReturnId) ||
      event.categories.length !== 1 || !inventoryReturnRules.has(event.categories[0]?.ruleCode) || event.repostId))
    throw new PostingError("Inventory returns require one verified Schedule return MTA and disposition.");
  if (event.categories.some(category => inventoryReturnRules.has(category?.ruleCode)) && !inventoryReturnId)
    throw new PostingError("Customer return categories require a Schedule return MTA source.");
  if (inventoryBill && (!options.inventory || !invoiceEvent || event.eventType !== "created" ||
      event.categories.some(category => !inventoryBillRules.has(category?.ruleCode)) ||
      !event.categories.some(category => ["STK-04A", "STK-04B"].includes(category?.ruleCode))))
    throw new PostingError("Inventory bill postings require one complete FIN vendor bill.");
  let sourceCalculatedDeposit: string | undefined;
  if (shippingId && event.depositInvoiceAmountCents === undefined) {
    const category = event.categories[0];
    let key: unknown;
    try { key = JSON.parse(category?.entryKey ?? ""); }
    catch { throw new PostingError("Shipment requires a deposit invoice and source value."); }
    const taxPostings = category?.postings?.filter(posting => isSalesTaxPayable(posting?.creditAccount?.number)) ?? [];
    if (event.categories.length !== 1 || category?.ruleCode !== "INV-14" ||
        !Array.isArray(key) || key.length !== 3 || !/^rec[A-Za-z0-9]{14}$/.test(key[0]) || key[2] !== "airtable-history" ||
        !Number.isSafeInteger(key[1]) || key[1] <= 0 || !Array.isArray(category.postings) ||
        category.postings.length < 1 || category.postings.length > 4 || taxPostings.length > 1 ||
        new Set(category.postings.map(posting => posting?.creditAccount?.number)).size !== category.postings.length ||
        category.postings.some(posting => posting?.debitAccount?.number !== "221.100" ||
          (!["004.001", "004.002", "004.003"].includes(posting.creditAccount?.number ?? "") &&
            !isSalesTaxPayable(posting.creditAccount?.number)) ||
          posting.debitAccount.recordId || posting.creditAccount?.recordId ||
          posting.invoiceRecordId !== key[0] || !posting.invoiceRecordIds?.every(id => id === key[0]) ||
          posting.debitInvoiceRecordId || posting.creditInvoiceRecordId ||
          posting.debitInvoiceRecordIds?.length || posting.creditInvoiceRecordIds?.length ||
          parseCents(posting.amount) <= 0n) ||
        category.postings.filter(posting => !isSalesTaxPayable(posting.creditAccount.number))
          .reduce((sum, posting) => sum + parseCents(posting.amount), 0n) > BigInt(key[1]))
      throw new PostingError("Shipment must supply one deposit-linked release split within the shipment value.");
    sourceCalculatedDeposit = key[0];
  }
  if (!manualId && event.categories.some(category => category?.ruleCode === "MAN-01")) throw new PostingError("MAN-01 requires a manual journal source.");
  const loanFunding = (code: string) => code === "PAY-31" || code === "PAY-33";
  if (loanId && (event.categories.length !== 1 || !loanFunding(event.categories[0]?.ruleCode)))
    throw new PostingError("A loan record requires one loan funding category.");
  if (event.categories.some(category => (loanFunding(category?.ruleCode) && !loanId) || (category?.ruleCode === "PAY-16" && !invoiceLineId)))
    throw new PostingError("Loan categories require the matching loan or invoice-line source.");
  const triggerId = returnPoId ?? inventoryReturnId ?? inventoryLineId ?? loanId ?? manualId ?? invoiceLineId ?? depreciationId ?? prepayLogId ?? shippingId ?? (invoiceEvent ? invoiceId! : paymentId!);
  const source = resolveSource(event, triggerId, invoiceEvent, recordTable);
  const sourceUrl = inventoryReturnId ? `https://airtable.com/${RETURN_MTA_BASE}` :
    (inventoryLineId || returnPoId) ? "https://airtable.com/appHRH3XsxSDnNc6u" : FIN_URL;
  const auditLink = `${sourceUrl}/${source.tableId}/${source.recordId}`;

  const execute = async (tx: TransactionSql): Promise<PostingResult> => {
    await tx`set local role service_role`;
    if (options.allowAdditionalCategories) await tx`set local statement_timeout='15s'`;
    await lockLedgerSource(tx,source);
    if (inventoryPayment) {
      const postings = event.categories[0].postings;
      const invoices = [...new Set(postings.map(posting => posting.invoiceRecordId ?? posting.debitInvoiceRecordId ?? ""))].sort();
      if (!invoices.length || invoices.some(id => !/^rec[A-Za-z0-9]{14}$/.test(id)) ||
          postings.some(posting => posting.debitAccount?.number !== "211.100" || parseCents(posting.amount) <= 0n)) {
        throw new PostingError("Inventory payment must allocate positive amounts to identified vendor bills.");
      }
      for (const recordId of invoices) await lockLedgerSource(tx, { tableId: INVOICE_TABLE, recordId });
      const [eligible] = await tx<{ count: number }[]>`select count(distinct e.source_record_id)::int as count
        from public.journal_entries e join public.journal_lines l on l.entry_id=e.id and l.account_code='211.100' and l.credit>0
        where e.source_table=${INVOICE_TABLE} and e.source_record_id=any(${invoices}::text[])
          and e.rule_code in ('STK-04A','STK-04B','EXP-15') and e.status='posted' and e.reverses_entry_id is null
          and e.entry_date<=${event.entryDate}::date and not exists (
            select from public.journal_entries rev where rev.reverses_entry_id=e.id and rev.status in ('posted','pending'))`;
      if (eligible.count !== invoices.length) throw new PostingError("A vendor bill is no longer payable on this date.", "23505");
    }
    if (loanId && (await postedLoanOpeningLines(tx, loanId)).length)
      throw new PostingError("This loan has a posted opening balance. Review that journal before posting new funding.", "23505");
    if (sourceCalculatedDeposit) {
      await lockLedgerSource(tx, { tableId: INVOICE_TABLE, recordId: sourceCalculatedDeposit });
      const tax = event.categories[0].postings.find(posting => isSalesTaxPayable(posting.creditAccount.number));
      if (tax) {
        const [prior] = await tx<{ found: boolean }[]>`select exists (
          select from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
          where ((e.rule_code='INV-12' and e.source_table=${INVOICE_TABLE} and e.source_record_id=${sourceCalculatedDeposit})
              or (e.rule_code='INV-14' and e.source_table=${SHIPPING_TABLE} and e.source_record_id<>${shippingId!}
                and ${sourceCalculatedDeposit}=any(l.invoice_ref)))
            and e.status in ('posted','pending') and l.account_code in ('212.100','212.200','212.300') and l.credit>0
            and not exists (select from public.journal_entries r where r.reverses_entry_id=e.id and r.status='posted')
        ) as found`;
        if (prior.found) throw new PostingError("Sales tax is already recorded on this deposit or another shipment.", "23505");
      }
      const fee = await postedDepositFees(tx, sourceCalculatedDeposit);
      if (options.approvalRequestId) {
        await verifyDepositFeeCutover(tx, event, options.approvalEntryDate ?? event.entryDate);
      } else {
        if (event.depositFeeCutoverJournalId !== undefined)
          throw new PostingError("A shipment cannot provide its own 2026 deposit fee adjustment.");
        if (fee) {
          if (event.entryDate < fee.date) throw new PostingError("Shipment predates the linked 2026 deposit fee release.");
          const category = event.categories[0];
          const postings = subtractPrepostedFees(category.postings, BigInt(fee.coordination), BigInt(fee.freight));
          event = { ...event, depositFeeCutoverJournalId: fee.id, categories: [{ ...category, postings }] };
        }
      }
      const prefix = JSON.stringify([sourceCalculatedDeposit]).slice(0, -1) + ",";
      const [legacy] = await tx`select exists (
        select 1 from public.journal_entries
        where rule_code='INV-14' and source_table=${SHIPPING_TABLE} and status in ('posted','pending')
          and reverses_entry_id is null and starts_with(source_entry_key, ${prefix})
          and right(source_entry_key, length(',"airtable-history"]')) <> ',"airtable-history"]'
      ) as found`;
      if (legacy.found) throw new PostingError("This deposit has legacy shipment releases. Reconcile its existing shipment history before applying the new freight split.", "23505");
    }
    const accounts = await tx<Account[]>`select code, airtable_record_id, is_postable from public.accounts`;
    const rules = await tx<Rule[]>`select rule_code, enabled from public.ledger_rules`;
    const catalog: Catalog = {
      accounts: new Map(accounts.map((account) => [account.code, account])),
      sourceAccounts: new Map(accounts.filter((account) => account.airtable_record_id).map((account) => [account.airtable_record_id!, account])),
      rules: new Map(rules.map((rule) => [rule.rule_code, rule])),
    };
    // Historical reversal links remain read-only replay guards; new events only insert supplied pairs.
    const headers = await tx<JournalHeader[]>`select e.id::text, e.entry_date::text, r.accounting_date::text as requested_entry_date, e.source_date::text, e.rule_code, e.transaction_type, e.source_event_type,
      e.description, e.notes, e.audit_link, e.status, e.reverses_entry_id::text, e.adjusts_entry_id::text,
      e.source_system, e.source_table, e.source_record_id, e.source_entry_key, e.posting_cycle::text, e.external_ref
      from public.journal_entries e left join public.ledger_posting_requests r on r.id=e.posting_request_id where
      (e.source_system='airtable' and e.source_table=${source.tableId} and e.source_record_id=${source.recordId})
      or e.reverses_entry_id in (select o.id from public.journal_entries o where
        o.source_system='airtable' and o.source_table=${source.tableId} and o.source_record_id=${source.recordId} and o.reverses_entry_id is null)
      order by e.entry_number desc`;
    const seen = new Set<string>();
    for (const category of event.categories) {
      const ruleCode = optionalText(category?.ruleCode);
      const entryKey = optionalText(category?.entryKey) ?? "";
      const identity = JSON.stringify([ruleCode, entryKey]);
      if (!ruleCode || seen.has(identity)) throw new PostingError("Each category must have a distinct ruleCode and entryKey pair.");
      if (entryKey && entryKey !== entryKey.trim()) throw new PostingError("entryKey must not have surrounding whitespace.");
      if (!catalog.rules.has(ruleCode)) throw new PostingError(`Unknown journal rule ${ruleCode}.`);
      if (!optionalText(category.transactionType)?.trim()) throw new PostingError("transactionType must be nonempty text.");
      if (!Array.isArray(category.postings)) throw new PostingError("postings must be an array.");
      seen.add(identity);
    }
    const result: PostingResult = { ...(returnPoId ? { inventoryReturnPoId: returnPoId } : loanId ? {loanRecordId:loanId} : invoiceLineId ? { invoiceLineRecordId: invoiceLineId } : depreciationId ? { depreciationRecordId: depreciationId } : prepayLogId ? { prepayLogRecordId: prepayLogId } : shippingId ? { shippingRecordId: shippingId } : invoiceEvent ? { invoiceRecordId: invoiceId! } : { paymentRecordId: paymentId! }), eventType: event.eventType, results: [], journalEntryIds: [], postedCount: 0, duplicateCount: 0 };
    const history = headers.filter(header => header.status !== "pending" && header.status !== "rejected" && !header.reverses_entry_id && header.source_system === "airtable" && header.source_table === source.tableId && header.source_record_id === source.recordId);
    if (loanId && !event.repostId && history.some(entry => entry.rule_code !== event.categories[0].ruleCode))
      throw new PostingError("This loan already has a funding journal under a different setup.", "23505");
    const postedReversal = (entry: JournalHeader) => headers.some(reversal => reversal.reverses_entry_id === entry.id && reversal.status === "posted");
    if (sourceCalculatedDeposit && headers.some(header =>
      header.rule_code === "INV-14" && !header.reverses_entry_id &&
      (header.status === "posted" || header.status === "pending") && !postedReversal(header) &&
      (!event.repostId || header.posting_cycle === event.repostId) &&
      header.source_entry_key !== event.categories[0].entryKey)) {
      throw new PostingError("This shipping record already has a release. Review it before changing its valuation.", "23505");
    }
    const cycles = new Map<string | null, string | null>();
    for (const header of history) if (!cycles.has(header.rule_code)) cycles.set(header.rule_code, header.posting_cycle ?? null);
    const current = history.filter(header => (header.posting_cycle ?? null) === cycles.get(header.rule_code));
    const bookedInventory = current.filter(header => header.rule_code === "STK-04A" || header.rule_code === "STK-04B");
    const bookedExpense = current.filter(header => header.rule_code === "EXP-15");
    const plannedInventory = [...new Set(event.categories.filter(category =>
      category.ruleCode === "STK-04A" || category.ruleCode === "STK-04B").map(category => category.ruleCode))].sort();
    if ((inventoryBill && bookedExpense.length && (bookedExpense.length !== 1 || bookedExpense[0].source_entry_key ||
          bookedInventory.length || plannedInventory.includes("STK-04B"))) ||
        (event.categories.some(category => category?.ruleCode === "EXP-15") && bookedInventory.length))
      throw new PostingError("This vendor bill already has a journal under another inventory posting rule.", "23505");
    if (inventoryBill && bookedInventory.length &&
        JSON.stringify([...new Set(bookedInventory.map(header => header.rule_code))].sort()) !== JSON.stringify(plannedInventory))
      throw new PostingError("The posted bill's inventory classification changed. Review the original journal.", "23505");
    if (event.repostId) {
      const prior = current.filter(header => header.rule_code === event.categories[0].ruleCode);
      const retry = prior.length > 0 && prior.every(header => header.posting_cycle === event.repostId);
      if (!retry && (!prior.length || prior.some(header => header.status !== "posted" || !postedReversal(header)) ||
          history.some(header => header.posting_cycle === event.repostId)))
        throw new PostingError("Repost requires the current journals for this rule to be fully reversed.", "23505");
    }
    const originals = current.filter(header => !isAmountAdjustment(header) && (!event.repostId || header.posting_cycle === event.repostId));
    const legacyVendorPayments = originals.filter(header => header.rule_code === "EXP-16" || header.rule_code === "PAY-08");
    if (inventoryPayment && (legacyVendorPayments.length > 1 || legacyVendorPayments.some(header => header.source_entry_key) ||
        (legacyVendorPayments.length && originals.some(header => header.rule_code === "STK-07"))))
      throw new PostingError("This vendor payment already has multiple journal groups. Review its original settlement.", "23505");
    if (originals.some(header => header.rule_code === "STK-07") &&
        event.categories.some(category => category.ruleCode === "EXP-16" || category.ruleCode === "PAY-08"))
      throw new PostingError("This vendor payment has already been posted by inventory.", "23505");
    if (originals.some((header) => !header.source_event_type)) throw new PostingError("Existing source journals lack lifecycle metadata; review them before replaying this event.", "23505");
    // A classification change must never create a second AP debit for the same invoice.
    if (source.tableId === INVOICE_TABLE) {
      const owners = new Set([...originals.map(h => h.rule_code), ...event.categories.map(c => c.ruleCode)]);
      if (owners.has("EXP-37") && owners.has("INV-08"))
        throw new PostingError("A vendor credit and a purchase rebate cannot both post for one invoice.", "23505");
    }
    const priorRules = originals.filter((header) => header.source_event_type === event.eventType).map((header) => JSON.stringify([header.rule_code, header.source_entry_key])).sort();
    const plans: { header: JournalHeader; lines: JournalLine[] }[] = [];
    const currentRules: string[] = [];
    for (const category of event.categories) {
      const ruleCode = category.ruleCode;
      const entryKey = optionalText(category.entryKey) ?? "";
      if ([AMOUNT_ADJUSTMENT_PREFIX, LEGACY_AMOUNT_ADJUSTMENT_PREFIX].some(prefix => entryKey.startsWith(prefix)))
        throw new PostingError("This entry key is reserved for ledger amount adjustments.");
      const reconciliationPayment = category.reconciliationPaymentId;
      if (reconciliationPayment !== undefined && (ruleCode !== "PAY-16" || source.tableId !== INVOICE_LINE_TABLE ||
        typeof reconciliationPayment !== "string" || !/^rec[A-Za-z0-9]{14}$/.test(reconciliationPayment))) {
        throw new PostingError("A reconciliation payment link requires a verified loan settlement record ID.");
      }
      const resultIdentity = { ruleCode, ...(entryKey ? { entryKey } : {}) };
      const lines = expandPostings(source, category.postings, catalog, auditLink);
      if (returnPoId) {
        const [dr, cr] = returnPoPairs.get(ruleCode)!;
        if (!lines.length || lines.some((line, i) => line.account_code !== (i % 2 ? cr : dr) ||
            parseCents(i % 2 ? line.credit : line.debit) <= 0n || (i % 2 && line.branch !== lines[i-1].branch)))
          throw new PostingError("Return PO cost must use positive matching branch pairs for this transition.");
        if (ruleCode !== "STK-09A") {
          const opening = originals.find(h => h.rule_code === "STK-09A");
          if (!opening?.id || opening.status !== "posted" || postedReversal(opening) ||
              (options.approvalEntryDate ?? event.entryDate) < opening.entry_date ||
              headers.some(h => h.rule_code === (ruleCode === "STK-09B" ? "STK-09C" : "STK-09B") &&
                (h.status === "posted" || h.status === "pending")))
            throw new PostingError("Completion or cancellation requires an open vendor return.", "23505");
          if (pendingByBranch(await readLines(tx, opening.id)) !== pendingByBranch(lines))
            throw new PostingError("Closing cost and branch must match the original Return PO.", "23505");
        }
      }
      if (originals.some(header => header.rule_code === ruleCode && Boolean(header.source_entry_key) !== Boolean(entryKey))) throw new PostingError("Source category already exists with different entry grouping; review the posted journal before splitting or combining it.", "23505");
      const inventoryAccrual = inventoryBill && ["STK-04A", "STK-04B"].includes(ruleCode) && !entryKey && !event.repostId;
      const existing = originals.find(header => header.rule_code === ruleCode && header.source_entry_key === entryKey) ??
        (inventoryAccrual && ruleCode === "STK-04A"
          ? originals.find(header => header.rule_code === "EXP-15" && !header.source_entry_key)
          : inventoryPayment ? legacyVendorPayments[0] : undefined);
      if (!lines.length) {
        if (existing) throw new PostingError("Source journal already exists; a zero replay cannot remove posted activity.", "23505");
        result.results.push({ ...resultIdentity, status: "noop", reason: "zero_amount" });
        continue;
      }
      currentRules.push(JSON.stringify([ruleCode, entryKey]));
      // Only the inventory worker can supply a verified receipt date, never a webhook body.
      const release = options.inventory && (ruleCode === "STK-03A" || ruleCode === "STK-03B");
      const entryDate = release && options.inventoryReleaseDate ? options.inventoryReleaseDate : event.entryDate;
      validateDate(entryDate);
      if (entryDate < event.entryDate) throw new PostingError("A receipt release cannot precede its invoice.");
      const header = { ...postingHeader(source, event, category, auditLink),
        entry_date: options.approvalEntryDate ?? entryDate, posting_request_id: options.approvalRequestId ?? null,
        posting_cycle: event.repostId ?? existing?.posting_cycle ?? null };
      if (existing) {
        if (existing.status !== "posted" || headers.some((reversal) => reversal.reverses_entry_id === existing.id && reversal.status === "posted")) {
          throw new PostingError("Source journal is draft or historically reversed; review the source before posting a correction.", "23505");
        }
        const actual = await readLines(tx, existing.id!);
        const adjustments = current.filter(entry => adjustsJournal(entry, existing));
        const adjusted = adjustments.length > 0;
        const comparisonLines = adjusted ? [...actual, ...(await Promise.all(adjustments.map(entry => readLines(tx, entry.id!)))).flat()] : actual;
        const prior = adjusted ? netLines(normalizeReclassifiedBill(comparisonLines, adjustments)) : actual;
        if (inventoryAccrual) {
          // Later invoices can prove a more detailed merchandise split. Preserve the original
          // journal when the booked date and account totals of the vendor bill still agree.
          const verifiedLegacy = existing.rule_code === "EXP-15" && existing.source_event_type === "entry_requested";
          const comparison = verifiedLegacy ? "legacy-bill" : undefined;
          if ((existing.requested_entry_date ?? existing.entry_date) !== header.entry_date ||
              (!verifiedLegacy && existing.source_event_type !== header.source_event_type) ||
              inventoryAccountTotals(prior, comparison) !== inventoryAccountTotals(lines, comparison))
            throw new PostingError("The posted vendor bill date, amount, or accounts changed. Review the source bill.", "23505");
        } else if (inventoryPayment && existing.rule_code !== "STK-07") {
          if ((existing.requested_entry_date ?? existing.entry_date) !== header.entry_date ||
              existing.source_event_type !== "sent" || inventoryAccountTotals(prior, "payment") !== inventoryAccountTotals(lines, "payment"))
            throw new PostingError("The posted vendor payment date, amount, account, or invoice allocation changed.", "23505");
        } else {
          const expected = retainPostedClassification(ruleCode, actual, lines);
          assertReplay(existing, header, prior, adjusted ? netLines(expected) : expected, adjusted);
        }
        result.results.push({ ...resultIdentity, status: "duplicate", journalEntryId: existing.id! });
        result.journalEntryIds.push(existing.id!);
        result.duplicateCount++;
      } else {
        if (!catalog.rules.get(ruleCode)!.enabled) throw new PostingError(`Journal rule ${ruleCode} is disabled for new postings.`);
        validateLines(lines, catalog);
        plans.push({ header, lines });
      }
    }
    for (const ruleCode of new Set(event.categories.map(category => category.ruleCode))) {
      const keys = event.categories.filter(category => category.ruleCode === ruleCode).map(category => category.entryKey || "");
      if (keys.includes("") && keys.some(Boolean)) throw new PostingError("A category cannot mix whole-category and keyed entries.");
    }
    if ((!options.allowAdditionalCategories || event.repostId) && priorRules.length && JSON.stringify(priorRules) !== JSON.stringify(currentRules.sort())) {
      throw new PostingError("Source event already exists with different categories; review the changed event.", "23505");
    }
    let reviewRequestId: string | undefined;
    if (plans.length) {
      await guardVendorCreditUse(tx, plans);
      if (event.customerSettlement) await verifyCustomerSettlement(tx, source.recordId, event.customerSettlement, options.approvalEntryDate ?? event.entryDate);
      const [cancelled] = await tx`select 1 from ledger_private.ledger_source_cancellations
        where source_table=${source.tableId} and source_record_id=${source.recordId}`;
      if (cancelled && !event.repostId) throw new PostingError("Source was cancelled or historically reversed; restoring it is not implemented.", "23505");
      const held = await holdForReview(tx,{kind:"posting",source,eventType:event.eventType,date:event.entryDate,payload:event,allowAdditionalCategories:options.allowAdditionalCategories},options.approvalRequestId);
      if (held) {
        if (held.status === "rejected" || held.journalIds.length)
          return {...result, status: held.status, requestId: held.requestId,
            journalEntryIds: held.status === "pending_review" ? [...result.journalEntryIds, ...held.journalIds] : []};
        reviewRequestId = held.requestId;
      }
    }
    const pendingIds: string[] = [];
    for (const plan of plans) {
      const id = await createEntry(tx, {...plan.header, posting_request_id: reviewRequestId ?? plan.header.posting_request_id}, plan.lines, reviewRequestId ? "pending" : "posted");
      result.journalEntryIds.push(id);
      if (reviewRequestId) {
        pendingIds.push(id);
        continue;
      }
      result.results.push({ ruleCode: plan.header.rule_code!, ...(plan.header.source_entry_key ? { entryKey: plan.header.source_entry_key } : {}), status: "posted", journalEntryId: id });
      result.postedCount++;
    }
    if (reviewRequestId) {
      await recordPendingJournals(tx, reviewRequestId, pendingIds);
      return {...result, status: "pending_review", requestId: reviewRequestId};
    }
    return result;
  };
  return options.transaction ? execute(options.transaction) : sql.begin(execute);
}

function isAmountAdjustment(header: JournalHeader): boolean {
  return header.source_entry_key.startsWith(AMOUNT_ADJUSTMENT_PREFIX) ||
    (header.source_table === INVOICE_TABLE && header.source_entry_key.startsWith(LEGACY_AMOUNT_ADJUSTMENT_PREFIX));
}

function adjustsJournal(adjustment: JournalHeader, original: JournalHeader): boolean {
  return adjustment.rule_code === original.rule_code &&
    (adjustment.source_entry_key.startsWith(`${AMOUNT_ADJUSTMENT_PREFIX}${original.id}:`) ||
      (!original.source_entry_key && adjustment.source_table === INVOICE_TABLE &&
        adjustment.source_entry_key.startsWith(LEGACY_AMOUNT_ADJUSTMENT_PREFIX)));
}

function normalizeReclassifiedBill(lines: JournalLine[], adjustments: JournalHeader[]): JournalLine[] {
  // Reclassification offsets describe the transfer, while other offsets describe the bill.
  // The account, amount and source allocations still have to match after netting the transfer.
  return adjustments.some(entry => entry.rule_code === "EXP-33" && entry.source_entry_key.includes(":expense-reclass:"))
    ? lines.map(line => ({ ...line, offset_account_code: null }))
    : lines;
}

function retainPostedClassification(ruleCode: string, original: JournalLine[], lines: JournalLine[]): JournalLine[] {
  // Preserve a reviewed branch when a rebate invoice has no source branch on replay.
  if (ruleCode === "EXP-37" && original.length === 2 && original[0].branch &&
      original[0].branch === original[1].branch && lines.every(line => !line.branch)) {
    return lines.map(line => ({ ...line, branch: original[0].branch }));
  }
  // Some historical EXP-23 payments were booked directly to expense before monthly accruals began.
  if (ruleCode !== "EXP-23" || !original.some(line => line.account_code === "005.103") ||
      original.some(line => line.account_code === "241.300")) return lines;
  return lines.map(line => ({
    ...line,
    account_code: line.account_code === "241.300" ? "005.103" : line.account_code,
    offset_account_code: line.offset_account_code === "241.300" ? "005.103" : line.offset_account_code,
  }));
}

function signedLineCents(line: JournalLine): bigint {
  return parseCents(line.debit) - parseCents(line.credit);
}

// A payment can settle multiple bills using the same credit. Reserve pending uses too.
async function guardVendorCreditUse(tx: TransactionSql, plans: {header: JournalHeader; lines: JournalLine[]}[]) {
  const uses = new Map<string, bigint>();
  for (const {header, lines} of plans) {
    if (header.rule_code !== "PAY-11" && header.rule_code !== "PAY-13") continue;
    for (const line of lines) {
      if (line.account_code !== "211.100" || parseCents(line.credit) <= 0n) continue;
      if (line.invoice_ref.length !== 1) throw new PostingError("Identify one source credit or refund per AP settlement line.");
      const id = line.invoice_ref[0];
      uses.set(id, (uses.get(id) ?? 0n) + parseCents(line.credit));
    }
  }
  for (const id of [...uses.keys()].sort()) {
    await lockLedgerSource(tx, {tableId:INVOICE_TABLE, recordId:id});
    const [balance] = await tx`select sum(l.debit-l.credit)::text as remaining
      from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
      where l.account_code='211.100' and l.invoice_ref=${[id]}::text[]
        and e.rule_code in ('INV-08','EXP-32','EXP-37','PAY-11','PAY-13') and e.reverses_entry_id is null
        and (e.status='posted' or (e.status='pending' and e.rule_code in ('PAY-11','PAY-13')))
        and not exists (select 1 from public.journal_entries r where r.reverses_entry_id=e.id and r.status='posted')
      having bool_or(e.rule_code in ('INV-08','EXP-32','EXP-37'))`;
    // Pre-cutover source credits can exist only in FIN. Their source check lives in the payment calculator.
    if (balance && uses.get(id)! > parseCents(balance.remaining))
      throw new PostingError("Payment exceeds the unused vendor credit or refund.", "23505");
  }
}

function pendingByBranch(lines: JournalLine[]) {
  const totals = new Map<string, bigint>();
  for (const line of lines) {
    if (line.account_code !== "131.400") continue;
    const branch = line.branch ?? "";
    totals.set(branch, (totals.get(branch) ?? 0n) + parseCents(line.debit) + parseCents(line.credit));
  }
  return JSON.stringify([...totals].map(([branch, cents]) => [branch, String(cents)]).sort());
}

function inventoryAccountTotals(lines: JournalLine[], mode?: "payment" | "legacy-bill"): string {
  const totals = new Map<string, bigint>();
  for (const line of lines) {
    // Legacy bill cost remains in its originally posted merchandise and freight accounts.
    const account = mode === "legacy-bill" && line.account_code === "922.000" ? "004.010" : line.account_code;
    const key = mode === "payment" ? JSON.stringify([account, [...line.invoice_ref].sort()]) : account;
    totals.set(key, (totals.get(key) ?? 0n) + signedLineCents(line));
  }
  return [...totals].filter(([, cents]) => cents !== 0n).sort(([a], [b]) => a.localeCompare(b))
    .map(([account, cents]) => `${account}:${cents}`).join(",");
}

function lineIdentity(line: JournalLine): string {
  return canonicalLines([{ ...line, debit: "0.00", credit: "0.00" }], false);
}

function allocationIdentity(line: JournalLine): string {
  return lineIdentity({ ...line, account_code: "", branch: null, offset_account_code: null });
}

function netLines(lines: JournalLine[]): JournalLine[] {
  const byIdentity = new Map<string, JournalLine>();
  for (const line of lines) {
    const identity = lineIdentity(line);
    const previous = byIdentity.get(identity);
    byIdentity.set(identity, withSignedCents(line, signedLineCents(line) + (previous ? signedLineCents(previous) : 0n)));
  }
  return [...byIdentity.values()].filter(line => signedLineCents(line) !== 0n);
}

function withSignedCents(line: JournalLine, cents: bigint): JournalLine {
  return { ...line, debit: formatCents(cents > 0n ? cents : 0n), credit: formatCents(cents < 0n ? -cents : 0n) };
}

function differenceLines(desired: JournalLine[], posted: JournalLine[]): JournalLine[] {
  return netLines([...desired, ...posted.map(line => withSignedCents(line, -signedLineCents(line)))]);
}

function cashMovement(lines: JournalLine[], expected: string, catalog: Catalog, netCardRebate = false) {
  const cash = lines.filter(line => {
    const account = catalog.accounts.get(line.account_code);
    return account?.is_bank || account?.subtype === "credit_card";
  });
  const account = cash[0]?.account_code;
  const cents = cash.reduce((sum, line) => sum + signedLineCents(line), 0n);
  const positive = cents > 0n;
  const expectedCents = parseCents(expected);
  if (!account || !cents || (positive ? cents : -cents) !== (expectedCents < 0n ? -expectedCents : expectedCents) ||
      cash.some(line => line.account_code !== account || (!netCardRebate && (signedLineCents(line) > 0n) !== positive)))
    throw new PostingError("Payment rules do not account for the entire amount on one cash or card account. Review its allocations.");
  return { account, positive };
}

export async function adjustInvoiceAmount(sql: Sql, event: LedgerPaymentEvent, baseline: string, target: string, writeback = false): Promise<number> {
  const source = event.source, [category] = event.categories;
  if (!source || source.tableId !== INVOICE_TABLE || source.recordId !== event.invoiceRecordId ||
      (event.eventType !== "created" && event.eventType !== "entry_requested") ||
      event.categories.length !== 1 || !INVOICE_AMOUNT_RULES.has(category.ruleCode) || parseCents(target) === 0n ||
      category.entryKey || category.postings.length !== 1 || category.postings[0].amount !== target)
    throw new PostingError("The invoice no longer matches a supported whole-invoice amount rule.");
  return adjustSourceAmount(sql, source, [{
    ...event,
    categories: [{ ...category, postings: [{ ...category.postings[0], amount: baseline }] }],
  }], [event], { writebackAmount: writeback ? target : undefined });
}

interface AmountAdjustmentOptions {
  postedRules?: string[];
  snapshotAmount?: string;
  writebackAmount?: string;
  previousCashAmount?: string;
  paymentChecks?: LedgerPaymentCheck[];
  transaction?: TransactionSql;
  verifyOnly?: boolean;
}

export async function adjustSourceAmount(
  sql: Sql, source: LedgerSource, previous: LedgerPaymentEvent[], desired: LedgerPaymentEvent[], options: AmountAdjustmentOptions = {},
): Promise<number> {
  const { writebackAmount, previousCashAmount, paymentChecks = [], postedRules, snapshotAmount } = options;
  const toZero = !!postedRules && writebackAmount === "0.00";
  const fromZero = !!postedRules && snapshotAmount === "0.00";
  if (postedRules && (!snapshotAmount || !writebackAmount || parseCents(snapshotAmount) * parseCents(writebackAmount) < 0n ||
      (toZero && (fromZero || !previous.length || desired.length))))
    throw new PostingError("Blank amounts, an unverified zero amount, or changes in direction require review before an adjustment.");
  const manualReview = source.tableId === MANUAL_TABLE && options.verifyOnly && writebackAmount === undefined;
  if ((!manualReview && ![INVOICE_TABLE, PAYMENT_TABLE, PREPAY_TABLE, DEPRECIATION_TABLE, INVOICE_LINE_TABLE].includes(source.tableId)) ||
      [...previous, ...desired].some(event => event.source?.recordId !== source.recordId || event.source.tableId !== source.tableId || event.repostId))
    throw new PostingError("An amount adjustment requires events for one supported ledger source.");
  const group = (events: LedgerPaymentEvent[]) => {
    const plans = new Map<string, { event: LedgerPaymentEvent; category: LedgerPaymentEvent["categories"][number] }>();
    for (const event of events) {
      for (const category of event.categories) {
        const key = JSON.stringify([category.ruleCode, category.entryKey ?? ""]);
        if (plans.has(key)) throw new PostingError("Amount evaluation produced duplicate posting keys.");
        plans.set(key, { event, category });
      }
    }
    return plans;
  };
  const before = group(previous);
  const after = group(desired);
  const beforeSettlement = previous[0]?.customerSettlement;
  const afterSettlement = postedRules ? mergeReceiptSettlements(desired) : desired[0]?.customerSettlement;
  const receiptEvents = [...previous, ...desired];
  const isCashRefund = previous[0]?.categories[0]?.ruleCode === "PAY-29";
  const hasCustomerSettlement = receiptEvents.some(event => event.customerSettlement ||
    event.categories.some(category => ["INV-16", "PAY-29"].includes(category.ruleCode)));
  if ((toZero || fromZero) && hasCustomerSettlement)
    throw new PostingError("A zero amount requires review of the linked customer settlement.");
  if (isCashRefund) {
    const originalCredit = beforeSettlement?.credit;
    if (source.tableId !== PAYMENT_TABLE || previousCashAmount === undefined || previous.length !== 1 || desired.length !== 1 ||
        !originalCredit || originalCredit.originId === source.recordId || !receiptEvents.every(event => {
          const [category] = event.categories;
          const [posting] = category?.postings ?? [];
          const settlement = event.customerSettlement;
          const credit = settlement?.credit;
          return event.categories.length === 1 && category.ruleCode === "PAY-29" && category.postings.length === 1 &&
            posting.debitAccount.number === "221.300" && posting.sourceRecordId === originalCredit.originId &&
            posting.invoiceRecordId === originalCredit.invoiceId && credit?.originId === originalCredit.originId &&
            credit.invoiceId === originalCredit.invoiceId && Number.isSafeInteger(credit.cents) && credit.cents > 0 &&
            parseCents(posting.amount) === BigInt(credit.cents) && !settlement?.receivables?.length && !settlement?.legacyCreditIds?.length;
        }))
      throw new PostingError("Customer cash refund must retain the same verified credit and one bank payment. Review its allocation.");
  } else if (hasCustomerSettlement && !postedRules) {
    const invoice = beforeSettlement?.receivables?.[0];
    if (source.tableId !== PAYMENT_TABLE || previousCashAmount === undefined || previous.length !== 1 || desired.length !== 1 || !invoice ||
        !Number.isSafeInteger(invoice.openCents) || invoice.openCents <= 0 ||
        !receiptEvents.every(event => {
          const [category] = event.categories;
          const settlement = event.customerSettlement;
          const linked = settlement?.receivables?.[0];
          const [posting] = category.postings;
          const cents = posting ? parseCents(posting.amount) : 0n;
          return event.categories.length === 1 && category.ruleCode === "INV-16" && !category.notes &&
            category.postings.length === 1 && posting.invoiceRecordId === invoice.invoiceId &&
            posting.creditAccount.number === "121.100" && cents > 0n && cents <= BigInt(invoice.openCents) &&
            linked?.invoiceId === invoice.invoiceId && linked.openCents === invoice.openCents &&
            linked.order?.day === (event.sourceDate ?? event.entryDate) && settlement?.receivables?.length === 1 &&
            !settlement.credit && !settlement.legacyCreditIds?.length;
        }))
      throw new PostingError("Customer receipt has an overpayment, credit or multiple allocations. Review it before adjusting.");
  }
  const isCardRebateBatch = (groups: typeof before) => {
    const rules = new Set([...groups.values()].map(({ category }) => category.ruleCode));
    return rules.size === 2 && rules.has("EXP-14") && rules.has("PAY-27");
  };
  let cardRebateBatch = isCardRebateBatch(after) && isCardRebateBatch(before);
  const execute = async (tx: TransactionSql) => {
    await tx`set local role service_role`;
    await tx`set local statement_timeout='15s'`;
    await lockLedgerSource(tx, source);
    const [cancelled] = await tx`select 1 from ledger_private.ledger_source_cancellations
      where source_table=${source.tableId} and source_record_id=${source.recordId}`;
    const headers = await tx<(JournalHeader & { has_reversal: boolean })[]>`select e.*, e.id::text, e.entry_date::text, e.source_date::text, r.accounting_date::text as requested_entry_date,
      exists(select 1 from public.journal_entries r where r.reverses_entry_id=e.id and r.status in ('pending','posted')) as has_reversal
      from ledger_private.current_airtable_journals(${source.tableId},${source.recordId}) e
      left join public.ledger_posting_requests r on r.id=e.posting_request_id order by e.entry_number`;
    const originals = headers.filter(header => !isAmountAdjustment(header));
    const postedGroups = new Map(originals.map(header => [JSON.stringify([header.rule_code, header.source_entry_key]), header]));
    if (postedRules && (postedGroups.size !== originals.length ||
        [...originals.map(header => header.rule_code), ...[...after.values()].map(({ category }) => category.ruleCode)]
          .some(code => !code || !postedRules.includes(code))))
      throw new PostingError("Source has another posted journal group outside this amount adjustment.");
    if (toZero && (before.size !== postedGroups.size || [...before.keys()].some(key => !postedGroups.has(key))))
      throw new PostingError("A zero amount must match every original posting group before adjusting.");
    if (postedRules && !toZero && ![...after.keys()].some(key => postedGroups.has(key)))
      throw new PostingError("The amount changes which journal groups qualify. Review the source before adjusting it.");
    if (!postedRules && originals.some(header => !before.has(JSON.stringify([header.rule_code, header.source_entry_key]))))
      throw new PostingError("Source has another posted journal group outside this amount adjustment.");
    if (cancelled || !originals.length || headers.some(header => header.status !== "posted" || header.has_reversal))
      throw new PostingError("Source journals changed posting status. Review the record before adjusting it.");
    const accounts = await tx<Account[]>`select code, airtable_record_id, is_postable, is_bank, subtype from public.accounts`;
    const catalog: Catalog = {
      accounts: new Map(accounts.map(account => [account.code, account])),
      sourceAccounts: new Map(accounts.flatMap(account => account.airtable_record_id ? [[account.airtable_record_id, account]] : [])),
      rules: new Map(),
    };
    const changes: { base: JournalHeader; lines: JournalLine[]; added?: boolean }[] = [];
    const postedLines = new Map<string, JournalLine[]>();
    if (postedRules) {
      const rows = await tx<(JournalLine & { entry_id: string })[]>`select entry_id::text, account_code, offset_account_code, debit::text, credit::text,
        notes, audit_link, vendor_ref, customer_ref, order_ref, po_ref, invoice_ref, employee_ref, state_ref, state_code,
        airtable_record_id, airtable_record_ids, branch from public.journal_lines
        where entry_id=any(${headers.map(header => header.id!)}::uuid[]) order by line_no`;
      for (const { entry_id, ...line } of rows) {
        if (!postedLines.has(entry_id)) postedLines.set(entry_id, []);
        postedLines.get(entry_id)!.push(line);
      }
      if (headers.some(header => !postedLines.has(header.id!) ||
          (isAmountAdjustment(header) && !originals.some(base => adjustsJournal(header, base)))))
        throw new PostingError("The Airtable snapshot does not match the posted amount history.");
      const ruleCodes = new Set([...originals.map(header => header.rule_code), ...[...after.values()].map(({ category }) => category.ruleCode)]);
      cardRebateBatch = ruleCodes.size === 2 && ruleCodes.has("EXP-14") && ruleCodes.has("PAY-27");
    }
    const paychex = originals.some(header => header.rule_code === "EXP-35");
    const earlyDiscount = originals.some(header => header.rule_code === "PAY-10");
    if (paychex && (originals.some(header => header.rule_code !== "EXP-35") || after.size !== postedGroups.size ||
        [...after.keys()].some(key => !postedGroups.has(key))))
      throw new PostingError("Paychex invoice lines changed. Review the bill and its settlement.");
    const previousLines: JournalLine[] = [], desiredLines: JournalLine[] = [];
    for (const key of new Set([...(postedRules ? postedGroups.keys() : before.keys()), ...after.keys()])) {
      const prior = before.get(key), next = after.get(key);
      const [ruleCode, entryKey] = JSON.parse(key);
      const base = postedGroups.get(key);
      const auditLink = base?.audit_link ?? `${FIN_URL}/${source.tableId}/${source.recordId}`;
      const sourceLines = expandPostings(source, next?.category.postings ?? [], catalog, auditLink);
      if (postedRules && !base && next) {
        if (fromZero) throw new PostingError("The original journal is required to restore an amount from zero.");
        const { event, category } = next;
        const anchor = originals.find(original => original.posting_cycle === null && original.source_date === event.entryDate);
        if (!anchor || (event.sourceDate ?? event.entryDate) !== event.entryDate ||
            originals.some(header => header.rule_code === ruleCode && Boolean(header.source_entry_key) !== Boolean(entryKey)))
          throw new PostingError("The amount changes which journal groups qualify. Review the source before adjusting it.");
        if (!sourceLines.length) continue;
        validateLines(sourceLines, catalog);
        desiredLines.push(...sourceLines);
        changes.push({ base: { ...postingHeader(source, event, category, auditLink), adjusts_entry_id: anchor.id }, lines: sourceLines, added: true });
        continue;
      }
      if (!base || (!postedRules && (!prior || originals.filter(header =>
          header.rule_code === ruleCode && header.source_entry_key === entryKey).length !== 1)))
        throw new PostingError("The amount changes which journal groups qualify. Review the source before adjusting it.");
      for (const snapshot of [prior, next]) {
        if (!snapshot) continue;
        const { event, category } = snapshot;
        const originalDate = base.requested_entry_date ?? (base.adjusts_entry_id ? base.source_date : base.entry_date);
        if (base.source_event_type !== event.eventType || base.source_date !== (event.sourceDate ?? event.entryDate) ||
            originalDate !== event.entryDate || base.transaction_type !== category.transactionType)
          throw new PostingError("The journal mapping or date changed. Review the record before adjusting it.");
      }
      const adjustments = headers.filter(header => adjustsJournal(header, base));
      const original = normalizeReclassifiedBill(postedRules ? postedLines.get(base.id!)! : await readLines(tx, base.id!), adjustments);
      const newLines = retainPostedClassification(ruleCode, original, sourceLines);
      const oldLines = prior
        ? retainPostedClassification(ruleCode, original, expandPostings(source, prior.category.postings, catalog, auditLink))
        : original;
      let posted = netLines(original);
      let baselineVerified = !!postedRules || differenceLines(oldLines, posted).length === 0;
      const priorLines = [...original];
      if (!postedRules) {
        const oldKeys = new Set(oldLines.map(lineIdentity));
        if ([...posted, ...newLines].some(line => !oldKeys.has(lineIdentity(line))))
          throw new PostingError("Posted accounts, branch, or source allocations changed.");
      }
      // A retry may see the committed adjustment before Airtable has saved its snapshot.
      for (const adjustment of adjustments) {
        if (adjustment.posting_cycle !== base.posting_cycle)
          throw new PostingError("The posting cycle changed during amount adjustment.");
        const delta = normalizeReclassifiedBill(postedRules ? postedLines.get(adjustment.id!)! : await readLines(tx, adjustment.id!), adjustments);
        if (postedRules) priorLines.push(...delta);
        posted = netLines([...posted, ...delta]);
        baselineVerified ||= differenceLines(oldLines, posted).length === 0;
      }
      if (postedRules) {
        const priorKeys = new Set(priorLines.map(lineIdentity));
        const allocations = new Set(priorLines.map(allocationIdentity));
        if ((ruleCode === "EXP-16" && !keepsProductPaymentBranches(priorLines, newLines)) ||
            newLines.some(line => !priorKeys.has(lineIdentity(line)) &&
              (paychex || earlyDiscount || allocations.has(allocationIdentity(line)))))
          throw new PostingError("Posted accounts, branch, or source allocations changed.");
      }
      if (previousCashAmount !== undefined) {
        if (cardRebateBatch) {
          for (const lines of [postedRules ? posted : oldLines, newLines]) {
            if (postedRules && !lines.length) continue;
            const cash = lines.filter(line => {
              const account = catalog.accounts.get(line.account_code);
              return account?.is_bank || account?.subtype === "credit_card";
            });
            if (!cash.length || cash.some(line => catalog.accounts.get(line.account_code)?.subtype !== "credit_card" ||
                (signedLineCents(line) > 0n) !== (ruleCode === "PAY-27")))
              throw new PostingError("Payment cash account or direction changed. Review it before adjusting.");
          }
        }
      }
      if (previousCashAmount !== undefined || paychex || earlyDiscount) {
        previousLines.push(...(postedRules ? posted : oldLines));
        desiredLines.push(...newLines);
      }

      const lines = differenceLines(newLines, posted);
      if (!lines.length) continue;
      if (toZero && differenceLines(oldLines, posted).length)
        throw new PostingError("The Airtable snapshot does not match the effective posted amount before zeroing it.");
      if (fromZero && (posted.length || newLines.some(line => !original.some(old =>
        lineIdentity(old) === lineIdentity(line) && signedLineCents(old) * signedLineCents(line) > 0n))))
        throw new PostingError("Restoring a zero amount requires the original journal mapping and direction.");
      if (!baselineVerified) throw new PostingError("The Airtable snapshot does not match the posted amount history.");
      validateLines(lines, catalog);
      changes.push({ base, lines });
    }
    if (previousCashAmount !== undefined) {
      if (source.tableId !== PAYMENT_TABLE || !writebackAmount || parseCents(previousCashAmount) * parseCents(writebackAmount) < 0n ||
          (!toZero && !fromZero && parseCents(previousCashAmount) * parseCents(writebackAmount) === 0n))
        throw new PostingError("Payment amount changes direction or is incomplete. Review it before adjusting.");
      const oldAmount = postedRules && !changes.length ? writebackAmount : previousCashAmount;
      const oldCash = previousLines.length || parseCents(oldAmount) !== 0n
        ? cashMovement(previousLines, oldAmount, catalog, cardRebateBatch) : null;
      const newCash = desiredLines.length || parseCents(writebackAmount) !== 0n
        ? cashMovement(desiredLines, writebackAmount, catalog, cardRebateBatch) : null;
      if (oldCash && newCash && (oldCash.account !== newCash.account || oldCash.positive !== newCash.positive))
        throw new PostingError("Payment cash account or direction changed. Review it before adjusting.");
    }
    const settlementDate = desired[0]?.sourceDate ?? desired[0]?.entryDate;
    if (changes.length && afterSettlement && settlementDate)
      await verifyCustomerSettlement(tx, source.recordId, afterSettlement, settlementDate);
    const receiptInvoices = afterSettlement?.receivables?.map(item => item.invoiceId) ?? [];
    if (changes.length && settlementDate && (receiptInvoices.length || (postedRules && originals.some(base => base.rule_code === "PAY-03")))) {
      const [applied] = await tx`select 1 from public.journal_lines l
        join public.journal_entries e on e.id=l.entry_id
        where e.status in ('posted','pending') and e.reverses_entry_id is null and
          ((e.rule_code='PAY-28' and l.account_code='121.100' and l.invoice_ref && ${receiptInvoices}::text[]
            and coalesce(e.source_date,e.entry_date)>=${settlementDate}::date)
            or (e.rule_code in ('PAY-28','PAY-29') and l.account_code='221.300' and l.airtable_record_id=${source.recordId}))
        limit 1`;
      if (applied) throw new PostingError("Customer receipt has a later or same-day credit application. Review the receipt and credit together.");
    }
    if (options.verifyOnly && changes.length)
      throw new PostingError("A linked payment allocation would change. Review the invoice and payment together.");
    if (postedRules && (paychex || earlyDiscount)) {
      const recorded = previousLines.filter(line => line.account_code === "211.100")
        .reduce((sum, line) => sum - signedLineCents(line), 0n);
      const proposed = desiredLines.filter(line => line.account_code === "211.100")
        .reduce((sum, line) => sum - signedLineCents(line), 0n);
      if (recorded !== parseCents(changes.length ? snapshotAmount! : writebackAmount!) || proposed !== parseCents(writebackAmount!))
        throw new PostingError("The Airtable snapshot does not match the posted amount history.");
    }
    const invoiceSettlement = source.tableId === INVOICE_TABLE && changes.some(({ base }) =>
      DIRECT_INVOICE_AMOUNT_RULES.has(base.rule_code ?? "") || INVOICE_AMOUNT_RULES.has(base.rule_code ?? ""));
    if (invoiceSettlement) {
      const checkedPayments = changes.some(({ base }) => ["EXP-32", "INV-08"].includes(base.rule_code ?? ""))
        ? [] : paymentChecks.map(check => check.source.recordId);
      const [dependent] = await tx`select 1 from public.journal_lines l
        join public.journal_entries e on e.id=l.entry_id
        where l.invoice_ref @> ${[source.recordId]}::text[] and e.status in ('posted','pending')
          and ((e.source_table=${PAYMENT_TABLE} and (e.source_record_id=any(${checkedPayments}::text[])) is not true)
            or e.source_table in (${SHIPPING_TABLE}, ${PREPAY_TABLE}, ${LOAN_TABLE})
            or e.rule_code in ('PAY-28', 'PAY-11'))
        limit 1`;
      if (dependent) throw new PostingError("Linked settlement or shipment journals require allocation review.");
    }
    if (source.tableId === INVOICE_LINE_TABLE && changes.length) {
      const invoiceIds = sourceRecordIds(changes.flatMap(change => change.lines.flatMap(line => line.invoice_ref)));
      if (invoiceIds.length !== 1 || changes.some(({ base }) => !INVOICE_LINE_AMOUNT_RULES.has(base.rule_code ?? "")))
        throw new PostingError("Invoice line amount requires review of its parent invoice and settlement.");
      await lockLedgerSource(tx, { tableId: INVOICE_TABLE, recordId: invoiceIds[0] });
      if (earlyDiscount) {
        const [payment] = paymentChecks;
        if (!postedRules || paymentChecks.length !== 1 || payment.source.tableId !== PAYMENT_TABLE ||
            changes.some(({ base }) => base.rule_code !== "PAY-10"))
          throw new PostingError("Early-payment discount amount changed. Review the discount with its linked bill and payment.");
        await lockLedgerSource(tx, payment.source);
        const [settlement] = await tx<{ balance: string | null; allowed: boolean; bills: number; payments: number }[]>`
          select sum((l.debit-l.credit)*100)::bigint::text as balance,
            bool_and(e.status='posted' and e.reverses_entry_id is null and l.invoice_ref=${invoiceIds}::text[] and
              (e.source_table=${INVOICE_TABLE} and e.source_record_id=${invoiceIds[0]} and e.rule_code in ('EXP-15','EXP-33')
              or e.source_table=${PAYMENT_TABLE} and e.source_record_id=${payment.source.recordId}
                and e.rule_code in ('EXP-16','EXP-34','PAY-08')
              or e.source_table=${INVOICE_LINE_TABLE} and e.source_record_id=${source.recordId} and e.rule_code='PAY-10'))
              is true as allowed,
            count(*) filter (where e.source_table=${INVOICE_TABLE} and e.adjusts_entry_id is null)::int as bills,
            count(*) filter (where e.source_table=${PAYMENT_TABLE} and e.adjusts_entry_id is null)::int as payments
          from public.journal_lines l join public.journal_entries e on e.id=l.entry_id
          where l.invoice_ref @> ${invoiceIds}::text[] and l.account_code='211.100' and e.status in ('posted','pending')`;
        const delta = parseCents(snapshotAmount!) - parseCents(writebackAmount!);
        if (!settlement?.allowed || settlement.bills < 1 || settlement.payments < 1 ||
            settlement.balance === null || BigInt(settlement.balance) + delta !== 0n)
          throw new PostingError("Early-payment discount amount changed. Review the discount with its linked bill and payment.");
      } else {
        const [dependent] = await tx`select 1 from public.journal_lines l
          join public.journal_entries e on e.id=l.entry_id
          where l.invoice_ref @> ${invoiceIds}::text[] and e.status in ('posted','pending')
            and ((e.source_table=${INVOICE_LINE_TABLE} and e.rule_code=any(${[...INVOICE_LINE_AMOUNT_RULES]}::text[]))
              or (e.source_table=${PAYMENT_TABLE} and e.status='posted'
                and e.rule_code=any(${[...INVOICE_LINE_PAYMENT_AMOUNT_RULES]}::text[]))) is not true
          limit 1`;
        if (dependent) throw new PostingError("Invoice line amount requires review of its parent invoice and settlement.");
      }
    }
    if (invoiceSettlement || (earlyDiscount && changes.length)) for (const payment of paymentChecks) {
      if (payment.source.tableId !== PAYMENT_TABLE)
        throw new PostingError("A linked payment has no complete posting calculation.");
      if (invoiceSettlement && payment.date) {
        validateDate(payment.date);
        await lockLedgerSource(tx, payment.source);
        // A future payment without a journal has no ledger allocation for the bill to preserve.
        const [scheduled] = await tx<{ unposted: boolean }[]>`
          select ${payment.date}::date > (clock_timestamp() at time zone 'America/Chicago')::date
            and not exists (select 1 from public.journal_entries
              where source_table=${PAYMENT_TABLE} and source_record_id=${payment.source.recordId})
            and not exists (select 1 from ledger_private.ledger_source_cancellations
              where source_table=${PAYMENT_TABLE} and source_record_id=${payment.source.recordId})
            as unposted`;
        if (scheduled?.unposted) continue;
      }
      if (!payment.amount || payment.amount === "0.00" || !payment.events.length)
        throw new PostingError("A linked payment has no complete posting calculation.");
      await adjustSourceAmount(sql, payment.source, payment.events, payment.events, {
        transaction: tx, verifyOnly: true, previousCashAmount: payment.amount, writebackAmount: payment.amount,
      });
    }
    if (!changes.length) return 0;
    const [postingDay] = await tx<{ date: string }[]>`
      select (clock_timestamp() at time zone 'America/Chicago')::date::text as date`;
    if (source.tableId === PAYMENT_TABLE) {
      const ids = headers.map(header => header.id!);
      const changedAccounts = [...new Set(changes.flatMap(change => change.lines.flatMap(line => {
        const account = catalog.accounts.get(line.account_code);
        return account?.is_bank || account?.subtype === "credit_card" ? [line.account_code] : [];
      })))].sort();
      for (const code of changedAccounts) {
        await tx`select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${"bank-reconciliation:" + code},0))`;
      }
      // Mark and finish also lock the statement row, so its cleared set cannot change after this check.
      const drafts = await tx<{ statement_end: string }[]>`select statement_end::text from public.bank_reconciliations
        where account_code=any(${changedAccounts}::text[]) and finished_at is null order by account_code,id for update`;
      if (drafts.some(draft => draft.statement_end < postingDay.date &&
          originals.some(base => base.entry_date <= draft.statement_end)))
        throw new PostingError("Payment adjustment falls after an open statement cutoff. Review the draft reconciliation.");
      const [cleared] = await tx`select 1 from public.journal_lines l
        join public.bank_reconciliations r on r.account_code=l.account_code and r.cleared ? l.id::text
        where l.entry_id=any(${ids}::uuid[]) and l.account_code=any(${changedAccounts}::text[]) limit 1`;
      if (cleared) throw new PostingError("A reconciled or cleared payment requires review before its ledger amount can change.");
    }
    for (const { base, lines, added } of changes) {
      await createEntry(tx, {
        ...base, entry_date: postingDay.date, posting_request_id: null,
        source_entry_key: added ? base.source_entry_key : `${AMOUNT_ADJUSTMENT_PREFIX}${base.id}:${crypto.randomUUID()}`,
        description: `Amount adjustment - ${source.recordName ?? source.recordId}`,
      }, lines, "posted");
    }
    if (writebackAmount !== undefined) {
      await tx`insert into ledger_private.amount_adjustment_writebacks (source_table, source_record_id, amount)
        values (${source.tableId}, ${source.recordId}, ${writebackAmount}::numeric)`;
    }
    return changes.length;
  };
  return options.transaction ? execute(options.transaction) : await sql.begin(execute);
}

function mergeReceiptSettlements(events: LedgerPaymentEvent[]): CustomerSettlement | undefined {
  const settlements = events.flatMap(event => event.customerSettlement ? [event.customerSettlement] : []);
  if (!settlements.length) return undefined;
  const receivables = new Map<string, NonNullable<CustomerSettlement["receivables"]>[number]>();
  const legacyCreditIds = new Set<string>();
  for (const settlement of settlements) {
    if (settlement.credit) throw new PostingError("Customer receipt requires review of the linked credit before adjusting.");
    for (const item of settlement.receivables ?? []) {
      if (receivables.has(item.invoiceId) &&
          JSON.stringify(receivables.get(item.invoiceId)) !== JSON.stringify(item))
        throw new PostingError("Customer receipt rules disagree on the open invoice balance.");
      receivables.set(item.invoiceId, item);
    }
    for (const id of settlement.legacyCreditIds ?? []) legacyCreditIds.add(id);
  }
  return { receivables: [...receivables.values()], legacyCreditIds: [...legacyCreditIds] };
}

function postingHeader(source: LedgerSource, event: LedgerPaymentEvent, category: LedgerPaymentEvent["categories"][number], auditLink: string): JournalHeader {
  return {
    entry_date: event.entryDate, source_date: event.sourceDate ?? event.entryDate, rule_code: category.ruleCode,
    transaction_type: category.transactionType, source_event_type: event.eventType,
    description: category.transactionType + (source.recordName ? " - " + source.recordName : "") +
      (source.tableId === INVOICE_TABLE && event.paymentRecordId ? ` - Trigger payment ${event.paymentRecordId}` : ""),
    notes: optionalText(category.notes), audit_link: auditLink,
    source_system: "airtable", source_table: source.tableId, source_record_id: source.recordId,
    source_entry_key: optionalText(category.entryKey) ?? "", external_ref: source.tableId === INVOICE_TABLE ? source.recordId : optionalText(event.referenceNumber),
    source_record_name: source.recordName === source.recordId ? null : displayText(source.recordName),
    reconciliation_payment_record_id: category.reconciliationPaymentId,
    client_names: displayNames(category.display?.clientNames), vendor_names: displayNames(category.display?.vendorNames),
    vendor_type: source.tableId === PAYMENT_TABLE ? displayText(event.vendorType) : null,
    invoice_labels: source.tableId === PAYMENT_TABLE ? category.display?.invoiceLabels : undefined,
    reference_number: displayText(category.display?.referenceNumber ?? (source.tableId === PAYMENT_TABLE ? event.referenceNumber : null)),
  };
}

// ==================== ACCOUNT MAPPING ====================

function expandPostings(source: LedgerSource, postings: LedgerPosting[], catalog: Catalog, auditLink: string): JournalLine[] {
  const lines: JournalLine[] = [];
  for (const posting of postings) {
    const amount = parseCents(posting?.amount);
    if (amount === 0n) continue;
    const debit = resolveAccount(catalog, posting.debitAccount);
    const credit = resolveAccount(catalog, posting.creditAccount);
    const invoice = referenceIds(posting.invoiceRecordId, posting.invoiceRecordIds);
    if (!invoice.length && source.tableId === INVOICE_TABLE) invoice.push(source.recordId);
    const debitInvoice = posting.debitInvoiceRecordId !== undefined || posting.debitInvoiceRecordIds !== undefined ? referenceIds(posting.debitInvoiceRecordId, posting.debitInvoiceRecordIds) : invoice;
    const creditInvoice = posting.creditInvoiceRecordId !== undefined || posting.creditInvoiceRecordIds !== undefined ? referenceIds(posting.creditInvoiceRecordId, posting.creditInvoiceRecordIds) : invoice;
    if (source.tableId === INVOICE_TABLE && !debitInvoice.includes(source.recordId) && !creditInvoice.includes(source.recordId)) throw new PostingError("The invoice source must appear on a posting leg.");
    const context = {
      offset_account_code: null, notes: optionalText(posting.notes), audit_link: auditLink,
      vendor_ref: referenceIds(posting.vendorRecordId, posting.vendorRecordIds), customer_ref: referenceIds(posting.clientRecordId, posting.clientRecordIds),
      order_ref: referenceIds(posting.transactionRecordId, posting.transactionRecordIds), po_ref: referenceIds(posting.poRecordId, posting.poRecordIds),
      employee_ref: referenceIds(posting.staffRecordId, posting.staffRecordIds), state_ref: sourceRecordIds(posting.stateRecordIds), state_code: optionalText(posting.stateCode),
      airtable_record_id: optionalText(posting.sourceRecordId),
      airtable_record_ids: sourceRecordIds(posting.sourceRecordIds),
      branch: branchName(posting.branch),
    };
    const magnitude = formatCents(amount);
    lines.push(
      { ...context, invoice_ref: debitInvoice, account_code: debit, debit: magnitude, credit: "0.00" },
      { ...context, branch: posting.creditBranch === undefined ? context.branch : branchName(posting.creditBranch),
        invoice_ref: creditInvoice, account_code: credit, debit: "0.00", credit: magnitude },
    );
  }
  return lines;
}

function resolveAccount(catalog: Catalog, reference: AccountReference | null | undefined): string {
  if (!reference || typeof reference !== "object" || Array.isArray(reference)) throw new PostingError("Each posting must identify its debit and credit accounts.");
  const recordId = optionalText(reference.recordId);
  let code = recordId ? catalog.sourceAccounts.get(recordId)?.code : undefined;
  if (!code && recordId && catalog.accounts.has(recordId)) code = recordId;
  code ??= optionalText(reference.number) ?? undefined;
  if (code === "0747") code = "112.300"; // FIN Nickel identity -> ledger Nickel identity.
  const account = code ? catalog.accounts.get(code) : undefined;
  if (!account?.is_postable) throw new PostingError(`No postable ledger account maps to ${recordId ?? "(empty)"} (${reference.number ?? "(empty)"}).`);
  return account.code;
}

// ==================== DATABASE ====================

async function createEntry(tx: TransactionSql, header: JournalHeader, lines: JournalLine[], status: "posted" | "pending"): Promise<string> {
  const [created] = await tx<{ id: string }[]>`insert into public.journal_entries
    (entry_date, source_date, posting_request_id, rule_code, transaction_type, source_event_type, description, notes, audit_link, source_system, source_table, source_record_id, source_entry_key, posting_cycle, external_ref, source_record_name, client_names, vendor_names, reference_number, vendor_type, adjusts_entry_id)
    values (${header.entry_date}::date, ${header.source_date ?? header.entry_date}::date, ${header.posting_request_id ?? null}::uuid, ${header.rule_code}, ${header.transaction_type}, ${header.source_event_type}, ${header.description}, ${header.notes}, ${header.audit_link},
      ${header.source_system}, ${header.source_table}, ${header.source_record_id}, ${header.source_entry_key}, ${header.posting_cycle ?? null}::uuid, ${header.external_ref},
      ${header.source_record_name ?? null}, ${header.client_names ?? null}::text[], ${header.vendor_names ?? null}::text[], ${header.reference_number ?? null}, ${header.vendor_type ?? null}, ${header.adjusts_entry_id ?? null}::uuid)
    returning id::text`;
  // Store only labels for invoices on the actual posting legs. Leave the bank reference intact.
  if (header.invoice_labels) {
    const ids = new Set(lines.flatMap(line => line.invoice_ref));
    const labels = Object.fromEntries(Object.entries(header.invoice_labels).filter(([id, label]) => ids.has(id) && displayText(label)));
    if (Object.keys(labels).length) {
      await tx`insert into public.payment_display (entry_id, invoice_labels)
        values (${created.id}::uuid, ${tx.json(labels)}::jsonb)`;
    }
  }
  if (header.reconciliation_payment_record_id) {
    await tx`insert into reconciliation_private.payment_links (journal_entry_id, payment_record_id)
      values (${created.id}::uuid, ${header.reconciliation_payment_record_id})`;
  }
  const rows = lines.map((line, index) => ({ entry_id: created.id, line_no: index + 1, ...line }));
  await tx`insert into public.journal_lines ${tx(rows, ...LINE_COLUMNS)}`;
  await tx`update public.journal_entries set status=${status}::public.entry_status where id=${created.id}::uuid`;
  return created.id;
}

async function readLines(tx: TransactionSql, entryId: string): Promise<JournalLine[]> {
  return await tx<JournalLine[]>`select account_code, offset_account_code, debit::text, credit::text,
    notes, audit_link, vendor_ref, customer_ref, order_ref, po_ref, invoice_ref, employee_ref, state_ref, state_code, airtable_record_id, airtable_record_ids, branch
    from public.journal_lines where entry_id=${entryId}::uuid order by line_no`;
}

// ==================== VALIDATION ====================

function resolveSource(event: LedgerPaymentEvent, triggerId: string, invoiceEvent: boolean, recordTable: string | null): LedgerSource {
  if (event.source === undefined) return { tableId: recordTable ?? (invoiceEvent ? INVOICE_TABLE : PAYMENT_TABLE), recordId: triggerId, recordName: invoiceEvent || recordTable ? undefined : event.paymentName };
  if (!event.source || typeof event.source !== "object" || Array.isArray(event.source)) throw new PostingError("source must identify a FIN source table and record.");
  const tableId = optionalText(event.source.tableId), recordId = optionalText(event.source.recordId);
  if (!tableId || ![PAYMENT_TABLE, INVOICE_TABLE, INVOICE_LINE_TABLE, DEPRECIATION_TABLE, PREPAY_TABLE, SHIPPING_TABLE, MANUAL_TABLE, LOAN_TABLE, recordTable].includes(tableId) || !recordId) throw new PostingError("source must identify a supported ledger source record.");
  if (recordTable && (tableId !== recordTable || recordId !== triggerId)) throw new PostingError("The source must match its source record ID and table.");
  if (!recordTable && tableId === INVOICE_LINE_TABLE) throw new PostingError("An invoice-line source requires invoiceLineRecordId and eventType entry_requested.");
  if (!recordTable && [DEPRECIATION_TABLE, PREPAY_TABLE, SHIPPING_TABLE, LOAN_TABLE].includes(tableId)) throw new PostingError("A loan, depreciation, prepay-log or shipping-record source requires its record ID and eventType created.");
  if (invoiceEvent && (tableId !== INVOICE_TABLE || recordId !== triggerId)) throw new PostingError("An invoice source must match its FIN invoiceRecordId.");
  if (!invoiceEvent && tableId === PAYMENT_TABLE && recordId !== triggerId) throw new PostingError("A payment source must match paymentRecordId.");
  return { tableId, recordId, recordName: optionalText(event.source.recordName) ?? (tableId === PAYMENT_TABLE ? event.paymentName : undefined) };
}

function receiptAmountNotes(ruleCode: string | null, ...notes: (string | null | undefined)[]): boolean {
  return ruleCode === "INV-16" && notes.every(note => !note || note.startsWith("Overpayment discrepancy of "));
}

function assertReplay(existing: JournalHeader, expected: JournalHeader, actualLines: JournalLine[], expectedLines: JournalLine[], adjusted = false): void {
  // The source audit URL is metadata; a different payment must not repost an invoice total.
  if ((existing.source_date && existing.source_date !== expected.source_date) || (existing.requested_entry_date ?? (existing.adjusts_entry_id ? existing.source_date : existing.entry_date)) !== expected.entry_date || existing.rule_code !== expected.rule_code || existing.transaction_type !== expected.transaction_type ||
      existing.source_event_type !== expected.source_event_type || existing.source_entry_key !== expected.source_entry_key || existing.external_ref !== expected.external_ref ||
      (!adjusted && existing.notes !== expected.notes && !receiptAmountNotes(existing.rule_code, existing.notes, expected.notes)) ||
      existing.source_system !== expected.source_system || existing.source_table !== expected.source_table || existing.source_record_id !== expected.source_record_id ||
      canonicalLines(actualLines, !adjusted) !== canonicalLines(expectedLines, !adjusted)) {
    throw new PostingError("Source journal already exists with different data; review the changed event.", "23505");
  }
}

function validateLines(lines: JournalLine[], catalog: Catalog): void {
  if (lines.length < 2) throw new PostingError("A journal requires at least two lines.");
  let balance = 0n;
  for (const line of lines) {
    const account = catalog.accounts.get(line.account_code);
    if (!account?.is_postable) throw new PostingError(`Account ${line.account_code} is not postable.`);
    const debit = parseCents(line.debit), credit = parseCents(line.credit);
    if ((debit !== 0n) === (credit !== 0n)) throw new PostingError("Each journal line needs exactly one nonzero debit or credit.");
    if (line.state_code && !/^[A-Z]{2}$/.test(line.state_code)) throw new PostingError("stateCode must contain two uppercase letters.");
    balance += debit - credit;
  }
  if (balance !== 0n) throw new PostingError("Journal debits and credits must balance exactly.");
}

function canonicalLines(lines: JournalLine[], includeNotes = true): string {
  return JSON.stringify(lines.map((line) => [line.account_code, line.offset_account_code, formatCents(parseCents(line.debit)), formatCents(parseCents(line.credit)),
    includeNotes ? line.notes : null, sourceRecordIds(line.vendor_ref), sourceRecordIds(line.customer_ref), sourceRecordIds(line.order_ref), sourceRecordIds(line.po_ref), sourceRecordIds(line.invoice_ref), sourceRecordIds(line.employee_ref), sourceRecordIds(line.state_ref), line.state_code, line.airtable_record_id, sourceRecordIds(line.airtable_record_ids), line.branch]).map((line) => JSON.stringify(line)).sort());
}

function referenceIds(single: unknown, multiple: unknown): string[] {
  const id = optionalText(single);
  return sourceRecordIds([...(id ? [id] : []), ...sourceRecordIds(multiple)]);
}

function sourceRecordIds(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some(id => typeof id !== "string" || !id.trim())) throw new PostingError("sourceRecordIds must be an array of nonempty record IDs.");
  return [...new Set(value)].sort();
}

function branchName(value: unknown): string | null {
  if (!Array.isArray(value)) return optionalText(value);
  const values = value.map(optionalText);
  if (values.includes(null)) return null;
  const names = [...new Set(values)];
  // Aggregate payments spanning branches have no single branch attribution.
  return names.length === 1 ? names[0] : null;
}

function parseCents(value: unknown): bigint {
  if (typeof value !== "string" || !/^-?[0-9]+(\.[0-9]{1,2})?$/.test(value)) throw new PostingError("Posting amount must be a finite decimal string expressed in cents.");
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (cents > 999999999999999999n) throw new PostingError("Posting amount exceeds numeric(18,2).");
  return negative ? -cents : cents;
}

function formatCents(cents: bigint): string {
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? "-" : ""}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
}

function displayText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function displayNames(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const names = [...new Set(value.map(displayText).filter((name): name is string => name !== null))];
  return names.length ? names : null;
}

function optionalText(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new PostingError("Reference and note values must be strings.");
  return value;
}

function validateDate(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith("0000-")) throw new PostingError("entryDate must be a finite ISO calendar date.");
  const date = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new PostingError("entryDate must be a valid calendar date.");
}
