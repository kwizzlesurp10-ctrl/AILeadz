"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Award,
  Check,
  CheckCircle2,
  Copy,
  Globe,
  Lock,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Zap,
} from "lucide-react";
import {
  OPERATOR_BRANDING,
  X402_ASSET,
  X402_ASSET_SYMBOL,
  X402_NETWORK,
  X402_PAY_TO,
  X402_SKUS,
  X402_VERSION,
  type SkuConfig,
  type SkuId,
} from "@/lib/x402/config";
import benchmarkSnapshot from "@/data/benchmark-snapshot.json";
import kwizzlesurpManifest from "@/data/kwizzlesurp-manifest.json";

interface HealthState {
  ok: boolean;
  x402Version?: number;
  network?: string;
  payTo?: string;
  asset?: string;
  verificationMode?: string;
  facilitatorConfigured?: boolean;
  facilitatorUrl?: string | null;
  statusCode?: number;
  error?: string;
}

interface CatalogSkuItem {
  id: SkuId | string;
  httpPath: string;
  method: string;
  mcpTool: string;
  priceUsd: number;
  priceDisplay: string;
  atomicAmount: string;
  title: string;
  description: string;
  upstreamDependencies: readonly string[];
  bazaarTags: readonly string[];
  sampleInput: Record<string, unknown>;
}

interface UpstreamOrigin {
  id: string;
  discovery_url: string;
  ok: boolean;
  upstream_service: string | null;
  base_url: string | null;
  paid_resource_count: number;
}

interface UpstreamResource {
  name: string;
  url: string;
  method: string;
  network: string;
  source_service: string;
  price: string;
  description: string;
}

interface InspectorResult {
  action: string;
  status: number;
  url: string;
  method: string;
  paymentRequiredHeader: string | null;
  decodedChallenge: Record<string, unknown> | null;
  paymentResponseHeader: string | null;
  decodedReceipt: Record<string, unknown> | null;
  body: unknown;
  rawBody: string;
  timestamp: string;
}

interface ProbeResult {
  status: number;
  url: string;
  method: string;
  body: Record<string, unknown> | null;
  rawBody: string;
  timestamp: string;
}

function decodeBase64OrJsonClient(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  try {
    const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const decoded = new TextDecoder().decode(bytes);
    return JSON.parse(decoded) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function sanitizeSampleInput(sampleInput: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...sampleInput };
  if ("upstreamMode" in copy) {
    copy.upstreamMode = "discover";
  }
  return copy;
}

function formatUsd(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

const DEFAULT_SKUS: CatalogSkuItem[] = X402_SKUS.map((sku: SkuConfig) => ({
  id: sku.id,
  httpPath: sku.httpPath,
  method: sku.method,
  mcpTool: sku.mcpTool,
  priceUsd: sku.priceUsd,
  priceDisplay: sku.priceDisplay,
  atomicAmount: sku.atomicAmount,
  title: sku.title,
  description: sku.description,
  upstreamDependencies: sku.upstreamDependencies,
  bazaarTags: sku.bazaarTags,
  sampleInput: sanitizeSampleInput(sku.sampleInput),
}));

const DEFAULT_ORIGINS: UpstreamOrigin[] = kwizzlesurpManifest.aggregated_from;
const DEFAULT_RESOURCES: UpstreamResource[] = kwizzlesurpManifest.resource_details.map((r) => ({
  name: r.name,
  url: r.url,
  method: r.method,
  network: r.network,
  source_service: r.source_service,
  price: r.price,
  description: r.description,
}));

export default function HomePage() {
  const [health, setHealth] = useState<HealthState | null>(null);
  const [skus, setSkus] = useState<CatalogSkuItem[]>(DEFAULT_SKUS);
  const [origins, setOrigins] = useState<UpstreamOrigin[]>(DEFAULT_ORIGINS);
  const [resources, setResources] = useState<UpstreamResource[]>(DEFAULT_RESOURCES);
  const [liveSyncing, setLiveSyncing] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Leaderboard state
  const [showHiddenAgents, setShowHiddenAgents] = useState<boolean>(true);

  // Interactive Zero-Mock x402 Console state
  const [selectedSkuId, setSelectedSkuId] = useState<string>(DEFAULT_SKUS[0].id);
  const [requestBodyText, setRequestBodyText] = useState<string>(
    JSON.stringify(DEFAULT_SKUS[0].sampleInput, null, 2)
  );
  const [paymentSignatureInput, setPaymentSignatureInput] = useState<string>("");
  const [inspectorLoading, setInspectorLoading] = useState<boolean>(false);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [inspectorResult, setInspectorResult] = useState<InspectorResult | null>(null);

  // Non-spending Live Upstream 402 Probe state (discover mode only)
  const [probeUrl, setProbeUrl] = useState<string>(
    "https://x402-mcp.onrender.com/mn/property-check?address=1700+Penn+Ave+N"
  );
  const [probeMethod, setProbeMethod] = useState<"GET" | "POST">("GET");
  const [probeLoading, setProbeLoading] = useState<boolean>(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);

  const selectedSku = useMemo(
    () => skus.find((item) => item.id === selectedSkuId) ?? skus[0] ?? DEFAULT_SKUS[0],
    [skus, selectedSkuId]
  );

  const loadGatewayTelemetry = useCallback(async () => {
    setLiveSyncing(true);
    try {
      const [healthRes, catalogRes, upstreamsRes] = await Promise.allSettled([
        fetch("/api/health", { cache: "no-store" }),
        fetch("/api/x402/catalog", { cache: "no-store" }),
        fetch("/api/x402/upstreams", { cache: "no-store" }),
      ]);

      if (healthRes.status === "fulfilled") {
        const res = healthRes.value;
        const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (json && typeof json === "object") {
          setHealth({
            ok: Boolean(json.ok ?? res.ok),
            x402Version: typeof json.x402Version === "number" ? json.x402Version : X402_VERSION,
            network: typeof json.network === "string" ? json.network : X402_NETWORK,
            payTo: typeof json.payTo === "string" ? json.payTo : X402_PAY_TO,
            asset: typeof json.asset === "string" ? json.asset : X402_ASSET,
            verificationMode:
              typeof json.verificationMode === "string" ? json.verificationMode : "facilitator",
            facilitatorConfigured:
              typeof json.facilitatorConfigured === "boolean"
                ? json.facilitatorConfigured
                : undefined,
            facilitatorUrl:
              typeof json.facilitatorUrl === "string" ? json.facilitatorUrl : null,
            statusCode: res.status,
          });
        } else {
          setHealth({ ok: res.ok, statusCode: res.status });
        }
      }

      if (catalogRes.status === "fulfilled" && catalogRes.value.ok) {
        const json = (await catalogRes.value.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        const candidateSkus = (json?.skus ?? json?.catalog) as unknown;
        if (Array.isArray(candidateSkus) && candidateSkus.length > 0) {
          const normalized = candidateSkus.map((raw) => {
            const item = raw as CatalogSkuItem;
            return {
              ...item,
              sampleInput: sanitizeSampleInput(item.sampleInput ?? {}),
            };
          });
          setSkus(normalized);
        }
      }

      if (upstreamsRes.status === "fulfilled" && upstreamsRes.value.ok) {
        const json = (await upstreamsRes.value.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        const candidateOrigins = (json?.origins ?? json?.aggregated_from) as unknown;
        if (Array.isArray(candidateOrigins) && candidateOrigins.length > 0) {
          setOrigins(candidateOrigins as UpstreamOrigin[]);
        }
        const candidateResources = (json?.resource_details ?? json?.resources) as unknown;
        if (
          Array.isArray(candidateResources) &&
          candidateResources.length > 0 &&
          typeof candidateResources[0] === "object"
        ) {
          setResources(candidateResources as UpstreamResource[]);
        }
      }
    } finally {
      setLiveSyncing(false);
    }
  }, []);

  useEffect(() => {
    void loadGatewayTelemetry();
  }, [loadGatewayTelemetry]);

  const handleSelectSku = (sku: CatalogSkuItem) => {
    setSelectedSkuId(sku.id);
    setRequestBodyText(JSON.stringify(sanitizeSampleInput(sku.sampleInput), null, 2));
    setInspectorError(null);
  };

  const handleCopy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(label);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // Clipboard unavailable in insecure context
    }
  };

  const runGatewayRequest = async (opts: {
    action: string;
    method: "GET" | "POST";
    paymentSignature?: string;
  }) => {
    setInspectorLoading(true);
    setInspectorError(null);

    try {
      const headers: Record<string, string> = {
        Accept: "application/json",
      };
      let body: string | undefined;

      if (opts.method === "POST") {
        headers["Content-Type"] = "application/json";
        if (requestBodyText.trim()) {
          // Validate JSON locally so user sees clear syntax feedback before posting
          JSON.parse(requestBodyText);
          body = requestBodyText;
        } else {
          body = "{}";
        }
      }

      if (opts.paymentSignature !== undefined && opts.paymentSignature.trim() !== "") {
        headers["PAYMENT-SIGNATURE"] = opts.paymentSignature.trim();
      }

      const res = await fetch(selectedSku.httpPath, {
        method: opts.method,
        headers,
        body,
      });

      const rawBody = await res.text();
      let parsedBody: unknown = rawBody;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        // Keep rawBody string
      }

      const paymentRequiredHeader = res.headers.get("PAYMENT-REQUIRED");
      const paymentResponseHeader = res.headers.get("PAYMENT-RESPONSE");

      const decodedChallenge =
        decodeBase64OrJsonClient(paymentRequiredHeader) ??
        (res.status === 402 && parsedBody && typeof parsedBody === "object"
          ? (parsedBody as Record<string, unknown>)
          : null);

      const decodedReceipt = decodeBase64OrJsonClient(paymentResponseHeader);

      setInspectorResult({
        action: opts.action,
        status: res.status,
        url: selectedSku.httpPath,
        method: opts.method,
        paymentRequiredHeader,
        decodedChallenge,
        paymentResponseHeader,
        decodedReceipt,
        body: parsedBody,
        rawBody,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      setInspectorError(err instanceof Error ? err.message : "Failed to inspect endpoint");
    } finally {
      setInspectorLoading(false);
    }
  };

  const runUpstreamDiscoverProbe = async () => {
    setProbeLoading(true);
    setProbeError(null);
    try {
      const res = await fetch("/api/x402/upstreams/probe", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          url: probeUrl.trim(),
          method: probeMethod,
          mode: "discover",
        }),
      });
      const rawBody = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
      setProbeResult({
        status: res.status,
        url: probeUrl.trim(),
        method: probeMethod,
        body: parsed,
        rawBody,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : "Upstream probe request failed");
    } finally {
      setProbeLoading(false);
    }
  };

  const visibleAgents = useMemo(() => {
    const list = benchmarkSnapshot.agents;
    return showHiddenAgents ? list : list.filter((agent) => !agent.hidden);
  }, [showHiddenAgents]);

  const featuredResources = useMemo(() => {
    const seen = new Set<string>();
    const picked: UpstreamResource[] = [];
    for (const r of resources) {
      if (!seen.has(r.source_service)) {
        seen.add(r.source_service);
        picked.push(r);
      }
      if (picked.length >= 12) break;
    }
    return picked;
  }, [resources]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Navigation & Gateway Identity Bar */}
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <Zap className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight text-white">
                  AILeadz x402 Yield Hub
                </h1>
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  x402 v{X402_VERSION} · Base Mainnet
                </span>
              </div>
              <p className="text-xs text-slate-400">
                AI Lead Valuation, Deterministic BLS Task Pricing &amp; LiveBench Yield Gateway
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <button
              type="button"
              onClick={() => void loadGatewayTelemetry()}
              disabled={liveSyncing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-slate-300 transition hover:border-slate-700 hover:text-white disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${liveSyncing ? "animate-spin" : ""}`} />
              {health?.ok ? "Gateway Healthy" : "Sync Status"}
            </button>
            <Link
              href="/mcp"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-sky-300 transition hover:border-sky-500/40"
            >
              /mcp <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/.well-known/x402"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-slate-300 transition hover:border-slate-700"
            >
              /.well-known/x402
            </Link>
            <Link
              href="/dashboard"
              className="rounded-lg border border-slate-800 px-3 py-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
            >
              Dashboard
            </Link>
            <Link
              href="/login"
              className="rounded-lg bg-slate-800 px-3 py-1.5 font-medium text-slate-200 transition hover:bg-slate-700"
            >
              Sign in
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-10 px-6 py-8">
        {/* Hero & On-Chain Settlement Target Banner */}
        <section className="grid gap-6 lg:grid-cols-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 lg:col-span-2">
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-sky-500/30 bg-sky-500/10 px-3 py-1 text-xs font-medium text-sky-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              Zero-Mock Fail-Closed x402 Gateway · Streamable HTTP MCP
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Monetized Lead Scoring, BLS Valuation &amp; Composable KwizzleSurp Intelligence
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-300">
              AILeadz packages <strong>44 BLS occupations</strong>,{" "}
              <strong>220 GDPVal tasks</strong> (
              <strong>{formatUsd(benchmarkSnapshot.pool_summary.total_value_usd)}</strong> total
              economic pool), and <strong>9 LiveBench AI agents</strong> into{" "}
              <strong>{skus.length} pay-per-call x402 SKUs</strong> settled in Base Mainnet USDC
              with composable enrichment across <strong>{origins.length} KwizzleSurp x402 origins</strong>.
            </p>

            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  GDPVal Task Pool
                </div>
                <div className="mt-1 text-xl font-bold text-white">
                  {formatUsd(benchmarkSnapshot.pool_summary.total_value_usd)}
                </div>
                <div className="mt-0.5 text-xs text-slate-400">
                  {benchmarkSnapshot.pool_summary.total_tasks} tasks ·{" "}
                  {benchmarkSnapshot.pool_summary.occupation_count} occupations
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Paid x402 SKUs
                </div>
                <div className="mt-1 text-xl font-bold text-emerald-400">{skus.length} Endpoints</div>
                <div className="mt-0.5 text-xs text-slate-400">
                  $0.01 – $0.05 USDC · MCP + HTTP
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Upstream Mesh
                </div>
                <div className="mt-1 text-xl font-bold text-sky-400">
                  {origins.length} Origins · {resources.length} Tools
                </div>
                <div className="mt-0.5 text-xs text-slate-400">
                  SSRF allowlisted · Non-spending probe
                </div>
              </div>
            </div>
          </div>

          {/* Settlement Terms Card */}
          <div className="flex flex-col justify-between rounded-2xl border border-emerald-500/25 bg-slate-900/90 p-6">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                  Settlement Target
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    health?.ok
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-slate-800 text-slate-300"
                  }`}
                >
                  <Activity className="h-3 w-3" />
                  {health?.verificationMode ?? "facilitator"}
                </span>
              </div>

              <div className="mt-4 space-y-3 text-xs">
                <div>
                  <div className="text-slate-400">Payee (`payTo`)</div>
                  <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 font-mono text-[11px] text-emerald-300">
                    <span className="truncate">{X402_PAY_TO}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopy("payTo", X402_PAY_TO)}
                      className="shrink-0 text-slate-400 hover:text-white"
                      aria-label="Copy payTo address"
                    >
                      {copiedKey === "payTo" ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                    <div className="text-slate-400">Network</div>
                    <div className="mt-0.5 font-mono font-semibold text-white">
                      Base ({X402_NETWORK})
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                    <div className="text-slate-400">Asset</div>
                    <div className="mt-0.5 font-mono font-semibold text-white">
                      {X402_ASSET_SYMBOL} (6 dec)
                    </div>
                  </div>
                </div>

                <div>
                  <div className="text-slate-400">USDC Contract (`asset`)</div>
                  <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 font-mono text-[11px] text-slate-300">
                    <span className="truncate">{X402_ASSET}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopy("asset", X402_ASSET)}
                      className="shrink-0 text-slate-400 hover:text-white"
                      aria-label="Copy USDC contract address"
                    >
                      {copiedKey === "asset" ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-800 pt-3 text-[11px] text-slate-400">
              <Link href="/openapi.json" className="hover:text-sky-300">
                openapi.json
              </Link>
              <span>·</span>
              <Link href="/llms.txt" className="hover:text-sky-300">
                llms.txt
              </Link>
              <span>·</span>
              <Link href="/.well-known/agent-card.json" className="hover:text-sky-300">
                agent-card.json
              </Link>
              <span>·</span>
              <Link href="/server.json" className="hover:text-sky-300">
                server.json
              </Link>
            </div>
          </div>
        </section>

        {/* 6-SKU Paid Catalog */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold text-white">Paid x402 SKU Catalog (6 SKUs)</h2>
              <p className="text-xs text-slate-400">
                All endpoints enforce verify-before-compute HTTP 402 challenges and settle via Base
                Mainnet USDC facilitator. Click any SKU to load it into the live inspector below.
              </p>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {skus.map((sku) => {
              const isSelected = sku.id === selectedSku.id;
              return (
                <div
                  key={sku.id}
                  className={`flex flex-col justify-between rounded-2xl border p-5 transition ${
                    isSelected
                      ? "border-emerald-500/60 bg-slate-900 shadow-lg shadow-emerald-950/30"
                      : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-mono text-xs text-sky-400">{sku.id}</span>
                        <h3 className="mt-0.5 text-base font-semibold text-white">{sku.title}</h3>
                      </div>
                      <span className="shrink-0 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs font-bold text-emerald-300">
                        {sku.priceDisplay} USDC
                      </span>
                    </div>

                    <p className="mt-2.5 text-xs leading-relaxed text-slate-300">
                      {sku.description}
                    </p>

                    <div className="mt-3 space-y-1.5 font-mono text-[11px] text-slate-400">
                      <div>
                        <span className="text-slate-500">HTTP:</span>{" "}
                        <span className="text-slate-200">
                          {sku.method} {sku.httpPath}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">MCP:</span>{" "}
                        <span className="text-sky-300">{sku.mcpTool}</span>
                      </div>
                      <div>
                        <span className="text-slate-500">Atomic:</span>{" "}
                        <span className="text-slate-300">{sku.atomicAmount}</span>
                      </div>
                    </div>

                    {sku.upstreamDependencies.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {sku.upstreamDependencies.map((dep) => (
                          <span
                            key={dep}
                            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-300"
                          >
                            +{dep}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => handleSelectSku(sku)}
                    className={`mt-4 w-full rounded-xl px-3 py-2 text-xs font-semibold transition ${
                      isSelected
                        ? "bg-emerald-500 text-slate-950"
                        : "border border-slate-700 bg-slate-950 text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300"
                    }`}
                  >
                    {isSelected ? "Loaded in 402 Inspector" : "Inspect 402 Challenge"}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Interactive Zero-Mock x402 Protocol Console */}
        <section className="space-y-4">
          <div>
            <div className="flex items-center gap-2">
              <Terminal className="h-5 w-5 text-amber-400" />
              <h2 className="text-xl font-bold text-white">
                Zero-Mock Interactive x402 Verification Console
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              No mock signatures or client secrets exist here. Inspect real HTTP{" "}
              <code className="text-amber-300">402 PAYMENT-REQUIRED</code> challenges, test a real
              Base USDC <code className="text-emerald-300">PAYMENT-SIGNATURE</code> (or verify
              fail-closed rejection), and probe allowlisted KwizzleSurp origins at $0.00 spend.
            </p>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Left Panel: Live 402 Challenge Inspector + Real PAYMENT-SIGNATURE Tester */}
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">
                  1. Live 402 Challenge &amp; Real Signature Tester
                </h3>
                <select
                  value={selectedSku.id}
                  onChange={(e) => {
                    const found = skus.find((item) => item.id === e.target.value);
                    if (found) handleSelectSku(found);
                  }}
                  aria-label="Select x402 SKU"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-white"
                >
                  {skus.map((sku) => (
                    <option key={sku.id} value={sku.id}>
                      {sku.id} ({sku.priceDisplay})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  JSON Request Body for <code className="text-sky-300">{selectedSku.httpPath}</code>
                </label>
                <textarea
                  value={requestBodyText}
                  onChange={(e) => setRequestBodyText(e.target.value)}
                  rows={5}
                  spellCheck={false}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={inspectorLoading}
                  onClick={() =>
                    void runGatewayRequest({
                      action: "Unpaid POST Challenge",
                      method: "POST",
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-60"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Inspect 402 Challenge (POST)
                </button>

                <button
                  type="button"
                  disabled={inspectorLoading}
                  onClick={() =>
                    void runGatewayRequest({
                      action: "Unpaid GET Discovery Probe",
                      method: "GET",
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-60"
                >
                  GET 402 Probe
                </button>
              </div>

              <div className="border-t border-slate-800 pt-4">
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Real Base USDC <code className="text-emerald-300">PAYMENT-SIGNATURE</code> Header
                  (base64 or JSON)
                </label>
                <textarea
                  value={paymentSignatureInput}
                  onChange={(e) => setPaymentSignatureInput(e.target.value)}
                  rows={3}
                  placeholder="Paste real x402 v2 base64 PAYMENT-SIGNATURE payload from an EIP-3009 Base USDC wallet/client..."
                  spellCheck={false}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                />
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={inspectorLoading || !paymentSignatureInput.trim()}
                    onClick={() =>
                      void runGatewayRequest({
                        action: "Submit Real PAYMENT-SIGNATURE",
                        method: "POST",
                        paymentSignature: paymentSignatureInput,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Submit Real PAYMENT-SIGNATURE
                  </button>

                  <button
                    type="button"
                    disabled={inspectorLoading}
                    onClick={() =>
                      void runGatewayRequest({
                        action: "Fail-Closed Invalid Signature Probe",
                        method: "POST",
                        paymentSignature: "invalid-zero-mock-probe-signature",
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-60"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    Verify Fail-Closed Rejection
                  </button>
                </div>
              </div>

              {inspectorError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200">
                  {inspectorError}
                </div>
              )}

              {inspectorResult && (
                <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-white">{inspectorResult.action}</span>
                    <span
                      className={`rounded-md px-2 py-0.5 font-mono font-bold ${
                        inspectorResult.status === 200
                          ? "bg-emerald-500/20 text-emerald-300"
                          : inspectorResult.status === 402
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-rose-500/20 text-rose-300"
                      }`}
                    >
                      HTTP {inspectorResult.status}
                    </span>
                  </div>

                  {inspectorResult.decodedChallenge && (
                    <div>
                      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                        Decoded PAYMENT-REQUIRED Challenge
                      </div>
                      <pre className="max-h-52 overflow-auto rounded-lg border border-slate-800 bg-slate-900 p-2.5 font-mono text-[11px] text-slate-200">
                        {JSON.stringify(inspectorResult.decodedChallenge, null, 2)}
                      </pre>
                    </div>
                  )}

                  {inspectorResult.decodedReceipt && (
                    <div>
                      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                        Decoded PAYMENT-RESPONSE Receipt
                      </div>
                      <pre className="max-h-40 overflow-auto rounded-lg border border-emerald-500/30 bg-slate-900 p-2.5 font-mono text-[11px] text-emerald-200">
                        {JSON.stringify(inspectorResult.decodedReceipt, null, 2)}
                      </pre>
                    </div>
                  )}

                  <div>
                    <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Response Body
                    </div>
                    <pre className="max-h-52 overflow-auto rounded-lg border border-slate-800 bg-slate-900 p-2.5 font-mono text-[11px] text-slate-300">
                      {typeof inspectorResult.body === "string"
                        ? inspectorResult.body
                        : JSON.stringify(inspectorResult.body, null, 2)}
                    </pre>
                  </div>
                </div>
              )}
            </div>

            {/* Right Panel: Non-Spending Live Upstream 402 Probe */}
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">
                  2. Non-Spending Live Upstream 402 Probe (`discover`)
                </h3>
                <span className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[11px] text-sky-300">
                  spentAtomic: 0
                </span>
              </div>

              <p className="text-xs text-slate-400">
                Calls <code className="text-sky-300">POST /api/x402/upstreams/probe</code> in{" "}
                <code className="text-emerald-300">mode: &quot;discover&quot;</code> against the 6
                SSRF-allowlisted KwizzleSurp x402 origins. Never spends USDC and rejects
                non-allowlisted hosts with HTTP 400.
              </p>

              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Quick-Pick Upstream Resource
                  </label>
                  <select
                    value={probeUrl}
                    onChange={(e) => {
                      const nextUrl = e.target.value;
                      setProbeUrl(nextUrl);
                      const matched = resources.find((r) => r.url === nextUrl);
                      if (matched) {
                        setProbeMethod(matched.method === "POST" ? "POST" : "GET");
                      }
                    }}
                    className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-200"
                  >
                    <option value="https://x402-mcp.onrender.com/mn/property-check?address=1700+Penn+Ave+N">
                      x402-mcp — Minneapolis Rental Compliance (GET)
                    </option>
                    {featuredResources.map((res) => (
                      <option key={`${res.url}-${res.method}`} value={res.url}>
                        {res.source_service} — {res.name} ({res.method} · {res.price})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Target HTTPS URL
                    </label>
                    <input
                      type="text"
                      value={probeUrl}
                      onChange={(e) => setProbeUrl(e.target.value)}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">Method</label>
                    <select
                      value={probeMethod}
                      onChange={(e) => setProbeMethod(e.target.value as "GET" | "POST")}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                    </select>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={probeLoading || !probeUrl.trim()}
                  onClick={() => void runUpstreamDiscoverProbe()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
                >
                  <Globe className="h-3.5 w-3.5" />
                  {probeLoading ? "Probing Upstream..." : "Probe Live Upstream 402 ($0 Spent)"}
                </button>
              </div>

              {probeError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200">
                  {probeError}
                </div>
              )}

              {probeResult && (
                <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-slate-300 truncate max-w-[75%]">
                      {probeResult.method} {probeResult.url}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 font-mono font-bold ${
                        probeResult.status === 200
                          ? "bg-sky-500/20 text-sky-300"
                          : "bg-rose-500/20 text-rose-300"
                      }`}
                    >
                      Proxy HTTP {probeResult.status}
                    </span>
                  </div>
                  <pre className="max-h-72 overflow-auto rounded-lg border border-slate-800 bg-slate-900 p-3 font-mono text-[11px] text-slate-200">
                    {probeResult.body
                      ? JSON.stringify(probeResult.body, null, 2)
                      : probeResult.rawBody}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 9-Agent LiveBench Economic Survival Leaderboard Snapshot */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Award className="h-5 w-5 text-emerald-400" />
                <h2 className="text-xl font-bold text-white">
                  LiveBench 9-Agent Economic Survival Leaderboard
                </h2>
              </div>
              <p className="text-xs text-slate-400">
                Real agent work earnings vs token costs across {benchmarkSnapshot.pool_summary.total_tasks}{" "}
                GDPVal tasks ({benchmarkSnapshot.pool_summary.sector_count} economic sectors).
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={showHiddenAgents}
                onChange={(e) => setShowHiddenAgents(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-emerald-500"
              />
              Include experimental / ATIC runs ({benchmarkSnapshot.agent_count} total)
            </label>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/60">
            <table className="min-w-full divide-y divide-slate-800 text-left text-xs">
              <thead className="bg-slate-950/80 text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-3">#</th>
                  <th className="px-4 py-3">Agent</th>
                  <th className="px-4 py-3 text-right">Balance</th>
                  <th className="px-4 py-3 text-right">Work Income</th>
                  <th className="px-4 py-3 text-right">Token Cost</th>
                  <th className="px-4 py-3 text-right">Margin</th>
                  <th className="px-4 py-3 text-right">Pay Rate</th>
                  <th className="px-4 py-3 text-right">Avg Quality</th>
                  <th className="px-4 py-3 text-right">Untapped Pool</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {visibleAgents.map((agent, idx) => (
                  <tr key={agent.signature} className="hover:bg-slate-800/35">
                    <td className="px-4 py-3 font-mono text-slate-400">{idx + 1}</td>
                    <td className="px-4 py-3 font-medium text-white">
                      <div className="flex items-center gap-2">
                        <span>{agent.display_name}</span>
                        {agent.hidden && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                            ATIC/Exp
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-emerald-300">
                      {formatUsd(agent.current_balance)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-200">
                      {formatUsd(agent.total_work_income)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-400">
                      {formatUsd(agent.total_token_cost)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-emerald-400">
                      {agent.profit_margin_pct.toFixed(2)}%
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-sky-300">
                      {formatUsd(agent.pay_rate_per_hour)}/hr
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-200">
                      {(agent.avg_eval_score * 100).toFixed(1)}%
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-amber-300">
                      {formatUsd(agent.untapped_pool_value_usd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 6-Upstream KwizzleSurp Directory */}
        <section className="space-y-4">
          <div>
            <h2 className="text-xl font-bold text-white">
              KwizzleSurp Upstream x402 Directory ({origins.length} Allowlisted Origins)
            </h2>
            <p className="text-xs text-slate-400">
              Bundled from <code className="text-slate-300">kwizzlesurp.com/.well-known/x402</code>{" "}
              and synchronized live via <code className="text-sky-300">GET /api/x402/upstreams</code>.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {origins.map((origin) => (
              <div
                key={origin.id}
                className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-semibold text-white">{origin.id}</span>
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300">
                    {origin.paid_resource_count} paid tools
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-400">
                  {origin.upstream_service ?? "Verified x402 Service"}
                </div>
                <div className="mt-2 truncate font-mono text-[11px] text-sky-300">
                  {origin.base_url ?? origin.discovery_url}
                </div>
                <div className="mt-1 truncate font-mono text-[10px] text-slate-500">
                  Discovery: {origin.discovery_url}
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>

      {/* Canonical Operator Footer */}
      <footer className="mt-12 border-t border-slate-800/80 bg-slate-950 py-8">
        <div className="mx-auto flex max-w-7xl flex-col justify-between gap-4 px-6 text-xs text-slate-400 sm:flex-row sm:items-center">
          <div>
            <div className="font-semibold text-slate-200">
              {OPERATOR_BRANDING.author} · {OPERATOR_BRANDING.organization}
            </div>
            <div className="mt-0.5">
              {OPERATOR_BRANDING.location} ·{" "}
              <a
                href={OPERATOR_BRANDING.website}
                target="_blank"
                rel="noreferrer"
                className="text-sky-400 hover:underline"
              >
                {OPERATOR_BRANDING.website}
              </a>{" "}
              ·{" "}
              <a
                href={`mailto:${OPERATOR_BRANDING.email}`}
                className="text-slate-300 hover:underline"
              >
                {OPERATOR_BRANDING.email}
              </a>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-slate-400">
            <Link href="/dashboard" className="hover:text-white">
              SaaS Dashboard
            </Link>
            <Link href="/login" className="hover:text-white">
              Operator Login
            </Link>
            <Link href="/mcp" className="hover:text-sky-300">
              MCP Endpoint
            </Link>
            <Link href="/.well-known/x402" className="hover:text-emerald-300">
              x402 Manifest
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
