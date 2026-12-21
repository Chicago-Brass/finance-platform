import type { AirtableClient } from "../ledger-daily/airtable.ts";
import { OPS_BASE, OPS_TRANSACTION, isReturnTransaction } from "../_shared/ops-po-line.ts";

export const TRANSACTION_LINK = "fldxdgdkCBXCrOJOk";

export async function returnTransactionIds(client: AirtableClient, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const transactions = await client.readSourceRecords(OPS_BASE, OPS_TRANSACTION, ids,
    ["fldPJMLjqkSmGcg87", "fld4DsMNGzBHBkgy2"]);
  return new Set(transactions.filter(({ fields }) =>
    isReturnTransaction(fields.fldPJMLjqkSmGcg87, fields.fld4DsMNGzBHBkgy2)).map(row => row.id));
}
