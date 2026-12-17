@echo off
setlocal
cd /d "%~dp0"
set "nodeExe=node.exe"
where node.exe >nul 2>&1 && goto ready
set "nodeExe=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%nodeExe%" goto missingNode
:ready
if defined CAPITAL_PYTHON goto launch
if exist ".data\broker-config.json" goto launch
set "venvPython=.data\python-env\Scripts\python.exe"
if exist "%venvPython%" goto checkPackage
choice /t 10 /d N /m "Set up Python and comtypes for Capital COM login (N for public quotes)"
if errorlevel 2 goto launch
py -3 -m venv .data\python-env || python -m venv .data\python-env || goto missingPython
:checkPackage
set "CAPITAL_PYTHON=%CD%\%venvPython%"
"%CAPITAL_PYTHON%" -c "import comtypes" 2>nul && goto launch
"%CAPITAL_PYTHON%" -m pip install -r requirements.txt || goto missingPython
:launch
echo Starting Capital Desk. Keep this window open while using the website.
"%nodeExe%" server.mjs --open
if errorlevel 1 pause
exit /b
:missingNode
echo Install Node.js 20 or newer from https://nodejs.org/ and run start.cmd again.
pause
exit /b 1
:missingPython
echo Check Python 3 and comtypes. Python must match the registered SKCOM architecture.
pause
goto launch
