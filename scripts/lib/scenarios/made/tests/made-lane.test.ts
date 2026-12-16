/**
 * The made-media lane's own fakes and measures (`scripts/e2e-made.ts`, decisions HKC3 to HKC6):
 * the fake vision look refuses what it was not shown, the fake sound vendor answers on ElevenLabs'
 * wire with tones of the length asked and fails music on purpose, and the band measure tells a bed
 * under the voice from none. Each runs this machine's FFmpeg.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { stillsQuestion } from "@core/media/made-video";
import { isStillsLook, readStillsLook } from "../look.ts";
import {
  bandVolume,
  bedHz,
  fakeSoundVendor,
  moodOfGif,
  probeFile,
  voiceHz,
} from "../media.ts";

const key = { "xi-api-key": ["made", "lane", "test"].join("-") };

function post(
  path: string,
  body: JsonObject,
  headers: Readonly<Record<string, string>> = key
) {
  return new Request(`https://api.elevenlabs.io${path}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("the fake vision look (SNX5)", () => {
  const image =
    '{"type":"input_image","image_url":"data:image/jpeg;base64,AA"}';
  const dropped =
    '{"type":"input_text","text":"[A file they sent earlier. It is no longer attached here. If a note said"}';

  it("knows the look by its question, and nothing else by it", () => {
    expect(isStillsLook(JSON.stringify({ input: stillsQuestion }))).toBe(true);
    expect(isStillsLook("a turn about stills")).toBe(false);
  });

  it("answers as the scenario set when it saw every still", () => {
    const read = readStillsLook(`${image},${image},${image}`, {
      ok: false,
      problem: "a still is blank",
    });
    expect(read).toEqual({
      images: 3,
      dropped: 0,
      answered: { ok: false, problem: "a still is blank" },
    });
  });

  it("refuses what it was not shown, as the real model did 4 times of 4", () => {
    const read = readStillsLook(
      [dropped, dropped, dropped, image, image, image].join(","),
      { ok: true }
    );
    expect(read.images).toBe(3);
    expect(read.dropped).toBe(3);
    expect(read.answered.ok).toBe(false);
  });
});

describe("the fake sound vendor", () => {
  it("refuses a call with no key", async () => {
    const vendor = fakeSoundVendor(mkdtempSync(join(tmpdir(), "made-lane-")));
    const answer = await vendor.answer(
      post("/v1/text-to-speech/x", { text: "hello" }, {})
    );
    expect(answer.status).toBe(401);
  });

  it("speaks a tone as long as the words, and hears those words back in order, timed", async () => {
    const folder = mkdtempSync(join(tmpdir(), "made-lane-"));
    const vendor = fakeSoundVendor(folder);
    const text = "Six bright boxes, one after another, blue and gold first.";
    const spoken = await vendor.answer(
      post("/v1/text-to-speech/MadeLaneStockVoice01", { text })
    );
    const path = join(folder, "spoken.mp3");
    writeFileSync(path, Buffer.from(await spoken.arrayBuffer()));
    expect(probeFile(path).seconds).toBeCloseTo(text.length / 15, 0);
    const heard = z
      .object({
        text: z.string(),
        words: z.array(
          z.object({ text: z.string(), start: z.number(), end: z.number() })
        ),
      })
      .parse(
        await (
          await vendor.answer(
            new Request("https://api.elevenlabs.io/v1/speech-to-text", {
              method: "POST",
              headers: key,
              body: "audio",
            })
          )
        ).json()
      );
    expect(heard.words.map((word) => word.text).join(" ")).toBe(text);
    const ends = heard.words.map((word) => word.end);
    expect(ends).toEqual(ends.toSorted((a, b) => a - b));
    expect(ends.at(-1)).toBeLessThanOrEqual(text.length / 15);
    expect(vendor.calls).toMatchObject({ speech: 1, transcripts: 1 });
  });

  it("fails music on purpose while speech still works, and counts it", async () => {
    const vendor = fakeSoundVendor(mkdtempSync(join(tmpdir(), "made-lane-")));
    vendor.state.failMusic = true;
    const music = await vendor.answer(
      post("/v1/music", { prompt: "soft solo piano", music_length_ms: 3000 })
    );
    expect(music.status).toBe(500);
    const speech = await vendor.answer(
      post("/v1/text-to-speech/x", { text: "still speaking" })
    );
    expect(speech.status).toBe(200);
    expect(vendor.calls).toMatchObject({ music: 1, failed: 1, speech: 1 });
  });
});

/** A voice tone, with a bed tone this many dB under it or none. */
function mix(folder: string, bedUnderDb: number | undefined) {
  const out = join(folder, `mix-${String(bedUnderDb)}.m4a`);
  const voice = `sine=frequency=${String(voiceHz)}:sample_rate=48000:duration=6`;
  const bed = `sine=frequency=${String(bedHz)}:sample_rate=48000:duration=6`;
  const args =
    bedUnderDb === undefined
      ? ["-f", "lavfi", "-i", voice, "-af", "volume=0.2"]
      : [
          "-f",
          "lavfi",
          "-i",
          voice,
          "-f",
          "lavfi",
          "-i",
          bed,
          "-filter_complex",
          `[0]volume=0.2[v];[1]volume=${String(0.2 * 10 ** (-bedUnderDb / 20))}[b];[v][b]amix=inputs=2:normalize=0`,
        ];
  const made = spawnSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    ...args,
    "-c:a",
    "aac",
    out,
  ]);
  if (made.status !== 0) throw new Error("ffmpeg could not mix the tones");
  return out;
}

describe("the bed's band against the voice's", () => {
  it("reads a bed 10 dB under the voice as under it, and no bed as none", () => {
    const folder = mkdtempSync(join(tmpdir(), "made-lane-"));
    const withBed = mix(folder, 10);
    const under =
      bandVolume(withBed, voiceHz, 1, 5) - bandVolume(withBed, bedHz, 1, 5);
    expect(under).toBeGreaterThan(8);
    expect(under).toBeLessThan(13);
    const without = mix(folder, undefined);
    expect(
      bandVolume(without, voiceHz, 1, 5) - bandVolume(without, bedHz, 1, 5)
    ).toBeGreaterThan(20);
  });
});

/** A GIF of two flat bands, top and bottom, as a made GIF's ground fades between them. */
function groundGif(folder: string, name: string, top: string, bottom: string) {
  const out = join(folder, `${name}.gif`);
  const made = spawnSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=${top}:s=480x180:d=0.2`,
    "-f",
    "lavfi",
    "-i",
    `color=c=${bottom}:s=480x180:d=0.2`,
    "-filter_complex",
    "[0][1]vstack",
    out,
  ]);
  if (made.status !== 0) throw new Error("ffmpeg could not draw the ground");
  return out;
}

describe("the mood a made GIF was drawn in (HKV4)", () => {
  it("reads the calm ground as calm and the party ground as party", () => {
    const folder = mkdtempSync(join(tmpdir(), "made-lane-mood-"));
    expect(
      moodOfGif(groundGif(folder, "calm", "0x0f766e", "0x3b82f6")).mood
    ).toBe("calm");
    expect(
      moodOfGif(groundGif(folder, "party", "0x5c25a0", "0xec4899")).mood
    ).toBe("party");
    expect(
      moodOfGif(groundGif(folder, "laugh", "0xeab308", "0xf97316")).mood
    ).toBe("laugh");
  });
});
