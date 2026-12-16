/**
 * A video shared as a link, made into what a model can take (GAP-80, S-31, decision AC4): the page's
 * own words about it and its words with their times where the site handed them over, and its film as
 * stills and sound where the page declared one. Which addresses are videos is each site adapter's to
 * say: a link no adapter reads is not a video here, and nothing is said about it.
 *
 * Nothing throws for a bad link or a site that says no. Each is a sentence in the model's context.
 */
import { pendingFromMedia } from "../control-plane/registry/pending";
import type { PendingNote } from "../control-plane/registry/pending";
import { EmptyChainError, PortError } from "../ports/common";
import type { Ctl } from "../ports/common";
import {
  videoLinkNotFound,
  videoLinkNotHandled,
  videoLinkTurnedAway,
} from "../ports/video-links";
import type { VideoLinkPort } from "../ports/video-links";
import { prepareInboundMedia } from "./inbound";
import type { DeliverableFile, MediaHints, MediaPorts } from "./inbound";
import { mediaLimits } from "./limits";
import { videoLinkContext, videoLinkRefusedContext } from "./notes";

export interface LinkPorts extends MediaPorts {
  readonly videoLinks: Pick<VideoLinkPort, "read">;
}

/** At most this many links of one message are read. */
const mostLinks = 2;
/** What was said in one video, a long talk's worth, and about 3,000 tokens. */
const maxTranscriptChars = 12_000;
/** A page and its film, before a person is better off hearing it did not work. */
const readMs = 20_000;

/** Every web address in what they wrote, in order, each once. */
export function linksIn(text: string): readonly string[] {
  const found = text.match(/https?:\/\/[^\s<>"'`)\]]+/giu) ?? [];
  const cleaned = found.map((link) => link.replace(/[.,;:!?]+$/u, ""));
  return [...new Set(cleaned)];
}

export interface PreparedLinks {
  readonly files: readonly DeliverableFile[];
  readonly context: readonly string[];
  /** The same entries as the turn's pending notes, made here from these words (PRG163). */
  readonly notes: readonly PendingNote[];
  /** How many links turned out to be videos, read or refused. */
  readonly videos: number;
  readonly untrusted: boolean;
}

const none = {
  files: [],
  context: [],
  notes: [],
  videos: 0,
  untrusted: false,
} as const satisfies PreparedLinks;

function codeOf(cause: unknown) {
  return cause instanceof PortError ? cause.code : undefined;
}

async function readOne(
  url: string,
  ports: LinkPorts,
  ctl: Ctl,
  hints: MediaHints
): Promise<Omit<PreparedLinks, "notes">> {
  const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(readMs)]);
  let read: Awaited<ReturnType<LinkPorts["videoLinks"]["read"]>>;
  try {
    read = await ports.videoLinks.read(
      {
        url,
        maxVideoBytes:
          hints.video === true ? mediaLimits.video.maxInputBytes : 0,
        maxTranscriptChars,
      },
      { ...ctl, signal }
    );
  } catch (cause) {
    const code = codeOf(cause);
    // Past its time (`readMs`), a link an adapter took up as a video's: never an ordinary link that
    // goes unsaid, which left them waiting on a video nobody had seen (C10). It is said as one that
    // could not be read just now.
    const late = signal.aborted;
    // Not a video any adapter here reads: an ordinary link, and none of this concerns it.
    if (
      !late &&
      (cause instanceof EmptyChainError ||
        code === undefined ||
        code === videoLinkNotHandled ||
        code === "chain.exhausted")
    ) {
      return none;
    }
    return {
      ...none,
      videos: 1,
      context: [
        videoLinkRefusedContext({
          url,
          why:
            code === videoLinkTurnedAway
              ? "turned_away"
              : code === videoLinkNotFound
                ? "not_found"
                : "failed",
        }),
      ],
    };
  }
  const film =
    read.video === undefined
      ? undefined
      : await prepareInboundMedia(
          [
            {
              kind: "video",
              declaredMediaType: read.video.mediaType,
              bytes: read.video.bytes,
            },
          ],
          ports,
          ctl,
          hints
        );
  const filmFollows = film !== undefined && film.files.length > 0;
  return {
    files: film?.files ?? [],
    context: [
      videoLinkContext({ ...read, filmFollows }),
      ...(film?.context ?? []),
    ],
    videos: 1,
    untrusted: true,
  };
}

/**
 * The video links in what they wrote, each read from its own page. Off where `videoLinks` is off,
 * and then nothing is asked of any site.
 */
export async function prepareVideoLinks(
  text: string,
  ports: LinkPorts,
  ctl: Ctl,
  hints: MediaHints & { readonly links?: boolean | undefined } = {}
): Promise<PreparedLinks> {
  if (hints.links !== true) return none;
  const links = linksIn(text).slice(0, mostLinks);
  if (links.length === 0) return none;
  const each = await Promise.all(
    links.map((url) => readOne(url, ports, ctl, hints))
  );
  const context = each.flatMap((one) => one.context);
  return {
    files: each.flatMap((one) => one.files),
    context,
    notes: context.map((words) => pendingFromMedia(words)),
    videos: each.reduce((total, one) => total + one.videos, 0),
    untrusted: each.some((one) => one.untrusted),
  };
}
