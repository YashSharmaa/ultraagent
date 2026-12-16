/**
 * TP-MONTHLY-EXPORT (telemetry-privacy I7): what leaves the cell is
 * one ended month's three counts of distinct people, each withheld under 20 and rounded to 5. On
 * real SQL, the three counts are exact and count a linked person once; the month must have ended
 * everywhere and still be whole. Then the proof of concept: a synthetic month of 50 testers with 5
 * joining and 5 leaving each week, 1,000 single-person changes, and an adversary who differences
 * every export issued within the month, against the daily export main printed (28 overlapping days
 * a run, every day, withheld under 10, value events summed per event).
 */
import { writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { usageAccounts, usageDays } from "@db/schema/usage";
import { exportedCount, monthPeople } from "@db/services/observability/kpis";
import { exportableMonth } from "../../scripts/ctl/kpis";
import { applyTreeSchema } from "../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
});

const hex = (value: number, prefix: string) =>
  `${prefix}${value.toString(16).padStart(32 - prefix.length, "0")}`;

describe("one month's three counts, on real SQL", () => {
  it("counts each person once in each, by their own days, and only that month", async () => {
    const person = (index: number) => hex(index + 1, "b");
    const identity = (index: number, channel = 0) =>
      hex(index + 1 + channel * 1000, "a");
    // Person 0 is on two channels; person 1 signed up in September; person 3 came only in November.
    await database.insert(usageAccounts).values([
      {
        identityRef: identity(0),
        personRef: person(0),
        market: "us",
        channel: "telegram",
        population: "tester",
        signedUpAt: new Date("2026-10-03T10:00:00Z"),
        signupDay: "2026-10-03",
      },
      {
        identityRef: identity(0, 1),
        personRef: person(0),
        market: "us",
        channel: "imessage",
        population: "tester",
        signedUpAt: new Date("2026-10-20T10:00:00Z"),
        signupDay: "2026-10-20",
      },
      {
        identityRef: identity(1),
        personRef: person(1),
        market: "us",
        channel: "telegram",
        population: "tester",
        signedUpAt: new Date("2026-09-12T10:00:00Z"),
        signupDay: "2026-09-12",
      },
      {
        identityRef: identity(2),
        personRef: person(2),
        market: "us",
        channel: "telegram",
        population: "founder",
        signedUpAt: new Date("2026-10-01T10:00:00Z"),
        signupDay: "2026-10-01",
      },
      {
        identityRef: identity(3),
        personRef: person(3),
        market: "us",
        channel: "telegram",
        population: "tester",
        signedUpAt: new Date("2026-11-01T10:00:00Z"),
        signupDay: "2026-11-01",
      },
    ]);
    const day = (
      index: number,
      on: string,
      extra: { turns?: number; valueEvents?: number; channel?: number } = {}
    ) => ({
      identityRef: identity(index, extra.channel ?? 0),
      day: on,
      personRef: person(index),
      market: "us",
      channel: extra.channel === 1 ? "imessage" : "telegram",
      population: index === 2 ? "founder" : "tester",
      turns: extra.turns ?? 1,
      valueEvents: extra.valueEvents ?? 0,
    });
    await database.insert(usageDays).values([
      day(0, "2026-10-04", { valueEvents: 3 }),
      day(0, "2026-10-21", { channel: 1, valueEvents: 2 }),
      day(1, "2026-10-15"),
      day(1, "2026-09-30", { valueEvents: 1 }),
      day(2, "2026-10-05", { valueEvents: 4 }),
      day(3, "2026-11-02", { valueEvents: 1 }),
      // A row with nothing in it is no visit.
      day(1, "2026-10-16", { turns: 0 }),
    ]);
    const counted = await monthPeople(database, {
      month: "2026-10",
      populations: ["tester", "public"],
    });
    // Persons 0 and 1 came; person 0 once, though on two channels with five value events.
    expect(counted).toEqual({
      first: "2026-10-01",
      last: "2026-10-31",
      people: 2,
      signups: 1,
      valuePeople: 1,
    });
  });

  it("withholds a count under 20 and rounds the rest to 5", () => {
    expect(exportedCount(19)).toBeNull();
    expect(exportedCount(20)).toBe(20);
    expect(exportedCount(22)).toBe(20);
    expect(exportedCount(23)).toBe(25);
    expect(exportedCount(null)).toBeNull();
  });

  it("exports a month once it has ended everywhere, while it is still whole", () => {
    // 2 November 13:00 UTC: 31 October has ended at UTC-12, and 1 October is 32 days back.
    expect(
      exportableMonth("2026-10", Date.parse("2026-11-02T13:00:00Z"))
    ).toEqual({ ok: true });
    expect(
      exportableMonth("2026-11", Date.parse("2026-11-20T00:00:00Z")).ok
    ).toBe(false);
    // 6 November: 1 October is past the 35 days each person's days are kept.
    expect(
      exportableMonth("2026-10", Date.parse("2026-11-06T12:00:00Z")).ok
    ).toBe(false);
    expect(
      exportableMonth("2026-1", Date.parse("2026-11-02T13:00:00Z")).ok
    ).toBe(false);
  });
});

// The proof of concept, pure ------------------------------------------------------------------

interface Person {
  readonly joined: number;
  readonly left: number;
}

interface Month {
  readonly people: readonly Person[];
  /** active[p][d] and value[p][d], for days 0 to 29 of the month and the 28 before it. */
  readonly active: boolean[][];
  readonly value: number[][];
}

const before = 28;
const monthDays = 30;
const allDays = before + monthDays;

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** 50 testers, and each week of the month 5 leave and 5 new ones join. */
function syntheticMonth(random: () => number): Month {
  const people: Person[] = Array.from({ length: 50 }, (_, index) => ({
    joined: index % 3 === 0 ? 0 : Math.floor(random() * before),
    left: allDays,
  }));
  for (const week of [0, 7, 14, 21, 28]) {
    const day = before + week;
    const present = people
      .map((person, index) => ({ person, index }))
      .filter(({ person }) => person.joined <= day && person.left > day);
    for (let leave = 0; leave < 5; leave += 1) {
      const chosen = present.splice(
        Math.floor(random() * present.length),
        1
      )[0];
      if (chosen) people[chosen.index] = { ...chosen.person, left: day };
    }
    for (let join = 0; join < 5; join += 1)
      people.push({ joined: day, left: allDays });
  }
  const active = people.map((person) =>
    Array.from(
      { length: allDays },
      (_, day) => day >= person.joined && day < person.left && random() < 0.5
    )
  );
  const value = active.map((days) =>
    days.map((on) => {
      if (!on) return 0;
      let count = 0;
      while (random() < 0.4) count += 1;
      return count;
    })
  );
  return { people, active, value };
}

/** What one person adds to each day's five counts: came that day, in the 7 and the 28, joined, value. */
function contributionOf(month: Month, person: number) {
  const active = month.active[person] ?? [];
  const value = month.value[person] ?? [];
  const joined = month.people[person]?.joined;
  return Array.from({ length: allDays }, (_, day) => {
    const cameIn = (days: number) =>
      Array.from({ length: days }, (__, back) => day - back).some(
        (each) => each >= 0 && active[each] === true
      )
        ? 1
        : 0;
    return [
      cameIn(1),
      cameIn(7),
      cameIn(28),
      joined === day ? 1 : 0,
      value[day] ?? 0,
    ];
  });
}

/** Each day's five counts for everyone: what main's daily export printed a row of. */
function dayCounts(month: Month) {
  const counts = Array.from({ length: allDays }, () => [0, 0, 0, 0, 0]);
  for (let person = 0; person < month.people.length; person += 1) {
    const own = contributionOf(month, person);
    for (let day = 0; day < allDays; day += 1) {
      for (let count = 0; count < 5; count += 1) {
        const row = counts[day];
        if (row) row[count] = (row[count] ?? 0) + (own[day]?.[count] ?? 0);
      }
    }
  }
  return counts;
}

/** Main's rule for a count leaving the cell: withheld under 10, the rest rounded to 5. */
const printedDaily = (count: number) =>
  count < 10 ? null : Math.round(count / 5) * 5;

/**
 * How many of the month's daily releases show a given day's row. Main ran the export every day,
 * each run the 28 days before it, so a row was printed again in every run up to 28 days on.
 */
function runsShowing(day: number) {
  let runs = 0;
  for (let run = before + 1; run <= allDays; run += 1) {
    if (day >= run - 28 && day < run) runs += 1;
  }
  return runs;
}

/** The monthly export: distinct people active, who joined, and who had a value event. */
function monthRelease(month: Month) {
  const inMonth = (test: (day: number) => boolean) =>
    Array.from({ length: monthDays }, (_, day) => before + day).some(test);
  const people = month.people.filter((_, person) =>
    inMonth((day) => month.active[person]?.[day] === true)
  ).length;
  const signups = month.people.filter(
    (person) => person.joined >= before
  ).length;
  const valuePeople = month.people.filter((_, person) =>
    inMonth((day) => (month.value[person]?.[day] ?? 0) > 0)
  ).length;
  return [
    exportedCount(people),
    exportedCount(signups),
    exportedCount(valuePeople),
  ];
}

/** The same month with one more thing one person did: a day they came, or one more value event. */
function changed(
  month: Month,
  person: number,
  day: number,
  kind: "visit" | "value"
): Month {
  const active = month.active.map((days, index) =>
    index === person ? [...days] : days
  );
  const value = month.value.map((days, index) =>
    index === person ? [...days] : days
  );
  const row = active[person];
  const values = value[person];
  if (row && values) {
    if (kind === "visit") {
      row[day] = !row[day];
      if (!row[day]) values[day] = 0;
    } else {
      row[day] = true;
      values[day] = (values[day] ?? 0) + 1;
    }
  }
  return { people: month.people, active, value };
}

/**
 * Δ₁ before rounding: every count one person moves, summed over every release issued within the
 * month. Main printed each row again in every run up to 28 days on.
 */
function sensitivity(month: Month, person: number) {
  const own = contributionOf(month, person);
  return own.reduce(
    (sum, counts, day) =>
      sum +
      runsShowing(day) * counts.reduce((total, count) => total + count, 0),
    0
  );
}

describe("the monthly export against an adversary who differences every export (TP-MONTHLY-EXPORT)", () => {
  it("reveals no single change within the month, where the daily export revealed most", () => {
    const random = seeded(2026_11_12);
    const month = syntheticMonth(random);
    const base = dayCounts(month);
    const changes = 1000;
    let revealedDaily = 0;
    let revealedMonthly = 0;
    let revealedByTheMonthsOneRelease = 0;
    for (let change = 0; change < changes; change += 1) {
      const person = Math.floor(random() * month.people.length);
      const owner = month.people[person];
      if (owner === undefined) continue;
      const span = Math.max(
        1,
        Math.min(owner.left, allDays) - Math.max(owner.joined, before)
      );
      const day = Math.max(owner.joined, before) + Math.floor(random() * span);
      const kind = random() < 0.5 ? "visit" : "value";
      const neighbour = changed(
        month,
        person,
        Math.min(day, allDays - 1),
        kind
      );
      // Main: a release every day of the month, each 28 rows of five counts. Only this person's
      // part of a count moves, so a row differs where their part did and the printed value with it.
      const was = contributionOf(month, person);
      const now = contributionOf(neighbour, person);
      const differs = Array.from({ length: allDays }, (_, at) => at).some(
        (at) =>
          runsShowing(at) > 0 &&
          [0, 1, 2, 3, 4].some((count) => {
            const total = base[at]?.[count] ?? 0;
            const moved =
              total - (was[at]?.[count] ?? 0) + (now[at]?.[count] ?? 0);
            return printedDaily(total) !== printedDaily(moved);
          })
      );
      if (differs) revealedDaily += 1;
      // This round: a release on a day of the month only where the export itself allows one. The
      // synthetic month stands for October 2026, so its day i is 1 October plus i.
      const releasesWithinTheMonth = Array.from(
        { length: monthDays },
        (_, offset) => offset
      )
        .filter(
          (offset) =>
            exportableMonth(
              "2026-10",
              Date.parse("2026-10-01T13:00:00Z") + offset * 86_400_000
            ).ok
        )
        .map(() => monthRelease(neighbour));
      if (
        releasesWithinTheMonth.some((release) =>
          release.some((cell, index) => cell !== monthRelease(month)[index])
        )
      ) {
        revealedMonthly += 1;
      }
      // What the one release after the month says, against the same month without the change.
      if (
        monthRelease(month).some(
          (cell, index) => cell !== monthRelease(neighbour)[index]
        )
      ) {
        revealedByTheMonthsOneRelease += 1;
      }
    }
    const share = (count: number) => count / changes;
    const standardError = (count: number) =>
      Math.sqrt((share(count) * (1 - share(count))) / changes);
    const mostActive = month.people
      .map((_, person) => ({
        person,
        days: month.active[person]?.filter(Boolean).length ?? 0,
      }))
      .toSorted((left, right) => right.days - left.days)[0];
    const deltaDaily = sensitivity(month, mostActive?.person ?? 0);
    // This round's Δ₁: the three raw counts of distinct people, with and without each person.
    const rawMonth = (each: Month, without: number) => {
      const kept = (person: number) => person !== without;
      const inMonth = (test: (day: number) => boolean) =>
        Array.from({ length: monthDays }, (_, day) => before + day).some(test);
      return [
        each.people.filter(
          (_, person) =>
            kept(person) &&
            inMonth((day) => each.active[person]?.[day] === true)
        ).length,
        each.people.filter(
          (one, person) => kept(person) && one.joined >= before
        ).length,
        each.people.filter(
          (_, person) =>
            kept(person) &&
            inMonth((day) => (each.value[person]?.[day] ?? 0) > 0)
        ).length,
      ];
    };
    const whole = rawMonth(month, -1);
    const deltaMonthly = Math.max(
      ...month.people.map((_, person) =>
        rawMonth(month, person).reduce(
          (sum, count, index) => sum + Math.abs((whole[index] ?? 0) - count),
          0
        )
      )
    );
    const report = {
      changes,
      daily: {
        revealed: revealedDaily,
        share: share(revealedDaily),
        se: standardError(revealedDaily),
        deltaOne: deltaDaily,
      },
      monthly: {
        revealedWithinTheMonth: revealedMonthly,
        deltaOne: deltaMonthly,
        oneReleaseResidual: {
          revealed: revealedByTheMonthsOneRelease,
          share: share(revealedByTheMonthsOneRelease),
          se: standardError(revealedByTheMonthsOneRelease),
        },
      },
    };
    // oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- A test's own report path, asked for by hand.
    const path = process.env.KPI_EXPORT_REPORT;
    if (path !== undefined && path !== "")
      writeFileSync(path, JSON.stringify(report, null, 2));
    expect(revealedDaily).toBeGreaterThan(changes / 5);
    expect(revealedMonthly).toBe(0);
    // One person moves at most 3 printed numbers, one in each count, where the daily export moved
    // hundreds: value events were summed per event, so without bound.
    expect(deltaDaily).toBeGreaterThan(100);
    expect(deltaMonthly).toBe(3);
  });
});
