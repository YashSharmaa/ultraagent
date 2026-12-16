/**
 * A fake of TypeSafe's `POST /v1/systemone` on a real local server, speaking the wire format from
 * its OpenAPI spec of 2026-11-06. It answers every question it is asked, by its rule, and with
 * nothing scripted, a plain no to every yes or no and the last option of every choice, apart from
 * the few choices whose last option would read as something said (`unscriptedChoices`).
 */
import { createServer } from "node:http";
import type { Server, IncomingMessage } from "node:http";
import { z } from "zod";

const questionSchema = z.looseObject({
  type: z.string(),
  instructions: z.unknown().optional(),
  criteria: z.unknown().optional(),
});

const chanceSchema = z.number();
const nameSchema = z.string();

const requestBodySchema = z.looseObject({
  model: z.string(),
  state: z.unknown(),
  questions: z.record(z.string(), questionSchema),
  assets: z.record(z.string(), z.unknown()).optional(),
});

export type FakeQuestion = z.infer<typeof questionSchema>;

export interface FakeSystemOneCall {
  readonly body: z.infer<typeof requestBodySchema>;
  readonly headers: IncomingMessage["headers"];
  /** The raw bytes of each file part, by part name. */
  readonly files: Readonly<Record<string, Uint8Array>>;
  readonly at: number;
}

/** A chance for a yes or no, or an option's name, for one question. Undefined takes the default. */
type FakeRule = (
  id: string,
  question: FakeQuestion,
  call: FakeSystemOneCall
) => number | string | undefined;

/** Other than a plain answer: a status and its body, or a long wait. */
type FakeOutcome =
  | { readonly status: number; readonly body?: unknown }
  | { readonly hangMs: number };

export interface FakeTypesafe {
  readonly calls: FakeSystemOneCall[];
  /** Anything going to the vendor's host lands here. */
  readonly fetch: typeof fetch;
  /** How each question is answered from here on. */
  rule(next: FakeRule | undefined): void;
  /** What the next calls do instead of answering, oldest first. */
  outcomes(next: readonly FakeOutcome[]): void;
  /**
   * What each call does instead of answering, decided by the call itself until set again, ahead of
   * any queued outcome: undefined lets it go on. A turn makes several requests at once, in no fixed
   * order (SPB2, GNT1), so "the decision model down" fails every one of them, however many, and a
   * failure aimed at one part names it by its questions, never by when it arrives (SXR40).
   */
  failWhen(
    next: ((call: FakeSystemOneCall) => FakeOutcome | undefined) | undefined
  ): void;
  /** Answer as another model, as a moved alias would. */
  answerAs(model: string | undefined): void;
  close(): Promise<void>;
}

const criteriaSchema = z.record(z.string(), z.unknown());

/**
 * What a choice answers with nothing scripted, where its last option would be a reading of the
 * person: the EQ read's last option is a goodbye, so a harness that never scripts it reads as plain
 * (the EQ round, section 2.1). Its yes or no questions take the plain no like any other.
 */
const unscriptedChoices: ReadonlyMap<string, string> = new Map([
  ["reply_needs", "just_the_task"],
]);

function answerFor(
  id: string,
  question: FakeQuestion,
  call: FakeSystemOneCall,
  rule: FakeRule | undefined
) {
  const said = rule?.(id, question, call);
  if (question.type === "choice") {
    const names = Object.keys(
      criteriaSchema.safeParse(question.criteria).data ?? {}
    );
    const named = nameSchema.safeParse(said);
    const fallback = unscriptedChoices.get(id);
    const choice =
      named.success && names.includes(named.data)
        ? named.data
        : fallback !== undefined && names.includes(fallback)
          ? fallback
          : names.at(-1);
    const probabilities = Object.fromEntries(
      names.map((name) => [
        name,
        name === choice ? 0.9 : 0.1 / Math.max(1, names.length - 1),
      ])
    );
    return { type: "choice", choice, confidence: 0.8, probabilities };
  }
  if (question.type === "score") {
    return {
      type: "score",
      score: chanceSchema.safeParse(said).data ?? 0,
      confidence: 0.5,
      legend: {},
      probabilities: {},
    };
  }
  return { type: "noul", noul: chanceSchema.safeParse(said).data ?? 0.02 };
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request)
    chunks.push(z.instanceof(Buffer).parse(chunk));
  return Buffer.concat(chunks);
}

/** A multipart body, read the way a server would, by handing it to a real parser. */
async function parseCall(
  request: IncomingMessage,
  raw: Buffer
): Promise<FakeSystemOneCall> {
  const type = request.headers["content-type"] ?? "";
  if (!type.startsWith("multipart/form-data")) {
    return {
      body: requestBodySchema.parse(JSON.parse(raw.toString("utf8"))),
      headers: request.headers,
      files: {},
      at: Date.now(),
    };
  }
  const form = await new Response(new Uint8Array(raw), {
    headers: { "content-type": type },
  }).formData();
  const files: Record<string, Uint8Array> = {};
  let body: unknown;
  for (const [name, value] of form) {
    if (!(value instanceof Blob)) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- One part at a time, on a test's small form.
    const bytes = new Uint8Array(await value.arrayBuffer());
    if (name === "request") {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } else {
      files[name] = bytes;
    }
  }
  return {
    body: requestBodySchema.parse(body),
    headers: request.headers,
    files,
    at: Date.now(),
  };
}

export async function startFakeTypesafe(): Promise<FakeTypesafe> {
  const calls: FakeSystemOneCall[] = [];
  let rule: FakeRule | undefined;
  let queued: FakeOutcome[] = [];
  let failing:
    | ((call: FakeSystemOneCall) => FakeOutcome | undefined)
    | undefined;
  let actingAs: string | undefined;
  const hanging = new Set<() => void>();

  const server: Server = createServer((request, response) => {
    void (async () => {
      const raw = await readBody(request);
      if (request.headers.authorization !== "Bearer fake-typesafe-key") {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ detail: "Invalid API key." }));
        return;
      }
      const call = await parseCall(request, raw);
      calls.push(call);
      const outcome = failing?.(call) ?? queued.shift();
      if (outcome && "hangMs" in outcome) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, outcome.hangMs);
          const stop = () => {
            clearTimeout(timer);
            resolve();
          };
          hanging.add(stop);
          request.once("close", stop);
        });
      } else if (outcome) {
        response.writeHead(outcome.status, {
          "content-type": "application/json",
        });
        response.end(JSON.stringify(outcome.body ?? { detail: "fake" }));
        return;
      }
      if (response.destroyed) return;
      // What a real request says about images, which the vendor refuses without the header.
      const { assets } = call.body;
      if (assets && request.headers["typesafe-danger-zone-images"] !== "true") {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ detail: "Images are experimental." }));
        return;
      }
      const answers = Object.fromEntries(
        Object.entries(call.body.questions).map(([id, question]) => [
          id,
          answerFor(id, question, call, rule),
        ])
      );
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          model: actingAs ?? call.body.model,
          answers,
          usage: {
            input_tokens: Math.ceil(raw.length / 4),
            output_tokens: Object.keys(answers).length * 3,
          },
        })
      );
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = z.object({ port: z.number() }).parse(address).port;

  return {
    calls,
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      return fetch(`http://127.0.0.1:${String(port)}${url.pathname}`, init);
    },
    rule(next) {
      rule = next;
    },
    outcomes(next) {
      queued = [...next];
    },
    failWhen(next) {
      failing = next;
    },
    answerAs(model) {
      actingAs = model;
    },
    close: async () => {
      for (const stop of hanging) stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
