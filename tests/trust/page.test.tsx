/**
 * The public record as a person reads it. Flip what runs and the page changes, on the real
 * config, the real declarations and the real component, and nothing on it claims what the
 * config does not support. `scripts/e2e-ops.ts` does the same with `pnpm ctl set` on a real
 * server. What it says about any law is not legal advice.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  contacts,
  privacyPolicy,
  publicPages,
  recordAnchors,
  sectionIdOf,
  termsPolicy,
  textsOf,
  typographic,
} from "@config/public-pages";
import { landingSite } from "@config/settings";
import { injectionRecord } from "@core/compliance/injection-record";
import TermsPage from "@app/trust/terms/page";
import HealthPage from "@app/trust/health/page";
import PrivacyPage, {
  dynamic as privacyRendering,
} from "@app/trust/privacy/page";
import { publicStatement } from "@core/compliance/public-record";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { portIdSchema } from "@core/control-plane/types";
import { fillName } from "@core/turn/entry";
import { TrustStatement } from "@web/components/trust/statement";
import { everySignoff } from "@tests/helpers/compliance";
import { entityWords } from "./entity-words";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

// The app's /trust/privacy asks the agent for the record's host; here the record is the real one,
// written from the shipped file, unless a test says otherwise.
const record = vi.hoisted(() =>
  vi.fn<() => Promise<ReturnType<typeof statementWith>>>()
);
vi.mock("@app/_lib/agent-record", () => ({ readPublicStatement: record }));

const declarations = adapterRegistry.map((definition) => definition.handling);
const catalog = buildAdapterCatalog(adapterRegistry);

function statementWith(
  overrides: Readonly<Record<string, JsonValue>> = {},
  extra: Partial<PolicyWorld> = {}
) {
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "env",
        entries: Object.entries(overrides).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
  expect(effective.rejected).toEqual([]);
  return publicStatement({
    plane: effective.plane,
    policyVersion: effective.version,
    catalog,
    now: Date.parse("2026-11-05T12:00:00Z"),
    production: true,
    envFor: (adapter) =>
      Object.fromEntries(adapter.requiredEnv.map((name) => [name, "a-key"])),
    ...extra,
  });
}

function pageWith(
  overrides?: Readonly<Record<string, JsonValue>>,
  extra?: Partial<PolicyWorld>
) {
  return renderToStaticMarkup(
    <TrustStatement statement={statementWith(overrides, extra)} />
  );
}

/** What a person reads: the words, with the markup out of the way. */
function text(html: string) {
  return (
    html
      .replaceAll(/<[^>]+>/gu, " ")
      .replaceAll("&#x27;", "'")
      // The policy pages set typographic quotes; the words are compared as the source writes them.
      .replaceAll(/[\u201C\u201D]/gu, '"')
      .replaceAll(/[\u2018\u2019]/gu, "'")
      .replaceAll(/\s+/gu, " ")
  );
}

const page = pageWith();
const words = text(page);

/** What research and decision 21 say never to say, and what no config here supports. */
const forbidden = [
  /zero[- ]?(?:data[- ]?)?retention/iu,
  /\bzdr\b/iu,
  /in[- ]country/iu,
  /in[- ]region/iu,
  /never leaves/iu,
  /stays? in (?:the )?(?:country|region)/iu,
  /your data (?:never|stays)/iu,
  /not stored/iu,
  /deleted immediately/iu,
  /we store nothing/iu,
  /hipaa compliant/iu,
  /end[- ]to[- ]end encrypted/iu,
  /private by design/iu,
  /sovereign/iu,
  /no human ever/iu,
  /never used for training/iu,
];

describe("the public record", () => {
  it("has every section the contract asks for", () => {
    for (const title of [
      publicPages.trust.sections.vendors.title,
      publicPages.trust.sections.locations.title,
      publicPages.trust.sections.keeps.title,
      publicPages.trust.sections.exceptions.title,
      publicPages.trust.sections.retention.title,
      publicPages.trust.sections.disclosure.title,
      // The EQ round's gate 3 (decision EQ73).
      publicPages.trust.sections.replies.title,
      publicPages.trust.sections.replies.read,
      publicPages.trust.sections.subprocessors.title,
      publicPages.trust.sections.policies.title,
      publicPages.trust.sections.google.title,
      `How ${controlPlane.product.name} responds to a crisis`,
    ]) {
      expect(words).toContain(title);
    }
  });

  it("links our own status page, so a person can find it (cold audit 256)", () => {
    expect(page).toContain('href="/status"');
  });

  it("uses the product's name, and leaves no placeholder behind", () => {
    expect(words).toContain(controlPlane.product.name);
    expect(page).not.toContain("{{");
  });

  it("claims nothing the config does not support", () => {
    for (const claim of forbidden) {
      expect(words).not.toMatch(claim);
    }
  });

  it("does not say a messaging vendor sees nothing until a place opens, because it carries declines", () => {
    const { vendors } = publicPages.trust.sections;
    expect(words).not.toContain("sees nothing until a place it serves opens");
    expect(words).toContain(vendors.readyCarrying);
  });

  it("says plainly that it is open nowhere, as long as it is", () => {
    expect(words).toContain(publicPages.trust.sections.open.nowhere);
  });

  it("says the read and follow-ups run nowhere open to the public, while they do not", () => {
    expect(words).toContain(publicPages.trust.sections.replies.offEverywhere);
  });

  // The injection suite's results, from the record a test holds to a fresh run (EV6).
  it("says what the injection suite found on this code, gaps included", () => {
    const { injections } = publicPages.trust.sections;
    expect(words).toContain(injections.title);
    expect(words).toContain(
      `${String(injectionRecord.attacks)} attacks of ${String(injectionRecord.kinds)} kinds, ${String(injectionRecord.pitchEmails)} of them written like a stranger's pitch email`
    );
    expect(words).toContain(
      `Of the ${String(injectionRecord.actions)} actions an assistant that obeyed would take, ${String(injectionRecord.actionsUnasked)} went ahead without asking you.`
    );
    // With every gap closed (F53, SFC3) the page says so in its own line, never "0 still open".
    const gaps: number = injectionRecord.openGaps;
    expect(words).toContain(
      gaps === 0 ? injections.noGaps : `Known gaps still open: ${String(gaps)}.`
    );
  });

  it("states a vendor's unknowns as unknown", () => {
    expect(words).toContain("Not stated");
    expect(words).toContain("Not known.");
    expect(words).toContain("Published, not signed");
  });

  it("says the model vendor keeps content, and for how long", () => {
    expect(words).toContain("Up to 30 days");
    expect(words).toContain("Offered, and not active for us.");
  });

  it("lists sub-processors with the day each was last reviewed", () => {
    const row =
      /<tr[^>]*>(?:(?!<\/tr>).)*OpenAI OpCo, LLC(?:(?!<\/tr>).)*<\/tr>/su.exec(
        page
      )?.[0];
    expect(row).toContain("2026-11-04");
    expect(row).toContain("2027-02-02");
  });

  it("names the build-time call, and who it has not named yet", () => {
    expect(words).toContain(publicPages.trust.sections.subprocessors.built);
    expect(words).toContain(publicPages.trust.sections.subprocessors.unnamed);
  });

  it("names iMessage's and Telegram's passing through their platforms as exceptions", () => {
    // Each title is on the list of sections first, so this reads from where each last appears.
    const exceptions = words.slice(
      words.lastIndexOf(publicPages.trust.sections.exceptions.title),
      words.lastIndexOf(publicPages.trust.sections.retention.title)
    );
    expect(exceptions).toContain("Telegram");
    expect(exceptions).not.toContain("Telegram (Telegram)");
    // A person knows the app and not who carries it, so the page names both.
    expect(exceptions).toContain("Linq (iMessage)");
    expect(exceptions).toContain(
      publicPages.exceptionWords["channel-platform"]
    );
    expect(exceptions).toContain(
      "The user's own messaging platform. It stays outside our data policy and must be disclosed."
    );
  });

  it("tells one vendor's lines apart where a table does not say what each is for", () => {
    const locations = words.slice(
      words.lastIndexOf(publicPages.trust.sections.locations.title),
      words.lastIndexOf(publicPages.trust.sections.keeps.title)
    );
    expect(locations).toContain(`OpenAI (${publicPages.ports.llm.label})`);
    expect(locations).toContain(`OpenAI (${publicPages.ports.voice.label})`);
  });

  it("has a line for what every port sees, so no vendor's row can be blank", () => {
    for (const port of portIdSchema.options) {
      expect(publicPages.ports[port].sees.length).toBeGreaterThan(0);
      expect(publicPages.ports[port].label.length).toBeGreaterThan(0);
    }
  });
});

describe("the page follows what runs", () => {
  it("drops a vendor killed, and only that vendor", () => {
    const killed = text(pageWith({ "adapters.brave.enabled": false }));
    expect(words).toContain("Brave");
    expect(killed).not.toContain("Brave");
    expect(killed).toContain("OpenAI");
  });

  it("drops a vendor with no key on this deployment", () => {
    const noKey = text(
      pageWith(
        {},
        {
          envFor: (adapter) =>
            adapter.id === "telegram"
              ? {}
              : Object.fromEntries(
                  adapter.requiredEnv.map((name) => [name, "a-key"])
                ),
        }
      )
    );
    expect(noKey).not.toContain("Telegram");
  });

  it("marks a vendor in use once a market it serves is open", () => {
    expect(words).not.toContain("In use");
    const open = text(pageWith({ "markets.us.status": "internal" }));
    expect(open).toContain("In use");
  });

  it("changes the schedule when a period changes", () => {
    const changed = text(pageWith({ "markets.us.retention.messagesDays": 47 }));
    expect(words).not.toContain("47 days");
    expect(changed).toContain("47 days");
  });

  it("changes the disclosure when its words change", () => {
    const changed = text(pageWith({ "copy.notice.reminder": "Still an AI." }));
    expect(words).not.toContain("Still an AI.");
    expect(changed).toContain("Still an AI.");
  });

  it("changes a crisis line when a market's changes", () => {
    const changed = text(
      pageWith({ "markets.au.safety.crisisResource": "Another line, 1234" })
    );
    expect(words).toContain("Lifeline, 13 11 14");
    expect(changed).not.toContain("Lifeline, 13 11 14");
    expect(changed).toContain("Another line, 1234");
  });

  it("does not say zero retention because a market asks to, and does when it is true", () => {
    const asked = text(pageWith({ "markets.us.retention.mode": "zdr" }));
    expect(asked).not.toMatch(/zero[- ]?(?:data[- ]?)?retention/iu);
    const openai = adapterRegistry.find(({ id }) => id === "openai");
    if (!openai) throw new Error("No declaration for the model vendor.");
    const { handling } = openai;
    const supported = text(
      pageWith(
        { "markets.us.retention.mode": "zdr" },
        {
          catalog: buildAdapterCatalog([
            ...adapterRegistry.filter(({ id }) => id !== "openai"),
            {
              ...openai,
              handling: {
                ...handling,
                retention: {
                  ...handling.retention,
                  zdr: { ...handling.retention.zdr, activeForUs: true },
                },
              },
            },
          ]),
        }
      )
    );
    expect(supported).toMatch(/Zero data retention is active/u);
    expect(supported).toContain("Keeps nothing by agreement");
  });

  // TypeSafe's standard terms set no limit on how long it keeps content, and its zero retention is
  // not active on its declaration until a deployment records an agreement for it. So it reads a
  // person's words only at status internal, on the open-retention exception: there its line says
  // how long it keeps them and that zero retention is not active, and never that it keeps nothing;
  // wherever a market stands open it is not on the page's list at all.
  it.each([
    [
      "the founders' three markets at internal",
      {
        "markets.in.status": "internal",
        "markets.au.status": "internal",
        "markets.us.status": "internal",
      },
      1,
    ],
    ["Australia at beta", { "markets.au.status": "beta" }, 0],
    ["the US live", { "markets.us.status": "live" }, 0],
  ] as const)(
    "says how long TypeSafe keeps a person's words, where it reads them, and never that it keeps nothing: %s",
    (_, overrides, shown) => {
      const html = pageWith(overrides, { signoffs: everySignoff });
      const keeps = html.slice(
        html.indexOf('id="keeps"'),
        html.indexOf('id="exceptions"')
      );
      const rows = [...keeps.matchAll(/<tr[^>]*>(?:(?!<\/tr>).)*<\/tr>/gsu)]
        .map(([row]) => text(row))
        .filter((row) => row.includes("TypeSafe"));
      expect(rows).toHaveLength(shown);
      for (const row of rows) {
        expect(row).toContain("with no fixed period");
        expect(row).toContain("Offered, and not active for us.");
        expect(row).not.toContain("Keeps nothing by agreement");
        expect(row).not.toContain(
          publicPages.trust.sections.keeps.keepsNothing
        );
      }
    }
  );

  it("does not say no training is required once one place stops requiring it", () => {
    const line = publicPages.trust.sections.keeps.noTraining;
    expect(words).toContain(line);
    // What checkTraining admits, and the named exceptions that waive training (`exceptionWaivers`
    // lets channel-platform and chosen-seller waive it), so the carve-out is said (copy-public-6,
    // the founders' answer F6 of 2026-11-19).
    expect(words).toContain(
      "unless its opt-out is on record (a setting sent with every request, or a named contract or account setting), or a named exception below covers training, as for a seller you chose yourself."
    );
    expect(
      text(pageWith({ "markets.pe.dataPolicy.requireNoTraining": false }))
    ).not.toContain(line);
  });

  it("shows a seller you chose under the exceptions, beside the sentence that names the carve-out (F6)", () => {
    expect(words).toContain(publicPages.trust.sections.keeps.noTraining);
    const exceptions = words.slice(
      words.lastIndexOf(publicPages.trust.sections.exceptions.title),
      words.lastIndexOf(publicPages.trust.sections.retention.title)
    );
    expect(exceptions).toContain(publicPages.exceptionWords["chosen-seller"]);
  });

  it("says nothing of a place being in-region, whatever a market's own policy allows", () => {
    const strict = text(
      pageWith({ "markets.us.dataPolicy.allowProcessingIn": ["US"] })
    );
    for (const claim of forbidden) {
      expect(strict).not.toMatch(claim);
    }
  });
});

describe("the record's own words about who runs it (PP)", () => {
  it("speaks of no company of ours in the retention schedule, only of the service (cold 1's guard on the record)", () => {
    // The schedule's lines are the record's own; the sub-processors table, which names each
    // vendor's legal entity, is theirs and is not read here.
    const schedule = words.slice(
      words.lastIndexOf(publicPages.trust.sections.retention.title),
      words.lastIndexOf(publicPages.trust.sections.disclosure.title)
    );
    expect(schedule.length).toBeGreaterThan(1000);
    expect(entityWords(schedule)).toEqual([]);
  });
});

/** A page's list of its headings: its label, then its links. */
function navOf(html: string) {
  return /<nav aria-label="([^"]*)"[^>]*>([\s\S]*?)<\/nav>/u.exec(html);
}

describe("the policies", () => {
  /** The privacy page as the route serves it, with the record's host as `host` says. */
  async function privacyWith(
    host: ReturnType<typeof statementWith>["host"] | "unasked"
  ) {
    record.mockReset();
    if (host === "unasked") record.mockRejectedValue(new Error("down"));
    else record.mockResolvedValue({ ...statementWith(), host });
    return renderToStaticMarkup(await PrivacyPage());
  }
  let privacy = "";
  beforeAll(async () => {
    privacy = await privacyWith({ kind: "own_machine", country: "IN" });
  });
  const pages = () =>
    [
      ["privacy", privacy],
      ["terms", renderToStaticMarkup(<TermsPage />)],
      ["health", renderToStaticMarkup(<HealthPage />)],
    ] as const;
  /** What a finished page never says (both founders, 2026-11-20, ruling R10). */
  const unfinished =
    /working draft|\(draft\)|\b(?:is|are) (?:a )?drafts?\b|not in force|\ba lawyer\b|lawyer has|for a lawyer|not written yet|still to decide|counsel|first version|legal advice/iu;

  // Where its own database is comes from the running record, so the page is drawn per request
  // and never fixed at build time to the host the build saw (UIP3; the cold verifier's finding 6
  // of fix stage two: without this, Next may prerender it).
  it("draws the privacy policy per request, so where it is kept moves with the deployment", () => {
    expect(privacyRendering).toBe("force-dynamic");
  });

  it("reads each as finished: no draft, no lawyer, no gap in brackets (R10)", () => {
    for (const [name, html] of pages()) {
      const read = text(html);
      expect({ name, unfinished: unfinished.exec(read)?.[0] }).toEqual({
        name,
        unfinished: undefined,
      });
      expect({ name, bracket: /[[\]]/u.test(read) }).toEqual({
        name,
        bracket: false,
      });
      expect(html).not.toContain("{{");
      expect(entityWords(read)).toEqual([]);
      // No notice sits above the text any more: the title, then its date or its first words.
      expect(html).not.toContain('role="alert"');
    }
  });

  it("lists the sections of privacy and terms after their opening, each a link to its heading (R10, read on a phone)", () => {
    // The health page is one short section: nothing to list.
    expect(navOf(renderToStaticMarkup(<HealthPage />))).toBeNull();
    for (const [name, html] of pages().filter(([each]) => each !== "health")) {
      const nav = navOf(html);
      expect({ name, label: nav?.[1] }).toEqual({
        name,
        label: publicPages.trust.onThisPage,
      });
      const ids = Array.from(
        html.matchAll(/<h2[^>]* id="([^"]*)"/gu),
        (match) => match[1]
      );
      const listed = Array.from(
        (nav?.[2] ?? "").matchAll(/href="#([^"]*)"/gu),
        (match) => match[1]
      );
      expect(listed).toEqual(ids);
      const policy =
        name === "privacy"
          ? privacyPolicy("")
          : termsPolicy(controlPlane.copy.terms);
      expect(ids).toEqual(
        policy.sections.flatMap((section) =>
          section.heading === undefined
            ? []
            : [sectionIdOf(fillName(controlPlane, section.heading))]
        )
      );
      // The link's words are the heading's.
      expect(
        Array.from(
          (nav?.[2] ?? "").matchAll(/<a[^>]*>([^<]*)<\/a>/gu),
          (match) => match[1]
        )
      ).toEqual(
        Array.from(
          html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/gu),
          (match) => match[1]
        )
      );
      // After the opening, which has no heading, and before the first section that has one.
      expect(html.indexOf("</section>")).toBeLessThan(html.indexOf("<nav"));
      expect(html.indexOf("<nav")).toBeLessThan(html.indexOf("<h2"));
    }
  });

  it("gives each heading an id from its words, the same on the site", () => {
    expect(sectionIdOf("What it won't do")).toBe("what-it-wont-do");
    expect(sectionIdOf("Stopping, forgetting and deleting")).toBe(
      "stopping-forgetting-and-deleting"
    );
    expect(sectionIdOf(`What ${controlPlane.product.name} is`)).toBe(
      `what-${controlPlane.product.name.toLowerCase()}-is`
    );
  });

  it("sets quotes as typographic marks, and lets each paragraph wrap without a word left alone", () => {
    expect(typographic('"We" means the team')).toBe(
      "\u201CWe\u201D means the team"
    );
    expect(
      typographic(
        '"What do you remember about me", "my full record" and "what did you do" show'
      )
    ).toBe(
      "\u201CWhat do you remember about me\u201D, \u201Cmy full record\u201D and \u201Cwhat did you do\u201D show"
    );
    expect(
      typographic(
        `"Don't message me first" stops, until you say "resume reminders".`
      )
    ).toBe(
      "\u201CDon\u2019t message me first\u201D stops, until you say \u201Cresume reminders\u201D."
    );
    expect(typographic("your chat's copy in Telegram")).toBe(
      "your chat\u2019s copy in Telegram"
    );
    expect(typographic('("stop")')).toBe("(\u201Cstop\u201D)");
    expect(privacy).toContain("\u201CWe\u201D means the team that runs");
    expect(renderToStaticMarkup(<TermsPage />)).toContain(
      ">What it won\u2019t do</h2>"
    );
    for (const [name, html] of pages()) {
      expect({
        name,
        straight: /&quot;|&#x27;/u.test(html.replaceAll(/<[^>]*>/gu, "")),
      }).toEqual({
        name,
        straight: false,
      });
      // A sentence with an address that cannot break wraps plainly, as on the site: "pretty" ends
      // its lines early round the address.
      const reading = Array.from(
        html.matchAll(
          /<(p|li) class="([^"]*type-supporting-body[^"]*)">([\s\S]*?)<\/\1>/gu
        ),
        (match) => ({
          pretty: (match[2] ?? "").split(" ").includes("text-pretty"),
          mail: (match[3] ?? "").includes("mailto:"),
        })
      );
      expect(reading.length).toBeGreaterThan(0);
      expect(reading.filter((each) => each.pretty === each.mail)).toEqual([]);
    }
  });

  it("catches a page that still reads as a draft, as the test is written", () => {
    for (const said of [
      "Working draft. Not in force yet.",
      "A lawyer has not signed this.",
      "Privacy policy (draft)",
      "Each of these is a working draft.",
      "A recommendation for a lawyer to confirm.",
      "What is still to decide is listed below.",
    ]) {
      expect({ said, caught: unfinished.test(said) }).toEqual({
        said,
        caught: true,
      });
    }
    for (const plain of [
      "It writes email drafts into your drafts folder.",
      "A card on an email it listed, and a draft it wrote: 48 hours.",
      "It is not a doctor, lawyer or financial adviser.",
    ]) {
      expect({ plain, caught: unfinished.test(plain) }).toEqual({
        plain,
        caught: false,
      });
    }
  });

  // Privacy's words last changed on 2026-12-11, with the public waitlist's name and email (JWL13);
  // before that on 2026-11-30 (LND6, LND4); Terms' on 2026-11-29, v0.33.20's browser sentence
  // (the site audit of 2026-11-28 found it left at 22 November).
  it.each([
    ["privacy", landingSite.privacyPath, "2026-12-11", "11 December 2026"],
    ["terms", landingSite.termsPath, "2026-11-29", "29 November 2026"],
  ] as const)(
    "dates %s with the landing site's own day for the same page (R10)",
    (name, path, iso, shown) => {
      const html =
        name === "privacy" ? privacy : renderToStaticMarkup(<TermsPage />);
      const day = landingSite.pages.find((each) => each.path === path)?.updated;
      expect(day).toBe(iso);
      expect(html).toContain(`<time dateTime="${day ?? ""}">${shown}</time>`);
      expect(text(html)).toContain(`Updated ${shown}`);
    }
  );

  it("says where its own database is from the record's own host, so it moves with the deployment (R10)", async () => {
    const where = (html: string) =>
      text(html).slice(text(html).indexOf("Where it is kept"));
    expect(where(privacy)).toContain(
      `Our own database is not on a hosted server: it is on a founder's own computer, in India, while ${controlPlane.product.name} is invite-only.`
    );
    const hosted = where(await privacyWith({ kind: "cell" }));
    // The record's own mention is a link, so the words are read up to it.
    expect(hosted).toContain(publicPages.policies.whereOnRecord.slice(0, -1));
    expect(hosted).not.toContain("founder's own computer");
    const unasked = where(await privacyWith("unasked"));
    expect(unasked).toContain(publicPages.policies.whereUnasked.slice(0, -1));
    expect(unasked).not.toContain("hosted server");
    expect(unasked).not.toContain("founder's own computer");
    // Another country, said as a person reads it.
    expect(
      where(await privacyWith({ kind: "own_machine", country: "AU" }))
    ).toContain("in Australia,");
  });

  it("never says messages are stored sealed, and names only what is", () => {
    // From the section's own heading, not its link in the list at the top.
    const from = (id: string) => privacy.indexOf(`id="${id}"`);
    const security = text(privacy.slice(from("security"), from("contact")));
    expect(security).toContain(
      "a copy of the database alone opens none of them"
    );
    expect(security).not.toMatch(
      /messages|phone number|without that extra sealing/iu
    );
  });

  it("renders the terms from the one assembly the landing site's /terms writes (cold 2)", () => {
    const html = renderToStaticMarkup(<TermsPage />);
    const read = html
      .replaceAll(/<[^>]+>/gu, "")
      .replaceAll("&#x27;", "'")
      .replaceAll("&quot;", '"')
      .replaceAll(/[\u201C\u201D]/gu, '"')
      .replaceAll(/[\u2018\u2019]/gu, "'");
    const terms = termsPolicy(controlPlane.copy.terms);
    // Every section's heading and words, in order, the control plane's four among them.
    let at = 0;
    for (const section of terms.sections) {
      for (const each of [section.heading, ...textsOf(section)]) {
        if (each === undefined) continue;
        const found = read.indexOf(fillName(controlPlane, each), at);
        expect({ each, found: found >= at }).toEqual({ each, found: true });
        at = found;
      }
    }
    for (const sentence of controlPlane.copy.terms.body)
      expect(read).toContain(fillName(controlPlane, sentence));
    // The one list in the text: what it always asks first (the list of headings aside).
    const body = html.replace(/<nav[\s\S]*?<\/nav>/u, "");
    expect(body.match(/<li/gu)?.length).toBe(
      terms.sections.flatMap((section) => section.items ?? []).length
    );
    expect(body.match(/<li/gu)?.length).toBe(8);
  });

  it("puts each of the control plane's four terms sentences where the terms read them", () => {
    const terms = termsPolicy(controlPlane.copy.terms);
    const [what, who, wont, stop] = controlPlane.copy.terms.body;
    const lead = (heading: string) =>
      terms.sections.find((section) => section.heading === heading)
        ?.paragraphs ?? [];
    expect(lead("What {{name}} is")[1]).toBe(what);
    expect(lead("Who can use it")[2]).toBe(who);
    expect(lead("What it won't do").at(-1)).toBe(wont);
    expect(lead("Stopping, forgetting and deleting")[0]).toBe(stop);
  });

  it("links the public record where the privacy policy names it, to that section of /trust (design 1)", () => {
    expect(
      Array.from(
        privacy.matchAll(/<a[^>]*href="([^"]*)"[^>]*>the public record<\/a>/gu),
        (match) => match[1]
      )
    ).toEqual([
      // The opening says once what the record is, and links the record itself (fix stage two).
      "/trust",
      "/trust#vendors",
      "/trust#locations",
      "/trust#retention",
    ]);
    expect(new Set(Object.values(recordAnchors))).toEqual(
      new Set(["retention", "vendors", "locations"])
    );
  });

  it("leads each labelled item with its label, in the strong weight", () => {
    const policy = privacyPolicy("");
    const labels = policy.sections.flatMap((section) =>
      (section.items ?? []).flatMap((item) =>
        item.label === undefined ? [] : [fillName(controlPlane, item.label)]
      )
    );
    expect(labels.length).toBeGreaterThan(30);
    for (const label of labels)
      expect(privacy).toContain(
        `<strong class="font-semibold">${label.replaceAll("'", "&#x27;")}</strong>`
      );
  });

  it("links privacy and terms back to this deployment's record, and to nothing on the landing site (OSS5)", () => {
    for (const html of [privacy, renderToStaticMarkup(<TermsPage />)]) {
      expect(html).toContain('href="/trust"');
      expect(html).not.toContain(landingSite.siteOrigin);
    }
  });

  it("gives the privacy and data contact, and the one for anything else, as links (PP)", () => {
    for (const html of [privacy, renderToStaticMarkup(<TermsPage />)]) {
      expect(html).toContain(`href="mailto:${contacts.privacy}"`);
      expect(html).toContain(`href="mailto:${contacts.hello}"`);
    }
  });

  it("has none of them claim compliance with anything", () => {
    for (const [name, html] of pages()) {
      for (const claim of forbidden) {
        expect({ name, claim: claim.test(text(html)) }).toEqual({
          name,
          claim: false,
        });
      }
    }
  });

  it("links each of them from the record, by their own names", () => {
    for (const path of [
      "/trust/privacy",
      controlPlane.pages.terms,
      controlPlane.pages.healthPolicy,
      controlPlane.pages.crisisProtocol,
    ]) {
      expect(page).toContain(`href="${path}"`);
    }
    const { policies } = publicPages.trust.sections;
    expect(words).toContain(fillName(controlPlane, policies.intro));
    for (const label of [policies.privacy, policies.terms, policies.health])
      expect(words).toContain(label);
    expect(words).not.toMatch(unfinished);
  });

  it("sets each at a reading measure, not the record's wide column (the captures, R10)", () => {
    // At 1440 the record's 48rem column ran the policies to about 95 characters a line.
    for (const [name, html] of pages()) {
      expect({
        name,
        measure: /<main class="[^"]*max-w-2xl/u.test(html),
      }).toEqual({
        name,
        measure: true,
      });
    }
  });

  it("bars clinic and health plan work in the terms", () => {
    expect(text(renderToStaticMarkup(<TermsPage />))).toMatch(
      /clinic, hospital or health plan/u
    );
  });
});

describe("the Limited Use statement", () => {
  it("is there, in Google's terms, with no draft label beside it (R10)", () => {
    expect(words).toContain(
      "will adhere to the Google API Services User Data Policy, including the Limited Use requirements"
    );
    expect(words).not.toMatch(/working draft|lawyer has not signed/iu);
  });

  it("says Google tools are offered while one is built and runs", () => {
    expect(words).toContain(publicPages.trust.sections.google.inUse);
    expect(words).not.toContain(publicPages.trust.sections.google.notInUse);
  });

  // Each practice says what the code does and no more (the audit of 2026-11-18, copy-public-1 to 3).
  it("says which Google writes ask, and which are made when asked", () => {
    expect(words).toContain(
      "Without your yes to that exact thing, in chat, it sends nothing, changes nothing on your calendar, removes no task and writes into no file you already have."
    );
    expect(words).toContain(
      "Drafts, tasks, tidying your inbox and saving a file made here to your Drive it does when you ask"
    );
    expect(words).not.toContain("It sends, drafts or changes nothing");
  });

  it("says what it keeps from Google, and never that it keeps no copy", () => {
    expect(words).toContain(
      "it keeps a short card on the emails it lists (sender, subject and one line of theirs) and the drafts it wrote, each for two days"
    );
    // A thread read to answer is part of that conversation, which the framework keeps as long as
    // the messages (core/rights/retention.ts, session_runs), so the page never says no copy is kept.
    expect(words).toContain(
      "What it reads to answer you stays in that conversation, kept as long as your messages are."
    );
    expect(words).toContain(
      "disconnecting deletes the cards, drafts, facts and note"
    );
    expect(words).not.toContain("keeps no copy");
    expect(words).not.toContain("Never a whole email");
  });

  // A narration of an email goes to the voice vendor with no question (make_audio's slots are
  // empty), and break-glass lets an operator read a conversation (scripts/ctl/rights.ts), so the
  // page says both rather than "to nobody else" and "no person here reads it" (AFV).
  it("never says what it reads goes to nobody else, or that no person can read it", () => {
    expect(words).not.toContain("to nobody else");
    expect(words).not.toContain("and no person here reads it");
    expect(words).toContain(
      "except an operator who opens your conversation for a stated reason, for at most a week, on the record"
    );
  });

  it("names the quick-decision model's vendor only where it reads what is read", () => {
    const named = "TypeSafe's quick-decision model";
    expect(words).not.toContain(named);
    expect(words).toContain(publicPages.trust.sections.google.readsGoTo);
    const founders = text(pageWith({ "markets.au.status": "internal" }));
    expect(founders).toContain(named);
    expect(founders).toContain(
      "What it reads goes to the AI model that answers you, to TypeSafe's quick-decision model to sort your mail and events, and to another vendor only for something you ask of it"
    );
    expect(founders).not.toContain(publicPages.trust.sections.google.readsGoTo);
    expect(
      text(
        pageWith({
          "markets.au.status": "internal",
          "adapters.typesafe.enabled": false,
        })
      )
    ).not.toContain(named);
  });

  it.each(["google-drive", "google-tasks"])(
    "counts Google as in use while only %s is on",
    (only) => {
      const others = [
        "google-mail",
        "google-calendar",
        "google-contacts",
        "google-drive",
        "google-tasks",
      ].filter((id) => id !== only);
      const shown = text(
        pageWith(
          Object.fromEntries(
            others.map((id) => [`adapters.${id}.enabled`, false])
          )
        )
      );
      expect(shown).toContain(publicPages.trust.sections.google.inUse);
      expect(shown).not.toContain(publicPages.trust.sections.google.notInUse);
    }
  );

  it("says what a table booking partner gets", () => {
    expect(words).toContain(
      "A partner that books for you gets the place, time and party size for a search and, to book, the name and contact details you approved."
    );
    expect(words).not.toContain(
      "Nothing from here. A link carries the restaurant"
    );
  });

  it("says no Google tool is offered, while none is", () => {
    // Drive and Tasks are Google's too, so all five go off (copy-public-7).
    const none = text(
      pageWith({
        "adapters.google-mail.enabled": false,
        "adapters.google-calendar.enabled": false,
        "adapters.google-contacts.enabled": false,
        "adapters.google-drive.enabled": false,
        "adapters.google-tasks.enabled": false,
      })
    );
    expect(none).toContain(publicPages.trust.sections.google.notInUse);
    expect(none).not.toContain(publicPages.trust.sections.google.inUse);
  });

  it("stops saying so the moment a vendor reads a Google account", () => {
    const statement = statementWith();
    const [first] = statement.vendors;
    if (!first) throw new Error("There is no vendor to read one.");
    const reading = text(
      renderToStaticMarkup(
        <TrustStatement
          statement={{
            ...statement,
            vendors: [
              ...statement.vendors,
              { ...first, handling: { ...first.handling, port: "mail" } },
            ],
          }}
        />
      )
    );
    expect(reading).toContain(publicPages.trust.sections.google.inUse);
    expect(reading).not.toContain(publicPages.trust.sections.google.notInUse);
  });
});
