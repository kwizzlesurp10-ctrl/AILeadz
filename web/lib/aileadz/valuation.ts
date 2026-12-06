import rawBenchmarkSnapshot from "../../data/benchmark-snapshot.json";
import rawOccupations from "../../data/occupations.json";
import rawTaskValues from "../../data/task-values.json";
import { fromMicroUsd, toMicroUsd } from "../x402/config";

export interface OccupationRecord {
  gdpval_occupation: string;
  bls_occupation: string;
  hourly_wage: number;
  confidence: string;
  sector: string;
  sectors: string[];
  task_count: number;
  total_hours: number;
  avg_hours_per_task: number;
  total_value_usd: number;
  avg_value_per_task: number;
}

export interface TaskValueRecord {
  task_id: string;
  occupation: string;
  sector: string;
  hours_estimate: number;
  hourly_wage: number;
  task_value_usd: number;
}

interface BenchmarkAgentRow {
  signature: string;
  display_name: string;
  hidden: boolean;
  total_token_cost: number;
  num_tasks: number;
  profit_margin_pct: number;
  pay_rate_per_hour: number;
  avg_eval_score: number;
}

interface OccupationsFile {
  count: number;
  occupations: OccupationRecord[];
}

interface TaskValuesFile {
  total_tasks: number;
  total_value_usd: number;
  tasks: TaskValueRecord[];
}

interface BenchmarkSnapshotFile {
  agents: BenchmarkAgentRow[];
}

const occupationsData = rawOccupations as unknown as OccupationsFile;
const taskValuesData = rawTaskValues as unknown as TaskValuesFile;
const benchmarkData = rawBenchmarkSnapshot as unknown as BenchmarkSnapshotFile;

const FALLBACK_OCCUPATION = "General and Operations Managers";

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
  "this",
  "that",
  "will",
  "can",
  "all",
  "our",
  "your",
  "new",
  "build",
  "create",
]);

const OCCUPATION_SYNONYMS: Record<string, string[]> = {
  "Computer and Information Systems Managers": [
    "it",
    "infrastructure",
    "cto",
    "cio",
    "cybersecurity",
    "security",
    "cloud",
    "devops",
    "architecture",
    "erp",
    "system",
    "network",
    "database",
    "saas",
    "geo",
    "crawler",
    "schema",
    "seo",
  ],
  "Financial Managers": [
    "cfo",
    "treasury",
    "budget",
    "forecast",
    "cashflow",
    "capital",
    "valuation",
    "finance",
    "financial",
    "controller",
    "pnl",
    "balance",
    "sheet",
    "liquidity",
    "profitability",
  ],
  "Sales Representatives, Wholesale and Manufacturing, Technical and Scientific Products": [
    "b2b",
    "enterprise",
    "technical",
    "scientific",
    "biotech",
    "hardware",
    "equipment",
    "rfp",
    "solution",
    "selling",
    "quota",
    "pipeline",
  ],
  "First-Line Supervisors of Non-Retail Sales Workers": [
    "outbound",
    "sdr",
    "bdr",
    "account",
    "executive",
    "territory",
    "inside",
    "sales",
    "supervisor",
    "wholesale",
  ],
  "First-Line Supervisors of Retail Sales Workers": [
    "store",
    "retail",
    "merchandising",
    "pos",
    "branch",
    "floor",
    "shift",
    "associate",
  ],
  "Sales Managers": [
    "revenue",
    "crm",
    "hubspot",
    "salesforce",
    "pipeline",
    "quota",
    "conversion",
    "funnel",
    "sales",
    "lead",
    "prospect",
    "outbound",
    "deal",
  ],
  "Personal Financial Advisors": [
    "wealth",
    "retirement",
    "401k",
    "ira",
    "estate",
    "tax",
    "portfolio",
    "client",
    "advisory",
    "planning",
    "allocation",
  ],
  Editors: [
    "editorial",
    "copyedit",
    "proofread",
    "manuscript",
    "publication",
    "content",
    "style",
    "guide",
    "article",
    "llms",
    "geo",
    "seo",
    "copy",
  ],
  "First-Line Supervisors of Police and Detectives": [
    "police",
    "law",
    "enforcement",
    "patrol",
    "precinct",
    "dispatch",
    "incident",
    "crime",
    "public",
    "safety",
  ],
  "Software Developers": [
    "software",
    "code",
    "typescript",
    "python",
    "javascript",
    "nextjs",
    "react",
    "api",
    "endpoint",
    "backend",
    "frontend",
    "microservice",
    "mcp",
    "smart",
    "contract",
    "bug",
    "refactor",
    "deploy",
    "github",
    "git",
  ],
  "Film and Video Editors": [
    "video",
    "film",
    "editing",
    "cut",
    "montage",
    "premiere",
    "footage",
    "color",
    "grading",
    "reel",
    "postproduction",
  ],
  "News Analysts, Reporters, and Journalists": [
    "journalism",
    "news",
    "press",
    "article",
    "interview",
    "investigative",
    "media",
    "briefing",
    "newsletter",
    "coverage",
  ],
  "Medical Secretaries and Administrative Assistants": [
    "clinic",
    "patient",
    "intake",
    "hipaa",
    "ehr",
    "emr",
    "appointment",
    "medical",
    "scheduling",
    "chart",
    "billing",
  ],
  "Medical and Health Services Managers": [
    "hospital",
    "healthcare",
    "clinical",
    "clinic",
    "medical",
    "accreditation",
    "staffing",
    "care",
    "quality",
    "patient",
  ],
  "Nurse Practitioners": [
    "diagnosis",
    "triage",
    "clinical",
    "prescription",
    "care",
    "plan",
    "symptom",
    "patient",
    "treatment",
  ],
  Pharmacists: [
    "pharmacy",
    "medication",
    "dosage",
    "drug",
    "interaction",
    "formulary",
    "prescription",
    "pharmacology",
  ],
  "Registered Nurses": [
    "nursing",
    "icu",
    "ward",
    "bedside",
    "vital",
    "care",
    "discharge",
    "patient",
    "monitoring",
  ],
  "General and Operations Managers": [
    "operations",
    "sop",
    "workflow",
    "kpi",
    "efficiency",
    "process",
    "cross",
    "functional",
    "vendor",
    "general",
    "automation",
  ],
  "First-Line Supervisors of Production and Operating Workers": [
    "factory",
    "plant",
    "manufacturing",
    "assembly",
    "line",
    "oee",
    "shift",
    "throughput",
    "safety",
    "production",
  ],
  "Administrative Services Managers": [
    "facilities",
    "office",
    "administrative",
    "records",
    "procurement",
    "fleet",
    "space",
    "operations",
  ],
  "First-Line Supervisors of Office and Administrative Support Workers": [
    "backoffice",
    "clerical",
    "admin",
    "support",
    "coordination",
    "onboarding",
    "documentation",
  ],
  "Financial and Investment Analysts": [
    "equity",
    "stock",
    "crypto",
    "token",
    "tokenized",
    "nav",
    "spread",
    "bps",
    "volatility",
    "risk",
    "dcf",
    "model",
    "yield",
    "return",
    "alpha",
    "market",
    "investment",
    "eth",
    "btc",
    "usdc",
  ],
  "Shipping, Receiving, and Inventory Clerks": [
    "warehouse",
    "inventory",
    "sku",
    "freight",
    "shipping",
    "logistics",
    "fulfillment",
    "packing",
    "dock",
    "supply",
  ],
  "Mechanical Engineers": [
    "cad",
    "solidworks",
    "thermal",
    "tolerance",
    "mechanical",
    "stress",
    "fea",
    "prototype",
    "turbine",
    "hvac",
  ],
  "Project Management Specialists": [
    "project",
    "sprint",
    "milestone",
    "roadmap",
    "gantt",
    "jira",
    "agile",
    "scrum",
    "deliverable",
    "stakeholder",
    "timeline",
  ],
  "Industrial Engineers": [
    "lean",
    "six",
    "sigma",
    "bottleneck",
    "capacity",
    "ergonomics",
    "layout",
    "industrial",
    "time",
    "study",
  ],
  "Securities, Commodities, and Financial Services Sales Agents": [
    "brokerage",
    "trading",
    "dex",
    "defi",
    "swap",
    "settlement",
    "onchain",
    "base",
    "securities",
    "commodities",
    "treasury",
    "execution",
    "liquidity",
  ],
  "Accountants and Auditors": [
    "accounting",
    "audit",
    "auditor",
    "ledger",
    "trial",
    "balance",
    "reconcile",
    "reconciliation",
    "gaap",
    "ifrs",
    "invoice",
    "tax",
    "cpa",
    "workbook",
    "bookkeeping",
    "journal",
  ],
  "Counter and Rental Clerks": [
    "rental",
    "leasing",
    "counter",
    "checkout",
    "booking",
    "reservation",
    "deposit",
    "tenant",
  ],
  "Customer Service Representatives": [
    "support",
    "ticket",
    "zendesk",
    "intercom",
    "refund",
    "complaint",
    "customer",
    "helpdesk",
    "sla",
    "onboarding",
  ],
  Lawyers: [
    "legal",
    "contract",
    "nda",
    "msa",
    "indemnification",
    "liability",
    "litigation",
    "counsel",
    "statute",
    "clause",
    "patent",
    "trademark",
    "brief",
  ],
  "Order Clerks": [
    "order",
    "po",
    "purchase",
    "edi",
    "fulfillment",
    "backorder",
    "invoice",
    "catalog",
  ],
  "Audio and Video Technicians": [
    "audio",
    "microphone",
    "livestream",
    "broadcast",
    "sound",
    "av",
    "av",
    "streaming",
    "recording",
  ],
  "Producers and Directors": [
    "production",
    "campaign",
    "creative",
    "script",
    "shoot",
    "storyboard",
    "podcast",
    "webinar",
  ],
  "Recreation Workers": [
    "recreation",
    "community",
    "event",
    "camp",
    "park",
    "fitness",
    "program",
    "activity",
  ],
  "Sales Representatives, Wholesale and Manufacturing, Except Technical and Scientific Products": [
    "distributor",
    "wholesale",
    "marketing",
    "geo",
    "seo",
    "aeo",
    "ai",
    "search",
    "citation",
    "brand",
    "visibility",
    "growth",
    "outreach",
  ],
  "Child, Family, and School Social Workers": [
    "social",
    "family",
    "school",
    "casework",
    "welfare",
    "youth",
    "counseling",
    "community",
    "grant",
  ],
  "Compliance Officers": [
    "compliance",
    "regulatory",
    "kyc",
    "aml",
    "soc2",
    "gdpr",
    "ordinance",
    "permit",
    "violation",
    "inspection",
    "license",
    "municipal",
    "policy",
    "governance",
  ],
  "Property, Real Estate, and Community Association Managers": [
    "property",
    "real",
    "estate",
    "rental",
    "multifamily",
    "hoa",
    "condo",
    "landlord",
    "tenant",
    "lease",
    "parcel",
    "housing",
    "zoning",
    "minneapolis",
    "due",
    "diligence",
    "inspection",
  ],
  "Real Estate Brokers": [
    "broker",
    "commercial",
    "cre",
    "listing",
    "closing",
    "escrow",
    "cap",
    "rate",
    "noi",
    "acquisition",
    "title",
  ],
  "Real Estate Sales Agents": [
    "buyer",
    "seller",
    "comps",
    "showing",
    "mls",
    "residential",
    "mortgage",
    "home",
  ],
  "Buyers and Purchasing Agents": [
    "procurement",
    "sourcing",
    "vendor",
    "supplier",
    "rfq",
    "negotiate",
    "purchasing",
    "bom",
    "cost",
  ],
  "Private Detectives and Investigators": [
    "investigation",
    "background",
    "osint",
    "fraud",
    "forensic",
    "due",
    "diligence",
    "verification",
    "trust",
    "swarm",
  ],
  Concierges: [
    "hospitality",
    "hotel",
    "guest",
    "vip",
    "itinerary",
    "concierge",
    "travel",
    "reservation",
  ],
};

function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) {
    return token.slice(0, -3) + "y";
  }
  if (token.length > 4 && token.endsWith("ing")) {
    return token.slice(0, -3);
  }
  if (token.length > 3 && token.endsWith("ed")) {
    return token.slice(0, -2);
  }
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function tokenize(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  const out: string[] = [];
  for (const tok of raw) {
    out.push(tok);
    const stemmed = stemToken(tok);
    if (stemmed !== tok && stemmed.length >= 2) {
      out.push(stemmed);
    }
  }
  return out;
}

interface IndexedOccupation {
  record: OccupationRecord;
  tf: Map<string, number>;
  norm: number;
  lowerName: string;
  lowerSector: string;
}

const occupationDocs: {
  indexed: IndexedOccupation[];
  idf: Map<string, number>;
} = (() => {
  const docs = occupationsData.occupations.map((record) => {
    const synonyms = OCCUPATION_SYNONYMS[record.gdpval_occupation] ?? [];
    const combinedText = [
      record.gdpval_occupation,
      record.gdpval_occupation,
      record.bls_occupation,
      record.sector,
      ...synonyms,
      ...synonyms,
    ].join(" ");
    const tokens = tokenize(combinedText);
    const tf = new Map<string, number>();
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    return {
      record,
      tf,
      lowerName: record.gdpval_occupation.toLowerCase(),
      lowerSector: record.sector.toLowerCase(),
    };
  });

  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const tok of doc.tf.keys()) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }

  const N = docs.length;
  const idf = new Map<string, number>();
  for (const [tok, count] of df.entries()) {
    idf.set(tok, Math.log((N + 1) / (count + 1)) + 1);
  }

  const indexed: IndexedOccupation[] = docs.map((doc) => {
    let sqSum = 0;
    for (const [tok, count] of doc.tf.entries()) {
      const w = count * (idf.get(tok) ?? 1);
      sqSum += w * w;
    }
    return {
      ...doc,
      norm: Math.sqrt(sqSum) || 1,
    };
  });

  return { indexed, idf };
})();

export function getAllOccupations(): readonly OccupationRecord[] {
  return occupationsData.occupations;
}

export function getTaskValuesIndex(): readonly TaskValueRecord[] {
  return taskValuesData.tasks;
}

function estimateHours(
  taskDescription: string,
  occ: OccupationRecord,
  hoursOverride?: number
): number {
  if (typeof hoursOverride === "number" && Number.isFinite(hoursOverride)) {
    return Number(Math.max(0.25, Math.min(40, hoursOverride)).toFixed(2));
  }

  const lower = taskDescription.toLowerCase();
  let hours = occ.avg_hours_per_task || 3.5;

  if (/\b(quick|brief|single|check|lookup|verify|snippet|summary)\b/.test(lower)) {
    hours *= 0.6;
  } else if (
    /\b(comprehensive|full|enterprise|multi|quarterly|annual|migration|workbook|architecture|end-to-end)\b/.test(
      lower
    )
  ) {
    hours *= 1.35;
  }

  const wordCount = lower.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount >= 20) {
    hours += 0.75;
  } else if (wordCount <= 4) {
    hours = Math.min(hours, 2.5);
  }

  return Number(Math.max(0.25, Math.min(40, hours)).toFixed(2));
}

function computeSuggestedSkuPrice(grossTaskValueMicroUsd: number): {
  priceUsd: number;
  atomic: string;
} {
  if (grossTaskValueMicroUsd >= toMicroUsd(500)) {
    return { priceUsd: 0.05, atomic: "50000" };
  }
  if (grossTaskValueMicroUsd >= toMicroUsd(300)) {
    return { priceUsd: 0.04, atomic: "40000" };
  }
  if (grossTaskValueMicroUsd >= toMicroUsd(200)) {
    return { priceUsd: 0.03, atomic: "30000" };
  }
  if (grossTaskValueMicroUsd >= toMicroUsd(120)) {
    return { priceUsd: 0.02, atomic: "20000" };
  }
  return { priceUsd: 0.01, atomic: "10000" };
}

function getBestBenchmarkReference(): {
  agent: string;
  avgTokenCostPerTaskUsd: number;
  avgPayRatePerHourUsd: number;
  profitMarginPct: number;
} {
  const sorted = [...benchmarkData.agents].sort(
    (a, b) => b.profit_margin_pct - a.profit_margin_pct || b.pay_rate_per_hour - a.pay_rate_per_hour
  );
  const best = sorted[0];
  if (!best) {
    return {
      agent: "ATIC-DEEPSEEK",
      avgTokenCostPerTaskUsd: 0.05,
      avgPayRatePerHourUsd: 2579.13,
      profitMarginPct: 99.97,
    };
  }
  const avgCost =
    best.num_tasks > 0 ? Number((best.total_token_cost / best.num_tasks).toFixed(4)) : 0.05;
  return {
    agent: best.display_name || best.signature,
    avgTokenCostPerTaskUsd: avgCost,
    avgPayRatePerHourUsd: best.pay_rate_per_hour,
    profitMarginPct: best.profit_margin_pct,
  };
}

export interface QuoteTaskValueInput {
  taskDescription?: string;
  instruction?: string;
  occupationHint?: string;
  hoursOverride?: number;
}

export interface TaskQuoteResult {
  taskDescription: string;
  occupation: string;
  blsOccupation: string;
  sector: string;
  confidence: string;
  matchScore: number;
  matchedKeywords: string[];
  hourlyWageUsd: number;
  hourlyWageMicroUsd: number;
  hoursEstimate: number;
  grossTaskValueUsd: number;
  grossTaskValueMicroUsd: number;
  suggestedSkuPriceUsd: number;
  suggestedSkuAtomic: string;
  estimatedAgentTokenCostUsd: number;
  projectedNetMarginPct: number;
  roiMultiple: number;
  benchmarkReference: {
    agent: string;
    avgTokenCostPerTaskUsd: number;
    avgPayRatePerHourUsd: number;
    profitMarginPct: number;
  };
  comparableGdpValTasks: TaskValueRecord[];
  alternatives: Array<{
    occupation: string;
    hourlyWageUsd: number;
    sector: string;
    score: number;
  }>;
}

export function quoteTaskValue(input: QuoteTaskValueInput): TaskQuoteResult {
  const rawDescription = (input.taskDescription ?? input.instruction ?? "").trim();
  const hint = (input.occupationHint ?? "").trim();
  const combinedQuery = [rawDescription, hint].filter(Boolean).join(" ");

  const queryTokens = tokenize(combinedQuery);
  const queryTf = new Map<string, number>();
  for (const tok of queryTokens) {
    queryTf.set(tok, (queryTf.get(tok) ?? 0) + 1);
  }

  let querySqSum = 0;
  for (const [tok, count] of queryTf.entries()) {
    const w = count * (occupationDocs.idf.get(tok) ?? 1);
    querySqSum += w * w;
  }
  const queryNorm = Math.sqrt(querySqSum) || 1;
  const lowerHint = hint.toLowerCase();
  const lowerDesc = rawDescription.toLowerCase();

  const scored = occupationDocs.indexed.map((doc) => {
    let dot = 0;
    const matchedKeywords = new Set<string>();
    for (const [tok, qCount] of queryTf.entries()) {
      const dCount = doc.tf.get(tok);
      if (dCount) {
        const idf = occupationDocs.idf.get(tok) ?? 1;
        dot += qCount * idf * (dCount * idf);
        matchedKeywords.add(tok);
      }
    }
    let score = dot / (doc.norm * queryNorm);

    if (lowerHint) {
      if (doc.lowerName === lowerHint) {
        score += 2.0;
      } else if (doc.lowerName.includes(lowerHint) || lowerHint.includes(doc.lowerName)) {
        score += 1.0;
      } else if (doc.lowerSector.includes(lowerHint)) {
        score += 0.4;
      }
    }

    if (lowerDesc.includes(doc.lowerName)) {
      score += 0.9;
    }

    return {
      doc,
      score,
      matchedKeywords: Array.from(matchedKeywords),
    };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.doc.record.hourly_wage - a.doc.record.hourly_wage ||
      a.doc.record.gdpval_occupation.localeCompare(b.doc.record.gdpval_occupation)
  );

  const fallbackDoc =
    occupationDocs.indexed.find((d) => d.record.gdpval_occupation === FALLBACK_OCCUPATION) ??
    occupationDocs.indexed[0];

  const top = scored[0];
  const chosen =
    top && top.score > 0
      ? top
      : {
          doc: fallbackDoc,
          score: 0.1,
          matchedKeywords: [] as string[],
        };

  const occ = chosen.doc.record;
  const hoursEstimate = estimateHours(rawDescription, occ, input.hoursOverride);
  const hourlyWageMicroUsd = toMicroUsd(occ.hourly_wage);
  const grossTaskValueMicroUsd = Math.round(hourlyWageMicroUsd * hoursEstimate);
  const grossTaskValueUsd = Number(fromMicroUsd(grossTaskValueMicroUsd).toFixed(2));

  const skuTier = computeSuggestedSkuPrice(grossTaskValueMicroUsd);
  const benchRef = getBestBenchmarkReference();
  const baseHours = Math.max(0.5, occ.avg_hours_per_task || 3.5);
  const estimatedAgentTokenCostUsd = Number(
    Math.max(0.02, benchRef.avgTokenCostPerTaskUsd * (hoursEstimate / baseHours)).toFixed(4)
  );
  const estimatedTokenCostMicroUsd = toMicroUsd(estimatedAgentTokenCostUsd);

  const projectedNetMarginPct =
    grossTaskValueMicroUsd > 0
      ? Number(
          (
            ((grossTaskValueMicroUsd - estimatedTokenCostMicroUsd) / grossTaskValueMicroUsd) *
            100
          ).toFixed(2)
        )
      : 0;

  const skuMicroUsd = toMicroUsd(skuTier.priceUsd);
  const roiMultiple =
    skuMicroUsd > 0 ? Number((grossTaskValueMicroUsd / skuMicroUsd).toFixed(2)) : 0;

  const comparableGdpValTasks = taskValuesData.tasks
    .filter((t) => t.occupation === occ.gdpval_occupation)
    .slice(0, 3);

  const alternatives = scored
    .filter((s) => s.doc.record.gdpval_occupation !== occ.gdpval_occupation && s.score > 0)
    .slice(0, 3)
    .map((s) => ({
      occupation: s.doc.record.gdpval_occupation,
      hourlyWageUsd: s.doc.record.hourly_wage,
      sector: s.doc.record.sector,
      score: Number(Math.min(1, s.score).toFixed(4)),
    }));

  return {
    taskDescription: rawDescription || occ.gdpval_occupation,
    occupation: occ.gdpval_occupation,
    blsOccupation: occ.bls_occupation,
    sector: occ.sector,
    confidence: occ.confidence,
    matchScore: Number(Math.min(1, chosen.score).toFixed(4)),
    matchedKeywords: chosen.matchedKeywords.slice(0, 10),
    hourlyWageUsd: occ.hourly_wage,
    hourlyWageMicroUsd,
    hoursEstimate,
    grossTaskValueUsd,
    grossTaskValueMicroUsd,
    suggestedSkuPriceUsd: skuTier.priceUsd,
    suggestedSkuAtomic: skuTier.atomic,
    estimatedAgentTokenCostUsd,
    projectedNetMarginPct,
    roiMultiple,
    benchmarkReference: benchRef,
    comparableGdpValTasks,
    alternatives,
  };
}
