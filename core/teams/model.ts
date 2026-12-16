/**
 * Teams (field round 2, B9; decisions TMK1, TMK6 and TMK8 to TMK10): who is in one, how they got
 * there, and what each may see. A person is in a team only by their own yes in their own chat; an
 * invite alone shows nothing. A member sees what the team holds (its kit, its template and the
 * items members added to it) and nothing of another member's own chats or files. Leaving,
 * disconnecting the team connection or forgetting takes the member's items out with them, and a
 * kit left with no admin goes too. Pure.
 */

export const teamRoles = ["admin", "member"] as const;
export type TeamRole = (typeof teamRoles)[number];

/**
 * What a member can add to a team: the kit's template file, a file they shared to the team folder,
 * and a call digest or a tracker row (B10's, in the team's Drive folder). Each row is a reference;
 * the bytes stay where they are.
 */
export const teamItemKinds = [
  "template",
  "file",
  "call-digest",
  "tracker-row",
] as const;
export type TeamItemKind = (typeof teamItemKinds)[number];

/** Why a member's items are going: their own leave, their disconnect, or their forget. */
const departureReasons = [
  "left",
  "disconnected",
  "forgotten",
  "removed",
] as const;
export type DepartureReason = (typeof departureReasons)[number];

/**
 * The one rule every read goes through: only a member who said yes sees anything. A member row is
 * written only by their own yes in their own chat; an open invite is a separate row that carries
 * nothing of the team but its name (TMK6).
 */
export function seesTeam(member: { readonly yesAt: Date } | undefined) {
  return member !== undefined;
}

/** Whether a member may change the kit, invite or remove someone: an admin who said yes. */
export function runsTeam(member: { readonly role: TeamRole } | undefined) {
  return member?.role === "admin";
}

/** A team's name as people say it: trimmed, one space between words, at most 60 characters. */
export function teamNameOf(input: string) {
  const name = input.normalize("NFKC").replaceAll(/\s+/gu, " ").trim();
  return name.length >= 2 && name.length <= 60 ? name : undefined;
}
