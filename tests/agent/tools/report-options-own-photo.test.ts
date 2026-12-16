/**
 * CBK7: a row's photo on a card of places or stays is only ever that option's own page's. A listing
 * page that names three venues gave every one of them the listing's address as its link, and where
 * the page's markup called it one place, every row got that place's photo. Now an option takes a
 * photo only from a link of its own, to a page whose structured data names exactly one thing
 * (CBK20): its own row's link code read off the listing (BR7), or, since CBK23, the page it alone
 * was read on where that one thing's name is the option's name exactly. Never a contains match or
 * an `og:type` alone. No picture beats a wrong one. Made-up venues, products, prices and sites.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvidenceItem } from "@core/orchestration/report";
import { pageMediaOf, rawMediaOfMarkup } from "@core/ports/page-media";
import type { PageMedia } from "@core/ports/page-media";

interface World {
  readonly evidence: EvidenceItem[];
}
const world = vi.hoisted((): World => ({ evidence: [] }));

vi.mock("@db/services/tasks", () => ({
  evidenceOfTask: () => Promise.resolve([...world.evidence]),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: { readonly callId?: string },
    item: Omit<EvidenceItem, "id"> & { readonly id?: string }
  ) => {
    const id = item.id ?? `ev-${String(world.evidence.length + 1)}`;
    world.evidence.push({ ...item, id });
    return Promise.resolve(id);
  },
}));

const { keepReadOptions } = await import("@agent/lib/cards/report");
const { toolContextFor } = await import("@tests/helpers/tool-context");

const auth = {
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user" as const,
    attributes: {
      taskId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ac",
      rootId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ac",
      attempt: "1",
      market: "in",
      channel: "telegram",
      subjectHash: "h",
      traceId: "0".repeat(32),
      grantedTools: "web_fetch,report_options,show_photo,finish_task",
      kind: "research",
    },
  },
  initiator: null,
};
const context = toolContextFor({ auth, callId: "call-1" });

const listing = "https://spaces.example/goa/coworking";
const listingPage: EvidenceItem = {
  id: "page-listing",
  kind: "page",
  source: "web_fetch",
  url: listing,
  text: [
    "Coworking in Panjim",
    "Bluegrid Commons day pass ₹650",
    "Kiln House Desks day pass ₹720",
    "Harbour Loft day pass ₹590",
  ].join("\n"),
};

const ownPage = (id: string, url: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url,
  text,
});

const venues = [
  ["Bluegrid Commons", "₹650"],
  ["Kiln House Desks", "₹720"],
  ["Harbour Loft", "₹590"],
] as const;

/** The one venue each venue's own page is about, as its markup names it (CBK14). */
const ownPageNames = new Map<string, string>([
  ["https://venue0.example/day-pass", "Bluegrid Commons"],
  ["https://venue1.example/day-pass", "Kiln House Desks | Panjim"],
  ["https://venue2.example/day-pass", "Harbour Loft"],
]);

/** Every page the markup calls one place, each with a photo of its own address. */
const media = async (url: string): Promise<PageMedia> => ({
  kind: "place",
  url,
  name: ownPageNames.get(url),
  about: "one",
  images: [`${url}/photo.jpg`],
  declaredImages: [`${url}/photo.jpg`],
  logos: [],
});

describe("a row's photo is only its own page's (CBK7)", () => {
  beforeEach(() => {
    world.evidence.length = 0;
  });

  it("a listing page with three venues gives none of them its photo", async () => {
    world.evidence.push(listingPage);
    const reading = await keepReadOptions(
      context,
      {
        kind: "place",
        heading: "Coworking in Panjim",
        options: venues.map(([title, price]) => ({
          evidence_id: "page-listing",
          title,
          price_shown: price,
          currency: "INR",
        })),
      },
      media
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers).toHaveLength(3);
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("one venue left of a listing, the others dropped, still gets none of the listing's photo", async () => {
    world.evidence.push(listingPage);
    const reading = await keepReadOptions(
      context,
      {
        kind: "place",
        heading: "Coworking in Panjim",
        options: [
          {
            evidence_id: "page-listing",
            title: "Bluegrid Commons",
            price_shown: "₹650",
            currency: "INR",
          },
          {
            evidence_id: "page-listing",
            title: "Nowhere Hub",
            price_shown: "₹500",
            currency: "INR",
          },
        ],
      },
      media
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers).toHaveLength(1);
    expect(reading.kept.offers[0]?.photo).toBeUndefined();
  });

  // CBK23 replaces CBK20's "each venue read on its own page gets no photo from it: only a row link
  // gives one": a page one option alone was read on gives its photo where the page's data names
  // that one place by the option's exact name. "Kiln House Desks | Panjim" is not "Kiln House
  // Desks", so that row has none.
  it("each venue read alone on its own page gets its photo only where the page's data names it exactly", async () => {
    const pages = venues.map(([title, price], index) =>
      ownPage(
        `page-${String(index)}`,
        `https://venue${String(index)}.example/day-pass`,
        `${title} day pass ${price}`
      )
    );
    world.evidence.push(...pages);
    const reading = await keepReadOptions(
      context,
      {
        kind: "place",
        heading: "Coworking in Panjim",
        options: venues.map(([title, price], index) => ({
          evidence_id: `page-${String(index)}`,
          title,
          price_shown: price,
          currency: "INR",
        })),
      },
      media
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      "https://venue0.example/day-pass/photo.jpg",
      undefined,
      "https://venue2.example/day-pass/photo.jpg",
    ]);
  });

  it("a venue on a listing keeps the photo of its own row's link, where code read one (BR7)", async () => {
    world.evidence.push(listingPage);
    const reading = await keepReadOptions(
      context,
      {
        kind: "place",
        heading: "Coworking in Panjim",
        options: venues.map(([title, price]) => ({
          evidence_id: "page-listing",
          title,
          price_shown: price,
          currency: "INR",
        })),
      },
      media,
      async (offers) =>
        new Map(
          offers.flatMap((offer, index) =>
            index === 0
              ? [[offer.id, "https://bluegrid.example/day-pass"] as const]
              : []
          )
        )
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      "https://bluegrid.example/day-pass/photo.jpg",
      undefined,
      undefined,
    ]);
  });
});

/**
 * A listing's markup that leads with another venue: an ItemList of LocalBusiness, Palm Row Studio
 * first, and the site's own picture (the cold check of 2026-11-24, HIGH 1).
 */
const nearby = "https://spaces.example/goa/nearby";
const nearbyMarkup = `<!doctype html><html><head><title>Coworking near Panjim</title>
<meta property="og:image" content="https://spaces.example/img/banner.jpg">
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"ItemList","itemListElement":[
 {"@type":"ListItem","position":1,"item":{"@type":"LocalBusiness","name":"Palm Row Studio","image":"https://spaces.example/img/palm-row.jpg"}},
 {"@type":"ListItem","position":2,"item":{"@type":"LocalBusiness","name":"Harbour Loft"}}]}
</script></head><body></body></html>`;

/** A venue's own page whose markup is about one other venue: a "nearby" page of Palm Row's. */
const palmRow = "https://palmrow.example/nearby";
const palmRowMarkup = `<!doctype html><html><head><title>Palm Row Studio</title>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"LocalBusiness","name":"Palm Row Studio","image":"https://palmrow.example/img/front.jpg"}
</script></head><body></body></html>`;

const markupOf = new Map([
  [nearby, nearbyMarkup],
  [palmRow, palmRowMarkup],
]);

/** Each page as the page reader gives it: the real markup through the real reading. */
const readMedia = async (url: string): Promise<PageMedia> => {
  const markup = markupOf.get(url);
  return markup === undefined
    ? media(url)
    : pageMediaOf(rawMediaOfMarkup(markup, url));
};

describe("an option read alone on a page about another venue gets no photo (CBK14)", () => {
  beforeEach(() => {
    world.evidence.length = 0;
  });

  it("a listing whose markup leads with another venue gives the one option read on it none", async () => {
    const pages = [
      ownPage(
        "page-0",
        "https://venue0.example/day-pass",
        "Bluegrid Commons day pass ₹650"
      ),
      ownPage(
        "page-1",
        "https://venue1.example/day-pass",
        "Kiln House Desks day pass ₹720"
      ),
      ownPage(
        "page-near",
        nearby,
        "Coworking near Panjim\nPalm Row Studio ₹610\nHarbour Loft day pass ₹590"
      ),
    ];
    world.evidence.push(...pages);
    const reading = await keepReadOptions(
      context,
      {
        kind: "place",
        heading: "Coworking in Panjim",
        options: [
          {
            evidence_id: "page-0",
            title: "Bluegrid Commons",
            price_shown: "₹650",
            currency: "INR",
          },
          {
            evidence_id: "page-1",
            title: "Kiln House Desks",
            price_shown: "₹720",
            currency: "INR",
          },
          {
            evidence_id: "page-near",
            title: "Harbour Loft",
            price_shown: "₹590",
            currency: "INR",
          },
        ],
      },
      readMedia
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    // CBK23 replaces CBK20's "read-on pages give none" here: Bluegrid's own page names it
    // exactly, so it has that page's photo; "Kiln House Desks | Panjim" is not its name, and the
    // listing that leads with Palm Row names many, so neither gives one.
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      "https://venue0.example/day-pass/photo.jpg",
      undefined,
      undefined,
    ]);
  });

  it("a page whose markup is about one other venue gives the option read alone on it none", async () => {
    world.evidence.push(
      ownPage(
        "page-0",
        "https://venue0.example/day-pass",
        "Bluegrid Commons day pass ₹650"
      ),
      ownPage(
        "page-palm",
        palmRow,
        "Palm Row Studio\nNearby: Harbour Loft day pass ₹590"
      )
    );
    const reading = await keepReadOptions(
      context,
      {
        kind: "place",
        heading: "Coworking in Panjim",
        options: [
          {
            evidence_id: "page-0",
            title: "Bluegrid Commons",
            price_shown: "₹650",
            currency: "INR",
          },
          {
            evidence_id: "page-palm",
            title: "Harbour Loft",
            price_shown: "₹590",
            currency: "INR",
          },
        ],
      },
      readMedia
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    // CBK23 replaces CBK20's "read-on pages give none" for Bluegrid: its own page names it
    // exactly. Palm Row's page names Palm Row Studio, never Harbour Loft, so that row has none.
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      "https://venue0.example/day-pass/photo.jpg",
      undefined,
    ]);
  });

  it("a row's own link to a listing gives it none either", async () => {
    world.evidence.push(listingPage);
    const reading = await keepReadOptions(
      context,
      {
        kind: "place",
        heading: "Coworking in Panjim",
        options: venues.map(([title, price]) => ({
          evidence_id: "page-listing",
          title,
          price_shown: price,
          currency: "INR",
        })),
      },
      readMedia,
      async (offers) =>
        new Map(
          offers.flatMap((offer, index) =>
            index === 2 ? [[offer.id, nearby] as const] : []
          )
        )
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
});

/** A store's one product page, as its markup names it (made-up store). */
const proMax = "https://www.phones.example/p/apple-iphone-15-pro-max";
const proMaxMarkup = `<!doctype html><html><head><title>Apple iPhone 15 Pro Max | Phones</title>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Product","name":"Apple iPhone 15 Pro Max","image":"https://www.phones.example/img/15-pro-max.jpg","offers":{"@type":"Offer","price":"159900","priceCurrency":"INR"}}
</script></head><body></body></html>`;
/** A store's collection page: only its og:type, product.group, says what it is. */
const collection = "https://www.phones.example/c/iphone";
const collectionMarkup = `<!doctype html><html><head><title>iPhone | Phones</title>
<meta property="og:type" content="product.group">
<meta property="og:image" content="https://www.phones.example/img/iphone-banner.jpg">
</head><body></body></html>`;
/** The one product the row for iPhone 15 links to. */
const fifteen = "https://www.phones.example/p/apple-iphone-15";
const fifteenMarkup = `<!doctype html><html><head><title>Apple iPhone 15 | Phones</title>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Product","name":"Apple iPhone 15","image":"https://www.phones.example/img/15.jpg"}
</script></head><body></body></html>`;

const storeMarkup = new Map([
  [proMax, proMaxMarkup],
  [collection, collectionMarkup],
  [fifteen, fifteenMarkup],
]);
/** Each store page through the real reading of its markup. */
const readStore = async (url: string): Promise<PageMedia | undefined> => {
  const markup = storeMarkup.get(url);
  return markup === undefined
    ? undefined
    : pageMediaOf(rawMediaOfMarkup(markup, url));
};

const phonesListing: EvidenceItem = {
  id: "page-phones",
  kind: "page",
  source: "browser_snapshot",
  url: "https://www.phones.example/search?q=iphone",
  text: [
    "Results for iphone",
    "iPhone 15 ₹79,900",
    "iPhone 15 Plus ₹89,900",
    "iPhone 15 Pro Max ₹1,59,900",
  ].join("\n"),
};
const phones = [
  { title: "iPhone 15", price_shown: "₹79,900" },
  { title: "iPhone 15 Plus", price_shown: "₹89,900" },
] as const;
const asProducts = (evidenceId: string) => ({
  kind: "product" as const,
  heading: "iPhones",
  options: phones.map(({ title, price_shown }) => ({
    evidence_id: evidenceId,
    title,
    price_shown,
    currency: "INR",
  })),
});
/** The row links code read off the listing, by each option's place on it. */
const rowLinks =
  (byIndex: readonly (string | undefined)[]) =>
  async (offers: readonly { readonly id: string }[]) =>
    new Map(
      offers.flatMap((offer, index) => {
        const link = byIndex[index];
        return link === undefined ? [] : [[offer.id, link] as const];
      })
    );

describe("a row's photo only from its own row link to a page about one thing (CBK20)", () => {
  beforeEach(() => {
    world.evidence.length = 0;
  });

  it("its own row link to a page whose data names one product: that page's photo", async () => {
    world.evidence.push(phonesListing);
    const reading = await keepReadOptions(
      context,
      asProducts("page-phones"),
      readStore,
      rowLinks([fifteen])
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      "https://www.phones.example/img/15.jpg",
      undefined,
    ]);
  });

  it('"iPhone 15" read alone on the Apple iPhone 15 Pro Max page: no photo', async () => {
    world.evidence.push({
      id: "page-pro-max",
      kind: "page",
      source: "web_fetch",
      url: proMax,
      text: "Apple iPhone 15 Pro Max ₹1,59,900\nCompare with iPhone 15 ₹79,900",
    });
    const reading = await keepReadOptions(
      context,
      {
        kind: "product",
        heading: "iPhones",
        options: [
          {
            evidence_id: "page-pro-max",
            title: "iPhone 15",
            price_shown: "₹79,900",
            currency: "INR",
          },
        ],
      },
      readStore
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers).toHaveLength(1);
    expect(reading.kept.offers[0]?.photo).toBeUndefined();
    expect(reading.kept.offers[0]?.rating).toBeUndefined();
  });

  it("a row link to a collection page only its og:type product.group marks: no photo", async () => {
    world.evidence.push(phonesListing);
    const reading = await keepReadOptions(
      context,
      asProducts("page-phones"),
      readStore,
      rowLinks([collection])
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("a row link that is the very page the option was read on gives it none", async () => {
    world.evidence.push({
      id: "page-fifteen",
      kind: "page",
      source: "browser_snapshot",
      url: fifteen,
      text: "Apple iPhone 15\niPhone 15 ₹79,900",
    });
    const reading = await keepReadOptions(
      context,
      {
        kind: "product",
        heading: "iPhones",
        options: [
          {
            evidence_id: "page-fifteen",
            title: "iPhone 15",
            price_shown: "₹79,900",
            currency: "INR",
          },
        ],
      },
      readStore,
      rowLinks([fifteen])
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers[0]?.photo).toBeUndefined();
  });

  it("a row link to a page another option was read on gives none, though that page names it exactly (CBK20, CBK23)", async () => {
    world.evidence.push(
      {
        id: "page-apple",
        kind: "page",
        source: "browser_snapshot",
        url: "https://www.phones.example/search?q=apple",
        text: "Results for apple\nApple iPhone 15 ₹79,900",
      },
      {
        id: "page-fifteen",
        kind: "page",
        source: "web_fetch",
        url: fifteen,
        text: "Apple iPhone 15 ₹79,900",
      }
    );
    const reading = await keepReadOptions(
      context,
      {
        kind: "product",
        heading: "iPhones",
        options: [
          {
            evidence_id: "page-apple",
            title: "Apple iPhone 15",
            price_shown: "₹79,900",
            currency: "INR",
          },
          // Read on the very page the first one's row link opens, and dropped: not shown there.
          {
            evidence_id: "page-fifteen",
            title: "Nowhere Phone",
            price_shown: "₹9,900",
            currency: "INR",
          },
        ],
      },
      readStore,
      rowLinks([fifteen])
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers.map((offer) => offer.link)).toEqual([fifteen]);
    expect(reading.kept.offers[0]?.photo).toBeUndefined();
  });

  it("one row link read for two options gives neither its photo", async () => {
    world.evidence.push(phonesListing);
    const reading = await keepReadOptions(
      context,
      asProducts("page-phones"),
      readStore,
      rowLinks([fifteen, fifteen])
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      undefined,
      undefined,
    ]);
  });
});

/** A schema.org node as a page's markup writes it, for the pages below. */
interface MarkedNode {
  readonly "@type": string;
  readonly name: string;
  readonly image?: string;
  readonly aggregateRating?: {
    readonly "@type"?: string;
    readonly ratingValue: string;
    readonly reviewCount: string;
  };
  readonly itemListElement?: readonly {
    readonly "@type": string;
    readonly position: number;
    readonly item: MarkedNode;
  }[];
}

/** A page whose markup is about one thing, through the real reading of that markup. */
const markupPage = (url: string, node: MarkedNode) =>
  pageMediaOf(
    rawMediaOfMarkup(
      `<!doctype html><html><head><title>${node.name}</title>
<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...node })}</script>
</head><body></body></html>`,
      url
    )
  );

/** One option read alone on one page, with that page's media, kept as the worker reports it. */
async function readAlone(
  kind: "product" | "stay" | "place",
  page: { readonly url: string; readonly text: string },
  option: { readonly title: string; readonly price_shown: string },
  pageMedia: PageMedia
) {
  world.evidence.push(ownPage("page-alone", page.url, page.text));
  const reading = await keepReadOptions(
    context,
    {
      kind,
      heading: "Picks",
      options: [{ evidence_id: "page-alone", currency: "INR", ...option }],
    },
    async (url) => (url === page.url ? pageMedia : undefined)
  );
  if (reading.outcome !== "kept") throw new Error("not kept");
  expect(reading.kept.offers).toHaveLength(1);
  return reading.kept.offers[0];
}

describe("a photo from the one page an option alone was read on, named exactly (CBK23)", () => {
  beforeEach(() => {
    world.evidence.length = 0;
  });

  it("a hotel's own page read for that hotel gives its photo", async () => {
    const url = "https://sealantern.example/rooms";
    const offer = await readAlone(
      "stay",
      { url, text: "Sea Lantern Resort\nDeluxe room ₹8,400 a night" },
      { title: "Sea Lantern Resort", price_shown: "₹8,400" },
      markupPage(url, {
        "@type": "Hotel",
        name: "Sea Lantern Resort",
        image: "https://sealantern.example/img/front.jpg",
      })
    );
    expect(offer?.photo).toBe("https://sealantern.example/img/front.jpg");
  });

  it('"Sony WH-1000XM5" on the page whose data names "Sony WH1000XM5": its photo and its rating', async () => {
    const url = "https://www.sound.example/p/wh1000xm5";
    const offer = await readAlone(
      "product",
      { url, text: "Sony WH-1000XM5 ₹29,990\nIn stock" },
      { title: "Sony WH-1000XM5", price_shown: "₹29,990" },
      markupPage(url, {
        "@type": "Product",
        name: "Sony WH1000XM5",
        image: "https://www.sound.example/img/xm5.jpg",
        aggregateRating: {
          "@type": "AggregateRating",
          ratingValue: "4.6",
          reviewCount: "1200",
        },
      })
    );
    expect(offer?.photo).toBe("https://www.sound.example/img/xm5.jpg");
    expect(offer?.rating).toBe(4.6);
    expect(offer?.reviews).toBe(1200);
  });

  // Decision CBK25: on the read-on path a rating comes only from the page's own structured
  // `aggregateRating` of the one thing it names, never from the stars its words show, which here
  // are another product's.
  it("a page named exactly with no aggregateRating, another product's stars in its words: its photo, no rating", async () => {
    const url = "https://www.sound.example/p/wh1000xm5";
    const offer = await readAlone(
      "product",
      {
        url,
        text: "Sony WH-1000XM5 ₹29,990\nIn stock\nCustomers also viewed: Sony WH-CH720N 4.2 out of 5 stars (310 ratings)",
      },
      { title: "Sony WH-1000XM5", price_shown: "₹29,990" },
      markupPage(url, {
        "@type": "Product",
        name: "Sony WH1000XM5",
        image: "https://www.sound.example/img/xm5.jpg",
      })
    );
    expect(offer?.photo).toBe("https://www.sound.example/img/xm5.jpg");
    expect(offer?.rating).toBeUndefined();
    expect(offer?.reviews).toBeUndefined();
  });

  it('"iPhone 15" read alone on the Apple iPhone 15 Pro Max page: no photo and no rating', async () => {
    const offer = await readAlone(
      "product",
      {
        url: proMax,
        text: "Apple iPhone 15 Pro Max ₹1,59,900\nCompare with iPhone 15 ₹79,900",
      },
      { title: "iPhone 15", price_shown: "₹79,900" },
      markupPage(proMax, {
        "@type": "Product",
        name: "Apple iPhone 15 Pro Max",
        image: "https://www.phones.example/img/15-pro-max.jpg",
        aggregateRating: { ratingValue: "4.7", reviewCount: "900" },
      })
    );
    expect(offer?.photo).toBeUndefined();
    expect(offer?.rating).toBeUndefined();
  });

  it("two options read on one page, its data naming one of them: neither gets its photo", async () => {
    world.evidence.push(
      ownPage(
        "page-xm5",
        "https://www.sound.example/p/wh1000xm5",
        "Sony WH-1000XM5 ₹29,990\nAlso bought: Sony WH-CH720N ₹9,990"
      )
    );
    const reading = await keepReadOptions(
      context,
      {
        kind: "product",
        heading: "Headphones",
        options: [
          {
            evidence_id: "page-xm5",
            title: "Sony WH-1000XM5",
            price_shown: "₹29,990",
            currency: "INR",
          },
          {
            evidence_id: "page-xm5",
            title: "Sony WH-CH720N",
            price_shown: "₹9,990",
            currency: "INR",
          },
        ],
      },
      async (url) =>
        markupPage(url, {
          "@type": "Product",
          name: "Sony WH-1000XM5",
          image: "https://www.sound.example/img/xm5.jpg",
          aggregateRating: { ratingValue: "4.6", reviewCount: "1200" },
        })
    );
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers.map((offer) => offer.photo)).toEqual([
      undefined,
      undefined,
    ]);
    expect(reading.kept.offers.map((offer) => offer.rating)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("a listing read for one option, its first item that option: no photo", async () => {
    const url = "https://www.sound.example/c/headphones";
    const offer = await readAlone(
      "product",
      {
        url,
        text: "Headphones\nSony WH-1000XM5 ₹29,990\nSony WH-CH720N ₹9,990",
      },
      { title: "Sony WH-1000XM5", price_shown: "₹29,990" },
      markupPage(url, {
        "@type": "ItemList",
        name: "Headphones",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            item: {
              "@type": "Product",
              name: "Sony WH-1000XM5",
              image: "https://www.sound.example/img/xm5.jpg",
            },
          },
        ],
      })
    );
    expect(offer?.photo).toBeUndefined();
  });

  it("a page of another kind, though it names the option exactly: no photo", async () => {
    const url = "https://sealantern.example/shop/sea-lantern-resort-print";
    const offer = await readAlone(
      "stay",
      { url, text: "Sea Lantern Resort ₹8,400" },
      { title: "Sea Lantern Resort", price_shown: "₹8,400" },
      markupPage(url, {
        "@type": "Product",
        name: "Sea Lantern Resort",
        image: "https://sealantern.example/img/print.jpg",
      })
    );
    expect(offer?.photo).toBeUndefined();
  });

  it("a Devanagari name the page's data writes with a hyphen gives its photo; one vowel sign apart gives none", async () => {
    const url = "https://sagartat.example/";
    const hotel = (name: string) =>
      markupPage(url, {
        "@type": "Hotel",
        name,
        image: "https://sagartat.example/img/front.jpg",
      });
    const same = await readAlone(
      "stay",
      { url, text: "होटल सागर तट ₹4,200" },
      { title: "होटल सागर तट", price_shown: "₹4,200" },
      hotel("होटल सागर-तट")
    );
    expect(same?.photo).toBe("https://sagartat.example/img/front.jpg");
    world.evidence.length = 0;
    const apart = await readAlone(
      "stay",
      { url, text: "होटल सागर तट ₹4,200" },
      { title: "होटल सागर तट", price_shown: "₹4,200" },
      hotel("होटल सागरी तट")
    );
    expect(apart?.photo).toBeUndefined();
  });

  it("an accented name written decomposed gives its photo; the same name without its accents gives none", async () => {
    const url = "https://lumiere.example/";
    const cafe = markupPage(url, {
      "@type": "Restaurant",
      name: "Café Lumière Bistro",
      image: "https://lumiere.example/img/room.jpg",
    });
    const decomposed = await readAlone(
      "place",
      { url, text: "Café Lumière Bistro\nTasting menu ₹2,400" },
      { title: "Café Lumière Bistro", price_shown: "₹2,400" },
      cafe
    );
    expect(decomposed?.photo).toBe("https://lumiere.example/img/room.jpg");
    world.evidence.length = 0;
    const bare = await readAlone(
      "place",
      { url, text: "Cafe Lumiere Bistro\nTasting menu ₹2,400" },
      { title: "Cafe Lumiere Bistro", price_shown: "₹2,400" },
      cafe
    );
    expect(bare?.photo).toBeUndefined();
  });
});
