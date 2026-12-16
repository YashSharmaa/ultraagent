/**
 * Someone who texts iMessage first, with no live code from the sign-up page (design 1.8.5,
 * decision ID11; the legal review's open item: a yes-or-tap consent before the first model call).
 * They hear what this is and one question, "reply yes and tell me what to call you", and nothing
 * they write is read, stored or answered until a yes. "yes, Yash" is read in fixed words: a yes
 * word, then a name by the greeting rule. Anything else gets one reminder, and then silence. A stop
 * is the door's, before any of this. Pure, so nothing here can reach a model.
 */
import { greetingName } from "./greeting";

export interface TextFirstState {
  readonly stage:
    | "consent_asked"
    | "contact_asked"
    | "closed"
    | "declined"
    | "admitted"
    | "revoked";
  readonly prompts: number;
  /** Epoch ms of the last prompt. */
  readonly promptedAt: number | undefined;
  readonly consented: boolean;
}

export type TextFirstStep =
  /** Already in, or not ours to ask: on to the turn. */
  | { readonly action: "pass" }
  /** The disclosure, then the question. */
  | { readonly action: "ask" }
  | { readonly action: "remind" }
  /** Nothing said and nothing kept. */
  | { readonly action: "silent"; readonly close?: boolean | undefined }
  /** Their yes, with the name they gave where it reads as one. */
  | { readonly action: "admit"; readonly name?: string | undefined };

/** One prompt and one reminder, then nothing more. */
const mostPrompts = 2;
/** A message sent as the prompt went out crossed it on the wire, and refused nothing. */
const crossedMs = 15_000;

const yesThenName =
  /^\s*(?:yes|yeah|yep|yup|yes please|ok|okay|sure|sounds good|go ahead|fine|y)(?=$|[\s,.!:;-])[\s,.!:;-]*(?:(?:i'?m|i am|call me|it'?s|this is|my name is|name'?s|i go by)\s+)?(.*)$/iu;

/** A yes to the question, and the name after it where one reads as a name. */
export function textYesOf(
  text: string
): { readonly yes: true; readonly name?: string | undefined } | undefined {
  const found = yesThenName.exec(text.normalize("NFKC"));
  if (!found) return undefined;
  const rest = (found[1] ?? "").replace(/[.!]+$/u, "").trim();
  return { yes: true, name: rest === "" ? undefined : greetingName(rest) };
}

export function decideTextFirst(input: {
  readonly state: TextFirstState | undefined;
  readonly text: string;
  readonly now: number;
}): TextFirstStep {
  const { state, text, now } = input;
  // Already in on this channel, by a yes, the page's tap or a start after a stop.
  if (state?.consented === true && state.stage === "admitted") {
    return { action: "pass" };
  }
  // A stop and what follows it are the door's; someone who stopped says start to come back.
  if (state?.stage === "revoked") return { action: "pass" };
  if (!state) return { action: "ask" };
  const yes = textYesOf(text);
  if (yes) return { action: "admit", name: yes.name };
  if (state.stage === "closed") return { action: "silent" };
  if (state.promptedAt !== undefined && now - state.promptedAt < crossedMs) {
    return { action: "silent" };
  }
  if (state.prompts >= mostPrompts) return { action: "silent", close: true };
  return { action: "remind" };
}
