export const dynamic = "force-dynamic";

export async function GET(_req: Request): Promise<Response> {
  const raw = process.env.SEALKEEPER_CLAIM_TXT;
  if (!raw || !raw.trim()) {
    return new Response("Not Found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  return new Response(raw, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
