/**
 * The vendor account alarm (decisions BAL1 to BAL6), on a fake clock and a fake mail door: one
 * mail for a burst, none for another error class, one more only when the account answers again,
 * nothing with no address, and a body of our own fixed words alone.
 */
import { describe, expect, it } from "vitest";
import {
  accountBackMail,
  accountOutMail,
  createAccountAlarm,
} from "@core/proactive/account-alarm";
import type {
  AccountAlarmClaims,
  AccountAlarmMail,
} from "@core/proactive/account-alarm";
import { accountFailureKindOf } from "@core/ports/llm";

const start = Date.UTC(2026, 11, 7, 14, 25);
const minute = 60_000;
/** Ours, on the deployment's key; `google-mail` is a person's own token, and no account of ours. */
function vendorOf(adapter: string) {
  if (["openai", "openai-guard", "openai-ocr"].includes(adapter))
    return "openai";
  return adapter === "openrouter" ? "openrouter" : undefined;
}

/**
 * The claims as the database keeps them (`accountAlarmClaims`, RAP4), in one map every alarm made
 * from it shares, as replicas share one database. Each answer comes a turn later, as a query's does.
 */
function sharedClaims(): AccountAlarmClaims {
  const rows = new Map<string, number>();
  const read = (vendor: string) => ({
    outAt: rows.get(`out:${vendor}`) ?? 0,
    backAt: rows.get(`back:${vendor}`) ?? 0,
  });
  return {
    claimOut: (vendor, at, quietMs) => {
      const { outAt, backAt } = read(vendor);
      const outstanding = backAt < outAt;
      if (outstanding || outAt >= at - quietMs) {
        return Promise.resolve({ taken: false, outstanding, outAt });
      }
      rows.set(`out:${vendor}`, at);
      return Promise.resolve({ taken: true, before: outAt, outAt: at });
    },
    claimBack: (vendor, at, sentAt) => {
      const { outAt, backAt } = read(vendor);
      const outstanding = backAt < outAt;
      if (!outstanding || sentAt <= outAt || at < outAt) {
        return Promise.resolve({ taken: false, outstanding, outAt });
      }
      rows.set(`back:${vendor}`, at);
      return Promise.resolve({ taken: true, before: backAt, outAt });
    },
    release: (vendor, mail, at, before) => {
      if (rows.get(`${mail}:${vendor}`) === at) {
        rows.set(`${mail}:${vendor}`, before);
      }
      return Promise.resolve();
    },
  };
}

function harness(mailTo = "ops@example.test", claims = sharedClaims()) {
  let clock = start;
  const sent: { to: string; mail: AccountAlarmMail }[] = [];
  let failNext = false;
  const alarm = createAccountAlarm({
    mailTo,
    quietMs: 60 * minute,
    vendorOf,
    portsOf: () => ["llm", "content-screen"],
    now: () => clock,
    claims,
    send: (to, mail) => {
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error("mail door down"));
      }
      sent.push({ to, mail });
      return Promise.resolve();
    },
  });
  return {
    alarm,
    sent,
    tick: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
    failNextSend: () => {
      failNext = true;
    },
  };
}

/** Lets a rejected send's handler run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the vendor account alarm", () => {
  it("sends one mail for a burst of failures across one vendor's adapters", async () => {
    const { alarm, sent, tick } = harness();
    for (let call = 0; call < 50; call += 1) {
      alarm.failed(call % 2 === 0 ? "openai" : "openai-guard", "out_of_credit");
      tick(1000);
    }
    alarm.failed("openai-ocr", "out_of_credit");
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("ops@example.test");
    expect(sent[0]?.mail).toEqual({
      subject: "Operator alert: openai account out of credit",
      text: [
        "The openai account has run out of credit, since 2026-12-07 14:25 UTC.",
        "Degraded: model calls (each route moves to the next vendor in its chain, where it has one); the content screen (a read it cannot check is marked unscreened, never clean).",
        "What to do: Add credit to the account in the vendor's console. Calls move back by themselves once it answers, and one more mail says so.",
        "pnpm ctl doctor names the open incident until someone closes it.",
      ].join("\n"),
      idempotencyKey: `account-out-openai-${String(Math.floor(start / (60 * minute)))}`,
    });
  });

  it("sends nothing for another vendor error class, or for a person's own token", async () => {
    const { alarm, sent } = harness();
    for (const reason of [
      "rate_limited",
      "server_error",
      "network",
      "bad_request",
      "first_output_timeout",
      "refused",
    ]) {
      alarm.failed("openai", accountFailureKindOf(reason));
    }
    alarm.failed("google-mail", "key_refused");
    alarm.failed("an-adapter-nobody-listed", "out_of_credit");
    await settle();
    expect(sent).toEqual([]);
    expect(accountFailureKindOf("billing")).toBe("out_of_credit");
    expect(accountFailureKindOf("auth")).toBe("key_refused");
  });

  it("sends a second mail only when a call sent after the last failure is answered", async () => {
    const { alarm, sent, tick, now } = harness();
    alarm.failed("openai", "out_of_credit");
    // The "out" mail has gone before any "back" may.
    await settle();
    const inFlight = now();
    tick(10 * minute);
    alarm.failed("openai-guard", "out_of_credit");
    // Sent before the newest failure: proves nothing.
    alarm.answered("openai", inFlight);
    // Another vendor answering says nothing of this one.
    alarm.answered("openrouter", now() + 1);
    await settle();
    expect(sent).toHaveLength(1);
    tick(70 * minute);
    alarm.answered("openai-guard", now() - 1);
    alarm.answered("openai", now());
    await settle();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.mail).toEqual({
      subject: "Operator alert cleared: openai account answers again",
      text: [
        "The openai account answers again as of 2026-12-07 15:45 UTC.",
        "It ran out of credit from 2026-12-07 14:25 UTC, about 80 min.",
        'Calls move back by themselves. pnpm ctl doctor names the incident; pnpm ctl incident close <id> --reason "..." closes it.',
      ].join("\n"),
      idempotencyKey: `${sent[0]?.mail.idempotencyKey ?? ""}-back`,
    });
  });

  it("holds a new episode inside the bound, then tells the truth at the next failure past it", async () => {
    const { alarm, sent, tick, now } = harness();
    alarm.failed("openai", "out_of_credit");
    await settle();
    tick(5 * minute);
    alarm.answered("openai", now());
    await settle();
    expect(sent.map(({ mail }) => mail.subject)).toEqual([
      "Operator alert: openai account out of credit",
      "Operator alert cleared: openai account answers again",
    ]);
    tick(5 * minute);
    alarm.failed("openai", "out_of_credit");
    tick(20 * minute);
    alarm.failed("openai", "out_of_credit");
    await settle();
    expect(sent).toHaveLength(2);
    tick(31 * minute);
    alarm.failed("openai", "out_of_credit");
    await settle();
    expect(sent).toHaveLength(3);
    expect(sent[2]?.mail.text).toContain("since 2026-12-07 14:35 UTC");
  });

  it("sends nothing at all while the settings hold no address", async () => {
    const { alarm, sent, tick, now } = harness("");
    alarm.failed("openai", "out_of_credit");
    tick(minute);
    alarm.answered("openai", now());
    await settle();
    expect(sent).toEqual([]);
  });

  it("tries a mail that could not go again a minute on, and only then", async () => {
    const { alarm, sent, tick, failNextSend } = harness();
    failNextSend();
    alarm.failed("openai", "key_refused");
    await settle();
    tick(30_000);
    alarm.failed("openai", "key_refused");
    await settle();
    expect(sent).toHaveLength(0);
    tick(31_000);
    alarm.failed("openai", "key_refused");
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.mail.subject).toBe(
      "Operator alert: openai account key refused"
    );
    expect(sent[0]?.mail.text).toContain(
      "What to do: Check the key in your secrets store and in the vendor's console."
    );
  });

  it("sends no 'back' for an 'out' mail still on its way, or one that could not go", async () => {
    const { alarm, sent, tick, now, failNextSend } = harness();
    failNextSend();
    alarm.failed("openai", "out_of_credit");
    tick(1000);
    // Answered before the "out" mail settled, and it then fails: the operator was told nothing.
    alarm.answered("openai", now());
    await settle();
    alarm.answered("openai", now());
    expect(sent).toEqual([]);
    // Out again a minute on, and only once it has gone does an answer send the "back".
    tick(minute);
    alarm.failed("openai", "out_of_credit");
    tick(1000);
    alarm.answered("openai", now());
    await settle();
    expect(sent).toHaveLength(1);
    alarm.answered("openai", now());
    await settle();
    expect(sent.map(({ mail }) => mail.subject)).toEqual([
      "Operator alert: openai account out of credit",
      "Operator alert cleared: openai account answers again",
    ]);
  });

  it("mails a refusal that names neither credit nor key as what it is (RAP1)", async () => {
    const { alarm, sent } = harness();
    alarm.failed("openai-guard", "refused");
    await settle();
    expect(sent[0]?.mail.subject).toBe(
      "Operator alert: openai account refusing our calls"
    );
    expect(sent[0]?.mail.text).toContain(
      "The openai account refuses our calls (the key, or the account behind it), since 2026-12-07 14:25 UTC."
    );
    expect(sent[0]?.mail.text).toContain(
      "What to do: Check the key in your secrets store, and the account's credit and standing in the vendor's console."
    );
  });

  // Cold review D3: the state lived in one process, so two replicas, or one restarted, mailed
  // "out" twice across an hour's edge and lost "back".
  it("sends one 'out' and one 'back' between two replicas on the same claims (RAP4)", async () => {
    const claims = sharedClaims();
    const one = harness("ops@example.test", claims);
    const two = harness("ops@example.test", claims);
    // Each sees the outage, the second a minute later and across the hour's edge.
    one.tick(34 * minute);
    one.alarm.failed("openai", "out_of_credit");
    await settle();
    two.tick(36 * minute);
    two.alarm.failed("openai-guard", "out_of_credit");
    await settle();
    expect([...one.sent, ...two.sent]).toHaveLength(1);
    // Only the second sees the account answer again; it sends the "back" the first's "out" owes.
    two.tick(10 * minute);
    two.alarm.answered("openai", two.now());
    await settle();
    one.tick(12 * minute);
    one.alarm.answered("openai", one.now());
    await settle();
    expect(one.sent.map(({ mail }) => mail.subject)).toEqual([
      "Operator alert: openai account out of credit",
    ]);
    expect(two.sent.map(({ mail }) => mail.subject)).toEqual([
      "Operator alert cleared: openai account answers again",
    ]);
    expect(two.sent[0]?.mail.idempotencyKey).toBe(
      `${one.sent[0]?.mail.idempotencyKey ?? ""}-back`
    );
  });

  it("sends the 'back' from a process restarted after the 'out', and no second 'out' (RAP4)", async () => {
    const claims = sharedClaims();
    const before = harness("ops@example.test", claims);
    before.alarm.failed("openai", "key_refused");
    await settle();
    // Restarted while the key is still refused: it sees the failure, and the "out" has gone.
    const after = harness("ops@example.test", claims);
    after.tick(2 * minute);
    after.alarm.failed("openai", "key_refused");
    await settle();
    expect(after.sent).toEqual([]);
    after.tick(20 * minute);
    after.alarm.answered("openai", after.now());
    await settle();
    expect(after.sent[0]?.mail.text).toContain(
      "It refused our key from 2026-12-07 14:25 UTC, about 22 min."
    );
    // A third that never saw a failure says what it knows: that the calls could not be taken.
    const fresh = harness("ops@example.test", sharedClaims());
    const seen = harness("ops@example.test", claims);
    seen.tick(70 * minute);
    seen.alarm.failed("openai", "out_of_credit");
    await settle();
    const third = harness("ops@example.test", claims);
    third.tick(75 * minute);
    third.alarm.answered("openai", third.now());
    await settle();
    expect(third.sent[0]?.mail.text).toContain(
      "It could not take our calls from 2026-12-07 15:35 UTC, about 5 min."
    );
    // Nothing is owed where no "out" was claimed.
    fresh.alarm.answered("openai", fresh.now());
    await settle();
    expect(fresh.sent).toEqual([]);
  });

  it("writes only fixed words, a vendor's id, ports and times: no key and no person's words", () => {
    const planted = [
      `sk-${"x".repeat(24)}`,
      "OPENAI_API_KEY",
      "remind me to call mum",
      "Bearer ",
      "@",
    ];
    const out = accountOutMail({
      vendor: "openai",
      kind: "out_of_credit",
      since: start,
      ports: ["llm", "ocr", "files"],
      idempotencyKey: "k",
    });
    const back = accountBackMail({
      vendor: "openai",
      kind: "key_refused",
      since: start,
      at: start + 3 * minute,
      idempotencyKey: "k-back",
    });
    for (const body of [out.subject, out.text, back.subject, back.text]) {
      for (const word of planted) expect(body).not.toContain(word);
    }
    // A port with no words of its own reads as its id, a code.
    expect(out.text).toContain(
      "Degraded: model calls (each route moves to the next vendor in its chain, where it has one); reading pictures and scanned pages; files."
    );
    expect(back.text).toContain(
      "It refused our key from 2026-12-07 14:25 UTC, about 3 min."
    );
  });
});
