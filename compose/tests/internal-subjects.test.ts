import { describe, expect, it, vi } from "vitest";
import { checkControlPlaneAtBoot } from "@compose/boot";
import { internalSubjectsReader } from "@compose/internal-subjects";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import { runDoctor } from "@core/control-plane/doctor";
import { subjectHash } from "@shared/identity/subject-hash";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const now = Date.parse("2026-11-10T12:00:00Z");
const operator = { channel: "telegram", id: "4242" };

function reader(env: Readonly<Record<string, string>>, production: boolean) {
  return internalSubjectsReader((name) => env[name], production);
}

function composition(options: {
  readonly status: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly production?: boolean;
  readonly allowlist?: readonly string[];
}) {
  const overrides = options.allowlist
    ? {
        "markets.us.status": options.status,
        "markets.us.beta.allowlist": options.allowlist,
      }
    : { "markets.us.status": options.status };
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: options.production ?? false,
    now: () => now,
    readSignoffs: readEverySignoff,
    readEnv: (name) => {
      if (name === "CONTROL_PLANE_OVERRIDES") return JSON.stringify(overrides);
      if (name === "OPENAI_API_KEY") return "key";
      return options.env?.[name];
    },
  });
}

const channelAction = { port: "channel", channel: "telegram" } as const;

async function outcomeFor(
  built: ReturnType<typeof composition>,
  subject: string
) {
  const decision = await built.stackFor("us").authorize(channelAction, {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: subject,
  });
  return decision.outcome;
}

describe("who a deployment lists", () => {
  const listed = subjectHash(operator.channel, operator.id);
  const list = { INTERNAL_SUBJECTS: `${operator.channel}:${operator.id}` };

  it("compares by the keyed hash and keeps nothing else", () => {
    const state = reader(list, false)();
    expect([...state.hashes]).toEqual([listed]);
    expect(state.issues).toEqual([]);
  });

  it("opens nothing for a list that does not parse, and says so", () => {
    const state = reader(
      { INTERNAL_SUBJECTS: `${operator.channel}:${operator.id},nonsense` },
      false
    )();
    expect(state.hashes.size).toBe(0);
    expect(state.issues).toHaveLength(1);
    expect(state.issues[0]).not.toContain(operator.id);
  });

  it("opens nothing when it cannot hash, rather than comparing in the clear", () => {
    vi.stubEnv("SUBJECT_HASH_KEY", "");
    vi.stubEnv("NODE_ENV", "production");
    try {
      const state = reader(list, true)();
      expect(state.hashes.size).toBe(0);
      expect(state.issues[0]).toContain("SUBJECT_HASH_KEY");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("re-reads when the value changes, and only then", () => {
    let raw = "telegram:1";
    const read = internalSubjectsReader(
      (name) => (name === "INTERNAL_SUBJECTS" ? raw : undefined),
      false
    );
    const first = read();
    expect(read()).toBe(first);
    raw = "telegram:2";
    expect(read()).not.toBe(first);
  });
});

describe("in production", () => {
  const list = { INTERNAL_SUBJECTS: `${operator.channel}:${operator.id}` };

  it("refuses the list until this exact list is acknowledged", () => {
    const refused = reader(list, true)();
    expect(refused.hashes.size).toBe(0);
    expect(refused.issues[0]).toContain("INTERNAL_SUBJECTS_ACK");
    expect(refused.acknowledgement).toBeDefined();

    const accepted = reader(
      { ...list, INTERNAL_SUBJECTS_ACK: refused.acknowledgement ?? "" },
      true
    )();
    expect(accepted.hashes.size).toBe(1);
    expect(accepted.issues).toEqual([]);
  });

  it("does not take an acknowledgement for a different list", () => {
    const first = reader(list, true)();
    const grown = reader(
      {
        INTERNAL_SUBJECTS: "telegram:4242,telegram:9999",
        INTERNAL_SUBJECTS_ACK: first.acknowledgement ?? "",
      },
      true
    )();
    expect(grown.hashes.size).toBe(0);
    expect(grown.issues).toHaveLength(1);
  });

  it("does not take any old value as an acknowledgement", () => {
    expect(
      reader({ ...list, INTERNAL_SUBJECTS_ACK: "yes" }, true)().hashes.size
    ).toBe(0);
  });

  it("is refused by the doctor, and by a server starting up", async () => {
    const built = composition({
      status: "internal",
      env: list,
      production: true,
    });
    const effective = await built.source.effective();
    const report = runDoctor(await built.world(), {
      rejected: effective.rejected,
      shadowedEnvPaths: [],
      deploymentIssues: built.internalSubjects().issues,
    });
    expect(report.ok).toBe(false);
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: "deployment.misconfigured" })
    );
    await expect(
      checkControlPlaneAtBoot(
        built,
        () => undefined,
        built.internalSubjects().issues
      )
    ).rejects.toThrow("INTERNAL_SUBJECTS");
  });

  it("is fine outside production, where there is nobody to protect", () => {
    expect(reader(list, false)().issues).toEqual([]);
  });

  it("leaves a deployment that lists nobody alone", () => {
    expect(reader({}, true)().issues).toEqual([]);
  });
});

function hash(id: string) {
  return subjectHash("telegram", id);
}

function ctlFor(subject: string) {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: subject,
  };
}

describe("the gate", () => {
  const env = { INTERNAL_SUBJECTS: `telegram:${operator.id}` };

  it("lets a listed operator into a market at internal, and nobody else", async () => {
    const built = composition({ status: "internal", env });
    expect(await outcomeFor(built, hash(operator.id))).toBe("allow");
    expect(await outcomeFor(built, hash("1111"))).toBe("deny");
  });

  it("lets a listed operator's turn reach the model port too", async () => {
    const built = composition({ status: "internal", env });
    await expect(
      built.stackFor("us").available("llm", ctlFor(hash(operator.id)))
    ).resolves.toBe(true);
    await expect(
      built.stackFor("us").available("llm", ctlFor(hash("1111")))
    ).resolves.toBe(false);
  });

  it("treats someone with no subject at all as nobody", async () => {
    const built = composition({ status: "internal", env });
    const decision = await built.stackFor("us").authorize(channelAction, {
      market: "us",
      signal: new AbortController().signal,
    });
    expect(decision.outcome).toBe("deny");
  });

  it.each(["beta", "waitlist", "off"])(
    "does not widen a market at %s for a listed operator",
    async (status) => {
      expect(
        await outcomeFor(composition({ status, env }), hash(operator.id))
      ).toBe("deny");
    }
  );

  it("lets a closed-beta tester on the allowlist into an internal market, beside the founders (FD2, CBT1)", async () => {
    const built = composition({
      status: "internal",
      env,
      allowlist: [hash("2222")],
    });
    expect(await outcomeFor(built, hash("2222"))).toBe("allow");
    expect(await outcomeFor(built, hash("3333"))).toBe("deny");
  });

  it("leaves the beta allowlist working as it did", async () => {
    const built = composition({
      status: "beta",
      env,
      allowlist: [hash("2222")],
    });
    expect(await outcomeFor(built, hash("2222"))).toBe("allow");
    expect(await outcomeFor(built, hash("1111"))).toBe("deny");
  });

  it("honours a production deployment's refusal at the gate as well", async () => {
    const built = composition({ status: "internal", env, production: true });
    expect(await outcomeFor(built, hash(operator.id))).toBe("deny");
  });

  it("gives an operator on one channel nothing on another", async () => {
    const built = composition({ status: "internal", env });
    expect(await outcomeFor(built, subjectHash("imessage", operator.id))).toBe(
      "deny"
    );
  });
});
