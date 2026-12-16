/**
 * The AI label on made audio (B5, decisions MNS2 and VS3): written as ID3v2.3, read back, any
 * other tag taken off, and every read bounded against bytes built to break it.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { silentMp3, vendorTag } from "@tests/helpers/fake-elevenlabs-audio";
import {
  aiAudioTitle,
  isMp3,
  labelMp3,
  mp3DurationMs,
  readMp3Label,
  titleIsLabelled,
} from "../ai-audio-label";

describe("the AI title", () => {
  it("ends with the kind's label, once, after the title's own words", () => {
    expect(aiAudioTitle("Chapter one", "voice", "Narration")).toBe(
      "Chapter one (AI voice)"
    );
    expect(aiAudioTitle("Rain on a tin roof", "sound", "Sound")).toBe(
      "Rain on a tin roof (AI sound effect)"
    );
    expect(aiAudioTitle("Calm piano", "music", "Music")).toBe(
      "Calm piano (AI music)"
    );
    // A label someone wrote in is not ours; ours still ends it.
    expect(aiAudioTitle("Not AI (human voice)", "voice", "Narration")).toBe(
      "Not AI (human voice) (AI voice)"
    );
  });

  it("takes out controls, line breaks and marks that turn text around, and keeps Hindi whole", () => {
    const title = aiAudioTitle(
      "Intro\n\u202Eeciov namuh\u202C\u0000 नमस्ते",
      "voice",
      "Narration"
    );
    expect(title).toBe("Intro eciov namuh नमस्ते (AI voice)");
    expect(titleIsLabelled(title, "voice")).toBe(true);
  });

  it("falls back when nothing is left, and cuts a long title by graphemes", () => {
    expect(aiAudioTitle("\u0000\n ", "voice", "Narration")).toBe(
      "Narration (AI voice)"
    );
    const long = aiAudioTitle("👍🏽".repeat(100), "music", "Music", 60);
    expect(long).toBe(`${"👍🏽".repeat(60)} (AI music)`);
  });
});

describe("labelMp3", () => {
  it("writes the title, performer, comment and AI field, and takes the vendor's tag off", () => {
    const vendor = silentMp3(3, "Vendor title");
    expect(readMp3Label(vendor)?.title).toBe("Vendor title");
    const title = aiAudioTitle("Welcome — स्वागत", "voice", "Narration");
    const labelled = labelMp3(vendor, { title, kind: "voice" });
    expect(labelled).toBeDefined();
    const label = readMp3Label(labelled ?? new Uint8Array());
    expect(label).toEqual({
      title: "Welcome — स्वागत (AI voice)",
      performer: "AI voice",
      comment: "Made with AI",
      aiGenerated: true,
    });
    // Exactly one tag: the audio follows ours directly, and the vendor's title is gone.
    expect(
      Buffer.from(labelled ?? []).includes(
        Buffer.from("Vendor title", "latin1")
      )
    ).toBe(false);
    expect(mp3DurationMs(labelled ?? new Uint8Array())).toBe(
      mp3DurationMs(vendor)
    );
  });

  it("takes off several tags in front and an ID3v1 tag behind", () => {
    const audio = silentMp3(1);
    const v1 = Buffer.alloc(128);
    v1.write("TAGOld title", 0, "latin1");
    const stacked = new Uint8Array(
      Buffer.concat([vendorTag("One"), vendorTag("Two"), audio, v1])
    );
    const labelled = labelMp3(stacked, {
      title: "x (AI music)",
      kind: "music",
    });
    expect(labelled?.length).toBe(
      (labelMp3(audio, { title: "x (AI music)", kind: "music" }) ?? []).length
    );
    expect(
      Buffer.from(labelled ?? []).includes(Buffer.from("Old title", "latin1"))
    ).toBe(false);
  });

  it("labels a cleaned recording as cleaned, naming no performer", () => {
    const labelled = labelMp3(silentMp3(1), {
      title: "Talk (cleaned up by AI)",
      kind: "cleaned",
    });
    expect(readMp3Label(labelled ?? new Uint8Array())).toEqual({
      title: "Talk (cleaned up by AI)",
      comment: "Cleaned up with AI",
      aiGenerated: true,
    });
  });

  it("refuses what is not MPEG audio, so nothing unknown goes out as a labelled MP3", () => {
    const notAudio = [
      new TextEncoder().encode('{"detail":"quota exceeded"}'),
      new Uint8Array([0xff, 0xfb, 0x90]),
      // One lucky sync byte pair with no next frame where it says.
      new Uint8Array([
        0xff,
        0xfb,
        0x90,
        0x64,
        ...Array.from({ length: 500 }, () => 7),
      ]),
      new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0, 0, 0]),
      vendorTag("only a tag"),
    ];
    for (const bytes of notAudio) {
      expect(isMp3(bytes)).toBe(false);
      expect(
        labelMp3(bytes, { title: "t (AI voice)", kind: "voice" })
      ).toBeUndefined();
      expect(mp3DurationMs(bytes)).toBeUndefined();
    }
  });
});

describe("reading is bounded", () => {
  it("a tag that claims more than the file holds ends the read", () => {
    const lying = Buffer.from(vendorTag("x"));
    lying[6] = 0x7f;
    lying[7] = 0x7f;
    lying[8] = 0x7f;
    lying[9] = 0x7f;
    expect(readMp3Label(new Uint8Array(lying))).toBeUndefined();
    expect(isMp3(new Uint8Array(Buffer.concat([lying, silentMp3(1)])))).toBe(
      false
    );
  });

  it("a frame that claims more than its tag ends the read, with nothing invented", () => {
    const tag = Buffer.from(vendorTag("abc"));
    tag.writeUInt32BE(0x7fff_ffff, 14);
    expect(readMp3Label(new Uint8Array(tag))).toEqual({});
  });

  it("a size byte with its high bit set is not syncsafe, so it is no tag", () => {
    const tag = Buffer.from(vendorTag("abc"));
    tag[9] = 0x80;
    expect(readMp3Label(new Uint8Array(tag))).toBeUndefined();
  });

  it("walks thirty minutes of frames quickly and gets the length within a frame", () => {
    const started = performance.now();
    const ms = mp3DurationMs(silentMp3(1800));
    expect(Math.abs((ms ?? 0) - 1_800_000)).toBeLessThan(30);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("garbage between frames is skipped a bounded way, and a long run of it stops the walk", () => {
    const one = silentMp3(1);
    const joined = new Uint8Array(
      Buffer.concat([one, Buffer.alloc(100, 7), one])
    );
    expect(mp3DurationMs(joined)).toBeCloseTo(
      (mp3DurationMs(one) ?? 0) * 2,
      -2
    );
    const stopped = new Uint8Array(
      Buffer.concat([one, Buffer.alloc(10_000, 7), one])
    );
    expect(mp3DurationMs(stopped)).toBe(mp3DurationMs(one));
  });
});

describe("on a real encoder's MP3", () => {
  it("labels FFmpeg's MP3 of a tone, which FFmpeg reads back with our title", () => {
    const folder = mkdtempSync(join(tmpdir(), "b5-label-"));
    const source = join(folder, "tone.mp3");
    const made = spawnSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=4",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      "-metadata",
      "title=Encoder title",
      source,
    ]);
    expect(made.status).toBe(0);
    const bytes = new Uint8Array(readFileSync(source));
    const labelled = labelMp3(bytes, {
      title: "Tone (AI sound effect)",
      kind: "sound",
    });
    expect(labelled).toBeDefined();
    expect(
      Math.abs((mp3DurationMs(labelled ?? new Uint8Array()) ?? 0) - 4000)
    ).toBeLessThan(100);
    const out = join(folder, "labelled.mp3");
    writeFileSync(out, labelled ?? new Uint8Array());
    const probed = spawnSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format_tags",
      "-of",
      "default=noprint_wrappers=1",
      out,
    ]);
    const tags = probed.stdout.toString();
    expect(tags).toContain("TAG:title=Tone (AI sound effect)");
    expect(tags).toContain("TAG:artist=AI");
    expect(commentsProbed(tags)).toEqual(["Made with AI"]);
    expect(tags).not.toContain("Encoder title");
  });
});

/**
 * The COMM frames FFprobe printed, by value. FFmpeg up to 9.0 names a COMM frame with an empty
 * descriptor `comment`; 9.1 names one with a language `comment-<language>` (ours is `eng`), and
 * its demuxer's `legacy_id3v2_comm_keys` brings the bare key back. Our frame is the same either
 * way, so the claim pinned is the same: exactly one comment, and it says "Made with AI".
 */
function commentsProbed(tags: string) {
  return tags
    .split("\n")
    .flatMap(
      (line) => /^TAG:comment(?:-[a-z]{3})?=(.*)$/u.exec(line)?.[1] ?? []
    );
}

describe("reading FFprobe's comment under either FFmpeg's key", () => {
  it("reads FFmpeg 9.0's bare key", () => {
    expect(
      commentsProbed(
        "TAG:title=Tone\nTAG:artist=AI\nTAG:comment=Made with AI\n"
      )
    ).toEqual(["Made with AI"]);
  });

  it("reads FFmpeg 9.1's key with the frame's language", () => {
    expect(
      commentsProbed(
        "TAG:title=Tone\nTAG:artist=AI\nTAG:comment-eng=Made with AI\nTAG:AI_GENERATED=true\n"
      )
    ).toEqual(["Made with AI"]);
  });

  it("reads no comment where there is none, and never another tag's words", () => {
    expect(
      commentsProbed("TAG:title=Made with AI\nTAG:commentary=Made with AI\n")
    ).toEqual([]);
  });
});
