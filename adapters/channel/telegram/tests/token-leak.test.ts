/**
 * Every Bot API URL has the token in its path, the download link included. These start
 * from how it would get out: a vendor echoing the request, a failed fetch quoting the
 * URL, a stack, a cause, a log line. Each one must find nothing.
 */
import { inspect } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import { refusal } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { createTelegramOperator } from "../operator";
import { createTelegramPort } from "../port";
import { createBotApi } from "../wire";
import { ctl, direct, fakeBotApi, portOn, token } from "./harness";

let fake: FakeTelegram;

beforeAll(async () => {
  fake = await fakeBotApi();
});

afterEach(() => {
  fake.reset();
});

afterAll(async () => {
  await fake.close();
});

const tokenSecretPart = token.split(":")[1] ?? "";

function everythingAbout(error: Error) {
  return [
    String(error),
    JSON.stringify(error),
    inspect(error, { depth: null, showHidden: true }),
    error.stack ?? "",
    inspect(error.cause, { depth: null }),
  ].join("\n");
}

async function failureOf(work: () => Promise<object | undefined> | undefined) {
  try {
    await work();
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error("This was expected to fail with an error.");
}

function portWithFetch(send: typeof fetch) {
  return createTelegramPort({
    env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET_TOKEN: "s" },
    fetch: send,
    now: Date.now,
    routeFor: () => {
      throw new Error("unused");
    },
  });
}

const photo = {
  kind: "image" as const,
  mediaType: "image/jpeg",
  reference: "file-abc",
};

describe("the bot token", () => {
  it("does not leave through a fetch failure that quotes the URL", async () => {
    const port = portWithFetch((input, init) => {
      const { url } = new Request(input, init);
      return Promise.reject(
        new TypeError(`fetch failed for ${url}`, {
          cause: new Error(`connect ECONNREFUSED ${url}`),
        })
      );
    });
    const failures = await Promise.all([
      failureOf(() =>
        port.say(direct, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
      ),
      failureOf(() => port.fetchAttachment?.(direct, photo, ctl)),
      failureOf(() => port.showWorking(direct, "typing", ctl)),
    ]);
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(PortError);
      expect(failure).toMatchObject({ code: "telegram.unreachable" });
      const text = everythingAbout(failure);
      expect(text).not.toContain(tokenSecretPart);
      expect(text).not.toContain("api.telegram.org");
    }
  });

  it("does not leave through a vendor's words that repeat the request", async () => {
    fake.script(
      "sendMessage",
      refusal(400, `Bad Request: failed on /bot${token}/sendMessage`)
    );
    const failure = await failureOf(() =>
      portOn(fake).say(direct, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
    );
    expect(failure).toMatchObject({ code: "telegram.bad_request" });
    expect(everythingAbout(failure)).not.toContain(tokenSecretPart);
  });

  it("does not leave through a body that is not even JSON", async () => {
    const port = portWithFetch(() =>
      Promise.resolve(
        new Response(`<html>error at /bot${token}/sendMessage</html>`, {
          status: 502,
        })
      )
    );
    const failure = await failureOf(() =>
      port.say(direct, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
    );
    expect(failure).toMatchObject({ code: "telegram.server" });
    expect(everythingAbout(failure)).not.toContain(tokenSecretPart);
  });

  it("does not leave through a failed download, the URL that holds it plainly", async () => {
    fake.storedFiles.set("file-abc", {
      path: "photos/file_9.jpg",
      bytes: new Uint8Array([1]),
    });
    let downloads = 0;
    const port = portWithFetch((input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname.startsWith("/file/")) {
        downloads += 1;
        return Promise.reject(
          new TypeError(`could not read ${url.href}`, { cause: url })
        );
      }
      return fake.fetch(input, init);
    });
    const failure = await failureOf(() =>
      port.fetchAttachment?.(direct, photo, ctl)
    );
    expect(downloads).toBe(1);
    expect(everythingAbout(failure)).not.toContain(tokenSecretPart);
  });

  it("does not leave in what a successful download hands back", async () => {
    fake.storedFiles.set("file-abc", {
      path: "photos/file_9.jpg",
      bytes: new Uint8Array([1, 2]),
    });
    const fetched = await portOn(fake).fetchAttachment?.(direct, photo, ctl);
    expect(inspect(fetched, { depth: null })).not.toContain(tokenSecretPart);
    expect(inspect(fetched, { depth: null })).not.toContain("file_9");
    expect(Object.keys(fetched ?? {}).toSorted()).toEqual([
      "bytes",
      "mediaType",
      "name",
    ]);
  });

  it("never reaches the console, whatever goes wrong", async () => {
    const spies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ];
    try {
      fake.script("sendMessage", refusal(500, `boom /bot${token}/sendMessage`));
      await failureOf(() =>
        portOn(fake).say(direct, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
      );
      fake.script("getFile", refusal(500, `boom /bot${token}/getFile`));
      await failureOf(() => portOn(fake).fetchAttachment?.(direct, photo, ctl));
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("is checked before it goes in a URL, so a bad one cannot be quoted back", async () => {
    let called = false;
    const api = createBotApi({
      token: "not a token / with spaces and \n a newline",
      fetch: () => {
        called = true;
        return Promise.resolve(new Response());
      },
    });
    const failure = await failureOf(() =>
      api.call("getMe", {}, z.looseObject({}), ctl.signal)
    );
    expect(called).toBe(false);
    expect(failure).toMatchObject({ code: "telegram.token_invalid" });
    expect(everythingAbout(failure)).not.toContain("with spaces");
  });

  it("refuses a redirect, which would carry it to whoever asked", async () => {
    const seen: (RequestInit | undefined)[] = [];
    const port = portWithFetch((_input, init) => {
      seen.push(init);
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }))
      );
    });
    await port.say(direct, [{ text: "x" }], { idempotencyKey: "k" }, ctl);
    expect(seen[0]?.redirect).toBe("error");
  });

  it("stays out of what an operator's calls hand back", async () => {
    const operator = createTelegramOperator({
      token,
      webhookSecret: "s",
      fetch: fake.fetch,
    });
    const answers = await Promise.all([
      operator.identity(),
      operator.webhookInfo(),
      operator.readProfile(),
    ]);
    expect(inspect(answers, { depth: null })).not.toContain(tokenSecretPart);
    expect(inspect(operator, { depth: null })).not.toContain(tokenSecretPart);
    fake.script("getMe", refusal(401, "Unauthorized"));
    const failure = await failureOf(() => operator.identity());
    expect(failure).toMatchObject({ code: "telegram.unauthorized" });
    expect(everythingAbout(failure)).not.toContain(tokenSecretPart);
  });
});
