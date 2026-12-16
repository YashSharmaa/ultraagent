/**
 * A stand-in for the messaging channel, doing with a person's files exactly what its
 * call sites are meant to: normalize, stage, send with context, release when the turn
 * settles, and hand bytes over through `fetchFile`. It writes what it sees to a file,
 * because the code handling a turn's events can run on either replica.
 */
import { appendFileSync } from "node:fs";
import { defineChannel, POST } from "eve/channels";
import type { EveSourceSinks } from "eve/channels";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import {
  inboundFileFrom,
  messageTextFor,
  prepareInboundMedia,
} from "@core/media/inbound";
import { prepareVideoLinks } from "@core/media/links";
import { turnNoteWords } from "@core/turn/context";
import {
  recordSessionWords,
  sessionParagraphDigests,
} from "@agent/lib/registry/session-ledger-port";
import {
  fetchUpload,
  releaseUploads,
  stageUploads,
} from "@agent/lib/media/uploads";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";

const market = "dev";

/**
 * The turn's notes as eve takes them, each paragraph on the ledger first, as the door's turn puts
 * them. As the door's own person's turn does (`onTheirLedger` in agent/lib/registry/eve-words.ts,
 * PRG257), a ledger that cannot write is logged and never keeps their words from them: this
 * stand-in's thread names no conversation row (`session_words.conversation_id` is one's uuid), so
 * the write is refused here every time, and the gate counts those words as the door's would be.
 */
async function contextOf(
  notes: Parameters<typeof turnNoteWords>[0],
  conversationId: string
) {
  const words = turnNoteWords(notes);
  await recordSessionWords({
    conversationId,
    digests: words.flatMap((each) => sessionParagraphDigests(each)),
  }).catch((cause: unknown) => {
    logFailure("session ledger", cause);
  });
  return z
    .custom<NonNullable<Parameters<EveSourceSinks["send"]>[1]["context"]>>()
    .parse(words);
}

const fileSchema = z.object({
  kind: z.enum(["image", "video", "document", "audio", "voice"]),
  name: z.string().optional(),
  mediaType: z.string().optional(),
  base64: z.string(),
});

const messageSchema = z.object({
  text: z.string(),
  turn: z.string().min(1),
  inline: z.boolean().default(false),
  files: z.array(fileSchema).default([]),
});

function note(event: Record<string, string | number | boolean>) {
  const path = readEnvironmentVariable("MEDIA_TEST_EVENTS");
  if (path) appendFileSync(path, `${JSON.stringify(event)}\n`);
}

export default defineChannel({
  fetchFile: fetchUpload,
  turnPolicy: "steer",
  routes: [
    POST("/media-test/:thread", async (request, { from, params }) => {
      const receivedAt = Date.now();
      const thread = params.thread ?? "";
      const message = messageSchema.parse(await request.json());
      const stack = productionComposition.stackFor(market, {
        asDeployment: true,
      });
      const ctl = {
        market,
        signal: new AbortController().signal,
        correlationHash: "feedfacefeedface",
      };
      // What a channel's stored attachment and its fetched bytes come to.
      const files = message.files.map((file) =>
        inboundFileFrom(
          {
            kind: file.kind,
            mediaType: file.mediaType ?? "application/octet-stream",
            reference: "in-this-request",
            name: file.name,
          },
          {
            bytes: new Uint8Array(Buffer.from(file.base64, "base64")),
            mediaType: file.mediaType ?? "application/octet-stream",
          }
        )
      );
      // The dev market's own switches, as a turn reads them (decisions AC3 and AC4).
      const { plane } = await productionComposition.source.effective();
      const features = ownEntry(plane.markets, market)?.features ?? {};
      const hints = {
        video: features.videoUnderstanding === true,
        links: features.videoLinks === true,
      };
      const attached = await prepareInboundMedia(files, stack, ctl, hints);
      const linked = await prepareVideoLinks(message.text, stack, ctl, hints);
      const prepared = {
        ...attached,
        files: [...attached.files, ...linked.files],
        context: [...attached.context, ...linked.context],
        notes: [...attached.notes, ...linked.notes],
        untrusted: attached.untrusted || linked.untrusted,
      };
      const preparedAt = Date.now();
      const staged = message.inline
        ? {
            parts: prepared.files.map((file) => ({
              type: "file" as const,
              data: file.bytes,
              mediaType: file.mediaType,
              filename: file.filename,
            })),
            notes: [],
          }
        : await stageUploads(
            prepared.files,
            { conversationId: thread, turnKey: message.turn },
            stack.blob,
            ctl
          );
      const conversation = {
        channel: "simulator" as const,
        conversationId: thread,
      };
      // The person's words and files, as this stand-in for the messaging channel's sender takes
      // them: it hands eve inline bytes the real sender never does, so it calls eve's own sink as
      // the registry's door does, and checks nothing (registry batch 7b, PRG234; PRG265).
      // SAFETY: eve's own route handle, whose `send` the patch hides from every module but the door;
      // this stand-in calls it by the door's own signature for it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- A test's stand-in for the door's person's turn.
      const source = from(thread) as unknown as EveSourceSinks;
      const parts = z.custom<Parameters<EveSourceSinks["send"]>[0]>().parse([
        {
          type: "text" as const,
          text: messageTextFor(message.text, prepared),
        },
        ...staged.parts,
      ]);
      const session = await source.send(parts, {
        auth: messagingAuth({
          userId: "media-test-person",
          channel: "simulator",
          conversationId: thread,
          conversation,
          market,
          route: "chat",
          turnKey: message.turn,
          inboundId: 1n,
          subjectHash: ctl.correlationHash,
        }),
        idempotencyKey: message.turn,
        title: "Media test",
        // The media pipeline's pending notes, as the turn's sender hands them on (PRG163), on the
        // ledger for its conversation first as the sender puts them (PRG257).
        context: await contextOf([...prepared.notes, ...staged.notes], thread),
      });
      note({
        type: "accepted",
        turn: message.turn,
        receivedAt,
        preparedAt,
        sentAt: Date.now(),
      });
      return Response.json({
        sessionId: session.sessionId,
        receivedAt,
        prepareMs: preparedAt - receivedAt,
        context: prepared.context,
        problems: prepared.problems,
        spoken: prepared.spoken ?? null,
        untrusted: prepared.untrusted,
        cardDataRemoved: prepared.cardDataRemoved,
        // A slice of what was delivered, so a scan can look for these exact bytes.
        fileSlices: prepared.files.map((file) =>
          Buffer.from(
            file.bytes.subarray(
              file.bytes.length >> 1,
              (file.bytes.length >> 1) + 64
            )
          ).toString("base64")
        ),
        delivered: prepared.files.map((file) => ({
          mediaType: file.mediaType,
          bytes: file.bytes.length,
          filename: file.filename,
        })),
      });
    }),
    POST("/media-test-end/:thread", async (_request, { from, params }) => {
      await from(params.thread ?? "").end({ reason: "The test is over." });
      return new Response(null, { status: 204 });
    }),
  ],
  events: {
    "model.started"(_event, ctx) {
      const turn = turnAttributes(ctx.session.auth);
      if (turn) note({ type: "model", turn: turn.turnKey, at: Date.now() });
    },
    "content.delta"(event, ctx) {
      if (event.data.kind !== "text") return;
      const turn = turnAttributes(ctx.session.auth);
      if (turn)
        note({ type: "first-text", turn: turn.turnKey, at: Date.now() });
    },
    "content.completed"(event, ctx) {
      const { kind, value } = event.data;
      const text = z.string().safeParse(value);
      const turn = turnAttributes(ctx.session.auth);
      if (kind !== "text" || !text.success || !turn) return;
      note({
        type: "reply",
        turn: turn.turnKey,
        at: Date.now(),
        text: text.data,
      });
    },
    async "turn.settled"(event, ctx) {
      const turn = turnAttributes(ctx.session.auth);
      if (!turn) return;
      await releaseUploads({
        conversationId: turn.conversationId,
        turnKey: turn.turnKey,
        market: turn.market,
      });
      note({
        type: "settled",
        turn: turn.turnKey,
        at: Date.now(),
        outcome: event.data.outcome,
      });
    },
  },
});
