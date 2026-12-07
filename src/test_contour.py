"""等值线项目的单元测试（python3 -m unittest，仅标准库）。

运行: PYTHONPATH=src python3 -m unittest discover -s src -p 'test_*.py' -v
"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import contour_ref as cr  # noqa: E402
import terrain  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GRID_DIR = os.path.join(ROOT, "data", "grids")


def load(sid):
    path = os.path.join(GRID_DIR, sid + ".json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    return terrain.all_samples() and {s["id"]: s for s in terrain.all_samples()}[sid]


class TestFourSharedVertex(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = load("four_vertex")
        cls.r = cr.extract_level(cls.sample, 50.0)

    def test_segment_count(self):
        self.assertEqual(len(self.r["segments"]), 4)

    def test_no_internal_dangling(self):
        self.assertEqual(self.r["stats"]["internalDanglingEndpoints"], 0)

    def test_border_endpoints(self):
        self.assertEqual(self.r["stats"]["borderEndpoints"], 4)

    def test_shared_vertex_single_key_degree4(self):
        deg = {}
        endpoint_keys = set()
        for s in self.r["segments"]:
            deg[s["a"]] = deg.get(s["a"], 0) + 1
            deg[s["b"]] = deg.get(s["b"], 0) + 1
            endpoint_keys.add(s["a"])
            endpoint_keys.add(s["b"])
        self.assertEqual(deg.get("n1_1"), 4)
        self.assertIn("n1_1", endpoint_keys)

    def test_traced_two_crossing_lines(self):
        self.assertEqual(len(self.r["lines"]), 2)
        self.assertTrue(all(not ln["closed"] for ln in self.r["lines"]))

    def test_each_cell_one_arc(self):
        cells = sorted(tuple(s["cell"]) for s in self.r["segments"])
        self.assertEqual(cells, [(0, 0), (0, 1), (1, 0), (1, 1)])


class TestDiagonalSaddleTransition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = load("diagonal_saddle")

    def test_saddle_level(self):
        topo = cr.cell_topology(self.sample, 0, 0, 50.0)
        self.assertAlmostEqual(topo["saddle"]["level"], 50.0, places=9)
        self.assertAlmostEqual(topo["saddle"]["x"], 0.5, places=9)
        self.assertAlmostEqual(topo["saddle"]["y"], 0.5, places=9)

    def test_below_pairs_low_corners(self):
        topo = cr.cell_topology(self.sample, 0, 0, 48.0)
        self.assertEqual(topo["pairing"], "low")
        r = cr.extract_level(self.sample, 48.0)
        self.assertEqual(len(r["segments"]), 2)

    def test_above_pairs_high_corners(self):
        topo = cr.cell_topology(self.sample, 0, 0, 52.0)
        self.assertEqual(topo["pairing"], "high")
        r = cr.extract_level(self.sample, 52.0)
        self.assertEqual(len(r["segments"]), 2)

    def test_at_saddle_cross(self):
        r = cr.extract_level(self.sample, 50.0)
        self.assertEqual(len(r["segments"]), 4)
        self.assertTrue(any(v["vid"] == "saddle_0_0"
                            for v in r["stats"]["degree4Vertices"]))

    def test_pairing_changes(self):
        def pairs(t):
            r = cr.extract_level(self.sample, t)
            return sorted(tuple(sorted((s["a"], s["b"]))) for s in r["segments"])
        self.assertNotEqual(pairs(48.0), pairs(52.0))

    def test_alternative_override(self):
        # 强制在 t=48 用 high 接线，应得到与自然 t=52 相同的边对结构
        nat_low = cr.extract_level(self.sample, 48.0)
        forced = cr.extract_level(self.sample, 48.0, {"0_0": "high"})
        self.assertEqual(len(forced["segments"]), 2)
        pl = sorted(tuple(sorted((s["a"], s["b"]))) for s in nat_low["segments"])
        pf = sorted(tuple(sorted((s["a"], s["b"]))) for s in forced["segments"])
        self.assertNotEqual(pl, pf)


class TestShuangfengRings(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = load("shuangfeng")
        cls.res = cr.extract_contours(cls.sample, interval=5.0, origin=0.0)
        cls.by = {lv["level"]: lv for lv in cls.res["levels"]}

    def test_levels_include_transition(self):
        for t in (90.0, 95.0, 100.0, 125.0):
            self.assertIn(t, self.by)

    def test_merged_then_split(self):
        self.assertEqual(self.by[90.0]["closedCount"], 1)
        self.assertGreaterEqual(self.by[95.0]["closedCount"], 2)
        self.assertGreaterEqual(self.by[100.0]["closedCount"], 2)

    def test_west_peak_only_at_top(self):
        self.assertEqual(self.by[140.0]["closedCount"], 1)

    def test_major_levels(self):
        self.assertTrue(self.by[100.0]["major"])
        self.assertFalse(self.by[95.0]["major"])
        self.assertTrue(self.by[75.0]["major"])

    def test_no_internal_dangling(self):
        for lv in self.res["levels"]:
            self.assertEqual(lv["stats"]["internalDanglingEndpoints"], 0,
                             f"level {lv['level']}")

    def test_segment_coordinates_on_edges(self):
        # 任意线段端点都必须落在某条网格边上（坐标可由插值复算）
        s = self.sample
        for lv in self.res["levels"]:
            for seg in lv["segments"]:
                for x, y in ((seg["x1"], seg["y1"]), (seg["x2"], seg["y2"])):
                    on_grid = any(
                        abs(y - s["ys"][j]) < 1e-7 and
                        min(s["xs"]) - 1e-7 <= x <= max(s["xs"]) + 1e-7
                        for j in range(s["ny"])) or any(
                        abs(x - s["xs"][i]) < 1e-7 and
                        min(s["ys"]) - 1e-7 <= y <= max(s["ys"]) + 1e-7
                        for i in range(s["nx"]))
                    self.assertTrue(on_grid, f"endpoint {x},{y} not on grid edge")


class TestAnbuFloodAndProfile(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = load("anbu")

    def test_spill_thresholds(self):
        spill = cr.flood_spill(self.sample, self.sample["flood"]["seed"],
                               self.sample["flood"]["targets"])
        self.assertAlmostEqual(spill["branch_s"]["spillLevel"], 46.2, places=6)
        self.assertAlmostEqual(spill["branch_n"]["spillLevel"], 51.5, places=6)
        self.assertLess(spill["branch_s"]["spillLevel"],
                        spill["branch_n"]["spillLevel"])

    def test_water_48_reaches_south_only(self):
        f = cr.flood_at_level(self.sample, 48.0, self.sample["flood"]["seed"])
        wet = {f"{n[0]}_{n[1]}" for n in f["wet"]}
        self.assertIn("18_6", wet)
        self.assertNotIn("18_14", wet)

    def test_water_52_reaches_both(self):
        f = cr.flood_at_level(self.sample, 52.0, self.sample["flood"]["seed"])
        wet = {f"{n[0]}_{n[1]}" for n in f["wet"]}
        self.assertIn("18_6", wet)
        self.assertIn("18_14", wet)

    def test_profile_follows_saddle(self):
        # 纵断在鞍口节点 (12,10) 的采样值应等于格点 44.0
        p = self.sample["profileLine"]
        self.assertEqual(p["points"][7], [12.0, 10.0])
        self.assertAlmostEqual(self.sample["z"][10][12], 44.0, places=6)

    def test_basin_boundary_closed_polygon(self):
        b = self.sample["basinBoundary"]
        self.assertGreaterEqual(len(b), 8)
        # 盆地边界包围盆底节点 (5,10)（射线法）
        def inside(px, py, poly):
            hit = False
            n = len(poly)
            for k in range(n):
                x1, y1 = poly[k]
                x2, y2 = poly[(k + 1) % n]
                if (y1 > py) != (y2 > py):
                    xc = x1 + (py - y1) * (x2 - x1) / (y2 - y1)
                    if px < xc:
                        hit = not hit
            return hit
        self.assertTrue(inside(5.0, 10.0, b))

    def test_saddle_cell_is_ambiguous_at_45(self):
        i, j = self.sample["saddleCell"]
        topo = cr.cell_topology(self.sample, i, j, 45.0)
        self.assertTrue(topo["checkerboard"])
        self.assertIsNotNone(topo["saddle"])
        self.assertIn(topo["pairing"], ("low", "high"))


class TestLevelGeneration(unittest.TestCase):
    def test_levels_aligned(self):
        s = terrain.build_shuangfeng()
        lv = cr.levels_for(s, 5.0, 0.0)
        self.assertEqual(lv[0] % 5.0, 0.0)
        self.assertTrue(all(abs(v - round(v / 5) * 5) < 1e-9 for v in lv))

    def test_explicit_levels_sorted(self):
        s = terrain.build_diagonal_saddle()
        lv = cr.levels_for(s, explicit=[52.0, 48.0, 50.0])
        self.assertEqual(lv, [48.0, 50.0, 52.0])


class TestTinyZeroVertex(unittest.TestCase):
    """阈值恰好经过一个格点的最小格：零值按高侧归号后图应连通无内部断头。"""

    def test_center_zero_pattern(self):
        sample = {
            "id": "tiny_zero", "nx": 3, "ny": 3, "dx": 1.0, "dy": 1.0,
            "xs": [0.0, 1.0, 2.0], "ys": [0.0, 1.0, 2.0],
            "z": [[80.0, 30.0, 80.0],
                  [50.0, 50.0, 50.0],
                  [80.0, 30.0, 80.0]],
            "defaultInterval": 10.0, "majorEvery": 1, "levelOrigin": 50.0,
        }
        r = cr.extract_level(sample, 50.0)
        self.assertEqual(r["stats"]["internalDanglingEndpoints"], 0)
        keys = set()
        for s in r["segments"]:
            keys.add(s["a"])
            keys.add(s["b"])
        self.assertIn("n1_1", keys)


if __name__ == "__main__":
    unittest.main(verbosity=2)
