#!/bin/bash
cd "$(dirname "$0")" || exit 1
docker compose -f docker-compose.local.yml stop
echo
echo "府城派車已停止。資料都還在，下次執行 start-mac.command 會接著用。"
read -r -p "按 Enter 關閉"
