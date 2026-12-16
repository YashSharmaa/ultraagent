import { defineDynamic } from "eve/instructions";
import { simpleModeOf } from "@agent/lib/circles/parent";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { buyerOf } from "@agent/lib/commerce/buyer";
import {
  instructionsOf,
  sessionPrompts,
} from "@agent/lib/registry/definitions";

const languages = {
  hi: "Hindi, in Devanagari script",
  hinglish: "Hinglish: Hindi in Latin letters",
  en: "simple English",
} as const;

/**
 * Simple mode (wave 9, 9A; bet F4, decision CR6), which the person turned on themselves: short
 * plain answers in their language, one thing at a time, choices as big buttons rather than typing.
 * Every answer is also spoken, because their spoken replies are set to always. It joins their own
 * conversation as a note, only while it is on, and only in their own chat.
 */
export default defineDynamic(async (context) => {
  const turn = turnAttributes(context.session.auth);
  const found = buyerOf(context.session.auth);
  if (!turn || turn.inGroup === true || !found) return null;
  const mode = await context.memo(
    ["simple-mode", found.userId, context.turn?.id ?? null],
    () => simpleModeOf(found.userId).catch(() => ({ on: false as const }))
  );
  if (!mode.on) return null;
  // The sentence is the turn's view of the registry (`instruction/simple-mode`); code picks only
  // which of the three languages fills it.
  return instructionsOf(
    (await sessionPrompts(context)).text("instruction/simple-mode", {
      language: languages[mode.language],
    }),
    "user"
  );
});
