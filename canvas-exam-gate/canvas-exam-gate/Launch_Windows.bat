@echo off
setlocal
cd /d "%~dp0"

echo.
echo ====================================================
echo   Canvas Exam Gate — Portable Local Exam Controller
echo ====================================================
echo.

REM Prefer Python Launcher (py -3) or python on PATH
where py >nul 2>nul
if %ERRORLEVEL%==0 (
    set "PY_CMD=py -3"
) else (
    where python >nul 2>nul
    if %ERRORLEVEL%==0 (
        set "PY_CMD=python"
    ) else (
        echo [ERROR] Python 3 was not found on this computer.
        echo Install Python 3.10+ from https://www.python.org/downloads/
        echo (Check "Add Python to PATH" during installation.)
        pause
        exit /b 1
    )
)

REM Create a local portable virtual environment on first run
if not exist ".venv\Scripts\python.exe" (
    echo [1/2] Setting up local Python environment in .venv ...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Could not create virtual environment.
        pause
        exit /b 1
    )
)

if not exist ".venv\.deps_installed" (
    echo [2/2] Installing required packages (one-time setup)...
    ".venv\Scripts\python.exe" -m pip install --upgrade pip --quiet
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Package installation failed. Check internet connection.
        pause
        exit /b 1
    )
    echo installed > ".venv\.deps_installed"
)

echo Launching Canvas Exam Gate in your web browser...
".venv\Scripts\python.exe" exam_cli.py serve
pause
