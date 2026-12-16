/**
 * Scenarios of the app lane (`pnpm test:e2e-app`) that its journey (`tests/journeys/app.journey.ts`)
 * runs too: each body moved here unchanged from `scripts/e2e-app.ts`, so the lane on its built
 * server and the journey in a vitest worker run the same steps and the same checks. What differs is
 * only the world each hands in: the lane's reaches its server over HTTP and its Postgres by psql,
 * the journey's calls the same routes in process and reads its own PGlite.
 */
import { createHmac } from "node:crypto";
import { z } from "zod";
import type { JsonObject } from "../../../../core/control-plane/types.ts";
import {
  admitOnTelegram,
  textOf,
  textUpdate,
} from "../../../../tests/helpers/fake-telegram.ts";
import type {
  FakeTelegram,
  FakeTelegramCall,
} from "../../../../tests/helpers/fake-telegram.ts";
import { world } from "./front.ts";
import { laneAttestations } from "../../lane-attestations.ts";

/** The lane's bot, made up: no real token is ever read. */
export const appBotToken = "604000:e2e-app-token-not-real";
export const appTelegramSecret = "e2e-app-telegram-secret";
export const appSweepSecret = "e2e-app-sweep-secret";
/** The people the lane lets in, each listed in `INTERNAL_SUBJECTS`. */
export const appTelegramIds = Array.from(
  { length: 8 },
  (_, index) => 60_410 + index
);

/**
 * The server's environment, the same for the lane's built server and for its journey, which adds
 * nothing and leaves out only what it has no use for (a database address, ports, Chromium).
 */
export function appEnv(input: {
  readonly blobDir: string;
  readonly stateDir: string;
  readonly frontUrl: string;
  readonly publicOrigin: string;
}) {
  return {
    OPENAI_API_KEY: "e2e-app-key-not-real",
    BRAVE_SEARCH_API_KEY: "e2e-app-brave-key-not-real",
    TELEGRAM_BOT_TOKEN: appBotToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: appTelegramSecret,
    INTERNAL_SUBJECTS: appTelegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.status": "internal",
      "markets.us.overrides.blob": ["local-fs"],
      "markets.us.overrides.browser": ["local-chromium"],
    }),
    BLOB_LOCAL_DIR: input.blobDir,
    // Its own, so it never shares state with another run on this machine.
    LOCAL_STATE_DIR: input.stateDir,
    EGRESS_TRACE_PROXY: input.frontUrl,
    SUBJECT_HASH_KEY: "e2e-app-subject-key",
    MESSAGING_SWEEP_SECRET: appSweepSecret,
    BETTER_AUTH_URL: input.publicOrigin,
    EVE_SCHEDULES_DISABLED: "1",
  };
}

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
}

/** The inline keyboard a sent message carries, as one list of its buttons. */
export function markupOf(sent: FakeTelegramCall | undefined) {
  const keyboard = z.object({
    inline_keyboard: z
      .array(z.array(z.looseObject({ text: z.string() })))
      .default([]),
  });
  const written = z.string().safeParse(sent?.params.reply_markup);
  const markup = written.success
    ? keyboard.safeParse(JSON.parse(written.data))
    : keyboard.safeParse(sent?.params.reply_markup ?? {});
  return markup.success ? markup.data.inline_keyboard.flat() : [];
}

/** Telegram's signed opening of a Mini App, made the way Telegram makes it for this bot. */
export function signedOpening(
  userId: number,
  options: {
    readonly authDate?: number;
    readonly start?: string;
    readonly token?: string;
  } = {}
) {
  const params = new URLSearchParams({
    auth_date: String(options.authDate ?? Math.floor(Date.now() / 1000)),
    query_id: "AAE-e2e-app",
    user: JSON.stringify({ id: userId, first_name: "Asha" }),
  });
  if (options.start !== undefined) params.set("start_param", options.start);
  const dataCheck = [...params.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .toSorted()
    .join("\n");
  const secret = createHmac("sha256", "WebAppData")
    .update(options.token ?? appBotToken)
    .digest();
  params.set(
    "hash",
    createHmac("sha256", secret).update(dataCheck).digest("hex")
  );
  return params.toString();
}

/** How a world reaches the app, its fakes and its database. */
export interface AppBase {
  /** A request to the app at its path, over HTTP to a built server or to its route in process. */
  readonly fetchApp: (path: string, init?: RequestInit) => Promise<Response>;
  readonly telegram: FakeTelegram;
  readonly telegramIds: readonly number[];
  readonly publicOrigin: string;
  readonly telegramSecret: string;
  readonly sweepSecret: string;
  /** The first column of the first row, as text. */
  readonly sql: (query: string) => Promise<string>;
  readonly until: (
    condition: () => boolean | Promise<boolean>,
    what: string,
    timeoutMs?: number
  ) => Promise<void>;
  /** Long enough for whatever a message set going to have finished. */
  readonly settle: () => Promise<void>;
}

/** The lane's helpers over a base, the same code for the built server and for the journey. */
export function appWorld(base: AppBase) {
  const {
    fetchApp,
    telegram,
    telegramIds,
    publicOrigin,
    telegramSecret,
    sweepSecret,
    sql,
    until,
    settle,
  } = base;
  const deliver = async (update: JsonObject) => {
    const answer = await fetchApp("/webhooks/telegram", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": telegramSecret,
      },
      body: JSON.stringify(update),
    });
    check(answer.status === 202, `the route answered ${String(answer.status)}`);
    await answer.body?.cancel();
  };
  const callsTo = (chat: number, method = "sendMessage") =>
    telegram
      .callsTo(method)
      .filter((item) => item.params.chat_id === String(chat));
  const spokenTo = (chat: number) => callsTo(chat).map(textOf);

  let nextPerson = 0;
  let nextMessage = 9000;
  const person = async () => {
    const id = telegramIds[nextPerson];
    nextPerson += 1;
    if (id === undefined) throw new Error("Out of people.");
    await admitOnTelegram({
      fake: telegram,
      deliver,
      fromId: id,
      phone: `+1202555${String(4000 + nextPerson)}`,
      text: "hi",
      timeoutMs: 40_000,
      welcomeOnly: true,
    });
    await settle();
    await sql(
      `update channel_identities set age_status = 'adult', age_method = 'self_declare' where external_id = '${String(id)}'`
    );
    return id;
  };
  const send = async (id: number, text: string) => {
    nextMessage += 1;
    await deliver(
      textUpdate(text, { fromId: id, chatId: id, messageId: nextMessage })
    );
  };

  /** A post from the app's own page, as a phone would make it at the public address. */
  const post = (
    path: string,
    body: JsonObject,
    options: { readonly session?: string; readonly origin?: string } = {}
  ) => {
    const headers = new Headers({
      "content-type": "application/json",
      origin: options.origin ?? publicOrigin,
    });
    if (options.session !== undefined) {
      headers.set("x-app-session", options.session);
    }
    return fetchApp(path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  };
  const sessionSchema = z.object({
    ok: z.literal(true),
    token: z.string(),
    opening: z.string().optional(),
  });
  /** A session from the chat's menu button, as Telegram would open it for this person. */
  const openFromMenu = async (id: number) => {
    const answer = await post("/app/session", {
      initData: signedOpening(id),
    });
    check(
      answer.ok,
      `the menu opened for ${String(id)}: ${String(answer.status)}`
    );
    return sessionSchema.parse(await answer.json()).token;
  };
  const read = async (session: string, view: string, item?: string) => {
    const answer = await post(
      "/app/api/read",
      item === undefined ? { view } : { view, item },
      { session }
    );
    check(answer.ok, `read ${view}: ${String(answer.status)}`);
    return z.looseObject({}).parse(await answer.json());
  };
  const act = async (session: string, body: JsonObject) => {
    const answer = await post("/app/api/do", body, { session });
    check(
      answer.ok,
      `do ${JSON.stringify(body.action)}: ${String(answer.status)}`
    );
    return z.looseObject({}).parse(await answer.json());
  };
  /**
   * Until no turn of theirs since `since` is open: a turn's outcome is written only once it has
   * settled (`settleConversationTurn`). A scenario that ends with its turn still going hands that
   * turn the next one's scripted steps, and the next one's own message then takes away the
   * question the turn asked with them (SXR3I-84: AP-07's page turn asked AP-05's share).
   */
  const settled = async (id: number, since: number) => {
    await until(
      async () =>
        (await sql(
          `select count(*) from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${String(id)}' and t.outcome is null and t.created_at >= to_timestamp(${String(since / 1000)})`
        )) === "0",
      `the turn of ${String(id)} to settle`,
      60_000
    );
  };
  const sweep = async () => {
    const answer = await fetchApp("/internal/app/sweep", {
      method: "POST",
      headers: { authorization: `Bearer ${sweepSecret}` },
    });
    check(answer.ok, `the menu sweep: ${String(answer.status)}`);
    return z
      .object({ set: z.number(), reset: z.number() })
      .parse(await answer.json());
  };
  const appLinkIn = (id: number) => {
    const sent = callsTo(id).findLast((item) =>
      markupOf(item).some((button) => "web_app" in button)
    );
    const button = z
      .object({ web_app: z.object({ url: z.string() }) })
      .safeParse(markupOf(sent).find((each) => "web_app" in each));
    return button.success ? button.data.web_app.url : "";
  };
  return {
    deliver,
    callsTo,
    spokenTo,
    person,
    send,
    post,
    sessionSchema,
    openFromMenu,
    read,
    act,
    settled,
    sweep,
    appLinkIn,
  };
}

export type AppScenarioWorld = ReturnType<typeof appWorld> &
  AppBase & { readonly asha: number; readonly ben: number };

/** The shared scenarios, in the lane's order; each lane name is the scenario's own. */
export const appScenarios = {
  /** each private chat's menu button opens the app, and a group's never (AP-01) */
  async menuButtons(w: AppScenarioWorld) {
    const { asha, ben, sweep, telegram, publicOrigin } = w;
    const swept = await sweep();
    check(swept.set >= 2, `the sweep set ${String(swept.set)} buttons`);
    for (const id of [asha, ben]) {
      const menu = telegram.menuButtons.get(String(id));
      check(
        menu?.type === "web_app" &&
          menu.url === `${publicOrigin}/app` &&
          menu.text === "App",
        `${String(id)}'s button opens the app: ${JSON.stringify(menu)}`
      );
    }
    check(
      [...telegram.menuButtons.keys()].every((chat) => !chat.startsWith("-")),
      "no group has one"
    );
    const again = await sweep();
    check(again.set === 0, "a chat already right is left alone");
  },
  /** /app hands over a button that opens it inside Telegram, with no model asked (AP-02) */
  async appCommand(w: AppScenarioWorld) {
    const { asha, callsTo, send, until, appLinkIn, spokenTo, publicOrigin } = w;
    const asked = world.asked;
    const before = callsTo(asha).length;
    await send(asha, "/app");
    await until(() => callsTo(asha).length > before, "the app's button");
    const link = appLinkIn(asha);
    check(
      new RegExp(`^${publicOrigin}/app/o/[A-Za-z0-9_-]{43}$`, "u").test(link),
      `the button opens a one-time link of ours: ${link}`
    );
    check(
      /your app/iu.test(spokenTo(asha).at(-1) ?? ""),
      "with the app's own words"
    );
    check(world.asked === asked, "and no model was asked");
  },
  /** it opens only for its own person (AP-03, CX39) */
  async ownPerson(w: AppScenarioWorld) {
    const {
      asha,
      ben,
      callsTo,
      send,
      until,
      appLinkIn,
      post,
      read,
      sessionSchema,
      settle,
    } = w;
    // The menu button: Telegram's signed opening alone.
    const menu = await post("/app/session", {
      initData: signedOpening(asha),
    });
    check(menu.ok, "the owner's own fresh opening opens it");
    const forged = signedOpening(asha).replace(
      /hash=[0-9a-f]{64}/u,
      `hash=${"0".repeat(64)}`
    );
    check(
      (await post("/app/session", { initData: forged })).status === 403,
      "a forged opening is refused"
    );
    const stale = signedOpening(asha, {
      authDate: Math.floor(Date.now() / 1000) - 3600,
    });
    check(
      (await post("/app/session", { initData: stale })).status === 403,
      "a stale opening is refused"
    );
    check(
      (
        await post("/app/session", {
          initData: signedOpening(asha, { token: "999:another-bot" }),
        })
      ).status === 403,
      "another bot's opening is refused"
    );
    check(
      (
        await post(
          "/app/session",
          { initData: signedOpening(asha) },
          { origin: "https://evil.example" }
        )
      ).status === 403,
      "another site cannot post it"
    );
    check(
      (await post("/app/session", { initData: signedOpening(60_499) }))
        .status === 403,
      "someone we do not know gets nothing"
    );
    // A one-time link inside Telegram: only the account it went to spends it.
    const before = callsTo(asha).length;
    await send(asha, "/app memory");
    await until(() => callsTo(asha).length > before, "a second link");
    const token = appLinkIn(asha).split("/").at(-1) ?? "";
    const stranger = await post("/app/session", {
      initData: signedOpening(ben),
      link: token,
    });
    check(
      stranger.status === 403,
      "a forwarded link opened by someone else opens nothing"
    );
    const owner = await post("/app/session", {
      initData: signedOpening(asha),
      link: token,
    });
    const opened = sessionSchema.parse(await owner.json());
    check(
      opened.opening === "memory",
      "and still opens for its owner, where it pointed"
    );
    check(
      (
        await post("/app/session", {
          initData: signedOpening(asha),
          link: token,
        })
      ).status === 403,
      "once"
    );
    // A link opened anywhere else: a code from the owner's own chat first.
    const outside = callsTo(asha).length;
    await send(asha, "/app");
    await until(() => callsTo(asha).length > outside, "a third link");
    const third = appLinkIn(asha).split("/").at(-1) ?? "";
    const waiting = await post("/app/session", { link: third });
    const held = z
      .object({
        ok: z.literal("code"),
        token: z.string(),
        code: z.string(),
      })
      .parse(await waiting.json());
    check(
      (await post("/app/api/read", { view: "home" }, { session: held.token }))
        .status === 401,
      "it shows nothing before the code"
    );
    check(
      (await post("/app/session/check", {}, { session: held.token })).status ===
        202,
      "and says it is waiting"
    );
    await send(ben, held.code);
    await settle();
    check(
      (await post("/app/session/check", {}, { session: held.token })).status ===
        202,
      "a code sent from someone else's chat confirms nothing"
    );
    await send(asha, held.code);
    await until(
      async () =>
        (await post("/app/session/check", {}, { session: held.token }))
          .status === 200,
      "the code from the owner's chat"
    );
    const home = await read(held.token, "home");
    check(home.market === "US", "then it opens");
    check(
      (await post("/app/api/read", { view: "home" })).status === 401,
      "and nothing opens without a session"
    );
  },
  /** memory changed and forgotten, and health words held for a yes (AP-08) */
  async memory(w: AppScenarioWorld) {
    const { asha, sql, openFromMenu, read, act } = w;
    const content = [
      "<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->",
      "1: my dog is called biscuit",
      "2: I prefer aisle seats",
      "",
    ]
      .join("\n")
      .replaceAll("'", "''");
    await sql(
      `insert into memory_documents (key, content, workspace_id) select 'e2e-app-memory', '${content}', workspace_id from workspace_memberships where user_id = 'better-auth:' || (select user_id from channel_identities where external_id = '${String(asha)}') limit 1`
    );
    const session = await openFromMenu(asha);
    const memorySchema = z.object({
      items: z.array(
        z.object({
          document: z.string(),
          index: z.number(),
          text: z.string(),
        })
      ),
    });
    const items = memorySchema.parse(await read(session, "memory")).items;
    const dog = items.find((item) => item.text.includes("biscuit"));
    check(dog !== undefined, "what they told me is there");
    const saved = await act(session, {
      action: "memory",
      intent: "save",
      document: dog?.document ?? "",
      index: dog?.index ?? 0,
      text: "my dog is called Biscuit, a beagle",
    });
    check(saved.done === "saved", "a change is saved");
    const health = await act(session, {
      action: "memory",
      intent: "save",
      document: dog?.document ?? "",
      index: dog?.index ?? 0,
      text: "I take metformin for diabetes",
    });
    check(health.done === "health", "health words wait for a yes in chat");
    const forgotten = await act(session, {
      action: "memory",
      intent: "delete",
      document: dog?.document ?? "",
      index: dog?.index ?? 0,
    });
    check(forgotten.done === "deleted", "and it can be forgotten");
    const left = memorySchema.parse(await read(session, "memory")).items;
    check(
      !left.some((item) => item.text.toLowerCase().includes("biscuit")),
      "it is gone"
    );
  },
};
