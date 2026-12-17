const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Maintenance launches a standalone guide with local assets", async () => {
  const root = path.join(__dirname, "..");
  const tabs = fs.readFileSync(path.join(__dirname, "MaintenanceTabs.tsx"), "utf8");
  assert.match(tabs, /<a href="\/documentation" target="_blank" rel="noopener noreferrer"/);
  const { default: config } = await import("../next.config.mjs");
  const route = (await config.rewrites()).find(r => r.source === "/documentation");
  const html = fs.readFileSync(path.join(root, "public", route.destination), "utf8");
  assert.doesNotMatch(html, /<iframe/i);
  const assets = Array.from(html.matchAll(/<(?:img|script|link)\b[^>]*?\b(?:src|href)="([^"#]+)"/gi), m => m[1]);
  assert.ok(assets.includes("/documentation/guide.js"));
  for (const file of assets) {
    assert.match(file, /^\/documentation\//);
    assert.ok(fs.statSync(path.join(root, "public", file)).size > 0, file);
  }
});
