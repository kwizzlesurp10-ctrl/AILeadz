/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  reactStrictMode: true,
  skipTrailingSlashRedirect: true,
  transpilePackages: ["@clawwork/db"],
  experimental: {
    outputFileTracingIncludes: {
      "/api/**": ["./data/**/*"],
    },
  },
  async rewrites() {
    return [
      { source: "/mcp", destination: "/api/mcp" },
      { source: "/mcp/", destination: "/api/mcp" },
      { source: "/.well-known/x402", destination: "/api/well-known/x402" },
      { source: "/.well-known/mcp.json", destination: "/api/well-known/mcp" },
      { source: "/.well-known/mcp/server-card.json", destination: "/api/well-known/server-card" },
      { source: "/.well-known/agent-card.json", destination: "/api/well-known/agent-card" },
      { source: "/.well-known/agent.json", destination: "/api/well-known/agent" },
      { source: "/.well-known/api-catalog.json", destination: "/api/well-known/api-catalog" },
      { source: "/.well-known/x402-trust.txt", destination: "/api/well-known/x402-trust" },
      { source: "/.well-known/sealkeeper-claim.txt", destination: "/api/well-known/sealkeeper-claim" },
      { source: "/openapi.json", destination: "/api/openapi" },
      { source: "/llms.txt", destination: "/api/llms" },
      { source: "/api/livebench/:path*", destination: "http://localhost:8000/api/:path*" },
      { source: "/ws", destination: "http://localhost:8000/ws" },
    ];
  },
};

module.exports = nextConfig;
