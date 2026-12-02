@echo off
cd /d "%~dp0"
echo Starting OmniGrowth AI with HTTPS...
echo.
echo   Backend : 127.0.0.1:8789 (internal only)
echo   Public  : https://localhost:443
echo.
echo If port 443 is occupied, close it first (IIS / Skype often use it),
echo or run with custom ports:
echo   set HTTPS_PORT=8443 ^&^& set HTTP_PORT=8080 ^&^& node scripts\start-all.js
echo.
node scripts\start-all.js
pause
