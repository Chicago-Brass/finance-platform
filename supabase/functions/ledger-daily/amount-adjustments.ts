import type { AirtableClient, AirtableRecord } from "./airtable.ts";
import { createCategoryEvaluator, sourceFields } from "./categories/index.ts";
import { POSTING_FIELDS, paymentSentFields, paymentEventsFields, invoiceWorkerFields, depreciationFields, prepayFields, LOAN_RECORDS } from "./definitions.ts";
import { BudgetExceeded } from "./retry.ts";
import type { LedgerStore, RunState, RunStore, CategoryDefinition, RunJob, RuleAttempt } from "./types.ts";
import type { LedgerPaymentCheck, LedgerPaymentEvent } from "../ledger-payment/ledger.ts";
import { CASH_PAYMENT_AMOUNT_RULES, DIRECT_INVOICE_AMOUNT_RULES, INVOICE_AMOUNT_RULES, INVOICE_LINE_AMOUNT_RULES, INVOICE_LINE_PAYMENT_AMOUNT_RULES } from "../_shared/invoice-amount-rules.ts";

export const INVOICES = invoiceWorkerFields.TABLES.invoices;
const AMOUNT = invoiceWorkerFields.INVOICE_FIELDS.amount;
const SNAPSHOT = "fldIQUSA3CtINvcs1";
const NEEDS_ADJUSTMENT = "fldO3NIp5kPjP9kyy";
export const PAYMENTS = paymentSentFields.TABLES.payments;
const PAYMENT_AMOUNT = paymentSentFields.PAYMENT_FIELDS.amount;
const PAYMENT_SNAPSHOT = "fld4AFbT2TYCcP1Fn";
const PAYMENT_NEEDS_ADJUSTMENT = "fldqFxmVmcIpSXCVl";
// shortcut: card statements own their complete bank journal; add payment families after verifying their linked posting dependencies.
const CARD_STATEMENT_RULE = "PAY-09";
const INVOICE_PAYMENT_FIELD = invoiceWorkerFields.INVOICE_FIELDS.payments;
const VENDOR_CREDIT_FIELDS = paymentSentFields.CREDIT_FIELDS;
const CREDIT_BASED_PAYMENTS = new Set(["PAY-03", "PAY-11"]);
export const REVIEW_ONLY_INVOICE_AMOUNT_RULES = new Set(["PAY-28"]);
const INVOICE_CREDIT_FIELDS = [paymentSentFields.INVOICE_FIELDS.sourceCredits, paymentSentFields.INVOICE_FIELDS.creditsApplied];
const INVOICE_SETTLEMENT_FIELDS = [INVOICE_PAYMENT_FIELD, ...INVOICE_CREDIT_FIELDS];
export const AR_RECEIPT_RULES = new Map([["INV-12", "INV-13"], ["INV-15", "INV-16"]]);

function hasValue(value: unknown) {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}
export const INVOICE_LINES = paymentSentFields.TABLES.lines;
export const SETTLED_LINE_RULES = new Map([
  ["PAY-10", "Early-payment discount amount changed. Review the discount with its linked bill and payment."],
  ["PAY-16", "Loan repayment line amount changed. Review its invoice, principal or interest, and linked bank payment."],
]);
const STANDALONE_AMOUNT_SOURCES = [
  { tableId: INVOICE_LINES, amountField: paymentSentFields.LINE_FIELDS.amount },
  { tableId: depreciationFields.TABLE, amountField: depreciationFields.FIELDS.amount },
  { tableId: prepayFields.TABLE, amountField: prepayFields.FIELDS.amount },
  { tableId: LOAN_RECORDS.table, amountField: LOAN_RECORDS.amount },
] as const;

type AmountWatch = {
  tableId: string; amountField: string; snapshotField: string; flag: string; rules: CategoryDefinition[];
  checkpoint?: "amountAdjustmentIds" | "paymentAmountAdjustmentIds";
  post?: NonNullable<LedgerStore["adjustInvoiceAmount"]>;
};


export function signedCents(amount: unknown): string | null {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return null;
  const [digits, exponent = "0"] = String(Math.abs(amount)).split("e");
  const cents = Math.sign(amount) * Math.round(Number(`${digits}e${Number(exponent) + 2}`));
  return Number.isSafeInteger(cents) ? (cents / 100).toFixed(2) : null;
}

export function matchesAmount(event: LedgerPaymentEvent, amount: string | null): amount is string {
  const [category] = event.categories;
  return !!amount && event.categories.length === 1 && !category.entryKey &&
    category.postings.length === 1 && category.postings[0].amount === amount;
}

export async function saveSnapshot(client: AirtableClient, tableId: string, recordId: string, field: string, amount: number) {
  await client.update(tableId, [{ id: recordId, fields: { [field]: amount } }]);
}

export function recordAmountReview(job: RunJob, rule: CategoryDefinition, recordId: string, reason: string | null) {
  if (!job.state.dryRun)
    (job.amountReviews ??= []).push({ sourceTable: rule.tableId, sourceRecordId: recordId, ruleCode: rule.code, reason });
}

export function amountWatches(client: AirtableClient, ledger: LedgerStore, state: RunState, amountRules: CategoryDefinition[], canWrite: boolean): AmountWatch[] {
  const tracksInvoiceAmounts = canWrite && !!(ledger.adjustPostedAmount || ledger.adjustInvoiceAmount);
  const tracksPaymentAmounts = canWrite && !!(ledger.adjustPostedAmount || ledger.adjustPaymentAmount);
  const watches: AmountWatch[] = [
    { tableId: INVOICES, amountField: AMOUNT, snapshotField: SNAPSHOT, flag: NEEDS_ADJUSTMENT, checkpoint: "amountAdjustmentIds",
      rules: amountRules.filter(category => tracksInvoiceAmounts && (REVIEW_ONLY_INVOICE_AMOUNT_RULES.has(category.code) || INVOICE_AMOUNT_RULES.has(category.code) ||
        ((ledger.adjustPostedAmount || ledger.adjustEvaluatedAmount) && DIRECT_INVOICE_AMOUNT_RULES.has(category.code)))),
      post: ledger.adjustInvoiceAmount?.bind(ledger) },
    { tableId: PAYMENTS, amountField: PAYMENT_AMOUNT, snapshotField: PAYMENT_SNAPSHOT, flag: PAYMENT_NEEDS_ADJUSTMENT, checkpoint: "paymentAmountAdjustmentIds",
      rules: amountRules.filter(category => tracksPaymentAmounts &&
        (category.code === CARD_STATEMENT_RULE || INVOICE_LINE_PAYMENT_AMOUNT_RULES.has(category.code) || CREDIT_BASED_PAYMENTS.has(category.code) ||
          ((ledger.adjustPostedAmount || ledger.adjustCashPayment) && CASH_PAYMENT_AMOUNT_RULES.has(category.code)))),
      post: ledger.adjustPaymentAmount?.bind(ledger) },
  ];
  if (!state.done && canWrite && (ledger.adjustPostedAmount || ledger.adjustEvaluatedAmount) && typeof client.table === "function") {
    for (const source of STANDALONE_AMOUNT_SOURCES) {
      const rules = amountRules.filter(category => category.tableId === source.tableId &&
        (source.tableId !== INVOICE_LINES || INVOICE_LINE_AMOUNT_RULES.has(category.code) || SETTLED_LINE_RULES.has(category.code)));
      if (!rules.length) continue;
      const fields = client.table(source.tableId).fields;
      const snapshot = fields.find(field => field.name === "Ledger Amount Snapshot" && field.type === "currency");
      const flag = fields.find(field => field.name === "Needs Ledger Amount Adjustment" && field.type === "formula");
      if (snapshot && flag) watches.push({ ...source, snapshotField: snapshot.id, flag: flag.id, rules });
    }
  }
  return watches;
}

interface AdjustmentPhase {
  client: AirtableClient;
  runs: RunStore;
  ledger: LedgerStore;
  job: RunJob;
  amountRules: CategoryDefinition[];
  watches: AmountWatch[];
  evaluate: (category: CategoryDefinition, source: AirtableRecord, replay?: boolean) => Promise<LedgerPaymentEvent | null>;
  maxRecords: number;
  deadline: number;
  recordAttempt: (job: RunJob, category: CategoryDefinition, recordId: string, outcome: RuleAttempt["outcome"], error?: string | null) => void;
  recordError: (state: RunState, category: CategoryDefinition, recordId: string, message: string) => void;
  safeAttemptError: (error: unknown) => string;
  log: (message: string, details: unknown) => void;
  runKey: string;
}

export async function runAmountAdjustments({ client, runs, ledger, job, amountRules, watches, evaluate, maxRecords, deadline,
  recordAttempt, recordError, safeAttemptError, log, runKey }: AdjustmentPhase) {
  const state = job.state;
  let processed = 0;
  const cashPaymentRules = amountRules.filter(category => category.tableId === PAYMENTS && CASH_PAYMENT_AMOUNT_RULES.has(category.code));
  for (const watch of watches) {
    if (!watch.rules.length || (!watch.post && !ledger.adjustPostedAmount && !ledger.adjustEvaluatedAmount) || processed >= maxRecords ||
        (state.source && state.source.tableId !== watch.tableId)) continue;
    const { tableId, amountField, snapshotField, flag, checkpoint, rules } = watch;
    const ownerRules = amountRules.filter(rule => rule.tableId === tableId);
    let ids = checkpoint ? state[checkpoint] : state.otherAmountAdjustmentIds?.[tableId];
    if (!ids) {
      const discovered = await ledger.listAmountWritebacks?.(tableId) ?? [];
      const flagFilter = client.eq(tableId, flag, 1);
      const filter = state.source ? `AND(RECORD_ID()=${JSON.stringify(state.source.recordId)},${flagFilter})` : flagFilter;
      let offset: string | null = null;
      do {
        const page = await client.queryIds(tableId, filter, offset);
        discovered.push(...page.ids);
        offset = page.offset;
      } while (offset);
      discovered.push(...await ledger.listAmountReviews?.(tableId, ownerRules.map(rule => rule.code)) ?? []);
      ids = [...new Set(discovered)].filter(id => !state.source || id === state.source.recordId);
      if (checkpoint) state[checkpoint] = ids;
      else (state.otherAmountAdjustmentIds ??= {})[tableId] = ids;
      await runs.save(job);
    }
    while (ids.length && processed < maxRecords && Date.now() + 20_000 < deadline) {
      const recordId = ids[0];
      let category = rules[0];
      let postedRules: CategoryDefinition[] | undefined;
      async function readPostedRules() {
        if (postedRules) return postedRules;
        await ledger.prepareSources(tableId, [recordId]);
        const posted = await Promise.all(ownerRules.map(rule => ledger.findCategory(tableId, recordId, rule.code)));
        postedRules = ownerRules.filter((_rule, index) => posted[index].length);
        return postedRules;
      }
      try {
        const pending = await ledger.amountWriteback?.(tableId, recordId);
        if (pending) {
          client.requireWritebackBudget();
          await ledger.syncLinks(tableId, recordId);
          await saveSnapshot(client, tableId, recordId, snapshotField, Number(pending.amount));
          await ledger.finishAmountWriteback?.(tableId, recordId, pending.revision);
        }
        const paymentCancelled = paymentEventsFields.PAYMENT_FIELDS.cancelled;
        const fields = [...new Set([amountField, snapshotField, flag, ...rules.flatMap(sourceFields), ...(tableId === PAYMENTS ? [paymentCancelled, invoiceWorkerFields.PAYMENT_FIELDS.generatedCredits] : tableId === INVOICES && ledger.adjustEvaluatedAmount ? [...INVOICE_SETTLEMENT_FIELDS, VENDOR_CREDIT_FIELDS.recipientInvoices, VENDOR_CREDIT_FIELDS.available, paymentSentFields.INVOICE_FIELDS.application] : [])])];
        client.clearRecordCache({ tableId, recordId });
        const source = await client.readRecord(tableId, recordId, fields);
        if (!source) throw new Error("Airtable source is unavailable for amount review.");
        const controls = POSTING_FIELDS[tableId as keyof typeof POSTING_FIELDS];
        if (source.value(flag)) {
          const cancelledField = tableId === INVOICES ? POSTING_FIELDS[INVOICES].cancelled : tableId === PAYMENTS ? paymentCancelled : undefined;
          if ((cancelledField && source.value(cancelledField)) || source.value(controls.reverse) || source.value(controls.reverseDate))
            throw new Error("Cancelled or reversed sources require review before an amount adjustment.");
          if (tableId === PAYMENTS && !ledger.adjustPostedAmount) {
            const rulesOnRecord = await readPostedRules();
            if (rulesOnRecord.some(rule => INVOICE_LINE_PAYMENT_AMOUNT_RULES.has(rule.code)))
              throw new Error("Payment amount is derived from invoice lines. Review the lines and bank payment together.");
            if (rulesOnRecord.some(rule => CREDIT_BASED_PAYMENTS.has(rule.code)))
              throw new Error("Payment amount affects a customer overpayment or vendor credit. Review the linked credit before adjusting.");
          }
          const baseline = signedCents(source.value(snapshotField)), target = signedCents(source.value(amountField));
          if (!baseline || !target)
            throw new Error("Blank source amounts require review before an adjustment.");
          const toZero = target === "0.00";
          const zeroChange = toZero || baseline === "0.00";
          if (tableId === LOAN_RECORDS.table) {
            const setup = source.text(LOAN_RECORDS.setup);
            const fundingRule = setup === LOAN_RECORDS.cashSetup ? "PAY-31" : setup === LOAN_RECORDS.purchaseSetup ? "PAY-33" : null;
            category = rules.find(rule => rule.code === fundingRule) ?? category;
            throw new Error("Loan amount changed. Review its funding or opening journal and linked principal repayments together.");
          }
          let discountInvoice: AirtableRecord | undefined;
          if (tableId === INVOICE_LINES) {
            const settled = (await readPostedRules()).find(rule => SETTLED_LINE_RULES.has(rule.code));
            if (settled && (settled.code !== "PAY-10" || !ledger.adjustPostedAmount || Number(baseline) >= 0 || Number(target) >= 0))
              throw new Error(SETTLED_LINE_RULES.get(settled.code));
            const invoiceLinks = source.value(paymentSentFields.LINE_FIELDS.invoices);
            if (!Array.isArray(invoiceLinks) || invoiceLinks.length !== 1 || typeof invoiceLinks[0]?.id !== "string")
              throw new Error("Invoice line amount requires review of its parent invoice and settlement.");
            const invoiceId = invoiceLinks[0].id;
            client.clearRecordCache({ tableId: INVOICES, recordId: invoiceId });
            const checks = [...INVOICE_CREDIT_FIELDS, POSTING_FIELDS[INVOICES].cancelled];
            const invoice = await client.readRecord(INVOICES, invoiceId, settled ? [...checks, AMOUNT, INVOICE_PAYMENT_FIELD] : checks);
            if (!invoice || checks.some(field => hasValue(invoice.value(field))))
              throw new Error("Invoice line amount requires review of its parent invoice and settlement.");
            if (settled) discountInvoice = invoice;
          }
          const evaluateMatches = async () => {
            const matches: { category: CategoryDefinition; event: LedgerPaymentEvent }[] = [];
            for (const candidate of rules) {
              if (REVIEW_ONLY_INVOICE_AMOUNT_RULES.has(candidate.code) ||
                  (SETTLED_LINE_RULES.has(candidate.code) && (candidate.code !== "PAY-10" || !discountInvoice)) ||
                  (!ledger.adjustPostedAmount && INVOICE_LINE_PAYMENT_AMOUNT_RULES.has(candidate.code)) || CREDIT_BASED_PAYMENTS.has(candidate.code)) continue;
              const event = await evaluate(candidate, source, candidate.code === "PAY-10");
              if (event) matches.push({ category: candidate, event });
            }
            return matches;
          };
          const latest = await evaluateMatches();
          if (toZero && (latest.length || baseline === target || !ledger.adjustPostedAmount))
            throw new Error("A zero amount with continuing posting activity requires review.");
          const matches = toZero
            ? await client.withAmount({ tableId, recordId }, amountField, Number(baseline), evaluateMatches)
            : latest;
          if (zeroChange && (matches.some(match => match.event.customerSettlement || ["EXP-35", "PAY-10"].includes(match.category.code)) ||
              (tableId === INVOICES && INVOICE_SETTLEMENT_FIELDS.some(field => hasValue(source.value(field))))))
            throw new Error("A zero amount requires review of linked settlements or allocations.");
          if (!matches.length) throw new Error("Changed source no longer matches an amount posting rule.");
          const { event: matched } = matches[0];
          category = matches[0].category;
          const vendorCredit = category.code === "INV-08" || (category.code === "EXP-37" &&
            source.text(invoiceWorkerFields.INVOICE_FIELDS.vendorTypeAP) === "AP - Credit");
          if (tableId === INVOICES && vendorCredit &&
              (Number(baseline) >= 0 || Number(target) >= 0 ||
                source.text(paymentSentFields.INVOICE_FIELDS.application) !== "Credit to Another Order" ||
                hasValue(source.value(VENDOR_CREDIT_FIELDS.recipientInvoices)) ||
                signedCents(source.value(VENDOR_CREDIT_FIELDS.available)) !== "0.00"))
            throw new Error("Vendor credit amount requires review of its application and settlement.");
          const paymentChecks: LedgerPaymentCheck[] = [];
          const settlementInvoice = discountInvoice ?? (tableId === INVOICES && ledger.adjustEvaluatedAmount &&
            INVOICE_SETTLEMENT_FIELDS.some(field => hasValue(source.value(field))) ? source : null);
          if (settlementInvoice) {
            const links = settlementInvoice.value(INVOICE_PAYMENT_FIELD);
            const invoiceType = discountInvoice ? null : source.text(invoiceWorkerFields.INVOICE_FIELDS.type);
            const receiptRule = !discountInvoice && invoiceType === "AR"
              ? cashPaymentRules.find(rule => rule.code === AR_RECEIPT_RULES.get(category.code))
              : undefined;
            const paymentRules = receiptRule ? [receiptRule] : cashPaymentRules;
            if (!Array.isArray(links) || !links.length || !paymentRules.length || links.some(link => typeof link?.id !== "string") ||
                (discountInvoice ? links.length !== 1 : category.code === "EXP-32" || vendorCredit ||
                  (invoiceType !== "AP" && (!receiptRule || links.length !== 1)) ||
                  INVOICE_CREDIT_FIELDS.some(field => hasValue(source.value(field)))))
              throw new Error("Invoice has linked payments or credits and needs allocation review.");
            const linkedIds = [...new Set<string>(links.map(link => link.id))].sort();
            for (const linkedId of linkedIds) client.clearRecordCache({ tableId: PAYMENTS, recordId: linkedId });
            const linked = await client.readRecords(PAYMENTS, linkedIds,
              [PAYMENT_AMOUNT, paymentSentFields.PAYMENT_FIELDS.date, paymentSentFields.PAYMENT_FIELDS.invoices, ...paymentRules.flatMap(sourceFields)]);
            for (const payment of linked) {
              const paymentAmount = signedCents(payment.value(PAYMENT_AMOUNT));
              if (receiptRule) {
                const invoices = payment.value(paymentSentFields.PAYMENT_FIELDS.invoices);
                if (!paymentAmount || Number(paymentAmount) <= 0 || Number(paymentAmount) > Number(target) ||
                    !Array.isArray(invoices) || invoices.length !== 1 || invoices[0]?.id !== recordId ||
                    hasValue(payment.value(invoiceWorkerFields.PAYMENT_FIELDS.generatedCredits)) ||
                    payment.value(POSTING_FIELDS[PAYMENTS].reverse) || payment.value(POSTING_FIELDS[PAYMENTS].reverseDate))
                  throw new Error("Customer receipt requires allocation review before adjusting the invoice.");
                // The one receipt is replayed against the revised face amount before any settlement.
                const replayReceipt = createCategoryEvaluator(client, {
                  receivable: async id => id === recordId ? Number(target.replace(".", "")) : null,
                  credit: async () => 0,
                });
                const event = await replayReceipt(receiptRule, payment);
                if (!event || event.categories.length !== 1 || event.categories[0].ruleCode !== receiptRule.code ||
                    event.categories[0].notes)
                  throw new Error("Customer receipt requires allocation review before adjusting the invoice.");
                paymentChecks.push({ source: { tableId: PAYMENTS, recordId: payment.id }, events: [event], amount: paymentAmount });
                continue;
              }
              if (discountInvoice) {
                if (!paymentAmount || paymentAmount === "0.00") throw new Error("A linked payment has no complete posting calculation.");
                const invoices = payment.value(paymentSentFields.PAYMENT_FIELDS.invoices);
                if (!Array.isArray(invoices) || invoices.length !== 1 || invoices[0]?.id !== discountInvoice.id ||
                    signedCents(discountInvoice.value(AMOUNT)) !== paymentAmount)
                  throw new Error("Early-payment discount amount changed. Review the discount with its linked bill and payment.");
              }
              const events: LedgerPaymentEvent[] = [];
              for (const rule of paymentAmount && paymentAmount !== "0.00" ? cashPaymentRules : []) {
                const event = await evaluate(rule, payment);
                if (event && !event.customerSettlement) events.push(event);
              }
              const date = payment.value(paymentSentFields.PAYMENT_FIELDS.date);
              if (!events.length && (discountInvoice || typeof date !== "string"))
                throw new Error("A linked payment has no complete posting calculation.");
              paymentChecks.push({ source: { tableId: PAYMENTS, recordId: payment.id }, events, amount: paymentAmount,
                ...(typeof date === "string" ? { date } : {}) });
            }
          }
          const usePosted = ledger.adjustPostedAmount && !matches.some(match =>
            match.category.code === CARD_STATEMENT_RULE || match.category.code === "PAY-29");
          const cashPayment = tableId === PAYMENTS && matches.every(match =>
            CASH_PAYMENT_AMOUNT_RULES.has(match.category.code) || (usePosted && INVOICE_LINE_PAYMENT_AMOUNT_RULES.has(match.category.code)));
          if (zeroChange && (!usePosted || (tableId === PAYMENTS && !cashPayment)))
            throw new Error("A zero amount requires a complete posting calculation before an adjustment.");
          if (cashPayment) {
            if (matches.some(match => match.event.categories.some(group => group.ruleCode === "INV-16" || group.ruleCode === "PAY-03")) &&
                hasValue(source.value(invoiceWorkerFields.PAYMENT_FIELDS.generatedCredits)))
              throw new Error("Customer receipt already generated a credit. Review the receipt and credit together.");
            if (matches.some(match => match.category.code === "PAY-23")) {
              const links = source.value(paymentSentFields.PAYMENT_FIELDS.accounts);
              const field = paymentSentFields.ACCOUNT_FIELDS.number;
              const account = Array.isArray(links) && links.length === 1 && links[0]?.id
                ? await client.readRecord(paymentSentFields.TABLES.accounts, links[0].id, [field]) : null;
              if (account?.text(field) !== "112.100")
                throw new Error("Insurance payout bank differs from Fifth Third. Review the payment before adjusting it.");
            }
          }
          if (usePosted && (tableId !== PAYMENTS || cashPayment)) {
            const evaluated = rules.filter(rule => !REVIEW_ONLY_INVOICE_AMOUNT_RULES.has(rule.code) &&
              (!SETTLED_LINE_RULES.has(rule.code) || (rule.code === "PAY-10" && !!discountInvoice)) &&
              ![CARD_STATEMENT_RULE, "PAY-29", "PAY-11"].includes(rule.code) &&
              (rule.code !== "PAY-03" || rules.some(candidate => candidate.code === "INV-16"))).map(rule => rule.code);
            client.requireWritebackBudget();
            state.stats.posted += await ledger.adjustPostedAmount!({ tableId, recordId, recordName: source.name },
              latest.map(match => match.event), evaluated, baseline, target, paymentChecks,
              toZero ? matches.map(match => match.event) : undefined);
          } else if (cashPayment && ledger.adjustCashPayment) {
            const previous = await client.withAmount({ tableId, recordId }, amountField, Number(baseline), async () => {
              const events = [];
              for (const rule of rules.filter(rule => CASH_PAYMENT_AMOUNT_RULES.has(rule.code))) {
                const event = await evaluate(rule, source);
                if (event) events.push(event);
              }
              return events;
            });
            client.requireWritebackBudget();
            state.stats.posted += await ledger.adjustCashPayment(previous, matches.map(match => match.event), baseline, target);
          } else if (matches.length > 1) {
            throw new Error("Source amount matches more than one adjustment rule.");
          } else if (!watch.post || (tableId === INVOICES && (DIRECT_INVOICE_AMOUNT_RULES.has(category.code) || paymentChecks.length))) {
            const previous = await client.withAmount({ tableId, recordId }, amountField, Number(baseline), () => evaluate(category, source));
            if (!previous) throw new Error("The original amount no longer qualifies under the current invoice rule.");
            client.requireWritebackBudget();
            state.stats.posted += await ledger.adjustEvaluatedAmount!(previous, matched, target, paymentChecks);
          } else {
            if (!matchesAmount(matched, target)) throw new Error("Changed source no longer matches a supported whole-amount posting.");
            client.requireWritebackBudget();
            state.stats.posted += await watch.post(matched, baseline, target);
          }
          const committed = await ledger.amountWriteback?.(tableId, recordId);
          if (committed && committed.amount !== target)
            throw new Error("A different ledger amount is awaiting Airtable writeback.");
          await saveSnapshot(client, tableId, recordId, snapshotField, Number(target));
          if (committed) await ledger.finishAmountWriteback?.(tableId, recordId, committed.revision);
          for (const match of matches) recordAttempt(job, match.category, recordId, "succeeded");
        } else {
          const baseline = signedCents(source.value(snapshotField));
          const current = signedCents(source.value(amountField));
          if (baseline === null || current === null || baseline !== current)
            throw new Error("The Airtable snapshot does not match a verified current amount.");
        }
        for (const rule of ownerRules) recordAmountReview(job, rule, recordId, null);
      } catch (error) {
        if (error instanceof BudgetExceeded) throw error;
        const message = error instanceof Error ? error.message : "Ledger amount adjustment failed.";
        // A dirty record can stop matching its old rule after the edit. Use its posted rules for review.
        try {
          await readPostedRules();
        } catch (lookupError) {
          log("Could not identify posted adjustment rules", { runKey, tableId, recordId, error: safeAttemptError(lookupError) });
        }
        const reviewRules = postedRules?.length ? postedRules : [category];
        recordError(state, reviewRules[0], recordId, message);
        const reason = safeAttemptError(error);
        for (const rule of reviewRules) recordAttempt(job, rule, recordId, "failed", reason);
        recordAmountReview(job, reviewRules[0], recordId, reason);
        log("Ledger amount adjustment needs review", { runKey, tableId, recordId, rules: reviewRules.map(rule => rule.code), message });
      }
      ids.shift();
      state.stats.processed++;
      processed++;
      await runs.save(job);
    }
    if (ids.length) throw new BudgetExceeded("Resume pending amount adjustments before ordinary posting.");
  }
  return processed;
}
