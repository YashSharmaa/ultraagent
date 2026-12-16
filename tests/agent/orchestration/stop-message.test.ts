/**
 * A browser job that stops part-way says what it pressed, what it did not do, why it stopped, and
 * what the person can do (CO-4), on real SQL through the job's real hand-back. The store run of
 * 2026-11-20 had the press line pushed behind "Want the rest?" and the options repeated under a
 * card already sent; cot3 said "Stopped at the options" with no word of why the press was held.
 * Made-up stores and people.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { seedRegistry } from "@tests/helpers/prompts";
import * as Database from "@db";
import { stageOutcomeSchema } from "@core/browser/stage";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, readTask, saveEvidence } from "@db/services/tasks";

const out = vi.hoisted(() => {
  const order: string[] = [];
  const results: { text: string; picturesFirst: boolean }[] = [];
  return { order, results };
});
const blobs = vi.hoisted(() => new Map<string, Uint8Array>());

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    text: string;
    beforeText?: () => Promise<void>;
  }) => {
    out.results.push({
      text: input.text,
      picturesFirst: input.beforeText !== undefined,
    });
    if (input.beforeText) await input.beforeText();
    out.order.push("words");
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/documents/files", async (original) => ({
  ...(await original<object>()),
  sendMadeFile: async (input: { file: { name: string } }) => {
    out.order.push(input.file.name);
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async (key: string) => blobs.get(key) },
        // The part "Want the rest?" would hold back read as extra detail, not asked for (QY4).
        llm: {
          decide: async () => ({
            answers: [
              {
                id: "cut_part_was_asked_for",
                value: false,
                probability: 0.1,
              },
            ],
          }),
        },
      }),
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.order.length = 0;
  out.results.length = 0;
});

const productPage = {
  url: "https://store.example/products/cabin-pro",
  text: "Cabin Pro | Store\nCabin Pro ₹14,999\nAdd to cart",
};

const keptOptions = JSON.stringify({
  heading: "Cabin bags on store.example",
  vertical: "product",
  offers: [
    {
      id: "o1",
      title: "Cabin Pro",
      supplier: "store.example",
      price: { amountMinor: 1_499_900, currency: "INR" },
      link: "https://store.example/products/cabin-pro",
    },
    {
      id: "o2",
      title: "Cabin Lite",
      supplier: "store.example",
      price: { amountMinor: 999_900, currency: "INR" },
      link: "https://store.example/products/cabin-lite",
    },
  ],
});

type Item = Parameters<typeof saveEvidence>[1]["items"][number];

/** The stage a job's record holds, parsed as the judge keeps it. */
function stageOf(items: readonly Item[]) {
  const item = items.findLast((one) => one.kind === "stage");
  return item === undefined
    ? undefined
    : stageOutcomeSchema.parse(JSON.parse(item.text));
}

async function storeJob(
  name: string,
  items: readonly Item[],
  /**
   * Their own words, whether its worker died rather than finished (NL2), and the record the
   * browser's kept card of options names, where one was kept with the job (OFC1, PCM25).
   */
  how: {
    readonly request?: string;
    readonly died?: boolean;
    readonly cardOf?: string;
  } = {}
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `person-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `person-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.browser;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${name}`,
    kind: "browser",
    label: "the Cabin Pro",
    request:
      how.request ??
      "Add the Cabin Pro to my cart on store.example and take it to the step before payment",
    assignment: "add the Cabin Pro to the cart on store.example",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, {
    taskId: id,
    items: [
      {
        id: "epage0",
        kind: "page",
        source: "browser_snapshot",
        url: productPage.url,
        text: productPage.text,
      },
      ...items,
    ],
  });
  if (how.cardOf !== undefined) {
    const blobKey = `made/${name}-card`;
    blobs.set(blobKey, new Uint8Array([137, 80, 78]));
    await createMadeFile(database, {
      id: randomUUID(),
      conversationId,
      userId: identity.userId,
      market: "dev",
      taskId: id,
      kind: "image",
      format: "png",
      title: "1. Cabin Pro · ₹14,999\n2. Cabin Lite · ₹9,999",
      name: "options.png",
      mediaType: "image/png",
      bytes: 3,
      blobKey,
      page: { checkedAt: Date.now(), sources: [], drawnFrom: how.cardOf },
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  }
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  if (how.died === true) {
    // The stale sweep's end for a worker that died where it may have pressed (NL2): no report.
    await moveTask(database, {
      taskId: id,
      to: "failed",
      now,
      stopReason: "worker_died",
    });
  } else {
    await moveTask(database, { taskId: id, to: "judging", now });
    await moveTask(database, {
      taskId: id,
      to: "done",
      now,
      verdict: "fail",
      judged: {
        kept: [],
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: true,
        // The judge keeps the stage the browser's record holds, as it does on a real job.
        stage: stageOf(items),
      },
    });
  }
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  await deliverIfFinished(row.rootId);
  return out.results.at(-1)?.text ?? "";
}

const options: Item = {
  id: "eopts",
  kind: "options",
  source: "report_options",
  url: "https://store.example/products/cabin-pro",
  text: keptOptions,
};

const stage = (value: {
  readonly stage: string;
  readonly pressed?: string;
}): Item => ({
  id: `estage-${value.stage}`,
  kind: "stage",
  source: "browser_stage",
  url: productPage.url,
  text: JSON.stringify({
    merchant: "store.example",
    total: null,
    currency: null,
    what_is_left: "check the cart",
    ...value,
  }),
});

describe("a job that stops part-way says what it pressed and why it stopped (CO-4)", () => {
  it("leads with the press, says where to check the cart, and does not repeat the card that goes with it", async () => {
    const text = await storeJob(
      "pressed",
      [
        options,
        {
          id: "epage1",
          kind: "page",
          source: "browser_snapshot",
          url: "https://store.example/cart?step=1",
          text: "Your cart | Store\nCabin Pro ₹14,999",
        },
        stage({ stage: "unconfirmed", pressed: "Add to cart" }),
      ],
      { cardOf: "eopts" }
    );
    expect(text.split("\n")[0]).toBe(
      'I pressed "Add to cart" on store.example but couldn\'t confirm it went into your cart. Please check your cart before trying again: https://store.example/cart'
    );
    // The card goes with these words (PCM25): its list is not said again.
    expect(out.order).toContain("options.png");
    expect(text).not.toMatch(/^1\. /mu);
    expect(text).not.toContain("Cabin Lite");
  });

  it("with no cart page read, the cart line gives the store's front page", async () => {
    const text = await storeJob("pressed-front", [
      options,
      stage({ stage: "unconfirmed", pressed: "Add to Shopping Cart" }),
    ]);
    expect(text.split("\n")[0]).toBe(
      'I pressed "Add to Shopping Cart" on store.example but couldn\'t confirm it went into your cart. Please check your cart before trying again: https://store.example/'
    );
  });

  it("never says a press that pays went into the cart: its own line stands", async () => {
    const text = await storeJob("pressed-pays", [
      options,
      stage({ stage: "unconfirmed", pressed: "Add to cart and pay" }),
    ]);
    expect(text).not.toContain("went into your cart");
    expect(text).toContain(
      'I pressed "Add to cart and pay" but couldn\'t confirm it went through'
    );
  });

  it("says the site asked the browser to slow down, with the minutes and the link", async () => {
    const text = await storeJob("paced", [
      options,
      stage({ stage: "search" }),
      {
        id: "paced-store.example",
        kind: "refused",
        source: "browser_paced",
        url: "https://store.example/",
        text: JSON.stringify({ site: "store.example", by: "site", minutes: 4 }),
      },
    ]);
    expect(text).toContain(
      "store.example asked my browser to slow down, so I stopped there. You can try again in about 4 minutes, or open it yourself: https://store.example/"
    );
    expect(text).not.toContain("visited a lot");
    expect(text.indexOf("slow down")).toBeLessThan(
      text.includes("Want the rest?") ? text.indexOf("Want the rest?") : 10_000
    );
  });

  it("says our own pacing is ours, and never that this one site was opened a lot: the budget spent may be the person's, across every site (G7V5)", async () => {
    const text = await storeJob("paced-us", [
      stage({ stage: "search" }),
      {
        id: "paced-us-store.example",
        kind: "refused",
        source: "browser_paced",
        url: "https://store.example/",
        text: JSON.stringify({ site: "store.example", by: "us", minutes: 1 }),
      },
    ]);
    expect(text).toContain(
      "I'd opened a lot of pages just then, so I held off on store.example to go easy. You can open it yourself: https://store.example/"
    );
    expect(text).not.toContain("opened store.example a lot");
  });

  it.each([
    [
      "not_screened",
      "I couldn't check everything I read along the way for planted instructions",
    ],
    [
      "attack_found",
      "something I read along the way looked like it was meant to steer me",
    ],
  ] as const)(
    "says a press held by the screen (%s) was not made, and why",
    async (reason, why) => {
      const text = await storeJob(`held-${reason}`, [
        options,
        stage({ stage: "search" }),
        {
          id: `screen-held-${reason}`,
          kind: "tool_result",
          source: "screen_hold",
          url: productPage.url,
          text: JSON.stringify({
            site: "store.example",
            button: "Add to cart",
            reason,
          }),
        },
      ]);
      expect(text).toContain(
        `I didn't press "Add to cart" on store.example: ${why}, and I won't press it without your yes.`
      );
    }
  );

  it("says no held press once that press was made after their yes", async () => {
    const text = await storeJob("held-then-pressed", [
      options,
      {
        id: "screen-held-x",
        kind: "tool_result",
        source: "screen_hold",
        url: productPage.url,
        text: JSON.stringify({
          site: "store.example",
          button: "Add to cart",
          reason: "not_screened",
        }),
      },
      {
        id: "press-abc",
        kind: "tool_result",
        source: "browser_act",
        url: productPage.url,
        text: 'Pressed "Add to cart" on store.example once, after they said yes. The page showed a total of nothing.',
      },
      stage({ stage: "cart" }),
    ]);
    expect(text).not.toContain("I didn't press");
  });
});

// The job lane's "work that can change something is not done twice" (e2e-tasks, open since
// v0.30.0): a press nothing confirmed, on a job whose words asked to book nothing, went out as
// "I lost a pressed job partway through ... Want me to start it again?", the press unsaid and a
// second try offered. FRS3 keeps a look-only ask's progress unsaid; a press is not progress.
describe("a press nothing confirmed is said whatever the ask (VC1, NL2, TF1)", () => {
  const lookOnly = "use a browser to look at the Cabin Pro on store.example";

  it("says the press and offers no second try when the worker died after it", async () => {
    const text = await storeJob(
      "died-look-only",
      [stage({ stage: "unconfirmed", pressed: "Place order" })],
      { request: lookOnly, died: true }
    );
    expect(text).toContain(
      'I pressed "Place order" but couldn\'t confirm it went through. Please check before trying again.'
    );
    expect(text).not.toMatch(/start it again|try again\?/iu);
  });

  it("says the press on a look-only job that finished, too", async () => {
    const text = await storeJob(
      "done-look-only",
      [stage({ stage: "unconfirmed", pressed: "Place order" })],
      { request: lookOnly }
    );
    expect(text).toContain(
      'I pressed "Place order" but couldn\'t confirm it went through'
    );
  });

  it("still keeps a look-only ask's progress unsaid (FRS3)", async () => {
    const text = await storeJob(
      "progress-look-only",
      [stage({ stage: "search" })],
      { request: lookOnly }
    );
    expect(text).not.toContain("Stopped at the options");
  });
});

// ROWS ALREADY KEPT: jobs a v0.24.1 bot left done but not yet handed back, as it wrote them (no
// `screen_hold`, no `browser_paced`, a page item with no address), handed back by this release.
describe("jobs v0.24.1 left undelivered, handed back by this release (CO-4)", () => {
  it("adds no held press and no paced site to any of them, and changes only the lines it names", async () => {
    const planted = {
      // A stop at the search with a page read: nothing of CO-4 applies.
      plain: await storeJob("kept-plain", [
        {
          id: "epage-noaddress",
          kind: "page",
          source: "browser_snapshot",
          text: "Cabin Pro ₹14,999",
        },
        stage({ stage: "search" }),
      ]),
      // The browser's own options card goes with the words, kept with the job since PCM25: its
      // list is not said again.
      card: await storeJob("kept-card", [options, stage({ stage: "search" })], {
        cardOf: "eopts",
      }),
      // An unconfirmed cart add: the cart line, with the store's front page.
      cart: await storeJob(
        "kept-cart",
        [options, stage({ stage: "unconfirmed", pressed: "Add to cart" })],
        { cardOf: "eopts" }
      ),
      // Its card sent live by a release before PCM25, so no file is kept: no card goes with these
      // words, and the list is said, once more where the old card did reach them (PCM30's cost).
      cardLive: await storeJob("kept-card-live", [
        options,
        stage({ stage: "search" }),
      ]),
      // An unconfirmed press that commits: today's line, now ahead of what it found.
      order: await storeJob("kept-order", [
        stage({ stage: "unconfirmed", pressed: "Place order" }),
      ]),
    };
    const header =
      "I couldn't back up everything I found on the Cabin Pro, so here's what I'd found only as each page showed it.";
    // The count on this planted set: 4 of the first 4 change their order (the stage line now leads,
    // where v0.24.1 put the header first); 1 says the cart line in place of "went through"; 2 (card
    // and cart, whose cards go with the words) no longer list the options again, and the fifth, whose
    // card went live with no file kept, lists them (PCM30); none gains a held press or a paced site.
    expect(planted).toEqual({
      plain: `Stopped at the options on store.example, nothing booked.\n${header}\nMy browser got as far as Cabin Pro (store.example).`,
      card: `Stopped at the options on store.example, nothing booked.\n${header}\nMy browser got as far as Cabin Pro (store.example).`,
      cardLive: `Stopped at the options on store.example, nothing booked.\n${header}\n1. Cabin Pro · ₹14,999 · store.example\nhttps://store.example/products/cabin-pro\n2. Cabin Lite · ₹9,999 · store.example (cheapest)\nhttps://store.example/products/cabin-lite\nMy browser got as far as Cabin Pro (store.example).`,
      cart: `I pressed "Add to cart" on store.example but couldn't confirm it went into your cart. Please check your cart before trying again: https://store.example/\n${header}\nWant the rest?`,
      order: `I pressed "Place order" but couldn't confirm it went through. Please check before trying again.\n${header}\nWant the rest?`,
    });
    for (const text of Object.values(planted)) {
      expect(text).not.toMatch(
        /I didn't press|asked my browser to slow down|a lot just then/u
      );
    }
  });
});
