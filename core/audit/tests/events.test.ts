import { describe, expect, it } from "vitest";
import type { JsonValue } from "../../control-plane/types";
import {
  auditEventSchema,
  auditTierOf,
  isAuditCode,
  isAuditEventType,
} from "../events";
import { configChangeEvents } from "../config";
import {
  auditExpiresAt,
  telemetryCutoff,
  telemetryRetention,
} from "../retention";
import { rowHashOf } from "../chain";

describe("the closed list", () => {
  it("has everything section 7.1 asks for at launch, on the tier it asks for", () => {
    const expected = [
      ["identity.auth_failed", "R13"],
      ["gate.denied", "R13"],
      ["consent.recorded", "R60"],
      ["consent.revoked", "R60"],
      ["disclosure.first_sent", "R24"],
      ["crisis.referral_issued", "R60"],
      ["send.blocked", "R24"],
      ["connector.read", "R13"],
      ["policy.denied", "R13"],
      ["config.override_set", "R24"],
      ["adapter.killed", "R24"],
      ["audit.verify_failed", "R24"],
      ["purchase.intent_created", "R60"],
    ] as const;
    for (const [type, tier] of expected) {
      expect(`${type} ${auditTierOf(type, {})}`).toBe(`${type} ${tier}`);
    }
  });

  it("a money approval goes on the longer tier, and a plain one does not", () => {
    expect(auditTierOf("approval.granted", {})).not.toBe("R60");
    expect(auditTierOf("approval.granted", { money: true })).toBe("R60");
  });

  it("refuses what is not on it", () => {
    expect(isAuditEventType("anything.else")).toBe(false);
    expect(
      auditEventSchema.safeParse({
        type: "anything.else",
        actor: { kind: "system" },
      }).success
    ).toBe(false);
  });
});

describe("what a row can hold", () => {
  const base = { type: "connector.read", actor: { kind: "agent" } };

  it.each([
    ["a sentence", "my mother has cancer"],
    ["a phone number", "+12025550123"],
    ["an empty string", ""],
    ["a query", "weather?in=paris"],
    ["a very long code", "a".repeat(129)],
  ])("refuses %s in a code field", (_what, code) => {
    expect(isAuditCode(code)).toBe(false);
    for (const field of [
      "reasonCode",
      "rule",
      "decision",
      "market",
      "channel",
      "adapter",
      "subnational",
      "traceId",
      "policyVersion",
      "approvalId",
    ]) {
      expect(
        auditEventSchema.safeParse({ ...base, [field]: code }).success
      ).toBe(false);
    }
  });

  it("takes a code", () => {
    expect(
      auditEventSchema.safeParse({ ...base, reasonCode: "policy.region" })
        .success
    ).toBe(true);
  });

  it("refuses a field nobody defined", () => {
    expect(auditEventSchema.safeParse({ ...base, text: "hello" }).success).toBe(
      false
    );
    expect(
      auditEventSchema.safeParse({ ...base, detail: { note: "hello" } }).success
    ).toBe(false);
  });

  it("wants a subject in the shape of a hash, never a phone number", () => {
    expect(
      auditEventSchema.safeParse({ ...base, subject: "+12025550123" }).success
    ).toBe(false);
    expect(
      auditEventSchema.safeParse({ ...base, subject: "a".repeat(32) }).success
    ).toBe(true);
  });
});

const plainHash = (text: string) => text;

describe("a row's hash", () => {
  const fields = {
    chainId: "system:R13",
    seq: 1,
    at: "2026-11-05T00:00:00.000Z",
    type: "connector.read",
    actorKind: "agent",
    actorRef: null,
    subjectRef: null,
    targetKind: null,
    targetRef: null,
    market: "us",
    subnational: null,
    channel: null,
    adapter: null,
    rule: null,
    decision: null,
    effectClass: null,
    approvalId: null,
    traceId: null,
    policyVersion: null,
    reasonCode: null,
    itemCount: null,
    detailCommit: null,
    tier: "R13",
    expiresAt: "2027-12-05T00:00:00.000Z",
  };
  it("moves with every field and with the row before it", () => {
    const start = rowHashOf("0", fields, plainHash);
    expect(rowHashOf("1", fields, plainHash)).not.toBe(start);
    for (const name of Object.keys(fields)) {
      const changed = { ...fields, [name]: "changed" };
      expect(
        `${name} ${rowHashOf("0", changed, plainHash) === start ? "same" : "moved"}`
      ).toBe(`${name} moved`);
    }
  });

  it("cannot be moved between fields", () => {
    expect(
      rowHashOf("0", { ...fields, rule: "a", decision: null }, plainHash)
    ).not.toBe(
      rowHashOf("0", { ...fields, rule: null, decision: "a" }, plainHash)
    );
  });
});

describe("how long", () => {
  const at = Date.parse("2026-02-15T00:00:00.000Z");

  it("months from the event, by tier", () => {
    expect(new Date(auditExpiresAt(at, "R13")).toISOString()).toBe(
      "2027-03-15T00:00:00.000Z"
    );
    expect(new Date(auditExpiresAt(at, "R24")).toISOString()).toBe(
      "2028-02-15T00:00:00.000Z"
    );
    expect(new Date(auditExpiresAt(at, "R60")).toISOString()).toBe(
      "2031-02-15T00:00:00.000Z"
    );
  });

  it("a span goes in days, and what proves the old rows outlasts them", () => {
    expect(new Date(telemetryCutoff("spans", at)).toISOString()).toBe(
      "2026-01-11T00:00:00.000Z"
    );
    expect(new Date(telemetryCutoff("metricRollups", at)).toISOString()).toBe(
      "2024-01-15T00:00:00.000Z"
    );
    expect(telemetryRetention.checkpoints.months).toBeGreaterThan(60);
    expect(telemetryRetention.legalCounters.months).toBe(60);
  });
});

function value(path: string, next?: JsonValue, previous?: JsonValue) {
  return configChangeEvents({ path, value: next, previous });
}

describe("a config change", () => {
  it("sets and unsets", () => {
    expect(value("markets.au.channels.imessage.enabled", false)).toEqual([
      {
        type: "config.override_set",
        market: "au",
        rule: "markets.au.channels.imessage.enabled",
        decision: "unset:false",
      },
    ]);
    expect(
      value("markets.au.channels.imessage.enabled", undefined, false)[0]?.type
    ).toBe("config.override_unset");
  });

  it("a kill is its own row, and turning something on is not a kill", () => {
    expect(
      value("adapters.brave.enabled", false).map((row) => row.type)
    ).toEqual(["config.override_set", "adapter.killed"]);
    expect(value("markets.us.adapters.brave.enabled", false)[1]?.adapter).toBe(
      "brave"
    );
    expect(
      value("adapters.brave.enabled", true).map((row) => row.type)
    ).toEqual(["config.override_set"]);
    expect(
      value("adapters.brave.enabled", undefined, false).map((row) => row.type)
    ).toEqual(["config.override_unset"]);
  });

  it("a market's status is its own row", () => {
    expect(value("markets.us.status", "off").map((row) => row.type)).toEqual([
      "config.override_set",
      "market.status_changed",
    ]);
  });

  it("a value that is not a short code goes on as nothing more than that it moved", () => {
    const [row] = value("markets.us.beta.allowlist", ["a".repeat(32)]);
    expect(row?.decision).toBe("unset:structured");
    const [words] = configChangeEvents({
      path: "markets.us.failure.spend_ceiling",
      value: "a sentence someone wrote",
      previous: undefined,
    });
    expect(words?.decision).toBe("unset:unspecified");
    expect(JSON.stringify(words)).not.toContain("sentence");
  });

  it("every row it can make is one the ledger takes", () => {
    for (const row of [
      ...value("adapters.brave.enabled", false),
      ...value("markets.us.status", "off"),
      ...value("markets.us.beta.allowlist", ["x"]),
    ]) {
      expect(
        auditEventSchema.safeParse({ ...row, actor: { kind: "operator" } })
          .success
      ).toBe(true);
    }
  });
});
