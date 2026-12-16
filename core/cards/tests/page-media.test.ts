import { describe, expect, it } from "vitest";
import { pageMediaOf, rawMediaOfMarkup } from "@core/ports/page-media";
import type { RawPageMedia } from "@core/ports/page-media";

const productPage = `<!doctype html><html><head>
<title>Sony WH-1000XM5 | Croma</title>
<meta property="og:site_name" content="Croma">
<meta property="og:image" content="https://media.croma.example/og.jpg">
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[{"@type":"BreadcrumbList"},{"@type":"Product",
 "name":"Sony WH-1000XM5 Wireless Headphones &amp; Case",
 "image":["https://media.croma.example/main.jpg","https://media.croma.example/side.jpg"],
 "aggregateRating":{"ratingValue":"4.6","reviewCount":"1,234"},
 "offers":{"@type":"Offer","price":"26990.00","priceCurrency":"INR","availability":"https://schema.org/InStock",
   "seller":{"name":"Croma Retail"}}}]}
</script></head><body>
<img src="/logo.svg" alt="Croma logo" width="120" height="40">
<img data-src="https://media.croma.example/lazy.jpg" src="data:image/gif;base64,R0lGOD" alt="Sony" width="800" height="800">
</body></html>`;

describe("what a product page says about itself", () => {
  const media = pageMediaOf(
    rawMediaOfMarkup(
      productPage,
      "https://www.croma.example/p/123?utm_source=x"
    )
  );

  it("reads the product, its price with currency, its store, rating and stock from JSON-LD", () => {
    expect(media.kind).toBe("product");
    expect(media.name).toBe("Sony WH-1000XM5 Wireless Headphones & Case");
    expect(media.price).toEqual({
      amount: 26_990,
      currency: "INR",
      from: undefined,
    });
    expect(media.store).toBe("Croma");
    expect(media.rating).toBe(4.6);
    expect(media.reviews).toBe(1234);
    expect(media.inStock).toBe(true);
  });

  it("puts the page's own declared pictures first, and never a data: address", () => {
    expect(media.images[0]).toBe("https://media.croma.example/main.jpg");
    expect(media.images).toContain("https://media.croma.example/og.jpg");
    expect(media.images.every((url) => url.startsWith("https://"))).toBe(true);
  });

  it("keeps small named pictures as logos, resolved against the page", () => {
    expect(media.logos).toContainEqual({
      name: "Croma logo",
      src: "https://www.croma.example/logo.svg",
    });
  });
});

/** The price a product page with these offers says. */
function ld(offers: string) {
  return pageMediaOf(
    rawMediaOfMarkup(
      `<script type="application/ld+json">{"@type":"Product","name":"Mug","offers":${offers}}</script>`,
      "https://mugs.example/"
    )
  ).price;
}

describe("a page with less to go on", () => {
  it("falls back to Open Graph product tags for name, price and picture", () => {
    const media = pageMediaOf(
      rawMediaOfMarkup(
        `<meta property="og:type" content="product"><meta property="og:title" content="Linen shirt">
<meta property="product:price:amount" content="1.299,50"><meta property="product:price:currency" content="eur">
<meta name="twitter:image" content="//cdn.shop.example/shirt.png">`,
        "https://shop.example/shirt"
      )
    );
    expect(media).toMatchObject({
      kind: "product",
      name: "Linen shirt",
      price: { amount: 1299.5, currency: "EUR" },
      store: "shop.example",
      images: ["https://cdn.shop.example/shirt.png"],
    });
  });

  it("says from the lowest price when offers differ, and nothing when currencies differ", () => {
    expect(
      ld(
        `{"@type":"AggregateOffer","lowPrice":"9.99","highPrice":"19.99","priceCurrency":"USD"}`
      )
    ).toEqual({ amount: 9.99, currency: "USD", from: true });
    expect(
      ld(
        `[{"price":"10","priceCurrency":"USD"},{"price":"9","priceCurrency":"EUR"}]`
      )
    ).toBeUndefined();
  });

  it("reads a hotel's address and rating, and a broken JSON-LD block says nothing", () => {
    const media = pageMediaOf(
      rawMediaOfMarkup(
        `<script type="application/ld+json">{oops</script>
<script type="application/ld+json">{"@type":["Hotel"],"name":"Tidewell Bayfront","image":{"@type":"ImageObject","url":"https://img.example/taj.jpg"},
"address":{"streetAddress":"Bandstand","addressLocality":"Mumbai"},"aggregateRating":{"ratingValue":9,"bestRating":10}}</script>`,
        "https://hotels.example/taj"
      )
    );
    expect(media).toMatchObject({
      kind: "hotel",
      name: "Tidewell Bayfront",
      address: "Bandstand, Mumbai",
      rating: 4.5,
      images: ["https://img.example/taj.jpg"],
    });
  });

  it("takes the largest picture that looks like the thing, and refuses scripts and logins as addresses", () => {
    const raw: RawPageMedia = {
      url: "https://shop.example/item",
      title: "Item",
      meta: [["og:image", "javascript:alert(1)"]],
      jsonLd: [
        '{"@type":"Product","name":"Item","image":"https://u:p@x.example/a.jpg"}',
      ],
      images: [
        {
          src: "https://shop.example/sprite.png",
          alt: "",
          width: 0,
          height: 0,
          shownWidth: 900,
          shownHeight: 900,
        },
        {
          src: "https://shop.example/big.jpg",
          alt: "Item",
          width: 1200,
          height: 1200,
          shownWidth: 500,
          shownHeight: 500,
        },
        {
          src: "https://shop.example/small.jpg",
          alt: "Item",
          width: 300,
          height: 300,
          shownWidth: 250,
          shownHeight: 250,
        },
        {
          src: "https://shop.example/banner.jpg",
          alt: "",
          width: 2000,
          height: 300,
          shownWidth: 1400,
          shownHeight: 200,
        },
      ],
      links: [],
    };
    const media = pageMediaOf(raw);
    expect(media.images).toEqual([
      "https://shop.example/big.jpg",
      "https://shop.example/small.jpg",
    ]);
  });

  it("never takes the page itself as its own picture: a blank address, or one that is the page (CO-1)", () => {
    const raw: RawPageMedia = {
      url: "https://store.example/products/cabin?v=1#top",
      title: "Cabin",
      meta: [
        ["og:image", ""],
        ["twitter:image", "https://store.example/products/cabin?v=1"],
      ],
      jsonLd: ['{"@type":"Product","name":"Cabin","image":["", " "]}'],
      images: [
        {
          // What a browser reads from `<img src="">`: the document's own address.
          src: "https://store.example/products/cabin?v=1#top",
          alt: "Cabin",
          width: 1200,
          height: 1200,
          shownWidth: 600,
          shownHeight: 600,
        },
        {
          src: "  ",
          alt: "Cabin",
          width: 1200,
          height: 1200,
          shownWidth: 600,
          shownHeight: 600,
        },
      ],
      links: [{ rel: "image_src", href: "", sizes: "" }],
    };
    const media = pageMediaOf(raw);
    expect(media.images).toEqual([]);
    expect(media.logos).toEqual([]);
    // A real picture beside the blanks is still read.
    const withOne = pageMediaOf({
      ...raw,
      jsonLd: [
        '{"@type":"Product","name":"Cabin","image":["", "/img/cabin.jpg"]}',
      ],
    });
    expect(withOne.images).toEqual(["https://store.example/img/cabin.jpg"]);
  });

  it("is a plain page when nothing says it is one thing", () => {
    const media = pageMediaOf(
      rawMediaOfMarkup(
        "<title>News</title><p>words</p>",
        "https://news.example/"
      )
    );
    expect(media.kind).toBe("page");
  });
});

/** A page of coworking spaces' markup, as the reader reads it. */
const readSpaces = (markup: string) =>
  pageMediaOf(rawMediaOfMarkup(markup, "https://spaces.example/goa/"));
/** That page with this JSON-LD and nothing else. */
const withJsonLd = (json: string) =>
  `<title>Coworking</title><script type="application/ld+json">${json}</script>`;

describe("whether a page is about one thing or lists many (CBK14)", () => {
  it("a product page with a breadcrumb trail is about one thing", () => {
    expect(
      pageMediaOf(
        rawMediaOfMarkup(productPage, "https://www.croma.example/p/1")
      ).about
    ).toBe("one");
  });

  it("a listing whose ItemList leads with one venue lists many, whatever its main node", () => {
    const media = readSpaces(
      withJsonLd(
        '{"@type":"ItemList","itemListElement":[{"@type":"ListItem","item":{"@type":"LocalBusiness","name":"Palm Row Studio"}}]}'
      )
    );
    expect(media.kind).toBe("place");
    expect(media.name).toBe("Palm Row Studio");
    expect(media.about).toBe("many");
  });

  it("two venues named in one page's markup are many", () => {
    expect(
      readSpaces(
        withJsonLd(
          '[{"@type":"Restaurant","name":"Casa Ombú"},{"@type":"Restaurant","name":"La Tasca Verde"}]'
        )
      ).about
    ).toBe("many");
  });

  // CBK20 replaces CBK14's "og:type alone is about one": a type says nothing of how many.
  it("a page only its og:type marks says nothing of how many it is about, nor a plain page", () => {
    const restaurant = readSpaces(
      '<meta property="og:type" content="restaurant.restaurant">'
    );
    expect(restaurant.kind).toBe("place");
    expect(restaurant.about).toBeUndefined();
    expect(readSpaces("<title>News</title><p>words</p>").about).toBeUndefined();
  });
});

describe("only structured data that names one thing is about one (CBK20)", () => {
  it("a shop's collection page marked product.group, with no structured data, is not about one", () => {
    const collection = pageMediaOf(
      rawMediaOfMarkup(
        `<title>Headphones | Croma</title>
<meta property="og:type" content="product.group">
<meta property="og:image" content="https://media.croma.example/headphones-banner.jpg">`,
        "https://www.croma.example/c/headphones"
      )
    );
    expect(collection.kind).toBe("product");
    expect(collection.about).toBeUndefined();
  });

  it("a directory marked business.business is not about one", () => {
    expect(
      readSpaces('<meta property="og:type" content="business.business">').about
    ).toBeUndefined();
  });

  it("a thing marked up with no name is not named, and beside a named one they are many", () => {
    expect(readSpaces(withJsonLd('{"@type":"Restaurant"}')).about).toBe(
      undefined
    );
    expect(
      readSpaces(
        withJsonLd(
          '[{"@type":"Restaurant","name":"Casa Ombú"},{"@type":"Place"}]'
        )
      ).about
    ).toBe("many");
  });
});

describe("the pictures a page declares, apart from its largest body picture (CBK28)", () => {
  it("keeps only what the page declares, never a big picture of something else in its body", () => {
    const markup = `<!doctype html><html><head><title>Harbour Loft</title>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"LocalBusiness","name":"Harbour Loft"}
</script></head><body>
<img src="https://spaces.example/img/customers-also-viewed-palm-row.jpg" alt="Palm Row Studio" width="900" height="900">
</body></html>`;
    const media = pageMediaOf(
      rawMediaOfMarkup(markup, "https://harbour.example/")
    );
    expect(media.images).toEqual([
      "https://spaces.example/img/customers-also-viewed-palm-row.jpg",
    ]);
    expect(media.declaredImages).toEqual([]);
  });

  it("keeps the structured data's own image and og:image", () => {
    const media = pageMediaOf(
      rawMediaOfMarkup(productPage, "https://www.croma.example/p/1")
    );
    expect(media.declaredImages).toContain(
      "https://media.croma.example/main.jpg"
    );
    expect(media.declaredImages).toContain(
      "https://media.croma.example/og.jpg"
    );
    expect(media.declaredImages).not.toContain(
      "https://media.croma.example/lazy.jpg"
    );
  });

  it("puts first, for the link preview, the picture a preview shows: og:image, ahead of the structured data's (DDD7, CNX10)", () => {
    // A preview card shows the page's og:image; the structured data's own image led the list, so a
    // product photo there was judged while the preview showed the site's mark.
    const media = pageMediaOf(
      rawMediaOfMarkup(productPage, "https://www.croma.example/p/1")
    );
    expect(media.declaredImages?.[0]).toBe(
      "https://media.croma.example/main.jpg"
    );
    expect(media.previewImages?.[0]).toBe("https://media.croma.example/og.jpg");
    expect(media.previewImages).toContain(
      "https://media.croma.example/main.jpg"
    );
  });
});
