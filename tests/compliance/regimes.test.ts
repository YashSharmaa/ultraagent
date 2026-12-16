/**
 * The seeds as they were read. `tests/fixtures/regime-seeds.json` pins what research said, so
 * dropping a seed or quietly weakening one fails here with no folder of seeds in sight. Where
 * `REGIME_SEEDS_DIR` names a folder of the seeds as first read, this also compares against it.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { processEnvironment } from "@shared/environment/process";
import {
  complianceControls,
  countryTable,
  regimeLadder,
  regimeTable,
} from "@config/regimes";
import controlPlane from "@config/control-plane";
import { marketStanding } from "@core/compliance/ladder";
import { obligationKey, regimeSchema } from "@core/compliance/regime";

const pinnedSchema = z.object({
  regimes: z.array(z.string()),
  obligations: z.record(
    z.string(),
    z.object({
      category: z.string(),
      kind: z.string(),
      blocksLive: z.boolean(),
      needsCounsel: z.boolean(),
      source: z.string(),
      retrieved: z.string(),
      deadline: z.string().nullable(),
      inForceFrom: z.string().nullable(),
      reviewBy: z.string(),
      requestClock: z.unknown(),
      suggestedControl: z.string().nullable(),
      /** Digests, so a word changed in what a seed says or asks shows up here. */
      requirement: z.string(),
      summary: z.string(),
    })
  ),
  countries: z.record(
    z.string(),
    z.object({
      recommendedStatus: z.string(),
      wave: z.number().nullable(),
      openaiSupported: z.union([z.boolean(), z.string()]),
      regimes: z.array(z.string()),
    })
  ),
});

const pinned = pinnedSchema.parse(
  JSON.parse(readFileSync("tests/fixtures/regime-seeds.json", "utf8"))
);

/** A folder of the seeds as first read, one JSON file a regime. No default: unset, it is skipped. */
const researchFolder = processEnvironment().REGIME_SEEDS_DIR ?? "";

/**
 * Regimes that are not research's seeds but our own locks, on nothing a market's standing reads:
 * the waitlist's one notice, one counsel sign-off per market (C3A2, ruling R3). The seeds' checks
 * below read the seeds alone, and each lock has checks of its own at the end of this file.
 */
const ownLocks = new Set(["waitlist-notice"]);
const seedTable = regimeTable.filter((regime) => !ownLocks.has(regime.id));

const obligations = seedTable.flatMap((regime) =>
  regime.obligations.map((obligation) => ({
    key: obligationKey(regime.id, obligation.id),
    regime,
    obligation,
  }))
);

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** What a seed's `suggestedControl` may be met by, or supported by. See the test below. */
const whatMeetsWhat = {
  "age.gate_18_stop_on_signal": ["age.stop_on_signal"],
  "age.assurance_port": ["age.self_declare"],
  "consent.ledger": ["consent.ledger"],
  "rights.request_timer": ["rights.request_timer"],
  "rights.timer": ["rights.request_timer"],
  "incident.register": ["incident.clocks"],
  "gate.age18": ["age.stop_on_signal"],
  "promo.written_optin": ["promo.off"],
  "retention.schedule": ["retention.schedule"],
  "optout.natural_language": [
    "optout.natural_language",
    "spam.no_commercial_messages",
  ],
  "rights.chat-intents": ["rights.chat_intents"],
  "output-guard-identity": ["output_guard.identity"],
  "crisis-protocol": ["crisis.protocol"],
  "promo.written_optin_gate": ["decline.no_marketing_offer", "promo.off"],
  "domain-policy-table": ["account_automation.gate"],
  "no-training-attestation": ["attestation.no_training"],
  "incident.deadline_engine": ["incident.clocks"],
  "gate.deny_market": ["gate.deny_market"],
  "quiet-hours": ["proactive.initiate", "promo.off"],
  "promo.off_until_registered": ["promo.off"],
  "disclosure.engine": ["disclosure.engine"],
  "disclosure.third_party_label": ["disclosure.third_party_label"],
  "gate.held_no_capture": ["gate.held_no_capture"],
  "retention.schedule_purge": ["retention.schedule"],
  "deny-list": ["gate.deny_market"],
  "retention.in_floor_1y": ["retention.schedule"],
  "rights.erase_receipt": ["rights.erase_receipt"],
  "sms.off.in": ["sms.ignored"],
  "voice_calls.off.in": ["tools.no_voice_calls"],
  "retention.purge-job": ["retention.schedule"],
  "vault-per-site-approval": ["account_automation.gate"],
  "label.third_party_output": ["disclosure.third_party_label"],
  // By its family: that control's name is on a short list in `no-card-storage.test.ts`.
  "card.no-sad": ["card."],
  "card.stored-cards-off": ["card.stored_cards_off"],
  "card.pan-guard": ["card.pan_guard"],
  "decline.no_marketing_offer": ["decline.no_marketing_offer"],
  "retention.proof-check": ["retention.schedule"],
  "ai.crisis-counters": ["crisis.counters"],
  "claims-from-declarations": ["copy.no_hipaa_claim", "retention.claim_gate"],
  "covered-entity-signal": ["health.covered_entity_signal"],
  "ny-unverified-mode": ["age.unverified_mode"],
  "no-therapy-positioning": ["output_guard.identity"],
  "sensitive-data-consent": ["health.memory_consent"],
  "natural-language-opt-out": ["optout.natural_language"],
  "voice-calls-off": ["tools.no_voice_calls"],
  "health-consent-step": ["health.memory_consent"],
  // The notice before counting testers supports the first-run notice; counsel settles it (KB4).
  "notice.first_run": ["notice.usage_counts"],
  // Launch readiness for Australia and India (decisions LB3 to LB8).
  "promo.sender_id": ["spam.no_commercial_messages"],
  "retention.safety_records": ["retention.safety_records"],
  "trust.vendor_countries": ["trust.vendor_countries"],
  "vendor-country-list-sync": ["vendor_list.sync"],
  "otp_relay.block": ["otp_relay.block"],
  // The EQ round's control over fixed copy and notes (C, plan section 5.3).
  "proactive.no_feelings_questions": ["proactive.no_feelings_questions"],
} as const satisfies Readonly<Record<string, readonly string[]>>;
const controlsForWhatItAsks = new Map<string, readonly string[]>(
  Object.entries(whatMeetsWhat)
);

describe("the regimes", () => {
  it("has every seed, and one file for each", () => {
    expect(pinned.regimes).toHaveLength(143);
    expect(seedTable.map((regime) => regime.id).toSorted()).toEqual(
      [...pinned.regimes].toSorted()
    );
    const files = readdirSync("config/regimes")
      .filter((name) => name.endsWith(".json") && name !== "countries.json")
      .map((name) => name.replace(/\.json$/u, ""))
      .filter((id) => !ownLocks.has(id))
      .toSorted();
    expect(files).toEqual([...pinned.regimes].toSorted());
  });

  it("has every obligation of every seed", () => {
    expect(Object.keys(pinned.obligations)).toHaveLength(613);
    expect(obligations.map(({ key }) => key).toSorted()).toEqual(
      Object.keys(pinned.obligations).toSorted()
    );
  });

  it("has not changed what any seed says it is, its source or when it was read", () => {
    expect(
      Object.fromEntries(
        obligations.map(({ key, obligation }) => [
          key,
          {
            category: obligation.category,
            kind: obligation.kind,
            blocksLive: obligation.blocksLive,
            needsCounsel: obligation.needsCounsel,
            source: obligation.source,
            retrieved: obligation.retrieved,
            deadline: obligation.deadline,
            inForceFrom: obligation.inForceFrom,
            reviewBy: obligation.reviewBy,
            requestClock: obligation.requestClock ?? null,
            suggestedControl: obligation.suggestedControl,
            requirement: digest(obligation.requirement),
            summary: digest(obligation.summary),
          },
        ])
      )
    ).toEqual(pinned.obligations);
  });

  /**
   * Which control may be named for which thing a seed asks. A claim that an unrelated control
   * meets an obligation reads the same as a true one anywhere else: the control exists, its test
   * passes and the doctor is content. So the pairs are written down, and a new one is a change
   * someone has to read.
   */
  it("names only a control that goes with what the seed asks", () => {
    const named = obligations.flatMap(({ key, obligation }) => {
      const { met } = obligation;
      const control =
        met.how === "automated"
          ? met.control
          : met.how === "counsel" || met.how === "unmet"
            ? met.supportedBy
            : undefined;
      return control === undefined
        ? []
        : [{ key, control, asks: obligation.suggestedControl ?? "nothing" }];
    });
    expect(named.length).toBeGreaterThan(50);
    expect(
      named
        .filter(
          ({ control, asks }) =>
            !controlsForWhatItAsks
              .get(asks)
              ?.some((allowed) =>
                allowed.endsWith(".")
                  ? control.startsWith(allowed)
                  : control === allowed
              )
        )
        .map(({ key, control, asks }) => `${key}: ${control} for ${asks}`)
    ).toEqual([]);
  });

  // Only where `REGIME_SEEDS_DIR` names a folder of the seeds. The pinned copy above is what holds
  // everywhere else.
  it.runIf(researchFolder !== "" && existsSync(researchFolder))(
    "agrees with the folder of seeds",
    () => {
      const seedSchema = z.looseObject({
        id: z.string(),
        obligations: z.array(z.looseObject({ id: z.string() })),
      });
      const seeds = readdirSync(researchFolder)
        .filter((name) => name.endsWith(".json") && name !== "countries.json")
        .map((name) =>
          seedSchema.parse(
            JSON.parse(readFileSync(join(researchFolder, name), "utf8"))
          )
        );
      expect(
        Object.fromEntries(
          seeds.map((seed) => [seed.id, seed.obligations.map(({ id }) => id)])
        )
      ).toEqual(
        Object.fromEntries(
          regimeTable.map((regime) => [
            regime.id,
            regime.obligations.map(({ id }) => id),
          ])
        )
      );
    }
  );

  it("gives every obligation its category, source, read date, review date, kind and standing", () => {
    const incomplete = obligations.filter(
      ({ obligation }) =>
        !/^[a-z_]+$/u.test(obligation.category) ||
        !/^https?:\/\//u.test(obligation.source) ||
        !/^\d{4}-\d{2}-\d{2}$/u.test(obligation.retrieved) ||
        obligation.reviewBy <= obligation.retrieved ||
        !["automated", "document", "counsel", "unmet"].includes(
          obligation.met.how
        )
    );
    expect(incomplete.map(({ key }) => key)).toEqual([]);
  });

  it("keeps every source visible on the regime's own file", () => {
    expect(
      regimeTable.map((regime) =>
        regimeSchema
          .parse(
            JSON.parse(readFileSync(`config/regimes/${regime.id}.json`, "utf8"))
          )
          .obligations.map((entry) => entry.source)
      )
    ).toEqual(
      regimeTable.map((regime) =>
        regime.obligations.map((entry) => entry.source)
      )
    );
  });

  it("carries the placeholder that keeps a market with no researched law out of live", () => {
    const placeholder = regimeTable.find(
      (regime) => regime.id === "local-law-unreviewed"
    );
    expect(placeholder?.obligations).toHaveLength(1);
    expect(placeholder?.obligations[0]?.blocksLive).toBe(true);
    expect(placeholder?.obligations[0]?.met.how).toBe("counsel");
  });

  // Nothing here may read as a statement that the law is met when a person still has to say so.
  it("says automated only where the seed allows it and nobody has to read it", () => {
    const automated = obligations.filter(
      ({ obligation }) => obligation.met.how === "automated"
    );
    expect(automated.length).toBeGreaterThan(0);
    expect(
      automated
        .filter(
          ({ obligation }) =>
            obligation.kind !== "automatable" || obligation.needsCounsel
        )
        .map(({ key }) => key)
    ).toEqual([]);
  });

  it("keeps everything that needs counsel waiting for a recorded sign-off", () => {
    expect(
      obligations
        .filter(
          ({ obligation }) =>
            (obligation.needsCounsel || obligation.kind === "legal_action") &&
            obligation.met.how !== "counsel"
        )
        .map(({ key }) => key)
    ).toEqual([]);
  });

  it("claims no document, because none has been published", () => {
    expect(
      obligations.filter(({ obligation }) => obligation.met.how === "document")
    ).toEqual([]);
  });

  it("says when each one starts, reading the earliest of any disputed date", () => {
    const of = (key: string) =>
      obligations.find((entry) => entry.key === key)?.obligation.inForceFrom;
    // The signed text said 2027-01-01; the chapter amendment moved it to 2027-06-01 (FPF, updated
    // 2026-11-10), so it is no longer disputed, as a reading for counsel (decision EQ73).
    expect(of("us-ny-art48/certified-age-method")).toBe("2027-06-01");
    // Still the legal date, while a bill would move it to 2027-10-15.
    expect(of("cl-ley-21719/breach-report")).toBe("2026-12-01");
    expect(of("in-dpdp/consent-and-withdrawal")).toBe("2027-05-13");
    expect(of("in-dpdp/contact-grievance-nomination")).toBe("2027-05-13");
    expect(of("in-cert-in/incident-report-6-hours")).toBeNull();
    expect(of("au-privacy-act/adm-transparency")).toBe("2026-12-10");
    // The OAIC's final guidance on it came out on 30 September 2026, and the reading says so
    // rather than that it is still to come (the registry release's privacy truths, PRG212).
    const adm = obligations.find(
      (entry) => entry.key === "au-privacy-act/adm-transparency"
    )?.obligation.requirement;
    expect(adm).toContain("published its final guidance on 30 September 2026");
    expect(adm).not.toMatch(/guidance is not out/u);
    // Its text says it may already bind, so it is read as binding.
    expect(of("us-co-hb1263/age-estimate")).toBeNull();
    // Only proposed, so it starts on no date at all.
    expect(of("sa-pdpl-draft-2026/breach-no-threshold")).toBeNull();
  });
});

describe("what the gate reads", () => {
  it("is the blocking obligations and nothing else, with no prose", () => {
    const blocking = obligations.filter(
      ({ obligation }) => obligation.blocksLive
    );
    expect(blocking).toHaveLength(425);
    expect(
      Object.values(regimeLadder).flatMap((regime) => regime.blocking)
    ).toHaveLength(425);
    expect(JSON.stringify(regimeLadder)).not.toContain("https://");
  });

  it("is what the control plane holds, so a change to a regime changes the policy version", () => {
    expect(controlPlane.regimes).toEqual(regimeLadder);
  });
});

describe("the country table", () => {
  it("has all 249 codes and Kosovo's XK (OBR2), and what each one was seeded with", () => {
    expect(countryTable).toHaveLength(250);
    expect(new Set(countryTable.map((row) => row.iso2)).size).toBe(250);
    expect(
      Object.fromEntries(
        countryTable.map((row) => [
          row.iso2,
          {
            recommendedStatus: row.recommendedStatus,
            wave: row.wave,
            openaiSupported: row.openaiSupported,
            regimes: row.regimes,
          },
        ])
      )
    ).toEqual(pinned.countries);
  });

  it("leaves one regime unattached on purpose, and none missing", () => {
    const attached = new Set(countryTable.flatMap((row) => row.regimes));
    expect(
      regimeTable.map((regime) => regime.id).filter((id) => !attached.has(id))
    ).toEqual(["us-hipaa", "waitlist-notice"]);
  });

  it("gives no country an empty list, which would read as no obligations", () => {
    expect(
      countryTable
        .filter((row) => row.regimes.length === 0)
        .map((row) => row.iso2)
    ).toEqual([]);
  });
});

describe("the control library", () => {
  it("is where every control an obligation names comes from", () => {
    const named = obligations.flatMap(({ obligation }) => {
      const { met } = obligation;
      if (met.how === "automated") return [met.control];
      if (met.how === "document") return [];
      return met.supportedBy ? [met.supportedBy] : [];
    });
    expect(named.length).toBeGreaterThan(0);
    expect(
      named.filter((control) => !Object.hasOwn(complianceControls, control))
    ).toEqual([]);
  });
});

describe("our own lock on the waitlist's notice (C3A2, ruling R3)", () => {
  const lock = regimeTable.find((regime) => regime.id === "waitlist-notice");
  const keepsAList = Object.entries(controlPlane.markets)
    .filter(
      ([id, market]) =>
        !id.startsWith("__") &&
        market.status !== "deny" &&
        market.status !== "hold" &&
        // The closed beta's market of places alone keeps no list (`no_capture`, CBA1).
        !market.placesOnly
    )
    .map(([id]) => id)
    .toSorted();

  it("has one counsel sign-off to wait for per market that can keep a list, and blocks nothing", () => {
    expect(lock).toBeDefined();
    const ids = (lock?.obligations ?? []).map(({ id }) => id);
    expect(ids.toSorted()).toEqual(
      keepsAList.map((market) => `number-ownership-${market}`)
    );
    expect(
      (lock?.obligations ?? []).filter(
        (each) =>
          each.blocksLive ||
          !each.needsCounsel ||
          each.kind !== "legal_action" ||
          each.met.how !== "counsel" ||
          each.source !== "decision O9"
      )
    ).toEqual([]);
  });

  it("changes no market's standing, since no market lists it", () => {
    const now = Date.parse("2026-11-19T12:00:00Z");
    const { "waitlist-notice": _lock, ...without } = controlPlane.regimes;
    const standing = (regimes: typeof controlPlane.regimes) =>
      Object.fromEntries(
        Object.keys(controlPlane.markets).map((id) => [
          id,
          marketStanding(
            {
              plane: { markets: controlPlane.markets, regimes },
              now,
              signoffs: [],
            },
            id
          ),
        ])
      );
    expect(
      Object.values(controlPlane.markets).filter((market) =>
        market.regimes.includes("waitlist-notice")
      )
    ).toEqual([]);
    expect(standing(controlPlane.regimes)).toEqual(standing(without));
  });
});
