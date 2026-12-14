import { OPS_LINE } from "./ops-po-line.ts";
import { RETURN_MTA_TABLE } from "./schedule-mta.ts";

export function ledgerWritebackToken(table: string, production: boolean) {
  const shared = Deno.env.get("AIRTABLE_PAT") ?? "";
  if (table === OPS_LINE) return production ? Deno.env.get("LEDGER_OPS_AIRTABLE_WRITE_PAT") ?? shared : "";
  if (table === RETURN_MTA_TABLE) return production ? Deno.env.get("LEDGER_SCHEDULE_AIRTABLE_WRITE_PAT") ?? shared : "";
  return shared;
}
