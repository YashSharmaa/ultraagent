/**
 * How a finished file gets from the pipeline to the framework without its bytes passing
 * through the framework's database. Sent inline, a photo sits in plaintext in a world
 * row until the session ends, and a messaging session can stay open for a very long time.
 * So the message carries a link, the bytes wait in the blob store, and the channel hands
 * them over when the framework stages them into the session's sandbox.
 *
 * A link is only good for the conversation it was made in, whoever comes asking.
 */
import { randomUUID } from "node:crypto";
import { attachmentError } from "eve/channels";
import type { defineChannel } from "eve/channels";
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import { pendingFromMedia } from "@core/control-plane/registry/pending";
import type { PendingNote } from "@core/control-plane/registry/pending";
import { isBlobKey } from "@core/ports/blob";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import type { DeliverableFile } from "@core/media/inbound";
import { undeliveredNote } from "@core/media/notes";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { subjectHash } from "@shared/identity/subject-hash";

const uploadScheme = "media-upload:";

/** Older than this at a session's end, an upload's turn is over one way or another. */
const staleUploadMs = 10 * 60 * 1000;

function conversationPrefix(conversationId: string) {
  return `uploads/${subjectHash("upload", conversationId)}`;
}

/** Everything staged for one conversation, for a deletion that has to find it. */
export const uploadPrefixOf = conversationPrefix;

function turnPrefix(conversationId: string, turnKey: string) {
  return `${conversationPrefix(conversationId)}/${subjectHash("upload-turn", turnKey)}`;
}

type SessionAuth = SessionContext["session"]["auth"];
type FetchFile = NonNullable<Parameters<typeof defineChannel>[0]["fetchFile"]>;

export interface StagedUploads {
  /** File parts for `from(address).send()`, after the message's text. */
  readonly parts: readonly {
    readonly type: "file";
    readonly data: URL;
    readonly mediaType: string;
    readonly filename: string;
  }[];
  /**
   * A note for each file the store would not take. They go in the turn's context, as the media
   * pipeline's pending notes (registry batch 5, decision PRG163).
   */
  readonly notes: readonly PendingNote[];
}

/**
 * Puts each file where the channel can find it, on any replica. A store that is down
 * costs that one file, with the model told so. It does not cost the turn.
 */
export async function stageUploads(
  files: readonly DeliverableFile[],
  turn: { readonly conversationId: string; readonly turnKey: string },
  store: Pick<BlobPort, "put">,
  ctl: Ctl
): Promise<StagedUploads> {
  const prefix = turnPrefix(turn.conversationId, turn.turnKey);
  const outcomes = await Promise.all(
    files.map(async (file) => {
      const key = `${prefix}/${randomUUID().replaceAll("-", "")}`;
      try {
        await store.put(key, file.bytes, { mediaType: file.mediaType }, ctl);
        return {
          part: {
            type: "file" as const,
            data: new URL(`${uploadScheme}${key}`),
            mediaType: file.mediaType,
            filename: file.filename,
          },
        };
      } catch (cause) {
        logFailure("attachment upload", cause);
        return {
          note: undeliveredNote({
            what: "a file",
            reason: "It could not be stored on our side just now.",
            ask: "ask them to send it again",
          }),
        };
      }
    })
  );
  return {
    parts: outcomes.flatMap((outcome) => (outcome.part ? [outcome.part] : [])),
    notes: outcomes.flatMap((outcome) =>
      outcome.note ? [pendingFromMedia(outcome.note)] : []
    ),
  };
}

/**
 * The channel's `fetchFile`. Returning null leaves a URL for the framework to fetch
 * itself, which it only does for public addresses, and nothing here sends it any.
 */
export const fetchUpload: FetchFile = async (url, context) => {
  if (!url.startsWith(uploadScheme)) return null;
  const key = url.slice(uploadScheme.length);
  const turn = context ? turnAttributes(context.session.auth) : undefined;
  if (
    turn === undefined ||
    !isBlobKey(key) ||
    !key.startsWith(`${conversationPrefix(turn.conversationId)}/`)
  ) {
    throw attachmentError("This file belongs to another conversation.");
  }
  const bytes = await productionComposition
    .stackFor(turn.market, { asDeployment: true })
    .blob.get(key, {
      market: turn.market,
      signal: new AbortController().signal,
    })
    .catch((cause: unknown) => {
      throw attachmentError("It could not be read back from our store.", {
        cause,
      });
    });
  if (bytes === undefined) {
    throw attachmentError(
      "It is no longer available. Ask them to send it again."
    );
  }
  return { bytes: Buffer.from(bytes) };
};

/**
 * For the channel's `turn.settled`. By then the framework has its own copy in the
 * session's sandbox, so this one has done its job. Never throws and never holds a turn up.
 */
export function releaseUploads(turn: {
  readonly conversationId: string;
  readonly turnKey: string;
  readonly market: string;
}) {
  return productionComposition
    .stackFor(turn.market, { asDeployment: true })
    .blob.deletePrefix(turnPrefix(turn.conversationId, turn.turnKey), {
      market: turn.market,
      signal: new AbortController().signal,
    })
    .catch((cause: unknown) => {
      logFailure("attachment release", cause);
    });
}

/**
 * What a crash left behind in this conversation, once its session ends. A fresh upload
 * can belong to a message already on its way into the next session, so only old ones go.
 */
export async function sessionEndUploadSweep(
  auth: SessionAuth,
  market: string,
  signal: AbortSignal | undefined
) {
  const turn = turnAttributes(auth);
  if (turn === undefined) return;
  const store = productionComposition.stackFor(market, {
    asDeployment: true,
  }).blob;
  const ctl: Ctl = {
    market,
    signal: signal ?? new AbortController().signal,
  };
  const cutoff = Date.now() - staleUploadMs;
  const entries = await store.list(
    conversationPrefix(turn.conversationId),
    ctl
  );
  await Promise.all(
    entries
      .filter((entry) => entry.modifiedAt < cutoff)
      .map((entry) => store.delete(entry.key, ctl))
  );
}
