const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const script = fs.readFileSync(new URL("file://" + __dirname + "/ledger-record-action.js"), "utf8");
const source = { tableId: "tbldQXuqNEp8G5pfs", recordId: "rec00000000000001" };

const requestFieldId = "fld00000000000001";

async function invoke(action, respond, checked = true) {
    const outputs = {};
    const calls = [];
    const writes = [];
    const input = {
        config: () => ({ action, sourceTableId: source.tableId, sourceRecordId: source.recordId, requestFieldId, ledgerDailyUrl: "https://example.test/ledger-daily" }),
        secret: name => { assert.equal(name, "Dual Ledger Webhook Secret"); return "mock-secret"; },
    };
    await vm.runInNewContext("(async () => {" + script + "})()", {
        input,
        base: { getTable: id => {
            assert.equal(id, source.tableId);
            return {
                selectRecordAsync: async id => {
                    assert.equal(id, source.recordId);
                    return { getCellValue: key => { assert.equal(key, requestFieldId); return checked; } };
                },
                updateRecordAsync: async (id, values) => {
                    assert.equal(id, source.recordId);
                    writes.push(JSON.parse(JSON.stringify(values)));
                },
            };
        } },
        output: { set: (key, value) => { outputs[key] = value; } },
        fetch: async (url, options) => {
            assert.equal(url, "https://example.test/ledger-daily");
            assert.equal(options.headers["x-ledger-secret"], "mock-secret");
            calls.push(JSON.parse(options.body));
            return { ok: true, json: async () => respond(calls) };
        },
    });
    return { outputs, calls, writes };
}

(async () => {
    const queued = await invoke("queueRepost", () => ({ repostOn: "2026-11-20", requests: [] }));
    assert.deepEqual(queued.calls, [{ enqueueRepost: true, source }]);
    assert.equal(queued.outputs.repostOn, "2026-11-20");
    assert.deepEqual(queued.writes, [{ [requestFieldId]: false }]);
    const posted = await invoke("post", calls => calls.length === 1
        ? { done: false, requestForResume: calls[0] }
        : { done: true, stats: { posted: 1 } });
    assert.deepEqual(posted.calls[0], posted.calls[1]);
    assert.deepEqual(posted.calls[0].source, source);
    assert.equal(posted.calls[0].dryRun, false);
    assert.equal(posted.outputs.posted, 1);
    assert.deepEqual(posted.writes, [{ [requestFieldId]: false }]);
    const unchecked = await invoke("post", () => assert.fail("Unchecked requests must never call the webhook"), false);
    assert.deepEqual(unchecked.calls, []);
    assert.deepEqual(unchecked.writes, []);
    console.log("Airtable repost queue and immediate posting checks passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
