// Dedicated reversal endpoint. Reuse the ledger webhook's authorization and error handling.
import postgres from "npm:postgres@3.4.9";
import { handleRequest } from "../ledger-payment/handler.ts";
import { type ReversalRequest } from "./reversal.ts";
import { reverseAndSync } from "./service.ts";
import { PostingError } from "../ledger-payment/errors.ts";
import { inDatabaseRegion } from "../_shared/database-region.ts";

// ==================== CONFIGURATION ====================
const environment = {
  databaseUrl: Deno.env.get("SUPABASE_DB_URL") ?? "",
  webhookSecret: Deno.env.get("LEDGER_WEBHOOK_SECRET") ?? "",
  airtableToken: Deno.env.get("AIRTABLE_PAT") ?? "",
};

const sql = environment.databaseUrl
  ? postgres(environment.databaseUrl, { prepare: false, max: 1, idle_timeout: 20, ssl: { rejectUnauthorized: true } })
  : undefined;

// ==================== HTTP ENTRY ====================
const region = { projectUrl: Deno.env.get("SUPABASE_URL") ?? "", executionRegion: Deno.env.get("SB_REGION") ?? "", webhookSecret: environment.webhookSecret };
Deno.serve((request: Request) => inDatabaseRegion(request, "ledger-reversal", region, request =>
  handleRequest(request, environment, (event: ReversalRequest & { dashboard?: ReversalRequest }) => {
    // The wrapper makes an older deployed receiver reject this request instead of reversing the whole source.
    if ("dashboard" in event) {
      if (!event.dashboard?.journalEntryId) throw new PostingError("A dashboard reversal requires one journal ID.");
      return reverseAndSync(sql!, event.dashboard, environment.airtableToken);
    }
    if ("journalEntryId" in event) throw new PostingError("Use the dashboard request format for a single journal.");
    return reverseAndSync(sql!, event, environment.airtableToken);
  })
));
