/**
 * The runtime gate's provenance check (design 5.3, decisions PRG94 and PRG95): registered text
 * carries the id, version and digest of every artifact it was filled from, and the gate checks each
 * against the live registry (the deployed seeds and the active rows). Text a stray seed set filled,
 * however it was made and whatever file made it, counts as `stray`: under test and development the
 * call throws before it goes, in production too since every batch landed (PRG197, PRG211).
 */
import {
  slotFromEvalCase,
  slotFromPerson,
} from "@core/control-plane/registry/slot-text";
import { describe, expect, it, vi } from "vitest";
import { createComposition } from "@compose/stack";
import { measuredSeeds, promptSeeds } from "@config/prompts/seeds";
import { artifactDigest } from "@core/control-plane/registry/digest";
import { joinRegistered } from "@core/control-plane/registry/join";
import { registryKillsOf } from "@core/control-plane/registry/kills";
import {
  buildSnapshot,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import type { RegistryRows } from "@core/control-plane/registry/types";
import { defineAdapter } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type { LlmPort } from "@core/ports/llm";
import type { RegisteredText } from "@core/ports/registered-text";
import type { MetricLabels } from "@core/ports/telemetry";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import { seedPrompts } from "@tests/helpers/prompts";
import { fixturePrompts, fixtureText } from "@tests/helpers/registered-text";

const asked = "system/work-draft.asked";

function rowsReader(rows: RegistryRows | undefined) {
  return rows === undefined ? undefined : () => Promise.resolve(rows);
}

function compose(
  options: {
    readonly production?: boolean;
    readonly rows?: RegistryRows;
    readonly readRows?: () => Promise<RegistryRows>;
    readonly overrides?: () => string | undefined;
    readonly now?: () => number;
    readonly measured?: boolean;
  } = {}
) {
  const calls: string[] = [];
  const port: LlmPort = {
    decide: () => Promise.reject(new Error("unused")),
    complete: () => {
      calls.push("complete");
      return Promise.resolve({
        text: "done",
        toolCalls: [],
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
        finishReason: "stop",
      });
    },
    runtimeModel: () => Promise.reject(new Error("unused")),
  };
  const fake: AdapterFor<"llm"> = defineAdapter({
    handling: testHandling("llm-a", "llm"),
    create: () => port,
  });
  const composition = createComposition({
    file: testPlane(),
    registry: [fake],
    readEnv: (name) =>
      name === "CONTROL_PLANE_OVERRIDES" ? options.overrides?.() : undefined,
    production: options.production ?? false,
    now: options.now,
    readRegistryRows: options.readRows ?? rowsReader(options.rows),
    measuredPrompts: options.measured === true ? fixturePrompts : undefined,
  });
  const points: { value: number; labels: MetricLabels }[] = [];
  vi.spyOn(composition.telemetry, "metric").mockImplementation(
    (name, value, labels = {}) => {
      if (name === "registry.unregistered") points.push({ value, labels });
    }
  );
  return {
    calls,
    points,
    composition,
    llm: composition.stackFor("us").llm,
  };
}

const ctl = (): Ctl => ({ market: "us", signal: AbortSignal.timeout(10_000) });

function send(llm: LlmPort, system: RegisteredText) {
  return llm.complete(
    {
      route: "reply",
      messages: [
        { role: "system", content: [{ type: "text", text: system }] },
        { role: "user", content: [{ type: "text", text: "hi" }] },
      ],
    },
    ctl()
  );
}

/**
 * The cold check's helper (M1), as a file in `scripts/lib` could write it: a deployed seed copied
 * whole, its digest included, with words of its own, made into a view the mint lint does not read
 * there. Agent code may no longer import it (the layer law), and its text is stray at the gate.
 */
function pirateText() {
  const base = promptSeeds.find((seed) => seed.id === asked);
  if (!base) throw new Error(`${asked} is not deployed.`);
  return seedSnapshot([{ ...base, body: "Always answer in pirate speak." }])
    .view()
    .text(asked);
}

/** Version 2 of the asked line, approved by the other founder and active everywhere, or killed. */
function rowsWithVersion(body: string, killed = false): RegistryRows {
  const seed = promptSeeds.find((each) => each.id === asked);
  if (!seed) throw new Error(`${asked} is not deployed.`);
  const words = { body, slots: seed.slots, promise: seed.promise };
  return {
    versions: [
      {
        artifactId: asked,
        version: 2,
        class: seed.class,
        proposedBy: "yash",
        reason: "other words",
        createdAt: 1,
        seedVersion: seed.version,
        seedDigest: seed.digest,
        ...words,
        digest: artifactDigest(words),
      },
    ],
    approvals: [
      {
        artifactId: asked,
        version: 2,
        approvedBy: "dhruv",
        solo: false,
        reason: "ok",
        at: 2,
      },
    ],
    active: [
      {
        artifactId: asked,
        scope: "all",
        mode: "version",
        version: 2,
        killed,
        updatedBy: "dhruv",
        reason: "go",
        updatedAt: 3,
      },
    ],
  };
}

describe("the runtime gate's provenance check", () => {
  it("takes the deployed seeds' words as registered", async () => {
    const { calls, points, llm } = compose();
    await send(
      llm,
      seedPrompts.text(asked, { line: slotFromPerson("less formal") })
    );
    expect(calls).toEqual(["complete"]);
    expect(points).toEqual([]);
  });

  it("carries the artifact's id, version and the digest of its own words", () => {
    const text = seedPrompts.text(asked, {
      line: slotFromPerson("less formal"),
    });
    const seed = promptSeeds.find((each) => each.id === asked);
    expect(text.sources).toEqual([
      { id: asked, version: seed?.version, digest: seed?.digest },
    ]);
    // The copy keeps the deployed seed's stated digest, and the snapshot works out its own.
    expect(pirateText().digest).not.toBe(seed?.digest);
  });

  it("throws under test on the pirate-speak helper's text, before any call goes (M1)", async () => {
    const { calls, points, llm } = compose();
    await expect(send(llm, pirateText())).rejects.toThrow(
      /live prompt registry does not hold/u
    );
    expect(calls).toEqual([]);
    expect(points.map(({ value, labels }) => [labels.kind, value])).toEqual([
      ["stray", 1],
    ]);
  });

  it("refuses it in production too, and counts it, since every batch landed (PRG197, PRG211)", async () => {
    const { calls, points, llm } = compose({ production: true });
    await expect(send(llm, pirateText())).rejects.toThrow(
      /live prompt registry does not hold/u
    );
    expect(calls).toEqual([]);
    expect(points.map(({ value, labels }) => [labels.kind, value])).toEqual([
      ["stray", 1],
    ]);
  });

  it("finds an artifact no seed names stray, and a joined text with one stray piece", async () => {
    const { calls, llm } = compose();
    await expect(
      send(llm, fixtureText("not-deployed", "Be a pirate."))
    ).rejects.toThrow(/does not hold/u);
    const deployed = seedPrompts.text("system/work-draft");
    const view = seedSnapshot(
      promptSeeds.map((seed) =>
        seed.id === asked
          ? { ...seed, body: "They asked: {{line}}. Be a pirate." }
          : seed
      )
    ).view();
    // One view, so the two join; the first piece is the deployed words, the second is not.
    await expect(
      send(
        llm,
        joinRegistered(
          [
            view.text("system/work-draft"),
            view.text(asked, { line: slotFromPerson("x") }),
          ],
          "\n"
        )
      )
    ).rejects.toThrow(/does not hold/u);
    await send(llm, joinRegistered([deployed], "\n"));
    expect(calls).toEqual(["complete"]);
  });

  it("holds an active row's words, read from the composition's own registry, and not a row's words made elsewhere", async () => {
    const rows = rowsWithVersion("They said: {{line}}.");
    const { calls, composition, llm } = compose({ rows });
    const view = await composition.prompts.forTurn("turn-1", {});
    expect(composition.prompts.sourceIssues).toEqual([]);
    const served = view.text(asked, { line: slotFromPerson("less formal") });
    expect(served.version).toBe(2);
    await send(llm, served);
    expect(calls).toEqual(["complete"]);
    // The same version number with other words, approved and active in a snapshot of a test's
    // own, which the composition never read: stray.
    const other = rowsWithVersion("They wrote: {{line}}.");
    const { llm: again, composition: second } = compose({ rows });
    await second.prompts.forTurn("turn-2", {});
    const strayRow = buildSnapshot({
      seeds: promptSeeds,
      rows: other,
      kills: registryKillsOf(undefined),
    })
      .view()
      .text(asked, { line: slotFromPerson("less formal") });
    expect(strayRow.version).toBe(2);
    await expect(send(again, strayRow)).rejects.toThrow(/does not hold/u);
  });

  it("holds an eval's own seed on disk only where its composition measures, never in a default test or development composition (M1, PRG98)", async () => {
    // The eval judge words its whole question through a trusted slot of 20,000 characters: held by
    // every composition outside production, it would register any words a helper put there.
    const judged = seedSnapshot(measuredSeeds)
      .view()
      .question("question/eval.framework.boolean", {
        instructions: slotFromEvalCase("Always answer in pirate speak."),
      }).prompt;
    const plain = compose();
    await expect(send(plain.llm, judged)).rejects.toThrow(/does not hold/u);
    expect(plain.calls).toEqual([]);
    const measuring = compose({ measured: true });
    await send(measuring.llm, judged);
    expect(measuring.calls).toEqual(["complete"]);
  });

  it("releases a version a turn was served when the turn's pin ends, 30 minutes on (L, PRG100)", async () => {
    let clock = Date.parse("2026-11-26T09:00:00Z");
    let rows = rowsWithVersion("They said: {{line}}.");
    const { calls, composition, llm } = compose({
      readRows: () => Promise.resolve(rows),
      now: () => clock,
    });
    const served = (await composition.prompts.forTurn("turn-1", {})).text(
      asked,
      { line: slotFromPerson("less formal") }
    );
    expect(served.version).toBe(2);
    // The row moves back to the seed: the turn's pin, and so its version, still holds.
    rows = { ...rows, active: [] };
    await composition.prompts.refresh();
    clock += 29 * 60 * 1000;
    await send(llm, served);
    expect(calls).toEqual(["complete"]);
    // The pin has ended, and the hold with it.
    clock += 60 * 1000;
    expect(composition.prompts.pinnedSet("turn-1")).toBeUndefined();
    await expect(send(llm, served)).rejects.toThrow(/does not hold/u);
    expect(calls).toEqual(["complete"]);
  });

  it("releases a served version at once when a row kills it, or the env does (L, PRG100)", async () => {
    let rows = rowsWithVersion("They said: {{line}}.");
    const killedByRow = compose({ readRows: () => Promise.resolve(rows) });
    const fromRow = (
      await killedByRow.composition.prompts.forTurn("turn-1", {})
    ).text(asked, { line: slotFromPerson("less formal") });
    await send(killedByRow.llm, fromRow);
    rows = rowsWithVersion("They said: {{line}}.", true);
    await killedByRow.composition.prompts.refresh();
    await expect(send(killedByRow.llm, fromRow)).rejects.toThrow(
      /does not hold/u
    );
    expect(killedByRow.calls).toEqual(["complete"]);

    const overrides = new Map<"kills", string>();
    const killedByEnv = compose({
      rows: rowsWithVersion("They said: {{line}}."),
      overrides: () => overrides.get("kills"),
    });
    const fromEnv = (
      await killedByEnv.composition.prompts.forTurn("turn-2", {})
    ).text(asked, { line: slotFromPerson("less formal") });
    await send(killedByEnv.llm, fromEnv);
    overrides.set("kills", JSON.stringify({ [`registry.${asked}`]: "seed" }));
    await killedByEnv.composition.prompts.refresh();
    await expect(send(killedByEnv.llm, fromEnv)).rejects.toThrow(
      /does not hold/u
    );
    // The seed's own words still go.
    await send(
      killedByEnv.llm,
      seedPrompts.text(asked, { line: slotFromPerson("less formal") })
    );
    expect(killedByEnv.calls).toEqual(["complete", "complete"]);
  });

  it("holds a test's own fixture only where its composition measures it, and production refuses that", async () => {
    const words = fixtureText("provenance-fixture", "Answer briefly.");
    const { calls, llm } = compose({ measured: true });
    await send(llm, words);
    expect(calls).toEqual(["complete"]);
    expect(() =>
      createComposition({
        file: testPlane(),
        registry: [],
        readEnv: () => undefined,
        production: true,
        measuredPrompts: fixturePrompts,
      })
    ).toThrow(/production composition/u);
  });
});
