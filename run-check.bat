@echo off
chcp 65001 >nul
cd /d "%~dp0"

rem 优先使用 PATH 中的 node；找不到时回退到本机 DSH 内置运行时。
rem 在别的机器上使用时，请安装 Node.js 18+ 并确保 node 在 PATH 中。
set "NODE=node"
where node >nul 2>nul
if errorlevel 1 set "NODE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"

if not exist "%NODE%" (
  echo 未找到 Node.js，请先安装：https://nodejs.org/
  pause
  exit /b 1
)

echo ===== %date% %time% =====>> link-check.log
"%NODE%" "%~dp0check-links.mjs" >> link-check.log 2>&1
if errorlevel 1 echo [%date% %time%] 有链接失效，详见上面日志>> link-check.log
