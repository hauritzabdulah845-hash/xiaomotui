@echo off
cd /d "%~dp0"
echo Running OmniGrowth backup...
node scripts\backup.js %*
echo.
pause
