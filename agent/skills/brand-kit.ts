/**
 * The team's brand kit as a skill (field round 2, B9; TMK11), read per person: the colour roles,
 * the font pair, the logo, the voice and the forbidden list of the one team kit they can see, or
 * nothing when they have none, when the market has teams off, or in a group. The renderers apply
 * the kit's colours, fonts and logo themselves; this tells the model what the kit says about words
 * and what not to pick, so it never names a theme over the kit.
 *
 * Impeccable's documenter rule holds: never canonize a defect. Where their file's colour could not
 * be read on its ground, the skill names the shade we use and says not to bring theirs back.
 */
import { defineDynamic } from "eve/skills";
import { rawDefineSkill as defineSkill } from "@agent/lib/registry/definitions";
import { db } from "@db";
import { kitSeenBy } from "@db/services/teams";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { teamsOn } from "@agent/lib/teams/kits";
import { kitSkillContent } from "@agent/lib/teams/skill";

export default defineDynamic(async (context) => {
  const found = buyerOf(context.session.auth);
  if (!found || found.turn.inGroup === true || !teamsOn(found.turn.market))
    return null;
  const seen = await context
    .memo(["brand-kit", found.userId, context.turn?.id ?? null], () =>
      kitSeenBy(db, found.userId).then((read) => ({
        kit: read.kit
          ? {
              team: read.kit.teamName,
              kit: read.kit.kit,
              logo: read.kit.logo !== undefined,
            }
          : undefined,
        choices: read.choices.map((choice) => choice.name),
      }))
    )
    .catch(() => undefined);
  if (!seen) return null;
  if (seen.kit) {
    return defineSkill({
      description: `Use before making any deck, document, PDF or page: ${seen.kit.team}'s brand kit, its colours, fonts, voice and the words it never uses.`,
      content: kitSkillContent(seen.kit.team, seen.kit.kit, seen.kit.logo),
    });
  }
  if (seen.choices.length > 1) {
    return defineSkill({
      description:
        "Use before making any deck, document, PDF or page: they are in several teams with brand kits.",
      content: `They are in ${String(seen.choices.length)} teams with brand kits (${seen.choices.join(", ")}). Before making a file, ask which team it is for in one line, then pass that team to make_document's \`team\`.`,
    });
  }
  return null;
});
