@echo off
setlocal
set "ROOT=%~dp0..\..\.."
if not exist "%ROOT%\profiles\base.json" set "ROOT=%~dp0..\..\..\.."
cd /d "%ROOT%"
set "SIGMA_PLUS_HOME=%ROOT%\.sigma-plus"
rem Remove the next three lines to use the model currently selected in Plus.
set "SIGMA_REMOTE_PROVIDER=mock"
set "SIGMA_REMOTE_MODEL=mock-1"
set "SIGMA_REMOTE_REASONING=off"
echo Connecting to Sigma Plus remote gateway...
echo.
node --import tsx "%~dp0client.ts"
echo.
pause
