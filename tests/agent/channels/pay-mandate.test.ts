/**
 * A payment permission's own page (agent protocols, P6; AP2's non-agentic trusted surface,
 * AGB-p6-p7-3), on the real channel, a real desk on the in-memory book and the real config: the
 * page shows the limits in the desk's own words; only its own form's "Turn it on" turns the draft
 * on, once, for exactly the terms the link was signed for; a preview's GET, another site's post, a
 * changed permission, a forged or ended link and a market without the switches turn nothing on.
 */
import type * as EveChannels from "eve/channels";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryPaymentBook } from "@core/pay-mandates/ledger";
import { mandatePageToken } from "@core/pay-mandates/page";
import { PaymentDesk } from "@core/pay-mandates/desk";
import type { PaymentCrypto } from "@core/pay-mandates/canonical";
import { testCrypto, testSettings } from "@tests/pay-mandates/kit";

const origin = "https://agent.example";

interface Kit {
  crypto: PaymentCrypto;
  desk: PaymentDesk;
  book: MemoryPaymentBook;
}

interface State {
  /** Made fresh for each test, before any route runs. */
  kit: Kit | undefined;
  /** The switches the page reads, in the one market these tests use. */
  switches: { paymentRails: boolean; ap2Mandates: boolean };
  now: number;
}

const state = vi.hoisted((): State => ({
  kit: undefined,
  switches: { paymentRails: true, ap2Mandates: true },
  now: 0,
}));

function kit() {
  if (state.kit === undefined) throw new Error("No desk yet.");
  return state.kit;
}

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@shared/environment/origin", () => ({
  publicOrigin: () => origin,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: async () => true,
}));
vi.mock("@compose/production", async () => {
  const { default: file } = await import("@config/control-plane");
  return {
    mandatePageCrypto: () => kit().crypto,
    paymentDeskFor: async () => kit().desk,
    productionComposition: {
      stackFor: () => ({}),
      source: {
        effective: async () => ({
          plane: {
            ...file,
            markets: {
              ...file.markets,
              us: {
                ...file.markets.us,
                features: { ...file.markets.us?.features, ...state.switches },
              },
            },
          },
        }),
      },
    },
  };
});

const { default: channel } = await import("@agent/channels/pay-mandate");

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
// SAFETY: `defineChannel` is mocked above to return its definition unchanged.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = channel as unknown as CapturedDefinition;

function route(method: string, path: string) {
  const found = routes.find(
    (candidate) => candidate.method === method && candidate.path === path
  );
  if (!found) throw new Error(`No route ${method} ${path}`);
  return found;
}

async function open(token: string) {
  return route("GET", "/pay/mandate/:token").handler(
    new Request(`${origin}/pay/mandate/${token}`),
    { params: { token } }
  );
}

async function answer(
  token: string,
  said: "confirm" | "decline",
  from: string | null = origin
) {
  const headers = new Headers({
    "content-type": "application/x-www-form-urlencoded",
  });
  if (from !== null) headers.set("origin", from);
  return route("POST", "/pay/mandate").handler(
    new Request(`${origin}/pay/mandate`, {
      method: "POST",
      headers,
      body: new URLSearchParams({ token, answer: said }).toString(),
    }),
    { params: {} }
  );
}

async function drafted() {
  const proposed = await kit().desk.proposeMandate({
    personRef: "person-ref-page",
    proposal: {
      description: "Dinners at Le Petit",
      payees: [{ id: "https://le-petit.example.test", name: "Le Petit" }],
      currency: "USD",
      perPaymentMaxMinor: 15_000,
      budgetMinor: 40_000,
      kind: "recurring",
      frequency: "MONTHLY",
      expiresAt: "2027-02-14T00:00:00Z",
    },
  });
  if (proposed.kind !== "confirm") throw new Error("no draft");
  return {
    proposed,
    token: mandatePageToken({
      crypto: kit().crypto,
      mandate: { id: proposed.mandateId, termsHash: proposed.termsHash },
      market: "us",
      endsAt: state.now + 15 * 60_000,
    }),
  };
}

const statusOf = async (id: string) =>
  (await kit().desk.mandateById(id))?.status;

beforeEach(() => {
  state.now = Date.now();
  const crypto = testCrypto();
  const book = new MemoryPaymentBook();
  state.kit = {
    crypto,
    book,
    desk: new PaymentDesk({
      book,
      providers: new Map(),
      crypto,
      config: testSettings(),
      now: () => state.now,
    }),
  };
  state.switches = { paymentRails: true, ap2Mandates: true };
});

describe("a payment permission's own page", () => {
  it("shows the limits in the desk's own words, and a preview's GET turns nothing on", async () => {
    const { proposed, token } = await drafted();
    const page = await open(token);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Le Petit");
    expect(html).toContain("Turn it on");
    expect(html).toContain('action="/pay/mandate"');
    expect(page.headers.get("content-security-policy")).toContain(
      "form-action 'self'"
    );
    expect(await statusOf(proposed.mandateId)).toBe("draft");
  });

  it("turns the draft on with its own form's yes, once, and the record carries AP2's open mandate", async () => {
    const { proposed, token } = await drafted();
    const first = await answer(token, "confirm");
    expect(first.status).toBe(200);
    expect(await first.text()).toContain("It&#39;s on");
    expect(await statusOf(proposed.mandateId)).toBe("active");
    const records = await kit().book.recordsOf("person-ref-page");
    expect(records.map(({ record }) => record.kind)).toEqual([
      "mandate_confirmed",
    ]);
    expect(records[0]?.ap2).toMatch(/~$/u);
    // The same link again finds it on already, and signs nothing more.
    expect(await (await answer(token, "confirm")).text()).toContain(
      "Already on"
    );
    expect(await kit().book.recordsOf("person-ref-page")).toHaveLength(1);
  });

  it("turns nothing on for Not now, another site's post, or a post with no origin", async () => {
    const { proposed, token } = await drafted();
    expect(await (await answer(token, "decline")).text()).toContain(
      "Not turned on"
    );
    expect(
      (await answer(token, "confirm", "https://evil.example")).status
    ).toBe(403);
    expect((await answer(token, "confirm", null)).status).toBe(403);
    expect(await statusOf(proposed.mandateId)).toBe("draft");
  });

  it("refuses a forged link, an ended one, and one whose permission changed since", async () => {
    const { proposed, token } = await drafted();
    const forged = mandatePageToken({
      crypto: testCrypto(),
      mandate: { id: proposed.mandateId, termsHash: proposed.termsHash },
      market: "us",
      endsAt: state.now + 60_000,
    });
    expect((await answer(forged, "confirm")).status).toBe(410);
    const changed = mandatePageToken({
      crypto: kit().crypto,
      mandate: { id: proposed.mandateId, termsHash: "0".repeat(64) },
      market: "us",
      endsAt: state.now + 60_000,
    });
    expect((await answer(changed, "confirm")).status).toBe(409);
    const ended = mandatePageToken({
      crypto: kit().crypto,
      mandate: { id: proposed.mandateId, termsHash: proposed.termsHash },
      market: "us",
      endsAt: Date.now() - 1000,
    });
    expect((await answer(ended, "confirm")).status).toBe(410);
    expect((await open(`${token}x`)).status).toBe(410);
    expect(await statusOf(proposed.mandateId)).toBe("draft");
  });

  it("is not there where the market has either switch off", async () => {
    const { proposed, token } = await drafted();
    state.switches = { paymentRails: true, ap2Mandates: false };
    expect((await open(token)).status).toBe(404);
    expect((await answer(token, "confirm")).status).toBe(404);
    state.switches = { paymentRails: false, ap2Mandates: true };
    expect((await answer(token, "confirm")).status).toBe(404);
    expect(await statusOf(proposed.mandateId)).toBe("draft");
  });
});
