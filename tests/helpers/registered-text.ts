/**
 * Registered text for tests, evals and scripts (registry batch 2, PRG44; the registry design's D4):
 * a fixture's words of its own, read through the registry's own seed parser into a view that holds
 * that one seed and nothing deployed, for a wording that exists only to be measured or faked. The
 * deployed seeds as a view are `seedPrompts` in `tests/helpers/prompts.ts` (batch 1), one view for
 * the questions and the system texts alike. It comes out of `seedSnapshot`, so nothing here names
 * the mint key, and no production code imports this file (the layer law: production imports no
 * test path).
 */
import { parseSeedFile } from "@core/control-plane/registry/seed";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import type { Seed } from "@core/control-plane/registry/types";
import type { LlmMessage } from "@core/ports/llm";
import type { RegisteredText } from "@core/ports/registered-text";

/** Every fixture seed this process made, `fixtureText`'s and `testQuestion`'s. */
const made: Seed[] = [];

/** Keeps a fixture's seed, so a composition that measures fixtures holds its text (PRG95). */
export function keepFixture(seed: Seed) {
  made.push(seed);
}

/**
 * The fixtures made so far, for a test composition's `measuredPrompts`: the runtime gate holds
 * text filled from exactly these seeds, and counts any other words stray (decisions PRG94, PRG95).
 */
export function fixturePrompts(): readonly Seed[] {
  return made;
}

/**
 * A fixture's or an eval's own system text, registered under `system/<name>` in a view of its own.
 * The words reach a model byte for byte as written.
 */
export function fixtureText(name: string, words: string): RegisteredText {
  const id = `system/${name}`;
  const front = {
    id,
    kind: "system",
    version: 1,
    class: "tunable",
    owner: { code: "tests/helpers/registered-text.ts", person: "founders" },
  };
  const parsed = parseSeedFile(
    `---\n${JSON.stringify(front)}\n---\n${words}\n`
  );
  if (!parsed.ok) {
    throw new Error(
      `A fixture's text does not read: ${parsed.issues.join("; ")}`
    );
  }
  keepFixture(parsed.seed);
  return seedSnapshot([parsed.seed]).view().text(id);
}

/** How many characters of words a call's messages carry, system parts' registered text included. */
export function promptChars(messages: readonly LlmMessage[]) {
  return messages.reduce(
    (count, message) =>
      count +
      (message.role === "system"
        ? message.content.reduce((sum, part) => sum + part.text.text.length, 0)
        : message.content.reduce(
            (sum, part) => sum + ("text" in part ? part.text.length : 0),
            0
          )),
    0
  );
}

/** The parts of every message but a system one: what a fake model reads as the conversation. */
export function conversationParts(messages: readonly LlmMessage[]) {
  return messages.flatMap((message) =>
    message.role === "system" ? [] : message.content
  );
}
