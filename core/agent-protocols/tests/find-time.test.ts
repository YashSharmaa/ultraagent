/**
 * Finding a time with someone, the pure half (agents round 2, s1; AGR-s1-1 to AGR-s1-3): an address
 * read from the person's words, which agent requests a few free times answer, the times as the
 * other side reads them (their clock and the exact instant, nothing else), where an errand stands
 * after its route's send, a peer's pause read as a question for the person and never a yes, and
 * the one status line drawn from the record. Made-up names and domains.
 */
import { describe, expect, it } from "vitest";
import {
  answeredWithTimes,
  filled,
  meetAddressOf,
  meetStatusLine,
  peerAsksThePerson,
  stageAfterSend,
  timesSaid,
} from "@core/agent-protocols/find-time";
import { peerTaskStates } from "@core/ports/agent-peers";

describe("how to reach someone, from their words", () => {
  it("reads an email address with its own domain, a bare domain, and nothing else", () => {
    expect(meetAddressOf("Priya@Assist.Example")).toEqual({
      email: "priya@assist.example",
      domain: "assist.example",
    });
    expect(meetAddressOf("https://agents.peer.example/")).toEqual({
      domain: "agents.peer.example",
    });
    expect(meetAddressOf("Priya")).toEqual({});
    expect(meetAddressOf("not an @ address")).toEqual({});
    expect(meetAddressOf(undefined)).toEqual({});
    // A private name or an address literal is never a domain an agent could be at.
    expect(meetAddressOf("printer.local")).toEqual({});
    expect(meetAddressOf("10.0.0.1")).toEqual({});
  });
});

describe("which agent requests a few free times answer", () => {
  it("is a meeting request or an ask for availability, and nothing else", () => {
    expect(answeredWithTimes("request-meeting")).toBe(true);
    expect(answeredWithTimes("ask-availability")).toBe(true);
    expect(answeredWithTimes("send-offer")).toBe(false);
    expect(answeredWithTimes(undefined)).toBe(false);
    expect(answeredWithTimes("request-meeting ")).toBe(false);
  });
});

describe("the times another side is offered", () => {
  it("are each on the person's clock with the zone named, and the exact UTC instant", () => {
    const starts = [
      Date.parse("2026-12-01T04:30:00Z"),
      Date.parse("2026-12-02T09:00:00Z"),
    ];
    const said = timesSaid(
      starts.map((start) => ({ start })),
      "Asia/Kolkata"
    );
    expect(said).toBe(
      "Tue 1 Dec, 10:00 am IST (2026-12-01T04:30Z); Wed 2 Dec, 2:30 pm IST (2026-12-02T09:00Z)"
    );
  });

  it("fill only the places they name", () => {
    expect(filled("{{a}} and {{b}}", { a: "one" })).toBe("one and {{b}}");
  });
});

describe("where an errand stands after its send", () => {
  it("waits after an email or a circle ask, whatever any state says", () => {
    expect(stageAfterSend("email", undefined)).toBe("asked");
    expect(stageAfterSend("circle", "completed")).toBe("asked");
  });

  it("reads an agent's answer: done, declined, a question, or still waiting", () => {
    expect(stageAfterSend("agent", "completed")).toBe("answered");
    expect(stageAfterSend("agent", "rejected")).toBe("declined");
    expect(stageAfterSend("agent", "failed")).toBe("declined");
    expect(stageAfterSend("agent", "canceled")).toBe("declined");
    expect(stageAfterSend("agent", "working")).toBe("asked");
    expect(stageAfterSend("agent", "unknown")).toBe("asked");
    expect(stageAfterSend("agent", undefined)).toBe("asked");
  });

  it("makes a peer's two pauses a question for the person, and nothing else one", () => {
    expect(stageAfterSend("agent", "input-required")).toBe("question");
    expect(stageAfterSend("agent", "auth-required")).toBe("question");
    expect(peerTaskStates.filter((state) => peerAsksThePerson(state))).toEqual([
      "input-required",
      "auth-required",
    ]);
    expect(peerAsksThePerson(undefined)).toBe(false);
  });
});

/** The status line's words as `config/copy.ts` holds them; a core test reads no config. */
const statusCopy = {
  stages: {
    found:
      "Finding {{minutes}} minutes with {{who}} {{via}}: {{count}} free times ready, nothing sent yet.",
    asked:
      "Finding {{minutes}} minutes with {{who}} {{via}}: asked, waiting for an answer.",
    question:
      "Finding {{minutes}} minutes with {{who}} {{via}}: they asked for something more. That is a question for you to answer here, not a yes.",
    answered:
      "Finding {{minutes}} minutes with {{who}} {{via}}: they answered.",
    declined:
      "Finding {{minutes}} minutes with {{who}} {{via}}: they said no or could not.",
  },
  via: {
    circle: "in your circle",
    agent: "through their assistant at {{target}}",
    email: "by email to {{target}}",
  },
};

describe("the errand's one status line", () => {
  it("is drawn from the record, by route and stage, and never says what a calendar holds", () => {
    expect(
      meetStatusLine(statusCopy, {
        route: "agent",
        stage: "found",
        who: "Priya",
        target: "assist.example",
        minutes: 30,
        times: 3,
      })
    ).toBe(
      "Finding 30 minutes with Priya through their assistant at assist.example: 3 free times ready, nothing sent yet."
    );
    expect(
      meetStatusLine(statusCopy, {
        route: "circle",
        stage: "asked",
        who: "Papa",
        target: "",
        minutes: 45,
        times: 3,
      })
    ).toBe(
      "Finding 45 minutes with Papa in your circle: asked, waiting for an answer."
    );
    const question = meetStatusLine(statusCopy, {
      route: "email",
      stage: "question",
      who: "raj@desk.example",
      target: "raj@desk.example",
      minutes: 30,
      times: 3,
    });
    expect(question).toContain("by email to raj@desk.example");
    expect(question).toContain("not a yes");
    expect(question).not.toContain("{{");
  });
});
