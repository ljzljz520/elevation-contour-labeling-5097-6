/* 「水从另沟流走」独立工程 —— 画布同款引擎的 Node 夹具（另一来源）。
 *
 * 复查“水从另沟流走”当时能支持的判断：
 *   南支沟门槛 46.2 < 北支沟门槛 51.5；W=48 稍抬只漫南支沟，北支沟仍封闭；
 *   W=52 才两条沟都连通。错接门槛 / 改错连通都会被抓住。
 *
 * 用法: node fixture.js [--assert]
 */
"use strict";
const fs = require("fs");
const path = require("path");
const C = require("./contour.js");

const sample = JSON.parse(fs.readFileSync(path.join(__dirname, "liangou.json"), "utf8"));
const W = sample.scenario.waterLevel;                 // 48.0
const seed = sample.flood.seed;
const k = (i, j) => i + "_" + j;

let failures = 0;
function check(cond, msg) {
  if (cond) console.log("  PASS " + msg);
  else { failures++; console.error("  FAIL " + msg); }
}
function approx(a, b, eps) { return Math.abs(a - b) <= (eps || 1e-6); }

console.log("== 水从另沟流走：支沟门槛与连通夹具（引擎另一来源） ==");

const spill = C.floodSpill(sample, seed, sample.flood.targets);
check(approx(spill.branch_s.spillLevel, 46.2),
  "南支沟溢流门槛 46.2（实际 " + spill.branch_s.spillLevel + "）");
check(approx(spill.branch_n.spillLevel, 51.5),
  "北支沟溢流门槛 51.5（实际 " + spill.branch_n.spillLevel + "）");
check(spill.branch_s.spillLevel < spill.branch_n.spillLevel,
  "南沟门槛严格低于北沟（水先走南沟）");

const wet48 = new Set(C.floodAtLevel(sample, W, seed).wet.map((n) => k(n[0], n[1])));
check(wet48.has(k(18, 6)) && !wet48.has(k(18, 14)),
  "W=48：水从南支沟（另沟）流走，北支沟仍封闭");

const wet52 = new Set(C.floodAtLevel(sample, 52, seed).wet.map((n) => k(n[0], n[1])));
check(wet52.has(k(18, 6)) && wet52.has(k(18, 14)),
  "W=52：水位越过北沟门槛，两条支沟均连通");

check(sample.scenario.judgement === "water_escapes_south_gully_only",
  "判断记录：water_escapes_south_gully_only");

// 逐级等高线无内部断头
const res = C.extractContours(sample, {
  interval: sample.defaultInterval, origin: sample.levelOrigin || 0 });
let dangle = 0;
res.levels.forEach((lv) => { dangle += lv.stats.internalDanglingEndpoints; });
check(dangle === 0, "逐级等高线内部断头 0（接边正确）");

if (!process.argv.includes("--assert")) {
  const doc = {
    generatedBy: "projects/liangou_routing/contour.js (canvas engine, independent source)",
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
      southReachedAt48: wet48.has(k(18, 6)),
      northReachedAt48: wet48.has(k(18, 14))
    }
  };
  fs.writeFileSync(path.join(__dirname, "runtime.json"),
    JSON.stringify(doc, null, 2) + "\n", "utf8");
  console.log("wrote runtime.json（另一来源运行值，待 Python 逐段对照）");
}

console.log(failures ? `\n${failures} FAILURES` : "\nLIANGOU FIXTURE ALL ASSERTIONS PASSED");
process.exit(failures ? 1 : 0);

function r6(v) { return Math.round(v * 1e6) / 1e6; }
