import { defineDynamic } from "eve/instructions";
import type { DynamicContext } from "eve";
import { replyVoiceLines } from "@config/settings";
import { db } from "@db";
import { foundersOnly } from "@core/control-plane/everything";
import { isFounder } from "@agent/lib/founders";
import { careSettingsOf } from "@db/services/circles";
import { buyerOf, featureOn, marketNow } from "@agent/lib/commerce/buyer";
import {
  personalMemoryOff,
  provenLight,
} from "@agent/lib/messaging/attributes";
import { childRegimes, plainDialInTime } from "@agent/lib/messaging/greetings";
import { resolveModeValue } from "@agent/lib/mode";
import { joinRegistered } from "@core/control-plane/registry/join";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import {
  instructionsOf,
  productNamed,
  sessionPrompts,
} from "@agent/lib/registry/definitions";

/**
 * The root prompt, with the two voice lines after it where the setting has them on (OS-4, ruling
 * E11): their words were taken out of `root.md` first, so on or off the turn room does not grow.
 * Each seed ends its words with one new line, so one more puts a blank line between them, as
 * `${root.trimEnd()}\n\n${voiceLines}` did when they were files (registry batch 3).
 */
function withVoiceLines(prompts: RegistryView, root: RegisteredText) {
  return replyVoiceLines.on
    ? joinRegistered([root, prompts.text("instruction/role.voice-lines")], "\n")
    : root;
}

/** A worker's or a report's own role, by its mode: each a seed with the product's name filled. */
const workerRoles = {
  "scheduled-report": "instruction/role.scheduled-report",
  "scheduled-worker": "instruction/role.scheduled-worker",
  "task-worker": "instruction/role.task-worker",
} as const;

/**
 * Whether this turn's role text carries the character (R3, decisions PSA1 and PSA2): a person's own
 * chat with the persona on, `characterVoice` on in their market, no child regime above `internal`,
 * simple mode known to be off, and their tone dial not set plain (R5, PSB6). Anything unknown
 * leaves it out, so the plain root stays. A turn not proven light leaves it out too (the plan's
 * serious-moment rule, section 3; decision PSV2): a crisis pause, a warmth hold, a health yes, a
 * `care`, `heard`, `steady` or `held` read, and a late or missing read all keep the plain root.
 */
async function characterOn(context: DynamicContext) {
  if (resolveModeValue(context, { interactive: true }) !== true) return false;
  const found = buyerOf(context.session.auth);
  if (!found) return false;
  const { turn, userId } = found;
  if (turn.personaOff === true || turn.inGroup === true) return false;
  if (!provenLight(turn)) return false;
  if (!featureOn(turn.market, "characterVoice")) return false;
  const market = marketNow(turn.market);
  // A child regime holds for a closed-beta tester at `internal`, and not for a founder (CBT2).
  if (
    !foundersOnly(market?.status, () => isFounder(turn.subjectHash)) &&
    (market?.regimes ?? []).some((regime) => childRegimes.has(regime))
  ) {
    return false;
  }
  // Simple mode is short and plain (CR6); a read that fails is read as on.
  const simple = await context.memo(
    ["character-simple-mode", userId, context.turn?.id ?? null],
    () =>
      careSettingsOf(db, userId).then(
        (row) => row?.simpleMode === true,
        () => true
      )
  );
  if (simple) return false;
  // "Less jokes" is theirs to say (R5, PSB6); a read that fails or is late is read as plain.
  const plain = await context.memo(
    ["character-plain-dial", userId, context.turn?.id ?? null],
    () => plainDialInTime(userId, Date.now())
  );
  return !plain;
}

export default defineDynamic(async (context) => {
  const mode = resolveModeValue(context, {
    interactive: "interactive",
    "scheduled-report": "scheduled-report",
    "scheduled-worker": "scheduled-worker",
    "task-worker": "task-worker",
  } as const);
  if (mode === null) return null;
  // The words are the turn's view of the registry, pinned for every call on the turn (design 4).
  const prompts = await sessionPrompts(context);
  if (mode !== "interactive") {
    return instructionsOf(prompts.text(workerRoles[mode], productNamed()));
  }
  // Where a market runs without personal memory or persona, what is on the wire has neither.
  if (personalMemoryOff(context.session.auth)) {
    return instructionsOf(
      prompts.text("instruction/role.root-plain", productNamed())
    );
  }
  const root = withVoiceLines(
    prompts,
    prompts.text("instruction/role.root", productNamed())
  );
  return instructionsOf(
    (await characterOn(context))
      ? joinRegistered([root, prompts.text("instruction/role.character")], "\n")
      : root
  );
});
