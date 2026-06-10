$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $root '.env'
$examplePath = Join-Path $root '.env.example'

if (-not (Test-Path $examplePath)) {
  throw ".env.example not found"
}

if (Test-Path $envPath) {
  Write-Output ".env already exists"
  exit 0
}

$tokenBytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try {
  $rng.GetBytes($tokenBytes)
} finally {
  $rng.Dispose()
}
$adminToken = [Convert]::ToBase64String($tokenBytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')

$content = Get-Content $examplePath -Raw
$content = $content -replace 'ADMIN_TOKEN=change-this-long-random-token', "ADMIN_TOKEN=$adminToken"
Set-Content -Path $envPath -Value $content -Encoding UTF8
Write-Output ".env created"
