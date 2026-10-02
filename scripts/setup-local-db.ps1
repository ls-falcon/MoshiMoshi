<#
.SYNOPSIS
  Prepares a local MoshiMoshi development database and environment files.

.DESCRIPTION
  Idempotent bootstrap for a fresh checkout:

    1. Creates the repository-root `.env` (docker-compose variables) and
       `apps/api/.env` (application config) from their `.env.example` templates.
       Existing files are never overwritten unless -Force is supplied; instead,
       any key present in the template but missing from the existing file is
       appended, so an old checkout gains new settings without losing values.
    2. Generates a strong JWT_SECRET in `apps/api/.env` when it is empty. The
       value is never printed.
    3. With -UseDocker, starts the compose `postgres` service and waits for its
       healthcheck to pass.
    4. Applies Prisma migrations and regenerates the Prisma client.

  With -SkipDatabase only the environment files are prepared.

  Scope note: `.env` belongs next to the app, not at the repository root.
  `pnpm --filter @moshimoshi/api` runs with cwd = apps/api, which is where
  ConfigModule and the Prisma CLI resolve `.env`. The root `.env` exists solely
  for `docker compose` interpolation (AGENTS.md 4, apps/api/.env.example).

.PARAMETER Force
  Overwrite existing `.env` files and rotate JWT_SECRET.

.PARAMETER SkipDatabase
  Only create the environment files; do not start Docker or run migrations.

.PARAMETER UseDocker
  Start the compose `postgres` service (`docker compose up -d postgres`) and wait
  for it to report healthy before migrating. Omit it when a native PostgreSQL 16
  install (or an already-running container) listens on the DATABASE_URL in
  apps/api/.env.

.PARAMETER TimeoutSeconds
  How long to wait for the Postgres healthcheck when -UseDocker is used.
  Defaults to 90.

.EXAMPLE
  ./scripts/setup-local-db.ps1 -UseDocker

.EXAMPLE
  ./scripts/setup-local-db.ps1 -SkipDatabase
#>
[CmdletBinding()]
param(
  [switch]$Force,

  [switch]$SkipDatabase,

  [switch]$UseDocker,

  [int]$TimeoutSeconds = 90
)

Set-StrictMode -Version Latest

$repoRoot = Split-Path -Parent $PSScriptRoot
$rootExample = Join-Path $repoRoot '.env.example'
$rootEnv = Join-Path $repoRoot '.env'
$apiExample = Join-Path $repoRoot 'apps\api\.env.example'
$apiEnv = Join-Path $repoRoot 'apps\api\.env'
$composeFile = Join-Path $repoRoot 'docker-compose.yml'

function Write-Info([string]$Message) { Write-Host "[info] $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "[ ok ] $Message" -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host "[warn] $Message" -ForegroundColor Yellow }
function Write-Fail([string]$Message) { Write-Host "[fail] $Message" -ForegroundColor Red }
function Stop-Setup([string]$Message) { Write-Fail $Message; exit 1 }

function New-Base64UrlSecret([int]$ByteCount = 48) {
  $bytes = New-Object byte[] $ByteCount
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }
  return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Merge-EnvKeys([string]$Example, [string]$Target) {
  $existing = @{}
  foreach ($line in [System.IO.File]::ReadAllLines($Target)) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=') {
      $existing[$matches[1]] = $true
    }
  }

  $missing = @()
  foreach ($line in [System.IO.File]::ReadAllLines($Example)) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=') {
      $key = $matches[1]
      if (-not $existing.ContainsKey($key)) {
        $missing += $line
        $existing[$key] = $true
      }
    }
  }

  if ($missing.Count -eq 0) { return 0 }

  $text = [System.IO.File]::ReadAllText($Target)
  if (-not $text.EndsWith("`n")) { $text += "`n" }
  $text += "`n" + ($missing -join "`n") + "`n"
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Target, $text, $utf8NoBom)
  return $missing.Count
}

function Initialize-EnvFile([string]$Example, [string]$Target) {
  if (-not (Test-Path -LiteralPath $Example)) {
    Stop-Setup "Template not found: $Example"
  }

  if (Test-Path -LiteralPath $Target) {
    if ($Force) {
      Copy-Item -LiteralPath $Example -Destination $Target -Force -ErrorAction Stop
      Write-Ok "Reset $Target from its template."
      return
    }

    Write-Info "Keeping existing $Target."
    $added = Merge-EnvKeys -Example $Example -Target $Target
    if ($added -gt 0) {
      Write-Ok "Added $added missing key(s) to $Target from the template."
    }
    return
  }

  Copy-Item -LiteralPath $Example -Destination $Target -Force -ErrorAction Stop
  Write-Ok "Wrote $Target."
}

function Set-EnvJwtSecret([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) {
    Stop-Setup "Cannot set JWT_SECRET: $Path does not exist."
  }

  $pattern = '(?m)^JWT_SECRET="(?<value>[^"]*)"[ \t]*\r?$'
  $content = [System.IO.File]::ReadAllText($Path)
  $match = [regex]::Match($content, $pattern)

  if (-not $match.Success) {
    Write-Warn "No JWT_SECRET line found in $Path; skipping generation."
    return
  }

  if (-not [string]::IsNullOrWhiteSpace($match.Groups['value'].Value) -and -not $Force) {
    Write-Info 'JWT_SECRET already set; leaving it untouched (use -Force to rotate).'
    return
  }

  $secret = New-Base64UrlSecret
  $updated = [regex]::Replace($content, $pattern, 'JWT_SECRET="' + $secret + '"')
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $updated, $utf8NoBom)
  Write-Ok 'Generated a new JWT_SECRET.'
}

function Wait-ForPostgres([int]$Timeout) {
  $container = 'moshimoshi-postgres'
  $deadline = (Get-Date).AddSeconds($Timeout)
  Write-Info "Waiting for $container to become healthy (up to ${Timeout}s)..."

  while ((Get-Date) -lt $deadline) {
    $status = (& docker inspect --format '{{.State.Health.Status}}' $container 2>$null)
    if ($LASTEXITCODE -eq 0 -and ($status | Select-Object -First 1) -eq 'healthy') {
      return $true
    }
    Start-Sleep -Seconds 2
  }

  return $false
}

# --- 1. Environment files ------------------------------------------------
Initialize-EnvFile -Example $rootExample -Target $rootEnv
Initialize-EnvFile -Example $apiExample -Target $apiEnv
Set-EnvJwtSecret -Path $apiEnv

if ($SkipDatabase) {
  Write-Ok 'Environment files are ready. Database steps skipped.'
  Write-Info 'Next: pnpm --filter @moshimoshi/api prisma:migrate'
  exit 0
}

# --- 2. Database ---------------------------------------------------------
$pnpm = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
if (-not $pnpm) { Stop-Setup 'pnpm.cmd not found on PATH. Install pnpm first.' }

if ($UseDocker) {
  $docker = Get-Command docker -ErrorAction SilentlyContinue
  if (-not $docker) { Stop-Setup 'docker not found on PATH but -UseDocker was requested.' }

  Write-Info 'Starting the compose postgres service...'
  & $docker.Source compose -f $composeFile up -d postgres
  if ($LASTEXITCODE -ne 0) { Stop-Setup 'docker compose up -d postgres failed.' }

  if (-not (Wait-ForPostgres -Timeout $TimeoutSeconds)) {
    Stop-Setup 'Postgres did not become healthy in time. Check: docker compose logs postgres'
  }
  Write-Ok 'postgres is healthy.'
}

Write-Info 'Applying Prisma migrations...'
& $pnpm.Source --filter '@moshimoshi/api' prisma:migrate
if ($LASTEXITCODE -ne 0) { Stop-Setup 'prisma migrate deploy failed.' }

Write-Info 'Regenerating the Prisma client...'
& $pnpm.Source --filter '@moshimoshi/api' prisma:generate
if ($LASTEXITCODE -ne 0) { Stop-Setup 'prisma generate failed.' }

Write-Ok 'Local database is ready.'
Write-Info 'Next: pnpm --filter @moshimoshi/api dev'
