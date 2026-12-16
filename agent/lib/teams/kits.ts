/**
 * A team's kit as the agent uses it (field round 2, B9; TMK2, TMK7 and TMK11): learned from a file
 * an admin sent, through the document port, and read back for a member as the look every renderer
 * takes. Nothing here runs unless `features.teamsConnector` is on in their market.
 */
import { teams as teamSettings } from "@config/settings";
import type { Ctl } from "@core/ports/common";
import type { DocumentPort } from "@core/ports/document";
import { learnKit } from "@core/teams/learn";
import { lookOfKit } from "@core/teams/kit";
import type { BrandLook } from "@core/teams/kit";
import { db } from "@db";
import { kitSeenBy } from "@db/services/teams";
import { featureOn } from "@agent/lib/commerce/buyer";

/** Whether teams run in this market at all: everything below is behind it (TMK1). */
export function teamsOn(market: string) {
  return featureOn(market, "teamsConnector");
}

/**
 * The look a file they ask for is drawn in: their team's kit, when the market has teams on and
 * they said yes to exactly one team with a kit, or the one they name. Otherwise nothing, and the
 * file takes a vetted theme as before.
 */
export async function brandLookFor(input: {
  readonly userId: string;
  readonly market: string;
  readonly teamId?: string | undefined;
}): Promise<BrandLook | undefined> {
  if (!teamsOn(input.market)) return undefined;
  const seen = await kitSeenBy(db, input.userId, input.teamId);
  if (!seen.kit) return undefined;
  return lookOfKit(seen.kit.kit, {
    logo: seen.kit.logo,
    baseTheme: seen.kit.baseTheme,
  });
}

/** A kit from a deck or a Word file they sent, read by the document port and settled in core. */
export async function kitFromFile(input: {
  readonly document: DocumentPort;
  readonly ctl: Ctl;
  readonly file: {
    readonly format: "pptx" | "docx";
    readonly name: string;
    readonly bytes: Uint8Array;
    /** sha-256 prefix of the bytes: the template's reference. */
    readonly ref: string;
  };
  readonly name: string;
  readonly voice?: string | undefined;
  readonly forbidden?: readonly string[] | undefined;
}) {
  if (!input.document.readBrand)
    return { ok: false as const, why: "no_reader" as const };
  const parts = await input.document.readBrand(
    { format: input.file.format, bytes: input.file.bytes },
    { logoBytes: teamSettings.logoBytes, themeChars: teamSettings.themeChars },
    input.ctl
  );
  const learned = learnKit({
    name: input.name,
    themeXml: parts.themeXml,
    logo: parts.logo
      ? {
          mediaType: parts.logo.mediaType,
          width: parts.logo.width,
          height: parts.logo.height,
        }
      : undefined,
    template: {
      format: input.file.format,
      name: input.file.name,
      ref: input.file.ref,
    },
    voice: input.voice?.slice(0, teamSettings.voiceChars),
    forbidden: input.forbidden?.slice(0, teamSettings.forbiddenItems),
  });
  if (!learned.ok) return learned;
  return {
    ok: true as const,
    kit: learned.kit,
    logo: parts.logo?.bytes,
    baseTheme: input.file.format === "pptx" ? parts.themeXml : undefined,
  };
}
