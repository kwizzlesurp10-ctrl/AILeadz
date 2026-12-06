import { buildLlmsTxt } from "../../../lib/mcp/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return new Response(buildLlmsTxt(req), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=60",
    },
  });
}
