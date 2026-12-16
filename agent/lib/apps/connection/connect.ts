/**
 * Connecting one of a person's other apps through the connection service behind the `apps` port
 * (plan section 1.4, the apps round, CMCMPCONN1 onward). The same shape as our own connectors
 * (decision FX15): a link sent only to its owner, an inert page a link preview can fetch, one
 * press that spends it, and an account held, usable by nothing, until the code its last page
 * shows arrives in the owner's own chat. A forwarded link therefore attaches nothing.
 *
 * - An app signed in at its vendor: the press deletes any account they already had there (and
 *   waits for the service to answer), asks the service for a sign-in, holds the account it names
 *   under a first-party, HttpOnly cookie on this browser, and sends the browser on. The service
 *   sends it back to `/connect/apps/verify` with one `session_uri`; only the browser holding the
 *   cookie can finish, under the attempt owner's own id, and the account must be the one held.
 * - An app connected with a key: its fields, as the service asks for them, are typed on our own
 *   page behind our own TLS, passed once to the service, which holds them, and never kept, shown
 *   or logged here.
 *
 * To a person the app is named, never the service in the middle (rulings CMB4 and
 * CMB6): the page says only that the sign-in is run by "the service I use to connect apps".
 */
import { randomBytes } from "node:crypto";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { appCatalogue, appConnections as rules } from "@config/settings";
import { brandName } from "@core/brand/mark";
import { arrowSvg, worldShortPage } from "@core/brand/page";
import { ownEntry } from "@core/control-plane/decide";
import type {
  AppAction,
  AppEntry,
  AppKeyField,
  AppCatalogPort,
} from "@core/ports/apps";
import { slotFromControlPlane } from "@core/control-plane/registry/slot-text";
import { PortError } from "@core/ports/common";
import { connectorProviders } from "@core/ports/connector";
import type { ConnectorProvider } from "@core/ports/connector";
import { maskedChatOf } from "@core/rights/copy";
import { errorTagOf } from "@core/telemetry/sanitize";
import type { ChannelId } from "@core/control-plane/types";
import {
  freshLinkMessage,
  lastStepLine,
  opensInsideChat,
} from "@core/turn/connect-step";
import { inAppBrowserOf } from "@core/turn/in-app-browser";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  activateAppAccount,
  appAttemptOwner,
  appRowsOf,
  createAppAttempt,
  extendHold,
  holdAppAccount,
  markAppsDeleting,
  newestAppAttemptOf,
  noteShownAs,
  spendAppAttempt,
  takeHeldByCookie,
} from "@db/services/app-connections";
import {
  confirmMinutes,
  holdForConfirmation,
  shownCode,
} from "@db/services/confirmations";
import type { HeldRow } from "@db/services/confirmations";
import { chatOfUser } from "@db/services/messaging";
import {
  publicConnectOrigin,
  publicKeyOrigin,
} from "@shared/environment/origin";
import {
  pressCookieHeader,
  pressCookieOf,
} from "@agent/lib/connected/browser-cookie";
import { inAppPage } from "@agent/lib/connected/in-app-page";
import { codeButtonFor, sendCodeLink } from "@agent/lib/messaging/code-button";
import { auditLater, logFailure } from "@agent/lib/messaging/trace";
import { deleteAtService } from "./disconnect";
import { mayBeNotYet, notYetWith } from "./not-yet";
import { appsOfferedHere } from "./offer";
import { appOwnerRefOf } from "./owner";

/** The cookie that ties a sign-in at the vendor to the browser that pressed the link. */
const appCookieName = "app_connect";

/** How much of a name from the catalogue or the vendor a page or a line shows. */
const nameCap = 80;

const copy = () => controlPlane.copy.connect;
const appCopy = () => controlPlane.copy.connect.apps;

interface Person {
  readonly userId: string;
  readonly market: string;
  readonly subjectHash: string;
}

/**
 * A sign-in that could not finish answers 424, never 502: the edge in front of the app replaces a
 * 502 with its own "bad gateway" page, so the person would never see ours (FIXAPPS2).
 */
const failedStatus = 424;

const ctlOf = (market: string, correlationHash?: string, ms = 10_000) => ({
  market,
  signal: AbortSignal.timeout(ms),
  correlationHash,
});

/** The market's gated port, for anything a person starts: a refused market reaches nothing. */
const portOf = (market: string): AppCatalogPort =>
  productionComposition.stackFor(market).apps;

/** A name from outside, cut to what a line can carry, and never empty. */
const shortName = (name: string | undefined, app: string) => {
  const trimmed = (name ?? "").replaceAll(/\s+/gu, " ").trim();
  return trimmed === "" ? app : trimmed.slice(0, nameCap);
};

/**
 * The catalogue's entry for one app, from the port's own snapshot, asked as the person it is for:
 * at `internal` the gate lets in only a listed subject (FIXAPPS1), so a call naming nobody is
 * refused there and the app's name fell back to its id ("outlook", OLK8; "notion", the acceptance
 * run's 35, the y4 fold-in, decision SXSF-14).
 */
async function entryOf(
  market: string,
  app: string,
  subjectHash?: string | null
) {
  const all = await Promise.resolve()
    .then(() =>
      portOf(market).listApps(ctlOf(market, subjectHash ?? undefined))
    )
    .catch(() => []);
  return all.find((entry) => entry.app === app);
}

/** The app's own name, for a page or a line: never the service's. */
export async function appNameOf(
  market: string,
  app: string,
  subjectHash?: string | null
) {
  return shortName((await entryOf(market, app, subjectHash))?.name, app);
}

/**
 * What this app's connection here cannot do yet (OLK17), from what the catalogue offers here,
 * asked as the person it is for: the reviewed words for a stand-in whose main use is withheld, or
 * nothing. A catalogue that cannot be read offers nothing, so the words are said (fails closed).
 */
export async function notYetThrough(
  market: string,
  app: string,
  subjectHash?: string | null
) {
  return notYetWith(app, await actionsOfferedFor(market, app, subjectHash));
}

/**
 * What the catalogue offers this app here, asked as the person it is for: nothing for an app with
 * no reviewed list of what it may not do yet, which is never read, or where it cannot be read.
 */
async function actionsOfferedFor(
  market: string,
  app: string,
  subjectHash?: string | null
): Promise<readonly AppAction[]> {
  if (!mayBeNotYet(app)) return [];
  return Promise.resolve()
    .then(() =>
      portOf(market).actionsOf({ app }, ctlOf(market, subjectHash ?? undefined))
    )
    .catch((): readonly AppAction[] => []);
}

// What is offered ----------------------------------------------------------------------------

/**
 * The apps this person may be offered here: the catalogue as the gated port serves it, under
 * the offer rules (CMB10). A market whose gate refuses the port offers nothing.
 */
export async function appsOfferedTo(person: Person) {
  const ctl = ctlOf(person.market, person.subjectHash, 5000);
  // A refused market, a port that is not there, or a service that does not answer: nothing.
  const catalogue = await Promise.resolve()
    .then(() => portOf(person.market).listApps(ctl))
    .catch((): readonly AppEntry[] => []);
  if (catalogue.length === 0) return [];
  const { plane } = await productionComposition.source.effective();
  const status = ownEntry(plane.markets, person.market)?.status;
  const stack = productionComposition.stackFor(person.market);
  const own = new Map<string, boolean>(
    await Promise.all(
      connectorProviders.map(async (provider): Promise<[string, boolean]> => [
        provider,
        await stack.connectable(provider, ctl).catch(() => false),
      ])
    )
  );
  return appsOfferedHere({
    catalogue,
    rules: {
      offered: appCatalogue.offered,
      offeredAtInternal: appCatalogue.offeredAtInternal,
      ownAppsWhileUnavailableAt: rules.ownAppsWhileUnavailableAt,
      neverOffered: rules.neverOffered,
    },
    status,
    // Not one of our connectors at all: never "unavailable", so never let through by this rule.
    ownConnectable: (provider) => own.get(provider) ?? true,
    // CMX5: the shared one-tap app only where calls may run on it (the gate's own rule, CMB1a).
    ways: {
      keyPage: publicKeyOrigin() !== undefined,
      sharedApps:
        (status === "internal"
          ? appCatalogue.retention.byStatus.internal
          : appCatalogue.retention.byStatus.otherwise) === "founders-test",
    },
  });
}

/** How an app is connected here: the catalogue's first way. */
const kindOf = (entry: AppEntry) => entry.connect[0];

/**
 * These offered apps, each with only the ways of connecting it that the service has set up and
 * enabled now, in the offer's order (decision SXSF-13), as the person they are offered to, under the
 * market's policy: what a link would be made for. The link itself, app-find's "how it connects",
 * the account page's More apps and connect-account's stand-ins all read this, so none says a way a
 * press would not take (step F's cold check: app-find said Notion connects "in one tap" where its
 * link was the key page, and an app with no way at all was listed until minting said "not
 * offered"). One answer from the service for them all. An app with no way left has `connect`
 * empty; an answer that could not be read keeps the offer's own ways, as before this check, and a
 * press then says plainly that it did not connect.
 */
export async function withReadyWays(
  person: Person,
  entries: readonly AppEntry[]
): Promise<readonly AppEntry[]> {
  if (entries.length === 0) return [];
  const answer = await Promise.resolve()
    .then(() =>
      // Within the offer's own read's time, since a model's tool and a page wait on it.
      portOf(person.market).connectWays(
        { apps: entries.map(({ app }) => app) },
        ctlOf(person.market, person.subjectHash, 5000)
      )
    )
    .catch((cause: unknown) => {
      logFailure("app ways", cause);
      return undefined;
    });
  if (answer === undefined) return entries;
  const ready = new Map(answer.map(({ app, ways }) => [app, ways]));
  return entries.map((entry) => {
    const ways = ready.get(entry.app) ?? [];
    return {
      ...entry,
      connect: entry.connect.filter((way) => ways.includes(way)),
    };
  });
}

/** Where a link for this way of connecting opens: a key page only behind our own TLS (IV3). */
const originOfKind = (connectKind: string | undefined) =>
  connectKind === "key" ? publicKeyOrigin() : publicConnectOrigin();

/** Where a link for this kind of app opens. */
const originFor = (entry: AppEntry) => originOfKind(kindOf(entry));

/** The address an app's link opens on, as its page rebuilds it for a Copy button (OIB1). */
function appLinkAddressOf(connectKind: string, token: string) {
  const origin = originOfKind(connectKind);
  return origin === undefined
    ? undefined
    : `${origin}/connect/apps/link/${token}`;
}

/**
 * Whether a link for this app, as offered here, can be made and has an address it can open on: an
 * app left with no way of connecting it (`withReadyWays`) has none.
 */
export function linkOpensHere(entry: AppEntry) {
  return kindOf(entry) !== undefined && originFor(entry) !== undefined;
}

/**
 * One link that connects one app, for its owner alone: only for an app offered to them here, and
 * only where the address it opens on exists. Nothing is made at the service until it is pressed.
 */
export async function mintAppLink(
  person: Person,
  app: string
): Promise<
  | {
      readonly ok: true;
      readonly url: string;
      readonly minutes: number;
      readonly entry: AppEntry;
      /** Its code page will show the button that sends the code from their chat (CK12). */
      readonly button: boolean;
      /** What its connection here cannot do yet, for its link to say (OLK17). */
      readonly notYet?: string | undefined;
    }
  | { readonly ok: false; readonly reason: "not_offered" | "no_address" }
> {
  const offered = (await appsOfferedTo(person)).find((one) => one.app === app);
  if (offered === undefined) return { ok: false, reason: "not_offered" };
  // Only a way set up and enabled at the service, in the offer's order (decision SXSF-13): a link
  // for a sign-in nobody enabled opened a page whose press then failed. None at all: not offered.
  const [entry] = await withReadyWays(person, [offered]);
  const connectKind = entry === undefined ? undefined : kindOf(entry);
  if (entry === undefined || connectKind === undefined) {
    return { ok: false, reason: "not_offered" };
  }
  const origin = originFor(entry);
  if (origin === undefined) return { ok: false, reason: "no_address" };
  const { token, minutes } = await createAppAttempt({
    userId: person.userId,
    subjectHash: person.subjectHash,
    market: person.market,
    app: entry.app,
    connectKind,
    now: Date.now(),
    minutes: rules.linkMinutes,
  });
  return {
    ok: true,
    url: `${origin}/connect/apps/link/${token}`,
    minutes,
    entry,
    button: await codeButtonFor(person.userId),
    notYet: await notYetThrough(person.market, entry.app, person.subjectHash),
  };
}

/**
 * What the chat is sent with the link: where it goes, how long it lasts, what it lets me do, and
 * who runs the page it opens, as the app's name and "the service I use to connect apps" (CMB4).
 */
export function appLinkText(input: {
  readonly entry: AppEntry;
  readonly url: string;
  readonly minutes: number;
  /** Its code page will show the button that sends the code from their chat (CK1, CK12). */
  readonly button: boolean;
  /** The chat it goes to, for what to tap where links open inside it (OIB4). */
  readonly channel?: ChannelId | undefined;
  /** What its connection here cannot do yet (OLK17): said, never "I'll read it" alone. */
  readonly notYet?: string | undefined;
}) {
  const words = appCopy();
  const name = shortName(input.entry.name, input.entry.app);
  const sent = fillName(
    controlPlane,
    input.notYet === undefined ? words.sent : words.sentNotYet
  )
    .replaceAll("{{app}}", name)
    .replaceAll("{{url}}", input.url)
    .replaceAll("{{minutes}}", String(input.minutes))
    .replaceAll("{{what}}", input.notYet ?? "");
  const service =
    kindOf(input.entry) === "key" ? words.keyService : words.service;
  const lastStep = lastStepLine(copy(), {
    button: input.button,
    byKey: kindOf(input.entry) === "key",
    insideChat: opensInsideChat(input.channel) ? name : undefined,
  });
  return `${sent}\n${lastStep}\n${service}`;
}

/**
 * A fresh link for an app, for "it's not working" or "send the link again" while a link of theirs
 * for it is open or just ended (decision OIB3): minted as `mintAppLink` mints any, for the person
 * their newest link for it was made for, only where it is still offered and its address exists,
 * and said in the turn's one message with the tip. Undefined otherwise (fails closed).
 */
export async function freshAppLink(input: {
  readonly userId: string;
  readonly app: string;
  readonly channel: ChannelId;
}) {
  const newest = await newestAppAttemptOf(input.userId, input.app);
  if (newest === undefined) return undefined;
  const minted = await mintAppLink(
    {
      userId: newest.userId,
      market: newest.market,
      subjectHash: newest.subjectHash,
    },
    input.app
  );
  if (!minted.ok) return undefined;
  const byKey = kindOf(minted.entry) === "key";
  return freshLinkMessage(copy(), {
    name: shortName(minted.entry.name, minted.entry.app),
    url: minted.url,
    minutes: minted.minutes,
    button: minted.button,
    byKey,
    insideChat: opensInsideChat(input.channel),
    service: byKey ? appCopy().keyService : appCopy().service,
  });
}

// Pages --------------------------------------------------------------------------------------

const noStore = {
  "cache-control": "no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
};

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** A field name the service asks for, as it may appear in a form: anything else is refused. */
const fieldNamePattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;

function page(
  heading: string,
  paragraphs: readonly string[],
  options: {
    readonly button?: string;
    readonly status?: number;
    readonly link?: { readonly href: string; readonly label: string };
    readonly keyForm?: {
      readonly action: string;
      readonly fields: readonly AppKeyField[];
      readonly button: string;
    };
    readonly headers?: Readonly<Record<string, string>>;
  } = {}
) {
  const fields = (options.keyForm?.fields ?? [])
    .map((field) => {
      const id = `f_${field.name}`;
      const type = field.secret ? "password" : "text";
      return `<p><label for="${escaped(id)}">${escaped(shortName(field.label, field.name))}</label><br><input id="${escaped(id)}" name="${escaped(field.name)}" type="${type}"${field.required ? " required" : ""} maxlength="2000" autocomplete="off" autocapitalize="off" spellcheck="false"></p>`;
    })
    .join("");
  const form = options.keyForm
    ? `<form method="post" action="${escaped(options.keyForm.action)}">${fields}<button type="submit">${escaped(options.keyForm.button)}</button></form>`
    : options.button
      ? `<form method="post"><button type="submit">${escaped(options.button)}</button></form>`
      : options.link
        ? `<p><a class="button" href="${escaped(options.link.href)}">${escaped(options.link.label)}${arrowSvg}</a></p>`
        : "";
  const body = paragraphs.map((text) => `<p>${escaped(text)}</p>`).join("");
  return new Response(
    worldShortPage({
      title: heading,
      heading,
      body: `${body}${form}`,
      productName: brandName(controlPlane),
    }),
    {
      status: options.status ?? 200,
      headers: {
        ...noStore,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https:; base-uri 'none'",
        ...options.headers,
      },
    }
  );
}

const gone = (status = 410, headers?: Record<string, string>) =>
  page(
    fillName(controlPlane, controlPlane.copy.webLink.goneHeading),
    [fillName(controlPlane, controlPlane.copy.webLink.goneBody)],
    { status, headers }
  );

/** "That didn't connect, and nothing was kept", with the app's own name. */
const failed = (
  name: string,
  status: number,
  headers?: Record<string, string>
) =>
  page(
    appCopy().heading.replaceAll("{{app}}", name),
    [fillName(controlPlane, copy().failed).replaceAll("{{provider}}", name)],
    { status, headers }
  );

/** Sent with the browser to the vendor, back with it to the verifier, and nowhere else. */
function cookieHeader(value: string, maxAgeSeconds: number) {
  return pressCookieHeader({
    name: appCookieName,
    value,
    path: "/connect/apps",
    maxAgeSeconds,
  });
}

const cookieOf = (request: Request) => pressCookieOf(request, appCookieName);

/** The last page: the code for their own chat, the account if the app named one, the warning. */
async function codePage(input: {
  readonly userId: string;
  readonly code: string;
  readonly name: string;
  readonly shownAs: string | undefined;
  readonly headers?: Record<string, string>;
}) {
  const chat = await chatOfUser(db, input.userId).catch(() => undefined);
  const fill = (words: string) =>
    fillName(controlPlane, words)
      .replaceAll("{{provider}}", input.name)
      .replaceAll("{{chat}}", chat ? maskedChatOf(chat) : "yours")
      .replaceAll("{{code}}", shownCode(input.code))
      .replaceAll("{{minutes}}", String(confirmMinutes))
      .replaceAll("{{account}}", shortName(input.shownAs, ""));
  return page(
    fill(copy().confirmHeading),
    [
      fill(copy().confirmBody),
      ...(input.shownAs === undefined ? [] : [fill(copy().confirmAccount)]),
      fill(copy().confirmWarning),
    ],
    {
      link: await sendCodeLink(chat?.channel, input.code, chat?.market),
      headers: input.headers,
    }
  );
}

// Routes -------------------------------------------------------------------------------------

/**
 * A browser inside another app, for an app signed in at its vendor: the one step to open the link
 * in Chrome or Safari, with nothing started and nothing spent (OIB1). Undefined for a real browser
 * or a key app, whose page is our own form.
 */
function inAppStep(
  input: { readonly connectKind: string; readonly name: string },
  token: string,
  userAgent: string | null | undefined
) {
  const platform = inAppBrowserOf(userAgent);
  if (platform === undefined || input.connectKind === "key") return undefined;
  return inAppPage({
    name: input.name,
    address: appLinkAddressOf(input.connectKind, token),
    platform,
  });
}

/**
 * `GET /connect/apps/link/:token`: says whose chat the link connects to and which app, and spends
 * nothing, since a link preview fetches it too. A key app's page is its form. In a browser inside
 * another app, an app signed in at its vendor shows the step to open it in a real one (OIB1).
 */
export async function showAppLink(token: string, userAgent?: string | null) {
  const owner = await appAttemptOwner(token, new Date()).catch(() => undefined);
  const chat = owner
    ? await chatOfUser(db, owner.userId).catch(() => undefined)
    : undefined;
  if (!owner || !chat) return gone();
  const words = appCopy();
  const name = await appNameOf(owner.market, owner.app, owner.subjectHash);
  const inApp = inAppStep(
    { connectKind: owner.connectKind, name },
    token,
    userAgent
  );
  if (inApp !== undefined) return inApp;
  const fill = (text: string) =>
    fillName(controlPlane, text)
      .replaceAll("{{app}}", name)
      .replaceAll("{{chat}}", maskedChatOf(chat));
  if (owner.connectKind === "key") {
    const fields = await Promise.resolve()
      .then(() =>
        portOf(owner.market).keyFields(
          { app: owner.app },
          ctlOf(owner.market, owner.subjectHash)
        )
      )
      .catch(() => undefined);
    // No field list, or one this page cannot carry safely: nothing is offered to type into.
    if (
      fields === undefined ||
      fields.length === 0 ||
      fields.some((field) => !fieldNamePattern.test(field.name))
    ) {
      return failed(name, 503);
    }
    // Where an app that connects by key alone makes one, in its own words (SXSF-15).
    const where = new Map<string, string>(Object.entries(words.keyWhere)).get(
      owner.app
    );
    const whereLine =
      where === undefined
        ? []
        : [fill(words.keyWhereLead).replaceAll("{{where}}", where)];
    return page(
      fill(words.heading),
      [fill(words.keyBody), ...whereLine, words.keyService],
      {
        keyForm: {
          action: `/connect/apps/key/${encodeURIComponent(token)}`,
          fields,
          button: fill(words.keyButton),
        },
      }
    );
  }
  return page(fill(words.heading), [fill(words.body), words.service], {
    button: fill(words.button),
  });
}

/**
 * Before a new sign-in starts, any account they already have at that app goes, and the service
 * must have answered (the review's reconnect finding): a revoke after the new grant could take
 * the new one back too at some vendors. If it did not answer, nothing new starts.
 */
async function clearBeforeConnect(userId: string, app: string) {
  const rows = await markAppsDeleting({ userId, app, now: new Date() });
  const results = await Promise.all(rows.map((row) => deleteAtService(row)));
  return results.every((result) => result.gone);
}

/**
 * `POST /connect/apps/link/:token`, for an app signed in at its vendor: opens the link (again,
 * within its time, until a sign-in on it comes back, OIB2), clears any account already there, asks
 * the service for a sign-in, holds the account it names under a cookie on this browser, and sends
 * the browser on. From a browser inside another app it starts nothing and opens nothing (OIB1).
 */
export async function openAppLink(token: string, userAgent?: string | null) {
  const now = new Date();
  if (inAppBrowserOf(userAgent) !== undefined) {
    const owner = await appAttemptOwner(token, now).catch(() => undefined);
    if (!owner) return gone();
    const inApp = inAppStep(
      {
        connectKind: owner.connectKind,
        name: await appNameOf(owner.market, owner.app, owner.subjectHash),
      },
      token,
      userAgent
    );
    if (inApp !== undefined) return inApp;
  }
  const opened = await spendAppAttempt(token, now).catch((cause: unknown) => {
    logFailure("app link", cause);
    return undefined;
  });
  if (!opened) return gone();
  const name = await appNameOf(opened.market, opened.app, opened.subjectHash);
  // A key app's link is spent by its form alone, never by a bare press.
  if (opened.connectKind === "key") return failed(name, 410);
  try {
    if (!(await clearBeforeConnect(opened.userId, opened.app))) {
      return failed(name, 503);
    }
    const ownerRef = appOwnerRefOf(opened.userId);
    const started = await portOf(opened.market).startConnect(
      { owner: ownerRef, app: opened.app },
      ctlOf(opened.market, opened.subjectHash)
    );
    // Only a secure address of the service's goes in a redirect from us.
    if (new URL(started.url).protocol !== "https:") {
      throw new PortError(
        "apps.unavailable",
        "The sign-in address is not https."
      );
    }
    const cookie = randomBytes(32).toString("base64url");
    const windowMs = (rules.linkMinutes + confirmMinutes) * 60_000;
    // Held from the moment the service made it: if nobody comes back, the sweep deletes it.
    await holdAppAccount({
      userId: opened.userId,
      ownerRef,
      subjectHash: opened.subjectHash,
      market: opened.market,
      app: opened.app,
      connectKind: opened.connectKind,
      accountId: started.accountId,
      cookie,
      holdUntil: new Date(now.getTime() + windowMs),
    });
    return new Response(null, {
      status: 303,
      headers: {
        ...noStore,
        location: started.url,
        "set-cookie": cookieHeader(cookie, windowMs / 1000),
      },
    });
  } catch (cause) {
    console.error(`[apps] could not start: ${errorTagOf(cause)}`);
    return failed(name, 503);
  }
}

/** The fields a key form sent, only those the service asked for, from the body alone. */
async function keyFieldsOf(request: Request, asked: readonly AppKeyField[]) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) return undefined;
  const body = await request.text().catch(() => "");
  if (body.length > 16_384) return undefined;
  const form = new URLSearchParams(body);
  const fields: Record<string, string> = {};
  for (const field of asked) {
    if (!fieldNamePattern.test(field.name)) return undefined;
    const value = form.get(field.name)?.trim() ?? "";
    if (value.length > 2000) return undefined;
    if (value === "") {
      if (field.required) return undefined;
    } else {
      fields[field.name] = value;
    }
  }
  return fields;
}

/**
 * `POST /connect/apps/key/:token` (behind our own TLS only): the key's fields go once to the
 * service, which holds them; the account is held for the code from the owner's chat.
 */
export async function acceptAppKey(request: Request, token: string) {
  const owner = await appAttemptOwner(token, new Date()).catch(() => undefined);
  if (owner?.connectKind !== "key") return gone();
  const name = await appNameOf(owner.market, owner.app, owner.subjectHash);
  const asked = await Promise.resolve()
    .then(() =>
      portOf(owner.market).keyFields(
        { app: owner.app },
        ctlOf(owner.market, owner.subjectHash)
      )
    )
    .catch(() => undefined);
  const fields = asked ? await keyFieldsOf(request, asked) : undefined;
  if (fields === undefined) return failed(name, 400);
  const now = new Date();
  const opened = await spendAppAttempt(token, now).catch(() => undefined);
  if (!opened) return gone();
  try {
    if (!(await clearBeforeConnect(opened.userId, opened.app))) {
      return failed(name, 503);
    }
    const ownerRef = appOwnerRefOf(opened.userId);
    const made = await portOf(opened.market).connectWithKey(
      { owner: ownerRef, app: opened.app, fields },
      ctlOf(opened.market, opened.subjectHash)
    );
    const id = await holdAppAccount({
      userId: opened.userId,
      ownerRef,
      subjectHash: opened.subjectHash,
      market: opened.market,
      app: opened.app,
      connectKind: "key",
      accountId: made.accountId,
      holdUntil: new Date(now.getTime() + confirmMinutes * 60_000),
    });
    const held = await holdForConfirmation(db, {
      id,
      userId: opened.userId,
      kind: "app",
      provider: opened.app,
      market: opened.market,
      subjectHash: opened.subjectHash,
      now: now.getTime(),
    });
    return await codePage({
      userId: opened.userId,
      code: held.code,
      name,
      shownAs: undefined,
    });
  } catch (cause) {
    // Never the key, nor anything the form sent: only the error's tag.
    console.error(`[apps] could not take a key: ${errorTagOf(cause)}`);
    if (cause instanceof PortError && cause.code === "apps.reconnect") {
      return page(
        appCopy().heading.replaceAll("{{app}}", name),
        [
          fillName(controlPlane, copy().keyRefused).replaceAll(
            "{{provider}}",
            name
          ),
        ],
        { status: 401 }
      );
    }
    return failed(name, failedStatus);
  }
}

/**
 * `GET /connect/apps/verify?session_uri=…`: the service's return. Only the browser holding the
 * cookie of a sign-in still held can finish it, under that attempt's own owner id, and only if
 * the account the service finished is the one it named at the start. The cookie is cleared on
 * every answer. Whatever goes wrong, the held account is deleted at the service.
 */
export async function verifyAppReturn(request: Request) {
  const clear = { "set-cookie": cookieHeader("", 0) };
  const sessionUri = new URL(request.url).searchParams.get("session_uri") ?? "";
  const cookie = cookieOf(request);
  const now = new Date();
  const row =
    cookie === undefined || sessionUri === "" || sessionUri.length > 2048
      ? undefined
      : await takeHeldByCookie(cookie, now).catch(() => undefined);
  const owner = row?.userId;
  if (row === undefined || owner === undefined || owner === null) {
    // No cookie, someone else's, or one past its time: nothing is finished or activated. A held
    // account it may have named stays unusable, and the sweep deletes it once its time is up.
    return gone(410, clear);
  }
  const userId = owner;
  const name = await appNameOf(row.market, row.app, row.subjectHash);
  // As the person who started it: a gate that opens only to listed people refuses a call that
  // names nobody, and the sign-in then fails for the very person it was for (FIXAPPS1).
  const ctl = ctlOf(row.market, row.subjectHash ?? undefined);
  try {
    const done = await portOf(row.market).completeConnect(
      { owner: row.ownerRef, sessionUri },
      ctl
    );
    if (done.accountId !== row.accountId || done.app !== row.app) {
      // Not the account this browser started: neither is kept.
      await deleteAtService(
        { ...row, accountId: done.accountId, app: done.app },
        {
          keepRow: true,
        }
      );
      throw new PortError("apps.owner_mismatch", "Another account came back.");
    }
    const held = await holdForConfirmation(db, {
      id: row.id,
      userId,
      kind: "app",
      provider: row.app,
      market: row.market,
      subjectHash: row.subjectHash ?? undefined,
      now: now.getTime(),
    });
    await extendHold(row.id, new Date(now.getTime() + confirmMinutes * 60_000));
    const shownAs = await portOf(row.market)
      .shownAs(
        { owner: row.ownerRef, accountId: row.accountId, app: row.app },
        ctl
      )
      .catch(() => undefined);
    if (shownAs !== undefined) {
      await noteShownAs(row.id, shortName(shownAs, "")).catch(
        (cause: unknown) => {
          logFailure("app shown as", cause);
        }
      );
    }
    return await codePage({
      userId,
      code: held.code,
      name,
      shownAs,
      headers: clear,
    });
  } catch (cause) {
    console.error(`[apps] could not finish: ${errorTagOf(cause)}`);
    await markAppsDeleting({ userId, app: row.app, now }).catch(() => []);
    await deleteAtService(row).catch(() => undefined);
    return failed(name, failedStatus, clear);
  }
}

// The code from the chat ---------------------------------------------------------------------

/**
 * The apps the connection service holds that our own tools read through its relay, by the provider
 * they read as (OLK2): what those reads keep here is filed under that provider, as our own grant's
 * is, so it goes as that provider's does, and a watch parked on that provider's lapse wakes when
 * the app is connected again (OLK28).
 */
export const readThroughRelay: ReadonlyMap<string, ConnectorProvider> = new Map(
  [["outlook", "microsoft"]]
);

/**
 * A code from the owner's own chat confirmed a held app (`answerLinkCode`, kind `app`): the
 * account becomes theirs to use, on the ledger, and the waiting turn runs again.
 *
 * One our own tools read through the relay (Outlook) comes back with the provider it is read as
 * (`wakes`), and `answerLinkCode` wakes the watches parked while it needed connecting again, each
 * looked at at once from where it left off (OLK28), with the waker a grant of ours coming back
 * uses (`releaseConfirmedGrant`, AE60): an answer that landed meanwhile is told then. The sweep is
 * never loaded from here: the root agent imports this file through the connect desk, and eve
 * bundles the root agent into one module, which loading the sweep from here split in two (SXR34).
 */
export async function answerAppCode(row: HeldRow, now: Date) {
  const activated = await activateAppAccount({
    id: row.id,
    userId: row.userId,
    now,
  }).catch((cause: unknown) => {
    logFailure("app activate", cause);
    return undefined;
  });
  if (!activated) return { said: fillName(controlPlane, copy().failed) };
  const subject = row.subjectHash ?? activated.subjectHash;
  const name = await appNameOf(activated.market, activated.app, subject);
  // A stand-in whose main use the catalogue withholds says so, never "I'll read it" alone (OLK17):
  // the control plane's words for it, made slot text where they are read, before any other use
  // (the registry release's second merge with v0.33.20, PRG311).
  const notYet = notYetWith(
    activated.app,
    await actionsOfferedFor(activated.market, activated.app, subject)
  );
  const notYetSlot =
    notYet === undefined ? undefined : slotFromControlPlane(notYet);
  auditLater({
    type: "apps.connected",
    actor: { kind: "user" },
    subject: row.subjectHash ?? activated.subjectHash ?? undefined,
    market: activated.market,
    target: { kind: "app", id: activated.app },
    reasonCode: activated.connectKind.replaceAll("-", "_"),
  });
  return {
    said: fillName(
      controlPlane,
      notYet === undefined ? appCopy().confirmed : appCopy().confirmedNotYet
    )
      .replaceAll("{{app}}", name)
      // A copy, so nothing that takes it can touch the words the slot holds (PRG168).
      .replaceAll(
        "{{what}}",
        notYet === undefined ? "" : structuredClone(notYet)
      ),
    // The turn that waited runs again on `note/resume.*`'s words (decision PRG163): an Outlook the
    // connection service holds by its own tools' names (OLK8), any other app by the catalogue's
    // tools, with what nothing here can do through it yet where the catalogue withholds its main
    // use (OLK17), as the control plane's copy says it (the registry release's merge, PRG297).
    resume: {
      kind: "app" as const,
      app: name,
      outlook: activated.app === "outlook",
      notYet: notYetSlot,
    },
    // Nothing after the activation throws (each read above catches its own failure), so every
    // app made theirs comes back with this.
    wakes: readThroughRelay.get(activated.app),
  };
}

// The web account ----------------------------------------------------------------------------

/** One row of "More apps" on `/account`. */
export interface MoreAppRow {
  readonly app: string;
  readonly name: string;
  readonly byKey: boolean;
  /** `none` is offered to connect; the rest are theirs, in that state. */
  readonly state: "none" | "held" | "active" | "reconnect";
}

/**
 * "More apps" on `/account`: every app offered to them here that a link can be made for now and
 * can open, and every app of theirs in use or waiting, so they can always disconnect what they
 * connected, offered or not. Nothing at all where the gate refuses the port.
 */
export async function moreAppsOf(
  person: Person
): Promise<readonly MoreAppRow[]> {
  const [offered, rows] = await Promise.all([
    appsOfferedTo(person),
    appRowsOf(person.userId).catch(() => []),
  ]);
  const theirs = new Map(
    rows
      .filter((row) => row.state !== "deleting")
      .map((row) => [row.app, row] as const)
  );
  // Each as its link would be made now (SXSF-13; step F's cold check): "Add a key" or "Connect" by
  // the way a press takes, and no Connect for an app the service has no way set up for.
  const ready = await withReadyWays(
    person,
    offered.filter((entry) => !theirs.has(entry.app))
  );
  const offeredRows = ready
    .filter((entry) => linkOpensHere(entry))
    .map((entry): MoreAppRow => ({
      app: entry.app,
      name: shortName(entry.name, entry.app),
      byKey: kindOf(entry) === "key",
      state: "none",
    }));
  const names = new Map(offered.map((entry) => [entry.app, entry.name]));
  const theirRows = await Promise.all(
    [...theirs.values()].map(async (row): Promise<MoreAppRow> => ({
      app: row.app,
      name: shortName(
        names.get(row.app) ??
          (await entryOf(row.market, row.app, person.subjectHash))?.name,
        row.app
      ),
      byKey: row.connectKind === "key",
      state:
        row.state === "held" || row.state === "reconnect"
          ? row.state
          : "active",
    }))
  );
  return [...theirRows, ...offeredRows];
}
