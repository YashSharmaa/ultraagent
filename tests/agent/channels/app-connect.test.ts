/**
 * The Mini App's connections screen offers Reconnect and Add account on the same proof the web
 * account page needs (the UI round's fix stage two; UIV2 did the web): the gate's own word for this
 * person here and the address the connect link would open on. `connectView` works that out once
 * (`linkable`), and the page's own script draws from it, run here in a small stand-in for the
 * browser, so the buttons a person would see are the ones checked.
 */
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { ConnectorProvider } from "@core/ports/connector";
import type { ConnectView } from "@agent/lib/app/views";
import type * as AppServices from "@db/services/app";
import type * as Origin from "@shared/environment/origin";

/** What each test sets: what the gate allows here, the two addresses, and what is held. */
interface State {
  connectable: Set<string>;
  connectOrigin: string | undefined;
  keyOrigin: string | undefined;
  accounts: {
    provider: string;
    account: string;
    status: string;
    abilities: string[];
    createdAt: Date;
    organizationDomain: string | null;
  }[];
}

const state = vi.hoisted(() => {
  const made: State = {
    connectable: new Set(),
    connectOrigin: undefined,
    keyOrigin: undefined,
    accounts: [],
  };
  return made;
});

vi.mock("@db", () => ({ db: {} }));
vi.mock("@shared/environment/origin", async (original) => ({
  ...(await original<typeof Origin>()),
  publicConnectOrigin: () => state.connectOrigin,
  publicKeyOrigin: () => state.keyOrigin,
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    openMailDoor: () => Promise.reject(new Error("no mail door here")),
    stackFor: () => ({
      connectable: (provider: string) =>
        Promise.resolve(state.connectable.has(provider)),
    }),
  },
}));
vi.mock("@db/services/app", async (original) => ({
  ...(await original<typeof AppServices>()),
  connectorAccountsOf: () => Promise.resolve(state.accounts),
}));
vi.mock("@db/services/channel-links", () => ({
  directChatsOf: () => Promise.resolve([]),
  identitiesOfAccount: () => Promise.resolve([]),
}));
vi.mock("@db/services/beta", () => ({
  listBetaInvites: () => Promise.resolve([]),
}));

const { connectView } = await import("@agent/lib/app/views");
const { appPage } = await import("@agent/lib/app/shell");

const person = {
  sessionId: "s1",
  userId: "u1",
  channel: "telegram" as const,
  externalId: "42",
  subjectHash: "h1",
  market: "internal",
  opening: undefined,
  expiresAt: Date.now() + 3_600_000,
};

/** A node of the stand-in page: enough of the DOM for the app's script to draw a screen. */
interface Node {
  readonly tag: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type: string;
  readonly children: Node[];
  appendChild(child: Node): Node;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(): void;
  focus(): void;
}

function node(tag: string): Node {
  const attributes = new Map<string, string>();
  const made: Node = {
    tag,
    className: "",
    hidden: false,
    type: "",
    children: [],
    get textContent() {
      return text + made.children.map((child) => child.textContent).join("");
    },
    set textContent(value: string) {
      text = value;
      made.children.length = 0;
    },
    appendChild(child) {
      made.children.push(child);
      return child;
    },
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    getAttribute: (name) => attributes.get(name) ?? null,
    addEventListener() {
      // The test reads what is drawn and presses nothing.
    },
    focus() {
      // Nothing to focus in the stand-in.
    },
  };
  let text = "";
  return made;
}

/** The window the script sees: its own parent, so it is in no frame. */
interface StandInWindow {
  parent: StandInWindow | undefined;
  addEventListener(): void;
  scrollTo(): void;
}

function all(root: Node): Node[] {
  return [root, ...root.children.flatMap(all)];
}

/**
 * The connections screen as the app's own script draws it from `view`: the page is served for a
 * Telegram opening, its session answers, and its read of the screen answers `view`.
 */
async function drawn(view: ConnectView) {
  const { html } = appPage({
    plane: controlPlane,
    link: undefined,
    frames: [],
    frame: undefined,
  });
  const script = /<script nonce="[^"]+">([\s\S]*)<\/script><\/body>/u.exec(
    html
  )?.[1];
  const words = /<script id="words"[^>]*>([\s\S]*?)<\/script>/u.exec(html)?.[1];
  if (script === undefined || words === undefined)
    throw new Error("The app page carries its script and its words.");
  const main = node("main");
  const back = node("button");
  const wordsNode = node("script");
  wordsNode.textContent = words;
  const answers = [{ ok: true, token: "session", opening: "connect" }, view];
  let settle: (() => void) | undefined;
  const read = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const fetch = (path: string) => {
    const answer = answers.shift();
    if (path === "/app/api/read")
      setTimeout(() => {
        settle?.();
      }, 0);
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(answer),
    });
  };
  const window: StandInWindow = {
    parent: undefined,
    addEventListener() {
      // No messages from a parent in the stand-in.
    },
    scrollTo() {
      // Nothing scrolls.
    },
  };
  // The page is not in a frame: its parent is itself.
  window.parent = window;
  runInNewContext(script, {
    window,
    document: {
      currentScript: { nonce: "" },
      body: node("body"),
      documentElement: { style: { setProperty: () => undefined } },
      createElement: node,
      getElementById: (id: string) =>
        ({ words: wordsNode, main, back })[id] ?? null,
    },
    location: { hash: "#tgWebAppData=signed", pathname: "/app" },
    history: { replaceState: () => undefined },
    URLSearchParams,
    JSON,
    String,
    Object,
    Date,
    fetch,
    setInterval,
    clearInterval,
    setTimeout,
  });
  await read;
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  return all(main);
}

const { app } = controlPlane.copy;

/** The labels of the buttons drawn in one provider's card. */
async function buttonsFor(provider: ConnectorProvider) {
  const view = await connectView(person, controlPlane);
  const name = controlPlane.copy.connect.providers[provider];
  const nodes = await drawn(view);
  const card = nodes.find(
    (each) =>
      each.className === "card" &&
      each.children[0]?.tag === "h2" &&
      each.children[0].textContent.startsWith(name)
  );
  if (card === undefined) throw new Error(`No card for ${name}`);
  return {
    buttons: all(card)
      .filter((each) => each.tag === "button")
      .map((each) => each.textContent),
    hints: all(card)
      .filter((each) => each.className === "hint")
      .map((each) => each.textContent),
  };
}

beforeEach(() => {
  state.connectable = new Set(["google", "slack", "linear"]);
  state.connectOrigin = "https://connect.example.test";
  state.keyOrigin = "https://keys.example.test";
  state.accounts = [];
});

const lapsed = (provider: string) => ({
  provider,
  account: "primary",
  status: "revoked",
  abilities: ["read"],
  createdAt: new Date(0),
  organizationDomain: null,
});

describe("the Mini App's connections (fix stage two)", () => {
  it("offers Reconnect and Add account where the gate allows it here and its address exists", async () => {
    state.accounts = [lapsed("slack")];
    const { buttons } = await buttonsFor("slack");
    expect(buttons).toContain(app.reconnect);
    expect(buttons).toContain(app.addAccount);
    expect(buttons).toContain(app.disconnect);
  });

  it("offers neither where the gate refuses it here, says so, and keeps the disconnect", async () => {
    state.connectable = new Set(["google"]);
    state.accounts = [lapsed("slack")];
    const { buttons, hints } = await buttonsFor("slack");
    expect(buttons).not.toContain(app.reconnect);
    expect(buttons).not.toContain(app.addAccount);
    expect(buttons).toContain(app.disconnect);
    expect(hints).toContain(app.statusLines.notHere);
  });

  it("offers neither for a key provider with no keys address, and says why", async () => {
    state.keyOrigin = undefined;
    state.accounts = [lapsed("linear")];
    const { buttons, hints } = await buttonsFor("linear");
    expect(buttons).not.toContain(app.reconnect);
    expect(buttons).not.toContain(app.addAccount);
    expect(buttons).toContain(app.disconnect);
    expect(hints).toContain(app.connectNoAddress);
  });

  it("offers neither for a connected account with no connect address", async () => {
    state.connectOrigin = undefined;
    state.accounts = [{ ...lapsed("google"), status: "active" }];
    const { buttons } = await buttonsFor("google");
    expect(buttons).not.toContain(app.reconnect);
    expect(buttons).not.toContain(app.addAccount);
    expect(buttons).toContain(app.disconnect);
  });
});
