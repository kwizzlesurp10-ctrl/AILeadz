import { buildWellKnownX402 } from "../../../../lib/mcp/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return new Response(JSON.stringify(buildWellKnownX402(req)), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=60",
    },
  });
}
