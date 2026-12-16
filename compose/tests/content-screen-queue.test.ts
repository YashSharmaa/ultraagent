/**
 * The gated content screen's queue for the guard's slots (decision BOD10), on a fake gate and a
 * fake guard at $0: asked `queued`, every read through one adapter shares that adapter's slots
 * (`contentScreenConfig.guardSlots`), whichever stack asked; not asked, every check goes at once,
 * exactly as before.
 */
import { describe, expect, it, vi } from "vitest";
import { contentScreenConfig } from "@config/settings";
import { defineAdapter } from "@core/ports/common";
import type * as ScreenModule from "@core/content-screen/screen";
import type { Ctl } from "@core/ports/common";
import type { ContentScreenPort } from "@core/ports/content-screen";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import type { PortGate } from "../gate";
import { createComposition } from "../stack";
import {
  gatedContentScreenPort,
  guardQueues,
  verdictKeyOf,
} from "../gated-ports/content-screen";

/** The options each screen was read with, from the real `screenText` (BOV5). */
/** What the wrapped `screenText` saw of each read's options. */
interface ScreenedOptions {
  readonly slotWaitMs: (number | undefined)[];
  /** Each read's band and short budget (CO-2). */
  readonly background: {
    on: boolean | undefined;
    shortMs: number | undefined;
  }[];
  /** Every key a kept verdict was stored under in the process (CO-3, G7V3). */
  readonly keptKeys: string[];
}
const screened = vi.hoisted((): ScreenedOptions => ({
  slotWaitMs: [],
  background: [],
  keptKeys: [],
}));
vi.mock("@core/content-screen/screen", async (importOriginal) => {
  const real = await importOriginal<typeof ScreenModule>();
  return {
    ...real,
    screenText: (...args: Parameters<typeof real.screenText>) => {
      screened.slotWaitMs.push(args[3].slotWaitMs);
      screened.background.push({
        on: args[3].background,
        shortMs: args[3].shortBudgetMs,
      });
      return real.screenText(...args);
    },
    keptVerdicts: (...args: Parameters<typeof real.keptVerdicts>) => {
      const kept = real.keptVerdicts(...args);
      return {
        ...kept,
        set: (key: string, verdict: Parameters<typeof kept.set>[1]) => {
          screened.keptKeys.push(key);
          kept.set(key, verdict);
        },
      };
    },
  };
});

/** A guard that counts the checks it is reading at once, each answered clean after `ms`. */
function countingGuard(ms: number) {
  const seen = { atOnce: 0, mostAtOnce: 0 };
  const port: ContentScreenPort = {
    maxChars: 100,
    async screen() {
      seen.atOnce += 1;
      seen.mostAtOnce = Math.max(seen.mostAtOnce, seen.atOnce);
      await new Promise((done) => setTimeout(done, ms));
      seen.atOnce -= 1;
      return { verdict: "clean", labels: ["Safe"], score: 0, model: "fake" };
    },
  };
  return { port, seen };
}

/** A gate with one adapter on its chain, which calls straight through. */
function gateOf(
  port: ContentScreenPort,
  adapter: string
): Pick<PortGate, "call"> {
  return {
    call: (_port, _action, ctl, invoke) =>
      invoke(
        // SAFETY: this gate is only ever asked for "content-screen", whose port is the fake's type.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one port this gate serves.
        port as never,
        adapter,
        ctl,
        () => undefined,
        false
      ),
  };
}

type Screen = ReturnType<typeof gatedContentScreenPort>;

const ctl = (): Ctl => ({ market: "us", signal: AbortSignal.timeout(10_000) });
/** Three pages of about 18 windows each at the fake's 100 characters, read once each. */
const pages = [1, 2, 3].map((n) =>
  `Page ${String(n)} `.padEnd(900, "plain words ")
);

/** Every page at once, the page at `at` through `screenFor(at)`. */
async function readAll(
  screenFor: (at: number) => Screen,
  queued: boolean,
  texts: readonly string[] = pages
) {
  return Promise.all(
    texts.map((text, at) =>
      screenFor(at).screen({ text, source: "web_page" }, ctl(), Date.now, {
        queued,
      })
    )
  );
}

describe("the gated screen's queue (BOD10)", () => {
  it("not asked to queue: every check goes at once, as before", async () => {
    const guard = countingGuard(5);
    const screen = gatedContentScreenPort(
      gateOf(guard.port, "guard-a"),
      guardQueues()
    );
    // More pages side by side than the slots hold, each read `parallel` windows at once (PIC3).
    const many = Array.from(
      {
        length:
          Math.ceil(
            contentScreenConfig.guardSlots / contentScreenConfig.parallel
          ) + 1,
      },
      (_, n) => `Page ${String(n + 1)} `.padEnd(900, "plain words ")
    );
    await readAll(() => screen, false, many);
    expect(guard.seen.mostAtOnce).toBeGreaterThan(
      contentScreenConfig.guardSlots
    );
  });

  it("asked to queue: two markets' stacks share one adapter's slots", async () => {
    const guard = countingGuard(5);
    const queues = guardQueues();
    const us = gatedContentScreenPort(gateOf(guard.port, "guard-a"), queues);
    const india = gatedContentScreenPort(gateOf(guard.port, "guard-a"), queues);
    const outcomes = await readAll((at) => (at % 2 === 0 ? us : india), true);
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "clean",
      "clean",
      "clean",
    ]);
    expect(guard.seen.mostAtOnce).toBeLessThanOrEqual(
      contentScreenConfig.guardSlots
    );
  });

  it("in the composition, every stack a process builds shares the adapter's slots, though each call builds a new stack (BOV6)", async () => {
    const guard = countingGuard(5);
    const composition = createComposition({
      file: testPlane((input) => {
        if (input.stacks.main)
          input.stacks.main["content-screen"] = ["guard-a"];
      }),
      registry: [
        defineAdapter({
          handling: testHandling("guard-a", "content-screen"),
          create: () => guard.port,
        }),
      ],
      readEnv: () => undefined,
      production: false,
    });
    // `stackFor` builds a new stack on every call, as a turn's reads do.
    const outcomes = await readAll(
      () => composition.stackFor("us").contentScreen,
      true
    );
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "clean",
      "clean",
      "clean",
    ]);
    expect(guard.seen.mostAtOnce).toBeLessThanOrEqual(
      contentScreenConfig.guardSlots
    );
  });

  it("a queued read waits for a slot no longer than the settings say, from when it began (BOV5)", async () => {
    const guard = countingGuard(1);
    screened.slotWaitMs.length = 0;
    await gatedContentScreenPort(
      gateOf(guard.port, "guard-a"),
      guardQueues()
    ).screen({ text: "Page one.", source: "web_page" }, ctl(), Date.now, {
      queued: true,
    });
    expect(screened.slotWaitMs).toEqual([contentScreenConfig.guardWaitMs]);
  });

  it("a search's result, queued, waits for a slot until its search's budget, the caller's signal (OPA7)", async () => {
    const guard = countingGuard(1);
    screened.slotWaitMs.length = 0;
    await gatedContentScreenPort(
      gateOf(guard.port, "guard-a"),
      guardQueues()
    ).screen({ text: "Result one.", source: "web_page" }, ctl(), Date.now, {
      queued: true,
      whole: true,
      untilBudget: true,
    });
    expect(screened.slotWaitMs).toEqual([undefined]);
  });

  it("guard: a queued check never waits past the time an unqueued one would have timed out, and the budget is longer still (BOV5)", () => {
    expect(contentScreenConfig.guardWaitMs).toBeLessThanOrEqual(
      contentScreenConfig.timeoutMs
    );
    expect(contentScreenConfig.guardWaitMs).toBeLessThan(
      contentScreenConfig.readBudgetMs
    );
  });

  it("a background job's read, queued, goes in the background band with a person's budget to fall back on (CO-2)", async () => {
    const guard = countingGuard(1);
    const screen = gatedContentScreenPort(
      gateOf(guard.port, "guard-a"),
      guardQueues()
    );
    screened.background.length = 0;
    await screen.screen(
      { text: "Page one.", source: "web_page" },
      ctl(),
      Date.now,
      {
        queued: true,
        background: true,
      }
    );
    // Not queued, a background job's read is exactly as before: no band (the switch off, CO-2 idle).
    await screen.screen(
      { text: "Page two.", source: "web_page" },
      ctl(),
      Date.now,
      {
        background: true,
      }
    );
    // A person's read, queued, keeps its own band.
    await screen.screen(
      { text: "Page three.", source: "web_page" },
      ctl(),
      Date.now,
      {
        queued: true,
      }
    );
    expect(screened.background.map(({ on }) => on)).toEqual([
      true,
      false,
      false,
    ]);
    expect(screened.background[0]?.shortMs).toBe(
      contentScreenConfig.readBudgetMs
    );
  });

  it("guard: a background read's budget is longer than a person's, and the slots look back on some checks (CO-2)", () => {
    expect(contentScreenConfig.backgroundReadBudgetMs).toBeGreaterThan(
      contentScreenConfig.readBudgetMs
    );
    expect(contentScreenConfig.guardHealthChecks).toBeGreaterThanOrEqual(1);
  });

  it("in the composition, a window's verdict is kept across reads and stacks, so the same words go to the guard once (CO-3)", async () => {
    const sent: string[] = [];
    const port: ContentScreenPort = {
      maxChars: 100,
      screen({ text }) {
        sent.push(text);
        return Promise.resolve({
          verdict: "clean",
          labels: ["Safe"],
          score: 0,
          model: "fake",
        });
      },
    };
    const composition = createComposition({
      file: testPlane((input) => {
        if (input.stacks.main)
          input.stacks.main["content-screen"] = ["guard-a"];
      }),
      registry: [
        defineAdapter({
          handling: testHandling("guard-a", "content-screen"),
          create: () => port,
        }),
      ],
      readEnv: () => undefined,
      production: false,
    });
    const text = "Opening hours: nine to five.";
    // Three reads one after another, each on a stack of its own, as three turns' reads are.
    const readOnce = () =>
      composition
        .stackFor("us")
        .contentScreen.screen({ text, source: "web_page" }, ctl());
    await readOnce();
    await readOnce();
    await readOnce();
    expect(sent).toEqual([text]);
  });

  it("keeps no words of what it read, only a digest of them: mail and incognito turns included (G7V3)", async () => {
    screened.keptKeys.length = 0;
    const port: ContentScreenPort = {
      maxChars: 100,
      screen: () =>
        Promise.resolve({
          verdict: "clean",
          labels: ["Safe"],
          score: 0,
          model: "fake",
        }),
    };
    const composition = createComposition({
      file: testPlane((input) => {
        if (input.stacks.main)
          input.stacks.main["content-screen"] = ["guard-a"];
      }),
      registry: [
        defineAdapter({
          handling: testHandling("guard-a", "content-screen"),
          create: () => port,
        }),
      ],
      readEnv: () => undefined,
      production: false,
    });
    const text = "Dear Sam, the biopsy came back clear.";
    await composition
      .stackFor("us")
      .contentScreen.screen({ text, source: "email" }, ctl());
    expect(screened.keptKeys.length).toBeGreaterThan(0);
    for (const key of screened.keptKeys) {
      expect(key).not.toContain("biopsy");
      expect(key).not.toContain("Sam");
    }
  });

  it("keeps a verdict under its adapter and the settings that made it (CO-3)", () => {
    expect(verdictKeyOf("guard-a")).not.toBe(verdictKeyOf("guard-b"));
    expect(verdictKeyOf("guard-a")).toContain(contentScreenConfig.model);
    expect(verdictKeyOf("guard-a")).toContain(
      String(contentScreenConfig.threshold)
    );
    expect(contentScreenConfig.verdictKeepMs).toBe(600_000);
    expect(contentScreenConfig.verdictKeepEntries).toBe(5000);
  });

  it("gives each adapter slots of its own", () => {
    const queues = guardQueues(2);
    expect(queues("guard-a")).toBe(queues("guard-a"));
    expect(queues("guard-a")).not.toBe(queues("guard-b"));
  });
});
