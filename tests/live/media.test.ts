/**
 * Real voice notes through the real pipeline to the real transcriber, and real speech
 * back. What a fake can only assume: which containers the vendor really refuses, that
 * what the transcoder makes is what it takes, and what it all costs in time.
 *
 *   LIVE=1 pnpm exec vitest run tests/live/media.test.ts
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { prepareInboundMedia } from "@core/media/inbound";
import { renderVoiceReply } from "@core/media/speech";
import { sniffMedia } from "@core/media/sniff";
import { PortError } from "@core/ports/common";
import { scanForCards } from "@core/safety/card-guard";
import type { Ctl } from "@core/ports/common";

// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- A live test is switched on from the shell that runs it.
const { LIVE, OPENAI_API_KEY, PATH } = process.env;
const enabled = LIVE === "1" && Boolean(OPENAI_API_KEY);

const fixture = (name: string) =>
  new Uint8Array(readFileSync(`tests/fixtures/media/${name}`));

const allowingVoiceReplies: typeof controlPlane = (() => {
  const dev = controlPlane.markets.dev;
  if (!dev) throw new Error("The config has no dev market.");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      dev: { ...dev, features: { ...dev.features, voiceReplies: true } },
    },
  };
})();

function realStack() {
  return createComposition({
    file: allowingVoiceReplies,
    registry: adapterRegistry,
    production: false,
    readEnv: (name) => {
      if (name === "OPENAI_API_KEY") return OPENAI_API_KEY;
      return name === "PATH" ? PATH : undefined;
    },
    fetch,
  }).stackFor("dev", { asDeployment: true });
}

function control(): Ctl {
  return { market: "dev", signal: AbortSignal.timeout(60_000) };
}

/** The sentence all of them say, as words, so a test does not hang on punctuation. */
const expectedWords = ["table", "four", "blue heron", "friday"];

function expectHeard(text: string | undefined) {
  const lowered = (text ?? "").toLowerCase();
  for (const word of expectedWords) expect(lowered).toContain(word);
}

describe.skipIf(!enabled)("the voice pipeline, for real", () => {
  it.each([
    ["CAF with AAC, as iMessage sends", "voice-aac.caf"],
    ["CAF with Opus", "voice-opus.caf"],
    ["Opus in Ogg, as Telegram and WhatsApp send", "voice-opus.ogg"],
    ["raw AAC", "voice.aac"],
    ["AMR", "voice.amr"],
    ["3GP", "voice.3gp"],
    ["FLAC", "voice.flac"],
    ["M4A", "voice.m4a"],
    ["MP3", "voice.mp3"],
    ["WAV", "voice.wav"],
    ["WebM", "voice.webm"],
  ])(
    "%s comes back as the right words",
    { timeout: 60_000 },
    async (label, name) => {
      const started = Date.now();
      const prepared = await prepareInboundMedia(
        [{ kind: "voice", bytes: fixture(name) }],
        realStack(),
        control()
      );
      console.log(
        `${label}: ${String(Date.now() - started)} ms to text: ${prepared.spoken ?? "(nothing)"}`
      );
      expect(prepared.problems).toEqual([]);
      expectHeard(prepared.spoken);
    }
  );

  // The transcriber decides how a spoken number is written, and a script would only guess.
  it(
    "hears a card read out, and the guard catches however it was written down",
    { timeout: 60_000 },
    async () => {
      const prepared = await prepareInboundMedia(
        [{ kind: "voice", bytes: fixture("voice-card.ogg") }],
        realStack(),
        control()
      );
      expect(prepared.problems).toEqual([]);
      expect(prepared.cardDataRemoved).toBe(true);
      const kept = prepared.spoken ?? "";
      // What it wrote, with the card gone. The rest of what they said survives.
      console.log(`A card read out, as it is kept: ${kept}`);
      expect(scanForCards(kept).verdict).not.toBe("card");
      expect(kept.replaceAll(/\D/gu, "")).not.toContain("4242424242424242");
      expect(kept.toLowerCase()).toContain("table");
    }
  );

  it(
    "takes a transcode of a CAF note, and refuses the note itself",
    { timeout: 60_000 },
    async () => {
      const stack = realStack();
      const raw = await stack.voice
        .transcribe(
          // Dressed as what it would be accepted as, to see the bytes turned down.
          {
            audio: { bytes: fixture("voice-aac.caf"), mediaType: "audio/mp4" },
          },
          control()
        )
        .then(
          () => "accepted",
          (cause: unknown) =>
            cause instanceof PortError ? cause.code : "other error"
        );
      console.log(`A raw CAF note: ${raw}`);
      expect(raw).toBe("voice.rejected_format");
    }
  );

  it("speaks an M4A for iMessage", { timeout: 60_000 }, async () => {
    const stack = realStack();
    const started = Date.now();
    const file = await renderVoiceReply(
      {
        text: "Your table is booked for Friday at seven thirty.",
        formats: ["audio/x-m4a", "audio/mp4"],
      },
      stack,
      control()
    );
    console.log(
      `M4A reply: ${String(Date.now() - started)} ms, ${String(file.bytes.length)} bytes`
    );
    expect(file.mediaType).toBe("audio/mp4");
    expect(sniffMedia(file.bytes)).toEqual({
      family: "audio",
      container: "m4a",
    });
    const heard = await stack.voice.transcribe(
      { audio: { bytes: file.bytes, mediaType: file.mediaType } },
      control()
    );
    expect(heard.text.toLowerCase()).toContain("friday");
  });

  it("speaks OGG/Opus for Telegram", { timeout: 60_000 }, async () => {
    const stack = realStack();
    const started = Date.now();
    const file = await renderVoiceReply(
      {
        text: "Your table is booked for Friday at seven thirty.",
        formats: ["audio/ogg", "audio/mpeg", "audio/mp4"],
      },
      stack,
      control()
    );
    console.log(
      `OGG reply: ${String(Date.now() - started)} ms, ${String(file.bytes.length)} bytes`
    );
    expect(file.mediaType).toBe("audio/ogg");
    expect(sniffMedia(file.bytes)).toEqual({
      family: "audio",
      container: "ogg",
    });
  });
});
