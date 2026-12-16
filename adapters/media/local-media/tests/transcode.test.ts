import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { sniffMedia } from "@core/media/sniff";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type { AudioContainer, TranscodeRequest } from "@core/ports/media";
import { localMediaDefinition } from "../definition";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const fixture = (name: string) =>
  new Uint8Array(readFileSync(`tests/fixtures/media/${name}`));

// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- What compose would hand this adapter on a real host.
const searchPath = process.env.PATH;

const scratch: string[] = [];

function scratchFolder(name: string) {
  const folder = mkdtempSync(join(tmpdir(), `${name}-`));
  scratch.push(folder);
  return folder;
}

afterAll(() => {
  for (const folder of scratch)
    rmSync(folder, { recursive: true, force: true });
});

function makePort(env: Readonly<Record<string, string | undefined>> = {}) {
  return localMediaDefinition.create({
    env: { PATH: searchPath, ...env },
    fetch: () => Promise.reject(new Error("Transcoding needs no network.")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
}

const request = {
  to: "m4a",
  profile: "speech",
  maxSeconds: 600,
  maxMs: 20_000,
} satisfies Partial<TranscodeRequest>;

function transcode(
  bytes: Uint8Array,
  container: AudioContainer,
  overrides: Partial<TranscodeRequest> = {},
  port = makePort()
) {
  return port.transcodeAudio(
    { bytes, container, ...request, ...overrides },
    ctl
  );
}

async function failureOf(work: Promise<unknown>) {
  return work.then(
    () => "transcoded it",
    (cause: unknown) =>
      cause instanceof PortError ? cause.code : "other error"
  );
}

const probeSchema = z.object({
  streams: z.array(
    z.looseObject({
      codec_name: z.string(),
      codec_type: z.string(),
      channels: z.number().optional(),
      sample_rate: z.string().optional(),
    })
  ),
  format: z.looseObject({ format_name: z.string(), duration: z.string() }),
});

/** A second opinion on what came out, from a different program than the one that made it. */
function probe(bytes: Uint8Array) {
  const folder = scratchFolder("probe");
  const path = join(folder, "probe.bin");
  writeFileSync(path, bytes);
  const result = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      path,
    ],
    { encoding: "utf8" }
  );
  return probeSchema.parse(JSON.parse(result.stdout));
}

const voiceFixtures: readonly (readonly [string, string, AudioContainer])[] = [
  ["CAF with AAC inside, as iMessage sends", "voice-aac.caf", "caf"],
  ["CAF with Opus inside", "voice-opus.caf", "caf"],
  ["Opus in Ogg, as Telegram and WhatsApp send", "voice-opus.ogg", "ogg"],
  ["raw AAC", "voice.aac", "aac"],
  ["AMR, as old Android phones send", "voice.amr", "amr"],
  ["3GP", "voice.3gp", "3gp"],
  ["M4A", "voice.m4a", "m4a"],
  ["MP3", "voice.mp3", "mp3"],
  ["WAV", "voice.wav", "wav"],
  ["WebM", "voice.webm", "webm"],
  ["FLAC", "voice.flac", "flac"],
];

const hasTranscoder = spawnSync("ffmpeg", ["-version"]).status === 0;

describe.skipIf(!hasTranscoder)("real voice notes", () => {
  it.each(voiceFixtures)(
    "%s comes out as an M4A a transcriber takes",
    async (_label, name, container) => {
      const original = fixture(name);
      const sniffed = sniffMedia(original);
      expect(sniffed).toEqual({ family: "audio", container });

      const audio = await transcode(original, container);

      expect(audio.mediaType).toBe("audio/mp4");
      expect(audio.truncated).toBe(false);
      expect(sniffMedia(audio.bytes)).toEqual({
        family: "audio",
        container: "m4a",
      });
      const facts = probe(audio.bytes);
      expect(facts.format.format_name).toContain("m4a");
      expect(facts.streams).toHaveLength(1);
      expect(facts.streams[0]).toMatchObject({
        codec_name: "aac",
        codec_type: "audio",
        channels: 1,
        sample_rate: "16000",
      });
      // About as long as what went in, which was a little under four seconds.
      expect(Number(facts.format.duration)).toBeGreaterThan(3.2);
      expect(Number(facts.format.duration)).toBeLessThan(4.6);
    }
  );

  it("makes Ogg Opus when that is what a channel wants", async () => {
    const audio = await transcode(fixture("voice-aac.caf"), "caf", {
      to: "ogg-opus",
      profile: "listening",
    });
    expect(audio.mediaType).toBe("audio/ogg");
    expect(sniffMedia(audio.bytes)).toEqual({
      family: "audio",
      container: "ogg",
    });
    expect(probe(audio.bytes).streams[0]).toMatchObject({ codec_name: "opus" });
  });

  it("cuts a note at the limit and says it did", async () => {
    const audio = await transcode(fixture("voice-aac.caf"), "caf", {
      maxSeconds: 1,
    });
    expect(audio.truncated).toBe(true);
    expect(Number(probe(audio.bytes).format.duration)).toBeLessThan(1.3);
  });

  describe("what the transcoder is handed", () => {
    /** Writes down what it was given, and does what a transcoder would. */
    function binaryThatWritesItDown() {
      const folder = scratchFolder("fake-ffmpeg");
      const binary = join(folder, "ffmpeg");
      writeFileSync(
        binary,
        `#!/bin/sh
env > "${folder}/environment"
printf '%s\n' "$@" > "${folder}/arguments"
for last; do :; done
printf 'made' > "$last"
`,
        { mode: 0o755 }
      );
      const read = (name: string) =>
        readFileSync(join(folder, name), "utf8").split("\n");
      return { binary, read };
    }

    it("is not given a secret from this process, only where to find its codecs", async () => {
      const recording = binaryThatWritesItDown();
      vi.stubEnv("OPENAI_API_KEY", "sk-not-for-a-transcoder");
      try {
        await transcode(
          fixture("voice.m4a"),
          "m4a",
          {},
          makePort({ FFMPEG_PATH: recording.binary })
        );
      } finally {
        vi.unstubAllEnvs();
      }
      const names = recording
        .read("environment")
        .map((line) => line.split("=")[0])
        .filter((name) => name !== "" && name !== undefined);
      expect(names).toContain("PATH");
      expect(names.join("\n")).not.toMatch(/OPENAI|KEY|SECRET|TOKEN|DATABASE/u);
      expect(recording.read("environment").join("\n")).not.toContain(
        "sk-not-for-a-transcoder"
      );
    });

    it("is told how much it may write, however long the input claims to be", async () => {
      const recording = binaryThatWritesItDown();
      await transcode(
        fixture("voice.m4a"),
        "m4a",
        {},
        makePort({ FFMPEG_PATH: recording.binary })
      );
      const given = recording.read("arguments");
      const limit = given.indexOf("-fs");
      expect(limit).toBeGreaterThan(-1);
      expect(Number(given[limit + 1])).toBeLessThanOrEqual(64 * 1024 * 1024);
      expect(given[given.indexOf("-t") + 1]).toBe("600");
      expect(given[given.indexOf("-protocol_whitelist") + 1]).toBe("file");
    });
  });

  it("strips what a recording says about itself", async () => {
    const folder = scratchFolder("tagged");
    const path = join(folder, "tagged.m4a");
    const made = spawnSync("ffmpeg", [
      "-nostdin",
      "-loglevel",
      "error",
      "-i",
      "tests/fixtures/media/voice.m4a",
      "-metadata",
      "title=METADATA-SENTINEL",
      "-c",
      "copy",
      path,
    ]);
    expect(made.status).toBe(0);
    const tagged = new Uint8Array(readFileSync(path));
    expect(Buffer.from(tagged).includes("METADATA-SENTINEL")).toBe(true);
    const audio = await transcode(tagged, "m4a");
    expect(Buffer.from(audio.bytes).includes("METADATA-SENTINEL")).toBe(false);
  });

  it("takes the audio out of a file with video in it", async () => {
    const folder = scratchFolder("video");
    const path = join(folder, "video.mp4");
    const made = spawnSync("ffmpeg", [
      "-nostdin",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=red:s=64x64:d=1",
      "-i",
      "tests/fixtures/media/voice.m4a",
      "-shortest",
      "-c:v",
      "libx264",
      "-c:a",
      "copy",
      path,
    ]);
    expect(made.status).toBe(0);
    const audio = await transcode(new Uint8Array(readFileSync(path)), "m4a");
    expect(probe(audio.bytes).streams.map((s) => s.codec_type)).toEqual([
      "audio",
    ]);
  });

  describe("files built to hurt", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("never follows a playlist or a script dressed up as audio", async () => {
      const requests: string[] = [];
      const server = createServer((incoming, response) => {
        requests.push(incoming.url ?? "");
        response.end("secret");
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      const { port } = z.object({ port: z.number() }).parse(server.address());
      const target = `http://127.0.0.1:${String(port)}/steal`;
      const exploits = [
        // The classic: HLS makes ffmpeg fetch URLs, and a local file through them.
        `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:10.0,\n${target}\n#EXT-X-ENDLIST\n`,
        `ffconcat version 1.0\nfile ${target}\n`,
        `#EXTM3U\n#EXTINF:1,\nconcat:${target}|file:///etc/passwd\n`,
      ];
      /* oxlint-disable eslint/no-await-in-loop -- One after another, so a hit is attributable. */
      for (const exploit of exploits) {
        const bytes = new TextEncoder().encode(exploit);
        expect(sniffMedia(bytes).family).toBe("text");
        // Even if a caller got it wrong, the named demuxer never reads it as a playlist.
        for (const container of ["ogg", "m4a", "aac", "mp3"] as const) {
          expect(await failureOf(transcode(bytes, container))).toBe(
            mediaFailureCodes.unreadable
          );
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      server.closeAllConnections();
      server.close();
      expect(requests).toEqual([]);
    });

    it.each([
      [
        "no audio at all",
        new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0, 0]),
        "ogg",
      ],
      [
        "a CAF header and noise",
        new TextEncoder().encode("caff\u0000\u0001\u0000\u0000 not really"),
        "caf",
      ],
      ["an empty file", new Uint8Array(), "m4a"],
      ["half a note", fixture("voice-aac.caf").subarray(0, 40), "caf"],
    ] as const)(
      "refuses %s, with a code and no crash",
      async (_label, bytes, container) => {
        expect(await failureOf(transcode(bytes, container))).toBe(
          mediaFailureCodes.unreadable
        );
      }
    );

    it("stops at its time limit", async () => {
      expect(
        await failureOf(
          transcode(fixture("voice-aac.caf"), "caf", { maxMs: 1 })
        )
      ).toBe(mediaFailureCodes.timedOut);
    });

    it("leaves nothing behind on disk, whatever happened", async () => {
      const folder = scratchFolder("transcode-scratch");
      vi.stubEnv("TMPDIR", folder);
      await transcode(fixture("voice-aac.caf"), "caf");
      await failureOf(transcode(new Uint8Array([1, 2, 3]), "caf"));
      expect(readdirSync(folder)).toEqual([]);
    });
  });
});

/** A stand-in binary that writes down what it was told, and does nothing. */
function recordingBinary() {
  const folder = scratchFolder("fake-ffmpeg");
  const record = join(folder, "arguments.txt");
  const binary = join(folder, "ffmpeg");
  writeFileSync(
    binary,
    `#!/bin/sh\nfor argument in "$@"; do printf '%s\\n' "$argument" >> "${record}"; done\nexit 1\n`,
    { mode: 0o755 }
  );
  return { binary, record };
}

describe("what the transcoder is asked to do", () => {
  it.each([
    ["caf", "caf"],
    ["aac", "aac"],
    ["ogg", "ogg"],
    ["amr", "amr"],
    ["m4a", "mov"],
    ["3gp", "mov"],
    ["mp3", "mp3"],
    ["wav", "wav"],
    ["aiff", "aiff"],
    ["webm", "matroska"],
    ["flac", "flac"],
  ] as const)(
    "names the %s demuxer and local files only, so nothing gets to choose how it is read",
    async (container, demuxer) => {
      const { binary, record } = recordingBinary();
      await failureOf(
        transcode(
          fixture("voice-aac.caf"),
          container,
          {},
          makePort({ FFMPEG_PATH: binary })
        )
      );
      const args = readFileSync(record, "utf8").trim().split("\n");
      const flag = (name: string) => args[args.indexOf(name) + 1];
      const beforeInput = args.slice(0, args.indexOf("-i"));
      expect(beforeInput).toContain("-protocol_whitelist");
      expect(flag("-protocol_whitelist")).toBe("file");
      expect(beforeInput).toContain("-f");
      expect(flag("-f")).toBe(demuxer);
      // Names of our own, in a folder of its own: nothing a sender typed reaches it.
      expect(flag("-i")).toMatch(/\/voice-[^/]+\/input$/u);
      expect(args).toContain("-nostdin");
      expect(args).toContain("-vn");
      expect(flag("-map_metadata")).toBe("-1");
      expect(args.at(-1)).toMatch(/\/voice-[^/]+\/output\.m4a$/u);
    }
  );
});

describe("a host with no transcoder", () => {
  it("fails with a code the pipeline can explain, and does not crash", async () => {
    const failure = await makePort({ FFMPEG_PATH: "/nonexistent/ffmpeg" })
      .transcodeAudio(
        { bytes: fixture("voice-aac.caf"), container: "caf", ...request },
        ctl
      )
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(failure).toBeInstanceOf(PortError);
    expect(failure).toMatchObject({
      code: mediaFailureCodes.transcoderMissing,
      // So a chain with another transcoder in it moves on to that one.
      retryable: true,
    });
  });
});

describe.skipIf(!hasTranscoder)(
  "one piece of a long recording (B2, MTH2)",
  () => {
    /** The first sample loud enough to be the tone, in ms, from the piece decoded back to PCM. */
    function toneOnsetMs(bytes: Uint8Array) {
      const folder = scratchFolder("onset");
      const input = join(folder, "piece.ogg");
      writeFileSync(input, bytes);
      const decoded = spawnSync(
        "ffmpeg",
        [
          "-v",
          "error",
          "-i",
          input,
          "-f",
          "s16le",
          "-ac",
          "1",
          "-ar",
          "48000",
          "pipe:1",
        ],
        { maxBuffer: 64 * 1024 * 1024 }
      );
      expect(decoded.status).toBe(0);
      const pcm = new Int16Array(
        decoded.stdout.buffer,
        decoded.stdout.byteOffset,
        Math.floor(decoded.stdout.byteLength / 2)
      );
      const peak = pcm.reduce(
        (most, sample) => Math.max(most, Math.abs(sample)),
        0
      );
      const first = pcm.findIndex((sample) => Math.abs(sample) > peak * 0.3);
      return (first / 48_000) * 1000;
    }

    it("starts where it is asked to, within 10 ms, so joined times stay true", async () => {
      // Thirty seconds of silence with a tone from exactly 20.000 s, built here and never committed.
      const folder = scratchFolder("tone");
      const source = join(folder, "tone.wav");
      const made = spawnSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "aevalsrc=if(gte(t\\,20)*lt(t\\,20.5)\\,0.8*sin(2*PI*700*t)\\,0):s=48000:d=30",
        "-y",
        source,
      ]);
      expect(made.status).toBe(0);
      const piece = await transcode(
        new Uint8Array(readFileSync(source)),
        "wav",
        {
          to: "ogg-opus",
          profile: "speech",
          fromSeconds: 7.5,
          maxSeconds: 25,
        }
      );
      expect(piece.truncated).toBe(false);
      expect(Math.abs(toneOnsetMs(piece.bytes) - 12_500)).toBeLessThanOrEqual(
        10
      );
      const whole = await transcode(
        new Uint8Array(readFileSync(source)),
        "wav",
        {
          to: "ogg-opus",
          profile: "speech",
          maxSeconds: 25,
        }
      );
      expect(whole.truncated).toBe(true);
      expect(Math.abs(toneOnsetMs(whole.bytes) - 20_000)).toBeLessThanOrEqual(
        10
      );
    });
  }
);
