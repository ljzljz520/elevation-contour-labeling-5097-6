#!/usr/bin/env bash
# 一键复查：重新生成数据与浏览器资产 → 单元测试 → 独立跨实现核对 → 引擎冒烟
# 用法: ./run_checks.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
export PYTHONPATH="${ROOT}/src${PYTHONPATH:+:${PYTHONPATH}}"

echo "== [1/4] 由 src/terrain.py 重新生成高程格与 web/data 资产 =="
python3 src/terrain.py "$ROOT"

echo
echo "== [2/5] Python 独立参考实现单元测试（27 项 + 委托夹具 15 项） =="
python3 -m unittest discover -s src -p 'test_*.py' 2>&1 | tail -6

echo
echo "== [3/5] verify.py：14 项情景断言 + Python/JS 37 级逐段核对 + 重写浏览器数据 =="
python3 src/verify.py

echo
echo "== [4/5] Node 画布引擎冒烟 =="
node tools/smoke.js

echo
echo "== [5/5] 前端 app.js 语法检查 + DOM 桩交互冒烟 =="
node --check web/app.js
node tools/ui_smoke.js

echo
echo "== [委托] 两份独立工程：引擎夹具 + Python/JS 跨实现接边对照 + 工程 UI 冒烟 =="
node projects/yakou_flood/fixture.js
python3 projects/crosscheck.py projects/yakou_flood yakou
python3 projects/yakou_flood/before_flood/handoff.py
node projects/liangou_routing/fixture.js
python3 projects/crosscheck.py projects/liangou_routing liangou
node projects/ui_smoke.js

echo
echo "全部检查完成。复查报告: data/expected/review_report.json"
