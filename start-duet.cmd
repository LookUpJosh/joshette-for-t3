@echo off
title Duet for T3
cd /d "%~dp0"
echo Starting Duet for T3 (Local + LAN + Tailscale)...
echo.
start "" "http://127.0.0.1:4310"
node dist\server\index.js --lan
pause
