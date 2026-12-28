#!/bin/bash
# SOXX 자동매매를 앱에 연결한다. 그냥 실행하면 연결하고 늘 돌게 한다. 뒤에 show, auto-off를 붙일 수 있다.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PY="$HOME/StockData/venv/bin/python"
APP="$HOME/StockData/app"
if [ ! -x "$PY" ]; then
  echo "먼저 시세 수집기의 run_mac.sh를 한 번 실행해 주세요."
  exit 1
fi
mkdir -p "$APP"
cp "$HERE/bot_link.py" "$APP/"
exec "$PY" "$APP/bot_link.py" "${1:-auto-on}"
