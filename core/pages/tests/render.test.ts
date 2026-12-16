import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assemblePage, pageText } from "../assemble";
import { axisOf, formatValue } from "../chart";
import {
  pageInputSchema,
  pageProblems,
  pagesNamedIn,
  storedPageSchema,
} from "../model";
import type { StoredBlock, StoredPage } from "../model";
import { bestOf, pageHtml, pagePictureHtml } from "../render";
import { pageScript } from "../script";
import {
  pageCopy,
  samplePage,
  sampleRequest,
  tinyPng,
} from "@tests/fixtures/pages/sample";

const owner = (page: StoredPage) =>
  pageHtml(page, { mode: "owner", copy: pageCopy });

/** One page holding just this block, as stored. */
function withBlock(block: StoredBlock): StoredPage {
  return {
    ...samplePage(),
    sections: [{ heading: "Part", blocks: [block] }],
    sources: [],
  };
}

/** The markup between the page's main tags, where blocks go. */
function mainOf(html: string) {
  return html.slice(html.indexOf("<main"), html.indexOf("</main>"));
}

const rules = {
  keepContacts: false,
  leftOff: { email: "[email left off]", number: "[number left off]" },
};

describe("a hosted page's blocks", () => {
  it("text keeps its line breaks and nothing else", () => {
    const html = mainOf(
      owner(withBlock({ type: "text", text: "One\nTwo <b>bold</b>" }))
    );
    expect(html).toContain("<p>One<br>Two &lt;b&gt;bold&lt;/b&gt;</p>");
  });

  it("list is a list, numbered when asked", () => {
    expect(
      mainOf(owner(withBlock({ type: "list", items: ["a", "b"] })))
    ).toContain("<ul><li>a</li><li>b</li></ul>");
    expect(
      mainOf(owner(withBlock({ type: "list", items: ["a"], ordered: true })))
    ).toContain("<ol><li>a</li></ol>");
  });

  it("table scrolls in its own frame, lines up numbers and marks a row", () => {
    const html = mainOf(
      owner(
        withBlock({
          type: "table",
          columns: ["Plan", "Price"],
          rows: [
            ["Basic", "99"],
            ["Full", "$249"],
          ],
          highlight: 1,
        })
      )
    );
    expect(html).toContain('<div class="scroll" role="region" tabindex="0">');
    expect(html).toContain('<td class="num">$249</td>');
    expect(html).toContain('<tr class="hl"><td>Full</td>');
  });

  it("comparison puts options side by side, marks the pick, and the best on each row from code", () => {
    const html = mainOf(owner(samplePage()));
    const compare = html.slice(html.indexOf('class="compare"'));
    expect(compare).toContain("My pick");
    // Lowest price, highest range and lowest weight are all the first option.
    expect(compare).toContain('<td class="num best picked">$1,649</td>');
    expect(compare).toContain('<td class="best picked">80 km</td>');
    expect(compare).toContain('<td class="num best picked">19.5</td>');
    expect(compare).toContain(`<img src="${tinyPng}"`);
    expect(compare).toContain("View on volta.example");
  });

  it("cards show the store's own photo and price, and a badge where there is no photo", () => {
    const html = mainOf(owner(samplePage()));
    const cards = html.slice(html.indexOf('<div class="cards">'));
    // The price read off the store's page wins over the $1,700 the model wrote.
    expect(cards).toContain('<div class="price">$1,649</div>');
    expect(cards).not.toContain("$1,700");
    expect(cards).toContain("Volta · 4.6 of 5");
    expect(cards).toContain('<div class="noimg" aria-hidden="true">US</div>');
    expect(cards).toContain('rel="noopener noreferrer nofollow"');
  });

  it("chart: a bar is a box sized by its share, with its value and the numbers as a table", () => {
    const html = mainOf(owner(samplePage()));
    const bar = html.slice(html.indexOf("chart-bar"));
    expect(bar).toContain('style="width:100%"');
    expect(bar).toContain('style="width:81.25%"');
    expect(bar).toContain('<span class="bar-value">80 km</span>');
    expect(bar).toContain("<summary>See the numbers</summary>");
  });

  it("chart: columns have an axis and a legend, and a missing figure is a gap", () => {
    const html = mainOf(owner(samplePage()));
    const columns = html.slice(
      html.indexOf("chart-column"),
      html.indexOf("chart-line")
    );
    expect(columns).toContain('<ul class="legend">');
    expect(columns).toContain('<span class="col-gap"></span>');
    expect(columns).toContain("$1,649");
  });

  it("chart: a line is one path per series, with its latest figure in words", () => {
    const html = mainOf(owner(samplePage()));
    const line = html.slice(html.indexOf("chart-line"));
    expect(line.match(/<path d="M[^"]+" class="line s\d"/gu)).toHaveLength(2);
    expect(line).toContain("<b>50%</b> 40 km");
    expect(line).toContain("Measured on flat ground");
  });

  it("callout carries its tone and icon", () => {
    const html = mainOf(owner(samplePage()));
    expect(html).toContain('<aside class="callout tip">');
    expect(html).toContain('<aside class="callout warning">');
  });

  it("pick names the choice with its photo and link", () => {
    const html = mainOf(owner(samplePage()));
    const pick = html.slice(html.indexOf('<aside class="pick'));
    expect(pick.startsWith('<aside class="pick with-photo">')).toBe(true);
    expect(pick).toContain("What I&#39;d pick");
  });

  it("image is the page's own photo with where it came from, and goes when none was fetched", () => {
    const html = mainOf(owner(samplePage()));
    expect(html).toContain(
      "<figcaption>The Volta City in grey · Photo from volta.example</figcaption>"
    );
    const without = assemblePage(
      pageInputSchema.parse({
        title: "x",
        sections: [
          {
            heading: "y",
            blocks: [{ type: "image", page_url: "https://none.example/" }],
          },
        ],
      }),
      {
        checkedAt: 0,
        until: 1,
        madeBy: "m",
        seen: new Map(),
        leftOff: rules.leftOff,
      }
    );
    expect(without.sections[0]?.blocks).toEqual([]);
  });

  it("stats and steps", () => {
    const html = mainOf(owner(samplePage()));
    expect(html).toContain('<div class="v">80 km</div>');
    expect(html).toContain('<ol class="steps">');
    expect(html).toContain('<span class="when">This week</span>');
  });
});

describe("a hosted page as a whole", () => {
  it("escapes every word, links only to an ordinary web address, and runs only its own script", () => {
    const page = assemblePage(
      pageInputSchema.parse({
        title: "<script>alert(1)</script>",
        sections: [
          {
            heading: "Fees",
            bullets: ['"><img src=x onerror=alert(1)>'],
            blocks: [
              {
                type: "cards",
                cards: [{ title: "<svg onload=alert(1)>" }],
              },
            ],
          },
        ],
        sources: [
          { url: "javascript:alert(1)" },
          { url: "https://bank.example/fees", title: "Fees" },
        ],
      }),
      {
        checkedAt: 0,
        until: 1,
        madeBy: "m",
        seen: new Map(),
        leftOff: rules.leftOff,
      }
    );
    const html = owner(page);
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<svg onload");
    expect(html).not.toContain("javascript:");
    expect(html).toContain('href="https://bank.example/fees"');
    expect(html.match(/<script>/gu)).toHaveLength(1);
    expect(html).toContain(`<script>${pageScript}</script>`);
  });

  it("never holds a picture that is not one we encoded", () => {
    const stored = {
      ...samplePage(),
      hero: { uri: "https://evil.example/x.png" },
    };
    expect(storedPageSchema.safeParse(stored).success).toBe(false);
    expect(
      storedPageSchema.safeParse({
        ...samplePage(),
        hero: { uri: "data:image/svg+xml;base64,PHN2Zz4=" },
      }).success
    ).toBe(false);
    expect(storedPageSchema.safeParse(samplePage()).success).toBe(true);
  });

  it("the model cannot hand in a picture: a block's picture field is not in what it may send", () => {
    const parsed = pageInputSchema.parse({
      title: "t",
      sections: [
        {
          heading: "h",
          blocks: [
            {
              type: "cards",
              cards: [{ title: "x", picture: { uri: tinyPng } }],
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(parsed)).not.toContain("data:image");
  });

  it("shows the owner who it was for and the share box; a shared copy shows neither", () => {
    const page = samplePage();
    const mine = owner(page);
    expect(mine).toContain("Made for Asha");
    expect(mine).toContain('id="sharemake"');
    expect(mine).toContain("Only you can open this page, until Nov 15, 2026.");
    const shared = pageHtml(page, { mode: "shared", copy: pageCopy });
    expect(shared).not.toContain("Asha");
    expect(shared).not.toContain('id="sharemake"');
    expect(shared).toContain("It stops opening on Nov 15, 2026.");
    expect(shared).toContain('id="copylink"');
  });

  it("shows a share already out, with the way to stop it", () => {
    const html = pageHtml(samplePage(), {
      mode: "owner",
      shared: true,
      copy: pageCopy,
    });
    expect(html).toContain('<p id="sharestate">A share link is out.</p>');
    expect(html).toContain('<button id="stopshare" type="button">');
  });

  it("lists its parts when there are three or more, and its sources by site", () => {
    const html = owner(samplePage());
    expect(html).toContain('<nav class="toc"');
    expect(html).toContain('<a href="#part-1">At a glance</a>');
    expect(html).toContain('<span class="host">volta.example</span>');
  });

  it("works at a phone's width, is sized for one, and prints", () => {
    const html = owner(samplePage());
    expect(html).toContain('name="viewport" content="width=device-width');
    expect(html).toContain("@media print");
    expect(html).toContain("prefers-color-scheme:dark");
  });

  it("matches its snapshot, so a change to the look is a change someone saw", () => {
    const html = owner(samplePage());
    const digest = createHash("sha256")
      .update(html.replace(/<style>[\s\S]*<\/style>/u, ""))
      .digest("hex")
      .slice(0, 16);
    expect({ length: html.length > 10_000, digest }).toMatchInlineSnapshot(`
      {
        "digest": "8a6ca8a83d02d52d",
        "length": true,
      }
    `);
  });
});

describe("what goes on a page", () => {
  it("leaves off an email address or a phone number unless they asked for them", () => {
    expect(
      pageText("Call +1 (415) 555-0134 or mail jo@shop.example today", rules)
    ).toBe("Call [number left off] or mail [email left off] today");
    expect(
      pageText("Call +1 (415) 555-0134", { ...rules, keepContacts: true })
    ).toBe("Call +1 (415) 555-0134");
  });

  it("keeps prices, dates and times", () => {
    expect(pageText("$1,250,000 on 2026-11-14 at 06:10", rules)).toBe(
      "$1,250,000 on 2026-11-14 at 06:10"
    );
  });

  it("scrubs a card number always, and drops a piece showing a booking's stand-in", () => {
    const scrubbed = pageText("Card 4242 4242 4242 4242 on file", {
      ...rules,
      keepContacts: true,
    });
    expect(scrubbed).not.toContain("4242 4242 4242 4242");
    expect(pageText("Guest: [name not entered]", rules)).toBeUndefined();
  });

  it("keeps no source or read-page link that carries a stand-in or someone's details, even with contact details asked for", () => {
    for (const keep of [false, true]) {
      const page = assemblePage(
        pageInputSchema.parse({
          title: "t",
          keep_contact_details: keep,
          sources: [
            {
              title: "Checkout",
              url: "https://book.example/checkout?email=stand-in%40example.com&name=Standin+Placeholder",
            },
            {
              title: "Account",
              url: "https://shop.example/u?email=jane.doe%40gmail.com&phone=4155552671#me",
            },
            {
              title: "Order",
              url: "https://shop.example/o?ref=x&tel=%2B14155552671&q=%28415%29+555-2671&first_name=Jane&variant=40123456789012",
            },
            {
              title: "Mail in its path",
              url: "https://shop.example/jane.doe%40gmail.com/orders",
            },
            { title: "Not a web page", url: "javascript:alert(1)" },
            { title: "Fine", url: "https://review.example/alpha" },
          ],
          sections: [
            {
              heading: "h",
              blocks: [
                {
                  type: "cards",
                  cards: [
                    { title: "Card", page_url: "https://shop.example/read" },
                  ],
                },
              ],
            },
          ],
        }),
        {
          checkedAt: 0,
          until: 1,
          madeBy: "m",
          seen: new Map([
            [
              "https://shop.example/read",
              {
                facts: {
                  link: "https://shop.example/p/xm5?customer[email]=jane.doe%40gmail.com&variant=40123456789012",
                },
              },
            ],
          ]),
          leftOff: rules.leftOff,
        }
      );
      expect(page.sources.map((source) => source.url)).toEqual([
        "https://shop.example/u",
        "https://shop.example/o?variant=40123456789012",
        "https://review.example/alpha",
      ]);
      const card = page.sections[0]?.blocks[0];
      expect(card?.type === "cards" && card.cards[0]?.facts?.link).toBe(
        "https://shop.example/p/xm5?variant=40123456789012"
      );
      const html = owner(page);
      expect(html).not.toMatch(
        /stand-?in|Standin|jane|gmail|4155552671|555-2671|javascript/iu
      );
    }
  });

  it("writes a number in a table as a person reads it", () => {
    const page = assemblePage(
      pageInputSchema.parse({
        title: "t",
        sections: [
          {
            heading: "h",
            blocks: [
              {
                type: "table",
                columns: ["a", "b"],
                rows: [[1234567.891, "x"]],
              },
            ],
          },
        ],
      }),
      {
        checkedAt: 0,
        until: 1,
        madeBy: "m",
        seen: new Map(),
        leftOff: rules.leftOff,
      }
    );
    const block = page.sections[0]?.blocks[0];
    expect(block?.type === "table" && block.rows[0]).toEqual([
      "1,234,567.89",
      "x",
    ]);
  });

  it("says what does not line up before anything is made", () => {
    const bad = pageInputSchema.parse({
      title: "t",
      sections: [
        {
          heading: "h",
          blocks: [
            {
              type: "chart",
              kind: "bar",
              title: "c",
              labels: ["a", "b", "c"],
              series: [{ name: "s", values: [1, 2] }],
            },
            {
              type: "comparison",
              options: [{ name: "a" }, { name: "b" }],
              rows: [{ label: "r", values: ["1", "2", "3"] }],
              pick: 3,
            },
          ],
        },
      ],
    });
    expect(pageProblems(bad)).toEqual([
      "sections[0].blocks[0].series[0] has 2 values for 3 labels",
      "sections[0].blocks[1].rows[0] has 3 values for 2 options",
      "sections[0].blocks[1].pick is not one of the options",
    ]);
    expect(pageProblems(sampleRequest)).toEqual([]);
  });

  it("names each page a block asks a picture from once, in order", () => {
    expect(pagesNamedIn(sampleRequest)).toEqual([
      "https://volta.example/city",
      "https://ridge.example/r2",
    ]);
  });
});

describe("charts in code", () => {
  it("writes a figure with its unit where it belongs", () => {
    expect(formatValue(1649, "$")).toBe("$1,649");
    expect(formatValue(4.1, "%")).toBe("4.1%");
    expect(formatValue(19.5, "kg")).toBe("19.5 kg");
    expect(formatValue(-12, "$")).toBe("-$12");
  });

  it("starts an axis at zero for amounts, with clean ticks", () => {
    expect(axisOf([65, 80, 70], true)).toEqual({
      min: 0,
      max: 80,
      ticks: [0, 20, 40, 60, 80],
    });
    expect(axisOf([5, 5], false).max).toBeGreaterThan(5);
  });

  it("marks the best only when one is best", () => {
    expect(bestOf(["$10", "$8", "$12"], "lower")).toBe(1);
    expect(bestOf(["8", "8", "12"], "lower")).toBeUndefined();
    expect(bestOf(["8", "9"], undefined)).toBeUndefined();
    expect(bestOf(["n/a", "9"], "higher")).toBeUndefined();
  });
});

describe("a page drawn as pictures, where no link would open (decision LK2)", () => {
  it("is the shared view in one screen of #card: no share box, no script, every picture loaded at once", () => {
    const page = samplePage();
    const html = pagePictureHtml(page, pageCopy, { top: 960, height: 960 });
    expect(html).toContain('<div id="card"><div class="screen">');
    expect(html).toContain(
      "#card{max-height:960px;overflow:hidden}#card>.screen{margin-top:-960px}"
    );
    expect(html).not.toContain('id="sharebox"');
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('loading="lazy"');
    expect(html).toContain(page.madeBy);
    // A picture can be forwarded, so it never names who it was made for.
    expect(page.madeFor).toBe("Asha");
    expect(html).not.toContain("Asha");
  });
});
