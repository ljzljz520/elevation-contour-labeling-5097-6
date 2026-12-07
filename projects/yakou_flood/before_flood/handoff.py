#!/usr/bin/env python3
"""「垭口被淹」生效前原样的跨来源补证与交接时刻留档。

交接物（交给制图编辑用另一来源补证）：
  - before_flood/original_grid.json：生效前原样高程格（只读留样，附 sha256）；
  - before_flood/handoff.json：在“生效前水位” W=42.0（低于最低连路门槛 46.4，
    此时无任何垭口被漫）下，Python 独立参考实现与画布引擎（Node runtime.json）
    两套来源的逐级等高线逐段对照结果与水文事实，作为跨图幅接边的交接时刻凭证。

用法: python3 handoff.py
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, os.path.join(ROOT, "src"))

import contour_ref as cr  # noqa: E402

PROJECT = os.path.join(ROOT, "projects", "yakou_flood")
ARCHIVE = os.path.join(PROJECT, "before_flood")
GRID_ID = "yakou"
# 生效前水位：严格低于最低连路门槛 46.4，两垭口与全部回程都尚未被漫
PRE_FLOOD_LEVEL = 42.0


def r6(v: float) -> float:
    return round(float(v), 6)


def seg_mset_py(level):
    return [sorted([r6(s["x1"]), r6(s["y1"]), r6(s["x2"]), r6(s["y2"])])
            for s in level["segments"]]


def seg_mset_js(level):
    return [sorted(r6(x) for x in seg) for seg in level["segments"]]


def compare_levels(py_levels, js_levels, tol=1e-5):
    py_by = {lv["level"]: lv for lv in py_levels}
    rows, mism = [], 0
    for jlv in js_levels:
        t = jlv["level"]
        plv = py_by.get(t)
        if plv is None:
            rows.append({"level": t, "status": "missing_py"}); mism += 1; continue
        pool = seg_mset_py(plv)
        extra, max_dev = 0, 0.0
        for a in seg_mset_js(jlv):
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
        topo_ok = (len(plv["segments"]) == jlv["segmentCount"]
                   and len(plv["lines"]) == jlv["lineCount"]
                   and plv["closedCount"] == jlv["closedCount"])
        ok = seg_diff == 0 and topo_ok
        if not ok:
            mism += 1
        rows.append({"level": t, "status": "match" if ok else "mismatch",
                     "segDiff": seg_diff, "topoOk": topo_ok,
                     "maxDev": max_dev})
    return rows, mism


def main() -> int:
    os.makedirs(ARCHIVE, exist_ok=True)
    src_grid = os.path.join(PROJECT, GRID_ID + ".json")
    with open(src_grid, "rb") as f:
        raw = f.read()
    sample = json.loads(raw.decode("utf-8"))
    grid_sha = hashlib.sha256(raw).hexdigest()

    # 1) 生效前原样留档（只读副本）
    original_path = os.path.join(ARCHIVE, "original_grid.json")
    with open(original_path, "wb") as f:
        f.write(raw)
        if not raw.endswith(b"\n"):
            f.write(b"\n")

    # 2) Python 独立来源：逐级等高线 + 生效前水位水文事实
    py_res = cr.extract_contours(
        sample, interval=sample["defaultInterval"],
        origin=sample.get("levelOrigin", 0.0))
    seed = sample["flood"]["seed"]
    pre_wet = {f"{n[0]}_{n[1]}"
               for n in cr.flood_at_level(sample, PRE_FLOOD_LEVEL, seed)["wet"]}
    sc = sample["scenario"]
    pre_flood_facts = {
        "level": PRE_FLOOD_LEVEL,
        "lowSaddleDry": node_key(*sc["lowSaddle"]) not in pre_wet,
        "highSaddleDry": node_key(*sc["highSaddle"]) not in pre_wet,
        "homeDry": node_key(*sc["home"]) not in pre_wet,
        "wetCount": len(pre_wet),
        "spillThresholds": {
            name: r["spillLevel"]
            for name, r in cr.flood_spill(
                sample, seed, sample["flood"]["targets"]).items()
        },
    }

    # 3) 画布引擎另一来源（Node fixture 已导出的 runtime.json）
    runtime_path = os.path.join(PROJECT, "runtime.json")
    if not os.path.exists(runtime_path):
        print("缺少 runtime.json，请先执行 node projects/yakou_flood/fixture.js")
        return 2
    with open(runtime_path, encoding="utf-8") as f:
        js_doc = json.load(f)

    rows, mism = compare_levels(py_res["levels"], js_doc["levels"])
    matched = sum(1 for r in rows if r["status"] == "match")

    handoff = {
        "document": "垭口被淹 · 生效前原样跨来源补证（跨图幅接边交接时刻）",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "gridId": GRID_ID,
        "originalGrid": "before_flood/original_grid.json",
        "originalGridSha256": grid_sha,
        "preFloodLevel": PRE_FLOOD_LEVEL,
        "sources": {
            "python": "src/contour_ref.py（独立参考实现）",
            "javascript": "projects/yakou_flood/contour.js（画布引擎另一来源，runtime.json）",
        },
        "segmentCrosscheck": {
            "totalLevels": len(rows), "matchedLevels": matched,
            "mismatches": mism, "rows": rows,
        },
        "preFloodHydrology": pre_flood_facts,
        "handoffAccepted": mism == 0 and pre_flood_facts["lowSaddleDry"]
                           and pre_flood_facts["highSaddleDry"],
    }
    out = os.path.join(ARCHIVE, "handoff.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(handoff, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print("== 生效前原样跨来源补证 ==")
    print(f"原样 sha256: {grid_sha}")
    print(f"逐段接边对照: {matched}/{len(rows)} 级一致，mismatch={mism}")
    print(f"生效前 W={PRE_FLOOD_LEVEL}: 低垭口干={pre_flood_facts['lowSaddleDry']} "
          f"高垭口干={pre_flood_facts['highSaddleDry']} 家园干={pre_flood_facts['homeDry']} "
          f"淹没节点={pre_flood_facts['wetCount']}")
    print("门槛:", pre_flood_facts["spillThresholds"])
    print("交接判定:", "ACCEPTED" if handoff["handoffAccepted"] else "REJECTED")
    print("写出:", original_path)
    print("写出:", out)
    return 0 if handoff["handoffAccepted"] else 1


def node_key(i, j):
    return f"{i}_{j}"


if __name__ == "__main__":
    sys.exit(main())
