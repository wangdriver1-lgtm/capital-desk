param([string]$SkcomDll = '', [string]$Python = '')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if ($SkcomDll) { $env:SKCOM_DLL = (Resolve-Path -LiteralPath $SkcomDll).Path }
if ($Python) { $env:CAPITAL_PYTHON = (Resolve-Path -LiteralPath $Python).Path }
if (-not $env:SKCOM_DLL -and -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.data\broker-config.json'))) {
    Write-Host 'Broker login needs registered SKCOM.dll. See README.md; public quotes remain available.' -ForegroundColor Yellow
}
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    Write-Host 'Please install Node.js 20 or newer, then run this script again.'
    exit 1
}
Write-Host 'Opening http://127.0.0.1:8787 - Press Ctrl+C to stop.'
Start-Process 'http://127.0.0.1:8787'
& $nodeCommand.Source server.mjs
