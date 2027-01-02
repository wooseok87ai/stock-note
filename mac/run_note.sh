#!/bin/bash
# 거래와 잔고를 내 구글 시트에 적는다. 처음에는 설정까지, 다음부터는 바로 보낸다. 뒤에 setup, auto-off를 붙일 수 있다.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOME_DIR="$HOME/StockData"
PY="$HOME_DIR/venv/bin/python"
APP="$HOME_DIR/app"
if [ ! -x "$PY" ]; then
  echo "먼저 시세 수집기의 run_mac.sh를 한 번 실행해 주세요."
  exit 1
fi
# 다운로드 폴더의 파일은 자동 실행 때 Mac이 막을 수 있어 StockData 안에 복사해 쓴다.
mkdir -p "$APP"
cp "$HERE/note_sync.py" "$HERE/past.py" "$APP/"
for f in "$HERE"/broker_*.py; do if [ -f "$f" ]; then cp "$f" "$APP/"; fi; done
cd "$HOME_DIR"
if [ $# -gt 0 ]; then exec "$PY" "$APP/note_sync.py" "$@"; fi
RESULT=0
if [ -f "$HOME_DIR/note.json" ]; then
  "$PY" "$APP/note_sync.py" run || RESULT=$?
else
  "$PY" "$APP/note_sync.py" setup || RESULT=$?
fi
if [ -f "$HOME_DIR/note.json" ] && [ ! -f "$HOME/Library/LaunchAgents/local.stockdata.note.plist" ]; then
  read -r -p "매일 저녁 모의투자가 끝나면 자동으로 보낼까요? (y/N) " ANSWER
  case "$ANSWER" in [yY]*) "$PY" "$APP/note_sync.py" auto-on ;; esac
fi
exit "$RESULT"
