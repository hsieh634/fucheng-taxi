@echo off
chcp 65001 >nul
cd /d "%~dp0"

docker version >nul 2>&1
if errorlevel 1 (
  echo.
  echo 找不到 Docker。請先安裝並打開 Docker Desktop，等它左下角顯示 Engine running，再重新執行這個檔案。
  echo.
  pause
  exit /b 1
)

echo.
echo 正在啟動府城派車。第一次要下載和建置，大約 3 到 10 分鐘，請不要關掉這個視窗...
echo.
docker compose -f docker-compose.local.yml up -d --build
if errorlevel 1 (
  echo.
  echo 啟動失敗。請把上面的訊息截圖給負責的工程師或 Claude。
  pause
  exit /b 1
)

echo 等待系統準備好...
set /a tries=0
:wait
timeout /t 3 /nobreak >nul
curl -s http://localhost:3000/api/health >nul 2>&1 && goto ready
set /a tries+=1
if %tries% lss 60 goto wait
echo 系統太久沒有回應。請執行「docker compose -f docker-compose.local.yml logs app」查看原因。
pause
exit /b 1

:ready
echo.
echo ==============================================
echo  府城派車已經啟動！
echo.
echo  這台電腦：http://localhost:3000
echo  後台帳號 admin，密碼 admin-123456
echo.
echo  同一個 Wi-Fi 的手機，用下面的 IPv4 位址開啟，例如 http://192.168.1.23:3000
ipconfig | findstr /c:"IPv4"
echo ==============================================
echo.
start http://localhost:3000
pause
