import type { Sql, TransactionSql } from "npm:postgres@3.4.9";
import type { LedgerPaymentEvent } from "../ledger-payment/ledger.ts";
import { FIN_INVOICE, OPS_LINE } from "./plan.ts";
import { customerReturnRules, RETURN_MTA_TABLE } from "./customer-returns.ts";
import { stockCountRules } from "./count-adjustments.ts";

const tracked = new Set(["STK-09A","STK-09B","STK-09C","STK-01", "STK-02", "STK-03A", "STK-03B", "STK-04A", "STK-04B", "STK-05", "STK-06", "STK-07",
  ...Object.values(customerReturnRules).map(rule => rule.code), ...Object.values(stockCountRules).map(rule => rule.code)]);
const OPS_PO = "tbluu8xLl2sH5K6Bl";
const FIN_PAYMENT = "tblR61NG9i0giid28";

export class InventoryAttemptRun {
  private attempts = new Map<string, { rule: string; table: string; source: string; reason?: string }>();
  private runKey: string;

  constructor(retryKey: unknown) {
    if (retryKey !== undefined && (typeof retryKey !== "string" || !/^[A-Za-z0-9:_-]{1,140}$/.test(retryKey))) {
      throw new Error("Provide a valid inventory run key.");
    }
    this.runKey = "inventory:" + (retryKey ?? crypto.randomUUID());
  }

  private add(rule: string, table: string, source: string, reason?: string) {
    this.attempts.set(`${rule}/${table}/${source}`, { rule, table, source, reason });
  }

  event(event: LedgerPaymentEvent) {
    const source = event.inventoryReturnPoId ?? event.inventoryReturnRecordId ?? event.inventoryLineRecordId ?? event.invoiceRecordId ?? event.paymentRecordId;
    if (!source) return;
    const table = event.inventoryReturnPoId ? OPS_PO : event.inventoryReturnRecordId ? RETURN_MTA_TABLE :
      event.inventoryLineRecordId ? OPS_LINE : event.invoiceRecordId ? FIN_INVOICE : FIN_PAYMENT;
    for (const { ruleCode } of event.categories) {
      if (tracked.has(ruleCode)) this.add(ruleCode, table, source);
    }
  }

  commitment(source: string, reason?: string) {
    this.add("STK-01", OPS_PO, source, reason);
  }

  async save(tx: TransactionSql, outcome: "succeeded" | "failed") {
    const attempts = [...this.attempts.values()];
    if (!attempts.length) return;
    await tx`insert into public.ledger_daily_runs(run_key,state)
      values (${this.runKey},'{"done":true,"mode":"inventory"}'::jsonb) on conflict(run_key) do nothing`;
    await tx`insert into public.ledger_rule_attempts(run_id,rule_code,source_table,source_record_id,outcome,error)
      select r.id,a.rule,a."table",a.source,${outcome},
        case when ${outcome}::text = 'failed' then coalesce(a.reason, 'Inventory posting did not finish. Review the source and worker logs.') end
      from public.ledger_daily_runs r
      cross join jsonb_to_recordset(${tx.json(attempts)}) a(rule text,"table" text,source text,reason text)
      where r.run_key=${this.runKey}
      on conflict(run_id,rule_code,source_table,source_record_id) do update
      set outcome=excluded.outcome,error=excluded.error,occurred_at=excluded.occurred_at
      where ledger_rule_attempts.outcome<>'succeeded'`;
  }

  async finish(sql: Sql, outcome: "succeeded" | "failed") {
    if (!this.attempts.size) return;
    await sql.begin(async tx => {
      await tx`set local role service_role`;
      await this.save(tx, outcome);
    });
  }
}
