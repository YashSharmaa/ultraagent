/**
 * The six stock voices by name and accent (decision DVC5), and the refusal of every other voice
 * whatever a model asks (MTH4): a person's "use Alice" or "a British voice" reaches the adapter as
 * a place in `ELEVENLABS_STOCK_VOICES`, and the adapter speaks only in a voice on that list, the
 * deployment's default among them (SNC1). A cloned or unknown id, a place past the list, or both
 * at once, is refused before anything is sent, and so is a default off the list. Before it first
 * speaks in a voice, ElevenLabs itself must call that voice `premade`. The names are the founders'
 * six, in the env's order; the ids are made up.
 */
import { describe, expect, it } from "vitest";
import type { AdapterEnv, Ctl } from "@core/ports/common";
import { makeNarration, narrationVoiceFor } from "@core/media/narration";
import { elevenlabsVoiceDefinition } from "../definition";

/** The founders' six, as the settings name them, Eric the default. */
const voices = [
  {
    label: "Eric",
    accent: "American",
    about: "smooth and friendly",
    default: true,
  },
  { label: "Sarah", accent: "American", about: "warm and confident" },
  { label: "Will", accent: "American", about: "relaxed and young" },
  { label: "Jessica", accent: "American", about: "bright and playful" },
  { label: "Alice", accent: "British", about: "clear and engaging" },
  { label: "Charlie", accent: "Australian", about: "natural and casual" },
] as const;

const stockIds = [
  "EricVoice0000000001",
  "SarahVoice000000002",
  "WillVoice0000000003",
  "JessicaVoice0000004",
  "AliceVoice000000005",
  "CharlieVoice0000006",
];
/** The deployment's default: Eric, first on the list, as the shared env file holds it. */
const ownVoice = stockIds[0] ?? "";
/** The founder's clone stands for every id nobody listed. */
const clonedVoice = "FoundersClone000099";

function mp3() {
  // An MPEG-1 layer III frame header and a body, enough for the frame walk to read a length.
  const frame = Buffer.alloc(417);
  frame.writeUInt32BE(0xff_fb_90_64, 0);
  return new Response(Buffer.concat(Array.from({ length: 40 }, () => frame)), {
    headers: {
      "content-type": "audio/mpeg",
      "history-item-id": "Hist0000000000000001",
    },
  });
}

/** How the fake vendor answers a voice's record: a category, or a failure. */
type RecordAnswer = { readonly category: string } | "fails";

/**
 * A fake ElevenLabs: speech answers an MP3, recorded in `paths`; a voice's record (`GET
 * /v1/voices/{id}`) answers what `records` says, `premade` by default, recorded in `reads`.
 */
function harness(
  env: AdapterEnv = {
    ELEVENLABS_API_KEY: "test-key-name-only",
    ELEVENLABS_VOICE_ID: ownVoice,
    ELEVENLABS_STOCK_VOICES: stockIds.join(","),
  },
  records: (id: string) => RecordAnswer = () => ({ category: "premade" })
) {
  const paths: string[] = [];
  const reads: string[] = [];
  const clock = { now: 1_000 };
  const port = elevenlabsVoiceDefinition.create({
    env,
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if ((init?.method ?? "GET") === "GET") {
        const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
        reads.push(url.pathname);
        const answer = records(id);
        return Promise.resolve(
          answer === "fails"
            ? new Response("", { status: 503 })
            : Response.json({ voice_id: id, ...answer })
        );
      }
      paths.push(url.pathname);
      return Promise.resolve(mp3());
    },
    now: () => clock.now,
    routeFor: () => ({ model: "unused" }),
  });
  const ctl: Ctl = { market: "au", signal: AbortSignal.timeout(5_000) };
  return { port, ctl, paths, reads, clock };
}

const limits = {
  maxChars: { fast: 40_000, expressive: 3_000 },
  titleMaxChars: 60,
  voices,
};

describe("a stock voice by its name or accent (DVC5)", () => {
  it("finds each of the six by name, by accent, and Eric when nothing is asked", () => {
    const place = (asked: string | undefined) => {
      const found = narrationVoiceFor(asked, voices);
      return found.ok ? found.stockVoice : "refused";
    };
    expect(place(undefined)).toBe(0);
    expect(place("default")).toBe(0);
    expect(place("Eric")).toBe(0);
    expect(place("use Alice")).toBe(4);
    expect(place("Alice's voice")).toBe(4);
    expect(place("sarah")).toBe(1);
    expect(place("Will")).toBe(2);
    expect(place("Jessica")).toBe(3);
    expect(place("Charlie")).toBe(5);
    expect(place("a British voice")).toBe(4);
    expect(place("Australian")).toBe(5);
    // Four are American: the default among them.
    expect(place("an American voice")).toBe(0);
  });

  it("finds nothing for a voice that is none of them, so nothing else reaches the port", () => {
    for (const asked of [
      "Morgan Freeman",
      "my voice",
      "the founder's voice",
      "my own cloned voice",
      clonedVoice,
      "Alice or Sarah",
      "Alicia",
      "a Scottish voice",
    ]) {
      expect(narrationVoiceFor(asked, voices)).toEqual({
        ok: false,
        labels: ["Eric", "Sarah", "Will", "Jessica", "Alice", "Charlie"],
      });
    }
  });

  it("reads a narration in the voice asked for, by its place in the env's list", async () => {
    const { port, ctl, paths } = harness();
    /* oxlint-disable eslint/no-await-in-loop -- One at a time, so each request's path is its own. */
    for (const [asked, id] of [
      [undefined, stockIds[0]],
      ["Alice", stockIds[4]],
      ["a British voice", stockIds[4]],
      ["Charlie", stockIds[5]],
    ] as const) {
      const outcome = await makeNarration(
        { text: "A made-up line.", voice: asked, style: "fast" },
        port,
        limits,
        ctl
      );
      expect(outcome.ok).toBe(true);
      expect(paths.at(-1)).toBe(`/v1/text-to-speech/${id ?? ""}`);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  });
});

describe("no voice outside the list, whatever a model asks (MTH4, DVC5)", () => {
  it("never sends a cloned or unknown voice named in a narration", async () => {
    const { port, ctl, paths } = harness();
    /* oxlint-disable eslint/no-await-in-loop -- Each ask on its own, as a model would make it. */
    for (const asked of [
      clonedVoice,
      "the founder's own voice",
      "Morgan Freeman",
    ]) {
      const outcome = await makeNarration(
        { text: "A made-up line.", voice: asked, style: "fast" },
        port,
        limits,
        ctl
      );
      expect(outcome).toMatchObject({ ok: false, why: "voice_not_listed" });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(paths).toEqual([]);
  });

  it("refuses at the adapter a cloned id, a place past the list, a broken place, and both at once", async () => {
    const { port, ctl, paths } = harness();
    /* oxlint-disable eslint/no-await-in-loop -- Each request on its own, so none hides another. */
    for (const request of [
      { voice: clonedVoice },
      { stockVoice: 6 },
      { stockVoice: -1 },
      { stockVoice: 1.5 },
      { stockVoice: 0, voice: stockIds[0] },
      { stockVoice: 0, voice: clonedVoice },
    ]) {
      await expect(
        port.speak({ text: "A made-up line.", format: "mp3", ...request }, ctl)
      ).rejects.toMatchObject({ code: "voice.not_allowed" });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(paths).toEqual([]);
    // The deployment's default and another listed one still speak.
    await port.speak({ text: "A made-up line.", format: "mp3" }, ctl);
    await port.speak(
      { text: "A made-up line.", format: "mp3", voice: stockIds[2] },
      ctl
    );
    expect(paths).toEqual([
      `/v1/text-to-speech/${ownVoice}`,
      `/v1/text-to-speech/${stockIds[2] ?? ""}`,
    ]);
  });
});

describe("the default voice fails closed (SNC1)", () => {
  const stock = "aaaaaaaa1,bbbbbbbb2";
  const envWith = (voice: string | undefined): AdapterEnv => ({
    ELEVENLABS_API_KEY: "test-key-name-only",
    ELEVENLABS_VOICE_ID: voice,
    ELEVENLABS_STOCK_VOICES: stock,
  });

  it("takes a default off the stock list as missing, and never speaks in it", async () => {
    expect(
      elevenlabsVoiceDefinition.availability(envWith("cccccccc3"))
    ).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["ELEVENLABS_VOICE_ID"],
    });
    // A process that skipped availability still refuses it, before anything is sent.
    const { port, ctl, paths, reads } = harness(envWith("cccccccc3"));
    await expect(
      port.speak({ text: "A made-up line.", format: "mp3" }, ctl)
    ).rejects.toMatchObject({ code: "voice.not_allowed" });
    expect(paths).toEqual([]);
    expect(reads).toEqual([]);
  });

  it("speaks in a default that is on the list", async () => {
    expect(
      elevenlabsVoiceDefinition.availability(envWith("aaaaaaaa1"))
    ).toEqual({ available: true });
    const { port, ctl, paths } = harness(envWith("aaaaaaaa1"));
    await port.speak({ text: "A made-up line.", format: "mp3" }, ctl);
    expect(paths).toEqual(["/v1/text-to-speech/aaaaaaaa1"]);
  });

  it("needs the stock list, every entry shaped like a voice id", () => {
    expect(
      elevenlabsVoiceDefinition.availability({
        ELEVENLABS_API_KEY: "test-key-name-only",
        ELEVENLABS_VOICE_ID: "aaaaaaaa1",
      })
    ).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["ELEVENLABS_VOICE_ID", "ELEVENLABS_STOCK_VOICES"],
    });
    expect(
      elevenlabsVoiceDefinition.availability({
        ...envWith("aaaaaaaa1"),
        ELEVENLABS_STOCK_VOICES: "aaaaaaaa1,not a voice id",
      })
    ).toMatchObject({
      available: false,
      missingEnv: ["ELEVENLABS_STOCK_VOICES"],
    });
  });

  it("asks the doctor to say so when either is set and refused", () => {
    expect(elevenlabsVoiceDefinition.refusedEnvIsError).toEqual([
      "ELEVENLABS_VOICE_ID",
      "ELEVENLABS_STOCK_VOICES",
    ]);
  });
});

describe("ElevenLabs must call the voice premade before it speaks (SNC1)", () => {
  const env: AdapterEnv = {
    ELEVENLABS_API_KEY: "test-key-name-only",
    ELEVENLABS_VOICE_ID: "aaaaaaaa1",
    ELEVENLABS_STOCK_VOICES: `aaaaaaaa1,${clonedVoice}`,
  };

  it("refuses a listed id ElevenLabs calls professional, with nothing sent to speech", async () => {
    const { port, ctl, paths, reads } = harness(env, (id) =>
      id === clonedVoice
        ? { category: "professional" }
        : { category: "premade" }
    );
    await expect(
      port.speak(
        { text: "A made-up line.", format: "mp3", voice: clonedVoice },
        ctl
      )
    ).rejects.toMatchObject({ code: "voice.not_allowed" });
    expect(reads).toEqual([`/v1/voices/${clonedVoice}`]);
    expect(paths).toEqual([]);
    // Asked again, it stays refused without another read: a clone does not become stock.
    await expect(
      port.speak(
        { text: "A made-up line.", format: "mp3", voice: clonedVoice },
        ctl
      )
    ).rejects.toMatchObject({ code: "voice.not_allowed" });
    expect(reads).toHaveLength(1);
    expect(paths).toEqual([]);
  });

  it("speaks in a premade voice, reading its record once for the life of the port", async () => {
    const { port, ctl, paths, reads } = harness(env);
    await port.speak({ text: "A made-up line.", format: "mp3" }, ctl);
    await port.speak({ text: "Another made-up line.", format: "mp3" }, ctl);
    expect(reads).toEqual(["/v1/voices/aaaaaaaa1"]);
    expect(paths).toEqual([
      "/v1/text-to-speech/aaaaaaaa1",
      "/v1/text-to-speech/aaaaaaaa1",
    ]);
  });

  it("refuses when the read fails, and reads again only after 60 seconds", async () => {
    let failing = true;
    const { port, ctl, paths, reads, clock } = harness(env, () =>
      failing ? "fails" : { category: "premade" }
    );
    const say = () =>
      port.speak({ text: "A made-up line.", format: "mp3" }, ctl);
    await expect(say()).rejects.toMatchObject({ code: "voice.not_allowed" });
    // A 503 is tried once more within the call, as every request here is.
    const firstReads = reads.length;
    expect(firstReads).toBeGreaterThan(0);
    failing = false;
    clock.now += 59_000;
    await expect(say()).rejects.toMatchObject({ code: "voice.not_allowed" });
    expect(reads).toHaveLength(firstReads);
    expect(paths).toEqual([]);
    clock.now += 1_000;
    await say();
    expect(reads).toHaveLength(firstReads + 1);
    expect(paths).toEqual(["/v1/text-to-speech/aaaaaaaa1"]);
  });
});
