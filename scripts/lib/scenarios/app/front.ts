/**
 * The app lane's way out (`pnpm test:e2e-app`): every call the server makes to a vendor reaches
 * this front through the trace proxy (`EGRESS_TRACE_PROXY`), which answers the model from a script
 * and hands the Bot API's calls to the fake Telegram. Shared by the lane's built server and its
 * journey (`tests/journeys/app.journey.ts`), so both see the same answers. Moved here unchanged
 * from `scripts/e2e-app.ts`.
 */
import type {
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from "node:http";
import { z } from "zod";
import type { JsonObject } from "../../../../core/control-plane/types.ts";
import {
  responseJson,
  textStreamEvents,
  toolStreamEvents,
} from "../../../../tests/helpers/fake-openai.ts";
import type { FakeTelegram } from "../../../../tests/helpers/fake-telegram.ts";

export type ModelStep =
  | { readonly say: string }
  | { readonly call: string; readonly args: JsonObject };

export const say = (text: string): ModelStep => ({ say: text });
export const call = (name: string, args: JsonObject): ModelStep => ({
  call: name,
  args,
});

interface ScriptedWorld {
  coordinator: ModelStep[];
  /** How many times the coordinator's model was asked anything. */
  asked: number;
}

export const world: ScriptedWorld = { coordinator: [], asked: 0 };

const requestBodySchema = z.looseObject({
  model: z.string().catch("unknown"),
  stream: z.boolean().optional(),
  tools: z.array(z.looseObject({ name: z.string().optional() })).catch([]),
});

const decisionQuestions = z.looseObject({
  questions: z.array(
    z.looseObject({
      name: z.string(),
      type: z.string(),
      choices: z.array(z.looseObject({ value: z.string() })).optional(),
    })
  ),
});

let nextCall = 1;

function respondSse(response: ServerResponse, events: readonly string[]) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(event);
  response.end();
}

function answerDecisions(text: string, response: ServerResponse) {
  const parsed = decisionQuestions.parse(JSON.parse(text));
  const answers = parsed.questions.map((question) => {
    const { name } = question;
    if (name === "route") {
      return { type: "choice", name, choice: "tools", confidence: 1 };
    }
    if (question.type === "choice") {
      const quiet = (question.choices ?? []).find(({ value }) =>
        ["none", "nothing"].includes(value)
      );
      return {
        type: "choice",
        name,
        choice: quiet?.value ?? question.choices?.[0]?.value ?? "none",
        confidence: 1,
      };
    }
    return {
      type: "predicate",
      name,
      probability: name === "needs_words" ? 0.99 : 0.01,
    };
  });
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ answers, usage: { input_tokens: 0, output_tokens: 0 } })
  );
}

function answerResponses(text: string, response: ServerResponse) {
  const parsed = requestBodySchema.parse(JSON.parse(text));
  const tools = parsed.tools.map(({ name }) => name ?? "");
  if (parsed.stream !== true) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(responseJson(parsed.model, "none")));
    return;
  }
  if (!text.includes("personal AI agent")) {
    respondSse(response, textStreamEvents(parsed.model, "none"));
    return;
  }
  world.asked += 1;
  const step = world.coordinator.shift() ?? say("Ok.");
  if ("call" in step) {
    const id = `call_${String(nextCall)}`;
    nextCall += 1;
    respondSse(
      response,
      (tools.includes(step.call)
        ? toolStreamEvents(parsed.model, step.call, JSON.stringify(step.args))
        : textStreamEvents(parsed.model, `NOT OFFERED ${step.call}`)
      ).map((event) => event.replaceAll("call_fake", id))
    );
    return;
  }
  respondSse(response, textStreamEvents(parsed.model, step.say));
}

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(z.instanceof(Buffer).parse(chunk));
  }
  return Buffer.concat(chunks);
}

function headersOf(request: IncomingMessage) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    const text = z.string().safeParse(value);
    if (text.success && name !== "host" && name !== "connection") {
      headers.set(name, text.data);
    }
  }
  return headers;
}

async function pipeThrough(upstream: Response, response: ServerResponse) {
  response.writeHead(upstream.status, {
    "content-type":
      upstream.headers.get("content-type") ?? "application/octet-stream",
  });
  if (upstream.body) {
    for await (const chunk of upstream.body) response.write(chunk);
  }
  response.end();
}

/** The front's own handler: the model from the script, the Bot API from the fake. */
export function appFront(telegram: FakeTelegram): RequestListener {
  return (request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      if (host === "api.openai.com") {
        if (path.endsWith("/decisions")) {
          answerDecisions(body.toString("utf8"), response);
          return;
        }
        answerResponses(body.toString("utf8"), response);
        return;
      }
      if (host === "api.telegram.org") {
        await pipeThrough(
          await telegram.fetch(`https://${host}${path}`, {
            method: request.method ?? "POST",
            headers: headersOf(request),
            body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
          }),
          response
        );
        return;
      }
      response.writeHead(404);
      response.end();
    })().catch(() => {
      response.destroy();
    });
  };
}
