import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@db/services/auth";

/**
 * The one address a browser needs from Better Auth: where the wallet's OAuth comes back to. The
 * rest of what it can serve stays out of reach, whatever session someone holds, and everything
 * this deployment asks of it goes through `auth.api` on the server.
 */
const servedPaths: ReadonlySet<string> = new Set(["/api/auth/callback/link"]);

async function loadHandlers() {
  return toNextJsHandler(await getAuth());
}

let handlersPromise: ReturnType<typeof loadHandlers> | undefined;

function getHandlers() {
  handlersPromise ??= loadHandlersWithRetry();
  return handlersPromise;
}

async function loadHandlersWithRetry() {
  try {
    return await loadHandlers();
  } catch (error) {
    handlersPromise = undefined;
    throw error;
  }
}

const served = (request: Request) =>
  servedPaths.has(new URL(request.url).pathname);

export async function GET(request: Request) {
  if (!served(request)) return new Response(null, { status: 404 });
  return (await getHandlers()).GET(request);
}

export async function POST(request: Request) {
  if (!served(request)) return new Response(null, { status: 404 });
  return (await getHandlers()).POST(request);
}
