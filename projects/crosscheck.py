#!/usr/bin/env python3
"""跨实现接边对照：Python 独立参考实现 vs 画布引擎（Node 另一来源）运行值。

针对单个委托工程目录：
  1. 用 src/contour_ref.py 独立推导该高程格的逐级等高线；
  2. 读取 Node 夹具导出的 runtime.json；
  3. 逐级做线段端点多重集对照 + 环/线拓扑对照 + 水文事实对照。
两来源在“交接时刻”逐段一致，才算接边对上。

用法: python3 crosscheck.py <project_dir> <grid_id>
例如: python3 crosscheck.py projects/yakou_flood yakou
"""
from __future__ import annotations

import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))

import contour_ref as cr  # noqa: E402


def r6(v: float) -> float:
    return round(float(v), 6)


def segment_multiset(level_doc, from_python):
    if from_python:
        return [sorted([r6(s["x1"]), r6(s["y1"]), r6(s["x2"]), r6(s["y2"])])
                for s in level_doc["segments"]]
    return [sorted(r6(x) for x in seg) for seg in level_doc["segments"]]


def compare(py_levels, js_levels, tol=1e-5):
    py_by = {lv["level"]: lv for lv in py_levels}
    rows, mism = [], 0
    for jlv in js_levels:
        t = jlv["level"]
        plv = py_by.get(t)
        if plv is None:
            rows.append((t, "missing_py")); mism += 1; continue
        pool = segment_multiset(plv, True)
        extra = 0; max_dev = 0.0
        for a in segment_multiset(jlv, False):
            best_i, best_d = -1, float("inf")
            for i, e in enumerate(pool):
                d = max(abs(a[q] - e[q]) for q in range(4))
                if d < best_d:
                    best_d, best_i = d, i
            if best_i >= 0 and best_d <= tol:
                pool.pop(best_i); max_dev = max(max_dev, best_d)
            else:
                extra += 1
        seg_diff = len(pool) + extra
        topo_ok = (plv["segmentCount"] if "segmentCount" in plv
                   else len(plv["segments"])) == jlv["segmentCount"]
        topo_ok = (topo_ok and
                   len(plv["lines"]) == jlv["lineCount"] and
                   plv["closedCount"] == jlv["closedCount"])
        ok = seg_diff == 0 and topo_ok
        if not ok:
            mism += 1
        rows.append((t, "match" if ok else
                     f"mismatch(seg={seg_diff},topo={topo_ok},dev={max_dev:.2e})"))
    return rows, mism


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    project_dir, grid_id = sys.argv[1], sys.argv[2]
    with open(os.path.join(project_dir, grid_id + ".json"), encoding="utf-8") as f:
        sample = json.load(f)
    runtime_path = os.path.join(project_dir, "runtime.json")
    if not os.path.exists(runtime_path):
        print(f"缺少 {runtime_path}，请先在该工程目录执行 node fixture.js")
        return 2
    with open(runtime_path, encoding="utf-8") as f:
        js_doc = json.load(f)

    opts = {}
    if sample.get("fixedLevels"):
        opts["levels"] = sample["fixedLevels"]
    else:
        opts["interval"] = sample["defaultInterval"]
        opts["origin"] = sample.get("levelOrigin", 0.0)
    py_res = cr.extract_contours(sample, **opts)

    print(f"== 跨实现接边对照：{grid_id} ==")
    print(f"Python 独立推导 {len(py_res['levels'])} 级 vs "
          f"画布引擎运行值 {len(js_doc['levels'])} 级")
    rows, mism = compare(py_res["levels"], js_doc["levels"])
    for t, status in rows:
        print(f"  t={t:>7}  {status}")

    # 水文事实对照（Node runtime 已带 hydrology 块时）
    hydro = js_doc.get("hydrology")
    if hydro:
        print("\n== 水文事实对照 ==")
        spill = cr.flood_spill(sample, sample["flood"]["seed"],
                               sample["flood"]["targets"])
        for name, js_level in hydro["spill"].items():
            py_level = spill[name]["spillLevel"]
            ok = abs(py_level - js_level) < 1e-6
            mism += 0 if ok else 1
            print(f"  {name:>10}: py={py_level:<8} js={js_level:<8} "
                  f"{'MATCH' if ok else 'MISMATCH'}")

    total = len(rows)
    print(f"\n接边对照：{total - mism}/{total} 级一致"
          if mism == 0 else f"\n接边对照失败：{mism} 项不一致")
    return 0 if mism == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
