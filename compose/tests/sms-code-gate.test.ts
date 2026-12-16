/**
 * The sign-up page's code by text through the real gate (SMS2, SMS4): the market's `smsSignUp`
 * switch and each adapter's own declaration for that feature are part of the decision, so a code
 * sender serves the page only where the switch is on and its declaration says what it does for
 * it. The first real-stack run found the fake refused there (`policy.feature_undeclared`), which
 * the route's own tests, with the stack stood in for, could not see.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { Ctl } from "@core/ports/common";

const outbox = mkdtempSync(join(tmpdir(), "sms-gate-"));

afterAll(() => {
  rmSync(outbox, { recursive: true, force: true });
});

function stackWith(smsSignUp: boolean) {
  const dev = controlPlane.markets.dev;
  if (!dev) throw new Error("The config is not what this expects.");
  const composition = createComposition({
    file: {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        dev: {
          ...dev,
          overrides: {},
          features: { ...dev.features, smsSignUp },
        },
      },
    },
    registry: adapterRegistry,
    production: false,
    // The fake's folder alone: no vendor's key, as on a machine where none is set.
    readEnv: (name) => (name === "SMS_CODE_FAKE_OUTBOX" ? outbox : undefined),
  });
  return composition.stackFor("dev", { asDeployment: true });
}

const ctl = (): Ctl => ({
  market: "dev",
  signal: new AbortController().signal,
});

describe("the sign-up page's code by text, through the gate", () => {
  it("is served by the fake sender where smsSignUp is on, and the code reaches its outbox", async () => {
    const stack = stackWith(true);
    expect(
      await stack.available("sms-code", ctl(), { features: ["smsSignUp"] })
    ).toBe(true);
    // Sent, with the fake's own reference for the code a new one would replace (SMS11).
    expect(
      await stack.smsCode.sendCode(
        { to: "+61412345678", code: "654321" },
        ctl()
      )
    ).toMatchObject({ kind: "sent" });
    expect(readFileSync(join(outbox, "sent.jsonl"), "utf8")).toContain(
      '"code":"654321"'
    );
    expect(readFileSync(join(outbox, "sent.jsonl"), "utf8")).toMatch(
      /"reference":"fake-[0-9a-f-]{36}"/u
    );
  });

  it("is served by nothing where smsSignUp is off, so the page keeps the chat's own proof", async () => {
    const stack = stackWith(false);
    expect(
      await stack.available("sms-code", ctl(), { features: ["smsSignUp"] })
    ).toBe(false);
    await expect(
      stack.smsCode.sendCode({ to: "+61412345678", code: "654321" }, ctl())
    ).rejects.toMatchObject({ code: "chain.empty" });
  });

  it("has every code sender say what it does for smsSignUp, since unknown means deny", () => {
    const senders = adapterRegistry.filter(
      (definition) => definition.port === "sms-code"
    );
    expect(senders.map((definition) => definition.id).toSorted()).toEqual([
      "fake-sms",
      "twilio-verify",
    ]);
    expect(
      senders
        .filter(
          (definition) =>
            !Object.hasOwn(definition.handling.features, "smsSignUp")
        )
        .map((definition) => definition.id)
    ).toEqual([]);
  });
});
