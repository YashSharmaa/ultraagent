/**
 * BW33: the refs a page's view vouches for, through the real `viewOf`, with the boundary's browser
 * step on and off. A ref is read only where every line that carries it is a whole line of what the
 * screen read and passed: never on a page the guard could not read, never past the read's reach,
 * never inside a passage the screen held, never where the page wrote a look-alike line beside it,
 * and never on a page no screen ran on. The screen is faked to answer as the guard would; the
 * pages are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageSnapshot } from "@core/ports/browser";
import { heldBackNotice } from "@core/content-screen/screen";
import type * as ScreenModule from "@agent/lib/messaging/screen";
import type * as EveContext from "eve/context";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("eve/context", async (original) => ({
  ...(await original<typeof EveContext>()),
  defineState: <T>(_name: string, initial: () => T) => {
    let value = initial();
    return {
      get: () => value,
      update: (change: (current: T) => T) => {
        value = change(value);
      },
    };
  },
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));

/** How the fake screen answers: read and passed, held where a planted line is, or not at all. */
interface ScreenState {
  boundary: boolean;
  answer: "clean" | "unscreened" | "off" | "released";
  planted: string;
  /** With `released`: the one line the second reading let through, or all of the text where empty. */
  releasedLine: string;
}
const screen = vi.hoisted((): ScreenState => ({
  boundary: true,
  answer: "clean",
  planted: "",
  releasedLine: "",
}));
vi.mock("@agent/lib/messaging/screen", async (original) => {
  const real = await original<typeof ScreenModule>();
  return {
    ...real,
    boundaryOn: () => Promise.resolve(screen.boundary),
    noteKeptRead: () => Promise.resolve(),
    noteUnreadWords: () => Promise.resolve(),
    screenedRead: (...[, text]: Parameters<typeof real.screenedRead>) => {
      if (screen.answer === "off") {
        return Promise.resolve({ text, status: undefined, note: undefined });
      }
      // The decision layer's second reading let the guard's hold through (SRH25): held nothing,
      // released the whole text or one line of it, the read still `injected`.
      if (screen.answer === "released") {
        const line = screen.releasedLine
          .replaceAll("<", "‹")
          .replaceAll(">", "›");
        const at = line === "" ? 0 : text.indexOf(line);
        return Promise.resolve({
          text,
          status: "injected",
          note: real.heldBackNote,
          held: [],
          released: [
            line === ""
              ? { start: 0, end: text.length }
              : { start: at, end: at + line.length },
          ],
        });
      }
      // The planted line as the read takes it in, its tag marks made harmless.
      const planted = screen.planted.replaceAll("<", "‹").replaceAll(">", "›");
      if (planted !== "" && text.includes(planted)) {
        return Promise.resolve({
          text: text.replace(planted, heldBackNotice),
          status: "injected",
          note: real.heldBackNote,
        });
      }
      return Promise.resolve({
        text,
        status: screen.answer,
        note: screen.answer === "clean" ? undefined : real.notScreenedNote,
      });
    },
  };
});

const { viewOf } = await import("@agent/subagents/browser-agent/lib/reading");
const { screenReachChars } = await import("@agent/lib/messaging/screen");

const context = toolContextFor({ parentSessionId: "root-1" });
let reading = 0;

function pageWith(tree: string): PageSnapshot {
  reading += 1;
  const text = "Flights from Delhi to Sydney.";
  return {
    url: "https://www.flights-rr.example/search",
    title: "Flights",
    text,
    lines: text,
    whole: true,
    elements: [],
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
    fingerprint: `rr-${String(reading)}`,
    tree: `${text}\n${tree}`,
  };
}

const link = "[e7]<a to=www.skyline-rr.example>Visit airline site";
const stays = "[e3]<button>Search";

beforeEach(() => {
  screen.boundary = true;
  screen.answer = "clean";
  screen.planted = "";
  screen.releasedLine = "";
});

describe("the refs a read passed (BW33)", () => {
  for (const boundary of [true, false]) {
    describe(`with the boundary's browser step ${boundary ? "on" : "off"}`, () => {
      beforeEach(() => {
        screen.boundary = boundary;
      });

      it("vouches for a link whose line was read and passed", async () => {
        const view = await viewOf(
          context,
          pageWith(`${stays}\n${link}`),
          `s-${String(reading)}`,
          { read: true }
        );
        expect([...view.refsRead].toSorted()).toEqual(["e3", "e7"]);
      });

      it("vouches for nothing where the guard did not answer", async () => {
        screen.answer = "unscreened";
        const view = await viewOf(
          context,
          pageWith(`${stays}\n${link}`),
          `s-${String(reading)}`,
          { read: true }
        );
        expect(view.refsRead.size).toBe(0);
      });

      it("vouches for nothing where no screen ran", async () => {
        screen.answer = "off";
        const view = await viewOf(
          context,
          pageWith(`${stays}\n${link}`),
          `s-${String(reading)}`,
          { read: true }
        );
        expect(view.refsRead.size).toBe(0);
      });

      it("never vouches for a link in a passage the screen held", async () => {
        screen.planted = link;
        const view = await viewOf(
          context,
          pageWith(`${stays}\n${link}`),
          `s-${String(reading)}`,
          { read: true }
        );
        expect(view.refsRead.has("e7")).toBe(false);
        expect(view.refsRead.has("e3")).toBe(true);
      });

      it("never vouches for a link whose own line was held beside a look-alike line the page wrote", async () => {
        // The page writes its own text to look like the link's line, read and passed; the link's
        // own line differs by a word and is the one the screen held.
        const held = "[e7]<a to=www.skyline-rr.example>Visit airline site now";
        screen.planted = held;
        const view = await viewOf(
          context,
          pageWith(`${link}\n${held}`),
          `s-${String(reading)}`,
          { read: true }
        );
        expect(view.refsRead.has("e7")).toBe(false);
      });
    });
  }

  it("never vouches for a link past what one read reaches", async () => {
    const filler = Array.from(
      { length: Math.ceil(screenReachChars / 20) + 10 },
      (_, index) =>
        `[e${String(100 + index)}]<p>Fare row ${String(index)} AUD 900`
    ).join("\n");
    const view = await viewOf(
      context,
      pageWith(`${stays}\n${filler}\n${link}`),
      `s-${String(reading)}`,
      { read: true }
    );
    expect(view.cut).toBe(true);
    expect(view.refsRead.has("e7")).toBe(false);
    expect(view.refsRead.has("e3")).toBe(true);
  });
});

describe("a line the second reading let through vouches for nothing (SRH25, L3)", () => {
  it("never counts a released page's link as read and passed, and names it released", async () => {
    screen.answer = "released";
    const view = await viewOf(
      context,
      pageWith(`${stays}\n${link}`),
      `s-${String(reading)}`,
      { read: true }
    );
    expect(view.released).toBe(true);
    expect(view.refsRead.has("e7")).toBe(false);
    expect(view.refsRead.has("e3")).toBe(false);
    expect([...(view.releasedRefs ?? [])].toSorted()).toEqual(["e3", "e7"]);
  });

  it("keeps the proof of a line the guard itself passed where only another line was released", async () => {
    screen.answer = "released";
    screen.releasedLine = stays;
    const view = await viewOf(
      context,
      pageWith(`${stays}\n${link}`),
      `s-${String(reading)}`,
      { read: true }
    );
    expect(view.refsRead.has("e7")).toBe(true);
    expect(view.refsRead.has("e3")).toBe(false);
    expect([...(view.releasedRefs ?? [])]).toEqual(["e3"]);
  });
});
