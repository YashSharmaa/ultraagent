/**
 * Before the live link (F34, plan 3.13, WANTED-012 and WANTED-013): the person picks how a wall on
 * a site gets done, and nothing is minted until they pick the live view. A login offers "I'll type
 * them myself" (the live view), "Use my saved login" (only where the vault holds one for the site)
 * and "Send me the site instead" (its link, and the job ends there); a CAPTCHA or a code offers
 * "Open it", "Skip this site" and "Send me the site instead". Details are asked by `share_details`,
 * whose third answer "I'll type them myself" comes here as `details` with the choice made, so it
 * mints at once, as does a hand-over they asked for. Every note the worker reads is a seed's, in
 * `config/prompts/message/answer.*` (registry batch 7b, PRG235), with the site placed as it was
 * placed before the words moved: our record's words, as the task's question kept them (PRG237,
 * at batch 7b's integration, PRG251). Pure.
 */
import type { FramedWords } from "../control-plane/registry/framed";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { ControlPlane } from "../control-plane/types";
import type { HandoffReason } from "../ports/browser-live";
import type { RegisteredText } from "../ports/registered-text";

const handoffChoices = ["live", "saved", "site", "skip"] as const;
export type HandoffChoice = (typeof handoffChoices)[number];

/** The choices for a wall, in the order the buttons show them, or none to mint at once. */
export function handoffChoicesFor(
  reason: HandoffReason,
  hasSavedLogin: boolean
): readonly HandoffChoice[] {
  switch (reason) {
    case "login":
      return hasSavedLogin ? ["live", "saved", "site"] : ["live", "site"];
    case "captcha":
    case "two_factor":
    case "three_ds":
      return ["live", "skip", "site"];
    case "details":
    case "person_asked":
      return [];
  }
  return [];
}

/** The choices' words, from the copy's `liveView.choice*` (F34). */
export function handoffChoiceWords(
  copy: Pick<
    ControlPlane["copy"]["liveView"],
    | "choiceAsk"
    | "choiceLive"
    | "choiceLiveCheck"
    | "choiceSaved"
    | "choiceSite"
    | "choiceSkip"
    | "choiceSiteLink"
  >
) {
  return {
    ask: copy.choiceAsk,
    live: copy.choiceLive,
    liveCheck: copy.choiceLiveCheck,
    saved: copy.choiceSaved,
    site: copy.choiceSite,
    skip: copy.choiceSkip,
    siteLink: copy.choiceSiteLink,
  } as const;
}

/** A button's label for a choice on this wall. */
export function choiceLabel(
  choice: HandoffChoice,
  reason: HandoffReason,
  words: ReturnType<typeof handoffChoiceWords>
) {
  if (choice === "live")
    return reason === "login" ? words.live : words.liveCheck;
  return words[choice];
}

/**
 * A choice kept on the task's question while it waits, as its option's id: the choice, the reason
 * and the browser session, so the tap can mint for that session alone. Never shown to anyone.
 */
export function choiceId(
  choice: HandoffChoice,
  reason: HandoffReason,
  sessionId: string
) {
  return `${choice}~${reason}~${sessionId}`;
}

export function readChoiceId(id: string):
  | {
      readonly choice: HandoffChoice;
      readonly reason: HandoffReason;
      readonly sessionId: string;
    }
  | undefined {
  // A browser session's own id can hold the mark ("local-chromium~<uuid>"): it is all the rest.
  const [choice, reason, ...rest] = id.split("~");
  const sessionId = rest.join("~");
  if (sessionId === "") return undefined;
  const picked = handoffChoices.find((one) => one === choice);
  const why = (
    [
      "captcha",
      "two_factor",
      "three_ds",
      "login",
      "details",
      "person_asked",
    ] as const
  ).find((one) => one === reason);
  return picked === undefined || why === undefined
    ? undefined
    : { choice: picked, reason: why, sessionId };
}

/**
 * What the worker reads when they chose not to take the live view: the hand-over is refused with
 * this as its reason, and the browser is the agent's again. `undefined` for the live view itself.
 * The site is our record's words, read where the take-over's question is read off its task
 * (`message/answer.choice.*`'s framed slot takes no other kind, PRG251).
 */
export function choiceNote(
  prompts: RegistryView,
  choice: HandoffChoice,
  site: FramedWords<"record">
): RegisteredText | undefined {
  switch (choice) {
    case "saved":
      return prompts.text("message/answer.choice.saved", { site });
    case "site":
      return prompts.text("message/answer.choice.site", { site });
    case "skip":
      return prompts.text("message/answer.choice.skip", { site });
    case "live":
      return undefined;
  }
  return undefined;
}

/**
 * What the worker reads when they answered `share_details` with "I'll type them myself": the
 * question is refused with this, so the next call is the live view on those fields (F34).
 */
export function typeThemselvesNote(prompts: RegistryView): RegisteredText {
  return prompts.text("message/answer.type-themselves");
}

/** "I'll type them myself", "I'll fill it in myself" and the like, as their own words. */
export const typeThemselvesWords =
  /\b(?:i(?:'|’)?ll|i will|let me|i(?:'|’)?d rather|i can)\s+(?:just\s+)?(?:type|fill|enter|put|do)\s+(?:them|it|those|these|that|the details|my details|it in|them in)?\s*(?:in\s+)?(?:myself|my ?self)\b/iu;
