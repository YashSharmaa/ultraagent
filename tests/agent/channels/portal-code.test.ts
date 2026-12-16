/**
 * The sign-up page's code by text on the agent's own routes (`agent/channels/portal.ts`; the
 * founder, 2026-11-26; decisions SMS1 to SMS5): `code` sends six digits only past the page's gate,
 * the pumping guard and the limits per number and per country, answers every number of a kind
 * alike, and says `no_text` where no code sender can serve, so the page goes on by the chat's own
 * proof (SMS4); `verify` shows the way in only on the right code, under a fresh link that carries
 * the proved number, and puts a proved number on the waitlist where the market is not open. The
 * code service, the request windows and the sender are fakes at their own boundaries. Made-up
 * numbers.
 */
import type * as EveChannels from "eve/channels";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { signUpCode } from "@config/settings";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import type { SmsCodeRequest, SmsCodeSent } from "@core/ports/sms-code";
import type { CodeCheck } from "@core/portal/code";
import type { PortalFacts } from "@db/services/portal";
import type { WaitlistJoin } from "@db/services/waitlist";

/** What the fakes below saw and will answer, reset before each test. */
interface Kept {
  visits: PortalFacts[];
  joins: WaitlistJoin[];
  sent: SmsCodeRequest[];
  opened: { readonly numberHash: string; readonly country: string }[];
  dropped: number;
  proofs: {
    readonly startHash: string;
    readonly e164: string;
    readonly expiresAt: Date;
  }[];
  /** The vendor's references noted, by the number's keyed hash (SMS11). */
  references: {
    readonly numberHash: string;
    readonly reference: string;
    readonly expiresAt: Date;
  }[];
  /** What the number's last code still pending there is, as the code service reads it. */
  pendingReference: string | undefined;
  slots: string[];
  refuseDoors: Set<string>;
  /** Whether a code sender has its keys here. */
  senderReady: boolean;
  sendAnswer: SmsCodeSent;
  waitingSentAt: number | undefined;
  check: CodeCheck;
  /** Each point the routes counted, by name and labels. */
  metrics: {
    readonly name: string;
    readonly labels: Readonly<Record<string, string>>;
  }[];
}

const kept = vi.hoisted((): Kept => ({
  visits: [],
  joins: [],
  sent: [],
  opened: [],
  dropped: 0,
  proofs: [],
  references: [],
  pendingReference: undefined,
  slots: [],
  refuseDoors: new Set<string>(),
  senderReady: true,
  sendAnswer: { kind: "sent" },
  waitingSentAt: undefined,
  check: { outcome: "gone" },
  metrics: [],
}));

const codeReply = z.object({
  state: z.string(),
  seconds: z.number().optional(),
  minutes: z.number().optional(),
  resendSeconds: z.number().optional(),
  left: z.number().optional(),
  links: z.object({ telegram: z.string().optional() }).optional(),
  start: z.string().optional(),
});

/** Australia where the founders stand: `internal`, where FD1 turns `smsSignUp` on. */
const effective = buildEffectiveControlPlane({
  file: controlPlane,
  declarations: adapterRegistry.map((definition) => definition.handling),
  layers: [
    parseEnvOverrides(JSON.stringify({ "markets.au.status": "internal" })),
  ],
});

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: (
    name: string,
    _value: number,
    labels: Readonly<Record<string, string>> = {}
  ) => {
    kept.metrics.push({ name, labels });
  },
}));
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: (
    ...[, window]: readonly [unknown, { readonly door: string }]
  ) => {
    kept.slots.push(window.door);
    return Promise.resolve(!kept.refuseDoors.has(window.door));
  },
}));
vi.mock("@db/services/beta", () => ({
  grantHolds: () => Promise.resolve(false),
  inviteCodeHash: (code: string) => code,
  inviteCounts: () => Promise.resolve({ taken: 0, takenByThem: 0 }),
  inviteForPage: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/portal", () => ({
  portalVisitState: () => Promise.resolve(undefined),
  releasePortalWatch: () => Promise.resolve(),
  recordPortalVisit: (...[, visit]: readonly [unknown, PortalFacts]) => {
    kept.visits.push(visit);
    return Promise.resolve();
  },
}));
vi.mock("@db/services/sign-up-code", () => ({
  signUpCodeWaiting: () =>
    Promise.resolve(
      kept.waitingSentAt === undefined
        ? undefined
        : { sentAt: kept.waitingSentAt }
    ),
  openSignUpCode: (
    ...[, input]: readonly [
      unknown,
      { readonly numberHash: string; readonly country: string },
    ]
  ) => {
    kept.opened.push({ numberHash: input.numberHash, country: input.country });
    return Promise.resolve({ code: "123456" });
  },
  noteSignUpCodeReference: (
    ...[, input]: readonly [
      unknown,
      {
        readonly numberHash: string;
        readonly reference: string;
        readonly expiresAt: Date;
      },
    ]
  ) => {
    kept.references.push({
      numberHash: input.numberHash,
      reference: input.reference,
      expiresAt: input.expiresAt,
    });
    return Promise.resolve();
  },
  pendingSignUpCodeReference: () => Promise.resolve(kept.pendingReference),
  dropSignUpCode: () => {
    kept.dropped += 1;
    return Promise.resolve();
  },
  checkSignUpCode: () => Promise.resolve(kept.check),
  keepProvedNumber: (
    ...[, input]: readonly [
      unknown,
      {
        readonly startHash: string;
        readonly e164: string;
        readonly expiresAt: Date;
      },
    ]
  ) => {
    kept.proofs.push({
      startHash: input.startHash,
      e164: input.e164,
      expiresAt: input.expiresAt,
    });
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
    // The deployment's stack: a code sender with its keys, or none.
    stackFor: () => ({
      available: (port: string) =>
        Promise.resolve(port === "sms-code" && kept.senderReady),
      smsCode: {
        sendCode: (request: SmsCodeRequest) => {
          kept.sent.push(request);
          return Promise.resolve(kept.sendAnswer);
        },
        codeConfirmed: () => Promise.resolve(),
      },
    }),
  },
}));
vi.mock("@agent/lib/messaging/portal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mintVisit: (now: number, lifeMs = 60_000) =>
    Promise.resolve({
      token: "go_fresh-proved-start",
      ref: "XYZ789",
      watch: "v".repeat(32),
      expiresAt: now + lifeMs,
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
    handler(
      request: Request,
      context: { params: Record<string, string> }
    ): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = channel as unknown as CapturedDefinition;

const form = {
  start: "go_test-start-token",
  watch: "w".repeat(32),
  number: "+61412345678",
  device: "android",
  pass: "team",
};

/** A JSON body as the page's script posts it: its form's fields, and a code where it checks one. */
type PostedBody = Readonly<
  Record<string, string | number | boolean | readonly string[] | undefined>
>;

async function posted(path: string, body: PostedBody) {
  const found = routes.find((candidate) => candidate.path === path);
  if (!found) throw new Error(`No route ${path}.`);
  const response = await found.handler(
    new Request(`https://example.com${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: {} }
  );
  const text = await response.text();
  return {
    status: response.status,
    text,
    answer: codeReply.parse(JSON.parse(text)),
  };
}

beforeEach(() => {
  kept.visits.length = 0;
  kept.joins.length = 0;
  kept.sent.length = 0;
  kept.opened.length = 0;
  kept.proofs.length = 0;
  kept.references.length = 0;
  kept.pendingReference = undefined;
  kept.slots.length = 0;
  kept.dropped = 0;
  kept.refuseDoors.clear();
  kept.senderReady = true;
  kept.sendAnswer = { kind: "sent" };
  kept.waitingSentAt = undefined;
  kept.check = { outcome: "gone" };
  kept.metrics.length = 0;
});

describe("a code by text (SMS1, SMS5)", () => {
  it("sends six digits to the typed number and keeps no visit and no link before the code", async () => {
    const { answer, text } = await posted("/portal/code", form);
    expect(answer).toEqual({
      state: "sent",
      minutes: signUpCode.codeMinutes,
      resendSeconds: signUpCode.resendSeconds,
    });
    expect(kept.sent).toEqual([
      expect.objectContaining({ to: "+61412345678", code: "123456" }),
    ]);
    // Kept under the number's keyed hash, never the number.
    expect(kept.opened).toEqual([
      { numberHash: "sign-up-code:+61412345678", country: "AU" },
    ]);
    expect(kept.visits).toEqual([]);
    expect(text).not.toMatch(/t\.me|sms:|123456/u);
  });

  // The cold check's Locale finding: the trust page's row says the number and the code go, and
  // nothing else about the person, so the page's language never reaches the sender.
  it("hands the sender the number and the code alone, never the page's language", async () => {
    await posted("/portal/code", { ...form, languages: ["en-AU"] });
    expect(kept.sent).toEqual([{ to: "+61412345678", code: "123456" }]);
  });

  // The cold check's first finding: a verification service keeps one pending code per number, so
  // a new code from any page names the one before for the sender to let go, and the new one's
  // reference is kept by the number for the vendor's window.
  it("names the number's last code still pending to the sender, and keeps the new one's reference by the number", async () => {
    kept.pendingReference = "VE-before";
    kept.sendAnswer = { kind: "sent", reference: "VE-after" };
    const before = Date.now();
    await posted("/portal/code", form);
    expect(kept.sent).toEqual([
      { to: "+61412345678", code: "123456", replaces: "VE-before" },
    ]);
    expect(
      kept.references.map(({ numberHash, reference }) => ({
        numberHash,
        reference,
      }))
    ).toEqual([
      { numberHash: "sign-up-code:+61412345678", reference: "VE-after" },
    ]);
    const window = (kept.references[0]?.expiresAt.getTime() ?? 0) - before;
    expect(window).toBeGreaterThanOrEqual(signUpCode.codeMinutes * 60_000);
  });

  it("answers any number of the same kind alike, so nothing says whether anyone holds it", async () => {
    const one = await posted("/portal/code", form);
    const other = await posted("/portal/code", {
      ...form,
      number: "+61498765432",
    });
    expect(other.status).toBe(one.status);
    expect(other.text).toBe(one.text);
  });

  it("says no_text and sends nothing where no code sender has its keys, so the page keeps the chat's proof (SMS4)", async () => {
    kept.senderReady = false;
    const { answer } = await posted("/portal/code", form);
    expect(answer).toEqual({ state: "no_text" });
    expect(kept.sent).toEqual([]);
    expect(kept.opened).toEqual([]);
  });

  // The second cold check: "not a mobile" was final, so a number no text reaches had no way in at
  // all. It goes on by the chat's own proof, which texts nothing (SMS4, SMS14).
  it("sends nothing to a premium or fixed-line number (the pumping guard), takes no window for it, and goes on by the chat's proof", async () => {
    for (const number of ["+611900123456", "+61299990000"]) {
      /* oxlint-disable eslint/no-await-in-loop -- One number at a time. */
      const { answer, status } = await posted("/portal/code", {
        ...form,
        number,
      });
      /* oxlint-enable eslint/no-await-in-loop */
      expect(status).toBe(200);
      expect(answer).toEqual({ state: "no_text" });
    }
    expect(kept.sent).toEqual([]);
    expect(kept.slots).toEqual([]);
    expect(kept.metrics).toContainEqual({
      name: "portal.code",
      labels: { state: "no_text", reason: "number" },
    });
  });

  it("sends nothing where the market is not open and its box is not ticked, and nothing to a held place", async () => {
    const closed = await posted("/portal/code", { ...form, pass: undefined });
    expect(closed.answer).toEqual({ state: "needs_consent" });
    const nobody = await posted("/portal/code", {
      ...form,
      number: "+442079460958",
    });
    expect(["held", "denied"]).toContain(nobody.answer.state);
    expect(kept.sent).toEqual([]);
    expect(kept.slots).toEqual([]);
  });

  it("holds the resend gap for the page that asked, and sends nothing past the limits per network and per number", async () => {
    kept.waitingSentAt = Date.now() - 5000;
    const soon = await posted("/portal/code", form);
    expect(soon.answer.state).toBe("wait");
    expect(soon.answer.seconds).toBeGreaterThan(0);
    expect(soon.answer.seconds).toBeLessThanOrEqual(signUpCode.resendSeconds);
    kept.waitingSentAt = undefined;
    kept.refuseDoors.add("portal_code");
    expect((await posted("/portal/code", form)).answer.state).not.toBe("sent");
    kept.refuseDoors.clear();
    kept.refuseDoors.add("portal_code_number");
    expect((await posted("/portal/code", form)).answer.state).not.toBe("sent");
    expect(kept.sent).toEqual([]);
  });

  // The second cold check: past the network's hour (a carrier's shared address, an office) the
  // page said busy, and past the number's hour, on a fresh page, "a code was sent to this number
  // recently", which told anyone the number had been texted and left no way in for up to an hour.
  // Both go on by the chat's own proof now, as the day's and the country's ceilings do (SMS14).
  it("goes on by the chat's own proof past the network's hour and the number's hour, saying nothing of the number", async () => {
    for (const door of ["portal_code", "portal_code_number"]) {
      kept.refuseDoors.clear();
      kept.refuseDoors.add(door);
      /* oxlint-disable eslint/no-await-in-loop -- One limit at a time. */
      const { answer, status } = await posted("/portal/code", form);
      /* oxlint-enable eslint/no-await-in-loop */
      expect({ door, status, answer }).toEqual({
        door,
        status: 200,
        answer: { state: "no_text" },
      });
    }
    expect(kept.sent).toEqual([]);
    expect(kept.opened).toEqual([]);
  });

  // The second cold check: a join to the waitlist cost a text or two, though the list keeps
  // nothing of the proof and `/portal/start` lists a number with no code. No code goes there now:
  // the page lists the number by start, as it does where no code sender is set up (SMS4, SMS14).
  it("texts nothing on the waitlist's path: past the box, the page goes on to list the number by start", async () => {
    const { answer } = await posted("/portal/code", {
      ...form,
      pass: undefined,
      consent: true,
    });
    expect(answer).toEqual({ state: "no_text" });
    expect(kept.sent).toEqual([]);
    expect(kept.opened).toEqual([]);
    expect(kept.slots).toEqual([]);
    // Without the box ticked it still asks for it first.
    expect(
      (await posted("/portal/code", { ...form, pass: undefined })).answer
    ).toEqual({ state: "needs_consent" });
  });

  it("stops at a country's hour ceiling and goes on without a code, so pumping meets a cap", async () => {
    kept.refuseDoors.add("portal_code_country");
    const { answer } = await posted("/portal/code", form);
    expect(answer).toEqual({ state: "no_text" });
    expect(kept.sent).toEqual([]);
  });

  // An hour's ceiling alone lets a slow pump run all day at it: the day's ceiling, per country and
  // for all of them, bounds what a day of codes can cost, and a real person still gets in by the
  // chat's own proof (SMS4, SMS5).
  it("stops at a day's ceiling too, so a pump spread over the hours meets a cap", async () => {
    kept.refuseDoors.add("portal_code_day");
    const { answer } = await posted("/portal/code", form);
    expect(answer).toEqual({ state: "no_text" });
    expect(kept.sent).toEqual([]);
    expect(kept.slots).toContain("portal_code_country");
  });

  // The cold check's pumping finding: four an hour per number let one number be texted 96 times a
  // day. Past a number's day the page goes on by the chat's own proof, which texts nothing (SMS4).
  it("stops at a number's day ceiling, so no one number is texted all day, and goes on by the chat's proof", async () => {
    expect(signUpCode.limits.numberDay.perSource).toBeLessThanOrEqual(8);
    kept.refuseDoors.add("portal_code_number_day");
    const { answer } = await posted("/portal/code", form);
    expect(answer).toEqual({ state: "no_text" });
    expect(kept.sent).toEqual([]);
    expect(kept.slots).toContain("portal_code_number");
  });

  it("drops a code the sender refused, and says no_text", async () => {
    kept.sendAnswer = { kind: "refused", reason: "number" };
    const { answer } = await posted("/portal/code", form);
    expect(answer).toEqual({ state: "no_text" });
    expect(kept.dropped).toBe(1);
  });

  // A service not set up for our own code (Verify's 60204) refuses every send, and the page goes
  // on by the chat's proof, so nothing a person sees says so: the count says why, by kind only.
  it("counts why a sender refused, by kind only, so a setup to fix shows on the console", async () => {
    kept.sendAnswer = { kind: "refused", reason: "setup" };
    await posted("/portal/code", form);
    expect(kept.metrics).toContainEqual({
      name: "portal.code",
      labels: { state: "no_text", reason: "setup" },
    });
    expect(JSON.stringify(kept.metrics)).not.toContain(form.number);
  });
});

describe("the code typed back (SMS1)", () => {
  it("says a wrong code and the tries left, and shows no way in", async () => {
    kept.check = { outcome: "wrong", left: 4 };
    const { answer, text } = await posted("/portal/verify", {
      ...form,
      code: "000000",
    });
    expect(answer).toEqual({ state: "wrong", left: 4 });
    expect(text).not.toMatch(/t\.me|sms:/u);
    expect(kept.visits).toEqual([]);
    expect(kept.proofs).toEqual([]);
  });

  it("shows nothing for a code that is gone or locked", async () => {
    kept.check = { outcome: "locked" };
    expect(
      (await posted("/portal/verify", { ...form, code: "123456" })).answer
    ).toEqual({ state: "locked" });
    kept.check = { outcome: "gone" };
    expect(
      (await posted("/portal/verify", { ...form, code: "123456" })).answer
    ).toEqual({ state: "gone" });
    expect(kept.visits).toEqual([]);
  });

  it("on the right code, answers a fresh start link whose proof is the typed number, kept beside it", async () => {
    kept.check = { outcome: "right", market: "au", country: "AU" };
    const { answer } = await posted("/portal/verify", {
      ...form,
      code: "123 456",
    });
    expect(answer.state).toBe("open");
    expect(answer.links?.telegram).toBe(
      "https://t.me/agent_test_bot?start=go_fresh-proved-start"
    );
    expect(kept.visits).toHaveLength(1);
    expect(kept.proofs).toEqual([
      {
        startHash: kept.visits[0]?.startHash,
        e164: "+61412345678",
        expiresAt: kept.visits[0]?.expiresAt,
      },
    ]);
  });

  // The cold check's iMessage finding: the proved visit is kept under the fresh start tag, so the
  // page's tap must name that one, or the tap that is the iPhone's yes is never kept (OBW6).
  it("names the fresh start tag the proved visit is kept under, for the page's tap", async () => {
    kept.check = { outcome: "right", market: "au", country: "AU" };
    const { answer } = await posted("/portal/verify", {
      ...form,
      code: "123456",
    });
    expect(answer.start).toBe("go_fresh-proved-start");
  });

  // The cold check's bearer link: the link is a bearer token until a chat's yes takes it, so it
  // lasts no longer than a person needs to tap it.
  it("gives the proved link and its proof no more than the code's own minutes", async () => {
    expect(signUpCode.linkMinutes).toBeLessThanOrEqual(signUpCode.codeMinutes);
    kept.check = { outcome: "right", market: "au", country: "AU" };
    const before = Date.now();
    await posted("/portal/verify", { ...form, code: "123456" });
    const life = (kept.proofs[0]?.expiresAt.getTime() ?? 0) - before;
    expect(life).toBeLessThanOrEqual(signUpCode.linkMinutes * 60_000 + 1000);
  });

  it("puts a proved number on the waitlist where the market is not open, with no link", async () => {
    kept.check = { outcome: "right", market: "au", country: "AU" };
    const { answer, text } = await posted("/portal/verify", {
      ...form,
      pass: undefined,
      consent: true,
      code: "123456",
    });
    expect(answer).toEqual({ state: "joined" });
    expect(text).not.toMatch(/t\.me|sms:/u);
    expect(kept.joins).toHaveLength(1);
    expect(kept.visits).toEqual([]);
    expect(kept.proofs).toEqual([]);
  });
});
