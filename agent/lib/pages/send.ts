/**
 * How a hosted page reaches a chat (decisions PR1, PR2 and PR4): as its own card picture, then up
 * to three pictures of its content, so it reads in the thread without opening anything, whether
 * or not there is a host. Where a phone can open it, the link goes on the card's buttons and never
 * as a bubble of its own:
 * - in a private chat, [Open] inside the channel's own app (a Telegram Mini App), [Copy link], and
 *   [Share], which opens the page at its share step, where it asks first as it always has (HP6);
 * - in a group, [Open] and [Copy link] on the share copy alone, with no name and no share box
 *   (GAP-25), since the whole room reads it;
 * - on a channel that does not draw buttons itself (iMessage), the pictures, then the bare link on
 *   its own line, so the phone draws our card from the page's own `og:image`.
 * Where nothing of ours can draw, the page goes as one HTML file, which a phone opens by itself.
 *
 * Where the channel draws a picture itself (Telegram, iMessage), a picture of its content carries a
 * one-line caption, its headings, and every word of it is on the page behind Open (ruling E8, which
 * revisits N26 and F15: the replay's S16 and S17 showed every figure twice). Where it does not, or
 * that is unread, each picture carries its words as its caption, for a reader that cannot see it
 * (N26). The card's caption stays its summary, and where the card is the message itself (a page
 * the turn's own tool made), the page's pick, headline figures and callouts follow it, so what they
 * asked is in the chat as words and not only in a picture (decision SXS2-P3-2, the acceptance run's
 * 47).
 */
import type { productionComposition } from "@compose/production";
import type { ControlPlane } from "@core/control-plane/types";
import type {
  ButtonRows,
  ConversationCapabilities,
  ConversationRef,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { StoredPage } from "@core/pages/model";
import { pageCaptionMost } from "@core/pages/render";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import type { MadeFileRow } from "@db/services/files";
import { sentIdsOfKeys } from "@db/services/messaging";
import { beginCopies, sendMadeAlbum, settleCopies } from "../documents/files";
import { sendOwed } from "../messaging/delivery";
import { logFailure } from "../messaging/trace";
import { keepPageCard } from "./card";
import { drawPage, pageAsFile, pageCardCaption } from "./picture";
import { pageZoneOf } from "./zone";
import type { DrawnPage, DrawnPicture } from "./picture";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** Where a page opens, for its buttons. Only links of ours that a phone can open (LK1). */
export interface PageLinks {
  /** [Open] and [Copy link]: the owner's own link, or in a group the share copy's. */
  readonly open: string;
  /** [Share]: the owner's page at its share step. None in a group, whose link is the share copy. */
  readonly share?: string | undefined;
}

/** What went, so the tool that sent it says only that (decision PR6). */
export interface PageSent {
  readonly sent: boolean;
  /** Its own card picture went. */
  readonly card: boolean;
  /** How many pictures of its content went. */
  readonly pictures: number;
  /** The buttons went under the card. */
  readonly buttons: boolean;
  /** The bare link went on its own line, for a channel that draws its own card from it. */
  readonly link: boolean;
  /** Nothing could draw it, so it went as one HTML file. */
  readonly file: boolean;
  /** Its pictures went with one-line captions, so their words are not in the chat as text (E8). */
  readonly shortCaptions?: boolean | undefined;
  /** Its card's caption said the page's answer lines under its summary (SXS2-P3-2). */
  readonly cardAnswered?: boolean | undefined;
  /**
   * The page holds a figure its card's caption did not say, which is not in the chat as text either
   * (decision SXS2-P3-8): its pictures went with their headings alone, or none went. QA3's ask to
   * list the figures they asked for stays for those.
   */
  readonly figuresUnsaid?: boolean | undefined;
  /** The card's caption as it went, for the turn's record of what its one message said (MW1). */
  readonly caption?: string | undefined;
}

const nothingSent: PageSent = {
  sent: false,
  card: false,
  pictures: 0,
  buttons: false,
  link: false,
  file: false,
};

/** The page on the conversation's clock where one is known; as it was where none is (OS-5). */
async function withConversationZone(page: StoredPage, conversationId: string) {
  const zone = await pageZoneOf(conversationId);
  return zone === undefined ? page : { ...page, zone };
}

/** The card's buttons: what a tap opens, and nothing else (LM1). */
function pageButtons(
  plane: ControlPlane,
  links: PageLinks,
  inGroup: boolean
): ButtonRows {
  const words = plane.copy.hostedPages;
  const open = fillName(plane, words.open);
  const copyLink = fillName(plane, words.copyLink);
  if (inGroup || links.share === undefined) {
    return [
      [{ kind: "url", label: open, value: links.open, ownLink: true }],
      [{ kind: "copy", label: copyLink, value: links.open }],
    ];
  }
  return [
    // A Telegram Mini App opens only from a private chat; the adapter falls back to a link.
    [{ kind: "app", label: open, value: links.open, ownLink: true }],
    [
      { kind: "copy", label: copyLink, value: links.open },
      {
        kind: "url",
        label: fillName(plane, words.share),
        value: links.share,
        ownLink: true,
      },
    ],
  ];
}

/**
 * The pictures' words as one caption under their album (N26), or undefined where they do not fit
 * one: then each picture goes with its own, so the captions carry every fact they show (F15).
 */
function albumCaption(
  pictures: readonly DrawnPicture[],
  caption: (picture: DrawnPicture) => string
) {
  const words = pictures.map(caption).join("\n");
  return words.length > pageCaptionMost ? undefined : words;
}

const landed = (sent: Awaited<ReturnType<typeof sendOwed>>) =>
  sent === "landed" || sent === "deferred";

function png(bytes: Uint8Array, name: string) {
  return { name, mediaType: "image/png", bytes };
}

/**
 * An owed message that carries a made thing (FGT8, FGT13): its card, a picture, the page as a
 * file, its link, or a share link whose preview is its card. The send is noted on the thing by its
 * key before it goes, and settled by every id it went as once it has gone, so a forget of the thing
 * takes each back whatever its words say. One held to go later, or in hand elsewhere, stays open:
 * a forget follows it by its key, dropping it if it is still held. Refused, and nothing goes, where
 * the note cannot be written. Undefined `thing`: it carries none.
 */
export async function sendOwedCopy(
  thing: string | undefined,
  send: Parameters<typeof sendOwed>[0]
): ReturnType<typeof sendOwed> {
  const going =
    thing === undefined
      ? undefined
      : {
          madeFileIds: [thing],
          conversationId: send.conversationId,
          key: send.key,
        };
  if (going !== undefined && !(await beginCopies(going))) return "refused";
  const sent = await sendOwed(send);
  if (going === undefined || sent !== "landed") return sent;
  const ids = await sentIdsOfKeys(db, {
    conversationId: send.conversationId,
    idempotencyKeys: [send.key],
  }).catch((cause: unknown) => {
    logFailure("made file copies", cause);
    return [];
  });
  if (ids.length > 0) {
    await settleCopies(
      going,
      ids.map((ref) => ({ kind: "message" as const, ref }))
    );
  }
  return sent;
}

export async function sendPage(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly plane: ControlPlane;
  readonly page: StoredPage;
  /** The page's own row, so its card is kept beside it for link previews (PR1). */
  readonly row?: MadeFileRow | undefined;
  /**
   * The page these messages are copies of, by its row's id, where `row` is not given: its share
   * copy drawn for them to pass on, whose card is not kept (FGT14). With `row`, its own.
   */
  readonly copiesOf?: string | undefined;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subjectHash: string;
  readonly turnKey?: string | undefined;
  /** The send's own key: each part takes a part of it, so a retry never sends one twice. */
  readonly key: string;
  /** Where a phone can open it. Left out where none can, and it goes as pictures alone. */
  readonly links?: PageLinks | undefined;
  readonly inGroup?: boolean | undefined;
  /** The pictures already drawn and looked at (DLT6), so what goes is what was judged. */
  readonly drawn?: DrawnPage | undefined;
  /**
   * False sends the page as its one card and no pictures of its content: a research answer's page,
   * whose words went first (W24, ruling R5). Every other page keeps its pictures (PR2).
   */
  readonly contentPictures?: boolean | undefined;
  /**
   * The card is the message itself, with no words of its own around it (the turn's own page, MG4):
   * its caption says the page's answer lines under its summary (SXS2-P3-2). Left out where words
   * went with it or first, which said the answer already.
   */
  readonly cardAnswers?: boolean | undefined;
}): Promise<PageSent> {
  const { stack, ctl, plane } = input;
  // A page kept with no zone is drawn on the conversation's clock, so its card's day is theirs
  // (OS-5). One drawn already keeps what was drawn and looked at (DLT6).
  const page =
    input.page.zone !== undefined || input.drawn !== undefined
      ? input.page
      : await withConversationZone(input.page, input.conversationId);
  // The made thing every message of this send is a copy of (FGT8, FGT13).
  const thing = input.row?.id ?? input.copiesOf;
  const owed = (
    part: string,
    body: string,
    file?: Parameters<typeof sendOwed>[0]["file"],
    bubbles: readonly string[] = []
  ) =>
    sendOwedCopy(thing, {
      conversationId: input.conversationId,
      conversation: input.conversation,
      market: input.market,
      subjectHash: input.subjectHash,
      turnKey: input.turnKey,
      key: `${input.key}:${part}`,
      body,
      bubbles,
      file,
    });
  const capabilities: ConversationCapabilities | undefined = await stack.channel
    .capabilities(input.conversation, ctl)
    .catch(() => undefined);
  // Buttons under the card only where the channel draws them itself; one that would spell them out
  // as messages after it (iMessage) gets the bare link instead, which the phone draws as our card.
  // Unread, buttons go: a channel that cannot draw one does the nearest honest thing (LM1).
  const drawsButtons =
    capabilities === undefined || capabilities.buttons.url === "native";
  // A channel that draws a picture itself shows what is in it: its caption is one line (E8). Unread,
  // each picture keeps its words, which may be a reader's only text.
  const drawsPictures = capabilities?.media.image.out === "native";
  const captionOf = (picture: DrawnPicture) =>
    drawsPictures && picture.heading !== undefined && picture.heading !== ""
      ? picture.heading
      : picture.words;
  const drawn =
    input.drawn ?? (await drawPage(stack, ctl, plane, page, input.market));
  if (drawn.card && input.row) {
    await keepPageCard({
      stack,
      ctl,
      page: input.row,
      bytes: drawn.card.bytes,
    });
  }
  /** The pictures of its content: one album where the channel has one, else one at a time. */
  const sendPictures = async (pictures: readonly DrawnPicture[]) => {
    if (pictures.length === 0) return 0;
    const caption = albumCaption(pictures, captionOf);
    if (pictures.length >= 2 && caption !== undefined) {
      const album = await sendMadeAlbum({
        stack,
        ctl,
        conversation: input.conversation,
        files: pictures.map((picture, at) =>
          png(picture.bytes, `page-${String(at + 1)}.png`)
        ),
        caption,
        idempotencyKey: `${input.key}:album`,
        of:
          thing === undefined
            ? undefined
            : { madeFileIds: [thing], conversationId: input.conversationId },
      }).catch((cause: unknown) => {
        logFailure("page album", cause);
        return "unsupported" as const;
      });
      if (
        album !== "unsupported" &&
        (album.mode === "native" || album.mode === "degraded")
      ) {
        return pictures.length;
      }
    }
    let went = 0;
    /* oxlint-disable eslint/no-await-in-loop -- In order, top of the page first. */
    for (const [at, picture] of pictures.entries()) {
      const sent = await owed(
        `picture:${String(at + 1)}`,
        `[a page, as pictures: ${page.title}, ${String(at + 1)} of ${String(pictures.length)}]`,
        {
          ...png(picture.bytes, `page-${String(at + 1)}.png`),
          caption: captionOf(picture),
        }
      );
      if (!landed(sent)) break;
      went += 1;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return went;
  };

  // A channel that draws no buttons, such as iMessage, draws our card itself from the bare link.
  if (input.links && !drawsButtons) {
    const pictures = await sendPictures(drawn.pictures);
    const link = await owed(`link`, `[a page: ${page.title}]`, undefined, [
      input.links.open,
    ]);
    return {
      ...nothingSent,
      sent: landed(link),
      pictures,
      link: landed(link),
      shortCaptions: drawsPictures && pictures > 0,
    };
  }

  const buttons =
    input.links && drawsButtons
      ? pageButtons(plane, input.links, input.inGroup === true)
      : undefined;
  const lead = drawn.card ?? drawn.pictures[0];
  if (!lead) {
    // Nothing of ours could draw it: the page itself, as one file a phone opens.
    const file = await owed("file", `[a page, as a file: ${page.title}]`, {
      ...pageAsFile(plane, page),
      caption: fillName(plane, plane.copy.hostedPages.pageAsFile).replaceAll(
        "{{title}}",
        page.title
      ),
      buttons,
    });
    return {
      ...nothingSent,
      sent: landed(file),
      buttons: landed(file) && buttons !== undefined,
      file: landed(file),
    };
  }
  const rest =
    input.contentPictures === false
      ? []
      : drawn.card
        ? drawn.pictures
        : drawn.pictures.slice(1);
  // The card that is the message itself says the page's answer under its summary (SXS2-P3-2).
  const answered =
    drawn.card !== undefined &&
    input.cardAnswers === true &&
    input.contentPictures !== false
      ? pageCardCaption(plane, page)
      : undefined;
  const caption = answered?.text ?? lead.words;
  const card = await owed(
    "card",
    `[a page: ${page.title}${rest.length > 0 ? `, with ${String(rest.length)} pictures of it` : ""}]`,
    {
      ...png(lead.bytes, drawn.card ? "page-card.png" : "page-1.png"),
      caption,
      buttons,
    }
  );
  if (!landed(card)) return nothingSent;
  const pictures = await sendPictures(rest);
  return {
    sent: true,
    card: drawn.card !== undefined,
    pictures: pictures + (drawn.card ? 0 : 1),
    buttons: buttons !== undefined,
    link: false,
    file: false,
    shortCaptions: drawsPictures && pictures > 0,
    cardAnswered: answered !== undefined && answered.said.length > 0,
    // A picture that carries its words as its caption (N26) says its figures in the chat.
    figuresUnsaid:
      answered?.figuresUnsaid === true && (drawsPictures || pictures === 0),
    caption,
  };
}

/**
 * The registry's note for what a page's card said, where it said the page's answer lines
 * (SXS2-P3-2): that it was the turn's message, or, where the page holds a figure it did not say
 * that no text in the chat says either, QA3's ask for each figure they asked for that it did not
 * say (SXS2-P3-8). Undefined where the card said its summary alone.
 */
export function cardNoteOf(sent: PageSent) {
  if (sent.cardAnswered !== true) return undefined;
  return sent.figuresUnsaid === true
    ? ("note/page.card-left" as const)
    : ("note/page.card-answered" as const);
}

/**
 * What a model is told went, in its own words, so it says only that (decision PR6). Where its card
 * said the page's answer lines (SXS2-P3-2), what went is followed by `answered`, the registry's
 * words for that, and never by "none of its figures are in the chat": the card said some. The
 * caller picks them by `figuresUnsaid` (SXS2-P3-8): `note/page.card-answered` where no figure of
 * the page is left out of the chat's text, so the turn's one message is not said again, and
 * `note/page.card-left` where one is, which keeps QA3's ask to list each figure they asked for
 * that the caption did not say.
 */
export function pageSentNote(sent: PageSent, answered?: string) {
  if (!sent.sent) {
    return "The page is made but could not be sent just now. Say so plainly.";
  }
  const parts = [
    sent.card ? "its card picture" : undefined,
    sent.pictures > 0
      ? `${String(sent.pictures)} picture${sent.pictures === 1 ? "" : "s"} of what is on it`
      : undefined,
    sent.file ? "the page itself as a file" : undefined,
    sent.buttons ? "buttons to open, copy or share it" : undefined,
    sent.link ? "its link on its own line" : undefined,
  ].filter((part) => part !== undefined);
  if (sent.cardAnswered === true && answered !== undefined) {
    return `The page has gone to them as ${parts.join(", ")}. ${answered}`;
  }
  // Its pictures' captions are one line, so the answer itself is said in the reply's words, the
  // picture the fuller thing beside it (E8, QA3): S16 and S17 left totals only inside pictures.
  return sent.shortCaptions === true
    ? `The page has gone to them as ${parts.join(", ")}, each picture captioned with its heading alone, so none of its figures are in the chat as text. Do not repeat its link. Your reply is their answer, read without opening anything: first line, your pick or the bottom line and why; then one numbered list of each figure they asked for, ranked where it compares options, with each date and time they need.`
    : `The page has gone to them as ${parts.join(", ")}. Do not repeat the page, its link or what the pictures show. Say in one line what matters on it, such as your pick and why.`;
}
