import type { EveEvalContext, EveEvalTurn } from "eve/evals";
import { equals, satisfies } from "eve/evals/expect";
import { z } from "zod";

export const agentEvalTags = ["agent", "behavior"] as const;

/** Reply text is the only way anything reaches a person, so it has to be there. */
export async function requireDeliveredText(
  t: EveEvalContext,
  turn: EveEvalTurn
) {
  const parsedText = z.string().trim().min(1).safeParse(turn.reply);

  await t.require(parsedText.success, equals(true));
  if (!parsedText.success) {
    throw new Error("The turn ended with no reply text.");
  }
  return parsedText.data;
}

export function assertPlainTextDelivery(t: EveEvalContext, text: string) {
  t.check(
    text,
    satisfies<string>(
      (value) =>
        !/(?:^|\n)#{1,6}\s/u.test(value) &&
        !/(?:^|\n)\s*(?:[-*+] |\d+\. )/u.test(value) &&
        !/\*\*|```|\[[^\]]+\]\([^)]+\)/u.test(value),
      "delivery uses plain iMessage text instead of Markdown"
    )
  );
}
