import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import { answerYoutube } from "@tests/helpers/fake-youtube";
import type { FakeVideo } from "@tests/helpers/fake-youtube";
import { chaptersIn, createYoutubePort, videoIdOf } from "../port";

const ctl = { market: "dev", signal: new AbortController().signal };

function portFor(videos: readonly FakeVideo[]) {
  const asked: string[] = [];
  const port = createYoutubePort({
    env: {},
    now: () => 0,
    routeFor: () => ({ model: "none" }),
    fetch: (input) => {
      const url =
        input instanceof Request ? input.url : new URL(String(input)).href;
      asked.push(url);
      return Promise.resolve(
        answerYoutube(videos, url) ?? new Response(null, { status: 404 })
      );
    },
  });
  return { port, asked };
}

const request = (url: string) => ({
  url,
  maxVideoBytes: 0,
  maxTranscriptChars: 4000,
});

describe("YouTube's own pages (decision AC4)", () => {
  it("knows a video's id in every address YouTube uses, and nothing else", () => {
    for (const url of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s",
      "https://youtu.be/dQw4w9WgXcQ?si=abc",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.youtube.com/live/dQw4w9WgXcQ",
    ]) {
      expect(videoIdOf(url)).toBe("dQw4w9WgXcQ");
    }
    for (const url of [
      "https://www.youtube.com/@channel",
      "https://www.youtube.com/playlist?list=PL123",
      "https://evil.example/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
      "javascript:alert(1)",
    ]) {
      expect(videoIdOf(url)).toBeUndefined();
    }
  });

  it("reads chapters a description names, only when they start at 0:00", () => {
    expect(
      chaptersIn("Intro text\n0:00 Intro\n0:05 The cool thing\n00:17 End")
    ).toEqual([
      { atSeconds: 0, text: "Intro" },
      { atSeconds: 5, text: "The cool thing" },
      { atSeconds: 17, text: "End" },
    ]);
    expect(chaptersIn("(0:00) Start\n(1:02:03) Late part")).toEqual([
      { atSeconds: 0, text: "Start" },
      { atSeconds: 3723, text: "Late part" },
    ]);
    expect(chaptersIn("2:00 Not from the start\n3:00 Later")).toEqual([]);
    expect(chaptersIn("Call me at 10:30 tomorrow")).toEqual([]);
  });

  it("reads a video's page and what was said in it, with times", async () => {
    const { port, asked } = portFor([
      {
        id: "abcdefghijk",
        title: "Packing for a monsoon trek",
        author: "Trail Talk",
        lengthSeconds: 125,
        description: "0:00 Why it matters\n0:45 The bag\n1:30 Shoes",
        captions: [
          { at: 0, text: "Rain covers first." },
          { at: 46, text: "A 40 litre bag is plenty." },
        ],
      },
    ]);
    const read = await port.read(request("https://youtu.be/abcdefghijk"), ctl);
    expect(read).toMatchObject({
      site: "YouTube",
      title: "Packing for a monsoon trek",
      channel: "Trail Talk",
      durationSeconds: 125,
      chapters: [
        { atSeconds: 0, text: "Why it matters" },
        { atSeconds: 45, text: "The bag" },
        { atSeconds: 90, text: "Shoes" },
      ],
      transcript: {
        lines: [
          { atSeconds: 0, text: "Rain covers first." },
          { atSeconds: 46, text: "A 40 litre bag is plenty." },
        ],
        automatic: false,
        truncated: false,
      },
    });
    // The page, then the track the page listed: nothing else, and nothing that names the person.
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain("/api/timedtext?");
  });

  it("says a track was withheld when YouTube hands its words only to its own player", async () => {
    const { port } = portFor([
      {
        id: "abcdefghijk",
        title: "Rain",
        author: "Someone",
        lengthSeconds: 60,
        description: "",
        captions: [{ at: 0, text: "Never seen." }],
        withheld: true,
      },
    ]);
    const read = await port.read(
      request("https://www.youtube.com/watch?v=abcdefghijk"),
      ctl
    );
    expect(read.transcript).toBeUndefined();
    expect(read.noTranscript).toBe("withheld");
  });

  it("turns away a video only someone signed in may see, and a gone one", async () => {
    const { port } = portFor([
      {
        id: "abcdefghijk",
        title: "",
        author: "",
        lengthSeconds: 0,
        description: "",
        status: "LOGIN_REQUIRED",
      },
    ]);
    await expect(
      port.read(request("https://youtu.be/abcdefghijk"), ctl)
    ).rejects.toMatchObject({ code: "video_link.turned_away" });
    await expect(
      port.read(request("https://youtu.be/zzzzzzzzzzz"), ctl)
    ).rejects.toMatchObject({ code: "video_link.not_found" });
    await expect(
      port.read(request("https://example.com/x"), ctl)
    ).rejects.toBeInstanceOf(PortError);
  });
});
