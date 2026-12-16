/**
 * Instacart's Developer Platform against a fake of its documented API (GRQ8): the list page's
 * body, the key by name only, the development host, the retailer lookup, and every failure.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { PortError } from "@core/ports/common";
import { instacartIdpDefinition } from "../definition";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

function setUp(
  env: Record<string, string>,
  answer: (url: URL, body: string) => Response
) {
  const seen: { url: URL; body: string; auth: string | null }[] = [];
  const port = instacartIdpDefinition().create({
    env,
    now: () => Date.parse("2026-11-14T00:00:00Z"),
    routeFor: () => ({ model: "unused" }),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body = await request.text();
      seen.push({ url, body, auth: request.headers.get("authorization") });
      return answer(url, body);
    },
  });
  return { port, seen };
}

const key = "test-key-not-real";

describe("GR Instacart Developer Platform", () => {
  it("makes a shopping-list page from the list, with names, counts and units only", async () => {
    const { port, seen } = setUp({ INSTACART_IDP_API_KEY: key }, () =>
      Response.json({
        products_link_url: "https://www.instacart.com/store/shopping_lists/123",
      })
    );
    const link = await port.listLink(
      {
        title: "Weekly shop",
        lines: [
          { name: "milk", quantity: 2, unit: "L" },
          { name: "bananas" },
          { name: "coffee", brand: "Roastco" },
          { name: " " },
        ],
        backLink: "https://example.invalid/back",
      },
      ctl
    );
    expect(link.url).toBe("https://www.instacart.com/store/shopping_lists/123");
    expect(link.expiresAt).toBe("2026-12-14T00:00:00.000Z");
    const [call] = seen;
    expect(call?.url.href).toBe(
      "https://connect.instacart.com/idp/v1/products/products_link"
    );
    expect(call?.auth).toBe(`Bearer ${key}`);
    expect(JSON.parse(call?.body ?? "")).toEqual({
      title: "Weekly shop",
      link_type: "shopping_list",
      expires_in: 30,
      line_items: [
        {
          name: "milk",
          display_text: "milk",
          line_item_measurements: [{ quantity: 2, unit: "L" }],
        },
        { name: "bananas", display_text: "bananas" },
        {
          name: "coffee",
          display_text: "coffee",
          filters: { brand_filters: ["Roastco"] },
        },
      ],
      landing_page_configuration: {
        partner_linkback_url: "https://example.invalid/back",
      },
    });
  });

  it("uses the development host with a development key", async () => {
    const { port, seen } = setUp(
      { INSTACART_IDP_API_KEY: key, INSTACART_IDP_ENV: "development" },
      () =>
        Response.json({
          products_link_url: "https://customers.dev.instacart.tools/x",
        })
    );
    // A development page is on Instacart's own development host, not instacart.com, so it is refused.
    await expect(
      port.listLink({ title: "t", lines: [{ name: "milk" }] }, ctl)
    ).rejects.toBeInstanceOf(PortError);
    expect(seen[0]?.url.host).toBe("connect.dev.instacart.tools");
  });

  it("refuses a link off Instacart's hosts, a rejected key, and an empty list", async () => {
    const offHost = setUp({ INSTACART_IDP_API_KEY: key }, () =>
      Response.json({ products_link_url: "https://evil.example/x" })
    );
    await expect(
      offHost.port.listLink({ title: "t", lines: [{ name: "milk" }] }, ctl)
    ).rejects.toMatchObject({ code: "on_demand.shape" });
    const denied = setUp(
      { INSTACART_IDP_API_KEY: key },
      () => new Response(null, { status: 401 })
    );
    await expect(
      denied.port.listLink({ title: "t", lines: [{ name: "milk" }] }, ctl)
    ).rejects.toMatchObject({
      code: "on_demand.auth",
      retryable: false,
    });
    const busy = setUp(
      { INSTACART_IDP_API_KEY: key },
      () => new Response(null, { status: 429 })
    );
    await expect(
      busy.port.listLink({ title: "t", lines: [{ name: "milk" }] }, ctl)
    ).rejects.toMatchObject({ retryable: true });
    await expect(
      denied.port.listLink({ title: "t", lines: [] }, ctl)
    ).rejects.toMatchObject({ refusal: "not_allowed" });
    const none = setUp({}, () => new Response(null, { status: 500 }));
    await expect(
      none.port.listLink({ title: "t", lines: [{ name: "milk" }] }, ctl)
    ).rejects.toMatchObject({ code: "on_demand.unconfigured" });
    expect(none.seen).toHaveLength(0);
  });

  it("sends nothing of the person: no retailer search, so no postal code (cold audit 18)", async () => {
    const { port, seen } = setUp({ INSTACART_IDP_API_KEY: key }, () =>
      Response.json({ retailers: [] })
    );
    expect(port.can.search).toBe(false);
    await port
      .search(
        {
          items: ["milk"],
          to: { address: "1 Sample St, Springfield, IL 62701" },
          maxResults: 5,
        },
        ctl
      )
      .catch(() => undefined);
    expect(seen).toHaveLength(0);
  });

  it("opens Instacart search as its link, and does not order", async () => {
    const { port } = setUp(
      { INSTACART_IDP_API_KEY: key },
      () => new Response(null, { status: 500 })
    );
    expect(port.link({ kind: "search", text: "oat milk" })).toBe(
      "https://www.instacart.com/store/s?k=oat+milk"
    );
    expect(port.can.place).toBe(false);
    await expect(
      port.slots({ storeId: "x", to: { address: "" }, days: 1 }, ctl)
    ).rejects.toMatchObject({ refusal: "not_allowed" });
  });
});
