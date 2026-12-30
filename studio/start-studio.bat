@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist "node_modules\" (
  echo [Ceres Studio] First run: installing dependencies...
  call npm install
  if errorlevel 1 (
    echo [Ceres Studio] npm install failed.
    pause
    exit /b 1
  )
)

if not exist "dist\index.html" (
  echo [Ceres Studio] First run: building frontend...
  call npm run build
  if errorlevel 1 (
    echo [Ceres Studio] Frontend build failed.
    pause
    exit /b 1
  )
)

node server/index.js --open
if errorlevel 1 pause
