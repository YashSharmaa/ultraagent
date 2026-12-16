/**
 * The rotating greetings (the persona round, R2; PSB1 to PSB8): every line in the config passes the
 * output guard and the voice trims unchanged in all three languages, a set never says the one sent
 * last, the hour and their name pick the lines that fit, and the key carries the number. Made-up.
 */
import { describe, expect, it } from "vitest";
import { copy } from "@config/copy";
import {
  dayPartOf,
  greetingCopySchema,
  greetingOfKey,
  greetingSuffix,
  lastGreetingIn,
  recentGreetingsIn,
  passesUnchanged,
  pickGreeting,
} from "@core/turn/greetings";
import type { GreetingPart } from "@core/turn/greetings";
import { guardOutput } from "@core/turn/output-guard";

const sets = greetingCopySchema.parse(copy.greetings);
const parts: readonly GreetingPart[] = [
  "welcomeBack",
  "welcomeAsk",
  "helloAsk",
  "ageThanks",
];

/** A set of two, the first line under test, for what validation refuses. */
function setWith(en: string) {
  return {
    welcomeBack: [
      { en, hinglish: "Haan ji.", hindi: "हाँ जी।" },
      { en: "Back.", hinglish: "Wapas.", hindi: "वापस।" },
    ],
  };
}
const starts = { morning: 5, afternoon: 12, evening: 17, night: 22 };

describe("the greeting sets", () => {
  it("hold at least six lines each, all three languages, for every part", () => {
    for (const part of parts) {
      expect({ part, enough: sets[part].length >= 6 }).toEqual({
        part,
        enough: true,
      });
      for (const line of sets[part]) {
        expect(line.hinglish).not.toBe(line.en);
        expect(line.hindi).toMatch(/\p{Script=Devanagari}/u);
      }
    }
  });

  it("send every line as written: the guard and the voice trims change none of them", () => {
    for (const part of parts) {
      for (const line of sets[part]) {
        for (const text of [line.en, line.hinglish, line.hindi]) {
          expect({ part, text, passes: passesUnchanged(text) }).toEqual({
            part,
            text,
            passes: true,
          });
          expect(
            guardOutput(text.replaceAll("{{name}}", "Product"), {
              honest: "-",
              noFeelings: "-",
            }).text
          ).toBe(text.replaceAll("{{name}}", "Product"));
        }
      }
    }
  });

  it("never type the product's name or quote anyone", () => {
    const every = parts.flatMap((part) =>
      sets[part].flatMap((line) => [line.en, line.hinglish, line.hindi])
    );
    for (const text of every) {
      expect(text).not.toMatch(/(?<![-\w])agent(?![-\w])/iu);
      expect(text).not.toMatch(/["“”]/u);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it("refuses a line the guard or the trims would change, or a stray placeholder", () => {
    expect(
      greetingCopySchema.safeParse(setWith("I'm so excited you're back!"))
        .success
    ).toBe(false);
    expect(
      greetingCopySchema.safeParse(setWith("I'm always here for you.")).success
    ).toBe(false);
    expect(
      greetingCopySchema.safeParse(setWith("Absolutely. Back on duty.")).success
    ).toBe(false);
    expect(greetingCopySchema.safeParse(setWith("Hi {{owner}}.")).success).toBe(
      false
    );
    expect(
      greetingCopySchema.safeParse(setWith("I'm your buddy.")).success
    ).toBe(false);
    expect(greetingCopySchema.safeParse(setWith("Back 🎉")).success).toBe(
      false
    );
    expect(
      greetingCopySchema.safeParse(setWith("On duty. Next?")).success
    ).toBe(true);
  });

  it("ask nothing of a set that has no line for any hour, and keep empty sets plain", () => {
    expect(
      greetingCopySchema.safeParse({
        helloAsk: [
          { en: "Hi?", hinglish: "Hi?", hindi: "नमस्ते?", when: "night" },
        ],
      }).success
    ).toBe(false);
    const empty = greetingCopySchema.parse({});
    expect(
      pickGreeting({ set: empty.welcomeBack, key: "k", words: "" })
    ).toBeUndefined();
  });
});

describe("picking a line", () => {
  it("leaves out the last three heard, thirty days in a row, at any hour (PSV6)", () => {
    for (const set of [sets.welcomeBack, sets.helloAsk]) {
      const said: number[] = [];
      for (let day = 0; day < 30; day += 1) {
        const picked = pickGreeting({
          set,
          key: String(800_123_456 + day * 377),
          recent: said.slice(-3).toReversed(),
          dayPart: dayParts4[day % 4],
          person: "Sam",
          words: "/start",
        });
        expect(picked).toBeDefined();
        if (picked === undefined) return;
        expect(said.slice(-3)).not.toContain(picked.index);
        said.push(picked.index);
      }
    }
  });

  it("still leaves out the newest where too few lines are left for their hour", () => {
    const set = sets.helloAsk;
    const anyHour = set.flatMap((line, index) =>
      line.when === undefined ? [index] : []
    );
    const picked = pickGreeting({
      set,
      key: "k",
      recent: anyHour,
      words: "hi",
    });
    expect(picked).toBeDefined();
    expect(picked?.index).not.toBe(anyHour[0]);
  });

  it("never says the one sent last, ten welcome-backs in a row, and uses every line", () => {
    const set = sets.welcomeBack;
    const seen = new Set<number>();
    let last: number | undefined;
    const said: number[] = [];
    for (let visit = 0; visit < 200; visit += 1) {
      const dayPart = dayParts4[visit % 4];
      const picked = pickGreeting({
        set,
        key: `event-${String(visit)}`,
        last,
        dayPart,
        person: "Sam",
        words: "/start",
      });
      expect(picked).toBeDefined();
      if (picked === undefined) return;
      expect(picked.index).not.toBe(last);
      said.push(picked.index);
      seen.add(picked.index);
      last = picked.index;
    }
    expect(seen.size).toBe(set.length);
    const firstTen = said.slice(0, 10);
    expect(
      firstTen.every((index, at) => at === 0 || index !== firstTen[at - 1])
    ).toBe(true);
  });

  it("names them only where a name is known, and fits the hour", () => {
    for (let visit = 0; visit < 60; visit += 1) {
      const plain = pickGreeting({
        set: sets.welcomeBack,
        key: `k${String(visit)}`,
        words: "",
      });
      expect(plain?.text).not.toContain("{{person}}");
      expect(sets.welcomeBack[plain?.index ?? 0]?.when).toBeUndefined();
      const morning = pickGreeting({
        set: sets.welcomeBack,
        key: `k${String(visit)}`,
        words: "",
        dayPart: "morning",
        person: "Priya",
      });
      expect(["morning", undefined]).toContain(
        sets.welcomeBack[morning?.index ?? 0]?.when
      );
      expect(morning?.text).not.toContain("{{person}}");
    }
    const named = sets.welcomeBack.findIndex((line) =>
      line.en.includes("{{person}}")
    );
    const picks = Array.from(
      { length: sets.welcomeBack.length * 10 },
      (_, visit) =>
        pickGreeting({
          set: sets.welcomeBack,
          key: `n${String(visit)}`,
          words: "",
          person: "Priya",
        })
    );
    const namedPick = picks.find((picked) => picked?.index === named);
    expect(namedPick?.text).toContain("Priya");
  });

  it("speaks the language they wrote in", () => {
    const set = sets.helloAsk;
    const at = (words: string) =>
      pickGreeting({ set, key: "same", words })?.text;
    const index = pickGreeting({ set, key: "same", words: "hi" })?.index ?? 0;
    expect(at("hi")).toBe(set[index]?.en);
    expect(at("kya haal hai bhai")).toBe(set[index]?.hinglish);
    expect(at("नमस्ते, कैसे हैं")).toBe(set[index]?.hindi);
  });

  it("carries its number on the key, and finds the last one said inside a reply", () => {
    expect(greetingOfKey(`onboarding:back:e1${greetingSuffix(11)}`)).toBe(11);
    expect(
      greetingOfKey(`onboarding:back:e1${greetingSuffix(undefined)}`)
    ).toBeUndefined();
    const set = sets.helloAsk;
    const said = [
      "Got it.",
      `Hey! ${set[2]?.hinglish ?? ""}`,
      `Hi! ${set[4]?.en ?? ""}`,
    ];
    expect(lastGreetingIn(set, said, "Product")).toBe(2);
    expect(lastGreetingIn(set, ["Done."], "Product")).toBeUndefined();
    expect(
      recentGreetingsIn(
        set,
        [...said, `Hey! ${set[2]?.en ?? ""}`, `Hi! ${set[7]?.en ?? ""}`],
        "Product",
        3
      )
    ).toEqual([2, 4, 7]);
  });

  it("reads the hour into a part of the day", () => {
    expect(dayPartOf(6, starts)).toBe("morning");
    expect(dayPartOf(13, starts)).toBe("afternoon");
    expect(dayPartOf(19, starts)).toBe("evening");
    expect(dayPartOf(23, starts)).toBe("night");
    expect(dayPartOf(3, starts)).toBe("night");
  });
});

const dayParts4 = ["morning", "afternoon", "evening", "night"] as const;
