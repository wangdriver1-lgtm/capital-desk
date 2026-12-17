param([string]$SkcomDll = '', [string]$Python = '')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if ($SkcomDll) { $env:SKCOM_DLL = (Resolve-Path -LiteralPath $SkcomDll).Path }
if ($Python) { $env:CAPITAL_PYTHON = (Resolve-Path -LiteralPath $Python).Path }
$localPython = Join-Path $PSScriptRoot '.data\python-env\Scripts\python.exe'
if (-not $env:CAPITAL_PYTHON -and (Test-Path -LiteralPath $localPython) -and -not (Test-Path -LiteralPath '.data\broker-config.json')) {
    $env:CAPITAL_PYTHON = $localPython
}
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    $nodeCommand = Get-Command "$env:USERPROFILE\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" -ErrorAction SilentlyContinue
}
if (-not $nodeCommand) {
    Write-Host 'Please install Node.js 20 or newer, then run this script again.'
    exit 1
}
Write-Host 'Starting Capital Desk - Press Ctrl+C to stop.'
& $nodeCommand.Source server.mjs --open
