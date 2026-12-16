/**
 * The sign-up form on the agent's own routes (`agent/channels/portal.ts`; decisions OBW2 and, since
 * 2026-11-26, SMS1 and SMS4): `prepare` hands over no way into a chat; `start`,
 * the page's way on where no code by text can be sent, keeps nothing and hands over nothing without
 * a valid mobile number, and asks no name or email; a market not open to the number puts it on the
 * waitlist, sealed, only behind its box, with an email only where one was given, and answers no
 * link; and only an open market, here a founder's team pass at `internal`, keeps the visit and
 * answers the links. A form posted without script meets the same rules. Made-up numbers.
 */
import type * as EveChannels from "eve/channels";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import { portalCopySchema } from "@core/portal/copy";
import { fillName } from "@core/turn/entry";
import type { PortalFacts } from "@db/services/portal";
import type { WaitlistJoin } from "@db/services/waitlist";

const kept = vi.hoisted(() => ({
  visits: new Array<PortalFacts>(),
  joins: new Array<WaitlistJoin>(),
  startSlots: 0,
  /** Places written for friends of a founder's invite link: none may be, from a form (WD18). */
  friendPlaces: 0,
  /** The invite link codes the page asked about, read only. */
  linkAsked: new Array<string>(),
}));

/** What `start` answers, as far as this test reads it. */
const startReply = z.object({
  state: z.string(),
  missing: z.array(z.string()).optional(),
  links: z.object({ telegram: z.string().optional() }).optional(),
});

/** The form the page's script sends, with any field left out. */
interface FormBody {
  readonly start: string;
  readonly watch: string;
  readonly number?: string | undefined;
  readonly name?: string | undefined;
  readonly email?: string | undefined;
  readonly device: string;
  readonly pass?: string | undefined;
  readonly consent?: boolean | undefined;
  readonly invite?: string | undefined;
}

/** Australia where the founders stand: `internal`, open only through their team pass. */
const effective = buildEffectiveControlPlane({
  file: controlPlane,
  declarations: adapterRegistry.map((definition) => definition.handling),
  layers: [
    parseEnvOverrides(JSON.stringify({ "markets.au.status": "internal" })),
  ],
});

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: (
    ...[, window]: readonly [unknown, { readonly door: string }]
  ) => {
    if (window.door === "portal_start") kept.startSlots += 1;
    return Promise.resolve(true);
  },
}));
vi.mock("@db/services/beta", () => ({
  grantHolds: () => Promise.resolve(false),
  inviteCodeHash: (code: string) => `hash-${code}`,
  inviteCounts: () => Promise.resolve({ taken: 0, takenByThem: 0 }),
  inviteForPage: () => Promise.resolve(undefined),
  grantFromInviteLink: () => {
    kept.friendPlaces += 1;
    return Promise.resolve({ granted: { id: "g1" } });
  },
}));
// A founder's invite link that would place an Australian number: read, never spent, by the page.
vi.mock("@agent/lib/account/invites", () => ({
  inviteLinkWouldPlace: (input: { readonly code: string }) => {
    kept.linkAsked.push(input.code);
    return Promise.resolve(input.code === "inv-abcdefghjkmn");
  },
}));
vi.mock("@db/services/portal", () => ({
  portalVisitState: () => Promise.resolve(undefined),
  recordPortalVisit: (...[, visit]: readonly [unknown, PortalFacts]) => {
    kept.visits.push(visit);
    return Promise.resolve();
  },
}));
vi.mock("@db/services/waitlist", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  joinWaitlist: (...[, join]: readonly [unknown, WaitlistJoin]) => {
    kept.joins.push(join);
    return Promise.resolve();
  },
}));
vi.mock("@db/services/installation-secrets", () => ({
  getInstallationSecrets: () =>
    Promise.resolve({ secretEncryptionKey: "a-test-key" }),
}));
vi.mock("@shared/identity/subject-hash", () => ({
  subjectHash: (kind: string, value: string) => `${kind}:${value}`,
}));
// A deployment with a Telegram bot, so a way into the chat exists to be handed over or held back.
vi.mock("@compose/door", () => ({
  openDoor: (...[, channel]: readonly [unknown, string]) =>
    channel === "telegram"
      ? Promise.resolve({
          reachLink: () => Promise.resolve("https://t.me/agent_test_bot"),
        })
      : Promise.reject(new Error("No door in this test.")),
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
  mintVisit: (now: number) =>
    Promise.resolve({
      token: "go_test-start-token",
      ref: "ABC123",
      watch: "w".repeat(32),
      expiresAt: now + 60_000,
    }),
  verifiedStart: (_token: string, now: number) =>
    Promise.resolve({ ref: "ABC123", expiresAt: now + 60_000 }),
  teamPassHolds: (pass: string | undefined) => Promise.resolve(pass === "team"),
  refHashOf: (ref: string) => `ref-${ref}`,
  numberHashOf: (e164: string) => `number-${e164}`,
}));

const { default: channel } = await import("@agent/channels/portal");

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

function route(path: string) {
  const found = routes.find((candidate) => candidate.path === path);
  if (!found) throw new Error(`No route ${path}.`);
  return found;
}

const whole: FormBody = {
  start: "go_test-start-token",
  watch: "w".repeat(32),
  number: "+61412345678",
  name: "Dhruv",
  email: "Dhruv@Example.com",
  device: "android",
};

async function started(body: FormBody) {
  const response = await route("/portal/start").handler(
    new Request("https://example.com/portal/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: {} }
  );
  return { status: response.status, text: await response.text() };
}

beforeEach(() => {
  kept.visits.length = 0;
  kept.joins.length = 0;
  kept.startSlots = 0;
  kept.friendPlaces = 0;
  kept.linkAsked.length = 0;
});

describe("the sign-up form's routes (OBW1, OBW2)", () => {
  it("prepares a visit's tags and hands over no way into a chat", async () => {
    const response = await route("/portal/prepare").handler(
      new Request("https://example.com/portal/prepare"),
      { params: {} }
    );
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(
      Object.keys(
        z.record(z.string(), z.unknown()).parse(JSON.parse(text))
      ).toSorted()
    ).toEqual(["expiresAt", "ref", "start", "watch"]);
    expect(text).not.toMatch(/t\.me|sms:|SMSTO|"qr"/u);
  });

  it("keeps nothing and hands over nothing without a valid number", async () => {
    const cases = [
      [{ ...whole, number: undefined }, ["number"]],
      [{ ...whole, number: "+1555" }, ["number"]],
      [
        { ...whole, number: undefined, name: undefined, email: undefined },
        ["number"],
      ],
    ] as const;
    for (const [body, missing] of cases) {
      /* oxlint-disable eslint/no-await-in-loop -- One form at a time. */
      const { status, text } = await started({ ...body, pass: "team" });
      /* oxlint-enable eslint/no-await-in-loop */
      expect({ status, answer: startReply.parse(JSON.parse(text)) }).toEqual({
        status: 400,
        answer: { state: "missing", missing },
      });
      expect(text).not.toMatch(/t\.me|sms:/u);
    }
    expect(kept.visits).toEqual([]);
    expect(kept.joins).toEqual([]);
    expect(kept.startSlots).toBe(0);
  });

  it("where the market is not open to the number, asks for the box, keeping nothing until it is ticked", async () => {
    const { status, text } = await started(whole);
    expect(status).toBe(200);
    expect(JSON.parse(text)).toEqual({ state: "needs_consent" });
    expect(kept.visits).toEqual([]);
    expect(kept.joins).toEqual([]);
  });

  it("then puts the number on the waitlist with its email, sealed by the waitlist's join, and answers no link", async () => {
    const { status, text } = await started({ ...whole, consent: true });
    expect(status).toBe(200);
    expect(JSON.parse(text)).toEqual({ state: "joined" });
    expect(text).not.toMatch(/t\.me|sms:/u);
    expect(kept.visits).toEqual([]);
    expect(kept.joins).toHaveLength(1);
    expect(kept.joins[0]).toMatchObject({
      numberHash: "waitlist:+61412345678",
      number: "+61412345678",
      country: "AU",
      market: "au",
      email: "dhruv@example.com",
      secretEncryptionKey: "a-test-key",
    });
    const { consentWordingDigest } = await import("@db/services/waitlist");
    expect(kept.joins[0]).toMatchObject({
      consentWording: consentWordingDigest(words.waitlistConsent),
    });
    expect(words.waitlistConsent).not.toContain("{{");
  });

  it("asks no name and no email: the number alone opens the way in where the market is open (SMS1)", async () => {
    const { status, text } = await started({
      start: whole.start,
      watch: whole.watch,
      number: whole.number,
      device: "android",
      pass: "team",
    });
    expect(status).toBe(200);
    expect(startReply.parse(JSON.parse(text)).state).toBe("open");
    expect(kept.visits[0]).toMatchObject({ callName: undefined });
  });

  it("puts a number on the waitlist with no email where none was given", async () => {
    const { text } = await started({
      start: whole.start,
      watch: whole.watch,
      number: whole.number,
      device: "android",
      consent: true,
    });
    expect(JSON.parse(text)).toEqual({ state: "joined" });
    expect(kept.joins[0]).toMatchObject({ email: undefined });
  });

  it("where it is open to them, keeps the visit with the number's hash and the name, and answers the links", async () => {
    const { status, text } = await started({ ...whole, pass: "team" });
    expect(status).toBe(200);
    const answer = startReply.parse(JSON.parse(text));
    expect(answer.state).toBe("open");
    expect(answer.links?.telegram).toBe(
      "https://t.me/agent_test_bot?start=go_test-start-token"
    );
    expect(kept.joins).toEqual([]);
    expect(kept.visits).toHaveLength(1);
    expect(kept.visits[0]).toMatchObject({
      numberHash: "number-+61412345678",
      market: "au",
      country: "AU",
      callName: "Dhruv",
    });
    // An email is kept only on the waitlist (OBW2).
    expect(JSON.stringify(kept.visits[0])).not.toContain("example.com");
  });

  it("through a founder's invite link, opens the chat where the link would place the number, keeps the link on the visit, and gives no place (WD18)", async () => {
    // No team pass: Australia at `internal` is the waitlist to this number but for the link.
    const { status, text } = await started({
      ...whole,
      invite: "INV-ABCDEFGHJKMN",
    });
    expect(status).toBe(200);
    const answer = startReply.parse(JSON.parse(text));
    expect(answer.state).toBe("open");
    expect(answer.links?.telegram).toBe(
      "https://t.me/agent_test_bot?start=go_test-start-token"
    );
    expect(kept.linkAsked).toContain("inv-abcdefghjkmn");
    // The visit carries the link, so the friend's own message proving this number gives the place
    // (`placeThroughVisit`); the form itself, which anyone can send with any number, gives none.
    expect(kept.visits).toHaveLength(1);
    expect(kept.visits[0]).toMatchObject({
      numberHash: "number-+61412345678",
      inviteHash: "hash-inv-abcdefghjkmn",
      intent: "join",
    });
    expect(kept.friendPlaces).toBe(0);
    expect(kept.joins).toEqual([]);
    // Ten forms with ten made-up numbers spend nothing either.
    for (let at = 0; at < 10; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One form after another, as a script sends them.
      await started({
        ...whole,
        number: `+6141234${String(5600 + at)}`,
        invite: "inv-abcdefghjkmn",
      });
    }
    expect(kept.friendPlaces).toBe(0);
  });

  it("answers a form posted without script by the same rules: no link without the number", async () => {
    const form = (fields: Readonly<Partial<Record<keyof FormBody, string>>>) =>
      route("/portal/start").handler(
        new Request("https://example.com/portal/start", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(fields).toString(),
        }),
        { params: {} }
      );
    const bare = await form({
      start: whole.start,
      watch: whole.watch,
      device: "android",
      pass: "team",
    });
    expect(bare.status).toBe(400);
    const page = await bare.text();
    expect(page).not.toMatch(/t\.me|sms:/u);
    expect(page).toContain(words.missingNumber);
    expect(kept.visits).toEqual([]);
  });
});
