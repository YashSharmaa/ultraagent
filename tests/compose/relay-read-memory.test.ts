/**
 * The journey of the memory kill of 2026-12-04, on fakes: a records read of an Outlook the
 * connection service holds, its newest 1,000 inbox headers and then 1,000 sent, through the real
 * connection-service adapter (its wire, its relay and every check on the answer) and the real
 * Outlook adapter, as `tally` reads it. Only the network is made up: the service's answers are
 * written once, before anything is measured, at the incident's shape (about 0.7 MB each).
 *
 * What it holds (RLY1 to RLY9): the read hands back every header, allocates under a stated number,
 * and an answer past the deployment's cap fails as `apps.too_large`, billed as answered and never
 * handed on in part. On the recursive walks the same two reads allocated 1.9 GB in 1.5 s (measured by
 * this test before the change) and grew a live heap by 431 MB in 0.86 s (the incident).
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { composioAppsDefinition } from "@adapters/apps/composio/definition";
import { outlookMailRelayDefinition } from "@adapters/mail/outlook-mail/definition";
import { vendorCalls } from "@config/settings";
import { appErrorCodes, strictAppCallPolicy } from "@core/ports/apps";
import type { AppCallPolicy, AppSpendHold } from "@core/ports/apps";
import { PortError } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import { answerBytesDefault } from "@core/ports/read-body";
import { FakeComposio } from "@tests/helpers/fake-composio";
import {
  allocatedAcross,
  headersListing,
} from "@tests/helpers/headers-listing";

// Keys built at run time, never literals.
const key = ["cmp", "test", "x".repeat(16)].join("_");
const owner = `u_${"d".repeat(64)}`;
const founders: AppCallPolicy = {
  ...strictAppCallPolicy,
  retention: "founders-test",
};

/** What the relay asks the service to carry: only where to, read here. */
const sentSchema = z.looseObject({ endpoint: z.string().optional() });

/** The service's whole answer to one relayed listing, as text, written before any measuring. */
const answerText = (folder: string, count: number) =>
  JSON.stringify({
    result_type: "completed",
    status: 200,
    headers: { "content-type": "application/json" },
    data: headersListing(count, folder),
  });

function world(options: { readonly answerBytes?: number } = {}) {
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
  const answers = {
    inbox: answerText("inbox", 1000),
    sent: answerText("sent", 1000),
  };
  let relayed = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname.endsWith("/proxy_execute")) {
      relayed += 1;
      const sent = sentSchema.parse(await request.json());
      return new Response(
        sent.endpoint?.includes("/sentitems/") === true
          ? answers.sent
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
    vendorCalls: {
      ...vendorCalls,
      answerBytes: options.answerBytes ?? vendorCalls.answerBytes,
    },
  };
  const apps = composioAppsDefinition.create(deps);
  const mail = outlookMailRelayDefinition.create(deps);
  const settled: [number, number][] = [];
  const accounted: string[] = [];
  const hold: AppSpendHold = {
    reserve: () => Promise.resolve(true),
    settle: (reserved, used) => {
      settled.push([reserved, used]);
    },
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
  return { read, settled, accounted, relayed: () => relayed, answers };
}

describe("a records read of an Outlook the connection service holds (the memory kill of 2026-12-04)", () => {
  it("reads 1,000 inbox and 1,000 sent headers whole, allocating under 96 MB for both", async () => {
    const { read, answers } = world();
    for (const text of Object.values(answers)) {
      expect(text.length).toBeGreaterThan(600_000);
      expect(text.length).toBeLessThan(900_000);
    }
    // Once first, so the adapters' own start (the catalogue index, a session) is not counted.
    await read();
    let inbox = 0;
    let sent = 0;
    const allocated = await allocatedAcross(async () => {
      inbox = (await read()).length;
      sent = (await read("sent")).length;
    });
    expect(inbox).toBe(1000);
    expect(sent).toBe(1000);
    expect(allocated).toBeLessThan(96 * 1024 * 1024);
  });

  it("fails an answer past the cap as too large, billed as answered, and hands nothing on", async () => {
    const { read, settled, accounted, relayed } = world({
      answerBytes: 256 * 1024,
    });
    const failure = await read().catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(PortError);
    expect(failure).toMatchObject({ code: appErrorCodes.tooLarge });
    expect(relayed()).toBe(1);
    // It reached Outlook and came back: the call is used and finished, never "did not answer".
    expect(settled.at(-1)?.[1]).toBe(settled.at(-1)?.[0]);
    expect(accounted.at(-1)).toBe("finished");
  });

  it("holds the default cap to the deployment's setting", () => {
    expect(vendorCalls.answerBytes).toBe(answerBytesDefault);
  });
});
