// 用画布同款 web/contour.js 对 data/grids 全部样例导出运行值 JSON，
// 供 src/verify.py 与 Python 独立推导结果逐段核对。
// 用法: node tools/check_runtime.js [out.json]
const C = require("../web/contour.js");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const GRID_DIR = path.join(ROOT, "data", "grids");
const outPath = process.argv[2] || path.join(ROOT, "data", "expected", "js_runtime.json");

const ids = ["shuangfeng", "anbu", "four_vertex", "diagonal_saddle"];
const doc = {
  generatedBy: "web/contour.js (canvas runtime engine)",
  generatedAt: new Date().toISOString(),
  samples: {}
};

for (const id of ids) {
  const sample = JSON.parse(fs.readFileSync(path.join(GRID_DIR, id + ".json"), "utf8"));
  const opts = {};
  if (sample.fixedLevels && sample.fixedLevels.length) opts.explicitLevels = sample.fixedLevels;
  else { opts.interval = sample.defaultInterval; opts.origin = sample.levelOrigin; }
  const res = C.extractContours(sample, opts);
  doc.samples[id] = {
    interval: res.interval, origin: res.origin, majorEvery: res.majorEvery,
    levels: res.levels.map(lv => ({
      level: lv.level, major: lv.major, k: lv.k,
      segmentCount: lv.segments.length,
      lineCount: lv.lines.length,
      closedCount: lv.closedCount, openCount: lv.openCount,
      stats: lv.stats,
      segments: lv.segments.map(s => [
        round6(s.x1), round6(s.y1), round6(s.x2), round6(s.y2)
      ]),
      lines: lv.lines.map(ln => ln.points.map(p => [round6(p[0]), round6(p[1])]))
    }))
  };
  console.log(`[js] ${id}:`, doc.samples[id].levels.map(l =>
    `${l.level}(seg${l.segmentCount},ln${l.lineCount},cl${l.closedCount})`).join(" "));
}

fs.writeFileSync(outPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
console.log("wrote", outPath);

function round6(v) { return Math.round(v * 1e6) / 1e6; }
