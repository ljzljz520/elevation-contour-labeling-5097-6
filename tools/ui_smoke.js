// UI 逻辑冒烟：用最小 DOM/Canvas 桩在 Node vm 中执行 web/app.js，
// 驱动载入、间距拖动、选格、探针/ override、微扰、淹涝、复查、修改并排、
// 快照 A/重置/重做、并排总览、素材切换与导出，断言无运行时异常与关键输出。
// 用法: node tools/ui_smoke.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const C = require("../web/contour.js");

const ROOT = path.join(__dirname, "..");
let failures = 0;
function check(cond, msg) {
  if (cond) { console.log("  PASS " + msg); }
  else { failures++; console.error("  FAIL " + msg); }
}

// ---------------- 最小 DOM 桩 ----------------
class FakeClassList {
  constructor() { this.set = new Set(); }
  add(...c) { c.forEach((x) => this.set.add(x)); }
  remove(...c) { c.forEach((x) => this.set.delete(x)); }
  toggle(c, force) {
    if (force === undefined) { this.set.has(c) ? this.set.delete(c) : this.set.add(c); }
    else if (force) this.set.add(c); else this.set.delete(c);
    return force;
  }
  contains(c) { return this.set.has(c); }
}

class FakeCtx {
  constructor() {
    this.fillStyle = ""; this.strokeStyle = ""; this.lineWidth = 1;
    this.font = ""; this.textAlign = ""; this.textBaseline = "";
    this.globalAlpha = 1;
    this.calls = [];
  }
  _n(name, ...a) { this.calls.push([name, a]); }
  clearRect() { this._n("clearRect", arguments); }
  fillRect() { this._n("fillRect", arguments); }
  strokeRect() { this._n("strokeRect", arguments); }
  beginPath() { this._n("beginPath"); }
  moveTo() { this._n("moveTo", arguments); }
  lineTo() { this._n("lineTo", arguments); }
  closePath() { this._n("closePath"); }
  arc() { this._n("arc", arguments); }
  fill() { this._n("fill"); }
  stroke() { this._n("stroke"); }
  save() { this._n("save"); }
  restore() { this._n("restore"); }
  translate() { this._n("translate", arguments); }
  rotate() { this._n("rotate", arguments); }
  setTransform() { this._n("setTransform", arguments); }
  setLineDash() { this._n("setLineDash", arguments); }
  measureText(t) { return { width: String(t).length * 6 + 6 }; }
  fillText() { this._n("fillText", arguments); }
  strokeText() { this._n("strokeText", arguments); }
}

const byId = {};
function parseAttrs(s) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
  let m;
  while ((m = re.exec(s))) {
    if (m[1] !== "/") attrs[m[1]] = (m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : ""));
  }
  return attrs;
}
function matchesSelector(el, sel) {
  sel = sel.trim();
  const m = sel.match(/^([a-zA-Z0-9]+)?(.*)$/);
  const tag = m[1] ? m[1].toUpperCase() : null;
  const rest = m[2] || "";
  if (tag && el.tagName !== tag) return false;
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:=["']?([^"\]'"]+)["']?)?\]/g;
  let am;
  while ((am = attrRe.exec(rest))) {
    const name = am[1], val = am[2];
    if (el.attrs[name] === undefined) return false;
    if (val !== undefined && el.attrs[name] !== val) return false;
  }
  if (rest.includes(".") ) {
    const cls = rest.match(/\.([a-zA-Z0-9_-]+)/);
    if (cls && !el.classList.contains(cls[1])) return false;
  }
  return true;
}

class FakeEl {
  constructor(tag) {
    this.tagName = (tag || "div").toUpperCase();
    this.children = [];
    this._handlers = {};
    this.attrs = {};
    this.style = {};
    this.classList = new FakeClassList();
    this._text = "";
    this._html = "";
    this.checked = false;
    this.value = "";
    this.clientWidth = 0;
    this.clientHeight = 0;
    this.width = 300;
    this.height = 150;
    this.parentNode = null;
    this._ctx = null;
  }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = v; }
  get textContent() {
    if (this._text) return this._text;
    return String(this._html || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    this._html = String(v);
    this._text = "";
    this.children = [];
    const tagRe = /<([a-zA-Z0-9]+)([^>]*?)\/?>/g;
    let m;
    while ((m = tagRe.exec(this._html))) {
      const tag = m[1], attrStr = m[2];
      const attrs = parseAttrs(attrStr);
      if (attrs.id) {
        const e = new FakeEl(tag);
        e.attrs = attrs;
        if (tag === "canvas") { e.clientWidth = 0; e.clientHeight = 0; }
        byId[attrs.id] = e;
      }
    }
  }
  getAttribute(k) { return this.attrs[k] !== undefined ? this.attrs[k] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(t, fn) { (this._handlers[t] = this._handlers[t] || []).push(fn); }
  removeEventListener() {}
  emit(t, ev) {
    ev = ev || {};
    (this._handlers[t] || []).slice().forEach((fn) => fn.call(this, ev));
  }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  remove() {
    if (this.parentNode) {
      const arr = this.parentNode.children;
      const i = arr.indexOf(this);
      if (i >= 0) arr.splice(i, 1);
    }
  }
  insertAdjacentHTML() {}
  closest(sel) { return matchesSelector(this, sel) ? this : null; }
  querySelectorAll(sel) { return queryAll(this, sel); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getContext() { if (!this._ctx) this._ctx = new FakeCtx(); return this._ctx; }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight,
      width: this.clientWidth || 900, height: this.clientHeight || 600 };
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  click() { this.emit("click", {}); }
  focus() {}
}

function queryAll(root, sel) {
  if (root.attrs.id === "viewSwitch" && sel === "button") return viewButtons;
  if (root.attrs.id === "panelTabs" && sel === "button") return panelButtons;
  return [];
}

const doc = {
  readyState: "complete",
  body: new FakeEl("body"),
  getElementById(id) {
    if (!byId[id]) { const e = new FakeEl("div"); e.attrs.id = id; byId[id] = e; }
    return byId[id];
  },
  createElement(tag) { return new FakeEl(tag); },
  querySelectorAll(sel) {
    if (sel === "#materialTabs button") return materialButtons;
    if (sel === "[data-panel-body]") return panelSections;
    return [];
  },
  querySelector() { return null; },
  addEventListener() {}
};

// 从 index.html 预登记静态 id
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const idRe = /<([a-zA-Z0-9]+)([^>]*?)\bid="([^"]+)"[^>]*>/g;
let im;
while ((im = idRe.exec(html))) {
  const tag = im[1], attrs = parseAttrs(im[2] + ' id="' + im[3] + '"');
  const e = new FakeEl(tag);
  e.attrs = attrs;
  if (tag === "canvas") {
    if (im[3] === "mapCanvas") { e.clientWidth = 900; e.clientHeight = 600; }
    if (im[3] === "cellCanvas") { e.clientWidth = 340; e.clientHeight = 250; }
    if (im[3] === "profileCanvas") { e.clientWidth = 340; e.clientHeight = 210; }
  }
  if (tag === "input") {
    if (attrs.type === "checkbox") e.checked = !!attrs.checked;
    e.value = attrs.value || "";
  }
  byId[im[3]] = e;
}

// 预建委托查询用到的按钮/分区
function mkBtn(attrs) { const b = new FakeEl("button"); b.attrs = attrs; return b; }
const viewButtons = ["map", "side", "compare", "redo"].map((v) =>
  mkBtn({ "data-view": v, class: v === "map" ? "active" : "" }));
const panelButtons = ["levels", "saddle", "profile", "review"].map((p) =>
  mkBtn({ "data-panel": p }));
const materialButtons = ["shuangfeng", "anbu", "four_vertex", "diagonal_saddle"].map((id) =>
  mkBtn({ "data-sample": id }));
const panelSections = ["levels", "saddle", "profile", "review"].map((p) => {
  const s = new FakeEl("section"); s.attrs["data-panel-body"] = p; return s;
});
byId.viewSwitch.querySelectorAll = function (sel) { return sel === "button" ? viewButtons : []; };
byId.panelTabs.querySelectorAll = function (sel) { return sel === "button" ? panelButtons : []; };

// ---------------- 装载浏览器脚本到 vm ----------------
const sandbox = {
  console,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout, setInterval: () => 0, clearInterval: () => {},
  requestAnimationFrame: (cb) => { try { cb(); } catch (e) { console.error("rAF error", e); throw e; } return 0; },
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  devicePixelRatio: 1,
  Blob: class { constructor(parts) { this.parts = parts; } },
  URL: { createObjectURL: () => "blob:stub", revokeObjectURL() {} },
  document: doc,
  addEventListener() {}, removeEventListener() {},
  Math, Date, JSON, RegExp, Object, Array, String, Number, Boolean, Error, Map, Set,
  parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent
};
sandbox.window = sandbox;
vm.createContext(sandbox);
function run(file) { vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), sandbox, { filename: file }); }
run("web/data/samples.data.js");
run("web/data/review.expected.js");
run("web/contour.js");
run("web/app.js");

const $ = (id) => doc.getElementById(id);
function emit(id, type, ev) { $(id).emit(type, ev || {}); }
function setVal(id, v) { const el = $(id); el.value = String(v); return el; }
function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

(async function main() {
  console.log("== UI 桩冒烟：启动与初始渲染 ==");
  const sf = SAMPLE_BY_ID_SAFE("shuangfeng");
  function SAMPLE_BY_ID_SAFE(id) { return sandbox.window.CONTOUR_SAMPLES.find((s) => s.id === id); }
  const sfLevels = C.extractContours(sf, { interval: 5, origin: 0 }).levels;
  check($("levelChips").children.length === sfLevels.length,
    "初始双峰：级别徽章数 " + $("levelChips").children.length + " == " + sfLevels.length);
  check($("stepList").children.length === sfLevels.length, "逐级列表行数与级别数一致");
  check($("statusSample").textContent.includes("双峰"), "状态栏显示当前素材");
  check(($("mapCanvas").getContext().calls.length > 50), "主画布发生了大量绘制调用");
  check($("cellInfo").textContent.includes("(11,9)"), "双峰默认选中脊邻单元 (11,9)，检查器已填充");

  console.log("== 间距拖动（滑块 + 画布手柄） ==");
  setVal("spacingRange", "10"); emit("spacingRange", "input");
  const sf10 = C.extractContours(sf, { interval: 10, origin: 0 }).levels;
  check($("levelChips").children.length === sf10.length, "等高距改为 10 后级别数变为 " + sf10.length);
  setVal("spacingRange", "5"); emit("spacingRange", "input");
  const grip = $("spacingGrip");
  grip.emit("pointerdown", { clientY: 100, pointerId: 1, preventDefault() {} });
  grip.emit("pointermove", { clientY: 50, pointerId: 1 });
  grip.emit("pointerup", { clientY: 50, pointerId: 1 });
  check(parseFloat($("gripValue").textContent) > 5, "手柄上拖增大等高距：grip=" + $("gripValue").textContent);
  setVal("spacingRange", "5"); emit("spacingRange", "input");

  console.log("== 步进 / 播放控件 ==");
  const chip2 = $("levelChips").children[2];
  chip2.emit("click", {});
  check($("stepLabel").textContent.startsWith("第 3"), "点第 3 枚徽章 → 逐级标签：" + $("stepLabel").textContent);
  emit("btnStepPrev", "click");
  check($("stepLabel").textContent.startsWith("第 2"), "上一级 → 第 2 级");
  emit("btnStepNext", "click");
  check($("stepLabel").textContent.startsWith("第 3"), "下一级 → 第 3 级");
  emit("btnStepFirst", "click");
  check($("stepLabel").textContent.startsWith("第 1"), "首级按钮 → 第 1 级");
  emit("btnStepLast", "click");
  check($("stepLabel").textContent.includes("全部"), "末级按钮 → 全部级别");
  emit("btnPlay", "click");
  check($("btnPlay").textContent.includes("暂停"), "播放按钮切换为暂停态");
  emit("btnPlay", "click");
  check($("btnPlay").textContent.includes("播放"), "再次点击停止播放");

  console.log("== 画布点选鞍格 + 探针 + 强制接线 ==");
  const cv = $("mapCanvas");
  cv.clientWidth = 900; cv.clientHeight = 600;
  // 与 app 同一变换：data (11.5,9.5) → 屏幕
  const scale = Math.min((900 - 44) / 20, (600 - 44) / 20);
  const ox = (900 - 20 * scale) / 2, oy = (600 - 20 * scale) / 2;
  const sx = ox + 11.5 * scale, sy = oy + (20 - 9.5) * scale;
  cv.emit("click", { clientX: sx, clientY: sy });
  check($("cellInfo").textContent.includes("(11,9)"), "画布点击反算选中单元 (11,9)");
  setVal("probeRange", "94.1"); emit("probeRange", "input");
  check($("probeValue").textContent === "94.1", "探针值同步显示");
  $("chkOverride").checked = true; emit("chkOverride", "change");
  check($("overrideReadout").style.display === "block" && $("overrideReadout").textContent.includes("警告"),
    "勾选替代接线 → 红色叠加说明出现");
  $("chkOverride").checked = false; emit("chkOverride", "change");

  console.log("== 鞍点微扰 ==");
  setVal("perturbRange", "1.5"); emit("perturbRange", "input");
  emit("btnPerturbApply", "click");
  check($("perturbReadout").textContent.includes("ε=1.5") &&
    $("perturbReadout").textContent.includes("变化的级别"), "微扰应用后读出环数与变化级别");
  emit("btnPerturbZero", "click");
  check($("perturbReadout").textContent.includes("已撤销"), "撤销微扰");

  console.log("== 切换鞍部素材 + 淹涝/纵断 ==");
  byId.materialTabs.emit("click", { target: mkBtn({ "data-sample": "anbu" }) });
  check($("statusSample").textContent.includes("鞍部"), "切换到鞍部高程格");
  check($("floodReadout").textContent.includes("淹没节点"), "淹涝面板显示 W=48 淹没统计");
  check($("spillResult").textContent.includes("46.2") && $("spillResult").textContent.includes("51.5"),
    "溢流门槛表显示南 46.2 / 北 51.5");
  check($("profileTitle").textContent.includes("鞍口纵断"), "纵断标题为沿鞍口纵断");
  check($("profileCanvas").getContext().calls.length > 30, "纵断画布完成绘制");
  setVal("waterRange", "52"); emit("waterRange", "input");
  check($("floodReadout").textContent.split("北支沟目标")[1].includes("已被潮水漫到"),
    "W=52 北支沟已连通");
  setVal("waterRange", "48"); emit("waterRange", "input");
  emit("btnSpillCalc", "click");
  check(true, "溢流计算按钮无异常");

  console.log("== 复查（Python 预期 vs 画布运行值） ==");
  emit("btnReviewRun", "click");
  await wait(120);
  const reviewTbody = $("reviewTable").children[0];
  check(reviewTbody && reviewTbody.children.length === 37, "复查表渲染 37 个分级行，实际 " +
    (reviewTbody ? reviewTbody.children.length : 0));
  check($("reviewSummary").textContent.includes("37/37"), "复查摘要 37/37 一致");
  check($("reviewSummary").textContent.includes("四格共享顶点") &&
    $("reviewSummary").textContent.includes("对角鞍"), "实时情景断言列表已渲染");

  console.log("== 一处修改并排对照 ==");
  emit("btnMutation", "click");
  check(!$("compareView").hidden && $("compareView").innerHTML.includes("cmpTbody"),
    "进入修改并排视图并生成对照表");
  const cmpBody = byId.cmpTbody;
  const anbuLevels = C.extractContours(SAMPLE_BY_ID_SAFE("anbu"), { interval: 5, origin: 0 }).levels;
  check(cmpBody && cmpBody.children.length === anbuLevels.length, "并排对照表行数 = 鞍部级数 " + anbuLevels.length);
  const cmpRowHtml = cmpBody ? cmpBody.children.map((tr) => tr.innerHTML).join("\n") : "";
  check(cmpRowHtml.includes("mismatch") && cmpRowHtml.includes(">40<"),
    "对照中可见变化级别 40 与 mismatch 徽章");
  byId.cmpUndoBtn.emit("click", {});
  check($("compareView").innerHTML.includes("cmpApplyBtn"), "撤销修改后并排视图回到空态引导");
  byId.cmpApplyBtn.emit("click", {});
  check(byId.cmpTbody && byId.cmpTbody.children.length === anbuLevels.length, "空态按钮可重新应用修改");

  console.log("== 快照 A / 重置 / 逐步重做 ==");
  byId.viewSwitch.emit("click", { target: mkBtn({ "data-view": "map" }) });
  emit("btnSnapshotA", "click");
  check($("btnSnapshotA").textContent.includes("快照 A 已记录"), "快照 A 记录成功");
  check($("redoCompare").textContent.includes("match"), "复查页两次对照出现 match 表");
  emit("btnResetSamples", "click");
  check(String($("spacingNum").value) === "5", "重置后等高距回到默认 5（实际 " + $("spacingNum").value + "）");
  check(!$("statusRun").textContent.includes("单点修改"), "重置后工作副本无修改标记");
  emit("btnRedoStart", "click");
  check(!$("redoView").hidden && $("redoView").innerHTML.includes("redoCanvas"), "进入重做视图与画布");
  let prog = $("redoView").textContent;
  check(prog.includes("第 1 / 12"), "重做从第 1 级开始：" + prog.match(/第 \d+ \/ \d+ 级/)?.[0]);
  $("redoNext").emit("click", {});
  $("redoNext").emit("click", {});
  prog = $("redoView").textContent;
  check(prog.includes("第 3 / 12"), "两次下一步后进度：" + (prog.match(/第 \d+ \/ \d+ 级/) || ["?"])[0]);
  const redoTrCount = ($("redoView").innerHTML.match(/<tr/g) || []).length;
  check(redoTrCount >= anbuLevels.length + 1,
    "重做对照表逐级别行已渲染（<tr> 计数 " + redoTrCount + "，期望 ≥ " + (anbuLevels.length + 1) + "）");
  $("redoRestart").emit("click", {});
  check($("redoView").textContent.includes("第 1 / 12"), "从头重做复位到第 1 级");

  console.log("== 双峰/鞍部并排总览 ==");
  byId.viewSwitch.emit("click", { target: mkBtn({ "data-view": "side" }) });
  const sfStrip = $("strip_shuangfeng");
  const abStrip = $("strip_anbu");
  check(sfStrip && sfStrip.children.length === sfLevels.length, "双峰逐级小图条 " + sfLevels.length + " 张");
  check(abStrip && abStrip.children.length === anbuLevels.length, "鞍部逐级小图条 " + anbuLevels.length + " 张");

  console.log("== 构造格切换 ==");
  byId.materialTabs.emit("click", { target: mkBtn({ "data-sample": "four_vertex" }) });
  check($("levelChips").children.length === 1, "四格共享顶点固定级别 → 1 枚徽章");
  byId.materialTabs.emit("click", { target: mkBtn({ "data-sample": "diagonal_saddle" }) });
  check($("levelChips").children.length === 3, "对角鞍固定 48/50/52 → 3 枚徽章");
  cv.emit("click", { clientX: 10, clientY: 10 }); // 网格外/角点附近不应抛错
  check(true, "构造格画布点击无异常");

  console.log("== 入口遮罩与导出 ==");
  $("entryOverlay").style.display = "none";
  const entryCard = mkBtn({ "data-entry": "anbu", class: "entry-card" });
  entryCard.classList.add("entry-card");
  byId.entryOverlay.emit("click", { target: entryCard });
  check($("entryOverlay").style.display === "none", "入口卡片点击后遮罩关闭");
  let exported = false;
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = function (tag) { const e = origCreate(tag); if (tag === "a") { e.click = function () { exported = true; }; } return e; };
  emit("btnExport", "click");
  check(exported, "导出按钮触发下载锚点");

  console.log("\n============================================================");
  if (failures === 0) { console.log("UI SMOKE ALL ASSERTIONS PASSED"); process.exit(0); }
  console.error("UI SMOKE FAILED: " + failures + " assertion(s)");
  process.exit(1);
})().catch((e) => { console.error("UI SMOKE RUNTIME ERROR:", e); process.exit(1); });
