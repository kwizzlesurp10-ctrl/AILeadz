# Deploy AILeadz x402 Gateway to Vercel ($0 Free Tier)

This guide deploys the **AILeadz x402 Yield Hub, Paid APIs, and Streamable HTTP `/mcp` server** (`web/`) to Vercel Hobby ($0/month) with zero paid database or LLM dependencies and strict **zero-mock fail-closed** x402 payment verification.

---

## 1. Architecture & Bundle Hygiene

- **Monorepo root configuration** (`vercel.json`):
  - `framework`: `"nextjs"`
  - `installCommand`: `"npm install"` (installs workspace packages `packages/db` + `web`)
  - `buildCommand`: `"npm run build:web"`
  - `outputDirectory`: `"web/.next"`
- **Bundle size protection** (`.vercelignore`):
  - Excludes `livebench/data/agent_data/` (675 MB), `eval/`, `frontend/`, `assets/`, `node_modules/`, and `web/.test-dist/` so deployments stay well below Vercel's 250 MB serverless limit.
  - Compact pre-extracted JSON snapshots (`web/data/*.json`, ~136 KB total) are traced into Next.js API routes via `outputFileTracingIncludes` in `web/next.config.js`.
- **Zero-DB public routes**:
  - `/`, `/api/health`, `/api/x402/*`, `/mcp`, `/.well-known/*`, `/openapi.json`, `/llms.txt`, and `/server.json` never import `@clawwork/db` or require Postgres.

---

## 2. Environment Variables

Configure these in the Vercel dashboard (`Settings -> Environment Variables`) or via `vercel env add`:

| Variable | Required | Default / Example | Purpose |
|---|---|---|---|
| `NEXTAUTH_SECRET` | **Yes (prod)** | `openssl rand -base64 32` | NextAuth JWT signing secret for `/login` and `/dashboard` |
| `X402_FACILITATOR_URL` | Optional | Auto: CDP (`https://api.cdp.coinbase.com/platform/v2/x402`) when `CDP_API_KEY_ID`/`CDP_API_KEY_SECRET` are set, else PayAI (`https://facilitator.payai.network`) | Live x402 v2 Base Mainnet (`eip155:8453`) facilitator base URL (`/verify` and `/settle`) |
| `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET` | Optional | Coinbase CDP API key (Ed25519/ES256) | Enables signed Bearer JWT auth for Coinbase CDP Base Mainnet facilitator |
| `NEXT_PUBLIC_APP_URL` | Optional | `https://your-app.vercel.app` | Canonical origin override for `402` resource URLs and discovery manifests (auto-detected from `Host` / `VERCEL_URL` if unset) |
| `DEMO_AUTH_PASSWORD` | Optional | Strong operator password | Enables Credentials sign-in at `/login` in production |
| `GITHUB_ID` / `GITHUB_SECRET` | Optional | GitHub OAuth app credentials | Enables GitHub OAuth sign-in at `/login` |
| `X402_TRUST_TXT` | Optional | Domain proof string | Served at `GET /.well-known/x402-trust.txt` (`404` when unset) |
| `SEALKEEPER_CLAIM_TXT` | Optional | Claim token string | Served at `GET /.well-known/sealkeeper-claim.txt` (`404` when unset) |
| `SEALKEEPER_CLAIM_EXT_URL` | Optional | `https://sealkeeper.run/ext/claim` | Adds SealKeeper claim extension to `/.well-known/agent-card.json` when set |

> **Fail-Closed Payment Policy (Zero-Mock):**
> All paid endpoints (`/api/x402/lead-score`, `task-quote`, `benchmark-yield`, `property-lead-brief`, `geo-lead-audit`, `market-lead-signal`) and paid MCP tools strictly verify Base Mainnet USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`) payments to `0x0d25A44f74868eCE53B305C97139CF4B62963410` against a live Base Mainnet facilitator (`https://api.cdp.coinbase.com/platform/v2/x402` with CDP JWT credentials, or keyless `https://facilitator.payai.network` by default). Missing, malformed, expired, underpaid, replayed, or unverified `PAYMENT-SIGNATURE` headers fail closed with HTTP `402` and a base64 `PAYMENT-REQUIRED` challenge.

---

## 3. Deploy via Vercel CLI ($0)

```bash
# 1. Verify local typecheck, tests, and Next.js production build
npm install
npm run typecheck -w clawwork-web
npm run test -w clawwork-web
npm run build:web

# 2. Authenticate and link project (run from repo root)
vercel login
vercel link

# 3. Set required production secret
vercel env add NEXTAUTH_SECRET production
# Optional custom facilitator override (auto-selects CDP with keys, else PayAI https://facilitator.payai.network):
# vercel env add X402_FACILITATOR_URL production

# 4. Deploy preview or production
vercel deploy
vercel deploy --prod
```

*(If deploying through the Vercel Git integration instead of CLI, leave **Root Directory** at `.` — `vercel.json` handles monorepo install and `web/.next` output automatically.)*

---

## 4. Post-Deploy Verification Checklist ($0.00 Spent)

Replace `APP_URL` with your live Vercel URL:

```bash
export APP_URL="https://your-app.vercel.app"

# 1. Health & settlement config
curl -sS "$APP_URL/api/health" | jq .

# 2. Discovery surfaces (x402, MCP Browser-GET without 308 redirect, OpenAPI, llms.txt)
curl -sS "$APP_URL/.well-known/x402" | jq '{payTo, networks, asset, skuCount: (.catalog | length)}'
curl -sS -o /dev/null -w "%{http_code}\n" "$APP_URL/mcp"   # Expect 200
curl -sS -o /dev/null -w "%{http_code}\n" "$APP_URL/mcp/"  # Expect 200 (no 308 redirect)
curl -sS "$APP_URL/server.json" | jq '{name, version, descriptionLength: (.description | length)}'

# 3. Verify fail-closed HTTP 402 challenge on paid SKU (verify-before-compute)
curl -i -sS -X POST "$APP_URL/api/x402/lead-score" -H "Content-Type: application/json" -d '{}'
# Expect: HTTP/2 402, PAYMENT-REQUIRED header, payTo: 0x0d25A44f74868eCE53B305C97139CF4B62963410

# 4. Verify fail-closed 402 rejection on invalid PAYMENT-SIGNATURE
curl -i -sS -X POST "$APP_URL/api/x402/lead-score" \
  -H "Content-Type: application/json" \
  -H "PAYMENT-SIGNATURE: invalid-signature" \
  -d '{"brief":"test"}'
# Expect: HTTP/2 402

# 5. Non-spending live upstream 402 discovery probe ($0 spent)
curl -sS -X POST "$APP_URL/api/x402/upstreams/probe" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://x402-mcp.onrender.com/mn/property-check?address=1700+Penn+Ave+N","method":"GET","mode":"discover"}' | jq '{ok, mode, spentAtomic, status, terms}'
```
