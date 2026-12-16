/**
 * Nothing commercial reads EQ state (decision EQ18; the EQ round, section 5.7; review-safety S9).
 * The mode a reply took, the warmth hold, the moments and the follow-ups' outcomes are for wording
 * and timing only: the turn note, the voice layer, the voice delivery, the moment finder, memory and
 * the counts. No plan, price, limit, upgrade, partner, referral or advert reads them.
 *
 * This lists the only production modules that may import EQ state or name the turn's EQ fields.
 * A module added to the list needs a reason it is one of those readers, in the review that adds
 * it, and none may sit where money, limits or growth are decided. An unasked offer of ours is not
 * one: it reads only the one answer the EQ read gives it, a yes or a no (`agent/lib/eq/offers.ts`,
 * decisions SXR19 to SXR21), and nothing commercial asks even that.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { describe, expect, it } from "vitest";
import type * as OfferAnswer from "@agent/lib/eq/offers";
import { helpCopySchema } from "@core/proactive/help";
import { readsAsPromotion } from "@core/proactive/words";

/** What holds EQ state: the mode, the read, the hold, the moments, and the follow-ups after them. */
const eqState: readonly string[] = [
  "core/turn/eq/modes.ts",
  "agent/lib/messaging/eq.ts",
  "core/proactive/holds.ts",
  "db/services/warmth-hold.ts",
  "core/memory/moments.ts",
  "agent/lib/memory/moments.ts",
  "db/services/moments.ts",
  "core/proactive/moments.ts",
];

/** The turn's own EQ fields, which travel on its attributes and its triage verdict. */
const eqFields =
  /\b(?:eqMode|eqAsks|warmthHeld|needsNow|needsAtNote|needsLanded|NeedsReading|NeedsState)\b/u;

/**
 * The readers. Each is a turn's note, the voice layer, the voice delivery, the moment finder and
 * its sweep, memory and its page, the counts, the stops, the crisis path's hold, or a module of the
 * state itself.
 */
const readers: ReadonlySet<string> = new Set([
  // The read, the mode and the note (A).
  "core/turn/triage.ts",
  "core/turn/context.ts",
  "agent/lib/messaging/attributes.ts",
  "agent/lib/messaging/reacting.ts",
  "agent/lib/messaging/inbound.ts",
  "agent/lib/messaging/intro.ts",
  // The rotating greetings: a warmth hold keeps today's plain line (persona round R2, PSB2).
  "agent/lib/messaging/greetings.ts",
  "agent/lib/channel-signals.ts",
  "agent/lib/orchestration/compaction-check.ts",
  // The voice layer, the warm fallback and the voice delivery (B).
  "core/turn/eq/voice.ts",
  "core/turn/eq/copy.ts",
  // Gate 10's typed check at send time, on the voice layer's own sentences (F20, WCR6).
  "core/turn/eq/send-check.ts",
  "core/turn/output-guard.ts",
  "core/turn/style-guard.ts",
  "core/turn/disclosure.ts",
  "core/ports/voice.ts",
  "agent/lib/messaging/outbound.ts",
  "agent/lib/messaging/delivery.ts",
  "agent/lib/messaging/voice-reply.ts",
  // The moment finder, its sweep, its copy and its control (C).
  "core/proactive/help.ts",
  "core/proactive/decide.ts",
  "core/proactive/sensitive.ts",
  "agent/lib/proactive/help.ts",
  "agent/lib/proactive/follow-ups.ts",
  // The same sweep's good-luck line before an event, for its timing and words only (BMO7).
  "agent/lib/proactive/before-moments.ts",
  "agent/lib/messaging/proactive.ts",
  "db/services/proactive.ts",
  "db/services/proactive-help.ts",
  "config/regimes/controls.ts",
  // Memory that cares: the tag, keeping, recall, the page, the list, export and forgetting (D).
  "core/rights/memory.ts",
  "core/memory/edits.ts",
  "core/memory/known-list.ts",
  "core/memory/recall.ts",
  "core/memory/open-loops.ts",
  "core/memory/consolidate.ts",
  // Memory's standing needs for a job's worker (SXS2-P1-5, SXR2I-3): the tags their saves gave and
  // a family day they told us of, handed as data to a job they asked for, for its plan's timing
  // and words. It decides no price, limit, upgrade, partner, referral or advert, and no reply's
  // mode; nothing commercial calls it (its one caller is the worker's prompt, `control.ts`).
  "core/memory/needs.ts",
  "agent/lib/memory/open-loops.ts",
  "agent/lib/memory/occasions.ts",
  "agent/lib/memory/snapshot.ts",
  "agent/lib/memory/forget.ts",
  "agent/lib/memory/consolidate.ts",
  "agent/lib/profile-memory.ts",
  "agent/lib/rights/desk.ts",
  "agent/lib/rights/export.ts",
  "app/memory/page.tsx",
  "db/services/memory-page.ts",
  // The counts (E), and the consent, stops and holds (F).
  "core/telemetry/eq.ts",
  "agent/lib/eq/counts.ts",
  "agent/lib/proactive/checkins.ts",
  "agent/lib/messaging/sweep.ts",
  // The crisis path, which starts the week's warmth hold on a model's own referral (EQ71).
  "agent/lib/messaging/crisis.ts",
  // The reaction GIF's veto on a hard moment (persona round R1 as the founder amended it, PSA3):
  // the mode and the hold decide only whether a GIF is offered, and in which calm form.
  "agent/tools/send_reaction_gif.ts",
  // A note to our team is never offered on a crisis turn's `held` shape or under the week's warmth
  // hold after a referral or grave news (FBK17, the cold check of 2026-11-26): the two only ever stop
  // an offer, as the GIF's veto does.
  "agent/lib/feedback/offer.ts",
  // The one answer an unasked offer of ours gets from the EQ read (SXR19 to SXR21): whether one may
  // ride the turn, a yes or a no that only ever holds an offer back. It reads the mode and the hold
  // so that no offer does; the offers that ask it are not readers, and nothing commercial asks it.
  "agent/lib/eq/offers.ts",
  ...eqState,
]);

/** The one answer an unasked offer of ours may read from the EQ read (SXR19). */
const offerAnswer = "agent/lib/eq/offers.ts";

/** The iMessage line's two halves, which ask that answer and see nothing behind it (IMO, SXR19). */
const answerAskers: readonly string[] = [
  "core/identity/offer.ts",
  "agent/lib/messaging/imessage-offer.ts",
];

/**
 * Everything the answer's module gives whoever asks it, held by the type check: each export a
 * function that answers a yes or a no, so a new export, or one that answers anything else, does not
 * compile here (SXR21).
 */
const answers = {
  offerMayRide: true,
  offerMayRideNow: true,
} as const satisfies {
  readonly [
    Name in keyof typeof OfferAnswer
  ]: (typeof OfferAnswer)[Name] extends (
    ...input: never[]
  ) => boolean | Promise<boolean>
    ? true
    : never;
};

/** Where money, limits and growth are decided. No reader may sit here (EQ18). */
const commercial =
  /(?:^|\/)(?:commerce|billing|pricing|prices?|plans?|upgrades?|partners?|adverts?|ads|promotions?|usage|cost|spend|meter|beta|invites?|waitlist|referrals?-program|abuse)(?:\/|\.tsx?$)/u;

const productionRoots = [
  "agent",
  "app",
  "core",
  "db",
  "config",
  "compose",
  "adapters",
  "shared",
  "web",
];

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name === "tests"
        ? []
        : filesUnder(path);
    }
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });
}

const aliases: readonly (readonly [string, string])[] = [
  ["@db", "db/index"],
  ["@core/", "core/"],
  ["@agent/", "agent/"],
  ["@db/", "db/"],
  ["@config/", "config/"],
  ["@compose/", "compose/"],
  ["@shared/", "shared/"],
  ["@adapters/", "adapters/"],
  ["@web/", "web/"],
  ["@app/", "app/"],
];

/** A specifier as the repository path it names, where it names one. */
function resolved(from: string, specifier: string) {
  const base = specifier.startsWith(".")
    ? normalize(join(dirname(from), specifier))
    : aliases.reduce<string | undefined>((found, [alias, path]) => {
        if (found !== undefined) return found;
        if (alias.endsWith("/")) {
          return specifier.startsWith(alias)
            ? `${path}${specifier.slice(alias.length)}`
            : undefined;
        }
        return specifier === alias ? path : undefined;
      }, undefined);
  if (base === undefined) return undefined;
  return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base].find(
    (path) => existsSync(path) && statSync(path).isFile()
  );
}

const importPattern =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/gu;

function importsOf(path: string) {
  const text = readFileSync(path, "utf8");
  return [...text.matchAll(importPattern)].flatMap((match) => {
    const target =
      match[1] === undefined ? undefined : resolved(path, match[1]);
    return target === undefined ? [] : [target];
  });
}

const production = productionRoots
  .filter((root) => existsSync(root))
  .flatMap((root) => filesUnder(root));

describe("nothing commercial reads EQ state (EQ18)", () => {
  it("lets only the listed readers import the mode, the hold, the moments or the follow-ups", () => {
    const strangers = production.filter(
      (path) =>
        !readers.has(path) &&
        importsOf(path).some((target) => eqState.includes(target))
    );
    expect(strangers).toEqual([]);
  });

  it("lets only the listed readers name a turn's EQ fields", () => {
    const strangers = production.filter(
      (path) => !readers.has(path) && eqFields.test(readFileSync(path, "utf8"))
    );
    expect(strangers).toEqual([]);
  });

  it("finds the readers it is meant to, so the scan itself is not empty", () => {
    const importers = production.filter((path) =>
      importsOf(path).some((target) => target === "core/turn/eq/modes.ts")
    );
    expect(importers).toContain("core/turn/context.ts");
    expect(importers).toContain("agent/lib/messaging/attributes.ts");
  });

  it("keeps every reader out of where money, limits and growth are decided", () => {
    expect([...readers].filter((path) => commercial.test(path))).toEqual([]);
  });

  describe("an unasked offer reads only the EQ read's one answer (SXR19 to SXR21)", () => {
    it("keeps the iMessage line off the readers, with none of the state, the fields or the readers' own answers", () => {
      // Listing the line would have passed the checks above and let it read the raw state: it
      // stays off the list, and takes `provenLight` and `offersWait` only through the answer.
      expect(
        answerAskers.map((path) => {
          const text = readFileSync(path, "utf8");
          return {
            path,
            reader: readers.has(path),
            state: importsOf(path).filter((target) => eqState.includes(target)),
            fields: eqFields.test(text),
            others: /\b(?:provenLight|offersWait)\b/u.test(text),
          };
        })
      ).toEqual(
        answerAskers.map((path) => ({
          path,
          reader: false,
          state: [],
          fields: false,
          others: false,
        }))
      );
    });

    it("has the line ask the answer, which says a yes or a no and nothing else", () => {
      expect(importsOf("agent/lib/messaging/imessage-offer.ts")).toContain(
        offerAnswer
      );
      // Every export of its module, read from the source: the two functions the type check above
      // holds to a yes or a no, and no type, value or re-export beside them.
      const exported =
        readFileSync(offerAnswer, "utf8").match(/^export\b.*$/gmu) ?? [];
      expect(
        exported.map(
          (line) =>
            /^export (?:async )?function (\w+)\(/u.exec(line)?.[1] ?? line
        )
      ).toEqual(Object.keys(answers));
    });

    it("keeps whatever asks it out of where money, limits and growth are decided", () => {
      // A yes could time an offer as well as a no holds one back, so nothing commercial asks it.
      const askers = production.filter((path) =>
        importsOf(path).includes(offerAnswer)
      );
      expect(askers).toContain("agent/lib/messaging/imessage-offer.ts");
      expect(askers.filter((path) => commercial.test(path))).toEqual([]);
    });
  });

  it("never lets a follow-up's line or offer read as selling", () => {
    const copy = helpCopySchema.parse({});
    const lines = Object.entries(copy)
      .filter(([key]) => key.startsWith("followUp"))
      .map(([, line]) => line);
    expect(lines.length).toBeGreaterThan(10);
    for (const line of lines) {
      expect(readsAsPromotion(line, "help")).toBe(false);
    }
  });
});
