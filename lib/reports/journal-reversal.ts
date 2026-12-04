import { ledgerRead, reportUser } from "./report-session";

export async function canReverseJournals() {
  const { email } = await reportUser();
  if (!email) return false;
  return ledgerRead(async client => {
    const { data, error } = await client.from("app_users").select("can_manage_periods")
      .eq("email", email.toLowerCase()).eq("active", true).maybeSingle();
    if (error) throw new Error("Journal reversal permissions could not be checked.");
    return data?.can_manage_periods === true;
  });
}

export function isJournalReversalSource(entry: {
  status: string; source_system: string; source_table: string | null;
  source_record_id: string | null; reverses_entry_id: string | null;
}) {
  return entry.status === "posted" && entry.source_system === "airtable" &&
    !!entry.source_table && !!entry.source_record_id && !entry.reverses_entry_id;
}

export async function getJournalReversalTarget(entryNumber: number) {
  return ledgerRead(async client => {
    const { data, error } = await client.from("journal_entries")
      .select("id,status,source_system,source_table,source_record_id,reverses_entry_id")
      .eq("entry_number", entryNumber).maybeSingle();
    if (error) throw new Error("Journal entry could not be loaded.");
    return data && isJournalReversalSource(data) ? data : null;
  });
}

export async function journalCanShowReversal(entry: { id: string; rule_code: string | null } & Parameters<typeof isJournalReversalSource>[0]) {
  if (!isJournalReversalSource(entry)) return false;
  return ledgerRead(async client => {
    const [allowed, reversal, rule] = await Promise.all([
      canReverseJournals(),
      client.from("journal_entries").select("id").eq("reverses_entry_id", entry.id)
        .in("status", ["posted", "pending"]).maybeSingle(),
      entry.rule_code ? client.from("ledger_rules").select("reversible").eq("rule_code", entry.rule_code).maybeSingle() : null,
    ]);
    return allowed && !reversal.error && !rule?.error && !reversal.data && rule?.data?.reversible !== false;
  });
}
