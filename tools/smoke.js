// 引擎冒烟：在 Node 中直接跑四个样例的关键断言
const C = require("../web/contour.js");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..", "data", "grids");
const load = id => JSON.parse(fs.readFileSync(path.join(DIR, id + ".json"), "utf8"));

let failures = 0;
function assert(cond, msg) {
  if (!cond) { failures++; console.log("FAIL:", msg); }
  else console.log("ok  :", msg);
}

// --- 四格共享顶点 ---
const fv = load("four_vertex");
const r50 = C.extractLevel(fv, 50);
console.log("four_vertex stats:", JSON.stringify(r50.stats), "lines:", r50.lines.length,
  "closed:", r50.closedCount, "segs:", r50.segments.length);
assert(r50.segments.length === 4, "四格顶点: 线段数=4 (实际 " + r50.segments.length + ")");
assert(r50.stats.internalDanglingEndpoints === 0, "四格顶点: 无内部断头");
assert(r50.stats.borderEndpoints === 4, "四格顶点: 边框端点=4");
const shared = r50.vertices["n1_1"];
assert(!!shared && Math.abs(shared.x - 1) < 1e-9 && Math.abs(shared.y - 1) < 1e-9,
  "四格顶点: 共享顶点键 n1_1 唯一且坐标(1,1)");
const deg = {};
r50.segments.forEach(s => { deg[s.a] = (deg[s.a]||0)+1; deg[s.b] = (deg[s.b]||0)+1; });
assert(deg["n1_1"] === 4, "四格顶点: n1_1 度=4");
assert(r50.lines.length === 2, "四格顶点: 追踪为 2 条交叉线 (实际 " + r50.lines.length + ")");

// --- 对角鞍点：阈值略偏两侧 + 鞍心 ---
const ds = load("diagonal_saddle");
for (const t of [48, 52]) {
  const r = C.extractLevel(ds, t);
  const topo = C.cellTopology(ds, 0, 0, t);
  console.log(`diag t=${t}: pairing=${topo.pairing} B*=${topo.saddle.level.toFixed(3)} segs=${r.segments.length} lines=${r.lines.length}`);
  assert(r.segments.length === 2, `对角鞍 t=${t}: 2 条接线`);
}
const r50d = C.extractLevel(ds, 50);
console.log("diag t=50 stats:", JSON.stringify(r50d.stats), "lines:", r50d.lines.length);
assert(r50d.segments.length === 4, "对角鞍 t=50: 过鞍心 4 段");
assert(r50d.stats.degree4Vertices.some(v => v.vid === "saddle_0_0"), "对角鞍 t=50: 存在鞍心度4顶点");
// 接线转变：48 的配对边与 52 不同
const r48 = C.extractLevel(ds, 48), r52 = C.extractLevel(ds, 52);
const pairKeys = r => r.segments.map(s => [s.a, s.b].sort().join("|")).sort().join(" ;; ");
assert(pairKeys(r48) !== pairKeys(r52), "对角鞍: 48 与 52 接线方式不同");

// --- 双峰：90 合并 / 95 分裂 ---
const sf = load("shuangfeng");
const resSF = C.extractContours(sf, { interval: 5 });
const byLevel = Object.fromEntries(resSF.levels.map(l => [l.level, l]));
console.log("SF levels:", resSF.levels.map(l => `${l.level}:seg${l.segments.length}/ln${l.lines.length}/cl${l.closedCount}`).join("  "));
const l90 = byLevel[90], l95 = byLevel[95], l100 = byLevel[100];
assert(l90 && l95 && l100, "双峰: 存在 90/95/100 级");
// 90 低于鞍脊(~94)：高值区连通 → 至少有一条包含两个峰的大环（线段追踪后闭合环数特征）
console.log("SF 90 lines lengths:", l90.lines.map(l => Math.round(l.length)));
console.log("SF 95 lines lengths:", l95.lines.map(l => Math.round(l.length)), "closed", l95.closedCount);
assert(l95.closedCount >= 2, "双峰 95: 两峰各自闭合环 (closed=" + l95.closedCount + ")");
assert(l100.closedCount >= 2, "双峰 100: 两峰环 (closed=" + l100.closedCount + ")");

// --- 鞍部溢流 ---
const ab = load("anbu");
const spill = C.floodSpill(ab, ab.flood.seed, ab.flood.targets);
console.log("spill:", JSON.stringify(spill, null, 1).slice(0, 400));
assert(Math.abs(spill.branch_s.spillLevel - 46.2) < 1e-6, "鞍部: 南支沟溢流 46.2 (实际 " + spill.branch_s.spillLevel + ")");
assert(Math.abs(spill.branch_n.spillLevel - 51.5) < 1e-6, "鞍部: 北支沟溢流 51.5 (实际 " + spill.branch_n.spillLevel + ")");
const f48 = C.floodAtLevel(ab, 48, ab.flood.seed);
const wetSet = new Set(f48.wet.map(n => n[0] + "_" + n[1]));
assert(wetSet.has("18_6") && !wetSet.has("18_14"), "水位48: 漫南支沟、未漫北支沟");
const f52 = C.floodAtLevel(ab, 52, ab.flood.seed);
const wet52 = new Set(f52.wet.map(n => n[0] + "_" + n[1]));
assert(wet52.has("18_14"), "水位52: 北支沟也漫及");

// --- 全样例逐级提取无内部断头（主样例允许边框端点；统计打印）---
for (const s of [sf, ab]) {
  const res = C.extractContours(s, { interval: s.defaultInterval });
  let bad = 0;
  res.levels.forEach(l => { if (l.stats.internalDanglingEndpoints > 0) { bad++; console.log("  internal dangling", s.id, l.level, l.stats.internalDanglingEndpoints); } });
  assert(bad === 0, `${s.id}: 所有分级无内部意外断头`);
}

// --- 单点修改与比较 ---
const mutated = C.modifyNode(ab, 15, 8, 0.8);
const runA = C.extractContours(ab, { interval: 5 });
const runB = C.extractContours(mutated, { interval: 5 });
const cmp = C.compareLevelSets(C.signatureLines(runA), C.signatureLines(runB));
const mism = cmp.filter(c => c.status !== "match");
console.log("mutation compare mismatches:", mism.map(m => m.level + ":" + m.status).join(","));
assert(mism.length >= 1, "单点修改 0.8 后逐级等高线出现可测差异");

console.log(failures ? `\n${failures} FAILURES` : "\nALL SMOKE ASSERTIONS PASSED");
process.exit(failures ? 1 : 0);
