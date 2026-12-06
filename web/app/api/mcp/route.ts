import { handleMcpHttpGet, handleMcpHttpPost } from "../../../lib/mcp/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return handleMcpHttpGet(req);
}

export async function POST(req: Request): Promise<Response> {
  return handleMcpHttpPost(req);
}
