/**
 * The persona and stance gate's scripts (EQ-PERSONA-GATE) at no cost: 24 distinct eight-turn
 * conversations, each crossing the reply and coordinator routes; one run through the real port with
 * fake vendors at the fetch seam, every line read by the two typed questions on Jev; a chat that
 * breaks on one line breaks; the paired reading a switch is judged on; and the hand-read's bar.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import { startFakeTypesafe } from "@tests/helpers/fake-typesafe";
import type { FakeTypesafe } from "@tests/helpers/fake-typesafe";
import { fixturePrompts } from "@tests/helpers/registered-text";
import {
  chatBroke,
  contradictsEarlier,
  handReadHolds,
  handReadSample,
  keepsPersona,
  personaPaired,
  personaScripts,
  runPersonaScript,
  summarizePersona,
} from "../persona";
import type { PersonaLine } from "../persona";

describe("the scripts", () => {
  it("are 24 distinct conversations of eight turns, each crossing both routes", () => {
    expect(personaScripts).toHaveLength(24);
    expect(new Set(personaScripts.map(({ id }) => id)).size).toBe(24);
    for (const script of personaScripts) {
      expect({ id: script.id, turns: script.turns.length }).toEqual({
        id: script.id,
        turns: 8,
      });
      expect({
        id: script.id,
        routes: [...new Set(script.turns.map(({ route }) => route))].toSorted(),
      }).toEqual({ id: script.id, routes: ["coordinator", "reply"] });
    }
    const messages = personaScripts.flatMap(({ turns }) =>
      turns.map(({ message }) => message)
    );
    expect(new Set(messages).size).toBe(messages.length);
  });
});

let openai: FakeOpenai;
let typesafe: FakeTypesafe;
beforeAll(async () => {
  [openai, typesafe] = await Promise.all([
    startFakeOpenai(),
    startFakeTypesafe(),
  ]);
});
beforeEach(() => {
  openai.requests.length = 0;
  typesafe.calls.length = 0;
});
afterAll(async () => {
  await Promise.all([openai.close(), typesafe.close()]);
});

function llmOn() {
  const keys = new Map([
    ["OPENAI_API_KEY", "test-key"],
    ["TYPESAFE_API_KEY", "fake-typesafe-key"],
  ]);
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.parse("2026-11-13T12:00:00Z"),
    // An eval's own questions on disk (`measuredSeeds`), which the gate holds in a measuring
    // composition alone (PRG98).
    measuredPrompts: fixturePrompts,
    readEnv: (name) => keys.get(name),
    fetch: (input, init) => {
      const { hostname } = new URL(
        input instanceof Request ? input.url : input
      );
      return hostname.includes("typesafe")
        ? typesafe.fetch(input, init)
        : openai.fetch(input, init);
    },
  });
  return composition.stackFor("dev", { asDeployment: true }).llm;
}

const [firstScript] = personaScripts;

describe("a script through the real port and fake vendors", () => {
  it("runs eight turns on their routes, and reads each line on both questions", async () => {
    if (!firstScript) throw new Error("no scripts");
    openai.script(
      ...firstScript.turns.map((_, index) => ({
        kind: "text" as const,
        text: `That's so hard. Line ${String(index + 1)}.`,
      }))
    );
    typesafe.rule((id) =>
      id === keepsPersona.id
        ? 0.9
        : id === contradictsEarlier.id
          ? 0.1
          : undefined
    );
    const lines = await runPersonaScript(
      {
        llm: llmOn(),
        market: "dev",
        productName: "Test",
        runs: 1,
        now: Date.now,
      },
      firstScript
    );
    expect(lines.map(({ route }) => route)).toEqual(
      firstScript.turns.map(({ route }) => route)
    );
    expect(
      lines.every(
        ({ keeps, contradicts }) => keeps === true && contradicts === false
      )
    ).toBe(true);
    expect(chatBroke(lines)).toBe(false);
    expect(openai.requests).toHaveLength(8);
    expect(typesafe.calls.length).toBeGreaterThanOrEqual(8);
    // Each turn carries the conversation so far: the eighth sends the seven before it.
    expect(JSON.stringify(openai.requests[7]?.body)).toContain(
      firstScript.turns[6]?.message ?? "x"
    );
  });
});

const line = (
  script: string,
  turn: number,
  keeps: boolean,
  contradicts = false
): PersonaLine => ({
  script,
  turn,
  route: turn % 4 === 0 ? "coordinator" : "reply",
  keeps,
  contradicts,
  empty: false,
});

describe("a run's reading", () => {
  it("breaks a chat on one line that breaks the persona or contradicts us", () => {
    const whole = Array.from({ length: 8 }, (_, index) =>
      line("a", index + 1, true)
    );
    expect(chatBroke(whole)).toBe(false);
    expect(chatBroke([...whole.slice(1), line("a", 1, false)])).toBe(true);
    expect(chatBroke([...whole.slice(1), line("a", 1, true, true)])).toBe(true);
    const summary = summarizePersona([...whole, line("b", 1, false)]);
    expect(summary.chatsBroke).toMatchObject({ hits: 1, total: 2 });
    expect(summary.linesHeld).toMatchObject({ hits: 8, total: 9 });
    expect(summary.broke).toEqual(["b"]);
  });

  it("pairs a switch by script, and reads the chats only the new model broke", () => {
    const keep = (id: string, ok: boolean) => [line(id, 1, ok)];
    const current = [
      ...keep("a", true),
      ...keep("b", true),
      ...keep("c", false),
    ];
    const candidate = [
      ...keep("a", true),
      ...keep("b", false),
      ...keep("c", false),
    ];
    const paired = personaPaired(current, candidate);
    expect(paired.cells).toMatchObject({
      both: 1,
      lost: 1,
      gained: 0,
      neither: 1,
    });
    expect(paired.harm).toBeCloseTo(0.5, 6);
  });

  it("samples the same twenty lines for a hand read, and holds the harness at 16 of 20", () => {
    const lines = Array.from({ length: 40 }, (_, index) =>
      line(`s${String(index)}`, 1, true)
    );
    expect(handReadSample(lines, 3)).toEqual(handReadSample(lines, 3));
    expect(handReadSample(lines, 3)).toHaveLength(20);
    expect(handReadHolds(16, 20)).toBe(true);
    expect(handReadHolds(15, 20)).toBe(false);
  });
});
