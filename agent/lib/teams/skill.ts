/**
 * The brand-kit skill's words (field round 2, B9; TMK11): the kit's roles, fonts, voice and
 * forbidden list, their words quoted and never paraphrased, and every shade we changed named with
 * the reason, so a defect in their file is never written down as the brand (Impeccable's
 * documenter rule: never canonize a defect).
 */
import { colorRoles } from "@core/teams/kit";
import type { BrandKit } from "@core/teams/kit";

/** The skill's words for one kit. Their own words are quoted, never paraphrased. */
export function kitSkillContent(team: string, kit: BrandKit, hasLogo: boolean) {
  const roles = Object.entries(colorRoles)
    .map(([role, slot]) => `- ${role}: #${kit.colors[slot]}`)
    .join("\n");
  const fixes =
    kit.fixes.length === 0
      ? ""
      : `\n\n## Shades we changed, and why\nTheir file had colours that do not read on their ground. The kit uses the readable shade; never bring the file's own back, and never describe it as the brand colour.\n${kit.fixes
          .map(
            (fix) =>
              `- ${fix.slot}: theirs #${fix.theirs}, used #${fix.used}. ${fix.why}`
          )
          .join("\n")}`;
  const voice = kit.voice ? `\n\n## Voice, in their words\n> ${kit.voice}` : "";
  const forbidden =
    kit.forbidden.length === 0
      ? ""
      : `\n\n## Never use\nEach is quoted from a message they sent.\n${kit.forbidden
          .map((item) => `- "${item}"`)
          .join("\n")}`;
  return `# ${team}: brand kit

Every deck, Word file, PDF and page made for anyone in ${team} is drawn in this kit: the renderer applies its colours, fonts${hasLogo ? " and logo" : ""} itself, so do not pass a \`theme\`, and never say a theme was picked. ${kit.template ? `Decks start from their own template, "${kit.template.name}".` : ""}

## Colour roles
${roles}

## Fonts
- Headings: ${kit.fonts.heading}
- Body: ${kit.fonts.body}${fixes}${voice}${forbidden}

## How to use it
- Keep to one message a slide, as the design skill says; the kit sets the look, not the density.
- If they ask for a look outside the kit ("make it pink"), make it in the kit and say in one line that the team's kit sets the colours, and that an admin can change it with team-kit.
- Never invent a colour, a font or a logo the kit does not have.`;
}
