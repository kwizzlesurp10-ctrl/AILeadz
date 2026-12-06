import {
  DEFAULT_FACILITATOR_URL,
  OPERATOR_BRANDING,
  X402_ASSET,
  X402_ASSET_DECIMALS,
  X402_ASSET_SYMBOL,
  X402_CHALLENGE_HEADER,
  X402_EXTRA,
  X402_NETWORK,
  X402_PAY_TO,
  X402_PAYMENT_HEADER,
  X402_RECEIPT_HEADER,
  X402_SCHEME,
  X402_SKUS,
  X402_VERSION,
  getFacilitatorUrl,
  getSkuConfig,
  type SkuConfig,
  type SkuId,
} from "../x402/config";
import {
  buildOriginFromRequest,
  buildPaymentChallenge,
  buildResourceUrl,
  encodeReceiptHeader,
  extractPaymentHeader,
  verifyX402Payment,
  type PaymentReceipt,
  type PaymentRequiredChallenge,
} from "../x402/protocol";
import {
  UpstreamSecurityError,
  getBundledManifest,
  getUpstreamOrigins,
  getUpstreamResources,
  probeUpstream402,
} from "../x402/upstream-client";
import { quoteTaskValue } from "../aileadz/valuation";
import { scoreLead } from "../aileadz/lead-scorer";
import { analyzeBenchmarkYield } from "../aileadz/benchmarks";
import {
  buildGeoLeadAudit,
  buildMarketLeadSignal,
  buildPropertyLeadBrief,
} from "../aileadz/composites";

export const MCP_PROTOCOL_VERSION = "2025-03-26" as const;

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

interface McpCallOutcome {
  response: JsonRpcResponse | null;
  receipt?: PaymentReceipt;
}

function asNonEmptyString(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asFiniteNumber(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function resolveOrigin(reqOrOrigin?: Request | string): string {
  if (typeof reqOrOrigin === "string") {
    return reqOrOrigin.replace(/\/+$/, "");
  }
  return buildOriginFromRequest(reqOrOrigin);
}

function sanitizeSchemaForFacilitator(
  schema: Record<string, unknown>,
  skuId: SkuId
): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
  const props =
    copy.properties && typeof copy.properties === "object"
      ? (copy.properties as Record<string, unknown>)
      : {};

  if ("upstreamMode" in props) {
    delete props.upstreamMode;
  }

  if (skuId === "lead-score") {
    props.painPoint = props.painPoint ?? {
      type: "string",
      description: "Lead workflow pain point or task brief",
    };
    props.role = props.role ?? { type: "string", description: "Target buyer role or title" };
    props.city = props.city ?? { type: "string", description: "Lead city or metro" };
    props.budgetUsd = props.budgetUsd ?? { type: "number", description: "Estimated budget in USD" };
    props.ticker = props.ticker ?? { type: "string", description: "Optional asset or equity ticker" };
    if (Array.isArray(copy.required)) {
      copy.required = [];
    }
  } else if (skuId === "task-quote") {
    props.taskDescription = props.taskDescription ?? {
      type: "string",
      description: "Task or workflow description to value against BLS/GDPVal",
    };
    props.occupationHint = props.occupationHint ?? {
      type: "string",
      description: "Optional GDPVal occupation hint",
    };
    if (Array.isArray(copy.required)) {
      copy.required = [];
    }
  } else if (skuId === "benchmark-yield") {
    props.agent = props.agent ?? { type: "string", description: "Optional LiveBench agent filter" };
    props.minMarginPct = props.minMarginPct ?? {
      type: "number",
      description: "Minimum net margin percentage filter",
    };
  } else if (skuId === "property-lead-brief") {
    props.city = props.city ?? { type: "string", description: "Municipality or city code (e.g. minneapolis, mn)" };
    props.state = props.state ?? { type: "string", description: "US state code (e.g. MN)" };
    props.propertyType = props.propertyType ?? {
      type: "string",
      description: "Property classification (e.g. multifamily, commercial)",
    };
    props.upstreamPaymentSignature = {
      type: "string",
      description: "Optional buyer-provided base64 x402 PAYMENT-SIGNATURE for live paid upstream enrichment",
    };
    if (Array.isArray(copy.required)) {
      copy.required = [];
    }
  } else if (skuId === "geo-lead-audit") {
    props.upstreamPaymentSignature = {
      type: "string",
      description: "Optional buyer-provided base64 x402 PAYMENT-SIGNATURE for live paid upstream enrichment",
    };
  } else if (skuId === "market-lead-signal") {
    props.horizonDays = props.horizonDays ?? {
      type: "number",
      description: "Signal horizon in days",
    };
    props.txHash = props.txHash ?? {
      type: "string",
      description: "Optional Base transaction hash for finality check",
    };
    props.upstreamPaymentSignature = {
      type: "string",
      description: "Optional buyer-provided base64 x402 PAYMENT-SIGNATURE for live paid upstream enrichment",
    };
    if (Array.isArray(copy.required)) {
      copy.required = [];
    }
  }

  copy.properties = props;
  return copy;
}

function sanitizeSampleInputForFacilitator(
  sampleInput: Record<string, unknown>,
  skuId: SkuId
): Record<string, unknown> {
  const copy = { ...sampleInput };
  delete copy.upstreamMode;

  if (skuId === "task-quote" && typeof copy.instruction === "string" && !copy.taskDescription) {
    copy.taskDescription = copy.instruction;
  }
  if (skuId === "lead-score" && typeof copy.brief === "string" && !copy.painPoint) {
    copy.painPoint = copy.brief;
  }
  if (skuId === "property-lead-brief" && typeof copy.cityCode === "string" && !copy.city) {
    copy.city = copy.cityCode;
  }
  return copy;
}

export function getMcpToolDefinitions(): McpToolDefinition[] {
  const freeTools: McpToolDefinition[] = [
    {
      name: "aileadz_list_catalog",
      description:
        "Free discovery tool: lists all 6 paid AILeadz x402 SKUs, Base USDC pricing, facilitator payment target, and free endpoints.",
      inputSchema: {
        type: "object",
        properties: {},
      },
      annotations: {
        readOnlyHint: true,
        paid: false,
      },
    },
    {
      name: "aileadz_list_upstreams",
      description:
        "Free discovery tool: lists the 6 trusted KwizzleSurp x402 upstream origins and their aggregated endpoints.",
      inputSchema: {
        type: "object",
        properties: {
          sourceService: {
            type: "string",
            description: "Optional upstream service filter (e.g. x402-mcp, alpha-sentinel, apexseo-geo-mcp)",
          },
        },
      },
      annotations: {
        readOnlyHint: true,
        paid: false,
      },
    },
    {
      name: "aileadz_probe_upstream",
      description:
        "Free non-spending live HTTP 402 discovery probe against an allowlisted KwizzleSurp upstream HTTPS URL.",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Allowlisted HTTPS upstream URL to inspect for HTTP 402 PAYMENT-REQUIRED terms",
          },
          method: {
            type: "string",
            enum: ["GET", "POST"],
            description: "Optional HTTP method override",
          },
          body: {
            type: "object",
            description: "Optional JSON body for POST discovery probes",
          },
        },
        required: ["url"],
      },
      annotations: {
        readOnlyHint: true,
        paid: false,
      },
    },
  ];

  const paidTools: McpToolDefinition[] = X402_SKUS.map((sku) => ({
    name: sku.mcpTool,
    description: `[Paid x402: ${sku.priceDisplay} USDC on Base eip155:8453] ${sku.description}`,
    inputSchema: sanitizeSchemaForFacilitator(sku.inputSchema, sku.id),
    annotations: {
      paid: true,
      x402: {
        x402Version: X402_VERSION,
        scheme: X402_SCHEME,
        network: X402_NETWORK,
        asset: X402_ASSET,
        payTo: X402_PAY_TO,
        amount: sku.atomicAmount,
        priceUsd: sku.priceUsd,
        httpEndpoint: sku.httpPath,
      },
    },
  }));

  return [...freeTools, ...paidTools];
}

function mcpTextResult(
  id: JsonRpcId,
  payload: unknown,
  meta?: Record<string, unknown>
): JsonRpcSuccessResponse {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify(payload),
        },
      ],
      ...(meta ? { _meta: meta } : {}),
    },
  };
}

function mcpToolError(
  id: JsonRpcId,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
  meta?: Record<string, unknown>
): JsonRpcSuccessResponse {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ok: false,
            error: {
              code,
              message,
            },
            ...(extra ?? {}),
          }),
        },
      ],
      ...(meta ? { _meta: meta } : {}),
    },
  };
}

function mcpPaymentRequiredResult(
  id: JsonRpcId,
  code: string,
  message: string,
  challenge: PaymentRequiredChallenge
): JsonRpcSuccessResponse {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ok: false,
            code,
            message,
            ...challenge,
          }),
        },
      ],
      _meta: {
        "x402/error": challenge,
      },
    },
  };
}

async function executeFreeTool(
  id: JsonRpcId,
  name: string,
  args: Record<string, unknown>,
  origin: string
): Promise<McpCallOutcome> {
  if (name === "aileadz_list_catalog") {
    return {
      response: mcpTextResult(id, {
        ok: true,
        service: OPERATOR_BRANDING.serviceName,
        version: OPERATOR_BRANDING.version,
        operator: {
          author: OPERATOR_BRANDING.author,
          organization: OPERATOR_BRANDING.organization,
          website: OPERATOR_BRANDING.website,
          email: OPERATOR_BRANDING.email,
          location: OPERATOR_BRANDING.location,
        },
        payment: {
          x402Version: X402_VERSION,
          scheme: X402_SCHEME,
          network: X402_NETWORK,
          asset: X402_ASSET,
          assetSymbol: X402_ASSET_SYMBOL,
          assetDecimals: X402_ASSET_DECIMALS,
          payTo: X402_PAY_TO,
          verificationMode: "facilitator",
          facilitatorUrl: getFacilitatorUrl() || DEFAULT_FACILITATOR_URL,
          paymentHeader: X402_PAYMENT_HEADER,
          challengeHeader: X402_CHALLENGE_HEADER,
          receiptHeader: X402_RECEIPT_HEADER,
        },
        freeTools: ["aileadz_list_catalog", "aileadz_list_upstreams", "aileadz_probe_upstream"],
        skus: X402_SKUS.map((sku) => ({
          id: sku.id,
          mcpTool: sku.mcpTool,
          httpPath: sku.httpPath,
          resourceUrl: buildResourceUrl(origin, sku),
          method: sku.method,
          priceUsd: sku.priceUsd,
          priceDisplay: sku.priceDisplay,
          atomicAmount: sku.atomicAmount,
          title: sku.title,
          description: sku.description,
          upstreamDependencies: sku.upstreamDependencies,
          inputSchema: sanitizeSchemaForFacilitator(sku.inputSchema, sku.id),
          sampleInput: sanitizeSampleInputForFacilitator(sku.sampleInput, sku.id),
        })),
      }),
    };
  }

  if (name === "aileadz_list_upstreams") {
    const sourceService = asNonEmptyString(args.sourceService);
    const manifest = getBundledManifest();
    const origins = getUpstreamOrigins();
    const resources = getUpstreamResources(sourceService);
    return {
      response: mcpTextResult(id, {
        ok: true,
        service: manifest.service,
        generatedAt: manifest.generated_at,
        originCount: origins.length,
        resourceCount: resources.length,
        origins,
        resources,
      }),
    };
  }

  if (name === "aileadz_probe_upstream") {
    const url = asNonEmptyString(args.url);
    if (!url) {
      return {
        response: mcpToolError(id, "invalid_request", "Missing required argument: url"),
      };
    }

    const method = args.method === "POST" ? "POST" : args.method === "GET" ? "GET" : undefined;

    try {
      const probe = await probeUpstream402(url, {
        method,
        body: args.body,
      });
      return {
        response: mcpTextResult(id, {
          ok: probe.ok,
          mode: "discover",
          spentAtomic: probe.spentAtomic,
          url: probe.url,
          status: probe.status,
          challenge: probe.challenge,
          terms: probe.terms,
          bodyJson: probe.bodyJson,
        }),
      };
    } catch (err) {
      if (err instanceof UpstreamSecurityError) {
        return {
          response: mcpToolError(id, err.code, err.message),
        };
      }
      return {
        response: mcpToolError(
          id,
          "upstream_unreachable",
          err instanceof Error ? err.message : "Failed to probe upstream"
        ),
      };
    }
  }

  return {
    response: mcpToolError(id, "unknown_tool", `Unknown MCP tool: ${name}`),
  };
}

async function executePaidTool(
  id: JsonRpcId,
  sku: SkuConfig,
  args: Record<string, unknown>,
  meta: Record<string, unknown> | undefined,
  req: Request | undefined,
  origin: string
): Promise<McpCallOutcome> {
  const resourceUrl = buildResourceUrl(origin, sku);
  const metaPayment =
    meta && typeof meta === "object"
      ? (meta["x402/payment"] as string | Record<string, unknown> | undefined)
      : undefined;
  const headerPayment = req ? extractPaymentHeader(req) : null;
  const paymentInput = metaPayment ?? headerPayment;

  const verified = await verifyX402Payment({
    sku,
    paymentInput,
    resourceUrl,
  });

  // Fail closed unless verified by real x402 facilitator.
  if (!verified.ok || (verified.mode as string) !== "facilitator") {
    const challenge = verified.ok
      ? buildPaymentChallenge(sku, resourceUrl, "Real x402 facilitator payment required")
      : verified.challenge;
    const code = verified.ok ? "facilitator_required" : verified.code;
    const message = verified.ok ? "Real x402 facilitator payment required" : verified.message;
    return {
      response: mcpPaymentRequiredResult(id, code, message, challenge),
    };
  }

  try {
    let data: unknown;

    switch (sku.id) {
      case "lead-score": {
        const company = asNonEmptyString(args.company);
        const domain = asNonEmptyString(args.domain);
        const industry = asNonEmptyString(args.industry);
        const role = asNonEmptyString(args.role);
        const painPoint = asNonEmptyString(args.painPoint) ?? asNonEmptyString(args.brief);
        const city = asNonEmptyString(args.city) ?? asNonEmptyString(args.cityCode);
        const budgetUsd = asFiniteNumber(args.budgetUsd);
        const ticker = asNonEmptyString(args.ticker);
        const estimatedHoursPerWeek = asFiniteNumber(args.estimatedHoursPerWeek);

        if (!company && !domain && !industry && !painPoint) {
          return {
            response: mcpToolError(
              id,
              "invalid_request",
              "Provide at least one of company, domain, industry, or painPoint/brief"
            ),
          };
        }

        data = scoreLead({
          company,
          domain,
          industry,
          role,
          painPoint,
          city,
          budgetUsd,
          ticker,
          estimatedHoursPerWeek,
        });
        break;
      }

      case "task-quote": {
        const taskDescription =
          asNonEmptyString(args.taskDescription) ?? asNonEmptyString(args.instruction);
        if (!taskDescription) {
          return {
            response: mcpToolError(
              id,
              "invalid_request",
              "Missing required argument: taskDescription (or instruction)"
            ),
          };
        }

        data = quoteTaskValue({
          taskDescription,
          occupationHint: asNonEmptyString(args.occupationHint),
          hoursOverride: asFiniteNumber(args.hoursOverride),
        });
        break;
      }

      case "benchmark-yield": {
        data = analyzeBenchmarkYield({
          sector: asNonEmptyString(args.sector),
          agent: asNonEmptyString(args.agent),
          minMarginPct: asFiniteNumber(args.minMarginPct),
          includeHidden: typeof args.includeHidden === "boolean" ? args.includeHidden : undefined,
          topN: asFiniteNumber(args.topN),
        });
        break;
      }

      case "property-lead-brief": {
        const address = asNonEmptyString(args.address);
        const city = asNonEmptyString(args.city) ?? asNonEmptyString(args.cityCode);
        const state = asNonEmptyString(args.state);
        const propertyType = asNonEmptyString(args.propertyType);
        const upstreamPaymentSignature = asNonEmptyString(args.upstreamPaymentSignature);

        if (!address && !city) {
          return {
            response: mcpToolError(
              id,
              "invalid_request",
              "Missing required argument: address or city"
            ),
          };
        }

        data = await buildPropertyLeadBrief({
          address,
          city,
          state,
          propertyType,
          ...(upstreamPaymentSignature ? { upstreamPaymentSignature } : {}),
        });
        break;
      }

      case "geo-lead-audit": {
        const targetUrl = asNonEmptyString(args.targetUrl);
        if (!targetUrl) {
          return {
            response: mcpToolError(id, "invalid_request", "Missing required argument: targetUrl"),
          };
        }

        const competitorUrls = Array.isArray(args.competitorUrls)
          ? args.competitorUrls.filter((u): u is string => typeof u === "string" && u.trim().length > 0)
          : undefined;
        const upstreamPaymentSignature = asNonEmptyString(args.upstreamPaymentSignature);

        data = await buildGeoLeadAudit({
          targetUrl,
          competitorUrls,
          ...(upstreamPaymentSignature ? { upstreamPaymentSignature } : {}),
        });
        break;
      }

      case "market-lead-signal": {
        const symbol = asNonEmptyString(args.symbol);
        const referenceUsd = asFiniteNumber(args.referenceUsd);
        const observedUsd = asFiniteNumber(args.observedUsd);
        const horizonDays = asFiniteNumber(args.horizonDays);
        const txHash = asNonEmptyString(args.txHash);
        const upstreamPaymentSignature = asNonEmptyString(args.upstreamPaymentSignature);

        data = await buildMarketLeadSignal({
          symbol,
          referenceUsd,
          observedUsd,
          horizonDays,
          txHash,
          ...(upstreamPaymentSignature ? { upstreamPaymentSignature } : {}),
        });
        break;
      }
    }

    return {
      response: mcpTextResult(id, data, {
        "x402/payment-response": verified.receipt,
      }),
      receipt: verified.receipt,
    };
  } catch (err) {
    if (err instanceof UpstreamSecurityError) {
      return {
        response: mcpToolError(id, err.code, err.message),
      };
    }
    return {
      response: mcpToolError(
        id,
        "internal_error",
        err instanceof Error ? err.message : "Tool execution failed"
      ),
    };
  }
}

export async function handleMcpJsonRpcMessage(
  msg: unknown,
  options?: { req?: Request; origin?: string }
): Promise<McpCallOutcome> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return {
      response: {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC Request" },
      },
    };
  }

  const rpc = msg as JsonRpcRequest;
  const hasId = Object.prototype.hasOwnProperty.call(rpc, "id") && rpc.id !== undefined;
  const id: JsonRpcId = hasId ? (rpc.id ?? null) : null;
  const method = typeof rpc.method === "string" ? rpc.method : "";
  const params =
    rpc.params && typeof rpc.params === "object" && !Array.isArray(rpc.params)
      ? rpc.params
      : {};
  const origin = options?.origin ?? resolveOrigin(options?.req);

  if (!method) {
    if (!hasId) return { response: null };
    return {
      response: {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid JSON-RPC Request: missing method" },
      },
    };
  }

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    if (!hasId) {
      return { response: null };
    }
    return {
      response: {
        jsonrpc: "2.0",
        id,
        result: {},
      },
    };
  }

  if (method === "initialize") {
    const requestedVersion = asNonEmptyString(params.protocolVersion);
    return {
      response: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: requestedVersion ?? MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: OPERATOR_BRANDING.registryName,
            title: OPERATOR_BRANDING.serviceName,
            version: OPERATOR_BRANDING.version,
          },
          instructions:
            "AILeadz MCP Server on Base (eip155:8453, USDC). Free tools inspect the SKU catalog and probe live x402 upstreams; paid tools enforce real x402 v2 facilitator verification via _meta['x402/payment'] or PAYMENT-SIGNATURE.",
        },
      },
    };
  }

  if (method === "ping") {
    return {
      response: {
        jsonrpc: "2.0",
        id,
        result: {},
      },
    };
  }

  if (method === "tools/list") {
    return {
      response: {
        jsonrpc: "2.0",
        id,
        result: {
          tools: getMcpToolDefinitions(),
        },
      },
    };
  }

  if (method === "tools/call") {
    const toolName = asNonEmptyString(params.name);
    if (!toolName) {
      return {
        response: mcpToolError(id, "invalid_request", "Missing required tool name"),
      };
    }

    const args =
      params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    const meta =
      params._meta && typeof params._meta === "object" && !Array.isArray(params._meta)
        ? (params._meta as Record<string, unknown>)
        : undefined;

    if (
      toolName === "aileadz_list_catalog" ||
      toolName === "aileadz_list_upstreams" ||
      toolName === "aileadz_probe_upstream"
    ) {
      return executeFreeTool(id, toolName, args, origin);
    }

    const paidSku = getSkuConfig(toolName);
    if (paidSku && paidSku.mcpTool === toolName) {
      return executePaidTool(id, paidSku, args, meta, options?.req, origin);
    }

    return {
      response: mcpToolError(id, "unknown_tool", `Unknown MCP tool: ${toolName}`),
    };
  }

  if (!hasId) {
    return { response: null };
  }

  return {
    response: {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`,
      },
    },
  };
}

export async function handleMcpHttpPost(req: Request): Promise<Response> {
  const origin = resolveOrigin(req);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON body" },
      }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  if (Array.isArray(body)) {
    if (body.length === 0) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request: empty batch" },
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          },
        }
      );
    }

    const outcomes = await Promise.all(
      body.map((item) => handleMcpJsonRpcMessage(item, { req, origin }))
    );
    const responses = outcomes
      .map((o) => o.response)
      .filter((r): r is JsonRpcResponse => r !== null);

    if (responses.length === 0) {
      return new Response(null, {
        status: 202,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const receipts = outcomes
      .map((o) => o.receipt)
      .filter((r): r is PaymentReceipt => r !== undefined);
    const headers = new Headers({
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    if (receipts.length === 1) {
      headers.set(X402_RECEIPT_HEADER, encodeReceiptHeader(receipts[0]));
    }

    return new Response(JSON.stringify(responses), {
      status: 200,
      headers,
    });
  }

  const outcome = await handleMcpJsonRpcMessage(body, { req, origin });
  if (outcome.response === null) {
    return new Response(null, {
      status: 202,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  if (outcome.receipt) {
    headers.set(X402_RECEIPT_HEADER, encodeReceiptHeader(outcome.receipt));
  }

  return new Response(JSON.stringify(outcome.response), {
    status: 200,
    headers,
  });
}

export function handleMcpHttpGet(req: Request): Response {
  const origin = resolveOrigin(req);
  const accept = (req.headers.get("accept") ?? "").toLowerCase();
  const card = buildServerCard(origin);

  if (accept.includes("text/event-stream")) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`event: endpoint\ndata: ${origin}/mcp\n\n`));
        controller.enqueue(encoder.encode(`event: server-card\ndata: ${JSON.stringify(card)}\n\n`));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  }

  return new Response(JSON.stringify(card), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=60",
    },
  });
}

export function buildServerCard(reqOrOrigin?: Request | string): Record<string, unknown> {
  const origin = resolveOrigin(reqOrOrigin);
  return {
    serverInfo: {
      name: OPERATOR_BRANDING.registryName,
      title: OPERATOR_BRANDING.serviceName,
      version: OPERATOR_BRANDING.version,
    },
    name: OPERATOR_BRANDING.serviceName,
    registryName: OPERATOR_BRANDING.registryName,
    version: OPERATOR_BRANDING.version,
    description:
      "AILeadz AI Lead & Yield Intelligence x402 Gateway on Base USDC with real facilitator verification.",
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: {
      type: "streamable-http",
      url: `${origin}/mcp`,
      endpoint: `${origin}/api/mcp`,
    },
    capabilities: {
      tools: { listChanged: false },
      x402: {
        x402Version: X402_VERSION,
        scheme: X402_SCHEME,
        network: X402_NETWORK,
        asset: X402_ASSET,
        assetSymbol: X402_ASSET_SYMBOL,
        assetDecimals: X402_ASSET_DECIMALS,
        payTo: X402_PAY_TO,
        verificationMode: "facilitator",
        facilitatorUrl: getFacilitatorUrl() || DEFAULT_FACILITATOR_URL,
      },
    },
    tools: getMcpToolDefinitions(),
    operator: {
      author: OPERATOR_BRANDING.author,
      organization: OPERATOR_BRANDING.organization,
      website: OPERATOR_BRANDING.website,
      email: OPERATOR_BRANDING.email,
      location: OPERATOR_BRANDING.location,
    },
    discovery: {
      x402: `${origin}/.well-known/x402`,
      mcp: `${origin}/.well-known/mcp.json`,
      serverCard: `${origin}/.well-known/mcp/server-card.json`,
      agentCard: `${origin}/.well-known/agent-card.json`,
      agent: `${origin}/.well-known/agent.json`,
      apiCatalog: `${origin}/.well-known/api-catalog.json`,
      openApi: `${origin}/openapi.json`,
      llmsTxt: `${origin}/llms.txt`,
      serverJson: `${origin}/server.json`,
    },
  };
}

export function buildMcpJson(reqOrOrigin?: Request | string): Record<string, unknown> {
  const origin = resolveOrigin(reqOrOrigin);
  return {
    schemaVersion: MCP_PROTOCOL_VERSION,
    name: OPERATOR_BRANDING.registryName,
    displayName: OPERATOR_BRANDING.fullServiceName,
    version: OPERATOR_BRANDING.version,
    endpoint: `${origin}/mcp`,
    transport: "streamable-http",
    mcpServers: {
      aileadz: {
        type: "streamable-http",
        url: `${origin}/mcp`,
        description:
          "AILeadz AI Lead & Yield Intelligence x402 Gateway on Base USDC (facilitator-verified).",
      },
    },
    capabilities: {
      tools: { listChanged: false },
    },
    tools: getMcpToolDefinitions(),
    x402: {
      x402Version: X402_VERSION,
      scheme: X402_SCHEME,
      network: X402_NETWORK,
      asset: X402_ASSET,
      assetSymbol: X402_ASSET_SYMBOL,
      payTo: X402_PAY_TO,
      verificationMode: "facilitator",
      facilitatorUrl: getFacilitatorUrl() || DEFAULT_FACILITATOR_URL,
    },
    operator: {
      author: OPERATOR_BRANDING.author,
      organization: OPERATOR_BRANDING.organization,
      website: OPERATOR_BRANDING.website,
      email: OPERATOR_BRANDING.email,
      location: OPERATOR_BRANDING.location,
    },
  };
}

export function buildWellKnownX402(reqOrOrigin?: Request | string): Record<string, unknown> {
  const origin = resolveOrigin(reqOrOrigin);
  const resourceDetails = X402_SKUS.map((sku) => ({
    id: sku.id,
    name: sku.id,
    title: sku.title,
    mcp_tool: sku.mcpTool,
    url: buildResourceUrl(origin, sku),
    method: sku.method,
    scheme: X402_SCHEME,
    network: X402_NETWORK,
    asset: X402_ASSET,
    payTo: X402_PAY_TO,
    price: sku.priceDisplay,
    price_usdc: sku.priceUsd,
    amount: sku.atomicAmount,
    atomic_amount: sku.atomicAmount,
    maxTimeoutSeconds: 300,
    extra: { ...X402_EXTRA },
    description: sku.description,
    input_schema: sanitizeSchemaForFacilitator(sku.inputSchema, sku.id),
    output_schema: sku.outputSchema,
    sample_input: sanitizeSampleInputForFacilitator(sku.sampleInput, sku.id),
    tags: sku.bazaarTags,
    upstream_dependencies: sku.upstreamDependencies,
  }));

  return {
    version: 1,
    x402_version: X402_VERSION,
    x402Version: X402_VERSION,
    service: "aileadz",
    name: OPERATOR_BRANDING.fullServiceName,
    base_url: origin,
    networks: [X402_NETWORK],
    network: X402_NETWORK,
    asset: X402_ASSET,
    asset_symbol: X402_ASSET_SYMBOL,
    asset_decimals: X402_ASSET_DECIMALS,
    payTo: X402_PAY_TO,
    scheme: X402_SCHEME,
    verification: {
      mode: "facilitator",
      facilitatorUrl: getFacilitatorUrl() || DEFAULT_FACILITATOR_URL,
    },
    payment_header: X402_PAYMENT_HEADER,
    challenge_header: X402_CHALLENGE_HEADER,
    receipt_header: X402_RECEIPT_HEADER,
    docs: `${origin}/llms.txt`,
    agent_card: `${origin}/.well-known/agent-card.json`,
    mcp: {
      manifest: `${origin}/.well-known/mcp.json`,
      server_card: `${origin}/.well-known/mcp/server-card.json`,
      endpoint: `${origin}/mcp`,
    },
    discovery: {
      x402: `${origin}/.well-known/x402`,
      openapi_json: `${origin}/openapi.json`,
      api_catalog: `${origin}/.well-known/api-catalog.json`,
      mcp_manifest: `${origin}/.well-known/mcp.json`,
      server_card_json: `${origin}/.well-known/mcp/server-card.json`,
      agent_card_json: `${origin}/.well-known/agent-card.json`,
      agent_json: `${origin}/.well-known/agent.json`,
      llms_txt: `${origin}/llms.txt`,
      server_json: `${origin}/server.json`,
    },
    operator: {
      author: OPERATOR_BRANDING.author,
      organization: OPERATOR_BRANDING.organization,
      website: OPERATOR_BRANDING.website,
      email: OPERATOR_BRANDING.email,
      location: OPERATOR_BRANDING.location,
    },
    resources: resourceDetails.map((r) => r.url),
    resource_details: resourceDetails,
    catalog: resourceDetails,
    aggregated_from: getUpstreamOrigins(),
  };
}

export function buildAgentCard(reqOrOrigin?: Request | string): Record<string, unknown> {
  const origin = resolveOrigin(reqOrOrigin);
  const sealExtUrl = process.env.SEALKEEPER_CLAIM_EXT_URL?.trim();
  const sealTxt = process.env.SEALKEEPER_CLAIM_TXT?.trim();
  const hasSealKeeper = Boolean(sealExtUrl || sealTxt);

  const capabilities: Record<string, unknown> = {
    streaming: true,
    pushNotifications: false,
    stateTransitionHistory: false,
  };

  if (hasSealKeeper) {
    capabilities.extensions = [
      {
        uri: "https://sealkeeper.run/ext/claim",
        description: "SealKeeper domain ownership claim",
        required: false,
        params: {
          claimUrl: sealExtUrl || `${origin}/.well-known/sealkeeper-claim.txt`,
        },
      },
    ];
  }

  return {
    name: OPERATOR_BRANDING.serviceName,
    description:
      "AILeadz AI Lead & Yield Intelligence x402 Gateway — BLS/GDPVal lead scoring, task valuation, LiveBench benchmarks, and Base USDC micropayments verified via x402 v2 facilitator.",
    url: origin,
    version: OPERATOR_BRANDING.version,
    provider: {
      organization: OPERATOR_BRANDING.organization,
      url: OPERATOR_BRANDING.website,
      author: OPERATOR_BRANDING.author,
      email: OPERATOR_BRANDING.email,
      location: OPERATOR_BRANDING.location,
    },
    documentationUrl: `${origin}/llms.txt`,
    capabilities,
    authentication: {
      schemes: ["x402-v2-base-usdc"],
    },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json", "text/plain"],
    skills: X402_SKUS.map((sku) => ({
      id: sku.id,
      name: sku.title,
      description: sku.description,
      tags: [...sku.bazaarTags],
      examples: [JSON.stringify(sanitizeSampleInputForFacilitator(sku.sampleInput, sku.id))],
      inputModes: ["application/json"],
      outputModes: ["application/json"],
    })),
    mcp: {
      endpoint: `${origin}/mcp`,
      serverCard: `${origin}/.well-known/mcp/server-card.json`,
    },
    x402: {
      x402Version: X402_VERSION,
      scheme: X402_SCHEME,
      network: X402_NETWORK,
      asset: X402_ASSET,
      payTo: X402_PAY_TO,
      verificationMode: "facilitator",
      manifest: `${origin}/.well-known/x402`,
    },
  };
}

export function buildApiCatalog(reqOrOrigin?: Request | string): Record<string, unknown> {
  const origin = resolveOrigin(reqOrOrigin);
  return {
    linkset: [
      {
        anchor: origin,
        "service-desc": [
          {
            href: `${origin}/openapi.json`,
            type: "application/openapi+json",
          },
        ],
        "service-doc": [
          {
            href: `${origin}/llms.txt`,
            type: "text/plain",
          },
        ],
        status: [
          {
            href: `${origin}/api/health`,
            type: "application/json",
          },
        ],
        describedby: [
          {
            href: `${origin}/.well-known/x402`,
            type: "application/json",
          },
          {
            href: `${origin}/.well-known/mcp/server-card.json`,
            type: "application/json",
          },
          {
            href: `${origin}/.well-known/agent-card.json`,
            type: "application/json",
          },
        ],
      },
      {
        anchor: `${origin}/mcp`,
        "service-desc": [
          {
            href: `${origin}/.well-known/mcp/server-card.json`,
            type: "application/json",
          },
        ],
        "service-doc": [
          {
            href: `${origin}/llms.txt`,
            type: "text/plain",
          },
        ],
      },
      ...X402_SKUS.map((sku) => ({
        anchor: buildResourceUrl(origin, sku),
        "service-desc": [
          {
            href: `${origin}/openapi.json`,
            type: "application/openapi+json",
          },
        ],
        describedby: [
          {
            href: `${origin}/.well-known/x402`,
            type: "application/json",
          },
        ],
      })),
    ],
  };
}

export function buildOpenApiSpec(reqOrOrigin?: Request | string): Record<string, unknown> {
  const origin = resolveOrigin(reqOrOrigin);
  const paths: Record<string, unknown> = {
    "/api/health": {
      get: {
        summary: "Health and x402 facilitator configuration status",
        operationId: "getHealth",
        security: [],
        responses: {
          "200": {
            description: "Gateway health status",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
    "/api/x402/catalog": {
      get: {
        summary: "Get AILeadz x402 paid SKU catalog",
        operationId: "getCatalog",
        security: [],
        responses: {
          "200": {
            description: "SKU catalog and payment configuration",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
    "/api/x402/upstreams": {
      get: {
        summary: "List the 6 trusted KwizzleSurp x402 upstream origins and resources",
        operationId: "getUpstreams",
        security: [],
        responses: {
          "200": {
            description: "Aggregated upstream manifest summary",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
    "/api/x402/upstreams/probe": {
      post: {
        summary: "Non-spending live HTTP 402 discovery probe against an allowlisted upstream URL",
        operationId: "probeUpstream",
        security: [],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  url: { type: "string" },
                  method: { type: "string", enum: ["GET", "POST"] },
                },
                required: ["url"],
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Upstream HTTP 402 challenge inspection result",
            content: { "application/json": { schema: { type: "object" } } },
          },
          "400": { description: "SSRF policy rejection or invalid request" },
        },
      },
    },
    "/mcp": {
      get: {
        summary: "Streamable HTTP MCP server card (JSON) or SSE stream",
        operationId: "getMcpServerCard",
        security: [],
        responses: {
          "200": {
            description: "MCP server card JSON or text/event-stream",
          },
        },
      },
      post: {
        summary: "Streamable HTTP MCP JSON-RPC 2.0 endpoint",
        operationId: "postMcpJsonRpc",
        security: [],
        responses: {
          "200": { description: "JSON-RPC 2.0 response" },
          "202": { description: "Accepted notification (empty body)" },
        },
      },
    },
  };

  for (const sku of X402_SKUS) {
    const sanitizedInput = sanitizeSchemaForFacilitator(sku.inputSchema, sku.id);
    paths[sku.httpPath] = {
      post: {
        summary: `${sku.title} (${sku.priceDisplay} USDC)`,
        description: `${sku.description} Requires real x402 v2 Base USDC payment verified by facilitator.`,
        operationId: sku.mcpTool,
        security: [{ x402Payment: [] }],
        "x-payment-info": {
          price: {
            mode: "fixed",
            currency: "USD",
            amount: sku.priceDisplay.replace(/^\$/, ""),
          },
          protocols: [{ x402: {} }],
          amountAtomic: sku.atomicAmount,
          currency: X402_ASSET_SYMBOL,
          asset: X402_ASSET,
          network: X402_NETWORK,
          scheme: X402_SCHEME,
          payTo: X402_PAY_TO,
        },
        "x-x402": {
          x402Version: X402_VERSION,
          scheme: X402_SCHEME,
          network: X402_NETWORK,
          asset: X402_ASSET,
          payTo: X402_PAY_TO,
          amount: sku.atomicAmount,
          priceUsd: sku.priceUsd,
          verificationMode: "facilitator",
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: sanitizedInput,
              example: sanitizeSampleInputForFacilitator(sku.sampleInput, sku.id),
            },
          },
        },
        responses: {
          "200": {
            description: "Paid intelligence response",
            headers: {
              [X402_RECEIPT_HEADER]: {
                description: "Base64-encoded x402 settlement receipt",
                schema: { type: "string" },
              },
            },
            content: {
              "application/json": {
                schema: sku.outputSchema,
              },
            },
          },
          "402": {
            description: "Payment Required (missing, invalid, or facilitator-rejected payment)",
            headers: {
              [X402_CHALLENGE_HEADER]: {
                description: "Base64-encoded PaymentRequired JSON",
                schema: { type: "string" },
              },
            },
          },
          "400": { description: "Invalid request payload" },
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: OPERATOR_BRANDING.fullServiceName,
      version: OPERATOR_BRANDING.version,
      description:
        "AILeadz monetizes BLS/GDPVal lead scoring, task valuation, LiveBench survival/yield analytics, and composed KwizzleSurp intelligence over x402 v2 Base USDC micropayments verified via real x402 facilitator.",
      "x-guidance":
        "Call GET /api/health, GET /api/x402/catalog, or GET /api/x402/upstreams (free) to inspect live pricing and Base Mainnet USDC terms. Paid POST endpoints (/api/x402/lead-score $0.02, /api/x402/task-quote $0.01, /api/x402/benchmark-yield $0.05, /api/x402/property-lead-brief $0.03, /api/x402/geo-lead-audit $0.04, /api/x402/market-lead-signal $0.03) return HTTP 402 with PAYMENT-REQUIRED challenges on Base eip155:8453; retry with a signed PAYMENT-SIGNATURE header.",
      contact: {
        name: `${OPERATOR_BRANDING.author} (${OPERATOR_BRANDING.organization})`,
        url: OPERATOR_BRANDING.website,
        email: OPERATOR_BRANDING.email,
      },
    },
    servers: [{ url: origin }],
    paths,
    components: {
      securitySchemes: {
        x402Payment: {
          type: "apiKey",
          in: "header",
          name: X402_PAYMENT_HEADER,
          description: `Base64-encoded x402 v2 Base USDC payment payload (${X402_NETWORK}, asset ${X402_ASSET}, payTo ${X402_PAY_TO}) verified via facilitator.`,
        },
      },
    },
  };
}

export function buildLlmsTxt(reqOrOrigin?: Request | string): string {
  const origin = resolveOrigin(reqOrOrigin);
  const origins = getUpstreamOrigins();
  const skuLines = X402_SKUS.map(
    (sku) =>
      `- \`POST ${origin}${sku.httpPath}\` | MCP tool: \`${sku.mcpTool}\` | Price: ${sku.priceDisplay} USDC (${sku.atomicAmount} atomic units) — ${sku.description}`
  ).join("\n");
  const upstreamLines = origins
    .map(
      (o) =>
        `- \`${o.id}\`: ${o.base_url ?? o.discovery_url} (${o.paid_resource_count} resources)`
    )
    .join("\n");

  return `# ${OPERATOR_BRANDING.fullServiceName}

> Operator: ${OPERATOR_BRANDING.author} — ${OPERATOR_BRANDING.organization}
> Website: ${OPERATOR_BRANDING.website} | Contact: ${OPERATOR_BRANDING.email} | Location: ${OPERATOR_BRANDING.location}

## x402 v2 Payment Specification (Real Facilitator Verification)
- Protocol: x402Version = ${X402_VERSION}, scheme = "${X402_SCHEME}"
- Network: \`${X402_NETWORK}\` (Base Mainnet)
- Asset: \`${X402_ASSET}\` (${X402_ASSET_SYMBOL}, ${X402_ASSET_DECIMALS} decimals; $1.00 = 1,000,000 atomic units)
- PayTo: \`${X402_PAY_TO}\`
- Verification: Real x402 v2 facilitator (\`${getFacilitatorUrl() || DEFAULT_FACILITATOR_URL}\`)
- Headers: \`${X402_CHALLENGE_HEADER}\` (402 challenge), \`${X402_PAYMENT_HEADER}\` (payment payload), \`${X402_RECEIPT_HEADER}\` (settlement receipt)

## Paid x402 SKUs & MCP Tools
${skuLines}

## Streamable HTTP MCP Endpoint
- URL: \`${origin}/mcp\`
- \`GET /mcp\` (plain browser/crawler): returns 200 OK \`application/json\` server card
- \`GET /mcp\` (\`Accept: text/event-stream\`): returns SSE endpoint & server-card stream
- \`POST /mcp\`: JSON-RPC 2.0 (\`initialize\`, \`notifications/initialized\` -> \`202 Accepted\`, \`ping\`, \`tools/list\`, \`tools/call\`)
- Free MCP Tools: \`aileadz_list_catalog\`, \`aileadz_list_upstreams\`, \`aileadz_probe_upstream\`
- Paid MCP Tools: Pass x402 v2 payment in \`_meta["x402/payment"]\` or \`${X402_PAYMENT_HEADER}\` HTTP header.

## Free Discovery Endpoints
- \`${origin}/.well-known/x402\`
- \`${origin}/.well-known/mcp.json\`
- \`${origin}/.well-known/mcp/server-card.json\`
- \`${origin}/.well-known/agent-card.json\`
- \`${origin}/.well-known/agent.json\`
- \`${origin}/.well-known/api-catalog.json\`
- \`${origin}/openapi.json\`
- \`${origin}/llms.txt\`
- \`${origin}/server.json\`

## Aggregated KwizzleSurp Upstream Origins (${origins.length})
${upstreamLines}
`;
}
