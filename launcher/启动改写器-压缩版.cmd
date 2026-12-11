@echo off
chcp 65001 >nul
setlocal
set "SCRIPT_DIR=%~dp0"
if not exist "%SCRIPT_DIR%launch-rewriter.ps1" (
  echo [ERROR] 找不到 launch-rewriter.ps1，请确认 launcher 目录完整。
  pause
  exit /b 1
)
echo [INFO] 启动改写器（压缩版 Q4_K_M，端口 8181）...
powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%launch-rewriter.ps1" %*
set "RC=%ERRORLEVEL%"
echo %* | findstr /i "CheckOnly" >nul
if errorlevel 1 (
  echo.
  echo 服务已停止，按任意键关闭窗口...
  pause >nul
)
exit /b %RC%
