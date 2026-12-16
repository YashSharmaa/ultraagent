/**
 * A real resolution and earned escalation, in code (er-r56, plan rounds 5 and 6). Their question is
 * their own first question; a public query carries nothing of theirs; claims are reconciled, naming
 * whose word counts only from a sourced row that fits; the plain answer is three sentences at most,
 * with the next step and whose word it rests on; escalation is earned only on provable silence
 * (esc, EX1, EX11): a sourced window passed since the email it counts from, nothing in the log but
 * automatic receipts each read whole as one, and a read since, for the next step after those whose
 * mail went. Its offer names that email, never when they last wrote (EX12), and its words cite the
 * first mail's date, the reference, the promise and the steps taken and say what a rule asks, never
 * that a law is met or breached. An escalation's address is only ever one on the organisation's own
 * domain on its own page. Read over config's own escalation data (`config/trips.ts`), so it lives
 * here and not beside `core/monitors`, with made-up windows where a test needs one. Made-up mail.
 */
import { describe, expect, it } from "vitest";
import { escalationBook } from "@config/trips";
import {
  addressOnOwnPage,
  rungAfter,
} from "@core/commerce/after-sale/escalation";
import { monitorCopySchema, monitorTargetSchema } from "@core/monitors/model";
import type {
  MonitorState,
  MonitorStatus,
  MonitorTarget,
} from "@core/monitors/model";
import type { ErrandReading, ErrandWatchTarget } from "@core/monitors/errand";
import { errandFollowUp } from "@core/monitors/errand";
import {
  askedInParts,
  closeOutDraft,
  errandClaimRead,
  errandClaims as claimsIn,
  errandQuestionOf,
  escalationOfferText,
  escalationPlace,
  escalationProof,
  escalationWords,
  isReceipt,
  plainAnswerNames,
  plainAnswerText,
  provisionalOf,
  publicCheckRead,
  publicQueryOf,
  receiptsCanEscalate,
  reconcileClaims as reconciledIn,
  resolutionLine,
  sameEscalation,
  stanceDefinite,
} from "@core/monitors/resolution";
import { afterBusinessDays } from "@core/safety/when-promised";

const copy = monitorCopySchema.parse({});

/** The resolution's lookups over config's own book, as the look and the taps call them. */
function errandClaims(errand: ErrandWatchTarget, log: MonitorState) {
  return claimsIn(errand, log, escalationBook);
}
function reconcileClaims(
  claims: Parameters<typeof reconciledIn>[0],
  asked: string | undefined
) {
  return reconciledIn(claims, asked, escalationBook);
}
const minute = 60_000;
const hour = 3_600_000;
/**
 * So many working days on, as the proof counts them for an Indian desk (Saturday and Sunday off, in
 * India's one zone, and India's national holidays, none of which falls in these tests' weeks).
 */
function afterBusinessDaysFrom(from: number, days: number) {
  return afterBusinessDays(from, days, {
    weekend: [0, 6],
    zones: ["Asia/Kolkata"],
  });
}
const sent = Date.parse("2026-11-24T01:00:00Z");
const question =
  "Does my connection at Delhi need self check-in, and do I recollect bags at immigration?";
/** A question that asks one thing (er-fix): only to such a question is a stance ever said. */
const single = "Do I recollect my bags at immigration in Delhi?";

function target(
  extra: Partial<Extract<MonitorTarget, { kind: "reply" }>> = {}
): ErrandWatchTarget {
  const parsed = monitorTargetSchema.parse({
    kind: "reply",
    from: "customer.relations@goindigo.in",
    threadId: "thread-ours",
    mailbox: "google",
    chase: {
      at: sent + 72 * hour,
      to: "customer.relations@goindigo.in",
      sentAt: sent,
    },
    errand: {
      ours: ["<ours@mail.gmail.com>"],
      parties: [
        { address: "customer.relations@goindigo.in", role: "to" },
        { address: "support@booking.com", role: "cc" },
      ],
      subject: "Connection at Delhi",
      sentAt: sent,
      question,
    },
    ...extra,
  });
  if (parsed.kind !== "reply" || parsed.errand === undefined) {
    throw new Error("expected an errand watch");
  }
  return { ...parsed, errand: parsed.errand };
}

/** The errand asking `asked` in place of the two-part question. */
function asking(asked: string): ErrandWatchTarget {
  const errand = target();
  return { ...errand, errand: { ...errand.errand, question: asked } };
}

function reading(
  input: Partial<ErrandReading> & { readonly at: number }
): ErrandReading {
  return {
    from: "customer.relations@goindigo.in",
    who: "IndiGo",
    proof: "thread",
    kind: "answer",
    sure: true,
    automatic: false,
    ...input,
  };
}

function state(readings: Record<string, ErrandReading>): MonitorState {
  return { reply: { since: sent, seen: [], errand: { readings } } };
}

/** One typed predicate's answer, as the decision layer gives it. */
function yes(id: string, value: boolean, probability = 0.9) {
  return { id, value, probability };
}

function sentencesOf(text: string) {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z"])/u)
    .filter((part) => part.trim() !== "");
}

describe("their question and the public query", () => {
  it("takes their own first question, never a quoted line", () => {
    expect(
      errandQuestionOf(
        "> Did you get my last mail?\nHi team,\nDo I recollect bags at Delhi? Thanks, Dhruv"
      )
    ).toBe("Do I recollect bags at Delhi?");
    expect(errandQuestionOf("Please confirm my seat.")).toBeUndefined();
  });

  it("reads a question in parts toward 'in parts' (er-fix), so a stance is never said for one", () => {
    expect(askedInParts(question)).toBe(true);
    expect(askedInParts("Is the lounge open? And is there a shower?")).toBe(
      true
    );
    expect(askedInParts("Do I need a visa; can I leave the airport?")).toBe(
      true
    );
    expect(askedInParts("Can I take my laptop or should I check it in?")).toBe(
      true
    );
    expect(askedInParts(single)).toBe(false);
    expect(askedInParts("Is the lounge open at night?")).toBe(false);
    expect(askedInParts(undefined)).toBe(false);
  });

  it("carries nothing of theirs: no booking reference, flight, number, address or first person", () => {
    const query = publicQueryOf(
      "Hi, for my booking QX7P2L on 6E 1001 (call me on 0491 570 156, sam@example.com), do I recollect bags at Delhi for an international connection?"
    );
    expect(query).toBeDefined();
    for (const personal of ["QX7P2L", "1001", "0491", "sam", "my", " I "]) {
      expect(` ${query ?? ""} `.toLowerCase()).not.toContain(
        personal.toLowerCase()
      );
    }
    expect(query).toContain("recollect bags at Delhi");
    expect(publicQueryOf("Can you check mine?")).toBeUndefined();
  });

  it("goes nowhere unless both typed checks are sure it is public and holds nothing personal", () => {
    expect(
      publicCheckRead(
        [yes("public_answerable", true), yes("holds_personal", false)],
        0.75
      )
    ).toBe(true);
    expect(
      publicCheckRead(
        [yes("public_answerable", true), yes("holds_personal", true)],
        0.75
      )
    ).toBe(false);
    expect(
      publicCheckRead(
        [yes("public_answerable", true, 0.6), yes("holds_personal", false)],
        0.75
      )
    ).toBe(false);
    expect(publicCheckRead(undefined, 0.75)).toBe(false);
  });

  it("keeps a provisional reading only where it names a result and every figure is in it", () => {
    const results = [
      {
        url: "https://www.newdelhiairport.in/transfer",
        text: "Transfer. Bags checked through are not collected; allow 60 minutes.",
      },
    ];
    expect(
      provisionalOf(
        "Bags checked through are not collected at Delhi; allow 60 minutes.\nSOURCE 1",
        results
      )
    ).toEqual({
      url: "https://www.newdelhiairport.in/transfer",
      text: "Bags checked through are not collected at Delhi; allow 60 minutes.",
    });
    expect(
      provisionalOf("Allow 90 minutes at Delhi.\nSOURCE 1", results)
    ).toBeUndefined();
    expect(provisionalOf("NONE\nSOURCE 0", results)).toBeUndefined();
    expect(
      provisionalOf("Bags go through.\nSOURCE 3", results)
    ).toBeUndefined();
  });
});

describe("claims, reconciled", () => {
  // Replaced (er-esc, EG2): this asserted that an unsure claim reads as `unclear`, which the removed
  // non-answer trigger then took as "it does not answer". An unsure reading is now `unsure`, kept
  // apart from a sure `unclear`, and neither is definite.
  it("keeps an unsure claim apart from a sure unclear, and neither is definite", () => {
    expect(
      errandClaimRead(
        [{ id: "errand_claim", value: "yes", probability: 0.4 }],
        0.6
      )
    ).toBe("unsure");
    expect(errandClaimRead(undefined, 0.6)).toBe("unsure");
    expect(
      errandClaimRead(
        [{ id: "errand_claim", value: "unsure", probability: 0.99 }],
        0.6
      )
    ).toBe("unsure");
    expect(
      errandClaimRead(
        [{ id: "errand_claim", value: "unclear", probability: 0.9 }],
        0.6
      )
    ).toBe("unclear");
    expect(stanceDefinite("unclear")).toBe(false);
    expect(stanceDefinite("unsure")).toBe(false);
    expect(stanceDefinite("depends")).toBe(true);
    expect(
      errandClaimRead(
        [{ id: "errand_claim", value: "no", probability: 0.9 }],
        0.6
      )
    ).toBe("no");
  });

  it("names both when they differ, and the airline's word for bags from the sourced row", () => {
    const errand = asking(single);
    const log = state({
      a: reading({
        at: sent + 30 * hour,
        claim: "no",
        gist: "Bags go through to Sydney.",
      }),
      b: reading({
        at: sent + 31 * hour,
        from: "support@booking.com",
        who: "Booking.com",
        claim: "yes",
        gist: "You need to recollect your bags.",
      }),
    });
    const claims = errandClaims(errand, log);
    expect(claims.map(({ who, stance }) => [who, stance])).toEqual([
      ["IndiGo", "no"],
      ["Booking.com", "yes"],
    ]);
    const reconciled = reconcileClaims(claims, errand.errand.question);
    expect(reconciled.kind).toBe("differ");
    if (reconciled.kind !== "differ") throw new Error("expected differ");
    expect(reconciled.governs?.claim.who).toBe("IndiGo");
    expect(reconciled.governs?.source).toMatch(/^https:\/\//u);
    const text =
      plainAnswerText({
        reconciled,
        question: single,
        zone: "Australia/Sydney",
        copy,
      }) ?? "";
    // Replaced (er-words, EH1): this asserted "IndiGo says no but Booking.com says yes", which named
    // both and carried neither's words. Each is now said by its own stance and its own gist.
    expect(text).toContain(
      'IndiGo says no: "Bags go through to Sydney", but Booking.com says yes: "You need to recollect your bags"'
    );
    expect(text).toContain("IndiGo's word is the one that counts");
    expect(sentencesOf(text).length).toBeLessThanOrEqual(3);
  });

  // Replaced (er-words, EH1): the two claims here had no gist, and the line named both by a stance
  // alone. A party named with no gist of its own now makes no plain answer (P2b above), so the
  // claims carry their gists, and the line says each.
  it("names nobody where no sourced row fits the question", () => {
    const errand = target({});
    const claims = errandClaims(
      {
        ...errand,
        errand: { ...errand.errand, question: "Is the lounge open at night?" },
      },
      state({
        a: reading({
          at: sent + 30 * hour,
          claim: "yes",
          gist: "The lounge is open all night.",
        }),
        b: reading({
          at: sent + 31 * hour,
          from: "support@booking.com",
          who: "Booking.com",
          claim: "no",
          gist: "The lounge closes at midnight.",
        }),
      })
    );
    const reconciled = reconcileClaims(claims, "Is the lounge open at night?");
    if (reconciled.kind !== "differ") throw new Error("expected differ");
    expect(reconciled.governs).toBeUndefined();
    const text =
      plainAnswerText({
        reconciled,
        question: "Is the lounge open at night?",
        zone: "UTC",
        copy,
      }) ?? "";
    expect(text).toContain(
      'IndiGo says yes: "The lounge is open all night", but Booking.com says no: "The lounge closes at midnight"'
    );
    expect(text).toContain("I can't tell whose word counts");
    expect(text).toContain(copy.errandNextWhich);
  });

  // Replaced (er-words, EH1): this asserted "IndiGo and Booking.com both say no", one stance for two
  // parties with no gist from either. Each is now named with its own stance and gist, then "so they
  // agree"; with no gist the agreement makes no plain answer (P1b above).
  it("says each by its own word when they agree, and nothing while no claim is definite", () => {
    const errand = asking(single);
    const agree = reconcileClaims(
      errandClaims(
        errand,
        state({
          a: reading({
            at: sent + 30 * hour,
            claim: "no",
            gist: "Bags go through to Sydney.",
          }),
          b: reading({
            at: sent + 31 * hour,
            from: "support@booking.com",
            who: "Booking.com",
            claim: "no",
            gist: "No need to collect them.",
          }),
        })
      ),
      single
    );
    expect(agree.kind).toBe("agree");
    expect(
      plainAnswerText({
        reconciled: agree,
        question: single,
        zone: "UTC",
        copy,
      })
    ).toContain(
      'IndiGo says no: "Bags go through to Sydney", and Booking.com says no: "No need to collect them", so they agree.'
    );
    expect(
      reconcileClaims(
        errandClaims(
          errand,
          state({ a: reading({ at: sent + 30 * hour, claim: "unclear" }) })
        ),
        question
      ).kind
    ).toBe("none");
  });
});

describe("the plain answer", () => {
  // Replaced (er-final, EK1): this asserted the third sentence said "that changes my earlier reading
  // from example.org". Whether the person saw the provisional reading cannot be proven (`toldAt` is
  // set when the send's tool returns), so the plain answer never compares a reply with it.
  it("is three sentences at most, with the next step and whose word and when, and never compares with a provisional reading", () => {
    const errand = asking(single);
    const reconciled = reconcileClaims(
      errandClaims(
        errand,
        state({
          a: reading({
            at: Date.parse("2026-11-25T07:00:00Z"),
            claim: "no",
            gist: "Bags go through to Sydney; follow the transfer signs.",
          }),
        })
      ),
      single
    );
    const text =
      plainAnswerText({
        reconciled,
        question: single,
        zone: "Asia/Kolkata",
        copy,
      }) ?? "";
    const sentences = sentencesOf(text);
    expect(sentences.length).toBeLessThanOrEqual(3);
    expect(text).toContain(
      'IndiGo says no: "Bags go through to Sydney; follow the transfer signs"'
    );
    expect(text).toContain("Tap Done to close it");
    expect(text).toContain("On IndiGo's word, 25 Nov.");
    expect(text).not.toContain("earlier reading");
    expect(text).not.toContain("example.org");
  });

  // Replaced (er-fix, the cold check): this asserted the close line `"<question>": IndiGo said no,
  // 25 Nov.` and that it held none of the reply's words. For the question in two parts that line
  // said "no" to self check-in, which the reply never answered. The line now always carries what
  // they said (the gist), with the stance only for a whole answer to a question that asks one thing.
  it("closes with one line that carries what they said, and the stance only where it holds", () => {
    const errand = target();
    const answered = state({
      a: reading({
        at: Date.parse("2026-11-25T07:00:00Z"),
        claim: "no",
        gist: "Bags go through to Sydney.",
      }),
    });
    const twoPart = reconcileClaims(errandClaims(errand, answered), question);
    expect(
      resolutionLine({
        reconciled: twoPart,
        question,
        zone: "Asia/Kolkata",
        copy,
      })
    ).toBe(`"${question}": IndiGo said: "Bags go through to Sydney", 25 Nov.`);
    const one = reconcileClaims(errandClaims(asking(single), answered), single);
    expect(
      resolutionLine({
        reconciled: one,
        question: single,
        zone: "Asia/Kolkata",
        copy,
      })
    ).toBe(`"${single}": IndiGo said no: "Bags go through to Sydney", 25 Nov.`);
    // A part answer to the one question: what they said, never its stance, and no whole answer.
    const part = errandClaims(
      asking(single),
      state({
        a: reading({
          at: Date.parse("2026-11-25T07:00:00Z"),
          kind: "partial",
          claim: "no",
          gist: "Bags go through to Sydney.",
        }),
      })
    );
    expect(part[0]?.full).toBe(false);
    expect(
      resolutionLine({
        reconciled: reconcileClaims(part, single),
        question: single,
        zone: "Asia/Kolkata",
        copy,
      })
    ).toBe(`"${single}": IndiGo said: "Bags go through to Sydney", 25 Nov.`);
    // Their question is cut to fit the row's 200 characters, never the gist.
    const long = `Could you tell me ${"whether the transfer at Delhi ".repeat(6)}works?`;
    const cut =
      resolutionLine({
        reconciled: reconcileClaims(errandClaims(asking(long), answered), long),
        question: long,
        zone: "Asia/Kolkata",
        copy,
      }) ?? "";
    expect(cut.length).toBeLessThanOrEqual(200);
    expect(cut).toContain('"Bags go through to Sydney", 25 Nov.');
    expect(cut).toContain("…");
    // Replaced (er-ship, EI4): this drafted the close-out from an address, a name and a time alone,
    // and asserted "IndiGo answered on 25 Nov" for the question in two parts. It now drafts from the
    // claim, so "answered" is said only for a whole answer to a question that asks one thing
    // (asserted below), and the two-part question's close-out says what IndiGo said.
    const [claim] = errandClaims(errand, answered);
    if (claim === undefined) throw new Error("expected IndiGo's claim");
    const draft = closeOutDraft({
      target: errand,
      claim,
      zone: "Asia/Kolkata",
      copy,
    });
    expect(draft?.to).toEqual(["support@booking.com"]);
    expect(draft?.words).toContain(
      'This is now sorted: IndiGo replied on 25 Nov: "Bags go through to Sydney", so nothing more is needed on this.'
    );
    expect(draft?.words).not.toContain("answered");
  });

  describe("the close-out never says 'answered' where they did not answer (er-ship, EI4)", () => {
    const at = Date.parse("2026-11-25T07:00:00Z");
    const draftFor = (asked: string, kind: ErrandReading["kind"]) => {
      const errand = asking(asked);
      const [claim] = errandClaims(
        errand,
        state({
          a: reading({
            at,
            kind,
            claim: "no",
            gist: "Bags go through to Sydney.",
          }),
        })
      );
      if (claim === undefined) throw new Error("expected IndiGo's claim");
      return closeOutDraft({
        target: errand,
        claim,
        zone: "Asia/Kolkata",
        copy,
      });
    };

    it("says 'answered' for a whole answer to a question that asks one thing", () => {
      expect(draftFor(single, "answer")?.words).toContain(
        "This is now sorted: IndiGo answered on 25 Nov, so nothing more is needed on this."
      );
    });

    it("says what they said for a part answer, and never 'answered'", () => {
      const words = draftFor(single, "partial")?.words ?? "";
      expect(words).toContain(
        'This is now sorted: IndiGo replied on 25 Nov: "Bags go through to Sydney"'
      );
      expect(words).not.toContain("answered");
    });

    it("says what they said for a whole reply to a question in parts, and never 'answered'", () => {
      expect(askedInParts(question)).toBe(true);
      const words = draftFor(question, "answer")?.words ?? "";
      expect(words).toContain(
        'This is now sorted: IndiGo replied on 25 Nov: "Bags go through to Sydney"'
      );
      expect(words).not.toContain("answered");
    });

    it("says only that they replied where no gist was written", () => {
      const errand = asking(single);
      const [claim] = errandClaims(
        errand,
        state({ a: reading({ at, kind: "partial", claim: "no" }) })
      );
      if (claim === undefined) throw new Error("expected IndiGo's claim");
      const words =
        closeOutDraft({ target: errand, claim, zone: "Asia/Kolkata", copy })
          ?.words ?? "";
      expect(words).toContain(
        "This is now sorted: IndiGo replied on 25 Nov, so nothing more is needed on this."
      );
      expect(words).not.toContain("answered");
    });
  });
});

// Replaced (esc, EX1 to EX3; the design review's): these held `escalationEarned`, which earned a step on
// two lapsed promises or a sure refusal, read only the chased party's readings it could credit and
// classify, and climbed by `climbed`, written at the draft. Every hole they closed one at a time is
// closed here by construction: one allowlist, one predicate, the steps whose mail went, a sourced
// window. The book below is config's own with a made-up window on every step, so these tests'
// counts stay their own; the draft's windows themselves are held in "the windows as the draft set
// them (esc-windows)" below, on config's own book.

/** A made-up window for these tests alone (EX3), five working days. */
const testWindow = {
  days: 5,
  count: "business",
  basis: "sourced",
  source: "https://windows.example/made-up-for-tests",
} as const;

/** Config's own book with every step given the made-up window. */
const windowed: typeof escalationBook = {
  ...escalationBook,
  ladders: escalationBook.ladders.map((ladder) => ({
    ...ladder,
    rungs: ladder.rungs.map((rung) => ({ ...rung, after: testWindow })),
  })),
};

/**
 * An automatic acknowledgement read whole as one (EX11): a receipt, with its reference and, where
 * given, its promise.
 */
function receipt(at: number, promisedBy?: number): ErrandReading {
  return reading({
    at,
    from: "noreply@goindigo.in",
    kind: "acknowledged",
    automatic: true,
    wholeAck: true,
    ref: "4821",
    promisedBy,
  });
}

/**
 * A watch as the proof reads it: its status, its target, its log with a read that went through at
 * `okAt`, and its market (India's, where a test names none).
 */
function watchOf(
  errand: ErrandWatchTarget,
  readings: Record<string, ErrandReading>,
  okAt: number,
  status: MonitorStatus = "active",
  market = "in"
) {
  return {
    status,
    market,
    target: errand,
    state: {
      reply: {
        since: sent,
        seen: [],
        errand: { readings, read: { okAt } },
      },
    },
  };
}

// Tuesday 24 November 2026: five working days on is Tuesday 1 December, a weekend in between.
const lapsed = Date.parse("2026-12-01T01:00:00Z");

describe("escalation on provable silence (esc, EX1)", () => {
  it("counts a reading as a receipt only where headers prove it automatic, the kind question is sure it is an acknowledgement, its whole text was read as one, and no name is claimed", () => {
    expect(isReceipt(receipt(sent + hour))).toBe(true);
    for (const not of [
      { ...receipt(sent + hour), automatic: false },
      { ...receipt(sent + hour), sure: false },
      { ...receipt(sent + hour), kind: "away" as const },
      { ...receipt(sent + hour), kind: "answer" as const },
      { ...receipt(sent + hour), proof: "claimed" as const },
      // The cold check's IndiGo update: read on its first words alone, its body never read (EX11).
      { ...receipt(sent + hour), wholeAck: undefined },
    ]) {
      expect(isReceipt(not)).toBe(false);
    }
  });

  // EX11: no read of a body where no step could ever rest on it.
  it("reads receipts whole only for an organisation whose ladder has a step with a sourced window", () => {
    expect(receiptsCanEscalate(target(), windowed, "in")).toBe(true);
    // Config's own book has IndiGo's windows now (esc-windows, ESW3): its receipts are read whole.
    expect(receiptsCanEscalate(target(), escalationBook, "in")).toBe(true);
    expect(
      receiptsCanEscalate(
        target({ from: "lettings@harbourhomes.example" }),
        windowed,
        "in"
      )
    ).toBe(false);
    // Booking.com's ladder is portals alone: still a ladder, read whole once one has a window.
    expect(
      receiptsCanEscalate(
        target({ from: "support@booking.com" }),
        windowed,
        "in"
      )
    ).toBe(true);
    // IndiGo has no row for Australia: an Australian's IndiGo errand reads nothing whole (ESW4).
    expect(receiptsCanEscalate(target(), escalationBook, "au")).toBe(false);
  });

  // The cold check of esc, B-chaser: a chaser they send through us joins asking nothing (AE146),
  // so the window still counts from the first send, and no line may say that is when they last
  // wrote.
  it("names the email the window counts from, never 'since you last wrote', after a chaser they sent", () => {
    const chaserAt = sent + 3 * 24 * hour;
    const chased = errandFollowUp(target(), {
      messageId: "<chaser@mail.gmail.com>",
      parties: [{ address: "customer.relations@goindigo.in", role: "to" }],
      subject: "Connection at Delhi",
      sentAt: chaserAt,
      asks: false,
    });
    const watch = watchOf(chased, { a: receipt(sent + hour) }, lapsed);
    const proof = escalationProof(watch, lapsed, windowed);
    expect(proof?.anchor).toBe(sent);
    if (proof === undefined) throw new Error("expected a proof");
    const text = escalationOfferText({
      proof,
      state: watch.state,
      zone: "Asia/Kolkata",
      copy,
    });
    expect(text).toBe(
      "I haven't seen an answer from IndiGo to your email of 24 Nov, only automatic replies. The next step is IndiGo's nodal officer: tap Escalate to see the mail first, and nothing goes without your yes."
    );
    expect(text).not.toMatch(/last wrote|since you/iu);
  });

  // The cold check of esc, B-receipts: the only receipt came to the first desk before the nodal
  // officer's mail, so none came to the email the appellate step counts from.
  it("says only automatic replies came only where one came after the email it counts from", () => {
    const nodalAt = lapsed + hour;
    const climbed = target({
      escalation: {
        sent: [
          { rung: "nodal_officer", at: nodalAt, digest: "aaaaaaaaaaaaaaaa" },
        ],
      },
    });
    const next = afterBusinessDaysFrom(nodalAt, 5);
    const before = watchOf(climbed, { a: receipt(sent + hour) }, next);
    const proof = escalationProof(before, next, windowed);
    expect(proof?.rung.id).toBe("appellate_authority");
    if (proof === undefined) throw new Error("expected a proof");
    expect(
      escalationOfferText({
        proof,
        state: before.state,
        zone: "Asia/Kolkata",
        copy,
      })
    ).toBe(
      "I haven't seen an answer from IndiGo to your email of 1 Dec. The next step is IndiGo's appellate authority: tap Escalate to see the mail first, and nothing goes without your yes."
    );
    // The nodal officer's desk acknowledging that mail: now one came to it.
    const after = watchOf(
      climbed,
      { a: receipt(sent + hour), b: receipt(nodalAt + 10 * minute) },
      next
    );
    expect(
      escalationOfferText({
        proof,
        state: after.state,
        zone: "Asia/Kolkata",
        copy,
      })
    ).toContain("to your email of 1 Dec, only automatic replies.");
  });

  // The cold check of esc, B-portal: a portal step's tap shows its link and the text to paste, and
  // a booking site's ladder is portals alone, so its every offer is one.
  it("offers a portal step by what its tap gives, its link and the text to paste, never a mail", () => {
    const booking = target({
      from: "support@booking.com",
      chase: { at: sent + 72 * hour, to: "support@booking.com", sentAt: sent },
      errand: {
        ours: ["<ours@mail.gmail.com>"],
        parties: [{ address: "support@booking.com", role: "to" }],
        subject: "Connection at Delhi",
        sentAt: sent,
        question: single,
      },
    });
    const watch = watchOf(booking, {}, lapsed);
    const proof = escalationProof(watch, lapsed, windowed);
    expect(proof?.rung.kind).toBe("portal");
    if (proof === undefined) throw new Error("expected a proof");
    const text = escalationOfferText({
      proof,
      state: watch.state,
      zone: "Asia/Kolkata",
      copy,
    });
    expect(text).toBe(
      "I haven't seen an answer from Booking.com to your email of 24 Nov. The next step is the National Consumer Helpline (1915): tap Escalate for its link and the text to paste in, and you fill in the form and submit it yourself there."
    );
    expect(text).not.toContain("mail first");
  });

  it("holds once the sourced window passed from their last send, with nothing but receipts and a read since, for the organisation's next step", () => {
    const proof = escalationProof(
      watchOf(target(), { a: receipt(sent + hour) }, lapsed),
      lapsed,
      windowed
    );
    expect(proof?.organisation.name).toBe("IndiGo");
    expect(proof?.rung.id).toBe("nodal_officer");
    expect(proof?.index).toBe(0);
    expect(proof?.anchor).toBe(sent);
    expect(proof?.lapsedAt).toBe(lapsed);
    // A log with nothing in it at all is silence too.
    expect(
      escalationProof(watchOf(target(), {}, lapsed), lapsed, windowed)?.rung.id
    ).toBe("nodal_officer");
  });

  // Replaced by esc-windows (ESW14): config's own book now has the draft's windows, so its first
  // step is offered after its own seven calendar days, and the rule that a step with no window is
  // never offered is held over the same book's steps that have none.
  it("never holds where a step has no window: config's own steps without one are never offered", () => {
    const booking = target({
      from: "support@booking.com",
      escalation: {
        sent: [
          {
            rung: "national_consumer_helpline",
            at: sent + hour,
            digest: "aaaaaaaaaaaaaaaa",
          },
        ],
      },
    });
    const later = lapsed + 300 * 24 * hour;
    expect(
      escalationProof(watchOf(booking, {}, later), later, escalationBook)
    ).toBeUndefined();
    expect(
      escalationProof(
        watchOf(target(), { a: receipt(sent + hour) }, sent + 7 * 24 * hour),
        sent + 7 * 24 * hour,
        escalationBook
      )?.rung.id
    ).toBe("nodal_officer");
  });

  // The property an outside review named: any log holding any reading that is not a receipt, whatever its
  // sender, proof, kind, sureness, claim, promise or time, and whether or not its whole text was
  // read as an acknowledgement (EX11), gives no proof. Every combination of each field's values is
  // read, beside receipts that hold on their own.
  it("gives no proof for any log holding any non-receipt reading, whoever it is from and whatever and whenever it is", () => {
    const froms = [
      "customer.relations@goindigo.in",
      "priya.s@goindigo.in",
      "noreply@goindigo.in",
      "support@booking.com",
      "desk@outsourced.example",
      "indigo.refunds@gmail.com",
      "mailer-daemon@googlemail.com",
    ];
    const proofs = ["thread", "references", "domain", "claimed"] as const;
    const kinds = [
      "acknowledged",
      "answer",
      "partial",
      "needs_you",
      "declined",
      "away",
      "bounce",
    ] as const;
    const claims = [
      undefined,
      "yes",
      "no",
      "depends",
      "unclear",
      "unsure",
    ] as const;
    const times = [sent - hour, sent + hour, lapsed - hour, lapsed];
    const base = { a: receipt(sent + hour, sent + 50 * hour) };
    expect(
      escalationProof(watchOf(target(), base, lapsed), lapsed, windowed)
    ).toBeDefined();
    let read = 0;
    const proved: string[] = [];
    for (const from of froms) {
      for (const proof of proofs) {
        for (const kind of kinds) {
          for (const sure of [true, false]) {
            for (const automatic of [true, false]) {
              for (const claim of claims) {
                for (const at of times) {
                  for (const wholeAck of [true, undefined] as const) {
                    const one = reading({
                      at,
                      from,
                      proof,
                      kind,
                      sure,
                      automatic,
                      wholeAck,
                      claim,
                      failed:
                        kind === "bounce"
                          ? "customer.relations@goindigo.in"
                          : undefined,
                      promisedBy:
                        kind === "acknowledged" ? sent + hour : undefined,
                    });
                    if (isReceipt(one)) continue;
                    read += 1;
                    if (
                      escalationProof(
                        watchOf(target(), { ...base, b: one }, lapsed),
                        lapsed,
                        windowed
                      ) !== undefined
                    ) {
                      proved.push(JSON.stringify(one));
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    // 37,632 combinations, of which 504 are receipts: every other one was read and none proved,
    // among them the 504 automatic, sure acknowledgements whose whole text was not read as one.
    expect(read).toBe(37_128);
    expect(proved).toEqual([]);
  });

  it("waits for the whole window, counted from their last asking send, and for any receipt's later promise", () => {
    const errand = target();
    const log = { a: receipt(sent + hour) };
    expect(
      escalationProof(watchOf(errand, log, lapsed), lapsed - 1, windowed)
    ).toBeUndefined();
    // A follow-up of theirs moves the errand's own send time: the window counts from it.
    const followed: ErrandWatchTarget = {
      ...errand,
      errand: { ...errand.errand, sentAt: sent + 48 * hour },
    };
    expect(
      escalationProof(watchOf(followed, log, lapsed), lapsed, windowed)
    ).toBeUndefined();
    expect(
      escalationProof(
        watchOf(followed, log, lapsed + 48 * hour),
        lapsed + 48 * hour,
        windowed
      )?.anchor
    ).toBe(sent + 48 * hour);
    // A receipt promising later than the window: the lapse is that promise.
    const later = lapsed + 3 * 24 * hour;
    expect(
      escalationProof(
        watchOf(errand, { a: receipt(sent + hour, later) }, lapsed),
        lapsed,
        windowed
      )
    ).toBeUndefined();
    expect(
      escalationProof(
        watchOf(errand, { a: receipt(sent + hour, later) }, later),
        later,
        windowed
      )?.lapsedAt
    ).toBe(later);
  });

  it("needs a read that went through after the window ended, and none while reads are failing", () => {
    const errand = target();
    const log = { a: receipt(sent + hour) };
    // The last good read was before the window ended: a stale look proves nothing (an outside review's new one).
    expect(
      escalationProof(watchOf(errand, log, lapsed - hour), lapsed, windowed)
    ).toBeUndefined();
    // A read that failed after the last good one: parked, and nothing holds.
    const parked = watchOf(errand, log, lapsed);
    const failing = {
      ...parked,
      state: {
        reply: {
          since: sent,
          seen: [],
          errand: {
            readings: log,
            read: { okAt: lapsed, failedAt: lapsed + minute },
          },
        },
      },
    };
    expect(
      escalationProof(failing, lapsed + 2 * minute, windowed)
    ).toBeUndefined();
  });

  it("holds only for an active watch, a record that reads, and a log under its cap", () => {
    const errand = target();
    const log = { a: receipt(sent + hour) };
    for (const status of ["paused", "stopped", "done", "expired"] as const) {
      expect(
        escalationProof(watchOf(errand, log, lapsed, status), lapsed, windowed)
      ).toBeUndefined();
    }
    const unreadable = target({
      escalation: { sent: [], unreadable: true },
    });
    expect(
      escalationProof(watchOf(unreadable, log, lapsed), lapsed, windowed)
    ).toBeUndefined();
    // A log at its cap may have let a repeat with a promise go: it earns nothing.
    const full = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [
        `r${String(index)}`,
        receipt(sent + hour + index * minute),
      ])
    );
    expect(
      escalationProof(watchOf(errand, full, lapsed), lapsed, windowed)
    ).toBeUndefined();
  });

  it("takes the organisation from the errand's own first party by its own domain, never the chaser's desk or a name", () => {
    const landlord = target({
      from: "lettings@harbourhomes.example",
      chase: {
        at: sent + 72 * hour,
        to: "lettings@harbourhomes.example",
        sentAt: sent,
      },
      errand: {
        ours: ["<ours@mail.gmail.com>"],
        parties: [{ address: "lettings@harbourhomes.example", role: "to" }],
        sentAt: sent,
      },
    });
    expect(
      escalationProof(watchOf(landlord, {}, lapsed), lapsed, windowed)
    ).toBeUndefined();
    // The chaser chasing another desk changes nothing: the errand is IndiGo's.
    const chasingElsewhere = target({
      chase: { at: sent + 72 * hour, to: "support@booking.com", sentAt: sent },
    });
    expect(
      escalationProof(watchOf(chasingElsewhere, {}, lapsed), lapsed, windowed)
        ?.organisation.name
    ).toBe("IndiGo");
  });

  it("climbs only by the steps whose mail went, each next step after its own window since the step before it", () => {
    const nodalAt = lapsed + hour;
    const climbed = target({
      escalation: {
        sent: [
          { rung: "nodal_officer", at: nodalAt, digest: "aaaaaaaaaaaaaaaa" },
        ],
      },
    });
    // An hour after the nodal officer's mail, nothing (the old appellate-in-an-hour test's shape).
    expect(
      escalationProof(
        watchOf(climbed, {}, nodalAt + hour),
        nodalAt + hour,
        windowed
      )
    ).toBeUndefined();
    const next = afterBusinessDaysFrom(nodalAt, 5);
    const proof = escalationProof(watchOf(climbed, {}, next), next, windowed);
    expect(proof?.rung.id).toBe("appellate_authority");
    expect(proof?.index).toBe(1);
    expect(proof?.anchor).toBe(nodalAt);
    // Both mail steps went: the portal is next, and since a portal step stores nothing it stays
    // next (EX2); past the ladder's end, nothing.
    const both = target({
      escalation: {
        sent: [
          { rung: "nodal_officer", at: nodalAt, digest: "aaaaaaaaaaaaaaaa" },
          {
            rung: "appellate_authority",
            at: next,
            digest: "bbbbbbbbbbbbbbbb",
          },
        ],
      },
    });
    const portalAt = afterBusinessDaysFrom(next, 5);
    expect(
      escalationProof(watchOf(both, {}, portalAt), portalAt, windowed)?.rung.id
    ).toBe("airsewa");
    // What went is not the ladder's own first steps in order: no place, no proof.
    const skipped = target({
      escalation: {
        sent: [
          {
            rung: "appellate_authority",
            at: nodalAt,
            digest: "aaaaaaaaaaaaaaaa",
          },
        ],
      },
    });
    expect(
      escalationProof(watchOf(skipped, {}, next), next, windowed)
    ).toBeUndefined();
    expect(
      rungAfter({ sector: "airline", market: "in", rungs: [] }, [])
    ).toBeUndefined();
  });

  it("binds a draft to its step and window: another anchor or step is another escalation", () => {
    const proof = escalationProof(
      watchOf(target(), {}, lapsed),
      lapsed,
      windowed
    );
    expect(sameEscalation(proof, { rung: "nodal_officer", anchor: sent })).toBe(
      true
    );
    expect(
      sameEscalation(proof, { rung: "nodal_officer", anchor: sent + 1 })
    ).toBe(false);
    expect(
      sameEscalation(proof, { rung: "appellate_authority", anchor: sent })
    ).toBe(false);
    expect(
      sameEscalation(undefined, { rung: "nodal_officer", anchor: sent })
    ).toBe(false);
  });

  it("drafts words citing the first mail, the reference, the latest promise and each step that went, and never says a law was met or breached", () => {
    const nodalAt = Date.parse("2026-12-01T05:00:00Z");
    const errand = target({
      escalation: {
        sent: [
          { rung: "nodal_officer", at: nodalAt, digest: "aaaaaaaaaaaaaaaa" },
        ],
      },
    });
    const log = {
      a: receipt(sent + hour, Date.parse("2026-11-26T12:30:00Z")),
    };
    const at = afterBusinessDaysFrom(nodalAt, 5);
    const watch = watchOf(errand, log, at);
    const proof = escalationProof(watch, at, windowed);
    if (proof === undefined) throw new Error("expected a proof");
    const words = escalationWords({
      target: errand,
      state: watch.state,
      proof,
      zone: "Asia/Kolkata",
      copy,
    });
    expect(words).toContain("I wrote to IndiGo on 24 November 2026");
    expect(words).toContain("(your reference 4821)");
    expect(words).toContain("The answer was promised by 26 November 2026");
    expect(words).toContain(
      "I raised it with IndiGo's nodal officer on 1 December 2026."
    );
    expect(words).toContain("I have not had an answer to it.");
    expect(words).toContain("DGCA's Civil Aviation Requirements");
    expect(words).toContain(question);
    expect(words).not.toMatch(
      /\b(?:breach|violat|unlawful|illegal|non-?complian|complies|compliant|in compliance)/iu
    );
  });

  it("offers the step in code's words, saying receipts came only where any did", () => {
    const withReceipt = watchOf(target(), { a: receipt(sent + hour) }, lapsed);
    const proof = escalationProof(withReceipt, lapsed, windowed);
    if (proof === undefined) throw new Error("expected a proof");
    expect(
      escalationOfferText({
        proof,
        state: withReceipt.state,
        zone: "Asia/Kolkata",
        copy,
      })
    ).toBe(
      "I haven't seen an answer from IndiGo to your email of 24 Nov, only automatic replies. The next step is IndiGo's nodal officer: tap Escalate to see the mail first, and nothing goes without your yes."
    );
    const none = watchOf(target(), {}, lapsed);
    expect(
      escalationOfferText({
        proof,
        state: none.state,
        zone: "Asia/Kolkata",
        copy,
      })
    ).not.toContain("automatic replies");
  });
});

describe("an escalation's address", () => {
  const indigo = escalationBook.organisations.find(({ id }) => id === "indigo");
  if (indigo === undefined) throw new Error("expected IndiGo's row");

  it("is the one on the organisation's own domain nearest the step's word on its own page", () => {
    const page =
      "Customer care: customer.experience@goindigo.in. Nodal Officer: Isha Gandhi, nodalofficer@goindigo.in. Appellate Authority: appellateauthority@goindigo.in. Press: media@pr-agency.example";
    expect(
      addressOnOwnPage({ text: page, organisation: indigo, near: ["nodal"] })
    ).toBe("nodalofficer@goindigo.in");
    expect(
      addressOnOwnPage({
        text: page,
        organisation: indigo,
        near: ["appellate"],
      })
    ).toBe("appellateauthority@goindigo.in");
  });

  it("is never an address on another domain, however near the word", () => {
    expect(
      addressOnOwnPage({
        text: "Nodal officer: nodal.officer@goindigo-help.example or indigo.nodal@gmail.com",
        organisation: indigo,
        near: ["nodal"],
      })
    ).toBeUndefined();
  });
});

describe("each party by its own gist (er-words, EH1; the cold check's P1, P1b, P2, P2b)", () => {
  const indigoNo = reading({
    at: sent + 30 * hour,
    claim: "no",
    gist: "Bags go through to Sydney.",
  });
  const bookingSays = (claim: "yes" | "no", gist?: string) =>
    reading({
      at: sent + 31 * hour,
      from: "support@booking.com",
      who: "Booking.com",
      claim,
      gist,
    });
  const plain = (log: MonitorState, asked: string) =>
    plainAnswerText({
      reconciled: reconcileClaims(errandClaims(asking(asked), log), asked),
      question: asked,
      zone: "UTC",
      copy,
    });

  it("P1: two that agree are each named with their own gist, then one short word on agreement", () => {
    const text =
      plain(
        state({
          a: indigoNo,
          b: bookingSays("no", "You won't need to collect them in Delhi."),
        }),
        single
      ) ?? "";
    expect(text).toContain(
      'IndiGo says no: "Bags go through to Sydney", and Booking.com says no: "You won\'t need to collect them in Delhi", so they agree.'
    );
    expect(text).not.toContain("both say");
    expect(sentencesOf(text).length).toBeLessThanOrEqual(3);
  });

  it("P1b: a party named with no gist of its own makes no plain answer, so its reply is told by its own line", () => {
    expect(plain(state({ a: indigoNo, b: bookingSays("no") }), single)).toBe(
      undefined
    );
    expect(
      plain(
        state({
          a: reading({ at: sent + 30 * hour, claim: "no" }),
          b: bookingSays("no", "You won't need to collect them in Delhi."),
        }),
        single
      )
    ).toBeUndefined();
    // One party's word with no gist of its own is no plain answer either.
    expect(
      plain(
        state({ a: reading({ at: sent + 30 * hour, claim: "no" }) }),
        single
      )
    ).toBeUndefined();
  });

  it("P1b: only the claims a plain answer names count as told by it", () => {
    const third = reading({
      at: sent + 32 * hour,
      from: "help@makemytrip.com",
      who: "MakeMyTrip",
      claim: "no",
      gist: "No need to collect bags.",
    });
    const errand = asking(single);
    const three: ErrandWatchTarget = {
      ...errand,
      errand: {
        ...errand.errand,
        parties: [
          ...errand.errand.parties,
          { address: "help@makemytrip.com", role: "cc" },
        ],
      },
    };
    const reconciled = reconcileClaims(
      errandClaims(
        three,
        state({
          a: indigoNo,
          b: bookingSays("no", "You won't need to collect them in Delhi."),
          c: third,
        })
      ),
      single
    );
    expect(reconciled.kind).toBe("agree");
    expect(plainAnswerNames(reconciled)).toEqual(["a", "b"]);
  });

  it("P2: two that differ are each named with their own stance and gist, and whose word counts", () => {
    const text =
      plain(
        state({
          a: indigoNo,
          b: bookingSays("yes", "You need to recollect your bags."),
        }),
        single
      ) ?? "";
    expect(text).toContain(
      'IndiGo says no: "Bags go through to Sydney", but Booking.com says yes: "You need to recollect your bags"; IndiGo\'s word is the one that counts'
    );
    expect(sentencesOf(text).length).toBeLessThanOrEqual(3);
  });

  it("P2b: two that differ with no sourced row are each named with their own gist, and nobody's word counts", () => {
    const lounge = "Is the lounge open at night?";
    const text =
      plain(
        state({
          a: reading({
            at: sent + 30 * hour,
            claim: "yes",
            gist: "The lounge is open all night.",
          }),
          b: reading({
            at: sent + 31 * hour,
            from: "support@booking.com",
            who: "Booking.com",
            claim: "no",
            gist: "The lounge closes at midnight.",
          }),
        }),
        lounge
      ) ?? "";
    expect(text).toContain(
      'IndiGo says yes: "The lounge is open all night", but Booking.com says no: "The lounge closes at midnight", and I can\'t tell whose word counts here.'
    );
    expect(text).toContain(copy.errandNextWhich);
    // Neither without its gist.
    expect(
      plain(
        state({
          a: reading({ at: sent + 30 * hour, claim: "yes" }),
          b: reading({
            at: sent + 31 * hour,
            from: "support@booking.com",
            who: "Booking.com",
            claim: "no",
            gist: "The lounge closes at midnight.",
          }),
        }),
        lounge
      )
    ).toBeUndefined();
  });
});

// Replaced (esc, EX1): EH3's special case for a claimed name is gone with the rest of the filters.
// A mail claiming a party's name is no receipt, so it stops the step like any other reply, even one
// that claims to be automatic, and a refusal never earned anything to stop.
describe("escalation stops at a mail claiming a party's name (er-words, EH3; esc, EX1)", () => {
  const claimed = (at: number, automatic = false) =>
    reading({
      at,
      from: "indigo.refunds@gmail.com",
      who: "IndiGo",
      proof: "claimed",
      kind: automatic ? "acknowledged" : "needs_you",
      automatic,
    });

  it("gives no proof once a mail claiming their name is in the log, at any time, automatic or not", () => {
    const errand = target();
    const silent = { a: receipt(sent + hour) };
    expect(
      escalationProof(watchOf(errand, silent, lapsed), lapsed, windowed)
    ).toBeDefined();
    for (const at of [sent + hour, lapsed - hour]) {
      for (const automatic of [false, true]) {
        expect(
          escalationProof(
            watchOf(errand, { ...silent, c: claimed(at, automatic) }, lapsed),
            lapsed,
            windowed
          )
        ).toBeUndefined();
      }
    }
  });

  it("is never earned by a sure refusal, the trigger the old rule had (EG1's)", () => {
    const declined = reading({
      at: sent + 30 * hour,
      kind: "declined",
      claim: "unclear",
    });
    expect(
      escalationProof(
        watchOf(target(), { a: declined }, lapsed),
        lapsed,
        windowed
      )
    ).toBeUndefined();
  });
});

describe("an escalation with no stored question (er-words, EH4; the cold check's P10)", () => {
  // The step is earned by its window in silence now (esc, EX1), where it was earned by a refusal;
  // the words' assertions are as before, less the portal subject the words no longer carry.
  it("says what it was about and never presents the subject as their question", () => {
    const asked = target();
    const { question: _question, ...bare } = asked.errand;
    const errand: ErrandWatchTarget = { ...asked, errand: bare };
    const watch = watchOf(errand, { a: receipt(sent + hour) }, lapsed);
    const proof = escalationProof(watch, lapsed, windowed);
    if (proof === undefined) throw new Error("expected a proof");
    const drafted = (on: ErrandWatchTarget) =>
      escalationWords({
        target: on,
        state: watch.state,
        proof,
        zone: "Asia/Kolkata",
        copy,
      });
    const words = drafted(errand);
    expect(words).toContain(
      'I wrote to IndiGo on 24 November 2026 about "Connection at Delhi"'
    );
    expect(words).not.toMatch(/asking|my question|"Connection at Delhi\?"/u);
    // With no subject either: no question and no subject are made up.
    const { subject: _subject, ...noSubject } = bare;
    const plainer = drafted({ ...errand, errand: noSubject });
    expect(plainer).toContain("I wrote to IndiGo on 24 November 2026");
    expect(plainer).not.toMatch(/asking|my question|about "/u);
    // A stored question is still asked, as before.
    expect(drafted(target())).toContain(`asking: "${question}"`);
  });
});

// The windows as the draft of 2026-11-27 set them, on config's own book (esc-windows, ESW2 to
// ESW13): each failed on the build before this one, which had no window, no Australian row and
// counted working days on UTC's weekdays alone.

const day = 24 * hour;
const week = 7 * day;

/** An errand to one desk, asking one thing, sent at `at`. */
function errandTo(from: string, at = sent): ErrandWatchTarget {
  return target({
    from,
    chase: { at: at + 72 * hour, to: from, sentAt: at },
    errand: {
      ours: ["<ours@mail.gmail.com>"],
      parties: [{ address: from, role: "to" }],
      subject: "My booking",
      sentAt: at,
      question: single,
    },
  });
}

/** The same errand with these steps done, each at its time. */
function withSteps(
  errand: ErrandWatchTarget,
  steps: readonly (readonly [string, number])[]
): ErrandWatchTarget {
  return {
    ...errand,
    escalation: {
      sent: steps.map(([rung, at], index) => ({
        rung,
        at,
        digest: String(index).repeat(16),
      })),
    },
  };
}

/** The proof on config's own book at `now`, with a read that went through then, in `market`. */
function proofAt(
  errand: ErrandWatchTarget,
  now: number,
  market = "in",
  zone?: string
) {
  return escalationProof(
    watchOf(errand, {}, now, "active", market),
    now,
    escalationBook,
    zone
  );
}

describe("the windows as the draft set them (esc-windows)", () => {
  it("offers IndiGo's nodal officer, appellate authority and AirSewa each seven calendar days after the step before, never sooner (ESW3)", () => {
    const errand = target();
    expect(proofAt(errand, sent + week - 1)).toBeUndefined();
    const first = proofAt(errand, sent + week);
    expect(first?.rung.id).toBe("nodal_officer");
    expect(first?.lapsedAt).toBe(sent + week);
    const nodalAt = sent + week + hour;
    const second = withSteps(errand, [["nodal_officer", nodalAt]]);
    expect(proofAt(second, nodalAt + week - 1)).toBeUndefined();
    expect(proofAt(second, nodalAt + week)?.rung.id).toBe(
      "appellate_authority"
    );
    const appellateAt = nodalAt + week + hour;
    const third = withSteps(errand, [
      ["nodal_officer", nodalAt],
      ["appellate_authority", appellateAt],
    ]);
    expect(proofAt(third, appellateAt + week - 1)).toBeUndefined();
    expect(proofAt(third, appellateAt + week)?.rung.id).toBe("airsewa");
  });

  it("offers Booking.com's National Consumer Helpline in India seven calendar days after their send, with no grievance officer step for Booking.com (ESW3, ESW5)", () => {
    const booking = errandTo("support@booking.com");
    expect(proofAt(booking, sent + week - 1)).toBeUndefined();
    const proof = proofAt(booking, sent + week);
    expect(proof?.organisation.id).toBe("booking_com");
    expect(proof?.rung.id).toBe("national_consumer_helpline");
    expect(proof?.ladder.rungs.map(({ id }) => id)).toEqual([
      "national_consumer_helpline",
      "e_jagriti",
    ]);
  });

  // Fix (a): an organisation by its domain and the errand's market.
  it("gives an Australian's Booking.com errand Australia's ladder, never India's (ESW4)", () => {
    const booking = errandTo("support@booking.com");
    // Tuesday 24 November 2026, noon in Melbourne: ten Victorian working days on is Tuesday 8
    // December, noon there (no Victorian holiday falls between).
    const tenDays = Date.parse("2026-12-08T01:00:00Z");
    expect(
      proofAt(booking, sent + week, "au", "Australia/Melbourne")
    ).toBeUndefined();
    expect(
      proofAt(booking, tenDays - 1, "au", "Australia/Melbourne")
    ).toBeUndefined();
    const proof = proofAt(booking, tenDays, "au", "Australia/Melbourne");
    expect(proof?.organisation.id).toBe("booking_com_au");
    expect(proof?.rung.id).toBe("consumer_agency");
    expect(proof?.ladder.rungs.map(({ id }) => id)).toEqual([
      "consumer_agency",
      "tribunal",
    ]);
    if (proof === undefined) throw new Error("expected a proof");
    const offered = escalationOfferText({
      proof,
      state: watchOf(booking, {}, tenDays, "active", "au").state,
      zone: "Australia/Melbourne",
      copy,
    });
    expect(offered).toContain("The next step is Consumer Affairs Victoria");
    expect(offered).not.toContain("Helpline");
    // India's errand of the same desk climbs India's.
    expect(proofAt(booking, sent + week, "in")?.rung.id).toBe(
      "national_consumer_helpline"
    );
    // Whose word counts rests on what a party is, which no market changes: Booking.com is a booking
    // site on an Australian's errand too.
    const [claim] = claimsIn(
      booking,
      state({
        a: reading({
          at: sent + hour,
          from: "support@booking.com",
          who: "Booking.com",
          claim: "yes",
          gist: "it is fine",
        }),
      }),
      escalationBook
    );
    expect(claim?.sector).toBe("booking_site");
    // IndiGo has no Australian row: an Australian's IndiGo errand climbs nothing.
    expect(proofAt(target(), sent + 400 * day, "au")).toBeUndefined();
  });

  // Fix (c): the person's own working days, not UTC's weekdays.
  it("counts business days in the person's own zone, never UTC's (ESW9)", () => {
    // Monday 1 February 2027, 9 am in Sydney, is Sunday 22:00 UTC.
    const at = Date.parse("2027-01-31T22:00:00Z");
    const expedia = errandTo("support@expedia.com.au", at);
    // UTC's weekdays would end ten working days on Saturday 13 February, 9 am in Sydney.
    const utcEnd = Date.parse("2027-02-12T22:00:00Z");
    const localEnd = Date.parse("2027-02-14T22:00:00Z");
    expect(afterBusinessDays(at, 10, { weekend: [0, 6] })).toBe(utcEnd);
    expect(proofAt(expedia, utcEnd, "au", "Australia/Sydney")).toBeUndefined();
    expect(
      proofAt(expedia, localEnd - 1, "au", "Australia/Sydney")
    ).toBeUndefined();
    expect(proofAt(expedia, localEnd, "au", "Australia/Sydney")?.rung.id).toBe(
      "consumer_agency"
    );
    // Where their zone is not known, every zone Australia spans counts, the latest end kept.
    expect(proofAt(expedia, localEnd - 1, "au")).toBeUndefined();
    expect(proofAt(expedia, localEnd, "au")?.lapsedAt).toBe(localEnd);
  });

  it("skips the market's public holidays, and the person's state's where their own zone tells it (ESW10, ESW11)", () => {
    // Wednesday 23 December 2026, 9 am in Sydney: fifteen working days on, past Christmas Day, the
    // Boxing Day holiday on Monday 28 December and New Year's Day, is Monday 18 January.
    const at = Date.parse("2026-12-22T22:00:00Z");
    const qantas = errandTo("customercare@qantas.com.au", at);
    const end = Date.parse("2027-01-17T22:00:00Z");
    expect(proofAt(qantas, end - 1, "au", "Australia/Sydney")).toBeUndefined();
    const proof = proofAt(qantas, end, "au", "Australia/Sydney");
    expect(proof?.organisation.id).toBe("qantas");
    expect(proof?.rung.id).toBe("airline_customer_advocate");
    // Victoria keeps the King's Birthday on Monday 14 June 2027; Queensland keeps it in October.
    // From Monday 7 June, 9 am, ten working days end on Tuesday 22 June in Melbourne, and on Monday
    // 21 June in Brisbane. Sydney's zone is New South Wales's and the ACT's, and both keep it on 14
    // June, so there, and wherever their zone tells nothing, the latest state's end stands: Tuesday
    // (esc-windows' cold check, ESW15; this test held Monday for Sydney's zone, a day early).
    const june = Date.parse("2027-06-06T23:00:00Z");
    const expedia = errandTo("support@expedia.com.au", june);
    const melbourne = Date.parse("2027-06-21T23:00:00Z");
    const elsewhere = Date.parse("2027-06-20T23:00:00Z");
    for (const zone of ["Australia/Melbourne", "Australia/Sydney", undefined]) {
      expect(proofAt(expedia, elsewhere, "au", zone)).toBeUndefined();
      expect(proofAt(expedia, melbourne - 1, "au", zone)).toBeUndefined();
      expect(proofAt(expedia, melbourne, "au", zone)?.rung.id).toBe(
        "consumer_agency"
      );
    }
    expect(
      proofAt(expedia, elsewhere - 1, "au", "Australia/Brisbane")
    ).toBeUndefined();
    expect(
      proofAt(expedia, elsewhere, "au", "Australia/Brisbane")?.rung.id
    ).toBe("consumer_agency");
  });

  it("offers ATIA for Webjet after twenty-one calendar days and the Airline Customer Advocate only for its own members (ESW5)", () => {
    const webjet = errandTo("support@webjet.com.au");
    expect(proofAt(webjet, sent + 21 * day - 1, "au")).toBeUndefined();
    expect(proofAt(webjet, sent + 21 * day, "au")?.rung.id).toBe("atia");
    expect(
      proofAt(webjet, sent + 21 * day, "au")?.ladder.rungs.map(({ id }) => id)
    ).toEqual(["atia", "consumer_agency", "tribunal"]);
    // A booking site outside ATIA never gets the ATIA step, and Jetstar gets the ACA.
    expect(
      proofAt(
        errandTo("support@expedia.com.au"),
        sent + 60 * day,
        "au"
      )?.ladder.rungs.map(({ id }) => id)
    ).toEqual(["consumer_agency", "tribunal"]);
    expect(
      proofAt(errandTo("help@jetstar.com"), sent + 60 * day, "au")?.rung.id
    ).toBe("airline_customer_advocate");
  });

  // Fix (b): a portal step completes on their own word.
  it("lets the next step's window run from the moment they lodged a portal step, never before (ESW6)", () => {
    // A copy of config's book in which e-Jagriti, the step after the Helpline, has a made-up window
    // and is offered: only so the window after a portal can be seen to run.
    const book: typeof escalationBook = {
      ...escalationBook,
      ladders: escalationBook.ladders.map((ladder) => ({
        ...ladder,
        rungs: ladder.rungs.map((rung) =>
          rung.id === "e_jagriti" && rung.kind === "portal"
            ? { ...rung, choice: undefined, after: testWindow }
            : rung
        ),
      })),
    };
    const booking = errandTo("support@booking.com");
    const proof = (errand: ErrandWatchTarget, now: number) =>
      escalationProof(watchOf(errand, {}, now), now, book);
    // Shown is not lodged: with nothing kept, the Helpline stays next however long it waits.
    expect(proof(booking, sent + 90 * day)?.rung.id).toBe(
      "national_consumer_helpline"
    );
    const lodgedAt = sent + week + day;
    const lodged = withSteps(booking, [
      ["national_consumer_helpline", lodgedAt],
    ]);
    const next = afterBusinessDaysFrom(lodgedAt, 5);
    expect(proof(lodged, next - 1)).toBeUndefined();
    expect(proof(lodged, next)?.rung.id).toBe("e_jagriti");
    expect(proof(lodged, next)?.anchor).toBe(lodgedAt);
  });

  it("never offers e-Jagriti or a tribunal, whatever the time and the silence: each is the person's choice once the step before is done (ESW7)", () => {
    for (const organisation of escalationBook.organisations) {
      const from = `desk@${organisation.domains[0] ?? ""}`;
      for (const book of [escalationBook, windowed]) {
        const errand = errandTo(from);
        const watch = watchOf(errand, {}, sent, "active", organisation.market);
        const own = escalationPlace(watch, book)?.ladder;
        if (own === undefined) continue;
        own.rungs.forEach((rung, index) => {
          if (rung.kind !== "portal" || rung.choice !== true) return;
          const done = withSteps(
            errand,
            own.rungs
              .slice(0, index)
              .map(({ id }, step) => [id, sent + (step + 1) * hour] as const)
          );
          const placed = escalationPlace(
            watchOf(done, {}, sent, "active", organisation.market),
            book
          );
          expect(placed?.rung.id).toBe(rung.id);
          for (const later of [day, 30 * day, 365 * day]) {
            expect(
              escalationProof(
                watchOf(done, {}, sent + later, "active", organisation.market),
                sent + later,
                book
              )
            ).toBeUndefined();
          }
        });
      }
    }
  });

  // The founder, 2026-11-27: no AI opener, and the approved closing line.
  it("closes an escalation's words with their own line, and never opens them with an AI introduction (ESW12)", () => {
    const proof = proofAt(target(), sent + week);
    if (proof === undefined) throw new Error("expected a proof");
    const closing =
      "I wrote this with help from an AI assistant and checked it before sending.";
    for (const errand of [
      target(),
      { ...target(), errand: { ...target().errand, question: undefined } },
    ]) {
      const words = escalationWords({
        target: errand,
        state: watchOf(errand, {}, sent + week).state,
        proof,
        zone: "Asia/Kolkata",
        copy,
      });
      expect(words.startsWith("Hello,\n\nI wrote to IndiGo")).toBe(true);
      expect(words.endsWith(`${closing}\n\nKind regards`)).toBe(true);
      expect(words).not.toMatch(/AI assistant for|I'm an AI/iu);
    }
  });

  it("names a portal step by the person's own state's page where their zone tells it, and by the national page where it does not (ESW8, ESW11)", () => {
    const at = Date.parse("2027-01-31T22:00:00Z");
    const expedia = errandTo("support@expedia.com.au", at);
    const end = Date.parse("2027-02-14T22:00:00Z");
    const said = (zone: string) => {
      const proof = proofAt(expedia, end + day, "au", zone);
      if (proof === undefined) throw new Error("expected a proof");
      return escalationOfferText({
        proof,
        state: watchOf(expedia, {}, end + day, "active", "au").state,
        zone,
        copy,
      });
    };
    expect(said("Australia/Perth")).toContain(
      "The next step is WA Consumer Protection"
    );
    expect(said("Australia/Sydney")).toContain(
      "The next step is your state or territory's consumer protection agency"
    );
  });
});

// The cold check of esc-windows (ESW15 to ESW18): a window is never offered before it has passed
// wherever the person could be, whenever the clocks change, and only while the holiday lists it
// counts over still hold its days. Each failed on the build the check read (3ea5be72).
describe("never early, wherever and whenever they are (esc-windows' cold check)", () => {
  // ESW15: the cold check's probe. Qantas's sourced fifteen business days, where no zone tells one state.
  it("offers Qantas's sourced window no sooner than the latest state's end where their zone tells no one state", () => {
    // Monday 31 May 2027, 9 am in Sydney. New South Wales and the ACT keep the King's Birthday on
    // Monday 14 June, so Qantas's fifteenth business day there ends on Tuesday 22 June, 9 am, never
    // on Monday 21 June.
    const at = Date.parse("2027-05-30T23:00:00Z");
    const qantas = errandTo("customercare@qantas.com.au", at);
    const monday = Date.parse("2027-06-20T23:00:00Z");
    const tuesday = Date.parse("2027-06-21T23:00:00Z");
    for (const zone of ["Australia/Sydney", undefined]) {
      expect(proofAt(qantas, monday, "au", zone)).toBeUndefined();
      expect(proofAt(qantas, tuesday - 1, "au", zone)).toBeUndefined();
      expect(proofAt(qantas, tuesday, "au", zone)?.rung.id).toBe(
        "airline_customer_advocate"
      );
    }
    // A zone one state alone keeps still reads that state's own: Queensland keeps it in October.
    expect(proofAt(qantas, monday, "au", "Australia/Brisbane")?.rung.id).toBe(
      "airline_customer_advocate"
    );
  });

  it("counts every state's own days where their zone is not known: the Melbourne Cup holds Expedia's ten working days a day longer", () => {
    // Monday 26 October 2026, 9 am in Sydney (UTC+11). Ten working days on is Monday 9 November in
    // every state but Victoria, whose Melbourne Cup on Tuesday 3 November makes it Tuesday 10
    // November: where they could be in Victoria, never before then.
    const at = Date.parse("2026-10-25T22:00:00Z");
    const expedia = errandTo("support@expedia.com.au", at);
    const elsewhere = Date.parse("2026-11-08T22:00:00Z");
    const victoria = Date.parse("2026-11-09T22:00:00Z");
    expect(
      proofAt(expedia, elsewhere, "au", "Australia/Brisbane")?.rung.id
    ).toBe("consumer_agency");
    expect(proofAt(expedia, elsewhere, "au")).toBeUndefined();
    expect(proofAt(expedia, victoria - 1, "au")).toBeUndefined();
    expect(proofAt(expedia, victoria, "au")?.rung.id).toBe("consumer_agency");
  });

  // ESW16: a day is a calendar day where they are.
  it("ends a business-day window at the same time of day where they are, across the night the clocks go forward", () => {
    // Saturday 3 October 2026, 23:30 in Melbourne (UTC+10): Expedia's ten working days end on
    // Friday 16 October at 23:30 there (UTC+11), never at 00:30 that morning.
    const at = Date.parse("2026-10-03T13:30:00Z");
    const expedia = errandTo("support@expedia.com.au", at);
    const end = Date.parse("2026-10-16T12:30:00Z");
    const melbourne = "Australia/Melbourne";
    expect(
      proofAt(expedia, Date.parse("2026-10-15T13:30:00Z"), "au", melbourne)
    ).toBeUndefined();
    expect(proofAt(expedia, end - 1, "au", melbourne)).toBeUndefined();
    expect(proofAt(expedia, end, "au", melbourne)?.lapsedAt).toBe(end);
  });

  it("counts ATIA's twenty-one calendar days as days where they are, across the night the clocks go back", () => {
    // Saturday 3 April 2027, 23:30 in Melbourne (UTC+11): twenty-one days on is Saturday 24 April,
    // 23:30 there (UTC+10), an hour more than twenty-one times 24 hours. Where their zone is not
    // known, the latest end of every zone stands, and Melbourne's is the latest.
    const at = Date.parse("2027-04-03T12:30:00Z");
    const webjet = errandTo("support@webjet.com.au", at);
    const end = Date.parse("2027-04-24T13:30:00Z");
    for (const zone of ["Australia/Melbourne", undefined]) {
      expect(proofAt(webjet, end - 1, "au", zone)).toBeUndefined();
      expect(proofAt(webjet, end, "au", zone)?.rung.id).toBe("atia");
    }
  });

  // ESW17: a count is only as good as the holiday lists it reads.
  it("never offers a window that would end past the holidays the book holds, or within a day of their end", () => {
    // Monday 13 December 2027, 9 am in Sydney: Qantas's fifteen business days would run into
    // January 2028, whose holidays the book does not hold yet, so no look offers the step.
    const late = Date.parse("2027-12-12T22:00:00Z");
    const after = errandTo("customercare@qantas.com.au", late);
    for (const days of [23, 30, 45, 60]) {
      for (const zone of ["Australia/Sydney", undefined]) {
        expect(proofAt(after, late + days * day, "au", zone)).toBeUndefined();
      }
    }
    // A week earlier it ends on Wednesday 29 December, 9 am, past Christmas and the two holidays
    // after it, inside the lists with a day to spare: offered then and not before.
    const early = errandTo(
      "customercare@qantas.com.au",
      Date.parse("2027-12-05T22:00:00Z")
    );
    const end = Date.parse("2027-12-28T22:00:00Z");
    expect(proofAt(early, end - 1, "au", "Australia/Sydney")).toBeUndefined();
    expect(proofAt(early, end, "au", "Australia/Sydney")?.rung.id).toBe(
      "airline_customer_advocate"
    );
    // India's lists are dates that fall every year, which never run out.
    const indigo = errandTo("customer.relations@goindigo.in", late);
    expect(proofAt(indigo, late + week, "in")?.rung.id).toBe("nodal_officer");
  });

  // ESW18: whose number each airline's window is, truly.
  it("labels each airline's Airline Customer Advocate window by whose number it is", () => {
    const windowOf = (from: string) =>
      proofAt(errandTo(from), sent + 60 * day, "au")?.rung.after;
    // Qantas's and Jetstar's own pages state 15 business days.
    expect(windowOf("customercare@qantas.com.au")).toEqual({
      days: 15,
      count: "business",
      basis: "sourced",
      source: "https://www.qantas.com/en-au/help/contact-us/complaints-process",
    });
    expect(windowOf("help@jetstar.com")).toEqual({
      days: 15,
      count: "business",
      basis: "sourced",
      source: "https://www.jetstar.com/au/en/help/complaints-and-compliments",
    });
    // Virgin's own plan states 10 "where possible", which sits inside 15: inferred for Virgin.
    const virgin = windowOf("guestrelations@virginaustralia.com");
    expect(virgin).toMatchObject({
      days: 15,
      count: "business",
      basis: "inferred",
      source:
        "https://www.virginaustralia.com/au/en/about-us/policies/legal/customer-service-plan/",
    });
    expect(virgin?.basis === "inferred" ? virgin.why : "").toMatch(
      /10 business days/u
    );
  });
});
