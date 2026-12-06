export const X402_VERSION = 2 as const;
export const X402_SCHEME = "exact" as const;
export const X402_NETWORK = "eip155:8453" as const;
export const X402_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
export const X402_ASSET_SYMBOL = "USDC" as const;
export const X402_ASSET_DECIMALS = 6 as const;
export const X402_PAY_TO = "0x0d25A44f74868eCE53B305C97139CF4B62963410" as const;
export const X402_MAX_TIMEOUT_SECONDS = 300 as const;
export const X402_EXTRA = { name: "USD Coin", version: "2" } as const;

export const X402_CHALLENGE_HEADER = "PAYMENT-REQUIRED" as const;
export const X402_PAYMENT_HEADER = "PAYMENT-SIGNATURE" as const;
export const X402_LEGACY_PAYMENT_HEADER = "X-PAYMENT" as const;
export const X402_RECEIPT_HEADER = "PAYMENT-RESPONSE" as const;

export const CDP_FACILITATOR_URL = "https://api.cdp.coinbase.com/platform/v2/x402" as const;
export const PAYAI_FACILITATOR_URL = "https://facilitator.payai.network" as const;
export const DEFAULT_FACILITATOR_URL = PAYAI_FACILITATOR_URL;
export const MICRO_USD_SCALE = 1_000_000 as const;

export const OPERATOR_BRANDING = {
  author: "Keith S.",
  organization: "kwizzlesurp.com · Sevtech · Dragon&PandaDuo",
  orgNames: ["kwizzlesurp.com", "Sevtech", "Dragon&PandaDuo"] as const,
  website: "https://kwizzlesurp.com",
  email: "kwizzlesurp10@gmail.com",
  location: "Minneapolis, MN, USA",
  serviceName: "AILeadz",
  fullServiceName: "AILeadz — AI Lead & Yield Intelligence x402 Gateway",
  registryName: "io.github.kwizzlesurp10-ctrl/aileadz",
  version: "1.0.0",
} as const;

export type VerificationMode = "facilitator";

export function getVerificationMode(): VerificationMode {
  return "facilitator";
}

export function getCdpCredentials(): { keyId: string; keySecret: string } | null {
  const keyId = process.env.CDP_API_KEY_ID?.trim();
  const keySecret = process.env.CDP_API_KEY_SECRET?.trim();
  if (keyId && keySecret) {
    return { keyId, keySecret };
  }
  return null;
}

export function hasCdpFacilitatorAuth(): boolean {
  return getCdpCredentials() !== null;
}

export function getFacilitatorUrl(): string {
  const raw = process.env.X402_FACILITATOR_URL;
  if (raw !== undefined) {
    return raw.trim().replace(/\/+$/, "");
  }
  if (hasCdpFacilitatorAuth()) {
    return CDP_FACILITATOR_URL;
  }
  return DEFAULT_FACILITATOR_URL;
}

/**
 * Quantize a USD amount ($1.00 = 1,000,000 micro-USD) to an exact integer.
 */
export function toMicroUsd(usd: number | string): number {
  if (typeof usd === "string") {
    const cleaned = usd.trim().replace(/^\$/, "");
    if (!cleaned) {
      throw new RangeError("USD amount string cannot be empty");
    }
    const decimalMatch = /^(-?)(\d+)(?:\.(\d+))?$/.exec(cleaned);
    if (decimalMatch) {
      const sign = decimalMatch[1] === "-" ? -1 : 1;
      const whole = Number(decimalMatch[2]);
      const fracRaw = decimalMatch[3] ?? "";
      const padded = (fracRaw + "0000000").slice(0, 7);
      const microPart = Number(padded.slice(0, 6));
      const roundDigit = Number(padded[6]);
      const roundedMicro = microPart + (roundDigit >= 5 ? 1 : 0);
      const total = sign * (whole * MICRO_USD_SCALE + roundedMicro);
      if (!Number.isSafeInteger(total)) {
        throw new RangeError(`USD amount out of safe integer range: ${usd}`);
      }
      return total;
    }
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) {
      throw new RangeError(`Invalid USD amount: ${usd}`);
    }
    return Math.round(parsed * MICRO_USD_SCALE);
  }

  if (typeof usd !== "number" || !Number.isFinite(usd)) {
    throw new RangeError(`Invalid USD amount: ${String(usd)}`);
  }
  return Math.round(usd * MICRO_USD_SCALE);
}

export function fromMicroUsd(microUsd: number): number {
  if (!Number.isFinite(microUsd)) {
    throw new RangeError(`Invalid micro-USD amount: ${String(microUsd)}`);
  }
  return Math.round(microUsd) / MICRO_USD_SCALE;
}

/**
 * Compute integer floor basis-point spread from micro-USD quantities:
 * Math.floor(((ref - obs) * 10000) / ref)
 */
export function computeSpreadBpsFloor(
  referenceMicroUsd: number,
  observedMicroUsd: number
): number {
  const ref = Math.trunc(referenceMicroUsd);
  const obs = Math.trunc(observedMicroUsd);
  if (!Number.isFinite(ref) || !Number.isFinite(obs) || ref <= 0) {
    return 0;
  }
  return Math.floor(((ref - obs) * 10000) / ref);
}

export function usdToAtomicUsdc(usd: number | string): string {
  const micro = toMicroUsd(usd);
  if (micro < 0) {
    throw new RangeError(`USDC atomic amount must be non-negative, got ${usd}`);
  }
  return String(micro);
}

export type SkuId =
  | "lead-score"
  | "task-quote"
  | "benchmark-yield"
  | "property-lead-brief"
  | "geo-lead-audit"
  | "market-lead-signal";

export type McpPaidToolName =
  | "aileadz_score_lead"
  | "aileadz_quote_task"
  | "aileadz_benchmark_yield"
  | "aileadz_property_lead_brief"
  | "aileadz_geo_lead_audit"
  | "aileadz_market_lead_signal";

export interface SkuConfig {
  id: SkuId;
  httpPath: `/api/x402/${SkuId}`;
  method: "POST";
  mcpTool: McpPaidToolName;
  priceUsd: number;
  priceDisplay: string;
  atomicAmount: string;
  title: string;
  description: string;
  upstreamDependencies: readonly string[];
  bazaarTags: readonly string[];
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  sampleInput: Record<string, unknown>;
}

export const X402_SKUS: readonly SkuConfig[] = [
  {
    id: "lead-score",
    httpPath: "/api/x402/lead-score",
    method: "POST",
    mcpTool: "aileadz_score_lead",
    priceUsd: 0.02,
    priceDisplay: "$0.02",
    atomicAmount: "20000",
    title: "B2B & Web3 Lead Scorer",
    description:
      "Scores a B2B, property, or Web3 lead against 44 BLS wage & GDPVal tiers: ICP score (0-100), priority (A|B|C), estimated automation labor value ($/hr), ROI projection, and recommended upstream x402 enrichment plan.",
    upstreamDependencies: [],
    bazaarTags: ["aileadz", "lead-scoring", "bls", "x402"],
    inputSchema: {
      type: "object",
      properties: {
        company: { type: "string", description: "Lead company or account name" },
        domain: { type: "string", description: "Lead domain or website URL" },
        brief: { type: "string", description: "Lead workflow, pain point, or task description" },
        industry: { type: "string", description: "Vertical or industry sector" },
        estimatedHoursPerWeek: { type: "number", description: "Weekly manual labor hours" },
      },
      required: ["brief"],
    },
    outputSchema: {
      type: "object",
      properties: {
        icpScore: { type: "number" },
        priority: { type: "string", enum: ["A", "B", "C"] },
        hourlyLaborValueUsd: { type: "number" },
        projectedRoiMultiple: { type: "number" },
        enrichmentPlan: { type: "array", items: { type: "object" } },
      },
    },
    sampleInput: {
      company: "Northstar Multifamily Holdings",
      domain: "northstarmultifamily.example",
      brief: "Audit Minneapolis rental compliance and automate property financial reporting",
      industry: "real_estate",
      estimatedHoursPerWeek: 12,
    },
  },
  {
    id: "task-quote",
    httpPath: "/api/x402/task-quote",
    method: "POST",
    mcpTool: "aileadz_quote_task",
    priceUsd: 0.01,
    priceDisplay: "$0.01",
    atomicAmount: "10000",
    title: "Deterministic Task & ROI Quote",
    description:
      "Deterministic TaskClassifier valuation matching any task or lead brief to the best-fit GDPVal occupation, BLS hourly wage, estimated hours (0.25-40), gross task value ($), suggested x402 SKU price, and projected net margin vs LiveBench agents.",
    upstreamDependencies: [],
    bazaarTags: ["aileadz", "valuation", "gdpval", "x402"],
    inputSchema: {
      type: "object",
      properties: {
        instruction: { type: "string", description: "Task or workflow instruction to price" },
        hoursOverride: { type: "number", description: "Optional manual hours override (0.25-40)" },
      },
      required: ["instruction"],
    },
    outputSchema: {
      type: "object",
      properties: {
        occupation: { type: "string" },
        blsOccupation: { type: "string" },
        hourlyWageUsd: { type: "number" },
        hoursEstimate: { type: "number" },
        grossTaskValueUsd: { type: "number" },
        suggestedSkuPriceUsd: { type: "number" },
        projectedNetMarginPct: { type: "number" },
      },
    },
    sampleInput: {
      instruction: "Reconcile Q4 general ledger trial balance and build CFO audit workbook",
    },
  },
  {
    id: "benchmark-yield",
    httpPath: "/api/x402/benchmark-yield",
    method: "POST",
    mcpTool: "aileadz_benchmark_yield",
    priceUsd: 0.05,
    priceDisplay: "$0.05",
    atomicAmount: "50000",
    title: "LiveBench Yield & Survival Analytics",
    description:
      "Quantitative yield and survival analytics from the 9-agent LiveBench dataset and $57,078.70 GDPVal task pool (balance, income, token cost, profit margin, $/hr, quality score, untapped occupation yield).",
    upstreamDependencies: [],
    bazaarTags: ["aileadz", "benchmarks", "yield", "x402"],
    inputSchema: {
      type: "object",
      properties: {
        includeHidden: { type: "boolean", description: "Include hidden experimental runs" },
        sector: { type: "string", description: "Optional GDPVal sector filter" },
        topN: { type: "number", description: "Limit number of returned agents/occupations" },
      },
    },
    outputSchema: {
      type: "object",
      properties: {
        poolSummary: { type: "object" },
        agents: { type: "array", items: { type: "object" } },
        untappedOccupations: { type: "array", items: { type: "object" } },
      },
    },
    sampleInput: {
      includeHidden: true,
      topN: 5,
    },
  },
  {
    id: "property-lead-brief",
    httpPath: "/api/x402/property-lead-brief",
    method: "POST",
    mcpTool: "aileadz_property_lead_brief",
    priceUsd: 0.03,
    priceDisplay: "$0.03",
    atomicAmount: "30000",
    title: "Property Lead Compliance Brief",
    description:
      "Property and real-estate lead valuation ($39.77/hr BLS tier) composed with x402-mcp multi-city property checks and civicpulse-402 municipal compliance.",
    upstreamDependencies: ["x402-mcp", "civicpulse-402"],
    bazaarTags: ["aileadz", "property", "compliance", "x402"],
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "US street address (1-120 chars)" },
        cityCode: { type: "string", description: "City code (mn, nyc, chi, sea, sf, lax, etc.)" },
        upstreamPaymentSignature: {
          type: "string",
          description: "Optional real x402 PAYMENT-SIGNATURE header to forward to upstream",
        },
      },
      required: ["address"],
    },
    outputSchema: {
      type: "object",
      properties: {
        occupationTier: { type: "object" },
        leadScore: { type: "object" },
        upstreamReports: { type: "object" },
      },
    },
    sampleInput: {
      address: "1700 Penn Ave N",
      cityCode: "mn",
    },
  },
  {
    id: "geo-lead-audit",
    httpPath: "/api/x402/geo-lead-audit",
    method: "POST",
    mcpTool: "aileadz_geo_lead_audit",
    priceUsd: 0.04,
    priceDisplay: "$0.04",
    atomicAmount: "40000",
    title: "GEO & Vendor Trust Lead Audit",
    description:
      "AI-search/GEO and vendor trust lead audit composed with apexseo-geo-mcp, x402-crediting-swarm, and x402orcle.",
    upstreamDependencies: ["apexseo-geo-mcp", "x402-crediting-swarm", "x402orcle"],
    bazaarTags: ["aileadz", "geo", "trust", "x402"],
    inputSchema: {
      type: "object",
      properties: {
        targetUrl: { type: "string", description: "Target prospect URL to audit" },
        competitorUrls: { type: "array", items: { type: "string" } },
        upstreamPaymentSignature: {
          type: "string",
          description: "Optional real x402 PAYMENT-SIGNATURE header to forward to upstream",
        },
      },
      required: ["targetUrl"],
    },
    outputSchema: {
      type: "object",
      properties: {
        leadScore: { type: "object" },
        geoAudit: { type: "object" },
        trustVerdict: { type: "object" },
        oracleInsight: { type: "object" },
      },
    },
    sampleInput: {
      targetUrl: "https://kwizzlesurp.com",
    },
  },
  {
    id: "market-lead-signal",
    httpPath: "/api/x402/market-lead-signal",
    method: "POST",
    mcpTool: "aileadz_market_lead_signal",
    priceUsd: 0.03,
    priceDisplay: "$0.03",
    atomicAmount: "30000",
    title: "Crypto & Tokenized Equity Lead Signal",
    description:
      "Crypto and tokenized-equity treasury & Base execution lead signal composed with alpha-sentinel and x402-mcp using micro-USD floor BPS math.",
    upstreamDependencies: ["alpha-sentinel", "x402-mcp"],
    bazaarTags: ["aileadz", "market", "base", "x402"],
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Ticker or asset symbol (e.g. ETH, BTC, COIN)" },
        referenceUsd: { type: "number", description: "Reference price in USD" },
        observedUsd: { type: "number", description: "Observed DEX/spot price in USD" },
        upstreamPaymentSignature: {
          type: "string",
          description: "Optional real x402 PAYMENT-SIGNATURE header to forward to upstream",
        },
      },
      required: ["symbol"],
    },
    outputSchema: {
      type: "object",
      properties: {
        spreadBpsFloor: { type: "number" },
        referenceMicroUsd: { type: "number" },
        observedMicroUsd: { type: "number" },
        sentinelSignals: { type: "object" },
        baseTxDecision: { type: "object" },
      },
    },
    sampleInput: {
      symbol: "ETH",
      referenceUsd: 3250.0,
      observedUsd: 3242.5,
    },
  },
] as const;

export const X402_SKU_MAP: Record<SkuId, SkuConfig> = {
  "lead-score": X402_SKUS[0],
  "task-quote": X402_SKUS[1],
  "benchmark-yield": X402_SKUS[2],
  "property-lead-brief": X402_SKUS[3],
  "geo-lead-audit": X402_SKUS[4],
  "market-lead-signal": X402_SKUS[5],
};

export function getSkuConfig(idOrTool: string): SkuConfig | undefined {
  const normalized = idOrTool.trim();
  if (normalized in X402_SKU_MAP) {
    return X402_SKU_MAP[normalized as SkuId];
  }
  return X402_SKUS.find((sku) => sku.mcpTool === normalized);
}
