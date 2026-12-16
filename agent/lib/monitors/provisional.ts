/**
 * Answer now, confirm later (er-r56, plan round 5; critic high 6). Beside a send that asks a
 * question public sources can answer, one bounded leg reads it from the web: the question with
 * nothing of theirs in it (`publicQueryOf`), two typed checks that it is public and holds nothing
 * about a person, one search, one short reading in our own words citing one result, every figure
 * in it found in that result, and a judge's typed check that the result states it. The reading is
 * labelled provisional wherever it shows (the send's own reply, the case card, the first
 * acknowledgement line), never a message of its own, and the party's own answer governs.
 *
 * Every result's words, and the reading written from them, go through the content screen before
 * a model reads them, and one the screen held or could not read is never handed on (SCV-PV20).
 *
 * Cost is bounded by count (`errandResolution`): one search, one writer call, three typed
 * questions, a screen read per result and one of the reading, inside `legMs`. A reading is kept by its public question for `cacheHours`, shared by
 * everyone on this server, since nothing of anyone's is in it; a question found not public is kept
 * as such too, so it is not asked again. Any failure means no reading, and nothing else changes.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import { errandResolution } from "@config/settings";
import type { Ctl } from "@core/ports/common";
import type { ErrandProvisional } from "@core/monitors/errand";
import {
  errandClaimInput,
  errandClaimKey,
  errandClaimQuestions,
  errandClaimRead,
  provisionalHeldInput,
  provisionalHeldKey,
  provisionalHeldQuestions,
  provisionalHeldRead,
  provisionalOf,
  publicCheckInput,
  publicCheckKey,
  publicCheckQuestions,
  publicCheckRead,
  publicQueryOf,
} from "@core/monitors/resolution";
import { passedBackgroundRead } from "../messaging/screen";
import { logFailure, traceMetric } from "../messaging/trace";
import { callPrompts } from "@agent/lib/registry/call";

const hourMs = 60 * 60_000;

/** Kept by public question: a reading, or that the question is not one public sources answer. */
const kept = new Map<
  string,
  { readonly reading: ErrandProvisional | undefined; readonly at: number }
>();

function keyOf(query: string) {
  return createHash("sha256")
    .update(query.toLowerCase().replaceAll(/\s+/gu, " ").trim())
    .digest("hex");
}

function keep(
  key: string,
  reading: ErrandProvisional | undefined,
  now: number
) {
  kept.delete(key);
  kept.set(key, { reading, at: now });
  while (kept.size > errandResolution.cacheMost) {
    const oldest = kept.keys().next().value;
    if (oldest === undefined) break;
    kept.delete(oldest);
  }
}

function siteOf(url: string) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

/**
 * The provisional reading of a question, or undefined. Never throws; every step is bounded.
 */
export async function provisionalReading(input: {
  readonly market: string;
  readonly subject: string;
  readonly question: string;
  readonly now: number;
}): Promise<ErrandProvisional | undefined> {
  const query = publicQueryOf(input.question);
  if (query === undefined) return undefined;
  const key = keyOf(query);
  const held = kept.get(key);
  if (
    held !== undefined &&
    input.now - held.at < errandResolution.cacheHours * hourMs
  ) {
    traceMetric("errand.provisional", 1, {
      market: input.market,
      outcome: "kept",
    });
    return held.reading;
  }
  const leg = AbortSignal.timeout(errandResolution.legMs);
  const ctl = (ms: number): Ctl => ({
    market: input.market,
    signal: AbortSignal.any([leg, AbortSignal.timeout(ms)]),
    correlationHash: input.subject,
  });
  const outcome = (name: string) => {
    traceMetric("errand.provisional", 1, {
      market: input.market,
      outcome: name,
    });
  };
  try {
    const stack = productionComposition.stackFor(input.market);
    // A registry this process cannot read fails the leg as a failed call does: nothing is said.
    const prompts = await turnPrompts({ market: input.market });
    const checks = publicCheckQuestions(prompts);
    const checked = await stack.llm.decide(
      {
        route: "triage",
        family: "message",
        input: publicCheckInput(query),
        questions: checks,
        oneJudgment: checks,
        promptCacheKey: publicCheckKey(prompts),
      },
      ctl(errandResolution.readingTimeoutMs)
    );
    if (!publicCheckRead(checked.answers, errandResolution.publicSureFrom)) {
      keep(key, undefined, input.now);
      outcome("not_public");
      return undefined;
    }
    const found = await stack.search.search(
      { text: query, maxResults: errandResolution.searchResults },
      ctl(errandResolution.readingTimeoutMs)
    );
    const hits = found.hits.slice(0, errandResolution.searchResults);
    if (hits.length === 0) {
      outcome("no_results");
      return undefined;
    }
    // Each result's words through the screen (SCV-PV20): a held or unread one reaches no model, and
    // one it passed is handed on as before, made ready as data.
    const read = (text: string) =>
      passedBackgroundRead(
        stack.contentScreen,
        text,
        "web_page",
        ctl(errandResolution.readingTimeoutMs)
      );
    const results = (
      await Promise.all(
        hits.map(async (hit) => {
          const passed = await read(
            `${hit.title}. ${hit.snippet}`.slice(0, 800)
          );
          return passed === undefined
            ? []
            : [{ url: hit.url, text: passed.text }];
        })
      )
    ).flat();
    if (results.length === 0) {
      outcome("screen_held");
      return undefined;
    }
    const numbered = results
      .map((result, index) => `${String(index + 1)}. ${result.text}`)
      .join("\n");
    const { text } = await stack.llm.complete(
      {
        route: "memory",
        inGroup: false,
        messages: [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: (await callPrompts({ market: input.market })).text(
                  "system/provisional-writer"
                ),
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                // The query is their own question with nothing but letters left (`publicQueryOf`).
                text: `question: ${query}\n<results>\n${numbered}\n</results>`,
              },
            ],
          },
        ],
        maxOutputTokens: errandResolution.readingTokens,
      },
      ctl(errandResolution.readingTimeoutMs)
    );
    const reading = provisionalOf(text, results);
    const source = results.find(({ url }) => url === reading?.url);
    const site = reading === undefined ? undefined : siteOf(reading.url);
    if (reading === undefined || source === undefined || site === undefined) {
      outcome("unsourced");
      return undefined;
    }
    // What was written from the results is read as they are (SCV-PV20): through the screen before
    // a judge reads it, and nothing is said where the screen held it or could not read it.
    const written = await read(reading.text);
    if (written === undefined) {
      outcome("screen_held");
      return undefined;
    }
    // The judge: the source's own text states it, or nothing is said.
    const judges = provisionalHeldQuestions(prompts);
    const judged = await stack.llm.decide(
      {
        route: "triage",
        family: "message",
        input: provisionalHeldInput(written.text, source.text),
        questions: judges,
        oneJudgment: judges,
        promptCacheKey: provisionalHeldKey(prompts),
      },
      ctl(errandResolution.readingTimeoutMs)
    );
    if (!provisionalHeldRead(judged.answers, errandResolution.heldSureFrom)) {
      outcome("not_held");
      return undefined;
    }
    const claims = errandClaimQuestions(prompts);
    const stance = await stack.llm
      .decide(
        {
          route: "triage",
          family: "message",
          input: errandClaimInput(query, written.text),
          questions: claims,
          oneJudgment: claims,
          promptCacheKey: errandClaimKey(prompts),
        },
        ctl(errandResolution.readingTimeoutMs)
      )
      .then(({ answers }) =>
        errandClaimRead(answers, errandResolution.claimSureFrom)
      )
      .catch(() => undefined);
    const provisional: ErrandProvisional = {
      text: reading.text,
      url: reading.url,
      site,
      stance,
      at: input.now,
    };
    keep(key, provisional, input.now);
    outcome("read");
    return provisional;
  } catch (cause) {
    logFailure("errand provisional", cause);
    outcome("failed");
    return undefined;
  }
}
