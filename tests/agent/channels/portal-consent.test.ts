/**
 * What the sign-up page keeps as a yes (`agent/channels/portal.ts`, `consentLineOf`, `/portal/tap`;
 * `bindVisitOnProof` in `agent/lib/messaging/portal.ts`). The line above the iPhone's iMessage
 * button says "By tapping Text in iMessage ...", and in India "you confirm you're 18 or older", so
 * only that button's tap keeps the line's digest, its terms and its age statement (OBW6): never
 * Continue, which only shows the ways in, never "Use Telegram instead" or any other button, and
 * never a tap whose page did not lead with that button. Its words start a chat and point to the
 * Terms, never that the person agrees to them (copy-public-5; F8; PP; ruling R10). And a visit's
 * yes carries into a chat only when that chat is proven on iMessage, the app the line names.
 * Made-up numbers.
 */
import { createHash } from "node:crypto";
import type * as EveChannels from "eve/channels";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { ownEntry } from "@core/control-plane/decide";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";
import { portalCopySchema } from "@core/portal/copy";
import { fillName } from "@core/turn/entry";
import type {
  PortalFacts,
  PortalVisit,
  setPortalTapConsent,
} from "@db/services/portal";

type TapConsent = Parameters<typeof setPortalTapConsent>[1];
/** The visit a tap's tags find, as far as the tap route reads it. */
type TapVisit = Pick<PortalVisit, "id" | "market" | "device">;
/** The visit a proving message binds, as far as `bindVisitOnProof` reads it. */
type BoundVisit = Pick<
  PortalVisit,
  | "id"
  | "numberHash"
  | "consentWording"
  | "ageAttested"
  | "callName"
  | "device"
  | "viewedAt"
>;
/** What the database mock finds: the visit a tap names, and the one a message binds. */
interface FoundVisits {
  visit: TapVisit | undefined;
  bound: BoundVisit | undefined;
}

const kept = vi.hoisted(() => {
  const state: FoundVisits = { visit: undefined, bound: undefined };
  return {
    state,
    visits: new Array<PortalFacts>(),
    taps: new Array<{
      readonly id: string;
      readonly termsVersion?: string | undefined;
      readonly consentWording?: string | undefined;
      readonly ageAttested: boolean;
    }>(),
    consents: new Array<{
      readonly channel: string;
      readonly source: string;
    }>(),
    ages: new Array<{ readonly channel: string; readonly status: string }>(),
  };
});

// The founders' markets open to this visit, as their team pass opens them at `internal`: only an
// open market keeps a visit since the sign-up form (OBW1, OBW2). India's page attests the age.
const effective = buildEffectiveControlPlane({
  file: controlPlane,
  declarations: adapterRegistry.map((definition) => definition.handling),
  layers: [
    parseEnvOverrides(
      JSON.stringify({
        "markets.au.status": "internal",
        "markets.in.status": "internal",
      })
    ),
  ],
});

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: () => Promise.resolve(true),
}));
vi.mock("@shared/identity/subject-hash", () => ({
  subjectHash: (kind: string, value: string) => `${kind}:${value}`,
}));
vi.mock("@db/services/beta", () => ({
  grantHolds: () => Promise.resolve(false),
  holdBetaInviteByHash: () => Promise.resolve(undefined),
  inviteCodeHash: (code: string) => code,
  inviteCounts: () => Promise.resolve({ issued: 0, spent: 0 }),
  inviteForPage: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/portal", () => ({
  portalVisitState: () => Promise.resolve(undefined),
  recordPortalVisit: (...[, visit]: readonly [unknown, PortalFacts]) => {
    kept.visits.push(visit);
    return Promise.resolve();
  },
  portalVisitForTap: () => Promise.resolve(kept.state.visit),
  setPortalTapConsent: (...[, tap]: readonly [unknown, TapConsent]) => {
    kept.taps.push({
      id: tap.id,
      termsVersion: tap.termsVersion,
      consentWording: tap.consentWording,
      ageAttested: tap.ageAttested,
    });
    return Promise.resolve(true);
  },
  bindPortalVisit: () => Promise.resolve(kept.state.bound),
}));
vi.mock("@db/services/rights", () => ({
  recordConsent: (
    ...[, consent]: readonly [
      unknown,
      { readonly channel: string; readonly source: string },
    ]
  ) => {
    kept.consents.push({ channel: consent.channel, source: consent.source });
    return Promise.resolve();
  },
}));
vi.mock("@db/services/age", () => ({
  setAgeStatus: (
    ...[, age]: readonly [
      unknown,
      { readonly channel: string; readonly status: string },
    ]
  ) => {
    kept.ages.push({ channel: age.channel, status: age.status });
    return Promise.resolve(true);
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));
// A deployment with both apps, so a page leads with iMessage on an iPhone, as `portalAnswer` routes.
vi.mock("@compose/door", () => ({
  openDoor: (...[, channel]: readonly [unknown, string]) =>
    Promise.resolve({
      reachLink: () =>
        Promise.resolve(
          channel === "telegram"
            ? "https://t.me/agent_test_bot"
            : "sms:+15555550123"
        ),
    }),
}));
vi.mock("@compose/production", () => ({
  ledgerKeyring: () => undefined,
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: effective.plane,
          version: effective.version,
          signoffs: [],
        }),
    },
  },
}));
vi.mock("@agent/lib/messaging/portal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  verifiedStart: (_token: string, now: number) =>
    Promise.resolve({ ref: "ABC123", expiresAt: now + 60_000 }),
  teamPassHolds: () => Promise.resolve(true),
  refHashOf: (ref: string) => `ref-${ref}`,
}));

const { default: channel } = await import("@agent/channels/portal");
const { bindVisitOnProof, numberHashOf } =
  await import("@agent/lib/messaging/portal");

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    readonly method: string;
    handler(
      request: Request,
      context: { params: Record<string, string> }
    ): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these are the
// parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = channel as unknown as CapturedDefinition;

const words = portalCopySchema.parse(
  JSON.parse(
    fillName(effective.plane, JSON.stringify(effective.plane.copy.portal))
  )
);

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

function route(path: string) {
  const found = routes.find((candidate) => candidate.path === path);
  if (!found) throw new Error(`No route ${path}.`);
  return found;
}

function post(path: string, body: Readonly<Record<string, string | boolean>>) {
  return route(path).handler(
    new Request(`https://example.com${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: {} }
  );
}

const tags = { start: "a-start-token", watch: "w".repeat(32) };

/** The words the page showed above the iMessage button in that market, as the page fills them. */
function shownLine(market: string, attest: boolean) {
  const line = (attest ? words.consentAttest : words.consentPlain)
    .replaceAll("{{button}}", words.openImessage)
    .replaceAll("{{terms}}", words.termsLabel);
  return [
    line,
    words.processing,
    ownEntry(effective.plane.markets, market)?.dataPolicy.requireNoTraining ===
    true
      ? words.noTraining
      : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(" ");
}

beforeEach(() => {
  kept.visits.length = 0;
  kept.taps.length = 0;
  kept.consents.length = 0;
  kept.ages.length = 0;
  kept.state.visit = undefined;
  kept.state.bound = undefined;
});

describe("the sign-up page's consent record (F8, OBW6)", () => {
  it("keeps no yes on Continue, which only shows the ways in, on an iPhone too", async () => {
    const number = "+61412345678";
    const response = await post("/portal/start", {
      ...tags,
      number,
      name: "Yash",
      email: "yash@example.com",
      device: "ios",
      pass: "team",
    });
    expect(response.status).toBe(200);
    expect(kept.visits).toHaveLength(1);
    expect(kept.visits[0]?.termsVersion).toBeUndefined();
    expect(kept.visits[0]?.consentWording).toBeUndefined();
    expect(kept.visits[0]?.ageAttested).toBe(false);
  });

  it("refuses Continue's old consent flag, so no page can send a yes with the form", async () => {
    const response = await post("/portal/start", {
      ...tags,
      number: "+61412345678",
      name: "Yash",
      email: "yash@example.com",
      device: "ios",
      consentShown: true,
      pass: "team",
    });
    expect(response.status).toBe(400);
    expect(kept.visits).toEqual([]);
  });

  it("keeps the digest of the line the page showed on the iMessage button's tap, which starts a chat and agrees to nothing", async () => {
    const place = resolveMarketForPhone(effective.plane, "+61412345678");
    if (place.outcome !== "market") throw new Error("No market.");
    kept.state.visit = { id: "visit-1", market: place.market, device: "ios" };
    const response = await post("/portal/tap", { ...tags, button: "imessage" });
    expect(response.status).toBe(200);
    const line = words.consentPlain
      .replaceAll("{{button}}", words.openImessage)
      .replaceAll("{{terms}}", words.termsLabel);
    expect(line).toContain(
      `you start a chat with ${controlPlane.product.name}`
    );
    expect(line).not.toMatch(/\bagree/iu);
    expect(line).not.toContain("{{");
    expect(kept.taps).toEqual([
      {
        id: "visit-1",
        termsVersion: effective.version,
        consentWording: digest(shownLine(place.market, false)),
        ageAttested: false,
      },
    ]);
  });

  it("keeps the 18+ statement only with the iMessage tap, and none for Use Telegram instead on the same iPhone", async () => {
    const place = resolveMarketForPhone(effective.plane, "+919812345678");
    if (place.outcome !== "market") throw new Error("No market.");
    expect(
      ownEntry(effective.plane.markets, place.market)?.age.signupAttestation
    ).toBeDefined();
    kept.state.visit = { id: "visit-in", market: place.market, device: "ios" };
    expect(
      (await post("/portal/tap", { ...tags, button: "telegram" })).status
    ).toBe(200);
    expect(kept.taps).toEqual([
      {
        id: "visit-in",
        termsVersion: undefined,
        consentWording: undefined,
        ageAttested: false,
      },
    ]);
    kept.taps.length = 0;
    await post("/portal/tap", { ...tags, button: "imessage" });
    expect(kept.taps).toEqual([
      {
        id: "visit-in",
        termsVersion: effective.version,
        consentWording: digest(shownLine(place.market, true)),
        ageAttested: true,
      },
    ]);
  });

  it("keeps none for an iMessage tap whose page did not lead with that button, or with no visit", async () => {
    for (const device of ["mac", "android", "windows", null]) {
      kept.state.visit = {
        id: `visit-${String(device)}`,
        market: "au",
        device,
      };
      /* oxlint-disable-next-line eslint/no-await-in-loop -- One tap at a time. */
      await post("/portal/tap", { ...tags, button: "imessage" });
    }
    await post("/portal/tap", { ...tags, button: "messages-mac" });
    expect(kept.taps.map((tap) => tap.consentWording)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(kept.taps.some((tap) => tap.ageAttested)).toBe(false);
    kept.taps.length = 0;
    kept.state.visit = undefined;
    const missing = await post("/portal/tap", { ...tags, button: "imessage" });
    expect(missing.status).toBe(404);
    expect(kept.taps).toEqual([]);
    const forged = await post("/portal/tap", {
      ...tags,
      button: "imessage",
      consentWording: "0123456789abcdef",
    });
    expect(forged.status).toBe(400);
  });

  it("carries a visit's yes and its age into a chat proven on iMessage, and never into one proven on Telegram", async () => {
    const number = "+919812345678";
    const place = resolveMarketForPhone(effective.plane, number);
    if (place.outcome !== "market") throw new Error("No market.");
    expect(
      ownEntry(effective.plane.markets, place.market)?.features.portal
    ).toBe(true);
    const visit: BoundVisit = {
      id: "visit-in",
      numberHash: numberHashOf(number),
      consentWording: digest(shownLine(place.market, true)),
      ageAttested: true,
      callName: "Yash",
      device: "ios",
      viewedAt: null,
    };
    for (const proven of ["telegram", "imessage"] as const) {
      kept.state.bound = visit;
      /* oxlint-disable eslint/no-await-in-loop -- One chat at a time. */
      const bound = await bindVisitOnProof({
        // SAFETY: the fields `bindVisitOnProof` reads of a visit; the bind's own row is the mock's.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- A visit row, in part.
        visit: visit as unknown as PortalVisit,
        channel: proven,
        externalId: `${proven}-person`,
        subject: `${proven}:person`,
        market: place.market,
        provenPhone: number,
        outcome: "bound",
      });
      /* oxlint-enable eslint/no-await-in-loop */
      expect({ proven, carried: bound?.consentCarried }).toEqual({
        proven,
        carried: proven === "imessage",
      });
    }
    expect(kept.consents).toEqual([
      { channel: "imessage", source: "portal_tap" },
    ]);
    expect(kept.ages).toEqual([{ channel: "imessage", status: "adult" }]);
  });
});
