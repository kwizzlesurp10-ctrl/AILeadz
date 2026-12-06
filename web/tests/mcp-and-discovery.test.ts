import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { GET as llmsGet } from "../app/api/llms/route";
import { GET as mcpGet, POST as mcpPost } from "../app/api/mcp/route";
import { GET as openapiGet } from "../app/api/openapi/route";
import { GET as agentCardGet } from "../app/api/well-known/agent-card/route";
import { GET as agentGet } from "../app/api/well-known/agent/route";
import { GET as apiCatalogGet } from "../app/api/well-known/api-catalog/route";
import { GET as mcpDiscoveryGet } from "../app/api/well-known/mcp/route";
import { GET as sealkeeperClaimGet } from "../app/api/well-known/sealkeeper-claim/route";
import { GET as serverCardGet } from "../app/api/well-known/server-card/route";
import { GET as x402TrustGet } from "../app/api/well-known/x402-trust/route";
import { GET as x402DiscoveryGet } from "../app/api/well-known/x402/route";
import {
  X402_ASSET,
  X402_NETWORK,
  X402_PAY_TO,
  X402_SCHEME,
  X402_SKU_MAP,
  X402_SKUS,
} from "../lib/x402/config";
import {
  clearReplayCacheForTests,
  encodeBase64Json,
  type PaymentPayload,
} from "../lib/x402/protocol";

function findWebDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 8; i += 1) {
    const pkgPath = path.join(dir, "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { name?: string };
      if (pkg.name === "clawwork-web") return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("Could not locate web package directory");
}

function buildTestPaymentHeader(amount: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: PaymentPayload = {
    x402Version: 2,
    accepted: {
      scheme: X402_SCHEME,
      network: X402_NETWORK,
      amount,
      asset: X402_ASSET,
      payTo: X402_PAY_TO,
    },
    payload: {
      signature: `0x${"33".repeat(65)}`,
      authorization: {
        from: "0x3333333333333333333333333333333333333333",
        to: X402_PAY_TO,
        value: amount,
        validAfter: String(nowSec - 60),
        validBefore: String(nowSec + 300),
        nonce: `0x${crypto.randomBytes(16).toString("hex")}`,
      },
    },
  };
  return encodeBase64Json(payload);
}

describe("Streamable HTTP /mcp, discovery surfaces, Next rewrites & server.json", () => {
  let facilitatorServer: http.Server;
  let facilitatorUrl = "";
  const savedEnv: Record<string, string | undefined> = {};

  before(async () => {
    savedEnv.X402_FACILITATOR_URL = process.env.X402_FACILITATOR_URL;
    savedEnv.X402_VERIFICATION_MODE = process.env.X402_VERIFICATION_MODE;
    savedEnv.X402_TRUST_TXT = process.env.X402_TRUST_TXT;
    savedEnv.SEALKEEPER_CLAIM_TXT = process.env.SEALKEEPER_CLAIM_TXT;

    facilitatorServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (req.url === "/verify" && req.method === "POST") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ isValid: true, payer: "0x3333333333333333333333333333333333333333" }));
          return;
        }
        if (req.url === "/settle" && req.method === "POST") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              success: true,
              transaction: `0x${"cc".repeat(32)}`,
              network: X402_NETWORK,
            })
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => facilitatorServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = facilitatorServer.address();
    assert.ok(addr && typeof addr === "object");
    facilitatorUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => facilitatorServer.close(() => resolve()));
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  beforeEach(() => {
    clearReplayCacheForTests();
    process.env.X402_FACILITATOR_URL = facilitatorUrl;
    process.env.X402_VERIFICATION_MODE = "facilitator";
    delete process.env.X402_TRUST_TXT;
    delete process.env.SEALKEEPER_CLAIM_TXT;
  });

  it("browser GET /mcp returns 200 application/json server card and SSE GET returns text/event-stream", async () => {
    const jsonRes = await mcpGet(
      new Request("https://aileadz.example/mcp", {
        method: "GET",
        headers: { accept: "application/json" },
      })
    );
    assert.equal(jsonRes.status, 200);
    assert.ok(jsonRes.headers.get("content-type")?.includes("application/json"));
    const card = (await jsonRes.json()) as Record<string, unknown>;
    assert.ok(JSON.stringify(card).includes("AILeadz"));

    const sseRes = await mcpGet(
      new Request("https://aileadz.example/mcp", {
        method: "GET",
        headers: { accept: "text/event-stream" },
      })
    );
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get("content-type")?.includes("text/event-stream"));
    await sseRes.body?.cancel();
  });

  it("web/next.config.js sets skipTrailingSlashRedirect and rewrites /mcp and /mcp/ -> /api/mcp", async () => {
    const webDir = findWebDir();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nextConfig = require(path.join(webDir, "next.config.js")) as {
      output?: string;
      skipTrailingSlashRedirect?: boolean;
      experimental?: { outputFileTracingIncludes?: Record<string, string[]> };
      rewrites?: () => Promise<Array<{ source: string; destination: string }>>;
    };

    assert.equal(nextConfig.output, "standalone");
    assert.equal(nextConfig.skipTrailingSlashRedirect, true);
    assert.ok(nextConfig.experimental?.outputFileTracingIncludes);
    assert.equal(typeof nextConfig.rewrites, "function");

    const rewrites = await nextConfig.rewrites!();
    const hasRule = (source: string, destination: string): boolean =>
      rewrites.some((r) => r.source === source && r.destination === destination);

    assert.ok(hasRule("/mcp", "/api/mcp"));
    assert.ok(hasRule("/mcp/", "/api/mcp"));
    assert.ok(hasRule("/.well-known/x402", "/api/well-known/x402"));
    assert.ok(hasRule("/openapi.json", "/api/openapi"));
    assert.ok(hasRule("/llms.txt", "/api/llms"));
    assert.ok(hasRule("/api/livebench/:path*", "http://localhost:8000/api/:path*"));
    assert.ok(hasRule("/ws", "http://localhost:8000/ws"));
  });

  it("POST /mcp implements initialize, 202 notifications/initialized, tools/list, and strict tools/call envelope", async () => {
    const initRes = await mcpPost(
      new Request("https://aileadz.example/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "aileadz-test", version: "1.0.0" },
          },
        }),
      })
    );
    assert.equal(initRes.status, 200);
    const initJson = (await initRes.json()) as {
      jsonrpc: string;
      id: number;
      result: { protocolVersion: string; serverInfo: Record<string, unknown> };
    };
    assert.equal(initJson.jsonrpc, "2.0");
    assert.equal(initJson.id, 1);
    assert.ok(initJson.result.protocolVersion);

    const notifRes = await mcpPost(
      new Request("https://aileadz.example/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      })
    );
    assert.equal(notifRes.status, 202);
    assert.equal(await notifRes.text(), "");

    const listRes = await mcpPost(
      new Request("https://aileadz.example/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      })
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      jsonrpc: string;
      id: number;
      result: { tools: Array<{ name: string }> };
    };
    const toolNames = new Set(listJson.result.tools.map((t) => t.name));
    assert.ok(listJson.result.tools.length >= 9, "Must expose 3 free + 6 paid tools");
    for (const sku of X402_SKUS) {
      assert.ok(toolNames.has(sku.mcpTool), `Missing paid MCP tool ${sku.mcpTool}`);
    }

    // Unpaid paid tool call -> strict MCP envelope with isError: true
    const unpaidCallRes = await mcpPost(
      new Request("https://aileadz.example/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "aileadz_score_lead",
            arguments: X402_SKU_MAP["lead-score"].sampleInput,
          },
        }),
      })
    );
    assert.equal(unpaidCallRes.status, 200);
    const unpaidCallJson = (await unpaidCallRes.json()) as {
      jsonrpc: string;
      id: number;
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    assert.equal(unpaidCallJson.jsonrpc, "2.0");
    assert.equal(unpaidCallJson.id, 3);
    assert.equal(unpaidCallJson.result.isError, true);
    assert.equal(unpaidCallJson.result.content[0]?.type, "text");
    assert.ok(unpaidCallJson.result.content[0]?.text.includes(X402_PAY_TO));

    // Paid tool call via _meta["x402/payment"] -> strict MCP envelope with JSON result
    const paymentSig = buildTestPaymentHeader(X402_SKU_MAP["task-quote"].atomicAmount);
    const paidCallRes = await mcpPost(
      new Request("https://aileadz.example/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "aileadz_quote_task",
            arguments: X402_SKU_MAP["task-quote"].sampleInput,
            _meta: { "x402/payment": paymentSig },
          },
        }),
      })
    );
    assert.equal(paidCallRes.status, 200);
    const paidCallJson = (await paidCallRes.json()) as {
      jsonrpc: string;
      id: number;
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    assert.equal(paidCallJson.jsonrpc, "2.0");
    assert.equal(paidCallJson.id, 4);
    assert.ok(!paidCallJson.result.isError);
    assert.equal(paidCallJson.result.content[0]?.type, "text");
    const parsedToolData = JSON.parse(paidCallJson.result.content[0].text) as Record<string, unknown>;
    assert.ok(parsedToolData && typeof parsedToolData === "object");

    // Unknown tool -> isError: true
    const unknownRes = await mcpPost(
      new Request("https://aileadz.example/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "nonexistent_tool", arguments: {} },
        }),
      })
    );
    assert.equal(unknownRes.status, 200);
    const unknownJson = (await unknownRes.json()) as {
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    assert.equal(unknownJson.result.isError, true);
    assert.equal(unknownJson.result.content[0]?.type, "text");
  });

  it("serves all .well-known/*, /openapi.json, /llms.txt, and env-gated trust/claim routes with canonical branding", async () => {
    const x402Res = await x402DiscoveryGet(new Request("https://aileadz.example/.well-known/x402"));
    assert.equal(x402Res.status, 200);
    const x402Text = await x402Res.text();
    assert.ok(x402Text.includes(X402_PAY_TO));
    assert.ok(x402Text.includes(X402_NETWORK));
    assert.ok(x402Text.includes(X402_ASSET));

    const mcpRes = await mcpDiscoveryGet(new Request("https://aileadz.example/.well-known/mcp.json"));
    assert.equal(mcpRes.status, 200);

    const cardRes = await serverCardGet(
      new Request("https://aileadz.example/.well-known/mcp/server-card.json")
    );
    assert.equal(cardRes.status, 200);

    const agentCardRes = await agentCardGet(
      new Request("https://aileadz.example/.well-known/agent-card.json")
    );
    assert.equal(agentCardRes.status, 200);
    const agentCardStr = await agentCardRes.text();
    assert.ok(agentCardStr.includes("Keith S."));
    assert.ok(agentCardStr.includes("kwizzlesurp.com"));
    assert.ok(agentCardStr.includes("Sevtech"));
    assert.ok(agentCardStr.includes("Dragon&PandaDuo"));
    assert.ok(!agentCardStr.includes("Dragon&PandaCompany"));

    const agentRes = await agentGet(new Request("https://aileadz.example/.well-known/agent.json"));
    assert.equal(agentRes.status, 200);

    const catalogRes = await apiCatalogGet(
      new Request("https://aileadz.example/.well-known/api-catalog.json")
    );
    assert.equal(catalogRes.status, 200);
    const catalogStr = await catalogRes.text();
    assert.ok(catalogStr.includes("linkset"));

    const openapiRes = await openapiGet(new Request("https://aileadz.example/openapi.json"));
    assert.equal(openapiRes.status, 200);
    const openapiJson = (await openapiRes.json()) as {
      openapi: string;
      info: Record<string, unknown>;
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    assert.ok(openapiJson.openapi.startsWith("3."));
    assert.equal(typeof openapiJson.info["x-guidance"], "string");
    assert.deepEqual(openapiJson.paths["/api/health"]?.get?.security, []);
    assert.deepEqual(openapiJson.paths["/api/x402/catalog"]?.get?.security, []);
    for (const sku of X402_SKUS) {
      assert.ok(sku.httpPath in openapiJson.paths, `OpenAPI missing ${sku.httpPath}`);
      const postOp = openapiJson.paths[sku.httpPath]?.post;
      assert.ok(postOp, `OpenAPI missing POST ${sku.httpPath}`);
      assert.ok(postOp["x-payment-info"], `OpenAPI missing x-payment-info on ${sku.httpPath}`);
    }

    const llmsRes = await llmsGet(new Request("https://aileadz.example/llms.txt"));
    assert.equal(llmsRes.status, 200);
    const llmsText = await llmsRes.text();
    assert.ok(llmsText.includes("AILeadz"));
    assert.ok(llmsText.includes(X402_PAY_TO));
    assert.ok(llmsText.includes("kwizzlesurp.com"));

    // Trust/claim routes must return 404 when env unset, 200 text/plain when set
    const trust404 = await x402TrustGet(
      new Request("https://aileadz.example/.well-known/x402-trust.txt")
    );
    assert.equal(trust404.status, 404);

    const claim404 = await sealkeeperClaimGet(
      new Request("https://aileadz.example/.well-known/sealkeeper-claim.txt")
    );
    assert.equal(claim404.status, 404);

    process.env.X402_TRUST_TXT = "x402-trust-verified-token=test123\n";
    process.env.SEALKEEPER_CLAIM_TXT = "sealkeeper-claim=test456\n";

    const trust200 = await x402TrustGet(
      new Request("https://aileadz.example/.well-known/x402-trust.txt")
    );
    assert.equal(trust200.status, 200);
    assert.ok(trust200.headers.get("content-type")?.includes("text/plain"));
    assert.equal(await trust200.text(), "x402-trust-verified-token=test123\n");

    const claim200 = await sealkeeperClaimGet(
      new Request("https://aileadz.example/.well-known/sealkeeper-claim.txt")
    );
    assert.equal(claim200.status, 200);
    assert.ok(claim200.headers.get("content-type")?.includes("text/plain"));
    assert.equal(await claim200.text(), "sealkeeper-claim=test456\n");
  });

  it("validates server.json & web/public/server.json against MCP Registry 2025-12-11 schema and branding", () => {
    const webDir = findWebDir();
    const repoRoot = path.dirname(webDir);
    const rootServerJsonPath = path.join(repoRoot, "server.json");
    const publicServerJsonPath = path.join(webDir, "public", "server.json");

    assert.ok(fs.existsSync(rootServerJsonPath), "root server.json must exist");
    assert.ok(fs.existsSync(publicServerJsonPath), "web/public/server.json must exist");

    const rootRaw = fs.readFileSync(rootServerJsonPath, "utf8");
    const publicRaw = fs.readFileSync(publicServerJsonPath, "utf8");
    const rootServer = JSON.parse(rootRaw) as {
      $schema?: string;
      name?: string;
      version?: string;
      description?: string;
      remotes?: Array<{ type?: string; url?: string }>;
    };
    const publicServer = JSON.parse(publicRaw) as typeof rootServer;

    assert.deepEqual(publicServer, rootServer);
    assert.equal(
      rootServer.$schema,
      "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json"
    );
    assert.equal(rootServer.name, "io.github.kwizzlesurp10-ctrl/aileadz");
    assert.ok(typeof rootServer.description === "string" && rootServer.description.length > 0);
    assert.ok(rootServer.description.length <= 100, "description must be <= 100 chars");
    assert.ok(
      rootServer.remotes?.some((r) => r.url?.endsWith("/mcp")),
      "server.json must declare a remote Streamable HTTP /mcp endpoint"
    );
    assert.ok(!rootRaw.includes("Dragon&PandaCompany"));
  });
});
