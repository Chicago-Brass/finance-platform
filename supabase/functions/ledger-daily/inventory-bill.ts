import type { LedgerPaymentEvent, PostingResult } from "../ledger-payment/ledger.ts";
import { BudgetExceeded, RetryableError } from "./retry.ts";

export function postInventoryBill(projectUrl: string, webhookSecret: string, deadline: number, fetcher: typeof fetch = fetch) {
  return async (event: LedgerPaymentEvent): Promise<PostingResult | undefined> => {
    const [category] = event.categories;
    if (event.repostId || !event.invoiceRecordId || event.eventType !== "entry_requested" ||
        event.categories.length !== 1 || category.ruleCode !== "EXP-15" ||
        category.postings.some(row => row.creditAccount.number !== "211.100" ||
          !["004.010", "922.000"].includes(row.debitAccount.number ?? "") || Number(row.amount) <= 0)) return;
    const grossCents = category.postings.reduce((n, row) => n + Math.round(Number(row.amount) * 100), 0);
    if (!Number.isSafeInteger(grossCents) || grossCents <= 0) return;
    const branches = [...new Set(category.postings.filter(row => row.debitAccount.number === "004.010")
      .flatMap(row => [row.branch ?? ""].flat()))];
    if (branches.length > 1) return;
    if (Date.now() + 25_000 >= deadline) throw new BudgetExceeded("Resume before submitting another inventory bill.");
    const response = await fetcher(`${projectUrl}/functions/v1/ledger-inventory`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-ledger-secret": webhookSecret },
      body: JSON.stringify({ mode: "sync-vendor-bill", recordId: event.invoiceRecordId, entryDate: event.entryDate,
        grossCents, branch: branches[0] || undefined, dryRun: false }),
      signal: AbortSignal.timeout(Math.min(65_000, deadline - Date.now() - 3000)),
    });
    if (response.status >= 500 || response.status === 429) throw new RetryableError("Inventory bill intake is temporarily unavailable.");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Inventory bill intake did not complete.");
    if (result.status === "legacy") return;
    if (result.status === "waiting") throw new Error(result.reason);
    if (result.status !== "complete" || !result.result?.journalEntryIds?.length)
      throw new Error("Inventory bill intake did not return a verified journal.");
    return result.result;
  };
}

// The FIN calculator also handles signed credits and customer bills without a standard PO.
// Display purchases retain their own posting path. Never rewrite a mixed account packet.
export function customerBillEvent(event: LedgerPaymentEvent, inventoryEnabled = true): LedgerPaymentEvent {
  const ordinary = event.categories.some(c => c.ruleCode === "EXP-15" &&
    c.postings.some(row => ["004.010", "922.000"].includes(row.debitAccount.number ?? "")));
  if (!ordinary) return event;
  if (!inventoryEnabled) throw new Error("Enable STK-04A and STK-04B before posting ordinary product bills.");
  const [category] = event.categories;
  if (!event.invoiceRecordId || event.categories.length !== 1 || category.ruleCode !== "EXP-15" ||
      event.eventType !== "entry_requested" || !category.postings.length ||
      category.transactionType === "Display vendor bill" ||
      !category.postings.every(row => row.creditAccount.number === "211.100" &&
        ["004.010", "922.000"].includes(row.debitAccount.number ?? ""))) {
    throw new Error("Separate ordinary product costs from display bills before posting.");
  }
  return { ...event, eventType: "created", categories: [{ ...category, ruleCode: "STK-04A",
    transactionType: "Vendor bills goods for a customer order" }] };
}
