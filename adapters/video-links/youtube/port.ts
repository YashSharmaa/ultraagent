/**
 * A YouTube video, read from its own watch page as any reader fetches it (decision AC4): its title,
 * channel, length and description, the chapters its description names, and what was said in it
 * where the page hands a caption track over. The request says what it is ("PageReader"), as our own
 * page reader does, and asks for nothing a reader is not given.
 *
 * Since 2025 YouTube hands a caption track's words only to its own player, which proves itself with
 * a token its page's scripts make. Nothing here makes one, names another app, or fetches the film's
 * streams: a track that comes back empty is "withheld", and the person hears that plainly.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  notHandled,
  videoLinkNotFound,
  videoLinkTurnedAway,
} from "@core/ports/video-links";
import type {
  TimedLine,
  VideoLinkPort,
  VideoLinkRead,
  VideoLinkRequest,
} from "@core/ports/video-links";

const origin = "https://www.youtube.com";
const userAgent = "Mozilla/5.0 (compatible; PageReader/1.0)";
/** A watch page is about 1.4 MB of markup; past this it is not one. */
const maxPageBytes = 4 * 1024 * 1024;
const maxTrackBytes = 2 * 1024 * 1024;
const maxDescriptionChars = 2500;
const videoId = /^[A-Za-z0-9_-]{11}$/u;
const watchHosts: ReadonlySet<string> = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
]);

/** The video's id, from any address YouTube uses for one. Undefined for a channel or a list. */
export function videoIdOf(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname.toLowerCase();
  const [first = "", second = ""] = url.pathname.split("/").filter(Boolean);
  const candidate =
    host === "youtu.be"
      ? first
      : !watchHosts.has(host)
        ? undefined
        : first === "watch"
          ? (url.searchParams.get("v") ?? undefined)
          : ["shorts", "live", "embed", "v"].includes(first)
            ? second
            : undefined;
  return candidate !== undefined && videoId.test(candidate)
    ? candidate
    : undefined;
}

const textSchema = z.looseObject({
  simpleText: z.string().optional(),
  runs: z.array(z.looseObject({ text: z.string() })).optional(),
});

const playerSchema = z.looseObject({
  playabilityStatus: z
    .looseObject({ status: z.string().optional() })
    .optional(),
  videoDetails: z
    .looseObject({
      videoId: z.string().optional(),
      title: z.string().optional(),
      author: z.string().optional(),
      lengthSeconds: z.string().optional(),
      shortDescription: z.string().optional(),
    })
    .optional(),
  captions: z
    .looseObject({
      playerCaptionsTracklistRenderer: z
        .looseObject({
          captionTracks: z
            .array(
              z.looseObject({
                baseUrl: z.string(),
                languageCode: z.string().optional(),
                kind: z.string().optional(),
                name: textSchema.optional(),
              })
            )
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

type Player = z.infer<typeof playerSchema>;

/** The JSON object a page assigns to this name, read by matching braces outside strings. */
function assignedObject(page: string, name: string) {
  const marker = page.indexOf(`${name} = {`);
  const start = marker === -1 ? -1 : page.indexOf("{", marker);
  if (start === -1) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let at = start; at < page.length; at += 1) {
    const char = page[at];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed: unknown = JSON.parse(page.slice(start, at + 1));
          return parsed;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

/** "1:02:03" or "02:03" as seconds. */
function secondsOf(stamp: string) {
  const parts = stamp.split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return undefined;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

const stampFirst =
  /^[-–•\s]*\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s*[-–:|]?\s*(\S.{0,119})$/u;
const stampLast =
  /^(\S.{0,119}?)\s*[-–:|]?\s*\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?$/u;

/**
 * Chapters as a description names them, one to a line with its time first or last. YouTube's own
 * rule is that they start at 0:00 and there are at least three; two is taken here too.
 */
export function chaptersIn(description: string): readonly TimedLine[] {
  const lines: TimedLine[] = [];
  for (const raw of description.split("\n")) {
    const line = raw.trim();
    const first = stampFirst.exec(line);
    const last = first ? undefined : stampLast.exec(line);
    const stamp = first?.[1] ?? last?.[2];
    const title = (first?.[2] ?? last?.[1])?.trim();
    const at = stamp === undefined ? undefined : secondsOf(stamp);
    if (at === undefined || title === undefined || title === "") continue;
    lines.push({ atSeconds: at, text: title });
  }
  const ordered = lines.every(
    (line, index) =>
      index === 0 || line.atSeconds > (lines[index - 1]?.atSeconds ?? 0)
  );
  return lines.length >= 2 && ordered && lines[0]?.atSeconds === 0 ? lines : [];
}

type Track = NonNullable<
  NonNullable<
    NonNullable<Player["captions"]>["playerCaptionsTracklistRenderer"]
  >["captionTracks"]
>[number];

function englishOf(list: readonly Track[]) {
  return list.find((track) => track.languageCode?.startsWith("en"));
}

/** The track a person would choose: English made by hand, then any by hand, then YouTube's own. */
function trackOf(player: Player) {
  const tracks =
    player.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
  const byHand = tracks.filter((track) => track.kind !== "asr");
  return englishOf(byHand) ?? byHand[0] ?? englishOf(tracks) ?? tracks[0];
}

const json3Schema = z.looseObject({
  events: z
    .array(
      z.looseObject({
        tStartMs: z.number().optional(),
        segs: z
          .array(z.looseObject({ utf8: z.string().optional() }))
          .optional(),
      })
    )
    .optional(),
});

/** A track in YouTube's json3 form, as lines with their times, cut at `maxChars`. */
function linesOfTrack(body: string, maxChars: number) {
  const parsed = json3Schema.safeParse(JSON.parse(body));
  if (!parsed.success) return undefined;
  const lines: TimedLine[] = [];
  let used = 0;
  let truncated = false;
  for (const event of parsed.data.events ?? []) {
    const text = (event.segs ?? [])
      .map((seg) => seg.utf8 ?? "")
      .join("")
      .replaceAll(/\s+/gu, " ")
      .trim();
    if (text === "") continue;
    if (used + text.length > maxChars) {
      truncated = true;
      break;
    }
    used += text.length;
    lines.push({ atSeconds: Math.floor((event.tStartMs ?? 0) / 1000), text });
  }
  return { lines, truncated };
}

async function bodyOf(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A body is read a chunk at a time, up to a cap. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new PortError(
        videoLinkNotFound,
        "That page is far larger than a video's."
      );
    }
    chunks.push(value);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return Buffer.concat(chunks).toString("utf8");
}

export function createYoutubePort(deps: AdapterDeps): VideoLinkPort {
  const get = (url: string, ctl: Ctl) =>
    deps.fetch(url, {
      headers: { "user-agent": userAgent, "accept-language": "en" },
      redirect: "manual",
      signal: ctl.signal,
    });

  async function transcriptOf(
    player: Player,
    request: VideoLinkRequest,
    ctl: Ctl
  ): Promise<Pick<VideoLinkRead, "transcript" | "noTranscript">> {
    const track = trackOf(player);
    if (!track) return { noTranscript: "none_offered" };
    // Only YouTube's own caption address, as the page lists it.
    if (!track.baseUrl.startsWith(`${origin}/api/timedtext?`)) {
      return { noTranscript: "not_read" };
    }
    try {
      const answer = await get(`${track.baseUrl}&fmt=json3`, ctl);
      if (!answer.ok) return { noTranscript: "withheld" };
      const body = (await bodyOf(answer, maxTrackBytes)).trim();
      // An empty answer is the player's token missing: the words are its alone.
      if (body === "") return { noTranscript: "withheld" };
      const read = linesOfTrack(body, request.maxTranscriptChars);
      if (!read || read.lines.length === 0) return { noTranscript: "withheld" };
      return {
        transcript: {
          lines: read.lines,
          automatic: track.kind === "asr",
          language: track.languageCode,
          truncated: read.truncated,
        },
      };
    } catch {
      return { noTranscript: "not_read" };
    }
  }

  return {
    handles: (url) => videoIdOf(url) !== undefined,
    async read(request, ctl) {
      const id = videoIdOf(request.url);
      if (id === undefined) throw notHandled(request.url);
      const page = await get(`${origin}/watch?v=${id}&hl=en`, ctl);
      if (page.status === 404) {
        throw new PortError(videoLinkNotFound, "YouTube has no such video.");
      }
      if (page.status !== 200) {
        throw new PortError(
          videoLinkTurnedAway,
          `YouTube answered ${String(page.status)}.`,
          { retryable: page.status >= 500 }
        );
      }
      const markup = await bodyOf(page, maxPageBytes);
      const parsed = playerSchema.safeParse(
        assignedObject(markup, "ytInitialPlayerResponse")
      );
      if (!parsed.success) {
        throw new PortError(
          videoLinkTurnedAway,
          "YouTube's page did not show the video to a reader."
        );
      }
      const player = parsed.data;
      const status = player.playabilityStatus?.status;
      if (status === "ERROR") {
        throw new PortError(
          videoLinkNotFound,
          "That video is gone or private."
        );
      }
      if (status === "LOGIN_REQUIRED" || status === "UNPLAYABLE") {
        throw new PortError(
          videoLinkTurnedAway,
          "YouTube shows that video only to someone signed in."
        );
      }
      const details = player.videoDetails;
      const description = details?.shortDescription ?? "";
      const length = Number(details?.lengthSeconds ?? "");
      return {
        site: "YouTube",
        url: `${origin}/watch?v=${id}`,
        title: details?.title,
        channel: details?.author,
        durationSeconds:
          Number.isFinite(length) && length > 0 ? length : undefined,
        description:
          description === ""
            ? undefined
            : description.slice(0, maxDescriptionChars),
        chapters: chaptersIn(description),
        ...(await transcriptOf(player, request, ctl)),
      };
    },
  };
}
