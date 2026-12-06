import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  CDP_FACILITATOR_URL,
  computeSpreadBpsFloor,
  getFacilitatorUrl,
  PAYAI_FACILITATOR_URL,
  toMicroUsd,
  usdToAtomicUsdc,
  X402_ASSET,
  X402_CHALLENGE_HEADER,
  X402_NETWORK,
  X402_PAY_TO,
  X402_PAYMENT_HEADER,
  X402_RECEIPT_HEADER,
  X402_SCHEME,
  X402_SKU_MAP,
  X402_SKUS,
  X402_VERSION,
} from "../lib/x402/config";
import {
  build402Response,
  buildPaymentChallenge,
  clearReplayCacheForTests,
  decodeBase64OrJson,
  encodeBase64Json,
  getReplayCacheSize,
  type PaymentPayload,
  type PaymentReceipt,
  type PaymentRequiredChallenge,
  verifyX402Payment,
  withX402Payment,
} from "../lib/x402/protocol";

const TEST_RESOURCE_URL = "https://aileadz.example/api/x402/lead-score";

function buildTestPaymentHeader(options: {
  amount: string;
  from?: string;
  payTo?: string;
  asset?: string;
  network?: string;
  nonce?: string;
  validAfter?: number;
  validBefore?: number;
  signature?: string;
}): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: PaymentPayload = {
    x402Version: X402_VERSION,
    accepted: {
      scheme: X402_SCHEME,
      network: options.network ?? X402_NETWORK,
      amount: options.amount,
      asset: options.asset ?? X402_ASSET,
      payTo: options.payTo ?? X402_PAY_TO,
    },
    payload: {
      signature: options.signature ?? `0x${"11".repeat(65)}`,
      authorization: {
        from: options.from ?? "0x1111111111111111111111111111111111111111",
        to: options.payTo ?? X402_PAY_TO,
        value: options.amount,
        validAfter: String(options.validAfter ?? nowSec - 60),
        validBefore: String(options.validBefore ?? nowSec + 300),
        nonce: options.nonce ?? `0x${crypto.randomBytes(16).toString("hex")}`,
      },
    },
  };
  return encodeBase64Json(payload);
}

describe("x402 v2 zero-mock protocol & micro-USD quantization", () => {
  let facilitatorServer: http.Server;
  let facilitatorUrl = "";
  let facilitatorMode: "approve" | "reject_verify" | "http_error" = "approve";
  let recordedVerifyBodies: Array<Record<string, unknown>> = [];
  let recordedSettleBodies: Array<Record<string, unknown>> = [];
  const savedEnv: Record<string, string | undefined> = {};

  before(async () => {
    savedEnv.X402_FACILITATOR_URL = process.env.X402_FACILITATOR_URL;
    savedEnv.X402_VERIFICATION_MODE = process.env.X402_VERIFICATION_MODE;
    savedEnv.X402_ALLOW_MOCK_VERIFICATION = process.env.X402_ALLOW_MOCK_VERIFICATION;

    facilitatorServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

        if (req.url === "/verify" && req.method === "POST") {
          recordedVerifyBodies.push(parsed);
          if (facilitatorMode === "http_error") {
            res.writeHead(502, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "facilitator_down" }));
            return;
          }
          if (facilitatorMode === "reject_verify") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ isValid: false, invalidReason: "invalid_eip3009_signature" }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ isValid: true, payer: "0x1111111111111111111111111111111111111111" }));
          return;
        }

        if (req.url === "/settle" && req.method === "POST") {
          recordedSettleBodies.push(parsed);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              success: true,
              transaction: `0x${"aa".repeat(32)}`,
              network: X402_NETWORK,
            })
          );
          return;
        }

        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
      });
    });

    await new Promise<void>((resolve) => {
      facilitatorServer.listen(0, "127.0.0.1", () => resolve());
    });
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
    facilitatorMode = "approve";
    recordedVerifyBodies = [];
    recordedSettleBodies = [];
    process.env.X402_FACILITATOR_URL = facilitatorUrl;
    process.env.X402_VERIFICATION_MODE = "facilitator";
    delete process.env.X402_ALLOW_MOCK_VERIFICATION;
  });

  it("exposes Base Mainnet USDC payment constants and 6 SKUs", () => {
    assert.equal(X402_VERSION, 2);
    assert.equal(X402_SCHEME, "exact");
    assert.equal(X402_NETWORK, "eip155:8453");
    assert.equal(X402_ASSET, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    assert.equal(X402_PAY_TO, "0x0d25A44f74868eCE53B305C97139CF4B62963410");
    assert.equal(X402_SKUS.length, 6);
  });

  it("encodes 402 PAYMENT-REQUIRED base64 header and matching JSON body", async () => {
    const sku = X402_SKU_MAP["lead-score"];
    const challenge = buildPaymentChallenge(sku, TEST_RESOURCE_URL);
    const res = build402Response(challenge);

    assert.equal(res.status, 402);
    assert.equal(res.headers.get("content-type"), "application/json");
    assert.equal(res.headers.get("cache-control"), "no-store");

    const headerRaw = res.headers.get(X402_CHALLENGE_HEADER);
    assert.ok(headerRaw, "PAYMENT-REQUIRED header must be present");

    const decodedHeader = decodeBase64OrJson<PaymentRequiredChallenge>(headerRaw);
    const bodyJson = (await res.json()) as PaymentRequiredChallenge;

    assert.deepEqual(decodedHeader, bodyJson);
    assert.equal(bodyJson.x402Version, 2);
    assert.equal(bodyJson.resource.url, TEST_RESOURCE_URL);
    assert.equal(bodyJson.accepts.length, 1);
    assert.equal(bodyJson.accepts[0].scheme, "exact");
    assert.equal(bodyJson.accepts[0].network, "eip155:8453");
    assert.equal(bodyJson.accepts[0].asset, X402_ASSET);
    assert.equal(bodyJson.accepts[0].payTo, X402_PAY_TO);
    assert.equal(bodyJson.accepts[0].amount, "20000");
    assert.equal(bodyJson.accepts[0].maxAmountRequired, "20000");

    // Bazaar v2 discovery schema must declare both input method/schema and output schema
    const bazaar = bodyJson.extensions?.bazaar;
    assert.ok(bazaar, "extensions.bazaar must be present");
    assert.equal((bazaar.info.input as Record<string, unknown>).method, "POST");
    const bazaarProps = (bazaar.schema as { properties?: Record<string, unknown> }).properties;
    assert.ok(bazaarProps?.input, "bazaar schema must declare properties.input");
    assert.ok(bazaarProps?.output, "bazaar schema must declare properties.output");
  });

  it("auto-selects PayAI on Base Mainnet without CDP keys and CDP with keys, failing closed if CDP URL lacks keys", async () => {
    const prevFac = process.env.X402_FACILITATOR_URL;
    const prevKeyId = process.env.CDP_API_KEY_ID;
    const prevKeySecret = process.env.CDP_API_KEY_SECRET;
    try {
      delete process.env.X402_FACILITATOR_URL;
      delete process.env.CDP_API_KEY_ID;
      delete process.env.CDP_API_KEY_SECRET;
      assert.equal(getFacilitatorUrl(), PAYAI_FACILITATOR_URL);

      process.env.CDP_API_KEY_ID = "organizations/test/apiKeys/key-1";
      process.env.CDP_API_KEY_SECRET = crypto.randomBytes(32).toString("base64");
      assert.equal(getFacilitatorUrl(), CDP_FACILITATOR_URL);

      // Explicit CDP URL without credentials must fail closed with 503
      delete process.env.CDP_API_KEY_ID;
      delete process.env.CDP_API_KEY_SECRET;
      process.env.X402_FACILITATOR_URL = CDP_FACILITATOR_URL;
      const sku = X402_SKU_MAP["lead-score"];
      const res = await verifyX402Payment({
        sku,
        paymentInput: buildTestPaymentHeader({ amount: sku.atomicAmount }),
        resourceUrl: TEST_RESOURCE_URL,
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.status, 503);
        assert.equal(res.code, "facilitator_auth_required");
      }
    } finally {
      if (prevFac === undefined) delete process.env.X402_FACILITATOR_URL;
      else process.env.X402_FACILITATOR_URL = prevFac;
      if (prevKeyId === undefined) delete process.env.CDP_API_KEY_ID;
      else process.env.CDP_API_KEY_ID = prevKeyId;
      if (prevKeySecret === undefined) delete process.env.CDP_API_KEY_SECRET;
      else process.env.CDP_API_KEY_SECRET = prevKeySecret;
    }
  });

  it("fails closed on missing/malformed/hmac-mock PAYMENT-SIGNATURE and empty X402_FACILITATOR_URL", async () => {
    const sku = X402_SKU_MAP["lead-score"];

    const missing = await verifyX402Payment({
      sku,
      paymentInput: null,
      resourceUrl: TEST_RESOURCE_URL,
    });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.status, 402);

    const malformed = await verifyX402Payment({
      sku,
      paymentInput: "not-valid-base64-or-json!!!",
      resourceUrl: TEST_RESOURCE_URL,
    });
    assert.equal(malformed.ok, false);
    if (!malformed.ok) assert.equal(malformed.status, 402);

    const hmacRejected = await verifyX402Payment({
      sku,
      paymentInput: buildTestPaymentHeader({
        amount: sku.atomicAmount,
        signature: `hmac-sha256:${"a".repeat(64)}`,
      }),
      resourceUrl: TEST_RESOURCE_URL,
    });
    assert.equal(hmacRejected.ok, false);
    if (!hmacRejected.ok) {
      assert.equal(hmacRejected.status, 402);
      assert.equal(hmacRejected.code, "invalid_payment_signature");
    }

    process.env.X402_FACILITATOR_URL = "";
    const validShapeSig = buildTestPaymentHeader({ amount: sku.atomicAmount });
    const unconfigured = await verifyX402Payment({
      sku,
      paymentInput: validShapeSig,
      resourceUrl: TEST_RESOURCE_URL,
    });
    assert.equal(unconfigured.ok, false);
    if (!unconfigured.ok) {
      assert.equal(unconfigured.status, 503);
      assert.equal(unconfigured.code, "facilitator_unconfigured");
    }
  });

  it("verifies and settles via real facilitator HTTP /verify and /settle and encodes PAYMENT-RESPONSE", async () => {
    const sku = X402_SKU_MAP["lead-score"];
    const nowSec = Math.floor(Date.now() / 1000);
    const sigHeader = buildTestPaymentHeader({
      amount: sku.atomicAmount,
      validAfter: nowSec - 30,
      validBefore: nowSec + 300,
    });

    const result = await verifyX402Payment({
      sku,
      paymentInput: sigHeader,
      resourceUrl: TEST_RESOURCE_URL,
      nowSec,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.mode, "facilitator");
    assert.equal(result.amount, "20000");
    assert.equal(result.transaction, `0x${"aa".repeat(32)}`);
    assert.equal(recordedVerifyBodies.length, 1);
    assert.equal(recordedSettleBodies.length, 1);
    assert.equal(recordedVerifyBodies[0].x402Version, 2);
    assert.ok(recordedVerifyBodies[0].paymentPayload);
    assert.ok(recordedVerifyBodies[0].paymentRequirements);

    const decodedReceipt = decodeBase64OrJson<PaymentReceipt>(result.receiptHeader);
    assert.ok(decodedReceipt);
    assert.equal(decodedReceipt.success, true);
    assert.equal(decodedReceipt.mode, "facilitator");
    assert.equal(decodedReceipt.network, "eip155:8453");
    assert.equal(decodedReceipt.payTo, X402_PAY_TO);
    assert.equal(decodedReceipt.asset, X402_ASSET);
  });

  it("fails closed (402 on rejection, 502 on facilitator 5xx) when facilitator rejects or errors", async () => {
    const sku = X402_SKU_MAP["lead-score"];
    const sigHeader = buildTestPaymentHeader({ amount: sku.atomicAmount });

    facilitatorMode = "reject_verify";
    const rejected = await verifyX402Payment({
      sku,
      paymentInput: sigHeader,
      resourceUrl: TEST_RESOURCE_URL,
    });
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.status, 402);
    assert.equal(recordedSettleBodies.length, 0);

    facilitatorMode = "http_error";
    const errored = await verifyX402Payment({
      sku,
      paymentInput: sigHeader,
      resourceUrl: TEST_RESOURCE_URL,
    });
    assert.equal(errored.ok, false);
    if (!errored.ok) assert.equal(errored.status, 502);
    assert.equal(recordedSettleBodies.length, 0);
  });

  it("rejects expired, not-yet-valid, over-long, and insufficient payment payloads before settlement", async () => {
    const nowSec = 1_750_000_000;

    const expired = await verifyX402Payment({
      sku: X402_SKU_MAP["task-quote"],
      paymentInput: buildTestPaymentHeader({
        amount: "10000",
        validAfter: nowSec - 600,
        validBefore: nowSec - 1,
      }),
      resourceUrl: "https://aileadz.example/api/x402/task-quote",
      nowSec,
    });
    assert.equal(expired.ok, false);
    if (!expired.ok) {
      assert.equal(expired.status, 402);
      assert.equal(expired.code, "payment_expired");
    }

    const future = await verifyX402Payment({
      sku: X402_SKU_MAP["task-quote"],
      paymentInput: buildTestPaymentHeader({
        amount: "10000",
        validAfter: nowSec + 60,
        validBefore: nowSec + 300,
      }),
      resourceUrl: "https://aileadz.example/api/x402/task-quote",
      nowSec,
    });
    assert.equal(future.ok, false);
    if (!future.ok) {
      assert.equal(future.status, 402);
      assert.equal(future.code, "payment_not_yet_valid");
    }

    const tooLong = await verifyX402Payment({
      sku: X402_SKU_MAP["task-quote"],
      paymentInput: buildTestPaymentHeader({
        amount: "10000",
        validAfter: nowSec - 10,
        validBefore: nowSec + 4000,
      }),
      resourceUrl: "https://aileadz.example/api/x402/task-quote",
      nowSec,
    });
    assert.equal(tooLong.ok, false);
    if (!tooLong.ok) {
      assert.equal(tooLong.status, 402);
      assert.equal(tooLong.code, "authorization_window_too_long");
    }

    const underpaid = await verifyX402Payment({
      sku: X402_SKU_MAP["benchmark-yield"],
      paymentInput: buildTestPaymentHeader({
        amount: "49999",
        validAfter: nowSec - 10,
        validBefore: nowSec + 300,
      }),
      resourceUrl: "https://aileadz.example/api/x402/benchmark-yield",
      nowSec,
    });
    assert.equal(underpaid.ok, false);
    if (!underpaid.ok) {
      assert.equal(underpaid.status, 402);
      assert.equal(underpaid.code, "insufficient_payment_amount");
    }

    assert.equal(recordedVerifyBodies.length, 0);
    assert.equal(recordedSettleBodies.length, 0);
  });

  it("rejects replayed (from, nonce) pairs with 402 without re-settling", async () => {
    const sku = X402_SKU_MAP["lead-score"];
    const nowSec = Math.floor(Date.now() / 1000);
    const nonce = `0x${crypto.randomBytes(16).toString("hex")}`;
    const sigHeader = buildTestPaymentHeader({
      amount: sku.atomicAmount,
      nonce,
      validAfter: nowSec - 10,
      validBefore: nowSec + 300,
    });

    const first = await verifyX402Payment({
      sku,
      paymentInput: sigHeader,
      resourceUrl: TEST_RESOURCE_URL,
      nowSec,
    });
    assert.equal(first.ok, true);
    assert.equal(getReplayCacheSize(), 1);
    assert.equal(recordedSettleBodies.length, 1);

    const replay = await verifyX402Payment({
      sku,
      paymentInput: sigHeader,
      resourceUrl: TEST_RESOURCE_URL,
      nowSec: nowSec + 1,
    });
    assert.equal(replay.ok, false);
    if (!replay.ok) {
      assert.equal(replay.status, 402);
      assert.equal(replay.code, "payment_nonce_replayed");
    }
    assert.equal(recordedSettleBodies.length, 1);
  });

  it("withX402Payment returns 402 on unpaid/invalid body and attaches PAYMENT-RESPONSE on 200", async () => {
    const wrapped = withX402Payment("lead-score", async () => {
      return Response.json({ ok: true, scored: 91 });
    });

    const unpaidReq = new Request(TEST_RESOURCE_URL, { method: "POST", body: "{invalid" });
    const unpaidRes = await wrapped(unpaidReq);
    assert.equal(unpaidRes.status, 402);
    assert.ok(unpaidRes.headers.get(X402_CHALLENGE_HEADER));

    const sig = buildTestPaymentHeader({ amount: "20000" });
    const paidReq = new Request(TEST_RESOURCE_URL, {
      method: "POST",
      headers: { [X402_PAYMENT_HEADER]: sig },
      body: JSON.stringify({ brief: "Test" }),
    });
    const paidRes = await wrapped(paidReq);
    assert.equal(paidRes.status, 200);
    const receiptRaw = paidRes.headers.get(X402_RECEIPT_HEADER);
    assert.ok(receiptRaw);
    const receipt = decodeBase64OrJson<PaymentReceipt>(receiptRaw);
    assert.equal(receipt?.success, true);
    assert.equal(receipt?.amount, "20000");
  });

  it("quantizes USD to exact integer micro-USD and computes exact integer floor BPS", () => {
    assert.equal(toMicroUsd(1), 1_000_000);
    assert.equal(toMicroUsd("$0.02"), 20_000);
    assert.equal(toMicroUsd("3242.5"), 3_242_500_000);
    assert.equal(toMicroUsd("0.000001"), 1);
    assert.equal(toMicroUsd("0.0000015"), 2);
    assert.equal(usdToAtomicUsdc(0.05), "50000");

    assert.equal(computeSpreadBpsFloor(300_000, 299_900), 3);
    assert.equal(computeSpreadBpsFloor(toMicroUsd(3250.0), toMicroUsd(3242.5)), 23);
    assert.equal(computeSpreadBpsFloor(1_000_000, 1_000_150), -2);
    assert.equal(computeSpreadBpsFloor(0, 100), 0);
  });
});
