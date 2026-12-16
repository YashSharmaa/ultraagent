/**
 * Where a file made for someone goes: its bytes in the market's blob store under a name that says
 * nobody's name, a row saying whose it is and when it goes, a link only they are sent, and the file
 * itself through the channel, with that link instead where the channel cannot carry it.
 *
 * Everything made here is gone in `madeFileDays`, bytes and row, and goes sooner with its
 * conversation, by the same erasure that takes their messages (`agent/lib/rights/erasure.ts`).
 */
import { randomUUID } from "node:crypto";
import { productionComposition } from "@compose/production";
import { madeByLine } from "@core/brand/mark";
import {
  pageOneSvg,
  thumbnailKindOf,
  thumbnailSide,
  topRowsSvg,
} from "@core/documents/thumbnail";
import type { ControlPlane } from "@core/control-plane/types";
import type {
  AlbumOutcome,
  ChannelPort,
  ConversationRef,
  FileLink,
  OutFile,
  Outcome,
  SendFileOptions,
} from "@core/ports/channel";
import { channelMedia, oneReply } from "@config/settings";
import { fitForChannel } from "@core/media/channel-form";
import { PortUnsupportedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { RenderedDocument } from "@core/ports/document";
import { db } from "@db";
import type { MadePageFacts } from "@db/schema/files";
import {
  beginMadeFileSend,
  copiesOfMadeFiles,
  createMadeFile,
  madePicturesOf,
  markMadeFileSent,
  settleMadeFileSend,
} from "@db/services/files";
import type {
  MadeFileCopy,
  MadeFileRow,
  MadeFileSend,
} from "@db/services/files";
import { filesOrigin, publicFilesOrigin } from "@shared/environment/origin";
import { subjectHash } from "@shared/identity/subject-hash";
import { fillName } from "@core/turn/entry";
import { keepOfferFor } from "../errands/offers";
import { storePeriods } from "@core/rights/store-periods";
import {
  captionClosedBy,
  noteOwnMessage,
  oneReplyIn,
} from "../messaging/one-reply";
import { logFailure } from "../messaging/trace";
import { madeFileCaption, numberLocaleOf, titleFromName } from "./caption";
import { claimOffer, destinationOf, storeMadeFile } from "./stores";
import type { StoredCopy } from "./stores";

/** How long anything made here is kept, and the longest a link to it can last (PT13). */
export const madeFileDays = storePeriods.madeFileDays;
/** A link sent in place of a file a channel could not carry. */
const fileLinkHours = storePeriods.madeFileLinkHours;
const dayMs = 86_400_000;

/** Everything made for one conversation, for a deletion that has to find it. */
export function madePrefixOf(conversationId: string) {
  return `made/${subjectHash("made", conversationId)}`;
}

/** Where a made file opens on this deployment's own address, as the page itself links it. */
export function madeFileUrl(token: string) {
  return `${filesOrigin()}/files/${token}`;
}

/**
 * The same, for a chat: only where a phone can open it (decision LK1). Undefined on a development
 * run with no tunnel, where the caller sends the page as pictures or the file as itself instead.
 */
export function madeFileLink(token: string) {
  // A host of its own for made things when the deployment has one (RH3), as the page links it.
  const origin = publicFilesOrigin();
  return origin === undefined ? undefined : `${origin}/files/${token}`;
}

type Stack = ReturnType<typeof productionComposition.stackFor>;

/**
 * The line a file carries where its format has a footer: the market's own mark, or ours, always
 * with our name in it (decision VS3).
 */
export function fileLabel(plane: ControlPlane, market: string) {
  return madeByLine(plane, market);
}

export interface KeptFile {
  readonly row: MadeFileRow;
  /** Where it can be opened, for as long as its link lasts. Empty where no phone could (LK1). */
  readonly url: string;
}

/**
 * Stores the bytes and writes the row. A store that is down costs the link, not the file: the
 * caller can still send it, and nothing about it is kept.
 */
export async function keepMadeFile(input: {
  readonly stack: Pick<Stack, "blob">;
  readonly ctl: Ctl;
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  readonly taskId?: string | undefined;
  readonly kind: MadeFileRow["kind"];
  readonly file: Pick<RenderedDocument, "name" | "mediaType" | "bytes"> & {
    readonly format: string;
  };
  readonly title: string;
  readonly page?: MadePageFacts | undefined;
  /** A page is read where it lives, so its link lasts as long as it does. */
  readonly linkHours?: number | undefined;
  /** Kept for less than `madeFileDays` where a market says so (a hosted page, HP3). Never more. */
  readonly keepDays?: number | undefined;
  /**
   * No link of its own: a page made in a group opens only by its share copy, so nothing the room
   * can reach holds the owner's controls (decision PR7, GAP-25).
   */
  readonly noLink?: boolean | undefined;
}): Promise<KeptFile | undefined> {
  const id = randomUUID();
  const blobKey = `${madePrefixOf(input.conversationId)}/${id.replaceAll("-", "")}`;
  const now = Date.now();
  try {
    await input.stack.blob.put(
      blobKey,
      input.file.bytes,
      { mediaType: input.file.mediaType },
      input.ctl
    );
    const days = Math.min(input.keepDays ?? madeFileDays, madeFileDays);
    const hours = Math.min(input.linkHours ?? fileLinkHours, days * 24);
    const { row, token } = await createMadeFile(db, {
      id,
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      taskId: input.taskId,
      kind: input.kind,
      format: input.file.format,
      title: input.title,
      name: input.file.name,
      mediaType: input.file.mediaType,
      bytes: input.file.bytes.byteLength,
      blobKey,
      page: input.page,
      expiresAt: new Date(now + days * dayMs),
      linkUntil:
        input.noLink === true ? undefined : new Date(now + hours * 3_600_000),
    });
    return {
      row,
      url: token === undefined ? "" : (madeFileLink(token) ?? ""),
    };
  } catch (cause) {
    logFailure("made file", cause);
    // Whatever landed in the store goes with the next retention run, or now.
    await input.stack.blob.delete(blobKey, input.ctl).catch(() => undefined);
    return undefined;
  }
}

/** Telegram's own limit on a document's thumbnail. */
const thumbnailBytes = 200 * 1024;

/**
 * A made file's own words, as the media port takes them out: page one of a PDF, or a workbook's
 * rows. Read once, for its thumbnail and its caption. Undefined for any other kind, or where they
 * could not be read, which costs only those two.
 */
async function wordsOfFile(
  stack: Stack,
  ctl: Ctl,
  file: Pick<RenderedDocument, "mediaType" | "bytes">
) {
  const kind = thumbnailKindOf(file.mediaType);
  if (kind === undefined) return undefined;
  try {
    return kind === "page"
      ? (
          await stack.media.checkPdf(
            { bytes: file.bytes, maxMs: 3000, maxTextChars: 3000 },
            ctl
          )
        ).text
      : (
          await stack.media.extractText(
            {
              bytes: file.bytes,
              format: "zip",
              maxChars: 3000,
              maxInflatedBytes: 4_000_000,
              maxMs: 3000,
            },
            ctl
          )
        ).text;
  } catch (cause) {
    logFailure("made file words", cause);
    return undefined;
  }
}

/**
 * A picture of what a made file holds, for a channel that shows one beside a document (GAP-50):
 * page one of a PDF, or the top rows of a workbook, drawn from its own words. Anything that goes
 * wrong costs only the picture, and the file goes as it would have.
 */
async function thumbnailOf(
  stack: Stack,
  ctl: Ctl,
  conversation: ConversationRef,
  file: Pick<RenderedDocument, "mediaType">,
  text: string | undefined
): Promise<OutFile | undefined> {
  const kind = thumbnailKindOf(file.mediaType);
  if (kind === undefined || text === undefined) return undefined;
  try {
    const capabilities = await stack.channel.capabilities(conversation, ctl);
    if (capabilities.thumbnail !== "native") return undefined;
    const image = await stack.media.rasterizeSvg(
      {
        svg: kind === "page" ? pageOneSvg(text) : topRowsSvg(text),
        maxMs: 3000,
        format: "jpeg",
        maxSide: thumbnailSide,
      },
      ctl
    );
    return image.mediaType === "image/jpeg" &&
      image.bytes.byteLength <= thumbnailBytes
      ? { name: "thumbnail.jpg", mediaType: "image/jpeg", bytes: image.bytes }
      : undefined;
  } catch (cause) {
    logFailure("made file thumbnail", cause);
    return undefined;
  }
}

/**
 * The one offer to keep files in their Drive, in the copy where the copy has it (DFO4). It names
 * the store (OWN8): Google Drive, the only store offered, and only to someone Google holds the
 * mail or files of (`destinationOf`).
 */
async function storeOfferLine() {
  const { plane } = await productionComposition.source.effective();
  // Read by name: the line lands in the copy with this round's integration, and until it does
  // no offer is made, rather than words nobody reviewed.
  const words: Readonly<Record<string, string | undefined>> = plane.copy.files;
  const line = words.storeOffer?.trim() ?? "";
  return line === ""
    ? undefined
    : fillName(plane, line.replaceAll("{{store}}", googleStore));
}

/** The one store a made file is offered to in Step 1 (OWN8): Google's. */
const googleStore = "Google Drive";

/**
 * A made file in their own store, as its link alone (field round 2, DFO1): read back, made there,
 * read back from there, and only then the link. Undefined where it goes to the phone instead, with
 * whether this is the one time to offer their store.
 */
async function sendToStore(input: Parameters<typeof sendMadeFile>[0]) {
  const { kept } = input;
  if (!input.toStore || kept === undefined) return undefined;
  const destination = await destinationOf(
    kept.row.userId,
    input.stack,
    input.ctl
  ).catch((cause: unknown) => {
    logFailure("made file destination", cause);
    return undefined;
  });
  if (destination === undefined) return undefined;
  if (destination.to === "phone") {
    if (!destination.offer) return undefined;
    // The words first: with none, the offer is not spent on a message that cannot carry it. It is
    // claimed only where it will be said (OF3).
    const offer = await storeOfferLine().catch(() => undefined);
    return offer === undefined ? undefined : { offer };
  }
  const stored = await storeMadeFile({
    stack: input.stack,
    ctl: input.ctl,
    userId: kept.row.userId,
    destination,
    file: { ...input.file, format: kept.row.format },
    title: kept.row.title,
    asIs: input.asIs,
  });
  if (stored === undefined) return undefined;
  const [outcome] = await input.stack.channel.say(
    input.conversation,
    [
      {
        text: linkedBefore(
          input.caption ?? kept.row.title,
          stored.url,
          input.closing
        ),
      },
    ],
    { idempotencyKey: `${input.idempotencyKey}:stored` },
    input.ctl
  );
  return {
    outcome: outcome ?? { mode: "skipped" as const, reason: "empty" },
    stored,
  };
}

/** The most letters of a filed document's title on its button (RLN2). */
const filedLabelChars = 60;

/**
 * A job's made document filed in their own store before the words that answer go, so its link
 * rides on those words as a button and no message of its own follows them (RLN2): the live
 * comparison of 2026-12-10 sent its answer, then "Notion vs Coda one-page PDF" and its link as a
 * second message. Its send is noted under the words' own key before it leaves (FGT13) and left
 * open with their store's file on it: the words are an owed message, so a forget settles it by the
 * ids they went as. A copy already filed for it (an earlier try whose words did not land) gives its
 * link again, never a second file. Undefined where it goes to their phone, or where the note, the
 * read or the store fails: it then follows the words as before.
 */
export async function fileToStoreFirst(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly row: MadeFileRow;
  /** The key the words go under, which carry its link. */
  readonly wordsKey: string;
}): Promise<
  | {
      readonly label: string;
      readonly url: string;
      /** The store it went to, as its copy names it ("google"), where known. */
      readonly provider?: string | undefined;
    }
  | undefined
> {
  const { row, stack, ctl } = input;
  const title = row.title.trim() === "" ? titleFromName(row.name) : row.title;
  const label =
    title.length > filedLabelChars
      ? `${title.slice(0, filedLabelChars - 1).trimEnd()}…`
      : title;
  const filed = (await copiesOfMadeFiles(db, [row.id])).find(
    (copy) => copy.kind === "store" && copy.endedAt === null && copy.url
  );
  if (filed?.url) {
    return { label, url: filed.url, provider: filed.provider ?? undefined };
  }
  const destination = await destinationOf(row.userId, stack, ctl);
  if (destination.to !== "store") return undefined;
  const send = {
    madeFileIds: [row.id],
    conversationId: row.conversationId,
    key: input.wordsKey,
  };
  if (!(await beginCopies(send))) return undefined;
  const bytes = await stack.blob.get(row.blobKey, ctl);
  const stored = !bytes
    ? undefined
    : await storeMadeFile({
        stack,
        ctl,
        userId: row.userId,
        destination,
        file: {
          name: row.name,
          mediaType: row.mediaType,
          bytes,
          format: row.format,
        },
        title: row.title,
      });
  if (stored === undefined) {
    // Nothing went: the send is settled as having put out nothing.
    await settleCopies(send, []);
    return undefined;
  }
  await settleMadeFileSend(
    db,
    send,
    [
      {
        kind: "store",
        ref: stored.fileId,
        provider: stored.provider,
        url: stored.url,
      },
    ],
    { open: true }
  ).catch((cause: unknown) => {
    logFailure("made file copies", cause);
  });
  return { label, url: stored.url, provider: stored.provider };
}

/**
 * The file itself, through the channel, with its link for a channel that cannot carry it. With
 * `toStore`, a file their connected store can take goes there and only its link is sent (DFO1).
 */
async function sendMadeFileOnce(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly conversation: ConversationRef;
  readonly file: Pick<RenderedDocument, "name" | "mediaType" | "bytes">;
  readonly kept: KeptFile | undefined;
  readonly caption?: string | undefined;
  /** Where a picture's thing opens: a button each, or the bare address after it (CD5). */
  readonly links?: readonly FileLink[] | undefined;
  /** Buttons under it after its links: the words' own, where the file carries them (CBK3). */
  readonly buttons?: SendFileOptions["buttons"];
  readonly idempotencyKey: string;
  /**
   * To their own store when one is connected and can take it, as its link alone (DFO1): a file
   * they asked for, a result's report, a picture, a filled form or an edited copy (F2Y7a). An
   * Office file is made as the store's own kind; a PDF or a picture goes as it is. Every caller
   * says which, so no file they asked for reaches the phone because a caller left it out (R3Y2).
   */
  readonly toStore: boolean;
  /** With `toStore`: kept exactly as it is, never converted, as an edited copy of theirs is. */
  readonly asIs?: boolean | undefined;
  /**
   * The answer's words this file carries at the head of its caption (OF1): a job's hand-back, so
   * the words and the file are one message. What the file holds follows them where it fits.
   */
  readonly lead?: string | undefined;
  /**
   * What ends the caption after the words and what the file holds, with what it joins by, never
   * cut and never dropped: the AI notice and a page's kept link (CBK16). Only with `lead`.
   */
  readonly closing?: string | undefined;
  /**
   * The turn a tool sends this file in, as that turn's answer: once it lands it is the turn's one
   * message, and the model's closing words after it go only where they ask (MG4).
   */
  readonly answers?:
    | { readonly turnKey: string; readonly tool: string }
    | undefined;
  /**
   * How it arrives on a phone, where the channel has that form (MCH1): a looping clip, a track with
   * its title, a round video or a sticker. Left out, the channel picks from the bytes.
   */
  readonly delivery?:
    | Pick<
        SendFileOptions,
        | "as"
        | "title"
        | "performer"
        | "width"
        | "height"
        | "durationSeconds"
        | "replyTo"
      >
    | undefined;
}): Promise<Outcome & { readonly stored?: StoredCopy | undefined }> {
  // A document's words are read once, for its thumbnail and for a caption where none was given.
  const words = await wordsOfFile(input.stack, input.ctl, input.file);
  const given = input.caption?.trim() ?? "";
  const document =
    input.kept?.row.kind === "document" ||
    thumbnailKindOf(input.file.mediaType) !== undefined;
  // Never an empty caption under a document (QA1): what it holds and its sums, in its own words.
  const described =
    given !== "" || !document
      ? input
      : {
          ...input,
          caption: madeFileCaption({
            title: input.kept?.row.title ?? titleFromName(input.file.name),
            kind: thumbnailKindOf(input.file.mediaType),
            text: words,
            locale: numberLocaleOf(input.kept?.row.market),
          }),
        };
  const captioned = {
    ...described,
    caption: ledBy(input.lead, described, input.closing),
  };
  // The send notes itself on the thing before anything goes (FGT13): a copy that leaves with no
  // note of it could never be followed by a forget, so where the note cannot be written nothing
  // goes, and the caller says it could not be sent.
  const send =
    input.kept === undefined
      ? undefined
      : {
          madeFileIds: [input.kept.row.id],
          conversationId: input.kept.row.conversationId,
          key: input.idempotencyKey,
        };
  if (send !== undefined && !(await beginCopies(send))) {
    return { mode: "skipped", reason: "unrecorded" };
  }
  const toStore = await sendToStore(captioned);
  if (toStore?.stored !== undefined) {
    if (send !== undefined) {
      // The file our app made in their store, and the line that gave them its link (FGT8).
      const { stored } = toStore;
      await settleOutcome(send, toStore.outcome, [
        {
          kind: "store",
          ref: stored.fileId,
          provider: stored.provider,
          url: stored.url,
        },
      ]);
    }
    if (input.kept && landed(toStore.outcome)) {
      await markMadeFileSent(db, input.kept.row.id, new Date()).catch(
        (cause: unknown) => {
          logFailure("made file sent", cause);
        }
      );
    }
    return { ...toStore.outcome, stored: toStore.stored };
  }
  const offer = toStore?.offer;
  const { kept } = input;
  // Where one reply holds, the offer is the last line of the file's caption, once a person
  // (DFO4), or is not said: never a message of its own (OF3).
  const riding =
    offer !== undefined && kept !== undefined && oneReplyIn(kept.row.market)
      ? withOfferLine(captioned.caption, offer, input.closing)
      : undefined;
  const offerRides =
    riding !== undefined &&
    kept !== undefined &&
    (await claimOffer(kept.row.userId));
  const outcome = await sendToPhone(
    offerRides ? { ...captioned, caption: riding } : captioned,
    words,
    send
  );
  if (offerRides && offer !== undefined && landed(outcome)) {
    await keepStoreOffer(kept.row.conversationId, offer, input.idempotencyKey);
    return outcome;
  }
  if (
    offer !== undefined &&
    kept &&
    !oneReplyIn(kept.row.market) &&
    landed(outcome) &&
    (await claimOffer(kept.row.userId))
  ) {
    // Where one reply does not hold, the offer is its own line after the file, once (DFO4, QA2).
    const offerKey = `${input.idempotencyKey}:offer`;
    const [said] = await (async () => {
      try {
        return await input.stack.channel.say(
          input.conversation,
          [{ text: offer }],
          { idempotencyKey: offerKey },
          input.ctl
        );
      } catch (cause) {
        logFailure("made file offer", cause);
        return [];
      }
    })();
    if (said !== undefined && landed(said)) {
      await keepStoreOffer(kept.row.conversationId, offer, offerKey);
    }
  }
  return outcome;
}

/**
 * A made file to the person: to their own store first where it should and can go, else to their
 * phone, with the store offer where it rides. A file a tool sends as its turn's answer is noted as
 * that turn's one message once it lands (MG4).
 */
export async function sendMadeFile(
  input: Parameters<typeof sendMadeFileOnce>[0]
): ReturnType<typeof sendMadeFileOnce> {
  const outcome = await sendMadeFileOnce(input);
  if (input.answers !== undefined && landed(outcome)) {
    // What it showed, so closing words it already holds stay unsent (MW1).
    await noteOwnMessage(input.answers.turnKey, input.answers.tool, {
      as: "sent",
      text: [
        input.lead === undefined
          ? undefined
          : `${input.lead}${input.closing ?? ""}`,
        input.caption,
        // With no lead the closing ends the caption, so the record keeps it too (MFF13).
        input.lead === undefined ? input.closing?.trim() : undefined,
        input.file.name,
      ]
        .filter((part) => part !== undefined && part !== "")
        .join("\n"),
    });
  }
  return outcome;
}

/** A bare yes to the store offer runs the connect tool for `files.write` (F88, KA4). */
async function keepStoreOffer(
  conversationId: string,
  offer: string,
  messageKey: string
) {
  await keepOfferFor({
    conversationId,
    draft: {
      source: "help",
      action: "tool",
      tool: "google-connect",
      label: "Google Drive",
      line: offer,
      slots: { abilities: "files.write" },
    },
    messageKey,
  });
}

/**
 * A caption that opens with the answer's words (OF1): the words, then what the file holds where
 * both fit one caption, else the words alone. Without words or a closing, the caption as it was.
 * `closing` (the notice and a kept link, CBK16) ends it either way, even with no words (CBK22):
 * after what the file holds, a paragraph of its own, or else as it joins the words.
 */
function ledBy(
  lead: string | undefined,
  file: { readonly caption?: string | undefined },
  closing = ""
) {
  const words = lead?.trim() ?? "";
  if (words === "" && closing.trim() === "") return file.caption;
  return captionClosedBy(words, file.caption, closing, oneReply.captionChars);
}

/**
 * The caption with the store offer after its words, or undefined where the two do not fit (OF3);
 * a closing it ends on (a made file's not-double-checked line, MFF13) stays its last line.
 */
function withOfferLine(
  caption: string | undefined,
  offer: string,
  closing?: string
) {
  const { words, ends } = closingApart(caption?.trim() ?? "", closing);
  const joined = [words, offer, ends]
    .filter((part) => part !== "")
    .join("\n\n");
  return joined.length <= oneReply.captionChars ? joined : undefined;
}

/** A stored file's line: its caption, its link, and a closing it ends on after the link (MFF13). */
function linkedBefore(caption: string, url: string, closing?: string) {
  const { words, ends } = closingApart(caption, closing);
  return ends === "" ? [words, url].join("\n") : `${words}\n${url}\n\n${ends}`;
}

/** A caption's words apart from the closing it ends on, where it ends on one. */
function closingApart(caption: string, closing: string | undefined) {
  const ends = closing?.trim() ?? "";
  return ends !== "" && caption.endsWith(ends)
    ? { words: caption.slice(0, -ends.length).trim(), ends }
    : { words: caption, ends: "" };
}

/**
 * The file in a form this channel takes (MCH3): iMessage's PNG for a WebP and M4A for an OGG,
 * WhatsApp's MP4 for a GIF. Where it cannot be converted it goes as it is, and the channel sends its
 * link or says it could not, as it does for any file it cannot carry.
 */
async function inChannelForm(
  stack: Stack,
  ctl: Ctl,
  conversation: ConversationRef,
  file: OutFile
): Promise<OutFile> {
  try {
    const capabilities = await stack.channel.capabilities(conversation, ctl);
    const form = await fitForChannel({
      file,
      capabilities,
      media: stack.media,
      limits: channelMedia,
      ctl,
    });
    return form.ok ? form.file : file;
  } catch (cause) {
    logFailure("made file channel form", cause);
    return file;
  }
}

async function sendToPhone(
  input: Parameters<typeof sendMadeFile>[0],
  words: string | undefined,
  /** This send, noted on the thing it carries before it went (FGT13). */
  send: MadeFileSend | undefined
) {
  const thumbnail = await thumbnailOf(
    input.stack,
    input.ctl,
    input.conversation,
    input.file,
    words
  );
  const outcome = await input.stack.channel.sendFile(
    input.conversation,
    await inChannelForm(input.stack, input.ctl, input.conversation, {
      name: input.file.name,
      mediaType: input.file.mediaType,
      bytes: input.file.bytes,
    }),
    {
      ...input.delivery,
      idempotencyKey: input.idempotencyKey,
      caption: input.caption,
      fallbackUrl: input.kept?.url === "" ? undefined : input.kept?.url,
      links: input.links,
      buttons: input.buttons,
      thumbnail,
    },
    input.ctl
  );
  // The message that carried it, so a forget of it takes it back by its id (FGT8).
  if (send !== undefined) await settleOutcome(send, outcome);
  if (
    input.kept &&
    (outcome.mode === "native" || outcome.mode === "degraded")
  ) {
    await markMadeFileSent(db, input.kept.row.id, new Date()).catch(
      (cause: unknown) => {
        logFailure("made file sent", cause);
      }
    );
  }
  return outcome;
}

/** The messages a landed send went as, as copies of what it carried (FGT8). */
function messageCopiesOf(outcome: AlbumOutcome): readonly MadeFileCopy[] {
  if (outcome.mode !== "native" && outcome.mode !== "degraded") return [];
  const ids = new Set([
    ...(outcome.id === undefined ? [] : [outcome.id]),
    ...(outcome.ids ?? []),
  ]);
  return [...ids]
    .filter((id) => id !== "")
    .map((ref) => ({ kind: "message", ref }));
}

/**
 * A send of made things, noted on each before anything of it goes (FGT13), so a forget never says
 * one is gone while where it went is not all known. False where the note could not be written:
 * then the caller sends nothing (fail closed).
 */
export async function beginCopies(send: MadeFileSend) {
  try {
    await beginMadeFileSend(db, send);
    return true;
  } catch (cause) {
    logFailure("made file copies", cause);
    return false;
  }
}

/**
 * What one send put out, noted on each thing it carried by its holders' own ids, and the send
 * settled (FGT8, FGT13). A note that cannot be written leaves the send open, so a forget says the
 * thing may still be out, and never costs the send.
 */
export async function settleCopies(
  send: MadeFileSend,
  copies: readonly MadeFileCopy[]
) {
  await settleMadeFileSend(db, send, copies).catch((cause: unknown) => {
    logFailure("made file copies", cause);
  });
}

/**
 * A channel's own send settled from what it says (FGT13): what landed, by its ids, with `more`
 * (their store's file); one that did not land put out nothing. One that landed with no id cannot be
 * taken back, so it stays open and the thing is never said to be gone; what else it carried is
 * still noted.
 */
async function settleOutcome(
  send: MadeFileSend,
  outcome: AlbumOutcome,
  more: readonly MadeFileCopy[] = []
) {
  const messages = messageCopiesOf(outcome);
  const landedBare =
    (outcome.mode === "native" || outcome.mode === "degraded") &&
    messages.length === 0;
  if (!landedBare) {
    await settleCopies(send, [...more, ...messages]);
    return;
  }
  if (more.length === 0) return;
  await settleMadeFileSend(db, send, more, { open: true }).catch(
    (cause: unknown) => {
      logFailure("made file copies", cause);
    }
  );
}

/**
 * Pictures made for them that go together, as one group under one caption (CD3): a Telegram
 * album, one iMessage holding them all. `unsupported` where the channel has none, so the caller
 * sends each with `sendMadeFile`. Like a single file, these follow words that went through the
 * one path.
 */
export async function sendMadeAlbum(input: {
  readonly stack: { readonly channel: Pick<ChannelPort, "sendAlbum"> };
  readonly ctl: Ctl;
  readonly conversation: ConversationRef;
  readonly files: readonly OutFile[];
  readonly caption?: string | undefined;
  readonly idempotencyKey: string;
  /**
   * The made things these pictures show, and the conversation the album goes to (FGT8): the send
   * is noted on each before it goes (FGT13), and every message it went as is noted as a copy of
   * each, so a forget of one takes the album back by its ids, whatever its words.
   */
  readonly of?:
    | {
        readonly madeFileIds: readonly string[];
        readonly conversationId: string;
      }
    | undefined;
}): Promise<AlbumOutcome | "unsupported"> {
  const { channel } = input.stack;
  if (channel.sendAlbum === undefined) return "unsupported";
  const send =
    input.of === undefined || input.of.madeFileIds.length === 0
      ? undefined
      : { ...input.of, key: input.idempotencyKey };
  // A copy that leaves with no note of it could never be followed: nothing goes (FGT13).
  if (send !== undefined && !(await beginCopies(send))) {
    return { mode: "skipped", reason: "unrecorded" };
  }
  try {
    const outcome = await channel.sendAlbum(
      input.conversation,
      input.files,
      { idempotencyKey: input.idempotencyKey, caption: input.caption },
      input.ctl
    );
    if (send !== undefined) await settleOutcome(send, outcome);
    return outcome;
  } catch (cause) {
    if (cause instanceof PortUnsupportedError) {
      // Nothing went: the caller sends each picture on its own, each noted as it goes.
      if (send !== undefined) await settleCopies(send, []);
      return "unsupported";
    }
    // Whether any of it went is not known, so the send stays open and nothing is said to be gone.
    throw cause;
  }
}

/**
 * The names a picture drawn or edited for them is kept under (`make_image`, `edit_image`), so a
 * page's card or a GIF is never "the picture" they mean (W18).
 */
const madePictureNames = ["picture.png", "edited.png"] as const;

/**
 * A picture made for them in this conversation, with its bytes: the latest for "last", or the one
 * by its id. Only theirs, only from this chat, still kept and not forgotten; undefined for anything
 * else, and nothing says which (W18).
 */
export async function madePictureOf(input: {
  readonly stack: Pick<Stack, "blob">;
  readonly ctl: Ctl;
  readonly conversationId: string;
  readonly userId: string;
  readonly which: string;
}) {
  const rows = await madePicturesOf(db, {
    conversationId: input.conversationId,
    userId: input.userId,
    names: madePictureNames,
    now: new Date(),
  });
  const row =
    input.which.trim().toLowerCase() === "last"
      ? rows[0]
      : rows.find(({ id }) => id === input.which.trim());
  if (row === undefined) return undefined;
  const bytes = await input.stack.blob.get(row.blobKey, input.ctl);
  return bytes === undefined ? undefined : { row, bytes };
}

/** Whether a send put something in front of them. */
export function landed(outcome: Outcome) {
  return outcome.mode === "native" || outcome.mode === "degraded";
}
