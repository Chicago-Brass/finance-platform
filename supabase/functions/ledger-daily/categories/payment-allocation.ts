interface Invoice {
  id: string;
  value(field: string): unknown;
}

export function allocateInvoicePaymentCents(amount: unknown, invoices: readonly Invoice[], matching: readonly Invoice[], proportionField: string, vendorTypeField?: string): number {
  return allocateInvoicePaymentGroupsCents(amount, invoices, [matching], proportionField, vendorTypeField)[0];
}

// Allocate once by invoice so disjoint groups cannot claim the same rounding cent.
export function allocateInvoicePaymentGroupsCents(amount: unknown, invoices: readonly Invoice[], groups: readonly (readonly Invoice[])[], proportionField: string, vendorTypeField?: string): number[] {
  if (!groups.some(group => group.length)) return groups.map(() => 0);
  if (typeof amount !== "number" || !Number.isFinite(amount)) throw new Error("Payment Amount is missing or invalid.");
  const [digits, exponent = "0"] = String(Math.abs(amount)).split("e");
  const total = Math.sign(amount) * Math.round(Number(`${digits}e${Number(exponent) + 2}`));
  const checked = (value: number) => {
    if (!Number.isSafeInteger(value)) throw new Error("Payment allocation exceeds safe cent precision.");
    return value;
  };
  checked(total);
  if (!total) return groups.map(() => 0);
  const selected = groups.map(group => new Set(group.map(invoice => invoice.id)));
  const unique = new Map(invoices.map(invoice => [invoice.id, invoice]));
  if (selected.some(group => [...group].some(id => !unique.has(id)))) throw new Error("Allocated invoice is not linked to this payment.");
  const shares = [...unique.values()].map(invoice => {
    const share = invoice.value(proportionField);
    if (typeof share !== "number" || !Number.isFinite(share)) throw new Error("Invoices.Payment Proportion For Batch Allocation is missing or invalid.");
    const [digits, exponent = "0"] = String(Math.abs(share)).split("e");
    const [integer, fraction = ""] = digits.split(".");
    return { id: invoice.id, share, units: BigInt(integer + fraction) * BigInt(Math.sign(share)), scale: fraction.length - Number(exponent) };
  });
  const totalShare = shares.reduce((sum, invoice) => sum + invoice.share, 0);
  if (!Number.isFinite(totalShare) || Math.abs(totalShare - 1) > 1e-9) throw new Error("Invoice payment proportions must total 100% for the same invoice batch.");
  const cashShares = shares.filter(({id, share}) => {
    if (!vendorTypeField || share >= 0) return true;
    const type = unique.get(id)!.value(vendorTypeField);
    return (typeof type === "string" ? type : (type as {name?: string} | null)?.name) !== "AP - Credit";
  });
  if (cashShares.length < shares.length && cashShares.some(row => row.share < 0)) {
    throw new Error("A vendor credit batch has a negative invoice without an identified AP Credit.");
  }
  const scale = Math.max(0, ...shares.map(invoice => invoice.scale));
  const weights = cashShares.map(invoice => ({ id: invoice.id, units: invoice.units * 10n ** BigInt(scale - invoice.scale) }));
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
  const centsByInvoice = new Map(parts.map(part => [part.id, part.cents]));
  return selected.map(group => checked(Number([...group].reduce((sum, id) => sum + (centsByInvoice.get(id) ?? 0n), 0n)) * Math.sign(total)));
}
