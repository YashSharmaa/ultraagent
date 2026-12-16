/**
 * A photo they sent, changed as they asked (GAP-35, decision FI9): "make it look like a
 * watercolour". The photo comes from this conversation's own sandbox, where the framework put what
 * they sent, by the path the model sees it under, and is checked to be a picture of theirs by its
 * own hash. What comes back is marked as made with AI by the image port before anyone has it, and
 * goes with the visible half of that mark under it, as a made picture does (`make_image`). A photo
 * of a real person is edited only when they say it is theirs to edit (founder decision 7).
 *
 * A picture made for them in this chat is edited the same way ("same picture but at night"), and
 * sent again as it is with `send_picture` ("show it here"), never drawn again (W18, ruling R5). Each
 * goes in the chat; a copy goes to their store only when they ask.
 */
import { createHash } from "node:crypto";
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { aiImageLine } from "@core/brand/mark";
import { sniffMedia } from "@core/media/sniff";
import { EmptyChainError, PortError } from "@core/ports/common";
import type { EditImageRequest } from "@core/ports/image";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import {
  keepMadeFile,
  landed,
  madePictureOf,
  sendMadeFile,
} from "@agent/lib/documents/files";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { attachmentPath } from "@agent/subagents/browser-agent/lib/their-files";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const editImageWords = toolWords("tool/edit-image");
const sendPictureWords = toolWords("tool/send-picture");

/** A phone's photo is well under this, and the vendor's own limit is above it. */
const mostBytes = 20 * 1024 * 1024;

const editable = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
} as const satisfies Readonly<
  Record<string, EditImageRequest["image"]["mediaType"]>
>;

/** Their photo, from this conversation's sandbox, and only one that is what its path says. */
async function theirPhoto(context: ToolContext, path: string) {
  const at = attachmentPath(path);
  if (!at) return undefined;
  const sandbox = await context.getSandbox();
  const bytes = await Promise.resolve(
    sandbox.readBinaryFile({ path: at.path })
  ).catch(() => null);
  if (!bytes || bytes.length > mostBytes) return undefined;
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  if (hash !== at.hash) return undefined;
  const sniffed = sniffMedia(bytes);
  if (sniffed.family !== "image") return undefined;
  const mediaType = Object.entries(editable).find(
    ([format]) => format === sniffed.format
  )?.[1];
  return mediaType === undefined
    ? undefined
    : { bytes: new Uint8Array(bytes), mediaType };
}

/** What to say when the picture they mean is not one made for them in this chat. */
const noSuchPicture =
  'That is not a picture made for them in this chat, or it is past its days. Use "last" or the id make_image gave, and say so plainly if it still fails.';

const editImage = registeredTool("tool/edit-image", {
  inputSchema: z.object({
    path: z.string().trim().min(1).max(400).optional(),
    picture: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .optional()
      .describe(editImageWords.parameter("picture")),
    change: z.string().trim().min(1).max(2000),
    shows_a_person: z
      .boolean()
      .describe(editImageWords.parameter("shows_a_person")),
    their_own: z
      .boolean()
      .default(false)
      .describe(editImageWords.parameter("their_own")),
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) {
      return {
        edited: false,
        note: "Photos can only be edited in a conversation with the person themselves.",
      };
    }
    // A real person's photo is theirs to have changed, and only they can say so (decision 7).
    if (input.shows_a_person && !input.their_own) {
      return {
        edited: false,
        note: "Ask first, in a line: is this a photo of them, or theirs to edit? Edit it only once they say yes.",
      };
    }
    if ((input.path === undefined) === (input.picture === undefined)) {
      return {
        edited: false,
        note: "Give the photo's path or the picture you made, one of them.",
      };
    }
    const userId = await conversationUserId(db, turn.conversationId);
    if (!userId) return { edited: false, note: "Say it could not be done." };
    const { stack, ctl } = await turnStack(context);
    const photo =
      input.path === undefined
        ? await ownPicture(
            stack,
            ctl(context.abortSignal),
            turn.conversationId,
            userId,
            input.picture ?? ""
          )
        : await theirPhoto(context, input.path);
    if (!photo) {
      return {
        edited: false,
        note:
          input.path === undefined
            ? noSuchPicture
            : "That is not a photo they sent here, or not one that can be edited. Use its attached-file path exactly, and say so plainly if it still fails.",
      };
    }
    const { plane } = await productionComposition.source.effective();
    try {
      if (!stack.image.edit) {
        return {
          edited: false,
          note: "Editing photos is not available where this person is. Say so plainly.",
        };
      }
      const picture = await stack.image.edit(
        { image: photo, prompt: input.change, quality: "standard" },
        ctl(context.abortSignal)
      );
      // Marked as made with AI by the image port, before it reached here.
      const file = {
        name: "edited.png",
        mediaType: "image/png",
        bytes: picture.bytes,
        format: "png",
      };
      const kept = await keepMadeFile({
        stack,
        ctl: ctl(context.abortSignal),
        conversationId: turn.conversationId,
        userId,
        market: turn.market,
        kind: "image",
        file,
        title: input.change.slice(0, 200),
      });
      const outcome = await sendMadeFile({
        stack,
        ctl: ctl(context.abortSignal),
        conversation: turn.conversation,
        file,
        kept,
        // The visible half of the mark goes with it, every time.
        caption: aiImageLine(plane),
        idempotencyKey: `${turn.turnKey}:edit:${context.callId}`,
        // The turn's answer: its one message once it lands (MG4).
        answers: { turnKey: turn.turnKey, tool: "edit_image" },
        // An edited picture goes in the chat (W18, ruling R5, amending F2Y7a); a copy goes to their
        // store only when they ask, through send_picture.
        toStore: false,
      });
      return landed(outcome)
        ? {
            edited: true,
            sent: true,
            picture: kept?.row.id,
            note: "It has gone to them, marked as made with AI, as the whole message: add nothing unless you ask them something.",
          }
        : {
            edited: true,
            sent: false,
            note: "The photo was edited but could not be sent here. Say so plainly.",
          };
    } catch (cause) {
      logFailure("edit image", cause);
      const refused =
        cause instanceof PortError && cause.code === "image.refused";
      return {
        edited: false,
        note: refused
          ? "The picture service would not make that edit. Say so plainly, and offer something else."
          : cause instanceof EmptyChainError ||
              (cause instanceof PortError &&
                (cause.code.startsWith("toggle.") ||
                  cause.code === "adapter.unsupported"))
            ? "Editing photos is not available where this person is. Say so plainly."
            : "The photo could not be edited just now. Say so plainly.",
      };
    }
  },
});

/** A picture made for them in this chat, as the image port takes one to edit. */
async function ownPicture(
  stack: Parameters<typeof madePictureOf>[0]["stack"],
  ctl: Parameters<typeof madePictureOf>[0]["ctl"],
  conversationId: string,
  userId: string,
  which: string
) {
  const found = await madePictureOf({
    stack,
    ctl,
    conversationId,
    userId,
    which,
  }).catch((cause: unknown) => {
    logFailure("made picture", cause);
    return undefined;
  });
  if (found === undefined || found.bytes.length > mostBytes) return undefined;
  const sniffed = sniffMedia(found.bytes);
  const mediaType = Object.entries(editable).find(
    ([format]) => sniffed.family === "image" && format === sniffed.format
  )?.[1];
  return mediaType === undefined
    ? undefined
    : { bytes: new Uint8Array(found.bytes), mediaType };
}

const sendPicture = registeredTool("tool/send-picture", {
  inputSchema: z.object({
    picture: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .describe(sendPictureWords.parameter("picture")),
    to_drive: z.boolean().default(false),
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { sent: false, note: "Say it could not be done." };
    const userId = await conversationUserId(db, turn.conversationId);
    if (!userId) return { sent: false, note: "Say it could not be done." };
    const { stack, ctl } = await turnStack(context);
    const { plane } = await productionComposition.source.effective();
    try {
      const found = await madePictureOf({
        stack,
        ctl: ctl(context.abortSignal),
        conversationId: turn.conversationId,
        userId,
        which: input.picture,
      });
      if (found === undefined) return { sent: false, note: noSuchPicture };
      const outcome = await sendMadeFile({
        stack,
        ctl: ctl(context.abortSignal),
        conversation: turn.conversation,
        file: {
          name: found.row.name,
          mediaType: found.row.mediaType,
          bytes: found.bytes,
        },
        kept: { row: found.row, url: "" },
        // The visible half of the mark goes with it, every time.
        caption: aiImageLine(plane),
        idempotencyKey: `${turn.turnKey}:picture:${context.callId}`,
        // The turn's answer: its one message once it lands (MG4).
        answers: { turnKey: turn.turnKey, tool: "picture" },
        // The chat, unless they asked for a copy in their store (ruling R5).
        toStore: input.to_drive,
      });
      return landed(outcome)
        ? {
            sent: true,
            note: "It has gone to them as the whole message: add nothing unless you ask them something.",
          }
        : {
            sent: false,
            note: "The picture could not be sent here. Say so plainly.",
          };
    } catch (cause) {
      logFailure("send picture", cause);
      return {
        sent: false,
        note: "The picture could not be sent just now. Say so plainly.",
      };
    }
  },
});

export default defineDynamic((context) =>
  turnAttributes(context.session.auth)
    ? resolveModeTools(context, {
        interactive: { edit_image: editImage, send_picture: sendPicture },
      })
    : null
);
