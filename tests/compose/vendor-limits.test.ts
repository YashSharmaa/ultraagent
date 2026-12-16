/**
 * The Google rate-limit fix's audit (GRL7): every connector adapter that now goes through the shared
 * pacing in `core/ports/pacing.ts`, one row each. A read turned away with a 429 goes again after the
 * wait the vendor named; a write after a 5xx, which may have done it, does not; and a list a vendor
 * returned is read a few at a time. Each runs on a fake clock and a fake wire of its own, and every
 * name and id is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import { vendorCallDefaults } from "@core/ports/pacing";
import { calendarGoogleDefinition } from "@adapters/calendar/google-calendar/definition";
import { contactsGoogleDefinition } from "@adapters/contacts/google-contacts/definition";
import { googleDriveDefinition } from "@adapters/files/google-drive/definition";
import { googleTasksDefinition } from "@adapters/tasks/google-tasks/definition";
import { outlookMailDefinition } from "@adapters/mail/outlook-mail/definition";
import { outlookCalendarDefinition } from "@adapters/calendar/outlook-calendar/definition";
import { githubDefinition } from "@adapters/code-host/github/definition";
import { notionNotesDefinition } from "@adapters/notes/notion/definition";
import { linearDefinition } from "@adapters/issues/linear/definition";
import { slackTeamChatDefinition } from "@adapters/team-chat/slack/definition";
import { microsoftGraphFilesDefinition } from "@adapters/files/microsoft-graph/definition";
import { affinityCrmDefinition } from "@adapters/crm/affinity/definition";
import { FakeAffinity } from "@tests/helpers/fake-affinity";

const access = { accessToken: "token-fake" };
const ctl = { market: "us", signal: new AbortController().signal };
const window = {
  timeMin: "2026-11-17T00:00:00Z",
  timeMax: "2026-11-18T00:00:00Z",
};

/** The deps an adapter is built with, on this wire. */
function depsOn(fetch: typeof globalThis.fetch): AdapterDeps {
  return {
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch,
  };
}

/** A wire whose first answer is `first` and every one after `then`, counting what came. */
function wire(first: () => Response, then: () => Response) {
  const seen: string[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    seen.push(`${request.method} ${new URL(request.url).pathname}`);
    return Promise.resolve(seen.length === 1 ? first() : then());
  };
  return { fetch, seen };
}

/** A 429 in the shared error model, with a wait of a second. */
const limited = () =>
  Response.json(
    {
      error: {
        code: 429,
        message: "PLANTED: a vendor's own words",
        errors: [{ reason: "userRateLimitExceeded" }],
        status: "RESOURCE_EXHAUSTED",
      },
    },
    { status: 429, headers: { "retry-after": "1" } }
  );
const gone = () => Response.json({ error: { code: 404 } }, { status: 404 });
const broken = () => new Response("{}", { status: 503 });

async function settle(work: Promise<unknown>) {
  const settled = work.then(
    () => undefined,
    (cause: unknown) => cause
  );
  await vi.runAllTimersAsync();
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(Date.parse("2026-11-17T09:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

const reads: readonly (readonly [
  string,
  (deps: AdapterDeps) => Promise<object>,
])[] = [
  [
    "google-calendar listEvents",
    (deps) =>
      calendarGoogleDefinition
        .create(deps)
        .listEvents(
          { access, calendarId: "primary", maxResults: 5, ...window },
          ctl
        ),
  ],
  [
    "google-contacts search",
    (deps) =>
      contactsGoogleDefinition
        .create(deps)
        .search({ access, text: "ana", pageSize: 5 }, ctl),
  ],
  [
    "google-drive list",
    (deps) =>
      googleDriveDefinition
        .create(deps)
        .list({ access, text: "", maxResults: 5 }, ctl),
  ],
  [
    "google-tasks lists",
    (deps) => googleTasksDefinition.create(deps).lists({ access }, ctl),
  ],
  [
    "outlook-mail search",
    (deps) =>
      outlookMailDefinition
        .create(deps)
        .search({ access, text: "", maxResults: 5 }, ctl),
  ],
  [
    "outlook-calendar listEvents",
    (deps) =>
      outlookCalendarDefinition
        .create(deps)
        .listEvents(
          { access, calendarId: "primary", maxResults: 5, ...window },
          ctl
        ),
  ],
  [
    "github read",
    (deps) =>
      githubDefinition
        .create(deps)
        .read({ access, repository: "acme/app", number: 7 }, ctl),
  ],
  [
    "notion search",
    (deps) =>
      notionNotesDefinition
        .create(deps)
        .search({ access, text: "plan", maxResults: 5 }, ctl),
  ],
  [
    "linear teams",
    (deps) => linearDefinition.create(deps).teams({ access }, ctl),
  ],
  [
    "slack listConversations",
    (deps) =>
      slackTeamChatDefinition
        .create(deps)
        .listConversations({ access, kinds: ["dm"], maxResults: 5 }, ctl),
  ],
  [
    "microsoft-graph files list",
    (deps) =>
      microsoftGraphFilesDefinition
        .create(deps)
        .list({ access, text: "", maxResults: 5 }, ctl),
  ],
];

describe("a read turned away with a 429 goes again (pass line g)", () => {
  it.each(reads)("%s", async (_name, read) => {
    const { fetch, seen } = wire(limited, gone);
    const startedAt = Date.now();
    await settle(read(depsOn(fetch)));
    // The same request again, after the second Retry-After named.
    expect(
      seen.filter((request) => request === seen[0]).length
    ).toBeGreaterThanOrEqual(2);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1000);
  });
});

const writes: readonly (readonly [
  string,
  (deps: AdapterDeps) => Promise<object>,
])[] = [
  [
    "google-tasks add",
    (deps) =>
      googleTasksDefinition.create(deps).add(
        {
          access,
          listId: undefined,
          title: "Call Ana",
          notes: undefined,
          due: undefined,
        },
        ctl
      ),
  ],
  [
    "google-calendar updateEvent",
    (deps) =>
      calendarGoogleDefinition.create(deps).updateEvent(
        {
          access,
          calendarId: "primary",
          eventId: "e1",
          changes: { summary: "Moved" },
        },
        ctl
      ),
  ],
  [
    "github comment",
    (deps) =>
      githubDefinition
        .create(deps)
        .comment(
          { access, repository: "acme/app", number: 7, text: "Done." },
          ctl
        ),
  ],
  [
    "linear comment",
    (deps) =>
      linearDefinition
        .create(deps)
        .comment({ access, issueId: "i1", text: "Done." }, ctl),
  ],
  [
    "notion append",
    (deps) =>
      notionNotesDefinition
        .create(deps)
        .append({ access, pageId: "p1", paragraphs: ["x"] }, ctl),
  ],
];

describe("a write after a 5xx, which may have done it, goes once (pass line c)", () => {
  it.each(writes)("%s", async (_name, write) => {
    const { fetch, seen } = wire(broken, broken);
    const failure = await settle(write(depsOn(fetch)));
    expect(failure).toBeInstanceOf(PortError);
    expect(seen).toHaveLength(1);
  });

  it.each(writes)(
    "%s goes again after a 429, which did nothing",
    async (_name, write) => {
      const { fetch, seen } = wire(limited, gone);
      await settle(write(depsOn(fetch)));
      expect(seen.length).toBeGreaterThanOrEqual(2);
    }
  );
});

/** A wire that answers after a while and says how many were in flight at once. */
function slowWire(answer: (request: Request) => Promise<Response> | Response) {
  let inFlight = 0;
  let peak = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return await answer(request);
    } finally {
      inFlight -= 1;
    }
  };
  return { fetch, peak: () => peak };
}

describe("a list a vendor returned is read a few at a time (pass line g)", () => {
  it("outlook-mail organize: twelve messages, never more than the bound at once", async () => {
    const { fetch, peak } = slowWire(() => new Response(null, { status: 204 }));
    const ids = Array.from({ length: 12 }, (_, at) => `m${String(at)}`);
    const done = await (async () => {
      const work = outlookMailDefinition
        .create(depsOn(fetch))
        .organize({ access, messageIds: ids, action: "mark_read" }, ctl);
      await vi.runAllTimersAsync();
      return work;
    })();
    expect(done.updated).toBe(12);
    expect(peak()).toBeLessThanOrEqual(vendorCallDefaults.inFlight);
    expect(peak()).toBeGreaterThan(1);
  });

  it("affinity quietDeals: every open deal's notes, never more than the bound at once", async () => {
    const key = "affinity-fake";
    const fake = new FakeAffinity(key, {
      lists: [{ id: 9001, name: "Pipeline" }],
      opportunities: Array.from({ length: 12 }, (_, at) => ({
        id: 100 + at,
        name: `Deal ${String(at)}`,
        listId: 9001,
        status: "Diligence",
      })),
    });
    const { fetch, peak } = slowWire((request) => fake.handle(request));
    const work = affinityCrmDefinition.create(depsOn(fetch)).quietDeals(
      {
        access: { accessToken: key },
        quietSince: "2026-11-01T00:00:00Z",
        maxResults: 20,
      },
      ctl
    );
    await vi.runAllTimersAsync();
    await work;
    expect(peak()).toBeLessThanOrEqual(vendorCallDefaults.inFlight);
  });
});
