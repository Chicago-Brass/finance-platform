type PayableLine = { account_code: string; branch: string | null; invoice_ref: readonly string[] };

export function keepsProductPaymentBranches(previous: readonly PayableLine[], desired: readonly PayableLine[]): boolean {
  const previousBranches = new Map<string, Set<string | null>>();
  for (const line of previous) {
    if (line.account_code !== "211.100") continue;
    for (const id of line.invoice_ref) {
      if (!previousBranches.has(id)) previousBranches.set(id, new Set());
      previousBranches.get(id)!.add(line.branch);
    }
  }
  return desired.every(line => line.account_code !== "211.100" || line.invoice_ref.every(id => {
    const branches = previousBranches.get(id);
    return branches?.size === 1 && branches.has(line.branch);
  }));
}
