"""等值线的 Python 独立参考推导（仅标准库）。

与 web/contour.js 遵循同一份拓扑规范，但用 Python 重新实现：
  - 边交点 + 规范顶点键（格点等高分键合并）；
  - 双线性鞍心标高 B* 决定对角单元接线；
  - 全局图上做轮廓追踪，度 4 鞍点按对顶方向配对。
复查时把本模块导出的“预期逐级等高线”与画布 JS 运行值逐段对照。
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

EPS = 1e-9
Segment = Tuple[str, str, float, float, float, float, Tuple[int, int]]


def levels_for(sample: Dict[str, Any], interval: Optional[float] = None,
               origin: Optional[float] = None,
               explicit: Optional[List[float]] = None) -> List[float]:
    if explicit:
        return sorted(round(float(v), 9) for v in explicit)
    interval = float(interval or sample.get("defaultInterval", 5.0))
    if origin is None:
        origin = float(sample.get("levelOrigin", 0.0))
    z = sample["z"]
    lo = min(min(row) for row in z)
    hi = max(max(row) for row in z)
    k0 = math.ceil((lo - origin - EPS) / interval)
    k1 = math.floor((hi - origin + EPS) / interval)
    return [round(origin + k * interval, 9) for k in range(k0, k1 + 1)]


def is_major(sample: Dict[str, Any], level: float, interval: float,
             origin: float) -> bool:
    every = int(sample.get("majorEvery", 5))
    k = int(round((level - origin) / interval))
    return (k % every) % every == 0


def bilinear_saddle(corners: Dict[str, Dict[str, float]]) -> Optional[Dict[str, float]]:
    a, b, c, d = corners["A"]["h"], corners["B"]["h"], corners["C"]["h"], corners["D"]["h"]
    A = b - a
    C = d - a
    D = a - b + c - d
    if abs(D) < 1e-12:
        return None
    u = -C / D
    v = -A / D
    if u < -EPS or u > 1 + EPS or v < -EPS or v > 1 + EPS:
        return None
    u = min(1.0, max(0.0, u))
    v = min(1.0, max(0.0, v))
    bs = a - A * C / D
    x = corners["A"]["x"] + u * (corners["B"]["x"] - corners["A"]["x"])
    y = corners["A"]["y"] + v * (corners["D"]["y"] - corners["A"]["y"])
    return {"u": u, "v": v, "level": bs, "x": x, "y": y}


def _edge_crossing(edge: Dict[str, Any], t: float) -> Optional[Dict[str, Any]]:
    p1, p2 = edge["p1"], edge["p2"]
    s1 = p1["h"] >= t - 1e-12
    s2 = p2["h"] >= t - 1e-12
    if s1 == s2:
        return None
    if abs(p1["h"] - t) <= EPS:
        vid, x, y = f"n{p1['j']}_{p1['i']}", p1["x"], p1["y"]
    elif abs(p2["h"] - t) <= EPS:
        vid, x, y = f"n{p2['j']}_{p2['i']}", p2["x"], p2["y"]
    else:
        u = (t - p1["h"]) / (p2["h"] - p1["h"])
        u = min(1.0, max(0.0, u))
        x = p1["x"] + u * (p2["x"] - p1["x"])
        y = p1["y"] + u * (p2["y"] - p1["y"])
        if u <= EPS:
            vid, x, y = f"n{p1['j']}_{p1['i']}", p1["x"], p1["y"]
        elif u >= 1 - EPS:
            vid, x, y = f"n{p2['j']}_{p2['i']}", p2["x"], p2["y"]
        else:
            vid = f"{edge['kind']}{edge['j']}_{edge['i']}"
    return {"vid": vid, "x": x, "y": y}


def _cell_edges(sample: Dict[str, Any], i: int, j: int) -> List[Dict[str, Any]]:
    xs, ys, z = sample["xs"], sample["ys"], sample["z"]

    def node(ii: int, jj: int) -> Dict[str, float]:
        return {"i": ii, "j": jj, "x": xs[ii], "y": ys[jj], "h": z[jj][ii]}

    A, B = node(i, j), node(i + 1, j)
    C, D = node(i + 1, j + 1), node(i, j + 1)
    return [
        {"kind": "h", "j": j, "i": i, "p1": A, "p2": B},
        {"kind": "v", "j": j, "i": i + 1, "p1": B, "p2": C},
        {"kind": "h", "j": j + 1, "i": i, "p1": D, "p2": C},
        {"kind": "v", "j": j, "i": i, "p1": A, "p2": D},
    ]


def cell_topology(sample: Dict[str, Any], i: int, j: int, t: float) -> Dict[str, Any]:
    edges = _cell_edges(sample, i, j)
    crosses = [_edge_crossing(e, t) for e in edges]
    slots = [c for c in crosses if c is not None]
    z = sample["z"]
    cs = [z[j][i], z[j][i + 1], z[j + 1][i + 1], z[j + 1][i]]
    signs = [v >= t - 1e-12 for v in cs]
    checker = signs[0] == signs[2] and signs[1] == signs[3] and signs[0] != signs[1]
    corners = {"A": edges[0]["p1"], "B": edges[1]["p1"],
               "C": edges[1]["p2"], "D": edges[3]["p2"]}
    sad = bilinear_saddle(corners)
    pairing = None
    if len(slots) == 4 and checker and sad:
        if abs(t - sad["level"]) <= 1e-7:
            pairing = "cross"
        else:
            pairing = "low" if t < sad["level"] else "high"
    return {"i": i, "j": j, "t": t, "signs": signs, "slots": slots,
            "checkerboard": checker, "saddle": sad, "pairing": pairing}


def extract_level(sample: Dict[str, Any], t: float,
                  pairing_overrides: Optional[Dict[str, str]] = None
                  ) -> Dict[str, Any]:
    pairing_overrides = pairing_overrides or {}
    vertices: Dict[str, Tuple[float, float]] = {}
    segments: List[Dict[str, Any]] = []

    def add_vertex(cr: Dict[str, Any]) -> str:
        vertices.setdefault(cr["vid"], (cr["x"], cr["y"]))
        return cr["vid"]

    def add_seg(cr1: Dict[str, Any], cr2: Dict[str, Any], cell: Tuple[int, int]) -> None:
        va, vb = add_vertex(cr1), add_vertex(cr2)
        if va == vb:
            return
        segments.append({"a": va, "b": vb,
                         "x1": vertices[va][0], "y1": vertices[va][1],
                         "x2": vertices[vb][0], "y2": vertices[vb][1],
                         "cell": list(cell)})

    for j in range(sample["ny"] - 1):
        for i in range(sample["nx"] - 1):
            topo = cell_topology(sample, i, j, t)
            slots = topo["slots"]
            key = f"{i}_{j}"
            override = pairing_overrides.get(key)
            if len(slots) == 2:
                add_seg(slots[0], slots[1], (i, j))
            elif len(slots) == 4 and topo["checkerboard"] and topo["saddle"]:
                mode = override or topo["pairing"]
                cr = slots
                if mode == "cross" or (not override and
                                       abs(t - topo["saddle"]["level"]) <= 1e-7):
                    sv = {"vid": f"saddle_{key}",
                          "x": topo["saddle"]["x"], "y": topo["saddle"]["y"]}
                    vertices[sv["vid"]] = (sv["x"], sv["y"])
                    for q in range(4):
                        add_seg(cr[q], sv, (i, j))
                elif mode == "low":
                    add_seg(cr[0], cr[1], (i, j))   # 绕 B(SE) 低角
                    add_seg(cr[2], cr[3], (i, j))   # 绕 D(NW) 低角
                else:
                    add_seg(cr[3], cr[0], (i, j))   # 绕 A(SW) 高角
                    add_seg(cr[1], cr[2], (i, j))   # 绕 C(NE) 高角

    lines = _trace(vertices, segments)
    stats = _stats(sample, vertices, segments)
    return {"level": round(t, 9), "segments": segments,
            "lines": lines["lines"], "closedCount": lines["closedCount"],
            "openCount": lines["openCount"], "stats": stats}


def _trace(vertices: Dict[str, Tuple[float, float]],
           segments: List[Dict[str, Any]]) -> Dict[str, Any]:
    adj: Dict[str, List[Dict[str, Any]]] = {}
    for idx, s in enumerate(segments):
        adj.setdefault(s["a"], []).append({"seg": idx, "other": s["b"]})
        adj.setdefault(s["b"], []).append({"seg": idx, "other": s["a"]})
    used = [False] * len(segments)
    lines: List[Dict[str, Any]] = []

    def length(pts: List[Tuple[float, float]]) -> float:
        return sum(math.hypot(pts[k][0] - pts[k - 1][0],
                              pts[k][1] - pts[k - 1][1])
                   for k in range(1, len(pts)))

    def walk(start_vid: str, first_idx: int) -> Dict[str, Any]:
        pts = [vertices[start_vid]]
        cur, seg_idx, prev_pt = start_vid, first_idx, None
        closed = False
        while True:
            used[seg_idx] = True
            s = segments[seg_idx]
            nxt = s["b"] if s["a"] == cur else s["a"]
            pts.append(vertices[nxt])
            prev_pt = pts[-2]
            cur = nxt
            if cur == start_vid and all(used[e["seg"]] for e in adj.get(cur, [])):
                closed = True
                break
            options = [e for e in adj.get(cur, []) if not used[e["seg"]]]
            if not options:
                break
            if len(options) == 1:
                chosen = options[0]
            else:
                dx = vertices[cur][0] - prev_pt[0]
                dy = vertices[cur][1] - prev_pt[1]
                ln = math.hypot(dx, dy) or 1.0
                din = (dx / ln, dy / ln)
                best, best_e = -2.0, options[0]
                for e in options:
                    px, py = vertices[e["other"]]
                    ox, oy = px - vertices[cur][0], py - vertices[cur][1]
                    ol = math.hypot(ox, oy) or 1.0
                    dot = din[0] * ox / ol + din[1] * oy / ol
                    if dot > best:
                        best, best_e = dot, e
                chosen = best_e
            seg_idx = chosen["seg"]
        return {"points": [[round(p[0], 9), round(p[1], 9)] for p in pts],
                "closed": closed, "length": round(length(pts), 9)}

    for vid, es in adj.items():
        if len(es) == 1 and not used[es[0]["seg"]]:
            lines.append(walk(vid, es[0]["seg"]))
    for k in range(len(segments)):
        if not used[k]:
            lines.append(walk(segments[k]["a"], k))
    closed_count = sum(1 for ln in lines if ln["closed"])
    return {"lines": lines, "closedCount": closed_count,
            "openCount": len(lines) - closed_count}


def _stats(sample: Dict[str, Any], vertices: Dict[str, Tuple[float, float]],
           segments: List[Dict[str, Any]]) -> Dict[str, Any]:
    deg: Dict[str, int] = {}
    for s in segments:
        deg[s["a"]] = deg.get(s["a"], 0) + 1
        deg[s["b"]] = deg.get(s["b"], 0) + 1
    internal_dangling = border_endpoints = 0
    degree4 = []
    x0, x1 = sample["xs"][0], sample["xs"][-1]
    y0, y1 = sample["ys"][0], sample["ys"][-1]
    for vid, d in deg.items():
        x, y = vertices[vid]
        on_border = (abs(x - x0) <= EPS or abs(x - x1) <= EPS or
                     abs(y - y0) <= EPS or abs(y - y1) <= EPS)
        if d == 1:
            if on_border:
                border_endpoints += 1
            else:
                internal_dangling += 1
        if d == 4:
            degree4.append({"vid": vid, "x": x, "y": y, "degree": 4})
    return {"vertexCount": len(vertices), "segmentCount": len(segments),
            "borderEndpoints": border_endpoints,
            "internalDanglingEndpoints": internal_dangling,
            "degree4Vertices": degree4}


def extract_contours(sample: Dict[str, Any], interval: Optional[float] = None,
                     origin: Optional[float] = None,
                     levels: Optional[List[float]] = None,
                     pairing_overrides: Optional[Dict[str, str]] = None
                     ) -> Dict[str, Any]:
    interval = float(interval or sample.get("defaultInterval", 5.0))
    if origin is None:
        origin = float(sample.get("levelOrigin", 0.0))
    lvls = levels_for(sample, interval, origin, levels)
    per = []
    for t in lvls:
        r = extract_level(sample, t, pairing_overrides)
        r["major"] = is_major(sample, t, interval, origin)
        r["k"] = int(round((t - origin) / interval))
        per.append(r)
    return {"sampleId": sample["id"], "interval": interval, "origin": origin,
            "majorEvery": int(sample.get("majorEvery", 5)), "levels": per}


# ---------------------------------------------------------------------------
# 洪水 / 溢流（与 web/contour.js 同算法的 Python 副本，用于校验）
# ---------------------------------------------------------------------------

def flood_spill(sample: Dict[str, Any], seed: List[int],
                targets: Dict[str, List[int]]) -> Dict[str, Any]:
    nx, ny, z = sample["nx"], sample["ny"], sample["z"]

    def cost_to(tgt: List[int]) -> Dict[str, Any]:
        si, sj = seed
        ti, tj = tgt
        dist = {f"{si}_{sj}": z[sj][si]}
        pq = [(z[sj][si], si, sj)]
        prev: Dict[str, str] = {}
        import heapq
        while pq:
            c, i, j = heapq.heappop(pq)
            if c > dist.get(f"{i}_{j}", float("inf")) + 1e-12:
                continue
            if (i, j) == (ti, tj):
                break
            for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                ni, nj = i + di, j + dj
                if 0 <= ni < nx and 0 <= nj < ny:
                    nc = max(c, z[nj][ni])
                    nk = f"{ni}_{nj}"
                    if nc < dist.get(nk, float("inf")) - 1e-12:
                        dist[nk] = nc
                        prev[nk] = f"{i}_{j}"
                        heapq.heappush(pq, (nc, ni, nj))
        tkey = f"{ti}_{tj}"
        path = []
        walk = tkey
        while walk:
            pi, pj = walk.split("_")
            path.append([int(pi), int(pj), z[int(pj)][int(pi)]])
            if walk == f"{si}_{sj}":
                break
            walk = prev.get(walk, "")
        return {"spillLevel": round(dist[tkey], 9), "path": path[::-1]}

    return {name: cost_to(tgt) for name, tgt in targets.items()}


def flood_at_level(sample: Dict[str, Any], level: float,
                   seed: List[int]) -> Dict[str, Any]:
    nx, ny, z = sample["nx"], sample["ny"], sample["z"]
    seen = {f"{seed[0]}_{seed[1]}"}
    stack = [tuple(seed)]
    wet = []
    while stack:
        i, j = stack.pop()
        wet.append([i, j, z[j][i]])
        for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ni, nj = i + di, j + dj
            k = f"{ni}_{nj}"
            if (0 <= ni < nx and 0 <= nj < ny and k not in seen
                    and z[nj][ni] <= level + 1e-9):
                seen.add(k)
                stack.append((ni, nj))
    return {"level": level, "wet": wet, "count": len(wet)}
