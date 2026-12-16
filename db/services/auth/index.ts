/**
 * The web's sessions. A browser gets one by spending a one-time link a turn sent to its owner, in
 * `services/web-grants.ts`, or by signing in at `/account/signin` with a code sent to its owner's
 * own chat (`services/web-sign-in.ts`, FCO1). Nothing here texts anyone. Better Auth holds the
 * session, and the wallet's OAuth tokens beside it.
 */
import { link } from "@stripe/link-integrations-better-auth";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { setSessionCookie } from "better-auth/cookies";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { account, db, session, user, verification } from "@db";
import { applicationOrigin } from "@shared/environment/origin";
import { env } from "@shared/environment";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { claimWebGrant } from "@db/services/web-grants";
import {
  holdConfirmedSession,
  holdForConfirmation,
} from "@db/services/confirmations";

/** Long enough to fill in a form or finish an OAuth round trip, and it does not extend itself. */
const webSessionSeconds = 30 * 60;

let authPromise: ReturnType<typeof initializeAuth> | undefined;

export function getAuth() {
  authPromise ??= initializeAuthWithRetry();
  return authPromise;
}

async function initializeAuthWithRetry() {
  try {
    return await initializeAuth();
  } catch (error) {
    authPromise = undefined;
    throw error;
  }
}

/**
 * Spends a link and opens a session for whoever it was minted for. The route that serves requests
 * in `app/api/auth` lets only the wallet's callback through, so nothing from outside calls this
 * but the grant route, and it has no answer that says why a link did not open.
 */
function webGrantSessions() {
  return {
    id: "web-grant",
    endpoints: {
      openWebGrant: createAuthEndpoint(
        "/web-grant/open",
        { method: "POST", body: z.object({ token: z.string() }) },
        async (context) => {
          const claimed = await claimWebGrant(
            db,
            context.body.token,
            new Date()
          );
          if (!claimed) throw new APIError("GONE");
          const opened = await context.context.internalAdapter.createSession(
            claimed.userId
          );
          const owner = await context.context.internalAdapter.findUserById(
            claimed.userId
          );
          if (!owner) throw new APIError("GONE");
          await setSessionCookie(context, { session: opened, user: owner });
          // A link can be forwarded, so the session stays shut until the code this browser is
          // shown arrives in the owner's own chat (decision FX15).
          const held = await holdForConfirmation(db, {
            userId: claimed.userId,
            kind: "vault",
            sessionId: opened.id,
            now: Date.now(),
          });
          return context.json({ target: claimed.target, code: held.code });
        }
      ),
    },
  } satisfies BetterAuthPlugin;
}

/**
 * A session for someone who just typed the code their own chat was sent, into the browser that
 * asked for it (FCO1). The account route checks the code first and calls this through `auth.api`
 * on the server; the route in `app/api/auth` serves none of this, so nothing outside can. Whatever
 * session this browser held before goes, so a sign-in always starts a fresh one (FCO4).
 */
function webSignInSessions() {
  return {
    id: "web-sign-in",
    endpoints: {
      openWebSignIn: createAuthEndpoint(
        "/web-sign-in/open",
        {
          method: "POST",
          body: z.object({
            userId: z.string().min(1),
            replacing: z.string().min(1).optional(),
          }),
        },
        async (context) => {
          const owner = await context.context.internalAdapter.findUserById(
            context.body.userId
          );
          if (!owner) throw new APIError("GONE");
          if (context.body.replacing !== undefined) {
            await context.context.internalAdapter.deleteSession(
              context.body.replacing
            );
          }
          const opened = await context.context.internalAdapter.createSession(
            owner.id
          );
          await setSessionCookie(context, { session: opened, user: owner });
          await holdConfirmedSession(db, {
            userId: owner.id,
            sessionId: opened.id,
            now: Date.now(),
          });
          return context.json({ ok: true });
        }
      ),
    },
  } satisfies BetterAuthPlugin;
}

async function initializeAuth() {
  const { betterAuthSecret } = await getInstallationSecrets();
  const { LINK_CLIENT_ID, LINK_CLIENT_SECRET, STRIPE_PUBLISHABLE_KEY } = env;
  return betterAuth({
    // The database layer cannot read the product's name, and no plugin here shows this.
    appName: "Sign-in",
    baseURL: applicationOrigin(),
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { account, session, user, verification },
    }),
    // Nothing here needs to know where someone was when they opened a link.
    advanced: { ipAddress: { disableIpTracking: true } },
    session: { expiresIn: webSessionSeconds, disableSessionRefresh: true },
    disabledPaths: [
      "/change-email",
      "/request-password-reset",
      "/reset-password",
      "/reset-password/:token",
      "/send-verification-email",
      "/sign-in/email",
      "/sign-in/social",
      "/sign-up/email",
      "/verify-email",
      // Wallet disconnection must revoke the Link grant through its plugin.
      "/unlink-account",
    ],
    account: {
      encryptOAuthTokens: true,
      additionalFields: {
        issuer: {
          type: "string",
          required: true,
          input: false,
          defaultValue: "better-auth",
        },
      },
      accountLinking: {
        trustedProviders: ["link"],
        allowDifferentEmails: true,
        // An account comes from a person's channel, and no wallet is what holds it open.
        allowUnlinkingAll: true,
      },
    },
    databaseHooks: {
      account: {
        create: {
          before: async (value) => {
            if (value.providerId === "link") {
              const [existing] = await db
                .select({ id: account.id })
                .from(account)
                .where(
                  and(
                    eq(account.userId, value.userId),
                    eq(account.providerId, "link")
                  )
                )
                .limit(1);
              // Reauthorization updates the same account. Replacing it requires
              // disconnecting first so the previous grant is revoked.
              if (existing) return false;
            }
            return { data: { ...value, issuer: value.providerId } };
          },
        },
      },
    },
    plugins: [
      webGrantSessions(),
      webSignInSessions(),
      ...(LINK_CLIENT_ID && LINK_CLIENT_SECRET && STRIPE_PUBLISHABLE_KEY
        ? [
            link({
              clientId: LINK_CLIENT_ID,
              clientSecret: LINK_CLIENT_SECRET,
              publishableKey: STRIPE_PUBLISHABLE_KEY,
            }),
          ]
        : []),
    ],
    secret: betterAuthSecret,
  });
}
