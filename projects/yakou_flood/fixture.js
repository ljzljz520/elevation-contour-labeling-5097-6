/* 「垭口被淹」独立工程 —— 画布同款引擎 web/contour.js 的 Node 夹具（另一来源）。
 *
 * 双重职责：
 *   1. 作为可执行断言，抓住错件（接反两垭口 / 误判回程 / 接边断头）；
 *   2. 导出 runtime.json，供 Python 独立参考实现（src/contour_ref.py）逐段对照。
 *
 * 用法:
 *   node fixture.js            # 跑断言 + 写 runtime.json
 *   node fixture.js --assert   # 仅断言，不写文件
 */
"use strict";
const fs = require("fs");
const path = require("path");
const C = require("./contour.js");

const sample = JSON.parse(fs.readFileSync(path.join(__dirname, "yakou.json"), "utf8"));
const W = sample.scenario.waterLevel;                 // 50.0
const seed = sample.flood.seed;
const z = sample.z;
const k = (i, j) => i + "_" + j;

let failures = 0;
function check(cond, msg) {
  if (cond) console.log("  PASS " + msg);
  else { failures++; console.error("  FAIL " + msg); }
}
function approx(a, b, eps) { return Math.abs(a - b) <= (eps || 1e-6); }

// 步行回程可用性：路径上没有任何节点与潮池连通被漫
const floodedAt = (level) => new Set(
  C.floodAtLevel(sample, level, seed).wet.map((n) => k(n[0], n[1])));
function routeUsable(nodePath, wet) {
  return nodePath.every(([i, j]) => !wet.has(k(i, j)));
}
const HIGH_RETURN = [[6, 11], [6, 10], [6, 9], [5, 9], [4, 9], [3, 9],
  [3, 10], [3, 11], [4, 11], [5, 11], [6, 11]];
const LOW_RETURN = [[6, 11], [6, 10], [6, 9], [6, 8], [6, 7], [6, 6],
  [6, 5], [6, 4], [6, 3]];

console.log("== 垭口被淹：水文与回程夹具（引擎另一来源） ==");

// 两峰等高
const [pw, pe] = sample.scenario.equalPeaks;
check(approx(z[pw[1]][pw[0]], 100) && approx(z[pe[1]][pe[0]], 100) &&
  z[pw[1]][pw[0]] === z[pe[1]][pe[0]], "两峰等高 100（西峰==东峰）");

// 两垭口一低一高
const ls = sample.scenario.lowSaddle, hs = sample.scenario.highSaddle;
check(approx(z[ls[1]][ls[0]], 44) && approx(z[hs[1]][hs[0]], 54),
  "南垭口 44（低）< 北垭口 54（高）");

// min-max 溢流门槛
const spill = C.floodSpill(sample, seed, sample.flood.targets);
check(approx(spill.saddle_s.spillLevel, 46.4),
  "低垭口连路溢流门槛 46.4（实际 " + spill.saddle_s.spillLevel + "）");
check(approx(spill.saddle_n.spillLevel, 56.0),
  "高垭口侧溢流门槛 56.0（实际 " + spill.saddle_n.spillLevel + "）");
check(spill.saddle_s.spillLevel < spill.saddle_n.spillLevel,
  "低垭口门槛严格低于高垭口（次序不可接反）");

// W=50 淹没集合
const wet50 = floodedAt(W);
check(wet50.has(k(6, 3)), "W=50 漫过低垭口 (6,3)");
check(sample.scenario.cutCorridor.every(([i, j]) => wet50.has(k(i, j))),
  "W=50 漫掉两垭口间唯一连路 (6,4)/(6,5)");
check(!wet50.has(k(6, 9)), "W=50 高垭口 (6,9) 仍干燥");
check(!wet50.has(k(6, 11)), "W=50 家园 (6,11) 未与潮池连通");

// 唯一连路：廊道东西邻居都高于水位，绕不过去
let unique = true;
for (const [i, j] of sample.scenario.cutCorridor) {
  for (const [di, dj] of [[1, 0], [-1, 0]]) {
    if (z[j + dj][i + di] <= W) unique = false;
  }
}
check(unique, "唯一低连路：廊道旁节点全部高于 W=50，无绕行替代");

// 推荐最高点不保回程
check(!routeUsable(LOW_RETURN, wet50), "经低垭口回程在 W=50 被切断");
check(routeUsable(HIGH_RETURN, wet50), "经高垭口回程在 W=50 仍可用（步行者能用的回程）");

// W=56.5 两回程全断
const wet56 = floodedAt(56.5);
check(wet56.has(k(6, 9)) && !routeUsable(HIGH_RETURN, wet56) &&
  !routeUsable(LOW_RETURN, wet56), "W=56.5 高垭口亦被漫，两条回程全断");

// 两条人工剖面次序相反且都越过两垭口
function firstOrder(points) {
  const seen = [];
  for (const [x, y] of points) {
    if (x === 6 && y === 3 && !seen.includes("low")) seen.push("low");
    if (x === 6 && y === 9 && !seen.includes("high")) seen.push("high");
  }
  return seen.join(",");
}
const orders = sample.profileLines.map((p) => firstOrder(p.points));
check(orders.includes("high,low") && orders.includes("low,high"),
  "两条步行环穿越两垭口次序相反（实际 " + orders.join(" | ") + "）");

// 逐级等高线无内部断头（跨图幅接边正确）
const res = C.extractContours(sample, {
  interval: sample.defaultInterval, origin: sample.levelOrigin });
let dangle = 0;
res.levels.forEach((lv) => { dangle += lv.stats.internalDanglingEndpoints; });
check(dangle === 0, "逐级等高线内部断头 0（接边只归一条线）");

// ---- 导出另一来源运行值，供 Python 逐段对照 ----
if (!process.argv.includes("--assert")) {
  const doc = {
    generatedBy: "projects/yakou_flood/contour.js (canvas engine, independent source)",
    sampleId: sample.id,
    interval: res.interval, origin: res.origin,
    levels: res.levels.map((lv) => ({
      level: lv.level, major: lv.major,
      segmentCount: lv.segments.length, lineCount: lv.lines.length,
      closedCount: lv.closedCount, openCount: lv.openCount,
      stats: lv.stats,
      segments: lv.segments.map((s) => [r6(s.x1), r6(s.y1), r6(s.x2), r6(s.y2)]),
      lines: lv.lines.map((ln) => ln.points.map((p) => [r6(p[0]), r6(p[1])]))
    })),
    hydrology: {
      waterLevel: W,
      spill: Object.fromEntries(Object.entries(spill).map(([n, r]) => [n, r.spillLevel])),
      wet50: [...wet50].sort(),
      highReturnUsableAt50: routeUsable(HIGH_RETURN, wet50),
      lowReturnUsableAt50: routeUsable(LOW_RETURN, wet50)
    }
  };
  fs.writeFileSync(path.join(__dirname, "runtime.json"),
    JSON.stringify(doc, null, 2) + "\n", "utf8");
  console.log("wrote runtime.json（另一来源运行值，待 Python 逐段对照）");
}

console.log(failures ? `\n${failures} FAILURES` : "\nYAKOU FIXTURE ALL ASSERTIONS PASSED");
process.exit(failures ? 1 : 0);

function r6(v) { return Math.round(v * 1e6) / 1e6; }
