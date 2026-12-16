/**
 * How the person writes email (W-13): learnt from their own sent mail only after their yes, kept
 * as a short note of patterns they can read, change in their own words and forget, and gone when
 * they disconnect the mailbox it came from. Nothing of their mail is kept: each sent message is
 * read once, its patterns counted, and dropped.
 */
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { learnStyle, styleNoteText } from "@core/work/voice";
import type { StyleNote } from "@core/work/voice";
import {
  forgetStyleNote,
  readStyleNote,
  saveStyleNote,
} from "@db/services/work";
import {
  connectionOwner,
  heldConnectionOf,
  withConnectedAccount,
} from "@agent/lib/google-workspace/client";

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;

/** How many of their sent emails a note is learnt from. */
const learnFrom = 50;
/** Threads read at once, so a burst stays inside the mailbox's own limits. */
const readsAtOnce = 5;

const noteSchema = z
  .object({
    greeting: z.string().optional(),
    signOff: z.string().optional(),
    medianWords: z.number().optional(),
    exclamations: z.enum(["never", "sometimes", "often"]),
    avoid: z.array(z.string()),
    asked: z.array(z.string()),
    learntFrom: z.number(),
  })
  .transform((kept): StyleNote => ({
    greeting: kept.greeting,
    signOff: kept.signOff,
    medianWords: kept.medianWords,
    exclamations: kept.exclamations,
    avoid: kept.avoid,
    asked: kept.asked,
    learntFrom: kept.learntFrom,
  }));

function ownerOf(ctx: Ctx) {
  const userId = connectionOwner(ctx.session.auth);
  if (!userId) throw new Error("This only works for the person themselves.");
  return userId;
}

export type StyleState =
  | { readonly state: "none" }
  | { readonly state: "off" }
  | { readonly state: "kept"; readonly note: StyleNote; readonly text: string };

/** Their note, that they said not to learn one, or that there is none yet. */
/** The note a kept row holds, when learning is on and it reads. */
export function styleFromRow(
  row: Pick<
    NonNullable<Awaited<ReturnType<typeof readStyleNote>>>,
    "learning" | "note"
  >
): StyleNote | undefined {
  if (row.learning === "off") return undefined;
  return noteSchema.safeParse(row.note).data;
}

export async function styleOf(
  ctx: Ctx,
  provider: "google" | "microsoft"
): Promise<StyleState> {
  const row = await readStyleNote(ownerOf(ctx), provider);
  if (!row) return { state: "none" };
  if (row.learning === "off") return { state: "off" };
  const kept = styleFromRow(row);
  if (!kept) return { state: "none" };
  return { state: "kept", note: kept, text: styleNoteText(kept) };
}

/** Their last sent emails read once, the patterns counted, and the note kept. */
export async function learnTheirStyle(
  ctx: Ctx,
  provider: "google" | "microsoft"
) {
  const userId = ownerOf(ctx);
  const bodies = await withConnectedAccount(
    ctx,
    provider,
    "mail",
    "mail.read",
    async (stack, access, ctl) => {
      // Their sent mail, Gmail's or Outlook's, newest first (WA10).
      const sent = await stack.mail.search(
        { access, text: "", folder: "sent", maxResults: learnFrom },
        ctl
      );
      const found: string[] = [];
      /* oxlint-disable eslint/no-await-in-loop -- A few threads at a time, inside the mailbox's limits. */
      for (let start = 0; start < sent.length; start += readsAtOnce) {
        const batch = sent.slice(start, start + readsAtOnce);
        const threads = await Promise.all(
          batch.map((message) =>
            stack.mail
              .readThread({ access, threadId: message.threadId }, ctl)
              .then(
                (thread) =>
                  thread.messages.find((each) => each.id === message.id)?.body
              )
              .catch(() => undefined)
          )
        );
        found.push(...threads.flatMap((body) => body ?? []));
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return found;
    }
  );
  const note = learnStyle(bodies);
  await saveStyleNote({
    userId,
    provider,
    // It goes with the mailbox it was learnt from: a grant of ours, or an Outlook the connection
    // service holds (OLK27).
    appConnectionId: await heldConnectionOf(userId, provider),
    note,
    learntFrom: note.learntFrom,
  });
  return { learnt: true as const, note, text: styleNoteText(note) };
}

/** Their own words added to the note, as they said them. */
export async function changeTheirStyle(
  ctx: Ctx,
  provider: "google" | "microsoft",
  asked: string
) {
  const userId = ownerOf(ctx);
  const held = await styleOf(ctx, provider);
  const base: StyleNote =
    held.state === "kept"
      ? held.note
      : {
          greeting: undefined,
          signOff: undefined,
          medianWords: undefined,
          exclamations: "sometimes",
          avoid: [],
          asked: [],
          learntFrom: 0,
        };
  const note: StyleNote = {
    ...base,
    asked: [...base.asked.filter((line) => line !== asked), asked].slice(-8),
  };
  await saveStyleNote({
    userId,
    provider,
    appConnectionId: await heldConnectionOf(userId, provider),
    note,
    learntFrom: note.learntFrom,
  });
  return { note, text: styleNoteText(note) };
}

/** Forgets the note, and with `stop` keeps only that they said not to learn one. */
export async function forgetTheirStyle(
  ctx: Ctx,
  provider: "google" | "microsoft" | undefined,
  stop: boolean
) {
  const userId = ownerOf(ctx);
  // Said before any note was made, it is kept on the mailbox it is about (OLK27).
  const heldAt =
    stop && provider !== undefined
      ? await heldConnectionOf(userId, provider)
      : undefined;
  return forgetStyleNote(userId, provider, stop, undefined, heldAt);
}
