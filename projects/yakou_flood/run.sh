#!/usr/bin/env bash
# 「垭口被淹」独立工程复查：引擎夹具断言 + 导出 runtime.json，
# 再由仓库根的 Python 跨实现脚本与独立参考实现逐段接边对照。
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$DIR/../.." && pwd)"

echo "== [1/2] 画布引擎（另一来源）夹具 =="
node "$DIR/fixture.js"

echo
echo "== [2/3] Python 独立参考实现逐段接边对照 =="
python3 "$ROOT/projects/crosscheck.py" "$DIR" yakou

echo
echo "== [3/3] 生效前原样跨来源补证（交接时刻留档） =="
python3 "$DIR/before_flood/handoff.py"

echo
echo "垭口被淹工程复查通过。图形入口: $DIR/index.html"
