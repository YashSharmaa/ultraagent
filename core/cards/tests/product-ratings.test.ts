/**
 * A product card carries the rating whenever the store shows one (decision SH3): the page's
 * structured data first, a review app's own rated node included, then the one rating the page's
 * words show. Never a neighbour's, never a lone review's five stars, never "0". Made-up pages.
 */
import { describe, expect, it } from "vitest";
import { ratingsPerRow, visibleRatingOf } from "@core/browser/read-options";
import { pageMediaOf, rawMediaOfMarkup } from "@core/ports/page-media";

const page = (jsonLd: string) =>
  pageMediaOf(
    rawMediaOfMarkup(
      `<!doctype html><html><head><title>Hamilton Cot | Cots Example</title>
<script type="application/ld+json">${jsonLd}</script></head><body></body></html>`,
      "https://cots.example/products/hamilton"
    )
  );

describe("a rating from the page's structured data", () => {
  it("takes a review app's own rated Product node when the main one has none", () => {
    const media = page(
      `[{"@type":"Product","name":"Hamilton Cot","offers":{"price":"12999","priceCurrency":"INR"}},
        {"@type":"Product","aggregateRating":{"@type":"AggregateRating","ratingValue":"4.7","reviewCount":"212"}}]`
    );
    expect(media.kind).toBe("product");
    expect(media.rating).toBe(4.7);
    expect(media.reviews).toBe(212);
  });

  it("takes none from a rated node that names another product, or from two rated nodes", () => {
    expect(
      page(
        `[{"@type":"Product","name":"Hamilton Cot"},
          {"@type":"Product","name":"Malmo Cradle","aggregateRating":{"ratingValue":"4.2","reviewCount":"9"}}]`
      ).rating
    ).toBeUndefined();
    expect(
      page(
        `[{"@type":"Product","name":"Hamilton Cot"},
          {"@type":"Product","aggregateRating":{"ratingValue":"4.2","reviewCount":"9"}},
          {"@type":"Product","aggregateRating":{"ratingValue":"3.9","reviewCount":"40"}}]`
      ).rating
    ).toBeUndefined();
  });

  it("reads a 0, or a rating nobody gave, as no rating", () => {
    expect(
      page(
        `{"@type":"Product","name":"Hamilton Cot","aggregateRating":{"ratingValue":"0","reviewCount":"0"}}`
      ).rating
    ).toBeUndefined();
    expect(
      page(
        `{"@type":"Product","name":"Hamilton Cot","aggregateRating":{"ratingValue":"4.5","reviewCount":"0"}}`
      ).rating
    ).toBeUndefined();
    expect(
      page(
        `{"@type":"Product","name":"Hamilton Cot","aggregateRating":{"ratingValue":"9","bestRating":"10","ratingCount":"31"}}`
      )
    ).toMatchObject({ rating: 4.5, reviews: 31 });
  });
});

describe("a rating from the page's own words", () => {
  it("reads the ways stores write one", () => {
    expect(
      visibleRatingOf("Hamilton Cot\n4.4 out of 5 stars\n1,234 ratings")
    ).toEqual({
      rating: 4.4,
      reviews: 1234,
    });
    expect(visibleRatingOf("Hamilton Cot ₹12,999 4.3 ★ (87)")).toEqual({
      rating: 4.3,
      reviews: 87,
    });
    expect(
      visibleRatingOf("Rated 4.60 out of 5 based on 12 customer ratings")
    ).toEqual({
      rating: 4.6,
      reviews: 12,
    });
    expect(visibleRatingOf("Malmo cradle 4.2/5")).toEqual({ rating: 4.2 });
    expect(visibleRatingOf("★ 4.8 Hamilton Cot")).toEqual({ rating: 4.8 });
    expect(visibleRatingOf("4 stars (310 reviews)")).toEqual({
      rating: 4,
      reviews: 310,
    });
  });

  it("gives none when the page rates more than one thing, a neighbour's included", () => {
    expect(
      visibleRatingOf(
        "Hamilton Cot 4.4 out of 5 stars (120)\nYou may also like\nMalmo Cradle 3.9 out of 5 stars (41)"
      )
    ).toBeUndefined();
    // A histogram of the reviews is five ratings, not one.
    expect(
      visibleRatingOf(
        "5 stars 80%\n4 stars 12%\n3 stars 5%\n2 stars 2%\n1 star 1%"
      )
    ).toBeUndefined();
  });

  it("gives none for a lone whole number nobody counted, a figure of something else, or nothing", () => {
    expect(
      visibleRatingOf("Review by Asha: 5 out of 5. Lovely cot.")
    ).toBeUndefined();
    expect(
      visibleRatingOf("Fits mattresses 15 out of 5 sizes")
    ).toBeUndefined();
    expect(visibleRatingOf("Hamilton Cot ₹12,999 Add to cart")).toBeUndefined();
    expect(
      visibleRatingOf("Holds up to 25 kg, 3 height levels")
    ).toBeUndefined();
  });
});

const row = (
  title: string,
  link: string,
  rating?: number,
  reviews?: number
) => ({
  title,
  link,
  rating,
  reviews,
});

describe("a rating per product row, never the store's on every row (F70)", () => {
  it("takes the store's one rating off every row that carries it", () => {
    const rows = ratingsPerRow([
      row("Sound One", "https://www.shop.example/p/one", 4.7, 19_542),
      row("Sound Two", "https://shop.example/p/two", 4.7, 19_542),
      row("Sound Three", "https://shop.example/p/three", 4.4, 312),
      row("Other Store Pick", "https://other.example/p", 4.7, 19_542),
    ]);
    expect(rows.map(({ rating, reviews }) => [rating, reviews])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      [4.4, 312],
      // Another store's figure is its own row's, whatever it equals.
      [4.7, 19_542],
    ]);
  });

  it("keeps the same stars without a count, and one product read twice", () => {
    const rows = ratingsPerRow([
      row("Cot A", "https://cots.example/a", 4.5),
      row("Cot B", "https://cots.example/b", 4.5),
      row("Cot A", "https://cots.example/a?variant=2", 4.6, 88),
      row("cot a", "https://cots.example/a", 4.6, 88),
    ]);
    expect(rows.map(({ rating }) => rating)).toEqual([4.5, 4.5, 4.6, 4.6]);
  });
});
