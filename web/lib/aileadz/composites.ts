import {
  computeSpreadBpsFloor,
  toMicroUsd,
  X402_PAYMENT_HEADER,
  X402_RECEIPT_HEADER,
} from "../x402/config";
import {
  decodeBase64OrJson,
  jsonErrorResponse,
  type PaymentReceipt,
  type PaymentRequiredChallenge,
  withX402Payment,
  type X402VerifiedContext,
} from "../x402/protocol";
import {
  extractChallengeFromResponse,
  findUpstreamResource,
  getBundledManifest,
  inspectChallengeTerms,
  probeUpstream402,
  safeUpstreamFetch,
  type UpstreamChallengeTerms,
  UpstreamSecurityError,
  validateUpstreamUrl,
} from "../x402/upstream-client";
import { analyzeBenchmarkYield, type BenchmarkYieldResult } from "./benchmarks";
import { scoreLead, type LeadScoreResult } from "./lead-scorer";
import { quoteTaskValue, type TaskQuoteResult } from "./valuation";

export interface UpstreamCallReport {
  url: string;
  method: "GET" | "POST";
  sourceService: string;
  mode: "discover" | "paid_upstream";
  ok: boolean;
  status: number | null;
  spentAtomic: string;
  quotedPriceAtomic: string | null;
  quotedPriceUsd: number | null;
  terms: UpstreamChallengeTerms | null;
  challenge: PaymentRequiredChallenge | null;
  receipt: PaymentReceipt | null;
  data: unknown;
  error: string | null;
}

function getHeaderCaseInsensitive(
  headers: Record<string, string>,
  targetName: string
): string | undefined {
  const lower = targetName.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}

async function callRealUpstream(params: {
  url: string;
  method?: "GET" | "POST";
  body?: unknown;
  upstreamPaymentSignature?: string;
  fetchImpl?: typeof fetch;
}): Promise<UpstreamCallReport> {
  const parsed = validateUpstreamUrl(params.url);
  const resourceMeta = findUpstreamResource(parsed.toString());
  const method = params.method ?? (resourceMeta?.method === "POST" ? "POST" : "GET");
  const sourceService = resourceMeta?.source_service ?? parsed.hostname;
  const manifestAtomic = resourceMeta?.amount ?? resourceMeta?.atomic_amount ?? null;
  const manifestPriceUsd = resourceMeta?.price_usdc ?? resourceMeta?.price_usd ?? null;

  const sig = params.upstreamPaymentSignature?.trim();
  if (sig) {
    try {
      const res = await safeUpstreamFetch(parsed.toString(), {
        method,
        headers: {
          accept: "application/json",
          [X402_PAYMENT_HEADER]: sig,
        },
        body: params.body,
        fetchImpl: params.fetchImpl,
      });

      const challenge = extractChallengeFromResponse(res);
      const terms = inspectChallengeTerms(challenge);
      const receiptRaw = getHeaderCaseInsensitive(res.headers, X402_RECEIPT_HEADER);
      const receipt = receiptRaw ? decodeBase64OrJson<PaymentReceipt>(receiptRaw) : null;
      const data = decodeBase64OrJson<unknown>(res.bodyText) ?? (res.bodyText || null);
      const quotedAtomic = terms?.amount ?? manifestAtomic;
      const spentAtomic =
        res.status >= 200 && res.status < 300
          ? receipt?.amount ?? quotedAtomic ?? "0"
          : "0";

      return {
        url: parsed.toString(),
        method,
        sourceService,
        mode: "paid_upstream",
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        spentAtomic,
        quotedPriceAtomic: quotedAtomic,
        quotedPriceUsd: quotedAtomic ? Number((Number(quotedAtomic) / 1_000_000).toFixed(6)) : manifestPriceUsd,
        terms,
        challenge,
        receipt,
        data,
        error: res.status >= 200 && res.status < 300 ? null : `Upstream returned HTTP ${res.status}`,
      };
    } catch (err) {
      if (err instanceof UpstreamSecurityError && err.code === "upstream_origin_not_allowed") {
        throw err;
      }
      return {
        url: parsed.toString(),
        method,
        sourceService,
        mode: "paid_upstream",
        ok: false,
        status: null,
        spentAtomic: "0",
        quotedPriceAtomic: manifestAtomic,
        quotedPriceUsd: manifestPriceUsd,
        terms: null,
        challenge: null,
        receipt: null,
        data: null,
        error: err instanceof Error ? err.message : "Upstream request failed",
      };
    }
  }

  try {
    const probe = await probeUpstream402(parsed.toString(), {
      method,
      body: params.body,
      fetchImpl: params.fetchImpl,
    });
    const quotedAtomic = probe.terms?.amount ?? manifestAtomic;
    return {
      url: probe.url,
      method,
      sourceService,
      mode: "discover",
      ok: probe.ok,
      status: probe.status,
      spentAtomic: "0",
      quotedPriceAtomic: quotedAtomic,
      quotedPriceUsd: quotedAtomic
        ? Number((Number(quotedAtomic) / 1_000_000).toFixed(6))
        : manifestPriceUsd,
      terms: probe.terms,
      challenge: probe.challenge,
      receipt: null,
      data: probe.bodyJson ?? (probe.bodyText ? { raw: probe.bodyText } : null),
      error: null,
    };
  } catch (err) {
    if (err instanceof UpstreamSecurityError && err.code === "upstream_origin_not_allowed") {
      throw err;
    }
    return {
      url: parsed.toString(),
      method,
      sourceService,
      mode: "discover",
      ok: false,
      status: null,
      spentAtomic: "0",
      quotedPriceAtomic: manifestAtomic,
      quotedPriceUsd: manifestPriceUsd,
      terms: null,
      challenge: null,
      receipt: null,
      data: null,
      error: err instanceof Error ? err.message : "Upstream discovery probe failed",
    };
  }
}

function sumBigIntStrings(values: Array<string | null | undefined>): string {
  let total = BigInt(0);
  for (const val of values) {
    if (val && /^\d+$/.test(val)) {
      total += BigInt(val);
    }
  }
  return total.toString();
}

const CITY_CODE_ALIASES: Record<string, string> = {
  mn: "mn",
  minneapolis: "mn",
  minnesota: "mn",
  nyc: "nyc",
  "new york": "nyc",
  ny: "nyc",
  chi: "chi",
  chicago: "chi",
  sea: "sea",
  seattle: "sea",
  sf: "sf",
  "san francisco": "sf",
  lax: "lax",
  "los angeles": "lax",
  atx: "atx",
  austin: "atx",
  bos: "bos",
  boston: "bos",
  den: "den",
  denver: "den",
  bna: "bna",
  nashville: "bna",
  kc: "kc",
  "kansas city": "kc",
  nola: "nola",
  "new orleans": "nola",
  orl: "orl",
  orlando: "orl",
  phi: "phi",
  philadelphia: "phi",
  sd: "sd",
  "san diego": "sd",
  moco: "moco",
  gain: "gain",
  gainesville: "gain",
};

function resolveCityCode(input: {
  cityCode?: string;
  city?: string;
  state?: string;
}): string {
  const candidates = [input.cityCode, input.city, input.state];
  for (const raw of candidates) {
    if (!raw) continue;
    const normalized = raw.trim().toLowerCase();
    if (normalized in CITY_CODE_ALIASES) {
      return CITY_CODE_ALIASES[normalized];
    }
  }
  return "mn";
}

export interface PropertyLeadBriefInput {
  address?: string;
  city?: string;
  cityCode?: string;
  state?: string;
  propertyType?: string;
  upstreamPaymentSignature?: string;
  fetchImpl?: typeof fetch;
}

export interface PropertyLeadBriefResult {
  address: string;
  cityCode: string;
  city: string | null;
  state: string | null;
  propertyType: string | null;
  zeroMock: true;
  spentAtomic: string;
  totalQuotedUpstreamAtomic: string;
  occupationTier: {
    occupation: string;
    blsOccupation: string;
    hourlyWageUsd: number;
    sector: string;
    confidence: string;
  };
  valuation: TaskQuoteResult;
  leadScore: LeadScoreResult;
  upstreamReports: {
    propertyCheck: UpstreamCallReport;
    propertyDueDiligence: UpstreamCallReport;
    civicPulseCompliance: UpstreamCallReport;
    kwizzlesurpHub: UpstreamCallReport;
  };
}

export async function buildPropertyLeadBrief(
  input: PropertyLeadBriefInput = {}
): Promise<PropertyLeadBriefResult> {
  const address = (input.address ?? "1700 Penn Ave N").trim();
  const cityCode = resolveCityCode(input);
  const propertyType = input.propertyType?.trim() || null;

  const taskDesc = `Property compliance and rental due diligence for ${address} (${cityCode.toUpperCase()})${
    propertyType ? ` - ${propertyType}` : ""
  }`;
  const valuation = quoteTaskValue({
    taskDescription: taskDesc,
    occupationHint: "Property, Real Estate, and Community Association Managers",
  });
  const leadScore = scoreLead({
    company: propertyType ? `${propertyType} Property Lead` : undefined,
    city: input.city ?? cityCode.toUpperCase(),
    industry: "real_estate",
    brief: taskDesc,
  });

  const propertyCheckUrl =
    cityCode === "mn"
      ? `https://x402-mcp.onrender.com/mn/property-check?address=${encodeURIComponent(address)}`
      : `https://x402-mcp.onrender.com/us/${cityCode}/property-check?address=${encodeURIComponent(address)}`;

  const [propertyCheck, propertyDueDiligence, civicPulseCompliance, kwizzlesurpHub] =
    await Promise.all([
      callRealUpstream({
        url: propertyCheckUrl,
        method: "GET",
        upstreamPaymentSignature: input.upstreamPaymentSignature,
        fetchImpl: input.fetchImpl,
      }),
      callRealUpstream({
        url: "https://x402-mcp.onrender.com/agent/property-due-diligence",
        method: "POST",
        body: { address, city_code: cityCode },
        upstreamPaymentSignature: input.upstreamPaymentSignature,
        fetchImpl: input.fetchImpl,
      }),
      callRealUpstream({
        url: "https://civicpulse.kwizzlesurp.com/api/v1/compliance",
        method: "POST",
        body: { address, city: input.city ?? cityCode, state: input.state },
        upstreamPaymentSignature: input.upstreamPaymentSignature,
        fetchImpl: input.fetchImpl,
      }),
      callRealUpstream({
        url: "https://kwizzlesurp.com/.well-known/x402",
        method: "GET",
        fetchImpl: input.fetchImpl,
      }),
    ]);

  const spentAtomic = sumBigIntStrings([
    propertyCheck.spentAtomic,
    propertyDueDiligence.spentAtomic,
    civicPulseCompliance.spentAtomic,
  ]);
  const totalQuotedUpstreamAtomic = sumBigIntStrings([
    propertyCheck.quotedPriceAtomic,
    propertyDueDiligence.quotedPriceAtomic,
    civicPulseCompliance.quotedPriceAtomic,
  ]);

  return {
    address,
    cityCode,
    city: input.city?.trim() || null,
    state: input.state?.trim() || null,
    propertyType,
    zeroMock: true,
    spentAtomic,
    totalQuotedUpstreamAtomic,
    occupationTier: {
      occupation: valuation.occupation,
      blsOccupation: valuation.blsOccupation,
      hourlyWageUsd: valuation.hourlyWageUsd,
      sector: valuation.sector,
      confidence: valuation.confidence,
    },
    valuation,
    leadScore,
    upstreamReports: {
      propertyCheck,
      propertyDueDiligence,
      civicPulseCompliance,
      kwizzlesurpHub,
    },
  };
}

export interface GeoLeadAuditInput {
  targetUrl: string;
  competitorUrls?: string[];
  upstreamPaymentSignature?: string;
  fetchImpl?: typeof fetch;
}

export interface GeoLeadAuditResult {
  targetUrl: string;
  competitorUrls: string[];
  zeroMock: true;
  spentAtomic: string;
  totalQuotedUpstreamAtomic: string;
  leadScore: LeadScoreResult;
  valuation: TaskQuoteResult;
  geoAudit: {
    page: UpstreamCallReport;
    crawlers: UpstreamCallReport;
    compare: UpstreamCallReport | null;
  };
  trustVerdict: UpstreamCallReport;
  oracleInsight: UpstreamCallReport;
}

function validateHttpTargetUrl(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new UpstreamSecurityError("invalid_request", `Invalid ${label}: ${raw}`, 400);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new UpstreamSecurityError(
      "invalid_request",
      `${label} must use http: or https: protocol`,
      400
    );
  }
  return parsed;
}

export async function buildGeoLeadAudit(
  input: GeoLeadAuditInput
): Promise<GeoLeadAuditResult> {
  const parsedTarget = validateHttpTargetUrl(input.targetUrl, "targetUrl");
  const competitorUrls = (input.competitorUrls ?? [])
    .map((u) => validateHttpTargetUrl(u, "competitorUrl").toString())
    .slice(0, 5);

  const brief = `AI search GEO visibility, crawler readiness, JSON-LD schema, and vendor x402 trust audit for ${parsedTarget.hostname}`;
  const valuation = quoteTaskValue({
    taskDescription: brief,
    occupationHint: "Computer and Information Systems Managers",
  });
  const leadScore = scoreLead({
    domain: parsedTarget.hostname,
    industry: "marketing_geo",
    brief,
  });

  const calls: Array<Promise<UpstreamCallReport>> = [
    callRealUpstream({
      url: "https://apexseo-geo-mcp.vercel.app/api/audit/page",
      method: "POST",
      body: { targetUrl: parsedTarget.toString() },
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
    callRealUpstream({
      url: "https://apexseo-geo-mcp.vercel.app/api/audit/crawlers",
      method: "POST",
      body: { targetUrl: parsedTarget.toString() },
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
    callRealUpstream({
      url: "https://x402-crediting-swarm.vercel.app/api/swarm",
      method: "POST",
      body: { targetUrl: parsedTarget.toString() },
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
    callRealUpstream({
      url: "https://oracle.kwizzlesurp.com/api/consult/oracle_diagnose_402",
      method: "POST",
      body: { targetUrl: parsedTarget.toString() },
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
  ];

  if (competitorUrls.length > 0) {
    calls.push(
      callRealUpstream({
        url: "https://apexseo-geo-mcp.vercel.app/api/audit/compare",
        method: "POST",
        body: { targetUrl: parsedTarget.toString(), competitorUrls },
        upstreamPaymentSignature: input.upstreamPaymentSignature,
        fetchImpl: input.fetchImpl,
      })
    );
  }

  const results = await Promise.all(calls);
  const [page, crawlers, trustVerdict, oracleInsight, compare = null] = results;

  const spentAtomic = sumBigIntStrings(results.map((r) => r.spentAtomic));
  const totalQuotedUpstreamAtomic = sumBigIntStrings(
    results.map((r) => r.quotedPriceAtomic)
  );

  return {
    targetUrl: parsedTarget.toString(),
    competitorUrls,
    zeroMock: true,
    spentAtomic,
    totalQuotedUpstreamAtomic,
    leadScore,
    valuation,
    geoAudit: {
      page,
      crawlers,
      compare,
    },
    trustVerdict,
    oracleInsight,
  };
}

export interface MarketLeadSignalInput {
  symbol?: string;
  referenceUsd?: number;
  observedUsd?: number;
  horizonDays?: number;
  txHash?: string;
  upstreamPaymentSignature?: string;
  fetchImpl?: typeof fetch;
}

export interface MarketLeadSignalResult {
  symbol: string;
  horizonDays: number;
  txHash: string | null;
  zeroMock: true;
  spentAtomic: string;
  totalQuotedUpstreamAtomic: string;
  referenceUsd: number | null;
  observedUsd: number | null;
  referenceMicroUsd: number | null;
  observedMicroUsd: number | null;
  spreadBpsFloor: number | null;
  sentinelSignals: {
    fetchPrice: UpstreamCallReport;
    volatility: UpstreamCallReport;
    riskScore: UpstreamCallReport;
    sentiment: UpstreamCallReport;
    navDeviation: UpstreamCallReport;
  };
  baseTxDecision: UpstreamCallReport;
  baseFinalityCheck: UpstreamCallReport | null;
  yieldContext: {
    topAgents: BenchmarkYieldResult["agents"];
    poolSummary: BenchmarkYieldResult["poolSummary"];
    manifestResourceCount: number;
  };
  leadScore: LeadScoreResult;
}

function readNumericField(obj: unknown, keys: string[]): number | null {
  if (!obj || typeof obj !== "object") return null;
  const rec = obj as Record<string, unknown>;
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      return val;
    }
  }
  return null;
}

export async function buildMarketLeadSignal(
  input: MarketLeadSignalInput = {}
): Promise<MarketLeadSignalResult> {
  const symbol = (input.symbol ?? "ETH").trim().toUpperCase() || "ETH";
  const horizonDays =
    typeof input.horizonDays === "number" &&
    Number.isFinite(input.horizonDays) &&
    input.horizonDays > 0
      ? Math.min(365, Math.trunc(input.horizonDays))
      : 7;
  const txHash = input.txHash?.trim() || null;

  const calls: Array<Promise<UpstreamCallReport>> = [
    callRealUpstream({
      url: "https://alpha-sentinel-mcp.vercel.app/tools/fetch_price",
      method: "POST",
      body: { symbol },
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
    callRealUpstream({
      url: "https://alpha-sentinel-mcp.vercel.app/tools/analyze_volatility",
      method: "POST",
      body: { symbol, horizonDays },
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
    callRealUpstream({
      url: "https://alpha-sentinel-mcp.vercel.app/tools/calculate_risk_score",
      method: "POST",
      body: { symbol },
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
    callRealUpstream({
      url: "https://alpha-sentinel-mcp.vercel.app/tools/aggregate_sentiment",
      method: "POST",
      body: { symbol },
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
    callRealUpstream({
      url: "https://alpha-sentinel-mcp.vercel.app/tools/tokenized_stock_nav_deviation",
      method: "POST",
      body: { symbol },
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
    callRealUpstream({
      url: "https://x402-mcp.onrender.com/base/tx-decision?gas=usdc&urgency=flexible",
      method: "GET",
      upstreamPaymentSignature: input.upstreamPaymentSignature,
      fetchImpl: input.fetchImpl,
    }),
  ];

  if (txHash) {
    calls.push(
      callRealUpstream({
        url: `https://x402-mcp.onrender.com/base/finality-check?tx=${encodeURIComponent(txHash)}`,
        method: "GET",
        upstreamPaymentSignature: input.upstreamPaymentSignature,
        fetchImpl: input.fetchImpl,
      })
    );
  }

  const results = await Promise.all(calls);
  const [
    fetchPrice,
    volatility,
    riskScore,
    sentiment,
    navDeviation,
    baseTxDecision,
    baseFinalityCheck = null,
  ] = results;

  const refFromInput =
    typeof input.referenceUsd === "number" &&
    Number.isFinite(input.referenceUsd) &&
    input.referenceUsd > 0
      ? input.referenceUsd
      : null;
  const obsFromInput =
    typeof input.observedUsd === "number" &&
    Number.isFinite(input.observedUsd) &&
    input.observedUsd > 0
      ? input.observedUsd
      : null;

  const refFromUpstream =
    readNumericField(navDeviation.data, ["referencePriceUsd", "referenceUsd", "navUsd"]) ??
    readNumericField(fetchPrice.data, ["priceUsd", "referenceUsd"]);
  const obsFromUpstream =
    readNumericField(navDeviation.data, ["dexObservedPriceUsd", "observedUsd", "spotUsd"]) ??
    readNumericField(fetchPrice.data, ["observedUsd", "priceUsd"]);

  const referenceUsd = refFromInput ?? refFromUpstream;
  const observedUsd = obsFromInput ?? obsFromUpstream;

  const referenceMicroUsd = referenceUsd !== null ? toMicroUsd(referenceUsd) : null;
  const observedMicroUsd = observedUsd !== null ? toMicroUsd(observedUsd) : null;
  const spreadBpsFloor =
    referenceMicroUsd !== null && observedMicroUsd !== null
      ? computeSpreadBpsFloor(referenceMicroUsd, observedMicroUsd)
      : null;

  const yieldSnapshot = analyzeBenchmarkYield({ topN: 3 });
  const manifest = getBundledManifest();
  const leadScore = scoreLead({
    ticker: symbol,
    industry: "finance_web3",
    brief: `Crypto & tokenized equity risk signal and Base settlement check for ${symbol} (${horizonDays}d horizon)`,
  });

  const spentAtomic = sumBigIntStrings(results.map((r) => r.spentAtomic));
  const totalQuotedUpstreamAtomic = sumBigIntStrings(
    results.map((r) => r.quotedPriceAtomic)
  );

  return {
    symbol,
    horizonDays,
    txHash,
    zeroMock: true,
    spentAtomic,
    totalQuotedUpstreamAtomic,
    referenceUsd,
    observedUsd,
    referenceMicroUsd,
    observedMicroUsd,
    spreadBpsFloor,
    sentinelSignals: {
      fetchPrice,
      volatility,
      riskScore,
      sentiment,
      navDeviation,
    },
    baseTxDecision,
    baseFinalityCheck,
    yieldContext: {
      topAgents: yieldSnapshot.agents,
      poolSummary: yieldSnapshot.poolSummary,
      manifestResourceCount: manifest.resource_details.length,
    },
    leadScore,
  };
}

async function parseJsonObject(
  req: Request,
  allowEmpty = false
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: Response }> {
  let rawText = "";
  try {
    rawText = await req.text();
  } catch {
    return {
      ok: false,
      response: jsonErrorResponse(400, "invalid_request", "Unable to read request body"),
    };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    if (allowEmpty) {
      return { ok: true, data: {} };
    }
    return {
      ok: false,
      response: jsonErrorResponse(400, "invalid_request", "Request body must be a JSON object"),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      response: jsonErrorResponse(400, "invalid_request", "Malformed JSON request body"),
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      response: jsonErrorResponse(400, "invalid_request", "Request body must be a JSON object"),
    };
  }

  return { ok: true, data: parsed as Record<string, unknown> };
}

function jsonOk(payload: Record<string, unknown>): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function paymentMeta(ctx: X402VerifiedContext): Record<string, unknown> {
  return {
    mode: ctx.payment.mode,
    payer: ctx.payment.payer,
    amount: ctx.payment.amount,
    transaction: ctx.payment.transaction,
    settledAt: ctx.payment.receipt.settledAt,
  };
}

export async function handleLeadScorePost(
  req: Request,
  ctx: X402VerifiedContext
): Promise<Response> {
  const parsed = await parseJsonObject(req, false);
  if (!parsed.ok) return parsed.response;

  const body = parsed.data;
  const brief = typeof body.brief === "string" ? body.brief.trim() : undefined;
  const painPoint = typeof body.painPoint === "string" ? body.painPoint.trim() : undefined;
  const company = typeof body.company === "string" ? body.company.trim() : undefined;
  const domain = typeof body.domain === "string" ? body.domain.trim() : undefined;
  const industry = typeof body.industry === "string" ? body.industry.trim() : undefined;
  const role = typeof body.role === "string" ? body.role.trim() : undefined;
  const city = typeof body.city === "string" ? body.city.trim() : undefined;
  const ticker = typeof body.ticker === "string" ? body.ticker.trim() : undefined;

  if (!brief && !painPoint && !company && !domain && !industry && !role && !ticker) {
    return jsonErrorResponse(
      400,
      "invalid_request",
      "Provide 'brief' (or at least one lead identifier such as company, domain, painPoint, or industry)"
    );
  }

  if (body.estimatedHoursPerWeek !== undefined && typeof body.estimatedHoursPerWeek !== "number") {
    return jsonErrorResponse(400, "invalid_request", "estimatedHoursPerWeek must be a number");
  }
  if (body.budgetUsd !== undefined && typeof body.budgetUsd !== "number") {
    return jsonErrorResponse(400, "invalid_request", "budgetUsd must be a number");
  }

  const result = scoreLead({
    company,
    domain,
    brief,
    industry,
    role,
    painPoint,
    city,
    ticker,
    budgetUsd: body.budgetUsd as number | undefined,
    estimatedHoursPerWeek: body.estimatedHoursPerWeek as number | undefined,
  });

  return jsonOk({
    ok: true,
    sku: ctx.sku.id,
    payment: paymentMeta(ctx),
    ...result,
  });
}

export async function handleTaskQuotePost(
  req: Request,
  ctx: X402VerifiedContext
): Promise<Response> {
  const parsed = await parseJsonObject(req, false);
  if (!parsed.ok) return parsed.response;

  const body = parsed.data;
  const instruction =
    typeof body.instruction === "string"
      ? body.instruction.trim()
      : typeof body.taskDescription === "string"
        ? body.taskDescription.trim()
        : "";

  if (!instruction) {
    return jsonErrorResponse(
      400,
      "invalid_request",
      "Field 'instruction' (or 'taskDescription') must be a non-empty string"
    );
  }

  if (body.hoursOverride !== undefined) {
    if (typeof body.hoursOverride !== "number" || !Number.isFinite(body.hoursOverride)) {
      return jsonErrorResponse(400, "invalid_request", "hoursOverride must be a finite number");
    }
  }

  const result = quoteTaskValue({
    taskDescription: instruction,
    occupationHint: typeof body.occupationHint === "string" ? body.occupationHint : undefined,
    hoursOverride: body.hoursOverride as number | undefined,
  });

  return jsonOk({
    ok: true,
    sku: ctx.sku.id,
    payment: paymentMeta(ctx),
    ...result,
  });
}

export async function handleBenchmarkYieldPost(
  req: Request,
  ctx: X402VerifiedContext
): Promise<Response> {
  const parsed = await parseJsonObject(req, true);
  if (!parsed.ok) return parsed.response;

  const body = parsed.data;
  if (body.topN !== undefined && (typeof body.topN !== "number" || !Number.isFinite(body.topN))) {
    return jsonErrorResponse(400, "invalid_request", "topN must be a finite number");
  }
  if (
    body.minMarginPct !== undefined &&
    (typeof body.minMarginPct !== "number" || !Number.isFinite(body.minMarginPct))
  ) {
    return jsonErrorResponse(400, "invalid_request", "minMarginPct must be a finite number");
  }
  if (body.includeHidden !== undefined && typeof body.includeHidden !== "boolean") {
    return jsonErrorResponse(400, "invalid_request", "includeHidden must be a boolean");
  }

  const result = analyzeBenchmarkYield({
    sector: typeof body.sector === "string" ? body.sector : undefined,
    agent: typeof body.agent === "string" ? body.agent : undefined,
    minMarginPct: body.minMarginPct as number | undefined,
    includeHidden: body.includeHidden as boolean | undefined,
    topN: body.topN as number | undefined,
  });

  return jsonOk({
    ok: true,
    sku: ctx.sku.id,
    payment: paymentMeta(ctx),
    ...result,
  });
}

export async function handlePropertyLeadBriefPost(
  req: Request,
  ctx: X402VerifiedContext
): Promise<Response> {
  const parsed = await parseJsonObject(req, false);
  if (!parsed.ok) return parsed.response;

  const body = parsed.data;
  const address = typeof body.address === "string" ? body.address.trim() : "";
  const city = typeof body.city === "string" ? body.city.trim() : undefined;
  const cityCode = typeof body.cityCode === "string" ? body.cityCode.trim() : undefined;

  if (!address && !city) {
    return jsonErrorResponse(
      400,
      "invalid_request",
      "Field 'address' (1-200 chars) is required"
    );
  }
  if (address.length > 200) {
    return jsonErrorResponse(400, "invalid_request", "Field 'address' cannot exceed 200 chars");
  }

  try {
    const result = await buildPropertyLeadBrief({
      address: address || undefined,
      city,
      cityCode,
      state: typeof body.state === "string" ? body.state.trim() : undefined,
      propertyType: typeof body.propertyType === "string" ? body.propertyType.trim() : undefined,
      upstreamPaymentSignature:
        typeof body.upstreamPaymentSignature === "string"
          ? body.upstreamPaymentSignature
          : undefined,
    });

    return jsonOk({
      ok: true,
      sku: ctx.sku.id,
      payment: paymentMeta(ctx),
      ...result,
    });
  } catch (err) {
    if (err instanceof UpstreamSecurityError) {
      return jsonErrorResponse(err.status, err.code, err.message);
    }
    return jsonErrorResponse(
      500,
      "internal_error",
      err instanceof Error ? err.message : "Failed to build property lead brief"
    );
  }
}

export async function handleGeoLeadAuditPost(
  req: Request,
  ctx: X402VerifiedContext
): Promise<Response> {
  const parsed = await parseJsonObject(req, false);
  if (!parsed.ok) return parsed.response;

  const body = parsed.data;
  const targetUrl = typeof body.targetUrl === "string" ? body.targetUrl.trim() : "";
  if (!targetUrl) {
    return jsonErrorResponse(400, "invalid_request", "Field 'targetUrl' is required");
  }

  let competitorUrls: string[] | undefined;
  if (body.competitorUrls !== undefined) {
    if (
      !Array.isArray(body.competitorUrls) ||
      body.competitorUrls.some((u) => typeof u !== "string")
    ) {
      return jsonErrorResponse(
        400,
        "invalid_request",
        "competitorUrls must be an array of URL strings"
      );
    }
    competitorUrls = body.competitorUrls as string[];
  }

  try {
    const result = await buildGeoLeadAudit({
      targetUrl,
      competitorUrls,
      upstreamPaymentSignature:
        typeof body.upstreamPaymentSignature === "string"
          ? body.upstreamPaymentSignature
          : undefined,
    });

    return jsonOk({
      ok: true,
      sku: ctx.sku.id,
      payment: paymentMeta(ctx),
      ...result,
    });
  } catch (err) {
    if (err instanceof UpstreamSecurityError) {
      return jsonErrorResponse(err.status, err.code, err.message);
    }
    return jsonErrorResponse(
      500,
      "internal_error",
      err instanceof Error ? err.message : "Failed to build GEO lead audit"
    );
  }
}

export async function handleMarketLeadSignalPost(
  req: Request,
  ctx: X402VerifiedContext
): Promise<Response> {
  const parsed = await parseJsonObject(req, false);
  if (!parsed.ok) return parsed.response;

  const body = parsed.data;
  const symbol = typeof body.symbol === "string" ? body.symbol.trim() : "";
  if (!symbol || symbol.length > 24) {
    return jsonErrorResponse(
      400,
      "invalid_request",
      "Field 'symbol' must be a non-empty ticker string (<= 24 chars)"
    );
  }

  if (
    body.referenceUsd !== undefined &&
    (typeof body.referenceUsd !== "number" || !Number.isFinite(body.referenceUsd))
  ) {
    return jsonErrorResponse(400, "invalid_request", "referenceUsd must be a finite number");
  }
  if (
    body.observedUsd !== undefined &&
    (typeof body.observedUsd !== "number" || !Number.isFinite(body.observedUsd))
  ) {
    return jsonErrorResponse(400, "invalid_request", "observedUsd must be a finite number");
  }
  if (
    body.horizonDays !== undefined &&
    (typeof body.horizonDays !== "number" || !Number.isFinite(body.horizonDays))
  ) {
    return jsonErrorResponse(400, "invalid_request", "horizonDays must be a finite number");
  }

  try {
    const result = await buildMarketLeadSignal({
      symbol,
      referenceUsd: body.referenceUsd as number | undefined,
      observedUsd: body.observedUsd as number | undefined,
      horizonDays: body.horizonDays as number | undefined,
      txHash: typeof body.txHash === "string" ? body.txHash.trim() : undefined,
      upstreamPaymentSignature:
        typeof body.upstreamPaymentSignature === "string"
          ? body.upstreamPaymentSignature
          : undefined,
    });

    return jsonOk({
      ok: true,
      sku: ctx.sku.id,
      payment: paymentMeta(ctx),
      ...result,
    });
  } catch (err) {
    if (err instanceof UpstreamSecurityError) {
      return jsonErrorResponse(err.status, err.code, err.message);
    }
    return jsonErrorResponse(
      500,
      "internal_error",
      err instanceof Error ? err.message : "Failed to build market lead signal"
    );
  }
}

export const leadScorePostHandler = withX402Payment("lead-score", handleLeadScorePost);
export const taskQuotePostHandler = withX402Payment("task-quote", handleTaskQuotePost);
export const benchmarkYieldPostHandler = withX402Payment(
  "benchmark-yield",
  handleBenchmarkYieldPost
);
export const propertyLeadBriefPostHandler = withX402Payment(
  "property-lead-brief",
  handlePropertyLeadBriefPost
);
export const geoLeadAuditPostHandler = withX402Payment("geo-lead-audit", handleGeoLeadAuditPost);
export const marketLeadSignalPostHandler = withX402Payment(
  "market-lead-signal",
  handleMarketLeadSignalPost
);
