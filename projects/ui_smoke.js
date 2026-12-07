// 独立工程 UI 冒烟：用最小 DOM/Canvas 桩在 Node vm 中执行各工程的 data/contour/app，
// 驱动水位滑块，断言无运行时异常、画布有绘制、回程/连通读出符合夹具事实。
// 用法: node projects/ui_smoke.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
let failures = 0;
function check(cond, msg) {
  if (cond) console.log("  PASS " + msg);
  else { failures++; console.error("  FAIL " + msg); }
}

class Ctx {
  constructor() { this.calls = 0; this.fillStyle = ""; this.strokeStyle = ""; }
  _n() { this.calls++; }
  clearRect() { this._n(); } fillRect() { this._n(); } beginPath() { this._n(); }
  moveTo() { this._n(); } lineTo() { this._n(); } closePath() { this._n(); }
  arc() { this._n(); } fill() { this._n(); } stroke() { this._n(); }
  save() { this._n(); } restore() { this._n(); } setTransform() { this._n(); }
  setLineDash() { this._n(); } fillText() { this._n(); } strokeText() { this._n(); }
  measureText(t) { return { width: String(t).length * 6 }; }
}
class El {
  constructor(tag) {
    this.tagName = (tag || "div").toUpperCase(); this.children = [];
    this.style = {}; this._handlers = {}; this.value = "";
    this.clientWidth = 800; this.clientHeight = 560; this._ctx = new Ctx();
  }
  get id() { return this._id || ""; }
  set id(v) { this._id = v; }
  getContext() { return this._ctx; }
  addEventListener(t, fn) { (this._handlers[t] = this._handlers[t] || []).push(fn); }
  emit(t, ev) { (this._handlers[t] || []).forEach((fn) => fn.call(this, ev || {})); }
}

function runProject(dir, spec) {
  console.log("\n== 独立工程 UI 冒烟：" + path.basename(dir) + " ==");
  const byId = {};
  const doc = {
    readyState: "complete",
    getElementById(id) { if (!byId[id]) byId[id] = new El("div"); return byId[id]; },
    createElement(tag) { return new El(tag); },
    addEventListener() {}
  };
  // 预置画布与滑块
  ["map"].forEach((id) => { byId[id] = new El("canvas"); });
  byId.water = new El("input");
  ["readout", "waterVal"].forEach((id) => { byId[id] = new El("div"); });
  const sandbox = {
    console, Math, Date, JSON, Object, Array, String, Number, Boolean,
    parseInt, parseFloat, isNaN,
    requestAnimationFrame: (cb) => { cb(); return 0; },
    window: {}, document: doc, addEventListener() {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  function run(rel) {
    vm.runInContext(fs.readFileSync(path.join(dir, rel), "utf8"), sandbox, { filename: rel });
  }
  run("data.js"); run("contour.js"); run("app.js");

  check(byId.map.getContext().calls > 100, "画布发生大量绘制调用（" +
    byId.map.getContext().calls + "）");
  const r0 = byId.readout.innerHTML;
  spec.assertDefault(r0);

  // 拖动水位到高位，重新渲染
  byId.water.value = String(spec.highWater);
  byId.water.emit("input");
  check(byId.map.getContext().calls > 100, "调整水位后画布重绘");
  spec.assertHigh(byId.readout.innerHTML);
}

runProject(path.join(ROOT, "projects", "yakou_flood"), {
  highWater: 56.5,
  assertDefault(html) {
    check(html.includes("W=50"), "默认水位 W=50 显示");
    check(html.includes("步行者能用") && html.includes("被漫水切断"),
      "W=50 同时给出可用回程与被切回程");
    check(/高垭口回程[\s\S]*步行者能用/.test(html), "经高垭口回程在 W=50 可用");
    check(/低垭口回程[\s\S]*被漫水切断/.test(html), "经低垭口回程在 W=50 被切断");
  },
  assertHigh(html) {
    check((html.match(/已断/g) || []).length >= 1 || html.includes("已断"),
      "W=56.5 高垭口亦被漫，出现已断回程");
  }
});

runProject(path.join(ROOT, "projects", "liangou_routing"), {
  highWater: 52,
  assertDefault(html) {
    check(html.includes("W=48"), "默认水位 W=48 显示");
    check(html.includes("水从这里流走"), "南支沟在 W=48 漫到（水从另沟流走）");
    check(html.includes("仍封闭"), "北支沟在 W=48 仍封闭");
  },
  assertHigh(html) {
    check((html.match(/水从这里流走/g) || []).length === 2,
      "W=52 两条支沟均连通（两处“流走”）");
  }
});

console.log(failures ? "\nPROJECT UI SMOKE FAILED: " + failures :
  "\nPROJECT UI SMOKE ALL PASSED");
process.exit(failures ? 1 : 0);
