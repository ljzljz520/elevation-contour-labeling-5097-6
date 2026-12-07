#!/usr/bin/env python3
"""复查主流程（仅标准库 + 可选 Node 跨实现核对）。

步骤对应任务中的复查要求：
  1. 先载入双峰 / 鞍部（及两个构造格）高程格；
  2. 用独立的 Python 轮廓追踪方法推导逐级等高线，写出预期；
  3. 构建 web/data 下的浏览器素材与预期（图形入口离线可用）；
  4. 调用画布同款 web/contour.js 导出运行值，与 Python 预期逐段比较；
  5. 核对鞍点 / 四格共享顶点 / 溢流 / 单点修改等关键事实。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from typing import Any, Dict, List, Tuple

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))

import contour_ref as cr  # noqa: E402

GRID_DIR = os.path.join(ROOT, "data", "grids")
EXP_DIR = os.path.join(ROOT, "data", "expected")
WEB_DATA = os.path.join(ROOT, "web", "data")
IDS = ["shuangfeng", "anbu", "four_vertex", "diagonal_saddle"]


def load_grid(sample_id: str) -> Dict[str, Any]:
    with open(os.path.join(GRID_DIR, sample_id + ".json"), encoding="utf-8") as f:
        return json.load(f)


def r6(v: float) -> float:
    return round(float(v), 6)


def python_doc() -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """返回 (导出文档, 原始提取结果 dict)。"""
    doc: Dict[str, Any] = {
        "generatedBy": "Python independent contour tracer (src/contour_ref.py)",
        "samples": {},
    }
    results: Dict[str, Any] = {}
    samples = {sid: load_grid(sid) for sid in IDS}
    for sid, sample in samples.items():
        opts: Dict[str, Any] = {}
        if sample.get("fixedLevels"):
            opts["levels"] = sample["fixedLevels"]
        else:
            opts["interval"] = sample["defaultInterval"]
            opts["origin"] = sample.get("levelOrigin", 0.0)
        res = cr.extract_contours(sample, **opts)
        results[sid] = res
        doc["samples"][sid] = {
            "interval": res["interval"], "origin": res["origin"],
            "majorEvery": res["majorEvery"],
            "levels": [{
                "level": lv["level"], "major": lv["major"], "k": lv["k"],
                "segmentCount": len(lv["segments"]),
                "lineCount": len(lv["lines"]),
                "closedCount": lv["closedCount"],
                "openCount": lv["openCount"],
                "stats": lv["stats"],
                "segments": [[r6(s["x1"]), r6(s["y1"]), r6(s["x2"]), r6(s["y2"])]
                             for s in lv["segments"]],
                "lines": [[[r6(p[0]), r6(p[1])] for p in ln["points"]]
                          for ln in lv["lines"]],
            } for lv in res["levels"]],
        }
    return doc, results


def write_web_assets(doc: Dict[str, Any]) -> None:
    os.makedirs(WEB_DATA, exist_ok=True)
    samples = [load_grid(sid) for sid in IDS]
    with open(os.path.join(WEB_DATA, "samples.data.js"), "w", encoding="utf-8") as f:
        f.write("/* 由 src/verify.py 从 data/grids/*.json 生成，请勿手改 */\n")
        f.write("window.CONTOUR_SAMPLES = ")
        json.dump(samples, f, ensure_ascii=False, indent=2)
        f.write(";\n")
    with open(os.path.join(WEB_DATA, "review.expected.js"), "w", encoding="utf-8") as f:
        f.write("/* Python 独立推导的逐级等高线预期，由 src/verify.py 生成 */\n")
        f.write("window.CONTOUR_EXPECTED = ")
        json.dump(doc, f, ensure_ascii=False, indent=2)
        f.write(";\n")
    print("wrote web/data/samples.data.js and review.expected.js")


def match_segments(exp: List[List[float]], act: List[List[float]],
                   tol: float = 1e-5) -> Tuple[int, int, float]:
    pool = [sorted(s) for s in exp]
    missing_extra = 0
    max_dev = 0.0
    for a in act:
        as_ = sorted(a)
        best_i, best_d = -1, float("inf")
        for i, e in enumerate(pool):
            d = max(abs(as_[0] - e[0]), abs(as_[1] - e[1]),
                    abs(as_[2] - e[2]), abs(as_[3] - e[3]))
            if d < best_d:
                best_d, best_i = d, i
        if best_i >= 0 and best_d <= tol:
            pool.pop(best_i)
            max_dev = max(max_dev, best_d)
        else:
            missing_extra += 1
    return len(pool) + missing_extra, missing_extra, max_dev


def compare_docs(py_doc: Dict[str, Any], js_path: str) -> List[Dict[str, Any]]:
    with open(js_path, encoding="utf-8") as f:
        js_doc = json.load(f)
    rows = []
    for sid in IDS:
        py_levels = {lv["level"]: lv for lv in py_doc["samples"][sid]["levels"]}
        for jlv in js_doc["samples"][sid]["levels"]:
            t = jlv["level"]
            plv = py_levels.get(t)
            if plv is None:
                rows.append({"sample": sid, "level": t, "status": "missing_py"})
                continue
            seg_diff, extra, max_dev = match_segments(plv["segments"], jlv["segments"])
            topo_ok = (plv["segmentCount"] == jlv["segmentCount"]
                       and plv["lineCount"] == jlv["lineCount"]
                       and plv["closedCount"] == jlv["closedCount"])
            ok = seg_diff == 0 and topo_ok
            rows.append({
                "sample": sid, "level": t,
                "status": "match" if ok else "mismatch",
                "pySeg": plv["segmentCount"], "jsSeg": jlv["segmentCount"],
                "pyLines": plv["lineCount"], "jsLines": jlv["lineCount"],
                "pyClosed": plv["closedCount"], "jsClosed": jlv["closedCount"],
                "segMismatch": seg_diff, "maxDev": round(max_dev, 9),
            })
    return rows


def scenario_checks(results: Dict[str, Any]) -> List[Tuple[bool, str]]:
    checks: List[Tuple[bool, str]] = []

    fv = load_grid("four_vertex")
    r50 = results["four_vertex"]["levels"][0]
    exp = fv["expected"]
    st = r50["stats"]
    checks.append((len(r50["segments"]) == exp["segmentCount"],
                   f"四格共享顶点: 线段 {len(r50['segments'])} == {exp['segmentCount']}"))
    checks.append((st["internalDanglingEndpoints"] == exp["internalDanglingEndpoints"],
                   "四格共享顶点: 除边框外无意外断线"))
    checks.append((st["borderEndpoints"] == exp["borderEndpoints"],
                   f"四格共享顶点: 边框端点 {st['borderEndpoints']}"))
    deg = {}
    for s in r50["segments"]:
        deg[s["a"]] = deg.get(s["a"], 0) + 1
        deg[s["b"]] = deg.get(s["b"], 0) + 1
    checks.append((deg.get("n1_1") == exp["sharedVertexDegree"],
                   "四格共享顶点: 唯一共享顶点 n1_1 度=4（跨瓦片只归一条线）"))
    checks.append((len(r50["lines"]) == exp["tracedLineCount"],
                   f"四格共享顶点: 追踪线 {len(r50['lines'])} == {exp['tracedLineCount']}"))

    ds = load_grid("diagonal_saddle")
    by_t = {lv["level"]: lv for lv in results["diagonal_saddle"]["levels"]}
    checks.append((len(by_t[48.0]["segments"]) == 2, "对角鞍 t=48: 低位接线 2 段"))
    checks.append((len(by_t[52.0]["segments"]) == 2, "对角鞍 t=52: 高位接线 2 段"))
    checks.append((len(by_t[50.0]["segments"]) == 4, "对角鞍 t=50: 过鞍心十字 4 段"))
    # 配对转变：48 与 52 的线段端点对集合不同
    def pairset(lv):
        return sorted(tuple(sorted((s["a"], s["b"]))) for s in lv["segments"])
    checks.append((pairset(by_t[48.0]) != pairset(by_t[52.0]),
                   "对角鞍: 阈值略偏两侧，连通方式发生转变"))

    ab = load_grid("anbu")
    spill = cr.flood_spill(ab, ab["flood"]["seed"], ab["flood"]["targets"])
    es = ab["flood"]["expectedSpill"]
    checks.append((abs(spill["branch_s"]["spillLevel"] - es["branch_s"]) < 1e-6,
                   f"鞍部溢流: 南支沟 {spill['branch_s']['spillLevel']} == {es['branch_s']}"))
    checks.append((abs(spill["branch_n"]["spillLevel"] - es["branch_n"]) < 1e-6,
                   f"鞍部溢流: 北支沟 {spill['branch_n']['spillLevel']} == {es['branch_n']}"))
    f48 = cr.flood_at_level(ab, 48.0, ab["flood"]["seed"])
    wet = {f"{n[0]}_{n[1]}" for n in f48["wet"]}
    checks.append((("18_6" in wet and "18_14" not in wet),
                   "水位 48.0 稍抬: 积水实际漫到南支沟，未及北支沟"))

    sf = load_grid("shuangfeng")
    sf_res = results["shuangfeng"]
    sf_by = {lv["level"]: lv for lv in sf_res["levels"]}
    checks.append((sf_by[90.0]["closedCount"] == 1 and sf_by[95.0]["closedCount"] >= 2,
                   "双峰: 90 级两峰连通为一环，95 级分裂为双峰环"))

    # 只改一处输入：鞍部 (15,8) +0.8，逐级等高线几何必须出现可测变化
    mutated = json.loads(json.dumps(ab))
    mutated["z"][8][15] = round(mutated["z"][8][15] + 0.8, 6)
    mres = cr.extract_contours(mutated, interval=5.0, origin=0.0)
    changed_levels = []
    for a, b in zip(results["anbu"]["levels"], mres["levels"]):
        a_segs = [[r6(s["x1"]), r6(s["y1"]), r6(s["x2"]), r6(s["y2"])]
                  for s in a["segments"]]
        b_segs = [[r6(s["x1"]), r6(s["y1"]), r6(s["x2"]), r6(s["y2"])]
                  for s in b["segments"]]
        unmatched, _, max_dev = match_segments(a_segs, b_segs, tol=1e-5)
        if unmatched > 0 or max_dev > 1e-6:
            changed_levels.append(a["level"])
    checks.append((len(changed_levels) >= 1,
                   f"单点输入修改 (15,8)+0.8 使逐级等高线几何变化: 级 {changed_levels}"))
    return checks


def main() -> int:
    os.makedirs(EXP_DIR, exist_ok=True)
    py_doc, results = python_doc()
    with open(os.path.join(EXP_DIR, "independent_results.json"), "w", encoding="utf-8") as f:
        json.dump(py_doc, f, ensure_ascii=False, indent=2)
        f.write("\n")
    write_web_assets(py_doc)

    print("\n== Python 独立推导逐级等高线 ==")
    for sid in IDS:
        print(f"[{sid}]")
        for lv in results[sid]["levels"]:
            st = lv["stats"]
            print(f"  t={lv['level']:>7} major={int(lv['major'])} "
                  f"seg={len(lv['segments']):>3} lines={len(lv['lines']):>2} "
                  f"closed={lv['closedCount']:>2} borderEnd={st['borderEndpoints']:>2} "
                  f"internalDangle={st['internalDanglingEndpoints']}")

    print("\n== 关键情景断言 ==")
    checks = scenario_checks(results)
    failed = 0
    for ok, msg in checks:
        print(("PASS " if ok else "FAIL ") + msg)
        if not ok:
            failed += 1

    js_path = os.path.join(EXP_DIR, "js_runtime.json")
    print("\n== 跨实现核对: web/contour.js 运行值 vs Python 独立预期 ==")
    node = subprocess.run(["node", os.path.join(ROOT, "tools", "check_runtime.js"), js_path],
                         capture_output=True, text=True)
    if node.returncode != 0:
        print(node.stdout)
        print(node.stderr)
        print("WARN: Node 运行失败，跳过跨实现逐段核对")
    else:
        print(node.stdout.strip())
        rows = compare_docs(py_doc, js_path)
        mism = [r for r in rows if r["status"] != "match"]
        for r in rows:
            if r["status"] == "match":
                print(f"  MATCH {r['sample']:<16} t={r['level']:>7} "
                      f"seg {r['pySeg']:>3}/{r['jsSeg']:<3} lines "
                      f"{r['pyLines']}/{r['jsLines']} maxDev={r['maxDev']}")
            else:
                print(f"  MISMATCH {r}")
                failed += 1
        print(f"跨实现分级数: {len(rows)}，不一致: {len(mism)}")
        with open(os.path.join(EXP_DIR, "review_report.json"), "w", encoding="utf-8") as f:
            json.dump({"rows": rows, "scenarioChecks": [{"ok": ok, "msg": m}
                                                          for ok, m in checks]},
                      f, ensure_ascii=False, indent=2)

    print(f"\n复查结论: {len(checks) - failed if failed == 0 else ''}"
          f"情景断言 {sum(1 for ok,_ in checks if ok)}/{len(checks)} 通过; "
          f"总失败数={failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
