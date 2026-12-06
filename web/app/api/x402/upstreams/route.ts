import {
  ALLOWED_UPSTREAM_HOSTNAMES,
  getBundledManifest,
  getUpstreamOrigins,
  getUpstreamResources,
} from "../../../../lib/x402/upstream-client";

export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  const url = new URL(req.url);
  const serviceFilter = url.searchParams.get("service")?.trim() || undefined;
  const manifest = getBundledManifest();
  const origins = getUpstreamOrigins();
  const resources = getUpstreamResources(serviceFilter);

  return new Response(
    JSON.stringify({
      ok: true,
      service: "aileadz",
      zeroMock: true,
      allowedHostnames: Array.from(ALLOWED_UPSTREAM_HOSTNAMES),
      originCount: origins.length,
      origins,
      serviceFilter: serviceFilter ?? null,
      resourceCount: resources.length,
      resources,
      manifestGeneratedAt: manifest.generated_at,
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
