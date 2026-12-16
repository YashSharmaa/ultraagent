import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { telegramOperator } from "@compose/telegram-operator";
import { pollTelegramUpdates } from "../poll";
import { webhookOwnerRefusal } from "../webhook-owner";

const founders = "123456:the-founders-token";
const lane = "999999:a-lane-made-up-token";

let scratch = "";
let marker = "";

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "webhook-owner-"));
  marker = join(scratch, "telegram-webhook-owner.json");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function writeMarker(token: string) {
  writeFileSync(
    marker,
    JSON.stringify({
      owner: "au-host",
      url: "https://app.example.test/webhooks/telegram",
      tokenSha256: createHash("sha256").update(token).digest("hex"),
      since: "2026-11-23T12:00:00Z",
    })
  );
}

describe("the webhook owner's marker (AH23)", () => {
  it("lets a poller start when no marker is there", () => {
    expect(webhookOwnerRefusal(founders, marker)).toBeUndefined();
  });

  it("refuses the founders' token while a hosted server owns its webhook, and lets a lane's token run", () => {
    writeMarker(founders);
    expect(webhookOwnerRefusal(founders, marker)).toContain(
      "Polling here would delete that webhook"
    );
    expect(webhookOwnerRefusal(lane, marker)).toBeUndefined();
  });

  it("refuses every token when the marker cannot be read as one (fail closed)", () => {
    writeFileSync(marker, "not json");
    expect(webhookOwnerRefusal(lane, marker)).toContain(
      "not a webhook owner's marker"
    );
  });

  it("never calls deleteWebhook or getUpdates while the marker names the bot's token", async () => {
    writeMarker(founders);
    const called: string[] = [];
    const lines: string[] = [];
    // The real operator, its every call to the Bot API recorded and refused: none may happen.
    const recording: typeof fetch = (input) => {
      called.push(input instanceof Request ? input.url : input.toString());
      return Promise.reject(new Error("no call to Telegram was expected"));
    };
    const end = await pollTelegramUpdates({
      operator: telegramOperator({
        readEnv: (name) =>
          name === "TELEGRAM_BOT_TOKEN" ? founders : undefined,
        fetch: recording,
      }),
      forwardTo: "http://127.0.0.1:9/webhooks/telegram",
      secret: "s",
      offsetFile: join(scratch, "offset.json"),
      signal: new AbortController().signal,
      fetch,
      print: (line) => lines.push(line),
      botToken: founders,
      webhookOwnerFile: marker,
    });
    expect(end).toBe("owned_elsewhere");
    expect(called).toEqual([]);
    expect(lines.join("\n")).toContain(
      "take the webhook off the hosted server first"
    );
  });
});
