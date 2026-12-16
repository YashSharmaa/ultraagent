/**
 * Every country as a market, on the real config: what each one starts at, where a number
 * lands, and what each block says. No market here serves anyone, and that is the point.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getExampleNumber } from "libphonenumber-js/min";
import examples from "libphonenumber-js/examples.mobile.json";
import type { CountryCode } from "libphonenumber-js/min";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { auditEventSchema } from "@core/audit/events";
import { declineText } from "@core/turn/entry";
import { countryTable } from "@config/regimes";
import { decideCell } from "@core/control-plane/decide";
import { validateControlPlane } from "@core/control-plane/define";
import {
  marketForCountry,
  resolveMarketForPhone,
} from "@core/control-plane/market-resolution";
import {
  buildEffectiveControlPlane,
  controlPlaneTree,
  setAtPath,
} from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";

const { markets } = controlPlane;

function market(id: string) {
  const found = markets[id];
  if (!found) throw new Error(`The config has no market "${id}".`);
  return found;
}

function edited(path: string, value: JsonValue) {
  return validateControlPlane(
    setAtPath(controlPlaneTree(controlPlane), path, value)
  );
}

function textFiles(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? textFiles(path) : [path];
  });
}

describe("the ledger", () => {
  it("can name every market in a row, the tables included", () => {
    const refused = Object.keys(controlPlane.markets).filter(
      (id) =>
        !auditEventSchema.safeParse({
          type: "gate.denied",
          actor: { kind: "system" },
          market: id,
        }).success
    );
    expect(refused).toEqual([]);
  });

  it("keeps the tables apart from each other in a row", () => {
    const named = ["__default__", "__held__", "__deny__"].map(
      (id) =>
        auditEventSchema.parse({
          type: "gate.denied",
          actor: { kind: "system" },
          market: id,
        }).market
    );
    expect(named).toEqual(["default", "held", "deny"]);
  });
});

describe("every country", () => {
  it.each(countryTable.map((row) => [row.iso2, row] as const))(
    "%s has one market, with a status, a wave and regimes",
    (iso2, row) => {
      const owners = Object.entries(markets).filter(
        ([, entry]) => !entry.subdivision && entry.countries.includes(iso2)
      );
      expect(owners).toHaveLength(1);
      const [, owner] = owners[0] ?? [];
      expect(owner?.status).toBe(
        row.recommendedStatus === "beta" ? "waitlist" : row.recommendedStatus
      );
      expect(owner?.wave).toBe(row.wave);
      expect(owner?.regimes).toEqual(expect.arrayContaining(row.regimes));
    }
  );

  it("is not written out by hand", () => {
    const config = readFileSync("config/control-plane.ts", "utf8");
    expect(config.length).toBeLessThan(60_000);
    expect(Object.keys(markets).length).toBeGreaterThan(200);
  });

  it("starts at waitlist or below, and only the dev market is anything else", () => {
    const above = Object.entries(markets).filter(
      ([, entry]) => !["waitlist", "hold", "deny"].includes(entry.status)
    );
    expect(above.map(([id]) => id)).toEqual(["dev"]);
  });

  it("denies the eleven places OpenAI's list leaves out, Kosovo's own row among them (OBR2), each with a hold nothing can lift", () => {
    const denied = Object.entries(markets)
      .filter(([id, entry]) => entry.status === "deny" && id !== "__deny__")
      .map(([id]) => id)
      .toSorted();
    expect(denied).toEqual([
      "by",
      "cn",
      "cu",
      "hk",
      "ir",
      "kp",
      "mo",
      "ru",
      "sy",
      "ve",
      "xk",
    ]);
    expect(denied.map((id) => market(id).holds[0]?.ceiling)).toEqual(
      denied.map(() => "deny")
    );
    expect(denied.map((id) => market(id).decline.mode)).toEqual(
      denied.map(() => "refuse")
    );
  });

  it("holds the EEA, the UK and Switzerland, and everything their numbers cannot be split from", () => {
    const held = countryTable.filter((row) => row.recommendedStatus === "hold");
    expect(held).toHaveLength(44);
    expect(market("eu").countries).toHaveLength(32);
    expect(market("uk").countries.toSorted()).toEqual(["GB", "GG", "IM", "JE"]);
    expect(market("ch").countries).toEqual(["CH"]);
    expect(market("fr-overseas").countries.toSorted()).toEqual([
      "BL",
      "GF",
      "GP",
      "MF",
      "MQ",
      "RE",
      "YT",
    ]);
    expect(
      ["eu", "uk", "ch", "fr-overseas"].map((id) => [
        market(id).status,
        market(id).decline.mode,
      ])
    ).toEqual([
      ["hold", "no_capture"],
      ["hold", "no_capture"],
      ["hold", "no_capture"],
      ["hold", "no_capture"],
    ]);
  });

  it("carries the union of a group's regimes, so a group fails closed", () => {
    const eu = market("eu");
    expect(eu.regimes).toEqual(
      expect.arrayContaining([
        "eu-gdpr",
        "eu-ai-act",
        "eu-dsa",
        "global-sanctions",
      ])
    );
  });

  it("has the three tables it inherits from", () => {
    expect(market("__default__")).toMatchObject({
      status: "waitlist",
      countries: [],
      decline: { mode: "waitlist" },
    });
    expect(market("__default__").regimes).toContain("local-law-unreviewed");
    expect(market("__held__")).toMatchObject({
      status: "hold",
      countries: [],
      decline: { mode: "no_capture" },
    });
    expect(market("__deny__")).toMatchObject({
      status: "deny",
      countries: [],
      decline: { mode: "refuse" },
    });
  });

  it("marks where each launch market goes first, without going there", () => {
    expect(
      ["us", "ca", "in", "au", "nz", "sg"].map((id) => [
        market(id).status,
        market(id).target,
      ])
    ).toEqual(Array.from({ length: 6 }, () => ["waitlist", "beta"]));
  });
});

describe("a sub-national key", () => {
  it.each([
    ["us-ny", "US-NY", "us"],
    ["us-ca", "US-CA", "us"],
    ["us-co", "US-CO", "us"],
    ["ca-qc", "CA-QC", "ca"],
  ])("%s sits inside its country", (id, code, parent) => {
    expect(market(id).subdivision).toMatchObject({ code, of: parent });
    expect(market(id).regimes).toEqual(market(parent).regimes);
  });

  it("runs New York without personal memory or persona, whatever the date", () => {
    expect(market("us-ny").age).toEqual({
      legal: 18,
      assurance: "verify_two_methods",
      unverifiedMode: "no_personal_memory_no_persona",
      deleteBelow: 13,
    });
  });

  it.each(["us-ca", "us-co"])(
    "wants an age check in %s by 2027-01-01",
    (id) => {
      expect(market(id).age).toMatchObject({
        assurance: "estimate",
        effectiveFrom: "2027-01-01",
      });
    }
  );

  it("keeps Québec on waitlist until the French version and its assessment exist", () => {
    expect(market("ca-qc").status).toBe("waitlist");
    expect(market("ca-qc").target).toBeUndefined();
    expect(market("ca-qc").holds[0]?.id).toBe("quebec-french-and-pia");
  });

  it("does not claim a country away from its market", () => {
    expect(marketForCountry(controlPlane, "US")).toBe("us");
    expect(marketForCountry(controlPlane, "CA")).toBe("ca");
  });
});

describe("where a number lands", () => {
  it.each([
    // Shared calling codes, which a prefix check would get wrong.
    ["+79161234567", "RU", "ru", "deny"],
    ["+77011234567", "KZ", "kz", "waitlist"],
    ["+12025550123", "US", "us", "waitlist"],
    ["+14165550123", "CA", "ca", "waitlist"],
    ["+17875550123", "PR", "pr", "waitlist"],
    ["+18765550123", "JM", "jm", "waitlist"],
    ["+13405550123", "VI", "vi", "waitlist"],
    ["+16715550123", "GU", "gu", "waitlist"],
    ["+442079460958", "GB", "uk", "hold"],
    ["+393331234567", "IT", "eu", "hold"],
    ["+390669812345", "VA", "va", "waitlist"],
    ["+4791234567", "NO", "eu", "hold"],
    ["+4779123456", "SJ", "eu", "hold"],
    ["+61412345678", "AU", "au", "waitlist"],
    ["+64211234567", "NZ", "nz", "waitlist"],
    ["+212612345678", "MA", "ma", "waitlist"],
    ["+262692123456", "RE", "fr-overseas", "hold"],
    ["+358401234567", "FI", "eu", "hold"],
    ["+358181234567", "AX", "eu", "hold"],
    ["+590690123456", "GP", "fr-overseas", "hold"],
    ["+59995181234", "CW", "cw", "waitlist"],
    ["+672381234", "NF", "nf", "waitlist"],
  ])("%s is %s, in %s", (phone, country, id, status) => {
    expect(resolveMarketForPhone(controlPlane, phone)).toMatchObject({
      outcome: "market",
      country,
      market: id,
      status,
    });
  });

  it.each([
    ["+12125550123", "us-ny"],
    ["+17482345678", "us-co"],
    ["+13105550123", "us-ca"],
    ["+13035550123", "us-co"],
    ["+15145550123", "ca-qc"],
    ["+14185550123", "ca-qc"],
  ])("%s goes to the sub-national key its area code names", (phone, id) => {
    expect(resolveMarketForPhone(controlPlane, phone)).toMatchObject({
      outcome: "market",
      market: id,
    });
  });

  // The newest overlays. The phone library may not know one yet, and then it is a number nobody
  // can place, which is declined. What it must never be is taken for the country as a whole.
  it.each([
    ["+14652345678", "us-ny"],
    ["+18372345678", "us-ca"],
    ["+13572345678", "us-ca"],
    ["+12732345678", "ca-qc"],
  ])("%s lands on %s or nowhere", (phone, id) => {
    const found = resolveMarketForPhone(controlPlane, phone);
    expect(found.outcome === "market" ? found.market : id).toBe(id);
  });

  it("sends Kosovo to its own denied market, and Ascension, with no row of its own, to the default table (OBR2)", () => {
    expect(resolveMarketForPhone(controlPlane, "+38344123456")).toMatchObject({
      outcome: "market",
      market: "xk",
      country: "XK",
      status: "deny",
    });
    expect(marketForCountry(controlPlane, "AC")).toBe("__default__");
  });

  // Every number the numbering library can show us, for every country it knows. A territory
  // on one calling code can land on a sibling, as Vatican mobiles do on Italy, and only ever
  // on one that is as closed or more so, and nothing denied can be read as anything else.
  it("never lets one country's number be read as somewhere more open", () => {
    const openness = { deny: 0, hold: 1, waitlist: 2, beta: 2 };
    const rows = new Map(countryTable.map((row) => [row.iso2, row]));
    const landings = countryTable.flatMap((row) => {
      const example = getExampleNumber(
        // SAFETY: the library only ever reads this as a key, and answers nothing for one it lacks.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A table's key is a country code when it has one.
        row.iso2 as CountryCode,
        examples
      );
      return example
        ? [
            {
              row,
              resolved: resolveMarketForPhone(controlPlane, example.number),
            },
          ]
        : [];
    });
    expect(landings.length).toBeGreaterThan(200);
    const wrong = landings.flatMap(({ row, resolved }) => {
      if (resolved.outcome !== "market") {
        return [`${row.iso2} reached no market`];
      }
      const landed = rows.get(resolved.country);
      const moreOpen =
        !landed ||
        openness[landed.recommendedStatus] > openness[row.recommendedStatus];
      const denialCrossed =
        (resolved.status === "deny") !== (row.recommendedStatus === "deny");
      return moreOpen || denialCrossed
        ? [`${row.iso2} landed on ${resolved.country}`]
        : [];
    });
    expect(wrong).toEqual([]);
  });
});

describe("what a market cannot be made to say", () => {
  const issuesOf = (path: string, value: JsonValue) => {
    const result = edited(path, value);
    return result.ok ? [] : result.issues;
  };

  it.each(["ru", "cn", "hk", "kp"])(
    "refuses anything but deny for %s, internal included",
    (id) => {
      expect(
        ["internal", "beta", "live", "waitlist"].filter(
          (status) =>
            !issuesOf(`markets.${id}.status`, status)
              .join()
              .includes("nothing but `deny` applies")
        )
      ).toEqual([]);
    }
  );

  it("refuses an empty list of regimes, which would read as no obligations", () => {
    expect(issuesOf("markets.jp.regimes", []).join()).toContain(
      "needs at least one regime"
    );
  });

  it("refuses a regime nobody has written", () => {
    expect(issuesOf("markets.jp.regimes", ["jp-made-up"]).join()).toContain(
      'Unknown regime "jp-made-up"'
    );
  });

  it("refuses logged-in automation where nobody has reviewed the law", () => {
    expect(
      issuesOf("markets.pe.accountAutomation", "user_approved_per_site").join()
    ).toContain("keeps logged-in automation off");
  });

  it("refuses allowed_with_signoff with no sign-off to look for", () => {
    expect(
      issuesOf("markets.jp.accountAutomation", "allowed_with_signoff").join()
    ).toContain("has to name the obligation");
  });

  it.each([
    "Want a text when we open?",
    "We are not here yet. Reply YES for updates.",
    "reply stop to stop",
  ])("refuses decline wording that asks anything: %s", (text) => {
    expect(issuesOf("markets.jp.decline.text", text).join()).toContain(
      "It asks nothing in the thread"
    );
    expect(issuesOf("copy.decline.waitlist", text).join()).toContain(
      "It asks nothing in the thread"
    );
  });

  it("takes wording that only states a fact", () => {
    expect(
      issuesOf("markets.jp.decline.text", "日本ではまだご利用いただけません。")
    ).toEqual([]);
  });
});

describe("what a database row may not change about a market's position", () => {
  const declarations = adapterRegistry.map((entry) => entry.handling);
  const refused = (path: string, value: JsonValue) =>
    buildEffectiveControlPlane({
      file: controlPlane,
      declarations,
      layers: [{ source: "db", entries: [{ path, value }] }],
    }).rejected.flatMap((layer) => layer.issues);

  it.each([
    ["markets.pe.regimes", ["global-sanctions"]],
    ["markets.ca-qc.holds", []],
    ["markets.pr.holds", []],
    ["markets.us.reviewBy", "2031-01-01"],
    ["markets.in.accountAutomation", "user_approved_per_site"],
    ["markets.us.payments.modes", ["partner", "handoff", "link_card"]],
    ["markets.us.features.storedCards", true],
    ["markets.us-ny.age.unverifiedMode", "full"],
    ["markets.us-ny.age.assurance", "neutral_self_declare"],
    ["markets.us-ca.age.effectiveFrom", "2030-01-01"],
    ["markets.us.proactive.promotional", "written_opt_in"],
    ["markets.us.retention.mode", "zdr"],
    ["markets.us-ny.subdivision.areaCodes", ["212"]],
    ["regimes.us-tcpa.blocking", []],
  ])("refuses %s", (path, value) => {
    expect(refused(path, value).join()).toContain("takes a reviewed deploy");
  });

  it("still takes a tightening", () => {
    expect(refused("markets.us.reviewBy", "2026-12-01")).toEqual([]);
    expect(refused("markets.us.accountAutomation", "off")).toEqual([]);
    expect(refused("markets.jp.status", "hold")).toEqual([]);
  });

  it("counts holding and denying a market as a kill the env keeps", () => {
    const effective = buildEffectiveControlPlane({
      file: controlPlane,
      declarations,
      layers: [
        {
          source: "env",
          entries: [{ path: "markets.jp.status", value: "hold" }],
        },
        {
          source: "db",
          entries: [{ path: "markets.jp.status", value: "waitlist" }],
        },
      ],
    });
    expect(effective.plane.markets.jp?.status).toBe("hold");
  });
});

describe("the blocks", () => {
  it("sets account automation per market", () => {
    expect(market("us").accountAutomation).toBe("allowed_with_signoff");
    expect(market("ca").accountAutomation).toBe("allowed_with_signoff");
    expect(market("jp").accountAutomation).toBe("user_approved_per_site");
    expect(market("kr").accountAutomation).toBe("official_rails_only");
    expect(market("in").accountAutomation).toBe("official_rails_only");
    expect(
      Object.entries(markets)
        .filter(
          ([, entry]) =>
            entry.regimes.includes("local-law-unreviewed") &&
            entry.accountAutomation !== "off"
        )
        .map(([id]) => id)
    ).toEqual([]);
  });

  it("sets how money moves, with stored cards off everywhere and UPI only in India", () => {
    // Partner rails and paying on their own device everywhere, Link tokens in North America.
    expect(market("in").payments.modes).toEqual([
      "partner",
      "handoff",
      "upi_link",
    ]);
    expect(market("us").payments.modes).toEqual([
      "partner",
      "link_token",
      "handoff",
    ]);
    expect(market("ca").payments.modes).toEqual([
      "partner",
      "link_token",
      "handoff",
    ]);
    expect(
      Object.entries(markets)
        .filter(
          ([id, entry]) =>
            id !== "in" && entry.payments.modes.includes("upi_link")
        )
        .map(([id]) => id)
    ).toEqual([]);
    expect(
      Object.entries(markets)
        .filter(
          ([id, entry]) =>
            !["us", "ca"].includes(entry.subdivision?.of ?? id) &&
            entry.payments.modes.includes("link_token")
        )
        .map(([id]) => id)
    ).toEqual([]);
    expect(
      Object.entries(markets)
        .filter(
          ([, entry]) =>
            entry.payments.modes.includes("link_card") ||
            entry.features.storedCards === true
        )
        .map(([id]) => id)
    ).toEqual([]);
  });

  it("states retention with its basis, and claims no zero retention anywhere", () => {
    expect(market("us").retention).toMatchObject({
      mode: "abuse_logs_30d",
      messagesDays: 90,
      tracesDays: 35,
      infrastructureLogsDays: 180,
      auditMonths: [13, 24, 60],
    });
    // Live data goes on the same clock as anywhere, and the year is a floor in a sealed store.
    expect(market("in").retention.messagesDays).toBe(90);
    expect(market("in").retention.floors).toContainEqual(
      expect.objectContaining({
        class: "messages",
        days: 365,
        from: "2027-05-13",
        obligation: "in-dpdp/one-year-retention-floor",
      })
    );
    expect(market("in").retention.basis).toContain("DPDP");
    expect(market("in").retention.zeroClaimNeeds).toBe(
      "in-dpdp/one-year-retention-floor"
    );
    expect(
      Object.entries(markets)
        .filter(([, entry]) => entry.retention.mode !== "abuse_logs_30d")
        .map(([id]) => id)
    ).toEqual([]);
  });

  it("keeps promotional messages off everywhere", () => {
    expect(
      Object.entries(markets)
        .filter(([, entry]) => entry.proactive.promotional !== "off")
        .map(([id]) => id)
    ).toEqual([]);
  });

  it("gives each market a disclosure and a crisis line where one has been confirmed", () => {
    expect(
      Object.entries(markets)
        .filter(([, entry]) => !entry.disclosure.includes("AI"))
        .map(([id]) => id)
    ).toEqual([]);
    expect(market("us").safety.crisisResource).toBe("988");
    expect(market("us-ny").safety.crisisResource).toBe("988");
    expect(market("ca").safety.crisisResource).toBe("988");
    expect(market("jp").safety.crisisResource).toBeNull();
  });
});

describe("what a storage rule does", () => {
  it.each(["uz", "kz", "tm"])(
    "keeps %s off this US cell, at any status",
    (id) => {
      expect(market(id).holds[0]?.id).toBe("in-country-storage");
      expect(
        decideCell(controlPlane, id).map((reason) => reason.code)
      ).toContain("cell.at_rest_not_allowed");
    }
  );

  it("keeps Saudi Arabia on waitlist until its final rule", () => {
    expect(market("sa").holds[0]?.id).toBe("final-rule-pending");
  });
});

describe("copy", () => {
  it("states the fact alone when there is no page to link, and only a waitlist links one", () => {
    const fact = controlPlane.copy.decline.waitlist.replaceAll(
      "{{name}}",
      controlPlane.product.name
    );
    expect(declineText(controlPlane, "waitlist")).toBe(fact);
    expect(
      declineText(controlPlane, "waitlist", {
        waitlistUrl: "https://example.com/waitlist",
      })
    ).toBe(`${fact} More here: https://example.com/waitlist`);
    for (const kind of ["hold", "deny", "off", "beta"] as const) {
      expect(
        declineText(controlPlane, kind, {
          waitlistUrl: "https://example.com/waitlist",
        })
      ).not.toContain("example.com");
    }
  });

  it("says nothing about being HIPAA compliant in any copy", () => {
    const copy = JSON.stringify(controlPlane.copy);
    const instructions = textFiles("agent/instructions").map((path) =>
      readFileSync(path, "utf8")
    );
    expect(
      [copy, ...instructions].filter((text) =>
        text.toLowerCase().includes("hipaa")
      )
    ).toEqual([]);
  });

  it("names the product through its one value, and never by name", () => {
    expect(JSON.stringify(controlPlane.copy.decline)).toContain("{{name}}");
    expect(JSON.stringify(controlPlane.copy.decline)).not.toContain(
      controlPlane.product.name
    );
  });

  it("asks nothing in any decline, and links a page only through its own slot", () => {
    expect(
      Object.values(controlPlane.copy.decline).filter(
        (text) => text.includes("?") || text.toLowerCase().includes("reply")
      )
    ).toEqual([]);
    expect(controlPlane.copy.decline.waitlistLink).toContain("{{url}}");
    expect(controlPlane.copy.decline.waitlist).not.toContain("on the list");
  });
});

describe("the tool table", () => {
  it("lists no tool that can place or record a call", () => {
    const names = Object.keys(controlPlane.tools).join(" ");
    expect(names).not.toMatch(/call|dial|phone|voip|record/iu);
  });

  it("marks what logs in, moves money and holds memory", () => {
    expect(controlPlane.tools.fill_from_vault?.accountAutomation).toBe(true);
    expect(controlPlane.tools.fill_from_link?.paymentMode).toBe("link_card");
    expect(
      ["personal_info__*", "profile__*", "workstreams__*"].map(
        (name) => controlPlane.tools[name]?.personalMemory
      )
    ).toEqual([true, true, true]);
  });
});
