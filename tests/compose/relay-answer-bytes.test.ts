/**
 * A relayed answer's size on its `connector.call` span (RLY44), on fakes only. The incident of
 * 2026-12-04: a count read the newest 1,000 headers of an Outlook the app-connection service holds,
 * inbox then sent, and the process was killed for memory with no span to say how large a read it
 * was. Each relayed answer is now measured once, its largest size noted as an order of magnitude,
 * and handed on whole. Nothing anyone wrote reaches a span. No request leaves the process.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { measuredAnswer } from "@compose/gated-ports/connectors";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { AppSpendHold } from "@core/ports/apps";
import type { ConnectorAccess } from "@core/ports/connector";
import type { SpanRecord, TelemetryFields } from "@core/ports/telemetry";
import { readEverySignoff } from "@tests/helpers/compliance";
import { FakeComposio, fakeComposioHost } from "@tests/helpers/fake-composio";

// Keys built at run time, never literals.
const key = ["cmp", "test", "x".repeat(16)].join("_");
const owner = `u_${"c".repeat(64)}`;
const traceId = "e".repeat(32);
const ctl = () => ({
  market: "us",
  signal: new AbortController().signal,
  trace: { traceId, turnKey: "turn-1" },
});

/** A whole collection of the process's heap, from a context that has `gc` once the flag is set. */
function gc() {
  runInNewContext("gc()");
}

/** A made-up word no header below could hold by chance, to prove no header reaches a span. */
const marker = "zqxv";

/** One made-up mail header as Graph lists it with `$select`: about 700 bytes. */
function header(index: number, sent: boolean) {
  const at = new Date(Date.UTC(2026, 10, 30) - index * 3_600_000).toISOString();
  const person = (n: number) => ({
    emailAddress: {
      name: `Made Up Person ${marker} ${String(n)}`,
      address: `person.${String(n)}@example.com`,
    },
  });
  return {
    "@odata.etag": `W/"CQAAABYAAAD${"a".repeat(40)}"`,
    id: `AAMkAD${String(index).padStart(6, "0")}${"b".repeat(120)}`,
    conversationId: `AAQkAD${"c".repeat(60)}${String(index)}`,
    [sent ? "sentDateTime" : "receivedDateTime"]: at,
    subject: `A made-up subject line number ${String(index)} ${marker}`,
    from: person(index),
    toRecipients: [person(index + 1), person(index + 2)],
    ccRecipients: [person(index + 3)],
    isRead: index % 2 === 0,
  };
}

/** The listing Graph would give for this request, `$top` headers of it. */
function listing(url: string) {
  const parsed = new URL(url);
  const top = Math.min(Number(parsed.searchParams.get("$top") ?? "10"), 1000);
  const sent = parsed.pathname.includes("sentitems");
  return { value: Array.from({ length: top }, (_, i) => header(i, sent)) };
}

describe("measuring a relayed answer (RLY44)", () => {
  it("notes the largest answer's size as an order of magnitude and hands every byte on", async () => {
    const notes: TelemetryFields[] = [];
    const largest = { bytes: 0 };
    const note = (attributes: TelemetryFields) => notes.push(attributes);
    const big = JSON.stringify(listing("https://g.example/x?$top=1000"));
    expect(big.length).toBeGreaterThan(600_000);
    expect(big.length).toBeLessThan(1024 * 1024);
    const first = await measuredAnswer(
      new Response(big, {
        status: 200,
        headers: { "content-type": "application/json", "retry-after": "3" },
      }),
      largest,
      note
    );
    expect(first.status).toBe(200);
    expect(first.headers.get("retry-after")).toBe("3");
    expect(await first.text()).toBe(big);
    // A smaller answer after it leaves the largest on the span.
    await (
      await measuredAnswer(new Response('{"value":[]}'), largest, note)
    ).text();
    expect(notes).toEqual([{ bytes_bucket: "lt_1m" }]);
    // An answer with no body (a 204) goes on as it came, measured as nothing.
    const none = new Response(null, { status: 204 });
    expect(await measuredAnswer(none, largest, note)).toBe(none);
    expect(notes).toHaveLength(1);
  });

  it("holds no more than the answer's own bytes while measuring two listings of 1,000 headers", async () => {
    setFlagsFromString("--expose-gc");
    const bodies = [
      JSON.stringify(listing("https://g.example/inbox?$top=1000")),
      JSON.stringify(
        listing("https://g.example/mailFolders/sentitems/messages?$top=1000")
      ),
    ];
    const wire = bodies.reduce((sum, body) => sum + body.length, 0);
    const used = () => {
      gc();
      const memory = process.memoryUsage();
      return memory.heapUsed + memory.arrayBuffers;
    };
    const parseAll = async (measure: boolean) => {
      const largest = { bytes: 0 };
      const read = async (body: string) => {
        const answer = new Response(body);
        const handed = measure
          ? await measuredAnswer(answer, largest, () => undefined)
          : answer;
        return z.json().parse(await handed.json());
      };
      // Inbox, then sent, as the count reads them.
      const [inbox = "", sent = ""] = bodies;
      const first = await read(inbox);
      return [first, await read(sent)];
    };
    // The same two answers read as the adapter reads them, without and with the measuring. Other
    // tests on a busy machine share the process's array buffers and only ever add to a reading, so
    // the pair is read three times and each figure is its smallest: a measuring that keeps bytes
    // keeps them every time, and the bounds below are the same.
    const rounds: {
      plainGrowth: number;
      measuredGrowth: number;
      held: number;
    }[] = [];
    for (let round = 0; round < 3; round += 1) {
      const before = used();
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each reading must stand alone, one after another.
      const plain = await parseAll(false);
      const plainGrowth = used() - before;
      expect(plain).toHaveLength(2);
      plain.length = 0;
      const between = used();
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each reading must stand alone, one after another.
      const measured = await parseAll(true);
      const measuredGrowth = used() - between;
      expect(measured).toHaveLength(2);
      measured.length = 0;
      const after = used();
      rounds.push({ plainGrowth, measuredGrowth, held: after - between });
    }
    const least = (figure: (one: (typeof rounds)[number]) => number) =>
      Math.min(...rounds.map(figure));
    const plainGrowth = least((one) => one.plainGrowth);
    const measuredGrowth = least((one) => one.measuredGrowth);
    // About 1.6 MB on the wire. Measuring keeps nothing beyond what parsing keeps, give or take
    // the bytes of one answer; the walks the incident found grew memory by 431 MB on the same two.
    process.stdout.write(
      `relayed bytes: ${String(wire)} on the wire, ${String(plainGrowth)} parsed alone, ${String(measuredGrowth)} parsed after measuring\n`
    );
    expect(wire).toBeLessThan(2 * 1024 * 1024);
    expect(measuredGrowth - plainGrowth).toBeLessThan(2 * wire);
    expect(measuredGrowth).toBeLessThan(32 * 1024 * 1024);
    // And once read, nothing is held.
    expect(least((one) => one.held)).toBeLessThan(4 * 1024 * 1024);
  });
});

describe("a held Outlook's large read through the gate (RLY44)", () => {
  it("puts each relayed listing's size on its connector.call span, beside how many it read", async () => {
    const fake = new FakeComposio({ main: key });
    fake.proxyTarget = (request) =>
      Promise.resolve(Response.json(listing(request.url)));
    const signIn = fake.addAuthConfig({
      toolkit: { slug: "outlook" },
      auth_scheme: "OAUTH2",
      is_composio_managed: true,
    });
    const account = fake.addAccount({
      user_id: owner,
      app: "outlook",
      authConfig: signIn.id,
    });
    const env = new Map<string, string>([
      ["COMPOSIO_API_KEY", key],
      ["GOOGLE_OAUTH_CLIENT_ID", "made-up-google-client"],
      ["GOOGLE_OAUTH_CLIENT_SECRET", "made-up-google-secret"],
    ]);
    const spans: SpanRecord[] = [];
    const composition = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      now: () => Date.now(),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (new URL(request.url).host === fakeComposioHost) {
          return fake.handle(request);
        }
        return new Response(JSON.stringify({ error: { code: 503 } }), {
          status: 503,
        });
      },
      readEnv: (name) => env.get(name),
      readSignoffs: readEverySignoff,
      readDbOverrides: () =>
        Promise.resolve([{ path: "markets.us.status", value: "internal" }]),
      telemetrySink: {
        writeSpans: (written) => {
          spans.push(...written);
          return Promise.resolve();
        },
        writeMetrics: () => Promise.resolve(),
      },
    });
    const stack = composition.stackFor("us", { asDeployment: true });
    const hold: AppSpendHold = {
      reserve: () => Promise.resolve(true),
      settle: () => undefined,
    };
    const held: ConnectorAccess = {
      accessToken: "",
      provider: "microsoft",
      heldAt: { app: "outlook", owner, accountId: account.id, hold },
    };
    const inbox = await stack.mail.search(
      { access: held, text: "", maxResults: 1000, headersOnly: true },
      ctl()
    );
    const sent = await stack.mail.search(
      {
        access: held,
        text: "",
        maxResults: 1000,
        headersOnly: true,
        folder: "sent",
      },
      ctl()
    );
    expect([inbox.length, sent.length]).toEqual([1000, 1000]);
    await composition.flushObservability();
    const calls = spans.filter((span) => span.name === "connector.call");
    expect(
      calls.map((span) => [
        span.attributes.items_bucket,
        span.attributes.bytes_bucket,
      ])
    ).toEqual([
      ["gt_100", "lt_1m"],
      ["gt_100", "lt_1m"],
    ]);
    expect(JSON.stringify(spans)).not.toContain(marker);
  });
});

describe("an answer's size on every connector's span, not only the relay's (RLY54)", () => {
  it("puts a read on our own grant's answer size on its connector.call span", async () => {
    const env = new Map<string, string>([
      ["GOOGLE_OAUTH_CLIENT_ID", "made-up-google-client"],
      ["GOOGLE_OAUTH_CLIENT_SECRET", "made-up-google-secret"],
    ]);
    const spans: SpanRecord[] = [];
    // A week of 250 made-up events, about 70 KB, as Google Calendar lists them.
    const events = {
      items: Array.from({ length: 250 }, (_, at) => ({
        id: `ev${String(at)}`,
        summary: `A made-up meeting ${marker} ${String(at)}`,
        start: { dateTime: "2026-12-01T09:00:00Z" },
        end: { dateTime: "2026-12-01T10:00:00Z" },
        attendees: [{ email: `person.${String(at)}@example.com` }],
      })),
    };
    const composition = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      now: () => Date.now(),
      fetch: (input, init) => {
        const request = new Request(input, init);
        return Promise.resolve(
          new URL(request.url).pathname.endsWith("/events")
            ? Response.json(events)
            : new Response(JSON.stringify({ error: { code: 503 } }), {
                status: 503,
              })
        );
      },
      readEnv: (name) => env.get(name),
      readSignoffs: readEverySignoff,
      readDbOverrides: () =>
        Promise.resolve([{ path: "markets.us.status", value: "internal" }]),
      telemetrySink: {
        writeSpans: (written) => {
          spans.push(...written);
          return Promise.resolve();
        },
        writeMetrics: () => Promise.resolve(),
      },
    });
    const stack = composition.stackFor("us", { asDeployment: true });
    const listed = await stack.calendar.listEvents(
      {
        access: { accessToken: "made-up" },
        calendarId: "primary",
        timeMin: "2026-12-01T00:00:00Z",
        timeMax: "2026-12-08T00:00:00Z",
        maxResults: 250,
      },
      ctl()
    );
    expect(listed.length).toBe(250);
    await composition.flushObservability();
    const calls = spans.filter((span) => span.name === "connector.call");
    expect(calls.map((span) => span.attributes.bytes_bucket)).toEqual([
      "lt_1m",
    ]);
    expect(JSON.stringify(spans)).not.toContain(marker);
  });
});
