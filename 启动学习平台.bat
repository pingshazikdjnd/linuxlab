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
    echo [错误] 未检测到 Node.js，请先安装 Node.js (建议 LTS 版本)。
    echo 官方下载地址: https://nodejs.org/
    echo.
    pause
    exit /b 1
)

where pnpm >nul 2>nul
if %errorlevel% neq 0 (
    echo [错误] 未检测到 pnpm，可运行 "corepack enable" 或 "npm install -g pnpm" 安装。
    echo.
    pause
    exit /b 1
)

if not exist "node_modules\" (
    echo [提示] 首次运行，正在安装依赖，请稍候...
    call pnpm install
    if errorlevel 1 (
        echo [错误] 依赖安装失败，请检查网络或代理设置。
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

pause
