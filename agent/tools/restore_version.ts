/**
 * An earlier version of a file made for them, back by their words (F94, R18; decision HX17): "go
 * back to this morning's budget", "undo that", "version 2 of the deck". A file's versions are the
 * made files that went to them under its name, so this hands the one their words name back exactly
 * as it was, with no machine woken and no code run, as the next version of its name: nothing is
 * deleted, so the version it replaces can come back the same way. Words that name no one version,
 * or two files, come back as a question with the versions listed, never a guess.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import {
  pickVersion,
  readVersion,
  versionLine,
  versionsOf,
} from "@agent/lib/compute/versions";
import { keepMadeFile, landed, sendMadeFile } from "@agent/lib/documents/files";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { endingApproval } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool } from "@agent/lib/registry/define";

const restoreVersionInput = z.object({
  file: z.string().trim().min(1).max(200),
  version: z.number().int().min(1).max(500).optional(),
  back: z.number().int().min(1).max(500).optional(),
  before: formats.isoDatetime({ offset: true }).optional(),
});

export const restoreVersion = registeredTool("tool/restore-version", {
  inputSchema: restoreVersionInput,
  // An older version goes to their own store as its newest, over the one they work from there: on a
  // turn that read something, a bring-back their own words do not ask for is asked first (SAF20, H3).
  approval: endingApproval<z.infer<typeof restoreVersionInput>>(
    "restore_version",
    ({ file, version }) => ({
      verb: "restore",
      what:
        version === undefined
          ? `an earlier version of ${file}`
          : `version ${String(version)} of ${file}`,
    })
  ),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) {
      return {
        restored: false,
        note: "Versions can only be brought back in a conversation with the person themselves.",
      };
    }
    const now = new Date();
    const versions = await versionsOf(turn.conversationId, now).catch(
      (cause: unknown) => {
        logFailure("restore version", cause);
        return undefined;
      }
    );
    if (versions === undefined) {
      return {
        restored: false,
        note: "Their versions could not be read just now. Say so plainly.",
      };
    }
    const picked = pickVersion(versions, {
      file: input.file,
      version: input.version,
      back: input.back,
      before: input.before === undefined ? undefined : Date.parse(input.before),
    });
    if (picked.outcome === "no_file") {
      return {
        restored: false,
        note: "No file of that name was made for them, or its versions are past keeping. Say so, and ask which file they mean.",
      };
    }
    if (picked.outcome === "which_file") {
      return {
        restored: false,
        files: picked.names,
        note: "More than one file goes by that name. Ask which of these they mean.",
      };
    }
    if (picked.outcome === "which_version") {
      return {
        restored: false,
        versions: picked.of.map((each) => versionLine(each, now.getTime())),
        note: "Their words name no one version. Ask which of these, in a line.",
      };
    }
    const { version } = picked;
    if (version.version === version.of) {
      return {
        restored: false,
        note: `That is the newest version of ${version.name} already. Say so, and ask which earlier one they mean.`,
      };
    }
    const userId = await conversationUserId(db, turn.conversationId);
    if (!userId) {
      return { restored: false, note: "Say it could not be done." };
    }
    const { stack, ctl } = await turnStack(context);
    const read = await readVersion(
      turn.conversationId,
      version.id,
      stack.blob,
      ctl(context.abortSignal),
      now
    ).catch(() => undefined);
    if (!read) {
      return {
        restored: false,
        note: "That version could not be read back whole just now. Say so plainly.",
      };
    }
    const file = {
      name: read.version.name,
      mediaType: read.version.mediaType,
      bytes: read.bytes,
      format: read.version.format,
    };
    const kept = await keepMadeFile({
      stack,
      ctl: ctl(context.abortSignal),
      conversationId: turn.conversationId,
      userId,
      market: turn.market,
      kind: read.version.kind,
      file,
      title: read.version.title,
    });
    const outcome = await sendMadeFile({
      stack,
      ctl: ctl(context.abortSignal),
      conversation: turn.conversation,
      file,
      kept,
      caption: `${read.version.name}: version ${String(read.version.version)}, as it was`,
      idempotencyKey: `${turn.turnKey}:restore:${context.callId}`,
      // Their file back exactly as it was, to their store as it is where one is connected.
      toStore: true,
      asIs: true,
    });
    return landed(outcome)
      ? {
          restored: true,
          version: read.version.version,
          of: read.version.of,
          note: `Version ${String(read.version.version)} of ${read.version.name} has gone to them exactly as it was, as its newest version; the one it replaces is kept too. Say so in a few words.`,
        }
      : {
          restored: false,
          note: "That version could not be sent here. Say so plainly.",
        };
  },
});

export default defineDynamic((context) =>
  turnAttributes(context.session.auth)
    ? resolveModeTools(context, {
        interactive: { restore_version: restoreVersion },
      })
    : null
);
