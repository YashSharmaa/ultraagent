import { describe, expect, it } from "vitest";
import { auditEventTypes } from "../../audit/events";
import { foldsInAnswer, recordLine, rowsThatCouldBe } from "../record-words";

const ending = (decision: string | null) =>
  recordLine({ type: "action.irreversible_done", decision });
const line = (reasonCode: string | null) =>
  recordLine({ type: "send.proactive", reasonCode });
const closed = (decision: string) =>
  recordLine({ type: "rights.request_closed", decision });

describe("the ledger in plain words", () => {
  it("has its own sentence for every type there is", () => {
    expect(
      auditEventTypes.filter((type) =>
        recordLine({ type }).startsWith("Recorded:")
      )
    ).toEqual([]);
  });

  it("still reports a row it has no words for, because a row is what happened", () => {
    expect(recordLine({ type: "something.new" })).toBe(
      "Recorded: something.new."
    );
  });

  describe("an irreversible call's one ending row", () => {
    it("says finished only when it finished", () => {
      expect(ending("completed")).toBe(
        "Finished something that can't be undone."
      );
      for (const decision of [
        "rejected",
        "failed",
        "interrupted",
        "abandoned",
        "unknown",
        null,
      ]) {
        expect(ending(decision)).not.toMatch(/finished something/iu);
      }
    });

    it("says it did not go ahead when they said no", () => {
      expect(ending("rejected")).toBe(
        "Did not go ahead with something that can't be undone."
      );
    });

    it("does not claim nothing happened when a call failed part way", () => {
      expect(ending("failed")).not.toMatch(/did not go ahead/iu);
    });
  });

  describe("something we started", () => {
    it("reads as what they set up, and not as if nobody asked", () => {
      expect(line("reminder")).toBe("Set out to send you a reminder you set.");
      expect(line("reminder_no_health")).toBe(
        "Set out to send you a reminder you set."
      );
      expect(line("report")).not.toMatch(/without being asked/iu);
    });

    it("still says so when nobody did", () => {
      expect(line("help")).toBe("Set out to message you without being asked.");
      expect(line(null)).toBe("Set out to message you without being asked.");
    });
  });

  it("words a request by how it ended", () => {
    expect(closed("answered")).toBe(
      "Finished a request from you about your data."
    );
    expect(closed("cancelled")).toMatch(/as you said/u);
    expect(closed("not_asked")).not.toMatch(/finished/iu);
  });

  it("folds only what says the same thing on every call", () => {
    expect(foldsInAnswer("policy.exception_used")).toBe(true);
    expect(foldsInAnswer("approval.granted")).toBe(false);
    expect(foldsInAnswer("action.irreversible_done")).toBe(false);
  });
});

describe("whether one thing was done (decision WQ1)", () => {
  const rows = [
    { type: "disclosure.first_sent" },
    { type: "task.started" },
    { type: "judge.verdict" },
    { type: "send.proactive", reasonCode: "reminder" },
    { type: "policy.exception_used" },
  ];

  it("finds nothing that could be a send, a payment or a booking in a record with none", () => {
    expect(rowsThatCouldBe("sent", rows)).toEqual([]);
    expect(rowsThatCouldBe("paid", rows)).toEqual([]);
    expect(rowsThatCouldBe("booked", rows)).toEqual([]);
  });

  it("keeps every row of that kind, and every irreversible call that was not a no", () => {
    const sent = { type: "send.third_party" };
    const done = { type: "action.irreversible_done", decision: "completed" };
    const unknown = { type: "action.irreversible_done", decision: "unknown" };
    const refused = { type: "action.irreversible_done", decision: "rejected" };
    const bought = { type: "purchase.submitted" };
    const all = [...rows, sent, done, unknown, refused, bought];
    expect(rowsThatCouldBe("sent", all)).toEqual([sent, done, unknown]);
    expect(rowsThatCouldBe("booked", all)).toEqual([done, unknown, bought]);
    expect(rowsThatCouldBe("paid", all)).toEqual([done, unknown, bought]);
  });

  // Acceptance scenario 32: "did you send that correction to Northwind?" got five unnamed
  // "can't be undone" rows, two of them the calendar hold of scenario 17, where nothing was sent.
  // Its cold check: a hold is no send only where its row shows nobody else was on it, since the
  // calendar itself emails the guests of an event made, changed or deleted.
  it("leaves out of a send only a call whose row shows it reached nobody, and names each row by what it was (SXS2-C2-15)", () => {
    const hold = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "calendar-create-event",
      targetRef: "call-1",
      itemCount: 0,
    };
    const moved = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "calendar-update-event",
      targetRef: "call-2",
      itemCount: 0,
    };
    const unconnected = {
      type: "action.irreversible_stopped",
      decision: "failed",
      reasonCode: "calendar-create-event",
      targetRef: "call-3",
    };
    const justThem = [...rows, hold, moved];
    expect(rowsThatCouldBe("sent", justThem)).toEqual([]);
    // One that stopped keeps no count, so it could have reached someone, and is said.
    const calendar = [...justThem, unconnected];
    expect(rowsThatCouldBe("sent", calendar)).toEqual([unconnected]);
    expect(rowsThatCouldBe("paid", calendar)).toEqual([]);
    expect(rowsThatCouldBe("booked", calendar)).toEqual([
      hold,
      moved,
      unconnected,
    ]);
    expect(recordLine(hold)).toBe("Added an event to your calendar.");
    expect(recordLine(moved)).toBe("Changed an event on your calendar.");
    expect(recordLine(unconnected)).toBe(
      "Tried adding an event to your calendar, and it did not finish."
    );
    // An email that went is one row, named, and its ending row is not said twice.
    const went = {
      type: "send.third_party",
      reasonCode: "gmail-send",
      targetRef: "call-4",
    };
    const ended = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "gmail-send",
      targetRef: "call-4",
    };
    const failed = {
      type: "action.irreversible_stopped",
      decision: "failed",
      reasonCode: "outlook-send",
      targetRef: "call-5",
    };
    expect(rowsThatCouldBe("sent", [...justThem, went, ended, failed])).toEqual(
      [went, failed]
    );
    expect(recordLine(went)).toBe("Sent an email for you.");
    expect(recordLine(failed)).toBe(
      "Tried sending an email, and it did not finish."
    );
    // A tool nothing here names the acts of could have been anything, so it still counts.
    const unnamed = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "a-tool-added-later",
    };
    expect(rowsThatCouldBe("sent", [unnamed])).toEqual([unnamed]);
    expect(recordLine(unnamed)).toBe(
      "Finished something that can't be undone."
    );
  });

  it("counts for a send every call that could have reached someone: guests, a delete, a share, a payment, an older row (was not)", () => {
    const invited = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "calendar-create-event",
      targetRef: "call-6",
      itemCount: 2,
    };
    const movedWithGuest = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "outlook-calendar-update-event",
      targetRef: "call-7",
      itemCount: 1,
    };
    // Its result shows nobody, and the calendar tells anyone invited to it.
    const deleted = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "calendar-delete-event",
      targetRef: "call-8",
    };
    // Kept before rows counted guests: nothing on it says nobody was invited.
    const olderHold = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "calendar-create-event",
      targetRef: "call-9",
    };
    const shared = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "share_page",
      targetRef: "call-10",
    };
    const paid = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "pay_by_upi",
      targetRef: "call-11",
    };
    // A count on a tool that sends never says it reached nobody.
    const sendWithCount = {
      type: "action.irreversible_done",
      decision: "completed",
      reasonCode: "circle-propose-time",
      targetRef: "call-12",
      itemCount: 0,
    };
    const all = [
      invited,
      movedWithGuest,
      deleted,
      olderHold,
      shared,
      paid,
      sendWithCount,
    ];
    expect(rowsThatCouldBe("sent", all)).toEqual(all);
    expect(recordLine(invited)).toBe(
      "Added an event to your calendar and invited 2 guests."
    );
    expect(recordLine(movedWithGuest)).toBe(
      "Changed an event on your calendar, and its 1 guest was told."
    );
    expect(recordLine(deleted)).toBe(
      "Deleted an event from your calendar, and anyone invited to it was told."
    );
    expect(recordLine(olderHold)).toBe("Added an event to your calendar.");
    expect(recordLine(shared)).toBe("Shared something of yours.");
    expect(recordLine(paid)).toBe("Made a payment for you.");
  });

  it('answers "did you update HubSpot?" from the record\'s changes in their accounts (XD14)', () => {
    expect(rowsThatCouldBe("updated", rows)).toEqual([]);
    const changed = { type: "connector.write", reasonCode: "crm-update" };
    const sent = { type: "send.third_party" };
    expect(rowsThatCouldBe("updated", [...rows, changed, sent])).toEqual([
      changed,
    ]);
    expect(recordLine(changed)).toBe(
      "Changed a record in your CRM, after your yes."
    );
  });
});
