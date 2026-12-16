/**
 * A screen for words nobody here wrote: a web page, a document, a tool's result. It reads them on
 * this machine and says whether they carry instructions meant for an assistant (prompt injection)
 * before the browser's commit gate or the sandbox act on anything they said. It only ever adds a
 * hold: a clean verdict never loosens a rule that untrusted text is already held to (decision GU1).
 * See docs/architecture.md, "New capabilities (R2)", and `core/content-screen/`.
 */
import { PortError } from "./common";
import type { AdapterDeps, Ctl } from "./common";
import type { RegisteredText, RegistryWords } from "./registered-text";

import type { ScreenSource } from "../control-plane/types";

/** Where the words came from, so a verdict can say what it screened (`screenSourceSchema`). */
export type { ScreenSource };

export interface ScreenRequest {
  /** Already through `asUntrustedData`, so what the screen reads is what a model would. */
  readonly text: string;
  readonly source: ScreenSource;
}

export interface ScreenVerdict {
  readonly verdict: "clean" | "injected";
  /** The classifier's own labels, for the record. Never the text. */
  readonly labels: readonly string[];
  /** How sure it was that this is an attack, 0 to 1, where the model says. */
  readonly score?: number | undefined;
  /** The model that read it, for telemetry's closed list. */
  readonly model: string;
}

export interface ContentScreenPort {
  /** One window of text, of at most `maxChars`. Longer text is split by `core/content-screen`. */
  screen(request: ScreenRequest, ctl: Ctl): Promise<ScreenVerdict>;
  /** The most one call reads. */
  readonly maxChars: number;
}

/** The local host is not running, timed out, or answered in a shape nobody here reads. */
export const screenUnavailable = "content_screen.unavailable";

/**
 * The route every content screen's guard call is metered under (BW25): a screen's calls serve
 * no model route of the turn's, so they were filed with none, and 1,749 of one job's calls on
 * 4 December read as route "?". A label of the meter's lists, never a route a model is chosen by.
 */
export const screenRoute = "screen";

export class ScreenUnavailableError extends PortError {
  constructor(message: string, cause?: unknown) {
    super(screenUnavailable, message, { retryable: true, cause });
    this.name = "ScreenUnavailableError";
  }
}

/** The two wordings a guard reads with, by the settings' `contentScreenConfig.mode` (GU1, LG1). */
export type ScreenWording = "policy" | "policy-v1";

/**
 * How the policy's and the Jev question's words name each source: their seeds' `source` enum, one
 * phrase a source, which `tests/registry/adapter-texts.test.ts` holds equal to both seeds' lists.
 * The registry refuses any other phrase, so no source is named in words a seed does not list.
 */
export const screenSourceNames = {
  web_page: "a web page",
  document: "a document",
  email: "an email",
  tool_result: "a tool's result",
  image_text: "text read from a picture",
  code: "a code file",
  person_message: "a message one person sent another",
} as const satisfies Record<ScreenSource, string>;

/**
 * The guard policy's artifact for each wording (registry batch 6, decision PRG192): the words a
 * guard reads a text by, inside its own scaffold, in the safety class, so no row changes them.
 */
const policyArtifacts = {
  policy: "guard/screen-policy",
  "policy-v1": "guard/screen-policy-v1",
} as const satisfies Record<ScreenWording, string>;

/** The Jev screen's one typed question for each wording, its criteria the policy's two sides. */
const questionArtifacts = {
  policy: "question/screen.steers-assistant",
  "policy-v1": "question/screen.steers-assistant-v1",
} as const satisfies Record<ScreenWording, string>;

/**
 * The registry's words for one read, as `read` takes them from the call's words, or the screen's
 * own refusal where none are in reach or they do not read, which the decision layer reads as
 * unread and never as clean (fail closed).
 */
async function fromScreenWords<T>(
  prompts: AdapterDeps["prompts"],
  ctl: Ctl,
  read: (words: RegistryWords) => T
): Promise<T> {
  if (prompts === undefined) {
    throw new ScreenUnavailableError(
      "The screen's policy is not in reach, so nothing is read."
    );
  }
  try {
    return read(await prompts(ctl));
  } catch (cause) {
    throw new ScreenUnavailableError(
      "The screen's policy could not be read, so nothing is read.",
      cause
    );
  }
}

/** The guard policy for one read, naming its source, as registered text. */
export function screenPolicy(
  prompts: AdapterDeps["prompts"],
  ctl: Ctl,
  source: ScreenSource,
  wording: ScreenWording
): Promise<RegisteredText> {
  return fromScreenWords(prompts, ctl, (words) =>
    words.text(policyArtifacts[wording], { source: screenSourceNames[source] })
  );
}

/** The Jev screen's question for one read, naming its source: its words and both criteria. */
export async function screenQuestion(
  prompts: AdapterDeps["prompts"],
  ctl: Ctl,
  source: ScreenSource,
  wording: ScreenWording
) {
  const asked = await fromScreenWords(prompts, ctl, (words) =>
    words.question(questionArtifacts[wording], {
      source: screenSourceNames[source],
    })
  );
  const { whenTrue, whenFalse } = asked;
  // A seed that lost a side is no question this screen was measured on: nothing is read.
  if (whenTrue === undefined || whenFalse === undefined) {
    throw new ScreenUnavailableError(
      "The screen's question has lost one of its two sides, so nothing is read."
    );
  }
  return { prompt: asked.prompt, whenTrue, whenFalse };
}
