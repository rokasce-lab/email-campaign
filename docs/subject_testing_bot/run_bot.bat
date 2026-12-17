@echo off
title Braze Subject Testing Bot
cd /d "%~dp0"

echo ==========================================
echo   Starting Braze Subject Testing Bot...
echo ==========================================
echo.

:: Check if uv is installed
where uv >nul 2>nul
if %errorlevel% equ 0 (
    echo ⚡ Running with uv...
    uv run braze_send_simple.py
    goto end
)

:: Check if python is available
where python >nul 2>nul
if %errorlevel% equ 0 (
    python -c "import requests" >nul 2>nul
    if %errorlevel% neq 0 (
        echo 📦 'requests' library not found. Attempting to install...
        python -m pip install requests
    )
    python braze_send_simple.py
    goto end
)

:: Check if py launcher is available
where py >nul 2>nul
if %errorlevel% equ 0 (
    py -c "import requests" >nul 2>nul
    if %errorlevel% neq 0 (
        echo 📦 'requests' library not found. Attempting to install...
        py -m pip install requests
    )
    py braze_send_simple.py
    goto end
)

echo ❌ Error: Python or uv is not installed or not in your PATH.
echo Please install Python from https://www.python.org/downloads/
echo Make sure to check "Add Python to PATH" during installation.
echo.
pause

:end
if %errorlevel% neq 0 (
    echo.
    echo Script exited with an error.
    pause
)
