/**
 * PCM1: where the answer names a pick among options, the photo that goes with it is the pick's,
 * tied by our code to the facts under the pick (their pages) and to its name, and every other
 * option's is held; where none ties, none goes. A hotel ask once sent the
 * Kai's card under "My pick: Goa Tidewell Resort & Spa". Made-up options of three kinds, the pick
 * the first link given and the second.
 */
import { describe, expect, it } from "vitest";
import {
  namesOption,
  optionsNamedBy,
  pickedChoiceOf,
  pickedPhotosOf,
  pickPagesOf,
  pickTieOfJob,
  previewOfPick,
  reportChooses,
  rivalsOf,
  tiedToPick,
} from "../pick-card";
import { workerReportSchema } from "../report";
import type { EvidenceItem, WorkerReport } from "../report";

const page = (id: string, url: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url,
  text: `A page at ${url}`,
});

/** A report whose pick rests on the claims at `restsOn`, each claim citing its own page. */
function reportOf(
  claims: readonly (readonly [string, string])[],
  choice: string,
  restsOn: readonly number[]
): WorkerReport {
  return {
    claims: claims.map(([text, evidence]) => ({ text, evidence: [evidence] })),
    could_not_check: [],
    pick: {
      choice,
      reason: "It fits best.",
      rests_on: [...restsOn],
    },
  };
}

describe("the card under a pick is the pick's (PCM1)", () => {
  // The live failure's shape: the Kai's own card was the only one kept, the words picked the
  // Tidewell, and the facts under the pick were read on tidewell.example.
  const tidewell = "https://www.tidewell.example/en-us/hotels/gtw/overview/";
  const kai = "https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa";
  const stays = [
    page("e-kai", kai),
    page("e-tide", "https://www.tidewell.example/en-us/hotels/gtw/dining/"),
  ];
  const stayReport = reportOf(
    [
      ["Kai lists an outdoor pool and a 9-hole golf course.", "e-kai"],
      ["Goa Tidewell Resort & Spa is on the Miramar waterfront.", "e-tide"],
    ],
    "Goa Tidewell Resort & Spa",
    [1]
  );

  it("finds the pages the facts under the pick were read at, and none of the other's", () => {
    expect(pickPagesOf(stayReport, stays, "Goa Tidewell Resort & Spa")).toEqual(
      ["https://www.tidewell.example/en-us/hotels/gtw/dining/"]
    );
  });

  it("holds the other option's card where it is the only one kept: no card, never the wrong one", () => {
    expect(
      pickedPhotosOf({
        choice: "Goa Tidewell Resort & Spa",
        pages: pickPagesOf(stayReport, stays, "Goa Tidewell Resort & Spa"),
        photos: [
          {
            id: "kai-card",
            page: kai,
            words: "Kai Lumiera Resort & Spa, Goa\nkaihotels.example",
          },
        ],
      })
    ).toEqual([]);
  });

  it("sends the pick's card, the pick the second link given, and holds the first's", () => {
    expect(
      pickedPhotosOf({
        choice: "Goa Tidewell Resort & Spa",
        pages: pickPagesOf(stayReport, stays, "Goa Tidewell Resort & Spa"),
        photos: [
          {
            id: "kai-card",
            page: kai,
            words: "Kai Lumiera Resort & Spa, Goa\nkaihotels.example",
          },
          {
            id: "tidewell-card",
            page: tidewell,
            words: "Goa Tidewell Resort & Spa\ntidewell.example",
          },
        ],
      })
    ).toEqual(["tidewell-card"]);
  });

  it("sends the pick's photo, a product the first link given, and two products on one store are told apart by name", () => {
    const store = [
      page("e-a", "https://shop.example/p/cabin-pro"),
      page("e-b", "https://shop.example/p/cabin-lite"),
    ];
    const report = reportOf(
      [
        ["The Cabin Pro weighs 2.9 kg.", "e-a"],
        ["The Cabin Lite weighs 2.4 kg.", "e-b"],
      ],
      "Cabin Pro",
      [0, 1]
    );
    const pages = pickPagesOf(report, store, "Cabin Pro");
    expect(
      pickedPhotosOf({
        choice: "Cabin Pro",
        pages,
        photos: [
          {
            id: "pro",
            page: "https://shop.example/p/cabin-pro?utm_source=x",
            words: "The Cabin Pro – Shop\nshop.example",
          },
          {
            id: "lite",
            page: "https://shop.example/p/cabin-lite",
            words: "The Cabin Lite – Shop\nshop.example",
          },
        ],
      })
    ).toEqual(["pro"]);
  });

  it("a place whose photo page is on the site its facts were read on ties; one on a site nothing under it read does not", () => {
    const places = [page("e-1", "https://rangi.example/menu")];
    const report = reportOf(
      [["Rangi Rangi has a vegetarian thali.", "e-1"]],
      "Rangi Rangi",
      [0]
    );
    const pages = pickPagesOf(report, places, "Rangi Rangi");
    expect(
      pickedPhotosOf({
        choice: "Rangi Rangi",
        pages,
        photos: [
          {
            id: "own",
            page: "https://www.rangi.example/",
            words: "Rangi Rangi",
          },
        ],
      })
    ).toEqual(["own"]);
    expect(
      pickedPhotosOf({
        choice: "Rangi Rangi",
        pages,
        photos: [
          {
            id: "listing",
            page: "https://listings.example/rangi-rangi",
            words: "Rangi Rangi",
          },
        ],
      })
    ).toEqual([]);
  });

  it("two pages on one site that tie only by the site are no tie; two the facts read both go", () => {
    const photos = [
      { id: "a", page: "https://nova.example/a", words: "Nova Desk" },
      { id: "b", page: "https://nova.example/b", words: "Nova Desk Lisbon" },
    ];
    expect(
      pickedPhotosOf({
        choice: "Nova Desk",
        pages: ["https://nova.example/listing"],
        photos,
      })
    ).toEqual([]);
    expect(
      pickedPhotosOf({
        choice: "Nova Desk",
        pages: ["https://nova.example/a", "https://nova.example/b"],
        photos,
      })
    ).toEqual(["a", "b"]);
  });

  it("an option whose name holds the pick's is told apart by the page its facts were read at", () => {
    expect(
      pickedPhotosOf({
        choice: "Cabin Pro",
        pages: ["https://bags.example/p/cabin-pro"],
        photos: [
          {
            id: "max",
            page: "https://bags.example/p/cabin-pro-max",
            words: "Cabin Pro Max",
          },
          {
            id: "pro",
            page: "https://bags.example/p/cabin-pro",
            words: "Cabin Pro",
          },
        ],
      })
    ).toEqual(["pro"]);
  });

  it("an option whose name holds the pick's is held even where a claim comparing them cites both pages, in either order (cold check)", () => {
    const pro = {
      id: "pro",
      page: "https://bags.example/p/cabin-pro",
      words: "Cabin Pro",
    };
    const max = {
      id: "max",
      page: "https://bags.example/p/cabin-pro-max",
      words: "Cabin Pro Max",
    };
    const report: WorkerReport = {
      claims: [
        {
          text: "The Cabin Pro is 400 g lighter than the Cabin Pro Max.",
          evidence: ["e-pro", "e-max"],
        },
      ],
      could_not_check: [],
      pick: { choice: "Cabin Pro", reason: "It is lighter.", rests_on: [0] },
      compared: {
        columns: ["Bag", "Weight"],
        rows: [
          { cells: ["Cabin Pro Max", "2.8 kg"], claim: 0 },
          { cells: ["Cabin Pro", "2.4 kg"], claim: 0 },
        ],
      },
    };
    const pages = pickPagesOf(
      report,
      [page("e-pro", pro.page), page("e-max", max.page)],
      "Cabin Pro"
    );
    expect(pages).toHaveLength(2);
    for (const photos of [
      [max, pro],
      [pro, max],
    ]) {
      expect(
        pickedPhotosOf({
          choice: "Cabin Pro",
          pages,
          photos,
          others: optionsNamedBy(report),
        })
      ).toEqual(["pro"]);
      // The same through the rivals as the delivery reads them (PCM12): the row written as the
      // pick is the pick's, and the longer name is still another option.
      expect(
        pickedPhotosOf({
          choice: "Cabin Pro",
          pages,
          photos,
          others: rivalsOf("Cabin Pro", [report]),
        })
      ).toEqual(["pro"]);
    }
    expect(rivalsOf("Cabin Pro", [report])).toEqual(["Cabin Pro Max"]);
    // The pick the longer name: the shorter rival's name is in the pick's own, so it tells nothing apart.
    expect(
      pickedPhotosOf({
        choice: "Cabin Pro Max",
        pages,
        photos: [pro, max],
        others: optionsNamedBy(report),
      })
    ).toEqual(["max"]);
  });

  it("reads the options a report puts to choose between from its fields, and whether it is a choice", () => {
    const report = workerReportSchema.parse({
      claims: [{ text: "All three open at 8.", evidence: ["e-1"] }],
      could_not_check: [],
      ranking: {
        items: [
          { option: "Porto Hub", reason: "Quietest.", rests_on: [0] },
          { option: "Nova Desk", reason: "Cheapest.", rests_on: [0] },
        ],
        skip: { option: "Desk Lab", reason: "Shut on Sundays.", rests_on: [0] },
      },
    });
    expect(optionsNamedBy(report)).toEqual([
      "Porto Hub",
      "Nova Desk",
      "Desk Lab",
    ]);
    expect(reportChooses(report)).toBe(true);
    expect(reportChooses({ claims: [], could_not_check: [] })).toBe(false);
  });

  it("a name names an option only with every word of it", () => {
    expect(
      namesOption("Goa Tidewell Resort & Spa", "Kai Lumiera Resort & Spa, Goa")
    ).toBe(false);
    expect(
      namesOption(
        "Goa Tidewell Resort & Spa",
        "Goa Tidewell Resort & Spa | Tidewell Bonvoy"
      )
    ).toBe(true);
    expect(namesOption("", "anything")).toBe(false);
  });

  it("reads the pick from a settled lead, or a ranking's first option, and none from an unsettled pick", () => {
    expect(
      pickedChoiceOf({
        pick: { choice: "Rangi Rangi", facts: ["x"], doubts: [] },
      })
    ).toBe("Rangi Rangi");
    expect(pickedChoiceOf({ pick: "unsettled" })).toBeUndefined();
    expect(
      pickedChoiceOf({
        ranking: { items: [{ option: "Porto Hub" }, { option: "Nova Desk" }] },
      })
    ).toBe("Porto Hub");
    expect(pickedChoiceOf(undefined)).toBeUndefined();
  });

  // The connections check of 2026-12-02: a compared row writing the pick's name in full counted as
  // a rival of the pick, so the pick's own photo was held whenever the pick was written shorter.
  it("a row that writes the pick's name in full is the pick's own row, and its photo goes (PCM12)", () => {
    const report: WorkerReport = {
      claims: [
        { text: "Kai Lumiera has a 9-hole golf course.", evidence: ["e-kai"] },
        {
          text: "Goa Tidewell Resort & Spa is on the Miramar waterfront.",
          evidence: ["e-tide"],
        },
      ],
      could_not_check: [],
      pick: { choice: "Goa Tidewell", reason: "Closer.", rests_on: [1] },
      compared: {
        columns: ["Hotel", "Where"],
        rows: [
          { cells: ["Kai Lumiera Resort & Spa", "Benaulim"], claim: 0 },
          { cells: ["Goa Tidewell Resort & Spa", "Panaji"], claim: 1 },
        ],
      },
    };
    expect(rivalsOf("Goa Tidewell", [report])).toEqual([
      "Kai Lumiera Resort & Spa",
    ]);
    const tie = pickTieOfJob({
      lead: {
        pick: {
          choice: "Goa Tidewell",
          facts: ["Goa Tidewell Resort & Spa is on the Miramar waterfront."],
          doubts: [],
        },
      },
      workers: [
        {
          report,
          evidence: [page("e-kai", kai), page("e-tide", tidewell)],
        },
      ],
    });
    if (tie === undefined || tie === "none") throw new Error("No tie.");
    expect(
      pickedPhotosOf({
        ...tie,
        photos: [
          {
            id: "kai",
            page: kai,
            words: "Kai Lumiera Resort & Spa, Goa",
          },
          {
            id: "tidewell",
            page: tidewell,
            words: "Goa Tidewell Resort & Spa, Panaji",
          },
        ],
      })
    ).toEqual(["tidewell"]);
  });

  it("where two options hold the pick's words and none is written as it, neither is the pick by name", () => {
    const report: WorkerReport = {
      claims: [{ text: "Both weigh under 3 kg.", evidence: ["e-1"] }],
      could_not_check: [],
      pick: { choice: "Cabin Pro", reason: "Lighter.", rests_on: [0] },
      compared: {
        columns: ["Bag", "Weight"],
        rows: [
          { cells: ["Cabin Pro Max", "2.8 kg"], claim: 0 },
          { cells: ["Cabin Pro Lite", "2.2 kg"], claim: 0 },
        ],
      },
    };
    expect(rivalsOf("Cabin Pro", [report])).toEqual([
      "Cabin Pro Max",
      "Cabin Pro Lite",
    ]);
  });

  // The cold check of 2026-12-02 (PCM21): with the pick's own row missing, the one longer option the
  // pick's words name was taken for the pick written in full, so a claim comparing the two, cited
  // under the pick, sent the Cabin Pro Max's photo under "My pick: Cabin Pro". By name alone the two
  // cases are one; the record tells them apart: the pick's own row is one its pick rests on alone.
  it("a longer option the pick does not rest on alone is a rival, however its name holds the pick's", () => {
    const pro = "https://bags.example/cabin-pro";
    const max = "https://bags.example/cabin-pro-max";
    const report: WorkerReport = {
      claims: [
        { text: "Cabin Pro Max weighs 2.8 kg.", evidence: ["e-max"] },
        { text: "The Voyager 2 has a lifetime warranty.", evidence: ["e-voy"] },
        {
          text: "The Cabin Pro is 0.6 kg lighter than the Cabin Pro Max.",
          evidence: ["e-pro", "e-max"],
        },
      ],
      could_not_check: [],
      pick: { choice: "Cabin Pro", reason: "Lighter.", rests_on: [2] },
      compared: {
        columns: ["Bag", "Weight"],
        rows: [
          { cells: ["Cabin Pro Max", "2.8 kg"], claim: 0 },
          { cells: ["Voyager 2", "2.5 kg"], claim: 1 },
        ],
      },
    };
    expect(rivalsOf("Cabin Pro", [report])).toEqual([
      "Cabin Pro Max",
      "Voyager 2",
    ]);
    const tie = pickTieOfJob({
      lead: {
        pick: {
          choice: "Cabin Pro",
          facts: ["The Cabin Pro is 0.6 kg lighter than the Cabin Pro Max."],
          doubts: [],
        },
      },
      workers: [
        {
          report,
          evidence: [
            page("e-pro", pro),
            page("e-max", max),
            page("e-voy", "https://voyager.example/2"),
          ],
        },
      ],
    });
    if (tie === undefined || tie === "none") throw new Error("No tie.");
    expect(
      pickedPhotosOf({
        ...tie,
        photos: [
          { id: "max", page: max, words: "Cabin Pro Max 16-inch" },
          { id: "pro", page: pro, words: "Cabin Pro 14-inch" },
        ],
      })
    ).toEqual(["pro"]);
  });

  it("the one row the pick rests on alone, written longer, is the pick's own", () => {
    const report: WorkerReport = {
      claims: [
        { text: "Cabin Pro Max weighs 2.8 kg.", evidence: ["e-max"] },
        { text: "The Voyager 2 has a lifetime warranty.", evidence: ["e-voy"] },
      ],
      could_not_check: [],
      pick: { choice: "Cabin Pro", reason: "Lighter.", rests_on: [0] },
      compared: {
        columns: ["Bag", "Weight"],
        rows: [
          { cells: ["Cabin Pro Max", "2.8 kg"], claim: 0 },
          { cells: ["Voyager 2", "2.5 kg"], claim: 1 },
        ],
      },
    };
    expect(rivalsOf("Cabin Pro", [report])).toEqual(["Voyager 2"]);
  });
});

// The connections check of 2026-12-02: holding the off-pick photo left the answer with no carrier,
// and the link preview, chosen with nothing of the pick, fell back to the first listed link: the
// option not picked, under "My pick: ...".
describe("a link's preview under a pick is the pick's page (PCM13)", () => {
  const kai = "https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa";
  const tidewell = "https://www.tidewell.example/hotels/gtw/overview/";
  const tie = { choice: "Goa Tidewell", pages: [tidewell], others: ["Kai"] };

  it("keeps only the addresses tied to the pick, the main topic's only where it is one", () => {
    expect(previewOfPick(tie, { listed: [kai, tidewell], main: kai })).toEqual({
      listed: [tidewell],
      main: tidewell,
    });
    expect(previewOfPick(tie, { listed: [kai], main: undefined })).toEqual({
      listed: [],
      main: undefined,
    });
  });

  it("lists nothing where the answer chooses and no pick settled, and leaves an answer that chooses nothing as it is", () => {
    expect(
      previewOfPick("none", { listed: [kai, tidewell], main: tidewell })
    ).toEqual({ listed: [], main: undefined });
    expect(
      previewOfPick(undefined, { listed: [kai, tidewell], main: kai })
    ).toEqual({ listed: [kai, tidewell], main: kai });
  });

  it("a page the facts under another option were read at is neither's to preview, where a photo's words can still tell them apart", () => {
    const both = "https://compare.example/kai-vs-tidewell";
    const shared = { ...tie, pages: [tidewell, both], rivalPages: [both] };
    expect(tiedToPick(shared, both)).toBe(false);
    expect(tiedToPick(shared, `${tidewell}?utm_source=x`)).toBe(true);
    expect(tiedToPick(shared, both, "Goa Tidewell, Panaji")).toBe(true);
    expect(tiedToPick(shared, both, "Kai and Goa Tidewell")).toBe(false);
  });
});
