"""委托夹具：「垭口被淹」与「水从另沟流走」的可复算断言（python3 -m unittest，仅标准库）。

夹具的职责是抓住“错件”：
  - 若有人把两垭口的接线/门槛接反、或把低垭口误当成可回程，下列断言会失败；
  - 若“水从另沟流走”的支沟门槛或 W=48 的连通判断被改动，同样失败。
运行: PYTHONPATH=src python3 -m unittest discover -s src -p 'test_commission.py' -v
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
    return {s["id"]: s for s in terrain.commission_samples()}[sid]


def node_key(i, j):
    return f"{i}_{j}"


def route_usable(sample, node_path, water_level, seed):
    """步行者回程可用：路径上没有任何节点与潮池连通被漫（真实可选线路）。

    判定基于给定水位的连通淹没集合，而非单节点高程——
    家园本身 48<50，但被高垭口干燥廊道隔开，仍算可立足的干地。
    """
    flooded = {f"{n[0]}_{n[1]}"
               for n in cr.flood_at_level(sample, water_level, seed)["wet"]}
    return all(node_key(i, j) not in flooded for i, j in node_path)


# 家园 (6,11) 经高垭口 (6,9) 绕西峰返回的步行环：全程不与潮池连通，W=50 回程可用
HIGH_RETURN = [(6, 11), (6, 10), (6, 9), (5, 9), (4, 9), (3, 9),
               (3, 10), (3, 11), (4, 11), (5, 11), (6, 11)]
# 试图经南（低）垭口 (6,3) 的回程：必经被 W=50 漫掉的唯一连路，回程被切断
LOW_RETURN = [(6, 11), (6, 10), (6, 9), (6, 8), (6, 7), (6, 6),
              (6, 5), (6, 4), (6, 3)]


class TestYakouPassFlood(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = load("yakou")
        cls.s = cls.sample
        cls.f = cls.s["flood"]
        cls.W = cls.s["scenario"]["waterLevel"]  # 50.0

    # ---- 纸样基本事实：两峰等高、两垭口一低一高 ----
    def test_two_peaks_equal_height(self):
        pw, pe = self.s["scenario"]["equalPeaks"]
        self.assertAlmostEqual(self.s["z"][pw[1]][pw[0]], 100.0, places=6)
        self.assertAlmostEqual(self.s["z"][pe[1]][pe[0]], 100.0, places=6)
        self.assertEqual(self.s["z"][pw[1]][pw[0]],
                         self.s["z"][pe[1]][pe[0]])

    def test_two_saddles_ordered(self):
        ls, hs = self.s["scenario"]["lowSaddle"], self.s["scenario"]["highSaddle"]
        self.assertAlmostEqual(self.s["z"][ls[1]][ls[0]], 44.0, places=6)
        self.assertAlmostEqual(self.s["z"][hs[1]][hs[0]], 54.0, places=6)
        self.assertLess(self.s["z"][ls[1]][ls[0]],
                        self.s["z"][hs[1]][hs[0]])

    # ---- min-max 溢流门槛（错接两垭口会在这里被抓到）----
    def test_spill_thresholds(self):
        spill = cr.flood_spill(self.s, self.f["seed"], self.f["targets"])
        exp = self.f["expectedSpill"]
        for name, want in exp.items():
            self.assertAlmostEqual(spill[name]["spillLevel"], want, places=6,
                                   msg=f"{name} 溢流门槛")
        self.assertLess(spill["saddle_s"]["spillLevel"],
                        spill["saddle_n"]["spillLevel"])

    # ---- W=50：低垭口与中央唯一连路被漫，高垭口不漫 ----
    def test_w50_inundates_low_saddle_and_corridor(self):
        wet = {f"{n[0]}_{n[1]}"
               for n in cr.flood_at_level(self.s, self.W, self.f["seed"])["wet"]}
        self.assertIn(node_key(*self.s["scenario"]["lowSaddle"]), wet)
        for i, j in self.s["scenario"]["cutCorridor"]:
            self.assertIn(node_key(i, j), wet,
                          f"唯一连路节点 ({i},{j}) 应在 W=50 被漫")

    def test_w50_high_saddle_stays_dry(self):
        wet = {f"{n[0]}_{n[1]}"
               for n in cr.flood_at_level(self.s, self.W, self.f["seed"])["wet"]}
        self.assertNotIn(node_key(*self.s["scenario"]["highSaddle"]), wet)
        self.assertNotIn(node_key(*self.s["scenario"]["home"]), wet)

    # ---- 推荐最高点不保回程：两峰 100 最高，但回家取决于垭口 ----
    def test_highest_peak_does_not_guarantee_return(self):
        peak = max((self.s["z"][j][i], i, j)
                   for j in range(self.s["ny"]) for i in range(self.s["nx"]))
        self.assertAlmostEqual(peak[0], 100.0, places=6)
        # 经低垭口的回程被 W=50 切断；即使两峰是最高点也救不回这条回程
        self.assertFalse(route_usable(self.s, LOW_RETURN, self.W, self.f["seed"]))
        self.assertTrue(route_usable(self.s, HIGH_RETURN, self.W, self.f["seed"]))

    def test_cut_corridor_is_unique_low_link(self):
        # 廊道 (6,4)/(6,5) 是潮盆通往低垭口的唯一 4 邻接低路：
        # 其东西邻居在 W=50 下都必须是干的（绕不过去）。
        z = self.s["z"]
        for i, j in self.s["scenario"]["cutCorridor"]:
            for di, dj in ((1, 0), (-1, 0)):
                ni, nj = i + di, j + dj
                self.assertGreater(z[nj][ni], self.W,
                                   f"廊道旁节点 ({ni},{nj}) 必须高于水位，唯一连路才成立")

    # ---- 人工剖面：两条环次序相反，且都真实经过两垭口 ----
    def test_profile_lines_cross_saddles_in_opposite_order(self):
        pls = self.s["profileLines"]
        self.assertEqual(len(pls), 2)

        def first_saddle_order(points):
            seen = []
            for x, y in points:
                if [x, y] == [6.0, 3.0] and "low" not in seen:
                    seen.append("low")
                elif [x, y] == [6.0, 9.0] and "high" not in seen:
                    seen.append("high")
            return seen
        orders = [first_saddle_order(p["points"]) for p in pls]
        self.assertIn(["high", "low"], orders)   # 环甲：先北（高）后南（低）
        self.assertIn(["low", "high"], orders)   # 环乙：先南（低）后北（高）
        # 每条环都同时经过两个垭口
        for o in orders:
            self.assertEqual(set(o), {"low", "high"})

    # ---- 逐级等高线在新格上无内部断头（接边正确）----
    def test_no_internal_dangling(self):
        res = cr.extract_contours(self.s, interval=self.s["defaultInterval"],
                                  origin=self.s["levelOrigin"])
        for lv in res["levels"]:
            self.assertEqual(lv["stats"]["internalDanglingEndpoints"], 0,
                             f"level {lv['level']}")

    # ---- 水位抬到 56 以上，高垭口也被漫，两条回程全断 ----
    def test_w56_cuts_both_returns(self):
        wet = {f"{n[0]}_{n[1]}"
               for n in cr.flood_at_level(self.s, 56.5, self.f["seed"])["wet"]}
        self.assertIn(node_key(*self.s["scenario"]["highSaddle"]), wet)
        self.assertFalse(route_usable(self.s, HIGH_RETURN, 56.5, self.f["seed"]))
        self.assertFalse(route_usable(self.s, LOW_RETURN, 56.5, self.f["seed"]))


class TestLiangouRouting(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = load("liangou")
        cls.s = cls.sample
        cls.f = cls.s["flood"]
        cls.W = cls.s["scenario"]["waterLevel"]  # 48.0

    def test_sill_order_south_lower_than_north(self):
        spill = cr.flood_spill(self.s, self.f["seed"], self.f["targets"])
        self.assertAlmostEqual(spill["branch_s"]["spillLevel"], 46.2, places=6)
        self.assertAlmostEqual(spill["branch_n"]["spillLevel"], 51.5, places=6)
        self.assertLess(spill["branch_s"]["spillLevel"],
                        spill["branch_n"]["spillLevel"])

    def test_w48_water_escapes_south_gully_only(self):
        # “水从另沟流走”当时能支持的判断：W=48 只漫南支沟，北支沟仍封闭
        wet = {f"{n[0]}_{n[1]}"
               for n in cr.flood_at_level(self.s, self.W, self.f["seed"])["wet"]}
        self.assertIn("18_6", wet)    # 南支沟
        self.assertNotIn("18_14", wet)  # 北支沟

    def test_w52_reaches_both_gullies(self):
        wet = {f"{n[0]}_{n[1]}"
               for n in cr.flood_at_level(self.s, 52.0, self.f["seed"])["wet"]}
        self.assertIn("18_6", wet)
        self.assertIn("18_14", wet)

    def test_scenario_judgement_record(self):
        self.assertEqual(self.s["scenario"]["judgement"],
                         "water_escapes_south_gully_only")
        self.assertTrue(self.s["scenario"]["routing"]["branch_s"]["reachedAt48"])
        self.assertFalse(self.s["scenario"]["routing"]["branch_n"]["reachedAt48"])

    def test_no_internal_dangling(self):
        res = cr.extract_contours(self.s, interval=self.s["defaultInterval"],
                                  origin=self.s.get("levelOrigin", 0.0))
        for lv in res["levels"]:
            self.assertEqual(lv["stats"]["internalDanglingEndpoints"], 0,
                             f"level {lv['level']}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
