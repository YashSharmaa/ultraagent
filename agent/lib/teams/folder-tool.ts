/**
 * `team-folder`: where a team's files go (round 3b, W6; decision WCF7). An admin sends a Google
 * Drive folder link and it becomes `teams.folder_ref`, through B5's links and Picker
 * (`followLink` with a team): the link must be in their own words this session (DFO2), the folder
 * must open on their own Google connection, and a folder our app cannot reach yet gets the one-tap
 * Picker link, whose answer sets the team's folder and never their own (`finishPickerWait`).
 * Behind `teamsConnector`, as the other team tools are. Registered by `agent/tools/team.ts`, with
 * its row in `config/tools.ts`.
 */
import { z } from "zod";
import { isFolderLink, providerOfStore, storeLinkOf } from "@core/files/links";
import { teamNameOf } from "@core/teams/model";
import { db } from "@db";
import { teamsOf } from "@db/services/teams";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { followLink, saveToVouched } from "@agent/lib/documents/stores";
import { slotApproval, wordsOnRecord } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnStack } from "@agent/lib/turn-stack";
import { teamsOn } from "./kits";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const teamFolderWords = toolWords("tool/team-folder");

const folderSchema = z.object({
  team: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .optional()
    .describe(teamFolderWords.parameter("team")),
  link: z
    .string()
    .trim()
    .min(8)
    .max(2000)
    .describe(teamFolderWords.parameter("link")),
});

/** What setting the folder did, for the model to say in a line. */
const folderNotes = {
  folder:
    "The team's files, its call digests and its call tracker, go in that folder from now on. Say so in a line.",
  store:
    "That link is a file, not a folder. Ask for the team folder's own link.",
  not_a_store_link:
    "Only a Google Drive folder can be the team folder for now. Ask for its link.",
  unreachable:
    "That folder could not be opened with their Google connection, so the team folder is unchanged. Say so in a line.",
  store_off:
    "Saving to that store is not on yet, so the team folder is unchanged. Say so in a line.",
  phone: "Only a Google Drive folder can be the team folder. Ask for its link.",
  not_connected:
    "Their Google Drive is not connected for writing yet, so the team folder is unchanged. Offer to connect it.",
} as const;

export const teamFolder = registeredTool("tool/team-folder", {
  availableInSubagents: false,
  inputSchema: folderSchema,
  approval: slotApproval<z.infer<typeof folderSchema>>("team-folder", {
    always: true,
    ask: (input, notes) =>
      `${notes} Okay to make that Drive folder ${input.team ?? "your team"}'s folder? Everyone in the team sees what is filed there.`.trim(),
  }),
  async execute(input, context) {
    const who = buyerOf(context.session.auth);
    if (!who || who.turn.inGroup === true || !teamsOn(who.turn.market)) {
      return {
        done: false,
        note: "Teams work only in their own chat with you, not in a group.",
      };
    }
    const mine = await teamsOf(db, who.userId);
    const wanted =
      input.team === undefined
        ? undefined
        : teamNameOf(input.team)?.toLowerCase();
    const team =
      wanted === undefined
        ? mine.length === 1
          ? mine[0]
          : undefined
        : mine.find((one) => one.name.toLowerCase() === wanted);
    if (!team) {
      return {
        done: false,
        note:
          mine.length === 0
            ? "They are not in a team."
            : `Ask which team, in one line: ${mine.map((one) => one.name).join(", ")}.`,
      };
    }
    if (team.role !== "admin") {
      return {
        done: false,
        note: "Only an admin of that team can do that. Say so in a line.",
      };
    }
    const link = storeLinkOf(input.link);
    if (link === undefined || providerOfStore(link.store) !== "google") {
      return { done: false, note: folderNotes.not_a_store_link };
    }
    if (!isFolderLink(link)) return { done: false, note: folderNotes.store };
    const record = await wordsOnRecord(context.session.auth);
    if (
      record === undefined ||
      !saveToVouched({
        saveTo: input.link,
        sessionOwn: record.own,
        requestBodies: [],
      })
    ) {
      return {
        done: false,
        note: "That link is not one they sent themselves, so the team folder is unchanged. Ask them to send the folder's link.",
      };
    }
    const { stack, ctl } = await turnStack(context);
    const done = await followLink({
      stack,
      ctl: ctl(context.abortSignal),
      userId: who.userId,
      saveTo: input.link,
      team: { teamId: team.id },
    }).catch((cause: unknown) => {
      logFailure("team folder", cause);
      return { done: "unreachable" as const };
    });
    if (done.done === "picker") {
      return {
        done: false,
        note: `Their Drive has not let us use that folder yet. Send them this one-tap link in a line, saying it makes that folder ${team.name}'s folder: ${done.url}`,
      };
    }
    return { done: done.done === "folder", note: folderNotes[done.done] };
  },
});
