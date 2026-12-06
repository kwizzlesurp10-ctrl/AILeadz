import { signCdpJwt } from "./cdp-jwt";
import {
  getCdpCredentials,
  getFacilitatorUrl,
  getSkuConfig,
  type SkuConfig,
  type SkuId,
  X402_ASSET,
  X402_CHALLENGE_HEADER,
  X402_EXTRA,
  X402_LEGACY_PAYMENT_HEADER,
  X402_MAX_TIMEOUT_SECONDS,
  X402_NETWORK,
  X402_PAY_TO,
  X402_PAYMENT_HEADER,
  X402_RECEIPT_HEADER,
  X402_SCHEME,
  X402_VERSION,
} from "./config";

const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const MAX_REPLAY_CACHE_ENTRIES = 10_000;
const MAX_AUTH_WINDOW_SECONDS = 3600;

export interface PaymentRequirement {
  scheme: typeof X402_SCHEME;
  network: typeof X402_NETWORK;
  amount: string;
  maxAmountRequired: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
}

export interface PaymentRequiredChallenge {
  x402Version: typeof X402_VERSION;
  error: string;
  resource: {
    url: string;
    description: string;
    mimeType: "application/json";
  };
  accepts: PaymentRequirement[];
  extensions?: {
    bazaar?: {
      info: {
        input: Record<string, unknown>;
        output: Record<string, unknown>;
      };
      schema: Record<string, unknown>;
    };
  };
}

export interface PaymentAuthorization {
  from: string;
  to: string;
  value: string;
  validAfter: string | number;
  validBefore: string | number;
  nonce: string;
}

export interface PaymentPayload {
  x402Version: number;
  accepted: {
    scheme: string;
    network: string;
    amount?: string;
    maxAmountRequired?: string;
    asset: string;
    payTo: string;
  };
  payload: {
    signature: string;
    authorization: PaymentAuthorization;
  };
}

export interface PaymentReceipt {
  success: true;
  transaction: string;
  network: typeof X402_NETWORK;
  payer: string;
  payTo: string;
  asset: string;
  amount: string;
  mode: "facilitator";
  settledAt: string;
}

export type VerifyPaymentResult =
  | {
      ok: true;
      mode: "facilitator";
      payer: string;
      amount: string;
      transaction: string;
      receipt: PaymentReceipt;
      receiptHeader: string;
    }
  | {
      ok: false;
      status: 402 | 502 | 503;
      code: string;
      message: string;
      challenge: PaymentRequiredChallenge;
      challengeHeader: string;
    };

export interface X402VerifiedContext {
  sku: SkuConfig;
  resourceUrl: string;
  payment: {
    mode: "facilitator";
    payer: string;
    amount: string;
    transaction: string;
    receipt: PaymentReceipt;
    receiptHeader: string;
  };
}

// Bounded per-instance replay protection store keyed by `${from.toLowerCase()}:${nonce.toLowerCase()}`
const replayCache = new Map<string, number>();

function pruneReplayCache(nowMs: number): void {
  for (const [key, expiresAtMs] of replayCache.entries()) {
    if (expiresAtMs <= nowMs) {
      replayCache.delete(key);
    }
  }
  while (replayCache.size >= MAX_REPLAY_CACHE_ENTRIES) {
    const oldestKey = replayCache.keys().next().value;
    if (oldestKey === undefined) break;
    replayCache.delete(oldestKey);
  }
}

export function clearReplayCacheForTests(): void {
  replayCache.clear();
}

export function getReplayCacheSize(): number {
  return replayCache.size;
}

export function encodeBase64Json(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

export function decodeBase64OrJson<T = unknown>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      return null;
    }
  }

  try {
    const normalizedB64 = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = Buffer.from(normalizedB64, "base64").toString("utf8");
    if (!decoded.trim().startsWith("{") && !decoded.trim().startsWith("[")) {
      return null;
    }
    return JSON.parse(decoded) as T;
  } catch {
    return null;
  }
}

export function buildOriginFromRequest(req?: Request): string {
  if (req) {
    const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const hostHeader = req.headers.get("host")?.trim();
    const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();

    if (forwardedHost) {
      const proto =
        forwardedProto === "http" || forwardedProto === "https"
          ? forwardedProto
          : forwardedHost.startsWith("localhost") || forwardedHost.startsWith("127.0.0.1")
            ? "http"
            : "https";
      return `${proto}://${forwardedHost}`;
    }

    if (hostHeader) {
      let proto = "https";
      try {
        const parsed = new URL(req.url);
        proto = parsed.protocol.replace(/:$/, "") || proto;
      } catch {
        proto =
          hostHeader.startsWith("localhost") || hostHeader.startsWith("127.0.0.1")
            ? "http"
            : "https";
      }
      return `${proto}://${hostHeader}`;
    }

    try {
      const parsed = new URL(req.url);
      if (parsed.origin && parsed.origin !== "null") {
        return parsed.origin;
      }
    } catch {
      // Fall through to env origin
    }
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (appUrl) {
    return appUrl.replace(/\/+$/, "");
  }
  const vercelUrl = process.env.VERCEL_URL?.trim();
  if (vercelUrl) {
    const normalized = vercelUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    return `https://${normalized}`;
  }
  return "http://localhost:3000";
}

export function buildResourceUrl(
  reqOrOrigin: Request | string | undefined,
  skuOrPath: SkuConfig | string
): string {
  const path = typeof skuOrPath === "string" ? skuOrPath : skuOrPath.httpPath;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const origin =
    typeof reqOrOrigin === "string"
      ? reqOrOrigin.replace(/\/+$/, "")
      : buildOriginFromRequest(reqOrOrigin);
  return `${origin}${normalizedPath}`;
}

export function buildPaymentChallenge(
  sku: SkuConfig,
  resourceUrl: string,
  errorMessage = "Payment Required"
): PaymentRequiredChallenge {
  return {
    x402Version: X402_VERSION,
    error: errorMessage,
    resource: {
      url: resourceUrl,
      description: sku.description,
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: X402_SCHEME,
        network: X402_NETWORK,
        amount: sku.atomicAmount,
        maxAmountRequired: sku.atomicAmount,
        asset: X402_ASSET,
        payTo: X402_PAY_TO,
        maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
        extra: { ...X402_EXTRA },
      },
    ],
    extensions: {
      bazaar: {
        info: {
          input: {
            type: "http",
            method: sku.method,
            bodyType: "json",
            body: sku.sampleInput,
          },
          output: {
            type: "json",
            example: sku.outputSchema,
          },
        },
        schema: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
          properties: {
            input: {
              type: "object",
              properties: {
                type: { type: "string", const: "http" },
                method: { type: "string", enum: [sku.method] },
                bodyType: { type: "string", enum: ["json"] },
                body: sku.inputSchema,
              },
              required: ["type", "method", "bodyType", "body"],
              additionalProperties: false,
            },
            output: sku.outputSchema,
          },
          required: ["input"],
        },
      },
    },
  };
}

export function build402Response(challenge: PaymentRequiredChallenge): Response {
  const encoded = encodeBase64Json(challenge);
  return new Response(JSON.stringify(challenge), {
    status: 402,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      [X402_CHALLENGE_HEADER]: encoded,
    },
  });
}

export function create402ChallengeResponse(
  req: Request,
  skuOrId: SkuConfig | SkuId,
  errorMessage = "Payment Required"
): Response {
  const sku = typeof skuOrId === "string" ? getSkuConfig(skuOrId) : skuOrId;
  if (!sku) {
    return jsonErrorResponse(404, "invalid_request", `Unknown x402 SKU: ${String(skuOrId)}`);
  }
  const resourceUrl = buildResourceUrl(req, sku);
  const challenge = buildPaymentChallenge(sku, resourceUrl, errorMessage);
  return build402Response(challenge);
}

export function jsonErrorResponse(status: number, code: string, message: string): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      error: {
        code,
        message,
      },
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    }
  );
}

export function extractPaymentHeader(req: Request): string | null {
  return (
    req.headers.get(X402_PAYMENT_HEADER) ??
    req.headers.get(X402_PAYMENT_HEADER.toLowerCase()) ??
    req.headers.get(X402_LEGACY_PAYMENT_HEADER) ??
    req.headers.get(X402_LEGACY_PAYMENT_HEADER.toLowerCase()) ??
    null
  );
}

export function parsePaymentPayload(
  input: string | Record<string, unknown> | null | undefined
): PaymentPayload | null {
  if (!input) return null;
  let obj: unknown = input;
  if (typeof input === "string") {
    obj = decodeBase64OrJson(input);
  }
  if (!obj || typeof obj !== "object") return null;

  const candidate = obj as Record<string, unknown>;
  const accepted = candidate.accepted as Record<string, unknown> | undefined;
  const payload = candidate.payload as Record<string, unknown> | undefined;
  const auth = payload?.authorization as Record<string, unknown> | undefined;

  if (
    !accepted ||
    typeof accepted !== "object" ||
    !payload ||
    typeof payload !== "object" ||
    !auth ||
    typeof auth !== "object"
  ) {
    return null;
  }

  return candidate as unknown as PaymentPayload;
}

export function encodeReceiptHeader(receipt: PaymentReceipt): string {
  return encodeBase64Json(receipt);
}

function parseBigIntStrict(raw: unknown): bigint | null {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 0) return null;
    return BigInt(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    try {
      return BigInt(trimmed);
    } catch {
      return null;
    }
  }
  return null;
}

function parseUnixSec(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^-?\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

async function verifyAndSettleViaFacilitator(
  facilitatorUrl: string,
  paymentPayload: PaymentPayload,
  requirement: PaymentRequirement,
  fetchImpl: typeof fetch
): Promise<
  | { ok: true; transaction: string }
  | { ok: false; status: 402 | 502 | 503; code: string; message: string }
> {
  const usesCoinbaseCdp = facilitatorUrl.includes("api.cdp.coinbase.com");
  const cdpCreds = getCdpCredentials();
  if (usesCoinbaseCdp && !cdpCreds) {
    return {
      ok: false,
      status: 503,
      code: "facilitator_auth_required",
      message: "CDP_API_KEY_ID and CDP_API_KEY_SECRET are required for Coinbase CDP facilitator",
    };
  }

  const buildHeaders = (endpointUrl: string): Record<string, string> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cdpCreds) {
      headers.Authorization = `Bearer ${signCdpJwt({
        keyId: cdpCreds.keyId,
        keySecret: cdpCreds.keySecret,
        requestMethod: "POST",
        requestUrl: endpointUrl,
      })}`;
    }
    return headers;
  };

  const body = JSON.stringify({
    x402Version: X402_VERSION,
    paymentPayload,
    paymentRequirements: requirement,
  });

  try {
    const verifyUrl = `${facilitatorUrl}/verify`;
    const verifyRes = await fetchImpl(verifyUrl, {
      method: "POST",
      headers: buildHeaders(verifyUrl),
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
    });

    if (!verifyRes.ok) {
      const status = verifyRes.status >= 500 ? 502 : 402;
      return {
        ok: false,
        status,
        code: "facilitator_verify_failed",
        message: `Facilitator /verify rejected payment with HTTP ${verifyRes.status}`,
      };
    }

    const verifyJson = (await verifyRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!verifyJson || verifyJson.isValid !== true) {
      if (verifyJson?.valid !== true) {
        return {
          ok: false,
          status: 402,
          code: "facilitator_invalid_payment",
          message: String(
            verifyJson?.invalidReason || verifyJson?.error || "Facilitator rejected payment"
          ),
        };
      }
    }

    const settleUrl = `${facilitatorUrl}/settle`;
    const settleRes = await fetchImpl(settleUrl, {
      method: "POST",
      headers: buildHeaders(settleUrl),
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
    });

    if (!settleRes.ok) {
      const status = settleRes.status >= 500 ? 502 : 402;
      return {
        ok: false,
        status,
        code: "facilitator_settle_failed",
        message: `Facilitator /settle rejected payment with HTTP ${settleRes.status}`,
      };
    }

    const settleJson = (await settleRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!settleJson || settleJson.success !== true) {
      return {
        ok: false,
        status: 402,
        code: "facilitator_settle_failed",
        message: String(
          settleJson?.errorReason || settleJson?.error || "Facilitator settlement failed"
        ),
      };
    }

    const tx =
      typeof settleJson.transaction === "string" && settleJson.transaction.trim()
        ? settleJson.transaction.trim()
        : typeof settleJson.txHash === "string" && settleJson.txHash.trim()
          ? settleJson.txHash.trim()
          : "";
    if (!tx) {
      return {
        ok: false,
        status: 402,
        code: "facilitator_missing_transaction",
        message: "Facilitator settlement did not return a transaction hash",
      };
    }

    return { ok: true, transaction: tx };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: "facilitator_unreachable",
      message: err instanceof Error ? err.message : "Failed to reach x402 facilitator",
    };
  }
}

export async function verifyX402Payment(params: {
  sku: SkuConfig;
  paymentInput: string | Record<string, unknown> | null | undefined;
  resourceUrl: string;
  nowSec?: number;
  fetchImpl?: typeof fetch;
}): Promise<VerifyPaymentResult> {
  const { sku, paymentInput, resourceUrl } = params;
  const challenge = buildPaymentChallenge(sku, resourceUrl);

  const fail = (
    code: string,
    message: string,
    status: 402 | 502 | 503 = 402
  ): VerifyPaymentResult => {
    const errChallenge = buildPaymentChallenge(sku, resourceUrl, message);
    return {
      ok: false,
      status,
      code,
      message,
      challenge: errChallenge,
      challengeHeader: encodeBase64Json(errChallenge),
    };
  };

  if (!paymentInput) {
    return fail("payment_required", "Payment Required: missing PAYMENT-SIGNATURE", 402);
  }

  const parsed = parsePaymentPayload(paymentInput);
  if (!parsed) {
    return fail("invalid_payment_payload", "Invalid x402 payment payload encoding", 402);
  }

  if (parsed.x402Version !== X402_VERSION) {
    return fail("unsupported_x402_version", `Expected x402Version ${X402_VERSION}`, 402);
  }

  const { accepted, payload } = parsed;
  const auth = payload.authorization;

  if (accepted.scheme !== X402_SCHEME) {
    return fail("invalid_payment_scheme", `Unsupported payment scheme: ${String(accepted.scheme)}`, 402);
  }
  if (accepted.network !== X402_NETWORK) {
    return fail("invalid_payment_network", `Unsupported payment network: ${String(accepted.network)}`, 402);
  }

  if (
    typeof accepted.asset !== "string" ||
    !EVM_ADDRESS_RE.test(accepted.asset) ||
    accepted.asset.toLowerCase() !== X402_ASSET.toLowerCase()
  ) {
    return fail("invalid_payment_asset", `Payment asset must be Base USDC (${X402_ASSET})`, 402);
  }

  if (
    typeof accepted.payTo !== "string" ||
    !EVM_ADDRESS_RE.test(accepted.payTo) ||
    accepted.payTo.toLowerCase() !== X402_PAY_TO.toLowerCase()
  ) {
    return fail("invalid_pay_to", `Payment payTo must equal ${X402_PAY_TO}`, 402);
  }

  if (
    typeof auth.from !== "string" ||
    !EVM_ADDRESS_RE.test(auth.from) ||
    typeof auth.to !== "string" ||
    !EVM_ADDRESS_RE.test(auth.to) ||
    auth.to.toLowerCase() !== X402_PAY_TO.toLowerCase()
  ) {
    return fail("invalid_authorization_parties", "Invalid payer or recipient EVM address", 402);
  }

  if (typeof auth.nonce !== "string" || auth.nonce.trim().length < 8) {
    return fail("invalid_payment_nonce", "Payment authorization nonce is missing or too short", 402);
  }

  if (typeof payload.signature !== "string" || !payload.signature.trim()) {
    return fail("invalid_payment_signature", "Payment signature is missing", 402);
  }

  if (payload.signature.trim().startsWith("hmac-sha256:")) {
    return fail("invalid_payment_signature", "Mock HMAC signatures are not accepted", 402);
  }

  const requiredAtomic = BigInt(sku.atomicAmount);
  const authValue = parseBigIntStrict(auth.value);
  if (authValue === null || authValue < requiredAtomic) {
    return fail(
      "insufficient_payment_amount",
      `Payment value must be at least ${sku.atomicAmount} atomic USDC`,
      402
    );
  }

  const acceptedAmountRaw = accepted.amount ?? accepted.maxAmountRequired;
  if (acceptedAmountRaw !== undefined) {
    const acceptedAtomic = parseBigIntStrict(acceptedAmountRaw);
    if (acceptedAtomic === null || acceptedAtomic < requiredAtomic) {
      return fail(
        "insufficient_payment_amount",
        `Accepted amount must be at least ${sku.atomicAmount} atomic USDC`,
        402
      );
    }
  }

  const validAfter = parseUnixSec(auth.validAfter);
  const validBefore = parseUnixSec(auth.validBefore);
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);

  if (validAfter === null || validBefore === null || validBefore <= validAfter) {
    return fail("invalid_authorization_window", "Invalid validAfter/validBefore window", 402);
  }
  if (validBefore - validAfter > MAX_AUTH_WINDOW_SECONDS) {
    return fail(
      "authorization_window_too_long",
      `Authorization window cannot exceed ${MAX_AUTH_WINDOW_SECONDS} seconds`,
      402
    );
  }
  if (nowSec < validAfter) {
    return fail("payment_not_yet_valid", "Payment authorization is not yet valid", 402);
  }
  if (nowSec >= validBefore) {
    return fail("payment_expired", "Payment authorization has expired", 402);
  }

  const nowMs = nowSec * 1000;
  pruneReplayCache(nowMs);
  const replayKey = `${auth.from.toLowerCase()}:${auth.nonce.toLowerCase()}`;
  const existingExpiry = replayCache.get(replayKey);
  if (existingExpiry !== undefined && existingExpiry > nowMs) {
    return fail("payment_nonce_replayed", "payment_nonce_replayed", 402);
  }

  const facilitatorUrl = getFacilitatorUrl();
  if (!facilitatorUrl) {
    return fail(
      "facilitator_unconfigured",
      "X402_FACILITATOR_URL is empty or unconfigured for live settlement",
      503
    );
  }

  const res = await verifyAndSettleViaFacilitator(
    facilitatorUrl,
    parsed,
    challenge.accepts[0],
    params.fetchImpl ?? fetch
  );
  if (!res.ok) {
    return fail(res.code, res.message, res.status);
  }

  // Record nonce after facilitator verification & settlement succeed to prevent replay.
  pruneReplayCache(nowMs);
  replayCache.set(replayKey, validBefore * 1000);

  const receipt: PaymentReceipt = {
    success: true,
    transaction: res.transaction,
    network: X402_NETWORK,
    payer: auth.from,
    payTo: X402_PAY_TO,
    asset: X402_ASSET,
    amount: String(auth.value),
    mode: "facilitator",
    settledAt: new Date(nowMs).toISOString(),
  };

  return {
    ok: true,
    mode: "facilitator",
    payer: auth.from,
    amount: String(auth.value),
    transaction: res.transaction,
    receipt,
    receiptHeader: encodeReceiptHeader(receipt),
  };
}

export function withX402Payment(
  skuOrId: SkuConfig | SkuId,
  handler: (req: Request, ctx: X402VerifiedContext) => Promise<Response> | Response
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    const sku = typeof skuOrId === "string" ? getSkuConfig(skuOrId) : skuOrId;
    if (!sku) {
      return jsonErrorResponse(404, "invalid_request", `Unknown x402 SKU: ${String(skuOrId)}`);
    }

    const resourceUrl = buildResourceUrl(req, sku);
    const paymentHeader = extractPaymentHeader(req);

    // Verify x402 payment BEFORE reading or validating the request JSON body.
    const verified = await verifyX402Payment({
      sku,
      paymentInput: paymentHeader,
      resourceUrl,
    });

    if (!verified.ok) {
      if (verified.status === 402) {
        return build402Response(verified.challenge);
      }
      return jsonErrorResponse(verified.status, verified.code, verified.message);
    }

    const response = await handler(req, {
      sku,
      resourceUrl,
      payment: {
        mode: verified.mode,
        payer: verified.payer,
        amount: verified.amount,
        transaction: verified.transaction,
        receipt: verified.receipt,
        receiptHeader: verified.receiptHeader,
      },
    });

    // Attach PAYMENT-RESPONSE receipt on successful responses (safely cloning headers if immutable).
    if (response.status >= 200 && response.status < 400) {
      const headers = new Headers(response.headers);
      headers.set(X402_RECEIPT_HEADER, verified.receiptHeader);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }

    return response;
  };
}
