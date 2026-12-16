/** The deep-link builder (ODC4): https only, values encoded, a missing path value is no link. */
import { describe, expect, it } from "vitest";
import { buildDeepLink, isProviderLink } from "../deep-link";

const origin = "https://example.test";

describe("buildDeepLink", () => {
  it("fills the path and query, encoding each value", () => {
    expect(
      buildDeepLink(
        { origin, path: "/store/{id}", query: { q: "{text}", src: "agent" } },
        { id: "a b/c", text: "pad thai & rice" }
      )
    ).toBe(
      "https://example.test/store/a%20b%2Fc?q=pad+thai+%26+rice&src=agent"
    );
  });

  it("drops an empty query value and refuses a missing path value", () => {
    expect(
      buildDeepLink({ origin, path: "/search", query: { q: "{text}" } }, {})
    ).toBe("https://example.test/search");
    expect(buildDeepLink({ origin, path: "/store/{id}" }, {})).toBeNull();
  });

  it("never lets a value change the host, and refuses a custom scheme or a path in the origin", () => {
    expect(
      buildDeepLink({ origin, path: "/{id}" }, { id: "//evil.test/x" })
    ).toBe("https://example.test/%2F%2Fevil.test%2Fx");
    expect(
      buildDeepLink({ origin: "provider://open", path: "/x" }, {})
    ).toBeNull();
    expect(
      buildDeepLink({ origin: "http://example.test", path: "/x" }, {})
    ).toBeNull();
    expect(
      buildDeepLink({ origin: "https://example.test/sub", path: "/x" }, {})
    ).toBeNull();
  });

  it("checks a provider's handed-back link is its own", () => {
    expect(isProviderLink("https://m.example.test/o/1", ["example.test"])).toBe(
      true
    );
    expect(
      isProviderLink("https://example.test.evil.test/o/1", ["example.test"])
    ).toBe(false);
    expect(isProviderLink("http://example.test/o/1", ["example.test"])).toBe(
      false
    );
  });
});
