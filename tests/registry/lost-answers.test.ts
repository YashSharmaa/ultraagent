/**
 * A send whose answer was lost reads as one that may already have gone (decision ONP9, the cold
 * check of ONP7): the real Gmail, Outlook and agent mail adapters, made as the composition makes
 * them (`notedFetch` for their way out, `actingMarked` around them), each against a made-up vendor
 * that rejects the request, answers 503 or answers 200 with a body that does not parse. On a send
 * each reads `maybe_done`; on a read the same reads `passing`; a 4xx refusal of a send keeps its own
 * meaning. A travel partner's order interface behind a flights or stays adapter (ONP11): a cancel
 * confirmed whose answer was lost reads `maybe_done`, and its read of the order `passing`. Made-up
 * addresses and ids; nothing leaves the process.
 */
import { describe, expect, it } from "vitest";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import { outlookMailDefinition } from "@adapters/mail/outlook-mail/definition";
import { resendMailDefinition } from "@adapters/agent-mail/resend/definition";
import { duffelOrdersDefinition } from "@adapters/flights/duffel-orders/definition";
import { bookingDemandDefinition } from "@adapters/stays/booking-demand/definition";
import { actingMarked, notedFetch } from "@compose/acting-calls";
import { vendorCalls } from "@config/settings";
import type { Ctl } from "@core/ports/common";
import { isTravelPartner } from "@core/ports/travel-partner";
import type { CancelQuote } from "@core/ports/travel-partner";
import { failureKindOf } from "@agent/lib/registry/failure-kinds";

/** How the made-up vendor answers the request that matters; every other request is answered. */
type Loss = "rejected" | "5xx" | "unparseable";

function answerOf(loss: Loss | number): Promise<Response> {
  if (loss === "rejected") {
    return Promise.reject(new TypeError("fetch failed"));
  }
  if (loss === "5xx")
    return Promise.resolve(new Response(null, { status: 503 }));
  if (loss === "unparseable") {
    return Promise.resolve(
      new Response("<html>gateway</html>", {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
  }
  return Promise.resolve(
    Response.json({ error: { code: "refused" } }, { status: loss })
  );
}

/** An answer that is read, as JSON text. */
function json(text: string, status = 200) {
  return Promise.resolve(
    new Response(text, {
      status,
      headers: { "content-type": "application/json" },
    })
  );
}

const ctl = (): Ctl => ({ market: "us", signal: new AbortController().signal });

/** The kind a failure reads as, or "settled" where the call did not fail. */
async function kindOf<T>(run: () => Promise<T>) {
  try {
    await run();
  } catch (cause) {
    return failureKindOf(cause) ?? "own words";
  }
  return "settled";
}

const deps = (fetch: typeof globalThis.fetch, env = {}) => ({
  env,
  now: () => Date.now(),
  routeFor: () => ({ model: "none" }),
  fetch: notedFetch(fetch),
  // One try, so a failed request fails the call with no wait.
  vendorCalls: { ...vendorCalls, attempts: 1 },
});

const outgoing = {
  to: ["ana@example.com"],
  cc: [],
  bcc: [],
  subject: "Lunch",
  body: "Friday works.",
  idempotencyId: "onp8-send-1",
};

function gmail(loss: Loss | number) {
  const made = mailGoogleDefinition.create(
    deps((target) => {
      const url = String(target instanceof Request ? target.url : target);
      // The send and the search's list are each the request that matters.
      if (url.includes("/messages/send") || url.includes("/messages?")) {
        return answerOf(loss);
      }
      return json('{"id":"m1","threadId":"t1"}');
    })
  );
  return actingMarked("mail", made);
}

function outlook(loss: Loss | number) {
  const made = outlookMailDefinition.create(
    deps((target, init) => {
      const url = String(target instanceof Request ? target.url : target);
      const method = init?.method ?? "GET";
      // The send itself, after the key's look and the draft, is the request that matters.
      if (url.endsWith("/send")) return answerOf(loss);
      if (method === "POST") {
        return json('{"id":"d1","conversationId":"c1"}', 201);
      }
      return json('{"value":[]}');
    })
  );
  return actingMarked("mail", made);
}

/** A list read, as a search with no words asks for it. */
function outlookRead(loss: Loss | number) {
  const made = outlookMailDefinition.create(deps(() => answerOf(loss)));
  return actingMarked("mail", made);
}

function agentMail(loss: Loss | number) {
  const made = resendMailDefinition.create(
    deps(() => answerOf(loss), {
      RESEND_API_KEY: "re_test_onp8",
      RESEND_WEBHOOK_SECRET: "whsec_test",
      AGENT_MAIL_DOMAIN: "mail.example.com",
    })
  );
  return actingMarked("agent-mail", made);
}

const access = { accessToken: "ya29.fake" };
const losses: readonly Loss[] = ["rejected", "5xx", "unparseable"];

describe("a send whose answer was lost (ONP9)", () => {
  for (const loss of losses) {
    it(`Gmail: ${loss} on a send may have gone; on a read it passes`, async () => {
      expect(
        await kindOf(() => gmail(loss).send({ access, mail: outgoing }, ctl()))
      ).toBe("maybe_done");
      expect(
        await kindOf(() =>
          gmail(loss).search({ access, text: "lunch", maxResults: 3 }, ctl())
        )
      ).toBe("passing");
    });

    it(`Outlook: ${loss} on a send may have gone; on a read it passes`, async () => {
      expect(
        await kindOf(() =>
          outlook(loss).send({ access, mail: outgoing }, ctl())
        )
      ).toBe("maybe_done");
      expect(
        await kindOf(() =>
          outlookRead(loss).search({ access, text: "", maxResults: 3 }, ctl())
        )
      ).toBe("passing");
    });

    it(`agent mail: ${loss} on a send may have gone; on a read it passes`, async () => {
      expect(
        await kindOf(() =>
          agentMail(loss).send(
            {
              from: { address: "ana.assistant@mail.example.com", name: "A" },
              to: ["bo@example.com"],
              subject: "Lunch",
              text: "Friday works.",
              idempotencyKey: "onp8-agent-1",
            },
            ctl()
          )
        )
      ).toBe("maybe_done");
      expect(
        await kindOf(() => agentMail(loss).fetchInbound("in-1", ctl()))
      ).toBe("passing");
    });
  }

  it("a 4xx refusal of a send keeps its own meaning", async () => {
    expect(
      await kindOf(() => gmail(403).send({ access, mail: outgoing }, ctl()))
    ).toBe("account_limit");
    expect(
      await kindOf(() => gmail(400).send({ access, mail: outgoing }, ctl()))
    ).toBe("stopped");
    expect(
      await kindOf(() => outlook(404).send({ access, mail: outgoing }, ctl()))
    ).toBe("not_found");
    expect(
      await kindOf(() =>
        agentMail(422).send(
          {
            from: { address: "ana.assistant@mail.example.com", name: "A" },
            to: ["bo@example.com"],
            subject: "Lunch",
            text: "Friday works.",
            idempotencyKey: "onp8-agent-2",
          },
          ctl()
        )
      )
    ).toBe("stopped");
  });

  it("a send that failed before any request went keeps its own meaning", async () => {
    let requests = 0;
    const made = actingMarked(
      "mail",
      outlookMailDefinition.create(
        deps(() => {
          requests += 1;
          return answerOf("rejected");
        })
      )
    );
    // The key's look is a read: nothing that could send went, so nothing may have gone.
    expect(
      await kindOf(() => made.send({ access, mail: outgoing }, ctl()))
    ).toBe("passing");
    expect(requests).toBe(1);
  });
});

/** A travel partner made as the composition makes it, every request answered as `loss`. */
function partner(port: "flights" | "stays", loss: Loss | number) {
  if (port === "flights") {
    const made = actingMarked(
      "flights",
      duffelOrdersDefinition.create(
        deps(() => answerOf(loss), { DUFFEL_API_TOKEN: "duffel_test_fake" })
      )
    );
    if (!isTravelPartner(made)) throw new Error("not a partner");
    return made;
  }
  const made = actingMarked(
    "stays",
    bookingDemandDefinition.create(
      deps(() => answerOf(loss), {
        BOOKING_DEMAND_API_KEY: "demand-test-key",
        BOOKING_DEMAND_AFFILIATE_ID: "123456",
      })
    )
  );
  if (!isTravelPartner(made)) throw new Error("not a partner");
  return made;
}

const cancelQuote: CancelQuote = {
  id: "ore_0001",
  order: {
    orderId: "ord_0001",
    handle: JSON.stringify({
      reservation: "r1",
      accommodation: 1,
      product: "p1",
      adults: 1,
      country: "us",
      currency: "USD",
    }),
  },
  nothingPaid: false,
};

describe("a travel partner's step whose answer was lost (ONP11)", () => {
  for (const loss of losses) {
    it(`a flight partner: ${loss} on a cancel may have gone; on a read it passes`, async () => {
      expect(
        await kindOf(() =>
          partner("flights", loss).confirmCancel(cancelQuote, ctl())
        )
      ).toBe("maybe_done");
      expect(
        await kindOf(() =>
          partner("flights", loss).retrieve(cancelQuote.order, ctl())
        )
      ).toBe("passing");
    });

    it(`a stay partner: ${loss} on a cancel may have gone`, async () => {
      expect(
        await kindOf(() =>
          partner("stays", loss).confirmCancel(cancelQuote, ctl())
        )
      ).toBe("maybe_done");
    });
  }

  it("a partner's 4xx refusal of a cancel keeps its own meaning", async () => {
    expect(
      await kindOf(() =>
        partner("flights", 422).confirmCancel(cancelQuote, ctl())
      )
    ).toBe("stopped");
  });
});
