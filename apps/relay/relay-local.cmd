@echo off
setlocal
set "ROOT=%~dp0..\.."
cd /d "%ROOT%"
if "%RELAY_HOST_KEY%"=="" set "RELAY_HOST_KEY=dev-relay-key"
if "%RELAY_HOST%"=="" set "RELAY_HOST=127.0.0.1"
if "%RELAY_PORT%"=="" set "RELAY_PORT=8787"
echo Starting Sigma Plus relay...
echo   url:  ws://127.0.0.1:%RELAY_PORT%
echo   key:  %RELAY_HOST_KEY%
echo.
echo Configure the remote-access plugin with:
echo   relayUrl = ws://127.0.0.1:%RELAY_PORT%
echo   hostKey  = %RELAY_HOST_KEY%
echo.
node --import tsx apps\relay\src\cli.ts
pause
