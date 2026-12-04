const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

test("Sidebar resizing snaps, saves on release, shares a width by group and supports keyboard adjustment and reset", () => {
  const previousWindow = global.window;
  const saved = new Map();
  const writes = [];
  global.window = {
    innerWidth: 1600,
    localStorage: {
      getItem: key => saved.get(key) ?? null,
      setItem(key, value) { writes.push(key); saved.set(key, value); },
      removeItem(key) { saved.delete(key); },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const source = fs.readFileSync(path.join(__dirname, "SidebarResizeHandle.tsx"), "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  function mount(group, originalWidth) {
    const width = new Map();
    const style = {
      getPropertyValue: key => width.get(key) ?? "",
      setProperty: (key, value) => width.set(key, value),
      removeProperty: key => width.delete(key),
    };
    const panel = {
      style, parentElement: { style },
      get offsetWidth() { return Number.parseInt(width.get("--sidebar-width"), 10) || originalWidth; },
    };
    const values = new Map();
    const handle = { parentElement: panel, setAttribute: (key, value) => values.set(key, value), focus() {}, setPointerCapture() {} };
    const refs = [handle, null];
    const hooks = { useRef: () => ({ current: refs.shift() }), useLayoutEffect: fn => fn() };
    const mod = { exports: {} };
    new Function("require", "module", "exports", code)(name => name === "react" ? hooks : name.endsWith(".css") ? {} : require(name), mod, mod.exports);
    const { props } = mod.exports.SidebarResizeHandle({ group, controls: "test-sidebar" });
    return { props, panel, values, pointer: clientX => ({ clientX, pointerId: 1, button: 0, currentTarget: handle, preventDefault() {} }) };
  }

  try {
    const journal = mount("detail", 768);
    journal.props.onPointerDown(journal.pointer(850));
    journal.props.onPointerMove(journal.pointer(675));
    assert.equal(journal.panel.offsetWidth, 960);
    assert.equal(writes.length, 0);
    journal.props.onPointerUp(journal.pointer(675));
    assert.equal(writes.length, 1);
    const rule = mount("detail", 640);
    assert.equal(rule.panel.offsetWidth, 960);
    assert.equal(rule.values.get("aria-valuenow"), "960");
    assert.equal(mount("account", 1200).panel.offsetWidth, 1200);
    rule.props.onPointerDown(rule.pointer(640));
    rule.props.onPointerMove(rule.pointer(480));
    rule.props.onLostPointerCapture(rule.pointer(480));
    assert.equal(rule.panel.offsetWidth, 960);
    assert.equal(writes.length, 1);
    rule.props.onKeyDown({ key: "ArrowLeft", preventDefault() {}, stopPropagation() {} });
    assert.equal(mount("detail", 768).panel.offsetWidth, 984);
    rule.props.onDoubleClick();
    assert.equal(mount("detail", 768).panel.offsetWidth, 768);
    assert.equal(rule.values.get("aria-valuenow"), "640");
  } finally {
    global.window = previousWindow;
  }
});
