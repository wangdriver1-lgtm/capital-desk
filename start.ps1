param([string]$SkcomDll = '', [string]$Python = '')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if ($SkcomDll) { $env:SKCOM_DLL = (Resolve-Path -LiteralPath $SkcomDll).Path }
if ($Python) { $env:CAPITAL_PYTHON = (Resolve-Path -LiteralPath $Python).Path }
$localPython = Join-Path $PSScriptRoot '.data\python-env\Scripts\python.exe'
if (-not $env:CAPITAL_PYTHON -and (Test-Path -LiteralPath $localPython) -and -not (Test-Path -LiteralPath '.data\broker-config.json')) {
    $env:CAPITAL_PYTHON = $localPython
}
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    Write-Host 'Please install Node.js 20 or newer, then run this script again.'
    exit 1
}
Write-Host 'Opening http://127.0.0.1:8787 - Press Ctrl+C to stop.'
Start-Process 'http://127.0.0.1:8787'
& $nodeCommand.Source server.mjs
