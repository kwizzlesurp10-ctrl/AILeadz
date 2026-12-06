import { jsonErrorResponse } from "../../../../../lib/x402/protocol";
import {
  findUpstreamResource,
  probeUpstream402,
  UpstreamSecurityError,
  validateUpstreamUrl,
} from "../../../../../lib/x402/upstream-client";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  let rawText = "";
  try {
    rawText = await req.text();
  } catch {
    return jsonErrorResponse(400, "invalid_request", "Unable to read request body");
  }

  let parsedBody: Record<string, unknown>;
  try {
    const json = rawText.trim() ? JSON.parse(rawText) : {};
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      return jsonErrorResponse(400, "invalid_request", "Request body must be a JSON object");
    }
    parsedBody = json as Record<string, unknown>;
  } catch {
    return jsonErrorResponse(400, "invalid_request", "Malformed JSON request body");
  }

  if (parsedBody.mode !== undefined && parsedBody.mode !== "discover") {
    return jsonErrorResponse(
      400,
      "invalid_request",
      "Only non-spending 'discover' probing is supported (mock mode is disabled)"
    );
  }

  let targetUrl = typeof parsedBody.url === "string" ? parsedBody.url.trim() : "";
  if (!targetUrl && typeof parsedBody.resource === "string") {
    const resourceMeta = findUpstreamResource(parsedBody.resource);
    if (resourceMeta) {
      targetUrl = resourceMeta.url;
    }
  }

  if (!targetUrl) {
    return jsonErrorResponse(
      400,
      "invalid_request",
      "Field 'url' (or known manifest 'resource') is required"
    );
  }

  let method: "GET" | "POST" | undefined;
  if (parsedBody.method !== undefined) {
    if (parsedBody.method !== "GET" && parsedBody.method !== "POST") {
      return jsonErrorResponse(400, "invalid_request", "Field 'method' must be 'GET' or 'POST'");
    }
    method = parsedBody.method;
  }

  try {
    validateUpstreamUrl(targetUrl);
    const probe = await probeUpstream402(targetUrl, {
      method,
      body: parsedBody.body,
    });

    return new Response(
      JSON.stringify({
        ok: probe.ok,
        zeroMock: true,
        mode: probe.mode,
        spentAtomic: probe.spentAtomic,
        url: probe.url,
        status: probe.status,
        challenge: probe.challenge,
        terms: probe.terms,
        bodyJson: probe.bodyJson,
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (err) {
    if (err instanceof UpstreamSecurityError) {
      return jsonErrorResponse(err.status, err.code, err.message);
    }
    return jsonErrorResponse(
      502,
      "upstream_unreachable",
      err instanceof Error ? err.message : "Failed to probe upstream endpoint"
    );
  }
}
