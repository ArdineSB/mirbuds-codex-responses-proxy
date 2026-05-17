$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$envFile = Join-Path $scriptDir ".env"
$stdoutLog = Join-Path $scriptDir "proxy.stdout.log"
$stderrLog = Join-Path $scriptDir "proxy.stderr.log"

if (Test-Path -LiteralPath $envFile) {
  Get-Content -LiteralPath $envFile | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#")) { return }
    $parts = $line -split "=", 2
    if ($parts.Count -ne 2) { return }
    $name = $parts[0].Trim()
    $value = $parts[1]
    if ($name -eq "CODEX_API_KEY" -and [string]::IsNullOrWhiteSpace($value)) {
      return
    }
    if (-not [string]::IsNullOrWhiteSpace($name)) {
      [Environment]::SetEnvironmentVariable($name, $value, "Process")
    }
  }
}

if ([string]::IsNullOrWhiteSpace($env:CODEX_API_KEY)) {
  throw "CODEX_API_KEY is empty. Fill it in .env or set it in the shell before starting the proxy."
}

Set-Location -LiteralPath $scriptDir
Start-Process -FilePath "C:\Program Files\nodejs\node.exe" `
  -ArgumentList ".\\server.mjs" `
  -WorkingDirectory $scriptDir `
  -RedirectStandardOutput $stdoutLog `
  -RedirectStandardError $stderrLog `
  -WindowStyle Hidden

Write-Output "Proxy launch requested"
