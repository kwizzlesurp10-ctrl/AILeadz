import {
  getFacilitatorUrl,
  hasCdpFacilitatorAuth,
  X402_ASSET,
  X402_NETWORK,
  X402_PAY_TO,
  X402_SKUS,
  X402_VERSION,
} from "../../../lib/x402/config";

export const dynamic = "force-dynamic";

export function GET(): Response {
  const payload = {
    ok: true,
    service: "aileadz",
    x402Version: X402_VERSION,
    network: X402_NETWORK,
    asset: X402_ASSET,
    payTo: X402_PAY_TO,
    verificationMode: "facilitator" as const,
    facilitatorUrl: getFacilitatorUrl(),
    facilitatorAuthConfigured: hasCdpFacilitatorAuth(),
    zeroMock: true,
    skuCount: X402_SKUS.length,
    timestamp: new Date().toISOString(),
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}
