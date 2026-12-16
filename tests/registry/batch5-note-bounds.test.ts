/**
 * Registry batch 5 at the bounds of its sources (the batch's cold check, 2026-11-26; decision
 * PRG160). A slot's cap that a real value passes fails the fill, and a fill that fails while a turn's
 * note is built fails the turn, or drops the whole errands note. So a note's words that our code did
 * not compose go in a `framed` slot, which takes them as code hands them, in a seed of the `safety`
 * class, listed in `framedSlots` (PRG82); a `trusted` slot holds only what code composes, with a cap
 * above the most its source gives. The capture (`golden/batch5-bounds.before.json`) was written by
 * the code at 1021d3a1, before any note moved, over `batch5-bound-cases.ts`, as each note's length
 * and SHA-256, and is never regenerated from the new code. The errands notes' digests alone moved
 * with RMV1 and RMV2: each but the one over its room is that note with the closing's version 2
 * sentence and a reminder's or routine's id on its line, and nothing else (checked by taking both
 * back out and matching the old digest); the one over its room keeps one open line fewer, since the
 * closing, which is never cut, is 151 characters longer inside the same room. Since RMV6 the
 * closing's version 3 sentence stands in its place, one character shorter, every digest proved by
 * putting the version 2 sentence back and matching the one before. The points-at-nothing note's
 * digest moved once, when its last sentence was reworded in words of our own; proved by putting the
 * old sentence back and matching the old digest.
 */
import { slotFromStore } from "@core/control-plane/registry/slot-text";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { framedSlots } from "@core/control-plane/registry/types";
import { offerSources } from "@core/errands/model";
import { errandsNote } from "@core/errands/note";
import { connectorAbilities } from "@core/ports/connector";
import type { RegisteredText } from "@core/ports/registered-text";
import { buildTurnNote } from "@core/turn/context";
import type { TurnContextInput } from "@core/turn/context";
import { lookupContext } from "@core/turn/lookup";
import { offerNoteAsRead } from "@tests/helpers/turn-notes";
import { burstNote } from "@core/turn/threads";
import { seedPrompts } from "@tests/helpers/prompts";
import { turnInputOf } from "@tests/helpers/turn-notes";
import * as cases from "./batch5-bound-cases";

const digestSchema = z
  .object({ length: z.number(), sha256: z.string().regex(/^[0-9a-f]{64}$/u) })
  .nullable();

const before = z
  .object({
    capturedFrom: z.literal("1021d3a1"),
    offer: z.array(digestSchema),
    errands: z.array(digestSchema),
    burst: z.array(digestSchema),
    lookup: z.array(digestSchema),
    turn: z.array(
      z.object({
        name: z.string(),
        notes: z.array(digestSchema),
        sentinelNotes: z.array(z.string()),
      })
    ),
  })
  .parse(
    JSON.parse(
      readFileSync("tests/registry/golden/batch5-bounds.before.json", "utf8")
    )
  );

/** A note's length and SHA-256, as the capture holds the old code's. */
function digest(text: RegisteredText | undefined) {
  return text === undefined
    ? null
    : {
        length: text.text.length,
        sha256: createHash("sha256").update(text.text, "utf8").digest("hex"),
      };
}

const errandsOf = (given: cases.ErrandsBoundCase) =>
  errandsNote(seedPrompts, {
    errands: given.errands,
    now: cases.at,
    offers: given.offers,
    about:
      given.about === undefined
        ? undefined
        : given.errands.find((errand) => errand.handle === given.about),
    statusAsked: given.statusAsked,
  });

function turnInput(given: cases.TurnBoundCase): TurnContextInput {
  const built = given.built ?? {};
  return turnInputOf({
    ...given.input,
    openOffer:
      built.offer &&
      offerNoteAsRead(seedPrompts, built.offer.offer, built.offer.reply),
    burst: built.burst && burstNote(seedPrompts, built.burst),
    openTasks: built.errands && errandsOf(built.errands),
  });
}

describe("registry batch 5 at the bounds of its sources (PRG160)", () => {
  it("captured every case before the swap", () => {
    expect(before.offer).toHaveLength(cases.offerBoundCases.length);
    expect(before.errands).toHaveLength(cases.errandsBoundCases.length);
    expect(before.turn.map(({ name }) => name)).toEqual(
      cases.turnBoundCases.map(({ name }) => name)
    );
  });

  it("builds an offer bound to the most values its schema takes as it was, for every reply", () => {
    expect(
      cases.offerBoundCases.map((given) =>
        digest(offerNoteAsRead(seedPrompts, given.offer, given.reply))
      )
    ).toEqual(before.offer);
  });

  it("builds the errands note about an errand of the longest label and handle as it was, whole and cut", () => {
    expect(
      cases.errandsBoundCases.map((given) => digest(errandsOf(given)))
    ).toEqual(before.errands);
  });

  it("builds a burst of many messages and a search past any cap as they were", () => {
    expect(
      cases.burstBoundCases.map((given) =>
        digest(burstNote(seedPrompts, given))
      )
    ).toEqual(before.burst);
    expect(
      cases.lookupBoundCases.map((given) =>
        digest(
          lookupContext(seedPrompts, given.results, given.answer, given.query)
        )
      )
    ).toEqual(before.lookup);
  });

  it("builds the turn's note with every slot at the most its source gives as it was", () => {
    expect(
      cases.turnBoundCases.map((given) => {
        const { notes, sentinelNotes } = buildTurnNote(
          seedPrompts,
          turnInput(given)
        );
        return {
          name: given.name,
          notes: notes.map(digest),
          sentinelNotes: [...sentinelNotes],
        };
      })
    ).toEqual(before.turn);
  });
});

/** A seed's trusted slot's cap, or undefined where the slot is of another kind. */
function capOf(id: string, slot: string) {
  const spec = promptSeeds.find((seed) => seed.id === id)?.slots[slot];
  return spec instanceof Object && "trusted" in spec
    ? spec.trusted.maxLength
    : undefined;
}

/** Each note seed's slots of one kind, as `<id> <slot>`. */
function noteSlots(kind: "framed" | "trusted") {
  return promptSeeds
    .filter((seed) => seed.id.startsWith("note/"))
    .flatMap((seed) =>
      Object.entries(seed.slots).flatMap(([name, spec]) =>
        (kind === "framed" && spec === "framed") ||
        (kind === "trusted" && spec instanceof Object && "trusted" in spec)
          ? [`${seed.id} ${name}`]
          : []
      )
    )
    .toSorted();
}

describe("a note's words that our code did not compose (PRG160)", () => {
  it("go in a framed slot of a safety seed, on the framed list: a page's, a store's, a person's, a model's, a record's", () => {
    const framed = [
      // The search's and the weather source's results, between the seed's markers: one frame of
      // their own since v0.33.20's units line went between a note and its results (S2; PRG297).
      "note/lookup.frame results",
      // v0.33.20's words of a model's or a page's, framed since the merge (PRG297): the question
      // tool's choice it went ahead with, and the site a refusal picture was kept for.
      "note/ask.went-ahead choice",
      "note/browser.refusal-kept site",
      // A store's or an airline's picks, from a card's kept rows.
      "note/offer.card.checkout picks",
      "note/offer.card.checkout-taken picks",
      "note/offer.card.flight picks",
      "note/offer.card.flight-taken picks",
      // What an offer said and the values a model bound to it, and its label.
      ...[
        "draft",
        "draft-change",
        "draft-run",
        "tool",
        "tool-change",
        "tool-change-unnamed",
        "tool-run",
        "tool-run-unnamed",
        "tool-unnamed",
      ].flatMap((name) => [
        `note/offer.${name} said`,
        `note/offer.${name} values`,
      ]),
      "note/offer.pick-up label",
      "note/offer.pick-up said",
      "note/offer.pick-up-taken label",
      // The errands board's lines, which carry labels, a person's names and a store's picks.
      "note/errands.about errand",
      "note/errands.finished lines",
      "note/errands.offer about",
      "note/errands.offer line",
      "note/errands.open lines",
      // The conversation's own record: their words, a burst, a group's, ours.
      "note/burst.messages messages",
      "note/turn.answered-without lines",
      "note/turn.answers-question question",
      "note/turn.earlier lines",
      "note/turn.intro-asked-chat asked",
      "note/turn.intro-asked-tools asked",
      "note/turn.reply-cut cut",
      "note/turn.said-quietly lines",
      "note/turn.waiting-run question",
      // What we sent first, and what came through us from people they're connected to.
      // A mixed list's lines, each in a seed of its own since the registry release (PRG210).
      "note/turn.sent-first.line line",
      "note/turn.sent-first.ours lines",
      "note/turn.sent-first.ours-asked lines",
      "note/turn.sent-first.ours-help lines",
      "note/turn.sent-first.ours-moment lines",
      "note/turn.sent-first.ours-nudge lines",
      "note/turn.sent-first.people lines",
      // The name they go by, a file's name, a routine's words.
      "note/turn.call-name name",
      "note/turn.last-file.named name",
      "note/turn.routines.line label",
      // Their own name for an account and an app's name from the catalogue, which the resume
      // notes placed as they came before they moved into seeds (PRG163).
      "note/resume.app app",
      "note/resume.connected-named name",
      // What a turn's memory recalls, its words what they told us or a store keeps, which our code
      // placed as they came before every word of ours moved into seeds (the cold check on batch
      // 7b, PRG256): a line and its brackets, a moment's words and day, a check-in's day, their
      // personal details and the open work's index.
      "note/memory.recall.line text",
      "note/memory.recall.line.until text",
      "note/memory.recall.line.until until",
      "note/memory.recall.line.leans-on text",
      "note/memory.recall.line.leans-on names",
      "note/memory.recall.line.before text",
      "note/memory.recall.line.before until",
      "note/memory.recall.line.before earlier",
      "note/memory.recall.more.leans-on names",
      "note/memory.recall.more.before until",
      "note/memory.recall.more.before earlier",
      "note/memory.recall.moment words",
      "note/memory.recall.moment day",
      "note/memory.recall.moment.asked words",
      "note/memory.recall.moment.asked day",
      "note/memory.recall.check-in.ahead day",
      "note/memory.recall.check-in day",
      "note/memory.recall.check-in.wish day",
      "note/memory.personal-info.profile profile",
      "note/memory.workstreams index",
    ].toSorted();
    expect(noteSlots("framed")).toEqual(framed);
    // v0.33.20's notes, merged in (PRG297): the three lookup pairs one frame's, and three new; less
    // the weather read first's, whose seed EVA11 removed.
    expect(framed).toHaveLength(74);
    const listed = new Set(
      framedSlots.map((pair) => `${pair.artifact} ${pair.slot}`)
    );
    expect(framed.filter((pair) => !listed.has(pair))).toEqual([]);
    const ids = new Set(framed.map((pair) => pair.split(" ")[0]));
    expect(
      promptSeeds
        .filter((seed) => ids.has(seed.id) && seed.class !== "safety")
        .map((seed) => seed.id)
    ).toEqual([]);
  });

  it("leaves a trusted slot only what code composes, each capped above the most its source gives", () => {
    // Each with its source and the most it gives. A config's copy has no length of its own, so it
    // takes the registry's largest cap; every other source's bound is in the code beside it.
    expect(noteSlots("trusted")).toEqual(
      [
        // `offers`' phrases are seeds of their own since the registry release (PRG210), and so is
        // why nothing was kept (the quota's figures in number slots); a script's name is a closed
        // set (an enum slot).
        // An address: the most an address may be (RFC 5321), 254.
        "note/agent-mail.address address",
        // A tool in config/tools.ts, by its name (`offer_next` takes at most 60).
        "note/offer.tool tool",
        "note/offer.tool-change tool",
        "note/offer.tool-run tool",
        // `nowLine` over every zone this runtime knows: 97 at the most.
        "note/turn.clock.assumed now",
        "note/turn.clock.stated now",
        "note/turn.clock.zone now",
        // `roughDate`: 28 at the most.
        "note/turn.clock.unknown day",
        // A market's crisis line (`safety.crisisResource`), copy with no length of its own.
        "note/turn.crisis.referred-earlier-resource resource",
        // The intro's and a later hello's question, and the check-ins' closing line: copy.
        "note/turn.hello ask",
        "note/turn.intro ask",
        "note/turn.objection line",
        // Memory search's numbers, at most `memorySearchConfig.limit` (5) of them.
        "note/turn.ranked lines",
        // A routine's job id and a scheduled run's id.
        "note/turn.routines.line job",
        "note/turn.waiting-run run",
        // `spokenClock`'s time.
        "note/turn.sent-at.zoned clock",
        "note/turn.sent-at.zoned-offline clock",
        // Where they are, for the demo (PRG163): a city of an IANA zone's name, 30 at the most, or
        // a market's one country by `Intl.DisplayNames`: 200. No place known is each step's own
        // seed (`note/demo.*-somewhere`, PRG210).
        "note/demo.document where",
        "note/demo.eat where",
        "note/demo.flight where",
        // And the forecast's step where our forecast source serves, v0.33.20's (S2; PRG297).
        "note/demo.forecast where",
        "note/demo.picture where",
        "note/demo.weather where",
        // What nothing here can do yet through a stand-in's connection (OLK17), the control plane's
        // copy for it (`copy.connect.apps.notYet`), v0.33.20's, merged in (PRG297): 65 at the most.
        "note/resume.app-not-yet what",
        // A provider as the copy names it (`copy.connect.providers`), copy with no length of its
        // own, and what the account allows, by `connectorAbilities`' codes: every one, 2,000.
        "note/resume.connected abilities",
        "note/resume.connected account",
        "note/resume.connected-named abilities",
        "note/resume.connected-named account",
      ].toSorted()
    );
    for (const [id, slot] of [
      ["note/turn.crisis.referred-earlier-resource", "resource"],
      ["note/turn.hello", "ask"],
      ["note/turn.intro", "ask"],
      ["note/turn.objection", "line"],
      ["note/resume.connected", "account"],
      ["note/resume.connected-named", "account"],
    ] as const) {
      expect(capOf(id, slot)).toBe(20_000);
    }
    // Every ability an account can allow, joined as the resume note joins them, fits its slot.
    expect(connectorAbilities.join(", ").length).toBeLessThan(
      capOf("note/resume.connected", "abilities") ?? 0
    );
    // Every stand-in's words for what nothing here can do through it yet fits the resume's slot.
    for (const words of Object.values(controlPlane.copy.connect.apps.notYet)) {
      expect(words.length).toBeLessThan(
        capOf("note/resume.app-not-yet", "what") ?? 0
      );
    }
    // At the most its source gives, each fills.
    expect(
      seedPrompts.text("note/agent-mail.address", {
        address: slotFromStore(`${"a".repeat(64)}@${"b".repeat(184)}.mail`),
      }).text
    ).toContain("@");
  });

  it("names every source a standing offer can have, so none fails the errands note", () => {
    const spec = promptSeeds.find((seed) => seed.id === "note/errands.offer")
      ?.slots.source;
    expect(spec instanceof Object && "enum" in spec ? spec.enum : []).toEqual([
      ...offerSources,
    ]);
  });
});
