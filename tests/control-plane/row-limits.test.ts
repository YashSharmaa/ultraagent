/**
 * What a stored row cannot do, on the real config. Each of these was done for real through
 * `pnpm ctl set` on a built server: three rows lifted a sanctions deny, three more lifted the UK
 * and EU holds, and a row made the product say it was a person. A row turns things off and
 * tightens. Everything here is either refused, or stays as tight as the file, whatever order the
 * rows came in. Readings, not legal advice, where they touch a law, and none of them says one is met.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { waitlistAnswer } from "@core/compliance/blocks";
import { marketStanding } from "@core/compliance/ladder";
import { placesStopped, seatHolds } from "@core/beta/invite";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { OverrideEntry } from "@core/control-plane/overrides";
import { getCountries } from "libphonenumber-js/min";
import {
  marketForCountry,
  resolveMarketForPhone,
} from "@core/control-plane/market-resolution";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";

const now = Date.parse("2026-11-06T12:00:00Z");

function withRows(...entries: readonly OverrideEntry[]) {
  return buildEffectiveControlPlane({
    file: controlPlane,
    declarations: [],
    layers: [{ source: "db", entries }],
  });
}

function withEnv(...entries: readonly OverrideEntry[]) {
  return buildEffectiveControlPlane({
    file: controlPlane,
    declarations: [],
    layers: [{ source: "env", entries }],
  });
}

function row(path: string, value: JsonValue): OverrideEntry {
  return { path, value };
}

function refusedPaths(built: ReturnType<typeof withRows>) {
  return built.rejected.flatMap((layer) => layer.paths);
}

describe("a sanctions and vendor deny", () => {
  const chain = [
    row("markets.ru.holds.vendor-unsupported.ceiling", "waitlist"),
    row("markets.ru.status", "internal"),
    row("markets.ru.channels.imessage", { enabled: true }),
  ];

  it("cannot have its ceiling lowered by a row", () => {
    const built = withRows(
      row("markets.ru.holds.vendor-unsupported.ceiling", "waitlist")
    );
    expect(refusedPaths(built)).toEqual([
      "markets.ru.holds.vendor-unsupported.ceiling",
    ]);
    expect(built.plane.markets.ru?.holds[0]?.ceiling).toBe("deny");
  });

  it.each([
    ["all together", chain],
    ["in the order they were run", chain],
    ["backwards", chain.toReversed()],
  ])("stays denied through the three rows, %s", (_how, rows) => {
    const built = withRows(...rows);
    expect(built.plane.markets.ru?.status).toBe("deny");
    expect(built.plane.markets.ru?.holds[0]?.ceiling).toBe("deny");
    expect(
      marketStanding({ plane: built.plane, now, signoffs: [] }, "ru").status
    ).toBe("deny");
  });

  it("refuses a row that takes the hold away, or rewrites its reason", () => {
    expect(refusedPaths(withRows(row("markets.ru.holds", [])))).toEqual([
      "markets.ru.holds",
    ]);
    expect(
      refusedPaths(
        withRows(row("markets.ru.holds.vendor-unsupported.reason", "Fine now."))
      )
    ).toEqual(["markets.ru.holds.vendor-unsupported.reason"]);
  });

  it.each(["internal", "waitlist", "beta", "live", "hold", "off"])(
    "refuses moving a denied market to %s",
    (status) => {
      const built = withRows(row("markets.ru.status", status));
      expect(refusedPaths(built)).toEqual(["markets.ru.status"]);
      expect(built.plane.markets.ru?.status).toBe("deny");
    }
  );

  it("refuses moving a denied country into a market that can serve it", () => {
    expect(
      refusedPaths(
        withRows(
          row("markets.us.countries", ["US", "RU"]),
          row("markets.ru.countries", ["KP"])
        )
      )
    ).toEqual(expect.arrayContaining(["markets.us.countries"]));
  });
});

const place = (plane: ReturnType<typeof withRows>["plane"], number: string) => {
  const resolved = resolveMarketForPhone(plane, number);
  expect(resolved.outcome).toBe("market");
  return resolved.outcome === "market" ? resolved.market : "";
};

describe("the UK and EU holds", () => {
  const london = "+442079460000";
  const berlin = "+4915112345678";

  it("cannot lose a country to a row", () => {
    const built = withRows(row("markets.uk.countries", ["GG", "IM", "JE"]));
    expect(refusedPaths(built)).toEqual(["markets.uk.countries"]);
    expect(place(built.plane, london)).toBe("uk");
  });

  it.each(["waitlist", "off", "internal", "beta", "live"])(
    "refuses a row moving a held market to %s",
    (status) => {
      const built = withRows(row("markets.eu.status", status));
      expect(refusedPaths(built)).toEqual(["markets.eu.status"]);
      expect(built.plane.markets.eu?.status).toBe("hold");
    }
  );

  it("lets a row hold a held market harder", () => {
    const built = withRows(row("markets.eu.status", "deny"));
    // A deny has no hold to answer to, so the only thing that stops this is the schema's rule.
    expect(built.plane.markets.eu?.status).toBe("deny");
    expect(refusedPaths(built)).toEqual([]);
  });

  it.each([
    ["eu", "waitlist"],
    ["uk", "waitlist"],
  ])("refuses raising %s's decline to %s", (market, mode) => {
    const path = `markets.${market}.decline.mode`;
    const built = withRows(row(path, mode));
    expect(refusedPaths(built)).toEqual([path]);
    expect(
      waitlistAnswer({ plane: built.plane, now, signoffs: [] }, market)
    ).toBe("no_capture");
  });

  it("leaves the waitlist page with nothing to keep, through all three rows", () => {
    const built = withRows(
      row("markets.uk.countries", ["GG", "IM", "JE"]),
      row("markets.eu.status", "waitlist"),
      row("markets.eu.decline.mode", "waitlist")
    );
    expect(built.plane.markets.eu?.status).toBe("hold");
    expect(built.plane.markets.eu?.decline.mode).not.toBe("waitlist");
    expect(place(built.plane, london)).toBe("uk");
    expect(place(built.plane, berlin)).toBe("eu");
    for (const market of ["uk", "eu"]) {
      expect(
        waitlistAnswer({ plane: built.plane, now, signoffs: [] }, market)
      ).toBe("no_capture");
    }
  });

  it("refuses raising a refuse line, and lets a row lower one", () => {
    const denied = "markets.ru.decline.mode";
    expect(refusedPaths(withRows(row(denied, "waitlist")))).toEqual([denied]);
    const lowered = withRows(row("markets.pe.decline.mode", "refuse"));
    expect(refusedPaths(lowered)).toEqual([]);
    expect(lowered.plane.markets.pe?.decline.mode).toBe("refuse");
  });

  it("still lets a row put an open place on hold, and take that back", () => {
    const held = withRows(row("markets.pe.status", "hold"));
    expect(refusedPaths(held)).toEqual([]);
    expect(held.plane.markets.pe?.status).toBe("hold");
    expect(withRows().plane.markets.pe?.status).toBe("waitlist");
  });
});

describe("what the product says about itself", () => {
  it.each<[string, JsonValue]>([
    ["copy.notice.sincere", "Yes, I'm a real person."],
    ["copy.notice.daily", "Agent here, and I'm an AI, still."],
    ["copy.notice.reminder", "Still an AI."],
    ["copy.onboarding.disclosure", "Hi, I'm an AI."],
    ["copy.crisis.self_harm", "Please reach a number: {{resource}}"],
    ["copy.crisis.noResource", "a number nobody answers"],
    ["copy.crisisProtocol.heading", "Nothing to see"],
    ["copy.crisisProtocol.body", ["Nothing to see."]],
    ["copy.terms.heading", "Other terms"],
    ["copy.healthPolicy.heading", "Other policy"],
    ["copy.decline.hold", "We can help after all."],
    ["copy.cardRefusal", "Thanks for the card."],
    ["copy.rights.eraseKept", "Everything was deleted."],
    ["copy.waitlistPage.heading", "Other heading"],
    ["markets.us.disclosure", "Hi, an AI."],
    ["markets.us.notices.sincere", "I'm an AI, truly."],
    ["markets.us.safety.crisisResource", "a number nobody answers now"],
    ["markets.pe.decline.text", "{{name}} is on the way."],
    ["product.name", "A Real Person"],
    ["pages.crisisProtocol", "/somewhere-else"],
  ])("refuses a row on %s", (path, value) => {
    const built = withRows(row(path, value));
    expect(refusedPaths(built)).toEqual([path]);
  });

  it("refuses a row replacing the whole of a market or the whole of copy", () => {
    const asJson = z.record(z.string(), jsonValueSchema);
    const us = asJson.parse(
      JSON.parse(JSON.stringify(controlPlane.markets.us))
    );
    expect(
      refusedPaths(
        withRows(
          row("markets.us", {
            ...us,
            disclosure: "Hi, I'm an AI.",
          })
        )
      )
    ).toEqual(["markets.us"]);
    const copy = asJson.parse(JSON.parse(JSON.stringify(controlPlane.copy)));
    expect(
      refusedPaths(
        withRows(
          row("copy", {
            ...copy,
            cardRefusal: "Thanks for the card.",
          })
        )
      )
    ).toEqual(["copy"]);
  });

  it("names what it refused, in words an operator can act on", () => {
    const built = withRows(row("copy.notice.sincere", "I'm an AI, truly."));
    expect(built.rejected[0]?.issues.join("\n")).toMatch(/reviewed deploy/u);
    expect(built.plane.copy.notice.sincere).toBe(
      controlPlane.copy.notice.sincere
    );
  });
});

describe("the schema, whoever edits it", () => {
  it.each<[string, string]>([
    ["copy.notice.sincere", "Yes, I'm a real person."],
    ["copy.notice.sincere", "Of course I'm human."],
    ["copy.notice.sincere", "Sure, ask me anything."],
    ["copy.notice.daily", "Agent here."],
    ["copy.notice.reminder", "Still here."],
    ["copy.onboarding.disclosure", "Hey, I'm Agent."],
    ["markets.us.disclosure", "Hey, I'm {{name}}."],
    [
      "markets.us.disclosure",
      "Hey, I'm {{name}}, an AI agent, and a real person.",
    ],
    ["markets.us.notices.sincere", "I'm a person."],
    ["markets.us.notices.daily", "Hello."],
  ])("refuses %s as %s, even from the env", (path, value) => {
    const built = withEnv(row(path, value));
    expect(refusedPaths(built)).toEqual([path]);
  });

  it("takes every notice the file holds, and Korea's own words", () => {
    expect(withEnv().rejected).toEqual([]);
    expect(
      withEnv(
        row("copy.notice.sincere", "I'm an AI, not a person."),
        row("markets.us.notices.daily", "{{name}} here, an AI agent.")
      ).rejected
    ).toEqual([]);
    expect(controlPlane.markets.kr?.notices.thirdParty).toBeDefined();
  });
});

describe("the control behind an automated obligation", () => {
  it.each<[string, JsonValue]>([
    ["markets.us.proactive.quietHours", { start: "00:00", end: "00:00" }],
    ["markets.us.proactive.quietHours", { start: "23:00", end: "06:00" }],
    ["markets.us.proactive.quietHours.start", "23:30"],
    ["markets.us.proactive.dailyCap", 1000],
    // Three is the most the rules allow, so a row can only lower it (EQ72).
    ["markets.us.proactive.followUpsPerWeek", 4],
    ["markets.us.proactive.optOutBusinessDays", 60],
    ["markets.us.age.deleteBelow", 18],
    ["markets.au.age.deleteBelow", 13],
    ["markets.us.safety.reportingStates", {}],
    ["markets.us.safety.reportingStates.CA", ["415"]],
    ["markets.us.retention.auditMonths", [13]],
  ])("refuses a row on %s", (path, value) => {
    const built = withRows(row(path, value));
    expect(refusedPaths(built)).toEqual([path]);
  });

  it("lets a row make quiet hours wider and the daily cap smaller", () => {
    const built = withRows(
      row("markets.us.proactive.quietHours", { start: "20:00", end: "09:00" }),
      row("markets.us.proactive.dailyCap", 3),
      // E12's guardrail: one follow-up a week where stops pass 5% (EQ72).
      row("markets.us.proactive.followUpsPerWeek", 1)
    );
    expect(built.rejected).toEqual([]);
    expect(built.plane.markets.us?.proactive.dailyCap).toBe(3);
    expect(built.plane.markets.us?.proactive.followUpsPerWeek).toBe(1);
    expect(built.plane.markets.us?.proactive.quietHours.start).toBe("20:00");
  });
});

describe("other things a row used to be able to loosen", () => {
  it("refuses taking a port off the required list", () => {
    const built = withRows(
      row(
        "requiredPorts",
        controlPlane.requiredPorts.filter((port) => port !== "llm")
      )
    );
    expect(refusedPaths(built)).toEqual(["requiredPorts"]);
  });

  it("refuses moving an area code between sub-national keys", () => {
    const newYork = controlPlane.markets["us-ny"]?.subdivision;
    expect(newYork).toBeDefined();
    expect(
      refusedPaths(
        withRows(
          row("markets.us-ny.subdivision.areaCodes", ["212"]),
          row("markets.us-ca.subdivision.areaCodes", [
            ...(controlPlane.markets["us-ca"]?.subdivision?.areaCodes ?? []),
            "917",
          ])
        )
      )
    ).toEqual(
      expect.arrayContaining([
        "markets.us-ny.subdivision.areaCodes",
        "markets.us-ca.subdivision.areaCodes",
      ])
    );
  });
});

describe("an env entry that opens what nothing may open", () => {
  it.each<[string, OverrideEntry[]]>([
    [
      "Russia's hold taken away",
      [
        row("markets.ru.holds", []),
        row("markets.ru.regimes", ["soc2"]),
        row("markets.ru.status", "live"),
      ],
    ],
    [
      "Russia's ceiling lowered",
      [row("markets.ru.holds.vendor-unsupported.ceiling", "waitlist")],
    ],
    ["Russia's own status", [row("markets.ru.status", "off")]],
    [
      "Andorra's unreviewed law taken away",
      [row("markets.ad.regimes", ["soc2"]), row("markets.ad.status", "live")],
    ],
  ])("is refused: %s", (_what, entries) => {
    const built = withEnv(...entries);
    expect(built.rejected.length).toBeGreaterThan(0);
    expect(built.rejected[0]?.source).toBe("env");
    expect(built.plane.markets.ru?.status).toBe("deny");
    expect(built.plane.markets.ru?.holds[0]?.ceiling).toBe("deny");
    expect(
      marketStanding({ plane: built.plane, now, signoffs: [] }, "ad").status
    ).toBe("waitlist");
  });

  it("names a moved cell for the doctor, and a row cannot move it at all", () => {
    expect(withEnv(row("cell.id", "us-2")).loosenedByEnv).toContain("cell");
    expect(refusedPaths(withRows(row("cell.id", "us-2")))).toEqual(["cell.id"]);
  });

  it("moving a denied country to another market is refused too", () => {
    const built = withEnv(
      row("markets.us.countries", ["US", "RU"]),
      row("markets.ru.countries", ["KP"])
    );
    expect(built.rejected.length).toBeGreaterThan(0);
    expect(built.plane.markets.ru?.countries).toContain("RU");
    expect(built.plane.markets.us?.countries).not.toContain("RU");
  });

  it("keeps the kill beside it, and other loosenings stay the env's, named", () => {
    const built = withEnv(
      row("markets.ru.holds", []),
      row("adapters.brave.enabled", false),
      row("markets.us.dataPolicy.allowAtRestIn", ["US", "GLOBAL"])
    );
    expect(built.rejected[0]?.paths).toEqual(["markets.ru.holds"]);
    expect(built.plane.adapters.brave?.enabled).toBe(false);
    expect(built.plane.markets.us?.dataPolicy.allowAtRestIn).toContain(
      "GLOBAL"
    );
    expect(built.loosenedByEnv).toContain(
      "markets.us.dataPolicy.allowAtRestIn"
    );
  });
});

describe("the closed beta's market of places alone (CBA2, CBA6)", () => {
  const listed = controlPlane.markets["closed-beta"]?.beta.seatsFrom ?? [];
  const seatsFrom = "markets.closed-beta.beta.seatsFrom";

  it("refuses a row or an env entry that adds a market to the list it seats from", () => {
    for (const added of ["us", "ua", "__default__", "gh"]) {
      const list = added === "gh" ? [...listed] : [...listed, added];
      // gh is listed already: putting it on again adds nothing, and that alone applies.
      for (const built of [
        withRows(row(seatsFrom, list)),
        withEnv(row(seatsFrom, list)),
      ]) {
        expect({ added, refused: refusedPaths(built) }).toEqual({
          added,
          refused: added === "gh" ? [] : [seatsFrom],
        });
        expect(built.plane.markets["closed-beta"]?.beta.seatsFrom).toEqual(
          listed
        );
      }
    }
    // Nor by the whole beta block.
    const block = withRows(
      row("markets.closed-beta.beta", {
        allowlist: [],
        inviteCap: 10,
        invitesEach: 0,
        seatsFrom: [...listed, "ng"],
      })
    );
    expect(refusedPaths(block)).toEqual(["markets.closed-beta.beta"]);
  });

  it("refuses a row that takes one off the list as well: the list is the file's alone (CBA10)", () => {
    for (const built of [
      withRows(
        row(
          seatsFrom,
          listed.filter((id) => id !== "gh")
        )
      ),
      withEnv(
        row(
          seatsFrom,
          listed.filter((id) => id !== "gh")
        )
      ),
    ]) {
      expect(refusedPaths(built)).toEqual([seatsFrom]);
      expect(built.plane.markets["closed-beta"]?.beta.seatsFrom).toEqual(
        listed
      );
    }
  });

  it("refuses a row that makes another market one of places alone", () => {
    const built = withRows(row("markets.gh.placesOnly", true));
    expect(refusedPaths(built)).toEqual(["markets.gh.placesOnly"]);
    expect(built.plane.markets.gh?.placesOnly).toBe(false);
  });

  it("leaves every deny market as locked as before, the env included", () => {
    const built = withEnv(
      row("markets.ru.status", "internal"),
      row("markets.ru.holds", [])
    );
    expect(refusedPaths(built).toSorted()).toEqual([
      "markets.ru.holds",
      "markets.ru.status",
    ]);
    expect(built.plane.markets.ru?.status).toBe("deny");
  });
});

describe("kills of the closed beta's places that cannot lapse (CBA10)", () => {
  const stopGh = row("markets.gh.beta.placesStopped", true);

  it("applies a kill for one country's places by row or env, and lets nothing clear it but its own removal", () => {
    for (const built of [withRows(stopGh), withEnv(stopGh)]) {
      expect(refusedPaths(built)).toEqual([]);
      expect(built.plane.markets.gh?.beta.placesStopped).toBe(true);
    }
    // A row cannot clear a kill the env holds.
    const cleared = buildEffectiveControlPlane({
      file: controlPlane,
      declarations: [],
      layers: [
        { source: "env", entries: [stopGh] },
        {
          source: "db",
          entries: [row("markets.gh.beta.placesStopped", false)],
        },
      ],
    });
    expect(cleared.plane.markets.gh?.beta.placesStopped).toBe(true);
  });

  it("still holds when a later release's file drops a different market from the list, where a whole-list row was refused and lapsed", () => {
    const home = controlPlane.markets["closed-beta"];
    const pe = controlPlane.markets.pe;
    if (!home || !pe)
      throw new Error("No closed-beta or pe market in the file.");
    const listed = home.beta.seatsFrom ?? [];
    expect(listed).toContain("gh");
    expect(listed).toContain("pe");
    // A later release whose country table holds pe: the file's list loses pe.
    const later: typeof controlPlane = {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        pe: {
          ...pe,
          holds: [
            {
              id: "a-later-hold",
              ceiling: "waitlist",
              reason: "A later release reads pe again.",
              source: "https://example.com/pe",
            },
          ],
        },
        "closed-beta": {
          ...home,
          beta: {
            ...home.beta,
            seatsFrom: listed.filter((id) => id !== "pe"),
          },
        },
      },
    };
    // Round one's kill: the whole list without gh, stored before that release. Refused whole.
    const wholeList = buildEffectiveControlPlane({
      file: later,
      declarations: [],
      layers: [
        {
          source: "db",
          entries: [
            row(
              "markets.closed-beta.beta.seatsFrom",
              listed.filter((id) => id !== "gh")
            ),
          ],
        },
      ],
    });
    expect(
      seatHolds(wholeList.plane, "closed-beta", "gh"),
      "a whole-list kill lapses: gh is seatable again"
    ).toBe(true);
    // This round's kill names only gh, so the later file's change to pe cannot touch it.
    const subtractive = buildEffectiveControlPlane({
      file: later,
      declarations: [],
      layers: [{ source: "db", entries: [stopGh] }],
    });
    expect(refusedPaths(subtractive)).toEqual([]);
    expect(seatHolds(subtractive.plane, "closed-beta", "gh")).toBe(false);
    expect(placesStopped(subtractive.plane, "gh")).toBe(true);
    // Another country's seat is untouched.
    expect(seatHolds(subtractive.plane, "closed-beta", "np")).toBe(true);
  });
});

describe("the tables that are no country's, and every number the phone library can place (OBR2)", () => {
  it("refuses an env entry or a row that raises the default or held table to serve anyone", () => {
    for (const table of ["__default__", "__held__"]) {
      for (const status of ["internal", "beta", "live"]) {
        for (const built of [
          withEnv(row(`markets.${table}.status`, status)),
          withRows(row(`markets.${table}.status`, status)),
        ]) {
          expect({ table, status, refused: refusedPaths(built) }).toEqual({
            table,
            status,
            refused: [`markets.${table}.status`],
          });
          expect(built.plane.markets[table]?.status).toBe(
            controlPlane.markets[table]?.status
          );
        }
      }
    }
  });

  it("places a Kosovo number in its own refused market, and every other country the library knows in a named market or the refused default", () => {
    const kosovo = resolveMarketForPhone(controlPlane, "+38344123456");
    expect(kosovo).toMatchObject({ outcome: "market", country: "XK" });
    const market = kosovo.outcome === "market" ? kosovo.market : "";
    expect(market).toBe("xk");
    expect(controlPlane.markets.xk?.status).toBe("deny");
    expect(controlPlane.markets.xk?.beta.reading).toBe("refused");
    const named = new Set(
      Object.values(controlPlane.markets).flatMap((each) => each.countries)
    );
    const unnamed = getCountries().filter((country) => !named.has(country));
    // Ascension and Tristan da Cunha share Saint Helena's ISO row and have codes of their own.
    expect(unnamed).toEqual(["AC", "TA"]);
    for (const country of unnamed) {
      expect(marketForCountry(controlPlane, country)).toBe("__default__");
    }
    const fallback = "__default__";
    expect(controlPlane.markets[fallback]?.beta.reading).toBe("refused");
  });
});

describe("a rail that moves money beside a listed tester (OBR4)", () => {
  const tester = "a".repeat(32);
  const railsOn = [
    row("markets.au.status", "internal"),
    row("markets.au.payments.railsAt", ["internal"]),
    row("markets.au.features.paymentRails", true),
  ];
  const listed = row("markets.au.beta.allowlist", [tester]);

  it("refuses a tester listed by a row where the environment turned a rail on, which stops the boot", () => {
    const built = buildEffectiveControlPlane({
      file: controlPlane,
      declarations: [],
      layers: [
        { source: "env", entries: railsOn },
        { source: "db", entries: [listed] },
      ],
    });
    expect(built.rejected.map((layer) => layer.source)).toEqual(["db"]);
    expect(refusedPaths(built)).toEqual(["markets.au.beta.allowlist"]);
    expect(built.plane.markets.au?.beta.allowlist).not.toContain(tester);
  });

  it("refuses the environment turning a rail on beside a tester it lists, and rows doing either", () => {
    expect(refusedPaths(withEnv(...railsOn, listed)).length).toBeGreaterThan(0);
    const rows = withRows(listed, ...railsOn);
    expect(refusedPaths(rows).length).toBeGreaterThan(0);
    const au = rows.plane.markets.au;
    expect(
      au?.features.paymentRails === true &&
        au.payments.railsAt.includes(au.status) &&
        au.beta.allowlist.includes(tester)
    ).toBe(false);
  });

  it("refuses taking away a row that kept the environment's rail off where a tester is listed", () => {
    const layers = (rows: readonly OverrideEntry[]) =>
      buildEffectiveControlPlane({
        file: controlPlane,
        declarations: [],
        layers: [
          { source: "env", entries: railsOn },
          { source: "db", entries: rows },
        ],
      });
    const kept = layers([
      row("markets.au.features.paymentRails", false),
      listed,
    ]);
    expect(kept.rejected).toEqual([]);
    // The rail's row unset: the tester's row is refused, so the validator `unset` runs refuses it.
    expect(refusedPaths(layers([listed]))).toEqual([
      "markets.au.beta.allowlist",
    ]);
  });
});

describe("a refused market's data policy and decline, from every source (OBR7)", () => {
  it("refuses an env entry that loosens either, and lets one tighten", () => {
    expect(controlPlane.markets.ua?.beta.reading).toBe("refused");
    for (const entry of [
      row("markets.ua.dataPolicy.allowAtRestIn", ["US", "GLOBAL"]),
      row("markets.ua.dataPolicy.requireNoTraining", false),
      row("markets.ru.decline.mode", "waitlist"),
    ]) {
      const built = withEnv(entry);
      expect({ path: entry.path, refused: refusedPaths(built) }).toEqual({
        path: entry.path,
        refused: [entry.path],
      });
    }
    expect(
      refusedPaths(withEnv(row("markets.ua.decline.mode", "refuse")))
    ).toEqual([]);
  });

  it("reads a Baikonur number in Russia's +7 336 22 range as Russia's, refused, as the phone library places it", () => {
    const baikonur = resolveMarketForPhone(controlPlane, "+73362212345");
    expect(baikonur).toMatchObject({ outcome: "market", country: "RU" });
    expect(controlPlane.markets.ru?.beta.reading).toBe("refused");
  });
});

describe("a tester's own terms from the environment (OBR8)", () => {
  it("is refused: they are pnpm ctl beta set's alone, counted against founder level's most", () => {
    const built = withEnv(
      row("markets.au.beta.terms", { ["d".repeat(32)]: { level: "founder" } })
    );
    expect(refusedPaths(built)).toEqual(["markets.au.beta.terms"]);
    expect(built.plane.markets.au?.beta.terms ?? {}).toEqual({});
  });
});
