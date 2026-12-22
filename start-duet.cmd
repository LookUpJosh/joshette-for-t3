@echo off
title Joshette for T3
cd /d "%~dp0"
echo Starting Joshette for T3 (Loopback-only — secure default)...
echo Tip: For phone access, run "tailscale serve --bg 4310" instead of exposing LAN ports.
echo.
start "" "http://127.0.0.1:4310"
node dist\server\index.js
pause
