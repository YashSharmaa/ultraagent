/**
 * The adapter on a real socket, against a fake that parses what really arrives and
 * answers in the vendor's format. The live side of this is in tests/live/media.test.ts.
 */
import { createServer } from "node:http";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { CallUsage, Ctl } from "@core/ports/common";
import { LazyFormResponse } from "@tests/helpers/lazy-response";
import { openaiTranscribeDefinition } from "../definition";

interface Part {
  readonly name: string;
  readonly filename: string | undefined;
  readonly contentType: string | undefined;
  readonly body: Buffer;
}

interface Seen {
  readonly path: string;
  readonly authorization: string | undefined;
  readonly parts: readonly Part[];
  readonly json: unknown;
  readonly raw: Buffer;
}

/** Multipart as the vendor reads it, so a malformed upload fails here too. */
function parseMultipart(body: Buffer, contentType: string): readonly Part[] {
  const boundary = /boundary=(.+)$/u.exec(contentType)?.[1];
  if (!boundary) throw new Error("No boundary, so this is not multipart.");
  const parts: Part[] = [];
  const marker = Buffer.from(`--${boundary}`);
  let at = body.indexOf(marker);
  while (at !== -1) {
    const start = at + marker.length;
    const next = body.indexOf(marker, start);
    if (next === -1) break;
    const section = body.subarray(start + 2, next - 2);
    const split = section.indexOf("\r\n\r\n");
    const head = section.subarray(0, split).toString();
    parts.push({
      name: /name="([^"]+)"/u.exec(head)?.[1] ?? "",
      filename: /filename="([^"]+)"/u.exec(head)?.[1],
      contentType: /content-type: ([^\r\n]+)/iu.exec(head)?.[1],
      body: section.subarray(split + 4),
    });
    at = next;
  }
  return parts;
}

const seen: Seen[] = [];
let script: readonly (() => Response)[] = [];

const server = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const raw = Buffer.concat(chunks);
    const contentType = request.headers["content-type"] ?? "";
    seen.push({
      path: request.url ?? "",
      authorization: request.headers.authorization,
      parts: contentType.startsWith("multipart/")
        ? parseMultipart(raw, contentType)
        : [],
      json: contentType.includes("json")
        ? z.json().parse(JSON.parse(raw.toString()))
        : undefined,
      raw,
    });
    const answer =
      script[seen.length - 1]?.() ?? Response.json({ text: "default answer" });
    const respond = async () => {
      const body = Buffer.from(await answer.arrayBuffer());
      response.writeHead(answer.status, {
        "content-type": answer.headers.get("content-type") ?? "text/plain",
      });
      response.end(body);
    };
    void respond();
  });
});

let origin = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  origin = `http://127.0.0.1:${String(port)}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  seen.length = 0;
  script = [];
});

/** The real adapter, with only the vendor's host pointed at the fake. */
function makePort(
  env: Record<string, string> = { OPENAI_API_KEY: "test-key" }
) {
  return openaiTranscribeDefinition.create({
    env,
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      return fetch(`${origin}${url.pathname}`, init);
    },
    now: Date.now,
    routeFor: (route) => ({ model: `model-for-${route}` }),
    // The deployed seeds' words, as the gate hands every adapter a reader (PRG203).
    prompts: () => Promise.resolve(seedPrompts),
  });
}

const ctl: Ctl = {
  market: "dev",
  signal: new AbortController().signal,
  correlationHash: "PERSON-SENTINEL",
};
const audio = { bytes: new Uint8Array([1, 2, 3, 4]), mediaType: "audio/mp4" };

async function failureOf(work: Promise<unknown>) {
  return work.then(
    () => undefined,
    (cause: unknown) => cause
  );
}

describe("transcribing", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // A built server's host puts a Response of its own on globalThis (Nitro's, since Eve rc.3),
  // whose headers name a form's boundary only once its body has been read. Read the other way
  // round, a voice note went with no boundary and the vendor could not read it (decision HX13).
  it("sends the file with its boundary from a built server too, where the type is known only once the body is", async () => {
    script = [() => Response.json({ text: "book a table" })];
    vi.stubGlobal("Response", LazyFormResponse);
    const transcript = await makePort().transcribe({ audio }, ctl);
    expect(transcript.text).toBe("book a table");
    expect(seen[0]?.parts.find((part) => part.name === "file")?.body).toEqual(
      Buffer.from([1, 2, 3, 4])
    );
  });

  it("sends the file as the vendor reads it, on the model the route names", async () => {
    script = [
      () =>
        Response.json({
          text: "book a table",
          languages: [{ code: "en" }],
        }),
    ];
    const transcript = await makePort().transcribe(
      { audio, languageHints: ["en"] },
      ctl
    );
    expect(transcript).toEqual({ text: "book a table", language: "en" });
    const [request] = seen;
    expect(request?.path).toBe("/v1/audio/transcriptions");
    expect(request?.authorization).toBe("Bearer test-key");
    const field = (name: string) =>
      request?.parts.find((part) => part.name === name);
    expect(field("model")?.body.toString()).toBe("model-for-transcribe");
    expect(field("response_format")?.body.toString()).toBe("json");
    expect(field("languages[]")?.body.toString()).toBe("en");
    expect(field("file")?.filename).toBe("voice.m4a");
    expect(field("file")?.contentType).toBe("audio/mp4");
    expect(field("file")?.body).toEqual(Buffer.from([1, 2, 3, 4]));
  });

  it("names every language it was told, most likely first", async () => {
    await makePort().transcribe({ audio, languageHints: ["hi", "en"] }, ctl);
    const [request] = seen;
    expect(
      request?.parts
        .filter((part) => part.name === "languages[]")
        .map((part) => part.body.toString())
    ).toEqual(["hi", "en"]);
  });

  it("would rather have a transcript than a hint it turned down", async () => {
    // As the vendor answers a language it does not list, such as Punjabi.
    script = [
      () => new Response("{}", { status: 400 }),
      () => Response.json({ text: "heard it" }),
    ];
    const transcript = await makePort().transcribe(
      { audio, languageHints: ["pa"] },
      ctl
    );
    expect(transcript.text).toBe("heard it");
    expect(seen).toHaveLength(2);
    expect(
      seen[1]?.parts.filter((part) => part.name === "languages[]")
    ).toEqual([]);
  });

  it("still says so when it was the audio it turned down", async () => {
    script = [() => new Response("{}", { status: 400 })];
    await expect(makePort().transcribe({ audio }, ctl)).rejects.toMatchObject({
      code: "voice.rejected_format",
    });
    expect(seen).toHaveLength(1);
  });

  it.each([
    [
      "a confident transcript",
      {
        text: "book a table for two",
        logprobs: [{ logprob: -0.01 }, { logprob: -0.02 }],
        usage: { seconds: 2 },
      },
      false,
    ],
    [
      "one that is a guess on average",
      {
        text: "the does you delete cancel level",
        logprobs: [{ logprob: -0.8 }, { logprob: -0.9 }],
        usage: { seconds: 4 },
      },
      true,
    ],
    [
      "one with a run of unlikely tokens in it",
      {
        text: "okay the bike tickets",
        logprobs: [
          { logprob: -0.01 },
          { logprob: -0.01 },
          { logprob: -0.01 },
          { logprob: -1.5 },
        ],
        usage: { seconds: 2 },
      },
      true,
    ],
    [
      "one word for seconds of speech",
      {
        text: "बारिश।",
        logprobs: [{ logprob: -0.01 }],
        usage: { seconds: 5 },
      },
      true,
    ],
    [
      "one that trails off in dots",
      { text: "बॉडी … कैसे …", logprobs: [{ logprob: -0.01 }] },
      true,
    ],
    [
      "a short note, which is not slow",
      { text: "yes", usage: { seconds: 1 } },
      false,
    ],
    ["a vendor that says nothing about it", { text: "book a table" }, false],
    [
      "nothing heard, which has its own path",
      { text: "  ", usage: { seconds: 9 } },
      false,
    ],
  ])("hears the doubt in %s", async (_name, body, unsure) => {
    script = [() => Response.json(body)];
    const transcript = await makePort().transcribe({ audio }, ctl);
    expect(transcript.unsure === true).toBe(unsure);
  });

  it("bills what the vendor says it heard, when nobody here knew how long a note ran", async () => {
    const accounted: (number | undefined)[] = [];
    script = [() => Response.json({ text: "hi", usage: { seconds: 5 } })];
    await makePort().transcribe(
      { audio },
      {
        ...ctl,
        account: (usage) => {
          accounted.push(usage.audioSeconds);
        },
      }
    );
    expect(accounted).toEqual([5]);
  });

  it("leaves out a language it was not told, and nobody's identity goes with it", async () => {
    await makePort().transcribe({ audio }, ctl);
    const [request] = seen;
    expect(request?.parts.map((part) => part.name).toSorted()).toEqual([
      "file",
      "include[]",
      "model",
      "response_format",
    ]);
    expect(request?.raw.includes("PERSON-SENTINEL")).toBe(false);
  });

  it.each([
    ["audio/mp4", "voice.m4a"],
    ["audio/mpeg", "voice.mp3"],
    ["audio/wav", "voice.wav"],
    ["audio/webm", "voice.webm"],
    ["audio/ogg", "voice.ogg"],
  ])(
    "names a %s upload by its format and never by the sender's name",
    async (mediaType, name) => {
      await makePort().transcribe(
        { audio: { bytes: new Uint8Array([1]), mediaType } },
        ctl
      );
      expect(
        seen[0]?.parts.find((part) => part.name === "file")?.filename
      ).toBe(name);
    }
  );

  it("will not send a format the vendor is known to refuse, and says why", async () => {
    const failure = await failureOf(
      makePort().transcribe(
        { audio: { bytes: new Uint8Array([1]), mediaType: "audio/x-caf" } },
        ctl
      )
    );
    expect(failure).toMatchObject({ code: "voice.rejected_format" });
    expect(seen).toEqual([]);
  });

  it("turns the vendor's 400 into a code a caller can act on", async () => {
    script = [
      () =>
        Response.json(
          {
            error: { code: "unsupported_value", message: "Unsupported file." },
          },
          { status: 400 }
        ),
    ];
    const failure = await failureOf(makePort().transcribe({ audio }, ctl));
    expect(failure).toMatchObject({ code: "voice.rejected_format" });
    // No retry: the same file will get the same answer.
    expect(seen).toHaveLength(1);
  });

  it("refuses more than the vendor's limit before sending a byte", async () => {
    const failure = await failureOf(
      makePort().transcribe(
        {
          audio: {
            bytes: new Uint8Array(25 * 1000 * 1000 + 1),
            mediaType: "audio/mp4",
          },
        },
        ctl
      )
    );
    expect(failure).toMatchObject({ code: "voice.too_large" });
    expect(seen).toEqual([]);
  });

  it("tries once more on a failure that passes, and gives up after that", async () => {
    script = [
      () => new Response("busy", { status: 503 }),
      () => Response.json({ text: "second try" }),
    ];
    expect((await makePort().transcribe({ audio }, ctl)).text).toBe(
      "second try"
    );
    expect(seen).toHaveLength(2);

    seen.length = 0;
    script = [
      () => new Response("busy", { status: 503 }),
      () => new Response("busy", { status: 503 }),
      () => Response.json({ text: "never asked" }),
    ];
    const failure = await failureOf(makePort().transcribe({ audio }, ctl));
    expect(failure).toMatchObject({ code: "voice.status", retryable: true });
    expect(seen).toHaveLength(2);
  });

  it("does not retry past its deadline", async () => {
    script = [() => new Response("busy", { status: 500 })];
    await failureOf(
      makePort().transcribe({ audio }, { ...ctl, deadlineAt: Date.now() + 50 })
    );
    expect(seen).toHaveLength(1);
  });

  it("does not take nonsense for a transcript", async () => {
    script = [() => Response.json({ nope: true })];
    const failure = await failureOf(makePort().transcribe({ audio }, ctl));
    expect(failure).toMatchObject({ code: "voice.unreadable" });
  });

  it("stops when told to, and leaves nothing behind to throw later", async () => {
    // On Node 24 a form body's own writer threw into the closed request after a stop, every
    // time, where no caller could catch it, and a server ends on that.
    let thrownLater = 0;
    const keep = () => {
      thrownLater += 1;
    };
    process.on("unhandledRejection", keep);
    try {
      const stop = new AbortController();
      stop.abort();
      const failure = await failureOf(
        makePort().transcribe({ audio }, { ...ctl, signal: stop.signal })
      );
      expect(failure).toBeInstanceOf(PortError);
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    } finally {
      process.off("unhandledRejection", keep);
    }
    expect(thrownLater).toBe(0);
    expect(seen).toEqual([]);
  });

  it("needs its key, and asks for no network without one", async () => {
    const failure = await failureOf(makePort({}).transcribe({ audio }, ctl));
    expect(failure).toMatchObject({ code: "voice.missing_key" });
    expect(seen).toEqual([]);
  });
});

type Listener = (event: { readonly data?: string }) => void;

/** A Realtime socket in the vendor's own event format, answering what it is sent. */
function realtimeFake(input: {
  readonly said?: string;
  readonly pcmBytes?: number;
  readonly fail?: "error" | "close" | "billing";
  readonly saidOnSecondTry?: string;
}) {
  const opened: {
    url: string;
    headers: Readonly<Record<string, string>>;
    sent: unknown[];
  }[] = [];
  const openSocket = (
    url: string,
    init: { readonly headers: Readonly<Record<string, string>> }
  ) => {
    const listeners = new Map<string, Listener[]>();
    const fire = (type: string, data?: string) => {
      for (const listener of listeners.get(type) ?? []) listener({ data });
    };
    const sent: unknown[] = [];
    const record = { url, headers: init.headers, sent };
    const attempt = opened.length;
    opened.push(record);
    setTimeout(() => {
      fire("open");
    }, 1);
    return {
      send(data: string) {
        const event = z
          .looseObject({ type: z.string() })
          .parse(JSON.parse(data));
        record.sent.push(event);
        if (event.type !== "response.create") return;
        setTimeout(() => {
          if (input.fail === "close") {
            fire("close");
            return;
          }
          if (input.fail === "error" || input.fail === "billing") {
            fire(
              "message",
              JSON.stringify({
                type: "error",
                error: {
                  type: "invalid_request_error",
                  code:
                    input.fail === "billing"
                      ? "insufficient_quota"
                      : "server_error",
                  message: "secret upstream detail",
                },
              })
            );
            return;
          }
          const pcm = Buffer.alloc(input.pcmBytes ?? 48_000, 1);
          fire(
            "message",
            JSON.stringify({
              type: "response.output_audio.delta",
              delta: pcm.subarray(0, pcm.length / 2).toString("base64"),
            })
          );
          fire(
            "message",
            JSON.stringify({
              type: "response.output_audio.delta",
              delta: pcm.subarray(pcm.length / 2).toString("base64"),
            })
          );
          const said =
            attempt > 0 && input.saidOnSecondTry !== undefined
              ? input.saidOnSecondTry
              : (input.said ?? "hello there");
          fire(
            "message",
            JSON.stringify({
              type: "response.output_audio_transcript.done",
              transcript: said,
            })
          );
          fire(
            "message",
            JSON.stringify({
              type: "response.done",
              response: {
                status: "completed",
                usage: {
                  input_tokens: 120,
                  output_tokens: 260,
                  input_token_details: { text_tokens: 120, audio_tokens: 0 },
                  output_token_details: { text_tokens: 10, audio_tokens: 250 },
                },
              },
            })
          );
        }, 1);
      },
      close() {
        // The fake has nothing to release.
      },
      addEventListener(type: string, listener: Listener) {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
    };
  };
  return { opened, openSocket };
}

/** The deployed seeds' words (registry batch 6, PRG190), as a server with no rows hands them. */
const prompts = () => Promise.resolve(seedPrompts);

function speaker(fake: ReturnType<typeof realtimeFake>) {
  return openaiTranscribeDefinition.create({
    env: { OPENAI_API_KEY: "test-key" },
    fetch: () => Promise.reject(new Error("speech never fetches")),
    openSocket: fake.openSocket,
    now: Date.now,
    routeFor: (route) => ({ model: `model-for-${route}` }),
    prompts,
  });
}

const sessionOf = (fake: ReturnType<typeof realtimeFake>) =>
  z
    .object({
      session: z.object({
        type: z.string(),
        model: z.string(),
        output_modalities: z.array(z.string()),
        instructions: z.string(),
        audio: z.object({
          output: z.object({
            format: z.object({ type: z.string(), rate: z.number() }),
            voice: z.string(),
          }),
        }),
      }),
    })
    .parse(fake.opened[0]?.sent[0]).session;

describe("speaking, on the Realtime model (decisions VR7, FI8)", () => {
  it("opens the Realtime model with its key, and hands back the note as WAV with its length", async () => {
    const fake = realtimeFake({ said: "Hello there." });
    const spoken = await speaker(fake).speak({ text: "hello there" }, ctl);
    expect(fake.opened[0]?.url).toBe(
      "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini"
    );
    expect(fake.opened[0]?.headers.authorization).toBe("Bearer test-key");
    expect(spoken.mediaType).toBe("audio/wav");
    expect(Buffer.from(spoken.bytes.subarray(0, 4)).toString()).toBe("RIFF");
    expect(Buffer.from(spoken.bytes.subarray(8, 12)).toString()).toBe("WAVE");
    // 48,000 bytes of 16-bit mono at 24 kHz is one second.
    expect(spoken.durationMs).toBeCloseTo(1000, 0);
    expect(spoken.saidAs).toBe("Hello there.");
  });

  it("asks for audio alone, in its best voice, told to read and never to answer", async () => {
    const fake = realtimeFake({ said: "hi" });
    await speaker(fake).speak({ text: "hi" }, ctl);
    const session = sessionOf(fake);
    expect(session).toMatchObject({
      type: "realtime",
      model: "gpt-realtime-2.1-mini",
      output_modalities: ["audio"],
      audio: {
        output: { format: { type: "audio/pcm", rate: 24_000 }, voice: "marin" },
      },
    });
    expect(session.instructions).toContain("never answer it");
    expect(session.instructions).not.toContain("The words are in");
    const types = (fake.opened[0]?.sent ?? []).map(
      (event) => z.object({ type: z.string() }).parse(event).type
    );
    expect(types).toEqual([
      "session.update",
      "conversation.item.create",
      "response.create",
    ]);
  });

  it("carries nobody's identity: only the words go", async () => {
    const fake = realtimeFake({ said: "hi" });
    await speaker(fake).speak({ text: "hi" }, ctl);
    expect(JSON.stringify(fake.opened[0]?.sent)).not.toContain(
      "PERSON-SENTINEL"
    );
  });

  it("says the words softly on a hard day and brightly on good news, and as before otherwise (the EQ round, section 2.5)", async () => {
    const said = async (delivery?: "warm" | "soft" | "bright") => {
      const fake = realtimeFake({ said: "So sorry about Bruno." });
      await speaker(fake).speak(
        { text: "So sorry about Bruno.", delivery },
        ctl
      );
      return sessionOf(fake).instructions;
    };
    const soft = await said("soft");
    expect(soft).toContain("never answer it");
    expect(soft).toContain("gently and calmly");
    expect(soft).not.toContain("a little upbeat");
    const bright = await said("bright");
    expect(bright).toContain("brightly");
    expect(bright).not.toContain("gently");
    const unsaid = await said();
    expect(unsaid).toContain("a little upbeat");
    expect(await said("warm")).toBe(unsaid);
  });

  it("says Hinglish as Hindi, and names any other language", async () => {
    const hinglish = realtimeFake({
      said: "Haan, kal subah 9 baje yaad dila dunga.",
    });
    await speaker(hinglish).speak(
      {
        text: "Haan, kal subah 9 baje yaad dila dunga.",
        language: { code: "hi", romanised: true, mixedWithEnglish: true },
      },
      ctl
    );
    expect(sessionOf(hinglish).instructions).toContain(
      "Never read the Hindi as if it were English"
    );
    const tamil = realtimeFake({ said: "வணக்கம்" });
    await speaker(tamil).speak(
      { text: "வணக்கம்", language: { code: "ta" } },
      ctl
    );
    expect(sessionOf(tamil).instructions).toContain("The words are in Tamil");
  });

  it("tries once more when the model answers the words instead of saying them, then refuses", async () => {
    const strayed = realtimeFake({
      said: "Sure! The dentist is at 9:30, and I can book it for you if you like.",
      saidOnSecondTry: "Dentist at nine thirty, call with Sam at three.",
    });
    const spoken = await speaker(strayed).speak(
      { text: "Dentist at 9:30, call with Sam at 3." },
      ctl
    );
    expect(strayed.opened).toHaveLength(2);
    expect(spoken.saidAs).toBe(
      "Dentist at nine thirty, call with Sam at three."
    );
    const twice = realtimeFake({ said: "I can't help with that." });
    const failure = await failureOf(
      speaker(twice).speak({ text: "Your bill is due on Friday." }, ctl)
    );
    expect(failure).toMatchObject({ code: "voice.not_verbatim" });
    expect(twice.opened).toHaveLength(2);
  });

  it("bills what the vendor reported for the note, each try", async () => {
    const fake = realtimeFake({ said: "hello there" });
    const accounted: CallUsage[] = [];
    await speaker(fake).speak(
      { text: "hello there" },
      { ...ctl, account: (usage) => accounted.push(usage) }
    );
    expect(accounted).toEqual([
      expect.objectContaining({
        kind: "speech",
        model: "gpt-realtime-2.1-mini",
        state: "finished",
        attempt: "first",
        audioSeconds: 1,
        // 120 text in at $0.60, 10 text out at $2.40, 250 audio out at $20, a million.
        costMicros: Math.ceil(120 * 0.6 + 10 * 2.4 + 250 * 20),
      }),
    ]);
    expect(
      openaiTranscribeDefinition.pricing?.(
        accounted[0] ?? { kind: "speech", state: "finished" }
      )
    ).toBe(Math.ceil(120 * 0.6 + 10 * 2.4 + 250 * 20));
  });

  it("reports a vendor failure with a code and nothing from its message", async () => {
    const failed = await failureOf(
      speaker(realtimeFake({ fail: "error" })).speak({ text: "hi" }, ctl)
    );
    expect(failed).toMatchObject({ code: "voice.status" });
    expect(String(failed)).not.toContain("secret upstream detail");
    const billing = await failureOf(
      speaker(realtimeFake({ fail: "billing" })).speak({ text: "hi" }, ctl)
    );
    expect(billing).toMatchObject({ code: "voice.billing" });
    const closed = await failureOf(
      speaker(realtimeFake({ fail: "close" })).speak({ text: "hi" }, ctl)
    );
    expect(closed).toMatchObject({ code: "voice.unreachable" });
  });

  it("refuses more text than one reply holds, and needs a socket and a key, before anything opens", async () => {
    const fake = realtimeFake({});
    expect(
      await failureOf(speaker(fake).speak({ text: "x".repeat(4097) }, ctl))
    ).toMatchObject({ code: "voice.too_long" });
    expect(fake.opened).toHaveLength(0);
    const noSocket = openaiTranscribeDefinition.create({
      env: { OPENAI_API_KEY: "test-key" },
      fetch,
      now: Date.now,
      routeFor: (route) => ({ model: `model-for-${route}` }),
      prompts,
    });
    expect(await failureOf(noSocket.speak({ text: "hi" }, ctl))).toMatchObject({
      code: "voice.unavailable",
    });
    expect(
      await failureOf(makePort({}).speak({ text: "hi" }, ctl))
    ).toMatchObject({
      code: "voice.missing_key",
    });
  });
});

describe("what OpenAI's transcriber cannot give (B2, MTH1)", () => {
  it("says it has no word times, so a timed request moves on instead of coming back untimed", async () => {
    let sent = 0;
    const port = openaiTranscribeDefinition.create({
      env: { OPENAI_API_KEY: "test-key-name-only" },
      fetch: async () => {
        sent += 1;
        return Response.json({ text: "hello" });
      },
      now: () => 0,
      routeFor: () => ({ model: "unused" }),
      prompts,
    });
    const control = { market: "dev", signal: new AbortController().signal };
    const sound = { bytes: new Uint8Array([1, 2, 3]), mediaType: "audio/ogg" };
    await expect(
      port.transcribe({ audio: sound, timed: true }, control)
    ).rejects.toMatchObject({
      code: "adapter.unsupported",
    });
    await expect(
      port.speak({ text: "A long story.", length: "narration" }, control)
    ).rejects.toMatchObject({ code: "adapter.unsupported" });
    expect(sent).toBe(0);
  });
});
