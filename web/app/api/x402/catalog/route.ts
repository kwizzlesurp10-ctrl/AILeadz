import {
  OPERATOR_BRANDING,
  X402_ASSET,
  X402_ASSET_DECIMALS,
  X402_ASSET_SYMBOL,
  X402_CHALLENGE_HEADER,
  X402_NETWORK,
  X402_PAY_TO,
  X402_PAYMENT_HEADER,
  X402_RECEIPT_HEADER,
  X402_SCHEME,
  X402_SKUS,
  X402_VERSION,
} from "../../../../lib/x402/config";
import { buildResourceUrl } from "../../../../lib/x402/protocol";
import { getUpstreamOrigins, getUpstreamResources } from "../../../../lib/x402/upstream-client";

export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  const skus = X402_SKUS.map((sku) => ({
    ...sku,
    resourceUrl: buildResourceUrl(req, sku),
  }));
  const origins = getUpstreamOrigins();
  const upstreamResources = getUpstreamResources();

  return new Response(
    JSON.stringify({
      ok: true,
      service: "aileadz",
      name: OPERATOR_BRANDING.fullServiceName,
      version: OPERATOR_BRANDING.version,
      zeroMock: true,
      x402Version: X402_VERSION,
      scheme: X402_SCHEME,
      network: X402_NETWORK,
      asset: X402_ASSET,
      assetSymbol: X402_ASSET_SYMBOL,
      assetDecimals: X402_ASSET_DECIMALS,
      payTo: X402_PAY_TO,
      headers: {
        challenge: X402_CHALLENGE_HEADER,
        payment: X402_PAYMENT_HEADER,
        receipt: X402_RECEIPT_HEADER,
      },
      skuCount: skus.length,
      skus,
      upstreamOriginCount: origins.length,
      upstreamResourceCount: upstreamResources.length,
      upstreamResources,
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    }
  );
}
