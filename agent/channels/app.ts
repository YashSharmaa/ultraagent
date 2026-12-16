/**
 * The Mini App (wave 9, 9D; decisions AP1 to AP12): a richer view of what chat already does, served
 * by the agent's own server, because only the channel adapter holds the bot's token that checks
 * Telegram's signed opening, and the web app may not import an adapter.
 *
 * - `GET /app` and `GET /app/o/:token`: the page, from the chat's menu button and from a one-time
 *   link. Inert: it reads nothing and spends nothing, says nothing about a token, and HEAD is the
 *   same with no body.
 * - `POST /app/session`: Telegram's signed opening (and a link's token, when it came from one), or
 *   a link's token alone, from our own page only. It opens a session of 30 minutes, or one that
 *   waits for its code from the owner's own chat (`agent/lib/app/session.ts`).
 * - `POST /app/session/check`: whether that code has come back.
 * - `POST /app/finish-connect`: the bot's own app opened from a connect page's button with its
 *   code, Telegram's signed opening finishing that connection in their chat, in a market whose
 *   app is on, as for every way in (decisions SXSY4-3 and SXSY4-6,
 *   `agent/lib/app/finish-connect.ts`).
 * - `POST /app/api/read` and `POST /app/api/do`: each screen and each change, with the session in
 *   a header and never a cookie, JSON both ways, `no-store`.
 * - `POST /internal/app/sweep`: every chat's menu button put right, for a host with no schedule
 *   runner and for a test that cannot wait. It needs this server's own secret.
 *
 * Nothing here logs an address, a token, a code, Telegram's opening or anything the page posts, and
 * a view of one's own page is not written to the ledger (CX37).
 */
import { defineChannel, GET, HEAD, POST } from "eve/channels";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { productionComposition } from "@compose/production";
import { appTokenPattern, pageEditSchema } from "@core/app/model";
import { connectorProviders } from "@core/ports/connector";
import { frameOrigin } from "@core/pages/script";
import { db } from "@db";
import { closeAppSessions, readAppSession } from "@db/services/app";
import { longestPageEntry } from "@db/services/memory-page";
import { publicOrigin } from "@shared/environment/origin";
import { errorTagOf } from "@core/telemetry/sanitize";
import { holdsInternalSecret } from "@agent/lib/internal-secret";
import { finishConnectFromApp } from "@agent/lib/app/finish-connect";
import type { TurnSender } from "@agent/lib/messaging/inbound";
import { personTurn, sendThrough } from "@agent/lib/registry/eve-words";
import {
  closeTraceWithoutTurn,
  logFailure,
  newTraceId,
  withTrace,
} from "@agent/lib/messaging/trace";
import {
  changeMemory,
  connectLink,
  controlFromApp,
  deleteEverythingFromApp,
  deleteImportedFromApp,
  disconnectFromApp,
  editPage,
  exportFromApp,
  keepLessFromApp,
  versionOf,
} from "@agent/lib/app/actions";
import { answerApproval } from "@agent/lib/app/approvals";
import type { AppRoute } from "@agent/lib/app/approvals";
import { sweepMenuButtons } from "@agent/lib/app/menu";
import {
  openFromLink,
  openFromTelegram,
  planeNow,
  sessionOf,
} from "@agent/lib/app/session";
import type { AppPerson } from "@agent/lib/app/session";
import { appPage } from "@agent/lib/app/shell";
import {
  activityView,
  approvalsView,
  boardView,
  connectView,
  helpView,
  homeView,
  liveOf,
  memoryView,
  pagesView,
  pageView,
  privacyView,
} from "@agent/lib/app/views";
import telegram from "./telegram";

const sessionBody = 8 * 1024;
const apiBody = 64 * 1024;
const sessionHeader = "x-app-session";

const privateHeaders = {
  "cache-control": "no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex",
  "x-content-type-options": "nosniff",
};

/** What `Response.json` takes: each screen's own answer, typed where it is made. */
type JsonBody = Parameters<typeof Response.json>[0];

function json(body: JsonBody, status = 200) {
  return Response.json(body, { status, headers: privateHeaders });
}

/** Where Telegram's own apps may frame this page from, asked of the adapter that knows (PR3). */
async function frameAncestors() {
  const plane = await planeNow();
  for (const [market, config] of Object.entries(plane.markets)) {
    if (config.channels.telegram?.enabled !== true) continue;
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The first market that answers is enough.
      const origins = await productionComposition
        .stackFor(market, { asDeployment: true })
        .channel.appFrameOrigins?.("telegram", {
          market,
          signal: AbortSignal.timeout(2000),
        });
      if (origins) return origins.filter((origin) => frameOrigin.test(origin));
    } catch {
      // Not this market.
    }
  }
  return [];
}

async function servePage(token: string | undefined, head: boolean) {
  const plane = await planeNow();
  const frames = await frameAncestors();
  // Not one of ours: the same page, so nothing says whether a token was ever good.
  const link =
    token === undefined
      ? undefined
      : appTokenPattern.test(token)
        ? token
        : "0".repeat(43);
  const { html, policy } = appPage({
    plane,
    link,
    frames,
    frame: frames[0],
  });
  return new Response(head ? null : html, {
    headers: {
      ...privateHeaders,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": policy,
    },
  });
}

/**
 * Only the app's own page posts here, from this deployment's public address: a form or a script
 * on any other site is refused, and with no such address there is no app to post from.
 */
function fromOurPage(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;
  const ours = publicOrigin();
  if (ours === undefined) return false;
  const origin = request.headers.get("origin");
  if (origin === null) return request.headers.get("sec-fetch-site") !== "none";
  return origin === ours;
}

/** The body as the schema reads it, or undefined for one too big, not JSON, or not that. */
async function bodyAs<Schema extends z.ZodType>(
  request: Request,
  most: number,
  schema: Schema
) {
  const text = await request.text();
  if (text.length > most) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const sessionSchema = z.strictObject({
  initData: z.string().min(1).max(4096).optional(),
  link: z.string().regex(appTokenPattern).optional(),
});

async function openSession(request: Request) {
  if (!fromOurPage(request)) return json({ ok: false, code: "refused" }, 403);
  const parsed = await bodyAs(request, sessionBody, sessionSchema);
  if (!parsed) return json({ ok: false, code: "malformed" }, 400);
  const now = Date.now();
  const { initData, link } = parsed;
  const outcome =
    initData !== undefined
      ? await openFromTelegram({ initData, linkToken: link, now })
      : link !== undefined
        ? await openFromLink({ linkToken: link, now })
        : ({ ok: false, code: "malformed" } as const);
  if (outcome.ok === false) return json(outcome, 403);
  return json(outcome);
}

type RouteContext = Parameters<Parameters<typeof POST>[1]>[1];

/** A turn in a Telegram chat of ours, started with no webhook in hand (as a sweep starts one). */
function telegramSender(to: RouteContext["to"]) {
  return (conversationId: string): TurnSender => {
    let restart = false;
    return {
      send: async (text, options) => {
        // Their words and the turn's notes through the registry's door, on the ledger for their
        // conversation first (PRG257; the merge with v0.33.20, PRG297).
        const ledger = { conversationId };
        await sendThrough(
          to,
          telegram,
          { conversationId, restart },
          await personTurn(text, options.context, ledger),
          {
            auth: options.auth,
            idempotencyKey: options.idempotencyKey,
            title: options.title,
          }
        );
      },
      restart: () => {
        restart = true;
        return Promise.resolve();
      },
    };
  };
}

const finishSchema = z.strictObject({
  initData: z.string().min(1).max(4096),
});

/**
 * The bot's own app opened with a code from a connect page (SXSY4-3): Telegram's signed opening
 * finishes what the code was shown for, from our own page only, and the code's turn runs beside
 * the answer. Refused with a code, never with why in anyone's words.
 */
async function finishConnect(
  request: Request,
  route: Pick<RouteContext, "to" | "waitUntil">
) {
  if (!fromOurPage(request)) return json({ ok: false, code: "refused" }, 403);
  const parsed = await bodyAs(request, sessionBody, finishSchema);
  if (!parsed) return json({ ok: false, code: "malformed" }, 400);
  const trace = { traceId: newTraceId() };
  const startedAt = Date.now();
  const outcome = await withTrace(trace, () =>
    finishConnectFromApp({
      initData: parsed.initData,
      now: startedAt,
      sender: telegramSender(route.to),
    })
  );
  if (!outcome.ok) return json(outcome, 403);
  const { work } = outcome;
  if (work !== undefined) {
    const attributes = { channel: "telegram", stage: "app_finish" };
    route.waitUntil(
      withTrace(trace, async () => {
        try {
          await work();
          closeTraceWithoutTurn({ startedAt, attributes });
        } catch (cause) {
          logFailure("app finish", cause);
          closeTraceWithoutTurn({
            startedAt,
            outcome: "failed",
            errorTag: errorTagOf(cause),
            attributes,
          });
        }
      })
    );
  }
  return json({ ok: true });
}

async function checkSession(request: Request) {
  if (!fromOurPage(request)) return json({ ok: false }, 403);
  const token = request.headers.get(sessionHeader) ?? "";
  const found = await readAppSession(db, token, new Date());
  if (!found) return json({ ok: false }, 410);
  if (!found.confirmed) return json({ ok: false }, 202);
  return json({ ok: true, opening: found.row.opening ?? undefined });
}

/** The session a call carries, or the answer that turns it away. */
async function personOf(request: Request) {
  if (!fromOurPage(request)) return { refused: json({ ok: false }, 403) };
  const check = await sessionOf(
    request.headers.get(sessionHeader) ?? "",
    Date.now()
  );
  if (!check.ok) {
    return { refused: json({ ok: false, code: check.code }, 401) };
  }
  return { person: check.person };
}

const readSchema = z.strictObject({
  view: z.enum([
    "home",
    "approvals",
    "board",
    "live",
    "pages",
    "page",
    "memory",
    "connect",
    "privacy",
    "activity",
    "help",
  ]),
  item: z.string().max(64).optional(),
});

async function read(
  person: AppPerson,
  route: AppRoute,
  input: z.infer<typeof readSchema>
) {
  const plane = await planeNow();
  switch (input.view) {
    case "home":
      return json(await homeView(person, route, plane));
    case "approvals":
      return json(await approvalsView(person, route, plane));
    case "board":
      return json(await boardView(person));
    case "live":
      return json(await liveOf(person, plane));
    case "pages":
      return json(await pagesView(person));
    case "page": {
      const id = formats.uuid().safeParse(input.item);
      const page = id.success
        ? await pageView(person, plane, id.data, versionOf)
        : undefined;
      return page === undefined ? json({ ok: false }, 404) : json(page);
    }
    case "memory":
      return json(await memoryView(person));
    case "connect":
      return json(await connectView(person, plane));
    case "privacy":
      return json(await privacyView(person, plane));
    case "activity":
      return json(await activityView(person));
    default:
      return json(await helpView(person, plane));
  }
}

const providerSchema = z.enum(connectorProviders);
/** Their own name for an account at a provider (9E, WA3): a few letters, digits and dashes. */
const accountSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,23}$/u);

const doSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("answer"),
    ref: z.string().min(2).max(80),
    option: z.string().min(1).max(200),
    digest: z.string().min(1).max(100),
  }),
  z.strictObject({
    action: z.literal("errand"),
    id: z.string().min(1).max(64),
    errand: z.enum(["pause", "resume", "cancel", "keep_going"]),
  }),
  z.strictObject({
    action: z.literal("page"),
    id: formats.uuid(),
    version: z.string().min(1).max(64),
    edits: z.array(pageEditSchema).max(160),
  }),
  z.strictObject({
    action: z.literal("memory"),
    intent: z.enum(["save", "delete"]),
    document: z.string().min(1).max(200),
    index: z.number().int().min(0),
    text: z.string().trim().min(1).max(longestPageEntry).optional(),
  }),
  z.strictObject({
    action: z.literal("connect"),
    provider: providerSchema,
    account: accountSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("disconnect"),
    provider: providerSchema,
    account: accountSchema.optional(),
  }),
  z.strictObject({ action: z.literal("imported"), provider: providerSchema }),
  z.strictObject({ action: z.literal("export") }),
  z.strictObject({
    action: z.literal("deleteEverything"),
    typed: z.string().max(100),
  }),
  z.strictObject({
    action: z.literal("keepLess"),
    kind: z.enum([
      "voice_drop",
      "voice_keep",
      "voice_delete",
      "incognito_on",
      "incognito_off",
    ]),
  }),
  z.strictObject({ action: z.literal("close") }),
]);

async function act(
  person: AppPerson,
  route: AppRoute,
  token: string,
  input: z.infer<typeof doSchema>
) {
  const plane = await planeNow();
  switch (input.action) {
    case "answer":
      return json({
        outcome: await answerApproval(person, route, plane, input),
      });
    case "errand":
      return json(
        await controlFromApp(person, route, plane, {
          id: input.id,
          action: input.errand,
        })
      );
    case "page":
      return json(await editPage(person, input));
    case "memory": {
      if (input.intent === "save" && input.text === undefined) {
        return json({ done: "unchanged" });
      }
      const done = await changeMemory(
        person,
        input.intent === "delete"
          ? {
              intent: "delete",
              document: input.document,
              index: input.index,
            }
          : {
              intent: "save",
              document: input.document,
              index: input.index,
              text: input.text ?? "",
            }
      );
      return json({ done });
    }
    case "connect":
      return json(await connectLink(person, input.provider, input.account));
    case "disconnect":
      return json(
        await disconnectFromApp(person, input.provider, input.account)
      );
    case "imported":
      return json(await deleteImportedFromApp(person, input.provider));
    case "export":
      return json(await exportFromApp(person));
    case "deleteEverything":
      return json(await deleteEverythingFromApp(person, plane, input.typed));
    case "keepLess":
      return json(await keepLessFromApp(person, route, plane, input.kind));
    default:
      await closeAppSessions(db, { userId: person.userId, token });
      return json({ ok: true });
  }
}

function unavailable() {
  return new Response(null, { status: 503, headers: privateHeaders });
}

export default defineChannel({
  routes: [
    GET("/app", async () =>
      servePage(undefined, false).catch((cause: unknown) => {
        logFailure("app page", cause);
        return unavailable();
      })
    ),
    HEAD("/app", async () =>
      servePage(undefined, true).catch((cause: unknown) => {
        logFailure("app page", cause);
        return unavailable();
      })
    ),
    GET("/app/o/:token", async (_request, { params }) =>
      servePage(params.token ?? "", false).catch((cause: unknown) => {
        logFailure("app page", cause);
        return unavailable();
      })
    ),
    HEAD("/app/o/:token", async (_request, { params }) =>
      servePage(params.token ?? "", true).catch((cause: unknown) => {
        logFailure("app page", cause);
        return unavailable();
      })
    ),
    POST("/app/session", async (request) =>
      openSession(request).catch((cause: unknown) => {
        logFailure("app session", cause);
        return unavailable();
      })
    ),
    POST("/app/session/check", async (request) =>
      checkSession(request).catch((cause: unknown) => {
        logFailure("app session", cause);
        return unavailable();
      })
    ),
    POST("/app/finish-connect", async (request, { to, waitUntil }) =>
      finishConnect(request, { to, waitUntil }).catch((cause: unknown) => {
        logFailure("app finish", cause);
        return unavailable();
      })
    ),
    POST("/app/api/read", async (request, { attachSession, to }) => {
      try {
        const found = await personOf(request);
        if (found.refused) return found.refused;
        const parsed = await bodyAs(request, apiBody, readSchema);
        if (!parsed) return json({ ok: false }, 400);
        return await read(found.person, { attachSession, to }, parsed);
      } catch (cause) {
        logFailure("app read", cause);
        return unavailable();
      }
    }),
    POST("/app/api/do", async (request, { attachSession, to }) => {
      try {
        const found = await personOf(request);
        if (found.refused) return found.refused;
        const parsed = await bodyAs(request, apiBody, doSchema);
        if (!parsed) return json({ ok: false }, 400);
        return await act(
          found.person,
          { attachSession, to },
          request.headers.get(sessionHeader) ?? "",
          parsed
        );
      } catch (cause) {
        logFailure("app do", cause);
        return unavailable();
      }
    }),
    POST("/internal/app/sweep", async (request) => {
      if (!holdsInternalSecret(request)) {
        return new Response(null, { status: 401 });
      }
      try {
        return Response.json(await sweepMenuButtons());
      } catch (cause) {
        logFailure("app menu", cause);
        return unavailable();
      }
    }),
  ],
});
