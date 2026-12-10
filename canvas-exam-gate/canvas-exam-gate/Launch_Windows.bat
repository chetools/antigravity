@echo off
setlocal
cd /d "%~dp0"

echo.
echo ====================================================
echo   Canvas Exam Gate - Portable Local Exam Controller
echo ====================================================
echo.

set PY_CMD=
where py >nul 2>nul
if %ERRORLEVEL%==0 set PY_CMD=py -3
if not defined PY_CMD where python >nul 2>nul && set PY_CMD=python
if not defined PY_CMD goto :no_python

if exist ".venv\Scripts\python.exe" goto :check_deps
echo [1/2] Creating local Python environment in .venv ...
%PY_CMD% -m venv .venv
if errorlevel 1 goto :venv_fail

:check_deps
if exist ".venv\.deps_installed" goto :run_app
echo [2/2] Installing required packages - one-time setup...
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto :pip_fail
echo installed> ".venv\.deps_installed"

:run_app
echo Launching Canvas Exam Gate in Google Chrome...
".venv\Scripts\python.exe" exam_cli.py serve --browser chrome
echo.
echo Server stopped.
pause
exit /b 0

:no_python
echo [ERROR] Python 3 was not found on this computer.
echo Install Python 3.10+ from https://www.python.org/downloads/
pause
exit /b 1

:venv_fail
echo [ERROR] Could not create virtual environment.
pause
exit /b 1

:pip_fail
echo [ERROR] Package installation failed. Check your internet connection.
pause
exit /b 1
