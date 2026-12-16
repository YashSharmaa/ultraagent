/**
 * Who holds a local browser, and what follows from it (plan 3.5 and 3.9). While the person holds
 * it the port itself refuses the agent (the check is in `live()` in `port.ts`), the reaper leaves it
 * until its hold runs out, and their part is left out of the agent's navigations. At hand-back
 * the fields they typed into are marked as secret and what they typed is sealed into the echo
 * scrubber, so no later read of the page can show it.
 */
import type { BrowserContext, Page } from "playwright-core";
import { BrowserGoneError, BrowserRefusedError } from "@core/ports/browser";
import type { BrowserPort, SignInState } from "@core/ports/browser";
import type {
  BrowserHolder,
  LiveStream,
  LiveView,
} from "@core/ports/browser-live";
import { openLocalLiveView, openLocalWatchView } from "./live";
import type { LocalLiveStream } from "./live";
import { PersonTrail, scrubSnapshot, scrubTarget } from "./scrub";
import { exportSignIn } from "./signin";

export interface Hand {
  holder: BrowserHolder;
  /** Epoch ms the reaper leaves it until, however idle. */
  heldUntil: number;
  readonly trail: PersonTrail;
  /**
   * Their details the agent typed into a field of a personal kind, sealed at once, so a picture
   * paints over the page where it shows them back (decision SW6). Never used to scrub what the
   * agent reads: its own typing reads back as itself.
   */
  readonly shown: PersonTrail;
  stream: LocalLiveStream | undefined;
  /** Someone watching the agent work: frames only, while the agent holds it (decision SW3). */
  watch: LiveStream | undefined;
}

export function newHand(): Hand {
  return {
    holder: "agent",
    heldUntil: 0,
    trail: new PersonTrail(),
    shown: new PersonTrail(),
    stream: undefined,
    watch: undefined,
  };
}

/** What this needs of one open browser, and nothing more. */
export interface HeldBrowser {
  readonly hand: Hand;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly createdAt: number;
}

export type AgentBrowserPort = Omit<
  BrowserPort,
  "control" | "hold" | "openLiveView" | "exportSignIn"
>;

/** Every field the person typed into, in every frame, marked as a secret the reads leave out. */
async function marked(browser: HeldBrowser) {
  await Promise.all(
    browser.page.frames().map((frame) =>
      frame
        .evaluate(() => {
          for (const element of document.querySelectorAll("[data-oi-person]")) {
            element.setAttribute("data-vault-secret", "true");
          }
        })
        .catch(() => undefined)
    )
  );
}

/** The agent's port, with the person's half added: hand over, hold, the live view, sign-ins. */
export function withPersonControl(
  agent: AgentBrowserPort,
  options: {
    readonly find: (id: string) => HeldBrowser | undefined;
    readonly now: () => number;
    readonly maxAgeMs: number;
    readonly defaultViewport: {
      readonly width: number;
      readonly height: number;
    };
  }
): BrowserPort {
  const held = (id: string) => {
    const found = options.find(id);
    if (!found) throw new BrowserGoneError(id);
    return found;
  };
  return {
    ...agent,

    // Always a promise, so a refusal is a rejection and never a throw at the call.
    act: async (id, action, ctl) => agent.act(id, action, ctl),

    async observe(id, ctl, read) {
      const snapshot = await agent.observe(id, ctl, read);
      const browser = options.find(id);
      return browser ? scrubSnapshot(browser.hand.trail, snapshot) : snapshot;
    },

    async target(id, pointer, ctl) {
      const found = await agent.target(id, pointer, ctl);
      const browser = options.find(id);
      return browser ? scrubTarget(browser.hand.trail, found) : found;
    },

    async *navigations(id, since, ctl) {
      const browser = options.find(id);
      for await (const event of agent.navigations(id, since, ctl)) {
        if (browser?.hand.trail.heldAt(Date.parse(event.at))) continue;
        yield event;
      }
    },

    async control(id, holder: BrowserHolder) {
      const browser = held(id);
      const { hand } = browser;
      if (hand.holder === holder) return;
      if (holder === "person") {
        hand.holder = "person";
        hand.trail.windows.push({ from: options.now(), to: undefined });
        return;
      }
      // Hand-back: the view closes, their fields are marked, the scrubber is armed, and only then
      // does the agent get it back.
      const stream = hand.stream;
      hand.stream = undefined;
      await stream?.close();
      await marked(browser);
      hand.trail.seal();
      const open = hand.trail.windows.at(-1);
      if (open && open.to === undefined) open.to = options.now();
      hand.holder = "agent";
      hand.heldUntil = 0;
    },

    hold(id, untilMs) {
      const browser = held(id);
      browser.hand.heldUntil = Math.min(
        untilMs,
        browser.createdAt + options.maxAgeMs
      );
      return Promise.resolve();
    },

    async openLiveView(id, request): Promise<LiveView> {
      const browser = held(id);
      const { hand } = browser;
      // Watching takes no input, so it opens whoever holds it, and leaves the agent's layout be.
      if (request.watch === true) {
        await hand.watch?.close();
        hand.watch = await openLocalWatchView({
          context: browser.context,
          page: () => options.find(id)?.page ?? browser.page,
          request,
          hand,
        });
        return { kind: "stream", stream: hand.watch };
      }
      if (hand.holder !== "person") {
        throw new BrowserRefusedError(
          "a live view is for the person holding it"
        );
      }
      // The person's own view takes over the screen a watch had (decision SW3).
      const watching = hand.watch;
      hand.watch = undefined;
      await watching?.close();
      await hand.stream?.close();
      const restoreViewport =
        browser.page.viewportSize() ?? options.defaultViewport;
      hand.stream = await openLocalLiveView({
        context: browser.context,
        page: () => options.find(id)?.page ?? browser.page,
        request,
        trail: hand.trail,
        now: options.now,
        restoreViewport,
      });
      return { kind: "stream", stream: hand.stream };
    },

    exportSignIn(id, origin): Promise<SignInState> {
      const browser = held(id);
      return exportSignIn(browser.context, browser.page, origin);
    },
  };
}
