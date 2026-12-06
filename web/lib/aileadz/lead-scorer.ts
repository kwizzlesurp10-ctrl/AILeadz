import { fromMicroUsd, toMicroUsd, X402_SKU_MAP, type SkuId } from "../x402/config";
import { findUpstreamResource, getUpstreamResources } from "../x402/upstream-client";
import { quoteTaskValue, type TaskQuoteResult } from "./valuation";

export interface ScoreLeadInput {
  company?: string;
  domain?: string;
  brief?: string;
  industry?: string;
  role?: string;
  painPoint?: string;
  city?: string;
  budgetUsd?: number;
  ticker?: string;
  estimatedHoursPerWeek?: number;
}

export interface EnrichmentPlanStep {
  skuId: SkuId;
  upstreamService: string;
  resourceName: string;
  url: string;
  method: string;
  priceUsd: number;
  atomicAmount: string;
  rationale: string;
}

export interface LeadScoreResult {
  company: string | null;
  domain: string | null;
  industry: string | null;
  role: string | null;
  city: string | null;
  ticker: string | null;
  icpScore: number;
  priority: "A" | "B" | "C";
  matchedOccupation: string;
  blsOccupation: string;
  sector: string;
  hourlyLaborValueUsd: number;
  hourlyLaborValueMicroUsd: number;
  estimatedHoursPerWeek: number;
  weeklyLaborValueUsd: number;
  annualLaborValueUsd: number;
  projectedRoiMultiple: number;
  recommendedPrimarySku: SkuId;
  enrichmentPlan: EnrichmentPlanStep[];
  valuation: TaskQuoteResult;
  scoreBreakdown: {
    wageTierPoints: number;
    firmographicPoints: number;
    intentAndPainPoints: number;
    roleSeniorityPoints: number;
    budgetAndVolumePoints: number;
    enrichmentReadinessPoints: number;
  };
}

function buildPlanStep(
  skuId: SkuId,
  resourceUrlOrName: string,
  rationale: string
): EnrichmentPlanStep {
  const resource = findUpstreamResource(resourceUrlOrName);
  const sku = X402_SKU_MAP[skuId];
  return {
    skuId,
    upstreamService: resource?.source_service ?? sku.upstreamDependencies[0] ?? "aileadz",
    resourceName: resource?.name ?? sku.id,
    url: resource?.url ?? `https://kwizzlesurp.com${sku.httpPath}`,
    method: resource?.method ?? sku.method,
    priceUsd: resource?.price_usdc ?? resource?.price_usd ?? sku.priceUsd,
    atomicAmount: resource?.amount ?? resource?.atomic_amount ?? sku.atomicAmount,
    rationale,
  };
}

export function scoreLead(input: ScoreLeadInput): LeadScoreResult {
  const combinedBrief = [
    input.brief,
    input.painPoint,
    input.role,
    input.industry,
    input.company,
    input.domain,
    input.city,
    input.ticker,
  ]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ");

  const occupationHint = [input.role, input.industry].filter(Boolean).join(" ").trim() || undefined;
  const valuation = quoteTaskValue({
    taskDescription: combinedBrief || "Operations workflow automation",
    occupationHint,
  });

  // 1. Wage tier points (max 36): BLS wages span $37.24 - $90.38/hr
  const normalizedWage = Math.max(0, Math.min(1, (valuation.hourlyWageUsd - 35) / 56));
  const wageTierPoints = Math.round(16 + normalizedWage * 20);

  // 2. Firmographic completeness (max 14)
  let firmographicPoints = 0;
  if (input.company?.trim()) firmographicPoints += 6;
  if (input.domain?.trim()) firmographicPoints += 5;
  if (input.industry?.trim()) firmographicPoints += 3;

  // 3. Intent & pain point specificity (max 20)
  const painText = (input.brief ?? input.painPoint ?? "").trim();
  const lowerAll = combinedBrief.toLowerCase();
  let intentAndPainPoints = 0;
  if (painText.length >= 25) {
    intentAndPainPoints += 10;
  } else if (painText.length >= 8) {
    intentAndPainPoints += 6;
  }
  if (
    /\b(audit|compliance|automate|automation|reconcile|diligence|report|geo|seo|risk|treasury|pipeline|workflow|yield|margin)\b/.test(
      lowerAll
    )
  ) {
    intentAndPainPoints += 10;
  }

  // 4. Role seniority (max 10)
  let roleSeniorityPoints = 0;
  const roleLower = (input.role ?? "").toLowerCase();
  if (/\b(cfo|cto|ceo|coo|vp|vice president|founder|owner|director|head|partner)\b/.test(roleLower)) {
    roleSeniorityPoints = 10;
  } else if (/\b(manager|lead|broker|officer|counsel|controller|advisor|architect)\b/.test(roleLower)) {
    roleSeniorityPoints = 7;
  } else if (roleLower.length > 0) {
    roleSeniorityPoints = 4;
  }

  // 5. Budget & weekly labor volume (max 12)
  let budgetAndVolumePoints = 0;
  if (typeof input.budgetUsd === "number" && Number.isFinite(input.budgetUsd)) {
    if (input.budgetUsd >= 1000) budgetAndVolumePoints += 8;
    else if (input.budgetUsd >= 250) budgetAndVolumePoints += 6;
    else if (input.budgetUsd > 0) budgetAndVolumePoints += 3;
  }
  const estimatedHoursPerWeek =
    typeof input.estimatedHoursPerWeek === "number" &&
    Number.isFinite(input.estimatedHoursPerWeek) &&
    input.estimatedHoursPerWeek > 0
      ? Number(Math.min(168, Math.max(0.5, input.estimatedHoursPerWeek)).toFixed(2))
      : valuation.hoursEstimate;
  if (estimatedHoursPerWeek >= 12) budgetAndVolumePoints += 4;
  else if (estimatedHoursPerWeek >= 4) budgetAndVolumePoints += 2;
  budgetAndVolumePoints = Math.min(12, budgetAndVolumePoints);

  // 6. Upstream x402 enrichment readiness (max 8)
  const isPropertyLead =
    Boolean(input.city?.trim()) ||
    /\b(property|real estate|rental|multifamily|housing|parcel|lease|hoa|minneapolis|mn)\b/.test(
      lowerAll
    );
  const isGeoLead =
    Boolean(input.domain?.trim()) ||
    /\b(seo|geo|aeo|crawler|schema|llms\.txt|visibility|search|marketing|website)\b/.test(lowerAll);
  const isMarketLead =
    Boolean(input.ticker?.trim()) ||
    /\b(crypto|token|tokenized|equity|stock|eth|btc|usdc|defi|nav|base|treasury|volatility)\b/.test(
      lowerAll
    );

  let enrichmentReadinessPoints = 2;
  if (isPropertyLead || isGeoLead || isMarketLead) {
    enrichmentReadinessPoints = 8;
  }

  const icpScore = Math.max(
    0,
    Math.min(
      100,
      wageTierPoints +
        firmographicPoints +
        intentAndPainPoints +
        roleSeniorityPoints +
        budgetAndVolumePoints +
        enrichmentReadinessPoints
    )
  );

  const priority: "A" | "B" | "C" = icpScore >= 75 ? "A" : icpScore >= 50 ? "B" : "C";

  const hourlyLaborValueMicroUsd = toMicroUsd(valuation.hourlyWageUsd);
  const weeklyLaborValueMicroUsd = Math.round(hourlyLaborValueMicroUsd * estimatedHoursPerWeek);
  const annualLaborValueMicroUsd = weeklyLaborValueMicroUsd * 52;

  const enrichmentPlan: EnrichmentPlanStep[] = [];
  if (isPropertyLead) {
    enrichmentPlan.push(
      buildPlanStep(
        "property-lead-brief",
        "https://x402-mcp.onrender.com/mn/property-check",
        "Verify rental license status, open violations, and municipal property standing"
      ),
      buildPlanStep(
        "property-lead-brief",
        "https://civicpulse.kwizzlesurp.com/api/v1/compliance",
        "Cross-check parcel compliance, permits, and civic enforcement history"
      )
    );
  }
  if (isGeoLead) {
    enrichmentPlan.push(
      buildPlanStep(
        "geo-lead-audit",
        "https://apexseo-geo-mcp.vercel.app/api/audit/page",
        "Audit AI crawler readiness, JSON-LD schema completeness, and llms.txt coverage"
      ),
      buildPlanStep(
        "geo-lead-audit",
        "https://x402-crediting-swarm.vercel.app/api/swarm",
        "Verify vendor x402 payment & trust consensus across crediting swarm"
      )
    );
  }
  if (isMarketLead) {
    enrichmentPlan.push(
      buildPlanStep(
        "market-lead-signal",
        "https://alpha-sentinel-mcp.vercel.app/tools/tokenized_stock_nav_deviation",
        "Measure tokenized equity / crypto spread bps and market risk posture"
      ),
      buildPlanStep(
        "market-lead-signal",
        "https://x402-mcp.onrender.com/base/tx-decision",
        "Evaluate Base L2 gas/finality readiness for automated settlement"
      )
    );
  }

  if (enrichmentPlan.length === 0) {
    const fallbackResources = getUpstreamResources("x402orcle").slice(0, 1);
    const oracleUrl =
      fallbackResources[0]?.url ?? "https://oracle.kwizzlesurp.com/api/consult/oracle_diagnose_402";
    enrichmentPlan.push(
      buildPlanStep(
        "task-quote",
        oracleUrl,
        "Quote execution labor value and validate x402 monetization readiness"
      )
    );
  }

  const recommendedPrimarySku: SkuId = enrichmentPlan[0].skuId;
  const totalPlanMicroUsd =
    toMicroUsd(X402_SKU_MAP["lead-score"].priceUsd) +
    enrichmentPlan.reduce((sum, step) => sum + toMicroUsd(step.priceUsd), 0);

  const projectedRoiMultiple =
    totalPlanMicroUsd > 0
      ? Number((weeklyLaborValueMicroUsd / totalPlanMicroUsd).toFixed(2))
      : 0;

  return {
    company: input.company?.trim() || null,
    domain: input.domain?.trim() || null,
    industry: input.industry?.trim() || null,
    role: input.role?.trim() || null,
    city: input.city?.trim() || null,
    ticker: input.ticker?.trim() || null,
    icpScore,
    priority,
    matchedOccupation: valuation.occupation,
    blsOccupation: valuation.blsOccupation,
    sector: valuation.sector,
    hourlyLaborValueUsd: valuation.hourlyWageUsd,
    hourlyLaborValueMicroUsd,
    estimatedHoursPerWeek,
    weeklyLaborValueUsd: Number(fromMicroUsd(weeklyLaborValueMicroUsd).toFixed(2)),
    annualLaborValueUsd: Number(fromMicroUsd(annualLaborValueMicroUsd).toFixed(2)),
    projectedRoiMultiple,
    recommendedPrimarySku,
    enrichmentPlan,
    valuation,
    scoreBreakdown: {
      wageTierPoints,
      firmographicPoints,
      intentAndPainPoints,
      roleSeniorityPoints,
      budgetAndVolumePoints,
      enrichmentReadinessPoints,
    },
  };
}
