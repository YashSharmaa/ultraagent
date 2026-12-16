/**
 * Decision LK6: every link of ours that goes into a chat is on an address a phone can open, or it
 * is not sent. Two halves. The source: the deployment's own address (`applicationOrigin`) is named
 * in the agent only where nothing made from it reaches a chat, so every link in a chat is made on
 * `publicOrigin` or `publicWebOrigin`, which give none for this machine, a private network or plain
 * http. And the emitters themselves, driven for real on a development run's address
 * (`http://localhost:3000`), on real SQL with only the channel faked: the vault's two links and the
 * connect link say in fixed words why there is none, make no token, and name no address of this
 * machine. With a public address the same calls send their link on it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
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
import type { ToolContext } from "eve/tools";
import { eq } from "drizzle-orm";
import controlPlane from "@config/control-plane";
import type { ConversationRef } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { connectorAttempts } from "@db/schema/connectors";
import { channelIdentities } from "@db/schema/messaging";
import { webGrants } from "@db/schema/web-grants";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import { freshDatabase } from "@tests/rights/fixtures";

function sourceFiles(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      return entry === "tests" || entry === "__tests__"
        ? []
        : sourceFiles(path);
    }
    return /\.tsx?$/u.test(entry) && !/\.test\.tsx?$/u.test(entry)
      ? [path]
      : [];
  });
}

const agentFiles = sourceFiles("agent");
const ownAddress = /\bapplicationOrigin\(/gu;

/** Where the agent may name its own address, how often, and why none of it reaches a chat. */
const allowed = new Map([
  [
    "agent/lib/google-workspace/connect.ts",
    {
      uses: 1,
      why: "The address a provider sends them back to, registered on its client. It goes to the provider in the sign-in request, never into a chat; the link that starts it is made on `publicConnectOrigin` (RH3).",
    },
  ],
  [
    "agent/channels/account.ts",
    {
      uses: 1,
      why: "The web account's own pages (FCO6): whether a cookie is marked Secure. Nothing it makes goes to a chat; the sign-in code it sends holds no address.",
    },
  ],
  [
    "agent/lib/account/requests.ts",
    {
      uses: 1,
      why: "The web account's and the web's places' check on every form (FCO6, WD7): the origin a form from our own pages has to carry. Nothing it makes goes to a chat.",
    },
  ],
  [
    "agent/channels/live.ts",
    {
      uses: 3,
      why: "The live view's own page: its socket's address, and the origin a request from that page has to carry. Nothing it makes goes to a chat.",
    },
  ],
]);

describe("where a link of ours in a chat is made (LK6)", () => {
  it("found something to read", () => {
    expect(agentFiles.length).toBeGreaterThan(50);
    expect(readFileSync("agent/lib/web-link.ts", "utf8")).toMatch(
      /publicWebOrigin\(\)/u
    );
  });

  it.each(agentFiles.filter((file) => !allowed.has(file)))(
    "%s makes no address from the deployment's own",
    (file) => {
      expect(readFileSync(file, "utf8").match(ownAddress) ?? []).toEqual([]);
    }
  );

  it.each([...allowed])(
    "%s names it only where it says",
    (file, { uses, why }) => {
      expect(why.length).toBeGreaterThan(40);
      expect(readFileSync(file, "utf8").match(ownAddress)?.length ?? 0).toBe(
        uses
      );
    }
  );
});

const { client, database, migrated } = freshDatabase();
/**
 * What reached each case's own chat. A case whose time ran out under load still finishes its call,
 * and its line then landed in the next case's count (known-issues, round 3d). So a line counts only
 * in the chat it was sent to, and one sent anywhere but a case's own chat fails (decision DTS4),
 * unless it is a late line to the chat of a case that itself failed: a case that passed has
 * finished every call it made, so a line to its chat afterwards is a wrong send (decision DY2).
 */
const far = vi.hoisted(() => {
  const said: string[] = [];
  const failed = new Set<string>();
  const elsewhere: { readonly thread: string; readonly text: string }[] = [];
  /** The bot's link as the door answers it; undefined is a door that does not answer. */
  // None to begin with, typed as one that may be there.
  const bot = { link: new Array<string>().at(0) };
  return { said, thread: "", failed, elsewhere, bot };
});

vi.mock("@db", () => ({
  get db() {
    return database;
  },
}));
vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (conversation: ConversationRef, text: string) => {
        if (conversation.conversationId === far.thread) far.said.push(text);
        else far.elsewhere.push({ thread: conversation.conversationId, text });
        return Promise.resolve([{ mode: "native", id: "sent-1" }]);
      },
      reachLink: () => Promise.resolve(far.bot.link),
    }),
}));
vi.mock("@compose/production", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    ledger: {
      record: () => Promise.resolve(true),
      require: () => Promise.resolve(),
    },
    telemetry: {
      newTraceId: () => "0".repeat(32),
      span: () => undefined,
      metric: () => undefined,
    },
    world: () => Promise.resolve({}),
    // A connector that can ask for every scope it names, so no link waits on the founders (WA2).
    stackFor: () => ({ connectorFor: () => ({}) }),
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));

/** The emitters as a server started on this address would load them. */
async function emittersOn(address: string) {
  vi.resetModules();
  vi.stubEnv("BETTER_AUTH_URL", address);
  vi.stubEnv("LIVE_TUNNEL", "");
  const vault = await import("@agent/tools/vault");
  const connect = await import("@agent/lib/google-workspace/connect");
  return { vault, connect };
}

let auth: ToolContext["session"]["auth"];
/** The turn the link is sent from, for a case that sends it from another kind of chat. */
let turn: Parameters<typeof messagingAuth>[0];

const thisMachine = /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/u;

beforeAll(async () => {
  await migrated();
  // The first load of the vault's and the connect link's modules is most of this file's time (2.2 s
  // on a quiet machine, past the 5 s default under a full check's load), so a hook pays it, and each
  // case still loads them afresh on its own address (decision DTS4).
  await emittersOn("https://assistant.example");
});

beforeEach(async ({ onTestFailed }) => {
  far.said.length = 0;
  far.bot.link = undefined;
  await database.delete(webGrants);
  await database.delete(connectorAttempts);
  const id = `person-${crypto.randomUUID()}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: id,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${id}@channel.invalid`,
  });
  far.thread = `thread-${id}`;
  const own = far.thread;
  onTestFailed(() => {
    far.failed.add(own);
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${id}`,
    userId: identity.userId,
    market: "dev",
  });
  turn = {
    userId: identity.userId,
    channel: "simulator",
    conversationId,
    conversation: { channel: "simulator", conversationId: `thread-${id}` },
    market: "dev",
    route: "tools",
    turnKey: `turn-${id}`,
    inboundId: 1n,
    subjectHash: "subject-chat-links",
  };
  auth = { current: messagingAuth(turn), initiator: null };
});

afterEach(() => {
  // Only a case that failed may leave a late line, in its own chat. Any other is a wrong send.
  const astray = far.elsewhere
    .splice(0)
    .filter(({ thread }) => !far.failed.has(thread));
  if (astray.length > 0) {
    throw new Error(
      `A line went outside the case's own chat: ${JSON.stringify(astray)}`
    );
  }
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
});

describe("on a development run's address (LK6)", () => {
  it("the vault's links say why there is none, and no grant is made", async () => {
    const { vault } = await emittersOn("http://localhost:3000");
    const setup = await vault.requestVaultSetup.execute(
      { kind: "address", target: "vault" },
      toolContextFor({ auth })
    );
    const imported = await vault.requestVaultImport.execute(
      {},
      toolContextFor({ auth })
    );
    // The day's notice may follow it, folded in as an aside (DN2).
    const told = fillName(controlPlane, controlPlane.copy.webLink.noAddress);
    expect(far.said).toHaveLength(2);
    for (const text of far.said) expect(text.startsWith(told)).toBe(true);
    expect(far.said.join("\n")).not.toMatch(thisMachine);
    expect(far.said.join("\n")).not.toMatch(/https?:\/\//u);
    // The turn ends on it, as it does on a link, and the model is told to add nothing.
    expect(setup).toMatchObject({ said: true });
    expect(imported).toMatchObject({ said: true });
    expect(JSON.stringify(imported)).toContain("No link was made");
    expect(await database.select().from(webGrants)).toEqual([]);
  });

  it("the Google connect link says why there is none, and no attempt is made", async () => {
    const { connect } = await emittersOn("http://localhost:3000");
    const answer = await connect.sendConnectLink(auth, ["mail.read"]);
    expect(answer.said).toBe(true);
    expect(far.said).toHaveLength(1);
    expect(
      far.said[0]?.startsWith(
        fillName(controlPlane, controlPlane.copy.connect.noAddress).replaceAll(
          "{{provider}}",
          "Google"
        )
      )
    ).toBe(true);
    expect(far.said[0]).not.toMatch(thisMachine);
    expect(await database.select().from(connectorAttempts)).toEqual([]);
  });

  it("a private network's address or plain http is no better", async () => {
    for (const address of [
      "http://127.0.0.1:3000",
      "https://192.168.1.20",
      "http://assistant.example",
    ]) {
      far.said.length = 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each is a server started afresh, one at a time.
      const { connect } = await emittersOn(address);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await connect.sendConnectLink(auth, ["mail.read"]);
      expect({
        address,
        linked: /https?:\/\//u.test(far.said.join("\n")),
      }).toEqual({ address, linked: false });
    }
    expect(await database.select().from(connectorAttempts)).toEqual([]);
  });
});

describe("with an address a phone can open (the control)", () => {
  it("the same calls send their link on it, and make what it opens", async () => {
    const { vault, connect } = await emittersOn("https://assistant.example");
    await vault.requestVaultSetup.execute(
      { kind: "address", target: "vault" },
      toolContextFor({ auth })
    );
    await connect.sendConnectLink(auth, ["mail.read"]);
    expect(far.said).toHaveLength(2);
    expect(far.said[0]).toMatch(
      /https:\/\/assistant\.example\/grant\/[\w-]{43}/u
    );
    expect(far.said[1]).toMatch(
      /https:\/\/assistant\.example\/connect\/link\/[\w-]{43}/u
    );
    expect(await database.select().from(webGrants)).toHaveLength(1);
    expect(await database.select().from(connectorAttempts)).toHaveLength(1);
  });
  it("the link says the whole path, and names the page's button only where the code page will show it (CK1, CK12)", async () => {
    const { connect } = await emittersOn("https://assistant.example");
    const words = controlPlane.copy.connect;
    const typed =
      "Sign in there, then finish on the page that follows: if it shows a code, send it to me here. Nothing is connected until that's done.";
    let turns = 0;
    const send = async (channel: (typeof turn)["channel"]) => {
      far.said.length = 0;
      turns += 1;
      // A turn of its own each time: one turn sends one link of a provider.
      await connect.sendConnectLink(
        {
          current: messagingAuth({
            ...turn,
            channel,
            turnKey: `${turn.turnKey}-${String(turns)}`,
          }),
          initiator: null,
        },
        ["mail.read"]
      );
      expect(far.said[0]).toMatch(
        /https:\/\/assistant\.example\/connect\/link\/[\w-]{43}/u
      );
      return far.said[0] ?? "";
    };
    // Their chat is not on Telegram, so the code page has no button, whatever the turn says.
    far.bot.link = "https://t.me/assistant_test_bot";
    expect(await send("telegram")).toContain(typed);
    // Their own chat is on Telegram, and the bot's link answers: the page shows the button.
    await database
      .update(channelIdentities)
      .set({ channel: "telegram" })
      .where(eq(channelIdentities.userId, turn.userId));
    const onTelegram = await send("telegram");
    expect(onTelegram).toContain(
      `Sign in there, then finish on the page that follows: if it shows a code, tap "${words.confirmSend}" there. Nothing is connected until that's done.`
    );
    // The same chat with a bot link that does not answer: the page shows none, and nor does this.
    far.bot.link = undefined;
    const noButton = await send("telegram");
    expect(noButton).toContain(typed);
    expect(noButton).not.toContain(words.confirmSend);
  });

  it("on Telegram says what to tap if it opens inside Telegram, and on a chat without that browser says nothing of it (OIB4)", async () => {
    const { connect } = await emittersOn("https://assistant.example");
    const tip = controlPlane.copy.connect.lastStep.insideChat.replaceAll(
      "{{provider}}",
      "Google"
    );
    let turns = 0;
    const send = async (channel: (typeof turn)["channel"]) => {
      far.said.length = 0;
      turns += 1;
      await connect.sendConnectLink(
        {
          current: messagingAuth({
            ...turn,
            channel,
            turnKey: `${turn.turnKey}-tip-${String(turns)}`,
          }),
          initiator: null,
        },
        ["mail.read"]
      );
      return far.said[0] ?? "";
    };
    const onTelegram = await send("telegram");
    expect(onTelegram).toContain(tip);
    expect(onTelegram).not.toMatch(/opens once/iu);
    for (const elsewhere of ["imessage", "simulator"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn at a time, as a chat sends them.
      const said = await send(elsewhere);
      expect(said).toMatch(/\/connect\/link\//u);
      expect(said).not.toContain(tip);
      expect(said).not.toContain("opens inside");
    }
  });
});
