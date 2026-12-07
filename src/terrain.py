"""双峰 / 鞍部高程格与构造实验格的定义与生成（仅标准库）。

坐标约定：节点 (i, j)，x = i * dx 向右，y = j * dy 向上（北）。
高程单位与坐标单位一致（样例中按米解释，dx=dy=1）。
"""
from __future__ import annotations

import json
import math
import os
from typing import Any, Dict, List, Tuple


def gauss(x: float, y: float, cx: float, cy: float, amp: float,
          sx: float, sy: float | None = None) -> float:
    if sy is None:
        sy = sx
    return amp * math.exp(-(((x - cx) ** 2) / (2 * sx * sx)
                            + ((y - cy) ** 2) / (2 * sy * sy)))


# ---------------------------------------------------------------------------
# 样例一：双峰高程格
# ---------------------------------------------------------------------------

def shuangfeng_value(x: float, y: float) -> float:
    """两座主峰 + 中间鞍脊的解析标量面。"""
    h = 45.0
    h += 0.30 * (y - 10.0)                     # 轻微北倾
    h += gauss(x, y, 7.0, 10.0, 85.0, 1.85)   # 西峰（较高，约 146）
    h += gauss(x, y, 14.0, 10.0, 66.0, 1.75)  # 东峰（略低，约 127）
    # 两峰之间的细长脊基：把鞍口托到 ~94，使 90/95/100 逐级连线转变
    h += gauss(x, y, 10.5, 10.0, 18.0, 3.0, 1.15)
    h += gauss(x, y, 10.5, 10.0, 8.0, 7.0, 6.0)  # 区域缓丘
    return h


def build_shuangfeng() -> Dict[str, Any]:
    nx = ny = 21
    dx = dy = 1.0
    xs = [i * dx for i in range(nx)]
    ys = [j * dy for j in range(ny)]
    z = [[round(shuangfeng_value(xs[i], ys[j]), 6) for i in range(nx)]
         for j in range(ny)]
    return {
        "id": "shuangfeng",
        "name": "双峰高程格",
        "subtitle": "双主峰与中间鞍脊 · 21×21 节点",
        "kind": "peaks",
        "nx": nx, "ny": ny, "dx": dx, "dy": dy,
        "xs": xs, "ys": ys,
        "z": z,
        "defaultInterval": 5.0,
        "majorEvery": 5,
        "levelOrigin": 0.0,
        "landmarks": [
            {"id": "peak_w", "name": "西峰", "i": 7, "j": 10,
             "kind": "peak"},
            {"id": "peak_e", "name": "东峰", "i": 14, "j": 10,
             "kind": "peak"},
            {"id": "ridge_saddle", "name": "双峰间鞍脊", "i": 11, "j": 10,
             "kind": "saddle"},
        ],
        "profileLine": {
            "id": "pf_shuangfeng",
            "name": "沿双峰脊线纵断",
            "points": [[2.0, 10.0], [7.0, 10.0], [10.5, 10.0],
                       [14.0, 10.0], [18.0, 10.0]],
        },
        "basinBoundary": None,
        "flood": None,
        "saddleCell": None,
    }


# ---------------------------------------------------------------------------
# 样例二：鞍部高程格（主盆地 + 鞍口 + 东两侧支沟）
# ---------------------------------------------------------------------------

ANBU = {
    "basin_center": (5.0, 10.0),
    "saddle_node": (12.0, 10.0),
    "north_branch": (18.0, 14.0),
    "south_branch": (18.0, 6.0),
    "divider": (15.2, 10.0),
}

# 沟谷网络：每条路径给出 (x, y, 该点沟床高程)；
# 横剖面按 smoothstep 从沟床过渡到原地形，width 为谷半宽。
ANBU_CHANNELS: List[Dict[str, Any]] = [
    {"width": 1.75, "points": [
        (7.0, 10.0, 28.0), (8.6, 10.0, 34.0), (10.2, 10.0, 40.0),
        (12.0, 10.0, 44.0),   # 鞍口 S：路线上的局部高点（垭口）
        (13.2, 9.7, 42.0), (14.2, 9.2, 39.0), (14.8, 8.9, 38.0)]},
    {"width": 1.25, "points": [
        (14.8, 8.9, 38.0), (15.5, 8.5, 43.0), (16.0, 8.1, 45.0),
        (16.8, 7.4, 38.0), (17.5, 6.7, 30.0), (18.0, 6.0, 25.0)]},
    {"width": 1.25, "points": [
        (14.8, 8.9, 38.0), (15.4, 9.7, 44.0), (15.9, 10.4, 50.0),
        (16.6, 11.3, 42.0), (17.3, 12.7, 36.0), (18.0, 14.0, 32.0)]},
]


def _point_segment_bed(x: float, y: float,
                      pts: List[Tuple[float, float, float]]) -> Tuple[float, float]:
    """点到折线的最短距离，及投影处按床高线性插值的沟床标高。"""
    best_d = float("inf")
    best_bed = pts[0][2]
    for k in range(len(pts) - 1):
        ax, ay, ba = pts[k]
        bx, by, bb = pts[k + 1]
        vx, vy = bx - ax, by - ay
        l2 = vx * vx + vy * vy
        t = 0.0 if l2 == 0 else ((x - ax) * vx + (y - ay) * vy) / l2
        t = max(0.0, min(1.0, t))
        px, py = ax + t * vx, ay + t * vy
        d = math.hypot(x - px, y - py)
        if d < best_d:
            best_d = d
            best_bed = ba + t * (bb - ba)
    return best_d, best_bed


def anbu_base(x: float, y: float) -> float:
    """刻沟前的区域地形：高原面 + 盆地/支沟碗 + 护脊与边缘抬升。"""
    b = ANBU
    h = 60.0 + 0.20 * (12.0 - x)
    h += gauss(x, y, *b["basin_center"], -42.0, 3.0)    # 主盆地碗
    h += gauss(x, y, *b["south_branch"], -12.0, 2.1)       # 南支沟碗
    h += gauss(x, y, *b["north_branch"], -8.0, 2.1)        # 北支沟碗
    h += gauss(x, y, 12.0, 5.0, 18.0, 1.4, 1.5)            # 鞍口南护脊
    h += gauss(x, y, 12.0, 15.0, 18.0, 1.4, 1.5)           # 鞍口北护脊
    h += gauss(x, y, 15.2, 10.0, 10.0, 1.2, 1.3)           # 分叉分水脊
    h += gauss(x, y, 23.6, 10.0, 14.0, 2.0, 6.5)
    h += gauss(x, y, 18.0, 19.6, 10.0, 4.5, 1.5)
    h += gauss(x, y, 18.0, 0.4, 10.0, 4.5, 1.5)
    h += gauss(x, y, 0.4, 10.0, 10.0, 1.5, 6.0)
    return h


def anbu_value(x: float, y: float) -> float:
    """鞍部标量面 = 原地形与各沟谷横剖面面逐点取最小（刻槽取深）。"""
    h = anbu_base(x, y)
    for ch in ANBU_CHANNELS:
        d, bed = _point_segment_bed(x, y, ch["points"])
        w = ch["width"]
        t = max(0.0, min(1.0, d / w))
        ss = t * t * (3.0 - 2.0 * t)          # smoothstep 横剖面
        valley = bed + (anbu_base(x, y) - bed) * ss
        if valley < h:
            h = valley
    return h


def build_anbu() -> Dict[str, Any]:
    nx, ny = 25, 21
    dx = dy = 1.0
    xs = [i * dx for i in range(nx)]
    ys = [j * dy for j in range(ny)]
    z = [[round(anbu_value(xs[i], ys[j]), 6) for i in range(nx)]
         for j in range(ny)]

    # 教学情景标定：沿两条格网廊道设定受控纵剖（分数高程，避开 5m 整级），
    # 使“稍抬水位先漫南支沟(门槛 46.2)、北支沟门槛 51.5”成为可复算事实。
    calibrated = [
        (13, 9, 40.5), (15, 8, 46.2), (16, 8, 44.0),
        (16, 7, 42.5), (17, 6, 38.5),
        (14, 10, 46.0), (15, 10, 51.5), (16, 10, 49.0),
        (17, 14, 40.5),
    ]
    for i, j, v in calibrated:
        z[j][i] = float(v)

    # 盆地边界（测绘 polygon，围绕西侧主盆地的集水边界）
    basin_boundary = [
        [1.2, 6.2], [2.6, 4.6], [5.4, 4.2], [8.2, 5.0],
        [9.6, 7.4], [9.8, 10.2], [9.2, 12.8], [7.4, 15.2],
        [4.6, 15.8], [2.2, 14.2], [1.0, 11.0],
    ]
    profile_points = [
        [2.0, 10.0], [5.0, 10.0], [7.0, 10.0], [8.0, 10.0],
        [9.0, 10.0], [10.0, 10.0], [11.0, 10.0], [12.0, 10.0],
        [13.0, 10.0], [13.0, 9.0], [14.0, 9.0], [15.0, 9.0],
        [15.0, 8.0], [16.0, 8.0], [16.0, 7.0], [17.0, 7.0],
        [17.0, 6.0], [18.0, 6.0],
    ]
    return {
        "id": "anbu",
        "name": "鞍部高程格",
        "subtitle": "主盆地 · 鞍口 44 · 南支沟门槛 46.2 · 北支沟门槛 51.5",
        "kind": "saddle_basin",
        "nx": nx, "ny": ny, "dx": dx, "dy": dy,
        "xs": xs, "ys": ys,
        "z": z,
        "defaultInterval": 5.0,
        "majorEvery": 5,
        "levelOrigin": 0.0,
        "landmarks": [
            {"id": "basin", "name": "主盆地（潮淹区）", "i": 5, "j": 10,
             "kind": "basin"},
            {"id": "saddle", "name": "鞍口 S=44.0", "i": 12, "j": 10,
             "kind": "saddle"},
            {"id": "south_sill", "name": "南支沟门槛=46.2", "i": 15, "j": 8,
             "kind": "sill"},
            {"id": "north_sill", "name": "北支沟门槛/分水脊=51.5",
             "i": 15, "j": 10, "kind": "sill"},
            {"id": "branch_n", "name": "北支沟（沟底 32）", "i": 18, "j": 14,
             "kind": "gully"},
            {"id": "branch_s", "name": "南支沟（沟底 25）", "i": 18, "j": 6,
             "kind": "gully"},
        ],
        "profileLine": {
            "id": "pf_anbu",
            "name": "沿鞍口纵断（盆地—鞍口—南支沟）",
            "points": profile_points,
            "markers": [
                {"at": 5.0, "label": "盆底 19.5", "xy": [5.0, 10.0]},
                {"at": 12.0, "label": "鞍口 44.0", "xy": [12.0, 10.0]},
                {"at": 15.0, "label": "南门槛 46.2", "xy": [15.0, 8.0]},
                {"at": 18.0, "label": "南沟底 25.0", "xy": [18.0, 6.0]},
            ],
        },
        "basinBoundary": basin_boundary,
        "flood": {
            "seed": [5, 10],
            "targets": {
                "branch_n": [18, 14],
                "branch_s": [18, 6],
            },
            "defaultLevel": 48.0,
            "expectedSpill": {"branch_s": 46.2, "branch_n": 51.5},
        },
        "saddleNode": [12, 10],
        "saddleCell": [15, 8],
    }


# ---------------------------------------------------------------------------
# 构造实验 A：四格共享等高顶点（3×3 节点，中心恰在阈值上）
# ---------------------------------------------------------------------------

def build_four_vertex() -> Dict[str, Any]:
    # 中心 O=50 恰为阈值；边邻点按 低-高-低-高 交替，
    # 使四个相邻单元各贡献一条止于共享顶点 O 的等高线段，
    # 外端全部落在网格边框上。
    z = [
        # j=2（北行）： NW=70   N=40    NE=70
        [70.0, 40.0, 70.0],
        # j=1（中行）： W=60    O=50    E=60
        [60.0, 50.0, 60.0],
        # j=0（南行）： SW=70   S=40    SE=70
        [70.0, 40.0, 70.0],
    ]
    return {
        "id": "four_vertex",
        "name": "构造格：四格共享等高顶点",
        "subtitle": "3×3 节点 · 中心顶点高程=50=等高阈值",
        "kind": "constructed_vertex",
        "nx": 3, "ny": 3, "dx": 1.0, "dy": 1.0,
        "xs": [0.0, 1.0, 2.0], "ys": [0.0, 1.0, 2.0],
        "z": z,
        "defaultInterval": 10.0,
        "majorEvery": 1,
        "levelOrigin": 50.0,
        "fixedLevels": [50.0],
        "landmarks": [
            {"id": "shared", "name": "四格共享等高顶点", "i": 1, "j": 1,
             "kind": "shared_vertex"},
        ],
        "profileLine": None,
        "basinBoundary": None,
        "flood": None,
        "saddleCell": None,
        "expected": {
            "level": 50.0,
            "sharedNode": [1, 1],
            "internalDanglingEndpoints": 0,
            "sharedVertexDegree": 4,
            "segmentCount": 4,
            "borderEndpoints": 4,
            "tracedLineCount": 2,
        },
    }


# ---------------------------------------------------------------------------
# 构造实验 B：对角鞍点单元（2×2 节点=单个单元，阈值略偏鞍心两侧）
# ---------------------------------------------------------------------------

def build_diagonal_saddle() -> Dict[str, Any]:
    # 对角高角 a=c=100，对角低角 b=d=0；双线性鞍心在 (0.5,0.5)，
    # 鞍心高程 B*=50；t=50 时等高线退化为过鞍心的十字。
    z = [
        # j=1（北）： d=0(NW)   c=100(NE)
        [0.0, 100.0],
        # j=0（南）： a=100(SW) b=0(SE)
        [100.0, 0.0],
    ]
    return {
        "id": "diagonal_saddle",
        "name": "构造格：对角鞍点单元",
        "subtitle": "单单元 · 高对角 100 / 低对角 0 · 鞍心标高 50",
        "kind": "constructed_diagonal",
        "nx": 2, "ny": 2, "dx": 1.0, "dy": 1.0,
        "xs": [0.0, 1.0], "ys": [0.0, 1.0],
        "z": z,
        "defaultInterval": 1.0,
        "majorEvery": 1,
        "levelOrigin": 0.0,
        "fixedLevels": [48.0, 50.0, 52.0],
        "landmarks": [
            {"id": "saddle_center", "name": "双线性鞍心 (0.5,0.5)=50",
             "i": None, "j": None, "kind": "bilinear_saddle",
             "xy": [0.5, 0.5], "elevation": 50.0},
        ],
        "profileLine": None,
        "basinBoundary": None,
        "flood": None,
        "saddleCell": [0, 0],
        "expected": {
            "saddleLevel": 50.0,
            "below": {"level": 48.0, "pairing": "around_low_corners",
                      "segmentCount": 2},
            "at": {"level": 50.0, "segmentCount": 4, "saddleVertex": True},
            "above": {"level": 52.0, "pairing": "around_high_corners",
                      "segmentCount": 2},
        },
    }


# ---------------------------------------------------------------------------
# 委托样例一：垭口被淹（两峰等高 · 低垭口漫水切掉两处垭口间唯一连路）
#
# 水文事实（全部可由 contour_ref 的 min-max 路径与给定水位 BFS 复算）：
#   西峰=东峰=100（两峰等高）；南垭口（低垭口）=44.0，北垭口（高垭口）=54.0；
#   中央潮盆盆底 42.0；低垭口与潮盆之间的唯一 4 邻接连路门槛 46.4；
#   高垭口一侧廊道保持 56.0。
#   水位 W=50.0：漫过低垭口及中央唯一连路（46.4 < 50），但不漫高垭口（54 > 50）；
#   于是从北腹地回家、若回程必须经低垭口则被切断，经高垭口的回程仍可用。
# ---------------------------------------------------------------------------

YAKOU_N = 13
YAKOU_BASE = 70.0


def yakou_surface() -> List[List[float]]:
    n = YAKOU_N
    z = [[YAKOU_BASE for _ in range(n)] for _ in range(n)]

    # 中央潮盆（淹没种子），盆底 ~42
    for j in range(n):
        for i in range(n):
            d = math.hypot(i - 6.0, j - 6.0)
            if d <= 2.6:
                z[j][i] = min(z[j][i], 42.0 + 6.0 * d)

    # 两座等高峰（西峰 (3,9)、东峰 (9,9)），高斯隆起到 100
    for pk in ((3, 9), (9, 9)):
        for j in range(n):
            for i in range(n):
                d = math.hypot(i - pk[0], j - pk[1])
                z[j][i] = max(z[j][i], YAKOU_BASE
                              + 30.0 * math.exp(-(d ** 2) / 2.2))

    # 南垭口（低垭口）44：东西向低槽，东西两侧迅速抬回基盘
    for i in range(n):
        z[3][i] = min(z[3][i], 44.0 + 9.0 * abs(i - 6))
    # 低垭口—潮盆之间唯一南北向低连路廊道（W=50 被漫）
    for j in range(4, 7):
        z[j][6] = min(z[j][6], 44.0 + (j - 3) * 1.2)
    # 低垭口北侧（垭口—南缘）低廊，使漫水可越过低垭口
    for j in range(0, 3):
        z[j][6] = min(z[j][6], 40.0 + (3 - j) * 2.0)

    # 北垭口（高垭口）54：峰间鞍部，东西向抬升
    for i in range(n):
        z[9][i] = min(z[9][i], 54.0 + 8.0 * abs(i - 6))
    # 高垭口南北廊道保持在 56 以上（W=50 不漫）
    for j in (7, 8, 10, 11):
        z[j][6] = max(z[j][6], 56.0)

    # 北腹地谷底（步行者家园），48 < 50 但与潮盆不直接连通（被高垭口廊道隔开）
    for j in range(10, n):
        for i in range(n):
            d = math.hypot(i - 6.0, j - 11.0)
            if d <= 1.6:
                z[j][i] = min(z[j][i], 48.0 + 3.0 * d)

    # 受控标定（分数高程避开 5m 整级，事实可复算）
    calibrated = {
        (6, 6): 42.0,     # 盆底 / 潮淹种子
        (6, 3): 44.0,     # 南垭口（低垭口）
        (6, 9): 54.0,     # 北垭口（高垭口）
        (3, 9): 100.0,    # 西峰
        (9, 9): 100.0,    # 东峰
        (6, 11): 48.0,    # 北腹地（家园）
        (6, 4): 45.2, (6, 5): 46.4,   # 唯一低连路廊道（W=50 漫）
        (6, 7): 56.0, (6, 8): 56.0,   # 高垭口侧廊道保持干燥
    }
    for (i, j), v in calibrated.items():
        z[j][i] = float(v)
    return [[round(v, 6) for v in row] for row in z]


def build_yakou() -> Dict[str, Any]:
    n = YAKOU_N
    xs = [float(i) for i in range(n)]
    ys = [float(j) for j in range(n)]
    z = yakou_surface()

    # 两条人工纵断（步行环）：同样越过两峰与两垭口，但穿越两垭口的次序相反。
    # 两环都闭合于家园 (6,11)，且都真正经过南垭口 (6,3) 与北垭口 (6,9)。
    profile_a = [
        [6.0, 11.0], [6.0, 9.0], [3.0, 9.0], [3.0, 6.0], [3.0, 4.0],
        [6.0, 3.0], [9.0, 4.0], [9.0, 6.0], [9.0, 9.0], [6.0, 9.0],
        [6.0, 11.0],
    ]
    profile_b = [
        [6.0, 3.0], [9.0, 4.0], [9.0, 6.0], [9.0, 9.0], [6.0, 9.0],
        [6.0, 11.0], [6.0, 9.0], [3.0, 9.0], [3.0, 6.0], [3.0, 4.0],
        [6.0, 3.0],
    ]
    return {
        "id": "yakou",
        "name": "垭口被淹高程格",
        "subtitle": "两峰等高 100 · 南垭口 44（低）· 北垭口 54（高）· W=50 切低垭口连路",
        "kind": "pass_flood",
        "nx": n, "ny": n, "dx": 1.0, "dy": 1.0,
        "xs": xs, "ys": ys,
        "z": z,
        "defaultInterval": 5.0,
        "majorEvery": 2,
        "levelOrigin": 40.0,
        "landmarks": [
            {"id": "basin", "name": "中央潮盆 42", "i": 6, "j": 6,
             "kind": "basin"},
            {"id": "peak_w", "name": "西峰 100", "i": 3, "j": 9,
             "kind": "peak"},
            {"id": "peak_e", "name": "东峰 100", "i": 9, "j": 9,
             "kind": "peak"},
            {"id": "saddle_s", "name": "南垭口 44（低）", "i": 6, "j": 3,
             "kind": "saddle"},
            {"id": "saddle_n", "name": "北垭口 54（高）", "i": 6, "j": 9,
             "kind": "saddle"},
            {"id": "home", "name": "北腹地（家园）48", "i": 6, "j": 11,
             "kind": "gully"},
        ],
        "profileLine": {
            "id": "pf_yakou_a",
            "name": "步行环甲（先低垭口后高垭口）",
            "points": profile_a,
            "markers": [
                {"at": 6.0, "label": "南垭口 44", "xy": [6.0, 3.0]},
                {"at": 6.0, "label": "北垭口 54", "xy": [6.0, 9.0]},
            ],
        },
        "profileLines": [
            {"id": "pf_yakou_a", "name": "步行环甲（先低后高）",
             "points": profile_a},
            {"id": "pf_yakou_b", "name": "步行环乙（先高后低）",
             "points": profile_b},
        ],
        "basinBoundary": None,
        "flood": {
            "seed": [6, 6],
            "targets": {
                "saddle_s": [6, 3],
                "saddle_n": [6, 9],
                "home": [6, 11],
            },
            "defaultLevel": 50.0,
            "expectedSpill": {"saddle_s": 46.4, "saddle_n": 56.0,
                              "home": 56.0},
        },
        "saddleNode": [6, 9],
        "saddleCell": [6, 8],
        "scenario": {
            "waterLevel": 50.0,
            "equalPeaks": [[3, 9], [9, 9]],
            "lowSaddle": [6, 3],
            "highSaddle": [6, 9],
            "home": [6, 11],
            "cutCorridor": [[6, 4], [6, 5]],
            "routes": {
                "via_low": {"saddle": [6, 3], "order": "low_first",
                            "usableAt50": False},
                "via_high": {"saddle": [6, 9], "order": "high_first",
                             "usableAt50": True},
            },
        },
    }


# ---------------------------------------------------------------------------
# 委托样例二：水从另沟流走（复用鞍部格的受控支沟门槛，固化为独立判断夹具）
# ---------------------------------------------------------------------------

def build_liangou() -> Dict[str, Any]:
    """在鞍部格之上固化“水从另沟流走”的判断夹具（独立工程单独成档）。"""
    ab = build_anbu()
    ab["id"] = "liangou"
    ab["name"] = "水从另沟流走高程格"
    ab["kind"] = "gully_routing"
    ab["subtitle"] = "南支沟门槛 46.2 · 北支沟门槛 51.5 · W=48 水只走南沟"
    ab["scenario"] = {
        "waterLevel": 48.0,
        "judgement": "water_escapes_south_gully_only",
        "routing": {
            "branch_s": {"sill": 46.2, "reachedAt48": True},
            "branch_n": {"sill": 51.5, "reachedAt48": False},
        },
        "claim": "水位 48 稍抬时，水从南支沟（另沟）流走，北支沟仍封闭",
    }
    return ab


def all_samples() -> List[Dict[str, Any]]:
    return [build_shuangfeng(), build_anbu(),
            build_four_vertex(), build_diagonal_saddle()]


def commission_samples() -> List[Dict[str, Any]]:
    """本次委托新增的两个独立工程样例（不并入主工作台四样例的 37 级核对）。"""
    return [build_yakou(), build_liangou()]


def write_commission(root: str) -> None:
    grids_dir = os.path.join(root, "data", "grids")
    os.makedirs(grids_dir, exist_ok=True)
    for sample in commission_samples():
        path = os.path.join(grids_dir, sample["id"] + ".json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(sample, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print("wrote", path)


def write_all(root: str) -> None:
    grids_dir = os.path.join(root, "data", "grids")
    os.makedirs(grids_dir, exist_ok=True)
    for sample in all_samples():
        path = os.path.join(grids_dir, sample["id"] + ".json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(sample, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print("wrote", path)


if __name__ == "__main__":
    import sys
    root = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(
        os.path.dirname(os.path.abspath(__file__)))
    write_all(root)
    write_commission(root)
