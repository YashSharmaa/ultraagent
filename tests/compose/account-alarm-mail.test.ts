/**
 * The vendor account alarm's one mail through the operators' mail door (decisions BAL1 to BAL6,
 * RAP1 to RAP4), on a fake mail port, with each mail claimed in real SQL with the migrations: from
 * and to, nothing while the address is empty or no door serves, one account's answer never proving
 * another's, and one "out" and one "back" across replicas and a restart; and a vendor's answer on the
 * wire, through the gate's own account watch for each real adapter (RAP11): only a refusal of our own
 * key mails, and a refusal about a person never does. Nothing leaves the process.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { operatorAccountAlarm } from "@compose/account-alarm";
import { accountWatchOf } from "@compose/gate";
import { adapterRegistry } from "@compose/registry";
import { watchedFetch } from "@compose/watch";
import type { AgentMailOutgoing } from "@core/ports/agent-mail";
import { opsAlertRuns } from "@db/schema/alerts";
import { accountAlarmClaims } from "@db/services/alerts";

const key = `sk-${"x".repeat(24)}`;
const personWords = "remind me to call mum at 8";

const pglite = new PGlite();
const database = drizzle(pglite);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

// Each case starts with no mail claimed, as a new database does.
beforeEach(async () => {
  await database.delete(opsAlertRuns);
});

afterAll(async () => {
  await pglite.close();
});
function door(domain: string | undefined) {
  const sent: AgentMailOutgoing[] = [];
  let asked = 0;
  return {
    sent,
    asked: () => asked,
    mail: () => {
      asked += 1;
      return Promise.resolve({
        port: {
          domain: () => domain,
          send: (mail: AgentMailOutgoing) => {
            sent.push(mail);
            return Promise.resolve({ id: `m${String(sent.length)}` });
          },
        },
      });
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function alarmOn(
  fake: ReturnType<typeof door>,
  mailTo: string,
  now = () => Date.UTC(2026, 11, 7, 14, 25)
) {
  return operatorAccountAlarm({
    mailTo,
    quietMinutes: 60,
    registry: adapterRegistry,
    plane: () => controlPlane,
    mail: fake.mail,
    productName: "Product",
    now,
    claims: accountAlarmClaims(database),
  });
}

/** Until every query and mail a call set going has settled. */ async function drained() {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each turn lets the next query finish.
    await settle();
  }
}
describe("the alarm through the operators' mail door", () => {
  it("mails one alert from the alerts address to the settings' address alone", async () => {
    const fake = door("mail.example.test");
    const alarm = alarmOn(fake, "ops@example.test");
    for (let call = 0; call < 20; call += 1) {
      alarm.failed(call % 2 ? "openai" : "openai-guard", "out_of_credit");
    }
    await settle();
    expect(fake.sent).toHaveLength(1);
    const [mail] = fake.sent;
    expect(mail?.from).toEqual({
      address: "alerts@mail.example.test",
      name: "Product alerts",
    });
    expect(mail?.to).toEqual(["ops@example.test"]);
    expect(mail?.subject).toBe("Operator alert: openai account out of credit");
    for (const word of [key, personWords]) {
      expect(mail?.text).not.toContain(word);
    }
  });

  it("asks for no mail door and sends nothing while the address is empty", async () => {
    const fake = door("mail.example.test");
    const alarm = alarmOn(fake, "");
    alarm.failed("openai", "out_of_credit");
    alarm.answered("openai", Date.UTC(2026, 11, 8));
    await settle();
    expect(fake.asked()).toBe(0);
    expect(fake.sent).toEqual([]);
  });

  it("sends no 'back' for one vendor's account from another's answer on the same adapter (RAP3)", async () => {
    let clock = Date.UTC(2026, 11, 7, 16, 5);
    const fake = door("mail.example.test");
    const alarm = alarmOn(fake, "ops-rap3@example.test", () => clock);
    alarm.failed("openai-openrouter-memory", "out_of_credit", "api.openai.com");
    await drained();
    clock += 60_000;
    // The rerank on OpenRouter's key goes through: OpenAI's account is no better for it.
    alarm.answered("openai-openrouter-memory", clock, "openrouter.ai");
    await drained();
    expect(fake.sent.map((mail) => mail.subject)).toEqual([
      "Operator alert: openai account out of credit",
    ]);
    clock += 60_000;
    alarm.answered("openai-openrouter-memory", clock, "api.openai.com");
    await drained();
    expect(fake.sent.map((mail) => mail.subject)).toEqual([
      "Operator alert: openai account out of credit",
      "Operator alert cleared: openai account answers again",
    ]);
  });

  // Cold review D3: two replicas, or a restart, each kept their own memory of what went.
  it("claims each mail once in the database, across replicas and a restart (RAP4)", async () => {
    let clock = Date.UTC(2026, 11, 7, 17, 58);
    const now = () => clock;
    const fake = door("mail.example.test");
    const one = alarmOn(fake, "ops-rap4@example.test", now);
    const two = alarmOn(fake, "ops-rap4@example.test", now);
    one.failed("brave", "refused");
    await drained();
    // The other replica, across the hour's edge, and then a restart: no second "out".
    clock += 3 * 60_000;
    two.failed("brave", "refused");
    await drained();
    const restarted = alarmOn(fake, "ops-rap4@example.test", now);
    clock += 60_000;
    restarted.failed("brave", "refused");
    await drained();
    expect(fake.sent.map((mail) => mail.subject)).toEqual([
      "Operator alert: brave account refusing our calls",
    ]);
    // The restarted process sees the account answer: the "back" goes once, from it alone.
    const fresh = alarmOn(fake, "ops-rap4@example.test", now);
    clock += 5 * 60_000;
    fresh.answered("brave", clock);
    await drained();
    one.answered("brave", clock);
    two.answered("brave", clock);
    await drained();
    expect(fake.sent.map((mail) => mail.subject)).toEqual([
      "Operator alert: brave account refusing our calls",
      "Operator alert cleared: brave account answers again",
    ]);
    expect(fake.sent[1]?.text).toContain(
      "It could not take our calls from 2026-12-07 17:58 UTC, about 9 min."
    );
  });

  it("sends nothing where no mail door serves the deployment", async () => {
    const fake = door(undefined);
    const alarm = alarmOn(fake, "ops@example.test");
    alarm.failed("openai", "out_of_credit");
    await settle();
    expect(fake.asked()).toBe(1);
    expect(fake.sent).toEqual([]);
  });
});

/** Telegram's own words when a person blocked the bot: about them, never about our token. */
const blocked = {
  ok: false,
  error_code: 403,
  description: "Forbidden: bot was blocked by the user",
};

/** A revoked key's answer, as the vendors say it: 401 Unauthorized. */
const revoked = { error: { message: `Incorrect API key provided: ${key}` } };

const botToken = `123456:${"x".repeat(35)}`;

/**
 * One adapter's wire as the gate builds it (`accountWatchOf`, from its real definition and
 * `config/costs.ts`), reporting into the alarm as production does, answering every call `answer`.
 */
function wireOf(
  adapter: string,
  alarm: ReturnType<typeof operatorAccountAlarm>,
  answer: () => Response,
  now: () => number
) {
  const definition = adapterRegistry.find(({ id }) => id === adapter);
  if (definition === undefined) throw new Error(`No adapter ${adapter}.`);
  return watchedFetch({
    fetch: () => Promise.resolve(answer()),
    adapter,
    telemetry: () => undefined,
    ...accountWatchOf(adapter, definition, {
      onAccountFailure: (failing, _market, kind, host) => {
        alarm.failed(failing, kind, host);
      },
      onAccountAnswered: (answering, sentAt, host) => {
        alarm.answered(answering, sentAt, host);
      },
      now,
    }),
  });
}

describe("a vendor's answer on the wire, by what each adapter reads it as (RAP11)", () => {
  // The cold check of RAP1: one person blocking the bot mailed the operators "check the key".
  it("mails nothing when a person has blocked the bot, however many times", async () => {
    let clock = Date.UTC(2026, 11, 9, 9, 0);
    const now = () => clock;
    const fake = door("mail.example.test");
    const alarm = alarmOn(fake, "ops-blocked@example.test", now);
    const send = wireOf(
      "telegram",
      alarm,
      () => Response.json(blocked, { status: 403 }),
      now
    );
    for (let call = 0; call < 10; call += 1) {
      clock += 60_000;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One send at a time, as a person's.
      await send(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
      });
    }
    await drained();
    expect(fake.asked()).toBe(0);
    expect(fake.sent).toEqual([]);
  });

  it("mails nothing for a 403 an adapter does not read as our key's", async () => {
    const fake = door("mail.example.test");
    const alarm = alarmOn(fake, "ops-forbidden@example.test");
    for (const [adapter, url] of [
      ["brave", "https://api.search.brave.com/res/v1/web/search?q=x"],
      ["resend", "https://api.resend.com/emails"],
      ["composio", "https://backend.composio.dev/api/v3/tools/execute/X"],
      ["linq-imessage", "https://api.linqapp.com/api/partner/v3/chats"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One adapter at a time.
      await wireOf(
        adapter,
        alarm,
        () => Response.json({ error: "forbidden" }, { status: 403 }),
        () => Date.UTC(2026, 11, 9, 9, 30)
      )(url, { method: "POST" });
    }
    await drained();
    expect(fake.sent).toEqual([]);
  });

  it.each([
    [
      "the model vendor",
      "openai",
      "https://api.openai.com/v1/responses",
      "openai",
    ],
    [
      "the guard",
      "openai-guard",
      "https://api.openai.com/v1/responses",
      "openai",
    ],
    [
      "the search vendor",
      "brave",
      "https://api.search.brave.com/res/v1/web/search?q=x",
      "brave",
    ],
    [
      "Telegram",
      "telegram",
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      "telegram",
    ],
  ])(
    "mails once when %s answers a revoked key with 401",
    async (_name, adapter, url, vendor) => {
      let clock = Date.UTC(2026, 11, 9, 10, 0);
      const now = () => clock;
      const fake = door("mail.example.test");
      const alarm = alarmOn(fake, "ops-revoked@example.test", now);
      const call = wireOf(
        adapter,
        alarm,
        () => Response.json(revoked, { status: 401 }),
        now
      );
      for (let attempt = 0; attempt < 5; attempt += 1) {
        clock += 1000;
        // oxlint-disable-next-line eslint/no-await-in-loop -- One call at a time.
        await call(url, { method: "POST" });
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each claim settles before the next.
        await drained();
      }
      expect(fake.sent.map((mail) => mail.subject)).toEqual([
        `Operator alert: ${vendor} account refusing our calls`,
      ]);
      for (const word of [key, botToken, personWords]) {
        expect(fake.sent[0]?.text).not.toContain(word);
      }
    }
  );

  it.each([
    [
      "the model vendor",
      "openai",
      "https://api.openai.com/v1/responses",
      "openai",
    ],
    [
      "speech",
      "elevenlabs-voice",
      "https://api.elevenlabs.io/v1/text-to-speech/v",
      "elevenlabs",
    ],
  ])(
    "mails once for a 403 that %s's own mapper reads as our key's",
    async (_name, adapter, url, vendor) => {
      let clock = Date.UTC(2026, 11, 9, 11, 0);
      const now = () => clock;
      const fake = door("mail.example.test");
      const alarm = alarmOn(fake, "ops-marked@example.test", now);
      const call = wireOf(
        adapter,
        alarm,
        () => Response.json(revoked, { status: 403 }),
        now
      );
      for (let attempt = 0; attempt < 3; attempt += 1) {
        clock += 1000;
        // oxlint-disable-next-line eslint/no-await-in-loop -- One call at a time.
        await call(url, { method: "POST" });
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each claim settles before the next.
        await drained();
      }
      expect(fake.sent.map((mail) => mail.subject)).toEqual([
        `Operator alert: ${vendor} account refusing our calls`,
      ]);
    }
  );

  // The cold check of RAP11: on a payment rail a 402 is a person's card or bank declining (RAP14).
  it.each([
    [
      "stripe-mandates",
      "https://api.stripe.com/v1/payment_intents",
      {
        error: {
          type: "card_error",
          code: "card_declined",
          decline_code: "insufficient_funds",
          payment_intent: { id: "pi_1", status: "requires_payment_method" },
        },
      },
    ],
    [
      "square-mandates",
      "https://connect.squareup.com/v2/payments",
      { errors: [{ category: "PAYMENT_METHOD_ERROR", code: "CARD_DECLINED" }] },
    ],
  ])(
    "mails nothing when a person's card is declined on %s (402)",
    async (adapter, url, body) => {
      let clock = Date.UTC(2026, 11, 9, 11, 30);
      const now = () => clock;
      const fake = door("mail.example.test");
      const alarm = alarmOn(fake, "ops-declined@example.test", now);
      const call = wireOf(
        adapter,
        alarm,
        () => Response.json(body, { status: 402 }),
        now
      );
      for (let attempt = 0; attempt < 3; attempt += 1) {
        clock += 60_000;
        // oxlint-disable-next-line eslint/no-await-in-loop -- One charge at a time.
        await call(url, { method: "POST" });
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each claim settles before the next.
        await drained();
      }
      expect(fake.sent).toEqual([]);
    }
  );

  it("still mails once when a vendor off the payment ports answers 402, its credit run out", async () => {
    let clock = Date.UTC(2026, 11, 9, 11, 45);
    const now = () => clock;
    const fake = door("mail.example.test");
    const alarm = alarmOn(fake, "ops-credit@example.test", now);
    const call = wireOf(
      "openrouter",
      alarm,
      () => Response.json({ error: { code: 402 } }, { status: 402 }),
      now
    );
    for (let attempt = 0; attempt < 3; attempt += 1) {
      clock += 1000;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One call at a time.
      await call("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each claim settles before the next.
      await drained();
    }
    expect(fake.sent.map((mail) => mail.subject)).toEqual([
      "Operator alert: openrouter account out of credit",
    ]);
  });

  it("sends one mail for a key refused all hour, from every adapter on that account (BAL4's window)", async () => {
    let clock = Date.UTC(2026, 11, 9, 12, 0);
    const now = () => clock;
    const fake = door("mail.example.test");
    const alarm = alarmOn(fake, "ops-flood@example.test", now);
    const wires = ["openai", "openai-guard", "openai-ocr", "openai-image"].map(
      (adapter) =>
        wireOf(
          adapter,
          alarm,
          () => Response.json(revoked, { status: 401 }),
          now
        )
    );
    for (let minute = 0; minute < 59; minute += 1) {
      clock += 60_000;
      for (const call of wires) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each call in its minute.
        await call("https://api.openai.com/v1/responses", { method: "POST" });
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each minute's claim settles.
      await drained();
    }
    expect(fake.sent.map((mail) => mail.subject)).toEqual([
      "Operator alert: openai account refusing our calls",
    ]);
  });
});
