import { z } from "zod";
import { operatorCookie } from "@shared/identity/operator-access";
import { openOperatorApiRead, sittingOf } from "../_lib/access";
import { frameOf, replayMinutes, streamPoller } from "./_lib/poller";
import type { StreamSubscriber } from "./_lib/poller";
import { marketSchema, readQuery } from "../_lib/query";
import { apiHeaders, refusal } from "../_lib/shape";
import { streamTopics } from "../answers/views";
import type { StreamTopic } from "../answers/views";

const topicSet: ReadonlySet<string> = new Set(streamTopics);

function isTopic(value: string): value is StreamTopic {
  return topicSet.has(value);
}

const fields = {
  topics: z
    .string()
    .regex(/^[a-z]+(?:,[a-z]+){0,7}$/u)
    .default("overview")
    .transform((raw) => [...new Set(raw.split(","))])
    .refine((topics) => topics.every(isTopic))
    .transform((topics) => topics.filter(isTopic)),
  market: marketSchema.optional(),
};

/** Next's compression skips a response marked `no-transform`, and Caddy flushes a stream at once. */
const streamHeaders = {
  ...apiHeaders,
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  "x-accel-buffering": "no",
};

function cookieOf(request: Request) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at !== -1 && part.slice(0, at).trim() === operatorCookie.name) {
      return part.slice(at + 1).trim();
    }
  }
  return "";
}

/**
 * The live feed (decision OV11): a closed list of topics, each an aggregate, a `tick` every 5
 * seconds, a `minute` for each closed minute, and `expired` when the sitting ends. It opens with
 * a ledger row like any other read, and writes one each minute it stays open. No token is ever
 * taken from the address, and a sitting holds at most three streams.
 */
export async function GET(request: Request) {
  const now = Date.now();
  const door = sittingOf(request, now);
  if ("refused" in door) return door.refused;
  const parsed = readQuery(request, fields);
  if ("refused" in parsed) return parsed.refused;
  const poller = streamPoller();
  if (!poller.admits(door.sitting.id)) {
    return refusal(request, "too_many_streams");
  }
  const opened = await openOperatorApiRead(request, "stream", { now });
  if ("refused" in opened) return opened.refused;
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: streamHeaders });
  }
  const lastEventId = request.headers.get("last-event-id");
  const after =
    lastEventId !== null && /^\d{1,12}$/u.test(lastEventId)
      ? Number(lastEventId)
      : undefined;
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const subscriber: StreamSubscriber = {
        sitting: opened.sitting,
        cookie: cookieOf(request),
        topics: new Set(parsed.query.topics),
        market: parsed.query.market,
        send(frame) {
          if (open) controller.enqueue(encoder.encode(frame));
        },
        close() {
          if (!open) return;
          open = false;
          unsubscribe?.();
          controller.close();
        },
      };
      subscriber.send(
        frameOf("hello", {
          v: 1,
          topics: parsed.query.topics,
          market: parsed.query.market ?? null,
          tickSeconds: 5,
          replayMinutes,
        })
      );
      if (after !== undefined) {
        const frames = poller.replay(after, subscriber);
        if (frames === undefined) subscriber.send(frameOf("reset", { v: 1 }));
        else for (const frame of frames) subscriber.send(frame);
      }
      unsubscribe = poller.add(subscriber);
      request.signal.addEventListener("abort", () => {
        subscriber.close();
      });
    },
    cancel() {
      unsubscribe?.();
    },
  });
  return new Response(stream, { status: 200, headers: streamHeaders });
}

export async function HEAD(request: Request) {
  return GET(request);
}
