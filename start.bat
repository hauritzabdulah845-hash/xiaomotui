@echo off
cd /d "%~dp0"
echo Starting OmniGrowth AI...
ping -n 2 127.0.0.1 >nul
start "" http://127.0.0.1:8787
node server.js
pause
