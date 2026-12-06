import { invoiceWorkerFields, VENDOR_SETTLEMENT_FIELDS } from "../definitions.ts";

interface Invoice {
  id: string;
  value(field: string): unknown;
}

function paymentCents(amount: unknown): number {
  if (typeof amount !== "number" || !Number.isFinite(amount)) throw new Error("Payment Amount is missing or invalid.");
  const [digits, exponent = "0"] = String(Math.abs(amount)).split("e");
  return Math.sign(amount) * Math.round(Number(`${digits}e${Number(exponent) + 2}`));
}

// Allocate once by invoice so disjoint category filters cannot claim the same rounding cent.
export function allocateInvoicePaymentCents(amount: unknown, invoices: readonly Invoice[], matching: readonly Invoice[], proportionField: string | ((invoice: Invoice) => number)): number {
  if (!matching.length) return 0;
  const total = paymentCents(amount);
  const checked = (value: number) => {
    if (!Number.isSafeInteger(value)) throw new Error("Payment allocation exceeds safe cent precision.");
    return value;
  };
  checked(total);
  if (!total) return 0;
  const selected = new Set(matching.map(invoice => invoice.id));
  const unique = [...new Map(invoices.map(invoice => [invoice.id, invoice])).values()];
  if ([...selected].some(id => !unique.some(invoice => invoice.id === id))) throw new Error("Allocated invoice is not linked to this payment.");
  const shares = unique.map(invoice => {
    const share = typeof proportionField === "string" ? invoice.value(proportionField) : proportionField(invoice);
    if (typeof share !== "number" || !Number.isFinite(share)) throw new Error("Invoices.Payment Proportion For Batch Allocation is missing or invalid.");
    const [digits, exponent = "0"] = String(Math.abs(share)).split("e");
    const [integer, fraction = ""] = digits.split(".");
    return { id: invoice.id, share, units: BigInt(integer + fraction) * BigInt(Math.sign(share)), scale: fraction.length - Number(exponent) };
  });
  const totalShare = shares.reduce((sum, invoice) => sum + invoice.share, 0);
  if (!Number.isFinite(totalShare) || Math.abs(totalShare - 1) > 1e-9) throw new Error("Invoice payment proportions must total 100% for the same invoice batch.");
  const scale = Math.max(0, ...shares.map(invoice => invoice.scale));
  const weights = shares.map(invoice => ({ id: invoice.id, units: invoice.units * 10n ** BigInt(scale - invoice.scale) }));
  const weightTotal = weights.reduce((sum, invoice) => sum + invoice.units, 0n), magnitude = BigInt(Math.abs(total));
  const parts = weights.map(invoice => {
    const numerator = magnitude * invoice.units;
    let cents = numerator / weightTotal, remainder = numerator % weightTotal;
    // Floor negative credit shares too; truncation can hide opposing one-cent errors.
    if (remainder < 0n) { cents--; remainder += weightTotal; }
    checked(Number(cents));
    return { id: invoice.id, cents, remainder };
  });
  let remaining = magnitude - parts.reduce((sum, invoice) => sum + invoice.cents, 0n);
  if (remaining < 0n || remaining > BigInt(parts.length)) throw new Error("Payment allocation exceeds safe cent precision.");
  for (const part of [...parts].sort((a, b) => a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1)) {
    if (!remaining) break;
    part.cents++;
    remaining--;
  }
  return checked(Number(parts.filter(invoice => selected.has(invoice.id)).reduce((sum, invoice) => sum + invoice.cents, 0n)) * Math.sign(total));
}

export function allocateVendorPaymentCents(amount: unknown, invoices: readonly (Invoice & { text(field: string): string })[], matching: readonly Invoice[]): number {
  if (!matching.length) return 0;
  const cash = paymentCents(amount);
  if (!cash) return 0;
  const fields = invoiceWorkerFields.INVOICE_FIELDS;
  const credit = VENDOR_SETTLEMENT_FIELDS;
  const isCredit = (invoice: typeof invoices[number]) => invoice.text(fields.vendorTypeAP) === "AP - Credit";
  const unique = [...new Map(invoices.map(invoice => [invoice.id, invoice])).values()];
  const bills = unique.filter(invoice => !isCredit(invoice));
  const appliedIds = new Set<string>();
  for (const bill of bills) {
    const applied = bill.value(credit.creditsApplied);
    if (applied == null || applied === 0) continue;
    const sources = bill.value(credit.sourceCredits) as { id: string }[] | null;
    if (typeof applied !== "number" || !Number.isFinite(applied) || applied >= 0 || !sources?.length) {
      throw new Error("Vendor payment requires each applied credit to link to the bill it reduces.");
    }
    for (const source of sources) appliedIds.add(source.id);
  }
  for (const invoice of unique.filter(isCredit)) {
    if (!appliedIds.has(invoice.id) || invoice.text(credit.application) !== "Credit to Another Order") {
      throw new Error("A vendor credit in this payment must be applied to a linked bill.");
    }
  }
  if (!appliedIds.size) return allocateInvoicePaymentCents(amount, invoices, matching, fields.paymentProportion);

  const netUnits = new Map(bills.map(bill => {
    const due = bill.value(credit.amountToPay);
    if (typeof due !== "number" || !Number.isFinite(due) || due < 0) {
      throw new Error("A payment with applied vendor credits requires a valid net amount to pay on each bill.");
    }
    return [bill.id, Math.round(due * 10_000)] as const;
  }));
  const total = [...netUnits.values()].reduce((sum, units) => sum + units, 0);
  if (!Number.isSafeInteger(total) || Math.round(total / 100) !== cash) {
    throw new Error("Vendor payment amount must match the linked bills' total after credits.");
  }
  // Applied credits are already in the net bill amounts, including credits also linked to the payment.
  return allocateInvoicePaymentCents(amount, bills, matching, bill => netUnits.get(bill.id)! / total);
}
