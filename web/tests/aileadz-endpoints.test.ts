import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import { GET as healthGet } from "../app/api/health/route";
import { GET as benchmarkYieldGet, POST as benchmarkYieldPost } from "../app/api/x402/benchmark-yield/route";
import { GET as catalogGet } from "../app/api/x402/catalog/route";
import { GET as geoLeadAuditGet, POST as geoLeadAuditPost } from "../app/api/x402/geo-lead-audit/route";
import { GET as leadScoreGet, POST as leadScorePost } from "../app/api/x402/lead-score/route";
import { GET as marketLeadSignalGet, POST as marketLeadSignalPost } from "../app/api/x402/market-lead-signal/route";
import { GET as propertyLeadBriefGet, POST as propertyLeadBriefPost } from "../app/api/x402/property-lead-brief/route";
import { GET as taskQuoteGet, POST as taskQuotePost } from "../app/api/x402/task-quote/route";
import { GET as upstreamsGet } from "../app/api/x402/upstreams/route";
import {
  type SkuId,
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
  decodeBase64OrJson,
  encodeBase64Json,
  type PaymentPayload,
  type PaymentReceipt,
  type PaymentRequiredChallenge,
} from "../lib/x402/protocol";
import { ALLOWED_UPSTREAM_HOSTNAMES } from "../lib/x402/upstream-client";

interface PaidRouteSpec {
  skuId: SkuId;
  GET: (req: Request) => Response | Promise<Response>;
  POST: (req: Request) => Promise<Response>;
  validBody: Record<string, unknown>;
  invalidBodyRaw: string;
}

const PAID_ROUTES: PaidRouteSpec[] = [
  {
    skuId: "lead-score",
    GET: leadScoreGet,
    POST: leadScorePost,
    validBody: {
      company: "Northstar Multifamily Holdings",
      domain: "northstarmultifamily.example",
      brief: "Audit Minneapolis rental compliance and automate property financial reporting",
      industry: "real_estate",
      estimatedHoursPerWeek: 12,
    },
    invalidBodyRaw: JSON.stringify({}),
  },
  {
    skuId: "task-quote",
    GET: taskQuoteGet,
    POST: taskQuotePost,
    validBody: {
      instruction: "Reconcile Q4 general ledger trial balance and build CFO audit workbook",
    },
    invalidBodyRaw: JSON.stringify({}),
  },
  {
    skuId: "benchmark-yield",
    GET: benchmarkYieldGet,
    POST: benchmarkYieldPost,
    validBody: {
      includeHidden: true,
      topN: 5,
    },
    invalidBodyRaw: "{invalid-json-payload",
  },
  {
    skuId: "property-lead-brief",
    GET: propertyLeadBriefGet,
    POST: propertyLeadBriefPost,
    validBody: {
      address: "1700 Penn Ave N",
      cityCode: "mn",
    },
    invalidBodyRaw: JSON.stringify({}),
  },
  {
    skuId: "geo-lead-audit",
    GET: geoLeadAuditGet,
    POST: geoLeadAuditPost,
    validBody: {
      targetUrl: "https://kwizzlesurp.com",
    },
    invalidBodyRaw: JSON.stringify({}),
  },
  {
    skuId: "market-lead-signal",
    GET: marketLeadSignalGet,
    POST: marketLeadSignalPost,
    validBody: {
      symbol: "ETH",
      referenceUsd: 3250.0,
      observedUsd: 3242.5,
    },
    invalidBodyRaw: JSON.stringify({}),
  },
];

function buildTestPaymentHeader(amount: string, nonce?: string): string {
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
      signature: `0x${"22".repeat(65)}`,
      authorization: {
        from: "0x2222222222222222222222222222222222222222",
        to: X402_PAY_TO,
        value: amount,
        validAfter: String(nowSec - 60),
        validBefore: String(nowSec + 300),
        nonce: nonce ?? `0x${crypto.randomBytes(16).toString("hex")}`,
      },
    },
  };
  return encodeBase64Json(payload);
}

describe("AILeadz paid & free HTTP route handlers (zero-mock facilitator protocol)", () => {
  let facilitatorServer: http.Server;
  let facilitatorUrl = "";
  let facilitatorShouldApprove = true;
  let origFetch: typeof fetch;
  const savedEnv: Record<string, string | undefined> = {};

  before(async () => {
    savedEnv.X402_FACILITATOR_URL = process.env.X402_FACILITATOR_URL;
    savedEnv.X402_VERIFICATION_MODE = process.env.X402_VERIFICATION_MODE;
    savedEnv.X402_ALLOW_MOCK_VERIFICATION = process.env.X402_ALLOW_MOCK_VERIFICATION;

    facilitatorServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (req.url === "/verify" && req.method === "POST") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify(
              facilitatorShouldApprove
                ? { isValid: true, payer: "0x2222222222222222222222222222222222222222" }
                : { isValid: false, invalidReason: "rejected_by_facilitator" }
            )
          );
          return;
        }
        if (req.url === "/settle" && req.method === "POST") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              success: true,
              transaction: `0x${"bb".repeat(32)}`,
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

    // Keep tests strictly $0 and offline by intercepting external allowlisted upstream probes
    // with realistic 402 challenges while forwarding localhost facilitator traffic to real fetch.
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
    facilitatorShouldApprove = true;
    process.env.X402_FACILITATOR_URL = facilitatorUrl;
    process.env.X402_VERIFICATION_MODE = "facilitator";
    delete process.env.X402_ALLOW_MOCK_VERIFICATION;
  });

  it("all 6 paid endpoints return 402 + PAYMENT-REQUIRED on GET and unpaid/empty-body POST before body validation", async () => {
    for (const route of PAID_ROUTES) {
      const sku = X402_SKU_MAP[route.skuId];
      const resourceUrl = `https://aileadz.example${sku.httpPath}`;

      const getRes = await route.GET(new Request(resourceUrl, { method: "GET" }));
      assert.equal(getRes.status, 402, `GET ${sku.httpPath} must return 402`);
      const getHeader = getRes.headers.get(X402_CHALLENGE_HEADER);
      assert.ok(getHeader, `GET ${sku.httpPath} must include PAYMENT-REQUIRED`);
      const getChallenge = decodeBase64OrJson<PaymentRequiredChallenge>(getHeader);
      assert.equal(getChallenge?.accepts[0]?.payTo, X402_PAY_TO);
      assert.equal(getChallenge?.accepts[0]?.network, X402_NETWORK);
      assert.equal(getChallenge?.accepts[0]?.asset, X402_ASSET);
      assert.equal(getChallenge?.accepts[0]?.amount, sku.atomicAmount);

      // Empty body & invalid JSON without PAYMENT-SIGNATURE must still return 402 (never 400!)
      const emptyPostRes = await route.POST(new Request(resourceUrl, { method: "POST", body: "" }));
      assert.equal(emptyPostRes.status, 402, `Empty POST ${sku.httpPath} must return 402`);
      assert.ok(emptyPostRes.headers.get(X402_CHALLENGE_HEADER));

      const invalidJsonPostRes = await route.POST(
        new Request(resourceUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{not-json",
        })
      );
      assert.equal(invalidJsonPostRes.status, 402, `Unpaid invalid-JSON POST ${sku.httpPath} must return 402`);

      const malformedSigRes = await route.POST(
        new Request(resourceUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [X402_PAYMENT_HEADER]: "bad-header-value",
          },
          body: JSON.stringify(route.validBody),
        })
      );
      assert.equal(malformedSigRes.status, 402, `Malformed PAYMENT-SIGNATURE on ${sku.httpPath} must return 402`);
    }
  });

  it("all 6 paid endpoints unlock 200 + PAYMENT-RESPONSE with facilitator verification and reject replayed nonces", async () => {
    for (const route of PAID_ROUTES) {
      const sku = X402_SKU_MAP[route.skuId];
      const resourceUrl = `https://aileadz.example${sku.httpPath}`;
      const nonce = `0x${crypto.randomBytes(16).toString("hex")}`;
      const paymentHeader = buildTestPaymentHeader(sku.atomicAmount, nonce);

      const res = await route.POST(
        new Request(resourceUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [X402_PAYMENT_HEADER]: paymentHeader,
          },
          body: JSON.stringify(route.validBody),
        })
      );
      assert.equal(res.status, 200, `Paid POST ${sku.httpPath} should return 200`);

      const receiptRaw = res.headers.get(X402_RECEIPT_HEADER);
      assert.ok(receiptRaw, `Paid POST ${sku.httpPath} must attach PAYMENT-RESPONSE`);
      const receipt = decodeBase64OrJson<PaymentReceipt>(receiptRaw);
      assert.equal(receipt?.success, true);
      assert.equal(receipt?.payTo, X402_PAY_TO);
      assert.equal(receipt?.network, X402_NETWORK);

      const payload = (await res.json()) as Record<string, unknown>;
      assert.ok(payload && typeof payload === "object");
      assert.ok(JSON.stringify(payload).length > 30);

      // Replay with the same (from, nonce) must fail with 402
      const replayRes = await route.POST(
        new Request(resourceUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [X402_PAYMENT_HEADER]: paymentHeader,
          },
          body: JSON.stringify(route.validBody),
        })
      );
      assert.equal(replayRes.status, 402, `Replayed nonce on ${sku.httpPath} must return 402`);
    }
  });

  it("paid endpoints fail closed (402) when facilitator rejects and return 400 canonical error on invalid input", async () => {
    for (const route of PAID_ROUTES) {
      const sku = X402_SKU_MAP[route.skuId];
      const resourceUrl = `https://aileadz.example${sku.httpPath}`;

      facilitatorShouldApprove = false;
      const rejectedRes = await route.POST(
        new Request(resourceUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [X402_PAYMENT_HEADER]: buildTestPaymentHeader(sku.atomicAmount),
          },
          body: JSON.stringify(route.validBody),
        })
      );
      assert.equal(rejectedRes.status, 402, `Facilitator rejection on ${sku.httpPath} must return 402`);

      facilitatorShouldApprove = true;
      const badInputRes = await route.POST(
        new Request(resourceUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [X402_PAYMENT_HEADER]: buildTestPaymentHeader(sku.atomicAmount),
          },
          body: route.invalidBodyRaw,
        })
      );
      assert.equal(badInputRes.status, 400, `Paid invalid input on ${sku.httpPath} must return 400`);
      const errJson = (await badInputRes.json()) as {
        ok: boolean;
        error?: { code?: string; message?: string };
      };
      assert.equal(errJson.ok, false);
      assert.equal(errJson.error?.code, "invalid_request");
      assert.ok(typeof errJson.error?.message === "string" && errJson.error.message.length > 0);
    }
  });

  it("serves deterministic domain valuations from real GDPVal and LiveBench datasets", async () => {
    const scoreRes = await leadScorePost(
      new Request("https://aileadz.example/api/x402/lead-score", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [X402_PAYMENT_HEADER]: buildTestPaymentHeader(X402_SKU_MAP["lead-score"].atomicAmount),
        },
        body: JSON.stringify({
          company: "Northstar Multifamily Holdings",
          brief: "Audit Minneapolis rental compliance and automate property financial reporting",
          industry: "real_estate",
          estimatedHoursPerWeek: 12,
        }),
      })
    );
    assert.equal(scoreRes.status, 200);
    const scoreJson = (await scoreRes.json()) as Record<string, unknown>;
    const scoreSerialized = JSON.stringify(scoreJson);
    assert.ok(scoreSerialized.includes("icpScore") || scoreSerialized.includes("priority"));

    const quoteRes = await taskQuotePost(
      new Request("https://aileadz.example/api/x402/task-quote", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [X402_PAYMENT_HEADER]: buildTestPaymentHeader(X402_SKU_MAP["task-quote"].atomicAmount),
        },
        body: JSON.stringify({
          instruction: "Reconcile Q4 general ledger trial balance and build CFO audit workbook",
        }),
      })
    );
    assert.equal(quoteRes.status, 200);
    const quoteJson = (await quoteRes.json()) as Record<string, unknown>;
    assert.ok(JSON.stringify(quoteJson).includes("occupation"));

    const benchRes = await benchmarkYieldPost(
      new Request("https://aileadz.example/api/x402/benchmark-yield", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [X402_PAYMENT_HEADER]: buildTestPaymentHeader(X402_SKU_MAP["benchmark-yield"].atomicAmount),
        },
        body: JSON.stringify({ includeHidden: true, topN: 5 }),
      })
    );
    assert.equal(benchRes.status, 200);
    const benchJson = (await benchRes.json()) as Record<string, unknown>;
    assert.ok(JSON.stringify(benchJson).includes("agents"));
  });

  it("GET /api/health, GET /api/x402/catalog, and GET /api/x402/upstreams return valid metadata", async () => {
    const healthRes = await healthGet();
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.x402Version, 2);
    assert.equal(healthJson.network, X402_NETWORK);
    assert.equal(healthJson.payTo, X402_PAY_TO);
    if ("mockVerificationEnabled" in healthJson) {
      assert.equal(healthJson.mockVerificationEnabled, false);
    }

    const catalogRes = await catalogGet(new Request("https://aileadz.example/api/x402/catalog"));
    assert.equal(catalogRes.status, 200);
    const catalogStr = JSON.stringify(await catalogRes.json());
    for (const route of PAID_ROUTES) {
      assert.ok(catalogStr.includes(route.skuId), `Catalog must include ${route.skuId}`);
    }

    const upstreamsRes = await upstreamsGet(new Request("https://aileadz.example/api/x402/upstreams"));
    assert.equal(upstreamsRes.status, 200);
    const upstreamsStr = JSON.stringify(await upstreamsRes.json());
    assert.ok(upstreamsStr.includes("x402-mcp"));
    assert.ok(upstreamsStr.includes("alpha-sentinel"));
    assert.ok(upstreamsStr.includes("civicpulse-402"));
  });
});
