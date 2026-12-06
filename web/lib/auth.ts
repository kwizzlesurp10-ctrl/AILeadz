import crypto from "node:crypto";
import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GitHubProvider from "next-auth/providers/github";

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

const providers: NextAuthOptions["providers"] = [];

if (process.env.GITHUB_ID && process.env.GITHUB_SECRET) {
  providers.push(
    GitHubProvider({
      clientId: process.env.GITHUB_ID,
      clientSecret: process.env.GITHUB_SECRET,
    })
  );
}

providers.push(
  CredentialsProvider({
    name: "Credentials",
    credentials: {
      email: { label: "Email", type: "email", placeholder: "operator@kwizzlesurp.com" },
      password: { label: "Password", type: "password" },
    },
    async authorize(credentials) {
      const email = credentials?.email?.trim();
      const password = credentials?.password ?? "";
      if (!email || !password) {
        return null;
      }

      const configuredDemoPassword = process.env.DEMO_AUTH_PASSWORD;
      if (configuredDemoPassword) {
        if (!safeEqualStrings(password, configuredDemoPassword)) {
          return null;
        }
        return {
          id: email.toLowerCase(),
          email: email.toLowerCase(),
          name: email.split("@")[0] || "Operator",
        };
      }

      // Without an explicit DEMO_AUTH_PASSWORD, only allow non-production local login.
      if (process.env.NODE_ENV !== "production") {
        return {
          id: email.toLowerCase(),
          email: email.toLowerCase(),
          name: email.split("@")[0] || "Developer",
        };
      }

      return null;
    },
  })
);

const resolvedSecret =
  process.env.NEXTAUTH_SECRET ||
  process.env.AUTH_SECRET ||
  (process.env.NODE_ENV !== "production" ? "aileadz-dev-nextauth-secret" : undefined);

export const authOptions: NextAuthOptions = {
  providers,
  session: {
    strategy: "jwt",
  },
  pages: {
    signIn: "/login",
  },
  ...(resolvedSecret ? { secret: resolvedSecret } : {}),
  callbacks: {
    async jwt({ token, user }) {
      if (user?.id) {
        token.sub = user.id;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user && token.sub) {
        (session.user as { id?: string }).id = token.sub;
      }
      return session;
    },
  },
};
