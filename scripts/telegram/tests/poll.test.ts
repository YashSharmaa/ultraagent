import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { z } from "zod";
import { telegramOperator } from "@compose/telegram-operator";
import type { JsonObject } from "@core/control-plane/types";
import {
  floodReply,
  refusal,
  startFakeTelegram,
  tapUpdate,
  textUpdate,
} from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { pollTelegramUpdates } from "../poll";

const token = "111222:poll-test-token";
const secret = "poll-test-secret";

let fake: FakeTelegram;
let route: Server;
let routeUrl = "";
let scratch = "";
const received: {
  readonly updateId: number;
  readonly secret: string | undefined;
}[] = [];
let routeStatus: () => number = () => 202;
/** Stops the poller from inside the route, the moment the nth update has landed. */
let stopAfter: (() => void) | undefined;

const bodySchema = z.looseObject({ update_id: z.number() });

beforeAll(async () => {
  route = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const status = routeStatus();
      if (status >= 200 && status < 300) {
        received.push({
          updateId: bodySchema.parse(
            JSON.parse(Buffer.concat(chunks).toString("utf8"))
          ).update_id,
          secret: z
            .string()
            .optional()
            .parse(request.headers["x-telegram-bot-api-secret-token"]),
        });
      }
      response.writeHead(status);
      response.end();
      stopAfter?.();
    });
  });
  await new Promise<void>((resolve) => {
    route.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(route.address());
  routeUrl = `http://127.0.0.1:${String(port)}/webhooks/telegram`;
});

// A fresh one each time: a read a stopped poller already sent can still land, and it
// must not take what the next test scripted.
beforeEach(async () => {
  fake = await startFakeTelegram(token);
  scratch = mkdtempSync(join(tmpdir(), "telegram-poll-"));
  received.length = 0;
  routeStatus = () => 202;
  stopAfter = undefined;
});

afterEach(async () => {
  await fake.close();
  rmSync(scratch, { recursive: true, force: true });
});

afterAll(async () => {
  route.closeAllConnections();
  await new Promise((resolve) => {
    route.close(resolve);
  });
});

function operator() {
  return telegramOperator({
    readEnv: (name) => (name === "TELEGRAM_BOT_TOKEN" ? token : undefined),
    fetch: fake.fetch,
  });
}

function run(
  stop: AbortController,
  printed: string[] = [],
  forwardTo = routeUrl
) {
  return pollTelegramUpdates({
    operator: operator(),
    forwardTo,
    secret,
    offsetFile: join(scratch, "offset.json"),
    signal: stop.signal,
    fetch,
    print: (line) => printed.push(line),
    longPollSeconds: 0,
    retryMs: 5,
  });
}

/** Runs until these many updates have landed, then stops the way Ctrl-C does. */
async function runUntilForwarded(count: number) {
  const stop = new AbortController();
  stopAfter = () => {
    if (received.length >= count) stop.abort();
  };
  return run(stop);
}

const updateIds = () => received.map((update) => update.updateId);

describe("reading updates", () => {
  it("removes any webhook first, because Telegram will not hand out updates past one", async () => {
    fake.profile.webhookUrl = "https://old.example.com/webhooks/telegram";
    fake.pendingUpdates.push(textUpdate("hi", {}, 1));
    await runUntilForwarded(1);
    expect(fake.callsTo("deleteWebhook")).toHaveLength(1);
    expect(fake.profile.webhookUrl).toBe("");
    const firstRead = fake.calls.findIndex(
      (call) => call.method === "getUpdates"
    );
    const removed = fake.calls.findIndex(
      (call) => call.method === "deleteWebhook"
    );
    expect(removed).toBeLessThan(firstRead);
  });

  it("asks for what the product reads, with the same list as a webhook", async () => {
    fake.pendingUpdates.push(textUpdate("hi", {}, 1));
    await runUntilForwarded(1);
    const [call] = fake.callsTo("getUpdates");
    expect(call?.params.allowed_updates).toEqual([
      "message",
      "edited_message",
      "message_reaction",
      "callback_query",
      "my_chat_member",
      "business_connection",
      "business_message",
      "edited_business_message",
      "deleted_business_messages",
      // The stop under "Thinking…" (decision BD6).
      "stopped_message_generation",
      // The bot's own polls: counts only (decision GR8).
      "poll",
    ]);
  });

  it("forwards each update into the route, in order, with the real secret", async () => {
    fake.pendingUpdates.push(
      textUpdate("one", {}, 41),
      textUpdate("two", {}, 42),
      textUpdate("three", {}, 43)
    );
    await expect(runUntilForwarded(3)).resolves.toBe("stopped");
    expect(received).toEqual([
      { updateId: 41, secret },
      { updateId: 42, secret },
      { updateId: 43, secret },
    ]);
  });

  it("stops cleanly, and says so", async () => {
    const stop = new AbortController();
    const printed: string[] = [];
    const running = run(stop, printed);
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
    stop.abort();
    await expect(running).resolves.toBe("stopped");
    expect(printed.at(-1)).toBe("stopped.");
  });

  it("finishes the update it is on when stopped, and leaves the next for later", async () => {
    fake.pendingUpdates.push(
      textUpdate("one", {}, 51),
      textUpdate("two", {}, 52)
    );
    await runUntilForwarded(1);
    expect(updateIds()).toEqual([51]);
    expect(
      JSON.parse(readFileSync(join(scratch, "offset.json"), "utf8"))
    ).toMatchObject({ offset: 52 });
  });
});

describe("across restarts", () => {
  it("picks up where it stopped, so nothing is forwarded twice", async () => {
    fake.pendingUpdates.push(
      textUpdate("one", {}, 61),
      textUpdate("two", {}, 62)
    );
    await runUntilForwarded(1);
    expect(updateIds()).toEqual([61]);

    fake.calls.length = 0;
    await runUntilForwarded(2);
    expect(updateIds()).toEqual([61, 62]);
    expect(fake.callsTo("getUpdates")[0]?.params.offset).toBe(62);
  });

  it("confirms what it read, the way the Bot API expects", async () => {
    fake.pendingUpdates.push(textUpdate("one", {}, 71));
    await runUntilForwarded(1);
    expect(fake.pendingUpdates).toHaveLength(1);
    // A read with the next offset is what tells Telegram that one is done with.
    const stop = new AbortController();
    const running = run(stop);
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
    stop.abort();
    await running;
    expect(fake.pendingUpdates).toEqual([]);
    expect(updateIds()).toEqual([71]);
  });

  it("starts fresh from a saved place it cannot read", async () => {
    writeFileSync(join(scratch, "offset.json"), "{not json");
    fake.pendingUpdates.push(textUpdate("one", {}, 81));
    await runUntilForwarded(1);
    expect(updateIds()).toEqual([81]);
    expect(fake.callsTo("getUpdates")[0]?.params.offset).toBeUndefined();
  });

  it("does not use another bot's place, which counts differently", async () => {
    writeFileSync(
      join(scratch, "offset.json"),
      JSON.stringify({ bot: "some_other_bot", offset: 999_999 })
    );
    fake.pendingUpdates.push(textUpdate("one", {}, 91));
    await runUntilForwarded(1);
    expect(updateIds()).toEqual([91]);
  });
});

describe("when something is wrong", () => {
  it("holds on to an update the route did not take, and sends it again", async () => {
    let failures = 2;
    routeStatus = () => {
      failures -= 1;
      return failures >= 0 ? 503 : 202;
    };
    fake.pendingUpdates.push(
      textUpdate("one", {}, 101),
      textUpdate("two", {}, 102)
    );
    const printed: string[] = [];
    const stop = new AbortController();
    stopAfter = () => {
      if (received.length >= 2) stop.abort();
    };
    await run(stop, printed);
    expect(updateIds()).toEqual([101, 102]);
    expect(printed.join("\n")).toContain("answered 503");
  });

  it("waits for a server that is not up yet, and loses nothing", async () => {
    fake.pendingUpdates.push(textUpdate("one", {}, 111));
    const stop = new AbortController();
    const printed: string[] = [];
    const running = run(stop, printed, "http://127.0.0.1:9/webhooks/telegram");
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
    stop.abort();
    await running;
    expect(printed.join("\n")).toContain("Is `pnpm dev` running?");
    expect(existsSync(join(scratch, "offset.json"))).toBe(false);
  });

  it("stops at once when the route refuses the secret, because that will not fix itself", async () => {
    routeStatus = () => 401;
    fake.pendingUpdates.push(textUpdate("one", {}, 121));
    await expect(run(new AbortController())).resolves.toBe("route_refused");
    expect(existsSync(join(scratch, "offset.json"))).toBe(false);
  });

  it("says why when the door is closed, and keeps the update", async () => {
    routeStatus = () => 404;
    fake.pendingUpdates.push(textUpdate("one", {}, 131));
    const stop = new AbortController();
    const printed: string[] = [];
    const running = run(stop, printed);
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
    stop.abort();
    await running;
    expect(printed.join("\n")).toContain("pnpm ctl doctor");
    expect(existsSync(join(scratch, "offset.json"))).toBe(false);
  });

  it("stops when something else is reading the same bot", async () => {
    fake.script(
      "getUpdates",
      refusal(409, "Conflict: terminated by other getUpdates request")
    );
    await expect(run(new AbortController())).resolves.toBe("conflict");
  });

  it("stops when the token is refused", async () => {
    fake.script("getMe", refusal(401, "Unauthorized"));
    await expect(run(new AbortController())).resolves.toBe("bot_refused");
  });

  it("waits out a flood limit on reading, as long as it says", async () => {
    fake.script("getUpdates", floodReply(1));
    fake.pendingUpdates.push(textUpdate("one", {}, 141));
    const started = Date.now();
    await runUntilForwarded(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(updateIds()).toEqual([141]);
  }, 10_000);

  it("keeps going through an outage", async () => {
    fake.script("getUpdates", refusal(502, "Bad Gateway"));
    fake.pendingUpdates.push(textUpdate("one", {}, 151));
    await runUntilForwarded(1);
    expect(updateIds()).toEqual([151]);
  });

  it.each([
    "https://example.com/webhooks/telegram",
    "http://169.254.169.254/x",
    "http://127.0.0.1.example.com/x",
    "not a url",
  ])("will not send the secret to %s", async (forwardTo) => {
    await expect(run(new AbortController(), [], forwardTo)).rejects.toThrow(
      "this machine"
    );
    expect(fake.calls).toEqual([]);
  });
});

describe("what it prints", () => {
  it("says what it forwarded and nothing that anyone wrote", async () => {
    fake.pendingUpdates.push(
      textUpdate("my secret words", { fromId: 4242 }, 161)
    );
    const printed: string[] = [];
    const stop = new AbortController();
    stopAfter = () => {
      if (received.length >= 1) stop.abort();
    };
    await run(stop, printed);
    const output = printed.join("\n");
    expect(output).toContain("update 161 forwarded");
    expect(output).not.toContain("secret words");
    expect(output).not.toContain("4242");
    expect(output).not.toContain(token);
    expect(output).not.toContain(secret);
  });

  describe("someone writing who is not on the list", () => {
    async function pollFor(
      updates: readonly JsonObject[],
      listed: readonly string[] = []
    ) {
      fake.pendingUpdates.push(...updates);
      const stop = new AbortController();
      const told: string[] = [];
      stopAfter = () => {
        if (received.length >= updates.length) stop.abort();
      };
      await pollTelegramUpdates({
        operator: operator(),
        forwardTo: routeUrl,
        secret,
        offsetFile: join(scratch, "offset.json"),
        signal: stop.signal,
        fetch,
        print: () => undefined,
        listedSenders: new Set(listed),
        onUnlistedSender: (id) => told.push(id),
        longPollSeconds: 0,
      });
      return told;
    }

    it("is named here once, however many times they write", async () => {
      const told = await pollFor([
        textUpdate("hi", { fromId: 4242 }, 181),
        textUpdate("hello?", { fromId: 4242 }, 182),
        textUpdate("hi", { fromId: 5151 }, 183),
      ]);
      expect(told).toEqual(["4242", "5151"]);
    });

    it("is not named when they are on it", async () => {
      expect(
        await pollFor([textUpdate("hi", { fromId: 4242 }, 184)], ["4242"])
      ).toEqual([]);
    });

    it("is not someone writing in a group the bot was added to", async () => {
      expect(
        await pollFor([textUpdate("hi", { chatId: -100, fromId: 4242 }, 185)])
      ).toEqual([]);
    });

    it("is named from a tap too, and the poller says nothing in any chat", async () => {
      const told = await pollFor([tapUpdate("c:x", { fromId: 4242 }, 186)]);
      expect(told).toEqual(["4242"]);
      expect(fake.callsTo("sendMessage")).toEqual([]);
      expect(
        fake.calls.every((call) =>
          ["getMe", "deleteWebhook", "getUpdates"].includes(call.method)
        )
      ).toBe(true);
    });
  });

  it("names who wrote only when asked, so an operator can find their own id", async () => {
    fake.pendingUpdates.push(textUpdate("hi", { fromId: 4242 }, 171));
    const printed: string[] = [];
    const stop = new AbortController();
    stopAfter = () => {
      if (received.length >= 1) stop.abort();
    };
    await pollTelegramUpdates({
      operator: operator(),
      forwardTo: routeUrl,
      secret,
      offsetFile: join(scratch, "offset.json"),
      signal: stop.signal,
      fetch,
      print: (line) => printed.push(line),
      printSenderIds: true,
      longPollSeconds: 0,
    });
    expect(printed.join("\n")).toContain("sender id: 4242");
  });
});
