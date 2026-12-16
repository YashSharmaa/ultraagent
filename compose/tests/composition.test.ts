/**
 * Real wiring: the real gate, source, recorder and engine, with fixture adapters
 * talking to a real local HTTP server standing in for a vendor.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as OriginModule from "@shared/environment/origin";
import { z } from "zod";
import { createComposition } from "@compose/stack";
import type { CompositionOptions } from "@compose/stack";
import type {
  ControlPlaneInput,
  DataHandlingInput,
  DecisionRow,
} from "@core/control-plane/types";
import {
  BrowserGoneError,
  BrowserRefusedError,
  BrowserSiteRefusedError,
} from "@core/ports/browser";
import type {
  BrowserPort,
  BrowserSession,
  CreateBrowser,
} from "@core/ports/browser";
import { siteRateLimits } from "@core/net/ratelimit";
import { defineAdapter, PortError, plannedAdapter } from "@core/ports/common";
import {
  ApprovalRequiredError,
  EmptyChainError,
  PortDeadlineError,
  PortDeniedError,
} from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { AdapterFor, AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelEvent, ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import type { AuditEventInput } from "@core/audit/events";
import type { SearchPort } from "@core/ports/search";
import {
  betaSubject,
  permissivePolicy,
  testHandling,
  testNow,
  testPlane,
} from "@tests/helpers/control-plane";

let server: Server;
let vendorUrl: string;
const vendorRequests: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on("end", () => {
      vendorRequests.push(`${request.url ?? ""} ${body}`);
      if (request.url?.startsWith("/fail-retryable")) {
        response.writeHead(503).end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ served: request.url }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  vendorUrl = `http://127.0.0.1:${String(port)}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function searchAdapter(
  id: string,
  path: string,
  options: {
    readonly edit?: Partial<DataHandlingInput>;
    readonly requiredEnv?: readonly string[];
    readonly onCreate?: (deps: AdapterDeps) => void;
  } = {}
): AdapterFor<"search"> {
  return defineAdapter({
    handling: testHandling(id, "search", options.edit),
    requiredEnv: options.requiredEnv ?? [],
    create(deps) {
      options.onCreate?.(deps);
      return {
        async search(query) {
          const response = await deps.fetch(`${vendorUrl}${path}`, {
            method: "POST",
            body: query.text,
          });
          if (response.status === 503) {
            throw new PortError("vendor.unavailable", "Vendor is down.", {
              retryable: true,
            });
          }
          if (!response.ok) {
            throw new PortError("vendor.refused", query.text);
          }
          return {
            hits: [{ url: path, title: id, snippet: query.text }],
            latencyMs: 1,
          };
        },
      };
    },
  });
}

function browserSession(sessionId: string): BrowserSession {
  return {
    id: sessionId,
    createdAt: "2026-11-04T00:00:00Z",
    active: true,
    writable: false,
  };
}

function fakeBrowser(
  id: string,
  sessions: Map<string, BrowserSession>,
  calls: string[]
): AdapterFor<"browser"> {
  const port: BrowserPort = {
    capabilities: () =>
      Promise.resolve({
        liveView: "none",
        nativeAutofill: false,
        scriptsRunBesideBrowser: false,
      }),
    create: () => {
      const created = browserSession(`session-${id}`);
      sessions.set(created.id, created);
      calls.push(`${id}:create`);
      return Promise.resolve(created);
    },
    get: (sessionId) => {
      calls.push(`${id}:get:${sessionId}`);
      return Promise.resolve(sessions.get(sessionId) ?? null);
    },
    resize: (sessionId) => Promise.resolve(browserSession(sessionId)),
    destroy: (sessionId) => {
      calls.push(`${id}:destroy:${sessionId}`);
      return Promise.resolve();
    },
    findProfileWriter: () => Promise.resolve(null),
    debugEndpoint: () => Promise.resolve("ws://local"),
    observe: () =>
      Promise.resolve({
        url: "https://nav.example/",
        title: "",
        text: "",
        elements: [],
        signals: {
          captcha: false,
          twoFactor: false,
          login: false,
          blocked: false,
          legalNotice: false,
          canvas: false,
        },
        fingerprint: "0",
      }),
    target: () => Promise.resolve(null),
    // A click on "loads" loads a page on resy.example, as a booking's Continue does.
    act: (_session, action) =>
      Promise.resolve(
        action.type === "click" && action.ref === "loads"
          ? { url: "https://www.resy.example/next", navigated: true }
          : { url: "https://nav.example/", navigated: false }
      ),
    input: () => Promise.resolve(),
    capture: () => Promise.resolve(new Uint8Array()),
    navigations: async function* navigations() {
      await Promise.resolve();
      yield { url: `https://nav.example/${id}`, at: "2026-11-04T00:00:00Z" };
    },
    control: (sessionId, holder) => {
      calls.push(`${id}:control:${sessionId}:${holder}`);
      return Promise.resolve();
    },
    hold: () => Promise.resolve(),
    openLiveView: () => Promise.reject(new Error("unused")),
    exportSignIn: (_sessionId, origin) =>
      Promise.resolve({ origin, cookies: [], localStorage: [] }),
    readMedia: () => Promise.reject(new Error("unused")),
    renderCard: () => Promise.reject(new Error("unused")),
  };
  return defineAdapter({
    handling: testHandling(id, "browser", {
      features: { liveView: { note: "Relayed in memory, never recorded." } },
    }),
    create: () => port,
  });
}

function fakeChannel(
  id: string,
  sent: string[],
  listeners: ((event: ChannelEvent) => Promise<void>)[]
): AdapterFor<"channel"> {
  const outcome = { mode: "native" } as const;
  const port: ChannelPort = {
    capabilities: () => Promise.reject(new Error("unused")),
    policy: () => Promise.reject(new Error("unused")),
    dataPath: () => Promise.reject(new Error("unused")),
    acknowledge: () => Promise.resolve(outcome),
    markSeen: () => Promise.resolve(outcome),
    showWorking: () => Promise.resolve({ stop: () => Promise.resolve() }),
    stopWorking: () => Promise.resolve(),
    say: (conversation, bubbles) => {
      sent.push(
        `${id}:${conversation.conversationId}:${String(bubbles.length)}`
      );
      return Promise.resolve([outcome]);
    },
    react: () => Promise.resolve(outcome),
    sendFile: () => Promise.resolve(outcome),
    sendVoice: () => Promise.resolve(outcome),
    askChoice: () => Promise.resolve(outcome),
    handoff: () => Promise.resolve(outcome),
    edit: () => Promise.resolve(outcome),
    unsend: () => Promise.resolve(outcome),
    initiate: () => Promise.resolve(outcome),
    onEvent: (handler) => {
      listeners.push(handler);
      return Promise.resolve();
    },
    receiveWebhook: () => Promise.resolve({ outcome: "rejected", status: 401 }),
  };
  return defineAdapter({
    handling: testHandling(id, "channel"),
    create: () => port,
  });
}

function fakeLlm(id: string, seen: string[]): AdapterFor<"llm"> {
  const port: LlmPort = {
    decide: () =>
      Promise.resolve({
        answers: [],
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      }),
    complete: (request) => {
      seen.push(`${id}:${request.route}`);
      return Promise.resolve({
        text: "ok",
        toolCalls: [],
        finishReason: "stop",
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
    runtimeModel: () => Promise.reject(new Error("unused")),
  };
  return defineAdapter({
    handling: testHandling(id, "llm"),
    create: () => port,
  });
}

const placeholders: readonly AnyAdapterDefinition[] = [
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-a", "llm") }),
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-b", "llm") }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-a", "channel"),
  }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-b", "channel"),
  }),
  plannedAdapter<"search", SearchPort>({
    handling: testHandling("search-a", "search"),
  }),
  plannedAdapter<"search", SearchPort>({
    handling: testHandling("search-b", "search"),
  }),
];

function ctlFor(market = "us", extra: Partial<Ctl> = {}): Ctl {
  return { market, signal: new AbortController().signal, ...extra };
}

function compositionWith(
  registry: readonly AnyAdapterDefinition[],
  edit?: (input: ControlPlaneInput) => void,
  options: Partial<CompositionOptions> = {}
) {
  const rows: DecisionRow[] = [];
  const composition = createComposition({
    file: testPlane(edit),
    registry: [
      ...placeholders.filter(
        (entry) => !registry.some((definition) => definition.id === entry.id)
      ),
      ...registry,
    ],
    readEnv: () => undefined,
    production: true,
    now: () => testNow,
    decisionSink: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
    fetch,
    ...options,
  });
  return { composition, rows };
}

describe("a gated port call", () => {
  it("reaches the first adapter that passed, over real HTTP", async () => {
    const { composition } = compositionWith([
      searchAdapter("search-a", "/primary"),
      searchAdapter("search-b", "/secondary"),
    ]);
    const before = vendorRequests.length;
    const results = await composition
      .stackFor("us")
      .search.search({ text: "hello" }, ctlFor());
    expect(results.hits[0]?.title).toBe("search-a");
    expect(vendorRequests.slice(before)).toEqual(["/primary hello"]);
  });

  it("skips an adapter the policy denies, and never contacts it", async () => {
    const { composition, rows } = compositionWith(
      [
        searchAdapter("search-a", "/global", {
          edit: {
            processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
          },
        }),
        searchAdapter("search-b", "/compliant"),
      ],
      (input) => {
        const us = input.markets.us;
        if (us) {
          us.dataPolicy = { ...permissivePolicy, allowProcessingIn: ["US"] };
        }
      }
    );
    const before = vendorRequests.length;
    const results = await composition
      .stackFor("us")
      .search.search({ text: "private query" }, ctlFor());
    expect(results.hits[0]?.title).toBe("search-b");
    expect(vendorRequests.slice(before)).toEqual(["/compliant private query"]);

    await composition.flushDecisions();
    expect(rows).toEqual([
      expect.objectContaining({
        market: "us",
        port: "search",
        adapter: "search-a",
        outcome: "deny",
        reason: "policy.processing_geo_not_allowed",
      }),
    ]);
    expect(rows[0]?.policyVersion).toMatch(/^cp-/u);
  });

  it("falls back on a retryable failure and records it", async () => {
    const { composition, rows } = compositionWith([
      searchAdapter("search-a", "/fail-retryable"),
      searchAdapter("search-b", "/secondary"),
    ]);
    const results = await composition
      .stackFor("us")
      .search.search({ text: "hello" }, ctlFor());
    expect(results.hits[0]?.title).toBe("search-b");
    await composition.flushDecisions();
    expect(rows).toEqual([
      expect.objectContaining({
        adapter: "search-a",
        outcome: "error",
        reason: "vendor.unavailable",
      }),
    ]);
  });

  it("does not fall back on a failure that is not retryable", async () => {
    const definition: AdapterFor<"search"> = defineAdapter({
      handling: testHandling("search-a", "search"),
      create: () => ({
        search: () => Promise.reject(new Error("boom with user content")),
      }),
    });
    const { composition, rows } = compositionWith([
      definition,
      searchAdapter("search-b", "/secondary"),
    ]);
    const before = vendorRequests.length;
    await expect(
      composition.stackFor("us").search.search({ text: "q" }, ctlFor())
    ).rejects.toThrow("boom with user content");
    expect(vendorRequests.length).toBe(before);
    await composition.flushDecisions();
    // An error message can hold user content, so only a code reaches the row.
    expect(rows).toEqual([
      expect.objectContaining({
        outcome: "error",
        reason: "adapter.unexpected",
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain("user content");
  });

  it("is a typed error in an off market, and creates no adapter", async () => {
    const onCreate = vi.fn<(deps: AdapterDeps) => void>();
    const { composition, rows } = compositionWith([
      searchAdapter("search-a", "/primary", { onCreate }),
      searchAdapter("search-b", "/secondary", { onCreate }),
    ]);
    const error = await composition
      .stackFor("eu")
      .search.search({ text: "my secret" }, ctlFor("eu"))
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(EmptyChainError);
    expect(onCreate).not.toHaveBeenCalled();

    await composition.flushDecisions();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      market: "eu",
      port: "search",
      adapter: "search-a",
      outcome: "deny",
      reason: "market.off",
    });
  });

  it("is a typed error for an unknown market", async () => {
    const { composition } = compositionWith([]);
    await expect(
      composition
        .stackFor("atlantis")
        .search.search({ text: "q" }, ctlFor("atlantis"))
    ).rejects.toBeInstanceOf(EmptyChainError);
  });

  // No decision row may ever hold what a user said.
  it("keeps every recorded field free of content", async () => {
    const secret = "my wife's surgery in Leeds";
    const { composition, rows } = compositionWith([
      searchAdapter("search-a", "/fail-retryable", {
        edit: {
          namedExceptions: [{ id: "public-web", covers: [], note: "Web" }],
        },
      }),
      searchAdapter("search-b", "/secondary"),
    ]);
    await composition
      .stackFor("us")
      .search.search(
        { text: secret },
        ctlFor("us", { correlationHash: secret })
      );
    await composition.flushDecisions();
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain("surgery");
    for (const row of rows) {
      expect(Object.keys(row).toSorted()).toEqual([
        "adapter",
        "at",
        "market",
        "outcome",
        "policyVersion",
        "port",
        "reason",
        "rule",
      ]);
    }
  });

  it("names the rule that decided a deny, not one a later step overruled", async () => {
    const { composition, rows } = compositionWith(
      [
        searchAdapter("search-a", "/primary", {
          edit: {
            processing: {
              geo: "UNKNOWN",
              scope: "global",
              enforcement: "none",
            },
          },
        }),
        searchAdapter("search-b", "/secondary"),
      ],
      (input) => {
        input.rules = [
          { id: "open-search", when: { port: "search" }, effect: "allow" },
        ];
      }
    );
    await composition.stackFor("us").search.search({ text: "q" }, ctlFor());
    await composition.flushDecisions();
    expect(rows).toEqual([
      expect.objectContaining({
        adapter: "search-a",
        rule: null,
        reason: "policy.processing_unknown",
      }),
    ]);
  });

  it("records each named-exception use", async () => {
    const { composition, rows } = compositionWith([
      searchAdapter("search-a", "/primary", {
        edit: {
          namedExceptions: [{ id: "public-web", covers: [], note: "Web" }],
        },
      }),
      searchAdapter("search-b", "/secondary"),
    ]);
    await composition.stackFor("us").search.search({ text: "q" }, ctlFor());
    await composition.flushDecisions();
    expect(rows).toEqual([
      expect.objectContaining({
        adapter: "search-a",
        outcome: "exception",
        reason: "public-web",
      }),
    ]);
  });

  // 2026-11-30: the Now board's sweep asked a chat's capabilities every 20 seconds with no trace,
  // and each call wrote a ledger row (about 8,800 a day); an hourly sweep's blob calls wrote 180
  // denials an hour. Once per change for each person; every use still counted.
  it("records a traceless exception and denial once per change, and counts every use", async () => {
    const events: AuditEventInput[] = [];
    const { composition, rows } = compositionWith(
      [
        searchAdapter("search-a", "/primary", {
          edit: {
            processing: {
              geo: "UNKNOWN",
              scope: "global",
              enforcement: "none",
            },
          },
        }),
        searchAdapter("search-b", "/secondary", {
          edit: {
            namedExceptions: [{ id: "public-web", covers: [], note: "Web" }],
          },
        }),
      ],
      undefined,
      {
        ledgerWriter: {
          append: (event) => {
            events.push(event);
            return Promise.resolve();
          },
        },
      }
    );
    const metric = vi.spyOn(composition.telemetry, "metric");
    const search = composition.stackFor("us").search;
    for (let call = 0; call < 3; call += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One sweep's call after another.
      await search.search(
        { text: "q" },
        ctlFor("us", { correlationHash: "subject-1" })
      );
    }
    // Someone else's chat on the same terms is their own row, once.
    await search.search(
      { text: "q" },
      ctlFor("us", { correlationHash: "subject-2" })
    );
    // A traced call is that turn's own evidence, as before.
    await search.search(
      { text: "q" },
      ctlFor("us", {
        correlationHash: "subject-1",
        trace: { traceId: "e".repeat(32) },
      })
    );
    await composition.flushObservability();
    const of = (outcome: string, traced: boolean) =>
      rows.filter(
        (row) =>
          row.outcome === outcome && (row.traceId !== undefined) === traced
      ).length;
    expect({
      deny: of("deny", false),
      exception: of("exception", false),
    }).toEqual({ deny: 1, exception: 2 });
    expect({
      deny: of("deny", true),
      exception: of("exception", true),
    }).toEqual({
      deny: 1,
      exception: 1,
    });
    const ledgered = (type: string) =>
      events.filter((event) => event.type === type);
    expect(ledgered("policy.exception_used")).toHaveLength(3);
    expect(ledgered("policy.denied")).toHaveLength(2);
    // The ledger holds each traceless row to its change across processes too.
    const traceless = [
      ...ledgered("policy.exception_used"),
      ...ledgered("policy.denied"),
    ].filter((event) => event.traceId === undefined);
    expect(traceless).toHaveLength(3);
    for (const event of traceless) expect(event.dedupeKey).toBeDefined();
    const counted = (name: string) =>
      metric.mock.calls
        .filter(([named]) => named === name)
        .reduce((sum, [, value]) => sum + value, 0);
    expect(counted("exception.use")).toBe(5);
    expect(counted("policy.deny")).toBe(5);
  });

  // Exploit: a request bound to one market must not run through another's stack.
  it("refuses a Ctl for a different market than the stack", async () => {
    const { composition, rows } = compositionWith([
      searchAdapter("search-a", "/primary"),
    ]);
    const before = vendorRequests.length;
    await expect(
      composition.stackFor("us").search.search({ text: "q" }, ctlFor("eu"))
    ).rejects.toBeInstanceOf(PortDeniedError);
    expect(vendorRequests.length).toBe(before);
    await composition.flushDecisions();
    expect(rows[0]?.reason).toBe("gate.market_mismatch");
  });

  it("refuses an aborted call and a passed deadline before any network", async () => {
    const { composition } = compositionWith([
      searchAdapter("search-a", "/primary"),
    ]);
    const search = composition.stackFor("us").search;
    const before = vendorRequests.length;

    const controller = new AbortController();
    controller.abort();
    await expect(
      search.search({ text: "q" }, ctlFor("us", { signal: controller.signal }))
    ).rejects.toThrow(/aborted/u);

    await expect(
      search.search({ text: "q" }, ctlFor("us", { deadlineAt: testNow - 1 }))
    ).rejects.toBeInstanceOf(PortDeadlineError);
    expect(vendorRequests.length).toBe(before);
  });

  it("does not move down the chain past the deadline", async () => {
    let now = testNow;
    const failing: AdapterFor<"search"> = defineAdapter({
      handling: testHandling("search-a", "search"),
      create: () => ({
        search: () => {
          now += 1000;
          return Promise.reject(
            new PortError("vendor.unavailable", "Down.", { retryable: true })
          );
        },
      }),
    });
    const { composition } = compositionWith(
      [failing, searchAdapter("search-b", "/secondary")],
      undefined,
      { now: () => now }
    );
    const before = vendorRequests.length;
    await expect(
      composition
        .stackFor("us")
        .search.search(
          { text: "q" },
          ctlFor("us", { deadlineAt: testNow + 500 })
        )
    ).rejects.toThrow("Down.");
    expect(vendorRequests.length).toBe(before);
  });

  it("creates an adapter once, and only when first used", async () => {
    const onCreate = vi.fn<(deps: AdapterDeps) => void>();
    const { composition } = compositionWith([
      searchAdapter("search-a", "/primary", { onCreate }),
    ]);
    const stack = composition.stackFor("us");
    expect(onCreate).not.toHaveBeenCalled();
    await stack.search.search({ text: "q" }, ctlFor());
    await composition.stackFor("au").search.search({ text: "q" }, ctlFor("au"));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  // Exploit: an adapter must not be able to read another vendor's secret.
  it("hands an adapter only the variables it declared", async () => {
    let seen: AdapterDeps["env"] = {};
    const { composition } = compositionWith(
      [
        searchAdapter("search-a", "/primary", {
          requiredEnv: ["SEARCH_KEY"],
          onCreate: (deps) => {
            seen = deps.env;
          },
        }),
      ],
      undefined,
      {
        readEnv: (name) =>
          ({ SEARCH_KEY: "search-secret", OTHER_VENDOR_KEY: "other-secret" })[
            name
          ],
      }
    );
    await composition.stackFor("us").search.search({ text: "q" }, ctlFor());
    expect(seen).toEqual({ SEARCH_KEY: "search-secret" });
  });

  it("keeps an unavailable adapter out of the chain and names the variable", async () => {
    const { composition, rows } = compositionWith([
      searchAdapter("search-a", "/primary", { requiredEnv: ["MISSING_KEY"] }),
      searchAdapter("search-b", "/secondary"),
    ]);
    const results = await composition
      .stackFor("us")
      .search.search({ text: "q" }, ctlFor());
    expect(results.hits[0]?.title).toBe("search-b");
    await composition.flushDecisions();
    expect(rows[0]?.reason).toBe("availability.missing_env");
  });

  it("does not fail a user's call when the audit sink is down", async () => {
    const errors: unknown[] = [];
    const { composition } = compositionWith(
      [
        searchAdapter("search-a", "/global", {
          edit: {
            processing: {
              geo: "UNKNOWN",
              scope: "global",
              enforcement: "none",
            },
          },
        }),
        searchAdapter("search-b", "/secondary"),
      ],
      undefined,
      {
        decisionSink: () => Promise.reject(new Error("database down")),
        onRecordError: (cause) => {
          errors.push(cause);
        },
      }
    );
    const results = await composition
      .stackFor("us")
      .search.search({ text: "q" }, ctlFor());
    expect(results.hits[0]?.title).toBe("search-b");
    await composition.flushDecisions();
    expect(errors.length).toBeGreaterThan(0);
  });
  // ONP9: a call that acts whose answer was lost may have gone, so it never goes again elsewhere.
  it("never moves a call that may have gone on to the next adapter", async () => {
    const failing: AdapterFor<"search"> = defineAdapter({
      handling: testHandling("search-a", "search"),
      create: () => ({
        search: () =>
          Promise.reject(
            new PortError("connector.outcome_unknown", "Lost.", {
              retryable: true,
            })
          ),
      }),
    });
    const { composition } = compositionWith([
      failing,
      searchAdapter("search-b", "/secondary"),
    ]);
    const before = vendorRequests.length;
    await expect(
      composition.stackFor("us").search.search({ text: "q" }, ctlFor())
    ).rejects.toMatchObject({ code: "connector.outcome_unknown" });
    expect(vendorRequests.length).toBe(before);
  });

  it("reads a booking whose answer was lost as may-have-gone, and books nowhere else", async () => {
    const booked: string[] = [];
    const flights = (id: string, path: string): AdapterFor<"flights"> =>
      defineAdapter({
        handling: testHandling(id, "flights"),
        create: (deps) => ({
          books: true,
          search: () => Promise.reject(new Error("unused")),
          async book(request) {
            booked.push(id);
            const response = await deps.fetch(`${vendorUrl}${path}`, {
              method: "POST",
              body: request.idempotencyKey,
            });
            if (!response.ok) {
              throw new PortError("flights.unavailable", "Down.", {
                retryable: true,
              });
            }
            return {
              orderId: "o1",
              reference: "R1",
              status: "confirmed",
              total: request.approved,
              supplier: id,
            };
          },
        }),
      });
    const { composition } = compositionWith(
      [
        flights("flights-a", "/fail-retryable"),
        flights("flights-b", "/secondary"),
      ],
      (input) => {
        const main = input.stacks.main;
        if (main) main.flights = ["flights-a", "flights-b"];
      }
    );
    await expect(
      composition.stackFor("us").flights.book(
        {
          offerId: "off-1",
          travellers: [],
          approved: { amountMinor: 10_000, currency: "USD" },
          idempotencyKey: "onp8-book-1",
          payFromBalance: false,
        },
        ctlFor()
      )
    ).rejects.toMatchObject({ code: "connector.outcome_unknown" });
    expect(booked).toEqual(["flights-a"]);
  });
});

describe("beta", () => {
  it("serves an allowlisted subject and refuses everyone else", async () => {
    const { composition } = compositionWith([
      searchAdapter("search-a", "/primary"),
    ]);
    const search = composition.stackFor("ca").search;
    await expect(
      search.search({ text: "q" }, ctlFor("ca"))
    ).rejects.toBeInstanceOf(EmptyChainError);
    await expect(
      search.search(
        { text: "q" },
        ctlFor("ca", { correlationHash: "bbbbbbbbbbbbbbbb" })
      )
    ).rejects.toBeInstanceOf(EmptyChainError);
    const results = await search.search(
      { text: "q" },
      ctlFor("ca", { correlationHash: betaSubject })
    );
    expect(results.hits[0]?.title).toBe("search-a");
  });
});

function devMarketUsesSearch(input: ControlPlaneInput) {
  const dev = input.markets.dev;
  if (dev) dev.overrides = { search: ["search-a"] };
}

describe("the dev market", () => {
  it("does not exist in production, and works outside it", async () => {
    const inProduction = compositionWith(
      [searchAdapter("search-a", "/primary")],
      devMarketUsesSearch
    );
    await expect(
      inProduction.composition
        .stackFor("dev")
        .search.search({ text: "q" }, ctlFor("dev"))
    ).rejects.toBeInstanceOf(EmptyChainError);

    const outside = compositionWith(
      [searchAdapter("search-a", "/primary")],
      devMarketUsesSearch,
      { production: false }
    );
    const results = await outside.composition
      .stackFor("dev")
      .search.search({ text: "q" }, ctlFor("dev"));
    expect(results.hits[0]?.title).toBe("search-a");
  });
});

describe("the channel port", () => {
  const conversation = { channel: "telegram", conversationId: "c1" } as const;

  it("sends over the channel's adapter", async () => {
    const sent: string[] = [];
    const { composition } = compositionWith([
      fakeChannel("chat-a", sent, []),
      fakeChannel("chat-b", sent, []),
    ]);
    await composition
      .stackFor("us")
      .channel.say(
        conversation,
        [{ text: "hi" }],
        { idempotencyKey: "k" },
        ctlFor()
      );
    expect(sent).toEqual(["chat-a:c1:1"]);
  });

  it("refuses a channel that is off, before its adapter hears anything", async () => {
    const sent: string[] = [];
    const { composition, rows } = compositionWith([
      fakeChannel("chat-a", sent, []),
      fakeChannel("chat-b", sent, []),
    ]);
    await expect(
      composition
        .stackFor("us")
        .channel.say(
          { channel: "whatsapp", conversationId: "c2" },
          [{ text: "hi" }],
          { idempotencyKey: "k" },
          ctlFor()
        )
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(sent).toEqual([]);
    await composition.flushDecisions();
    expect(rows[0]?.reason).toBe("toggle.channel_off");
  });

  it("drops an inbound event for a channel switched off after subscribing", async () => {
    const listeners: ((event: ChannelEvent) => Promise<void>)[] = [];
    const handled: string[] = [];
    let currentNow = testNow;
    let overrides = "";
    const { composition } = compositionWith(
      [fakeChannel("chat-a", [], listeners)],
      undefined,
      {
        now: () => currentNow,
        refreshMs: 1000,
        readEnv: (name) =>
          name === "CONTROL_PLANE_OVERRIDES" ? overrides : undefined,
      }
    );
    await composition.stackFor("us").channel.onEvent((event) => {
      handled.push(event.eventId);
      return Promise.resolve();
    }, ctlFor());
    const [listener] = listeners;
    expect(listener).toBeDefined();
    const event: ChannelEvent = {
      type: "typing.in",
      conversation,
      eventId: "first",
      occurredAt: "2026-11-04T00:00:00Z",
      senderId: "s",
    };
    await listener?.(event);
    expect(handled).toEqual(["first"]);

    overrides = '{"markets.us.channels.telegram.enabled":false}';
    currentNow += 2000;
    await composition.source.refresh();
    await listener?.({ ...event, eventId: "second" });
    expect(handled).toEqual(["first"]);
  });
});

describe("subscribing in a beta market", () => {
  // Inbound arrives before anyone is identified, so this is the deployment acting.
  it("subscribes with no subject, and still gates each subject's own calls", async () => {
    const listeners: ((event: ChannelEvent) => Promise<void>)[] = [];
    const sent: string[] = [];
    const handled: string[] = [];
    const { composition } = compositionWith([
      fakeChannel("chat-a", sent, listeners),
    ]);
    const channel = composition.stackFor("ca").channel;
    await channel.onEvent((event) => {
      handled.push(event.eventId);
      return Promise.resolve();
    }, ctlFor("ca"));
    await listeners[0]?.({
      type: "typing.in",
      conversation: { channel: "telegram", conversationId: "c" },
      eventId: "inbound",
      occurredAt: "2026-11-04T00:00:00Z",
      senderId: "s",
    });
    expect(handled).toEqual(["inbound"]);

    await expect(
      channel.say(
        { channel: "telegram", conversationId: "c" },
        [{ text: "hi" }],
        { idempotencyKey: "k" },
        ctlFor("ca")
      )
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(sent).toEqual([]);
  });
});

describe("voice replies", () => {
  it("needs the feature on for the market and declared by the adapter", async () => {
    const conversation = { channel: "telegram", conversationId: "c" } as const;
    const audio = {
      name: "a.ogg",
      mediaType: "audio/ogg",
      bytes: new Uint8Array(),
    };
    const undeclared = compositionWith(
      [fakeChannel("chat-a", [], [])],
      (input) => {
        const us = input.markets.us;
        if (us) us.features = { voiceReplies: true };
        // Spoken replies run only at `internal` (decision VR2), so the declaration decides here.
        if (us) us.status = "internal";
      }
    );
    await expect(
      undeclared.composition
        // As the deployment, since nobody at all is let in at `internal` here.
        .stackFor("us", { asDeployment: true })
        .channel.sendVoice(
          conversation,
          audio,
          { idempotencyKey: "k" },
          ctlFor()
        )
    ).rejects.toBeInstanceOf(EmptyChainError);
    await undeclared.composition.flushDecisions();
    expect(undeclared.rows.at(-1)?.reason).toBe("policy.feature_undeclared");

    const featureOff = compositionWith([fakeChannel("chat-a", [], [])]);
    await expect(
      featureOff.composition
        .stackFor("us")
        .channel.sendVoice(
          conversation,
          audio,
          { idempotencyKey: "k" },
          ctlFor()
        )
    ).rejects.toBeInstanceOf(EmptyChainError);
    await featureOff.composition.flushDecisions();
    expect(featureOff.rows.at(-1)?.reason).toBe("toggle.feature_unlisted");
  });
});

describe("the llm port", () => {
  const image = {
    role: "user",
    content: [
      { type: "image", mediaType: "image/png", bytes: new Uint8Array() },
    ],
  } as const;

  // Exploit: forgetting to name the vision feature must not skip its checks.
  it("treats an image as the vision feature whether or not the caller says so", async () => {
    const seen: string[] = [];
    const { composition } = compositionWith(
      [fakeLlm("llm-a", seen), fakeLlm("llm-b", seen)],
      (input) => {
        const us = input.markets.us;
        if (us) us.features = { vision: false };
      }
    );
    await expect(
      composition
        .stackFor("us")
        .llm.complete({ route: "vision", messages: [image] }, ctlFor())
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(seen).toEqual([]);
    const text = {
      role: "user",
      content: [{ type: "text", text: "hi" }],
    } as const;
    await composition
      .stackFor("us")
      .llm.complete({ route: "reply", messages: [text] }, ctlFor());
    expect(seen).toEqual(["llm-a:reply"]);
  });

  it("lets an adapter read a route table it shares with another", async () => {
    let routeFor: AdapterDeps["routeFor"] | undefined;
    const voice: AdapterFor<"voice"> = defineAdapter({
      handling: testHandling("voice-a", "voice"),
      routesFrom: "llm-a",
      create: (deps) => {
        routeFor = deps.routeFor;
        return {
          transcribe: () => Promise.resolve({ text: "hello" }),
          speak: () => Promise.reject(new Error("unused")),
        };
      },
    });
    const { composition } = compositionWith([voice], (input) => {
      const stack = input.stacks.main;
      if (stack) stack.voice = ["voice-a"];
    });
    await composition
      .stackFor("us")
      .voice.transcribe(
        { audio: { bytes: new Uint8Array(), mediaType: "audio/ogg" } },
        ctlFor()
      );
    expect(routeFor?.("transcribe", "us").model).toBe("test-model");
  });

  it("raises a typed error when a route table does not exist", async () => {
    let routeFor: AdapterDeps["routeFor"] | undefined;
    const voice: AdapterFor<"voice"> = defineAdapter({
      handling: testHandling("voice-a", "voice"),
      create: (deps) => {
        routeFor = deps.routeFor;
        return {
          transcribe: () => Promise.resolve({ text: "hello" }),
          speak: () => Promise.reject(new Error("unused")),
        };
      },
    });
    const { composition } = compositionWith([voice], (input) => {
      const stack = input.stacks.main;
      if (stack) stack.voice = ["voice-a"];
    });
    await composition
      .stackFor("us")
      .voice.transcribe(
        { audio: { bytes: new Uint8Array(), mediaType: "audio/ogg" } },
        ctlFor()
      );
    expect(() => routeFor?.("transcribe", "us")).toThrow(
      /no "transcribe" route on "voice-a"/u
    );
  });

  it("gives adapters the current route for the market", async () => {
    let routeFor: AdapterDeps["routeFor"] | undefined;
    const definition: AdapterFor<"llm"> = defineAdapter({
      handling: testHandling("llm-a", "llm"),
      create: (deps) => {
        routeFor = deps.routeFor;
        return fakeLlm("llm-a", []).create(deps);
      },
    });
    const { composition } = compositionWith([definition], (input) => {
      const us = input.markets.us;
      if (us) {
        us.overrides = {
          llm: { routes: { "llm-a": { reply: { model: "us-model" } } } },
        };
      }
    });
    await composition
      .stackFor("us")
      .llm.complete({ route: "reply", messages: [] }, ctlFor());
    expect(routeFor?.("reply", "us").model).toBe("us-model");
    expect(routeFor?.("reply", "au").model).toBe("test-model");
  });
});

describe("the browser port", () => {
  const request = {
    workspaceId: "w",
    persistProfile: false,
    takeoverExpected: false,
  };

  function browserComposition(
    edit?: (input: ControlPlaneInput) => void,
    options?: Partial<CompositionOptions>
  ) {
    const calls: string[] = [];
    const sessions = new Map<string, BrowserSession>();
    const built = compositionWith(
      [
        fakeBrowser("browser-a", sessions, calls),
        fakeBrowser("browser-b", sessions, calls),
      ],
      (input) => {
        const stack = input.stacks.main;
        if (stack) stack.browser = ["browser-a", "browser-b"];
        edit?.(input);
      },
      options
    );
    return { ...built, calls };
  }

  it("pins a session to the adapter that opened it", async () => {
    const { composition, calls } = browserComposition();
    const browser = composition.stackFor("us").browser;
    const session = await browser.create(request, ctlFor());
    expect(session.id).toBe("browser-a~session-browser-a");
    const again = await browser.get(session.id, ctlFor());
    expect(again?.id).toBe(session.id);
    expect(calls).toEqual([
      "browser-a:create",
      "browser-a:get:session-browser-a",
    ]);
  });

  // The Resy case (decision RS4): going back to one site again and again meets the same budget
  // research reads take from, refused once the person's share of it is spent.
  it("holds one person's navigations to a site to the site's budget, and leaves another site alone", async () => {
    const { composition } = browserComposition();
    const browser = composition.stackFor("us").browser;
    const person = ctlFor("us", { correlationHash: "p" });
    const session = await browser.create(request, person);
    for (let index = 0; index < siteRateLimits.person.burst; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One navigation after another.
      await browser.act(
        session.id,
        { type: "navigate", url: `https://www.resy.example/${String(index)}` },
        person
      );
    }
    await expect(
      browser.act(
        session.id,
        { type: "navigate", url: "https://resy.example/again" },
        person
      )
    ).rejects.toBeInstanceOf(BrowserRefusedError);
    // A press on the page it is on, and another site, still go.
    await browser.act(session.id, { type: "scroll", pages: 1 }, person);
    await browser.act(
      session.id,
      { type: "navigate", url: "https://other.example/" },
      person
    );
  });

  // Audit of wave 3c, VA9: a click that loads a page is a visit to that site too.
  it("counts a page a click loads against its site's budget, so the next address there is refused", async () => {
    const { composition } = browserComposition();
    const browser = composition.stackFor("us").browser;
    const person = ctlFor("us", { correlationHash: "clicks" });
    const session = await browser.create(request, person);
    for (let index = 0; index < siteRateLimits.person.burst; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One click after another.
      await browser.act(session.id, { type: "click", ref: "loads" }, person);
    }
    await expect(
      browser.act(
        session.id,
        { type: "navigate", url: "https://resy.example/again" },
        person
      )
    ).rejects.toBeInstanceOf(BrowserRefusedError);
  });

  // Exploit: a forged id must not reach an adapter the market refuses.
  it("denies a session id naming an adapter this market cannot use", async () => {
    const { composition, calls } = browserComposition((input) => {
      const us = input.markets.us;
      if (us) us.adapters = { "browser-b": { enabled: false } };
    });
    await expect(
      composition.stackFor("us").browser.get("browser-b~anything", ctlFor())
    ).rejects.toBeInstanceOf(PortDeniedError);
    expect(calls).toEqual([]);
  });

  it("treats a malformed session id as gone, with no adapter contacted", async () => {
    const { composition, calls } = browserComposition();
    const browser = composition.stackFor("us").browser;
    await Promise.all(
      ["no-separator", "~x", "x~"].map((id) =>
        expect(browser.get(id, ctlFor())).rejects.toBeInstanceOf(
          BrowserGoneError
        )
      )
    );
    expect(calls).toEqual([]);
  });

  it("stops using an adapter the moment it is switched off mid-session", async () => {
    let currentNow = testNow;
    let overrides = "";
    const { composition, calls } = browserComposition(undefined, {
      now: () => currentNow,
      refreshMs: 1000,
      readEnv: (name) =>
        name === "CONTROL_PLANE_OVERRIDES" ? overrides : undefined,
    });
    const browser = composition.stackFor("us").browser;
    const session = await browser.create(request, ctlFor());

    overrides = '{"adapters.browser-a.enabled":false}';
    currentNow += 2000;
    await composition.source.refresh();

    await expect(browser.get(session.id, ctlFor())).rejects.toBeInstanceOf(
      PortDeniedError
    );
    expect(calls).toEqual(["browser-a:create"]);
  });

  // Known issue (wave 3 recheck): a finished job's browsers stayed open outside a live market.
  it("closes a browser after its adapter is switched off and its market shut, and nothing else", async () => {
    let currentNow = testNow;
    let overrides = "";
    const { composition, calls } = browserComposition(undefined, {
      now: () => currentNow,
      refreshMs: 1000,
      readEnv: (name) =>
        name === "CONTROL_PLANE_OVERRIDES" ? overrides : undefined,
    });
    const browser = composition.stackFor("us").browser;
    const session = await browser.create(request, ctlFor());
    overrides =
      '{"adapters.browser-a.enabled":false,"markets.us.status":"off"}';
    currentNow += 2000;
    await composition.source.refresh();
    await expect(browser.observe(session.id, ctlFor())).rejects.toBeInstanceOf(
      PortDeniedError
    );
    await browser.destroy(session.id, ctlFor());
    // Handing it back to the agent only takes away from the person, so it is a release too.
    await browser.control(session.id, "agent", ctlFor());
    await expect(
      browser.control(session.id, "person", ctlFor())
    ).rejects.toBeInstanceOf(PortDeniedError);
    expect(calls).toEqual([
      "browser-a:create",
      "browser-a:destroy:session-browser-a",
      "browser-a:control:session-browser-a:agent",
    ]);
  });

  const liveRequest = {
    width: 390,
    height: 844,
    dpr: 3,
    mobile: true,
    reason: "captcha",
  } as const;

  it("hands a person the browser only where the market turns the live view on, for that reason", async () => {
    const off = browserComposition();
    const offBrowser = off.composition.stackFor("us").browser;
    const offSession = await offBrowser.create(request, ctlFor());
    // Deny by default: no `liveView` feature listed at all.
    await expect(
      offBrowser.control(offSession.id, "person", ctlFor())
    ).rejects.toBeInstanceOf(PortDeniedError);
    await expect(
      offBrowser.openLiveView(offSession.id, liveRequest, ctlFor())
    ).rejects.toBeInstanceOf(PortDeniedError);

    const on = browserComposition((input) => {
      const us = input.markets.us;
      if (!us) return;
      us.features = { ...us.features, liveView: true };
      us.browser = { liveView: { purposes: { details: true } } };
    });
    const browser = on.composition.stackFor("us").browser;
    const session = await browser.create(request, ctlFor());
    await browser.control(session.id, "person", ctlFor());
    // A CAPTCHA is not a reason this market hands over for, and a missing block denies too.
    await expect(
      browser.openLiveView(session.id, liveRequest, ctlFor())
    ).rejects.toThrow("toggle.live_view_purpose_off");
    await expect(
      browser.openLiveView(
        session.id,
        { ...liveRequest, reason: "details" },
        ctlFor()
      )
    ).rejects.toThrow("unused");
    // Keeping a sign-in is off unless the market says so.
    await expect(
      browser.exportSignIn(session.id, "https://shop.example", ctlFor())
    ).rejects.toBeInstanceOf(PortDeniedError);
  });

  it("streams navigation events after the decision passes", async () => {
    const { composition } = browserComposition();
    const browser = composition.stackFor("us").browser;
    const session = await browser.create(request, ctlFor());
    const seen: string[] = [];
    for await (const event of browser.navigations(session.id, "0", ctlFor())) {
      seen.push(event.url);
    }
    expect(seen).toEqual(["https://nav.example/browser-a"]);
  });
});

function approveIrreversible(input: ControlPlaneInput) {
  input.rules = [
    {
      id: "approve-irreversible",
      when: { effectClass: "irreversible" },
      effect: "require_approval",
    },
  ];
}

describe("authorize", () => {
  it("returns the decision for a tool and records approval requirements", async () => {
    const { composition, rows } = compositionWith([], approveIrreversible);
    const decision = await composition
      .stackFor("us")
      .authorize({ tool: "buy", effectClass: "irreversible" }, ctlFor());
    expect(decision.outcome).toBe("require_approval");
    await composition.flushDecisions();
    expect(rows).toEqual([
      expect.objectContaining({
        rule: "approve-irreversible",
        outcome: "require_approval",
        reason: "rules.require_approval",
      }),
    ]);
  });

  it("raises a typed approval error when a whole port call needs approval", async () => {
    const { composition } = compositionWith(
      [
        searchAdapter("search-a", "/primary"),
        searchAdapter("search-b", "/secondary"),
      ],
      (input) => {
        input.rules = [
          {
            id: "approve-all",
            when: { port: "search" },
            effect: "require_approval",
          },
        ];
      }
    );
    const before = vendorRequests.length;
    const error = await composition
      .stackFor("us")
      .search.search({ text: "q" }, ctlFor())
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApprovalRequiredError);
    expect(vendorRequests.length).toBe(before);
  });
});

describe("toggling without a deploy", () => {
  it("applies a stricter override within the refresh window", async () => {
    let currentNow = testNow;
    let overrides = "";
    const { composition, rows } = compositionWith(
      [
        searchAdapter("search-a", "/primary"),
        searchAdapter("search-b", "/secondary"),
      ],
      undefined,
      {
        now: () => currentNow,
        refreshMs: 5000,
        readEnv: (name) =>
          name === "CONTROL_PLANE_OVERRIDES" ? overrides : undefined,
      }
    );
    const search = composition.stackFor("us").search;
    expect((await search.search({ text: "q" }, ctlFor())).hits[0]?.title).toBe(
      "search-a"
    );

    overrides = '{"markets.us.adapters.search-a.enabled":false}';

    // Inside the window the cached plane still answers.
    currentNow += 1000;
    expect((await search.search({ text: "q" }, ctlFor())).hits[0]?.title).toBe(
      "search-a"
    );

    // Past the window, a background refresh lands within a moment.
    currentNow += 5000;
    await search.search({ text: "q" }, ctlFor());
    await composition.source.refresh();
    expect((await search.search({ text: "q" }, ctlFor())).hits[0]?.title).toBe(
      "search-b"
    );
    await composition.flushDecisions();
    expect(rows.at(-1)).toMatchObject({
      adapter: "search-a",
      reason: "toggle.adapter_off",
    });
  });
});

// Decisions BR2 and BR3: a site that drops our own browser is tried once on a hosted one, where
// the market allows it, and every browser leaves through the market's own way out.
describe("reaching a site that drops our own browser", () => {
  const start = "https://drops.example/flights";

  function reachBrowser(
    id: string,
    kind: "first-party" | "third-party",
    calls: string[],
    asked: CreateBrowser[],
    refuse?: "dropped" | "turned away"
  ): AdapterFor<"browser"> {
    const sessions = new Map<string, BrowserSession>();
    const base = fakeBrowser(id, sessions, calls).create({
      env: {},
      fetch,
      routeFor: () => ({ model: "none" }),
      now: () => testNow,
    });
    const port: BrowserPort = {
      ...base,
      create: (request, ctl) => {
        asked.push(request);
        if (refuse === "dropped") {
          calls.push(`${id}:dropped`);
          return Promise.reject(new BrowserSiteRefusedError("drops.example"));
        }
        if (refuse === "turned away") {
          calls.push(`${id}:refused`);
          return Promise.reject(new BrowserRefusedError("a private address"));
        }
        return base.create(request, ctl);
      },
    };
    return defineAdapter({
      handling: testHandling(id, "browser", {
        vendor: {
          kind,
          name: id,
          legalEntity: id,
          parentJurisdiction: "US",
        },
        // A hosted browser says what it does when it is the fallback (BR2), as kernel's does.
        features:
          kind === "third-party"
            ? { cloudBrowserFallback: { note: "Opened after ours." } }
            : {},
      }),
      create: () => port,
    });
  }

  function reach(
    options: {
      readonly fallback?: boolean;
      readonly refuse?: "dropped" | "turned away";
      readonly egressProxy?: string;
      readonly internal?: boolean;
    } = {}
  ) {
    const calls: string[] = [];
    const asked: CreateBrowser[] = [];
    const { composition } = compositionWith(
      [
        reachBrowser(
          "ours",
          "first-party",
          calls,
          asked,
          options.refuse ?? "dropped"
        ),
        reachBrowser("hosted", "third-party", calls, asked),
      ],
      (input) => {
        const stack = input.stacks.main;
        if (stack) stack.browser = ["ours", "hosted"];
        const us = input.markets.us;
        if (!us) return;
        us.features = {
          ...us.features,
          cloudBrowserFallback: options.fallback ?? true,
        };
        if (options.egressProxy !== undefined) {
          us.browser = { ...us.browser, egressProxy: options.egressProxy };
        }
        if (options.internal === true) us.status = "internal";
      }
    );
    const create = () =>
      composition
        .stackFor("us", { asDeployment: options.internal === true })
        .browser.create(
          {
            workspaceId: "w",
            persistProfile: false,
            takeoverExpected: false,
            startUrl: start,
          },
          ctlFor()
        );
    return { create, calls, asked };
  }

  it("opens it on a hosted browser once ours is dropped, where the market allows one", async () => {
    const { create, calls } = reach();
    const session = await create();
    expect(session.id).toBe("hosted~session-hosted");
    expect(calls).toEqual(["ours:dropped", "hosted:create"]);
  });

  it("says the site's refusal where the market has the hosted browser off", async () => {
    const { create, calls } = reach({ fallback: false });
    await expect(create()).rejects.toBeInstanceOf(BrowserSiteRefusedError);
    expect(calls).toEqual(["ours:dropped"]);
  });

  it("never retries a refusal that is not the site dropping the connection", async () => {
    const { create, calls } = reach({ refuse: "turned away" });
    await expect(create()).rejects.toBeInstanceOf(BrowserRefusedError);
    expect(calls).toEqual(["ours:refused"]);
  });

  it("sends every browser out through the market's own way out, and none where it names none", async () => {
    const named = reach({ egressProxy: "http://in-egress.internal:3128" });
    await named.create();
    expect(named.asked.map(({ egressProxy }) => egressProxy)).toEqual([
      "http://in-egress.internal:3128",
      "http://in-egress.internal:3128",
    ]);
    const none = reach();
    await none.create();
    expect(none.asked.every((request) => !("egressProxy" in request))).toBe(
      true
    );
  });

  it("holds a browser's pages to the request policy at internal, and only there (F95, CGE4; FD1)", async () => {
    const founders = reach({ internal: true });
    await founders.create().catch(() => undefined);
    expect(founders.asked.length).toBeGreaterThan(0);
    expect(
      founders.asked.every(
        ({ requestPolicy }) =>
          requestPolicy?.sites.includes("accounts.google.com") === true &&
          !requestPolicy.sites.includes("google.com")
      )
    ).toBe(true);
    const testers = reach();
    await testers.create();
    expect(
      testers.asked.every((request) => !("requestPolicy" in request))
    ).toBe(true);
  });
});

// Decision SXSY3-2: a shop's page leaves through the shop's own country's way out where the file
// names one.
describe("reading a shop's page the reader was turned away from", () => {
  // Made-up stores on names set aside for testing, so no market's real-site mode is in play.
  const croma = "https://www.croma.example/sony-wh-1000xm5/p/262565";

  function shopBrowser(
    id: string,
    kind: "first-party" | "third-party",
    asked: { readonly adapter: string; readonly request: CreateBrowser }[]
  ): AdapterFor<"browser"> {
    const base = fakeBrowser(id, new Map(), []).create({
      env: {},
      fetch,
      routeFor: () => ({ model: "none" }),
      now: () => testNow,
    });
    return defineAdapter({
      handling: testHandling(id, "browser", {
        vendor: { kind, name: id, legalEntity: id, parentJurisdiction: "US" },
        features:
          kind === "third-party"
            ? { cloudBrowserFallback: { note: "Opened after ours." } }
            : {},
      }),
      create: () => ({
        ...base,
        create: (request, ctl) => {
          asked.push({ adapter: id, request });
          return base.create(request, ctl);
        },
      }),
    });
  }

  function shops(
    options: {
      readonly egress?: Readonly<Record<string, string>>;
      readonly internal?: boolean;
    } = {}
  ) {
    const asked: { adapter: string; request: CreateBrowser }[] = [];
    const { composition } = compositionWith(
      [
        shopBrowser("ours", "first-party", asked),
        shopBrowser("hosted", "third-party", asked),
      ],
      (input) => {
        const stack = input.stacks.main;
        if (stack) stack.browser = ["ours", "hosted"];
        const us = input.markets.us;
        if (!us) return;
        if (options.internal === true) us.status = "internal";
        for (const [market, egressProxy] of Object.entries(
          options.egress ?? {}
        )) {
          const entry = input.markets[market];
          if (entry) entry.browser = { ...entry.browser, egressProxy };
        }
      }
    );
    const open = (request: Partial<CreateBrowser>) =>
      composition
        .stackFor("us", { asDeployment: options.internal === true })
        .browser.create(
          {
            workspaceId: "w",
            persistProfile: false,
            startUrl: croma,
            ...request,
          },
          ctlFor()
        );
    return { open, asked };
  }

  it("leaves through the shop's own country's way out, naming whose login it takes (SXSY3-2)", async () => {
    const both = shops({
      egress: {
        us: "http://us-egress.internal:3128",
        au: "http://au-egress.internal:3128",
      },
    });
    await both.open({
      startUrl: "https://www.jbhifi.example/products/sony-wh-1000xm5",
      shop: { country: "AU" },
    });
    expect(both.asked.map(({ request }) => request)).toEqual([
      expect.objectContaining({
        egressProxy: "http://au-egress.internal:3128",
        egressMarket: "au",
      }),
    ]);
    // A shop in a country whose market names none leaves through the person's own, as before.
    const ownOnly = shops({ egress: { us: "http://us-egress.internal:3128" } });
    await ownOnly.open({ shop: { country: "IN" } });
    expect(ownOnly.asked[0]?.request).toMatchObject({
      egressProxy: "http://us-egress.internal:3128",
      egressMarket: "us",
    });
  });
});

describe("the document port", () => {
  it("carries a PDF form's read and fill to the adapter, as the form tool needs on the real stack (XB13)", async () => {
    const asked: string[] = [];
    const documents: AdapterFor<"document"> = defineAdapter({
      handling: testHandling("docs-a", "document"),
      requiredEnv: [],
      create: () => ({
        render: () =>
          Promise.reject(new PortError("document.failed", "Not here.")),
        readBack: () =>
          Promise.reject(new PortError("document.failed", "Not here.")),
        readForm: () => {
          asked.push("read");
          return Promise.resolve([
            {
              name: "full_name",
              label: "Full name",
              kind: "text",
              page: 1,
              readOnly: false,
            },
          ]);
        },
        fillForm: (_bytes, values) => {
          asked.push("fill");
          return Promise.resolve({
            bytes: new Uint8Array([37, 80, 68, 70]),
            holds: new Map(values),
          });
        },
      }),
    });
    const { composition } = compositionWith([documents], (input) => {
      const main = input.stacks.main;
      if (main) main.document = ["docs-a"];
    });
    const { document } = composition.stackFor("us");
    const fields = await document.readForm?.(new Uint8Array([1]), ctlFor());
    expect(fields?.map(({ name }) => name)).toEqual(["full_name"]);
    const filled = await document.fillForm?.(
      new Uint8Array([1]),
      new Map([["full_name", "Asha Rao"]]),
      ctlFor()
    );
    expect(filled?.holds.get("full_name")).toBe("Asha Rao");
    expect(asked).toEqual(["read", "fill"]);
  });
});

/** The origin the Web Bot Auth test names, or none: every other test reads the real one. */
interface SigningOrigin {
  value: string | undefined;
}
const signingOrigin = vi.hoisted((): SigningOrigin => ({ value: undefined }));
vi.mock("@shared/environment/origin", async (importOriginal) => {
  const real = await importOriginal<typeof OriginModule>();
  return {
    ...real,
    // Only the Web Bot Auth test below names an origin; every other test reads the real one.
    publicOrigin: () => signingOrigin.value ?? real.publicOrigin(),
  };
});

describe("Web Bot Auth on a browser opened through the gate (P7; AGP12, AGB-p6-p7-6)", () => {
  function opened(options: {
    readonly on: boolean;
    readonly origin: string | undefined;
  }) {
    const asked: CreateBrowser[] = [];
    const sessions = new Map<string, BrowserSession>();
    const calls: string[] = [];
    const base = fakeBrowser("ours", sessions, calls).create({
      env: {},
      fetch,
      routeFor: () => ({ model: "none" }),
      now: () => testNow,
    });
    const { composition } = compositionWith(
      [
        defineAdapter({
          handling: testHandling("ours", "browser"),
          create: (): BrowserPort => ({
            ...base,
            create: (request, ctl) => {
              asked.push(request);
              return base.create(request, ctl);
            },
          }),
        }),
      ],
      (input) => {
        const stack = input.stacks.main;
        if (stack) stack.browser = ["ours"];
        const us = input.markets.us;
        if (us) us.features = { ...us.features, webBotAuth: options.on };
      }
    );
    return {
      asked,
      create: async () => {
        signingOrigin.value = options.origin;
        try {
          await composition.stackFor("us").browser.create(
            {
              workspaceId: "w",
              persistProfile: false,
              takeoverExpected: false,
            },
            ctlFor()
          );
        } finally {
          signingOrigin.value = undefined;
        }
      },
    };
  }

  it("asks the browser to sign every request, naming our https origin, where the switch is on", async () => {
    const on = opened({ on: true, origin: "https://agent.example" });
    await on.create();
    expect(on.asked.map(({ botAuth }) => botAuth)).toEqual([
      { agent: "https://agent.example", seconds: 300 },
    ]);
  });

  it.each([
    ["the switch is off", { on: false, origin: "https://agent.example" }],
    [
      "there is no https address for our key directory",
      { on: true, origin: "http://localhost:3000" },
    ],
  ] as const)("asks nothing where %s", async (_case, options) => {
    const browser = opened(options);
    await browser.create();
    expect(browser.asked.length).toBe(1);
    expect(browser.asked.every((request) => !("botAuth" in request))).toBe(
      true
    );
  });
});
