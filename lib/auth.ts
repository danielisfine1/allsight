import "server-only";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { PostgresDialect } from "kysely";
import { headers } from "next/headers";
import { pool } from "./db";
import { INVITE_HEADER, signUpGate } from "./invite-gate";
import { callServer, ServerError } from "./server";

// Server-side auth. BETTER_AUTH_SECRET and BETTER_AUTH_URL come from .env.
// In a route handler:  await auth.api.getSession({ headers: request.headers })
// In a server component or layout:  await getSession()
export const auth = betterAuth({
  database: {
    dialect: new PostgresDialect({ pool }),
    type: "postgres",
    // The tables live in the auth schema (migrations/*_auth.sql).
    schemaName: "auth",
    transaction: true,
  },
  advanced: {
    database: { generateId: "uuid" },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
  },
  user: {
    // AUTH_DISABLE_SIGNUP=1 closes sign-up except through an invitation's link
    // (lib/invite-gate.ts): Better Auth asks before it creates any user.
    validateUserInfo: async ({ user, source }, ctx) => {
      if (source.action !== "create-user") return;
      return signUpGate({
        closed: process.env.AUTH_DISABLE_SIGNUP === "1",
        email: typeof user.email === "string" ? user.email : undefined,
        token: ctx?.headers?.get(INVITE_HEADER) ?? ctx?.request?.headers.get(INVITE_HEADER),
        lookup: async (token) => {
          try {
            return await callServer<{ status: string; email: string }>("/internal/invitations/lookup", { token });
          } catch (err) {
            if (err instanceof ServerError && err.status === 404) return null;
            throw err;
          }
        },
      });
    },
  },
  // Off by default already; stated so it stays that way.
  telemetry: { enabled: false },
  // Lets auth.api calls made on the server set cookies. Keep it last.
  plugins: [nextCookies()],
});

export type Session = typeof auth.$Infer.Session;

/** The signed-in session for the current request, or null. */
export async function getSession(): Promise<Session | null> {
  return auth.api.getSession({ headers: await headers() });
}
