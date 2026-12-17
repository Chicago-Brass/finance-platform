export type CommitmentMemo = { asOf: string; cents: number };
export type CommitmentOrder = {
  id: string; date: string; ordered: number; shipped: number; remaining: number; units: number;
};
export type CommitmentDetail = CommitmentMemo & { orders: CommitmentOrder[] };

export function matchesMemo(memo: CommitmentMemo, detail?: CommitmentDetail | null) {
  if (!detail || detail.asOf !== memo.asOf || detail.cents !== memo.cents) return false;
  return detail.orders.every(row => row.ordered - row.shipped === row.remaining)
    && detail.orders.reduce((sum, row) => sum + row.remaining, 0) === memo.cents;
}

export function commitmentRows(orders: CommitmentOrder[], all: boolean, search: string) {
  const query = search.trim().toLowerCase();
  return orders.filter(row => (all || row.remaining !== 0) &&
    (!query || row.id.toLowerCase().includes(query) || row.date.includes(query)));
}
