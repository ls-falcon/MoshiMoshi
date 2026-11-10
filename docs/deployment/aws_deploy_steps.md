# Deploying the API to AWS EC2

Infrastructure and release runbook for `apps/api`, from an empty AWS account to a
pull-request-gated continuous deployment. It complements
[`docs/deployment/tls-and-alb.md`](./tls-and-alb.md), which defines the
TLS policy this setup uses.

**Console version:** [`docs/aws_deploy_steps_console_version.md`](./aws_deploy_steps_console_version.md) contains
the same procedure done entirely from the AWS Management Console, without a local
AWS CLI.

Nothing here changes application code. The deployment layer consists of this
document, the two files in [Part 7](#part-7--add-the-container-files) and the script
in [Part 8](#part-8--add-the-deploy-script).

## Architecture

```
GitHub Actions (push to main)
  ├─ verify: lint, typecheck, unit, e2e, build
  └─ deploy: docker build → push to ECR → SSM Run Command
                                                   │
                                                   ▼
AWS VPC ────────────────────────────────────────────────────────────
  ALB (HTTPS 443, ACM, TLS 1.3) ──HTTP 8080──► EC2 (Docker, api-sg)
                                                   │
                                                   └──5432──► RDS PostgreSQL 16
AWS SSM ◄── agent ── EC2 (no inbound SSH)
ECR ◄── image ── EC2 (outbound 443)
```

- **CI builds the image**, the instance only pulls and restarts it. No build tools,
  no dev dependencies and no source checkout on the instance.
- **No inbound SSH.** Administration and deploys go through Systems Manager.
- **The ALB is the only public entry point.** Port 8080 is reachable only from the
  ALB security group.
- **Prisma migrations run inside the image**, once per deploy, before the new
  container replaces the old one.

Why an image rather than copying `apps/api/dist`: the webpack build inlines
`@moshimoshi/shared` but leaves `@prisma/client`, `argon2` and
`@nestjs/platform-socket.io` external (see `apps/api/webpack.config.js`). Those
are native or generated modules, so building and running on the same base image
removes any libc/ABI mismatch between the runner and the instance.

## Values used in this guide

Set these in the shell that runs the commands; replace the placeholders once.

```bash
export AWS_REGION=us-east-1
export ACCOUNT_ID=123456789012
export VPC_ID=vpc-0123456789abcdef0
export PUBLIC_SUBNET_A=subnet-0123456789abcdef0
export PUBLIC_SUBNET_B=subnet-0123456789abcdef1
export API_SG=sg-0123456789abcdef0
export ALB_SG=sg-0123456789abcdef1
export RDS_SG=sg-0123456789abcdef2
export INSTANCE_ID=i-0123456789abcdef0
export API_HOST=api.example.com
```

| Value | Meaning |
|---|---|
| `API_HOST` | Public FQDN in front of the ALB, e.g. `api.moshimoshi.app` |
| `INSTANCE_ID` | EC2 instance id the deploy script targets |
| `ECR_REPOSITORY` | `moshimoshi-api` |

Prerequisites: AWS CLI v2, `jq`, a registered domain (or any domain you can add
DNS records to), and admin rights for the one-time setup.

---

## Part 1 — Network and security groups

Use one VPC with two public subnets (ALB requires at least two AZs) and one
private subnet for RDS. The EC2 instance can live in a public subnet with a
public IP: the security group denies every inbound connection except the ALB, and
the public IP gives it the outbound path it needs for ECR and SSM without a NAT
Gateway. If your policy forbids public IPs, put the instance in a private subnet
and add a NAT Gateway (or the ECR, SSM, SSM Messages, EC2 Messages and S3 gateway
endpoints).

Create the three security groups:

```bash
# ALB: the only public entry point
aws ec2 create-security-group \
  --group-name moshimoshi-alb \
  --description "Public ALB for the MoshiMoshi API" \
  --vpc-id "$VPC_ID"

aws ec2 authorize-security-group-ingress --group-id "$ALB_SG" \
  --protocol tcp --port 443 --cidr 0.0.0.0/0
aws ec2 authorize-security-group-ingress --group-id "$ALB_SG" \
  --protocol tcp --port 80 --cidr 0.0.0.0/0

# API instance: 8080 from the ALB only. No 22, no public 8080.
aws ec2 create-security-group \
  --group-name moshimoshi-api \
  --description "API instance behind the ALB" \
  --vpc-id "$VPC_ID"

aws ec2 authorize-security-group-ingress --group-id "$API_SG" \
  --protocol tcp --port 8080 --source-group "$ALB_SG"

# Database: 5432 from the API instance only.
aws ec2 create-security-group \
  --group-name moshimoshi-rds \
  --description "PostgreSQL for the MoshiMoshi API" \
  --vpc-id "$VPC_ID"

aws ec2 authorize-security-group-ingress --group-id "$RDS_SG" \
  --protocol tcp --port 5432 --source-group "$API_SG"
```

The API binds `0.0.0.0` and reads `PORT`, so nothing in the app needs to change.

---

## Part 2 — PostgreSQL on RDS

Create the database (console or CLI):

| Setting | Value |
|---|---|
| Engine | PostgreSQL **16** |
| Template | Free tier / Dev-test |
| Identifier | `moshimoshi-db` |
| Instance class | `db.t4g.micro` for the MVP |
| Storage | 20 GiB gp3, autoscaling off |
| VPC | the same VPC |
| Subnet group | two subnets in different AZs (public is fine for the MVP; dedicated private subnets are better) |
| Public access | **No** |
| Security group | `moshimoshi-rds` |
| Initial database | `moshimoshi` |
| Backup retention | 7 days |
| Deletion protection | on once the first real users exist |

Copy the endpoint and build the Prisma URL. RDS requires TLS:

```
postgresql://moshimoshi:<password>@<rds-endpoint>:5432/moshimoshi?schema=public&sslmode=require
```

Store that as `DATABASE_URL` in [Part 5](#part-5--environment-variables).

Do **not** run migrations from your laptop against the private RDS instance.
They run from the instance on the first deploy.

---

## Part 3 — IAM

Two roles: one for the instance (pull images, use SSM) and one for GitHub (push
images, send the deploy command).

### 3.1 Instance role

Create the role with the EC2 trust policy, attach:

- `AmazonSSMManagedInstanceCore` — Session Manager and Run Command.
- `AmazonEC2ContainerRegistryReadOnly` — pull the image.
- `CloudWatchAgentServerPolicy` — optional, if you ship logs.

```bash
aws iam create-role \
  --role-name moshimoshi-api-instance \
  --assume-role-policy-document '{
    "Version": "2012-10-17",
    "Statement": [{
      "Effect": "Allow",
      "Principal": { "Service": "ec2.amazonaws.com" },
      "Action": "sts:AssumeRole"
    }]
  }'

aws iam attach-role-policy --role-name moshimoshi-api-instance \
  --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam attach-role-policy --role-name moshimoshi-api-instance \
  --policy-arn arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly

aws iam create-instance-profile --instance-profile-name moshimoshi-api
aws iam add-role-to-instance-profile \
  --instance-profile-name moshimoshi-api \
  --role-name moshimoshi-api-instance
```

If you store the env in Parameter Store and read it at boot, add `ssm:GetParametersByPath`
and `kms:Decrypt` for that path. The manual one-time write in Part 5 does not need it.

### 3.2 GitHub OIDC provider and deploy role

No AWS access keys in GitHub. Create the OIDC provider once per account:

```bash
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com \
  --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1
```

Create `trust.json`, replacing `<owner>`, `<owner-id>`, `<repo>`, `<repo-id>` and the
account:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Federated": "arn:aws:iam::<account>:oidc-provider/token.actions.githubusercontent.com"
    },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
      },
      "StringLike": {
        "token.actions.githubusercontent.com:sub": "repo:<owner>@<owner-id>/<repo>@<repo-id>:ref:refs/heads/main"
      }
    }
  }]
}
```

The ids are part of the subject because GitHub now issues immutable subject
claims. A policy written without them (`repo:<owner>/<repo>:ref:…`) matches
nothing and STS returns `Not authorized to perform sts:AssumeRoleWithWebIdentity`.
Get the exact subject from the denied event instead of guessing: **CloudTrail →
Event history → `AssumeRoleWithWebIdentity` → `userIdentity.principalId`**, or from
`gh api repos/<owner>/<repo> --jq '{owner: .owner.id, repo: .id}'`. Repositories
created before the rollout still send the plain name form.

```bash
aws iam create-role --role-name moshimoshi-api-deploy \
  --assume-role-policy-document file://trust.json
```

Attach a policy limited to this repository and instance. Create `deploy-policy.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "ecr:GetAuthorizationToken",
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "ecr:BatchCheckLayerAvailability",
        "ecr:InitiateLayerUpload",
        "ecr:UploadLayerPart",
        "ecr:CompleteLayerUpload",
        "ecr:PutImage",
        "ecr:BatchGetImage"
      ],
      "Resource": "arn:aws:ecr:us-east-1:123456789012:repository/moshimoshi-api"
    },
    {
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": [
        "arn:aws:ssm:us-east-1::document/AWS-RunShellScript",
        "arn:aws:ec2:us-east-1:123456789012:instance/i-0123456789abcdef0"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "ssm:GetCommandInvocation",
      "Resource": "*"
    }
  ]
}
```

```bash
aws iam put-role-policy --role-name moshimoshi-api-deploy \
  --policy-name moshimoshi-api-deploy \
  --policy-document file://deploy-policy.json
```

Replace the region, account id and instance id in `deploy-policy.json` with your
values before creating the role policy.

`GetCommandInvocation` is the one wildcard. Tightening it requires the command
ARN, which only exists after `SendCommand`, so it is a reasonable MVP trade-off.

Create the ECR repository:

```bash
aws ecr create-repository --repository-name moshimoshi-api \
  --image-scanning-configuration scanOnPush=true
```

---

## Part 4 — EC2 instance

Launch an **Amazon Linux 2023**, `t3.small`, x86_64 instance:

- VPC/subnet: a public subnet (or private + NAT).
- Auto-assign public IPv4: enabled (needed for the outbound path without NAT).
- Security group: `moshimoshi-api`.
- IAM instance profile: `moshimoshi-api`.
- Storage: 20 GiB gp3, encrypted.
- Key pair: none required. Admin access is Session Manager:
  `aws ssm start-session --target "$INSTANCE_ID"`.

User data (runs once at boot):

```bash
#!/bin/bash
set -euxo pipefail

# Layout first: this script aborts at its first failure, and a package step that
# fails must not leave the deploy without its state directories.
mkdir -p /opt/moshimoshi
chmod 700 /opt/moshimoshi
install -d -m 700 /etc/moshimoshi

# AL2023 ships AWS CLI v2. Keep OS updates out of the bootstrap so a repo
# hiccup cannot stop Docker from being installed; patch separately later.
dnf install -y docker jq
systemctl enable --now docker
usermod -aG docker ec2-user

aws --version
docker --version
```

Amazon Linux 2023 ships AWS CLI v2 and the SSM agent. User data runs only on the
first boot; if Docker is missing, check `/var/log/cloud-init-output.log` and run
the install commands manually.

The SSM agent is preinstalled on AL2023. Confirm the instance appears as
**Managed** in Systems Manager before continuing. `aws ssm start-session` also
needs the Session Manager plugin installed for your local AWS CLI.

---

## Part 5 — Environment variables

Two options. Either is fine; the first is the least moving parts.

### Option A: write the file once through Session Manager

Connect and create `/etc/moshimoshi/api.env` (one `KEY=value` per line, no
`export`, no quotes needed unless the value contains spaces). Docker's
`--env-file` does **not** expand `$`, so a `$` in a secret survives.

```bash
aws ssm start-session --target "$INSTANCE_ID"
sudo -i
umask 077
cat > /etc/moshimoshi/api.env <<'EOF'
NODE_ENV=production
PORT=8080
DATABASE_URL=postgresql://moshimoshi:CHANGE_ME@db.example:5432/moshimoshi?schema=public&sslmode=require
TELNYX_API_KEY=KEY...
TELNYX_CONNECTION_ID=...
TELNYX_CALL_CONTROL_APP_ID=...
TELNYX_PUBLIC_KEY=...
RINGBACK_TONE_URL=https://api.example.com/telephony/ringback.wav
TELNYX_DEEPFAKE_DETECTION=true
FIREBASE_PROJECT_ID=...
FIREBASE_CLIENT_EMAIL=...
FIREBASE_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n
DEFAULT_COUNTRY_CODE=PE
JWT_SECRET=...
JWT_ACCESS_TTL=900s
JWT_REFRESH_TTL=604800s
LIST_HASH_SECRET=...
TELNYX_TTS_VOICE=Telnyx.Ultra.ae823354-f9be-4aef-8543-f569644136b4
TELNYX_STT_ENGINE=Telnyx
TELNYX_STT_MODEL=openai/whisper-large-v3-turbo
TELNYX_NAME_SILENCE_MS=5000
TELNYX_PHANTOM_SILENCE_MS=10000
DIRECT_RING_REGISTER_DELAY_MS=1500
EOF
chmod 600 /etc/moshimoshi/api.env
```

Notes:

- **No quotes around values.** `docker run --env-file` passes everything after the
  first `=` through literally, so `DATABASE_URL="postgresql://…"` would reach the
  container with the quote characters included and Prisma would reject the URL.
  Write `KEY=value` with no spaces around `=`, no surrounding quotes, no trailing
  comma, and comments only on their own line starting with `#`. Values containing
  spaces, `?`, `&`, `$` or `#` still need no quoting here, because the shell never
  parses the file.
- `FIREBASE_PRIVATE_KEY` stays on **one line** with literal `\n`; the client turns
  them into newlines. A real multi-line value breaks the env-file format.
- `TELNYX_PUBLIC_KEY` is the base64 of the raw 32-byte Ed25519 key from the
  Telnyx portal. Leave it empty and every webhook returns 401.
- `DISABLE_PERSONAL_LISTS` must be `false` or absent.
- Never copy `apps/api/.env` from a development machine.

### Option B: Parameter Store + boot fetch

Store each value under `/moshimoshi/api/prod/<KEY>` as `SecureString`, then create
a small `moshimoshi-env.service` that renders the file at boot with the instance
role. Do not put secrets in user data; user data is readable from the instance
metadata.

---

## Part 6 — ALB, ACM and DNS

Follow [`docs/deployment/tls-and-alb.md`](./tls-and-alb.md) for the
rationale. Concretely:

1. Request an ACM certificate for `$API_HOST` in `$AWS_REGION`, validate it by DNS.
2. Create an **internet-facing** ALB in the two public subnets, security group
   `moshimoshi-alb`.
3. Target group `moshimoshi-api`: HTTP, port **8080**, health check **`/health`**,
   matcher 200, deregistration delay 30 s. Register `$INSTANCE_ID`.
4. Listener **443**: HTTPS, certificate above, security policy
   **`ELBSecurityPolicy-TLS13-1-2-2021-06`**, forward to the target group.
5. Listener **80**: redirect 301 to `https://#{host}:443/#{path}`.
6. ALB attribute: `idle_timeout.timeout_seconds = 120` so the realtime WebSocket
   survives the default 60 s cut-off (the app heartbeats every 30 s). The target's
   idle timeout must stay above the load balancer's or the ALB reuses a connection
   the app already closed and returns an intermittent `502`;
   `apps/api/src/main.ts` sets `keepAliveTimeout = 130_000` to match. Raise both
   together if you change this.
7. Point `$API_HOST` at the ALB with a Route 53 alias (or a CNAME elsewhere).

Do not register the instance in a target group that allows public traffic; the
instance SG already blocks it.

Verify TLS once the first deploy is healthy:

```bash
node scripts/verify-tls13.mjs --host "$API_HOST"
```

---

## Part 7 — Add the container files

These are the only repository files this guide adds. Create them when you are
ready to deploy; nothing else in the app changes.

### `.dockerignore` (repository root)

```
# Build context is the repository root, so one file covers the whole build.
**/node_modules
**/dist
**/*.tsbuildinfo

# Local secrets: `COPY apps/api apps/api` would otherwise bake apps/api/.env into
# a build layer.
**/.env
**/.env.*
!**/.env.example

# Mobile is not containerised, but pnpm needs its manifest for the workspace glob.
apps/mobile/**
!apps/mobile/package.json

**/android
**/ios

.git
.gitignore
.github
.agents
anti-slop
docs
figmaPrototipes
figma-prompt.txt
coverage
*.log
```

### `apps/api/Dockerfile`

Build context is the repository root. The base image is deliberately the same in
both stages so `argon2` and the Prisma engine are built against the libc that runs
them.

```dockerfile
FROM node:22-bookworm-slim AS build

# Prisma's engines link against libssl; the slim base does not guarantee it, and
# the API calls Telnyx, Firebase and ECR over HTTPS.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@11.5.1 --activate
WORKDIR /repo

# Install with the lockfile before copying sources, so a source-only change
# reuses the dependency layer. The mobile manifest is copied only so the frozen
# lockfile matches the workspace; --filter keeps its dependencies out of the image.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile --filter @moshimoshi/api...

COPY packages/shared packages/shared
COPY apps/api apps/api

# Hoisted installs may leave this directory absent; the runtime COPY needs it.
RUN pnpm --filter @moshimoshi/api prisma:generate \
 && pnpm --filter @moshimoshi/api build \
 && mkdir -p apps/api/node_modules

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /repo

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@11.5.1 --activate

# The bundle is self-contained except @prisma/client, argon2 and the socket.io
# adapter, so the generated client and native modules come from node_modules.
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /repo/apps/api/package.json ./apps/api/package.json
COPY --from=build /repo/apps/api/dist ./apps/api/dist
COPY --from=build /repo/apps/api/prisma ./apps/api/prisma
COPY --from=build /repo/packages/shared ./packages/shared
COPY --from=build /repo/pnpm-workspace.yaml /repo/package.json /repo/pnpm-lock.yaml ./

WORKDIR /repo/apps/api
EXPOSE 8080
CMD ["node", "dist/main.js"]
```

The image keeps development dependencies because the Prisma CLI is one of them and
the same image runs `prisma migrate deploy`. If image size becomes a problem,
split a migration image from a `pnpm deploy --prod --legacy` runtime image, but
keep the client generated in both.

Build locally to check it before automating:

```bash
docker build -f apps/api/Dockerfile -t moshimoshi-api:local .
```

---

## Part 8 — Add the deploy script

Create `/usr/local/bin/deploy-api` on the instance (paste it through Session
Manager, then `chmod 755`). It pulls a tag, migrates, swaps the container and
rolls back the container if the health check fails.

```bash
#!/usr/bin/env bash
set -euo pipefail

TAG="${1:?usage: deploy-api <image-tag>}"
REGION="${AWS_REGION:-us-east-1}"
REGISTRY="${ECR_REGISTRY:-123456789012.dkr.ecr.us-east-1.amazonaws.com}"
REPOSITORY="${ECR_REPOSITORY:-moshimoshi-api}"
IMAGE="$REGISTRY/$REPOSITORY"
ENV_FILE="/etc/moshimoshi/api.env"
STATE="/opt/moshimoshi/current-tag"

test -f "$ENV_FILE" || { echo "missing $ENV_FILE"; exit 1; }

# Both directories come from user data at first boot, but that script runs under
# `set -e` and aborts at its first failure — a Docker install that fails there
# leaves /opt/moshimoshi missing. The deploy must be able to write its own state
# regardless, so recreate both rather than assuming the bootstrap finished.
install -d -m 700 "$(dirname "$ENV_FILE")"
install -d -m 700 "$(dirname "$STATE")"

aws ecr get-login-password --region "$REGION" \
  | docker login --username AWS --password-stdin "$REGISTRY"

docker pull "$IMAGE:$TAG"

# Forward-only migrations. If this fails, the current container keeps serving.
docker run --rm -w /repo --env-file "$ENV_FILE" "$IMAGE:$TAG" \
  pnpm --filter @moshimoshi/api prisma:migrate

PREVIOUS="$(cat "$STATE" 2>/dev/null || true)"
echo "$TAG" > "$STATE"

start_container() {
  docker rm -f moshimoshi-api >/dev/null 2>&1 || true
  docker run -d --name moshimoshi-api --restart unless-stopped \
    --env-file "$ENV_FILE" -p 8080:8080 "$IMAGE:$1"
}

start_container "$TAG"

# 60 attempts of 2 s: a first deploy on a small instance has to load a cold
# image and start Prisma before /health answers, and a good deploy exits on the
# first success anyway.
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8080/health >/dev/null 2>&1; then
    echo "deployed $TAG"
    exit 0
  fi
  sleep 2
done

echo "health check failed for $TAG" >&2
# The container is already running, so its state and last lines are the only
# evidence of why /health never answered. Without them the failure is a bare
# exit status.
docker ps -a --format '{{.Names}}\t{{.Status}}' >&2 || true
docker logs --tail 50 moshimoshi-api >&2 || true
if [ -n "$PREVIOUS" ]; then
  echo "$PREVIOUS" > "$STATE"
  start_container "$PREVIOUS"
  echo "rolled back to $PREVIOUS" >&2
fi
exit 1
```

`ECR_REGISTRY` and `ECR_REPOSITORY` can be exported before calling the script, or
you can replace the registry default in the `REGISTRY=` line with your account's
registry. The SSM agent runs commands as root, so no `sudo` and no `docker` group
membership are needed.

The restart is a few seconds of downtime on a single instance. Telnyx retries
failed webhooks, but if call setup during deploys matters, add a second instance
to the target group and enable stickiness.

---

## Part 9 — GitHub Actions continuous deployment

The existing `api.yml` already runs lint, typecheck, unit tests, e2e tests, build
and the workflow linter on every push and PR. Add a deploy job that depends on
that gate.

### 9.1 Do not let a new push cancel a running deploy

At the top of `.github/workflows/api.yml` the current setting is:

```yaml
concurrency:
  group: api-${{ github.ref }}
  cancel-in-progress: true
```

A deploy interrupted mid-swap is worse than a queued one. Change it to cancel
only pull-request checks:

```yaml
concurrency:
  group: api-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

### 9.2 Repository variables

Create these as **variables** (Settings → Secrets and variables → Actions →
Variables), not secrets:

| Variable | Example |
|---|---|
| `AWS_REGION` | `us-east-1` |
| `EC2_INSTANCE_ID` | `i-0123456789abcdef0` |

No AWS keys are stored. The job assumes the OIDC role.

### 9.3 The deploy job

Append to `.github/workflows/api.yml`:

```yaml
  deploy:
    name: Deploy API to EC2
    needs: verify
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    timeout-minutes: 30
    permissions:
      id-token: write
      contents: read

    steps:
      - uses: actions/checkout@v4

      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::<account-id>:role/moshimoshi-api-deploy
          aws-region: ${{ vars.AWS_REGION }}

      - id: ecr
        uses: aws-actions/amazon-ecr-login@v2

      - name: Build and push the image
        run: |
          IMAGE="${{ steps.ecr.outputs.registry }}/moshimoshi-api:${{ github.sha }}"
          docker build -f apps/api/Dockerfile -t "$IMAGE" .
          docker push "$IMAGE"

      - name: Deploy through SSM
        run: |
          cat > /tmp/ssm-params.json <<JSON
          {"commands":["/usr/local/bin/deploy-api ${{ github.sha }}"]}
          JSON

          COMMAND_ID=$(aws ssm send-command \
            --document-name AWS-RunShellScript \
            --instance-ids "${{ vars.EC2_INSTANCE_ID }}" \
            --parameters file:///tmp/ssm-params.json \
            --comment "deploy ${{ github.sha }}" \
            --query 'Command.CommandId' --output text)

          if ! aws ssm wait command-executed \
              --command-id "$COMMAND_ID" \
              --instance-id "${{ vars.EC2_INSTANCE_ID }}"; then
            aws ssm get-command-invocation \
              --command-id "$COMMAND_ID" \
              --instance-id "${{ vars.EC2_INSTANCE_ID }}"
            exit 1
          fi
```

Notes:

- `needs: verify` means no image is built unless every gate passed.
- `perf` is a benchmark, not a release gate, so it is intentionally not a
  dependency.
- The job has **no GitHub environment**, so the OIDC subject is the branch ref with
  the owner and repository ids included
  (`repo:<owner>@<owner-id>/<repo>@<repo-id>:ref:refs/heads/main`), which is what the
  trust policy must contain. If you add an environment later, add its
  `…:environment:<name>` subject to the trust policy too.
- The workflow already runs `actionlint`; a malformed job fails the `verify` gate.
- `actionlint` prints `undefined variable "vars"` as a **warning**: the bundled build
  is v1.6.22 and predates the `vars` context. `scripts/lint-workflows.mjs` treats
  that exact message as a documented false positive, so the gate passes.
- Add `.dockerignore` and `.github/workflows/api.yml` to the `paths:` filters at the
  top of the file. Both change the image without touching `apps/api/**`, and a run
  that skips them would deploy a stale image.
- The image tag is the commit SHA, which is also what the rollback uses.

A separate deploy workflow driven by `workflow_run` is an alternative if you want
deploys fully isolated from PR runs. The in-workflow job above is simpler and keeps
the gate and the release in one place.

---

## Part 10 — First deploy

0. **Commit the deployment files first.** The Dockerfile and `.dockerignore` must
   be on `main` before the workflow can build, and the workflow change itself must
   be pushed. The deploy script is not committed: it lives on the instance.

1. **Check the instance.** In Session Manager:

   ```bash
   systemctl status docker
   ls -l /etc/moshimoshi/api.env
   aws sts get-caller-identity
   ```

   The last command must show the instance role, not your user.

2. **Push to `main`** (or run the workflow with `workflow_dispatch` if you add it).
   The `verify` job must pass first.

3. **Watch the SSM command.** In the Actions log, or on the instance:

   ```bash
   docker logs -f moshimoshi-api
   ```

4. **Check the container and health locally:**

   ```bash
   docker ps
   curl -sS http://127.0.0.1:8080/health
   ```

5. **Check the public endpoint:**

   ```bash
   curl -sS "https://$API_HOST/health"
   node scripts/verify-tls13.mjs --host "$API_HOST"
   ```

6. **Confirm ALB target health** in the target group console: one healthy target,
   no draining targets.

7. **Seed the virtual number pool.** There is no seed script in the repository.
   Insert the numbers you provisioned in Telnyx, unassigned:

   ```sql
   INSERT INTO "VirtualNumberPool" (phone_number, is_assigned, created_at)
   VALUES ('+15125550123', false, now());
   ```

   Run it against RDS from the instance (the database is not publicly reachable).
   The image carries the Prisma CLI, so no `psql` is required:

   ```bash
   IMAGE="123456789012.dkr.ecr.us-east-1.amazonaws.com/moshimoshi-api:$(cat /opt/moshimoshi/current-tag)"

   docker run --rm -i --env-file /etc/moshimoshi/api.env "$IMAGE" \
     pnpm --filter @moshimoshi/api exec prisma db execute \
       --stdin --schema prisma/schema.prisma <<'SQL'
   INSERT INTO "VirtualNumberPool" (phone_number, is_assigned, created_at)
   VALUES ('+15125550123', false, now());
   SQL
   ```

   Simpler: install the PostgreSQL client once (`sudo dnf install -y postgresql15`)
   and run `psql` with the connection parameters from `DATABASE_URL`.

8. **Register a test account** through the mobile app or `POST /auth/register`, and
   confirm a virtual number is assigned.

---

## Part 11 — Telnyx configuration

1. In the Telnyx portal, open the **Call Control application** and set the webhook
   URL to:

   ```
   https://<API_HOST>/webhooks/telnyx/call-control
   ```

2. Copy the application id into `TELNYX_CALL_CONTROL_APP_ID`. The backend dials
   the answering device leg through this application, so its webhook must point
   at this API; otherwise the dial happens and the bridge times out
   (`device_unanswered`).

3. Copy the **webhook signing public key** (base64, raw 32 bytes) into
   `TELNYX_PUBLIC_KEY`. The guard fails closed: without it every webhook returns
   401 and inbound calls never reach the app.

4. Copy the **credential connection id** into `TELNYX_CONNECTION_ID`.

5. Attach the provisioned numbers to the Call Control application and add them to
   `VirtualNumberPool` (Part 10, step 7).

6. `RINGBACK_TONE_URL` must be publicly reachable over HTTPS; the API serves it at
   `https://<API_HOST>/telephony/ringback.wav`.

7. Restart the container after changing the env file:

   ```bash
   docker rm -f moshimoshi-api
   /usr/local/bin/deploy-api "$(cat /opt/moshimoshi/current-tag)"
   ```

   (The script re-runs migrations, which is idempotent.)

8. Place one real inbound call and verify:
   - the webhook is accepted (no 401 in the logs),
   - the call is screened or forwarded according to the profile,
   - the device receives the takeover offer.

---

## Part 12 — Verification checklist

| Check | Command / expected |
|---|---|
| Container runs | `docker ps` shows `moshimoshi-api` |
| Local health | `curl http://127.0.0.1:8080/health` → 200 |
| Public health | `curl https://<API_HOST>/health` → 200 |
| TLS 1.3 | `node scripts/verify-tls13.mjs --host <API_HOST>` passes |
| Webhooks | Telnyx test event returns 2xx, not 401 |
| Migrations | `prisma migrate deploy` prints “No pending migrations” on the next deploy |
| Database | registration assigns a `telnyx_number` from the pool |
| Logs | `docker logs moshimoshi-api` shows the bootstrap port lines |
| Secrets | `sudo grep -c '=' /etc/moshimoshi/api.env` and mode `600` |
| No open ports | instance SG has only 8080 from `alb-sg` |

---

## Part 13 — Rollback and operations

**Rollback the container.** Every release keeps its SHA tag in
`/opt/moshimoshi/current-tag`. Re-run the previous tag:

```bash
/usr/local/bin/deploy-api <previous-sha>
```

The script pulls that image and starts it. Migrations are forward-only: rolling
back the image does not undo a schema change. Keep migrations backward compatible
for one release (expand/contract) if you need a safe rollback window.

**Logs.**

```bash
docker logs --tail 200 moshimoshi-api
journalctl -u docker --since "1 hour ago"
```

**Restart without deploying.**

```bash
docker restart moshimoshi-api
```

**Update the env file.**

```bash
sudoedit /etc/moshimoshi/api.env   # keep mode 600
docker rm -f moshimoshi-api
/usr/local/bin/deploy-api "$(cat /opt/moshimoshi/current-tag)"
```

**Common failures**

| Symptom | Likely cause |
|---|---|
| Every webhook 401 | `TELNYX_PUBLIC_KEY` missing, wrong base64, or extra whitespace |
| ALB 502 / unhealthy target | container down, port not 8080, or SG missing 8080 from `alb-sg` |
| `P1001 Can't reach database` | SG rule, wrong endpoint, or `sslmode=require` missing |
| `Can't find native module argon2` | image built for a different architecture; run the x86 image on x86 |
| `ERR_MODULE_NOT_FOUND @moshimoshi/shared` | the webpack build did not run; the bundle must inline shared |
| SSM command never runs | instance not Managed, missing instance profile, or no outbound 443 |
| Deploy loop times out on health | env file missing a required value; check `docker logs` |
| `$` in a secret was lost | the value was expanded while writing the file; use `--env-file`, not `export` |
| Firebase auth fails | private key not on one line with literal `\n` |
| Prefix re-add fails with P2002 | see the blocked-prefix upsert fix; ensure the API image includes it |

**Housekeeping.**

```bash
docker image prune -f
```

Keep at least the current and previous image; ECR lifecycle can expire untagged
images after 30 days.

---

## Part 14 — Hardening and cost

Minimum before real users:

- RDS: not public, automated backups, deletion protection.
- EC2: IMDSv2 required, EBS encrypted, no SSH inbound, SSM only.
- IAM: one deploy role restricted to this repository and instance.
- Secrets only in Parameter Store/Secrets Manager and `/etc/moshimoshi/api.env`
  (mode 600). Never in the image, the repository, or user data.
- ALB: TLS 1.3 policy, HTTP redirect, optional WAF.
- CloudWatch alarm on target `UnHealthyHostCount` and ALB 5xx.
- `DISABLE_PERSONAL_LISTS=false`.

Rough MVP cost (us-east-1): `t3.small` ≈ $15/month, `db.t4g.micro` ≈ $12, ALB
≈ $18, ECR storage ≈ $1, plus data transfer. A NAT Gateway adds ≈ $32; that is
the price of keeping the instance private.

---

## Part 15 — Pausing the deployment

To park the deployment without destroying it: stop the EC2 instance, stop the RDS
instance, and delete the load balancer, which cannot be stopped. The full
procedure, the restore steps and the DNS update are **Part 16 — Park and restore**
in the [console guide](./aws_deploy_steps_console_version.md#part-16--park-and-restore).

---

## Appendix — Every API environment variable

Names only; the meaning and defaults live in `apps/api/.env.example`, which is the
authoritative template.

```
NODE_ENV PORT DATABASE_URL
TELNYX_API_KEY TELNYX_CONNECTION_ID TELNYX_CALL_CONTROL_APP_ID
TELNYX_PUBLIC_KEY RINGBACK_TONE_URL TELNYX_DEEPFAKE_DETECTION
FIREBASE_PROJECT_ID FIREBASE_CLIENT_EMAIL FIREBASE_PRIVATE_KEY
DEFAULT_COUNTRY_CODE
JWT_SECRET JWT_ACCESS_TTL JWT_REFRESH_TTL
LIST_HASH_SECRET
DISABLE_PERSONAL_LISTS
TELNYX_TTS_VOICE TELNYX_STT_ENGINE TELNYX_STT_MODEL
TELNYX_NAME_SILENCE_MS TELNYX_PHANTOM_SILENCE_MS
DIRECT_RING_REGISTER_DELAY_MS
```

`PORT` defaults to 8080 and must match the ALB target group. The runtime image sets
`NODE_ENV=production`; the API reads its behaviour from the explicit variables
above, not from that flag.
