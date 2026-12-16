/**
 * A page in the chat (wave 6, 6E): its card (PR1), its preview tags and icon, who may frame it
 * (PR3), the share step its owner can be sent to and a memory copy that is never shared (PR10),
 * and the pieces its pictures are cut from, never across a block (PR2).
 */
import { describe, expect, it } from "vitest";
import {
  cardPictureOf,
  pageCardHtml,
  pageCardSize,
  pageCardWords,
  withoutAddresses,
} from "../card";
import type { StoredBlock, StoredPage } from "../model";
import {
  captionParts,
  packPictures,
  pageCaptionMost,
  pageHtml,
  pagePictureUnits,
  pageUnitsHtml,
  pictureTopPx,
} from "../render";
import { pageContentPolicy, pageScript } from "../script";
import { pageCopy, samplePage, tinyPng } from "@tests/fixtures/pages/sample";

const brand = { name: "Zephyr", line: "Made by Zephyr, an AI agent" };
const words = { kind: "Comparison", checked: "Checked Nov 9, 2026" };

function withBlocks(blocks: readonly StoredBlock[]): StoredPage {
  return {
    ...samplePage(),
    hero: undefined,
    sections: [{ heading: "Part", blocks: [...blocks] }],
    sources: [],
  };
}

describe("a page's own card (decision PR1)", () => {
  it("is 1200 x 630 at twice its size, with the kind, the title, the day and our mark", () => {
    expect(pageCardSize.width * pageCardSize.scale).toBe(1200);
    expect(pageCardSize.height * pageCardSize.scale).toBe(630);
    const html = pageCardHtml(samplePage(), words, brand);
    expect(html).toContain('id="card"');
    expect(html).toContain("Comparison");
    expect(html).toContain("Checked Nov 9, 2026");
    expect(html).toContain("<b>Zephyr</b>");
    expect(html).toContain("Three commuter e-bikes under $2,000");
    expect(html).toContain(
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"
    );
  });

  it("names nobody, so it can go on a shared copy, a group or a forwarded message", () => {
    const page = samplePage();
    expect(page.madeFor).toBe("Asha");
    expect(pageCardHtml(page, words, brand)).not.toContain("Asha");
    expect(pageCardWords(page, words)).not.toContain("Asha");
  });

  it("escapes every word, and shows a picture only as bytes we encoded", () => {
    const page = { ...samplePage(), title: '<img src=x onerror="alert(1)">' };
    const html = pageCardHtml(page, words, brand, {
      uri: "https://example.com/x.png",
    });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
    expect(html).not.toContain("https://example.com/x.png");
    expect(pageCardHtml(page, words, brand, { uri: tinyPng })).toContain(
      `src="${tinyPng}"`
    );
  });

  it("takes the page's illustration first, else the first picture a reader meets", () => {
    const page = samplePage();
    expect(cardPictureOf({ ...page, hero: { uri: tinyPng } })?.uri).toBe(
      tinyPng
    );
    const plain = withBlocks([{ type: "text", text: "No pictures here." }]);
    expect(cardPictureOf(plain)).toBeUndefined();
    const carded = withBlocks([
      { type: "text", text: "First" },
      {
        type: "cards",
        cards: [
          { title: "Volta", picture: { uri: tinyPng, from: "a.example" } },
        ],
      },
    ]);
    expect(cardPictureOf(carded)?.uri).toBe(tinyPng);
  });

  // The cold check of 2026-12-02 (PCM22): a research answer's page cards every page its kept facts
  // cite, and its card took the first card's photo, the Kai's where the first fact was the Kai's,
  // under a page that leads "My pick: Goa Tidewell". That card is the page's og:image (an iMessage
  // link draws it) and the picture that follows the words where the page goes as its card.
  it("shows the pick's own picture where the page names a pick, and never another option's", () => {
    const other = "data:image/png;base64,AAAA";
    const cards: StoredBlock = {
      type: "cards",
      cards: [
        { title: "Kai Lumiera", picture: { uri: other, from: "kai.example" } },
        {
          title: "Goa Tidewell",
          picture: { uri: tinyPng, from: "mar.example" },
        },
      ],
    };
    // A pick with no picture of its own: no picture at all, never the first card's.
    expect(
      cardPictureOf(
        withBlocks([
          { type: "pick", title: "Goa Tidewell", text: "Closer." },
          cards,
        ])
      )
    ).toBeUndefined();
    // A pick's own picture, wherever its block stands.
    expect(
      cardPictureOf(
        withBlocks([
          cards,
          {
            type: "pick",
            title: "Goa Tidewell",
            text: "Closer.",
            picture: { uri: tinyPng, from: "mar.example" },
          },
        ])
      )?.uri
    ).toBe(tinyPng);
    // A comparison's picked option.
    expect(
      cardPictureOf(
        withBlocks([
          {
            type: "comparison",
            options: [
              { name: "Kai Lumiera", picture: { uri: other } },
              { name: "Goa Tidewell", picture: { uri: tinyPng } },
            ],
            rows: [],
            pick: 1,
          },
        ])
      )?.uri
    ).toBe(tinyPng);
  });

  it("shows no option's picture where the page sets options side by side and names no pick", () => {
    const other = "data:image/png;base64,AAAA";
    expect(
      cardPictureOf(
        withBlocks([
          {
            type: "cards",
            cards: [
              { title: "Kai Lumiera", picture: { uri: other } },
              { title: "Goa Tidewell", picture: { uri: tinyPng } },
            ],
          },
        ])
      )
    ).toBeUndefined();
    // The page's own picture of one thing still stands for it.
    expect(
      cardPictureOf(
        withBlocks([
          {
            type: "cards",
            cards: [
              { title: "Kai Lumiera", picture: { uri: other } },
              { title: "Goa Tidewell", picture: { uri: other } },
            ],
          },
          { type: "image", picture: { uri: tinyPng } },
        ])
      )?.uri
    ).toBe(tinyPng);
  });

  it("carries its words for a reader who cannot see it (N26)", () => {
    const said = pageCardWords(samplePage(), words);
    expect(said.split("\n")[0]).toBe("Three commuter e-bikes under $2,000");
    expect(said).toContain("The Volta City is the one to get");
    expect(said).toContain("Comparison · Checked Nov 9, 2026");
  });
});

describe("a page's link preview (PR1) and who may frame it (PR3)", () => {
  it("names its card as a large preview picture where a phone can reach it", () => {
    const html = pageHtml(samplePage(), {
      mode: "shared",
      copy: pageCopy,
      card: { url: "https://t.example/files/abc/card.png" },
    });
    expect(html).toContain(
      '<meta property="og:image" content="https://t.example/files/abc/card.png">'
    );
    expect(html).toContain('<meta property="og:image:width" content="1200">');
    expect(html).toContain(
      '<meta name="twitter:card" content="summary_large_image">'
    );
  });

  it("names no picture where nothing could fetch one, and has a real icon either way", () => {
    const html = pageHtml(samplePage(), { mode: "owner", copy: pageCopy });
    expect(html).not.toContain("og:image");
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    expect(html).toContain(
      '<link rel="icon" type="image/png" href="data:image/png;base64,iVBORw0KGgo'
    );
    expect(html).not.toContain('href="data:,"');
  });

  it("tells only a framing origin the policy names that it is ready, and none by default", () => {
    const plain = pageHtml(samplePage(), { mode: "owner", copy: pageCopy });
    expect(plain).not.toContain("data-frame=");
    const framed = pageHtml(samplePage(), {
      mode: "owner",
      copy: pageCopy,
      frames: ["http://evil.example", "https://web.telegram.org"],
    });
    expect(framed).toContain('data-frame="https://web.telegram.org"');
    expect(framed).not.toContain("evil.example");
  });

  it("lets only the channel apps' own https origins frame it, and nobody by default", () => {
    expect(pageContentPolicy("h", true)).toContain("frame-ancestors 'none'");
    const framed = pageContentPolicy("h", false, [
      "https://web.telegram.org",
      "http://evil.example",
      "https://x.example/path",
    ]);
    expect(framed).toContain("frame-ancestors https://web.telegram.org");
    expect(framed).not.toContain("evil.example");
    expect(framed).not.toContain("x.example");
  });

  it("opens straight on the share step from the chat's [Share], which still asks first", () => {
    expect(pageScript).toContain('h.has("share")');
    expect(pageScript).toContain('const ask=()=>{show("shareask",true)');
    // Inside Telegram, "Send" opens Telegram's own chat picker, through its own bridge.
    expect(pageScript).toContain("web_app_open_tg_link");
    expect(pageScript).not.toContain("telegram.org/js");
  });

  it("hands on a shared copy's own address and nothing after it", () => {
    expect(pageScript).toContain(
      'on("copylink",()=>send(location.origin+location.pathname))'
    );
  });

  it("never shows a way to share a copy of their memory page (PR10)", () => {
    const html = pageHtml(samplePage(), {
      mode: "owner",
      copy: pageCopy,
      shareable: false,
    });
    expect(html).not.toContain('id="share"');
    expect(html).not.toContain('id="sharemake"');
    expect(html).toContain('class="private"');
  });
});

/** One numbered fact, so a cut one is seen. */
function sentence(n: number) {
  return `Fact ${String(n)} is that depot ${String(n)} opens at seven and shuts at nine on weekdays.`;
}

describe("the pieces a page's pictures are cut from (decision PR2)", () => {
  it("starts with the top of the page and ends with our line, naming nobody", () => {
    const page = samplePage();
    const units = pagePictureUnits(page, pageCopy);
    expect(units[0]?.html).toContain('<header class="hero">');
    expect(units[0]?.words).toContain(page.title);
    expect(units.at(-1)?.html).toContain(page.madeBy);
    const all = units.map((unit) => unit.html).join("");
    expect(all).not.toContain("Asha");
    expect(all).not.toContain('id="sharebox"');
    expect(all).not.toContain('class="toc"');
    expect(all).not.toContain("<script");
  });

  it("cuts a long list a few items at a time, its numbering carried on", () => {
    const items = Array.from(
      { length: 14 },
      (_, at) => `Item ${String(at + 1)}`
    );
    const units = pagePictureUnits(
      withBlocks([{ type: "list", items, ordered: true }]),
      pageCopy
    );
    const pieces = units.filter((unit) => unit.html.includes("<ol"));
    expect(pieces).toHaveLength(3);
    expect(pieces[0]?.html).toContain("<h2>Part</h2>");
    expect(pieces[1]?.html).toContain('<ol start="7">');
    expect(pieces[1]?.html).not.toContain("<h2>");
    expect(pieces[2]?.html).toContain('<ol start="13">');
    expect(pieces[2]?.words).toBe("• Item 13\n• Item 14");
  });

  it("cuts a long table a few rows at a time, with its heading row on each", () => {
    const rows = Array.from({ length: 10 }, (_, at) => [
      `Row ${String(at + 1)}`,
      at,
    ]);
    const units = pagePictureUnits(
      withBlocks([
        {
          type: "table",
          caption: "Prices",
          columns: ["Name", "Price"],
          rows,
          highlight: 9,
        },
      ]),
      pageCopy
    );
    const tables = units.filter((unit) => unit.html.includes("<table>"));
    expect(tables).toHaveLength(2);
    for (const table of tables) expect(table.html).toContain("<thead>");
    expect(tables[0]?.html).toContain("<caption>Prices</caption>");
    expect(tables[1]?.html).not.toContain("<caption>");
    // The marked row is the tenth: the second piece's second row.
    expect(tables[1]?.html).toContain('<tr class="hl"><td>Row 10</td>');
  });

  it("puts one card in each piece, with its words", () => {
    const units = pagePictureUnits(
      withBlocks([
        {
          type: "cards",
          cards: [
            { title: "Volta City", price: "$1,649", why: "Lightest" },
            { title: "Urbo S", price: "$1,849" },
          ],
        },
      ]),
      pageCopy
    );
    const cards = units.filter((unit) => unit.html.includes('class="card"'));
    expect(cards).toHaveLength(2);
    expect(cards[0]?.words).toContain("Volta City · $1,649 · Lightest");
  });

  it("cuts a long paragraph, a long summary and a table of long rows so every piece fits a caption (F15)", () => {
    const text = Array.from({ length: 30 }, (_, at) => sentence(at + 1)).join(
      " "
    );
    const rows = Array.from({ length: 8 }, (_, at) => [
      `Row ${String(at + 1)} ${"long detail ".repeat(12)}`,
      at,
    ]);
    const page: StoredPage = {
      ...withBlocks([
        { type: "text", text },
        { type: "table", columns: ["Name", "Value"], rows },
      ]),
      summary: Array.from({ length: 12 }, (_, at) => sentence(100 + at)).join(
        " "
      ),
    };
    const units = pagePictureUnits(page, pageCopy);
    for (const unit of units) {
      expect(unit.words.length).toBeLessThanOrEqual(pageCaptionMost);
    }
    const all = units.map((unit) => unit.words).join("\n");
    for (let n = 1; n <= 30; n += 1) expect(all).toContain(sentence(n));
    for (let n = 100; n < 112; n += 1) expect(all).toContain(sentence(n));
    for (let n = 1; n <= 8; n += 1) expect(all).toContain(`Row ${String(n)} `);
    // Eight long rows no longer fit one piece, so the table goes in more.
    expect(
      units.filter((unit) => unit.html.includes("<table>")).length
    ).toBeGreaterThan(1);
    // Words that fit stay whole; longer ones end where a sentence does.
    expect(captionParts("Short.")).toEqual(["Short."]);
    for (const part of captionParts(text)) {
      expect(part.length).toBeLessThanOrEqual(pageCaptionMost);
      expect(part.endsWith(".")).toBe(true);
    }
  });

  it("draws some pieces as one picture's page: no script, every picture loaded at once", () => {
    const units = pagePictureUnits(samplePage(), pageCopy);
    const html = pageUnitsHtml(units.slice(0, 2), { after: true });
    expect(html).toContain('<div id="card" class="after">');
    expect(html).toContain(
      `#card.after{padding-top:${String(pictureTopPx)}px}`
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain('loading="lazy"');
  });
});

describe("which pieces each picture takes (PR2)", () => {
  const limits = { screen: 1000, most: 3 };

  it("takes as many whole pieces as fit, and never cuts one", () => {
    const { groups, shown } = packPictures([400, 400, 400, 100], 4, 50, limits);
    expect(groups).toEqual([
      [0, 1],
      [2, 3],
    ]);
    expect(shown).toBe(4);
  });

  it("keeps the space above a picture that does not start at the top", () => {
    const tall = 1000 - pictureTopPx;
    expect(packPictures([1000, tall, 1], 3, 50, limits).groups).toEqual([
      [0],
      [1],
      [2],
    ]);
  });

  it("still sends a piece taller than a screen, alone", () => {
    expect(packPictures([1500, 200], 2, 50, limits).groups).toEqual([[0], [1]]);
  });

  it("takes no more words than one caption holds, so its caption carries every fact it shows (F15)", () => {
    const pieceWords = { each: [400, 400, 400, 50], more: 30 };
    const { groups, shown } = packPictures(
      [100, 100, 100, 100],
      4,
      50,
      limits,
      pieceWords
    );
    // By height all four fit one picture; by words a picture holds two of the long pieces.
    expect(groups).toEqual([
      [0, 1],
      [2, 3],
    ]);
    expect(shown).toBe(4);
    for (const group of groups) {
      const total = group.reduce(
        (sum, at) => sum + (pieceWords.each[at] ?? 0) + 1,
        0
      );
      expect(total).toBeLessThanOrEqual(pageCaptionMost);
    }
  });

  it("stops at the most pictures, and leaves room on the last for the line saying it goes on", () => {
    const heights = [500, 450, 500, 450, 500, 450, 100];
    const { groups, shown } = packPictures(heights, 7, 80, limits);
    expect(groups).toHaveLength(3);
    // The third would hold 500 and 450 but needs 80 for the line, so it holds one.
    expect(groups[2]).toEqual([4]);
    expect(shown).toBe(5);
  });
});

describe("a picture's words (N26) carry no address (CD5)", () => {
  it("takes out a worker's sources and the punctuation they leave", () => {
    expect(
      withoutAddresses(
        "South Bank pays 3.80% a year. Source: https://southbank.example/savings"
      )
    ).toBe("South Bank pays 3.80% a year.");
    expect(
      withoutAddresses(
        "No monthly fee and a minimum of 100 dollars: https://northbank.example/savings"
      )
    ).toBe("No monthly fee and a minimum of 100 dollars");
    expect(
      withoutAddresses("Cheapest (https://a.example/x) by far.\nNext line")
    ).toBe("Cheapest by far.\nNext line");
    expect(withoutAddresses("₹1,900 a year, 24 dB")).toBe(
      "₹1,900 a year, 24 dB"
    );
  });

  it("never puts one in the card's caption or a piece's words", () => {
    const page = {
      ...samplePage(),
      summary: "Volta wins. Source: https://volta.example/city",
    };
    expect(pageCardWords(page, words)).not.toContain("https://");
    const units = pagePictureUnits(
      withBlocks([
        { type: "list", items: ["Fact one: https://x.example/a", "Fact two"] },
      ]),
      pageCopy
    );
    expect(units.map((unit) => unit.words).join("\n")).not.toContain(
      "https://"
    );
  });
});
