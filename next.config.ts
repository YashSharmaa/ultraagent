import type { NextConfig } from "next";
import { withEve } from "eve/next";
import { processEnvironment } from "./shared/environment/process.ts";
import { dropSharedWiring } from "./shared/environment/layers.ts";

/**
 * The image optimizer's route (`/_next/image`) is off (decision RAP9): no page sends a picture
 * through it (the one `next/image`, the mascot, is `unoptimized` itself), and left on it let anyone
 * make the server re-encode pictures. Off, the route answers 404.
 */
const nextConfig: NextConfig = { images: { unoptimized: true } };

// `withEve` starts the agent server as a child, which inherits this.
processEnvironment().EVE_TELEMETRY_DISABLED ??= "1";

// Next.js has read this checkout's `.env.local` by now, past the layered preload: outside the bot,
// that is the shared file, so the bot's own wiring comes back out before anything here or the
// agent server child reads it (F3Y8). Names only are compared, and nothing is printed.
dropSharedWiring(process.cwd(), processEnvironment());

const eveConfig = withEve(nextConfig);

/**
 * `withEve` only forwards Eve's own protocol routes. Provider webhooks and the record the web
 * app asks for are authored routes, so they go to the same place, wherever `withEve` decided
 * that is. With the agent on its own address it mounts it under a private path, for a proxy to
 * take off again, and a deployment here talks to the server directly, so that comes off now.
 */
export default async function config(
  phase: string,
  context: { readonly defaultConfig: NextConfig }
): Promise<NextConfig> {
  // Importing the app reads these and building it uses none of them, so a clean clone can build
  // with nothing set. What a server runs on comes from its own environment when it starts.
  if (phase === "phase-production-build") {
    processEnvironment().DATABASE_URL ??=
      "postgresql://build:build@127.0.0.1:9/build";
    processEnvironment().BETTER_AUTH_URL ??= "https://build.invalid";
    processEnvironment().BETTER_AUTH_SECRET ??=
      "not-a-secret-only-for-importing-at-build";
    processEnvironment().SECRET_ENCRYPTION_KEY ??=
      Buffer.alloc(32).toString("base64");
  }
  // Route types need only the routes, and `withEve` would start the agent for them, which takes a
  // database. So a clean tree can check itself with nothing set up.
  if (process.argv.includes("typegen")) return nextConfig;
  const resolved = await eveConfig(phase, context);
  const { rewrites } = resolved;
  if (!rewrites) return resolved;
  return {
    ...resolved,
    async rewrites() {
      const sections = await rewrites();
      if (Array.isArray(sections)) return sections;
      const beforeFiles = (sections.beforeFiles ?? []).map((rule) =>
        Object.assign(rule, {
          destination: rule.destination.replace("/_eve_internal/eve/", "/"),
        })
      );
      const eve = beforeFiles.find((rule) => rule.source === "/eve/v1/:path+");
      if (!eve) return { ...sections, beforeFiles };
      return {
        ...sections,
        beforeFiles: [
          ...beforeFiles,
          {
            source: "/webhooks/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/webhooks/:path*"
            ),
          },
          // Where a person's export link and their deletion receipt land.
          {
            source: "/rights/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/rights/:path*"
            ),
          },
          // A connect link, and the one address Google sends anyone back to.
          {
            source: "/connect/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/connect/:path*"
            ),
          },
          // A file or a page made for someone, in `agent/channels/files.ts`.
          {
            source: "/files/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/files/:path*"
            ),
          },
          // The live view's page and its open step, in `agent/channels/live.ts`. Its socket is
          // not rewritten here: in development the page's socket goes to this same origin, which
          // Next does not upgrade, so a phone test points at the agent's own port (plan 3.19).
          {
            source: "/live/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/live/:path*"
            ),
          },
          // The memory page opened inside Telegram, and its confirm step, in
          // `agent/channels/app-open.ts`, where Telegram's signed opening is checked (PR5).
          {
            source: "/app-open/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/app-open/:path*"
            ),
          },
          // The Mini App and its screens, in `agent/channels/app.ts` (9D, AP1).
          {
            source: "/app",
            destination: eve.destination.replace("/eve/v1/:path+", "/app"),
          },
          {
            source: "/app/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/app/:path*"
            ),
          },
          // The web account: signing in with a code sent to one's chat, the welcome and the
          // account page, in `agent/channels/account.ts` (the face round, FCO1).
          {
            source: "/account",
            destination: eve.destination.replace("/eve/v1/:path+", "/account"),
          },
          {
            source: "/account/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/account/:path*"
            ),
          },
          // A UPI payment handed to the person's own app, in `agent/channels/pay.ts` (FN6).
          {
            source: "/pay/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/pay/:path*"
            ),
          },
          // The sign-up page's routes, in `agent/channels/portal.ts` (decision FI1).
          {
            source: "/portal/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/portal/:path*"
            ),
          },
          // Discovery for other agents and MCP clients, in `agent/channels/discovery.ts` (P2).
          {
            source: "/.well-known/agent-card.json",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/.well-known/agent-card.json"
            ),
          },
          {
            source: "/.well-known/jwks.json",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/.well-known/jwks.json"
            ),
          },
          // Web Bot Auth's key directory (P7).
          {
            source: "/.well-known/http-message-signatures-directory",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/.well-known/http-message-signatures-directory"
            ),
          },
          // Our client's document, and our MCP server's sign-in (P3, `agent/channels/oauth.ts`).
          {
            source: "/oauth/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/oauth/:path*"
            ),
          },
          {
            source: "/.well-known/oauth-authorization-server",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/.well-known/oauth-authorization-server"
            ),
          },
          // A2A's per-person addresses (P4, `agent/channels/a2a.ts`).
          {
            source: "/a2a/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/a2a/:path*"
            ),
          },
          // Our MCP server (P3, `agent/channels/mcp-server.ts`).
          {
            source: "/mcp",
            destination: eve.destination.replace("/eve/v1/:path+", "/mcp"),
          },
          {
            source: "/.well-known/oauth-protected-resource/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/.well-known/oauth-protected-resource/:path*"
            ),
          },
          // What `/trust` and `/ops` ask the agent, in `agent/channels/public-record.ts`.
          {
            source: "/record/:path*",
            destination: eve.destination.replace(
              "/eve/v1/:path+",
              "/record/:path*"
            ),
          },
        ],
      };
    },
  };
}
