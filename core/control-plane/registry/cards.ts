/**
 * Registered text with any card details taken out, for the gate's card scrub (`card-guard`), which
 * reads every text part of every message before a vendor does. A system text is the registry's
 * words, but a seed's `trusted` slot can carry a person's own: the email draft writer's style note
 * fills `system/work-draft.asked` with what they asked in chat, and its greeting, sign-off and
 * phrases with what was learned from their sent mail. So a system part is scrubbed like any other
 * (registry batch 2, decision PRG40). Text with no card in it comes back as the very same value;
 * one with a card comes back with the scrub's words in place of it, under the same artifact,
 * version and version set, so the call's record still says which artifact went. Nothing but the
 * scrub's own replacement can change the words here.
 */
import { scanForCards } from "../../safety/card-guard";
import { RegisteredText, registryMintKey } from "../../ports/registered-text";

export function registeredWithoutCards(text: RegisteredText): RegisteredText {
  if (!RegisteredText.holds(text)) {
    throw new TypeError("Only registered text is scrubbed here.");
  }
  const { scrubbed } = scanForCards(text.text);
  if (scrubbed === text.text) return text;
  return RegisteredText.mint(registryMintKey, {
    id: text.id,
    version: text.version,
    text: scrubbed,
    set: text.set,
    sources: text.sources,
  });
}
