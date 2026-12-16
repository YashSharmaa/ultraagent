/**
 * The sign-up page's routes (design 6.2, scoped by critic 8.7; decision FI1). The pages in `app/`
 * call these on the same origin, since only this side may reach the composition. `prepare` mints
 * the visit's tags and stores nothing, and hands over no way into a chat; `markets` is the public
 * state per country, so the page gates before the hop and gives nothing away; `view` reads that
 * gate for one person as they type, the number read here (TV1); `invite` reads an invite and
 * spends nothing, because link previews fetch every link.
 *
 * Since the founder's word of 2026-11-26 the page asks the mobile number alone (SMS1, superseding
 * OBW1's name and email). Where a code by text is on for the number's market, `code` sends six digits
 * to it, after the page's own gate and the pumping guard (SMS5), and `verify` takes them back: the
 * right code proves the number, and only then, in the order `/waitlist/join` uses so a held or
 * denied number leaves nothing, either keeps a fresh visit whose single-use chat link carries that
 * proof to the chat that opens it first, where the market is open to them, or puts the proved number
 * on the waitlist, sealed, with an email only if they gave one (OBW2). Where no code can be sent,
 * `code` says so and the page goes on by `start` as before (SMS4): the number alone, then the visit
 * and its links, which the chat's own share-number button proves. `status` tells the page when the
 * message has arrived. No route opens a session or sets a cookie. The code's text is the one
 * anonymous request that reaches a vendor (critic A2 as SMS5 amends it), and only behind the gate,
 * the guard and the limits of `signUpCode` in `config/settings.ts`.
 */
import { createHash } from "node:crypto";
import { defineChannel, GET, POST } from "eve/channels";
import { z } from "zod";
import { openDoor } from "@compose/door";
import { ledgerKeyring, productionComposition } from "@compose/production";
import {
  homeMarketOf,
  inviteCapOf,
  isInviteCode,
  ownMarketTakesTesters,
  seatHolds,
  takesTesters,
} from "@core/beta/invite";
import { arrowSvg, worldShortPage } from "@core/brand/page";
import { declineModeOf, waitlistAnswer } from "@core/compliance/blocks";
import { marketStanding } from "@core/compliance/ladder";
import type { LadderWorld } from "@core/compliance/ladder";
import { ownEntry } from "@core/control-plane/decide";
import {
  marketForCountry,
  resolveMarketForPhone,
} from "@core/control-plane/market-resolution";
import type { ControlPlane } from "@core/control-plane/types";
import { portalCopySchema } from "@core/portal/copy";
import { codeMayGoTo, typedCodeOf } from "@core/portal/code";
import type { SmsCodeSent } from "@core/ports/sms-code";
import { emailOf, signUpGaps } from "@core/portal/form";
import { offersWaitlist, pageStateOf, publicStateOf } from "@core/portal/gate";
import type { InviteCheck } from "@core/portal/gate";
import {
  callNameOf,
  canonicalZone,
  deviceOf,
  inAppBrowser,
  languageTags,
  portalDevices,
} from "@core/portal/infer";
import { readTypedNumber } from "@core/portal/number";
import { qrPictureOf } from "@core/portal/qr";
import {
  appsOpenIn,
  routeFor,
  smsLink,
  smsQrText,
  telegramStartLink,
} from "@core/portal/routing";
import { portalAnswer, portalTapButtons } from "@core/portal/view";
import type {
  CodeAnswer,
  MarketView,
  PortalAnswer,
  PreparedVisit,
  StartAnswer,
  VerifyAnswer,
  VisitLinks,
} from "@core/portal/view";
import type { PageState } from "@core/portal/gate";
import { signUpCode } from "@config/settings";
import { errorTagOf } from "@core/telemetry/sanitize";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  grantHolds,
  inviteCodeHash,
  inviteCounts,
  inviteForPage,
} from "@db/services/beta";
import { subjectHash as keyedHash } from "@shared/identity/subject-hash";
import {
  portalVisitForTap,
  portalVisitState,
  recordPortalVisit,
  releasePortalWatch,
  setPortalTapConsent,
} from "@db/services/portal";
import {
  checkSignUpCode,
  dropSignUpCode,
  keepProvedNumber,
  noteSignUpCodeReference,
  openSignUpCode,
  pendingSignUpCodeReference,
  signUpCodeWaiting,
} from "@db/services/sign-up-code";
import { takeRequestSlot } from "@db/services/request-windows";
import { consentWordingDigest, joinWaitlist } from "@db/services/waitlist";
import { sourceOf } from "@shared/identity/request-source";
import { publicWebOrigin } from "@shared/environment/origin";
import {
  mintVisit,
  numberHashOf,
  refHashOf,
  startHashOf,
  teamPassHolds,
  verifiedStart,
  watchHashOf,
} from "@agent/lib/messaging/portal";
import { traceMetric } from "@agent/lib/messaging/trace";
import { inviteLinkWouldPlace } from "@agent/lib/account/invites";

const noStore = {
  "cache-control": "no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
};

/** What a portal route answers: its state, or what the page asked for, as JSON. */
type PortalReply =
  | { readonly state: string }
  | PreparedVisit
  | {
      readonly teamPass: boolean;
      readonly markets: Readonly<Record<string, MarketView>>;
    }
  | InviteCheck
  | PortalAnswer
  | StartAnswer
  | CodeAnswer
  | VerifyAnswer
  | Awaited<ReturnType<typeof portalVisitState>>;

function json(body: PortalReply, status = 200) {
  return Response.json(body, { status, headers: noStore });
}

/** Anything here past 4 KB is not a person's form (design 4.7). */
const mostBody = 4096;
const hourMs = 60 * 60 * 1000;

/** Generous for one person, and a script still meets them. Never in front of a proven key. */
const limits = {
  prepare: { windowMs: hourMs, perSource: 120, perEveryone: 6000 },
  start: { windowMs: hourMs, perSource: 30, perEveryone: 600 },
  invite: { windowMs: hourMs, perSource: 40, perEveryone: 1200 },
  // The page asks on load and again as someone types, a few times a minute at most (TV1).
  view: { windowMs: hourMs, perSource: 240, perEveryone: 12_000 },
  // A tap on a way in, a few per visit at most (OBW6).
  tap: { windowMs: hourMs, perSource: 60, perEveryone: 1200 },
  // A code by text, and a code typed back (SMS5): `signUpCode` in config/settings.ts.
  code: signUpCode.limits.source,
  verify: signUpCode.limits.check,
} as const;

async function allowed(request: Request, door: keyof typeof limits) {
  return takeRequestSlot(db, {
    ...limits[door],
    door: `portal_${door}`,
    source: sourceOf(request, `portal_${door}`),
    now: Date.now(),
    // Closed when the count cannot be read: busy, never let through uncounted (cold audit 194).
  }).catch(() => false);
}

/** A browser on our own page, and no other site's form posting here. */
function fromOurPage(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  const ours = publicWebOrigin();
  return (
    ours === undefined ||
    origin === ours ||
    origin === new URL(request.url).origin
  );
}

async function effective() {
  return productionComposition.source.effective();
}

const doorCtl = () => ({
  market: "door",
  signal: AbortSignal.timeout(3000),
});

/** The bot's own link and the iMessage line, read from the open doors and never from a vendor call. */
async function openApps() {
  const [telegram, imessage] = await Promise.all([
    openDoor(productionComposition, "telegram").catch(() => undefined),
    openDoor(productionComposition, "imessage").catch(() => undefined),
  ]);
  const [bot, line] = await Promise.all([
    telegram?.reachLink?.(doorCtl()).catch(() => undefined),
    imessage?.reachLink?.(doorCtl()).catch(() => undefined),
  ]);
  return {
    telegram: bot,
    // A Linq line, as `sms:+1…`, where the deployment names one.
    imessage: line?.startsWith("sms:") === true ? line.slice(4) : undefined,
  };
}

/** The apps a market has on that this deployment can open, Telegram first, as the page lists them. */
function appsOpenHere(
  config: ControlPlane["markets"][string],
  apps: Awaited<ReturnType<typeof openApps>>
) {
  return appsOpenIn(config.channels, {
    telegram: apps.telegram !== undefined && apps.telegram !== "",
    imessage: apps.imessage !== undefined && apps.imessage !== "",
  });
}

/** Whether a market says in its own data policy that nothing it runs on trains (critic L9). */
function promisesNoTraining(plane: ControlPlane, market: string) {
  return ownEntry(plane.markets, market)?.dataPolicy.requireNoTraining === true;
}

/** India's page tap attests the age until its date (critic D6). */
function attestsAge(plane: ControlPlane, market: string, now: number) {
  const until = ownEntry(plane.markets, market)?.age.signupAttestation?.until;
  return until !== undefined && now < Date.parse(`${until}T00:00:00Z`);
}

/** Read again at most once a minute per process, as design 6.2 has it, for each way of asking. */
const viewMs = 60_000;
const views = new Map<
  boolean,
  { readonly at: number; readonly views: Promise<Record<string, MarketView>> }
>();

/** Each country's public state, as the page shows it before the hop. */
function marketsView(teamPass: boolean) {
  const cached = views.get(teamPass);
  if (cached && Date.now() - cached.at < viewMs) return cached.views;
  const fresh = readMarketsView(teamPass);
  views.set(teamPass, { at: Date.now(), views: fresh });
  fresh.catch(() => views.delete(teamPass));
  return fresh;
}

async function readMarketsView(teamPass: boolean) {
  const { plane, signoffs } = await effective();
  const now = Date.now();
  const apps = await openApps();
  const countries = new Set(
    Object.values(plane.markets).flatMap((config) => config.countries)
  );
  const byMarket = new Map<string, MarketView>();
  const result: Record<string, MarketView> = {};
  /* oxlint-disable eslint/no-await-in-loop -- Each market read once, and few stand at beta. */
  for (const country of countries) {
    const market = marketForCountry(plane, country);
    const config =
      market === undefined ? undefined : ownEntry(plane.markets, market);
    if (market === undefined || !config) continue;
    const known = byMarket.get(market);
    if (known) {
      result[country] = known;
      continue;
    }
    const standing = marketStanding({ plane, signoffs, now }, market).status;
    const state = publicStateOf({
      standing,
      declineMode: declineModeOf(config, standing),
      teamPass,
    });
    const capFull =
      standing === "beta"
        ? (
            await inviteCounts(db, {
              market,
              issuedBy: "portal",
              now,
            }).catch(() => ({ taken: 0, takenByThem: 0 }))
          ).taken >= inviteCapOf(plane, market)
        : false;
    const view: MarketView = {
      market,
      state,
      apps: appsOpenHere(config, apps),
      capFull,
      attest: attestsAge(plane, market, now),
      noTraining: promisesNoTraining(plane, market),
      codes: await codesOn(plane, market),
    };
    byMarket.set(market, view);
    result[country] = view;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return result;
}

/**
 * The deployment's own stack for a market, as the page's routes act before anyone is a person: the
 * page's gate has already placed the number, and the stack still decides the feature and the data
 * policy (SMS5). Used for the code by text alone.
 */
function deploymentStack(market: string) {
  return productionComposition.stackFor(market, { asDeployment: true });
}

const codeCtl = (market: string) => ({
  market,
  signal: AbortSignal.timeout(15_000),
});

/**
 * Whether a code by text proves the number here (SMS1, SMS4): the market has `smsSignUp` on and a
 * code sender it may use has its keys. Anything that cannot be read says no, and the page keeps the
 * chat's own proof.
 */
async function codesOn(plane: ControlPlane, market: string) {
  if (ownEntry(plane.markets, market)?.features.smsSignUp !== true) {
    return false;
  }
  try {
    return await deploymentStack(market).available(
      "sms-code",
      codeCtl(market),
      { features: ["smsSignUp"] }
    );
  } catch {
    return false;
  }
}

const startSchema = z.strictObject({
  start: z.string().min(1).max(64),
  watch: z.string().regex(/^[A-Za-z0-9_-]{32}$/u),
  number: z.string().trim().max(20).optional(),
  /** The country the page showed, which a number typed without its `+` is read in (TV1). */
  country: z
    .string()
    .regex(/^[A-Z]{2}$/u)
    .optional(),
  name: z.string().max(80).optional(),
  /** Optional, beside the waitlist's box (SMS1, superseding OBW1), and kept only on the waitlist (OBW2). */
  email: z.string().max(320).optional(),
  /** The waitlist's box above Continue was ticked: its words are what joining agrees to (OBW2). */
  consent: z.boolean().default(false),
  zone: z.string().max(64).optional(),
  languages: z.array(z.string().max(35)).max(8).optional(),
  device: z.enum(portalDevices),
  invite: z.string().max(40).optional(),
  taps: z.number().int().min(0).max(200).optional(),
  msSinceView: z
    .number()
    .int()
    .min(0)
    .max(24 * hourMs)
    .optional(),
  pass: z.string().max(40).optional(),
});

type StartForm = z.infer<typeof startSchema>;

/** The code typed back, beside the same form `code` was sent for (SMS1). */
const verifySchema = startSchema.extend({
  code: z.string().max(16),
});

/** A JSON body of the page's script, read as its schema says, or nothing past 4 KB or not JSON. */
async function readJsonAs<TSchema extends z.ZodType>(
  request: Request,
  schema: TSchema
): Promise<z.infer<TSchema> | undefined> {
  const text = await request.text().catch(() => "");
  if (text.length > mostBody) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A tap on a way into the chat, once `start` has answered the links (OBW6): the visit's two tags and
 * which button. `imessage` is the iPhone's button, under the line that says tapping it is a yes;
 * `messages-mac` and `telegram` are the others, whose taps carry no line of ours.
 */
const tapSchema = z.strictObject({
  start: z.string().min(1).max(64),
  watch: z.string().regex(/^[A-Za-z0-9_-]{32}$/u),
  button: z.enum(portalTapButtons),
});

async function readTap(request: Request) {
  const text = await request.text().catch(() => "");
  if (text.length > mostBody) return undefined;
  try {
    return tapSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/**
 * Whether the visit's page showed the iMessage button, with its consent line, as the way in: the
 * device it named leads with iMessage among the apps this market and deployment open (OBW6), as
 * `portalAnswer` routes it. Anything not known says no.
 */
async function imessageLed(
  plane: ControlPlane,
  visit: { readonly market: string | null; readonly device: string | null }
) {
  if (visit.market === null) return false;
  const device = portalDevices.find((known) => known === visit.device);
  const config = ownEntry(plane.markets, visit.market);
  if (device === undefined || !config) return false;
  const apps = appsOpenHere(config, await openApps());
  return routeFor({ device, apps })?.primary === "imessage";
}

/**
 * What the page asks `view` as someone types (TV1): its touch points, what was typed and the country
 * it shows, the device's own zone and languages, the invite in its address and a team pass. None of
 * it is kept or logged, and a number goes in a body, never an address a log could hold.
 */
const viewSchema = z.strictObject({
  /** `navigator.maxTouchPoints`, which tells an iPad from a Mac (design 1.5). */
  touch: z.number().int().min(0).max(64).default(0),
  number: z.string().max(40).optional(),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/u)
    .optional(),
  zone: z.string().max(64).optional(),
  languages: z.array(z.string().max(35)).max(8).optional(),
  invite: z.string().max(40).optional(),
  pass: z.string().max(40).optional(),
});

/** What the page asked `view`, read as its schema says, or nothing past 4 KB or not JSON. */
async function readView(request: Request) {
  const text = await request.text().catch(() => "");
  if (text.length > mostBody) return undefined;
  try {
    return viewSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/** Every line the page can say, with the product's name in it. */
function portalWordsOf(plane: ControlPlane) {
  return portalCopySchema.parse(
    JSON.parse(fillName(plane, JSON.stringify(plane.copy.portal)))
  );
}

/** A form without script posts its fields as text, read into the same shape. */
function formOf(params: URLSearchParams) {
  return {
    start: params.get("start") ?? "",
    watch: params.get("watch") ?? "",
    number: params.get("number") ?? undefined,
    country: params.get("country") ?? undefined,
    name: params.get("name") ?? undefined,
    email: params.get("email") ?? undefined,
    consent: params.get("consent") === "yes",
    zone: params.get("zone") ?? undefined,
    device: params.get("device") ?? "other",
    invite: params.get("invite") ?? undefined,
  };
}

async function readForm(request: Request) {
  const text = await request.text();
  if (text.length > mostBody) return undefined;
  const type = request.headers.get("content-type") ?? "";
  const parsed = type.includes("application/json")
    ? startSchema.safeParse(JSON.parse(text))
    : startSchema.safeParse(formOf(new URLSearchParams(text)));
  return parsed.success ? parsed.data : undefined;
}

/** The line above the button, as it was on their screen, for the digest kept of it (critic L1). */
function consentLineOf(plane: ControlPlane, market: string, now: number) {
  // With the product's name filled in everywhere, as the page shows it (`pageWords`), so the line
  // "you start a chat with {{name}}" is digested as it was read (F8).
  const copy = portalWordsOf(plane);
  const line = (
    attestsAge(plane, market, now) ? copy.consentAttest : copy.consentPlain
  )
    .replaceAll("{{button}}", copy.openImessage)
    .replaceAll("{{terms}}", copy.termsLabel);
  return [
    line,
    copy.processing,
    promisesNoTraining(plane, market) ? copy.noTraining : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(" ");
}

function digest(words: string) {
  return createHash("sha256").update(words).digest("hex").slice(0, 16);
}

/**
 * Where the typed number puts them, read here as the page's own answer read it (TV1): in full, or
 * in the country it showed. Every device types one since OBW1, so a device's zone no longer stands
 * in for a number on Android (critic D1's way, superseded), and the proven number still decides.
 */
function placeOf(plane: ControlPlane, form: StartForm) {
  const typed = readTypedNumber(form.number, form.country);
  if (typed?.valid !== true) return undefined;
  const place = resolveMarketForPhone(plane, typed.e164);
  return place.outcome === "market"
    ? { market: place.market, country: place.country, e164: typed.e164 }
    : undefined;
}

/** The waitlist box's words with the product's name in, as the page shows them (OBW2). */
function waitlistConsentOf(plane: ControlPlane) {
  return portalWordsOf(plane).waitlistConsent;
}

/**
 * The ways into the chat for one visit, minted from its own start tag and reference: Telegram's
 * start link, the iMessage line's texts, and the computer's codes for them (TV2). Only `start`
 * calls this, once the form is whole and the market open to them (OBW1).
 */
function visitLinksOf(
  plane: ControlPlane,
  apps: Awaited<ReturnType<typeof openApps>>,
  visit: { readonly start: string; readonly ref: string }
): VisitLinks {
  const first = fillName(plane, plane.copy.portal.firstMessage).replaceAll(
    "{{ref}}",
    visit.ref
  );
  const telegram = apps.telegram
    ? telegramStartLink(apps.telegram, visit.start)
    : undefined;
  return {
    telegram,
    imessage: apps.imessage
      ? {
          line: apps.imessage,
          ios: smsLink(apps.imessage, first, "ios"),
          android: smsLink(apps.imessage, first, "android"),
          qr: smsQrText(apps.imessage, first),
        }
      : undefined,
    // What the phone's camera reads on a computer, drawn here so the page runs no encoder.
    qr: {
      imessage: apps.imessage
        ? qrPictureOf(smsQrText(apps.imessage, first))
        : undefined,
      telegram: telegram === undefined ? undefined : qrPictureOf(telegram),
    },
  };
}

async function inviteCheckOf(code: string | undefined): Promise<InviteCheck> {
  if (code === undefined || !isInviteCode(code)) return { state: "none" };
  const found = await inviteForPage(db, code, Date.now()).catch(
    () => undefined
  );
  return found ?? { state: "none" };
}

/**
 * A typed number the founders gave a place from the waitlist (FD2, CBT11) sees its market open, as
 * a founder's team pass would, where testers stand: at `internal` with the founders (answer (a)) or
 * at `beta`. The button then opens the chat, and their own message proving the number is what lets
 * them in. Read only, with nothing kept, and the number only as its keyed hash; any other number is
 * answered as it was, so an unaccepted one keeps today's waitlist path.
 */
async function withGrant(
  shown: Readonly<Record<string, MarketView>>,
  number: string | undefined,
  country: string | undefined,
  /** A founder's invite link in the address (WD6): read only here, so a market it opens shows open. */
  linkCode?: string
): Promise<Readonly<Record<string, MarketView>>> {
  const typed = readTypedNumber(number, country);
  if (typed?.valid !== true) return shown;
  const view = shown[typed.country];
  if (!view || view.state === "open" || view.state === "denied") return shown;
  const { plane, signoffs } = await effective();
  const now = Date.now();
  const place = resolveMarketForPhone(plane, typed.e164);
  // The page keys its views by country, so a number in a part of the view's country (us-ca, us-ny
  // under `us`, every subdivision) is that view's too, with its own market's rules (CBA14).
  if (
    place.outcome !== "market" ||
    (place.market !== view.market &&
      ownEntry(plane.markets, place.market)?.subdivision?.of !== view.market)
  ) {
    return shown;
  }
  if (
    !ownMarketTakesTesters(
      plane,
      place.market,
      marketStanding({ plane, signoffs, now }, place.market).status
    )
  ) {
    // Their own market takes no testers: open only where the number holds a seat (CBA4).
    const home = await seatedHomeOf(
      { plane, signoffs, now },
      place.market,
      typed.e164
    );
    return home === undefined
      ? shown
      : {
          ...shown,
          [typed.country]: { ...view, state: "open", capFull: false },
        };
  }
  const holds =
    (await grantHolds(db, {
      numberHash: keyedHash("waitlist", typed.e164),
      market: place.market,
      now,
    }).catch(() => false)) ||
    (linkCode !== undefined &&
      (await inviteLinkWouldPlace({ code: linkCode, e164: typed.e164, now })));
  return holds
    ? { ...shown, [typed.country]: { ...view, state: "open", capFull: false } }
    : shown;
}

/**
 * The market of places alone, where a typed number whose own market takes no testers holds a place
 * the founders gave it there (CBA4), its country still on the list with no hold and the market
 * taking testers: the page then shows it open and starts the visit there, as for a place in au or
 * in. Read only, the number only as its keyed hash.
 */
async function seatedHomeOf(world: LadderWorld, own: string, e164: string) {
  const home = homeMarketOf(world.plane);
  if (
    home === undefined ||
    !seatHolds(world.plane, home, own) ||
    !takesTesters(marketStanding(world, home).status)
  ) {
    return undefined;
  }
  const holds = await grantHolds(db, {
    numberHash: keyedHash("waitlist", e164),
    market: home,
    now: world.now,
  }).catch(() => false);
  return holds ? home : undefined;
}

/**
 * Where the form's number stands, read as `start` has read it since FI1: its place, and the page's
 * gate there with the invite and any place the founders gave the number (CBT11). One reading for
 * `start`, `code` and `verify` (SMS4).
 */
async function gateOf(form: StartForm, now: number) {
  const { plane, signoffs } = await effective();
  const own = placeOf(plane, form);
  // A number seated in the market of places alone starts its visit there (CBA4).
  const seat =
    own === undefined ||
    ownMarketTakesTesters(
      plane,
      own.market,
      marketStanding({ plane, signoffs, now }, own.market).status
    )
      ? undefined
      : await seatedHomeOf({ plane, signoffs, now }, own.market, own.e164);
  const place =
    own === undefined || seat === undefined ? own : { ...own, market: seat };
  const teamPass = await teamPassHolds(form.pass, now);
  // A founder's invite link (WD6, WD18) shows the market open where it would place this number,
  // read and never written: the visit keeps the link, and only a message at the door proving the
  // number typed here gives the place (`placeThroughVisit`: the chat's own share of it, or after a
  // code the chat's yes to the number the code proved, SMS10), so a number typed on this form, a
  // script's, takes none of a link's places.
  const shown = await withGrant(
    await marketsView(teamPass),
    form.number,
    form.country,
    form.invite?.toLowerCase()
  );
  const view = place ? shown[place.country] : undefined;
  const invite = await inviteCheckOf(form.invite?.toLowerCase());
  const state = pageStateOf({
    market: place?.market,
    state: view?.state,
    invite,
    capFull: view?.capFull ?? false,
  });
  return { plane, signoffs, place, state };
}

/** A held or denied place, or a valid number no market takes: nothing is kept or sent for it. */
function turnedAwayBy(
  place: ReturnType<typeof placeOf>,
  state: PageState
): "held" | "denied" | undefined {
  if (state.kind === "denied") return "denied";
  return place === undefined ||
    state.kind === "held" ||
    state.kind === "invalid"
    ? "held"
    : undefined;
}

/**
 * The page's own waitlist (OBW2): kept only where the market keeps a list, sealed as
 * `/waitlist/join` keeps it, with the email only where they gave one. `held` where it keeps none.
 */
async function joinFromPage(
  input: Awaited<ReturnType<typeof gateOf>>,
  place: NonNullable<ReturnType<typeof placeOf>>,
  form: StartForm,
  now: number
): Promise<"joined" | "held"> {
  const { plane, signoffs } = input;
  if (waitlistAnswer({ plane, signoffs, now }, place.market) !== "keep") {
    return "held";
  }
  const { getInstallationSecrets } =
    await import("@db/services/installation-secrets");
  const { secretEncryptionKey } = await getInstallationSecrets();
  await joinWaitlist(db, {
    // The waitlist's own key, so leaving it on `/waitlist` takes this one off too.
    numberHash: keyedHash("waitlist", place.e164),
    number: place.e164,
    country: place.country,
    market: place.market,
    consentWording: consentWordingDigest(waitlistConsentOf(plane)),
    now,
    secretEncryptionKey,
    keyring: ledgerKeyring(),
    email: emailOf(form.email),
  });
  return "joined";
}

/**
 * The visit kept and its ways into the chat, for a number whose market is open to them: under the
 * page's own start tag for `start`, or under a fresh one for `verify`, whose link carries the proved
 * number sealed beside it (SMS1). The page's watch token names the one visit it waits on.
 */
async function openFromPage(input: {
  readonly plane: ControlPlane;
  readonly form: StartForm;
  readonly place: NonNullable<ReturnType<typeof placeOf>>;
  readonly visit: {
    readonly start: string;
    readonly ref: string;
    readonly expiresAt: number;
  };
  readonly now: number;
  readonly proved?: boolean | undefined;
}) {
  const { form, place, visit, now } = input;
  const startHash = startHashOf(visit.start);
  if (input.proved === true) {
    // An earlier visit of this page, from a code typed again after a lost answer, lets go of the
    // watch token, so the page waits on this one.
    await releasePortalWatch(db, watchHashOf(form.watch));
  }
  await recordPortalVisit(db, {
    startHash,
    refHash: refHashOf(visit.ref),
    watchHash: watchHashOf(form.watch),
    numberHash: numberHashOf(place.e164),
    market: place.market,
    country: place.country,
    intent: "join",
    callName: callNameOf(form.name),
    timezone: canonicalZone(form.zone),
    languages: languageTags(form.languages),
    device: form.device,
    inviteHash:
      form.invite !== undefined && isInviteCode(form.invite.toLowerCase())
        ? inviteCodeHash(form.invite.toLowerCase())
        : undefined,
    ageAttested: false,
    taps: form.taps,
    viewedAt:
      form.msSinceView === undefined
        ? undefined
        : new Date(now - form.msSinceView),
    expiresAt: new Date(visit.expiresAt),
  });
  if (input.proved === true) {
    const { getInstallationSecrets } =
      await import("@db/services/installation-secrets");
    const { secretEncryptionKey } = await getInstallationSecrets();
    await keepProvedNumber(db, {
      startHash,
      e164: place.e164,
      secretEncryptionKey,
      expiresAt: new Date(visit.expiresAt),
    });
  }
  return visitLinksOf(input.plane, await openApps(), visit);
}

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * What a page without script shows after its form: the links, as buttons, for an open market, or
 * the one line its answer says (on the list, what is missing, the box, or the gate's own line).
 */
function linksPage(
  plane: ControlPlane,
  links: readonly { href: string; label: string }[],
  line?: string,
  status = 200
) {
  const buttons = [
    ...(line === undefined ? [] : [`<p>${escaped(line)}</p>`]),
    ...links.map(
      (link) =>
        `<p><a class="button" href="${escaped(link.href)}">${escaped(link.label)}${arrowSvg}</a></p>`
    ),
  ].join("");
  const heading = fillName(plane, plane.product.name);
  // Soft daylight (face round, FCS6): the mark, the name and the links as the one action each.
  return new Response(
    worldShortPage({
      title: heading,
      heading,
      body: buttons,
      productName: heading,
    }),
    {
      status,
      headers: {
        ...noStore,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
      },
    }
  );
}

export default defineChannel({
  routes: [
    // The visit's tags, minted before anything is typed. Nothing is stored, and no way into a chat
    // is handed over: only `start` does that, for a whole form in an open market (OBW1).
    GET("/portal/prepare", async (request) => {
      if (!(await allowed(request, "prepare")))
        return json({ state: "busy" }, 429);
      try {
        const minted = await mintVisit(Date.now());
        // The device only, from its user agent: the page has said nothing else yet, and a
        // market is never read from where a request came from (3.2; the funnel's first step).
        traceMetric("portal.view", 1, {
          kind: deviceOf({
            userAgent: request.headers.get("user-agent") ?? "",
          }),
        });
        return json({
          start: minted.token,
          ref: minted.ref,
          watch: minted.watch,
          expiresAt: minted.expiresAt,
        } satisfies PreparedVisit);
      } catch (cause) {
        console.error(`[portal] could not prepare: ${errorTagOf(cause)}`);
        return json({ state: "busy" }, 503);
      }
    }),

    // Each country's public state. A team pass shows markets open only to the team (design 1.10).
    GET("/portal/markets", async (request) => {
      const pass = new URL(request.url).searchParams.get("pass") ?? undefined;
      try {
        const teamPass = await teamPassHolds(pass, Date.now());
        return json({ teamPass, markets: await marketsView(teamPass) });
      } catch (cause) {
        console.error(`[portal] could not read markets: ${errorTagOf(cause)}`);
        return json({ state: "busy" }, 503);
      }
    }),

    // An invite, read and never spent: a link preview fetches it too.
    GET("/portal/invite/:code", async (request, { params }) => {
      if (!(await allowed(request, "invite")))
        return json({ state: "busy" }, 429);
      const found = await inviteCheckOf((params.code ?? "").toLowerCase());
      return json(found);
    }),

    // What the page shows for where someone is, asked on load and as they type (TV1): the gate
    // before the hop, read once, here. Nothing is stored, and an invite read here counts against
    // the invite's own limit, so this is no way round it.
    POST("/portal/view", async (request) => {
      if (!fromOurPage(request)) return json({ state: "refused" }, 403);
      const ask = await readView(request);
      if (!ask) return json({ state: "invalid" }, 400);
      const code = ask.invite?.toLowerCase();
      const withInvite = code !== undefined && isInviteCode(code);
      if (!(await allowed(request, withInvite ? "invite" : "view")))
        return json({ state: "busy" }, 429);
      try {
        const { plane } = await effective();
        const teamPass = await teamPassHolds(ask.pass, Date.now());
        const [everyMarket, invite] = await Promise.all([
          marketsView(teamPass),
          inviteCheckOf(withInvite ? code : undefined),
        ]);
        const shown = await withGrant(
          everyMarket,
          ask.number,
          ask.country,
          code
        );
        const agent = request.headers.get("user-agent") ?? "";
        return json(
          portalAnswer({
            words: portalWordsOf(plane),
            views: shown,
            invite,
            teamPass,
            inApp: inAppBrowser(agent),
            ask: {
              device: deviceOf({ userAgent: agent, maxTouchPoints: ask.touch }),
              number: ask.number,
              country: ask.country,
              zone: ask.zone,
              languages: ask.languages,
            },
          })
        );
      } catch (cause) {
        console.error(`[portal] could not view: ${errorTagOf(cause)}`);
        return json({ state: "busy" }, 503);
      }
    }),

    // The form without a code (SMS4, as OBW1 was): origin, size and schema; the number; the
    // market's gate; the limits; the invite; then the visit and its links, or the waitlist (OBW2).
    // The page comes here where no code by text can prove the number, and the chat's own
    // share-number button proves it instead.
    POST("/portal/start", async (request) => {
      if (!fromOurPage(request)) return json({ state: "refused" }, 403);
      const wantsHtml = !(request.headers.get("content-type") ?? "").includes(
        "json"
      );
      let form: StartForm | undefined;
      try {
        form = await readForm(request);
      } catch {
        form = undefined;
      }
      if (!form) return json({ state: "invalid" }, 400);
      const person = callNameOf(form.name) ?? "";
      const givenEmail = emailOf(form.email);
      /** The answer, as JSON for the page's script or as a page for a form without one. */
      const answer = (
        plane: ControlPlane | undefined,
        reply: StartAnswer,
        status = 200
      ) => {
        if (!wantsHtml || plane === undefined) return json(reply, status);
        const copy = portalWordsOf(plane);
        const lines: Partial<Record<StartAnswer["state"], string>> = {
          joined:
            person !== ""
              ? copy.joinedList.replaceAll("{{person}}", person)
              : givenEmail === undefined
                ? copy.joinedListPlain
                : copy.joinedListEmail,
          needs_consent: copy.needsConsent,
          held: copy.held,
          denied: copy.denied,
          expired: copy.expired,
          busy: copy.busy,
        };
        const line =
          reply.state === "missing" ? copy.missingNumber : lines[reply.state];
        return linksPage(plane, [], line, status);
      };
      // Nothing past here without a valid mobile number: no link, no row, no request window, and no
      // market read.
      const missing = signUpGaps(form);
      if (missing.length > 0) {
        traceMetric("portal.start_refused", 1, { state: "missing" });
        const plane = wantsHtml ? (await effective()).plane : undefined;
        return answer(plane, { state: "missing", missing }, 400);
      }
      try {
        const now = Date.now();
        const gate = await gateOf(form, now);
        const { plane, place, state } = gate;
        const start = await verifiedStart(form.start, now);
        if (!start) return answer(plane, { state: "expired" }, 410);
        traceMetric("portal.tap", 1, { kind: form.device, state: state.kind });
        // What the market's gate said, by market, so a closed or full market shows as itself.
        traceMetric("portal.gate", 1, {
          market: place?.market,
          kind: form.device,
          state: state.kind,
        });
        // A held or denied place leaves nothing at all, not even a request window. A valid number
        // no market takes is held the same way.
        const away = turnedAwayBy(place, state);
        if (away !== undefined || place === undefined) {
          const kind = away ?? "held";
          traceMetric("portal.start_refused", 1, { state: kind });
          return answer(plane, { state: kind });
        }
        const { market } = place;
        // Not open to them: the waitlist, never a chat link (OBW2). Kept only where the market
        // keeps a list, with the box ticked, sealed as `/waitlist/join` keeps it.
        if (offersWaitlist(state)) {
          if (!form.consent) {
            traceMetric("portal.start_refused", 1, { state: "needs_consent" });
            return answer(plane, { state: "needs_consent" });
          }
          if (waitlistAnswer({ ...gate, now }, market) !== "keep") {
            traceMetric("portal.start_refused", 1, { state: "held" });
            return answer(plane, { state: "held" });
          }
          if (!(await allowed(request, "start"))) {
            return answer(plane, { state: "busy" }, 429);
          }
          const joined = await joinFromPage(gate, place, form, now);
          traceMetric("portal.gate", 1, {
            market,
            kind: form.device,
            state: joined,
          });
          return answer(plane, { state: joined });
        }
        if (!(await allowed(request, "start"))) {
          return answer(plane, { state: "busy" }, 429);
        }
        // No consent here: Continue shows the ways in, and only the tap on the button whose line
        // says so is a yes (`/portal/tap`, OBW6).
        const links = await openFromPage({
          plane,
          form,
          place,
          visit: {
            start: form.start,
            ref: start.ref,
            expiresAt: start.expiresAt,
          },
          now,
        });
        if (wantsHtml) {
          const copy = portalWordsOf(plane);
          return linksPage(plane, [
            ...(links.telegram === undefined
              ? []
              : [{ href: links.telegram, label: copy.openTelegram }]),
            ...(links.imessage === undefined
              ? []
              : [
                  {
                    href:
                      form.device === "android"
                        ? links.imessage.android
                        : links.imessage.ios,
                    label: copy.openImessage,
                  },
                ]),
          ]);
        }
        return json({ state: "open", links });
      } catch (cause) {
        console.error(`[portal] could not start: ${errorTagOf(cause)}`);
        return json({ state: "busy" }, 503);
      }
    }),

    // A code by text to the typed number (SMS1, SMS5). The submit that asks for it is the yes to
    // receive it, under the page's line that says a text will be sent. In order: origin, size and
    // schema; the number; the gate, so a held or denied place is sent nothing; the waitlist's box,
    // and then no code at all on the waitlist's path, which lists the number by `start` (SMS14);
    // the pumping guard, which sends nothing to a premium, fixed-line or unknown range; a code
    // sender here at all; the resend gap for the page that asked; the limits per network, per
    // number each hour and each day, and per country; then the code, kept only as a hash, and its
    // text, which lets go of the number's last code still pending (SMS11). Wherever no code goes
    // but the resend gap, the answer is `no_text` and the page goes on by `start`, to the chat's
    // own proof of the number, which texts nothing (SMS4, SMS14), so nobody is left with no way
    // in, and nothing says a number was texted. Every number of a kind is answered alike, whoever
    // holds it or whether anyone does.
    POST("/portal/code", async (request) => {
      if (!fromOurPage(request)) return json({ state: "refused" }, 403);
      const form = await readJsonAs(request, startSchema);
      if (!form) return json({ state: "invalid" }, 400);
      const missing = signUpGaps(form);
      if (missing.length > 0) {
        return json({ state: "missing", missing } satisfies CodeAnswer, 400);
      }
      /** The answer, counted by its state and, where a sender refused, why, by kind only. */
      const answer = (
        reply: CodeAnswer,
        status = 200,
        refused?: Extract<SmsCodeSent, { kind: "refused" }>["reason"]
      ) => {
        traceMetric(
          "portal.code",
          1,
          refused === undefined
            ? { state: reply.state }
            : { state: reply.state, reason: refused }
        );
        return json(reply, status);
      };
      try {
        const now = Date.now();
        if (!(await verifiedStart(form.start, now))) {
          return answer({ state: "expired" }, 410);
        }
        const gate = await gateOf(form, now);
        const { plane, place, state } = gate;
        const away = turnedAwayBy(place, state);
        if (away !== undefined || place === undefined) {
          return answer({ state: away ?? "held" });
        }
        if (offersWaitlist(state)) {
          if (!form.consent) return answer({ state: "needs_consent" });
          if (waitlistAnswer({ ...gate, now }, place.market) !== "keep") {
            return answer({ state: "held" });
          }
          // The list keeps nothing of a proof, so a text there buys nothing and costs one (SMS14).
          return answer({ state: "no_text" });
        }
        if (!codeMayGoTo(place.e164, signUpCode.numberTypes)) {
          return answer({ state: "no_text" }, 200, "number");
        }
        if (!(await codesOn(plane, place.market))) {
          return answer({ state: "no_text" });
        }
        const waiting = await signUpCodeWaiting(db, form.watch, new Date(now));
        const gapMs = signUpCode.resendSeconds * 1000;
        if (waiting !== undefined && now - waiting.sentAt < gapMs) {
          return answer({
            state: "wait",
            seconds: Math.ceil((gapMs - (now - waiting.sentAt)) / 1000),
          });
        }
        // Past the network's hour (a carrier's shared address, an office) or the number's, as past
        // any ceiling below, no code goes and the page goes on by the chat's own proof (SMS14).
        if (!(await allowed(request, "code"))) {
          traceMetric("portal.code_capped", 1, { market: place.market });
          return answer({ state: "no_text" });
        }
        const numberHash = keyedHash("sign-up-code", place.e164);
        const perNumber = await takeRequestSlot(db, {
          ...signUpCode.limits.number,
          door: "portal_code_number",
          source: numberHash,
          now,
        }).catch(() => false);
        if (!perNumber) {
          traceMetric("portal.code_capped", 1, { market: place.market });
          return answer({ state: "no_text" });
        }
        // A number's day, a country's hour or day, or all of them, past its ceiling is what pumping
        // looks like: the page goes on without a code, so a real person still gets in by the
        // chat's own proof, which texts nothing (SMS4, SMS5).
        const capped = async (
          window: keyof typeof signUpCode.limits,
          door: string,
          source: string
        ) =>
          !(await takeRequestSlot(db, {
            ...signUpCode.limits[window],
            door,
            source,
            now,
          }).catch(() => false));
        if (
          (await capped("numberDay", "portal_code_number_day", numberHash)) ||
          (await capped("country", "portal_code_country", place.country)) ||
          (await capped("day", "portal_code_day", place.country))
        ) {
          traceMetric("portal.code_capped", 1, { market: place.market });
          return answer({ state: "no_text" });
        }
        // A verification service keeps one pending code per number, so the one this number was
        // sent last, from any page, is named for the sender to let go first (SMS11).
        const replaces = await pendingSignUpCodeReference(
          db,
          numberHash,
          new Date(now)
        );
        const { code } = await openSignUpCode(db, {
          watch: form.watch,
          numberHash,
          market: place.market,
          country: place.country,
          now,
          minutes: signUpCode.codeMinutes,
        });
        // The number and the six digits, and nothing else about them: not even the page's
        // language, which the vendor reads from the number's country instead (SMS3).
        const sent = await deploymentStack(place.market)
          .smsCode.sendCode(
            { to: place.e164, code, replaces },
            codeCtl(place.market)
          )
          .catch((cause: unknown) => {
            console.error(
              `[portal] could not send a code: ${errorTagOf(cause)}`
            );
            return { kind: "refused", reason: "vendor" } as const;
          });
        if (sent.kind !== "sent") {
          await dropSignUpCode(db, form.watch);
          return answer({ state: "no_text" }, 200, sent.reason);
        }
        if (sent.reference !== undefined) {
          // From now, so the number's reference outlasts the vendor's own window for it.
          await noteSignUpCodeReference(db, {
            watch: form.watch,
            numberHash,
            reference: sent.reference,
            expiresAt: new Date(Date.now() + signUpCode.codeMinutes * 60_000),
          });
        }
        return answer({
          state: "sent",
          minutes: signUpCode.codeMinutes,
          resendSeconds: signUpCode.resendSeconds,
        });
      } catch (cause) {
        console.error(`[portal] could not code: ${errorTagOf(cause)}`);
        return json({ state: "busy" } satisfies CodeAnswer, 503);
      }
    }),

    // The code typed back (SMS1): origin, size and schema; the number; the gate and the waitlist's
    // box before the code is spent, so a code is never lost to a missing tick; the limit per
    // network; then the code, in constant time, at most `tries` times. The right one proves the
    // number, and only then is a visit kept: a fresh start tag whose single-use link carries the
    // proof to the first chat that opens it, or the proved number on the waitlist.
    POST("/portal/verify", async (request) => {
      if (!fromOurPage(request)) return json({ state: "refused" }, 403);
      const form = await readJsonAs(request, verifySchema);
      if (!form) return json({ state: "invalid" }, 400);
      if (signUpGaps(form).length > 0) {
        return json({ state: "gone" } satisfies VerifyAnswer, 400);
      }
      const answer = (reply: VerifyAnswer, status = 200) => {
        traceMetric("portal.verify", 1, { state: reply.state });
        return json(reply, status);
      };
      try {
        const now = Date.now();
        if (!(await verifiedStart(form.start, now))) {
          return answer({ state: "expired" }, 410);
        }
        const gate = await gateOf(form, now);
        const { plane, place, state } = gate;
        const away = turnedAwayBy(place, state);
        if (away !== undefined || place === undefined) {
          return answer({ state: away ?? "held" });
        }
        const listed = offersWaitlist(state);
        if (listed && !form.consent) return answer({ state: "needs_consent" });
        if (!(await allowed(request, "verify"))) {
          return answer({ state: "busy" }, 429);
        }
        const checked = await checkSignUpCode(db, {
          watch: form.watch,
          numberHash: keyedHash("sign-up-code", place.e164),
          code: typedCodeOf(form.code) ?? "",
          now: new Date(now),
          tries: signUpCode.tries,
        });
        if (checked.outcome === "wrong") {
          return answer({ state: "wrong", left: checked.left });
        }
        if (checked.outcome !== "right") {
          return answer({ state: checked.outcome });
        }
        // The vendor's feedback, where it asks for it: best effort, and nothing waits on it.
        void deploymentStack(place.market)
          .smsCode.codeConfirmed?.(
            { to: place.e164, reference: checked.reference },
            codeCtl(place.market)
          )
          .catch(() => undefined);
        if (listed) {
          return answer({ state: await joinFromPage(gate, place, form, now) });
        }
        const visit = await mintVisit(now, signUpCode.linkMinutes * 60_000);
        const links = await openFromPage({
          plane,
          form,
          place,
          visit: {
            start: visit.token,
            ref: visit.ref,
            expiresAt: visit.expiresAt,
          },
          now,
          proved: true,
        });
        traceMetric("portal.gate", 1, {
          market: place.market,
          kind: form.device,
          state: "proved",
        });
        // The fresh start tag the proved visit is kept under, which the page's tap names (OBW6).
        return answer({ state: "open", links, start: visit.token });
      } catch (cause) {
        console.error(`[portal] could not verify: ${errorTagOf(cause)}`);
        return json({ state: "busy" } satisfies VerifyAnswer, 503);
      }
    }),

    // A tap on a way in (OBW6). The iPhone's iMessage button is the one under the line "By tapping
    // Text in iMessage ... you confirm you're 18 or older", so its tap alone keeps that line, its
    // terms and its age statement on the visit, and only where the visit's page led with it; any
    // other button's tap keeps none, the latest tap deciding. Nothing else is kept or answered.
    POST("/portal/tap", async (request) => {
      if (!fromOurPage(request)) return json({ state: "refused" }, 403);
      const tap = await readTap(request);
      if (!tap) return json({ state: "invalid" }, 400);
      if (!(await allowed(request, "tap"))) return json({ state: "busy" }, 429);
      try {
        const { plane, version } = await effective();
        const now = Date.now();
        if (!(await verifiedStart(tap.start, now))) {
          return json({ state: "expired" }, 410);
        }
        const visit = await portalVisitForTap(db, {
          startHash: startHashOf(tap.start),
          watchHash: watchHashOf(tap.watch),
          now: new Date(now),
        });
        if (!visit) return json({ state: "unknown" }, 404);
        const market =
          tap.button === "imessage" && (await imessageLed(plane, visit))
            ? visit.market
            : null;
        const kept = await setPortalTapConsent(db, {
          id: visit.id,
          termsVersion: market === null ? undefined : version,
          consentWording:
            market === null
              ? undefined
              : digest(consentLineOf(plane, market, now)),
          ageAttested: market !== null && attestsAge(plane, market, now),
          now: new Date(now),
        });
        return json({ state: kept ? "kept" : "unknown" }, kept ? 200 : 404);
      } catch (cause) {
        console.error(`[portal] could not keep a tap: ${errorTagOf(cause)}`);
        return json({ state: "busy" }, 503);
      }
    }),

    // Whether their message has arrived. Read by a token the page keeps, never in an address bar.
    GET("/portal/status", async (request) => {
      const watch = new URL(request.url).searchParams.get("w") ?? "";
      if (!/^[A-Za-z0-9_-]{32}$/u.test(watch))
        return json({ state: "unknown" }, 400);
      const status = await portalVisitState(
        db,
        watchHashOf(watch),
        new Date()
      ).catch(() => ({ state: "unknown" as const }));
      if (status.state === "expired") traceMetric("portal.expired", 1, {});
      return json(status);
    }),
  ],
});
