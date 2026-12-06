import { buildApiCatalog } from "../../../../lib/mcp/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return new Response(JSON.stringify(buildApiCatalog(req)), {
    status: 200,
    headers: {
      "Content-Type": "application/linkset+json; charset=utf-8",
      "Cache-Control": "public, max-age=60",
    },
  });
}
