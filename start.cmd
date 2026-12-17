@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1 || goto missingNode
if defined CAPITAL_PYTHON goto launch
if exist ".data\broker-config.json" goto launch
set "venvPython=.data\python-env\Scripts\python.exe"
if exist "%venvPython%" goto checkPackage
choice /m "Set up Python and comtypes for Capital COM login"
if errorlevel 2 goto launch
py -3 -m venv .data\python-env || python -m venv .data\python-env || goto missingPython
:checkPackage
set "CAPITAL_PYTHON=%CD%\%venvPython%"
"%CAPITAL_PYTHON%" -c "import comtypes" 2>nul && goto launch
"%CAPITAL_PYTHON%" -m pip install -r requirements.txt || goto missingPython
:launch
echo Keep this window open. Open http://127.0.0.1:8787/login
start "" "http://127.0.0.1:8787/login"
node server.mjs
pause
exit /b
:missingNode
echo Install Node.js 20 or newer from https://nodejs.org/ and run start.cmd again.
pause
exit /b 1
:missingPython
echo Check Python 3 and comtypes. Python must match the registered SKCOM architecture.
pause
goto launch
