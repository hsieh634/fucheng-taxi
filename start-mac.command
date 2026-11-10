#!/bin/bash
cd "$(dirname "$0")" || exit 1

if ! docker version >/dev/null 2>&1; then
  echo
  echo "找不到 Docker。請先安裝並打開 Docker Desktop，等它顯示 Engine running，再重新執行這個檔案。"
  read -r -p "按 Enter 關閉"
  exit 1
fi

echo
echo "正在啟動府城派車。第一次要下載和建置，大約 3 到 10 分鐘，請不要關掉這個視窗..."
echo
if ! docker compose -f docker-compose.local.yml up -d --build; then
  echo "啟動失敗。請把上面的訊息截圖給負責的工程師或 Claude。"
  read -r -p "按 Enter 關閉"
  exit 1
fi

echo "等待系統準備好..."
for _ in $(seq 1 60); do
  if curl -s http://localhost:3000/api/health >/dev/null 2>&1; then
    IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null)
    echo
    echo "=============================================="
    echo " 府城派車已經啟動！"
    echo
    echo " 這台電腦：http://localhost:3000"
    echo " 後台帳號 admin，密碼 admin-123456"
    echo
    [ -n "$IP" ] && echo " 同一個 Wi-Fi 的手機請開：http://$IP:3000"
    echo "=============================================="
    open http://localhost:3000
    read -r -p "按 Enter 關閉這個視窗（系統會繼續執行）"
    exit 0
  fi
  sleep 3
done
echo "系統太久沒有回應。請執行 docker compose -f docker-compose.local.yml logs app 查看原因。"
read -r -p "按 Enter 關閉"
exit 1
