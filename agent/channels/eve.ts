import { eveChannel } from "eve/channels/eve";
import {
  ForbiddenError,
  localDev,
  routeAuth,
  UnauthenticatedError,
} from "eve/channels/auth";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { getAuthSession } from "@db/services/auth/session";
import { takeRequestSlot } from "@db/services/request-windows";
import { isSessionOwned } from "@db/services/sessions";
import {
  accessScopeForUser,
  type AccessScope,
} from "@shared/identity/access-scope";
import {
  holdsOperatorBearer,
  operatorToken,
} from "@shared/identity/operator-access";
import { sourceOf } from "@shared/identity/request-source";
import {
  finalizeScheduledReportDelivery,
  releaseScheduledReportDelivery,
  scheduledReportFromSession,
} from "@agent/lib/schedules/report-lifecycle";

/**
 * The framework's own HTTP channel. Nobody talks to the agent here: people text it, and a session
 * reached this way would hold what they wrote. So the only caller it takes on a deployment is the
 * operator's token, for the one route that shows what is running and names no session. Nothing
 * here opens a conversation, because reading one takes break-glass, on the ledger. An operator is
 * also on no list in `agent/lib/mode.ts`, so a model given one would get no tools. Everything else
 * this channel serves is for an evaluation on a development server, on this machine.
 */
const authenticateLocalDev = localDev();

const operatorRoutes: ReadonlySet<string> = new Set(["/eve/v1/info"]);

/** A token anyone can try, with its own limit, as the same token has at `/record/adapters`. */
const bearerLimit = {
  door: "eve_channel",
  windowMs: 15 * 60 * 1000,
  perSource: 60,
  perEveryone: 120,
} as const;

async function authenticateOperator(request: Request) {
  const authorization = request.headers.get("authorization");
  if (authorization === null || !operatorToken()) return null;
  if (!operatorRoutes.has(new URL(request.url).pathname)) return null;
  const allowed = await takeRequestSlot(db, {
    ...bearerLimit,
    source: sourceOf(request, bearerLimit.door),
    now: Date.now(),
  });
  if (!allowed) throw new ForbiddenError({ message: "Too many tries." });
  const { ledger } = productionComposition;
  if (!holdsOperatorBearer(authorization)) {
    await ledger.require({
      type: "operator.signin_failed",
      actor: { kind: "operator" },
      reasonCode: "ops.eve_channel",
    });
    return null;
  }
  await ledger.require({
    type: "operator.audit_read",
    actor: { kind: "operator" },
    reasonCode: "ops.eve_channel",
  });
  return {
    attributes: {},
    authenticator: "operator",
    principalId: "operator",
    principalType: "service" as const,
  };
}

async function authenticateLocalEvaluation(request: Request) {
  const local = await authenticateLocalDev(request);
  if (!local) return null;

  const scope = accessScopeForUser("better-auth:browser-benchmark");
  await requireOwnedRouteSubject(scope, request);

  return {
    ...local,
    attributes: {
      ...local.attributes,
      conversationChannel: "eve",
      phoneNumber: "+15555550100",
      workspaceId: scope.workspaceId,
    },
    principalId: scope.userId,
    principalType: "user" as const,
  };
}

function refuse(): never {
  throw new UnauthenticatedError({
    code: "authentication_required",
    message: "Not available.",
  });
}

const authenticate: Parameters<typeof routeAuth>[1] = [
  authenticateOperator,
  authenticateLocalEvaluation,
  refuse,
];

/**
 * An OAuth return lands here, in the browser that started it. That browser has the session its
 * one-time link opened, and it may finish only what belongs to that person.
 */
const authenticateCallback: Parameters<typeof routeAuth>[1] = [
  async (request) => {
    const session = await getAuthSession(request.headers);
    if (!session) return null;
    const scope = accessScopeForUser(`better-auth:${session.user.id}`);
    await requireOwnedRouteSubject(scope, request);
    return {
      attributes: { workspaceId: scope.workspaceId },
      authenticator: "web-link",
      principalId: scope.userId,
      principalType: "user",
    };
  },
  authenticateLocalEvaluation,
  refuse,
];

const channel = eveChannel({
  auth: authenticate,
  events: {
    // A report reaches them as the reply itself, so words in a reply mean it arrived.
    async "content.completed"(event, ctx) {
      const { kind, phase, value, interrupted } = event.data;
      if (kind !== "text" || phase !== "reply" || interrupted) return;
      const words = z.string().trim().min(1).safeParse(value);
      if (words.success) await finalizeScheduledReportDelivery(ctx);
    },
    async "turn.settled"(event, ctx) {
      switch (event.data.outcome) {
        case "completed":
          if (scheduledReportFromSession(ctx)) {
            await finalizeScheduledReportDelivery(ctx, "suppressed");
          }
          return;
        case "cancelled":
          await releaseScheduledReportDelivery(
            ctx,
            "Scheduled result reporting was cancelled."
          );
          return;
        case "failed":
          await releaseScheduledReportDelivery(
            ctx,
            event.data.error?.message ?? "The scheduled report turn failed."
          );
          return;
        default:
          return;
      }
    },
    async "session.ended"(_event, ctx) {
      if (scheduledReportFromSession(ctx)) {
        await finalizeScheduledReportDelivery(ctx, "suppressed");
      }
    },
  },
});

// Eve callback handlers authenticate their capability tokens internally. Apply
// this app's ownership policy at the public route boundary.
const ownedCallbackRoutes = new Set([
  "/eve/v1/connections/:name/callback/:attemptId/:token",
  "/eve/v1/connections/:name/callback/:token",
  "/eve/v1/callback/:token",
]);

export default {
  ...channel,
  // oxlint-disable-next-line oxc/no-map-spread -- Keep Eve's original route definitions intact when adding the app authorization boundary.
  routes: channel.routes.map((route) => {
    if (
      route.transport === "websocket" ||
      !ownedCallbackRoutes.has(route.path)
    ) {
      return route;
    }
    return {
      ...route,
      async handler(request, context) {
        const principal = await routeAuth(request, authenticateCallback);
        if (principal instanceof Response) return principal;
        return route.handler(request, context);
      },
    };
  }),
} satisfies typeof channel;

// Routes without a session subject. Every other eve route must name a session
// this caller owns, either in the path or inside a hook token.
const subjectFreeRoutes = new Set([
  "/eve/v1/health",
  "/eve/v1/info",
  "/eve/v1/session",
]);

async function requireOwnedRouteSubject(scope: AccessScope, request: Request) {
  const { pathname } = new URL(request.url);
  if (subjectFreeRoutes.has(pathname)) return;
  const sessionId = sessionIdFromPath(pathname);
  if (!sessionId || !(await waitForSessionOwnership(scope, sessionId))) {
    throw new ForbiddenError({ message: "Session not found." });
  }
}

export function sessionIdFromPath(pathname: string) {
  const session = /^\/eve\/v1\/session\/([^/]+)/.exec(pathname)?.[1];
  if (session) return decodePathSegment(session);
  const hookToken =
    /^\/eve\/v1\/(?:callback|connections\/[^/]+\/callback(?:\/[^/]+)?)\/([^/]+)$/.exec(
      pathname
    )?.[1];
  const token = hookToken ? decodePathSegment(hookToken) : undefined;
  return token ? sessionIdFromHookToken(token) : undefined;
}

// Current inbox tokens wrap `eve:session:<id>:inbox` in `eve:inbox:v1:`.
// Earlier session, turn-control, and authorization token formats remain valid.
function sessionIdFromHookToken(token: string) {
  const inboxPrefix = "eve:inbox:v1:";
  const subject = token.startsWith(inboxPrefix)
    ? token.slice(inboxPrefix.length)
    : token;
  return (
    /^eve:session:([^:]+):inbox$/.exec(subject)?.[1] ??
    /^([^:]+):turn-control:\d+(?::(?:cancel|inbox))?$/.exec(subject)?.[1] ??
    /^([^:]+):auth$/.exec(subject)?.[1]
  );
}

function decodePathSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

async function waitForSessionOwnership(scope: AccessScope, sessionId: string) {
  /* oxlint-disable eslint/no-await-in-loop -- Ownership visibility is checked by a bounded sequential retry loop. */
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await isSessionOwned(scope, sessionId)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return false;
}
