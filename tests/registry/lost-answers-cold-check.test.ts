/**
 * The cold check of ONP9 (8 December): two adapters the fixer's tests did not reach, the real
 * Google Calendar and HubSpot CRM adapters, made as the composition makes them (`notedFetch` for
 * their way out, `actingMarked` around them), against a made-up vendor that rejects the write,
 * answers 503, answers 200 with a body that does not parse, or never answers before the call's own
 * signal ends it. On a write each reads `maybe_done`, end to end through a registered tool to the
 * very note the model reads; the same losses on a read read `passing`; a 4xx refusal of the write
 * keeps its own meaning. Made-up ids; nothing leaves the process.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { calendarGoogleDefinition } from "@adapters/calendar/google-calendar/definition";
import { hubspotCrmDefinition } from "@adapters/crm/hubspot/definition";
import { actingMarked, notedFetch } from "@compose/acting-calls";
import { vendorCalls } from "@config/settings";
import { promptSeeds } from "@config/prompts/seeds";
import type { Ctl } from "@core/ports/common";
import { failureKindOf } from "@agent/lib/registry/failure-kinds";
import { registeredTool } from "@agent/lib/registry/define";
import { toolContextFor } from "@tests/helpers/tool-context";

type Loss = "rejected" | "5xx" | "unparseable" | "timeout";

/** The answer to the request that matters, by how it is lost, or a refusal by its status. */
function answerOf(
  loss: Loss | number,
  init: RequestInit | undefined
): Promise<Response> {
  if (loss === "rejected") return Promise.reject(new TypeError("fetch failed"));
  if (loss === "5xx") {
    return Promise.resolve(new Response(null, { status: 503 }));
  }
  if (loss === "unparseable") {
    return Promise.resolve(
      new Response("<html>gateway</html>", {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
  }
  if (loss === "timeout") {
    // It left, and no answer comes before the call's own signal ends it.
    return new Promise((_, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => {
        reject(new DOMException("The call's time ran out.", "TimeoutError"));
      });
    });
  }
  return Promise.resolve(
    Response.json(
      { status: "error", message: "no", category: "VALIDATION_ERROR" },
      { status: loss }
    )
  );
}

const ok = (body: { readonly results: readonly never[] }) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  );

/** A control whose signal ends shortly, for the request that never answers. */
function ctl(loss: Loss | number): Ctl {
  const signal =
    loss === "timeout" ? AbortSignal.timeout(30) : new AbortController().signal;
  return { market: "us", signal };
}

const deps = (fetch: typeof globalThis.fetch) => ({
  env: {},
  now: () => Date.now(),
  routeFor: () => ({ model: "none" }),
  fetch: notedFetch(fetch),
  vendorCalls: { ...vendorCalls, attempts: 1 },
});

const access = { accessToken: "ya29.fake" };

function calendar(loss: Loss | number, sent: string[]) {
  return actingMarked(
    "calendar",
    calendarGoogleDefinition.create(
      deps((target, init) => {
        const method = init?.method ?? "GET";
        sent.push(method);
        return answerOf(loss, init);
      })
    )
  );
}

function crm(loss: Loss | number, sent: string[]) {
  return actingMarked(
    "crm",
    hubspotCrmDefinition.create(
      deps((target, init) => {
        const url = String(target instanceof Request ? target.url : target);
        sent.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
        if (url.includes("/crm/v3/objects/notes")) return answerOf(loss, init);
        if (url.includes("/search")) return answerOf(loss, init);
        return ok({ results: [] });
      })
    )
  );
}

const event = {
  summary: "Lunch",
  start: "2026-12-10T12:00:00Z",
  end: "2026-12-10T13:00:00Z",
  attendees: ["ana@example.com"],
};

function createEvent(loss: Loss | number, sent: string[]) {
  return calendar(loss, sent).createEvent(
    {
      access,
      calendarId: "primary",
      event,
      idempotencyId: "onp8-cold-event-1",
    },
    ctl(loss)
  );
}

function logNote(loss: Loss | number, sent: string[]) {
  return crm(loss, sent).logNote(
    {
      access,
      on: [{ kind: "contact", id: "101" }],
      body: "Called about the renewal.",
      at: "2026-12-08T10:00:00Z",
    },
    ctl(loss)
  );
}

async function kindOf(run: () => Promise<object>) {
  try {
    await run();
  } catch (cause) {
    return failureKindOf(cause) ?? "own words";
  }
  return "settled";
}

function noteOf(id: string) {
  const body = promptSeeds.find((seed) => seed.id === id)?.body;
  if (body === undefined) throw new Error(`No seed ${id}`);
  return body;
}

/** What eve hands the model of a registered tool's call that threw (`modelFacingError`). */
async function modelReads(run: () => Promise<object>): Promise<string> {
  const tool = registeredTool("tool/crm-update", {
    inputSchema: z.object({}),
    execute: async () => {
      await run();
      return {};
    },
  });
  const caught = await Promise.resolve()
    .then(() => tool.execute({}, toolContextFor()))
    .then(
      () => undefined,
      (cause: unknown) => cause
    );
  if (!(caught instanceof Error)) throw new Error("The call did not fail.");
  return caught.toString();
}

const losses: readonly Loss[] = ["rejected", "5xx", "unparseable", "timeout"];

describe("the cold check of ONP9: writes the fixer's tests did not reach", () => {
  for (const loss of losses) {
    it(`Google Calendar: ${loss} on a new event reads, to the model, as may-have-gone`, async () => {
      const sent: string[] = [];
      expect(await kindOf(() => createEvent(loss, sent))).toBe("maybe_done");
      // Sent once: nothing of ours tried the create again.
      expect(sent).toEqual(["POST"]);
      expect(await modelReads(() => createEvent(loss, []))).toBe(
        noteOf("note/tool.failed.maybe-done")
      );
    });

    it(`Google Calendar: ${loss} on a read still passes`, async () => {
      expect(
        await kindOf(() =>
          calendar(loss, []).listEvents(
            {
              access,
              calendarId: "primary",
              timeMin: "2026-12-10T00:00:00Z",
              timeMax: "2026-12-11T00:00:00Z",
              maxResults: 5,
            },
            ctl(loss)
          )
        )
      ).toBe("passing");
    });

    it(`HubSpot: ${loss} on a note reads, to the model, as may-have-gone`, async () => {
      const sent: string[] = [];
      expect(await kindOf(() => logNote(loss, sent))).toBe("maybe_done");
      expect(
        sent.filter((line) => line.startsWith("POST /crm/v3/objects/notes"))
      ).toHaveLength(1);
      expect(await modelReads(() => logNote(loss, []))).toBe(
        noteOf("note/tool.failed.maybe-done")
      );
    });

    // A read sent by POST outside a call that acts is never made a may-have-gone by ONP9. What it
    // reads as is HubSpot's own: its `send` gives a lost POST `retryable: false` for every method
    // but GET, so a search read cut on the wire reads `stopped`, as it did before ONP9 (the cold
    // check's low, pre-existing).
    it(`HubSpot: ${loss} on a search, a read sent by POST, is never may-have-gone`, async () => {
      expect(
        await kindOf(() =>
          crm(loss, []).find(
            { access, text: "Ana", kinds: ["contact"], maxResults: 3 },
            ctl(loss)
          )
        )
      ).toBe(loss === "5xx" ? "passing" : "stopped");
    });
  }

  it("a refusal before acting keeps its own meaning on both writes", async () => {
    expect(await kindOf(() => createEvent(400, []))).not.toBe("maybe_done");
    expect(await kindOf(() => createEvent(403, []))).not.toBe("maybe_done");
    expect(await kindOf(() => createEvent(404, []))).toBe("not_found");
    expect(await kindOf(() => logNote(400, []))).not.toBe("maybe_done");
    expect(await kindOf(() => logNote(403, []))).not.toBe("maybe_done");
  });
});
