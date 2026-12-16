/**
 * `meeting-digest`: file a call they were on to their team (field round 2, B10's item 7; decisions
 * CDT1 to CDT8 and RTP3 to RTP5). Their meeting note (Granola, Fathom or Fireflies) becomes one
 * summary Doc in the team folder and one row on the team's call tracker Sheet, which the team's
 * first filing by an admin makes there. Both are read back before they are told anything, and
 * what they hear is the Doc's link and nothing the read-back did not find.
 *
 * Only in their own chat, only for a team they said yes to, and only where the market has teams
 * and `callDigests` on: on for the founders at internal (FD1, AF2), since `drive.file` is on the
 * consent screen (AF1). The only thing left in its way is each member opening the team folder with
 * the Picker. The note is other people's words, so it goes into the Doc as words and the tracker
 * as typed values, and the reply carries only the link and counts (CDT7).
 *
 * Registered as `meeting-digest`: `agent/tools/meeting_digest.ts` re-exports `callDigestTools`,
 * and its row is the `config/tools.ts` "meeting-digest" row (its approval reads the row's slots).
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { teamNameOf } from "@core/teams/model";
import { db } from "@db";
import { teamsOf } from "@db/services/teams";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { slotApproval } from "@agent/lib/messaging/taint";
import { unaskableAbilities } from "@agent/lib/tool-scope";
import { callDigestsOn, fileCallToTeam } from "./calls";
import type { FileToTeamOutcome } from "./calls";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const meetingDigestWords = toolWords("tool/meeting-digest");

export const callDigestSchema = z.object({
  provider: z
    .enum(["granola", "fathom", "fireflies"])
    .describe(meetingDigestWords.parameter("provider")),
  noteId: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe(meetingDigestWords.parameter("noteId")),
  account: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe(meetingDigestWords.parameter("account")),
  stage: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe(meetingDigestWords.parameter("stage")),
  owner: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe(meetingDigestWords.parameter("owner")),
  nextStep: z
    .string()
    .trim()
    .max(300)
    .optional()
    .describe(meetingDigestWords.parameter("nextStep")),
  layout: z
    .enum(["3p", "faq"])
    .default("3p")
    .describe(meetingDigestWords.parameter("layout")),
  team: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .optional()
    .describe(meetingDigestWords.parameter("team")),
});
type Input = z.infer<typeof callDigestSchema>;

const reasons: Readonly<
  Record<Exclude<FileToTeamOutcome, { filed: true }>["reason"], string>
> = {
  drive_off: "Filing calls to a team is not on here yet. Say so in a line.",
  teams_off: "Filing calls to a team is not on here yet. Say so in a line.",
  not_a_member: "They are not in that team.",
  no_team_folder:
    "That team has no shared folder yet, so there is nowhere to file it. An admin sets one first.",
  tracker_needs_admin:
    "That team has no call tracker yet: an admin files the first call, which makes it. Say so in a line.",
  tracker_not_in_folder:
    "The tracker Sheet did not land in the team folder, so nothing was filed and it went to their bin. Say so plainly.",
  tracker_read_back:
    "The tracker Sheet could not be read back as made, so nothing was filed. Say so plainly.",
  doc_not_in_folder:
    "The digest did not land in the team folder, so nothing was filed. Say so plainly.",
  doc_read_back:
    "The digest could not be read back, so it is not filed. Say so plainly, and never that it is.",
  row_read_back:
    "The digest was made but its tracker row could not be read back, so it is not filed. Say so plainly, and never that it is.",
  cleanup_failed:
    "The digest could not be filed, and it could not be taken back either, so it may still be in the team folder or the tracker. Say so plainly, and never that it is filed.",
  store_lacks_calls:
    "Their store cannot file a call yet (only Google Drive can). Say so in a line.",
  left_team: "They are no longer in that team, so nothing was filed.",
};

export const callDigest = registeredTool("tool/meeting-digest", {
  availableInSubagents: false,
  inputSchema: callDigestSchema,
  approval: slotApproval<Input>("meeting-digest", {
    always: true,
    ask: (input, notes) =>
      [
        notes,
        `Okay to file this call to ${input.team ?? "your team"}'s folder, and add a row to its call tracker?`,
        `Account: ${input.account} · Owner: ${input.owner} · Stage: ${input.stage} · Next step: ${input.nextStep ?? "the note's first action item"}, with the call's day and the Doc's link. Everyone in the team can see both.`,
      ]
        .filter((part) => part !== "")
        .join("\n\n"),
  }),
  async execute(input, ctx) {
    const who = buyerOf(ctx.session.auth);
    if (!who || who.turn.inGroup === true) {
      return {
        filed: false,
        note: "Filing a call works only in their own chat with you.",
      };
    }
    if (!callDigestsOn(who.turn.market)) {
      return { filed: false, note: reasons.teams_off };
    }
    // Read before the grant is looked up, which refuses first where Drive's write cannot be asked
    // for, so the gate's own Drive check means something (AF1, CDT1). A connector that cannot be
    // read is not askable, as `driveAskable` reads it: unknown means deny.
    const unaskable = await unaskableAbilities(ctx, "google");
    const driveOn = unaskable !== undefined && !unaskable.has("files.write");
    if (!driveOn) return { filed: false, note: reasons.drive_off };
    const mine = await teamsOf(db, who.userId);
    const wanted = input.team
      ? teamNameOf(input.team)?.toLowerCase()
      : undefined;
    const team =
      wanted === undefined
        ? mine.length === 1
          ? mine[0]
          : undefined
        : mine.find((one) => one.name.toLowerCase() === wanted);
    if (!team) {
      return {
        filed: false,
        note:
          mine.length === 0
            ? "They are not in a team."
            : `Ask which team, in one line: ${mine.map((one) => one.name).join(", ")}.`,
      };
    }
    const out = await withConnectedAccount(
      ctx,
      "google",
      "files",
      "files.write",
      (filesStack, filesAccess, ctl) =>
        withConnectedAccount(
          ctx,
          input.provider,
          "meeting-notes",
          "meetings.read",
          (notesStack, notesAccess) =>
            fileCallToTeam({
              userId: who.userId,
              teamId: team.id,
              teamName: team.name,
              role: team.role,
              market: who.turn.market,
              driveOn,
              notes: { port: notesStack.meetingNotes, access: notesAccess },
              files: { port: filesStack.files, access: filesAccess },
              provider: input.provider,
              noteId: input.noteId,
              account: input.account,
              owner: input.owner,
              stage: input.stage,
              nextStep: input.nextStep,
              layout: input.layout,
              today: new Date().toISOString().slice(0, 10),
              ctl,
              conversationId: who.turn.conversationId,
            })
        )
    );
    if (!out.filed) return { filed: false, note: reasons[out.reason] };
    return asConnectorRead(
      ctx,
      JSON.stringify({
        filed: true,
        team: team.name,
        link: out.docUrl,
        trackerMade: out.trackerMade === true,
        note: `It is filed in ${team.name}'s folder, and its row is on the call tracker${out.trackerMade === true ? ", which this made in the team folder" : ""}. Give them the Doc's link in one short line; never repeat what the note said.`,
      }),
      { issued: [out.docFileId] }
    );
  },
});

/** Offered only where teams and call digests are both on in their market. */
export const callDigestTools = defineDynamic((context) => {
  const found = buyerOf(context.session.auth);
  const on = found !== undefined && callDigestsOn(found.turn.market);
  return resolveModeTools(context, {
    interactive: on ? { "meeting-digest": callDigest } : undefined,
  });
});
