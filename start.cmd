@echo off
rem Sigma Plus 一键启动：构建桌面壳并打开窗口（日志留在本窗口）
setlocal
cd /d "%~dp0"
call npm run desktop
if errorlevel 1 pause
