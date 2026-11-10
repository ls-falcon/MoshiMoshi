# Deploying the API to AWS from the Console

This is the console-first version of [`docs/aws_deploy_steps.md`](./aws_deploy_steps.md). Every
AWS resource is created in the **AWS Management Console**; no AWS CLI is installed
on your machine for the deployment itself. The optional database-manager tunnel in
Part 13 is the one place a local AWS CLI is useful, and it is explained there.

Two things still involve a shell, and both are deliberate:

- **Session Manager** (Systems Manager → Session Manager) is the browser terminal
  used to paste the environment file and the deploy script onto the instance. It
  is not a local CLI and needs no SSH key or open port 22.
- **GitHub Actions** runs commands on its own runner. That is automation, not a
  local AWS CLI; you configure it once in the repository.

The architecture is the same as the CLI guide: GitHub Actions builds an image,
pushes it to ECR, and tells EC2 to pull it through SSM. The API runs in Docker,
PostgreSQL lives in RDS, and the ALB is the only public entry point.

## Values used in this guide

| Value | Meaning | Example |
|---|---|---|
| `AWS_REGION` | Region for every resource | `us-east-1` |
| `ACCOUNT_ID` | 12-digit AWS account id | `123456789012` |
| `API_HOST` | Public API hostname | `api.example.com` |
| `ECR_REPOSITORY` | Image repository | `moshimoshi-api` |
| `INSTANCE_ID` | EC2 instance, known after Part 6 | `i-0123456789abcdef0` |

Write these down as you create the resources.

---

## Part 1 — VPC and subnets

Console: **VPC → Create VPC → VPC and more**.

| Field | Value |
|---|---|
| Name tag | `moshimoshi` |
| IPv4 CIDR | `10.0.0.0/16` |
| Availability Zones | 2 |
| Public subnets | 2 |
| Private subnets | 2 |
| NAT gateways | **None** (EC2 will sit in a public subnet; RDS stays private) |
| VPC endpoints | S3 gateway is optional |
| DNS hostnames | Enabled |

This gives the ALB two public subnets, the EC2 instance a public subnet with
outbound internet for SSM/ECR, and RDS two private subnets. If your policy forbids
public EC2 addresses, choose **1 NAT gateway** and place EC2 in a private subnet
instead; the rest of the guide is unchanged, but the NAT gateway adds cost.

Note the four subnet IDs. RDS uses the two private ones; the ALB uses the two
public ones.

---

## Part 2 — Security groups

Console: **VPC → Security groups → Create security group**, three times.

### `moshimoshi-alb`

- VPC: `moshimoshi`
- Inbound: HTTP 80 from `0.0.0.0/0`, HTTPS 443 from `0.0.0.0/0`
- Outbound: leave the default (all)

### `moshimoshi-api`

- VPC: `moshimoshi`
- Inbound: **Custom TCP 8080**, source **Security group** → `moshimoshi-alb`
- Outbound: default

No port 22 and no public 8080. Administration is Session Manager only.

### `moshimoshi-rds`

- VPC: `moshimoshi`
- Inbound: **PostgreSQL 5432**, source **Security group** → `moshimoshi-api`
- Outbound: default

---

## Part 3 — PostgreSQL on RDS

### 3.1 DB subnet group

Console: **RDS → Subnet groups → Create DB subnet group**.

- Name: `moshimoshi-subnets`
- VPC: `moshimoshi`
- Availability Zones: the two AZs
- Subnets: select the **two private subnets**

### 3.2 Database

Console: **RDS → Databases → Create database**.

| Field | Value |
|---|---|
| Creation method | Standard create |
| Engine | PostgreSQL **16** |
| Template | Free tier / Dev-test |
| DB instance identifier | `moshimoshi-db` |
| Master username | `moshimoshi` |
| Credentials | Self-managed, strong password |
| Instance class | `db.t4g.micro` |
| Storage | 20 GiB gp3, autoscaling off |
| VPC | `moshimoshi` |
| DB subnet group | `moshimoshi-subnets` |
| Public access | **No** |
| VPC security group | `moshimoshi-rds` |
| Initial database name | `moshimoshi` |
| Backup retention | 7 days |
| Deletion protection | Off while testing, on before real users |

Create and wait for **Available**. Copy the **endpoint** (host only, no port).

The Prisma URL becomes:

```
postgresql://moshimoshi:<password>@<endpoint>:5432/moshimoshi?schema=public&sslmode=require
```

You will put that in the instance environment file in Part 8. Do not run
migrations from your laptop; they run from the instance on the first deploy.

---

## Part 4 — IAM for the instance and GitHub

### 4.1 EC2 instance role

Console: **IAM → Roles → Create role**.

- Trusted entity: **AWS service → EC2**
- Attach policies:
  - `AmazonSSMManagedInstanceCore`
  - `AmazonEC2ContainerRegistryReadOnly`
  - optional: `CloudWatchAgentServerPolicy`
- Role name: `moshimoshi-api-instance`

Creating an EC2 role this way also creates the instance profile with the same
name, which you select when launching the instance.

### 4.2 GitHub OIDC provider

Console: **IAM → Identity providers → Add provider**.

- Provider type: **OpenID Connect**
- Provider URL: `https://token.actions.githubusercontent.com`
- Audience: `sts.amazonaws.com`
- Add provider.

If the console asks for a thumbprint, use:

```
6938fd4d98bab03faadb97b34396831e3780aea1
```

If a provider for `token.actions.githubusercontent.com` already exists, skip this
step.

The deploy **role** is created in Part 7, after the EC2 instance exists, because
its policy is scoped to that instance id.

---

## Part 5 — Domain and TLS certificate

A public ACM certificate can only be issued for a name you control. The ALB's own
`*.elb.amazonaws.com` name cannot get one, so you need a domain (or a subdomain of
one) before the HTTPS listener can be created.

If you already own a domain, skip to **5.3**; otherwise start at **5.1**.

### 5.1 Register a domain in Route 53

Console: **Route 53 → Domains → Register domains** (older consoles show this as
**Registered domains → Register domain**).

1. Search the name you want and choose an available TLD (`.com`, `.net`, `.io`, …).
2. Select it, choose the registration term (one year is fine), and enable
   **Auto-renew** and **Transfer lock**.
3. Enable **Privacy protection** if the TLD offers it. Some TLDs do not.
4. Enter the registrant, admin and technical contacts with real, reachable
   details. ICANN sends a verification email; an unverified domain is suspended.
5. Accept the terms and submit. Registration usually completes in minutes, but
   can take longer.

AWS normally creates the public hosted zone automatically. Confirm it under
**Route 53 → Hosted zones**. If it is missing, create one there:
**Create hosted zone → Public hosted zone →** the domain name.

**If Route 53 does not offer your TLD or your country** (for example a `.pe`
domain), register it at an external registrar (NIC.pe for Peru, Cloudflare,
Porkbun, Namecheap) and continue with 5.2. AWS Route 53 Domains does not sell
every national TLD.

Costs: the registrar's yearly fee (shown at checkout; it varies by TLD) plus the
Route 53 hosted zone at about **$0.50/month**. The ACM certificate is free **only
when it is not exportable**; see the cost trap in 5.4.

**Credits do not cover domain registration.** The AWS Promotional Credit terms
list "Amazon Route 53 domain name registration or transfer" as an ineligible
service, so a domain is charged to the card even when credits are available. The
credits themselves are also non-refundable and have no cash value, so an
accidental charge paid with credits can only be reversed as a credit adjustment,
never as money. Ask for that explicitly in a billing case.

### 5.2 Point DNS at Route 53 (optional)

If the domain is registered outside Route 53 and you want AWS to manage DNS:

1. **Route 53 → Hosted zones → Create hosted zone → Public hosted zone**, enter
   the domain name.
2. Copy the four **NS** records from the new zone.
3. At the registrar, replace the domain's nameservers with those four and wait
   for propagation (minutes to hours).

If you prefer to keep DNS at the registrar, skip this step and follow **5.5**
instead.

### 5.3 Choose the API hostname

Use a subdomain of the domain, for example:

```
api.example.com
```

This is the `API_HOST` used throughout this guide: the ACM certificate, the
Route 53 alias, `RINGBACK_TONE_URL`, and the mobile
`EXPO_PUBLIC_API_BASE_URL`. You do not need a separate domain per service.

### 5.4 Request the ACM certificate

Console: **Certificate Manager → Request a certificate**, in the **same region as
the ALB**.

- Certificate type: **Public**
- **Exportable: leave this unchecked** — see the cost trap below
- Domain: `api.example.com` (or `*.example.com` if you plan more subdomains)
- Validation: **DNS**

A wildcard does **not** cover the apex: `*.example.com` matches `api.example.com`
but not `example.com` itself. If you need both, add `example.com` as a second name
in the same certificate — extra names are free when the certificate is not
exportable. A wildcard also matches exactly one level, so it covers
`api.example.com` but not `a.b.example.com`.

> **Cost trap: the exportable option is not free.** The "public certificates are
> free" statement is true only for **non-exportable** certificates used with an
> ACM-integrated service such as an Application Load Balancer. The wizard also
> offers an **Exportable** variant, for taking the certificate outside AWS, which
> is charged at issuance and again at every renewal:
>
> | Exportable certificate | Price |
> |---|---|
> | Per standard name (`api.example.com`) | **$7** |
> | Per **wildcard** name (`*.example.com`) | **$79** |
>
> A **non-exportable wildcard is still free**, so the wildcard is not what costs
> money — the exportable flag is. An ALB consumes the certificate directly from
> ACM and cannot use an exported copy, so exportable buys nothing here.
>
> If you were charged: open **Support → Create case → Account and billing →
> Billing**, say an exportable certificate was requested by mistake and ask for a
> refund. Then request a new certificate with **Exportable** unchecked, move the
> ALB listener to it, and **delete** the paid one so it stops renewing.

If the hosted zone is in Route 53, choose **Create records in Route 53**. If DNS
is external, copy the CNAME name and value; **5.5** shows the Namecheap fields.

Wait until the status is **Issued** and note the certificate ARN.

### 5.5 Namecheap example (keep DNS at Namecheap)

This is the path when the domain is registered at Namecheap and you do **not**
want a Route 53 hosted zone. You only need two CNAME records.

1. **Namecheap → Domain List → Manage** on the domain.
2. In **Nameservers**, keep **Namecheap BasicDNS**. Do not switch to Custom DNS
   unless you are delegating the zone to Route 53 (see the end of this section).
3. Open **Advanced DNS → Add New Record** and add the ACM validation record:
   - Type: `CNAME Record`
   - Host: the validation name from ACM **without the domain suffix**. If ACM
     shows `_x1.api.example.com`, enter `_x1.api`.
   - Value: the `_….acm-validations.aws` value exactly as shown by ACM.
   - TTL: Automatic.
4. Wait until **Certificate Manager** reports the certificate as **Issued**.
   This can take a few minutes and requires the CNAME to resolve first.
5. Add the API record:
   - Type: `CNAME Record`
   - Host: `api` (Namecheap appends the domain, so this becomes
     `api.example.com`)
   - Value: the ALB **DNS name** from EC2 → Load balancers → `moshimoshi-alb`
     → DNS name. No `https://`, no IP address.
   - TTL: Automatic.
6. Leave `api` without an A record or a URL Redirect. One CNAME is enough.
7. After the first deploy, open `https://api.example.com/health` in a browser.

If you use Cloudflare in front of the domain instead of Namecheap DNS, set the
records to **DNS only** (grey cloud). The ALB terminates TLS; an orange-cloud
proxy would terminate it at Cloudflare and break the ACM/hostname setup.

**Delegating to Route 53 instead:** create the public hosted zone in Route 53,
copy its four NS records, then set Namecheap → Nameservers → **Custom DNS** to
those four values. After delegation, all records live in Route 53 and the
Namecheap Advanced DNS page is ignored.

### 5.6 Check before moving on

- **Route 53 → Hosted zones →** the domain shows the ACM validation CNAME.
- **Certificate Manager →** the certificate is **Issued**.
- The planned `api.` name is not already used by another record.

Do not create the HTTPS listener until the certificate is issued.

---

## Part 6 — EC2 instance

Console: **EC2 → Instances → Launch instance**.

| Field | Value |
|---|---|
| Name | `moshimoshi-api` |
| AMI | Amazon Linux 2023 (x86_64) |
| Instance type | `t3.small` |
| Key pair | **Proceed without a key pair** (use Session Manager) |
| Network | `moshimoshi` VPC |
| Subnet | one of the **public** subnets |
| Auto-assign public IP | **Enable** |
| Security group | `moshimoshi-api` |
| Storage | 20 GiB gp3, encrypted |
| IAM instance profile | `moshimoshi-api-instance` |

Open **Advanced details → User data** and paste:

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

Launch the instance and note the **instance id**. Amazon Linux 2023 includes the
SSM agent. **User data runs only on the first boot**; editing it later does not
re-run it on the existing instance. If Docker is missing, see the troubleshooting
entry at the end of this guide and run the three install commands manually.

Verify access: **Systems Manager → Session Manager → Start session**, select the
instance, and run:

```bash
systemctl status docker
aws sts get-caller-identity
```

The second command must show the instance role, not a personal user.

---

## Part 7 — Deploy role, ECR and GitHub variables

### 7.1 GitHub deploy role

Console: **IAM → Roles → Create role**.

- Trusted entity: **Web identity**
- Identity provider: `token.actions.githubusercontent.com`
- Audience: `sts.amazonaws.com`
- Next, then name it `moshimoshi-api-deploy`.

After creation, open the role → **Trust relationships → Edit** and replace the
policy with this:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
    },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
      },
      "StringLike": {
        "token.actions.githubusercontent.com:sub": "repo:<OWNER>@<OWNER_ID>/<REPO>@<REPO_ID>:ref:refs/heads/main"
      }
    }
  }]
}
```

**The `sub` includes numeric ids, and a policy without them never matches.**
GitHub now issues immutable subject claims, so the token says:

```
repo:ls-falcon@142854534/MoshiMoshi@1398985011:ref:refs/heads/main
```

where `142854534` is the owner id and `1398985011` the repository id. A trust
policy written as `repo:<owner>/<repo>:ref:refs/heads/main` — the form used by older
guides — matches nothing, and STS answers:

```
Not authorized to perform sts:AssumeRoleWithWebIdentity
```

which reads like a permissions problem but is a string mismatch.

Do not guess the ids. Read the value the token actually carried: **CloudTrail →
Event history → `AssumeRoleWithWebIdentity` → the denied event →
`userIdentity.principalId`**, which ends with the subject. Or query GitHub:
`gh api repos/<owner>/<repo> --jq '{owner: .owner.id, repo: .id}'`.

The id form is also the better one to keep: it survives renaming the repository or
transferring it to another account, because ids never change. Only repositories
created before GitHub's rollout still present the plain name form, and they send
only that one.

The `sub` condition is what stops any other repository from assuming the role.

### 7.2 Deploy policy

Still on the role: **Permissions → Add permissions → Create inline policy → JSON**
and use this, replacing the region, account and instance id:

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
      "Resource": "arn:aws:ecr:<AWS_REGION>:<ACCOUNT_ID>:repository/moshimoshi-api"
    },
    {
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": [
        "arn:aws:ssm:<AWS_REGION>::document/AWS-RunShellScript",
        "arn:aws:ec2:<AWS_REGION>:<ACCOUNT_ID>:instance/<INSTANCE_ID>"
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

Name the policy `moshimoshi-api-deploy` and save.

### 7.3 ECR repository

Console: **Elastic Container Registry → Repositories → Create repository**.

- Visibility: Private
- Name: `moshimoshi-api`
- Image scan on push: enabled
- Encryption: default

The registry URL is `<ACCOUNT_ID>.dkr.ecr.<AWS_REGION>.amazonaws.com`.

### 7.4 GitHub variables

In the repository: **Settings → Secrets and variables → Actions → Variables**
tab. Create:

| Variable | Value |
|---|---|
| `AWS_REGION` | your region |
| `EC2_INSTANCE_ID` | the instance id from Part 6 |

The deploy job intentionally has **no GitHub environment**, so the OIDC subject is
`repo:ls-falcon@142854534/MoshiMoshi@1398985011:ref:refs/heads/main` — ids included,
as described in 7.1 — and matches the trust policy. If you later add an environment
for manual approval, add the environment form to the trust policy as well
(`repo:<OWNER>@<OWNER_ID>/<REPO>@<REPO_ID>:environment:production`), otherwise the
job will be rejected.

---

## Part 8 — Environment file on the instance

Console: **Systems Manager → Session Manager → Start session** on the instance.

```bash
sudo -i
umask 077
cat > /etc/moshimoshi/api.env <<'EOF'
NODE_ENV=production
PORT=8080
DATABASE_URL=postgresql://moshimoshi:CHANGE_ME@<rds-endpoint>:5432/moshimoshi?schema=public&sslmode=require
TELNYX_API_KEY=...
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
  Write `KEY=value` with no spaces around `=`, no surrounding quotes, and comments
  only on their own line starting with `#`. Values containing spaces, `?`, `&`,
  `$` or `#` still need no quoting, because the shell never parses this file.
- `FIREBASE_PRIVATE_KEY` must be **one line** with literal `\n`, not a real
  multi-line PEM.
- `TELNYX_PUBLIC_KEY` is the base64 of the raw 32-byte Ed25519 key from the
  Telnyx portal. Without it every webhook returns 401.
- `DISABLE_PERSONAL_LISTS` must be `false` or absent.
- The authoritative list of variables and their meanings is
  `apps/api/.env.example`.

Verify:

```bash
ls -l /etc/moshimoshi/api.env
```

It must be `-rw-------`.

---

## Part 9 — Target group, ALB and DNS

### 9.1 Target group

Console: **EC2 → Target groups → Create target group**.

- Target type: **Instances**
- Name: `moshimoshi-api`
- Protocol: HTTP, port **8080**
- VPC: `moshimoshi`
- Health check path: **`/health`**, matcher 200
- Deregistration delay: **30 seconds**
- Next → register the `moshimoshi-api` instance → Create.

### 9.2 Load balancer

Console: **EC2 → Load balancers → Create load balancer → Application Load Balancer**.

- Name: `moshimoshi-alb`
- Scheme: **Internet-facing**
- IP type: IPv4
- VPC: `moshimoshi`
- Subnets: the two **public** subnets
- Security group: `moshimoshi-alb`

Listeners:

1. **HTTP 80** → default action **Redirect to HTTPS**, port 443, status 301.
2. **HTTPS 443** → default action **Forward** to `moshimoshi-api`; certificate
   from Part 5; security policy
   **`ELBSecurityPolicy-TLS13-1-2-2021-06`**.

Create the load balancer.

After creation: **Attributes → Edit → Connection idle timeout → 120 seconds**, so
the realtime WebSocket is not cut at the default 60 seconds. The app sends a
heartbeat every 30 seconds, so 120 s leaves four intervals of slack.

The ordering matters: the **target's idle timeout must be larger than the load
balancer's**, or the ALB reuses a connection the app has already closed and
returns an intermittent `502` on a healthy API. `apps/api/src/main.ts` sets
`keepAliveTimeout = 130_000` for the 120 s value above. If you raise this attribute
above 130 seconds, raise `keepAliveTimeout` and `headersTimeout` with it.

### 9.3 DNS

Console: **Route 53 → Hosted zones → your zone → Create record**.

- Record name: `api` (for `api.example.com`)
- Record type: A
- Alias: **Yes**
- Route traffic to: **Alias to Application and Classic Load Balancer**, your
  region, `moshimoshi-alb`
- Evaluate target health: Yes

The target stays unhealthy until the first deploy starts the container.

**If DNS is not in Route 53**, create a **CNAME** record at your provider instead:
name `api`, value the ALB's **DNS name** (EC2 → Load balancers → `moshimoshi-alb`
→ DNS name). Alias records are a Route 53 feature; a CNAME is the equivalent. The
Namecheap fields are in **5.5**.

---

## Part 10 — Add the deployment files to the repository

These are code files, not console resources. You can add them in the GitHub web
editor (**Add file → Create new file**) or from your editor.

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

```dockerfile
FROM node:22-bookworm-slim AS build

# Prisma's engines link against libssl; the slim base does not guarantee it, and
# the API calls Telnyx, Firebase and ECR over HTTPS.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@11.5.1 --activate
WORKDIR /repo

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

# Dev dependencies stay: the Prisma CLI is one of them and this image runs
# `prisma migrate deploy`.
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

The image keeps the Prisma CLI because the same image runs migrations. The whole
`dist` directory is copied, not only `main.js`: the webpack build can emit
dynamic chunks, and FCM needs them.

### Deploy script

In **Session Manager** on the instance, create the file with
`sudo vi /usr/local/bin/deploy-api`, paste the block below, save, and run
`sudo chmod 755 /usr/local/bin/deploy-api`:

```bash
#!/usr/bin/env bash
set -euo pipefail

TAG="${1:?usage: deploy-api <image-tag>}"
REGION="${AWS_REGION:-us-east-1}"
REGISTRY="${ECR_REGISTRY:-729297431231.dkr.ecr.us-east-1.amazonaws.com}"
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

Replace the `REGISTRY` default with your account's registry URL.

### GitHub workflow

Edit `.github/workflows/api.yml` in the GitHub web editor.

1. Change the top-level concurrency so a push cannot cancel a running deploy:

```yaml
concurrency:
  group: api-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

2. Append the deploy job, replacing `<ACCOUNT_ID>`:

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
          role-to-assume: arn:aws:iam::<ACCOUNT_ID>:role/moshimoshi-api-deploy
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

The runner uses the AWS CLI internally; you do not install anything locally.

Two details are easy to miss:

- Add `.dockerignore` and `.github/workflows/api.yml` to the `paths:` filters at the
  top of the file. Both change the image without touching `apps/api/**`, so without
  them a run is skipped and the instance keeps the previous image.
- `pnpm lint:workflows` prints `undefined variable "vars"` as a **warning**, not a
  failure. The bundled actionlint is v1.6.22 and predates the `vars` context;
  `scripts/lint-workflows.mjs` treats that exact message as a documented false
  positive.

---

## Part 11 — First deploy

1. **Commit and push the deployment files and the workflow to `main`.**
   The `verify` job must pass before the deploy job runs.
2. Open **GitHub → Actions → api** and watch the run. The deploy job pushes the
   image and sends the SSM command.
3. To see the same command from AWS: **Systems Manager → Run command → Command
   history**, open the invocation for this run. The output ends with
   `deployed <sha>`.
4. In **Session Manager** on the instance:

   ```bash
   docker ps
   curl -sS http://127.0.0.1:8080/health
   ```

5. In the console: **EC2 → Target groups → moshimoshi-api → Targets**. The
   instance should become **healthy**.
6. Open `https://API_HOST/health` in a browser. It should return the API envelope
   with `status: ok`.
7. **Seed the virtual number pool.** There is no seed script. In Session Manager:

   ```bash
   IMAGE="<ACCOUNT_ID>.dkr.ecr.<AWS_REGION>.amazonaws.com/moshimoshi-api:$(cat /opt/moshimoshi/current-tag)"

   docker run --rm -i --env-file /etc/moshimoshi/api.env "$IMAGE" \
     pnpm --filter @moshimoshi/api exec prisma db execute \
       --stdin --schema prisma/schema.prisma <<'SQL'
   INSERT INTO "VirtualNumberPool" (phone_number, is_assigned, created_at)
   VALUES ('+15125550123', false, now());
   SQL
   ```

   Repeat for every number you provisioned in Telnyx.

8. **Register a test account** from the mobile app or by calling the API, and
   confirm a virtual number is assigned.

### Mobile app

Set `EXPO_PUBLIC_API_BASE_URL=https://API_HOST` in `apps/mobile/.env` and restart
Metro or rebuild the app so the new value is inlined. The app must use the ALB
URL, never the instance IP.

### Telnyx portal

1. **Call Control application → Webhook URL**:
   `https://API_HOST/webhooks/telnyx/call-control`.
2. Copy the application id into `TELNYX_CALL_CONTROL_APP_ID`, the credential
   connection id into `TELNYX_CONNECTION_ID`, and the webhook signing public key
   into `TELNYX_PUBLIC_KEY`.
3. Attach the provisioned numbers to the Call Control application.
4. `RINGBACK_TONE_URL` is served by the API at
   `https://API_HOST/telephony/ringback.wav`.
5. Place one real inbound call and confirm the webhook is accepted (no 401) and
   the assistant answers.

---

## Part 12 — Verification checklist

| Check | Where |
|---|---|
| Container running | Session Manager: `docker ps` |
| Local health | Session Manager: `curl http://127.0.0.1:8080/health` |
| Public health | Browser: `https://API_HOST/health` |
| Target healthy | EC2 → Target groups → Targets |
| Certificate issued | Certificate Manager → the `API_HOST` certificate is **Issued** and shows **Exportable: No** |
| DNS resolves | Browser: `https://API_HOST/health` reaches the ALB |
| TLS 1.3 | See `docs/deployment/tls-and-alb.md`; optional local script |
| Webhook accepted | Telnyx portal webhook logs, 2xx not 401 |
| Migrations applied | Next deploy log: “No pending migrations” |
| Number assigned | Register a test account; `User.telnyx_number` populated |
| Secrets file | Session Manager: `ls -l /etc/moshimoshi/api.env` → `600` |
| No open ports | Security groups: only ALB 80/443 public |

---

## Part 13 — Operations from the console

### Logs

Session Manager:

```bash
docker logs --tail 200 moshimoshi-api
```

Optionally install the CloudWatch agent and read logs under **CloudWatch → Log
groups**. The container is not configured with the `awslogs` driver by default.

### Access the database with a DB manager

RDS is in private subnets and its security group accepts 5432 only from the API
instance. The clean way to use DBeaver or pgAdmin is an **SSM port-forwarding
session through that instance**; no RDS port is opened to the internet.

This is the one optional local tool: install **AWS CLI v2** and the **Session
Manager plugin** on your machine. They are not needed for the deployment.

1. Get the database endpoint from **RDS → Databases → moshimoshi-db →
   Connectivity & security → Endpoint**.
2. Start the tunnel, replacing the instance id and endpoint:

   ```bash
   aws ssm start-session \
     --target i-0123456789abcdef0 \
     --document-name AWS-StartPortForwardingSessionToRemoteHost \
     --parameters '{"host":["moshimoshi-db.xxxx.us-east-1.rds.amazonaws.com"],"portNumber":["5432"],"localPortNumber":["5433"]}'
   ```

   On Windows PowerShell, save this as `params.json` and pass
   `--parameters file://C:\path\params.json` instead of the inline JSON:

   ```json
   {
     "host": ["moshimoshi-db.xxxx.us-east-1.rds.amazonaws.com"],
     "portNumber": ["5432"],
     "localPortNumber": ["5433"]
   }
   ```

3. Connect the DB manager to:

   | Field | Value |
   |---|---|
   | Host | `127.0.0.1` |
   | Port | `5433` |
   | Database | `moshimoshi` |
   | User | `moshimoshi` |
   | Password | the RDS master password |
   | SSL | `require` |

   DBeaver URL:
   `jdbc:postgresql://127.0.0.1:5433/moshimoshi?sslmode=require`.
   In pgAdmin, set the host/port above and SSL mode **require**.

4. Keep the session running while the manager is connected; press `Ctrl+C` to
   close it. No security-group change is needed: the tunnel originates from the
   instance, which `moshimoshi-rds` already allows.

Your IAM principal needs `ssm:StartSession` on that instance. An administrator
already has it; the instance role already has SSM core.

**Read-only user (optional).** From the tunnel, run this once as the master user,
replacing the password:

```sql
CREATE ROLE moshimoshi_readonly LOGIN PASSWORD 'CHANGE_ME';
GRANT CONNECT ON DATABASE moshimoshi TO moshimoshi_readonly;
GRANT USAGE ON SCHEMA public TO moshimoshi_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO moshimoshi_readonly;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO moshimoshi_readonly;
```

Use that role for browsing; keep the master user for migrations and maintenance.

**If you insist on a public port**, it is more work than the tunnel because the
database is in private subnets:

1. Create a DB subnet group with public subnets and a route to the internet
   gateway.
2. Set **Publicly accessible = Yes**.
3. Add an inbound rule to `moshimoshi-rds`: TCP 5432 from **your public IP/32**,
   never `0.0.0.0/0`.
4. Require TLS and a strong password.
5. Revert the public setting and the rule after use.

**Strictly console-only alternatives:** Session Manager can open a shell on the
instance; install the PostgreSQL client once
(`sudo dnf install -y postgresql15`) and run `psql` against the endpoint. The
**RDS Query Editor** in the console is another option if you enable the Data API,
but it is a query editor, not a full DB manager.

### Restart

Session Manager:

```bash
docker restart moshimoshi-api
```

### Change an environment variable

1. Session Manager: `sudoedit /etc/moshimoshi/api.env` (keep mode 600).
2. Restart through the deploy script so migrations also run:

```bash
/usr/local/bin/deploy-api "$(cat /opt/moshimoshi/current-tag)"
```

### Roll back

`/opt/moshimoshi/current-tag` holds the tag currently running. The previous
release is the SHA of the last successful deploy in **GitHub → Actions → api** (or
the previous image tag in the ECR repository). To roll back, run that tag from
Session Manager or **Systems Manager → Run command**:

```bash
/usr/local/bin/deploy-api <previous-sha>
```

The deploy script also rolls the container back automatically if the health check
fails during a deploy.

Migrations are forward-only: rolling back the image does not undo a schema
change. Keep migrations backward compatible for one release.

### ECR housekeeping

**ECR → Repositories → moshimoshi-api → Lifecycle policy**: expire untagged
images after 30 days. Keep at least the current and previous release.

### Database backups

**RDS → Databases → moshimoshi-db → Maintenance & backups**: automated backups
are on; take a manual snapshot before risky migrations.

### Alarms

**CloudWatch → Alarms** (optional but recommended):

- Target group `UnHealthyHostCount` > 0.
- ALB `HTTPCode_Target_5XX_Count` above a small threshold.

---

## Part 14 — Troubleshooting

| Symptom | Where to look |
|---|---|
| Every webhook 401 | `TELNYX_PUBLIC_KEY` empty/wrong, or extra whitespace |
| ALB 502 / target unhealthy | Container down, port 8080, or `moshimoshi-api` SG missing 8080 from `moshimoshi-alb` |
| `P1001 Can't reach database` | RDS SG, endpoint, or missing `sslmode=require` |
| `Can't find native module argon2` | Wrong image architecture; use the x86 image on x86 |
| `ERR_MODULE_NOT_FOUND @moshimoshi/shared` | Build did not inline shared; rebuild the image |
| SSM command never runs | Instance not **Managed**, instance profile missing, or no outbound 443 |
| Docker missing after launch | User data runs only on first boot; a failed command aborts it. Check `/var/log/cloud-init-output.log` and run `sudo dnf install -y docker jq && sudo systemctl enable --now docker` |
| Deploy fails with `/opt/moshimoshi/current-tag: No such file or directory` | Same cause: the bootstrap aborted before `mkdir -p /opt/moshimoshi`. Run `sudo install -d -m 700 /opt/moshimoshi`. Newer `deploy-api` creates it itself |
| Unexpected ACM charge ($7 or $79) | The certificate was requested as **exportable**. Not needed for an ALB. Request a non-exportable one, delete the paid one, and open a billing support case for a refund |
| Deploy health check times out | `docker logs moshimoshi-api`; usually a missing env value |
| FCM push fails with a missing webpack chunk | The running process is older than `dist`, or only `main.js` was copied. Restart after building; deploy the whole `apps/api/dist` directory |
| Firebase auth fails | Private key not on one line with literal `\n` |
| Number Lookup 404 | Empty `telnyx_number` row or a number the vendor does not cover |
| `speak` 422 “call is no longer active” | The caller already hung up; expected |

---

## Part 15 — Hardening and cost

Before real users:

- RDS not public, automated backups, deletion protection.
- EC2 IMDSv2 required, EBS encrypted, no SSH inbound, SSM only.
- Deploy role restricted to this repository and instance.
- Secrets only in `/etc/moshimoshi/api.env` (mode 600) or a secrets manager.
- ALB TLS 1.3 policy, HTTP redirect, optional WAF.
- CloudWatch alarms on target health and 5xx.
- `DISABLE_PERSONAL_LISTS=false`.

Rough MVP cost (us-east-1): `t3.small` ≈ $15/month, `db.t4g.micro` ≈ $12, ALB
≈ $18, ECR storage ≈ $1, plus data transfer. A NAT Gateway, if you choose a
private EC2, adds ≈ $32.

---

## Part 16 — Park and restore

Use this when the deployment will be idle for days or weeks. Stop the billable resources without
destroying the setup.

### What can be stopped

| Resource | Action | Cost while parked |
|---|---|---|
| EC2 instance | Stop; never terminate | EBS volume, about $1.60/month |
| RDS instance | Stop temporarily | Storage, about $2.30/month |
| Application Load Balancer | Cannot be stopped; delete or keep | About $17-20/month if kept |
| ECR repository | Keep | Pennies for the image |
| VPC, subnets, security groups, ACM certificate | Keep | No cost |
| Telnyx number | Outside AWS | Still billed by Telnyx |

### Park with the least effort

1. RDS → Databases → `moshimoshi-db` → Actions → Stop temporarily.
2. EC2 → Instances → the instance → Instance state → Stop instance.

About $27/month saved and nothing is lost: the container starts again with the instance
(`--restart unless-stopped`), and the target group re-registers the instance by ID even though
its public IP changes.

### Park with the maximum saving

Do both steps above, then:

3. EC2 → Target groups → delete the `moshimoshi-api` target group (optional, no cost).
4. EC2 → Load balancers → `moshimoshi-alb` → Delete.

The `api` CNAME in Namecheap then points at an ALB that no longer exists, so the hostname stops
resolving. That is expected.

### Restore

1. EC2 → Instance state → Start instance. In Session Manager, wait for `docker ps` to show
   `moshimoshi-api`.
2. RDS → Databases → Start, if it was stopped rather than deleted.
3. If the ALB was deleted, create it again: target group `moshimoshi-api` (HTTP1, port 8080,
   health check `/health`), listener 443 with the existing ACM certificate, security group
   `moshimoshi-alb`.
4. Update the Namecheap CNAME `api` with the new ALB DNS name.
5. Open `https://API_HOST/health` and confirm the target is healthy.

### Do not delete

- The ACM certificate: free, and re-issuing means a new DNS validation.
- The ECR repository: rebuilding and pushing the image is avoidable work.
- The VPC, subnets and security groups: free, and the most tedious to recreate.
- The EBS volume, unless you accept rebuilding the instance.

### While parked

- GitHub deploys fail: SSM cannot run commands on a stopped instance. Do not push `apps/api`
  changes until it is started again.
- Telnyx calls reach nothing: no assistant, no offer, no mailbox. Detach the number in the portal
  if the pause is long.
- RDS restarts itself after seven days. Stop it again, or snapshot and delete if the pause is
  longer.

## Appendix — API environment variables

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

`apps/api/.env.example` remains the authoritative description of each variable.
