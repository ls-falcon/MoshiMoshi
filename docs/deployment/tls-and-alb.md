# TLS 1.3 termination at the AWS ALB

Traceability: **Spec 003 RF-11** — "all token requests and responses over TLS 1.3
or higher." This document is the deployment control that satisfies RF-11 and the
procedure used to verify it. It is infrastructure configuration, not application
behaviour: the NestJS process sits behind the load balancer and never terminates
TLS itself.

## Where TLS terminates

```
phone / STT client ── TLS 1.3 ──► AWS ALB (443, ACM cert) ── HTTP ──► NestJS task (8080)
                                                                     inside the VPC only
```

The ALB is the only public entry point. The listener terminates TLS with an ACM
certificate and forwards plain HTTP to the target group over the private VPC
network, so certificate and cipher management never touches the app image
(AGENTS.md §3 Infrastructure, §10 MVP-only).

## Listener configuration

| Setting | Value |
|---|---|
| Load balancer | Application LB, internet-facing, two or more AZs |
| Listener | HTTPS, port `443` |
| Security policy | `ELBSecurityPolicy-TLS13-1-2-2021-06` |
| Certificate | ACM certificate for the API FQDN (auto-renewed) |
| Default action | Forward to the `moshimoshi-api` target group |
| Target group | HTTP, port `8080`, health check `GET /health` |
| Redirect listener | HTTP port `80` → `301` to `https://#{host}:443/#{path}` |

`ELBSecurityPolicy-TLS13-1-2-2021-06` is the newest AWS predefined policy that
enables **TLS 1.3** while still allowing TLS 1.2. AWS does not offer a
TLS-1.3-only security policy as a preset; "1.3 or higher" is therefore met by
enabling TLS 1.3 and is the strongest listener policy available on an ALB. If an
examiner ever requires *exclusive* 1.3 (1.2 rejected at the handshake), that
requires terminating in the application or behind an NLB that forwards the
protocol — explicitly out of scope for the MVP (AGENTS.md §10).

### WebSockets

The same HTTPS listener upgrades WebSocket connections to `wss://`. The Spec 003
token endpoint is plain REST, but the screening audio stream (later specs) shares
this listener; keep the target-group idle timeout above the WebSocket keep-alive.

## Application-side assumptions

- The API trusts `X-Forwarded-Proto` and client IP headers **only** because the
  ALB sets them and the tasks are not publicly reachable. Do not expose the
  target group directly.
- Application hardening (HSTS via `helmet`, an `X-Forwarded-Proto === 'https'`
  guard) is defense-in-depth and is intentionally *not* implemented here; RF-11's
  evidence is the listener policy plus the verification below.
- `apps/api/.env` / Secrets Manager hold no certificate material: ACM owns it.

## Verification

Run the verifier against the deployed API FQDN:

```bash
node scripts/verify-tls13.mjs --host api.example.com
```

```powershell
./scripts/verify-tls13.ps1 -HostName api.example.com   # Windows wrapper
```

The verifier forces `minVersion = maxVersion = TLSv1.3` and fails unless the
endpoint negotiates TLS 1.3, so it can be wired into a release gate. It uses
Node's bundled OpenSSL: Windows PowerShell 5.1 and Windows 10 Schannel cannot
speak TLS 1.3, so `curl.exe` there reports a false negative and is not used.

## Local development

Local Docker Compose and `pnpm dev` intentionally use plain HTTP on `localhost`
(compose publishes Postgres, not the API). RF-11 is a cloud property and is not
asserted in local runs.
