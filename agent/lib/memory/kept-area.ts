/**
 * The city kept as theirs in what it knows about them (W31, ruling R12; decision KX14), which
 * "Share location" guesses first and a weather question with no place of its own answers for
 * (EVA4). It is kept once their location or their own answer says it ("Usually around <city>"),
 * where they see and remove it on the memory page.
 */
import { memoryEntries } from "@core/rights/memory";
import { db } from "@db";
import { memoryOfWorkspace } from "@db/services/memory-documents";
import { accessScopeForUser } from "@shared/identity/access-scope";

/**
 * A line of what it keeps that says where they themselves are, as the whole line: "Usually around
 * Bengaluru" (the line this tool asks to be kept), "Lives in Pune", "User is based in Gurgaon,
 * Haryana". Only a line that starts with it and is about them: "Mom lives in Delhi" or "My sister
 * stays in London, I live in Gurgaon" is no area of theirs (decision KX14).
 */
const keptArea =
  /^(?:(?:[Tt]he )?[Uu]ser (?:is )?|[Tt]hey (?:are )?|I (?:am )?)?(?:[Uu]sually (?:around|in)|[Ll]ives? (?:in|around)|[Ll]iving in|[Bb]ased (?:in|around|out of)|[Hh]ome is (?:in|around)|[Ss]tays? in)\s+(?<area>\p{Lu}[\p{L}.'-]*(?:,? \p{Lu}[\p{L}.'-]*){0,3})\s*[.!]?\s*$/u;

/**
 * Where it goes for now (W31, ruling R12): the city kept in what it knows about them, as theirs.
 * Nothing else: a country is no area for a place tonight, and a time zone's city is not theirs
 * (Asia/Kolkata covers all of India), so with no city kept the question goes as before (KX14).
 * A read that fails is nothing known.
 */
export async function areaGuess(principalId: string | undefined) {
  const documents =
    principalId === undefined
      ? []
      : await memoryOfWorkspace(
          db,
          accessScopeForUser(principalId).workspaceId
        ).catch(() => []);
  for (const entry of documents.flatMap(memoryEntries)) {
    const area = keptArea.exec(entry.text.trim())?.groups?.area;
    if (area) return area;
  }
  return undefined;
}
