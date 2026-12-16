/**
 * An upload link of our own, for a file larger than a chat app hands a bot (decision HX19): a
 * Telegram bot downloads 20 MB at most, and an hour of a call, a phone's video or a year of exports
 * is far more. The link goes to the person and nobody else, opens a page on our own files host, and
 * that page sends the file to us in parts, each straight into their conversation's kept files in
 * the cell's bucket (`agent/lib/media/originals.ts`), where a code job can bring it in whole.
 *
 * Nothing about it needs a table. A link's state lives in the market's store, under a hash of its
 * token, so a bucket listing holds no token and no person. It is good once: the page's first step
 * spends it, and from then on only that page, holding a session secret it was given in the answer
 * and never in an address, can add parts. It runs out if nobody starts it, and an upload left
 * half-done goes with the next sweep.
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { originalLimits, originalFormatOf } from "@core/media/originals";
import { partKey, sealUpload, uploadFolder } from "../../media/originals";
import type { KeptOriginal } from "../../media/originals";

export const uploadLinkLimits = {
  /** Long enough to find the file on a phone or a laptop, and no longer. */
  linkMinutes: 30,
  /** Once started, how long the parts have to arrive. */
  sessionMinutes: 120,
  partBytes: originalLimits.partBytes,
  maxBytes: originalLimits.maxLinkBytes,
} as const;

const maxParts = Math.ceil(
  uploadLinkLimits.maxBytes / uploadLinkLimits.partBytes
);

/** What a token and a session secret look like, so a bad one is turned away with no read. */
const secretPattern = /^[A-Za-z0-9_-]{43}$/u;

const stateSchema = z.object({
  v: z.literal(1),
  conversationId: z.string().min(1),
  folder: z.string().min(1),
  /** Epoch ms: the link runs out at `expiresAt` unless started, and its session at `sessionUntil`. */
  expiresAt: z.number().int(),
  sessionHash: z.string().optional(),
  sessionUntil: z.number().int().optional(),
  /** Set once sealed: the name it was kept under. */
  sealedAs: z.string().optional(),
});
type LinkState = z.infer<typeof stateSchema>;

type Store = Pick<BlobPort, "put" | "get" | "list" | "delete" | "deletePrefix">;

function hashOf(secret: string) {
  return createHash("sha256").update(secret).digest("hex");
}

function stateKey(token: string) {
  return `intake/${hashOf(token).slice(0, 40)}`;
}

async function readState(store: Store, token: string, ctl: Ctl) {
  if (!secretPattern.test(token)) return undefined;
  const bytes = await store.get(stateKey(token), ctl);
  if (bytes === undefined) return undefined;
  try {
    const parsed = stateSchema.safeParse(
      JSON.parse(new TextDecoder().decode(bytes))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function writeState(
  store: Store,
  token: string,
  state: LinkState,
  ctl: Ctl
) {
  await store.put(
    stateKey(token),
    new TextEncoder().encode(JSON.stringify(state)),
    { mediaType: "application/json" },
    ctl
  );
}

/** A link's state is kept a day at most, whatever became of it. */
const stateDays = 1;

/**
 * A new link for one conversation. Its token goes to the person and nowhere else. Links from more
 * than a day ago go at the same time, used or not.
 */
export async function mintUploadLink(
  input: { readonly conversationId: string; readonly now?: number },
  store: Store,
  ctl: Ctl
) {
  const token = randomBytes(32).toString("base64url");
  const now = input.now ?? Date.now();
  const old = (await store.list("intake", ctl)).filter(
    (entry) => entry.modifiedAt < now - stateDays * 86_400_000
  );
  await Promise.all(old.map((entry) => store.delete(entry.key, ctl)));
  await writeState(
    store,
    token,
    {
      v: 1,
      conversationId: input.conversationId,
      folder: uploadFolder(input.conversationId),
      expiresAt: now + uploadLinkLimits.linkMinutes * 60_000,
    },
    ctl
  );
  return { token, minutes: uploadLinkLimits.linkMinutes };
}

/**
 * A deletion reaches their links too (HX67): a link's state names its conversation for up to a
 * day, used or not, so every one of theirs goes. How many went. The parts already sent are in
 * their kept originals, which go with the conversation's own prefix.
 */
export async function forgetUploadLinksOf(
  conversationIds: readonly string[],
  store: Store,
  ctl: Ctl
) {
  if (conversationIds.length === 0) return 0;
  const theirs = new Set(conversationIds);
  const entries = await store.list("intake", ctl);
  const gone = await Promise.all(
    entries.map(async (entry) => {
      const bytes = await store.get(entry.key, ctl);
      if (bytes === undefined) return 0;
      let state: LinkState | undefined;
      try {
        state = stateSchema.safeParse(
          JSON.parse(new TextDecoder().decode(bytes))
        ).data;
      } catch {
        state = undefined;
      }
      if (state === undefined || !theirs.has(state.conversationId)) return 0;
      await store.delete(entry.key, ctl);
      return 1;
    })
  );
  return gone.reduce<number>((sum, count) => sum + count, 0);
}

/** Whether a link can still be started: for the page, which spends nothing by being opened. */
export async function linkIsOpen(
  store: Store,
  token: string,
  ctl: Ctl,
  now = Date.now()
) {
  const state = await readState(store, token, ctl);
  return (
    state !== undefined &&
    state.sessionHash === undefined &&
    state.expiresAt > now
  );
}

/**
 * Spends a link: the first start gets the session secret the parts are sent with, and every later
 * one gets nothing.
 */
export async function startUpload(
  store: Store,
  token: string,
  ctl: Ctl,
  now = Date.now()
) {
  const state = await readState(store, token, ctl);
  if (!state || state.sessionHash !== undefined || state.expiresAt <= now)
    return undefined;
  const session = randomBytes(32).toString("base64url");
  await writeState(
    store,
    token,
    {
      ...state,
      sessionHash: hashOf(session),
      sessionUntil: now + uploadLinkLimits.sessionMinutes * 60_000,
    },
    ctl
  );
  return {
    session,
    partBytes: uploadLinkLimits.partBytes,
    maxBytes: uploadLinkLimits.maxBytes,
  };
}

/** The link's state, only for the session that started it, while it runs and before it is sealed. */
async function sessionState(
  store: Store,
  token: string,
  session: string,
  ctl: Ctl,
  now: number
) {
  if (!secretPattern.test(session)) return undefined;
  const state = await readState(store, token, ctl);
  if (
    !state ||
    state.sessionHash !== hashOf(session) ||
    (state.sessionUntil ?? 0) <= now ||
    state.sealedAs !== undefined
  ) {
    return undefined;
  }
  return state;
}

export type PartOutcome = "kept" | "refused" | "too_big";

/** One part, in its place. A part sent again replaces itself, so a retry is safe. */
export async function putUploadPart(
  store: Store,
  input: {
    readonly token: string;
    readonly session: string;
    readonly index: number;
    readonly bytes: Uint8Array;
  },
  ctl: Ctl,
  now = Date.now()
): Promise<PartOutcome> {
  const state = await sessionState(store, input.token, input.session, ctl, now);
  if (
    !state ||
    !Number.isInteger(input.index) ||
    input.index < 0 ||
    input.index >= maxParts
  ) {
    return "refused";
  }
  if (input.bytes.byteLength > uploadLinkLimits.partBytes) return "too_big";
  await store.put(partKey(state.folder, input.index), input.bytes, {}, ctl);
  return "kept";
}

/**
 * The end of an upload: its parts hashed in order into one kept file of theirs, named by that hash,
 * or undefined when any part is missing or the sizes do not add up. The link is sealed either way
 * it ends well, and cannot add to that file again.
 */
export async function finishUpload(
  store: Store,
  input: {
    readonly token: string;
    readonly session: string;
    readonly parts: number;
    readonly bytes: number;
    /** The extension the file had on their device: only to tell office files apart. */
    readonly extension?: string | undefined;
  },
  ctl: Ctl,
  now = Date.now()
): Promise<KeptOriginal | undefined> {
  const state = await sessionState(store, input.token, input.session, ctl, now);
  if (
    !state ||
    !Number.isInteger(input.parts) ||
    input.parts < 1 ||
    input.parts > maxParts ||
    input.bytes < 1 ||
    input.bytes > uploadLinkLimits.maxBytes
  ) {
    return undefined;
  }
  const kept = await sealUpload(
    {
      folder: state.folder,
      parts: input.parts,
      bytes: input.bytes,
      formatOf: (head) =>
        originalFormatOf(head, {
          name:
            input.extension !== undefined &&
            /^[a-z0-9]{1,8}$/u.test(input.extension)
              ? `file.${input.extension}`
              : undefined,
        }),
    },
    store,
    ctl,
    now
  );
  if (kept === undefined) return undefined;
  await writeState(store, input.token, { ...state, sealedAs: kept.name }, ctl);
  return kept;
}
