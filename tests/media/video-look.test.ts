/**
 * Video questions with the time (B3, decisions MVQ1 to MVQ7): the index's stills follow the plan's
 * table by length, the close look draws a few stills around each moment and no more, and every
 * time is the still's own.
 */
import { describe, expect, it } from "vitest";
import { timedRecordings, videoMoments } from "@config/settings";
import {
  cardSeenInStills,
  clock,
  hearFilmTimed,
  indexVideo,
  indexWords,
  lookAtMoments,
  lookTimes,
  momentSeconds,
  textTokens,
  visionTokens,
} from "@core/media/video-look";
import type { Ctl } from "@core/ports/common";
import { PortError } from "@core/ports/common";
import type {
  MediaPort,
  ReadVideoRequest,
  TranscodeRequest,
} from "@core/ports/media";
import { spreadTimes, thinned } from "@core/ports/video-schedule";
import type { TranscribeRequest, Transcript } from "@core/ports/voice";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const { spread } = videoMoments;

describe("the index's stills by length (plan 2.4, MVQ1)", () => {
  it("takes one every 2.5 s of a 1-minute video, 24 at most, and no scene stills", () => {
    const made = spreadTimes(60, spread);
    expect(made.rule).toBe("short");
    expect(made.evenAt).toHaveLength(24);
    expect(made.evenAt[0]).toBe(1.25);
    expect((made.evenAt[1] ?? 0) - (made.evenAt[0] ?? 0)).toBeCloseTo(2.5, 5);
    expect(made.scenesPerMinute).toBe(0);
  });

  it("takes 6 a minute of a 5-minute video, plus 1 scene still a minute", () => {
    const made = spreadTimes(300, spread);
    expect(made.rule).toBe("band");
    expect(made.evenAt).toHaveLength(30);
    expect(made.evenAt.slice(0, 3)).toEqual([5, 15, 25]);
    expect(made.scenesPerMinute).toBe(1);
  });

  it("takes 2 a minute of a 30-minute video, plus 1 scene still a minute", () => {
    const made = spreadTimes(30 * 60, spread);
    expect(made.evenAt).toHaveLength(60);
    expect((made.evenAt[1] ?? 0) - (made.evenAt[0] ?? 0)).toBeCloseTo(30, 5);
    expect(made.scenesPerMinute).toBe(1);
  });

  it("takes 1 a minute between 30 and 60 minutes, led by the transcript", () => {
    const made = spreadTimes(45 * 60, spread);
    expect(made.evenAt).toHaveLength(45);
    expect(made.scenesPerMinute).toBe(0);
  });

  it("takes one still a 5-minute chapter of a 90-minute video, and no scene stills", () => {
    const made = spreadTimes(90 * 60, spread);
    expect(made.rule).toBe("chapters");
    expect(made.evenAt).toHaveLength(18);
    expect(made.evenAt[0]).toBe(150);
    expect(made.scenesPerMinute).toBe(0);
  });

  it("thins evenly, first and last kept", () => {
    expect(thinned([1, 2, 3, 4, 5, 6, 7, 8, 9], 3)).toEqual([1, 5, 9]);
    expect(thinned([1, 2], 5)).toEqual([1, 2]);
    expect(thinned([1, 2, 3], 0)).toEqual([]);
  });

  it("fits 30 minutes' stills and their scene stills on one picture", () => {
    const made = spreadTimes(30 * 60, spread);
    expect(made.evenAt.length + 30 * made.scenesPerMinute).toBeLessThanOrEqual(
      videoMoments.indexMostStills
    );
  });
});

describe("the close look's stills (MVQ5)", () => {
  it("draws three around each moment, a dozen at most, inside the film", () => {
    const made = lookTimes([222, 75], 300, videoMoments.look);
    expect(made.moments).toEqual([222, 75]);
    expect(made.stills.map((still) => still.at)).toEqual([
      73.5, 75, 76.5, 220.5, 222, 223.5,
    ]);
    expect(
      lookTimes([10, 20, 30, 40, 50], 300, videoMoments.look).stills
    ).toHaveLength(12);
    const atTheEdges = lookTimes([0, 299.9], 300, videoMoments.look);
    expect(
      atTheEdges.stills.every((still) => still.at >= 0 && still.at < 300)
    ).toBe(true);
  });

  it("never draws two stills a third of a second apart", () => {
    const made = lookTimes([100, 100.2, 101.5], 300, videoMoments.look);
    const times = made.stills.map((still) => still.at);
    const gaps = times.slice(1).map((time, at) => time - (times[at] ?? 0));
    expect(gaps.every((gap) => gap >= 0.34)).toBe(true);
  });

  it("reads a moment as the model writes it", () => {
    expect(momentSeconds("3:42")).toBe(222);
    expect(momentSeconds("1:02:07")).toBe(3727);
    expect(momentSeconds("75")).toBe(75);
    expect(momentSeconds(75.5)).toBe(75.5);
    expect(momentSeconds("soon")).toBeUndefined();
    expect(momentSeconds(-1)).toBeUndefined();
    expect(clock(222.4)).toBe("3:42");
    expect(clock(3727)).toBe("1:02:07");
  });
});

describe("what a question costs (the plan's tokens)", () => {
  it("prices a 512 still at about 173 tokens and a 1024 still at about 692", () => {
    expect(visionTokens(512, 288, videoMoments.visionTokens)).toBe(173);
    expect(visionTokens(1024, 576, videoMoments.visionTokens)).toBe(692);
    // A picture past the patch cap is scaled down by the vendor, so it costs the cap.
    expect(visionTokens(2560, 2560, videoMoments.visionTokens)).toBe(1844);
    expect(textTokens("abcd".repeat(10))).toBe(10);
  });
});

/** A fake media port: the times asked for come back as stills, each at exactly that time. */
function fakeMedia(durationSeconds: number, seen: ReadVideoRequest[]) {
  const media: Pick<MediaPort, "readVideo" | "transcodeAudio"> = {
    readVideo: (request) => {
      seen.push(request);
      const times =
        request.at ??
        (request.spread
          ? spreadTimes(durationSeconds, request.spread).evenAt
          : [1]);
      const inside = times.filter((at) => at < durationSeconds);
      return Promise.resolve({
        durationSeconds,
        frames: [...inside, ...(request.spread ? [222.2] : [])]
          .slice(0, request.maxFrames)
          .map((at) => ({
            atSeconds: at,
            scene: at === 222.2 ? true : undefined,
            bytes: new Uint8Array([at]),
            mediaType: "image/jpeg" as const,
            width: request.maxSidePx,
            height: Math.round((request.maxSidePx * 9) / 16),
          })),
        sheet: {
          bytes: new Uint8Array([1]),
          mediaType: "image/jpeg",
          width: 2560,
          height: 1600,
          columns: 6,
        },
        sceneChangesAt: [222],
        truncated: false,
      });
    },
    transcodeAudio: (request: TranscodeRequest) =>
      Promise.resolve({
        bytes: new Uint8Array(request.bytes.byteLength > 0 ? [1, 2, 3] : []),
        mediaType: "audio/ogg",
        truncated: false,
      }),
  };
  return media;
}

const spokenAt75: Transcript = {
  text: "the price is ninety nine",
  durationMs: 300_000,
  words: "the price is ninety nine".split(" ").map((text, at) => ({
    text,
    startMs: 75_000 + at * 300,
    endMs: 75_000 + at * 300 + 280,
    speaker: "speaker_0",
  })),
};

describe("pass 1, the index (MVQ1 to MVQ3)", () => {
  it("asks for the spread and no sound, and hears the film with its times", async () => {
    const seen: ReadVideoRequest[] = [];
    const asked: TranscribeRequest[] = [];
    const index = await indexVideo(
      { bytes: new Uint8Array([9]), container: "mp4" },
      {
        media: fakeMedia(300, seen),
        voice: {
          transcribe: (request) => {
            asked.push(request);
            return Promise.resolve(spokenAt75);
          },
        },
      },
      videoMoments,
      timedRecordings,
      ctl
    );
    expect(seen[0]?.spread).toBe(videoMoments.spread);
    expect(seen[0]?.sound).toBe("none");
    expect(seen[0]?.maxSidePx).toBe(512);
    expect(asked[0]?.timed).toBe(true);
    expect(index.timed).toBe(true);
    expect(index.transcript).toContain("[01:15] the price is ninety nine");
    expect(index.stills.filter((still) => still.scene)).toEqual([
      { at: 222.2, scene: true },
    ]);
    expect(indexWords(index)).toContain("The picture changes at 3:42.");
  });

  it("says when no transcriber here gives times, and cites none", async () => {
    const index = await indexVideo(
      { bytes: new Uint8Array([9]), container: "mp4" },
      {
        media: fakeMedia(300, []),
        voice: {
          transcribe: (request) =>
            request.timed === true
              ? Promise.reject(
                  new PortError("adapter.unsupported", "no times here")
                )
              : Promise.resolve({ text: "the price is ninety nine" }),
        },
      },
      videoMoments,
      timedRecordings,
      ctl
    );
    expect(index.timed).toBe(false);
    expect(index.transcript).toBe("");
    expect(index.untimedWords).toBe("the price is ninety nine");
  });

  it("indexes a range of a long film by the range's own length", async () => {
    const seen: ReadVideoRequest[] = [];
    const index = await indexVideo(
      {
        bytes: new Uint8Array([9]),
        container: "mp4",
        range: { fromSeconds: 4 * 3600, toSeconds: 4 * 3600 + 300 },
      },
      {
        media: fakeMedia(5 * 3600, seen),
        voice: { transcribe: () => Promise.resolve(spokenAt75) },
      },
      videoMoments,
      timedRecordings,
      ctl
    );
    expect(seen[0]?.spread).toBeUndefined();
    expect(seen[0]?.at?.[0]).toBe(4 * 3600 + 5);
    expect(seen[0]?.at).toHaveLength(30);
    expect(index.range).toEqual({ fromSeconds: 14_400, toSeconds: 14_700 });
    // The words at 1:15 are outside the range, so they are not the range's.
    expect(index.transcript).toBe("");
  });
});

describe("pass 2, the close look (MVQ5)", () => {
  it("asks for sharp stills at the times around each moment, each labelled with its own time", async () => {
    const seen: ReadVideoRequest[] = [];
    const looked = await lookAtMoments(
      { bytes: new Uint8Array([9]), container: "mp4", moments: [222, 75] },
      fakeMedia(300, seen),
      videoMoments,
      ctl
    );
    expect(seen[0]?.maxSidePx).toBe(1024);
    expect(seen[0]?.sound).toBe("none");
    expect(seen[0]?.maxFrames).toBe(12);
    expect(looked.stills.map((still) => [still.at, still.moment])).toEqual([
      [73.5, 75],
      [75, 75],
      [76.5, 75],
      [220.5, 222],
      [222, 222],
      [223.5, 222],
    ]);
  });

  it("draws a moment past the end at the film's last moment", async () => {
    const looked = await lookAtMoments(
      { bytes: new Uint8Array([9]), container: "mp4", moments: [900] },
      fakeMedia(300, []),
      videoMoments,
      ctl
    );
    expect(looked.stills.map((still) => still.at)).toEqual([298.45, 299.95]);
  });
});

describe("a film in chat heard with its times (MVQ3)", () => {
  it("gives [mm:ss] runs from the words' own times", async () => {
    const heard = await hearFilmTimed(
      { bytes: new Uint8Array([1]), mediaType: "audio/mp4", truncated: false },
      { transcribe: () => Promise.resolve(spokenAt75) },
      undefined,
      videoMoments.segments,
      ctl
    );
    expect(heard?.lines).toBe("[01:15] the price is ninety nine");
  });

  it("is undefined where the transcriber gave no times, so the squeezed sound is heard", async () => {
    const heard = await hearFilmTimed(
      { bytes: new Uint8Array([1]), mediaType: "audio/mp4", truncated: false },
      { transcribe: () => Promise.resolve({ text: "no times" }) },
      undefined,
      videoMoments.segments,
      ctl
    );
    expect(heard).toBeUndefined();
  });
});

/** Stills and a stand-in page reader for the card check (MY1). */
const lookCard = ["5555", "5555", "5555", "4444"].join(" ");
const still = (at: number) => ({
  bytes: new Uint8Array([0xff, 0xd8, at]),
  mediaType: "image/jpeg" as const,
});
const reader = (answers: readonly (string | Error)[]) => {
  let calls = 0;
  return {
    calls: () => calls,
    port: {
      model: "stand-in",
      read: () => {
        const answer = answers[calls] ?? "";
        calls += 1;
        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve({ text: answer, ms: 1, model: "stand-in" });
      },
    },
  };
};

describe("a card in a close look's stills (decision MY1)", () => {
  it("is seen in any still, and reading stops there", async () => {
    const seen = reader(["A menu board", `Pay with ${lookCard}`, "never read"]);
    await expect(
      cardSeenInStills(seen.port, [still(1), still(2), still(3)])
    ).resolves.toBe("card");
    expect(seen.calls()).toBe(2);
  });

  it("passes stills that show none", async () => {
    const seen = reader(["A menu board", "Tickets 12.50 and 8.00"]);
    await expect(
      cardSeenInStills(seen.port, [still(1), still(2)])
    ).resolves.toBe("clean");
  });

  // Until KG1 a still whose read failed was passed, as a photo's was.
  it("holds the stills back at a still whose read failed (KG1)", async () => {
    const seen = reader([new Error("host down"), "Tickets 12.50 and 8.00"]);
    await expect(
      cardSeenInStills(seen.port, [still(1), still(2)])
    ).resolves.toBe("unchecked");
  });
});
