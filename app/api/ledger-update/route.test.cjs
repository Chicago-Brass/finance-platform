const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const host = "https://finance.example";
const production = "https://inzobaubbikyiekcfarj.supabase.co";
const code = ts.transpileModule(readFileSync(join(__dirname, "route.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture({ signedIn = true, url = production } = {}) {
  const calls = [];
  const afterTasks = [];
  const dependencies = {
    "next/server": { after: task => afterTasks.push(task) },
    "@/lib/dates": { todayChicago: () => "2026-12-01" },
    "@/lib/reports/report-session": { reportUser: async () => { if (!signedIn) throw Error("Sign in"); } },
    "@/lib/supabase/config": { supabaseConfig: () => ({ url }) },
  };
  const requestWebhook = async (target, init) => {
    const body = JSON.parse(init.body);
    calls.push({ target: target.href, body, headers: init.headers });
    return Response.json({ done: true, runKey: body.runKey, stats: { posted: 2, errors: 0 } });
  };
  const module = { exports: {} };
  new Function("require", "exports", "process", "fetch", "crypto", code)(
    name => dependencies[name], module.exports, { env: { LEDGER_WEBHOOK_SECRET: "test-only" } },
    requestWebhook, { randomUUID: () => "c55f06e8-f644-4a24-92e9-f6b4a4ea77e2" },
  );
  return { post: module.exports.POST, calls, afterTasks };
}

const request = (input = {}, origin = host) => new Request(host + "/api/ledger-update", {
  method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(input),
});

test("new dashboard sync starts on January 1 and ignores caller filters", async () => {
  const f = fixture();
  const response = await f.post(request({ fromDate: "1900-01-01", categoryCodes: ["EXP-01"], dryRun: true }));
  assert.equal(response.status, 200);
  const output = await response.json();
  assert.equal(output.posted, 2);
  assert.deepEqual(f.calls, [{
    target: production + "/functions/v1/ledger-daily",
    body: { runKey: output.runKey, dryRun: false, maxRecords: 50, fromDate: "2026-01-01", toDate: "2026-12-01" },
    headers: { "Content-Type": "application/json", "x-ledger-secret": "test-only", "x-region": "us-west-2" },
  }]);
  assert.equal(f.afterTasks.length, 1);
  await f.afterTasks[0]();
  assert.equal(f.calls[1].target, production + "/functions/v1/ledger-mta-sales");
});

test("dashboard sync preserves the date range when resuming new and existing runs", async () => {
  const f = fixture();
  const legacyKey = "scheduled:dashboard:2026-11-30:c55f06e8-f644-4a24-92e9-f6b4a4ea77e2";
  const newRun = await (await f.post(request())).json();
  assert.match(newRun.runKey, /:v2$/);
  assert.equal((await f.post(request({ runKey: newRun.runKey }))).status, 200);
  assert.equal((await f.post(request({ runKey: legacyKey }))).status, 200);
  assert.deepEqual(f.calls[1].body, f.calls[0].body);
  assert.equal(f.afterTasks.length, 1);
  assert.deepEqual(f.calls[2].body, {
    runKey: legacyKey, dryRun: false, maxRecords: 50, fromDate: "2026-11-17", toDate: "2026-11-30",
  });
});

test("dashboard sync sends no webhook for a cross-origin, signed-out or staging request", async () => {
  for (const [options, origin, status] of [
    [{}, "https://untrusted.example", 403],
    [{ signedIn: false }, host, 401],
    [{ url: "https://staging.example" }, host, 503],
  ]) {
    const f = fixture(options);
    assert.equal((await f.post(request({}, origin))).status, status);
    assert.deepEqual(f.calls, []);
  }
});
