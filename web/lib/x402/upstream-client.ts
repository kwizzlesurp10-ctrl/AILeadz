import rawManifest from "../../data/kwizzlesurp-manifest.json";
import {
  X402_ASSET,
  X402_CHALLENGE_HEADER,
  X402_NETWORK,
  X402_PAY_TO,
  X402_PAYMENT_HEADER,
  X402_RECEIPT_HEADER,
  X402_SCHEME,
  X402_VERSION,
} from "./config";
import {
  decodeBase64OrJson,
  type PaymentRequiredChallenge,
  type PaymentReceipt,
} from "./protocol";

export const MAX_UPSTREAM_BODY_BYTES = 262_144; // 256 KB
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 5_000;

export const ALLOWED_UPSTREAM_HOSTNAMES = new Set<string>([
  "x402-mcp.onrender.com",
  "mcp.kwizzlesurp.com",
  "alpha-sentinel-mcp.vercel.app",
  "sentinel.kwizzlesurp.com",
  "x402orcle.vercel.app",
  "oracle.kwizzlesurp.com",
  "apexseo-geo-mcp.vercel.app",
  "civicpulse.kwizzlesurp.com",
  "civicpulse-402.vercel.app",
  "x402-crediting-swarm.vercel.app",
  "kwizzlesurp.com",
]);

export type UpstreamMode = "discover" | "passthrough";

export interface ManifestOriginSummary {
  id: string;
  discovery_url: string;
  ok: boolean;
  upstream_service: string | null;
  base_url: string | null;
  paid_resource_count: number;
}

export interface ManifestResourceDetail {
  name: string;
  url: string;
  method: string;
  network: string;
  source_service: string;
  source_discovery: string;
  price: string;
  price_usdc?: number;
  price_usd?: number;
  amount?: string;
  atomic_amount?: string;
  description: string;
  params?: Record<string, unknown>;
  tags?: string[];
}

export interface KwizzlesurpManifest {
  version: number;
  x402_version: number;
  service: string;
  name: string;
  base_url: string;
  networks: string[];
  asset: string;
  asset_symbol: string;
  payTo: string;
  payment_header: string;
  challenge_header: string;
  receipt_header: string;
  docs: string;
  agent_card: string;
  mcp: { manifest: string };
  discovery: Record<string, string>;
  aggregated_from: ManifestOriginSummary[];
  generated_at: string;
  resources: string[];
  resource_details: ManifestResourceDetail[];
  catalog: ManifestResourceDetail[];
}

export type UpstreamErrorCode =
  | "invalid_request"
  | "upstream_origin_not_allowed"
  | "upstream_unreachable";

export class UpstreamSecurityError extends Error {
  readonly code: UpstreamErrorCode;
  readonly status: number;

  constructor(code: UpstreamErrorCode, message: string, status = 400) {
    super(message);
    this.name = "UpstreamSecurityError";
    this.code = code;
    this.status = status;
  }
}

export interface UpstreamResponse {
  status: number;
  headers: Record<string, string>;
  bodyText: string;
}

export interface UpstreamChallengeTerms {
  x402Version: number | null;
  scheme: string | null;
  network: string | null;
  asset: string | null;
  payTo: string | null;
  amount: string | null;
  resourceUrl: string | null;
  matchesKwizzlesurpTerms: boolean;
}

export interface UpstreamProbeResult {
  ok: boolean;
  mode: "discover";
  spentAtomic: "0";
  url: string;
  status: number;
  challenge: PaymentRequiredChallenge | null;
  terms: UpstreamChallengeTerms | null;
  bodyJson: unknown;
  bodyText: string;
}

export interface UpstreamExecutionResult {
  ok: boolean;
  mode: UpstreamMode;
  spentAtomic: string;
  url: string;
  upstreamStatus: number;
  challenge: PaymentRequiredChallenge | null;
  terms: UpstreamChallengeTerms | null;
  receipt: PaymentReceipt | null;
  data: unknown;
}

const manifest = rawManifest as unknown as KwizzlesurpManifest;

export function getBundledManifest(): KwizzlesurpManifest {
  return manifest;
}

export function getUpstreamOrigins(): ManifestOriginSummary[] {
  return manifest.aggregated_from;
}

export function getUpstreamResources(sourceService?: string): ManifestResourceDetail[] {
  if (!sourceService) {
    return manifest.resource_details;
  }
  const normalized = sourceService.trim().toLowerCase();
  return manifest.resource_details.filter(
    (item) => item.source_service.toLowerCase() === normalized
  );
}

export function findUpstreamResource(urlOrName: string): ManifestResourceDetail | undefined {
  const target = urlOrName.trim();
  const targetLower = target.toLowerCase();
  let targetOriginPath = "";
  try {
    const parsed = new URL(target);
    targetOriginPath = `${parsed.origin}${parsed.pathname}`.toLowerCase();
  } catch {
    targetOriginPath = "";
  }

  return manifest.resource_details.find((item) => {
    if (item.name.toLowerCase() === targetLower) return true;
    if (item.url.toLowerCase() === targetLower) return true;
    if (targetOriginPath && item.url.toLowerCase() === targetOriginPath) return true;
    return false;
  });
}

export function validateUpstreamUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UpstreamSecurityError("invalid_request", `Invalid upstream URL: ${rawUrl}`, 400);
  }

  if (parsed.protocol !== "https:") {
    throw new UpstreamSecurityError(
      "upstream_origin_not_allowed",
      `Upstream URL must use https: protocol (${parsed.protocol})`,
      400
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new UpstreamSecurityError(
      "upstream_origin_not_allowed",
      "Upstream URL must not contain embedded credentials",
      400
    );
  }
  if (parsed.port !== "") {
    throw new UpstreamSecurityError(
      "upstream_origin_not_allowed",
      `Upstream URL must not specify a custom port (${parsed.port})`,
      400
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_UPSTREAM_HOSTNAMES.has(host)) {
    throw new UpstreamSecurityError(
      "upstream_origin_not_allowed",
      `Upstream hostname '${host}' is not in the trusted KwizzleSurp allowlist`,
      400
    );
  }

  return parsed;
}

export function isAllowedUpstreamUrl(rawUrl: string): boolean {
  try {
    validateUpstreamUrl(rawUrl);
    return true;
  } catch {
    return false;
  }
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = res.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new UpstreamSecurityError(
        "upstream_unreachable",
        `Upstream response exceeded ${maxBytes} byte limit (Content-Length: ${declared})`,
        502
      );
    }
  }

  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new UpstreamSecurityError(
        "upstream_unreachable",
        `Upstream response exceeded ${maxBytes} byte limit`,
        502
      );
    }
    return buf.toString("utf8");
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new UpstreamSecurityError(
          "upstream_unreachable",
          `Upstream response exceeded ${maxBytes} byte limit`,
          502
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString(
    "utf8"
  );
}

export async function safeUpstreamFetch(
  rawUrl: string,
  options?: {
    method?: "GET" | "POST";
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
    maxBodyBytes?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<UpstreamResponse> {
  const parsed = validateUpstreamUrl(rawUrl);
  const method = options?.method ?? "GET";
  const timeoutMs = options?.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const maxBodyBytes = options?.maxBodyBytes ?? MAX_UPSTREAM_BODY_BYTES;
  const fetchImpl = options?.fetchImpl ?? fetch;

  const headers = new Headers(options?.headers ?? {});
  let serializedBody: string | undefined;
  if (options?.body !== undefined && method !== "GET") {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    serializedBody =
      typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }

  let res: Response;
  try {
    res = await fetchImpl(parsed.toString(), {
      method,
      headers,
      body: serializedBody,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof UpstreamSecurityError) throw err;
    throw new UpstreamSecurityError(
      "upstream_unreachable",
      err instanceof Error ? err.message : "Upstream request failed",
      502
    );
  }

  if ((res.status >= 300 && res.status < 400) || res.type === "opaqueredirect") {
    throw new UpstreamSecurityError(
      "upstream_origin_not_allowed",
      `Upstream redirect (HTTP ${res.status}) rejected by SSRF policy`,
      400
    );
  }

  const bodyText = await readBoundedResponseText(res, maxBodyBytes);
  const responseHeaders: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    responseHeaders[key.toLowerCase()] = value;
  });

  return {
    status: res.status,
    headers: responseHeaders,
    bodyText,
  };
}

function getHeaderIgnoreCase(
  headers: Record<string, string>,
  headerName: string
): string | undefined {
  const target = headerName.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return v;
    }
  }
  return undefined;
}

export function extractChallengeFromResponse(
  res: UpstreamResponse
): PaymentRequiredChallenge | null {
  const headerVal = getHeaderIgnoreCase(res.headers, X402_CHALLENGE_HEADER);
  if (headerVal) {
    const parsedHeader = decodeBase64OrJson<PaymentRequiredChallenge>(headerVal);
    if (parsedHeader && typeof parsedHeader === "object") {
      return parsedHeader;
    }
  }

  const parsedBody = decodeBase64OrJson<PaymentRequiredChallenge>(res.bodyText);
  if (
    parsedBody &&
    typeof parsedBody === "object" &&
    ("accepts" in parsedBody || "x402Version" in parsedBody)
  ) {
    return parsedBody;
  }

  return null;
}

export function inspectChallengeTerms(
  challenge: PaymentRequiredChallenge | null
): UpstreamChallengeTerms | null {
  if (!challenge) return null;
  const firstAccept = Array.isArray(challenge.accepts) ? challenge.accepts[0] : undefined;
  const amount = firstAccept?.amount ?? firstAccept?.maxAmountRequired ?? null;
  const payTo = firstAccept?.payTo ?? null;
  const network = firstAccept?.network ?? null;
  const asset = firstAccept?.asset ?? null;
  const scheme = firstAccept?.scheme ?? null;

  const matchesKwizzlesurpTerms = Boolean(
    challenge.x402Version === X402_VERSION &&
      scheme === X402_SCHEME &&
      network === X402_NETWORK &&
      typeof payTo === "string" &&
      payTo.toLowerCase() === X402_PAY_TO.toLowerCase() &&
      typeof asset === "string" &&
      asset.toLowerCase() === X402_ASSET.toLowerCase() &&
      typeof amount === "string" &&
      /^\d+$/.test(amount)
  );

  return {
    x402Version: typeof challenge.x402Version === "number" ? challenge.x402Version : null,
    scheme,
    network,
    asset,
    payTo,
    amount,
    resourceUrl: challenge.resource?.url ?? null,
    matchesKwizzlesurpTerms,
  };
}

export async function probeUpstream402(
  rawUrl: string,
  options?: {
    method?: "GET" | "POST";
    body?: unknown;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<UpstreamProbeResult> {
  const parsed = validateUpstreamUrl(rawUrl);
  const resourceMeta = findUpstreamResource(parsed.toString());
  const method =
    options?.method ?? (resourceMeta?.method === "POST" ? "POST" : "GET");

  const res = await safeUpstreamFetch(parsed.toString(), {
    method,
    body: options?.body,
    timeoutMs: options?.timeoutMs,
    fetchImpl: options?.fetchImpl,
  });

  const challenge = extractChallengeFromResponse(res);
  const terms = inspectChallengeTerms(challenge);
  const bodyJson = decodeBase64OrJson<unknown>(res.bodyText);

  return {
    ok: res.status === 402 || (res.status >= 200 && res.status < 300),
    mode: "discover",
    spentAtomic: "0",
    url: parsed.toString(),
    status: res.status,
    challenge,
    terms,
    bodyJson,
    bodyText: res.bodyText,
  };
}

export async function executeUpstreamWithX402(options: {
  url: string;
  method?: "GET" | "POST";
  body?: unknown;
  paymentSignature?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<UpstreamExecutionResult> {
  const parsed = validateUpstreamUrl(options.url);
  const resourceMeta = findUpstreamResource(parsed.toString());
  const method =
    options.method ?? (resourceMeta?.method === "POST" ? "POST" : "GET");

  const sig = options.paymentSignature?.trim();
  if (!sig) {
    const probe = await probeUpstream402(parsed.toString(), {
      method,
      body: options.body,
      timeoutMs: options.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
    return {
      ok: probe.ok,
      mode: "discover",
      spentAtomic: "0",
      url: probe.url,
      upstreamStatus: probe.status,
      challenge: probe.challenge,
      terms: probe.terms,
      receipt: null,
      data: probe.bodyJson ?? { raw: probe.bodyText },
    };
  }

  const paidRes = await safeUpstreamFetch(parsed.toString(), {
    method,
    headers: {
      accept: "application/json",
      [X402_PAYMENT_HEADER]: sig,
    },
    body: options.body,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
  });

  const challenge = paidRes.status === 402 ? extractChallengeFromResponse(paidRes) : null;
  const terms = inspectChallengeTerms(challenge);
  const receiptHeader = getHeaderIgnoreCase(paidRes.headers, X402_RECEIPT_HEADER);
  const receipt = receiptHeader ? decodeBase64OrJson<PaymentReceipt>(receiptHeader) : null;
  const data = decodeBase64OrJson<unknown>(paidRes.bodyText) ?? paidRes.bodyText;

  return {
    ok: paidRes.status >= 200 && paidRes.status < 300,
    mode: "passthrough",
    spentAtomic: receipt?.amount ?? "0",
    url: parsed.toString(),
    upstreamStatus: paidRes.status,
    challenge,
    terms,
    receipt,
    data,
  };
}
