/**
 * The contract a market telephony adapter passes, until `telephony` is a `PortId` and the
 * shared `describeAdapterContract` can take it (integration request TL-1). It checks what the
 * shared one does that applies here: the declaration, the variables, off without keys, the
 * vendor's own host over https, nothing of the person's beyond the numbers on the wire, and an
 * unsigned webhook refused.
 */
import { describe, expect, it } from "vitest";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  MarketDialRequest,
  MarketTelephonyAdapterDefinition,
} from "@core/ports/telephony-markets";

const sentinels = {
  correlationHash: "SENTINEL-CORRELATION-HASH",
  traceId: "SENTINEL-TRACE-ID",
  turnKey: "SENTINEL-TURN-KEY",
} as const;

export interface WireRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export function recordingFetch(
  respond: (request: WireRequest) => Response | Promise<Response>
) {
  const requests: WireRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const wire = new Request(input, init);
    const request: WireRequest = {
      url: wire.url,
      method: wire.method,
      headers: Object.fromEntries(wire.headers.entries()),
      body: await wire.text(),
    };
    requests.push(request);
    return respond(request);
  };
  return { requests, fetch: fetchImpl };
}

export function testDeps(
  env: Readonly<Record<string, string>>,
  fetchImpl: typeof fetch,
  now = Date.parse("2026-11-14T06:30:00Z")
): AdapterDeps {
  return {
    env,
    fetch: fetchImpl,
    now: () => now,
    routeFor: () => {
      throw new Error("No model route here.");
    },
  };
}

export function testCtl(market = "us"): Ctl {
  return {
    market,
    signal: new AbortController().signal,
    correlationHash: sentinels.correlationHash,
    trace: { traceId: sentinels.traceId, turnKey: sentinels.turnKey },
  };
}

export function describeTelephonyContract(
  name: string,
  options: {
    readonly definition: MarketTelephonyAdapterDefinition;
    readonly env: Readonly<Record<string, string>>;
    readonly expectedHosts: readonly string[];
    readonly respond: (request: WireRequest) => Response | Promise<Response>;
    readonly dial: MarketDialRequest;
    readonly now?: number;
  }
) {
  describe(`${name} telephony contract`, () => {
    const { definition } = options;

    it("declares its data handling, and the declaration holds", () => {
      const parsed = dataHandlingSchema.safeParse({
        ...definition.handling,
        port: "voice",
      });
      expect(parsed.success).toBe(true);
      expect(definition.handling.adapterId).toBe(definition.id);
      expect(definition.port).toBe("telephony");
      expect(
        Date.parse(`${definition.handling.reviewBy}T23:59:59Z`)
      ).toBeGreaterThan(Date.parse("2026-11-14"));
      for (const envName of [
        ...definition.requiredEnv,
        ...definition.optionalEnv,
      ]) {
        expect(envName).toMatch(/^[A-Z][A-Z0-9_]*$/u);
      }
      expect(definition.handling.evidence.length).toBeGreaterThan(0);
    });

    it("is off until every key and the number exist", () => {
      const off = definition.availability({});
      expect(off).toEqual({
        available: false,
        reason: "missing_env",
        missingEnv: definition.requiredEnv,
      });
      expect(definition.availability(options.env)).toEqual({ available: true });
      for (const missing of definition.requiredEnv) {
        const partial = { ...options.env, [missing]: "" };
        expect(definition.availability(partial).available).toBe(false);
      }
    });

    it("dials only the vendor's own host over https, with nothing of the person's beyond the numbers", async () => {
      const wire = recordingFetch(options.respond);
      const port = definition.create(
        testDeps(options.env, wire.fetch, options.now)
      );
      await port.dial(options.dial, testCtl());
      expect(wire.requests.length).toBeGreaterThan(0);
      for (const request of wire.requests) {
        const url = new URL(request.url);
        expect(url.protocol).toBe("https:");
        expect(options.expectedHosts).toContain(url.hostname);
        const everything = `${request.url}\n${JSON.stringify(request.headers)}\n${request.body}`;
        for (const sentinel of Object.values(sentinels)) {
          expect(everything).not.toContain(sentinel);
        }
      }
    });

    it("refuses a webhook nobody signed", () => {
      const port = definition.create(
        testDeps(
          options.env,
          recordingFetch(options.respond).fetch,
          options.now
        )
      );
      expect(
        port.verifyWebhook(
          {
            url: "https://example.test/calls/status",
            method: "POST",
            headers: { "content-type": "application/json" },
            rawBody: '{"status":"completed"}',
          },
          options.now ?? Date.parse("2026-11-14T06:30:00Z")
        )
      ).toBe(false);
    });

    it("refuses a disclosure that does not say it is an AI", async () => {
      const wire = recordingFetch(options.respond);
      const port = definition.create(
        testDeps(options.env, wire.fetch, options.now)
      );
      await expect(
        port.dial(
          { ...options.dial, disclosure: "Hi, it's Sam calling." },
          testCtl()
        )
      ).rejects.toMatchObject({ code: "telephony.bad_disclosure" });
      expect(wire.requests).toHaveLength(0);
    });
  });
}
