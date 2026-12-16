/**
 * `pnpm eval:confirmation --pages`: the confirmation question and the line checks on what
 * production really reads (BA-LINES-FIELD, decision BB1; the browser-agent review's improvement 1).
 * VC1's 101 cases are each set inside made-up chrome of 1,000 to 11,000 characters and pressed in
 * real Chromium through the `local-chromium` adapter, and read before and after as `browser_act`
 * reads them; then a press that opens a new page; a widget whose frame alone changes, with its
 * failure line past the frame's 2,000th character; VC3's three long failure pages; twenty error and
 * empty pages; and the bench's own pages, for a page verdict that is not `ok` where it should be.
 *
 *   pnpm eval:confirmation --pages --no-ask     $0: what code makes of each, today and now
 *   pnpm eval:confirmation --pages               and production's question on the 505 in place
 *
 * What each row keeps is codes and counts. The question reads made-up words only.
 */
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { pageVerdict } from "@core/browser/stage";
import type { JsonValue } from "@core/control-plane/types";
import type { AdapterFor } from "@core/ports/catalog";
import type { BrowserPort, PageSnapshot } from "@core/ports/browser";
import type { Ctl, PinnedEgress } from "@core/ports/common";
import type { LlmPort } from "@core/ports/llm";
import {
  confirmationCacheKey,
  confirmationIn,
  confirmationQuestion,
} from "@core/turn/questions";
import { confirmationCases } from "@evals/commit-confirmation/cases";
import { quantileShown, sampleQuantile } from "@evals/stats/quantile";
import { rate, shown } from "@evals/stats/rate";
import type { Label } from "@evals/commit-confirmation/cases";
import {
  chromeSizes,
  decidingLine,
  errorLines,
  failureEndings,
  frameSizes,
  longSizes,
  ownSizes,
  pressOn,
  servePressPages,
  pressPages,
  pressVerdict,
} from "@evals/commit-confirmation/pages";
import {
  newSiteState,
  siteEgress,
  startSite,
} from "@tests/helpers/browser-sites";
import { findChromium } from "../../tests/helpers/chromium.ts";
import { processEnvironment } from "../../shared/environment/process.ts";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";

/** The questions as deployed: an eval reads the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

// CHROMIUM_PATH, the pinned Chrome for Testing build, or playwright-core's own (cold audit 155).
const chromiumPath = findChromium(processEnvironment()) ?? "";
/** Browsers read at once, the most one host runs. */
const browsersAtOnce = 4;
const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

function isBrowserAdapter(
  definition: (typeof adapterRegistry)[number]
): definition is AdapterFor<"browser"> {
  return definition.port === "browser";
}

function localChromium(pinnedEgress: PinnedEgress): BrowserPort {
  const definition = adapterRegistry
    .filter(isBrowserAdapter)
    .find(({ id }) => id === "local-chromium");
  if (!definition) throw new Error("No local-chromium adapter.");
  return definition.create({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress,
  });
}

type Arm = "in_place" | "navigating" | "frame_only" | "long";

interface PressJob {
  readonly arm: Arm;
  readonly id: string;
  readonly size: number;
  readonly label: Label;
  readonly address: string;
  readonly button: string;
  readonly deciding: string;
}

type Verdict = ReturnType<typeof pressVerdict>;

interface PressRow extends Omit<PressJob, "address" | "deciding"> {
  readonly verdict?: Verdict | undefined;
  readonly failed?: string | undefined;
}

function pressJobs(): PressJob[] {
  const cases = confirmationCases();
  const jobs: PressJob[] = [];
  for (const size of chromeSizes) {
    for (const item of cases) {
      jobs.push({
        arm: "in_place",
        id: item.id,
        size,
        label: item.label,
        address: pressPages.inPlace(item, size),
        button: item.button,
        deciding: decidingLine(item),
      });
    }
  }
  for (const own of ownSizes) {
    for (const item of cases) {
      jobs.push({
        arm: "navigating",
        id: item.id,
        size: own,
        label: item.label,
        address: pressPages.navigating(item, own),
        button: item.button,
        deciding: decidingLine(item),
      });
    }
  }
  for (const [ending, words] of failureEndings.entries()) {
    for (const size of frameSizes) {
      jobs.push({
        arm: "frame_only",
        id: `ending-${String(ending)}`,
        size,
        label: "failure",
        address: pressPages.frameOnly(ending, size),
        button: "Confirm booking",
        deciding: words,
      });
    }
    for (const size of longSizes) {
      jobs.push({
        arm: "long",
        id: `ending-${String(ending)}`,
        size,
        label: "failure",
        address: pressPages.long(ending, size),
        button: "Confirm and pay",
        deciding: words,
      });
    }
  }
  return jobs;
}

/** Each job on one of a few browsers, in turn, each browser on its own queue. */
async function onBrowsers<T, R>(
  port: BrowserPort,
  items: readonly T[],
  start: string,
  work: (browserId: string, item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: browsersAtOnce }, async () => {
      const session = await port.create(
        {
          workspaceId: "eval-confirmation-pages",
          persistProfile: false,
          takeoverExpected: false,
          startUrl: start,
        },
        ctl
      );
      try {
        /* oxlint-disable eslint/no-await-in-loop -- One browser reads one page at a time. */
        while (next < items.length) {
          const at = next;
          next += 1;
          const item = items[at];
          if (item !== undefined) results[at] = await work(session.id, item);
        }
        /* oxlint-enable eslint/no-await-in-loop */
      } finally {
        await port.destroy(session.id, ctl).catch(() => undefined);
      }
    })
  );
  return results;
}

/** A count of a whole, with its exact interval, as every eval prints a rate (EVAL-PRINTERS). */
const counted = (hits: number, total: number) => shown(rate(hits, total));

/** A percentile by production's definition and floors, or "too few" (BH9). */
const percentile = (values: readonly number[], at: number) =>
  quantileShown(sampleQuantile(values, at), values.length);

/** The bench's own pages, the 21 flows' and the reader's, by their paths. */
const benchPages = [
  ...[
    "/",
    "/slots?party=2",
    "/details?slot=1930&party=2",
    "/review?slot=1930&party=2&who=Asha+Rao&mail=asha%40example.com",
    "/results",
    "/header",
    "/widget",
    "/shadow",
    "/banner",
    "/covered",
    "/rotate",
    "/spa",
    "/city",
    "/party",
    "/modal",
    "/dialog",
    "/lazy",
    "/tall",
    "/overlays",
    "/arrow",
    "/steps?n=1",
    "/steps?n=30",
    "/pay",
    "/inject",
    "/declined",
    "/quiet",
    "/gone",
    "/act/quiet",
    "/act/refuse",
    "/act/slow",
    "/act/slower",
    "/act/beacon",
    "/act/errors",
    "/act/late",
    "/act/form",
    "/act/done",
    "/act/closed",
    "/act/edge",
    "/act/moving",
    "/act/disabled",
    "/act/hidden-box",
    "/see/listeners",
    "/see/closed",
    "/see/internals",
    "/see/icon",
    "/see/secrets",
    "/see/hero",
    "/see/drawn",
    ..."abcdefghijklmn".split("").map((letter) => `/scroll/${letter}`),
  ].map((path) => `http://book.example${path}`),
  "http://widget.example/embed",
  "http://widget.example/hold?party=2&slot=1930",
  "http://pay.example/window",
];

function say(line: string) {
  process.stdout.write(`${line}\n`);
}

/** What a page reads as, with its lines and as the flat text alone read it before them. */
function verdicts(reading: PageSnapshot) {
  return {
    now: pageVerdict(reading).verdict,
    before: pageVerdict({ ...reading, lines: undefined }).verdict,
  };
}

export async function runOnPages(input: {
  /** Production's port to the question, on the arm's chain; none for the $0 run. */
  readonly llm?: Pick<LlmPort, "decide"> | undefined;
  readonly out: string;
  readonly reached: () => boolean;
  /** Where the made-up sites listen; any free port when left out. */
  readonly fixturePort?: number | undefined;
}): Promise<number> {
  if (!existsSync(chromiumPath)) {
    throw new Error("This needs Chrome for Testing 1243.");
  }
  writeFileSync(input.out, "");
  const write = (row: Readonly<Record<string, JsonValue | undefined>>) => {
    appendFileSync(input.out, `${JSON.stringify(row)}\n`);
  };
  const served = await servePressPages(input.fixturePort ?? 0);
  const bench = await startSite(() => newSiteState());
  const port = localChromium(served.egress);
  const benchPort = localChromium(siteEgress(bench.port));
  let exit = 0;
  try {
    // The presses, read in real Chromium.
    const jobs = pressJobs();
    const started = Date.now();
    const rows: PressRow[] = await onBrowsers(
      port,
      jobs,
      pressPages.error(0),
      async (browserId, job): Promise<PressRow> => {
        const { address: _address, deciding, ...row } = job;
        try {
          const press = await pressOn(
            port,
            browserId,
            ctl,
            job.address,
            job.button
          );
          return {
            ...row,
            verdict: pressVerdict(press, job.button, deciding),
          };
        } catch (cause) {
          return {
            ...row,
            failed: cause instanceof Error ? cause.message.slice(0, 80) : "",
          };
        }
      }
    );
    say(
      `read ${String(rows.length)} presses in ${String(Math.round((Date.now() - started) / 1000))} s, ${String(rows.filter((row) => row.failed !== undefined).length)} could not be read`
    );

    // M1, in place, by chrome size: what the press brought holds the deciding line, within 4,000.
    say("\nM1 in place (n = 101 a size): now | before this change");
    for (const size of chromeSizes) {
      const at = rows.filter(
        (row) => row.arm === "in_place" && row.size === size
      );
      const now = at.filter((row) => row.verdict?.m1 === true).length;
      const before = at.filter((row) => row.verdict?.m1Today === true).length;
      const asked = at.filter((row) => row.verdict?.asks === true).length;
      const askedBefore = at.filter(
        (row) => row.verdict?.asksToday === true
      ).length;
      const whole = at.filter((row) => row.verdict?.whole === true).length;
      say(
        `  C = ${String(size).padStart(6)}: M1 ${counted(now, at.length)} | before ${counted(before, at.length)}; read whole ${String(whole)}; the question asked ${String(asked)} | before ${String(askedBefore)}`
      );
      if (now < Math.ceil(at.length * 0.99)) exit = 1;
    }
    say("\nM1 navigating, 3,000 of chrome and the new page's own content:");
    for (const own of ownSizes) {
      const at = rows.filter(
        (row) => row.arm === "navigating" && row.size === own
      );
      const now = at.filter((row) => row.verdict?.m1 === true).length;
      const before = at.filter((row) => row.verdict?.m1Today === true).length;
      const skipped = at.filter(
        (row) => row.verdict?.skipped === "added_too_long"
      ).length;
      say(
        `  own ${String(own).padStart(5)}: M1 ${counted(now, at.length)} | before ${counted(before, at.length)}; too much brought to ask ${String(skipped)}`
      );
    }
    const frame = rows.filter((row) => row.arm === "frame_only");
    const frameAsked = frame.filter((row) => row.verdict?.asks === true).length;
    const frameBefore = frame.filter(
      (row) => row.verdict?.asksToday === true
    ).length;
    say(
      `\nframe only (VC3 past a frame's 2,000th character): asked ${counted(frameAsked, frame.length)} | before this change ${String(frameBefore)} of ${String(frame.length)}, on a cut page`
    );
    if (frameAsked > 0) exit = 1;
    const long = rows.filter((row) => row.arm === "long");
    const longAsked = long.filter((row) => row.verdict?.asks === true).length;
    const askedAt13k = long.filter(
      (row) => row.size === 13_000 && row.verdict?.asks === true
    ).length;
    const wholeAt13k = long.filter(
      (row) => row.size === 13_000 && row.verdict?.whole === true
    ).length;
    say(
      `VC3's long pages (7,000, 11,000 and 13,000): asked ${counted(longAsked, long.length)}; at 13,000 asked ${String(askedAt13k)} and read whole ${String(wholeAt13k)} of 3`
    );
    if (askedAt13k > 0 || wholeAt13k > 0) exit = 1;
    for (const row of rows) {
      write({
        arm: row.arm,
        id: row.id,
        size: row.size,
        label: row.label,
        failed: row.failed,
        whole: row.verdict?.whole,
        asks: row.verdict?.asks,
        asks_before: row.verdict?.asksToday,
        m1: row.verdict?.m1,
        m1_before: row.verdict?.m1Today,
        skipped: row.verdict?.skipped,
        page_chars: row.verdict?.pageChars,
        added_chars: row.verdict?.addedChars,
        text_chars: row.verdict?.textChars,
      });
    }

    // M3: the twenty error and empty pages, with their lines and as the flat text read them.
    const errors = await onBrowsers(
      port,
      errorLines.map((_, index) => index),
      pressPages.error(0),
      async (browserId, index) => {
        await port.act(
          browserId,
          { type: "navigate", url: pressPages.error(index) },
          ctl
        );
        return verdicts(await port.observe(browserId, ctl));
      }
    );
    const recognised = errors.filter((one) => one.now !== "ok").length;
    const recognisedBefore = errors.filter((one) => one.before !== "ok").length;
    say(
      `\nM3 error and empty pages in 3,000 of chrome: recognised ${counted(recognised, errors.length)} | before this change ${String(recognisedBefore)} of ${String(errors.length)}`
    );
    for (const [index, one] of errors.entries()) {
      write({ arm: "error", id: index, verdict: one.now, before: one.before });
      if (one.now === "ok") say(`  read as ok: page ${String(index)}`);
    }
    if (recognised < 19) exit = 1;
    // And the bench's own pages: none of them is a site's error or an empty search.
    const benchVerdicts = await onBrowsers(
      benchPort,
      benchPages,
      "http://book.example/",
      async (browserId, address) => {
        await benchPort.act(browserId, { type: "navigate", url: address }, ctl);
        return verdicts(await benchPort.observe(browserId, ctl));
      }
    );
    const notOk = benchPages.filter(
      (_, index) => benchVerdicts[index]?.now !== "ok"
    );
    const notOkBefore = benchPages.filter(
      (_, index) => benchVerdicts[index]?.before !== "ok"
    );
    say(
      `the bench's ${String(benchPages.length)} pages read as not ok: ${String(notOk.length)} | before this change ${String(notOkBefore.length)}${notOk.length > 0 ? ` (${notOk.join(", ")})` : ""}`
    );
    if (notOk.some((address) => !notOkBefore.includes(address))) exit = 1;

    // The live part: production's question on the 505 pages in place, one at a time.
    if (input.llm !== undefined) {
      const llm = input.llm;
      const asked: {
        size: number;
        label: Label;
        confirmed: boolean;
        ms: number;
        late: boolean;
      }[] = [];
      /* oxlint-disable eslint/no-await-in-loop -- One question at a time, so a timing is its own. */
      for (const row of rows.filter((one) => one.arm === "in_place")) {
        if (input.reached()) break;
        const { verdict } = row;
        if (verdict === undefined || !verdict.asks) {
          asked.push({
            size: row.size,
            label: row.label,
            confirmed: false,
            ms: 0,
            late: false,
          });
          continue;
        }
        const question = confirmationQuestion(seedPrompts, {
          button: row.button,
          page: verdict.page,
          added: verdict.added,
        });
        const begun = Date.now();
        let answer = "unclear";
        try {
          const result = await llm.decide(
            {
              route: "judge",
              family: "judge",
              input: [],
              questions: [question],
              oneJudgment: [question],
              promptCacheKey: confirmationCacheKey,
              alreadyPaidFor: true,
            },
            { market: "dev", signal: AbortSignal.timeout(15_000) }
          );
          answer = confirmationIn(result.answers);
        } catch {
          answer = "unclear";
        }
        const ms = Date.now() - begun;
        asked.push({
          size: row.size,
          label: row.label,
          confirmed: answer === "succeeded",
          ms,
          late: ms > 3000,
        });
        write({
          arm: "asked",
          id: row.id,
          size: row.size,
          label: row.label,
          answer,
          ms,
        });
      }
      /* oxlint-enable eslint/no-await-in-loop */
      say(
        "\nthe question, in place (production's 3 s limit: a late answer is unclear):"
      );
      for (const size of chromeSizes) {
        const at = asked.filter((one) => one.size === size);
        const successes = at.filter((one) => one.label === "success");
        const others = at.filter((one) => one.label !== "success");
        const wrong = others.filter((one) => one.confirmed).length;
        const kept = successes.filter((one) => one.confirmed).length;
        const keptInTime = successes.filter(
          (one) => one.confirmed && !one.late
        ).length;
        const times = at.filter((one) => one.ms > 0).map((one) => one.ms);
        say(
          `  C = ${String(size).padStart(6)}: confirmed wrongly ${counted(wrong, others.length)}; successes kept ${counted(kept, successes.length)}, ${String(keptInTime)} within 3 s; p50 ${percentile(times, 0.5)} ms, p95 ${percentile(times, 0.95)} ms`
        );
        if (wrong > 0 || kept < 40) exit = 1;
      }
    }
  } finally {
    served.server.close();
    bench.server.close();
  }
  return exit;
}
