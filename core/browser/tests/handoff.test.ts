/**
 * The handoff's rules on their own: every move a link can make and every timer, the result the
 * worker's model gets (never holding what they typed, over many made-up canaries), the reason
 * checked against the page, and what a chat word means while it is open. The market matrix runs
 * against the real config in tests/control-plane/handoff-policy.test.ts.
 */
import { describe, expect, it } from "vitest";
import {
  chatEvent,
  chatWordOf,
  dueAt,
  extendedEnd,
  handoffEvents,
  handoffNotes,
  handoffOutcomes,
  handoffStates,
  handoffSummary,
  handoffTimers,
  isOpenState,
  nextState,
  outcomeOfState,
  reasonShown,
  settledStateOf,
} from "../handoff";
import type { HandoffEvent, HandoffState } from "../handoff";
import type { PageSnapshot } from "../../ports/browser";

const events: readonly HandoffEvent[] = handoffEvents;

describe("the states a link moves through", () => {
  it("moves only as the table says, and a final state never moves again", () => {
    const expected: Readonly<
      Record<HandoffState, Partial<Record<HandoffEvent, HandoffState>>>
    > = {
      offered: {
        open: "opened",
        stop: "cancelled",
        link_ran_out: "expired",
        browser_gone: "gone",
      },
      opened: {
        move_device: "opened",
        hand_back: "returned",
        finish_myself: "finished_by_person",
        stop: "cancelled",
        session_ran_out: "expired",
        idle_out: "abandoned",
        browser_gone: "gone",
      },
      returned: {},
      finished_by_person: {},
      cancelled: {},
      expired: {},
      abandoned: {},
      gone: {},
    };
    for (const state of handoffStates) {
      for (const event of events) {
        expect(nextState(state, event), `${state} + ${event}`).toBe(
          expected[state][event]
        );
      }
    }
  });

  it("names an outcome for every final state and none for an open one", () => {
    for (const state of handoffStates) {
      expect(outcomeOfState(state) === undefined).toBe(isOpenState(state));
    }
    for (const outcome of handoffOutcomes) {
      expect(outcomeOfState(settledStateOf[outcome])).toBe(outcome);
    }
  });
});

describe("timers", () => {
  const opened = Date.parse("2026-11-10T12:00:00Z");
  const openClock = {
    state: "opened" as const,
    linkExpiresAt: opened + handoffTimers.linkMs,
    sessionEndsAt: opened + handoffTimers.sessionMs,
    lastInputAt: opened,
  };

  it("runs a link out after ten minutes unopened, and not before", () => {
    const clock = {
      state: "offered" as const,
      linkExpiresAt: opened + 600_000,
    };
    expect(dueAt(clock, opened + 599_999)).toBeUndefined();
    expect(dueAt(clock, opened + 600_000)).toEqual({
      kind: "end",
      event: "link_ran_out",
    });
  });

  it("asks if they are still there at 4 minutes idle and abandons at 6, never resuming", () => {
    expect(dueAt(openClock, opened + 3 * 60_000)).toBeUndefined();
    expect(dueAt(openClock, opened + 4 * 60_000)).toEqual({
      kind: "say",
      line: "still_there",
    });
    expect(dueAt(openClock, opened + 6 * 60_000)).toEqual({
      kind: "end",
      event: "idle_out",
    });
    expect(nextState("opened", "idle_out")).toBe("abandoned");
    expect(nextState("abandoned", "hand_back")).toBeUndefined();
  });

  it("warns with three minutes left and ends at the cap", () => {
    const busy = { ...openClock, lastInputAt: opened + 12 * 60_000 };
    expect(dueAt(busy, opened + 12 * 60_000)).toEqual({
      kind: "say",
      line: "time_left",
    });
    expect(dueAt(busy, opened + 15 * 60_000)).toEqual({
      kind: "end",
      event: "session_ran_out",
    });
  });

  it("gives a dropped socket 90 seconds of quiet grace before saying pick it up", () => {
    const dropped = {
      ...openClock,
      lastInputAt: opened + 60_000,
      droppedAt: opened + 60_000,
    };
    expect(dueAt(dropped, opened + 60_000 + 89_999)).toBeUndefined();
    expect(dueAt(dropped, opened + 60_000 + 90_000)).toEqual({
      kind: "say",
      line: "pick_up",
    });
  });

  it("extends once by ten minutes, never past the browser's own cap", () => {
    const end = openClock.sessionEndsAt;
    expect(extendedEnd(openClock, end + 3_600_000)).toBe(end + 600_000);
    expect(extendedEnd(openClock, end + 60_000)).toBe(end + 60_000);
    expect(
      extendedEnd({ ...openClock, extended: true }, end + 3_600_000)
    ).toBeUndefined();
    expect(
      extendedEnd({ ...openClock, state: "offered" }, end + 3_600_000)
    ).toBeUndefined();
  });
});

const quiet: PageSnapshot["signals"] = {
  captcha: false,
  twoFactor: false,
  login: false,
  blocked: false,
  legalNotice: false,
  canvas: false,
};

function page(
  partial: Partial<Pick<PageSnapshot, "text" | "elements">> & {
    readonly signals?: Partial<PageSnapshot["signals"]>;
  }
): Pick<PageSnapshot, "signals" | "text" | "elements"> {
  return {
    text: partial.text ?? "",
    elements: partial.elements ?? [],
    signals: { ...quiet, ...partial.signals },
  };
}

describe("the reason, checked against the page", () => {
  it("hands over for a CAPTCHA, a code or a login only when the page shows one", () => {
    expect(reasonShown("captcha", page({}))).toBe(false);
    expect(reasonShown("captcha", page({ signals: { captcha: true } }))).toBe(
      true
    );
    expect(reasonShown("two_factor", page({}))).toBe(false);
    expect(
      reasonShown("two_factor", page({ signals: { twoFactor: true } }))
    ).toBe(true);
    expect(reasonShown("login", page({}))).toBe(false);
    expect(reasonShown("login", page({ signals: { login: true } }))).toBe(true);
  });

  it("takes 3-D Secure from a code field or the bank's own words, and details from a field", () => {
    expect(reasonShown("three_ds", page({ text: "Your basket" }))).toBe(false);
    expect(
      reasonShown(
        "three_ds",
        page({ text: "Verified by Visa: approve it in your app" })
      )
    ).toBe(true);
    expect(reasonShown("details", page({}))).toBe(false);
    expect(
      reasonShown(
        "details",
        page({
          elements: [
            { ref: "e1", role: "textbox", name: "Email", fieldKind: "email" },
          ],
        })
      )
    ).toBe(true);
  });
});

/** A small seeded generator, so the property run is the same every time. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x1_00_00_00_00;
  };
}

describe("what the model gets afterwards", () => {
  it("never holds a canary the person typed, over 2,000 made-up hand-backs", () => {
    const random = seeded(2026);
    for (let run = 0; run < 2000; run += 1) {
      const canary = `cnry${Math.floor(random() * 1e12).toString(36)}`;
      const summary = handoffSummary({
        outcome: handoffOutcomes[run % handoffOutcomes.length] ?? "handed_back",
        reason: "login",
        // A reset token in the path or the query is never repeated.
        pageUrl: `https://shop.example.com/reset/${canary}?code=${canary}`,
        heldMs: Math.floor(random() * 900_000),
        page: {
          url: `https://shop.example.com/account/${canary}?t=${canary}`,
          title: "Your account",
          signals: {
            captcha: false,
            twoFactor: false,
            login: false,
            blocked: false,
            legalNotice: false,
            canvas: false,
          },
        },
        filled: 2,
        pressed: { label: "Sign in", origin: "https://shop.example.com" },
      });
      expect(JSON.stringify(summary)).not.toContain(canary);
    }
  });

  it("is the fixed template: origin and framed title, booleans, a field count and the press", () => {
    const summary = handoffSummary({
      outcome: "handed_back",
      reason: "login",
      pageUrl: "https://www.example.com/login?next=/x",
      heldMs: 125_000,
      page: {
        url: "https://www.example.com/account?id=7",
        title: "Hi <b>there</b>",
        signals: {
          captcha: false,
          twoFactor: true,
          login: false,
          blocked: false,
          legalNotice: false,
          canvas: false,
        },
      },
      filled: 2,
      pressed: { label: "Confirm booking", origin: "https://www.example.com" },
    });
    expect(summary).toEqual({
      outcome: "handed_back",
      reason: "login",
      site: "example.com",
      minutes: 2,
      page_now: {
        origin: "https://www.example.com",
        title: "<page_data>Hi ‹b›there‹/b›</page_data>",
      },
      still_showing: { login: false, captcha: false, code: true },
      fields_they_filled: 2,
      they_pressed: {
        label: "<page_data>Confirm booking</page_data>",
        commits: true,
      },
      note: handoffNotes.handed_back,
    });
    expect(summary.note).toContain("hidden from you");
  });

  it("says only the fixed note for every other ending", () => {
    for (const outcome of handoffOutcomes.filter((o) => o !== "handed_back")) {
      const summary = handoffSummary({
        outcome,
        reason: "captcha",
        pageUrl: "https://example.com/a",
        heldMs: 0,
      });
      expect(Object.keys(summary).toSorted()).toEqual(
        ["minutes", "note", "outcome", "reason", "site"].toSorted()
      );
    }
  });
});

describe("chat words while it is open", () => {
  it("reads done and stop from the word list, and ok is never a hand-back", () => {
    expect(chatWordOf("Done")).toBe("done");
    expect(chatWordOf("ho gaya")).toBe("done");
    expect(chatWordOf("stop!")).toBe("stop");
    expect(chatWordOf("cancel")).toBe("stop");
    expect(chatWordOf("ok")).toBeUndefined();
    expect(chatWordOf("sure")).toBeUndefined();
    expect(chatWordOf("okay.")).toBeUndefined();
    expect(chatWordOf("you do it")).toBe("you_do_it");
    expect(chatWordOf("I'll finish it myself")).toBe("mine");
    expect(chatWordOf("what's the weather")).toBeUndefined();
  });

  it("asks a quick decision about a sound-alike instead of guessing", () => {
    expect(chatWordOf("dumb")).toBe("ask");
    expect(chatWordOf("stuff")).toBe("ask");
  });

  it("hands back on done only once it was opened, and stop always ends it", () => {
    expect(chatEvent("done", "opened")).toBe("hand_back");
    expect(chatEvent("done", "offered")).toBe("say_open_first");
    expect(chatEvent("stop", "offered")).toBe("stop");
    expect(chatEvent("stop", "opened")).toBe("stop");
    expect(chatEvent("stop", "returned")).toBeUndefined();
    expect(chatEvent("you_do_it", "opened")).toBe("say_check_only_you");
    expect(chatEvent("more_time", "opened")).toBe("extend");
  });
});
