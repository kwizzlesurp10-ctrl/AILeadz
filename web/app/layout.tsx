import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AILeadz — AI Lead & Yield Intelligence x402 Gateway",
  description:
    "Pay-per-call AI lead scoring, deterministic BLS task valuation, LiveBench economic survival yield analytics, and Base Mainnet USDC x402 + MCP gateway.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="font-sans antialiased bg-slate-950 text-slate-100">
        {children}
      </body>
    </html>
  );
}
