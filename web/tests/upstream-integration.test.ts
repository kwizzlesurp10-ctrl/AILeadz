import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import { POST as geoLeadAuditPost } from "../app/api/x402/geo-lead-audit/route";
import { POST as marketLeadSignalPost } from "../app/api/x402/market-lead-signal/route";
import { POST as propertyLeadBriefPost } from "../app/api/x402/property-lead-brief/route";
import { POST as probePost } from "../app/api/x402/upstreams/probe/route";
import {
  X402_ASSET,
  X402_CHALLENGE_HEADER,
  X402_NETWORK,
  X402_PAY_TO,
  X402_PAYMENT_HEADER,
  X402_RECEIPT_HEADER,
  X402_SCHEME,
  X402_SKU_MAP,
} from "../lib/x402/config";
import {
  buildPaymentChallenge,
  clearReplayCacheForTests,
  encodeBase64Json,
  type PaymentPayload,
} from "../lib/x402/protocol";
import {
  ALLOWED_UPSTREAM_HOSTNAMES,
  executeUpstreamWithX402,
  getBundledManifest,
  getUpstreamOrigins,
  MAX_UPSTREAM_BODY_BYTES,
  probeUpstream402,
  safeUpstreamFetch,
  UpstreamSecurityError,
  validateUpstreamUrl,
} from "../lib/x402/upstream-client";

const REQUIRED_ORIGIN_IDS = [
  "x402-mcp",
  "alpha-sentinel",
  "x402orcle",
  "apexseo-geo-mcp",
  "civicpulse-402",
  "x402-crediting-swarm",
] as const;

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
      signature: `0x${"44".repeat(65)}`,
      authorization: {
        from: "0x4444444444444444444444444444444444444444",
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

describe("upstream SSRF hardening, 6-origin manifest, non-spending 402 discovery & composition", () => {
  let facilitatorServer: http.Server;
  let facilitatorUrl = "";
  let origFetch: typeof fetch;
  const savedEnv: Record<string, string | undefined> = {};

  before(async () => {
    savedEnv.X402_FACILITATOR_URL = process.env.X402_FACILITATOR_URL;
    savedEnv.X402_VERIFICATION_MODE = process.env.X402_VERIFICATION_MODE;

    facilitatorServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (req.url === "/verify" && req.method === "POST") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ isValid: true, payer: "0x4444444444444444444444444444444444444444" }));
          return;
        }
        if (req.url === "/settle" && req.method === "POST") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              success: true,
              transaction: `0x${"dd".repeat(32)}`,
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

    origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = new URL(urlStr);
      if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") {
        return origFetch(input, init);
      }
      if (ALLOWED_UPSTREAM_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
        const challenge = buildPaymentChallenge(X402_SKU_MAP["property-lead-brief"], urlStr);
        return new Response(JSON.stringify(challenge), {
          status: 402,
          headers: {
            "content-type": "application/json",
            [X402_CHALLENGE_HEADER]: encodeBase64Json(challenge),
          },
        });
      }
      throw new Error(`Unexpected outbound test fetch to ${urlStr}`);
    }) as typeof fetch;
  });

  after(async () => {
    globalThis.fetch = origFetch;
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
  });

  it("loads all 6 trusted upstream origin groups from bundled manifest", () => {
    const manifest = getBundledManifest();
    const origins = getUpstreamOrigins();
    const ids = new Set(origins.map((origin) => origin.id));

    for (const expectedId of REQUIRED_ORIGIN_IDS) {
      assert.ok(ids.has(expectedId), `Missing upstream origin '${expectedId}'`);
    }
    assert.ok(manifest.resources.length >= 48);
    assert.ok(manifest.resource_details.length >= 48);
  });

  it("rejects http://, embedded credentials, custom ports, and non-allowlisted hosts", () => {
    const badUrls = [
      "http://x402-mcp.onrender.com/mn/property-check",
      "https://user:pass@x402-mcp.onrender.com/mn/property-check",
      "https://x402-mcp.onrender.com:8443/mn/property-check",
      "https://evil.com/api/steal",
      "https://169.254.169.254/latest/meta-data",
    ];

    for (const url of badUrls) {
      assert.throws(
        () => validateUpstreamUrl(url),
        (err: unknown) =>
          err instanceof UpstreamSecurityError &&
          err.code === "upstream_origin_not_allowed" &&
          err.status === 400,
        `Expected SSRF rejection for ${url}`
      );
    }

    assert.doesNotThrow(() =>
      validateUpstreamUrl("https://x402-mcp.onrender.com/mn/property-check?address=1700+Penn+Ave+N")
    );
  });

  it("rejects 302 redirects and >256KB response bodies in safeUpstreamFetch", async () => {
    const redirectFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.com/ssrf" },
      });

    await assert.rejects(
      () =>
        safeUpstreamFetch("https://x402-mcp.onrender.com/mn/property-check", {
          fetchImpl: redirectFetch,
        }),
      (err: unknown) =>
        err instanceof UpstreamSecurityError && err.code === "upstream_origin_not_allowed"
    );

    const oversizedHeaderFetch: typeof fetch = async () =>
      new Response("ok", {
        status: 200,
        headers: { "content-length": String(MAX_UPSTREAM_BODY_BYTES + 1) },
      });

    await assert.rejects(
      () =>
        safeUpstreamFetch("https://x402-mcp.onrender.com/mn/property-check", {
          fetchImpl: oversizedHeaderFetch,
        }),
      (err: unknown) =>
        err instanceof UpstreamSecurityError && err.code === "upstream_unreachable"
    );

    const chunkSize = 64 * 1024;
    const oversizedStreamFetch: typeof fetch = async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < 5; i += 1) {
            controller.enqueue(new Uint8Array(chunkSize));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    };

    await assert.rejects(
      () =>
        safeUpstreamFetch("https://x402-mcp.onrender.com/mn/property-check", {
          fetchImpl: oversizedStreamFetch,
        }),
      (err: unknown) =>
        err instanceof UpstreamSecurityError && err.code === "upstream_unreachable"
    );
  });

  it("POST /api/x402/upstreams/probe enforces SSRF allowlist with 400 and inspects allowlisted 402 at $0", async () => {
    const badCases = [
      "http://x402-mcp.onrender.com/mn/property-check",
      "https://user:pass@kwizzlesurp.com/.well-known/x402",
      "https://kwizzlesurp.com:8443/.well-known/x402",
      "https://169.254.169.254/latest/meta-data",
      "https://evil.com/x402",
    ];

    for (const url of badCases) {
      const req = new Request("https://aileadz.example/api/x402/upstreams/probe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const res = await probePost(req);
      assert.equal(res.status, 400, `Expected 400 for SSRF probe URL ${url}`);
      const json = (await res.json()) as {
        ok: boolean;
        error?: { code?: string };
      };
      assert.equal(json.ok, false);
      assert.equal(json.error?.code, "upstream_origin_not_allowed");
    }

    const okProbeRes = await probePost(
      new Request("https://aileadz.example/api/x402/upstreams/probe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "https://x402-mcp.onrender.com/mn/property-check?address=1700+Penn+Ave+N",
        }),
      })
    );
    assert.equal(okProbeRes.status, 200);
    const okProbeJson = (await okProbeRes.json()) as {
      spentAtomic?: string;
      status?: number;
      terms?: { matchesKwizzlesurpTerms?: boolean };
    };
    assert.equal(okProbeJson.spentAtomic, "0");
    assert.equal(okProbeJson.status, 402);
    assert.equal(okProbeJson.terms?.matchesKwizzlesurpTerms, true);
  });

  it("performs non-spending 402 discovery ($0 spent) in probeUpstream402 and executeUpstreamWithX402", async () => {
    const targetUrl = "https://x402-mcp.onrender.com/mn/property-check?address=1700+Penn+Ave+N";
    const challenge = buildPaymentChallenge(X402_SKU_MAP["property-lead-brief"], targetUrl);
    let callCount = 0;

    const test402Fetch: typeof fetch = async () => {
      callCount += 1;
      return new Response(JSON.stringify(challenge), {
        status: 402,
        headers: {
          "content-type": "application/json",
          [X402_CHALLENGE_HEADER]: encodeBase64Json(challenge),
        },
      });
    };

    const probe = await probeUpstream402(targetUrl, { fetchImpl: test402Fetch });
    assert.equal(probe.ok, true);
    assert.equal(probe.mode, "discover");
    assert.equal(probe.spentAtomic, "0");
    assert.equal(probe.status, 402);
    assert.equal(probe.terms?.matchesKwizzlesurpTerms, true);
    assert.equal(callCount, 1);

    const discoverExec = await executeUpstreamWithX402({
      url: targetUrl,
      fetchImpl: test402Fetch,
    });
    assert.equal(discoverExec.mode, "discover");
    assert.equal(discoverExec.spentAtomic, "0");
    assert.equal(discoverExec.upstreamStatus, 402);
    assert.equal(discoverExec.receipt, null);
    assert.equal(callCount, 2);
  });

  it("composes property-lead-brief, geo-lead-audit, and market-lead-signal with facilitator verification and non-spending upstream discovery", async () => {
    const cases = [
      {
        skuId: "property-lead-brief" as const,
        handler: propertyLeadBriefPost,
        body: {
          address: "1700 Penn Ave N",
          cityCode: "mn",
        },
      },
      {
        skuId: "geo-lead-audit" as const,
        handler: geoLeadAuditPost,
        body: {
          targetUrl: "https://kwizzlesurp.com",
        },
      },
      {
        skuId: "market-lead-signal" as const,
        handler: marketLeadSignalPost,
        body: {
          symbol: "ETH",
          referenceUsd: 3250.0,
          observedUsd: 3242.5,
        },
      },
    ];

    for (const item of cases) {
      const sku = X402_SKU_MAP[item.skuId];
      const resourceUrl = `https://aileadz.example${sku.httpPath}`;
      const sig = buildTestPaymentHeader(sku.atomicAmount);

      const req = new Request(resourceUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [X402_PAYMENT_HEADER]: sig,
        },
        body: JSON.stringify(item.body),
      });

      const res = await item.handler(req);
      assert.equal(res.status, 200, `${item.skuId} should return 200`);
      assert.ok(res.headers.get(X402_RECEIPT_HEADER), `${item.skuId} must include PAYMENT-RESPONSE`);

      const json = (await res.json()) as Record<string, unknown>;
      assert.ok(json && typeof json === "object");
      assert.ok(JSON.stringify(json).length > 30, `${item.skuId} payload must be non-empty`);
    }
  });
});
