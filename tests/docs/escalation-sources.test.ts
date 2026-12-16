/**
 * Every escalation step and every rule it rests on names the page that says so (er-r56, plan round
 * 6), and whose word counts when parties differ names its source too (round 5). Each organisation's
 * contacts page, where a step's address is read, is on its own domain, so an address read there is
 * the organisation's own. A step or a row with no https source fails here, and so does a ladder for
 * a market or sector no organisation belongs to. Since esc-windows (ESW2 to ESW13): every window
 * says whose number it is, a pacing window names its decision row and is never a deadline, no
 * window reaches the watch's 30 days, a step is for the organisations it names, a step given only
 * on the person's choice has no window and comes last, after a portal step, and every market's
 * public holidays come from its own government's pages for whole years. Since esc-windows' cold
 * check (ESW15 to ESW22): no offer, mail or text to paste that any step can make cites a window,
 * each airline's window says whose number it is, the lists outlast every window that could start
 * within a month, and the book holds only markets that are one country's own.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { errandMail } from "@config/settings";
import { escalationBook, workingDays } from "@config/trips";
import { ladderOf, ownLadder } from "@core/commerce/after-sale/escalation";
import { escalationRungIds } from "@core/control-plane/escalation";
import type { EscalationRung } from "@core/control-plane/escalation";
import type { ErrandWatchTarget } from "@core/monitors/errand";
import { monitorCopySchema, monitorTargetSchema } from "@core/monitors/model";
import {
  escalationOfferText,
  escalationProof,
  escalationWords,
} from "@core/monitors/resolution";
import { holidaysKnownThrough, regionOfZone } from "@core/safety/when-promised";
import { dayZoneOf, zonesFor, zonesForCountries } from "@core/turn/disclosure";

const {
  organisations: escalationOrganisations,
  ladders: escalationLadders,
  governs: governsRows,
} = escalationBook;

function httpsUrl(value: string) {
  const url = new URL(value);
  return url.protocol === "https:" && url.hostname.includes(".");
}

/**
 * The calendar days a window can take (ESW13): a working week is seven days for five, and up to four
 * public holidays may fall in one.
 */
function spanOf(window: NonNullable<EscalationRung["after"]>) {
  return window.count === "calendar"
    ? window.days
    : window.days + 2 * Math.ceil(window.days / 5) + 4;
}

const hour = 60 * 60_000;
const dayMs = 24 * hour;

/**
 * Words that cite a window (ESW2): a deadline, whose number it is, or a count of days or weeks. A
 * date is no window: the offer names the email its window counts from by its day (EX12).
 */
const citesWindow =
  /\bdeadline|\b(?:pacing|sourced|inferred)\b|\b(?:\d+|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty(?:-one)?|thirty|forty-five)[\s-]+(?:(?:calendar|business|working)[\s-]+)?(?:days?|weeks?)\b/iu;

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}

/** An errand to one desk of an organisation, asking one thing, with these steps done. */
function errandOf(from: string, sent: number, done: readonly string[]) {
  const parsed = monitorTargetSchema.parse({
    kind: "reply",
    from,
    threadId: "thread-ours",
    mailbox: "google",
    chase: { at: sent + 72 * hour, to: from, sentAt: sent },
    errand: {
      ours: ["<ours@mail.gmail.com>"],
      parties: [{ address: from, role: "to" }],
      subject: "My booking",
      sentAt: sent,
      question: "Can I have my refund for the cancelled flight?",
    },
    escalation: {
      sent: done.map((rung, index) => ({
        rung,
        at: sent + (index + 1) * hour,
        digest: String(index).repeat(16),
      })),
    },
  });
  if (parsed.kind !== "reply" || parsed.errand === undefined) {
    throw new Error("expected an errand watch");
  }
  return { ...parsed, errand: parsed.errand } satisfies ErrandWatchTarget;
}

describe("the escalation ladders", () => {
  const rungs = escalationLadders.flatMap((ladder) => ladder.rungs);
  const rules = rungs.flatMap((rung) =>
    rung.rule === undefined ? [] : [rung.rule]
  );
  const portals = rungs.flatMap((rung) =>
    rung.kind === "portal" ? [rung.url] : []
  );

  it("give every step and every rule a source page", () => {
    expect(escalationLadders.every(({ rungs: each }) => each.length > 0)).toBe(
      true
    );
    expect(rungs.filter(({ source }) => !httpsUrl(source))).toEqual([]);
    expect(rungs.filter(({ id }) => !escalationRungIds.includes(id))).toEqual(
      []
    );
    expect(portals.filter((url) => !httpsUrl(url))).toEqual([]);
    expect(rules.filter(({ source }) => !httpsUrl(source))).toEqual([]);
    // What a rule asks, never that it was met or breached.
    expect(
      rules.filter(({ asks }) =>
        /\b(?:breach|violat|unlawful|illegal|complies|compliant)/iu.test(asks)
      )
    ).toEqual([]);
  });

  it("read a step's address only from an organisation's own page, on its own domain", () => {
    const offDomain = escalationOrganisations.filter((organisation) => {
      const host = new URL(organisation.contactsPage).hostname;
      return (
        !httpsUrl(organisation.contactsPage) ||
        !organisation.domains.some(
          (domain) => host === domain || host.endsWith(`.${domain}`)
        )
      );
    });
    expect(offDomain.map(({ id }) => id)).toEqual([]);
  });

  it("hold a ladder only where an organisation stands in its sector and market", () => {
    const orphans = escalationLadders.filter(
      (ladder) =>
        !escalationOrganisations.some(
          (organisation) => ladderOf(escalationBook, organisation) === ladder
        )
    );
    expect(orphans).toEqual([]);
  });

  it("say whose word counts only from a sourced row", () => {
    expect(governsRows.filter(({ source }) => !httpsUrl(source))).toEqual([]);
  });

  // A step is offered only once its window has passed (esc, EX3), and no number is written in code:
  // a window is the rule's or the organisation's own, so it names the page that says so; how that
  // page counts its days (working or calendar) is a field its type requires.
  it("give a step's window, where it has one, whole days and its source", () => {
    const windows = rungs.flatMap((rung) =>
      rung.after === undefined ? [] : [{ id: rung.id, ...rung.after }]
    );
    expect(
      windows.filter(
        ({ days, source }) =>
          !Number.isInteger(days) || days < 1 || days > 365 || !httpsUrl(source)
      )
    ).toEqual([]);
  });

  // ESW2: whose number each window is; a pacing window's own decision id, never a deadline.
  it("say whose number every window is, and give a pacing window the decision that chose it", () => {
    const windows = rungs.flatMap((rung) =>
      rung.after === undefined ? [] : [rung.after]
    );
    expect(windows.length).toBeGreaterThan(0);
    expect(
      windows.filter(
        ({ basis }) => !["sourced", "inferred", "pacing"].includes(basis)
      )
    ).toEqual([]);
    const pacing = windows.flatMap((window) =>
      window.basis === "pacing" ? [window.decision] : []
    );
    expect(pacing.length).toBeGreaterThan(0);
    for (const decision of pacing) {
      expect(decision).toMatch(/^ESW\d+$/u);
    }
    const inferred = windows.flatMap((window) =>
      window.basis === "inferred" ? [window.why] : []
    );
    expect(inferred.filter((why) => why.length <= 20)).toEqual([]);
    // The book's own words never call a window a deadline; what a person or a desk reads is held
    // below, on the words themselves.
    expect(JSON.stringify(escalationBook)).not.toMatch(/\bdeadline\b/iu);
  });

  // ESW2 on the words themselves (esc-windows' cold check, ESW21): the test above read the book
  // alone, so an offer or a mail could have cited a window and passed it.
  it("never cite a window in any offer, mail or text to paste that a step with one can make, for every organisation", () => {
    const copy = monitorCopySchema.parse({});
    const sent = Date.parse("2026-11-24T01:00:00Z");
    const texts: { readonly at: string; readonly text: string }[] = [];
    for (const organisation of escalationOrganisations) {
      const own = ownLadder(escalationBook, organisation)?.rungs ?? [];
      own.forEach((rung, index) => {
        if (rung.after === undefined) return;
        const from = `desk@${organisation.domains[0] ?? ""}`;
        const target = errandOf(
          from,
          sent,
          own.slice(0, index).map(({ id }) => id)
        );
        const now = sent + 40 * dayMs;
        const state = {
          reply: {
            since: sent,
            seen: [],
            errand: { readings: {}, read: { okAt: now } },
          },
        };
        const proof = escalationProof(
          { status: "active", market: organisation.market, target, state },
          now,
          escalationBook
        );
        expect(proof?.rung.id, `${organisation.id} ${rung.id}`).toBe(rung.id);
        if (proof === undefined) return;
        const zone =
          organisation.market === "in" ? "Asia/Kolkata" : "Australia/Sydney";
        const at = `${organisation.id} ${rung.id}`;
        texts.push({
          at,
          text: escalationOfferText({ proof, state, zone, copy }),
        });
        const words = escalationWords({ target, state, proof, zone, copy });
        texts.push({
          at,
          text:
            rung.kind === "portal"
              ? fill(copy.errandEscalationPortal, {
                  who: rung.who,
                  url: rung.url,
                  words,
                })
              : words,
        });
      });
    }
    // Every organisation's every step with a window was read: IndiGo's and Air India's three each,
    // Booking.com's Helpline in India, and the first step of each of Australia's ten.
    expect(new Set(texts.map(({ at }) => at)).size).toBe(3 + 3 + 1 + 10);
    expect(texts.filter(({ text }) => citesWindow.test(text))).toEqual([]);
    // And every escalation text a line or a mail is filled from.
    const templates = Object.entries(copy).filter(([key]) =>
      key.startsWith("errandEscalation")
    );
    expect(templates.length).toBeGreaterThan(20);
    expect(templates.filter(([, text]) => citesWindow.test(text))).toEqual([]);
  });

  // ESW13: a window of 30 days or more is never reached by a live watch.
  it("keep every window inside the watch's life, a working day counted with a holiday's margin", () => {
    const longest = rungs.flatMap((rung) =>
      rung.after === undefined
        ? []
        : [{ id: rung.id, span: spanOf(rung.after) }]
    );
    expect(longest.filter(({ span }) => span >= errandMail.days)).toEqual([]);
    expect(errandMail.days).toBe(30);
  });

  // ESW17: a check that fails before a market's holiday lists run out, a month ahead of the last
  // window that could start inside them; `pnpm ctl doctor` warns from 120 days before their end.
  // Past their end no window is offered (`beforeHolidaysEnd`), so this fails first, on the calendar.
  it("hold every market's public holidays past the end of every window that could start in the next 30 days", () => {
    const longest = Math.max(
      ...rungs.flatMap((rung) =>
        rung.after === undefined ? [] : [spanOf(rung.after)]
      )
    );
    const markets = new Set(workingDays.holidays.map(({ market }) => market));
    const bounded = [...markets].flatMap((market) => {
      const through = holidaysKnownThrough(workingDays, market);
      return through === undefined ? [] : [{ market, through }];
    });
    // Australia's lists are whole years; India's are dates that fall every year.
    expect(bounded.map(({ market }) => market)).toEqual(["au"]);
    for (const { market, through } of bounded) {
      const left = (Date.parse(`${through}T00:00:00Z`) - Date.now()) / dayMs;
      expect(
        left,
        `extend market ${market}'s public holidays past ${through} in config/trips.ts`
      ).toBeGreaterThan(longest + 30);
    }
  });

  // The draft's windows, by each organisation's own ladder (ESW3, ESW5).
  it("give each organisation the steps and windows the draft set", () => {
    const stepsOf = (id: string) => {
      const organisation = escalationOrganisations.find(
        (each) => each.id === id
      );
      if (organisation === undefined) throw new Error(`no ${id}`);
      return ownLadder(escalationBook, organisation)?.rungs.map((rung) => [
        rung.id,
        rung.after === undefined
          ? rung.kind === "portal" && rung.choice === true
            ? "choice"
            : "none"
          : `${String(rung.after.days)} ${rung.after.count} ${rung.after.basis}`,
      ]);
    };
    expect(stepsOf("indigo")).toEqual([
      ["nodal_officer", "7 calendar pacing"],
      ["appellate_authority", "7 calendar pacing"],
      ["airsewa", "7 calendar pacing"],
    ]);
    expect(stepsOf("booking_com")).toEqual([
      ["national_consumer_helpline", "7 calendar pacing"],
      ["e_jagriti", "choice"],
    ]);
    // Qantas's and Jetstar's own pages state 15 business days; Virgin's states 10, which sits
    // inside 15, so its 15 is inferred (the draft's section 5; ESW18).
    for (const airline of ["qantas", "jetstar"]) {
      expect(stepsOf(airline)).toEqual([
        ["airline_customer_advocate", "15 business sourced"],
        ["consumer_agency", "none"],
      ]);
    }
    expect(stepsOf("virgin_australia")).toEqual([
      ["airline_customer_advocate", "15 business inferred"],
      ["consumer_agency", "none"],
    ]);
    for (const site of ["webjet", "flight_centre"]) {
      expect(stepsOf(site)).toEqual([
        ["atia", "21 calendar sourced"],
        ["consumer_agency", "none"],
        ["tribunal", "choice"],
      ]);
    }
    for (const site of [
      "expedia_au",
      "wotif",
      "booking_com_au",
      "trip_com",
      "agoda_au",
    ]) {
      expect(stepsOf(site)).toEqual([
        ["consumer_agency", "10 business inferred"],
        ["tribunal", "choice"],
      ]);
    }
    // e-Daakhil is gone: its host no longer resolves, and e-Jagriti does its work.
    expect(JSON.stringify(escalationBook)).not.toMatch(/daakhil/iu);
  });

  // ESW4: one row per organisation and market, every id once.
  it("hold each organisation once per market, under an id no other row has", () => {
    const ids = escalationOrganisations.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    const domainMarkets = escalationOrganisations.flatMap(
      ({ domains, market }) => domains.map((domain) => `${domain} ${market}`)
    );
    expect(new Set(domainMarkets).size).toBe(domainMarkets.length);
  });

  // ESW5: a step names only organisations of its own sector and market; a step left out names why.
  it("give a step only to organisations of its own sector and market, and say why one is left out", () => {
    for (const ladder of escalationLadders) {
      const members = new Set(
        escalationOrganisations
          .filter(
            ({ sector, market }) =>
              sector === ladder.sector && market === ladder.market
          )
          .map(({ id }) => id)
      );
      const applying = ladder.rungs.flatMap(({ applies }) =>
        applies === undefined ? [] : [applies]
      );
      expect(
        applying
          .flatMap((applies) =>
            "only" in applies ? applies.only : applies.except
          )
          .filter((id) => !members.has(id))
      ).toEqual([]);
      const leftOut = applying.flatMap((applies) =>
        "except" in applies ? [applies] : []
      );
      expect(
        leftOut.filter(
          ({ source, why }) => !httpsUrl(source) || why.length <= 20
        )
      ).toEqual([]);
    }
    const only = (id: string) =>
      escalationLadders
        .flatMap(({ rungs: each }) => each)
        .filter((rung) => rung.id === id)
        .map(({ applies }) => applies);
    // The Airline Customer Advocate's three members, each with a window of its own (ESW18).
    expect(only("airline_customer_advocate")).toEqual([
      { only: ["qantas"] },
      { only: ["jetstar"] },
      { only: ["virgin_australia"] },
    ]);
    // Each Advocate window names its own airline's page, or, inferred, the page it rests on.
    const advocate = escalationLadders
      .flatMap(({ rungs: each }) => each)
      .filter((rung) => rung.id === "airline_customer_advocate");
    for (const rung of advocate) {
      const [member] =
        rung.applies !== undefined && "only" in rung.applies
          ? rung.applies.only
          : [];
      const organisation = escalationOrganisations.find(
        ({ id }) => id === member
      );
      const host = new URL(rung.after?.source ?? "https://none.example")
        .hostname;
      expect(
        organisation?.domains.some(
          (domain) => host === domain || host.endsWith(`.${domain}`)
        ),
        `${member ?? "none"}'s window cites ${host}`
      ).toBe(true);
    }
    expect(only("atia")).toEqual([{ only: ["webjet", "flight_centre"] }]);
    // Every organisation climbs at least one step.
    expect(
      escalationOrganisations
        .filter(
          (organisation) =>
            (ownLadder(escalationBook, organisation)?.rungs.length ?? 0) === 0
        )
        .map(({ id }) => id)
    ).toEqual([]);
  });

  // ESW7: a step given only on the person's choice has no window, follows a portal and is last.
  it("give a step on the person's choice no window, and only right after a portal step, as the last", () => {
    for (const organisation of escalationOrganisations) {
      const own = ownLadder(escalationBook, organisation)?.rungs ?? [];
      own.forEach((rung, index) => {
        if (rung.kind !== "portal" || rung.choice !== true) return;
        expect(rung.after).toBeUndefined();
        expect(own[index - 1]?.kind).toBe("portal");
        expect(index).toBe(own.length - 1);
      });
    }
    const choices = rungs.flatMap((rung) =>
      rung.kind === "portal" && rung.choice === true ? [rung.id] : []
    );
    expect(new Set(choices)).toEqual(new Set(["e_jagriti", "tribunal"]));
  });

  // ESW8: a state's own page only for a state the market has, each with its source.
  it("give a portal step's state pages only for the market's own states, each on https with its source", () => {
    for (const ladder of escalationLadders) {
      const states = new Set(
        workingDays.regions
          .filter(({ market }) => market === ladder.market)
          .map(({ region }) => region)
      );
      for (const rung of ladder.rungs) {
        if (rung.kind !== "portal") continue;
        for (const page of rung.regions ?? []) {
          expect(states.has(page.region)).toBe(true);
          expect(httpsUrl(page.url) && httpsUrl(page.source)).toBe(true);
        }
      }
    }
  });

  // ESW10: each market's public holidays from its own government's pages, for whole years.
  it("list each market's public holidays from its own government's pages, for whole years", () => {
    const government = /(?:\.gov\.au|\.gov\.in|\.nic\.in)$/u;
    for (const row of workingDays.holidays) {
      expect(httpsUrl(row.source)).toBe(true);
      expect(new URL(row.source).hostname).toMatch(government);
      for (const date of row.dates) {
        expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
        expect(Number.isNaN(Date.parse(`${date}T00:00:00Z`))).toBe(false);
        expect(row.years).toContain(Number(date.slice(0, 4)));
      }
    }
    // India's three national holidays, every year.
    const india = workingDays.holidays.filter(({ market }) => market === "in");
    expect(india.flatMap(({ yearly }) => yearly ?? []).toSorted()).toEqual([
      "01-26",
      "08-15",
      "10-02",
    ]);
    // Australia: the national days and each state's and territory's own, for 2026 and 2027, and
    // a national day is a holiday in every state.
    const australia = workingDays.holidays.filter(
      ({ market }) => market === "au"
    );
    const national = australia.find(({ region }) => region === undefined);
    expect(national?.years).toEqual(expect.arrayContaining([2026, 2027]));
    const states = workingDays.regions.filter(({ market }) => market === "au");
    expect(states.map(({ region }) => region).toSorted()).toEqual(
      ["act", "nsw", "nt", "qld", "sa", "tas", "vic", "wa"].toSorted()
    );
    for (const { region } of states) {
      const own = australia.find((row) => row.region === region);
      expect(own?.years).toEqual(expect.arrayContaining([2026, 2027]));
      expect(
        (national?.dates ?? []).filter((date) => !own?.dates.includes(date))
      ).toEqual([]);
    }
    // A zone tells a state only where that state alone keeps it (ESW11). Sydney's is the one zone
    // two states keep, New South Wales and the ACT, so it tells neither, and a count there reads
    // both their lists, the latest end kept (ESW15). Every state keeps a zone.
    const keepers = new Map<string, string[]>();
    for (const { region, zones: each } of states) {
      for (const zone of each) {
        keepers.set(zone, [...(keepers.get(zone) ?? []), region]);
      }
    }
    expect([...keepers].filter(([, each]) => each.length > 1)).toEqual([
      ["Australia/Sydney", ["nsw", "act"]],
    ]);
    for (const [zone, [first, ...more]] of keepers) {
      expect(regionOfZone(workingDays, "au", zone)).toBe(
        more.length === 0 ? first : undefined
      );
    }
    expect(states.filter(({ zones: each }) => each.length === 0)).toEqual([]);
  });

  // ESW22: the proof reads a market's zones by its own id (`zonesFor`), and a date of its lines in
  // its country's first zone (`dayZoneOf`), so every market the book holds is one country's own,
  // whose zones are held, and never a state's or a group's.
  it("hold organisations only in markets that are one country's own, whose zones are held", () => {
    const markets = new Set(
      escalationOrganisations.map(({ market }) => market)
    );
    expect([...markets].toSorted()).toEqual(["au", "in"]);
    for (const market of markets) {
      const countries = controlPlane.markets[market]?.countries ?? [];
      expect(countries).toEqual([market.toUpperCase()]);
      expect(zonesForCountries(undefined, countries)).toEqual(
        zonesFor(undefined, market.toUpperCase())
      );
      expect(dayZoneOf(undefined, countries)).toBe(
        zonesFor(undefined, market.toUpperCase())[0]
      );
    }
  });
});
