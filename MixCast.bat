@echo off
setlocal
cd /d "%~dp0"
title MixCast
echo.
echo   MixCast
echo.
if exist ".node\node.exe" set "PATH=%~dp0.node;%PATH%"
node -e "process.exit(+process.versions.node.split('.')[0]>=20?0:1)" >nul 2>nul
if not errorlevel 1 goto pasang
echo   Mengunduh Node.js dari nodejs.org, sekali saja...
powershell -NoProfile -ExecutionPolicy Bypass -File "server\get-node.ps1"
if errorlevel 1 goto gagal
set "PATH=%~dp0.node;%PATH%"
:pasang
if exist "node_modules\.mixcast-siap" goto jalan
echo   Memasang komponen, sekali saja. Bisa beberapa menit...
call npm install --no-audit --no-fund
if errorlevel 1 goto gagal
echo ok> "node_modules\.mixcast-siap"
:jalan
if not defined MIXCAST_NO_OPEN start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8787"
echo   Biarkan jendela ini terbuka selama memakai MixCast.
node server\index.js
if errorlevel 1 goto gagal
exit /b 0
:gagal
echo.
echo   MixCast tidak bisa dijalankan. Lihat pesan di atas.
if not defined MIXCAST_NO_OPEN pause
exit /b 1
