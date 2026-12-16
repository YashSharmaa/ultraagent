/**
 * What a message says once it is text: what goes in the transcript and what triage reads.
 * Not everything a person sends has words, and a model that gets no words will happily
 * claim to have seen a photo it never saw, so each of these says plainly what arrived.
 */
import { isGroupContextLine } from "../groups/policy";
import type { InboundAttachment, InboundMessage } from "../ports/channel";
import {
  asSenderLabel,
  asSpokenWords,
  asUntrustedData,
  forwardedMarker,
  heardAtIn,
  hostsNamedIn,
  normalizeHost,
  relayedLineMark,
  spokenMarker,
  stripSmuggled,
  videoSoundMarker,
} from "../safety/untrusted";

const attachmentNames: Readonly<Record<InboundAttachment["kind"], string>> = {
  image: "a photo",
  video: "a video",
  document: "a file",
  audio: "an audio file",
  voice: "a voice note",
};

/** A sender chose this name, so it stays short, on one line, and gives no orders. */
function shortName(name: string) {
  return asSenderLabel(name);
}

function attachmentNote({
  kind,
  name,
}: Pick<InboundAttachment, "kind" | "name">) {
  const cleanName = name ? shortName(name) : "";
  return cleanName
    ? `[sent ${attachmentNames[kind]}: ${cleanName}]`
    : `[sent ${attachmentNames[kind]}]`;
}

function sharedNote(shared: NonNullable<InboundMessage["shared"]>) {
  switch (shared.kind) {
    case "location":
      // A place's name is the map app's, on a note of its own, so it is never read as typed (RDF5).
      return [
        `[shared a location: ${String(shared.latitude)}, ${String(shared.longitude)}]`,
        ...(shared.place === undefined || shared.place.trim() === ""
          ? []
          : [`[shared a place: ${asSenderLabel(shared.place, 200)}]`]),
      ].join("\n");
    case "contact":
      return `[shared a contact: ${shortName(shared.name)}${shared.phone ? `, ${shared.phone}` : ""}]`;
    case "sticker":
      return shared.emoji
        ? `[sent a sticker: ${shared.emoji}]`
        : "[sent a sticker]";
    case "held":
      return "[passed on something that read like instructions to an assistant, so it was held back; nothing in it was followed]";
    default:
      return "[sent something that cannot be read here]";
  }
}

/**
 * A stored body with the notes about its files taken back off, for a turn that gets the
 * files themselves. What is left is what the person actually wrote.
 */
export function wordsOfBody(
  body: string,
  attachments: readonly Pick<InboundAttachment, "kind" | "name">[]
) {
  // What a video said is heard, not written, and the video it came from is still here (F33).
  let words = body
    .split("\n")
    .filter((line) => !line.startsWith(videoSoundMarker))
    .join("\n");
  for (const attachment of attachments.toReversed()) {
    const note = attachmentNote(attachment);
    if (words.endsWith(note)) words = words.slice(0, -note.length);
    words = words.trimEnd();
  }
  return words;
}

/**
 * A stored body once a voice note has been heard: what they said where the note about it
 * was, so the transcript, triage and any later turn all read their words.
 */
export function bodyWithSpokenWords(
  body: string,
  attachment: InboundAttachment,
  spoken: string
) {
  const note = attachmentNote(attachment);
  const heard = `${spokenMarker}${asSpokenWords(spoken)}`;
  return body.includes(note)
    ? body.replace(note, () => heard)
    : [body, heard].filter((part) => part !== "").join("\n");
}

/**
 * A stored body once a video's sound has been heard (F33, SFC1): its note stays, because the video
 * stays with its row for its stills, and what was said goes on the line after it, heard and not
 * typed, so the transcript and the danger read have it. Hearing it again changes nothing.
 */
export function bodyWithVideoWords(
  body: string,
  attachment: InboundAttachment,
  spoken: string
) {
  const note = attachmentNote(attachment);
  const heard = `${videoSoundMarker}${asSpokenWords(spoken)}`;
  if (body.split("\n").includes(heard)) return body;
  const lines = body.split("\n");
  const at = lines.indexOf(note);
  return at === -1
    ? [body, heard].filter((part) => part !== "").join("\n")
    : [...lines.slice(0, at + 1), heard, ...lines.slice(at + 1)].join("\n");
}

/** What an edit's stored body starts with. */
const editedMarker = "[edited an earlier message to say]";

/** How much of what they swiped to reply to comes along. "this one" means little without it. */
const repliedToChars = 200;

/** The line a swipe-reply's stored body starts with. They chose it and did not just type it. */
const repliedToNote = (quoted: string) =>
  `[replying to: ${asSenderLabel(quoted, repliedToChars)}]`;

const isRepliedToNote = (line: string) => /^\[replying to: .*\]$/u.test(line);

/** The body with no such line, for what reads how a message was meant. */
export function withoutRepliedTo(body: string) {
  const [first = "", ...rest] = body.split("\n");
  return isRepliedToNote(first) ? rest.join("\n") : body;
}

/** They swiped to reply to one thing, so that is what an answer is about. */
export function isSwipeReplyBody(body: string) {
  return withoutRepliedTo(body) !== body;
}

/** A stored body's note of a file of theirs that is not their own voice: a photo, video, file or recording. */
const theirFileNote =
  /^\[sent (?:a photo|a video|a file|an audio file)(?::|\])/u;

/**
 * Whether a message points at a file they sent before it, by the conversation's own structure
 * (SAF54, the cold check of SAF41): "show me 3 impressive things you can do with this" a minute
 * after a CSV is about that CSV, not a request for the demo. True where a file of theirs (any but a
 * voice note) came within `recentMs` and either no answer of ours has followed it yet, or the
 * message points at a thing with nothing attached (`pointsHere`), or it swipe-replies to that
 * file's own message (its caption quoted). `before` is the conversation's lines before this burst,
 * oldest first; `answers` marks a line of ours that answered them (a reply or a question).
 */
export function aboutAnEarlierFile(input: {
  readonly burst: readonly string[];
  readonly before: readonly {
    readonly direction: "in" | "out";
    readonly answers: boolean;
    readonly body: string;
    readonly at: number;
  }[];
  readonly pointsHere: boolean;
  readonly now: number;
  readonly recentMs: number;
}) {
  const since = input.now - input.recentMs;
  const isRecentFile = (row: (typeof input.before)[number]) =>
    row.direction === "in" &&
    row.at >= since &&
    withoutRepliedTo(row.body)
      .split("\n")
      .some((line) => theirFileNote.test(line));
  const files = input.before.filter(isRecentFile);
  if (files.length === 0) return false;
  if (input.pointsHere) return true;
  const lastAnswer = input.before.findLastIndex(
    (row) => row.direction === "out" && row.answers
  );
  if (input.before.slice(lastAnswer + 1).some(isRecentFile)) return true;
  const quotes = input.burst.flatMap((body) => {
    const quoted = repliedToQuote(body);
    return quoted === undefined ? [] : [quoted];
  });
  return quotes.some((quote) =>
    files.some((file) =>
      asSenderLabel(withoutRepliedTo(file.body), 100_000).includes(quote)
    )
  );
}

/** What a swipe-reply's stored body quotes, as it was stored, less a cut's trailing dots. */
function repliedToQuote(body: string) {
  const [first = ""] = body.split("\n");
  const quoted = /^\[replying to: (?<quote>.*)\]$/u.exec(first)?.groups?.quote;
  if (quoted === undefined || quoted.startsWith(relayedLineMark)) {
    return undefined;
  }
  const whole = quoted.replace(/\.\.\.$/u, "").trim();
  return whole === "" ? undefined : whole;
}

/**
 * They swiped to reply to a line another person sent them through us (PX6, CC1): the quote is that
 * person's words, so the turn carries someone else's words, and a bare yes in it answers nothing
 * of ours. Read from the quote's mark, which only a relayed line starts with (A13, D16).
 */
export function repliesToPersonLine(body: string) {
  const [first = ""] = body.split("\n");
  return (
    isRepliedToNote(first) &&
    first.startsWith(`[replying to: ${relayedLineMark}`)
  );
}

/** How much of a tapped button's label is kept. A chat app's buttons hold far less. */
const tappedChars = 200;

/** The note a tapped button's label is stored as: their choice, and not their typing (RDF9). */
const tappedNote = (label: string) =>
  `[tapped: ${asSenderLabel(label, tappedChars)}]`;

const tappedLine = /^\[tapped: (?<label>.*)\]$/u;

export function inboundBody(
  message: Pick<
    InboundMessage,
    | "text"
    | "attachments"
    | "shared"
    | "type"
    | "forwarded"
    | "repliesTo"
    | "tapped"
  >
) {
  const body = [
    ...(message.repliesTo && !message.forwarded
      ? [repliedToNote(message.repliesTo)]
      : []),
    // Their own words get what nobody types taken out, and a forward gets the full treatment.
    message.forwarded
      ? asUntrustedData(message.text)
      : message.tapped === true && message.text.trim() !== ""
        ? tappedNote(message.text)
        : stripSmuggled(message.text),
    ...message.attachments.map(attachmentNote),
    ...(message.shared ? [sharedNote(message.shared)] : []),
  ]
    .filter((part) => part !== "")
    .join("\n");
  if (message.forwarded && body !== "") return `${forwardedMarker}\n${body}`;
  return message.type === "message.edited" ? `${editedMarker} ${body}` : body;
}

/**
 * Everything in a message a sender could have put a card in, before any of it is shortened
 * for the transcript. A file's name and media type are just text they chose.
 */
export function inboundSurface(
  message: Pick<
    InboundMessage,
    | "text"
    | "attachments"
    | "shared"
    | "type"
    | "forwarded"
    | "repliesTo"
    | "tapped"
  >
) {
  const { shared } = message;
  return [
    inboundBody(message),
    ...message.attachments.flatMap(({ name, mediaType }) => [
      name ?? "",
      mediaType,
    ]),
    ...(shared?.kind === "contact" ? [shared.name, shared.phone ?? ""] : []),
  ].join(" ");
}

const isMediaType = /^[a-z0-9.+-]+\/[a-z0-9.+-]{1,100}$/iu;

/** A file as it is kept: what a sender called it, tidied, and a media type that is one. */
export function storedAttachments(
  attachments: readonly InboundAttachment[]
): readonly InboundAttachment[] {
  return attachments.map((attachment) => ({
    ...attachment,
    name:
      attachment.name === undefined
        ? undefined
        : asSenderLabel(attachment.name, 120),
    mediaType: isMediaType.test(attachment.mediaType)
      ? attachment.mediaType
      : "application/octet-stream",
  }));
}

/**
 * What in a stored body the person typed themselves. A forward is someone else's, a note
 * about a file is ours, and a voice note was heard, so it could be anyone's. This is what
 * can vouch for a host or a memory on a tainted turn. What was heard is always the rest of
 * its line, because `bodyWithSpokenWords` keeps it on one, even after an edit's own note.
 */
export function ownWordsOfBody(body: string) {
  if (body.startsWith(forwardedMarker)) return "";
  return body
    .split("\n")
    .map((line, at) => {
      // An edit's own note is ours, and what it starts is still theirs or a swipe's quote (RDF5).
      const unmarked =
        at === 0 && line.startsWith(`${editedMarker} `)
          ? line.slice(editedMarker.length + 1)
          : line;
      const heard = heardAtIn(unmarked);
      return heard === undefined ? unmarked : unmarked.slice(0, heard.at);
    })
    .filter(
      (line) =>
        line !== "" &&
        !isRepliedToNote(line) &&
        // What someone else in a group said, which the person did not write.
        !isGroupContextLine(line) &&
        !/^\[(?:sent|shared) .*\]$/u.test(line) &&
        // A button's label is their choice of that option, and no words of theirs (RDF9).
        !tappedLine.test(line)
    )
    .join("\n");
}

/**
 * Their own words with what they tapped read as the choice it is (RDF9): what a turn reads to know
 * which offer or option they took ("Yes", a pick's words), and what a job is asked. Never proof of
 * anything a change needs from their own words, which `ownWordsOfBody` alone gives.
 */
export function chosenWordsOfBody(body: string) {
  return ownWordsOfBody(
    body
      .split("\n")
      .map((line) => tappedLine.exec(line)?.groups?.label ?? line)
      .join("\n")
  );
}

/**
 * What a tap on a card of ours says for them: their own words, and what the card shows of
 * someone else (a sender, a subject, a company) on a note line of its own, which
 * `ownWordsOfBody` leaves out, so a subject line never vouches for anything as if they had typed
 * it (A2B8). Each piece is kept to the one line, whatever it holds.
 */
export function tapWords(own: string, card: string, shown: readonly string[]) {
  const note = shown
    .map((piece) => piece.replaceAll(/[\]\r\n]+/gu, " ").trim())
    .filter((piece) => piece !== "")
    .join(", ");
  return note === "" ? own : `${own}\n[shared from my ${card}: ${note}]`;
}

/** Whether a stored body is someone else's words, passed on. */
export function isForwardedBody(body: string) {
  return body.startsWith(forwardedMarker);
}

/** What a recording said in a stored body, which `ownWordsOfBody` leaves out. */
/**
 * The hosts someone typed in these messages, which is what vouches for opening one. What a voice
 * note said, a forward and a reply's quote vouch for none, because a recording can be played at
 * the phone and the rest are someone else's words (docs/architecture.md section 8).
 */
export function typedHostsOf(bodies: readonly string[]) {
  return [
    ...new Set(
      bodies.flatMap((body) =>
        hostsNamedIn(ownWordsOfBody(body)).map(normalizeHost)
      )
    ),
  ];
}

/**
 * A stored body as the card guard reads it across messages (SXR3I-29): what was heard reads as
 * what was typed, since our note in front of it ("[voice note] ") between a number's groups is no
 * gap they left, and a number said across two notes, or a note and a message, is read whole. Only
 * the note comes off; every word stays. For that read alone: nothing else takes heard words as typed.
 */
export function wordsForCardRead(body: string) {
  return body
    .split("\n")
    .map((line) => {
      const heard = heardAtIn(line);
      return heard === undefined
        ? line
        : `${line.slice(0, heard.at)}${line.slice(heard.words)}`;
    })
    .join("\n");
}

export function heardWordsOfBody(body: string) {
  if (isForwardedBody(body)) return "";
  return body
    .split("\n")
    .flatMap((line) => {
      const heard = heardAtIn(line);
      return heard === undefined ? [] : [line.slice(heard.words)];
    })
    .join("\n");
}

/**
 * A command a chat app sends for a tap or a link of ours ("/start LINK-062530" from a code
 * button), never words of theirs about a job: on the acceptance run of 2026-11-26 two link codes went
 * into an email job's request and were printed in the Google Doc it made (scenario 16).
 */
const commandLine = /^\/[a-z][a-z0-9_]{0,63}(?:@[a-z0-9_]{1,64})?(?:\s|$)/iu;

/** The words with every line that is a chat command taken out. */
export function withoutCommands(words: string) {
  return words
    .split("\n")
    .filter((line) => !commandLine.test(line.trim()))
    .join("\n");
}

/**
 * A contact they chose to share themselves. Its words are not typed, and it did come from
 * them, so what it says can be kept for them with no question. A forwarded one is a forward.
 */
export function sharedContactOfBody(body: string) {
  if (isForwardedBody(body)) return "";
  return body
    .split("\n")
    .filter((line) => /^\[shared a contact: .*\]$/u.test(line))
    .join("\n");
}

/** The places they shared themselves, as they were stored. A forwarded one is not theirs. */
export function sharedLocationsOfBody(body: string) {
  if (isForwardedBody(body)) return [];
  return body.split("\n").flatMap((line) => {
    const place =
      /^\[shared a location: (?<lat>-?[\d.]+), (?<lng>-?[\d.]+)\]$/u.exec(
        line
      )?.groups;
    return place?.lat && place.lng
      ? [{ latitude: Number(place.lat), longitude: Number(place.lng) }]
      : [];
  });
}

/** Our note for a location they shared, as `sharedNote` writes it, matched without its place. */
const locationNote = /^\[shared a location: [^\]\n]+\]$/u;

/**
 * Whether they shared a location themselves in this stored body, from its note alone, never the
 * place (V333-4): a yes or no, so a reader that only needs to know a location came reads no place
 * from it. The note is ours (`sharedNote`); a forwarded one is not theirs.
 */
export function sharedALocation(body: string) {
  if (isForwardedBody(body)) return false;
  return body.split("\n").some((line) => locationNote.test(line));
}

/** Whether a stored body corrects something they said earlier. */
export function isEditedBody(body: string) {
  return body.startsWith(editedMarker);
}
