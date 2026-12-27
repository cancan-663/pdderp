@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist "backend\node_modules" (
  echo [1/3] 首次启动，正在安装后端依赖...
  call npm --prefix backend install
)
if not exist "frontend\node_modules" (
  echo [2/3] 首次启动，正在安装前端依赖...
  call npm --prefix frontend install
)
if not exist "backend\dist\index.js" (
  echo [3/3] 正在构建后端与前端...
  call npm run build
) else if not exist "frontend\dist\index.html" (
  echo [3/3] 正在构建前端界面...
  call npm run build:frontend
)

echo ====================================================
echo   手机壳店仓合一仓储 ERP 正在启动...
echo   访问地址: http://localhost:3001
echo   默认管理员: admin / 123456
echo ====================================================
start "" http://localhost:3001
node backend/dist/index.js
pause
