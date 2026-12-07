#!/usr/bin/env bash
# 「水从另沟流走」独立工程复查：引擎夹具断言 + 导出 runtime.json，
# 再由仓库根的 Python 跨实现脚本与独立参考实现逐段接边对照。
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$DIR/../.." && pwd)"

echo "== [1/2] 画布引擎（另一来源）夹具 =="
node "$DIR/fixture.js"

echo
echo "== [2/2] Python 独立参考实现逐段接边对照 =="
python3 "$ROOT/projects/crosscheck.py" "$DIR" liangou

echo
echo "水从另沟流走工程复查通过。图形入口: $DIR/index.html"
