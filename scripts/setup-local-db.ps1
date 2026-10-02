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

.PARAMETER Perf
  Additionally provision the scratch database used by the Spec 004 ingestion
  benchmark (`pnpm --filter @moshimoshi/api test:perf`), then print the exact
  command to run it. The scratch database is created from the DATABASE_URL in
  apps/api/.env with only the database name replaced, so it inherits the same
  host, port, and credentials.

.EXAMPLE
  ./scripts/setup-local-db.ps1 -UseDocker

.EXAMPLE
  ./scripts/setup-local-db.ps1 -SkipDatabase

.EXAMPLE
  ./scripts/setup-local-db.ps1 -Perf
#>
[CmdletBinding()]
param(
  [switch]$Force,

  [switch]$SkipDatabase,

  [switch]$UseDocker,

  [switch]$Perf,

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

function Get-DatabaseUrl([string]$EnvPath) {
  if (-not (Test-Path -LiteralPath $EnvPath)) {
    Stop-Setup "Cannot read DATABASE_URL: $EnvPath does not exist."
  }

  foreach ($line in [System.IO.File]::ReadAllLines($EnvPath)) {
    if ($line -match '^\s*DATABASE_URL\s*=\s*"?([^"]+)"?\s*$') {
      return $matches[1]
    }
  }

  Stop-Setup "No DATABASE_URL line found in $EnvPath."
}

function New-PerfDatabaseUrl([string]$BaseUrl, [string]$DatabaseName) {
  # UriBuilder rewrites the path (the database name) while preserving scheme,
  # credentials, host, and port, so the scratch database is reached exactly like
  # the development one.
  $builder = New-Object System.UriBuilder($BaseUrl)
  $builder.Path = $DatabaseName
  return $builder.Uri.AbsoluteUri
}

function Format-MaskedUrl([string]$Url) {
  # The printed URL must never carry the password: this script's contract is
  # that no secret reaches stdout, because the output is routinely pasted into
  # issues or CI logs. The password is unchanged in apps/api/.env.
  #
  # A regular expression is used rather than UriBuilder on purpose. UriBuilder
  # parses `UserInfo` as empty for the `postgresql` scheme, so its properties are
  # never marked dirty and `.Uri` hands back the original string, password
  # included. Rewriting the string is unambiguous and leaves a URL that has no
  # credentials untouched.
  return $Url -replace '^(?<prefix>[A-Za-z][A-Za-z0-9+.\-]*://)(?<user>[^:@/]+):(?<secret>[^@/]*)@', '${prefix}${user}@'
}

function Initialize-PerfDatabase([string]$PerfDatabaseName) {
  $baseUrl = Get-DatabaseUrl -EnvPath $apiEnv
  $perfUrl = New-PerfDatabaseUrl -BaseUrl $baseUrl -DatabaseName $PerfDatabaseName

  Write-Info "Ensuring the $PerfDatabaseName scratch database exists..."

  # `CREATE DATABASE` has no IF NOT EXISTS form, and `prisma db execute` reports
  # no rows for a SELECT, so existence is not queried. Creating through Prisma
  # rather than psql keeps this script free of an external client dependency:
  # Prisma executes the statement outside a transaction block, which is what
  # PostgreSQL requires for CREATE DATABASE. A pre-existing database is not an
  # error here; the migration below is what actually proves the database is
  # reachable and correctly migrated.
  $previousUrl = $env:DATABASE_URL
  try {
    $env:DATABASE_URL = $baseUrl
    'CREATE DATABASE "{0}";' -f $PerfDatabaseName |
      & $pnpm.Source --filter '@moshimoshi/api' exec prisma db execute --stdin --schema prisma/schema.prisma 2>&1 |
      Out-Null
  } finally {
    $env:DATABASE_URL = $previousUrl
  }

  Write-Info "Applying Prisma migrations to $PerfDatabaseName..."
  try {
    $env:DATABASE_URL = $perfUrl
    & $pnpm.Source --filter '@moshimoshi/api' prisma:migrate
    if ($LASTEXITCODE -ne 0) {
      Stop-Setup "prisma migrate deploy failed against $PerfDatabaseName."
    }
  } finally {
    $env:DATABASE_URL = $previousUrl
  }

  Write-Ok "$PerfDatabaseName is migrated."
  Write-Info 'Run the ingestion benchmark with PERF_DATABASE_URL set to the scratch'
  Write-Info 'database URL (password omitted here; copy it from DATABASE_URL in'
  Write-Info 'apps/api/.env with only the database name replaced):'
  Write-Host "  `$env:PERF_DATABASE_URL = '$(Format-MaskedUrl -Url $perfUrl)'"
  Write-Host "  pnpm --filter @moshimoshi/api test:perf" -ForegroundColor White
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

# --- 3. Performance scratch database (optional) --------------------------
if ($Perf) {
  Initialize-PerfDatabase -PerfDatabaseName 'moshimoshi_perf'
}
