/**
 * An acknowledgement is not an answer (ae-r1): an errand watch places a reply on a party only on
 * positive proof, proves a bounce in code, reads the reference and the promise, and tells every
 * placed reply, its kind choosing only the line's words (ae-simplify, AE90 to AE93). Since the
 * core was rebuilt (core-build, AE120 to AE141) a look only adds readings to the watch's log, and
 * everything the watch says or decides is worked out from the person's sends and that log
 * (`errandStanding`): which replies are owed a line (one line a reply), who has answered which
 * question, the one automatic acknowledgement a party gets, the promise and the chase time. No
 * reading ends the watch, a proven bounce of its only party included (AE111), and an answer or a
 * bounce stops that party's chaser alone. The airline errand case, IndiGo's ticket system
 * acknowledging from `noreply@` in a new thread, is one line with the reference and the promise on
 * their clock, and the watch and the chaser go on; Booking.com's CC auto-reply is told once as its
 * own line and never takes IndiGo's (critic high 3). Over 210 reply cases in seven sectors, half
 * held out. Pure: the look here is the merge and the derivation the sweep runs, with every owed
 * line taken as told.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../../ports/llm";
import { readPromise } from "../../safety/when-promised";
import type { MailSeen } from "../check";
import {
  asksSomething,
  dmarcPassedFor,
  errandAwaited,
  errandChaseAnswered,
  errandChaseDue,
  errandFollowUp,
  errandKindOf,
  errandKindRead,
  errandLineHit,
  errandReadingsMost,
  errandReplyQuestionId,
  errandReplyQuestions,
  errandStanding,
  errandToAnswered,
  errandWholeKindRead,
  errandWholeReplyInput,
  errandWholeReplyMost,
  errandWholeReplyQuestionId,
  errandWholeReplyQuestions,
  machineMade,
  mergeErrandLook,
  placeErrandReply,
  promisedChaseAt,
  provenAutomatic,
  provenBounce,
  readingOf,
  referenceIn,
  registrableDomain,
} from "../errand";
import type {
  ErrandLook,
  ErrandReading,
  ErrandTarget,
  KindedReply,
} from "../errand";
import {
  errandReadingsHardMost,
  monitorCopySchema,
  monitorStateSchema,
  monitorTargetSchema,
} from "../model";
import type { MonitorState, MonitorTarget } from "../model";
import { alertText } from "../words";
import {
  heldOutReplies,
  ourMessageId,
  sectors,
  threadOf,
  tunedReplies,
} from "./errand-replies";
import type { Sector, ReplyCase } from "./errand-replies";

const copy = monitorCopySchema.parse({});
const hour = 60 * 60_000;
const day = 24 * hour;
const sydney = "Australia/Sydney";
// Tuesday 24 November 2026, 10:00 UTC (21:00 in Sydney).
const sentAt = Date.parse("2026-11-24T10:00:00Z");

type Watch = Extract<MonitorTarget, { kind: "reply" }> & {
  readonly errand: ErrandTarget;
};

function watchOf(sector: Sector): Watch {
  const target = monitorTargetSchema.parse({
    kind: "reply",
    from: sector.to,
    threadId: threadOf(sector),
    mailbox: "google",
    chase: {
      at: sentAt + 3 * day,
      to: sector.to,
      subject: sector.ourSubject,
      inReplyTo: ourMessageId(sector),
      sentAt,
    },
    errand: {
      ours: [ourMessageId(sector)],
      parties: [
        { address: sector.to, role: "to" },
        ...(sector.cc === undefined
          ? []
          : [{ address: sector.cc, role: "cc" as const }]),
      ],
      subject: sector.ourSubject,
      sentAt,
    },
  });
  if (target.kind !== "reply" || target.errand === undefined) {
    throw new Error("Not an errand watch.");
  }
  return { ...target, errand: target.errand };
}

const fresh = (_target?: Watch): MonitorState => ({
  reply: { since: sentAt, seen: [] },
});

const sure = (value: string, probability = 0.92): readonly DecideAnswer[] => [
  { id: errandReplyQuestionId, value, probability },
];

/** The whole read's answer (esc, EX11), as the decision layer gives it. */
const whole = (value: string, probability = 0.93): readonly DecideAnswer[] => [
  { id: errandWholeReplyQuestionId, value, probability },
];

/** A choice question's option values, in order. */
function optionValues(question: DecideQuestion | undefined) {
  return question?.kind === "choice"
    ? question.options.map(({ value }) => value)
    : [];
}

/** The words a quick question's input holds, as a string, registered or not (PRG45). */
function inputText(messages: readonly LlmMessage[] | undefined) {
  const part = messages?.[0]?.content[0];
  return part?.type === "text" ? String(part.text) : "";
}

/** Message ids in a fixed order, to compare which were told. */
const byId = (one?: string, other?: string) =>
  (one ?? "").localeCompare(other ?? "");

/**
 * One look, as the sweep runs it on the row: the replies' readings merged onto the log (each kept
 * by its mail's id here, as the sweep keeps it by its line's key), the owed lines worked out and
 * each taken as told, the quiet ones the notify gate keeps to the case card taken as shown there
 * (er-r4, EC2), and the standing after. `told` is the mail ids whose line went, in order;
 * `quietly` the ones the card showed, with no message of their own.
 */
function look(
  target: Watch,
  state: MonitorState,
  replies: readonly KindedReply[],
  now: number,
  extra: Partial<ErrandLook> = {}
) {
  const readings: Record<string, ErrandReading> = Object.fromEntries(
    replies.map((reply) => [
      reply.message.id,
      readingOf({ reply, ours: target.errand.ours, now }),
    ])
  );
  const merged = mergeErrandLook(
    state,
    {
      readings,
      seen: replies.map(({ message }) => message.id),
      now,
      ...extra,
    },
    target
  );
  const before = errandStanding(target, merged);
  const lines = before.owed.map((owed) => ({
    id: owed.key,
    hit: errandLineHit(owed, before),
  }));
  const quiet = before.unshown.map((owed) => ({
    id: owed.key,
    hit: errandLineHit(owed, before),
  }));
  const after = mergeErrandLook(
    merged,
    {
      told: Object.fromEntries(lines.map(({ id }) => [id, now])),
      shown: Object.fromEntries(quiet.map(({ id }) => [id, now])),
      now,
    },
    target
  );
  const standing = errandStanding(target, after);
  return {
    told: lines.map(({ id }) => id),
    lines,
    quietly: quiet.map(({ id }) => id),
    quiet,
    state: after,
    standing,
    chaseDue: errandChaseDue(target, after, standing, now),
  };
}

/** The errand line of a look's first told reply, or with `quiet`, of its first quiet one. */
function firstErrand(looked: ReturnType<typeof look>, quiet = false) {
  const hit = (quiet ? looked.quiet : looked.lines)[0]?.hit;
  if (hit?.kind !== "reply" || hit.errand === undefined) {
    throw new Error("Nothing told.");
  }
  return { hit, errand: hit.errand };
}

/** A placed item kinded as a person reads it, with what code reads off it. */
function kinded(item: ReplyCase, target: Watch): KindedReply | undefined {
  const placed = placeErrandReply({
    target,
    parties: target.errand.parties,
    message: item.message,
  });
  if (!placed) return undefined;
  const bounced = provenBounce(placed, target.errand.parties);
  if (bounced) return { ...placed, party: bounced, kind: "bounce", sure: true };
  const read =
    item.expect.kind === "none" || item.expect.kind === "bounce"
      ? { kind: "answer" as const, sure: false }
      : errandKindRead(sure(item.expect.kind), 0.6);
  return {
    ...placed,
    ...read,
    ref: referenceIn({
      subject: item.message.subject,
      snippet: item.message.snippet,
      ourSubject: target.errand.subject,
    }),
    promisedBy:
      read.kind === "acknowledged"
        ? promisedChaseAt({
            text: `${item.message.subject ?? ""}\n${item.message.snippet ?? ""}`,
            receivedAt: item.message.receivedAt ?? sentAt,
            sender: item.message.from,
            zone: sydney,
            marginHours: 2,
            capBusinessDays: 10,
          })
        : undefined,
  };
}

/** What code alone gets right over a half: placement, proof, bounce, reference and promise. */
function misses(cases: readonly ReplyCase[]) {
  const wrong: string[] = [];
  for (const item of cases) {
    const target = watchOf(item.sector);
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message: item.message,
    });
    if ((placed !== undefined) !== item.expect.placed) {
      wrong.push(`${item.id}: placed ${String(placed !== undefined)}`);
      continue;
    }
    if (!placed) continue;
    if (item.expect.proof !== undefined && placed.proof !== item.expect.proof) {
      wrong.push(`${item.id}: proof ${placed.proof}`);
    }
    const bounced = provenBounce(placed, target.errand.parties) !== undefined;
    if (bounced !== (item.expect.bounce === true)) {
      wrong.push(`${item.id}: bounce ${String(bounced)}`);
    }
    const ref = referenceIn({
      subject: item.message.subject,
      snippet: item.message.snippet,
      ourSubject: target.errand.subject,
    });
    if (ref !== item.expect.ref) wrong.push(`${item.id}: ref ${String(ref)}`);
    const promise = readPromise(
      `${item.message.subject ?? ""}\n${item.message.snippet ?? ""}`
    );
    if (JSON.stringify(promise) !== JSON.stringify(item.expect.promise)) {
      wrong.push(`${item.id}: promise ${JSON.stringify(promise)}`);
    }
  }
  return wrong;
}

/** What each placed item does to a fresh watch, its kind read right. */
function consequences(cases: readonly ReplyCase[]) {
  const wrong: string[] = [];
  let acks = 0;
  let acksAsAnswers = 0;
  let owed = 0;
  let untold = 0;
  for (const item of cases) {
    const target = watchOf(item.sector);
    const reply = kinded(item, target);
    if (!reply) continue;
    const looked = look(target, fresh(target), [reply], sentAt + hour);
    const line = (looked.lines[0] ?? looked.quiet[0])?.hit;
    const how =
      line?.kind === "reply" && line.errand !== undefined
        ? line.errand.how
        : undefined;
    if (item.expect.kind === "acknowledged" || item.expect.kind === "away") {
      acks += 1;
      if (how !== undefined && how !== item.expect.kind) acksAsAnswers += 1;
      // Every placed reply is told, an acknowledgement or an away notice too (AE91): by a line of
      // its own, or, where the notify gate keeps it quiet, on the case card (EC2).
      if (looked.told.length === 0 && looked.quietly.length === 0) {
        untold += 1;
        wrong.push(`${item.id}: ${item.expect.kind} not told`);
      }
    }
    if (
      item.expect.kind === "answer" ||
      item.expect.kind === "needs_you" ||
      item.expect.kind === "declined" ||
      item.expect.kind === "partial" ||
      item.expect.kind === "bounce"
    ) {
      owed += 1;
      if (looked.told.length === 0) {
        untold += 1;
        wrong.push(`${item.id}: ${item.expect.kind} not told`);
      }
    }
  }
  return { wrong, acks, acksAsAnswers, owed, untold };
}

describe("the reply cases", () => {
  it("are 200 or more, in seven sectors, half held out", () => {
    expect(tunedReplies.length + heldOutReplies.length).toBeGreaterThanOrEqual(
      200
    );
    expect(new Set(tunedReplies.map(({ sector }) => sector.id)).size).toBe(7);
    expect(heldOutReplies.length).toBe(tunedReplies.length);
    const ids = [...tunedReplies, ...heldOutReplies].map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("are placed, proven and read right in code on the tuned half", () => {
    expect(misses(tunedReplies)).toEqual([]);
  });

  it("are placed, proven and read right in code on the held-out half", () => {
    expect(misses(heldOutReplies)).toEqual([]);
  });

  // A look writes no status (I1), so "end no watch" is now a fact of the type: a look's outcome is
  // its readings. What stays to prove is that none goes untold and no acknowledgement reads as an
  // answer.
  it("never read an acknowledgement as an answer and leave no reply untold, a bounce included", () => {
    for (const half of [tunedReplies, heldOutReplies]) {
      const result = consequences(half);
      expect(result.wrong).toEqual([]);
      expect(result.acks).toBeGreaterThan(20);
      expect(result.acksAsAnswers).toBe(0);
      expect(result.owed).toBeGreaterThan(20);
      expect(result.untold).toBe(0);
    }
  });
});

describe("the kind", () => {
  it("asks one typed choice, never offering bounce, which only code proves", () => {
    const [question] = errandReplyQuestions(seedPrompts);
    expect(question?.kind).toBe("choice");
    const values =
      question?.kind === "choice"
        ? question.options.map(({ value }) => value)
        : [];
    expect(values).not.toContain("bounce");
    expect(values).toContain("acknowledged");
  });

  it("counts unsure, a refusal to answer or a failed call as an answer, so they are told, and says it was not sure (AE132)", () => {
    expect(errandKindOf(sure("acknowledged", 0.4), 0.6)).toBe("answer");
    expect(errandKindOf(undefined, 0.6)).toBe("answer");
    expect(errandKindOf(sure("bounce"), 0.6)).toBe("answer");
    expect(errandKindOf(sure("acknowledged"), 0.6)).toBe("acknowledged");
    expect(
      errandKindOf([{ id: errandReplyQuestionId, value: "needs_you" }], 0.6)
    ).toBe("answer");
    expect(errandKindRead(undefined, 0.6)).toEqual({
      kind: "answer",
      sure: false,
    });
    expect(errandKindRead(sure("answer"), 0.6)).toEqual({
      kind: "answer",
      sure: true,
    });
  });

  // The cold check of esc: IndiGo's ticket system wrote again, its first words its boilerplate and
  // the answer below them. An automatic acknowledgement an escalation could rest on is read whole.
  describe("read whole (esc, EX11)", () => {
    const lines = { sureFrom: 0.6, receiptFrom: 0.9 };

    it("asks a choice of its own, with the first words' kinds and never bounce", () => {
      const [question] = errandWholeReplyQuestions(seedPrompts);
      const [first] = errandReplyQuestions(seedPrompts);
      expect(question?.kind).toBe("choice");
      expect(question?.id).toBe(errandWholeReplyQuestionId);
      expect(question?.id).not.toBe(first?.id);
      expect(optionValues(question)).toEqual(optionValues(first));
      expect(optionValues(question)).not.toContain("bounce");
    });

    it("is a receipt only where it is an acknowledgement at the receipt line, and keeps any other sure kind", () => {
      expect(errandWholeKindRead(whole("acknowledged"), lines)).toEqual({
        kind: "acknowledged",
        receipt: true,
      });
      // Sure enough to be an acknowledgement, not to be a receipt.
      expect(errandWholeKindRead(whole("acknowledged", 0.8), lines)).toEqual({
        kind: "acknowledged",
        receipt: false,
      });
      for (const kind of [
        "answer",
        "partial",
        "needs_you",
        "declined",
        "away",
      ]) {
        expect(errandWholeKindRead(whole(kind), lines)).toEqual({
          kind,
          receipt: false,
        });
      }
    });

    it("says nothing where it is unsure, failed, refused, valueless or the first words' answer: no receipt, and the first words stand", () => {
      expect(errandWholeKindRead(undefined, lines)).toBeUndefined();
      expect(errandWholeKindRead([], lines)).toBeUndefined();
      expect(
        errandWholeKindRead(whole("acknowledged", 0.5), lines)
      ).toBeUndefined();
      expect(errandWholeKindRead(whole("bounce"), lines)).toBeUndefined();
      expect(
        errandWholeKindRead(
          [{ id: errandWholeReplyQuestionId, value: "acknowledged" }],
          lines
        )
      ).toBeUndefined();
      expect(
        errandWholeKindRead(
          [
            {
              id: errandWholeReplyQuestionId,
              value: "acknowledged",
              probability: 0.99,
              refused: true,
            },
          ],
          lines
        )
      ).toBeUndefined();
      // An answer to the first words' question is not the whole read's.
      expect(
        errandWholeKindRead(sure("acknowledged", 0.99), lines)
      ).toBeUndefined();
    });

    it("is asked over the body's own lines, quoted mail left out, with who and the subject", () => {
      const message: MailSeen = {
        id: "indigo-update",
        threadId: "thread-ours",
        from: '"IndiGo" <noreply@goindigo.in>',
        subject: "[#4821] Update on your request",
        date: undefined,
      };
      const text = inputText(
        errandWholeReplyInput(
          message,
          [
            "Thank you for writing to IndiGo. Your request 4821 has been updated.",
            "Checked bags are not collected at Delhi; follow the transfer signs.",
            "> Do I recollect my bags at immigration in Delhi?",
            "  > On 24 Nov you wrote: hello",
          ].join("\n")
        )
      );
      expect(text).toContain("From: IndiGo");
      expect(text).toContain("[#4821] Update on your request");
      expect(text).toContain(
        "Checked bags are not collected at Delhi; follow the transfer signs."
      );
      expect(text).not.toContain("recollect");
      expect(text).not.toContain("you wrote");
    });

    it("is never cut to fit: own lines longer than it reads are not read at all, and quoted ones never count", () => {
      const message: MailSeen = {
        id: "indigo-update",
        threadId: "thread-ours",
        from: '"IndiGo" <noreply@goindigo.in>',
        subject: "[#4821] Update on your request",
        date: undefined,
      };
      const boilerplate = "Thank you for writing to IndiGo. ".repeat(200);
      expect(boilerplate.length).toBeGreaterThan(errandWholeReplyMost);
      expect(
        errandWholeReplyInput(message, `${boilerplate}\nANSWER below it all.`)
      ).toBeUndefined();
      const fits = "Thank you for writing to IndiGo.".padEnd(
        errandWholeReplyMost,
        "."
      );
      expect(inputText(errandWholeReplyInput(message, fits))).toContain(fits);
      // Our own mail quoted back at length leaves their own lines whole.
      const quoted = Array.from(
        { length: 200 },
        () => "> Do I recollect my bags at immigration in Delhi?"
      ).join("\n");
      expect(
        inputText(
          errandWholeReplyInput(
            message,
            `Your request was received.\n${quoted}`
          )
        )
      ).toContain("Your request was received.");
    });

    it("keeps the receipt mark only on an acknowledgement, never on a bounce or a claimed mail", () => {
      const airline = sectors[0];
      if (!airline) throw new Error("No airline sector.");
      const target = watchOf(airline);
      const message: MailSeen = {
        id: "indigo-ack",
        threadId: "thread-ack",
        from: '"IndiGo" <noreply@goindigo.in>',
        subject: "[#4821] We have received your request",
        date: undefined,
        receivedAt: sentAt + hour,
      };
      const base: KindedReply = {
        message,
        party: { address: target.errand.parties[0]?.address ?? "", role: "to" },
        proof: "references",
        kind: "acknowledged",
        sure: true,
        wholeAck: true,
      };
      const now = sentAt + 2 * hour;
      const ours = target.errand.ours;
      expect(readingOf({ reply: base, ours, now }).wholeAck).toBe(true);
      expect(
        readingOf({ reply: { ...base, wholeAck: undefined }, ours, now })
          .wholeAck
      ).toBeUndefined();
      expect(
        readingOf({ reply: { ...base, kind: "answer" }, ours, now }).wholeAck
      ).toBeUndefined();
      expect(
        readingOf({ reply: { ...base, kind: "bounce" }, ours, now }).wholeAck
      ).toBeUndefined();
      expect(
        readingOf({
          reply: { ...base, proof: "claimed", party: undefined },
          ours,
          now,
        }).wholeAck
      ).toBeUndefined();
    });
  });

  it("reads the headers' automatic mark as a fact", () => {
    const base: MailSeen = {
      id: "x",
      threadId: "t",
      from: '"Priya" <priya@goindigo.in>',
      subject: "Re: hi",
      date: undefined,
    };
    expect(machineMade(base)).toBe(false);
    expect(
      machineMade({
        ...base,
        replyHeaders: {
          autoSubmitted: "auto-replied",
          autoReply: undefined,
          precedence: undefined,
          inReplyTo: undefined,
          references: undefined,
          authenticationResults: undefined,
          failedRecipients: undefined,
          cc: undefined,
          listUnsubscribe: undefined,
          listId: undefined,
        },
      })
    ).toBe(true);
    expect(machineMade({ ...base, from: "noreply@goindigo.in" })).toBe(true);
  });
});

describe("proof", () => {
  it("trusts only the topmost results stamped by the receiving mailbox (low 17)", () => {
    expect(
      dmarcPassedFor(
        "mx.google.com; dmarc=pass (p=REJECT) header.from=goindigo.in"
      )
    ).toBe("goindigo.in");
    expect(
      dmarcPassedFor("evil.example; dmarc=pass header.from=goindigo.in")
    ).toBeUndefined();
    expect(
      dmarcPassedFor("mx.google.com; dmarc=fail header.from=goindigo.in")
    ).toBeUndefined();
  });

  it("names a domain by where it is registered", () => {
    expect(registrableDomain("mail.goindigo.in")).toBe("goindigo.in");
    expect(registrableDomain("support.hdfcbank.co.in")).toBe("hdfcbank.co.in");
    expect(registrableDomain("mea.gov.in")).toBe("mea.gov.in");
    expect(registrableDomain("localhost")).toBeUndefined();
  });
});

describe("the airline errand case and its twin", () => {
  const airline = sectors[0];
  if (!airline) throw new Error("No airline sector.");
  const target = watchOf(airline);
  const indigoAck: MailSeen = {
    id: "ack-indigo",
    threadId: "new-thread-1",
    from: '"IndiGo Customer Care" <noreply@goindigo.in>',
    subject: "[#4821] We have received your request",
    date: undefined,
    snippet:
      "Thank you for writing to IndiGo. Our team will get back to you within 24-48 business hours.",
    messageId: "<ack-1@goindigo.in>",
    labels: ["INBOX"],
    replyHeaders: {
      autoSubmitted: "auto-replied",
      autoReply: undefined,
      precedence: undefined,
      inReplyTo: ourMessageId(airline),
      references: ourMessageId(airline),
      authenticationResults: undefined,
      failedRecipients: undefined,
      cc: undefined,
      listUnsubscribe: undefined,
      listId: undefined,
    },
    receivedAt: sentAt + 20 * 60_000,
  };
  const bookingAck: MailSeen = {
    id: "ack-booking",
    threadId: "new-thread-2",
    from: '"Booking.com" <no-reply@booking.com>',
    subject: `Re: ${airline.ourSubject}`,
    date: undefined,
    snippet: "Thanks for contacting us. We'll reply as soon as we can.",
    messageId: "<ack-2@booking.com>",
    labels: ["INBOX"],
    replyHeaders: {
      autoSubmitted: "auto-replied",
      autoReply: undefined,
      precedence: undefined,
      inReplyTo: ourMessageId(airline),
      references: ourMessageId(airline),
      authenticationResults: undefined,
      failedRecipients: undefined,
      cc: undefined,
      listUnsubscribe: undefined,
      listId: undefined,
    },
    receivedAt: sentAt + 60_000,
  };
  const ack = (message: MailSeen): KindedReply => {
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    return {
      ...placed,
      kind: "acknowledged",
      sure: true,
      ref: referenceIn({
        subject: message.subject,
        snippet: message.snippet,
        ourSubject: target.errand.subject,
      }),
      promisedBy: promisedChaseAt({
        text: `${message.subject ?? ""}\n${message.snippet ?? ""}`,
        receivedAt: message.receivedAt ?? sentAt,
        sender: message.from,
        zone: sydney,
        marginHours: 2,
        capBusinessDays: 10,
      }),
    };
  };

  it("places the ticket system's acknowledgement in a new thread by References (high 4)", () => {
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message: indigoAck,
    });
    expect(placed?.proof).toBe("references");
    expect(placed?.party?.address).toBe(airline.to);
  });

  it("says one line with the reference and the promise, and keeps watching and chasing", () => {
    const looked = look(target, fresh(), [ack(indigoAck)], sentAt + hour);
    expect(looked.told).toEqual([indigoAck.id]);
    const { hit, errand } = firstErrand(looked);
    expect(errand.how).toBe("acknowledged");
    expect(errand.ref).toBe("4821");
    expect(looked.standing.toAnswered).toBe(false);
    const text = alertText({
      hit,
      target,
      copy,
      zone: sydney,
      now: sentAt + hour,
      offer: "none",
      ends: false,
    });
    expect(text).toContain("IndiGo Customer Care got it (ref 4821)");
    expect(text).toMatch(/They say an answer by .+ your time\./u);
    // Was "a follow-up will be ready for you" (EL2): no line promises one (er-nofu, EM1).
    expect(text).not.toMatch(/follow-up|by then/iu);
    expect(text).not.toMatch(/@|noreply/u);
    // The chase moved to the promise: 48 working hours on, plus 2, out of their night.
    const chaseAt = looked.standing.chaseAt ?? 0;
    expect(chaseAt).toBeGreaterThan(sentAt + 2 * day);
    expect(chaseAt).toBeLessThan(sentAt + 3 * day);
    const local = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: sydney,
        hour: "2-digit",
        hourCycle: "h23",
      }).format(chaseAt)
    );
    expect(local >= 8 && local < 21).toBe(true);
    expect(errandChaseAnswered(target, looked.state)).toBe(false);
  });

  // Was "tells the CC desk's automatic acknowledgement once, as its own line": round 4's notify gate
  // (er-r4, EC2) keeps a CC desk's auto-reply to the case card, so it costs no message, and it never
  // takes the To desk's one line (critic high 3).
  it("shows the CC desk's automatic acknowledgement once, on the card with no message, and gives the To desk's its line (AE91, high 3, EC2)", () => {
    const first = look(target, fresh(), [ack(bookingAck)], sentAt + 2 * 60_000);
    expect(first.told).toEqual([]);
    expect(first.quietly).toEqual([bookingAck.id]);
    // A CC desk's promise moves no chase, so it names no time to wait for.
    expect(firstErrand(first, true).errand.dueAt).toBeUndefined();
    expect(first.standing.chaseAt).toBe(target.chase?.at);
    const second = look(target, first.state, [ack(indigoAck)], sentAt + hour);
    expect(second.told).toEqual([indigoAck.id]);
    expect(firstErrand(second).errand.ref).toBe("4821");
    const again = look(
      target,
      second.state,
      [ack({ ...bookingAck, id: "booking-ack-again" })],
      sentAt + 2 * hour
    );
    expect(again.told).toEqual([]);
    expect(again.quietly).toEqual([]);
  });

  it("says a proven automatic acknowledgement once a party; a later one is silent, and its promise still moves the chase", () => {
    const told = look(target, fresh(), [ack(indigoAck)], sentAt + hour);
    const again = look(
      target,
      told.state,
      [ack({ ...indigoAck, id: "ack-again" })],
      sentAt + 2 * hour
    );
    expect(again.told).toEqual([]);
    expect(again.standing.silent.has("ack-again")).toBe(true);
    const moved = look(
      target,
      again.state,
      [
        ack({
          ...indigoAck,
          id: "ack-moved",
          receivedAt: sentAt + 3 * hour,
          snippet: "We need more time and will respond within 7 working days.",
        }),
      ],
      sentAt + 3 * hour
    );
    expect(moved.told).toEqual([]);
    expect(moved.standing.chaseAt ?? 0).toBeGreaterThan(
      told.standing.chaseAt ?? 0
    );
  });

  // Was "tells every acknowledgement code cannot prove automatic" as a line each: a later
  // acknowledgement is a quiet change on the case card now (er-r4, EC2), shown once, and still never
  // dropped as a repeat the way a proven-automatic one is.
  it("shows every acknowledgement code cannot prove automatic, however it is read, never as a silent repeat (AE91, EC2)", () => {
    expect(provenAutomatic(indigoAck, target.errand.ours)).toBe(true);
    // A ticket system's machine address naming our Message-ID, with no header that says so.
    const bare: MailSeen = {
      ...indigoAck,
      replyHeaders: {
        autoSubmitted: undefined,
        autoReply: undefined,
        precedence: undefined,
        inReplyTo: undefined,
        references: ourMessageId(airline),
        authenticationResults: undefined,
        failedRecipients: undefined,
        cc: undefined,
        listUnsubscribe: undefined,
        listId: undefined,
      },
    };
    expect(provenAutomatic(bare, target.errand.ours)).toBe(true);
    // A person at the desk, in the thread, whose words read as an acknowledgement.
    const person: MailSeen = {
      id: "person-ack",
      threadId: threadOf(airline),
      from: '"Priya S" <priya.s@goindigo.in>',
      subject: `Re: ${airline.ourSubject}`,
      date: undefined,
      snippet: "Got it, looking into this for you.",
      messageId: "<person-ack@goindigo.in>",
      labels: ["INBOX"],
      receivedAt: sentAt + 2 * hour,
    };
    expect(provenAutomatic(person, target.errand.ours)).toBe(false);
    let state = look(target, fresh(), [ack(indigoAck)], sentAt + hour).state;
    for (const id of ["person-ack-1", "person-ack-2"]) {
      const looked = look(
        target,
        state,
        [ack({ ...person, id })],
        sentAt + 3 * hour
      );
      expect(looked.told).toEqual([]);
      expect(looked.quietly).toEqual([id]);
      expect(looked.standing.silent.has(id)).toBe(false);
      state = looked.state;
    }
  });

  it("tells the answer, stops the To desk's chaser, and never ends the watch (AE90, AE92)", () => {
    const told = look(target, fresh(), [ack(indigoAck)], sentAt + hour);
    const answer: MailSeen = {
      ...indigoAck,
      id: "answer",
      from: '"Priya S" <priya.s@goindigo.in>',
      subject: `Re: [#4821] ${airline.ourSubject}`,
      snippet:
        "Bags checked through on one ticket are not collected at immigration.",
      receivedAt: sentAt + 30 * hour,
      replyHeaders: {
        autoSubmitted: undefined,
        autoReply: undefined,
        precedence: undefined,
        inReplyTo: ourMessageId(airline),
        references: ourMessageId(airline),
        authenticationResults: undefined,
        failedRecipients: undefined,
        cc: undefined,
        listUnsubscribe: undefined,
        listId: undefined,
      },
    };
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message: answer,
    });
    if (!placed) throw new Error("Not placed.");
    const looked = look(
      target,
      told.state,
      [{ ...placed, kind: "answer", sure: true }],
      sentAt + 30 * hour
    );
    const { hit, errand } = firstErrand(looked);
    expect(errand.how).toBe("answer");
    expect(looked.standing.toAnswered).toBe(true);
    const text = alertText({
      hit: {
        ...hit,
        errand: {
          ...errand,
          gist: "Bags go through; follow the transfer signs.",
        },
      },
      target,
      copy,
      zone: sydney,
      now: sentAt + 30 * hour,
      offer: "none",
      ends: false,
    });
    expect(text).toContain(
      'answered: "Bags go through; follow the transfer signs."'
    );
    expect(text).not.toContain("Want the gist?");
    expect(errandChaseAnswered(target, looked.state)).toBe(true);
    // Past every chase time: no chaser to a desk that answered, and nothing more to say.
    const later = look(target, looked.state, [], sentAt + 20 * day);
    expect(later.told).toEqual([]);
    expect(later.chaseDue).toBe(false);
  });

  it("fires the chaser at the promised time, not before, and not on an acknowledgement", () => {
    const told = look(target, fresh(), [ack(indigoAck)], sentAt + hour);
    const at = told.standing.chaseAt ?? 0;
    expect(look(target, told.state, [], at - 60_000).chaseDue).toBe(false);
    expect(look(target, told.state, [], at + 30_000).chaseDue).toBe(true);
    // Its line went for that time (AE136): never again for it.
    const fired = look(target, told.state, [], at + 60_000, {
      chaseToldFor: at,
    });
    expect(fired.chaseDue).toBe(false);
  });

  it("caps how far a promise moves the chase, at 10 working days (medium 13)", () => {
    const stall = ack({
      ...indigoAck,
      id: "stall",
      snippet: "We will respond within 30 business days.",
    });
    expect(stall.promisedBy).toBeDefined();
    expect(stall.promisedBy ?? 0).toBeLessThanOrEqual(
      sentAt + 20 * 60_000 + 15 * day
    );
  });

  it("never takes a promise from a CC desk to move the chase", () => {
    const slow = ack({
      ...bookingAck,
      snippet: "We will reply within 10 working days.",
    });
    const looked = look(target, fresh(), [slow], sentAt + hour);
    // Shown once on the card, as every placed reply is told (AE91, EC2), with no time to wait for.
    expect(looked.quietly).toEqual([slow.message.id]);
    expect(firstErrand(looked, true).errand.dueAt).toBeUndefined();
    expect(looked.standing.chaseAt).toBe(target.chase?.at);
  });
});

// Replaces "tells IndiGo's and Booking.com's answers in one look" as one grouped line (AE80): each
// told reply is its own line now, under its own key (core-build, AE125), so neither one's fate
// depends on the other's.
describe("every reply in one look is told, each its own line (ae-fix, AE80; core-build, AE125)", () => {
  const indigo = "customer.relations@goindigo.in";
  const booking = "customer.service@booking.com";
  const ours = "<CAErrand-two-desks@mail.gmail.com>";
  const subject = "Connection at Delhi: self check-in and bags";
  const target: Watch = {
    kind: "reply",
    from: indigo,
    threadId: "thread-two",
    mailbox: "google",
    errand: {
      ours: [ours],
      parties: [
        { address: indigo, role: "to" },
        { address: booking, role: "to" },
      ],
      subject,
      sentAt,
    },
  };
  const reply = (input: {
    readonly id: string;
    readonly from: string;
    readonly snippet: string;
    readonly minutes: number;
  }): MailSeen => ({
    id: input.id,
    threadId: "thread-two",
    from: input.from,
    subject: `Re: ${subject}`,
    date: undefined,
    snippet: input.snippet,
    messageId: `<${input.id}@x.example>`,
    labels: ["INBOX"],
    receivedAt: sentAt + input.minutes * 60_000,
  });
  const kindedAs = (
    message: MailSeen,
    kind: KindedReply["kind"]
  ): KindedReply => {
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    return { ...placed, kind, sure: true };
  };
  const indigoAnswer = reply({
    id: "indigo-answer",
    from: '"Priya S" <priya.s@goindigo.in>',
    snippet: "Bags go through to Sydney.",
    minutes: 60,
  });
  const bookingAnswer = reply({
    id: "booking-answer",
    from: '"Anna K" <anna.k@booking.com>',
    snippet: "Your stay is unchanged.",
    minutes: 61,
  });

  it("tells IndiGo's and Booking.com's answers in one look, each its own line, in arrival order, and goes on", () => {
    const looked = look(
      target,
      fresh(),
      [kindedAs(bookingAnswer, "answer"), kindedAs(indigoAnswer, "answer")],
      sentAt + 2 * hour
    );
    expect(looked.told).toEqual([indigoAnswer.id, bookingAnswer.id]);
    const texts = looked.lines.map(({ hit }) =>
      alertText({
        hit:
          hit.errand === undefined
            ? hit
            : { ...hit, errand: { ...hit.errand, gist: "Done." } },
        target,
        copy,
        zone: sydney,
        now: sentAt + 2 * hour,
        offer: "none",
        ends: false,
      })
    );
    expect(texts[0]).toContain('Priya S answered: "Done."');
    expect(texts[1]).toContain('Anna K answered: "Done."');
    expect(
      looked.standing.parties.every(
        ({ answeredAt }) => answeredAt !== undefined
      )
    ).toBe(true);
    expect(looked.standing.toAnsweredTold).toBe(true);
  });

  it("never drops a refusal or an ask under another party's answer", () => {
    const declined = reply({
      id: "booking-declined",
      from: '"Anna K" <anna.k@booking.com>',
      snippet: "We can't help with flights.",
      minutes: 61,
    });
    const asks = reply({
      id: "booking-asks",
      from: '"Anna K" <anna.k@booking.com>',
      snippet: "Please send your booking number.",
      minutes: 61,
    });
    for (const [message, kind] of [
      [declined, "declined"],
      [asks, "needs_you"],
    ] as const) {
      const looked = look(
        target,
        fresh(),
        [kindedAs(indigoAnswer, "answer"), kindedAs(message, kind)],
        sentAt + 2 * hour
      );
      expect(looked.told.toSorted(byId)).toEqual(
        [indigoAnswer.id, message.id].toSorted(byId)
      );
      // An ask answers nobody: Booking.com's chaser stays.
      expect(looked.standing.toAnswered).toBe(kind === "declined");
    }
  });

  it("tells one reply whose line is still owed though the other went: owed is per reply (the ninth check)", () => {
    const first = look(
      target,
      fresh(),
      [kindedAs(indigoAnswer, "answer")],
      sentAt + 2 * hour
    );
    // Booking.com's answer read, its line held (no `toldAt`): only it is owed, and IndiGo's never again.
    const held = mergeErrandLook(
      first.state,
      {
        readings: {
          [bookingAnswer.id]: readingOf({
            reply: kindedAs(bookingAnswer, "answer"),
            ours: target.errand.ours,
            now: sentAt + 2 * hour,
          }),
        },
        now: sentAt + 2 * hour,
      },
      target
    );
    expect(errandStanding(target, held).owed.map(({ key }) => key)).toEqual([
      bookingAnswer.id,
    ]);
  });
});

describe("a sender on the thread who is none of the parties (ae-fix, AE81)", () => {
  const airline = sectors[0];
  if (!airline) throw new Error("No airline sector.");
  const target = watchOf(airline);
  const helpdesk = (snippet: string): MailSeen => ({
    id: `helpdesk-${String(snippet.length)}`,
    threadId: threadOf(airline),
    from: '"Acme Support" <help@acmetravel.freshdesk.com>',
    subject: `Re: ${airline.ourSubject}`,
    date: undefined,
    snippet,
    messageId: `<helpdesk-${String(snippet.length)}@freshdesk.com>`,
    labels: ["INBOX"],
    receivedAt: sentAt + 30 * 60_000,
  });

  it("is placed as someone else, never credited to the To desk", () => {
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message: helpdesk("Your connection is fine."),
    });
    expect(placed?.proof).toBe("thread");
    expect(placed?.party).toBeUndefined();
  });

  it("is told when it answers, but stops no chaser and moves no chase", () => {
    const message = helpdesk("Bags are checked through, nothing to collect.");
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    const looked = look(
      target,
      fresh(),
      [{ ...placed, kind: "answer", sure: true }],
      sentAt + hour
    );
    const { hit, errand } = firstErrand(looked);
    expect(errand.someoneElse).toBe(true);
    expect(looked.standing.toAnswered).toBe(false);
    expect(errandChaseAnswered(target, looked.state)).toBe(false);
    expect(
      looked.standing.parties.every(
        ({ answeredAt }) => answeredAt === undefined
      )
    ).toBe(true);
    const text = alertText({
      hit: { ...hit, errand: { ...errand, gist: "Bags are checked through." } },
      target,
      copy,
      zone: sydney,
      now: sentAt + hour,
      offer: "none",
      ends: false,
    });
    expect(text).toContain("Acme Support");
    expect(text).toContain("also replied on the thread");
  });

  // Its acknowledgement is a quiet change on the case card now (er-r4, EC2): no line of its own.
  it("never takes the To desk's one acknowledgement line, nor its promise", () => {
    const message = helpdesk(
      "Ticket 77812 opened. We will reply within 2 business days."
    );
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    const looked = look(
      target,
      fresh(),
      [
        {
          ...placed,
          kind: "acknowledged",
          sure: true,
          ref: "77812",
          promisedBy: sentAt + 2 * day,
        },
      ],
      sentAt + hour
    );
    expect(looked.told).toEqual([]);
    const { errand } = firstErrand(looked, true);
    expect(errand.someoneElse).toBe(true);
    expect(errand.dueAt).toBeUndefined();
    expect(looked.standing.chaseAt).toBe(target.chase?.at);
  });

  it("is a party's from the follow-up that names them on: whose it is is worked out on each read (AE132)", () => {
    const message = helpdesk("Bags are checked through, nothing to collect.");
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    const looked = look(
      target,
      fresh(),
      [{ ...placed, kind: "answer", sure: true }],
      sentAt + hour
    );
    expect(looked.standing.toAnswered).toBe(false);
    // A follow-up sent before that reply arrived, which names the helpdesk To: it answered that.
    const followed = errandFollowUp(target, {
      messageId: "<CAfollow@mail.gmail.com>",
      parties: [{ address: "help@acmetravel.freshdesk.com", role: "to" }],
      sentAt: sentAt + 10 * 60_000,
    });
    const standing = errandStanding(followed, looked.state);
    expect(
      standing.parties.find(
        ({ address }) => address === "help@acmetravel.freshdesk.com"
      )?.answeredAt
    ).toBe(sentAt + 30 * 60_000);
  });
});

describe("a bounce is proven of the party it names, or of none (ae-fix, AE85)", () => {
  const indigo = "care@goindigo.in";
  const booking = "customer.service@booking.com";
  const ours = "<CAErrand-bounce-01@mail.gmail.com>";
  const subject = "Connection at Delhi: self check-in and bags";
  const target: Watch = {
    kind: "reply",
    from: indigo,
    threadId: "thread-bounce",
    mailbox: "google",
    errand: {
      ours: [ours],
      parties: [
        { address: indigo, role: "to" },
        { address: booking, role: "to" },
      ],
      subject,
      sentAt,
    },
  };
  const gmailStamp =
    "mx.google.com; dkim=pass header.i=@googlemail.com; dmarc=pass (p=QUARANTINE) header.from=googlemail.com";
  const notice = (input: {
    readonly id: string;
    readonly from?: string;
    readonly subject: string;
    readonly snippet: string;
    readonly failed?: string | undefined;
    readonly stamp?: string | undefined;
  }): MailSeen => ({
    id: input.id,
    threadId: "thread-bounce",
    from:
      input.from ?? '"Mail Delivery Subsystem" <mailer-daemon@googlemail.com>',
    subject: input.subject,
    date: undefined,
    snippet: input.snippet,
    messageId: `<${input.id}@mx.google.com>`,
    labels: ["INBOX"],
    replyHeaders: {
      autoSubmitted: "auto-replied",
      autoReply: undefined,
      precedence: undefined,
      inReplyTo: undefined,
      references: undefined,
      authenticationResults: input.stamp ?? gmailStamp,
      failedRecipients: input.failed,
      cc: undefined,
      listUnsubscribe: undefined,
      listId: undefined,
    },
    receivedAt: sentAt + 5 * 60_000,
  });
  const bounceOf = (message: MailSeen) => {
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    return provenBounce(placed, target.errand.parties)?.address;
  };
  /** The look a bounce makes, then IndiGo's answer the look after: what that one told. */
  const answeredAfter = (message: MailSeen) => {
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    const bounced = provenBounce(placed, target.errand.parties);
    const first = look(
      target,
      fresh(),
      bounced
        ? [{ ...placed, party: bounced, kind: "bounce", sure: true }]
        : [],
      sentAt + hour
    );
    const answer: MailSeen = {
      id: "indigo-answer",
      threadId: "thread-bounce",
      from: '"Priya S" <priya.s@goindigo.in>',
      subject: `Re: ${subject}`,
      date: undefined,
      snippet: "Bags go through to Sydney.",
      messageId: "<indigo-answer@goindigo.in>",
      labels: ["INBOX"],
      receivedAt: sentAt + 3 * hour,
    };
    const answerPlaced = placeErrandReply({
      target,
      parties: target.errand.parties,
      message: answer,
    });
    if (!answerPlaced) throw new Error("Not placed.");
    return look(
      target,
      first.state,
      [{ ...answerPlaced, kind: "answer", sure: true }],
      sentAt + 4 * hour
    );
  };

  it("credits Gmail's failure notice to the party X-Failed-Recipients names", () => {
    expect(
      bounceOf(
        notice({
          id: "fail-booking",
          subject: "Delivery Status Notification (Failure)",
          snippet: `Address not found. Your message wasn't delivered to ${booking}.`,
          failed: booking,
        })
      )
    ).toBe(booking);
  });

  it("(a) never closes IndiGo for a failure of a mistyped address later in the thread", () => {
    const typoNotice = (failed: string | undefined) =>
      notice({
        id: "fail-typo",
        subject: "Delivery Status Notification (Failure)",
        snippet:
          "Address not found. Your message wasn't delivered to typo@gmial.com because the domain couldn't be found.",
        failed,
      });
    const typo = typoNotice("typo@gmial.com");
    expect(bounceOf(typo)).toBeUndefined();
    // Nor with the header gone: the words name someone who is none of the parties.
    expect(bounceOf(typoNotice(undefined))).toBeUndefined();
    const looked = answeredAfter(typo);
    expect(looked.told).toEqual(["indigo-answer"]);
    expect(firstErrand(looked).errand.how).toBe("answer");
  });

  it("(b) never reads a delay or a success notice as a bounce", () => {
    for (const [subjectLine, snippet] of [
      [
        "Delivery Status Notification (Delay)",
        `There was a temporary problem delivering your message to ${indigo}. Gmail will retry for 47 more hours.`,
      ],
      [
        "Delivery Status Notification (Success)",
        `Your message has been delivered to ${indigo}.`,
      ],
      [
        "Delayed Mail (still being retried)",
        `This is a warning only. Your message could not be delivered to ${indigo} for more than 4 hours.`,
      ],
      [
        "Delivered: " + subject,
        `Your message has been delivered to ${indigo}.`,
      ],
    ] as const) {
      expect(
        bounceOf(
          notice({
            id: `late-${String(subjectLine.length)}`,
            subject: subjectLine,
            snippet,
            failed: subjectLine.includes("Delay") ? indigo : undefined,
          })
        )
      ).toBeUndefined();
    }
  });

  it("(c) never takes a display name of 'Mail Delivery System', or an unstamped daemon, for one", () => {
    const named = notice({
      id: "fake-name",
      from: '"Mail Delivery System" <jo@acmetravel.example>',
      subject: "Undeliverable: " + subject,
      snippet: "Delivery has failed to these recipients or groups.",
      stamp: "mx.google.com; dmarc=pass header.from=acmetravel.example",
    });
    expect(bounceOf(named)).toBeUndefined();
    const unstamped = notice({
      id: "unstamped",
      subject: "Delivery Status Notification (Failure)",
      snippet: `Address not found. Your message wasn't delivered to ${indigo}.`,
      failed: indigo,
      stamp: "forged.example; dmarc=pass header.from=googlemail.com",
    });
    expect(bounceOf(unstamped)).toBeUndefined();
    expect(answeredAfter(named).told).toEqual(["indigo-answer"]);
  });

  it("names no party with two To desks, no header and no address in its words", () => {
    expect(
      bounceOf(
        notice({
          id: "fail-bare",
          from: '"postmaster" <postmaster@mx.example.net>',
          subject: "Undeliverable: " + subject,
          snippet: "Delivery has failed to these recipients or groups.",
          stamp: "mx.google.com; dmarc=pass header.from=mx.example.net",
        })
      )
    ).toBeUndefined();
  });
});

// Replaces the `reopenedFor` cases (AE83): nothing is cleared now. A follow-up moves the party's
// `askedAt` (`errandFollowUp`), and a reply counts for the latest question sent before it arrived.
/** A placed reply read, surely, as an answer. */
function answerOf(target: Watch, message: MailSeen): KindedReply {
  const placed = placeErrandReply({
    target,
    parties: target.errand.parties,
    message,
  });
  if (!placed) throw new Error("Not placed.");
  return { ...placed, kind: "answer", sure: true };
}

describe("a follow-up question to a party that answered (ae-fix, AE83; core-build, AE123)", () => {
  const indigo = "customer.relations@goindigo.in";
  const booking = "customer.service@booking.com";
  const first: Watch = {
    kind: "reply",
    from: indigo,
    threadId: "thread-follow",
    mailbox: "google",
    errand: {
      ours: ["<CAfirst@mail.gmail.com>"],
      parties: [
        { address: indigo, role: "to" },
        { address: booking, role: "to" },
      ],
      subject: "Connection at Delhi",
      sentAt,
    },
  };
  const mail = (id: string, hours: number): MailSeen => ({
    id,
    threadId: "thread-follow",
    from: '"Priya S" <priya.s@goindigo.in>',
    subject: "Re: Connection at Delhi",
    date: undefined,
    snippet: "Yes.",
    messageId: `<${id}@goindigo.in>`,
    labels: ["INBOX"],
    receivedAt: sentAt + hours * hour,
  });
  const followUp = (parties: Parameters<typeof errandFollowUp>[1]["parties"]) =>
    errandFollowUp(first, {
      messageId: "<CAfollow@mail.gmail.com>",
      parties,
      subject: "Re: Connection at Delhi",
      sentAt: sentAt + 4 * hour,
    });

  it("asks the party again, and tells its answer to the new question; its first answer still stands for the first", () => {
    const answered = look(
      first,
      fresh(),
      [answerOf(first, mail("one", 1))],
      sentAt + hour
    );
    expect(answered.standing.parties[0]?.answeredAt).toBe(sentAt + hour);
    const followed = followUp([{ address: indigo, role: "to" }]);
    expect(followed.errand.parties[0]?.askedAt).toBe(sentAt + 4 * hour);
    expect(followed.errand.ours).toEqual([
      "<CAfirst@mail.gmail.com>",
      "<CAfollow@mail.gmail.com>",
    ]);
    // Asked again, nothing answered yet: the first answer was to the first question.
    const asked = errandStanding(followed, answered.state);
    expect(asked.parties[0]?.answeredAt).toBeUndefined();
    const second = look(
      followed,
      answered.state,
      [answerOf(followed, mail("two", 5))],
      sentAt + 6 * hour
    );
    expect(second.told).toEqual(["two"]);
    expect(second.standing.parties[0]?.answeredAt).toBe(sentAt + 5 * hour);
  });

  it("leaves a party the follow-up does not ask as it stood", () => {
    const answered = look(
      first,
      fresh(),
      [answerOf(first, mail("one", 1))],
      sentAt + hour
    );
    const followed = followUp([{ address: booking, role: "to" }]);
    expect(
      errandStanding(followed, answered.state).parties[0]?.answeredAt
    ).toBe(sentAt + hour);
  });

  it("keeps the first Message-ID and the newest five (AE138)", () => {
    let target: Watch = first;
    for (let index = 0; index < 8; index += 1) {
      target = errandFollowUp(target, {
        messageId: `<CA${String(index)}@mail.gmail.com>`,
        parties: [{ address: indigo, role: "to" }],
        sentAt: sentAt + (index + 1) * hour,
      });
    }
    expect(target.errand.ours).toEqual([
      "<CAfirst@mail.gmail.com>",
      "<CA3@mail.gmail.com>",
      "<CA4@mail.gmail.com>",
      "<CA5@mail.gmail.com>",
      "<CA6@mail.gmail.com>",
      "<CA7@mail.gmail.com>",
    ]);
  });

  it("is the same whichever of two sends lands first (I4)", () => {
    const one = {
      messageId: "<CAa@mail.gmail.com>",
      parties: [{ address: indigo, role: "cc" as const }],
      sentAt: sentAt + 2 * hour,
    };
    const two = {
      messageId: "<CAb@mail.gmail.com>",
      parties: [{ address: indigo, role: "to" as const }],
      sentAt: sentAt + 3 * hour,
    };
    const ab = errandFollowUp(errandFollowUp(first, one), two);
    const ba = errandFollowUp(errandFollowUp(first, two), one);
    expect(ab.errand.parties).toEqual(ba.errand.parties);
    expect(ab.errand.sentAt).toBe(ba.errand.sentAt);
    expect(new Set(ab.errand.ours)).toEqual(new Set(ba.errand.ours));
  });
});

describe("a watch never closes on a reading (ae-simplify, AE90 to AE93)", () => {
  const indigo = "customer.relations@goindigo.in";
  const booking = "support@booking.com";
  const ours = "<CAErrand-simplify-01@mail.gmail.com>";
  const subject = "Connection at Delhi: self check-in and bags at immigration";
  const watch = (
    parties: readonly { readonly address: string; readonly role: "to" | "cc" }[]
  ): Watch => ({
    kind: "reply",
    from: indigo,
    threadId: "thread-simplify",
    mailbox: "google",
    chase: {
      at: sentAt + 3 * day,
      to: indigo,
      subject,
      inReplyTo: ours,
      sentAt,
    },
    errand: { ours: [ours], parties: [...parties], subject, sentAt },
  });
  const both = watch([
    { address: indigo, role: "to" },
    { address: booking, role: "cc" },
  ]);
  const alone = watch([{ address: indigo, role: "to" }]);
  const reply = (input: {
    readonly id: string;
    readonly from: string;
    readonly snippet: string;
    readonly hours: number;
    readonly subject?: string;
    readonly automatic?: boolean;
  }): MailSeen => ({
    id: input.id,
    threadId: "thread-simplify",
    from: input.from,
    subject: input.subject ?? `Re: ${subject}`,
    date: undefined,
    snippet: input.snippet,
    messageId: `<${input.id}@x.example>`,
    labels: ["INBOX"],
    replyHeaders: {
      autoSubmitted: input.automatic === true ? "auto-replied" : undefined,
      autoReply: undefined,
      precedence: undefined,
      inReplyTo: ours,
      references: ours,
      authenticationResults: undefined,
      failedRecipients: undefined,
      cc: undefined,
      listUnsubscribe: undefined,
      listId: undefined,
    },
    receivedAt: sentAt + input.hours * hour,
  });
  const kindedAs = (
    target: Watch,
    message: MailSeen,
    kind: KindedReply["kind"],
    sureOf = true
  ): KindedReply => {
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    return {
      ...placed,
      kind,
      sure: sureOf,
      ref: referenceIn({
        subject: message.subject,
        snippet: message.snippet,
        ourSubject: subject,
      }),
    };
  };
  const indigoAck = reply({
    id: "indigo-ack",
    from: '"IndiGo" <noreply@goindigo.in>',
    subject: "[#4821] We have received your request",
    snippet:
      "Thank you for writing to IndiGo. We will reply within 24-48 business hours.",
    hours: 0.3,
    automatic: true,
  });
  const bookingAck = reply({
    id: "booking-ack",
    from: '"Booking.com" <no-reply@booking.com>',
    snippet: "Thanks for contacting us. We'll reply as soon as we can.",
    hours: 0.1,
    automatic: true,
  });
  const indigoAnswer = reply({
    id: "indigo-answer",
    from: '"Priya S" <priya.s@goindigo.in>',
    snippet: "Bags checked through to Sydney are not collected at Delhi.",
    hours: 30,
  });

  it("tells both automatic acknowledgements read as answers in a decisions outage, counts neither as an answer, and tells the real answer after", () => {
    // The decision layer down: each read is unsure, so each is an answer, told, and not sure.
    const unsure = errandKindRead(undefined, 0.6);
    expect(unsure).toEqual({ kind: "answer", sure: false });
    const first = look(
      both,
      fresh(),
      [
        kindedAs(both, bookingAck, unsure.kind, unsure.sure),
        kindedAs(both, indigoAck, unsure.kind, unsure.sure),
      ],
      sentAt + hour
    );
    expect(first.told.toSorted(byId)).toEqual(
      [bookingAck.id, indigoAck.id].toSorted(byId)
    );
    expect(first.standing.toAnswered).toBe(false);
    const second = look(
      both,
      first.state,
      [kindedAs(both, indigoAnswer, "answer")],
      sentAt + 31 * hour
    );
    expect(second.told).toEqual([indigoAnswer.id]);
    expect(second.standing.toAnswered).toBe(true);
  });

  it("never counts an answer the question was not sure of, even from a person: the chaser still fires (AE132)", () => {
    const looked = look(
      alone,
      fresh(),
      [kindedAs(alone, indigoAnswer, "answer", false)],
      sentAt + 31 * hour
    );
    expect(looked.told).toEqual([indigoAnswer.id]);
    expect(errandChaseAnswered(alone, looked.state)).toBe(false);
    expect(
      look(alone, looked.state, [], sentAt + 3 * day + hour).chaseDue
    ).toBe(true);
  });

  it("tells a refusal and then an answer from the same desk, each in its own look", () => {
    const declined = reply({
      id: "indigo-declined",
      from: '"Priya S" <priya.s@goindigo.in>',
      snippet: "We can't help with this at the airport desk.",
      hours: 5,
    });
    const first = look(
      alone,
      fresh(),
      [kindedAs(alone, declined, "declined")],
      sentAt + 6 * hour
    );
    expect(first.told).toEqual([declined.id]);
    expect(errandChaseAnswered(alone, first.state)).toBe(true);
    const second = look(
      alone,
      first.state,
      [kindedAs(alone, indigoAnswer, "answer")],
      sentAt + 31 * hour
    );
    expect(second.told).toEqual([indigoAnswer.id]);
    expect(firstErrand(second).errand.how).toBe("answer");
  });

  it("tells a desk's correction after its answer", () => {
    const first = look(
      alone,
      fresh(),
      [kindedAs(alone, indigoAnswer, "answer")],
      sentAt + 31 * hour
    );
    expect(first.told).toEqual([indigoAnswer.id]);
    const correction = reply({
      id: "indigo-correction",
      from: '"Priya S" <priya.s@goindigo.in>',
      snippet:
        "Correction: at Delhi you do collect your bags and check them in again.",
      hours: 33,
    });
    const second = look(
      alone,
      first.state,
      [kindedAs(alone, correction, "answer")],
      sentAt + 34 * hour
    );
    expect(second.told).toEqual([correction.id]);
  });

  it("tells a proven bounce of its only party and goes on, its chaser stopped; of one of two, that party's chaser alone", () => {
    const bounce = (target: Watch): KindedReply => ({
      ...kindedAs(
        target,
        reply({
          id: "bounce",
          from: '"Mail Delivery Subsystem" <mailer-daemon@googlemail.com>',
          subject: "Delivery Status Notification (Failure)",
          snippet: `Address not found. Your message wasn't delivered to ${indigo}.`,
          hours: 0.1,
        }),
        "answer"
      ),
      party: { address: indigo, role: "to" },
      kind: "bounce",
    });
    const only = look(alone, fresh(), [bounce(alone)], sentAt + hour);
    expect(only.told).toEqual(["bounce"]);
    expect(firstErrand(only).errand.how).toBe("bounce");
    expect(errandChaseAnswered(alone, only.state)).toBe(true);
    // A later answer from the address the bounce named is still told: the watch went on.
    const after = look(
      alone,
      only.state,
      [kindedAs(alone, indigoAnswer, "answer")],
      sentAt + 31 * hour
    );
    expect(after.told).toEqual([indigoAnswer.id]);
    const first = look(both, fresh(), [bounce(both)], sentAt + hour);
    expect(errandChaseAnswered(both, first.state)).toBe(true);
    const second = look(
      both,
      first.state,
      [kindedAs(both, bookingAck, "acknowledged")],
      sentAt + 2 * hour
    );
    // Booking.com is copied: its acknowledgement is a quiet change on the case card (EC2).
    expect(second.quietly).toEqual([bookingAck.id]);
  });

  it("places IndiGo's 'web check-in open ... ref XK4821' from its own domain nowhere, and its reply naming 4821 there", () => {
    const told = look(
      alone,
      fresh(),
      [kindedAs(alone, indigoAck, "acknowledged")],
      sentAt + hour
    );
    const parties = told.standing.parties.map(({ address, role, ref }) => ({
      address,
      role,
      ref,
    }));
    expect(parties[0]?.ref).toBe("4821");
    const fromIndigo = (
      id: string,
      subjectLine: string,
      snippet: string
    ): MailSeen => ({
      id,
      threadId: `other-${id}`,
      from: '"IndiGo" <noreply@goindigo.in>',
      subject: subjectLine,
      date: undefined,
      snippet,
      messageId: `<${id}@goindigo.in>`,
      labels: ["INBOX"],
      replyHeaders: {
        autoSubmitted: undefined,
        autoReply: undefined,
        precedence: undefined,
        inReplyTo: undefined,
        references: undefined,
        authenticationResults:
          "mx.google.com; dkim=pass header.i=@goindigo.in; dmarc=pass (p=REJECT) header.from=goindigo.in",
        failedRecipients: undefined,
        cc: undefined,
        listUnsubscribe: undefined,
        listId: undefined,
      },
      receivedAt: sentAt + 20 * hour,
    });
    const checkIn = fromIndigo(
      "web-check-in",
      "Web check-in is open for 6E 1043, ref XK4821",
      "Web check-in is now open for your flight to Sydney. Booking ref XK4821."
    );
    expect(
      placeErrandReply({ target: alone, parties, message: checkIn })
    ).toBeUndefined();
    const update = fromIndigo(
      "ticket-update",
      "Update on your request [#4821]",
      "Our team has looked into your question."
    );
    expect(
      placeErrandReply({ target: alone, parties, message: update })?.proof
    ).toBe("domain");
    // With no reference of theirs known yet, only our subject places it.
    expect(
      placeErrandReply({
        target: alone,
        parties: alone.errand.parties,
        message: update,
      })
    ).toBeUndefined();
    expect(
      placeErrandReply({
        target: alone,
        parties: alone.errand.parties,
        message: fromIndigo(
          "our-subject",
          `Re: ${subject}`,
          "Here is the answer."
        ),
      })?.proof
    ).toBe("domain");
  });
});

describe("a watch decoupled from what reads it (ae-decouple, AE97 and AE98)", () => {
  const indigo = "customer.relations@goindigo.in";
  const ours = "<CAErrand-decouple-01@mail.gmail.com>";
  const subject = "Connection at Delhi: self check-in and bags at immigration";
  const alone = monitorTargetSchema.parse({
    kind: "reply",
    from: indigo,
    threadId: "thread-decouple",
    mailbox: "google",
    chase: {
      at: sentAt + 3 * day,
      to: indigo,
      subject,
      inReplyTo: ours,
      sentAt,
    },
    errand: {
      ours: [ours],
      parties: [{ address: indigo, role: "to" }],
      subject,
      sentAt,
    },
  });
  if (alone.kind !== "reply" || alone.errand === undefined) {
    throw new Error("No watch.");
  }
  const watch: Watch = { ...alone, errand: alone.errand };
  const stamped =
    "mx.google.com; dkim=pass header.i=@goindigo.in; dmarc=pass (p=REJECT) header.from=goindigo.in";
  const mailOf = (input: {
    readonly id: string;
    readonly from: string;
    readonly subject: string;
    readonly hours: number;
    readonly headers?: Partial<NonNullable<MailSeen["replyHeaders"]>>;
  }): MailSeen => ({
    id: input.id,
    threadId: `other-${input.id}`,
    from: input.from,
    subject: input.subject,
    date: undefined,
    snippet: "Thank you for writing to us.",
    messageId: `<${input.id}@goindigo.in>`,
    labels: ["INBOX"],
    replyHeaders: {
      autoSubmitted: undefined,
      autoReply: undefined,
      precedence: undefined,
      inReplyTo: undefined,
      references: undefined,
      authenticationResults: undefined,
      failedRecipients: undefined,
      cc: undefined,
      listUnsubscribe: undefined,
      listId: undefined,
      ...input.headers,
    },
    receivedAt: sentAt + input.hours * hour,
  });
  const lookAt = (
    state: MonitorState,
    message: MailSeen,
    kind: KindedReply["kind"],
    hours: number
  ) => {
    const placed = placeErrandReply({
      target: watch,
      parties: watch.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    // A bounce is of the party code proved it of (`provenBounce`), as the sweep's kinding sets it.
    const party =
      kind === "bounce"
        ? provenBounce(placed, watch.errand.parties)
        : placed.party;
    return look(
      watch,
      state,
      [{ ...placed, party, kind, sure: true }],
      sentAt + hours * hour
    );
  };

  it.each(["answer", "declined"] as const)(
    "never counts a reply code proves automatic as answered, read as %s, so the chaser still fires (AE97)",
    (kind) => {
      const automatic = mailOf({
        id: `auto-${kind}`,
        from: '"IndiGo" <noreply@goindigo.in>',
        subject: "[#4821] We have received your request",
        hours: 0.2,
        headers: {
          inReplyTo: ours,
          references: ours,
          autoSubmitted: "auto-replied",
        },
      });
      const first = lookAt(fresh(), automatic, kind, 1);
      // Told, as every placed reply is, and nothing counted as answered.
      expect(first.told).toEqual([automatic.id]);
      expect(first.standing.parties[0]?.answeredAt).toBeUndefined();
      expect(errandChaseAnswered(watch, first.state)).toBe(false);
      expect(
        look(watch, first.state, [], sentAt + 3 * day + hour).chaseDue
      ).toBe(true);
    }
  );

  it("counts a person's answer and a proven bounce as answered (AE97)", () => {
    const person = mailOf({
      id: "person-answer",
      from: '"Priya S" <priya.s@goindigo.in>',
      subject: `Re: ${subject}`,
      hours: 30,
      headers: { inReplyTo: ours, references: ours },
    });
    const told = lookAt(fresh(), person, "answer", 31);
    expect(errandChaseAnswered(watch, told.state)).toBe(true);
    const bounce = mailOf({
      id: "bounce-decouple",
      from: '"Mail Delivery Subsystem" <mailer-daemon@googlemail.com>',
      subject: "Delivery Status Notification (Failure)",
      hours: 0.1,
      headers: {
        inReplyTo: ours,
        references: ours,
        autoSubmitted: "auto-replied",
        failedRecipients: indigo,
        authenticationResults:
          "mx.google.com; dkim=pass header.i=@googlemail.com; dmarc=pass (p=REJECT) header.from=googlemail.com",
      },
    });
    const bounced = lookAt(fresh(), bounce, "bounce", 1);
    expect(errandChaseAnswered(watch, bounced.state)).toBe(true);
  });

  it.each([
    [`Re: ${subject}`, true],
    [`RE:  re: ${subject.toUpperCase()}`, true],
    [`Fwd: [Case 31338] ${subject}`, true],
    [`${subject} (Ref: Q-77120)`, true],
    [`  ${subject.replaceAll(" ", "   ")}  `, true],
    // Words shared, never the subject: no longer placed (AE98).
    ["Re: Connection at Delhi: self check-in", false],
    [`Your case reference number: AB12345 - ${subject}`, false],
    ["Delhi immigration: bags and self check-in at the connection", false],
  ] as const)(
    "places a mail from the party's own domain titled %j by our subject only when it is ours (AE98): %s",
    (subjectLine, placed) => {
      const message = mailOf({
        id: "by-subject",
        from: '"IndiGo" <help@goindigo.in>',
        subject: subjectLine,
        hours: 5,
        headers: { authenticationResults: stamped },
      });
      expect(
        placeErrandReply({
          target: watch,
          parties: watch.errand.parties,
          message,
        })?.proof
      ).toBe(placed ? "domain" : undefined);
    }
  );

  it.each([
    { listUnsubscribe: "<mailto:unsubscribe@goindigo.in>" },
    { listId: "<offers.goindigo.in>" },
  ])(
    "never places a list's mail by its domain, our subject and all: %j (AE98)",
    (headers) => {
      const message = mailOf({
        id: "list-mail",
        from: '"IndiGo" <updates@goindigo.in>',
        subject: `Re: ${subject}`,
        hours: 5,
        headers: { authenticationResults: stamped, ...headers },
      });
      expect(
        placeErrandReply({
          target: watch,
          parties: watch.errand.parties,
          message,
        })
      ).toBeUndefined();
      // By the thread or our Message-ID it is still placed: a list header never hides a reply.
      expect(
        placeErrandReply({
          target: watch,
          parties: watch.errand.parties,
          message: {
            ...message,
            replyHeaders: message.replyHeaders && {
              ...message.replyHeaders,
              inReplyTo: ours,
            },
          },
        })?.proof
      ).toBe("references");
    }
  );
});

describe("a send that asks something", () => {
  it.each([
    ["Does my connection at Delhi need self check-in?", true],
    ["Please confirm whether bags are collected at immigration.", true],
    ["Kindly advise on the transfer.", true],
    ["Thanks, that's all sorted.\n> Do you need anything else?", false],
    ["Thank you for your help.", false],
  ])("%j asks: %s", (body, asks) => {
    expect(asksSomething(body)).toBe(asks);
  });
});

describe("who an open errand waits on, for the reconnect line (ae-r2, AE61)", () => {
  const indigo = {
    address: "customer.relations@goindigo.in",
    role: "to" as const,
  };
  const parties = [
    indigo,
    { address: "support@booking.com", role: "cc" as const },
  ];
  const target: Watch = {
    kind: "reply",
    from: "customer.relations@goindigo.in",
    threadId: "thread-awaited",
    mailbox: "google",
    errand: { ours: ["<CAours@mail.gmail.com>"], parties, sentAt },
  };
  const from = (kind: KindedReply["kind"]): KindedReply => {
    const message: MailSeen = {
      id: `indigo-${kind}`,
      threadId: "thread-awaited",
      from: '"Priya S" <priya.s@goindigo.in>',
      subject: "Re: hi",
      date: undefined,
      labels: ["INBOX"],
      receivedAt: sentAt + day,
    };
    const placed = placeErrandReply({ target, parties, message });
    if (!placed) throw new Error("Not placed.");
    return { ...placed, kind, sure: true };
  };

  it("is the first To party still waiting, by its domain's name, never a CC desk", () => {
    expect(errandAwaited(target, fresh(target))).toBe("Goindigo");
  });

  it("is nobody once every To party has answered, even with a CC desk still silent", () => {
    const { state } = look(target, fresh(), [from("answer")], sentAt + day);
    expect(errandAwaited(target, state)).toBeUndefined();
  });

  it("is waited on after an acknowledgement, which answers nothing", () => {
    const { state } = look(
      target,
      fresh(),
      [from("acknowledged")],
      sentAt + day
    );
    expect(errandAwaited(target, state)).toBe("Goindigo");
  });

  it("names nobody at an open mailbox, whose domain is no one's", () => {
    const personal: Watch = {
      ...target,
      errand: {
        ...target.errand,
        parties: [{ address: "landlord.raj@gmail.com", role: "to" }],
      },
    };
    expect(errandAwaited(personal, fresh(personal))).toBeUndefined();
  });
});

/** A log's merged fields, to compare two orders of merging (seen ids as a set). */
function canonical(state: MonitorState) {
  return {
    readings: state.reply?.errand?.readings,
    historyId: state.reply?.errand?.historyId,
    read: state.reply?.errand?.read,
    seen: [...(state.reply?.seen ?? [])].toSorted(),
    chase: state.reply?.chase,
    since: state.reply?.since,
  };
}

describe("the log merged and read (core-build, AE121 to AE139; I2, I3)", () => {
  const indigo = "customer.relations@goindigo.in";
  const booking = "support@booking.com";
  const ours = "<CAErrand-core-01@mail.gmail.com>";
  const target: Watch = {
    kind: "reply",
    from: indigo,
    threadId: "thread-core",
    mailbox: "google",
    chase: {
      at: sentAt + 3 * day,
      to: indigo,
      subject: "Connection",
      inReplyTo: ours,
      sentAt,
    },
    errand: {
      ours: [ours],
      parties: [
        { address: indigo, role: "to" },
        { address: booking, role: "cc" },
      ],
      subject: "Connection",
      sentAt,
    },
  };
  const readingAt = (
    id: string,
    minutes: number,
    kind: KindedReply["kind"],
    automatic = false
  ): ErrandReading => {
    const message: MailSeen = {
      id,
      threadId: "thread-core",
      from: automatic
        ? '"IndiGo" <noreply@goindigo.in>'
        : '"Priya S" <priya.s@goindigo.in>',
      subject: "Re: Connection",
      date: undefined,
      labels: ["INBOX"],
      receivedAt: sentAt + minutes * 60_000,
      replyHeaders: {
        autoSubmitted: automatic ? "auto-replied" : undefined,
        autoReply: undefined,
        precedence: undefined,
        inReplyTo: ours,
        references: ours,
        authenticationResults: undefined,
        failedRecipients: undefined,
        cc: undefined,
        listUnsubscribe: undefined,
        listId: undefined,
      },
    };
    const placed = placeErrandReply({
      target,
      parties: target.errand.parties,
      message,
    });
    if (!placed) throw new Error("Not placed.");
    return readingOf({
      reply: { ...placed, kind, sure: true },
      ours: target.errand.ours,
      now: sentAt,
    });
  };

  it("keeps a reading's first write and its `toldAt` once set, whatever a later or stale look merges (I3)", () => {
    const one = readingAt("one", 10, "answer");
    const first = mergeErrandLook(
      fresh(),
      { readings: { one }, now: sentAt },
      target
    );
    const told = mergeErrandLook(
      first,
      { told: { one: sentAt + 11 * 60_000 }, now: sentAt },
      target
    );
    // A stale look that read the same mail again, with another reading of it and no mark.
    const stale = mergeErrandLook(
      told,
      {
        readings: { one: { ...one, kind: "declined" } },
        told: { one: sentAt + 99 * 60_000 },
        now: sentAt,
      },
      target
    );
    const kept = stale.reply?.errand?.readings?.one;
    expect(kept?.kind).toBe("answer");
    expect(kept?.toldAt).toBe(sentAt + 11 * 60_000);
    expect(errandStanding(target, stale).owed).toEqual([]);
  });

  it("comes to the same log whichever order its looks merge in, and only moves its counter forward (I3)", () => {
    const looks: readonly ErrandLook[] = [
      {
        readings: { a: readingAt("a", 5, "acknowledged", true) },
        seen: ["a", "x"],
        historyId: "120",
        okAt: sentAt + 6 * 60_000,
        now: sentAt + 6 * 60_000,
      },
      {
        readings: { b: readingAt("b", 9, "answer") },
        seen: ["b"],
        historyId: "95",
        failed: { at: sentAt + 7 * 60_000, reason: "read" },
        now: sentAt + 7 * 60_000,
      },
      { told: { a: sentAt + 8 * 60_000 }, chaseToldFor: sentAt, now: sentAt },
      {
        readings: { c: readingAt("c", 30, "answer") },
        historyId: "130",
        okAt: sentAt + 31 * 60_000,
        drafts: { [String(sentAt + 3 * day)]: "Hello again" },
        now: sentAt + 31 * 60_000,
      },
    ];
    // Every order in which a mark comes after the reading it marks, as a line is only ever
    // reserved after its reading was committed (step 4 before step 5).
    const orders = [
      [0, 1, 2, 3],
      [3, 1, 0, 2],
      [1, 3, 0, 2],
      [0, 2, 3, 1],
      [3, 0, 1, 2],
    ];
    const results = orders.map((order) => {
      let state = fresh();
      for (const index of order) {
        const each = looks[index];
        if (each !== undefined) state = mergeErrandLook(state, each, target);
      }
      return state;
    });
    for (const result of results) {
      expect(canonical(result)).toEqual(canonical(results[0] ?? fresh()));
    }
    expect(results[0]?.reply?.errand?.historyId).toBe("130");
    // Its last read went through after the failure: not parked.
    expect(results[0]?.reply?.errand?.read?.reason).toBeUndefined();
  });

  it("drops a chaser's words once the row's own [Send] went for that time, and never one still to send (AE137)", () => {
    const at = sentAt + 3 * day;
    const withDraft = mergeErrandLook(
      fresh(),
      { drafts: { [String(at)]: "Hello again" }, now: sentAt },
      target
    );
    expect(withDraft.reply?.chase?.drafts?.[String(at)]).toBe("Hello again");
    const sent: Watch = {
      ...target,
      chase: target.chase && { ...target.chase, sentFor: at },
    };
    expect(
      mergeErrandLook(withDraft, { now: sentAt }, sent).reply?.chase?.drafts
    ).toBeUndefined();
  });

  it("prunes only proven-automatic repeats past its soft limit: never a reading still owed, never an answer (AE134)", () => {
    let state = mergeErrandLook(
      fresh(),
      {
        readings: { first: readingAt("first", 1, "acknowledged", true) },
        now: sentAt,
      },
      target
    );
    state = mergeErrandLook(
      state,
      { told: { first: sentAt }, now: sentAt },
      target
    );
    const repeats: Record<string, ErrandReading> = {};
    for (let index = 0; index < errandReadingsMost + 10; index += 1) {
      repeats[`repeat-${String(index)}`] = readingAt(
        `repeat-${String(index)}`,
        2 + index,
        "acknowledged",
        true
      );
    }
    state = mergeErrandLook(
      state,
      {
        readings: {
          ...repeats,
          answer: readingAt("answer", 500, "answer"),
        },
        now: sentAt,
      },
      target
    );
    const kept = state.reply?.errand?.readings ?? {};
    expect(Object.keys(kept).length).toBe(errandReadingsMost);
    expect(kept.first).toBeDefined();
    expect(kept.answer).toBeDefined();
    const standing = errandStanding(target, state);
    expect(standing.owed.map(({ key }) => key)).toEqual(["answer"]);
    expect(standing.parties[0]?.answeredAt).toBe(sentAt + 500 * 60_000);
  });

  it("reads a chain's step as answered only by lines the person was told (AE139)", () => {
    const state = mergeErrandLook(
      fresh(),
      { readings: { answer: readingAt("answer", 30, "answer") }, now: sentAt },
      target
    );
    expect(errandStanding(target, state).toAnswered).toBe(true);
    // Its line still held for the morning: the chain waits for it.
    expect(errandToAnswered(target, state)).toBe(false);
    const told = mergeErrandLook(
      state,
      { told: { answer: sentAt + hour }, now: sentAt },
      target
    );
    expect(errandToAnswered(target, told)).toBe(true);
  });

  it("counts a reply for the question asked before it arrived, by the time taken before the send (AE135)", () => {
    // The follow-up's time is taken before it went: a bounce the mailbox stamped a second after
    // the send is after the question, and counts for it.
    const followed = errandFollowUp(target, {
      messageId: "<CAErrand-core-02@mail.gmail.com>",
      parties: [{ address: indigo, role: "to" }],
      sentAt: sentAt + 2 * hour,
    });
    const ack = readingAt("after", 120 + 1 / 60, "acknowledged", true);
    const state = mergeErrandLook(
      mergeErrandLook(
        fresh(),
        {
          readings: { before: readingAt("before", 5, "acknowledged", true) },
          told: { before: sentAt },
          now: sentAt,
        },
        followed
      ),
      { readings: { after: ack }, now: sentAt },
      followed
    );
    // The first acknowledgement was to the first question: this one is the new question's, told.
    expect(errandStanding(followed, state).owed.map(({ key }) => key)).toEqual([
      "after",
    ]);
  });

  it("finds the chaser due once per chase time, its line marked after it went (AE136)", () => {
    const at = sentAt + 3 * day;
    const standing = errandStanding(target, fresh());
    expect(errandChaseDue(target, fresh(), standing, at + 1)).toBe(true);
    const fired = mergeErrandLook(
      fresh(),
      { chaseToldFor: at, now: at },
      target
    );
    expect(
      errandChaseDue(target, fired, errandStanding(target, fired), at + 1)
    ).toBe(false);
    // They set it again for later: a new chase time, which fires in its turn.
    const later: Watch = {
      ...target,
      chase: target.chase && {
        ...target.chase,
        at: at + day,
        namedAt: at + hour,
      },
    };
    expect(
      errandChaseDue(later, fired, errandStanding(later, fired), at + day + 1)
    ).toBe(true);
  });
});

/** Priya's answer read at `at`, its line told at `toldAt` where given. */
function storedAnswer(at: number, toldAt?: number): ErrandReading {
  const reading: ErrandReading = {
    at,
    from: "priya.s@goindigo.in",
    who: "Priya S",
    proof: "thread",
    kind: "answer",
    sure: true,
    automatic: false,
  };
  return toldAt === undefined ? reading : { ...reading, toldAt };
}

/**
 * A state whose log holds these readings as stored, and beside them entries an earlier build wrote
 * (`stale`, by key), which do not parse as readings: what the schema reads.
 */
function storedState(
  readings: Readonly<Record<string, ErrandReading>>,
  stale: readonly (readonly [string, object])[] = []
) {
  return {
    reply: {
      since: 0,
      seen: [],
      errand: {
        readings: Object.fromEntries([...Object.entries(readings), ...stale]),
      },
    },
  };
}

describe("a log as stored, entry by entry (core-last, AE155)", () => {
  it("drops only the entry that does not parse, never the whole log", () => {
    const parsed = monitorStateSchema.parse(
      storedState({ "answer-1": storedAnswer(1), "": storedAnswer(2) }, [
        ["old-1", { at: "yesterday" }],
      ])
    );
    expect(parsed.reply?.errand?.readings).toEqual({
      "answer-1": storedAnswer(1),
    });
  });

  it("past the hard most, the oldest told go and every owed one stays", () => {
    const readings = Object.fromEntries(
      Array.from({ length: errandReadingsHardMost + 2 }, (_, index) => [
        `r-${String(index)}`,
        index < 3 ? storedAnswer(index, index + 1) : storedAnswer(index),
      ])
    );
    const kept = monitorStateSchema.parse(storedState(readings)).reply?.errand
      ?.readings;
    expect(Object.keys(kept ?? {})).toHaveLength(errandReadingsHardMost);
    expect(kept?.["r-0"]).toBeUndefined();
    expect(kept?.["r-1"]).toBeUndefined();
    expect(kept?.["r-2"]).toBeDefined();
  });

  it("a log that is not a record at all reads as no readings", () => {
    const parsed = monitorStateSchema.parse({
      reply: { since: 0, seen: [], errand: { readings: "x", historyId: "9" } },
    });
    expect(parsed.reply?.errand?.readings).toBeUndefined();
    expect(parsed.reply?.errand?.historyId).toBe("9");
  });
});
