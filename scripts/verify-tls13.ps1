<#
.SYNOPSIS
  Verifies that a host accepts a TLS 1.3 handshake (Spec 003 RF-11).

.DESCRIPTION
  Thin Windows wrapper around scripts/verify-tls13.mjs. Windows PowerShell 5.1
  and Windows 10 Schannel cannot speak TLS 1.3, so the handshake itself is done
  by Node's bundled OpenSSL. The API terminates TLS at the AWS ALB with the
  ELBSecurityPolicy-TLS13-1-2-2021-06 policy (docs/deployment/tls-and-alb.md).

  Exit codes: 0 = TLS 1.3 negotiated; 1 = not negotiated; 2 = Node.js missing.

.PARAMETER HostName
  Public DNS name of the API, for example api.example.com.

.PARAMETER Port
  TCP port to probe. Defaults to 443.

.PARAMETER TimeoutSeconds
  Handshake timeout. Defaults to 10.

.PARAMETER SkipCertificateCheck
  Do not validate the certificate. Use only against a staging host whose
  certificate is not yet trusted; never for an RF-11 acceptance run.

.EXAMPLE
  ./scripts/verify-tls13.ps1 -HostName api.moshimoshi.com
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$HostName,

  [int]$Port = 443,

  [int]$TimeoutSeconds = 10,

  [switch]$SkipCertificateCheck
)

$ErrorActionPreference = 'Stop'

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host '[FAIL] Node.js is required to run the TLS 1.3 verifier.' -ForegroundColor Red
  exit 2
}

$verifier = Join-Path $PSScriptRoot 'verify-tls13.mjs'
$verifierArgs = @($verifier, '--host', $HostName, '--port', "$Port", '--timeout', "$TimeoutSeconds")
if ($SkipCertificateCheck) { $verifierArgs += '--insecure' }

& $node.Source @verifierArgs
exit $LASTEXITCODE
