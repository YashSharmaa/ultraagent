/**
 * A link for a file too large for the chat (decision HX19): a Telegram bot is handed 20 MB at most,
 * and an hour of a call or a phone's video is far more. The link goes straight to the person, never
 * through a model, which could be talked into repeating it; it works once, for half an hour, and
 * what it sends goes into this conversation's kept files for a code job, and nowhere else. Never in
 * a group: a file of the owner's workspace is not for a room.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { answerInTurn, personFromTurn } from "@agent/lib/rights/desk";
import { requireFeature, turnStack } from "@agent/lib/turn-stack";
import { mintUploadLink } from "@agent/lib/compute/large-intake/links";
import { noteComputeFile } from "@agent/lib/compute/file-metrics";
import { workspaceRoom } from "@agent/lib/compute/workspace/quota";
import { originalLimits } from "@core/media/originals";
import { publicFilesOrigin } from "@shared/environment/origin";
import { registeredTool } from "@agent/lib/registry/define";

/** The words the link goes in. Fixed: a model writes none of them. */
export function uploadLinkWords(url: string, minutes: number) {
  return `Here is a link to send me that file directly, as large as it is: ${url}\nIt works once, for ${String(minutes)} minutes. The file goes only to this chat and is kept ${String(originalLimits.keepDays)} days.`;
}

export const requestUploadLink = registeredTool("tool/request-upload-link", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  endsTurn: ({ said }: { readonly said: boolean }) => said,
  async execute(_input, context) {
    const { auth } = context.session;
    const turn = turnAttributes(auth);
    const principal = auth.current?.principalId ?? auth.initiator?.principalId;
    if (!turn || !principal || turn.inGroup === true) {
      return {
        said: false,
        note: "This only works in a conversation with the person themselves.",
      };
    }
    await requireFeature(
      context,
      "codeExecution",
      "Sending large files for a code job"
    );
    const origin = publicFilesOrigin();
    if (origin === undefined) {
      return {
        said: false,
        note: "No address a phone can open is set up here right now, so no link can be sent. Say they can send it in parts, or as a smaller file.",
      };
    }
    const person = personFromTurn(turn, principal);
    try {
      const { stack, ctl } = await turnStack(context);
      // What the link brings is kept in their workspace, whose quota holds at every status (HX171).
      const room = await workspaceRoom({
        owner: { userId: person.userId, market: turn.market },
        store: stack.blob,
        ctl: ctl(context.abortSignal),
        adding: { files: 1 },
      });
      if (!room.fits) {
        return {
          said: false,
          note: `No link was sent: ${room.words ?? "their workspace has no room for it."} Say so plainly.`,
        };
      }
      const { token, minutes } = await mintUploadLink(
        { conversationId: turn.conversationId },
        stack.blob,
        ctl(context.abortSignal)
      );
      const url = `${origin}/files/upload/${turn.market}/${token}`;
      const landed = await answerInTurn(
        turn,
        person,
        "upload-link",
        uploadLinkWords(url, minutes)
      );
      noteComputeFile({
        market: turn.market,
        kind: "upload",
        outcome: landed ? "ok" : "failed",
        type: "link",
      });
      return landed
        ? {
            said: true,
            note: "The link is with them, in their chat. You never see it. Add nothing.",
          }
        : {
            said: false,
            note: "That did not reach them, and they will be told it went wrong. Add nothing about it.",
          };
    } catch (cause) {
      logFailure("upload link", cause);
      return {
        said: false,
        note: "No link could be made just now. Say so plainly.",
      };
    }
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: { request_upload_link: requestUploadLink },
  })
);
