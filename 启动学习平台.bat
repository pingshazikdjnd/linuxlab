@echo off
chcp 65001 >nul
title LinuxLab · Linux 命令行实战工作台

echo ===================================================
echo         LinuxLab · Linux 命令行实战工作台
echo ===================================================
echo.

cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [错误] 未检测到 Node.js，请先安装 Node.js（建议 Node.js 22.15 LTS 及以上版本）。
    echo 官方下载地址: https://nodejs.org/
    echo.
    pause
    exit /b 1
)

where pnpm >nul 2>nul
if %errorlevel% neq 0 (
    echo [错误] 未检测到 pnpm，可先运行 "npm install -g pnpm" 或 "corepack enable" 安装。
    echo.
    pause
    exit /b 1
)

if not exist "node_modules\.bin\vite.cmd" (
    echo [提示] 首次运行或依赖未完整安装，正在安装依赖，请稍候...
    call pnpm install
    if errorlevel 1 (
        echo [错误] 依赖安装失败，请检查网络或代理设置。
        pause
        exit /b 1
    )
)

set "NEED_V86_PREPARE=0"
if not exist "public\v86\v86.wasm" set "NEED_V86_PREPARE=1"
if not exist "public\v86\seabios.bin" set "NEED_V86_PREPARE=1"
if not exist "public\v86\vgabios.bin" set "NEED_V86_PREPARE=1"
if "%NEED_V86_PREPARE%"=="1" (
    echo [提示] 检测到 public\v86 缺少虚拟机运行时资源，正在自动准备...
    call pnpm run prepare:v86
    if errorlevel 1 (
        echo.
        echo [错误] 虚拟机运行时资源准备失败，请检查网络或按提示手动补齐 public\v86 资源后重试。
        pause
        exit /b 1
    )
)

echo [提示] 正在启动 LinuxLab 本地虚拟化实战引擎，并由 Vite 自动打开浏览器...
echo.
echo ===================================================
echo  服务运行期间请勿关闭本窗口，按 Ctrl+C 可停止服务。
echo ===================================================
echo.

call pnpm run dev -- --open
if errorlevel 1 (
    echo.
    echo [错误] 本地服务异常退出，请确认 Node.js 版本 ^>= 22.15 并检查上方报错信息。
)

pause
