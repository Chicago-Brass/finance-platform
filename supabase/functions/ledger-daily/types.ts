import type { LedgerPaymentCheck, LedgerPaymentEvent } from "../ledger-payment/ledger.ts";

export type { LedgerReference } from "../_shared/ledger-links.ts";
import type { LedgerReference } from "../_shared/ledger-links.ts";
export interface CategoryDefinition {
  id: string;
  code: string;
  name: string;
  module: string;
  tableId: string;
  eventType: LedgerPaymentEvent["eventType"];
  filter: (query: FormulaBuilder, repost?: boolean) => string;
  input: "record" | "linked-payment";
  status: "implemented" | "partial" | "blocked" | "deferred";
  related?: {
    tableId: string;
    filter: (query: FormulaBuilder, repost?: boolean) => string;
    linksFieldId: string;
    through?: { tableId: string; linksFieldId: string };
  };
}
export type SyncDateRange = { from: string; to: string };
export interface FormulaBuilder {
  dateRange?: SyncDateRange;
  ignorePostingMarkers?: boolean;
  field(tableId: string, fieldId: string): string;
  eq(tableId: string, fieldId: string, value: string | number): string;
  includes(tableId: string, fieldId: string, value: string): string;
}
export type SyncSource = { tableId: string; recordId: string };
export type ShipmentAmountReview = {
  recordId: string;
  postingKeys: string[];
  release: string;
  freight: string;
  coordination?: string;
  tax?: string;
};
export type RunState = {
  repostId?: string;
  createdFrom?: string;
  source?: SyncSource;
  dateRange?: SyncDateRange;
  dryRun: boolean;
  categoryIds: string[];
  categoryIndex: number;
  phase: "related" | "discover" | "process";
  offset: string | null;
  relatedIds: string[];
  relatedIndex: number;
  recordIds: string[];
  receiptDates?: Record<string, string>;
  recordIndex: number;
  stats: { candidates: number; processed: number; matched: number; posted: number; existing: number; zero: number; errors: number };
  errors: { category: string; recordId: string; message: string }[];
  done: boolean;
  amountAdjustmentIds?: string[];
  paymentAmountAdjustmentIds?: string[];
  otherAmountAdjustmentIds?: Record<string, string[]>;
  shipmentAmountReview?: ShipmentAmountReview[];
  shipmentsNeedingAmountReview?: string[];
  manualAmountReviewIds?: string[];
  manualEntriesNeedingAmountReview?: string[];
  settlementLineReview?: { recordId: string; ruleCode: string }[];
  settlementLinesNeedingAmountReview?: string[];
}
export type RuleAttempt = {
  ruleCode: string;
  sourceTable: string;
  sourceRecordId: string;
  outcome: "succeeded" | "failed" | "pending";
  error: string | null;
  occurredAt: string;
};
export type AmountReview = Pick<RuleAttempt, "sourceTable" | "sourceRecordId" | "ruleCode"> & { reason: string | null };
export interface RunJob { id: string; state: RunState; leaseToken: string; attempts?: RuleAttempt[]; amountReviews?: AmountReview[] }
export interface RunStore {
  claim(runKey: string, initial: RunState): Promise<RunJob | null>;
  lastShipmentReviewDay?(before: string): Promise<string | undefined>;
  save(job: RunJob): Promise<void>;
  release(job: RunJob): Promise<void>;
}
export interface LedgerStore {
  prepareSources(tableId: string, recordIds: string[]): Promise<void>;
  findCategory(tableId: string, recordId: string, rule: string): Promise<LedgerReference[]>;
  syncLinks(tableId: string, recordId: string, captureAmount?: boolean): Promise<LedgerReference[]>;
  hasReversals(tableId: string, recordId: string): Promise<boolean>;
  listAmountWritebacks?(tableId: string): Promise<string[]>;
  listAmountReviews?(tableId: string, ruleCodes: string[]): Promise<string[]>;
  manualAmountCandidates?(lineIds: string[], parentIds: string[]): Promise<string[]>;
  verifyPostedAmount?(event: LedgerPaymentEvent): Promise<void>;
  shipmentAmountCandidates?(itemIds: string[], transactionIds: string[], shipmentIds: string[]): Promise<ShipmentAmountReview[]>;
  amountWriteback?(tableId: string, recordId: string): Promise<{ revision: string; amount: string } | undefined>;
  finishAmountWriteback?(tableId: string, recordId: string, revision: string): Promise<void>;
  adjustPostedAmount?(source: NonNullable<LedgerPaymentEvent["source"]>, events: LedgerPaymentEvent[], rules: string[],
    baseline: string, target: string, paymentChecks?: LedgerPaymentCheck[], previous?: LedgerPaymentEvent[]): Promise<number>;
  adjustEvaluatedAmount?(before: LedgerPaymentEvent, after: LedgerPaymentEvent, target: string, paymentChecks?: LedgerPaymentCheck[]): Promise<number>;
  adjustCashPayment?(before: LedgerPaymentEvent[], after: LedgerPaymentEvent[], baseline: string, target: string): Promise<number>;
  adjustPaymentAmount?(event: LedgerPaymentEvent, baseline: string, target: string): Promise<number>;
  adjustInvoiceAmount?(event: LedgerPaymentEvent, baseline: string, target: string): Promise<number>;
  // Resolves only after posting and source writeback are confirmed.
  post(event: LedgerPaymentEvent, sourceAmount?: number): Promise<{ postedCount: number; duplicateCount: number; status?: string; requestId?: string }>;
}
