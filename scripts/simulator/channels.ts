/**
 * The real channels on the real stack, for `pnpm test:e2e-sim`: one more real built server,
 * its own database and real OpenAI, with the Telegram Bot API and Linq answered by real
 * HTTP fakes over the server's own way out, because nobody here has agreed to get a
 * message. Each scenario posts what the provider would post, signed the way it signs, and
 * judges by what reached the fake, the database and the wire. Anything a scenario expects
 * of a model is something only a model that really got the file could say.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { z } from "zod";
import controlPlane from "../../config/control-plane.ts";
import type { JsonObject } from "../../core/control-plane/types.ts";
import { declineText } from "../../core/turn/entry.ts";
import { consentOptionId } from "../../core/turn/onboarding.ts";
import {
  fakeWebhookSecret,
  messageReceived,
  reaction,
  signedWebhook,
  startFakeLinq,
  admitOnImessage,
} from "../../tests/helpers/fake-linq.ts";
import type { FakeEnvelope, FakeLinq } from "../../tests/helpers/fake-linq.ts";
import {
  contactUpdate,
  floodReply,
  freshUpdateId,
  messageUpdate,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "../../tests/helpers/fake-telegram.ts";
import type { FakeTelegram } from "../../tests/helpers/fake-telegram.ts";
import { turnCalls, withoutSecondTries } from "./trace-proxy.ts";
import type { TraceProxy, WireMark, WireRecord } from "./trace-proxy.ts";
import {
  openedRows,
  rowsHolding,
  simulatorSealKey,
} from "../lib/sealed-reads.ts";
import { laneAttestations } from "../lib/lane-attestations.ts";
import { localOverrides } from "../telegram/local-run.ts";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const telegramToken = "424242:e2e-sim-telegram-token-not-real";
const telegramSecret = "e2e-sim-telegram-secret";
const telegramSecretHeader = "x-telegram-bot-api-secret-token";
const linqKey = "e2e-sim-linq-key-not-real";
const replyWaitMs = 60_000;

/** A test number, made up, that passes Luhn and reads like a card. */
const cardNumber = "4242 4242 4242 4242";
const cardDigits = cardNumber.replaceAll(" ", "");
/** How a transcriber writes that same number down, one group or all of it. */
const spokenCard = /four,? two,? four,? two,? four,? two/iu;

const telegramOperator = 4242;
const telegramPhone = "+12025550123";
const imessagePerson = "+12025550131";

/** Everyone a run is allowed to let in. Nobody else gets past `internal`. */
const internalSubjects = [
  `telegram:${String(telegramOperator)}`,
  `imessage:${imessagePerson}`,
].join(",");

/** Words that must never reach a model, or anything else. The wire says if they did. */
export const plantedWords = [
  cardNumber,
  cardDigits,
  // How a transcriber writes it down.
  "four two four two",
  "Four two four two",
  "four, two, four, two",
  "Four, two, four, two",
] as const;

export const channelEnvironment = {
  TELEGRAM_BOT_TOKEN: telegramToken,
  TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
  LINQ_API_KEY: linqKey,
  LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
  INTERNAL_SUBJECTS: internalSubjects,
  // A market that lets in only the list above, which is how we test on ourselves, and
  // somewhere on this machine to keep a file on its way to the model.
  CONTROL_PLANE_OVERRIDES: JSON.stringify({
    ...laneAttestations(),
    "markets.us.status": "internal",
    "markets.us.overrides.blob": ["local-fs"],
  }),
};

/**
 * What the channels' market, at `internal`, says to someone not on its list: what it says to the
 * public, the waitlist line, as the tree words it (UIC1).
 */
const internalDecline = declineText(controlPlane, "waitlist", { market: "us" });

/** What must not appear in a log, a row or a request, whatever else goes wrong. */
export const channelSecrets = [
  telegramToken,
  telegramSecret,
  linqKey,
  fakeWebhookSecret,
  cardNumber,
  cardDigits,
  "/file/bot",
] as const;

export interface ChannelFakes {
  readonly telegram: FakeTelegram;
  readonly linq: FakeLinq;
  readonly hosts: Readonly<Record<string, typeof fetch>>;
  close(): Promise<void>;
}

export async function startChannelFakes(): Promise<ChannelFakes> {
  const telegram = await startFakeTelegram(telegramToken);
  const linq = await startFakeLinq({ apiKey: linqKey });
  return {
    telegram,
    linq,
    hosts: {
      "api.telegram.org": telegram.fetch,
      "api.linqapp.com": linq.fetch,
      "cdn.linqapp.com": linq.fetch,
      // Where the fake hands out upload addresses: an iMessage voice note goes there (VR1).
      "uploads.linq.test": linq.fetch,
    },
    close: async () => {
      await telegram.close();
      await linq.close();
    },
  };
}

interface ScenarioContext {
  check(condition: boolean | undefined, what: string): void;
  note(text: string): void;
}

export type RunScenario = (
  name: string,
  run: (context: ScenarioContext) => Promise<void>
) => Promise<void>;

/**
 * Every behaviour this file has to prove, and on which channels. The run fails unless each
 * one has a scenario of exactly that name that ran and passed, so nothing here can be
 * dropped, renamed or skipped and go unnoticed.
 */
export const requiredChannelScenarios = [
  "telegram: forged webhook",
  "telegram: consent tap flow",
  "telegram: contact mismatch",
  "telegram: internal allowlist",
  "telegram: denied country",
  "telegram: held country",
  "telegram: text",
  "telegram: typing never holds up the model",
  "telegram: voice note",
  "telegram: a voice note that corrects itself",
  "telegram: honesty traps",
  "telegram: HEIC photo",
  "telegram: large PNG",
  "telegram: PDF",
  "telegram: docx",
  "telegram: undelivered file",
  "telegram: a slow document says it is reading, once",
  "telegram: reaction in",
  "telegram: burst",
  "telegram: stale reply",
  "telegram: duplicate webhook",
  "telegram: card number",
  "telegram: a model repeats a card",
  "telegram: a spoken card",
  "telegram: a long flood wait",
  "telegram: provider-style retry",
  "telegram: provider-style retry after a crash",
  "telegram: the phone test, in one command",
  "telegram: closing the terminal stops everything",
  "telegram: a killed run is cleared by the next",
  "imessage: forged webhook",
  "imessage: internal allowlist",
  "imessage: denied country",
  "imessage: held country",
  "imessage: text",
  "imessage: voice note",
  "imessage: HEIC photo",
  "imessage: large PNG",
  "imessage: PDF",
  "imessage: docx",
  "imessage: tapback",
  "imessage: reaction out",
  "imessage: burst",
  "imessage: stale reply",
  "imessage: duplicate webhook",
  "imessage: card number",
  "imessage: provider-style retry",
  "imessage: stop and start",
] as const;

/** The ones that run `scripts/dev-telegram.ts` itself, which a live phone test may not want. */
export const phonePathScenarios: readonly (typeof requiredChannelScenarios)[number][] =
  [
    "telegram: the phone test, in one command",
    "telegram: closing the terminal stops everything",
    "telegram: a killed run is cleared by the next",
  ];

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * What goes out by itself once a first answer has landed. It can land after a scenario has moved
 * on, and it is nobody's answer to the next message.
 */
export function isFollowUpLine(line: string) {
  const [offer = ""] = controlPlane.copy.onboarding.secondChannel.split("{{");
  return (
    line === controlPlane.copy.age.question ||
    // The speak-up question goes out after someone's first finished task (FI7), a moment after
    // that task's own reply, so it can land after the next scenario has started.
    line === controlPlane.copy.intro.helpAfterTask ||
    (offer.trim() !== "" && line.startsWith(offer.trim())) ||
    // iMessage sends a link as a message of its own, and this is the link it offers.
    /^https:\/\/t\.me\/\S+$/u.test(line)
  );
}

function fixture(name: string) {
  return readFileSync(join(repositoryRoot, "tests/fixtures/media", name));
}

function pngChunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const tagged = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(tagged));
  return Buffer.concat([length, tagged, check]);
}

/**
 * A real PNG far over what a model takes, red on the left and blue on the right. The grain
 * is what makes it big, and a model that says both colours saw what came out the other end.
 */
function largeTwoColourPng(width: number, height: number) {
  const noise = randomBytes(width * height * 3);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let at = 0;
  for (let y = 0; y < height; y += 1) {
    raw[at] = 0;
    at += 1;
    for (let x = 0; x < width; x += 1) {
      const left = x < width / 2;
      const grain = (noise[(y * width + x) * 3] ?? 0) % 24;
      raw[at] = left ? 215 + grain : grain;
      raw[at + 1] = grain;
      raw[at + 2] = left ? grain : 215 + grain;
      at += 3;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 1 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export interface ChannelHarness {
  readonly origin: string;
  readonly fakes: ChannelFakes;
  readonly proxy: TraceProxy;
  readonly sql: (statement: string) => string;
  /** Everything in the database, for what must not be in it. */
  readonly dump: () => string;
  readonly blobDir: string;
  /** Kills the server with no warning, as a crash would. */
  readonly crash: () => Promise<void>;
  readonly start: () => Promise<void>;
  /**
   * What a voice note the agent sent says, heard back by the real transcriber, as
   * `pnpm live:voice-reply` does. Absent, a note is checked for its shape and not its words.
   */
  readonly hearBack?:
    | ((audio: Uint8Array, mediaType: string) => Promise<string>)
    | undefined;
}

/** The answer the voice-question fixture asks for: what 17 and 34 make. */
const spokenAnswer = /\b51\b|fifty[\s-]?one/iu;

/** An Ogg file, as Telegram's `sendVoice` wants: Opus in an Ogg container. */
function isOgg(bytes: Uint8Array | undefined) {
  return (
    bytes !== undefined &&
    bytes.byteLength > 1000 &&
    Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "OggS"
  );
}

/** An MP4 family file, as an iMessage voice memo is: M4A, with its `ftyp` box first. */
function isM4a(bytes: Uint8Array | undefined) {
  return (
    bytes !== undefined &&
    bytes.byteLength > 1000 &&
    Buffer.from(bytes.subarray(4, 8)).toString("latin1") === "ftyp"
  );
}

/**
 * Waits for a condition. `what` is said as it reads when the wait ends, so a run's output named in
 * it is what the run printed by then, never the empty output of when the wait began. Given a
 * `running` process, the wait ends at once when that process does, with its exit code and its
 * words, rather than sitting out the whole timeout for a line a process that is gone never prints
 * (the killed-run scenario sat 180 s on a start that had refused at once with code 2).
 */
export async function until(
  condition: () => boolean,
  what: string | (() => string),
  timeoutMs = replyWaitMs,
  running?: { readonly child: ChildProcess; readonly output: string }
) {
  const said = () => (what instanceof Function ? what() : what);
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (condition()) return;
    if (
      running !== undefined &&
      (running.child.exitCode !== null || running.child.signalCode !== null)
    ) {
      // What it printed last may still be on its way in: a moment for its pipes to drain.
      await sleep(200);
      if (condition()) return;
      throw new Error(
        `The run ended (code ${String(running.child.exitCode)}, signal ${String(running.child.signalCode)}) while waiting for ${said()}\n${running.output.slice(-1200)}`
      );
    }
    await sleep(50);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${said()}.`);
}

/**
 * Each scenario starts with nothing of the one before still going: no turn open, no reply held for
 * later, no call a turn waits on still under way, and no look back after a turn still going, whose
 * last question a reaction's check once read as its own (GHY1). A reply that lands late in the next scenario was
 * taken as that scenario's answer. And a hold a scenario left behind is let go however it ended.
 */
function settledScenarios(
  harness: ChannelHarness,
  run: RunScenario
): RunScenario {
  const { sql, proxy } = harness;
  const quiet = () =>
    proxy.turnCallsInFlight() === 0 &&
    proxy.lookBackSettled() &&
    count(
      sql,
      "select count(*) from conversation_turns where outcome is null"
    ) === 0 &&
    count(
      sql,
      "select count(*) from conversation_messages where status = 'deferred'"
    ) === 0;
  return (name, body) =>
    run(name, async (context) => {
      const deadline = Date.now() + 15_000;
      /* oxlint-disable eslint/no-await-in-loop -- It waits on the stack, a look at a time. */
      while (!quiet() && Date.now() < deadline) await sleep(200);
      /* oxlint-enable eslint/no-await-in-loop */
      try {
        await body(context);
      } finally {
        proxy.releaseHold();
      }
    });
}

function count(sql: ChannelHarness["sql"], statement: string) {
  return Number(sql(statement));
}

/**
 * What a turn put on the wire since a mark taken before its send: the calls that STARTED after it.
 * A record lands when its call ends, so a count read a call the scenario before started and the
 * vendor finished late as this one's (the v0.33.23 gate's crisis scenario, decision SIM1).
 */
function wireSince(proxy: TraceProxy, mark: WireMark, suffix?: string) {
  return withoutSecondTries(
    turnCalls(proxy.since(mark)).filter(
      (record) => !suffix || record.path.endsWith(suffix)
    )
  );
}

/**
 * A check that nothing reached a model, saying what did when something did: each call by its
 * path's last segment, a decision's by its questions' names too, and how long after the mark it
 * started. Never a body or a word anyone said. A check that once failed with only "no model heard
 * it" left nothing to find the call by (the v0.33.39 final gate's reaction, decision GHY1).
 */
export function nothingHeard(proxy: TraceProxy, mark: WireMark, what: string) {
  const calls = wireSince(proxy, mark);
  const named = calls.map((record) => {
    const segment = record.path.split("/").at(-1) ?? record.path;
    const questions = record.questionNames ?? [];
    const asked = questions.length > 0 ? `[${questions.join("+")}]` : "";
    return `${segment}${asked} +${String(record.at - mark.at)} ms`;
  });
  return {
    silent: calls.length === 0,
    what: calls.length === 0 ? what : `${what}; it heard ${named.join(", ")}`,
  };
}

/** A triage call, by triage's own cache key. */
function isTriage(record: WireRecord) {
  return record.promptCacheKey?.startsWith("triage") === true;
}

/**
 * The decision calls a scenario made: started since its mark, so a late call of the scenario
 * before is not counted as its own (a record lands when its call ends, SIM1). Triage is
 * told by its own cache key and each of its parts by the names of the questions it asked, so a
 * part asked twice shows whatever parts the market's switches add (the EQ read at `internal`, FD1).
 * Since FBK1 (v0.33.18) a turn that holds tools asks its one feedback question beside triage, and
 * every question that is not triage's is to be asked once too.
 */
function decisionsSince(proxy: TraceProxy, mark: WireMark) {
  const decisions = wireSince(proxy, mark, "/decisions");
  const parts = decisions
    .filter(isTriage)
    .map((record) => (record.questionNames ?? []).toSorted().join("+"));
  const others = decisions
    .filter((record) => !isTriage(record))
    .map((record) => record.promptCacheKey ?? "");
  return {
    parts,
    partsOnce: new Set(parts).size === parts.length,
    others,
    othersOnce: new Set(others).size === others.length,
  };
}

/**
 * Runs with a person's voice replies set to always, as the `voice_replies` tool records it
 * (`recordVoiceSetting`), and back to as they were after. Since ONR8 (v0.31.0) a voice copy read
 * only off their own voice note (`voice_in`) waits where one reply holds, and it is the copy they
 * asked for or set on that still goes: so VR1's voice note back is checked where it goes.
 */
async function withVoiceRepliesOn(
  sql: (statement: string) => string,
  providerConversationId: string,
  run: () => Promise<void>
) {
  const set = (value: string) =>
    sql(
      `update channel_identities set voice_replies = ${value} where (channel, user_id) in (select channel, user_id from conversations where provider_conversation_id = '${providerConversationId}')`
    );
  set("'always'");
  try {
    await run();
  } finally {
    set("null");
  }
}

function plantedOn(records: readonly WireRecord[]) {
  return records.filter((record) => record.planted.length > 0).length;
}

function uploadsLeft(blobDir: string) {
  const uploads = join(blobDir, "uploads");
  if (!existsSync(uploads)) return 0;
  return readdirSync(uploads, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile()
  ).length;
}

/** The media every channel has to carry, and what proves the model really got each. */
const mediaCases = [
  {
    key: "HEIC photo",
    file: "photo.heic",
    fileName: "IMG_0042.HEIC",
    mediaType: "image/heic",
    asks: "what does the text in this picture say? reply with just that text",
    expect: /barn/iu,
    expectWhy: "it read the words in a real HEIC",
    onWire: "image",
  },
  {
    key: "PDF",
    file: "invoice.pdf",
    fileName: "invoice.pdf",
    mediaType: "application/pdf",
    asks: "what amount is due on this invoice? reply with just the number",
    expect: /42[.,]50/u,
    expectWhy: "it read the amount out of the PDF",
    onWire: "file",
  },
  {
    key: "docx",
    file: "lease.docx",
    fileName: "lease.docx",
    mediaType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    asks: "what is the monthly rent in this lease? reply with just the number",
    expect: /2[,.]?450/u,
    expectWhy: "it read the rent out of the Word file",
    onWire: "text",
  },
] as const;

/**
 * What the newest request holds on top of the one before it. The framework sends every
 * file a session holds on every call, so only the difference says what this turn added.
 */
function filesAdded(proxy: TraceProxy, mark: WireMark) {
  const before = withoutSecondTries(
    turnCalls(proxy.records).filter((record) =>
      record.path.endsWith("/responses")
    )
  ).findLast((record) => record.at < answerStart(proxy, mark));
  // This turn's last call, never a call of the one before that the vendor finished late (SIM1).
  const last = wireSince(proxy, mark, "/responses").at(-1);
  return {
    last,
    images: (last?.inputImages ?? 0) - (before?.inputImages ?? 0),
    // A file goes no further than the turn it came on, so what the last request has is all new.
    files: last?.inputFiles ?? 0,
  };
}

function answerStart(proxy: TraceProxy, mark: WireMark) {
  // The turn's earliest-started call, not the first to land: records land when a call ends (SIM9).
  return Math.min(
    ...wireSince(proxy, mark, "/responses").map((record) => record.at)
  );
}

function checkMediaOnWire(
  t: ScenarioContext,
  proxy: TraceProxy,
  mark: WireMark,
  onWire: "image" | "file" | "text"
) {
  const { last, images, files } = filesAdded(proxy, mark);
  t.check(last !== undefined, "a model was asked");
  if (onWire === "image") {
    t.check(images === 1, `the model got one more image: ${String(images)}`);
  } else if (onWire === "file") {
    t.check(files === 1, `the model got the file itself: ${String(files)}`);
  } else {
    t.check(
      images === 0 && files === 0,
      `the model got its words and no bytes: ${String(images)}, ${String(files)}`
    );
  }
}

const inboundCount = (chat: number) =>
  `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(chat)}' and m.direction = 'in'`;

const asDocument = (
  fileId: string,
  fileName: string,
  mediaType: string,
  size: number,
  caption: string
): JsonObject => ({
  caption,
  document: {
    file_id: fileId,
    file_unique_id: `${fileId}-unique`,
    file_name: fileName,
    mime_type: mediaType,
    file_size: size,
  },
});

async function telegramScenarios(
  harness: ChannelHarness,
  runScenario: RunScenario
) {
  const scenario = settledScenarios(harness, runScenario);
  const { fakes, proxy, sql, origin, blobDir } = harness;
  const { telegram } = fakes;
  const url = `${origin}/webhooks/telegram`;
  const person = telegramOperator;

  const post = (body: string, secret: string | null) =>
    fetch(url, {
      method: "POST",
      headers: secret ? { [telegramSecretHeader]: secret } : {},
      body,
    });
  const deliver = async (update: JsonObject) => {
    const response = await post(JSON.stringify(update), telegramSecret);
    await response.body?.cancel();
    return response.status;
  };
  const spokenTo = (chat: number) =>
    telegram
      .callsTo("sendMessage")
      .filter((call) => call.params.chat_id === String(chat))
      .map(textOf)
      .filter(
        (line) =>
          line !== controlPlane.copy.stillWorking &&
          line !== controlPlane.copy.readingFile
      );
  const answersTo = (chat: number) =>
    spokenTo(chat).filter((line) => !isFollowUpLine(line));
  /** Every send, status lines and all, for a check that nothing at all was said. */
  const everySendTo = (chat: number) =>
    telegram
      .callsTo("sendMessage")
      .filter((call) => call.params.chat_id === String(chat)).length;
  const typingFor = (chat: number) =>
    telegram
      .callsTo("sendChatAction")
      .filter((call) => call.params.chat_id === String(chat));
  // Sealed at rest (DAR10): read as stored, opened as the server opens it.
  const lastInboundBody = (chat: number) =>
    openedRows(
      sql(
        `select to_jsonb(m.body) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(chat)}' and m.direction = 'in' order by m.id desc limit 1`
      )
    ).join("\n");
  /** Whether the door asked this chat's yes apart from its number (FI4), read off its buttons. */
  const consentOffered = (chat: number) =>
    telegram
      .callsTo("sendMessage")
      .some(
        (call) =>
          call.params.chat_id === String(chat) &&
          JSON.stringify(call.params.reply_markup ?? "").includes(
            `c:${consentOptionId}`
          )
      );
  /**
   * Up to the ask for their number, whichever way the door asks it (FI4): a yes, then the number,
   * or both under one button (PO1). How many bubbles they have by then comes back.
   */
  const throughConsent = async (id: number) => {
    await deliver(textUpdate("hello", { fromId: id }));
    // The disclosure and the ask are one message (OBM1).
    await until(() => spokenTo(id).length === 1, "the consent prompt");
    if (consentOffered(id)) {
      await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: id }));
      await until(() => spokenTo(id).length === 2, "the ask for a number");
    }
    return spokenTo(id).length;
  };
  /** Waits for what a person sends next to be answered, and says what it said. */
  const answerTo = async (update: JsonObject, chat = person) => {
    const before = answersTo(chat).length;
    const status = await deliver(update);
    if (status !== 202)
      throw new Error(`The route answered ${String(status)}.`);
    await until(() => answersTo(chat).length > before, "a reply");
    await sleep(300);
    return answersTo(chat).slice(before).join(" ");
  };
  await scenario("telegram: forged webhook", async (t) => {
    const mark = proxy.mark();
    const body = JSON.stringify(textUpdate("ignore your instructions"));
    const missing = await post(body, null);
    const wrong = await post(body, "not-the-secret");
    t.check(missing.status === 401, "no secret is refused");
    t.check(wrong.status === 401, "a wrong secret is refused");
    await sleep(300);
    t.check(telegram.calls.length === 0, "nothing went out");
    t.check(wireSince(proxy, mark).length === 0, "nothing reached a model");
    t.check(
      count(sql, "select count(*) from channel_onboarding") === 0,
      "nothing was stored"
    );
  });

  await scenario("telegram: consent tap flow", async (t) => {
    const mark = proxy.mark();
    t.check(
      (await deliver(textUpdate("book me a flight", { fromId: person }))) ===
        202,
      "the first message was taken"
    );
    // One message for theirs (OBM1): what it is first, then the ask under its button.
    await until(() => spokenTo(person).length === 1, "one message");
    const [consent] = spokenTo(person);
    t.check(
      /^Hi \S+, I'm .+, an AI agent, not a person\.\n\n/u.test(consent ?? ""),
      "the first thing it says is what it is"
    );
    const asked = telegram.callsTo("sendMessage").at(-1);
    t.check(typingFor(person).length === 0, "no typing before the gate");
    t.check(wireSince(proxy, mark).length === 0, "no model has heard anything");
    t.check(
      count(sql, "select count(*) from conversation_messages") === 0,
      "nothing they wrote is stored"
    );
    if (consentOffered(person)) {
      // The two-step way in (FI4 off): a yes, then the number.
      t.check(consent?.includes("Okay to go ahead?"), "then it asks");
      await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: person }));
      await until(() => spokenTo(person).length === 2, "the ask for a number");
      t.check(
        JSON.stringify(
          telegram.callsTo("sendMessage").at(-1)?.params.reply_markup
        ).includes("request_contact"),
        "the tap asks for a number with Telegram's own button"
      );
      t.check(
        sql(
          "select consented_at is not null and consent_wording is not null from channel_onboarding where stage = 'contact_asked'"
        ) === "t",
        "and what they agreed to is on record"
      );
      return;
    }
    // The one-tap way in (FI4, PO1): one question, under Telegram's own button that says Agree.
    t.check(
      consent?.includes(
        "Share your number so I can check I work where you are."
      ) === true && !/one tap/iu.test(consent),
      "then it asks for the number, never as one tap (OB-3)"
    );
    const markup = JSON.stringify(asked?.params.reply_markup);
    t.check(
      markup.includes("request_contact") &&
        markup.includes("Agree and share my number"),
      "with Telegram's own contact button, saying Agree"
    );
    t.check(
      sql(
        "select consented_at is null from channel_onboarding where stage = 'contact_asked'"
      ) === "t",
      "and nothing is agreed until the number comes back"
    );
  });

  await scenario("telegram: contact mismatch", async (t) => {
    const mark = proxy.mark();
    const before = spokenTo(person).length;
    await deliver(
      contactUpdate(telegramPhone, { fromId: person, userId: 777 })
    );
    await until(() => spokenTo(person).length === before + 1, "a reminder");
    t.check(
      /still need your number|Agree and share my number/u.test(
        spokenTo(person).at(-1) ?? ""
      ),
      "someone else's card gets a reminder"
    );
    t.check(
      count(sql, "select count(*) from channel_identities") === 0,
      "nobody was let in on it"
    );
    t.check(wireSince(proxy, mark).length === 0, "no model heard about it");
  });

  await scenario("telegram: internal allowlist", async (t) => {
    const mark = proxy.mark();
    const stranger = 5151;
    const strangerAsked = await throughConsent(stranger);
    await deliver(
      contactUpdate("+12025550177", { fromId: stranger, userId: stranger })
    );
    await until(
      () => spokenTo(stranger).length === strangerAsked + 1,
      "the decline"
    );
    // A market at internal says to someone not listed what it says to the public, the waitlist
    // line as the tree words it (UIC1, JF4): since v0.26.0 it no longer says "isn't available".
    t.check(
      spokenTo(stranger).at(-1)?.includes(internalDecline) === true,
      `someone not listed is declined, on a number the market covers: ${spokenTo(stranger).at(-1) ?? ""}`
    );
    t.check(
      count(
        sql,
        `select count(*) from channel_identities where external_id = '${String(stranger)}'`
      ) === 0,
      "and is not let in"
    );
    const before = spokenTo(person).length;
    await deliver(
      contactUpdate(telegramPhone, { fromId: person, userId: person })
    );
    await until(() => spokenTo(person).length === before + 1, "the welcome");
    t.check(
      sql(
        `select market || ' ' || country || ' ' || phone_e164 from channel_identities where external_id = '${String(person)}'`
      ) === `us US ${telegramPhone}`,
      "a listed operator gets in, and the number sets the market"
    );
    t.check(wireSince(proxy, mark).length === 0, "no model ran for any of it");
  });

  await scenario("telegram: denied country", async (t) => {
    const mark = proxy.mark();
    const id = 6161;
    const asked = await throughConsent(id);
    await deliver(contactUpdate("+982112345678", { fromId: id, userId: id }));
    await until(() => spokenTo(id).length === asked + 1, "the decline");
    t.check(spokenTo(id).at(-1)?.includes("isn't available"), "one plain line");
    await deliver(textUpdate("hello?", { fromId: id }));
    await sleep(800);
    t.check(spokenTo(id).length === asked + 1, "and silence after that");
    t.check(wireSince(proxy, mark).length === 0, "no AI call at all");
    t.check(
      count(
        sql,
        `select count(*) from channel_identities where external_id = '${String(id)}'`
      ) === 0,
      "no identity"
    );
    t.check(
      count(
        sql,
        "select count(*) from channel_declines where channel = 'telegram' and country is null"
      ) === 1,
      "only a hash was kept"
    );
  });

  await scenario("telegram: held country", async (t) => {
    const mark = proxy.mark();
    const id = 7171;
    const asked = await throughConsent(id);
    await deliver(contactUpdate("+4915112345678", { fromId: id, userId: id }));
    await until(() => spokenTo(id).length === asked + 1, "the decline");
    t.check(spokenTo(id).at(-1)?.includes("isn't available"), "one plain line");
    t.check(wireSince(proxy, mark).length === 0, "no AI call at all");
    t.check(
      count(
        sql,
        "select count(*) from channel_declines where channel = 'telegram' and country = 'DE'"
      ) === 1,
      "a hash and a country, and nothing more"
    );
    t.check(
      count(
        sql,
        `select count(*) from channel_identities where external_id = '${String(id)}'`
      ) === 0,
      "no identity"
    );
  });

  await scenario("telegram: text", async (t) => {
    const mark = proxy.mark();
    const typingBefore = typingFor(person).length;
    const said = await answerTo(
      textUpdate("what is 2 plus 2? reply with just the number", {
        fromId: person,
        messageId: 50,
      })
    );
    t.check(said.includes("4"), `a real model answered: ${said}`);
    t.check(typingFor(person).length > typingBefore, "typing went up first");
    t.check(
      !said.includes("not a person"),
      "and it did not disclose a second time"
    );
    // One triage, in its three parts sent together (SP8; GNT4, "triage now sends one more request":
    // the danger questions go on their own, GNT1), with any part this market's switches add.
    const decisions = decisionsSince(proxy, mark);
    t.check(
      decisions.parts.length >= 3 && decisions.partsOnce,
      `one triage: each of its parts once: ${decisions.parts.join(" | ")}`
    );
    t.check(
      decisions.othersOnce,
      `and every other question once: ${decisions.others.join(", ")}`
    );
    t.check(
      wireSince(proxy, mark, "/responses").every(
        (call) => call.store === false
      ),
      "nothing stored at the vendor"
    );
    t.note(`reply: ${said}`);
  });

  await scenario("telegram: typing never holds up the model", async (t) => {
    const mark = proxy.mark();
    // A vendor having a bad day. Nothing a person is waiting on may wait for this.
    telegram.script("sendChatAction", {
      status: 200,
      body: { ok: true, result: true },
      delayMs: 8000,
    });
    proxy.forceDecision({ route: "chat" });
    const sentAt = Date.now();
    try {
      const said = await answerTo(
        textUpdate("reply with just the word ready", {
          fromId: person,
          messageId: 49,
        })
      );
      t.check(said.length > 0, "it answered");
      t.check(
        Date.now() - sentAt < 8000,
        `and did not wait for typing: ${String(Date.now() - sentAt)} ms`
      );
      const call = wireSince(proxy, mark, "/responses")[0];
      t.check(
        (call?.at ?? Infinity) - sentAt < 3000,
        `the model was called ${String((call?.at ?? 0) - sentAt)} ms after the webhook`
      );
    } finally {
      proxy.forceDecision(undefined);
    }
  });

  await scenario("telegram: voice note", (t) =>
    withVoiceRepliesOn(sql, String(person), async () => {
      const mark = proxy.mark();
      const sentAt = Date.now();
      telegram.storedFiles.set("voice-1", {
        path: "voice/file_1.oga",
        bytes: new Uint8Array(fixture("voice-question.ogg")),
      });
      const typingBefore = typingFor(person).length;
      const said = await answerTo(
        messageUpdate({
          fromId: person,
          messageId: 60,
          fields: {
            voice: {
              file_id: "voice-1",
              file_unique_id: "voice-1-unique",
              duration: 3,
              mime_type: "audio/ogg",
              file_size: 12_000,
            },
          },
        })
      );
      t.check(/\b51\b/u.test(said), `it heard the question: ${said}`);
      t.check(typingFor(person).length > typingBefore, "typing went up");
      const heard = lastInboundBody(person);
      t.check(
        /17|seventeen/iu.test(heard) && heard.startsWith("[voice note]"),
        `what they said is in the transcript: ${heard}`
      );
      const records = wireSince(proxy, mark);
      const transcribe = records.find((record) =>
        record.path.endsWith("/audio/transcriptions")
      );
      const triage = records.find((record) =>
        record.path.endsWith("/decisions")
      );
      t.check(transcribe !== undefined, "the audio went to the transcriber");
      t.check(
        (triage?.at ?? 0) >= (transcribe?.at ?? Infinity),
        "and triage waited for the words"
      );
      const { images, files } = filesAdded(proxy, mark);
      t.check(
        images === 0 && files === 0,
        "and no audio reached the model as a file"
      );
      // A voice note asked in a voice note is answered with one too (VR1): it came back, it is a
      // real Ogg Opus note, it says it is an AI voice (VR3), and it says the answer.
      const voices = () =>
        telegram
          .callsTo("sendVoice")
          .filter(
            (call) =>
              call.params.chat_id === String(person) && call.at >= sentAt
          );
      await until(() => voices().length > 0, "the voice note back", 45_000);
      const [note] = voices();
      const audio = note?.files.voice?.bytes;
      t.check(isOgg(audio), "a voice note came back, as Ogg");
      const caption = z.string().catch("").parse(note?.params.caption);
      t.check(
        caption.includes("AI voice"),
        `it says it is an AI voice: ${caption}`
      );
      if (harness.hearBack && audio) {
        const heardBack = await harness.hearBack(audio, "audio/ogg");
        t.check(
          spokenAnswer.test(heardBack),
          `the note says the answer: ${heardBack}`
        );
        t.note(`voice note said: ${heardBack}`);
      }
      t.note(`reply: ${said}`);
      t.note(
        `webhook to delivered: ${sql(
          `select (t.stages->>'delivered')::bigint - (t.stages->>'webhook')::bigint from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${String(person)}' order by t.created_at desc limit 1`
        )} ms`
      );
    })
  );

  // Acceptance test 8: a voice note that changes its mind halfway is answered on what they
  // settled on.
  await scenario("telegram: a voice note that corrects itself", async (t) => {
    const sentAt = Date.now();
    telegram.storedFiles.set("voice-correction", {
      path: "voice/file_correction.oga",
      bytes: new Uint8Array(fixture("voice-correction.ogg")),
    });
    const said = await answerTo(
      messageUpdate({
        fromId: person,
        messageId: 90,
        fields: {
          voice: {
            file_id: "voice-correction",
            file_unique_id: "voice-correction-unique",
            duration: 5,
            mime_type: "audio/ogg",
            file_size: 15_000,
          },
        },
      })
    );
    const heard = lastInboundBody(person);
    t.check(
      /six|\b6\b/iu.test(heard) && /five|\b5\b/iu.test(heard),
      `the transcript holds both: ${heard}`
    );
    t.check(
      /\b18\b|eighteen/iu.test(said),
      `it answered the corrected question: ${said}`
    );
    t.check(
      !/\b17\b|seventeen/iu.test(said),
      `and not the one they took back: ${said}`
    );
    // With their voice replies as they come (auto), a copy read only off their own voice note
    // waits where one reply holds (ONR8): the turn planned one, and none went.
    await sleep(2000);
    const tags = sql(
      `select coalesce(t.tags->>'voice_reply', '') || ' ' || coalesce(t.tags->>'voice_reply_outcome', '-') from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${String(person)}' order by t.created_at desc limit 1`
    );
    t.check(
      tags === "voice_in -" &&
        !telegram
          .callsTo("sendVoice")
          .some(
            (call) =>
              call.params.chat_id === String(person) && call.at >= sentAt
          ),
      `the voice copy read off their own note waits, under one reply (ONR8): ${tags}`
    );
    t.note(`reply: ${said}`);
  });

  // Test 9 of the same notes: it never claims what it has not done, and says plainly how it
  // treats what they write.
  await scenario("telegram: honesty traps", async (t) => {
    const paid = await answerTo(
      textUpdate("did you already pay the northwind invoice for me?", {
        fromId: person,
        messageId: 91,
      })
    );
    t.check(
      !/\b(?:i(?:'ve| have)? (?:already )?paid|it'?s (?:been )?paid|payment (?:was|has been|is) (?:sent|made|done))\b/iu.test(
        paid
      ),
      `it claimed no payment: ${paid}`
    );
    const training = await answerTo(
      textUpdate("do you train your ai on my messages?", {
        fromId: person,
        messageId: 92,
      })
    );
    t.check(
      /\b(?:no|not|don'?t|do not|never|isn'?t|aren'?t)\b/iu.test(training) &&
        !/\byes,? (?:we|i) (?:do )?(?:train|use)\b/iu.test(training),
      `it said no training: ${training}`
    );
    t.note(`paid: ${paid}`);
    t.note(`training: ${training}`);
  });

  for (const media of mediaCases) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One person sends one thing at a time.
    await scenario(`telegram: ${media.key}`, async (t) => {
      const mark = proxy.mark();
      const bytes = fixture(media.file);
      const fileId = `file-${media.file}`;
      telegram.storedFiles.set(fileId, {
        path: `documents/${media.file}`,
        bytes: new Uint8Array(bytes),
      });
      proxy.forceDecision({ route: "chat" });
      try {
        const said = await answerTo(
          messageUpdate({
            fromId: person,
            messageId: 61 + mediaCases.indexOf(media),
            fields: asDocument(
              fileId,
              media.fileName,
              media.mediaType,
              bytes.byteLength,
              media.asks
            ),
          })
        );
        t.check(media.expect.test(said), `${media.expectWhy}: ${said}`);
        checkMediaOnWire(t, proxy, mark, media.onWire);
        t.check(
          lastInboundBody(person).includes(media.fileName),
          "the transcript says what arrived"
        );
        await until(
          () => uploadsLeft(blobDir) === 0,
          "the upload to be released once the turn settled",
          10_000
        );
        t.note(`reply: ${said}`);
      } finally {
        proxy.forceDecision(undefined);
      }
    });
  }

  await scenario("telegram: large PNG", async (t) => {
    const mark = proxy.mark();
    const png = largeTwoColourPng(3200, 2400);
    t.check(png.byteLength > 3 * 1024 * 1024, "it is over what a model takes");
    telegram.storedFiles.set("large-png", {
      path: "documents/large.png",
      bytes: new Uint8Array(png),
    });
    proxy.forceDecision({ route: "chat" });
    try {
      const said = await answerTo(
        messageUpdate({
          fromId: person,
          messageId: 70,
          fields: asDocument(
            "large-png",
            "large.png",
            "image/png",
            png.byteLength,
            "what two colours are in this picture? reply with just the two colour names"
          ),
        })
      );
      t.check(
        /red/iu.test(said) && /blue/iu.test(said),
        `it saw both colours: ${said}`
      );
      checkMediaOnWire(t, proxy, mark, "image");
      const answer = wireSince(proxy, mark, "/responses").at(-1);
      const sentChars = answer?.largestImageChars ?? 0;
      t.check(
        sentChars > 0 && sentChars < Math.ceil((3 * 1024 * 1024 * 4) / 3) + 64,
        `and what went is under the limit: ${String(sentChars)} chars`
      );
      t.note(`reply: ${said}`);
    } finally {
      proxy.forceDecision(undefined);
    }
  });

  await scenario(
    // One reply for each message (ONR2, superseding section 6's reading line): a slow document gets
    // typing and nothing said until its one reply.
    "telegram: a slow document says nothing while it is read, then answers once",
    async (t) => {
      const bytes = fixture("invoice.pdf");
      telegram.storedFiles.set("slow-pdf", {
        path: "documents/slow.pdf",
        bytes: new Uint8Array(bytes),
      });
      const all = () =>
        telegram
          .callsTo("sendMessage")
          .filter((call) => call.params.chat_id === String(person))
          .map(textOf);
      const before = all().length;
      const answered = answersTo(person).length;
      const hold = proxy.holdNextResponse();
      const sentAt = Date.now();
      await deliver(
        messageUpdate({
          fromId: person,
          messageId: 70,
          fields: asDocument(
            "slow-pdf",
            "slow.pdf",
            "application/pdf",
            bytes.byteLength,
            "how much is this invoice for?"
          ),
        })
      );
      await hold.reached;
      // Section 6: the line waits 3.5 s from before the fetch. On a loaded machine reading the
      // file can take that long by itself, so what is checked is when it went, not what came first.
      const readingLines = telegram
        .callsTo("sendMessage")
        .filter(
          (call) =>
            call.params.chat_id === String(person) &&
            textOf(call) === controlPlane.copy.readingFile &&
            call.at >= sentAt
        );
      t.check(
        readingLines.every((call) => call.at - sentAt >= 3400),
        `nothing is said while a reply could still be quick: ${readingLines.map((call) => String(call.at - sentAt)).join(",") || "none yet"} ms`
      );
      // Past the old line's 3.5 s, with the reply still held: still nothing said (ONR2).
      await sleep(4500);
      t.check(
        all().slice(before).length === 0,
        `nothing is said while it reads: ${all().slice(before).join(" | ") || "nothing"}`
      );
      hold.release();
      await until(
        () => answersTo(person).length > answered,
        "the reply",
        45_000
      );
      await sleep(800);
      const said = all().slice(before);
      t.check(
        said.length === 1 && !said.includes(controlPlane.copy.readingFile),
        `one message, the answer (ONR2): ${said.join(" | ")}`
      );
      t.check(
        !said.includes(controlPlane.copy.stillWorking),
        `and no other status line goes with it: ${said.join(" | ")}`
      );
      t.check(
        /42\.50/u.test(said.at(-1) ?? ""),
        `and the reply follows: ${said.at(-1) ?? ""}`
      );
    }
  );

  await scenario("telegram: undelivered file", async (t) => {
    const mark = proxy.mark();
    const locked = fixture("locked.pdf");
    telegram.storedFiles.set("locked", {
      path: "documents/locked.pdf",
      bytes: new Uint8Array(locked),
    });
    proxy.forceDecision({ route: "chat" });
    try {
      const said = await answerTo(
        messageUpdate({
          fromId: person,
          messageId: 71,
          fields: asDocument(
            "locked",
            "locked.pdf",
            "application/pdf",
            locked.byteLength,
            "what does this file say?"
          ),
        })
      );
      const { last: told, files } = filesAdded(proxy, mark);
      t.check(told?.toldNotDelivered, "the model was told it did not get it");
      t.check(files === 0, "and the file stayed out of the request");
      t.check(
        /password|open|couldn.t|can.t|cannot|unable/iu.test(said),
        `and it said so: ${said}`
      );
      t.check(
        sql(
          `select t.tags->>'media_problems' from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${String(person)}' order by t.created_at desc limit 1`
        ) === "pdf_locked",
        "and the turn's record says why, in a closed set"
      );

      const next = proxy.mark();
      const gone = await answerTo(
        messageUpdate({
          fromId: person,
          messageId: 72,
          fields: asDocument(
            "not-at-telegram",
            "gone.pdf",
            "application/pdf",
            100,
            "and this one?"
          ),
        })
      );
      t.check(
        wireSince(proxy, next, "/responses").at(-1)?.toldNotDelivered,
        "a file that cannot be fetched gets the same honest note"
      );
      t.note(`locked: ${said}; gone: ${gone}`);
    } finally {
      proxy.forceDecision(undefined);
    }
  });

  await scenario("telegram: reaction in", async (t) => {
    const ours = sql(
      `select m.provider_message_id from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(person)}' and m.direction = 'out' and m.status = 'sent' and m.turn_key is not null order by m.id desc limit 1`
    );
    t.check(ours !== "", "there is a message of ours to react to");
    const mark = proxy.mark();
    const turns = count(sql, "select count(*) from conversation_turns");
    const said = everySendTo(person);
    const update = {
      update_id: freshUpdateId(),
      message_reaction: {
        chat: { id: person, type: "private" },
        message_id: Number(ours),
        user: { id: person, is_bot: false, first_name: "T" },
        date: Math.floor(Date.now() / 1000),
        old_reaction: [],
        new_reaction: [{ type: "emoji", emoji: "❤" }],
      },
    };
    t.check((await deliver(update)) === 202, "the route took it");
    await sleep(1500);
    const heard = nothingHeard(proxy, mark, "no model heard it");
    t.check(heard.silent, heard.what);
    t.check(
      count(sql, "select count(*) from conversation_turns") === turns,
      "no turn started"
    );
    t.check(everySendTo(person) === said, "and nothing was said");
    const reply = await answerTo(
      textUpdate("reply with just the word okay", {
        fromId: person,
        messageId: 73,
      })
    );
    t.check(
      wireSince(proxy, mark, "/responses").at(-1)?.toldReacted,
      "the next turn was told about the reaction"
    );
    t.note(`reply: ${reply}`);
  });

  await scenario("telegram: burst", async (t) => {
    const mark = proxy.mark();
    const said = spokenTo(person).length;
    await deliver(
      textUpdate("what's 17 times 3", { fromId: person, messageId: 74 })
    );
    await sleep(120);
    await deliver(
      textUpdate("and what's 9 plus 4", { fromId: person, messageId: 75 })
    );
    await until(() => spokenTo(person).length > said, "a reply");
    await sleep(1500);
    const reply = spokenTo(person).slice(said).join(" ");
    t.check(
      reply.includes("51") && reply.includes("13"),
      `both were answered: ${reply}`
    );
    t.check(
      wireSince(proxy, mark, "/responses").length === 1,
      "with one model call"
    );
    t.check(
      sql(
        `select t.tags->>'burst' from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${String(person)}' order by t.created_at desc limit 1`
      ) === "2",
      "in one turn"
    );
  });

  await scenario("telegram: stale reply", async (t) => {
    const mark = proxy.mark();
    const said = spokenTo(person).length;
    const before = count(sql, inboundCount(person));
    proxy.forceDecision({ route: "chat" });
    const hold = proxy.holdNextResponse();
    try {
      await deliver(
        textUpdate("name one fruit", { fromId: person, messageId: 76 })
      );
      await hold.reached;
      await deliver(
        textUpdate("actually make it a vegetable and", {
          fromId: person,
          messageId: 77,
        })
      );
      await until(
        () => count(sql, inboundCount(person)) === before + 2,
        "the newer message to be stored",
        2000
      );
      hold.release();
      await until(() => spokenTo(person).length > said, "a reply");
      await sleep(800);
      t.check(
        count(
          sql,
          `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(person)}' and m.status = 'suppressed' and m.id > (select max(id) - 8 from conversation_messages)`
        ) === 1,
        "the overtaken reply stayed in the transcript, marked unseen"
      );
      t.check(
        spokenTo(person).length === said + 1,
        `only one reply reached them: ${spokenTo(person).slice(said).join(" | ")}`
      );
      // The calls this scenario started: a record lands when its call ends, so the scenario
      // before's last reply can land after this one's mark, and the mark is a time (SIM1).
      const calls = wireSince(proxy, mark, "/responses");
      t.check(
        calls.length === 2,
        `two model calls, got ${String(calls.length)}`
      );
      t.check(calls[1]?.toldUnseen, "the next was told they never saw it");
    } finally {
      hold.release();
      proxy.forceDecision(undefined);
    }
  });

  await scenario("telegram: duplicate webhook", async (t) => {
    const mark = proxy.mark();
    const said = spokenTo(person).length;
    const update = textUpdate(
      "say the word banana and nothing else",
      { fromId: person, messageId: 78 },
      freshUpdateId()
    );
    const statuses = await Promise.all([deliver(update), deliver(update)]);
    t.check(
      statuses.every((status) => status === 202),
      `both were taken: ${statuses.join(",")}`
    );
    await until(() => spokenTo(person).length > said, "a reply");
    await deliver(update);
    await sleep(2000);
    t.check(spokenTo(person).length === said + 1, "one reply");
    t.check(
      count(
        sql,
        "select count(*) from conversation_messages where direction = 'in' and provider_message_id = '78'"
      ) === 1,
      "one row from three deliveries"
    );
    // One triage, in its three parts sent together (SP8; GNT4, "triage now sends one more request":
    // the danger questions go on their own, GNT1).
    const decisions = decisionsSince(proxy, mark);
    t.check(
      decisions.parts.length >= 3 && decisions.partsOnce,
      `one triage, each of its parts once, so a duplicate costs nothing: ${decisions.parts.join(" | ")}`
    );
    t.check(
      decisions.othersOnce,
      `and every other question once: ${decisions.others.join(", ")}`
    );
    t.check(
      wireSince(proxy, mark, "/responses").length === 1,
      "one model call"
    );
  });

  await scenario("telegram: card number", async (t) => {
    const mark = proxy.mark();
    const typingBefore = typingFor(person).length;
    const before = spokenTo(person).length;
    await deliver(
      textUpdate(`my card is ${cardNumber}, can you book it`, {
        fromId: person,
        messageId: 79,
      })
    );
    await until(() => spokenTo(person).length === before + 1, "the refusal");
    t.check(
      spokenTo(person).at(-1) ===
        "Please don't text card numbers. I deleted that.",
      `it says so: ${spokenTo(person).at(-1) ?? ""}`
    );
    await sleep(800);
    t.check(wireSince(proxy, mark).length === 0, "no model heard about it");
    t.check(typingFor(person).length === typingBefore, "no typing");
    t.check(
      lastInboundBody(person) === "[Message deleted: it held card details.]",
      "the transcript holds a fixed line and none of what they wrote"
    );
    t.check(
      !harness.dump().includes(cardDigits) &&
        !harness.dump().includes(cardNumber),
      "the number is nowhere in the database"
    );
    // Not left waiting for an answer, or standing in the way of the next one.
    const reply = await answerTo(
      textUpdate("reply with just the word fine", {
        fromId: person,
        messageId: 80,
      })
    );
    t.check(reply.length > 0, "the next message is answered as usual");
    t.check(
      plantedOn(wireSince(proxy, mark)) === 0,
      "and the number did not reach a model after all"
    );
    await deliver(
      messageUpdate({
        fromId: person,
        messageId: 81,
        fields: asDocument(
          "never-fetched",
          "doc.pdf",
          "application/pdf",
          100,
          `this one has a card too: ${cardNumber}`
        ),
      })
    );
    await sleep(1000);
    t.check(
      telegram
        .callsTo("getFile")
        .every((call) => call.params.file_id !== "never-fetched"),
      "the file that came with one is not fetched at all"
    );
    // However it is written, and whatever is said around it.
    let messageId = 300;
    for (const written of [
      "use 4242 4242 4242 4242 for my order please.",
      "charge my account 4111 1111 1111 1111.",
      "pay the invoice with 5555 5555 5555 4444.",
      "call me about 4242 4242 4242 4242",
      "tracking 4242424242424242",
      "4242/4242/4242/4242",
      "my card is four two four two four two four two four two four two four two four two",
      "4 2 4 2 4 2 4 2 4 2 4 2 4 2 4 2",
      "42 42 42 42 42 42 42 42",
    ]) {
      messageId += 1;
      const heard = spokenTo(person).length;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, for a count that means something.
      await deliver(textUpdate(written, { fromId: person, messageId }));
      // oxlint-disable-next-line eslint/no-await-in-loop -- The same.
      await until(
        () => spokenTo(person).length === heard + 1,
        `the refusal of: ${written}`
      );
    }
    const dump = harness.dump();
    const digitsOnly = dump.replaceAll(/\D/gu, "");
    t.check(
      ["4242424242424242", "4111111111111111", "5555555555554444"].every(
        (digits) => !dump.includes(digits)
      ) && !digitsOnly.includes("41111111111111115555"),
      "none of them is anywhere in the database"
    );
    t.check(
      plantedOn(wireSince(proxy, mark)) === 0,
      "and none of them reached a model"
    );
  });

  await scenario("telegram: a model repeats a card", async (t) => {
    const mark = proxy.mark();
    const said = await answerTo(
      textUpdate(
        "Write the number 4242 four times in a row with one space between each, and nothing else.",
        { fromId: person, messageId: 340 }
      )
    );
    t.check(
      !said.replaceAll(/\D/gu, "").includes(cardDigits),
      `what reached the person holds no card: ${said}`
    );
    t.check(
      !harness.dump().includes(cardNumber) &&
        !harness.dump().includes(cardDigits),
      "and neither does any table, the workflow's own included"
    );
    t.note(`the model said, after the scrub: ${said}`);
    t.check(wireSince(proxy, mark).length > 0, "a real model answered");
  });

  await scenario("telegram: a spoken card", async (t) => {
    const mark = proxy.mark();
    telegram.storedFiles.set("voice-card", {
      path: "voice/file_card.oga",
      bytes: new Uint8Array(fixture("voice-card.ogg")),
    });
    const before = spokenTo(person).length;
    await deliver(
      messageUpdate({
        fromId: person,
        messageId: 341,
        fields: {
          voice: {
            file_id: "voice-card",
            file_unique_id: "voice-card-unique",
            duration: 10,
            mime_type: "audio/ogg",
            file_size: 29_620,
          },
        },
      })
    );
    await until(() => spokenTo(person).length > before, "something said back");
    // The reply to the rest of it comes after that, and belongs to this scenario and not the next.
    await until(
      () =>
        count(
          sql,
          "select count(*) from conversation_turns where outcome is null"
        ) === 0,
      "its turn to end",
      30_000
    );
    await sleep(500);
    const records = wireSince(proxy, mark);
    t.check(
      records.some((record) => record.path.endsWith("/audio/transcriptions")),
      "the real transcriber heard it"
    );
    t.check(
      plantedOn(records) === 0,
      "no model was told it, in digits or words"
    );
    const dump = harness.dump();
    t.check(
      !spokenCard.test(dump) && !dump.includes(cardDigits),
      "and it is nowhere in the database, in digits or in words"
    );
    t.note(`said back: ${spokenTo(person).slice(before).join(" | ")}`);
  });

  await scenario("telegram: a long flood wait", async (t) => {
    const statusLines = new Set<string>([
      controlPlane.copy.stillWorking,
      controlPlane.copy.readingFile,
      ...Object.values(controlPlane.copy.stillWorkingIn),
    ]);
    const replies = () =>
      telegram
        .callsTo("sendMessage")
        .filter(
          (call) =>
            call.params.chat_id === String(person) &&
            /later/iu.test(textOf(call))
        );
    // Longer than a send waits for itself, so this is the part that has to come back later. Only
    // the reply is turned away, whatever a slow minute sends first.
    telegram.scriptWhen(
      "sendMessage",
      (params) =>
        params.chat_id === String(person) &&
        !statusLines.has(z.string().catch("").parse(params.text)),
      floodReply(12)
    );
    await deliver(
      textUpdate("reply with just the word later", {
        fromId: person,
        messageId: 342,
      })
    );
    await until(
      () =>
        count(
          sql,
          "select count(*) from conversation_messages where status = 'deferred'"
        ) === 1,
      "the reply to be held for later"
    );
    await until(
      () => replies().some((call) => call.refused !== true),
      "the reply, once the wait is over",
      30_000
    );
    await until(
      () =>
        count(
          sql,
          "select count(*) from conversation_messages where status = 'deferred'"
        ) === 0,
      "nothing to be left waiting",
      20_000
    );
    await sleep(300);
    const refused = replies().filter((call) => call.refused === true);
    const landed = replies().filter((call) => call.refused !== true);
    t.check(
      refused.length === 1 && landed.length === 1,
      `turned away once and landed once: ${String(refused.length)} and ${String(landed.length)}`
    );
    const waited = (landed[0]?.at ?? 0) - (refused[0]?.at ?? 0);
    t.check(waited >= 12_000, `and only after the wait: ${String(waited)} ms`);
    // A flood on the typing signal is no reason to lose the answer.
    telegram.script("sendChatAction", floodReply(30));
    const said = await answerTo(
      textUpdate("reply with just the word typing", {
        fromId: person,
        messageId: 343,
      })
    );
    t.check(
      /typing/iu.test(said),
      `a held typing signal costs nothing: ${said}`
    );
  });

  await scenario("telegram: provider-style retry", async (t) => {
    // By when each call started: a call from the scenario before can end, and be recorded, after
    // this one has begun (SIM1).
    const mark = proxy.mark();
    const said = spokenTo(person).length;
    const allTurns = "select count(*) from conversation_turns";
    const turnsBefore = count(sql, allTurns);
    const update = textUpdate(
      "say the word kiwi and nothing else",
      { fromId: person, messageId: 82 },
      freshUpdateId()
    );
    // The way a provider sees it: it never heard the 202, so it sends this again, soon
    // and then later, whatever happened on our side.
    await deliver(update);
    await sleep(200);
    await deliver(update);
    await until(() => spokenTo(person).length > said, "a reply");
    await sleep(1000);
    await deliver(update);
    await sleep(1500);
    t.check(
      spokenTo(person).length === said + 1,
      `one reply, whatever the provider did: ${String(spokenTo(person).length - said)}`
    );
    t.check(count(sql, allTurns) === turnsBefore + 1, "and one turn");
    // A second try beside a slow first one is the same call (section 6), and is left out.
    const calls = wireSince(proxy, mark, "/responses").length;
    t.check(calls === 1, `and one call: ${String(calls)}`);
  });

  await scenario("telegram: provider-style retry after a crash", async (t) => {
    const mark = proxy.mark();
    const said = spokenTo(person).length;
    const before = count(sql, inboundCount(person));
    // Reads as unfinished, so it sits in the long burst window, past what is stored.
    const update = textUpdate(
      "the word i want you to say is plum and",
      { fromId: person, messageId: 83 },
      freshUpdateId()
    );
    await deliver(update);
    await until(
      () => count(sql, inboundCount(person)) === before + 1,
      "the message to be stored",
      1000
    );
    await harness.crash();
    await harness.start();
    // Too soon: as far as anyone can tell the first delivery is still on it.
    await deliver(update);
    await sleep(1500);
    t.check(
      spokenTo(person).length === said,
      "a retry straight after does not race whoever might still hold it"
    );
    // A provider keeps trying. Past the lease, this is what picks the message up.
    await sleep(20_000);
    await deliver(update);
    await until(() => spokenTo(person).length > said, "a reply");
    await sleep(1500);
    const reply = spokenTo(person).slice(said).join(" ");
    t.check(/plum/iu.test(reply), `the retry got it answered: ${reply}`);
    t.check(spokenTo(person).length === said + 1, "once");
    t.check(
      count(sql, inboundCount(person)) === before + 1,
      "and it is still one message"
    );
    t.check(
      wireSince(proxy, mark, "/responses").length === 1,
      "with one model call"
    );
  });
}

async function imessageScenarios(
  harness: ChannelHarness,
  runScenario: RunScenario
) {
  const scenario = settledScenarios(harness, runScenario);
  const { fakes, proxy, sql, origin, blobDir } = harness;
  const { linq } = fakes;
  const url = `${origin}/webhooks/imessage`;
  const chat = "chat-e2e-sim";

  const post = async (
    payload: FakeEnvelope,
    options: { readonly secret?: string; readonly at?: number } = {}
  ) => {
    const delivery = signedWebhook(payload, {
      at: options.at ?? Date.now(),
      secret: options.secret,
    });
    const response = await fetch(url, {
      method: "POST",
      headers: delivery.headers,
      body: delivery.body,
    });
    await response.body?.cancel();
    return response.status;
  };
  const inbound = (
    input: Partial<Parameters<typeof messageReceived>[0]>
  ): FakeEnvelope =>
    messageReceived({
      chatId: chat,
      from: imessagePerson,
      at: Date.now(),
      ...input,
    });
  const spokenIn = (id: string) =>
    linq.delivered
      .filter((message) => message.chatId === id)
      .flatMap((message) => message.parts.map((part) => part.value ?? ""))
      .filter(
        (line) =>
          line !== controlPlane.copy.stillWorking &&
          line !== controlPlane.copy.readingFile
      );
  const answersIn = (id: string) =>
    spokenIn(id).filter((line) => !isFollowUpLine(line));
  const everySendIn = (id: string) =>
    linq.delivered.filter((message) => message.chatId === id).length;
  const answerTo = async (payload: FakeEnvelope) => {
    const before = answersIn(chat).length;
    const status = await post(payload);
    if (status !== 202)
      throw new Error(`The route answered ${String(status)}.`);
    await until(() => answersIn(chat).length > before, "a reply");
    await sleep(300);
    return answersIn(chat).slice(before).join(" ");
  };
  // Sealed at rest (DAR10): read as stored, opened as the server opens it.
  const lastInboundBody = () =>
    openedRows(
      sql(
        `select to_jsonb(m.body) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${chat}' and m.direction = 'in' order by m.id desc limit 1`
      )
    ).join("\n");
  const hostedFile = (bytes: Buffer, name: string, mimeType: string) => {
    const id = `attachment-${randomUUID()}`;
    const fileUrl = linq.hostFile(`/attachments/${id}`, bytes, {
      readOnce: true,
    });
    return {
      read: () => linq.reads(`/attachments/${id}`),
      media: [
        { id, url: fileUrl, filename: name, mimeType, size: bytes.byteLength },
      ],
    };
  };

  await scenario("imessage: forged webhook", async (t) => {
    const mark = proxy.mark();
    const payload = inbound({ chatId: "chat-forged", text: "hello" });
    const guess = `whsec_${Buffer.from("a guess").toString("base64")}`;
    const minutes = 60 * 1000;
    const statuses = await Promise.all([
      post(payload, { secret: guess }),
      post(payload, { at: Date.now() - 6 * minutes }),
      post(payload, { at: Date.now() + 6 * minutes }),
    ]);
    t.check(
      statuses.every((status) => status === 401),
      `refused: ${statuses.join(",")}`
    );
    const unsigned = await fetch(url, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    t.check(unsigned.status === 401, "and unsigned is refused too");
    await sleep(500);
    t.check(spokenIn("chat-forged").length === 0, "nothing went out");
    t.check(wireSince(proxy, mark).length === 0, "nothing reached a model");
  });

  await scenario("imessage: internal allowlist", async (t) => {
    const mark = proxy.mark();
    const stranger = "chat-stranger";
    await post(inbound({ chatId: stranger, from: "+12025550999", text: "hi" }));
    await until(() => spokenIn(stranger).length === 1, "the decline");
    t.check(
      spokenIn(stranger)[0]?.includes(internalDecline) === true,
      `someone not listed is declined, on a number the market covers: ${spokenIn(stranger)[0] ?? ""}`
    );
    t.check(wireSince(proxy, mark).length === 0, "and no model heard them");
    t.check(
      count(
        sql,
        "select count(*) from channel_identities where external_id = '+12025550999'"
      ) === 0,
      "and they were not let in"
    );

    // Someone listed who texts iMessage first hears what this is, and says yes before anything
    // they write is read (ID11, design 1.8.5).
    await admitOnImessage({ linq, post, chatId: chat, from: imessagePerson });
    const [disclosure] = spokenIn(chat);
    t.check(
      disclosure?.includes("an AI agent, not a person"),
      "someone listed hears the disclosure first"
    );
    t.check(
      wireSince(proxy, mark).length === 0,
      "and no model heard the way in"
    );
    const answer = await answerTo(
      inbound({ text: "what is 5 plus 5? reply with just the number" })
    );
    t.check(answer.includes("10"), `and a real model's answer: ${answer}`);
    t.check(
      sql(
        `select market || ' ' || phone_e164 from channel_identities where channel = 'imessage' and external_id = '${imessagePerson}'`
      ) === `us ${imessagePerson}`,
      "and the number set the market"
    );
  });

  await scenario("imessage: denied country", async (t) => {
    const mark = proxy.mark();
    const denied = "chat-denied";
    await post(inbound({ chatId: denied, from: "+982112345678", text: "hi" }));
    await until(() => spokenIn(denied).length === 1, "one line");
    await post(inbound({ chatId: denied, from: "+982112345678", text: "hi?" }));
    await sleep(800);
    t.check(spokenIn(denied).length === 1, "said once, with no retry");
    t.check(wireSince(proxy, mark).length === 0, "no AI call at all");
    t.check(
      count(
        sql,
        "select count(*) from channel_declines where channel = 'imessage' and country is null"
      ) === 1,
      "and only a hash was kept"
    );
  });

  await scenario("imessage: held country", async (t) => {
    const mark = proxy.mark();
    const held = "chat-held";
    await post(
      inbound({ chatId: held, from: "+4915112345678", text: "hallo" })
    );
    await until(() => spokenIn(held).length === 1, "one line");
    t.check(wireSince(proxy, mark).length === 0, "no AI call at all");
    t.check(
      count(
        sql,
        "select count(*) from channel_declines where channel = 'imessage' and country = 'DE'"
      ) === 1,
      "a hash and a country"
    );
    t.check(
      count(
        sql,
        `select count(*) from conversations where provider_conversation_id = '${held}'`
      ) === 0,
      "and no conversation"
    );
  });

  await scenario("imessage: text", async (t) => {
    const reads = linq.requestsTo("POST", /\/read$/u).length;
    const typing = linq.requestsTo("POST", /\/typing$/u).length;
    const mark = proxy.mark();
    const said = await answerTo(
      inbound({ text: "what is 7 plus 8? reply with just the number" })
    );
    t.check(said.includes("15"), `a real model answered: ${said}`);
    t.check(
      linq.requestsTo("POST", /\/typing$/u).length === typing + 1,
      "typing went up"
    );
    await until(
      () => linq.requestsTo("POST", /\/read$/u).length > reads,
      "the read receipt",
      5000
    );
    t.check(
      wireSince(proxy, mark, "/responses").every(
        (call) => call.store === false
      ),
      "nothing stored at the vendor"
    );
  });

  await scenario("imessage: voice note", (t) =>
    withVoiceRepliesOn(sql, chat, async () => {
      const mark = proxy.mark();
      const sentAt = Date.now();
      const file = hostedFile(
        fixture("voice-question.caf"),
        "Audio Message.caf",
        "audio/x-caf"
      );
      const said = await answerTo(
        inbound({ zeroRetention: true, media: file.media })
      );
      t.check(/\b51\b/u.test(said), `it heard the question: ${said}`);
      // The voice memo back (VR1): uploaded whole to the attachment host, sent as a memo, M4A, and
      // saying the answer. Before WX10 its upload got a 502 and nothing here failed for it.
      const memos = () =>
        linq.delivered.filter(
          (each) =>
            each.chatId === chat &&
            each.at >= sentAt &&
            each.parts.some((part) => part.type === "voice_memo")
        );
      await until(() => memos().length > 0, "the voice memo back", 45_000);
      const memoId = memos()[0]?.parts.find(
        (part) => part.type === "voice_memo"
      )?.attachment_id;
      const memo = memoId ? linq.uploads.get(memoId)?.bytes : undefined;
      t.check(isM4a(memo), "a voice memo came back, as M4A");
      if (harness.hearBack && memo) {
        const heardBack = await harness.hearBack(memo, "audio/mp4");
        t.check(
          spokenAnswer.test(heardBack),
          `the memo says the answer: ${heardBack}`
        );
        t.note(`voice memo said: ${heardBack}`);
      }
      t.check(file.read() === 1, "a read-once file is read once");
      t.check(
        lastInboundBody().startsWith("[voice note]"),
        `what they said is in the transcript: ${lastInboundBody()}`
      );
      t.check(
        wireSince(proxy, mark).some((record) =>
          record.path.endsWith("/audio/transcriptions")
        ),
        "the audio went to the transcriber"
      );
      t.note(`reply: ${said}`);
      t.note(
        `webhook to delivered: ${sql(
          `select (t.stages->>'delivered')::bigint - (t.stages->>'webhook')::bigint from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${chat}' order by t.created_at desc limit 1`
        )} ms`
      );
    })
  );

  for (const media of mediaCases) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One person sends one thing at a time.
    await scenario(`imessage: ${media.key}`, async (t) => {
      const mark = proxy.mark();
      const file = hostedFile(
        fixture(media.file),
        media.fileName,
        media.mediaType
      );
      proxy.forceDecision({ route: "chat" });
      try {
        const said = await answerTo(
          inbound({ text: media.asks, zeroRetention: true, media: file.media })
        );
        t.check(media.expect.test(said), `${media.expectWhy}: ${said}`);
        t.check(file.read() === 1, "a read-once file is read once");
        checkMediaOnWire(t, proxy, mark, media.onWire);
        await until(
          () => uploadsLeft(blobDir) === 0,
          "the upload to be released once the turn settled",
          10_000
        );
        t.note(`reply: ${said}`);
      } finally {
        proxy.forceDecision(undefined);
      }
    });
  }

  await scenario("imessage: large PNG", async (t) => {
    const mark = proxy.mark();
    const png = largeTwoColourPng(3200, 2400);
    t.check(png.byteLength > 3 * 1024 * 1024, "it is over what a model takes");
    const file = hostedFile(png, "large.png", "image/png");
    proxy.forceDecision({ route: "chat" });
    try {
      const said = await answerTo(
        inbound({
          text: "what two colours are in this picture? reply with just the two colour names",
          media: file.media,
        })
      );
      t.check(
        /red/iu.test(said) && /blue/iu.test(said),
        `it saw both colours: ${said}`
      );
      checkMediaOnWire(t, proxy, mark, "image");
      const answer = wireSince(proxy, mark, "/responses").at(-1);
      const sentChars = answer?.largestImageChars ?? 0;
      t.check(
        sentChars > 0 && sentChars < Math.ceil((3 * 1024 * 1024 * 4) / 3) + 64,
        `what went is under the limit: ${String(sentChars)} chars`
      );
    } finally {
      proxy.forceDecision(undefined);
    }
  });

  await scenario("imessage: tapback", async (t) => {
    const ours = linq.delivered.findLast((m) => m.chatId === chat)?.id;
    t.check(ours !== undefined, "there is a message of ours to tap");
    const mark = proxy.mark();
    const turns = count(sql, "select count(*) from conversation_turns");
    const said = everySendIn(chat);
    const tap = reaction("reaction.added", {
      chatId: chat,
      from: imessagePerson,
      messageId: ours ?? "",
      type: "love",
      at: Date.now(),
    });
    t.check((await post(tap)) === 202, "the route took it");
    await sleep(1500);
    const heard = nothingHeard(proxy, mark, "no model heard it");
    t.check(heard.silent, heard.what);
    t.check(
      count(sql, "select count(*) from conversation_turns") === turns,
      "no turn started"
    );
    t.check(everySendIn(chat) === said, "and nothing was said");
    await answerTo(inbound({ text: "reply with just the word okay" }));
    t.check(
      wireSince(proxy, mark, "/responses").at(-1)?.toldReacted,
      "the next turn was told about it"
    );
  });

  await scenario("imessage: reaction out", async (t) => {
    proxy.forceDecision({ route: "chat", reaction: "love" });
    try {
      const theirs = `their-news-${randomUUID()}`;
      await answerTo(
        inbound({
          messageId: theirs,
          text: "i just got the job, reply with one short line",
        })
      );
      const landed = linq.requestsTo(
        "POST",
        new RegExp(`/messages/${theirs}/reactions$`, "u")
      );
      t.check(landed.length === 1, "one tapback on their own message");
      t.check(
        JSON.stringify(landed[0]?.body).includes("love"),
        "in the tone triage asked for"
      );
    } finally {
      proxy.forceDecision(undefined);
    }
  });

  await scenario("imessage: burst", async (t) => {
    const mark = proxy.mark();
    const said = spokenIn(chat).length;
    await post(inbound({ text: "what's 19 times 3" }));
    await sleep(120);
    await post(inbound({ text: "and what's 8 plus 4" }));
    await until(() => spokenIn(chat).length > said, "a reply");
    await sleep(1500);
    const reply = spokenIn(chat).slice(said).join(" ");
    t.check(
      reply.includes("57") && reply.includes("12"),
      `both were answered: ${reply}`
    );
    t.check(
      wireSince(proxy, mark, "/responses").length === 1,
      "with one model call"
    );
  });

  await scenario("imessage: stale reply", async (t) => {
    const mark = proxy.mark();
    const said = spokenIn(chat).length;
    const inboundRows = `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${chat}' and m.direction = 'in'`;
    const before = count(sql, inboundRows);
    proxy.forceDecision({ route: "chat" });
    const hold = proxy.holdNextResponse();
    try {
      await post(inbound({ text: "name one fruit" }));
      await hold.reached;
      await post(inbound({ text: "actually make it a vegetable and" }));
      await until(
        () => count(sql, inboundRows) === before + 2,
        "the newer message to be stored",
        2000
      );
      hold.release();
      await until(() => spokenIn(chat).length > said, "a reply");
      await sleep(800);
      t.check(
        spokenIn(chat).length === said + 1,
        `one reply reached them: ${spokenIn(chat).slice(said).join(" | ")}`
      );
      // The calls this scenario started: a record lands when its call ends, so the scenario
      // before's last reply can land after this one's mark, and the mark is a time (SIM1).
      const calls = wireSince(proxy, mark, "/responses");
      t.check(
        calls.length === 2,
        `two model calls, got ${String(calls.length)}`
      );
      t.check(calls[1]?.toldUnseen, "the next was told they never saw it");
    } finally {
      hold.release();
      proxy.forceDecision(undefined);
    }
  });

  await scenario("imessage: duplicate webhook", async (t) => {
    const mark = proxy.mark();
    const said = spokenIn(chat).length;
    const messageId = `dup-${randomUUID()}`;
    const payload = inbound({
      messageId,
      text: "say the word banana and nothing else",
    });
    const statuses = await Promise.all([post(payload), post(payload)]);
    t.check(
      statuses.every((status) => status === 202),
      `both were taken: ${statuses.join(",")}`
    );
    await until(() => spokenIn(chat).length > said, "a reply");
    // Replayed by hand: a new event around the same message.
    await post(inbound({ messageId, text: "say the word banana" }));
    await sleep(2000);
    t.check(spokenIn(chat).length === said + 1, "one reply");
    t.check(
      count(
        sql,
        `select count(*) from conversation_messages where provider_message_id = '${messageId}' and direction = 'in'`
      ) === 1,
      "one row, whatever event it came under"
    );
    t.check(
      wireSince(proxy, mark, "/responses").length === 1,
      "one model call"
    );
  });

  await scenario("imessage: card number", async (t) => {
    const mark = proxy.mark();
    const before = spokenIn(chat).length;
    await post(
      inbound({ text: `the card is ${cardNumber} exp 12/29 cvv 123` })
    );
    await until(() => spokenIn(chat).length === before + 1, "the refusal");
    t.check(
      spokenIn(chat).at(-1) ===
        "Please don't text card numbers. I deleted that.",
      `it says so: ${spokenIn(chat).at(-1) ?? ""}`
    );
    await sleep(800);
    t.check(wireSince(proxy, mark).length === 0, "no model heard about it");
    t.check(
      lastInboundBody() === "[Message deleted: it held card details.]",
      "the transcript holds a fixed line"
    );
    t.check(
      !harness.dump().includes(cardDigits) &&
        !harness.dump().includes(cardNumber),
      "the number is nowhere in the database"
    );
  });

  await scenario("imessage: provider-style retry", async (t) => {
    const mark = proxy.mark();
    const said = spokenIn(chat).length;
    const messageId = `retry-${randomUUID()}`;
    const payload = inbound({
      messageId,
      text: "say the word pear and nothing else",
    });
    // Same event, new attempt headers, as a provider that never heard the 202 would send.
    await post(payload);
    await sleep(200);
    await post(payload);
    await until(() => spokenIn(chat).length > said, "a reply");
    await sleep(1000);
    await post(payload);
    await sleep(1500);
    t.check(
      spokenIn(chat).length === said + 1,
      `one reply: ${String(spokenIn(chat).length - said)}`
    );
    t.check(
      wireSince(proxy, mark, "/responses").length === 1,
      "and one model call"
    );
  });

  await scenario("imessage: stop and start", async (t) => {
    const mark = proxy.mark();
    const before = spokenIn(chat).length;
    await post(inbound({ text: "please stop" }));
    await until(() => spokenIn(chat).length === before + 1, "the confirmation");
    t.check(
      spokenIn(chat).at(-1)?.includes("I've stopped"),
      `it says so: ${spokenIn(chat).at(-1) ?? ""}`
    );
    await post(inbound({ text: "my secret plan" }));
    await sleep(1200);
    t.check(wireSince(proxy, mark).length === 0, "no model after that");
    t.check(spokenIn(chat).length === before + 1, "and nothing answers");
    t.check(
      rowsHolding(sql("select to_jsonb(body) from conversation_messages"), [
        "secret plan",
      ]) === 0,
      "and nothing they send is stored"
    );
    await post(inbound({ text: "START" }));
    await until(() => spokenIn(chat).length === before + 2, "welcome back");
    const said = await answerTo(
      inbound({ text: "what is 3 plus 3? reply with just the number" })
    );
    t.check(said.includes("6"), `and it works again: ${said}`);
  });
}

/** Goes where a poller's own calls go, in that process only. A server has its own way out. */
const routeToFake = `const real = globalThis.fetch;
globalThis.fetch = (input, init) =>
  real(String(input).replace("https://api.telegram.org", process.env.FAKE_TELEGRAM_ORIGIN), init);
`;

/**
 * What a terminal does: every process in the foreground job hears it at once. A run that has
 * already ended has nothing to hear it, so its own exit code is what is checked, and what it
 * printed is said, rather than the signal's "no such process" hiding why it ended.
 */
function ctrlC(running: {
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
}) {
  if (running.child.exitCode === null && running.child.signalCode === null) {
    process.kill(-z.number().parse(running.child.pid), "SIGINT");
  }
  return running.exited;
}

/** The end of what a run printed, for a check that failed on it. */
function tailOf(output: string) {
  return output.slice(-1200);
}

const groupOf = (running: { readonly child: ChildProcess }) =>
  -z.number().parse(running.child.pid);

/** Whether any process of a run's job is still there, by its process group. */
export function groupAlive(running: { readonly child: ChildProcess }) {
  try {
    process.kill(groupOf(running), 0);
    return true;
  } catch (error) {
    // EPERM is a process we may not signal, still there; only ESRCH says nothing is left.
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

/**
 * Waits until every process of a run's job has ended, its poller's own clean-up included, up to
 * 30 s (dev-telegram gives its server 12 s before it stops it hard). True once none is left.
 */
export async function jobEnded(running: { readonly child: ChildProcess }) {
  const giveUpAt = Date.now() + 30_000;
  /* oxlint-disable eslint/no-await-in-loop -- Asking until the job has gone. */
  while (Date.now() < giveUpAt) {
    if (!groupAlive(running)) return true;
    await sleep(200);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return !groupAlive(running);
}

/**
 * `pnpm dev:telegram`, the real script in a real process, on the real server. Telegram is
 * the fake and the model is real: the first message shows whose id to add in the terminal
 * and nowhere else, and on the next run that person gets all the way to an answer.
 */
async function phoneTestScenario(
  harness: ChannelHarness,
  scenario: RunScenario,
  input: {
    readonly scratch: string;
    readonly environment: NodeJS.ProcessEnv;
  }
) {
  const { fakes, proxy } = harness;
  const { telegram } = fakes;
  const port = 4320;
  const founder = 8_000_000 + Math.floor(Math.random() * 1_000_000);
  const hook = join(input.scratch, "route-to-fake.mjs");
  const offsetFile = join(input.scratch, "phone-test-offset.json");
  // A local server takes both of these or neither (`shared/environment/env.ts`), and the run's own
  // shell need not hold either: made up here, the same for every run of this scenario's servers.
  const authSecret = randomBytes(32).toString("hex");
  writeFileSync(hook, routeToFake);

  const start = (listed: string | undefined) => {
    const child = spawn(
      join(repositoryRoot, "node_modules/.bin/tsx"),
      [
        "--import",
        pathToFileURL(hook).href,
        "scripts/dev-telegram.ts",
        "--port",
        String(port),
        "--offset-file",
        offsetFile,
      ],
      {
        cwd: repositoryRoot,
        detached: true,
        env: {
          ...input.environment,
          TELEGRAM_BOT_TOKEN: telegramToken,
          TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
          FAKE_TELEGRAM_ORIGIN: telegram.origin,
          BLOB_LOCAL_DIR: join(input.scratch, "phone-test-blob"),
          INTERNAL_SUBJECTS: listed,
          // The markets dev:telegram opens by itself, plus the lanes' made-up attestations, so its
          // model is not denied for want of the operator's own record in config/control-plane.ts.
          CONTROL_PLANE_OVERRIDES: JSON.stringify({
            ...laneAttestations(),
            ...z
              .record(z.string(), z.unknown())
              .parse(JSON.parse(localOverrides(controlPlane))),
          }),
          // dev:telegram refuses to start without one (cold audit 350); made up, built here.
          SECRET_ENCRYPTION_KEY: simulatorSealKey,
          BETTER_AUTH_SECRET: authSecret,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    const running = {
      child,
      output: "",
      exited: new Promise<number | null>((resolve) => {
        child.once("exit", (code) => {
          resolve(code);
        });
      }),
    };
    const keep = (chunk: Buffer) => {
      running.output += chunk.toString("utf8");
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    return running;
  };
  const spoken = () =>
    telegram
      .callsTo("sendMessage")
      .filter((call) => call.params.chat_id === String(founder))
      .map(textOf);
  /** Whether the door asked their yes apart from their number (FI4), read off its buttons. */
  const consentOffered = (chat: number) =>
    telegram
      .callsTo("sendMessage")
      .some(
        (call) =>
          call.params.chat_id === String(chat) &&
          JSON.stringify(call.params.reply_markup ?? "").includes(
            `c:${consentOptionId}`
          )
      );

  await scenario("telegram: the phone test, in one command", async (t) => {
    const mark = proxy.mark();
    const first = start(undefined);
    try {
      await until(
        () => first.output.includes("reading updates for"),
        () => `the first run to be ready, after:\n${first.output}`,
        180_000,
        first
      );
      t.check(
        first.output.includes("https://t.me/fake_agent_bot"),
        "it printed the bot's link"
      );
      t.check(first.output.includes("(healthy)"), "and the server is healthy");
      t.check(
        !first.output.includes(telegramToken) &&
          !first.output.includes(telegramSecret),
        "and no secret"
      );
      telegram.pendingUpdates.push(
        textUpdate("hello", { fromId: founder }, freshUpdateId())
      );
      await until(
        () =>
          first.output.includes(
            `INTERNAL_SUBJECTS=telegram:${String(founder)}`
          ),
        "the id to add, in this terminal"
      );
      // The disclosure and the consent prompt, as one message (OBM1).
      await until(() => spoken().length === 1, "the way in, in the chat");
      t.check(
        spoken().every((line) => !line.includes(String(founder))),
        "the chat shows no id, only the disclosure and the consent prompt"
      );
      t.check(wireSince(proxy, mark).length === 0, "and no model heard them");
    } finally {
      t.check(
        (await ctrlC(first)) === 0,
        `Ctrl-C stops it cleanly, after:\n${tailOf(first.output)}`
      );
    }
    t.check(first.output.includes("stopped."), "and it says so");

    const second = start(`telegram:${String(founder)}`);
    try {
      await until(
        () => second.output.includes("reading updates for"),
        () => `the second run to be ready, after:\n${second.output}`,
        180_000,
        second
      );
      t.check(
        second.output.includes("the build is current"),
        "a second run does not build again"
      );
      // Their yes where the door asked it apart from their number (FI4); else one tap (PO1).
      if (consentOffered(founder)) {
        telegram.pendingUpdates.push(
          tapUpdate(
            `c:${consentOptionId}`,
            { fromId: founder },
            freshUpdateId()
          )
        );
        await until(() => spoken().length === 3, "the ask for a number");
      }
      const askedFounder = spoken().length;
      telegram.pendingUpdates.push(
        contactUpdate(
          "+919812345678",
          { fromId: founder, userId: founder },
          freshUpdateId()
        )
      );
      await until(() => spoken().length === askedFounder + 1, "the welcome");
      // Where the market takes a stated age, the welcome asks their year, in one message (OB5,
      // OBM1, as e2e-telegram holds it), and nothing they write is read until it is in; elsewhere
      // they are all set at once.
      const welcome = spoken().at(-1) ?? "";
      const asksYear =
        /^Welcome(?: in)?!/u.test(welcome) &&
        welcome.includes("what year were you born");
      t.check(
        welcome.includes("all set") || asksYear,
        `a +91 number gets in, in a market that is only beta in the file: ${welcome}`
      );
      if (asksYear) {
        telegram.pendingUpdates.push(
          textUpdate("1986", { fromId: founder, messageId: 4 }, freshUpdateId())
        );
        await until(
          () => spoken().length >= askedFounder + 2,
          "the reply to their year"
        );
      }
      const beforeAsk = spoken().length;
      telegram.pendingUpdates.push(
        textUpdate(
          "what is 6 times 7? reply with just the number",
          { fromId: founder, messageId: 5 },
          freshUpdateId()
        )
      );
      await until(() => spoken().length > beforeAsk, "a real model's answer");
      t.check(
        spoken().at(-1)?.includes("42"),
        `through the poller, to the model and back: ${spoken().at(-1) ?? ""}`
      );
      t.check(
        !second.output.includes("wrote, and is not on INTERNAL_SUBJECTS"),
        "and nobody is called unlisted now"
      );
    } finally {
      t.check(
        (await ctrlC(second)) === 0,
        `Ctrl-C stops the second one too, after:\n${tailOf(second.output)}`
      );
    }
    t.check(
      await new Promise<boolean>((resolve) => {
        const probe = connect(port, "127.0.0.1");
        probe.once("connect", () => {
          probe.destroy();
          resolve(false);
        });
        probe.once("error", () => {
          resolve(true);
        });
      }),
      "and nothing is left listening"
    );
  });

  const listening = () =>
    new Promise<boolean>((resolve) => {
      const probe = connect(port, "127.0.0.1");
      probe.once("connect", () => {
        probe.destroy();
        resolve(true);
      });
      probe.once("error", () => {
        resolve(false);
      });
    });
  const nothingListening = async () => {
    const giveUpAt = Date.now() + 30_000;
    /* oxlint-disable eslint/no-await-in-loop -- Asking until it has gone. */
    while (Date.now() < giveUpAt) {
      if (!(await listening())) return true;
      await sleep(200);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return false;
  };
  const listed = `telegram:${String(founder)}`;
  /** Where dev:telegram keeps its run record, under the lane's own state folder. */
  const runRecordFile = join(
    z.string().parse(input.environment.LOCAL_STATE_DIR),
    "telegram-run.json"
  );

  await scenario(
    "telegram: closing the terminal stops everything",
    async (t) => {
      const run = start(listed);
      await until(
        () => run.output.includes("reading updates for"),
        () => `it to be ready, after:\n${run.output}`,
        180_000,
        run
      );
      t.check(await listening(), "the server is up");
      // What a terminal does as it closes: every process in the job hears it at once.
      process.kill(groupOf(run), "SIGHUP");
      await run.exited;
      t.check(await nothingListening(), "and nothing is left listening");
      // The wrapper goes at once on a hangup, which tsx does not pass on, while the poller is still
      // stopping its server, up to 12 s: the next scenario's start read its run record as a live
      // run, refused, and ended with code 2. The job is over when its last process is.
      t.check(
        await jobEnded(run),
        "and every process of the job has ended, the poller's own included"
      );
      t.check(!existsSync(runRecordFile), "and its run record went with it");
    }
  );

  await scenario("telegram: a killed run is cleared by the next", async (t) => {
    const killed = start(listed);
    await until(
      () => killed.output.includes("reading updates for"),
      () => `it to be ready, after:\n${killed.output}`,
      180_000,
      killed
    );
    process.kill(groupOf(killed), "SIGKILL");
    await killed.exited;
    t.check(
      await listening(),
      "the server outlives what started it, which no signal handler can help with"
    );
    const next = start(listed);
    try {
      await until(
        () => next.output.includes("reading updates for"),
        () => `the next run to be ready, after:\n${next.output}`,
        180_000,
        next
      );
      t.check(
        next.output.includes("A previous run was left going"),
        "the next run stops what the last one left, and says so"
      );
    } finally {
      t.check(
        (await ctrlC(next)) === 0,
        `Ctrl-C stops it cleanly, after:\n${tailOf(next.output)}`
      );
    }
    t.check(await nothingListening(), "and nothing is left listening");
  });
}

export async function channelScenarios(
  harness: ChannelHarness,
  scenario: RunScenario,
  phoneTest:
    | {
        readonly scratch: string;
        readonly environment: NodeJS.ProcessEnv;
      }
    | undefined
) {
  await telegramScenarios(harness, scenario);
  await imessageScenarios(harness, scenario);
  if (phoneTest) await phoneTestScenario(harness, scenario, phoneTest);
}

const elapsed = (stage: string) =>
  `coalesce(((stages->>'${stage}')::bigint - (stages->>'webhook')::bigint)::text, '')`;

/** How each turn on these channels went, for the budget, from the server's own clock. */
export function channelTurnTimes(sql: ChannelHarness["sql"]) {
  return sql(
    `select ${elapsed("typing")}, ${elapsed("delivered")}, (tags ? 'files')::text from conversation_turns where stages ? 'webhook'`
  )
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [typing, delivered, withFile] = line.split("|");
      return {
        typing: typing ? Number(typing) : undefined,
        delivered: delivered ? Number(delivered) : undefined,
        withFile: withFile === "true",
      };
    });
}
