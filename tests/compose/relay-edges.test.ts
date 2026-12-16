/**
 * The relay's answer at its edges (RLY1, RLY8, RLY9), on fakes, through the real connection-service
 * adapter and the real Outlook relay adapter: a listing of 5,000 rows and one row of 5 MB read
 * whole; an answer exactly at the cap read whole and one byte past it failed as too large, never
 * handed on in part; a staged file's key 2,000 levels down still refused (the walk finds what the
 * recursive one found, at any depth); and two large reads at once each read whole. No person's
 * data.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { composioAppsDefinition } from "@adapters/apps/composio/definition";
import { outlookMailRelayDefinition } from "@adapters/mail/outlook-mail/definition";
import { vendorCalls } from "@config/settings";
import type { JsonValue } from "@core/control-plane/types";
import { appErrorCodes, strictAppCallPolicy } from "@core/ports/apps";
import type { AppCallPolicy, AppSpendHold } from "@core/ports/apps";
import type { ConnectorAccess } from "@core/ports/connector";
import { FakeComposio } from "@tests/helpers/fake-composio";
import { headersListing } from "@tests/helpers/headers-listing";

// Keys built at run time, never literals.
const key = ["cmp", "test", "x".repeat(16)].join("_");
const owner = `u_${"e".repeat(64)}`;
const founders: AppCallPolicy = {
  ...strictAppCallPolicy,
  retention: "founders-test",
};
const sentSchema = z.looseObject({ endpoint: z.string().optional() });

/** The service's answer to one relayed listing, as text. */
const answerOf = (data: JsonValue) =>
  JSON.stringify({
    result_type: "completed",
    status: 200,
    headers: { "content-type": "application/json" },
    data,
  });

/** A value `depth` levels down, an object in a list in an object, with `leaf` at the bottom. */
function deep(depth: number, leaf: JsonValue): JsonValue {
  let value: JsonValue = leaf;
  for (let at = 0; at < depth; at += 1) {
    value = at % 2 === 0 ? { inner: value } : [value];
  }
  return value;
}

function world(
  answers: { readonly inbox: string; readonly sent?: string },
  answerBytes: number = vendorCalls.answerBytes
) {
  const fake = new FakeComposio({ main: key });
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
  let relayed = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname.endsWith("/proxy_execute")) {
      relayed += 1;
      const sent = sentSchema.parse(await request.json());
      return new Response(
        sent.endpoint?.includes("/sentitems/") === true
          ? (answers.sent ?? answers.inbox)
          : answers.inbox,
        { headers: { "content-type": "application/json" } }
      );
    }
    return fake.fetch(request);
  };
  const deps = {
    env: { COMPOSIO_API_KEY: key },
    fetch,
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    vendorCalls: { ...vendorCalls, answerBytes },
  };
  const apps = composioAppsDefinition.create(deps);
  const mail = outlookMailRelayDefinition.create(deps);
  const accounted: string[] = [];
  const hold: AppSpendHold = {
    reserve: () => Promise.resolve(true),
    settle: () => undefined,
    refusedBy: () => "spend",
  };
  const ctl = {
    market: "us",
    signal: new AbortController().signal,
    account: (usage: { readonly state: string }) => {
      accounted.push(usage.state);
    },
  };
  const access: ConnectorAccess = {
    accessToken: "",
    provider: "microsoft",
    relay: {
      send: (request, signal) =>
        apps.relay(
          {
            ...request,
            owner,
            accountId: account.id,
            app: "outlook",
            policy: founders,
            hold,
          },
          { ...ctl, signal }
        ),
    },
  };
  const read = (folder?: "sent") =>
    mail.search(
      { access, text: "", maxResults: 1000, headersOnly: true, folder },
      ctl
    );
  return { read, accounted, relayed: () => relayed };
}

describe("a relayed listing at its edges", () => {
  it("reads a listing of 5,000 rows whole", async () => {
    const { read } = world({ inbox: answerOf(headersListing(5000)) });
    expect((await read()).length).toBe(5000);
  });

  it("reads one row of 5 MB whole, under the 8 MiB cap", async () => {
    const listing = headersListing(3);
    const rows = z.looseObject({ value: z.array(z.json()) }).parse(listing);
    const big = {
      ...z.looseObject({}).parse(rows.value[0]),
      from: {
        emailAddress: { name: "n".repeat(5 * 1024 * 1024), address: "a@b.co" },
      },
    };
    const text = answerOf({ ...rows, value: [big, ...rows.value.slice(1)] });
    expect(text.length).toBeGreaterThan(5 * 1024 * 1024);
    const { read } = world({ inbox: text });
    expect((await read()).length).toBe(3);
  });

  it("reads an answer of exactly the cap whole, and fails one a byte past it as too large", async () => {
    const text = answerOf(headersListing(200));
    const atCap = await world({ inbox: text }, text.length).read();
    expect(atCap.length).toBe(200);
    const over = world({ inbox: text }, text.length - 1);
    const failure = await over.read().catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ code: appErrorCodes.tooLarge });
    expect(over.relayed()).toBe(1);
    expect(over.accounted.at(-1)).toBe("finished");
  });

  it("still refuses a staged file's key 2,000 levels down, and reads a deep answer with none", async () => {
    const listing = z
      .looseObject({ value: z.array(z.json()) })
      .parse(headersListing(2));
    const withKey = answerOf({
      ...listing,
      extra: deep(2000, { s3Url: "https://example.com/x" }),
    });
    const refused = await world({ inbox: withKey })
      .read()
      .catch((cause: unknown) => cause);
    expect(refused).toMatchObject({ code: appErrorCodes.fileRefused });
    const bytesDeep = answerOf({
      ...listing,
      extra: deep(2000, { contentBytes: "QUJD" }),
    });
    const refusedBytes = await world({ inbox: bytesDeep })
      .read()
      .catch((cause: unknown) => cause);
    expect(refusedBytes).toMatchObject({ code: appErrorCodes.fileRefused });
    const clean = answerOf({ ...listing, extra: deep(2000, "leaf") });
    expect((await world({ inbox: clean }).read()).length).toBe(2);
  });

  it("reads two large listings at once, each whole", async () => {
    const { read } = world({
      inbox: answerOf(headersListing(1000, "inbox")),
      sent: answerOf(headersListing(1000, "sent")),
    });
    const [inbox, sent] = await Promise.all([read(), read("sent")]);
    expect(inbox.length).toBe(1000);
    expect(sent.length).toBe(1000);
    expect(new Set([...inbox, ...sent].map(({ id }) => id)).size).toBe(2000);
  });
});
