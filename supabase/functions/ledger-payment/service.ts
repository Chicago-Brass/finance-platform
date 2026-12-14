import { postCappedShipment } from "../_shared/shipping-deposit.ts";
import type { Sql } from "npm:postgres@3.4.9";
import { postPayment, type LedgerPaymentEvent } from "./ledger.ts";
import { LINK_FIELDS, syncLedgerLinks, validateLinkSource, LedgerWritebackError, type LedgerSource } from "../_shared/ledger-links.ts";
import { LOAN_TABLE } from "../_shared/loan-record.ts";
import { MANUAL_TABLE } from "../_shared/manual-journal.ts";

// Every supported source writes its journals back to its owning Airtable record.
export async function postAndSync(sql: Sql, event: LedgerPaymentEvent, token: string, fetcher: typeof fetch = fetch, options: { allowAdditionalCategories?: boolean; deadline?: number; writeback?: boolean; sourceCalculatedShipments?: boolean; sourceAmount?: number; inventory?: boolean } = {}) {
  const source: LedgerSource | undefined = event.source ?? (
    event.loanRecordId ? { tableId: LOAN_TABLE, recordId: event.loanRecordId } :
    event.manualJournalRecordId ? { tableId: MANUAL_TABLE, recordId: event.manualJournalRecordId } :
    event.invoiceLineRecordId ? { tableId: "tblV26TC0f6CKDneL", recordId: event.invoiceLineRecordId } :
    event.depreciationRecordId ? { tableId: "tblC0dbO5UMXzHma9", recordId: event.depreciationRecordId } :
    event.shippingRecordId ? { tableId: "tblrnXm1HN9y6HPxY", recordId: event.shippingRecordId } :
    event.prepayLogRecordId ? { tableId: "tbl1LgiUYt7Gc492d", recordId: event.prepayLogRecordId } :
    event.invoiceRecordId ? { tableId: "tbldQXuqNEp8G5pfs", recordId: event.invoiceRecordId } :
    event.paymentRecordId ? { tableId: "tblR61NG9i0giid28", recordId: event.paymentRecordId } : undefined);
  const sync = source && Object.hasOwn(LINK_FIELDS, source.tableId);
  if (sync) validateLinkSource(source);
  if (sync && options.writeback !== false && !token) throw new LedgerWritebackError();
  const legacyShipment = event.shippingRecordId && (!options.sourceCalculatedShipments || event.depositInvoiceAmountCents !== undefined);
  const result = await (legacyShipment ? postCappedShipment : postPayment)(sql, event.shippingRecordId ? {...event,source:source!} : event, { allowAdditionalCategories: options.allowAdditionalCategories, inventory: options.inventory });
  if (!sync || result.status === "rejected" || options.writeback === false) return result;
  const newJournalIds = result.results.flatMap(row => row.status === "posted" && row.journalEntryId ? [row.journalEntryId] : []);
  const links = await syncLedgerLinks(sql, source, token, fetcher, options.deadline, newJournalIds, result.status === "pending_review" ? undefined : event.repostId, false, result.status ? false : options.sourceAmount ?? true);
  if (result.journalEntryIds.some(id => !links.journalEntryIds.includes(id))) throw new LedgerWritebackError();
  return { ...result, ledgerPostings: links.postings };
}
