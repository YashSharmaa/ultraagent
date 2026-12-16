/**
 * YouTube in its own wire format, for the video-links adapter's tests and `e2e-media` (decision AC4):
 * a watch page that assigns `ytInitialPlayerResponse` as the real one does, with the video's details,
 * its description and its caption tracks, and the caption address answering in the `json3` form. A
 * track can be withheld, as real YouTube withholds one from anything but its own player: then the
 * caption address answers 200 with nothing in it, exactly as it does today.
 */
export interface FakeVideo {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly lengthSeconds: number;
  readonly description: string;
  /** What was said, with its start in seconds. Left out, the page lists no track. */
  readonly captions?: readonly { readonly at: number; readonly text: string }[];
  /** The page lists a track, and its address answers empty (2025 onwards). */
  readonly withheld?: boolean;
  /** `LOGIN_REQUIRED` for an age-gated one, `ERROR` for a gone one. */
  readonly status?: string;
}

function watchPage(video: FakeVideo) {
  const tracks =
    video.captions === undefined
      ? undefined
      : [
          {
            baseUrl: `https://www.youtube.com/api/timedtext?v=${video.id}&ei=fake&exp=xpe&lang=en`,
            name: { simpleText: "English" },
            vssId: ".en",
            languageCode: "en",
            isTranslatable: true,
          },
        ];
  const details = {
    responseContext: { serviceTrackingParams: [] },
    playabilityStatus: { status: video.status ?? "OK", playableInEmbed: true },
    videoDetails: {
      videoId: video.id,
      title: video.title,
      lengthSeconds: String(video.lengthSeconds),
      channelId: "UCfakefakefakefakefakefa",
      shortDescription: video.description,
      author: video.author,
      isLiveContent: false,
    },
  };
  // A video with no captions has no `captions` key at all, as on YouTube's own page.
  const player =
    tracks === undefined
      ? details
      : {
          ...details,
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: tracks,
              audioTracks: [{ captionTrackIndices: [0] }],
            },
          },
        };
  // The real page's script holds braces in strings and more objects after this one.
  return `<!DOCTYPE html><html><head><title>${video.title} - YouTube</title></head><body><script nonce="x">var ytInitialPlayerResponse = ${JSON.stringify(player)};var meta = document.createElement('meta');</script><script>var ytInitialData = {"contents":{"note":"a } in a string { here"}};</script></body></html>`;
}

function json3(video: FakeVideo) {
  return JSON.stringify({
    wireMagic: "pb3",
    events: (video.captions ?? []).map((line, index) => ({
      tStartMs: line.at * 1000,
      dDurationMs: 2000,
      wWinId: index,
      segs: [{ utf8: line.text }],
    })),
  });
}

/** Answers a request to YouTube by its URL, as YouTube would. Undefined when it is not YouTube's. */
export function answerYoutube(
  videos: readonly FakeVideo[],
  url: string
): Response | undefined {
  const parsed = new URL(url);
  if (parsed.hostname !== "www.youtube.com") return undefined;
  if (parsed.pathname === "/watch") {
    const video = videos.find(({ id }) => id === parsed.searchParams.get("v"));
    if (!video) {
      return new Response(
        watchPage({
          id: "",
          title: "",
          author: "",
          lengthSeconds: 0,
          description: "",
          status: "ERROR",
        }),
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    return new Response(watchPage(video), {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  if (parsed.pathname === "/api/timedtext") {
    const video = videos.find(({ id }) => id === parsed.searchParams.get("v"));
    if (!video || video.withheld === true) {
      return new Response("", {
        status: 200,
        headers: { "content-type": "text/html; charset=UTF-8" },
      });
    }
    return new Response(json3(video), {
      status: 200,
      headers: { "content-type": "application/json; charset=UTF-8" },
    });
  }
  return new Response("Not Found", { status: 404 });
}
