/**
 * What a subject watch reads out of the mail that set it off (R7-13; acceptance run 20, "tell me the
 * moment it arrives, and give me the price and delivery time"). One model call reads the mail as the
 * content screen handed it on and proposes, for each thing they asked for in their own words, the
 * words of the mail that give it; a value is kept only where those screened words hold it word for
 * word and it holds no address or link, with the grounding inbox filing uses (`foundIn`, AM6), so a
 * model that a mail talks into a value tells them nothing it made up, and nothing the screen held
 * back. The alert's words are ours, each value as the mail wrote it. Pure.
 */
import { z } from "zod";
import { foundIn } from "../agent-mail/filing";
import { modelWords } from "../content-screen/outside";
import type { Screened } from "../content-screen/outside";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { LlmMessage } from "../ports/llm";
import { asSenderLabel } from "../safety/untrusted";

/** One thing they asked to have read out, and what the mail says of it word for word, if it does. */
export interface Pulled {
  readonly field: string;
  readonly value: string | undefined;
  /**
   * The mail could not be checked in time, so it was not read for this (TKC13): the alert says so,
   * never that the mail does not say it.
   */
  readonly unchecked?: true | undefined;
}

/** The longest value an alert tells. */
const pulledValueChars = 80;

/**
 * An address or a link, which no value told may hold, as no filed value may: a slash goes only
 * between two figures, a date's or a fraction's ("12/05/2026", "1/2 kg").
 */
const linked = /@|[a-z]+:\/\/|www\.|(?<!\d)\/|\/(?!\d)/iu;

/**
 * The request: the registry's fixed instruction, the things they asked for as a numbered list, and
 * the mail as the screen handed it on, inside a frame it cannot close (its words were made ready as
 * data before the screen read them). Nothing else of the person is in it.
 */
export function pullMessages(
  prompts: RegistryView,
  mail: { readonly fields: readonly string[]; readonly text: Screened }
): readonly LlmMessage[] {
  const fields = mail.fields
    .map((field, index) => `${String(index + 1)}. ${asSenderLabel(field, 40)}`)
    .join("\n");
  return [
    {
      role: "system",
      content: [{ type: "text", text: prompts.text("system/monitor-pull") }],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<fields>\n${fields}\n</fields>\n<email>\n${modelWords(mail.text)}\n</email>`,
        },
      ],
    },
  ];
}

const answerSchema = z.looseObject({
  values: z.array(z.string().nullish()).max(8),
});

/**
 * The model's answer, read as JSON: a value or null for each thing, in order. A code fence around it
 * is allowed, and nothing else; anything that does not read is no answer at all.
 */
export function parsePull(text: string) {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/u, "")
    .replace(/\s*```$/u, "");
  try {
    const parsed = answerSchema.safeParse(JSON.parse(trimmed));
    return parsed.success ? parsed.data.values : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What can be told of each thing they asked for: the value proposed for it where the mail's words,
 * as the screen handed them on, hold it word for word, and none otherwise, nor where nothing was
 * proposed. A price's closing "/-", the mark Indian bills write after a figure, is the mail's and
 * not the value's.
 */
export function groundedPull(input: {
  readonly fields: readonly string[];
  readonly values: readonly (string | null | undefined)[] | undefined;
  readonly text: string;
}): readonly Pulled[] {
  const inMail = foundIn(input.text, linked);
  return input.fields.map((field, index) => {
    const proposed = input.values?.[index]?.trim().replace(/\s*\/-$/u, "");
    return { field, value: inMail(proposed, pulledValueChars) };
  });
}
