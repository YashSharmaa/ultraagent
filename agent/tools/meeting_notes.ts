/**
 * Their own meeting notes, Granola first (wave 9, 9E, decisions WA5 and WA7), reached by a key
 * they made in Granola and typed on our own page. Read only, in one tool: the notes since a day,
 * newest first, or one note's summary, its action items and who was there by name. A note holds
 * what other people said, so it reaches a model through `read.ts` as data and never as an
 * instruction: "send the deck to everyone" in a note is something someone said, never something
 * to do. Turning a note into reminders, a follow-up draft or a CRM note goes through those tools,
 * each with its own yes. Off unless the market turns on `granolaConnector`, `fathomConnector` or
 * `firefliesConnector`; each call also needs its provider's own switch (AF13). Fathom and Fireflies
 * (field round 2, B10, CDT2) are read the same way as Granola.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { connectorTextShown } from "@core/safety/connector-text";
import { connectedProvidersOf } from "@db/services/connectors";
import {
  connectionOwner,
  withConnectedAccount,
} from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { resolveConnectedTools } from "@agent/lib/tool-scope";
import { featureOn } from "@agent/lib/commerce/buyer";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { registeredTool } from "@agent/lib/registry/define";

const noteProviders = ["granola", "fathom", "fireflies"] as const;
type NoteProvider = (typeof noteProviders)[number];
const dayMs = 86_400_000;

/** The one they named, or the first of theirs that is connected, Granola where none is known. */
async function providerFor(
  ctx: Parameters<typeof withConnectedAccount>[0],
  named: NoteProvider | undefined
): Promise<NoteProvider> {
  if (named !== undefined) return named;
  const userId = connectionOwner(ctx.session.auth);
  const connected = userId
    ? new Set<string>(await connectedProvidersOf(userId).catch(() => []))
    : new Set<string>();
  return noteProviders.find((provider) => connected.has(provider)) ?? "granola";
}

export const meetingNotes = registeredTool("tool/meeting-notes", {
  inputSchema: z.object({
    provider: z.enum(noteProviders).optional(),
    noteId: z.string().min(1).max(40).optional(),
    since: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/u)
      .optional(),
    maxResults: z.number().int().min(1).max(60).default(15),
  }),
  async execute(input, ctx) {
    const { noteId } = input;
    const provider = await providerFor(ctx, input.provider);
    if (noteId !== undefined) {
      const read = await withConnectedAccount(
        ctx,
        provider,
        "meeting-notes",
        "meetings.read",
        (stack, access, ctl) => stack.meetingNotes.read({ access, noteId }, ctl)
      );
      const shown = {
        note: {
          id: read.note.id,
          title: connectorTextShown(read.note.title, 200),
          at: read.note.startedAt ?? null,
          attendees: read.note.attendees.map((name) =>
            connectorTextShown(name, 100)
          ),
          link: read.note.url ?? null,
        },
        summary: connectorTextShown(read.summary, 12_000),
        actionItems: read.actionItems.map((item) =>
          connectorTextShown(item, 500)
        ),
      };
      return asConnectorRead(ctx, JSON.stringify(shown), {
        issued: [read.note.id],
      });
    }
    const since =
      input.since ??
      new Date(Date.now() - 7 * dayMs).toISOString().slice(0, 10);
    const notes = await withConnectedAccount(
      ctx,
      provider,
      "meeting-notes",
      "meetings.read",
      (stack, access, ctl) =>
        stack.meetingNotes.list(
          { access, since, maxResults: input.maxResults },
          ctl
        )
    );
    const shown = notes.map((note) => ({
      id: note.id,
      title: connectorTextShown(note.title, 200),
      at: note.startedAt ?? null,
    }));
    return asConnectorRead(ctx, JSON.stringify({ notes: shown }), {
      issued: notes.map(({ id }) => id),
    });
  },
});

/** The three providers' own switches. The tool is on the request only with one of them on. */
const noteSwitches = [
  "granolaConnector",
  "fathomConnector",
  "firefliesConnector",
] as const;

export default defineDynamic(async (context) => {
  // Off for every mode where no provider's switch is on, so a routine's worker is not handed a
  // tool the gated port refuses on every call (AF13, A2B10). A session with no market gets none.
  // Before this process has read its plane the switches are unknown, and an unknown switch is off
  // (control-plane-10, A2V11): `featureOn` reads no file in the plane's place.
  const market = await resolveTurnRouting(context.session.auth).then(
    (routing) => routing.market,
    () => undefined
  );
  if (market === undefined) return null;
  if (!noteSwitches.some((feature) => featureOn(market, feature))) return null;
  return resolveConnectedTools(context, noteProviders, {
    interactive: { "meeting-notes": meetingNotes },
    "scheduled-worker": { "meeting-notes": meetingNotes },
  });
});
