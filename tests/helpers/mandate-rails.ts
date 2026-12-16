/**
 * The five pass lines every payment provider behind PY's mandate payments port must hold, run
 * through PY's own payments desk (round 2b, PZ; decisions PY2-1 to PY2-12):
 *
 * 1. a payment inside a mandate completes, with a receipt and a signed record;
 * 2. outside the mandate, the person is asked, and nothing is charged;
 * 3. a retry never double-charges, including after the processor's answer was lost;
 * 4. no card number is stored anywhere we keep;
 * 5. refunds work, in part and in full, and a retried refund is not paid twice.
 *
 * Each adapter's own test hands in its port, wired to a fake of the provider's documented API, and
 * the few hooks that stand for what happens outside us: the person finishing on the provider's
 * own page, and the provider settling a debit that was scheduled.
 */
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { expect, it } from "vitest";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import type { PaymentCrypto } from "@core/pay-mandates/canonical";
import { refuseCardData } from "@core/pay-mandates/card-check";
import { PaymentDesk } from "@core/pay-mandates/desk";
import type { PayOutcome } from "@core/pay-mandates/desk";
import { MemoryPaymentBook } from "@core/pay-mandates/ledger";
import { verifyRecords } from "@core/pay-mandates/records";
import type { Ctl } from "@core/ports/common";
import type {
  MandatePaymentsPort,
  SetupStart,
} from "@core/ports/mandate-payments";

/** A test-only signing key, made fresh per desk. */
function testPaymentCrypto(): PaymentCrypto {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    digest: (text) => createHash("sha256").update(text).digest("hex"),
    keyId: "test-ledger-key",
    sign: (text) =>
      sign(null, Buffer.from(text), privateKey).toString("base64url"),
    verify: (text, signature, keyId) =>
      keyId === "test-ledger-key" &&
      verify(
        null,
        Buffer.from(text),
        publicKey,
        Buffer.from(signature, "base64url")
      ),
    // Letters alone, one for each half byte: unique as the hex was, and never a run of digits a
    // port could read as a card or phone number, which random hex now and then is.
    randomId: () =>
      Array.from(randomBytes(16), (byte) =>
        String.fromCodePoint(97 + (byte >> 4), 97 + (byte & 15))
      ).join(""),
  };
}

export function testCtl(market: string): Ctl {
  return { market, signal: new AbortController().signal };
}

/** What a fake processor lets the pass lines see and do. */
export interface FakeProcessor {
  /** Charges (debits, collections) the processor actually made, whatever the retries. */
  charges(): number;
  /** Refunds the processor actually made. */
  refunds(): number;
  /** The next charge is made, and its answer is lost on the way back. */
  dropNextAnswer(): void;
  /** Every number a person typed on the provider's own page, to prove none reached us. */
  typedByPerson(): readonly string[];
}

export interface PassLineSubject {
  readonly name: string;
  readonly country: string;
  readonly market: string;
  readonly currency: string;
  /** Minor units: a payment well inside the mandate below. */
  readonly smallMinor: number;
  /**
   * Where the rail's own agreement carries the mandate's cap to the bank (PayTo, UPI AutoPay), a
   * yes to a payment above it is refused there too: the limit holds outside our code, and the
   * person is offered a one-time route instead. Left out: the processor pays what they said yes to.
   */
  readonly bankEnforcesCap?: boolean | undefined;
  /** What the person gave for the provider's own form, where it needs any (Cashfree: a phone). */
  readonly payer?:
    | { readonly phone?: string; readonly email?: string }
    | undefined;
  readonly build: () => {
    readonly port: MandatePaymentsPort;
    readonly fake: FakeProcessor;
    /** The person finishes on the provider's page: types a card, approves in their bank or UPI app. */
    readonly completeSetup: (start: SetupStart) => Promise<void>;
    /** The provider settles whatever it scheduled or left pending (a pre-debit notice's day, NPP). */
    readonly settleAll?: (() => void) | undefined;
    /** A clock the desk and the fake share. */
    readonly clock: { now: number };
  };
}

const personRef = "person-ref-test";

async function readyDesk(subject: PassLineSubject) {
  const built = subject.build();
  const crypto = testPaymentCrypto();
  const book = new MemoryPaymentBook();
  const desk = new PaymentDesk({
    book,
    providers: new Map([[built.port.provider, built.port]]),
    crypto,
    config: {
      enabled: true,
      live: {},
      providersByCountry: { [subject.country]: [built.port.provider] },
      fallbackProviders: [built.port.provider],
      indiaAfaFreeLimitMinor: 1_500_000,
      yesValidMinutes: 15,
    },
    now: () => built.clock.now,
  });
  const ctl = testCtl(subject.market);
  const proposed = await desk.proposeMandate({
    personRef,
    proposal: {
      description: "Restaurant bookings, up to the cap each time",
      category: "restaurants",
      currency: subject.currency,
      perPaymentMaxMinor: subject.smallMinor * 2,
      budgetMinor: subject.smallMinor * 10,
      kind: "recurring",
      frequency: "MONTHLY",
      expiresAt: new Date(built.clock.now + 90 * 86_400_000).toISOString(),
    },
  });
  if (proposed.kind !== "confirm")
    throw new Error(`No draft: ${JSON.stringify(proposed)}`);
  const setup = await desk.startSetup(
    {
      personRef,
      mandateId: proposed.mandateId,
      country: subject.country,
      returnUrl: "https://agent.example/pay/back",
      payer: subject.payer,
    },
    ctl
  );
  if (setup.kind !== "setup")
    throw new Error(`No setup: ${JSON.stringify(setup)}`);
  expect(setup.url).toMatch(/^https:\/\//u);
  await built.completeSetup({ url: setup.url, setupRef: setup.setupRef });
  const saved = await desk.finishSetup(
    {
      personRef,
      mandateId: proposed.mandateId,
      provider: setup.provider,
      setupRef: setup.setupRef,
    },
    ctl
  );
  if (!("termsHash" in saved))
    throw new Error(`Not saved: ${JSON.stringify(saved)}`);
  const active = await desk.confirmMandate({
    personRef,
    mandateId: saved.mandateId,
    termsHash: saved.termsHash,
  });
  if (active.kind !== "active")
    throw new Error(`Not active: ${JSON.stringify(active)}`);
  return { ...built, desk, book, crypto, ctl, mandate: active.mandate };
}

function request(
  subject: PassLineSubject,
  requestId: string,
  amountMinor: number
) {
  return {
    personRef,
    payee: { id: "https://bistro.example", name: "Sample Bistro" },
    category: "restaurants" as const,
    amount: { amountMinor, currency: subject.currency },
    purpose: "Deposit, table for 2 on Saturday",
    requestId,
  };
}

/** Pay, and where the provider schedules or holds the debit, let it settle and ask again. */
async function payToTheEnd(
  ready: Awaited<ReturnType<typeof readyDesk>>,
  outcome: PayOutcome
): Promise<PayOutcome> {
  if (outcome.kind !== "scheduled" && outcome.kind !== "pending")
    return outcome;
  if (ready.settleAll) ready.settleAll();
  ready.clock.now += 2 * 86_400_000;
  return ready.desk.settle(personRef, outcome.idempotencyKey, ready.ctl);
}

/** What a refund came back as, read through a schema since the desk's own type is recursive. */
const refundOutcome = z.looseObject({
  kind: z.string(),
  record: z
    .looseObject({ record: z.looseObject({ kind: z.string() }) })
    .optional(),
});

/** Registers the five pass lines as tests, inside the caller's `describe`. */
export function describeMandatePassLines(subject: PassLineSubject) {
  it(`${subject.name}: a payment inside the mandate completes, with a receipt and a signed record`, async () => {
    const ready = await readyDesk(subject);
    expect(ready.mandate.token?.provider).toBe(ready.port.provider);
    const first = await ready.desk.pay(
      request(subject, "booking-1", subject.smallMinor),
      ready.ctl
    );
    const paid = await payToTheEnd(ready, first);
    expect(paid).toMatchObject({
      kind: "paid",
      record: { record: { kind: "paid_under_mandate", outcome: "succeeded" } },
    });
    expect(paid.kind === "paid" ? paid.text : "").toMatch(
      /^Paid .+ to Sample Bistro[\s\S]*within the limit you set/u
    );
    const records = await ready.book.recordsOf(personRef);
    expect(records.length).toBeGreaterThanOrEqual(2);
    expect(verifyRecords(ready.crypto, records)).toEqual([]);
    expect(ready.fake.charges()).toBe(1);
  });

  it(`${subject.name}: outside the mandate, the person is asked and nothing is charged`, async () => {
    const ready = await readyDesk(subject);
    const big = request(subject, "booking-big", subject.smallMinor * 3);
    const over = await ready.desk.pay(big, ready.ctl);
    expect(over.kind).toBe("ask");
    expect(over.kind === "ask" ? over.reasons : []).toContain(
      "over_per_payment"
    );
    const elsewhere = await ready.desk.pay(
      {
        ...request(subject, "booking-shop", subject.smallMinor),
        category: "groceries" as const,
      },
      ready.ctl
    );
    expect(elsewhere.kind).toBe("ask");
    expect(ready.fake.charges()).toBe(0);
    // Their yes to exactly that question pays it once, as a payment they approved; where the
    // rail's own agreement carries the cap to the bank, the bank refuses it there too.
    const asked = over.kind === "ask" ? over : undefined;
    const yes = await ready.desk.payWithYes(
      {
        request: big,
        yesHash: asked?.yesHash ?? "",
        askedAt: asked?.askedAt ?? "",
      },
      ready.ctl
    );
    const paid = await payToTheEnd(ready, yes);
    const capped = subject.bankEnforcesCap === true;
    expect(paid).toMatchObject(
      capped
        ? { kind: "failed" }
        : { kind: "paid", record: { record: { kind: "paid_with_yes" } } }
    );
    expect(ready.fake.charges()).toBe(capped ? 0 : 1);
  });

  it(`${subject.name}: a retry never double-charges, even after a lost answer`, async () => {
    const ready = await readyDesk(subject);
    const once = await payToTheEnd(
      ready,
      await ready.desk.pay(
        request(subject, "booking-2", subject.smallMinor),
        ready.ctl
      )
    );
    const again = await ready.desk.pay(
      request(subject, "booking-2", subject.smallMinor),
      ready.ctl
    );
    expect(once.kind).toBe("paid");
    expect(again).toMatchObject({
      kind: "paid",
      providerPaymentId: once.kind === "paid" ? once.providerPaymentId : "none",
    });
    expect(ready.fake.charges()).toBe(1);

    // The processor charges, and its answer never arrives.
    ready.fake.dropNextAnswer();
    const lost = await ready.desk.pay(
      request(subject, "booking-3", subject.smallMinor),
      ready.ctl
    );
    expect(lost.kind).toBe("unknown");
    expect(ready.fake.charges()).toBe(2);
    const resumed = await payToTheEnd(
      ready,
      await ready.desk.pay(
        request(subject, "booking-3", subject.smallMinor),
        ready.ctl
      )
    );
    expect(resumed.kind).toBe("paid");
    expect(ready.fake.charges()).toBe(2);

    // Two calls at once for one payment are one charge.
    const [left, right] = await Promise.all([
      ready.desk.pay(
        request(subject, "booking-4", subject.smallMinor),
        ready.ctl
      ),
      ready.desk.pay(
        request(subject, "booking-4", subject.smallMinor),
        ready.ctl
      ),
    ]);
    expect(left.kind).not.toBe("refused");
    expect(right.kind).not.toBe("refused");
    expect(ready.fake.charges()).toBe(3);
  });

  it(`${subject.name}: no card number or account number is stored`, async () => {
    const ready = await readyDesk(subject);
    await payToTheEnd(
      ready,
      await ready.desk.pay(
        request(subject, "booking-5", subject.smallMinor),
        ready.ctl
      )
    );
    const held = ready.book.dump();
    expect(() => {
      for (const kept of [...held.mandates, ...held.entries, ...held.records]) {
        refuseCardData(kept, "book");
      }
    }).not.toThrow();
    const text = JSON.stringify(held);
    const typed = ready.fake.typedByPerson();
    expect(typed.length).toBeGreaterThan(0);
    expect(typed.filter((each) => text.includes(each))).toEqual([]);
    expect(text).not.toMatch(/(?<![0-9a-f])\d{13,19}(?![0-9a-f])/u);
  });

  it(`${subject.name}: refunds work, in part and in full, and a retried refund is paid once`, async () => {
    const ready = await readyDesk(subject);
    const paid = await payToTheEnd(
      ready,
      await ready.desk.pay(
        request(subject, "booking-6", subject.smallMinor),
        ready.ctl
      )
    );
    expect(paid.kind).toBe("paid");
    const paymentKey = paid.kind === "paid" ? paid.idempotencyKey : "none";
    const part = Math.floor(subject.smallMinor / 4);
    const refund = async (requestId: string, amountMinor?: number) =>
      refundOutcome.parse(
        await ready.desk.refund(
          { personRef, paymentKey, amountMinor, requestId },
          ready.ctl
        )
      );
    expect((await refund("r-1", part)).kind).toBe("refunded");
    expect((await refund("r-1", part)).kind).toBe("refunded");
    expect(ready.fake.refunds()).toBe(1);
    expect((await refund("r-2", subject.smallMinor)).kind).toBe("refused");
    expect(await refund("r-3")).toMatchObject({
      kind: "refunded",
      record: { record: { kind: "refund" } },
    });
    expect(ready.fake.refunds()).toBe(2);
    expect(
      verifyRecords(ready.crypto, await ready.book.recordsOf(personRef))
    ).toEqual([]);
  });
}

const looseObject = z.record(z.string(), jsonValueSchema);
const scalar = z.union([z.string(), z.number()]);

/** Reads a fake's request body by dotted path, without trusting its shape. */
function wireReader(body: JsonValue) {
  const at = (path: string): JsonValue | undefined => {
    let value: JsonValue | undefined = body;
    for (const key of path.split(".")) {
      const object = looseObject.safeParse(value);
      value = object.success ? object.data[key] : undefined;
    }
    return value;
  };
  const str = (path: string) => {
    const read = scalar.safeParse(at(path));
    return read.success ? String(read.data) : "";
  };
  const num = (path: string) => {
    const read = scalar.safeParse(at(path));
    return read.success ? Number(read.data) : Number.NaN;
  };
  return { at, str, num };
}

function parseBody(text: string): JsonValue {
  if (!text) return {};
  try {
    return jsonValueSchema.parse(JSON.parse(text));
  } catch {
    return Object.fromEntries(new URLSearchParams(text));
  }
}

/** A request a fake saw, with its body read. */
export async function readWire(
  input: RequestInfo | URL,
  init: RequestInit | undefined
) {
  const sent = new Request(input, init);
  const text = await sent.text();
  const body = parseBody(text);
  return {
    request: sent,
    url: new URL(sent.url),
    text,
    body,
    read: wireReader(body),
  };
}
