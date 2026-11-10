@echo off
chcp 65001 >nul
cd /d "%~dp0"
docker compose -f docker-compose.local.yml stop
echo.
echo 府城派車已停止。資料都還在，下次執行 start-windows.bat 會接著用。
pause
