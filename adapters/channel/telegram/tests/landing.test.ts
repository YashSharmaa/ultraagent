/**
 * Whether a Telegram send that failed may have landed (OR-RESULTS-ONCE, decision RW1), on the
 * installed undici and real sockets, never Telegram: a connection refused and a name that does not
 * resolve never wrote the request (`not_sent`); a socket closed after the request was read, a 5xx and
 * an answer nobody can read may each have landed (`unknown`). A `say` that breaks off part way comes
 * back with the bubbles that landed before it, so a later try sends only the rest. T6 still holds:
 * the adapter itself never sends again anything that may have landed. Made-up tokens and chats.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChannelSendError, sendFailureOf } from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { createTelegramPort } from "../port";
import { BotApiError, createBotApi } from "../wire";

const token = "777003:landing-test-token-never-to-appear";
const ctl = () => ({ market: "us", signal: AbortSignal.timeout(10_000) });
const conversation = { channel: "telegram" as const, conversationId: "4242" };

/** Where a server listens, read as its address says. */
function portOf(server: Server) {
  return z.object({ port: z.number() }).parse(server.address()).port;
}

/** A port that was listening a moment ago and is closed now: connecting to it is refused. */
async function closedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = portOf(server);
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
}

let resetting: Server;
let resetOrigin = "";
let answering: Server;
let answeringOrigin = "";
let answer = { status: 500, body: "{}" };
let refusedOrigin = "";

/** The real fetch, pointed at a local origin instead of Telegram's, as the egress proxy does. */
function towards(origin: string): typeof fetch {
  return (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString()
    );
    return fetch(`${origin}${url.pathname}`, init);
  };
}

beforeAll(async () => {
  // Reads the whole request, then closes the socket with no answer: it may well have landed.
  resetting = createServer((request) => {
    request.on("data", () => undefined);
    request.on("end", () => {
      request.socket.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    resetting.listen(0, "127.0.0.1", resolve);
  });
  resetOrigin = `http://127.0.0.1:${String(portOf(resetting))}`;
  answering = createServer((request, response) => {
    request.on("data", () => undefined);
    request.on("end", () => {
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => {
    answering.listen(0, "127.0.0.1", resolve);
  });
  answeringOrigin = `http://127.0.0.1:${String(portOf(answering))}`;
  refusedOrigin = `http://127.0.0.1:${String(await closedPort())}`;
});

afterAll(async () => {
  await Promise.all(
    [resetting, answering].map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => {
            resolve();
          });
        })
    )
  );
});

async function failureOf(fetchVia: typeof fetch) {
  const api = createBotApi({ token, fetch: fetchVia });
  try {
    await api.call(
      "sendMessage",
      { chat_id: "4242", text: "made-up words" },
      z.looseObject({ message_id: z.number() }),
      AbortSignal.timeout(10_000)
    );
  } catch (cause) {
    if (cause instanceof BotApiError) return cause;
    throw cause;
  }
  throw new Error("it did not fail");
}

describe("what a failed Telegram send may have done (RW1)", () => {
  it("never wrote the request when the connection is refused", async () => {
    const failed = await failureOf(towards(refusedOrigin));
    expect(failed.kind).toBe("unreachable");
    expect(failed.landing).toBe("not_sent");
    // The cause, which could quote the URL and its token, is not kept.
    expect(failed.cause).toBeUndefined();
    expect(JSON.stringify(failed)).not.toContain(token);
  });

  it("never wrote the request when the name does not resolve", async () => {
    // Offline (R3Y3): the installed fetch's own failure for a name with no address, a "fetch
    // failed" TypeError whose cause is the resolver's ENOTFOUND from getaddrinfo, so no query
    // leaves this machine. The installed fetch takes no resolver of ours to make one fail.
    const failed = await failureOf(() =>
      Promise.reject(
        new TypeError("fetch failed", {
          cause: Object.assign(
            new Error("getaddrinfo ENOTFOUND telegram-landing-test.invalid"),
            {
              code: "ENOTFOUND",
              errno: -3008,
              syscall: "getaddrinfo",
              hostname: "telegram-landing-test.invalid",
            }
          ),
        })
      )
    );
    expect(failed.kind).toBe("unreachable");
    expect(failed.landing).toBe("not_sent");
  });

  it("may have landed when the socket closed after the request was read", async () => {
    const failed = await failureOf(towards(resetOrigin));
    expect(failed.kind).toBe("unreachable");
    expect(failed.landing).toBe("unknown");
  });

  it("never wrote the request when its limit was spent before the call (OWN42)", async () => {
    let fetched = 0;
    const api = createBotApi({
      token,
      fetch: (input, init) => {
        fetched += 1;
        return fetch(input, init);
      },
    });
    // Spent while the send waited for its chat's lane behind a slow one.
    const failed = await api
      .call(
        "sendMessage",
        { chat_id: "4242", text: "made-up words" },
        z.looseObject({ message_id: z.number() }),
        AbortSignal.abort()
      )
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(failed).toBeInstanceOf(BotApiError);
    if (!(failed instanceof BotApiError)) return;
    expect([failed.kind, failed.landing]).toEqual(["aborted", "not_sent"]);
    expect(fetched).toBe(0);
  });

  it("may have landed when our limit ends a call whose request was read and never answered (OWN42)", async () => {
    // The live case of 2026-11-30: Telegram took the words and its answer did not come in time.
    const silent = createServer((request) => {
      request.on("data", () => undefined);
    });
    await new Promise<void>((resolve) => {
      silent.listen(0, "127.0.0.1", resolve);
    });
    const api = createBotApi({
      token,
      fetch: towards(`http://127.0.0.1:${String(portOf(silent))}`),
    });
    try {
      const failed = await api
        .call(
          "sendMessage",
          { chat_id: "4242", text: "made-up words" },
          z.looseObject({ message_id: z.number() }),
          AbortSignal.timeout(300)
        )
        .then(
          () => undefined,
          (cause: unknown) => cause
        );
      expect(failed).toBeInstanceOf(BotApiError);
      if (!(failed instanceof BotApiError)) return;
      expect([failed.kind, failed.landing]).toEqual(["aborted", "unknown"]);
    } finally {
      silent.closeAllConnections();
      await new Promise<void>((resolve) => {
        silent.close(() => {
          resolve();
        });
      });
    }
  });

  it("may have landed on a 5xx, never went on a 429 or a refusal Telegram answered", async () => {
    answer = {
      status: 500,
      body: JSON.stringify({ ok: false, error_code: 500, description: "x" }),
    };
    expect((await failureOf(towards(answeringOrigin))).landing).toBe("unknown");
    answer = {
      status: 403,
      body: JSON.stringify({ ok: false, error_code: 403, description: "x" }),
    };
    const forbidden = await failureOf(towards(answeringOrigin));
    expect([forbidden.kind, forbidden.landing]).toEqual([
      "forbidden",
      "not_sent",
    ]);
    answer = {
      status: 200,
      body: "not json at all",
    };
    expect((await failureOf(towards(answeringOrigin))).landing).toBe("unknown");
  });
});

describe("a say that breaks off part way (RW1)", () => {
  let fake: FakeTelegram;
  beforeAll(async () => {
    fake = await startFakeTelegram(token);
  });
  afterAll(async () => {
    await fake.close();
  });

  /** The fake Telegram, except the nth sendMessage, which goes where `failing` sends it. */
  function port(nth: number, failing: typeof fetch) {
    let sends = 0;
    return createTelegramPort({
      env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET_TOKEN: "s" },
      fetch: (input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.endsWith("/sendMessage")) {
          sends += 1;
          if (sends === nth) return failing(input, init);
        }
        return fake.fetch(input, init);
      },
      now: Date.now,
      routeFor: () => {
        throw new Error("A channel has no model route.");
      },
    });
  }

  it("comes back with the first bubble landed and the second refused before it was written", async () => {
    fake.reset();
    const channel = port(2, towards(refusedOrigin));
    const failed = await channel
      .say(
        conversation,
        [{ text: "made-up one" }, { text: "made-up two" }, { text: "three" }],
        { idempotencyKey: "result:refused" },
        ctl()
      )
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(failed).toBeInstanceOf(ChannelSendError);
    const read = sendFailureOf(failed);
    expect(read).toMatchObject({
      failure: "unreachable",
      landing: "not_sent",
      resendable: true,
      transient: true,
    });
    expect(read.landed.map(({ mode }) => mode)).toEqual(["native"]);
    // It landed something, so the gate never hands it to another adapter to say again.
    if (!(failed instanceof PortError)) throw new Error("not a port error");
    expect(failed.retryable).toBe(false);
    expect(
      fake.callsTo("sendMessage").filter((call) => !call.refused)
    ).toHaveLength(1);
  });

  it("says a 5xx on the second bubble may have landed, and never sends it again itself (T6)", async () => {
    fake.reset();
    answer = {
      status: 502,
      body: JSON.stringify({ ok: false, error_code: 502, description: "x" }),
    };
    let answered = 0;
    const channel = port(2, (input, init) => {
      answered += 1;
      return towards(answeringOrigin)(input, init);
    });
    const failed = await channel
      .say(
        conversation,
        [{ text: "made-up one" }, { text: "made-up two" }],
        { idempotencyKey: "result:server" },
        ctl()
      )
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(sendFailureOf(failed)).toMatchObject({
      failure: "server",
      landing: "unknown",
      resendable: false,
      transient: true,
    });
    expect(answered).toBe(1);
  });

  it("reads a failure no adapter classed as cautiously as it can be", () => {
    expect(sendFailureOf(new Error("anything"))).toMatchObject({
      failure: "other",
      landing: "unknown",
      resendable: false,
      transient: false,
    });
    expect(
      sendFailureOf(new PortError("x.y", "fixed", { retryable: true }))
    ).toMatchObject({ resendable: false, transient: true });
  });
});
