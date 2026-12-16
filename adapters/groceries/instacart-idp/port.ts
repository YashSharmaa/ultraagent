/**
 * Instacart Developer Platform (decision GRQ8), from Instacart's public reference read 2026-11-14:
 * - `POST /idp/v1/products/products_link` makes a shopping-list page from names, quantities and
 *   units; the person picks a store, reviews and checks out on Instacart, in their own account;
 * - `GET /idp/v1/retailers?postal_code&country_code` lists retailers near a code; not called, since
 *   a postal code is the person's (cold audit 18).
 * Bearer API key; development keys go to `connect.dev.instacart.tools`, production keys to
 * `connect.instacart.com`. Nothing of the person is sent: item names, counts and units only.
 * Ordering, tracking and cancelling are the person's own on Instacart, so those abilities are off.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isProviderLink } from "@core/ports/booking/deep-link";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort } from "@core/ports/booking/groceries";

const instacartHosts = ["instacart.com"] as const;
const bases = {
  production: "https://connect.instacart.com",
  development: "https://connect.dev.instacart.tools",
} as const;
const limitMs = 10_000;

const linkSchema = z.looseObject({ products_link_url: z.string() });
export function createInstacartIdpPort(deps: AdapterDeps): GroceryPort {
  const base =
    deps.env.INSTACART_IDP_ENV === "development"
      ? bases.development
      : bases.production;
  const links = createGroceryLinkPort({
    provider: "instacart-idp",
    supplier: "Instacart",
    hosts: instacartHosts,
    templates: {
      search: {
        origin: "https://www.instacart.com",
        path: "/store/s",
        query: { k: "{text}" },
      },
      orders: {
        origin: "https://www.instacart.com",
        path: "/store/account/orders",
      },
    },
  });

  async function call<TSchema extends z.ZodType>(
    path: string,
    init: RequestInit,
    schema: TSchema,
    ctl: Ctl
  ): Promise<z.infer<TSchema>> {
    const key = deps.env.INSTACART_IDP_API_KEY?.trim();
    if (!key)
      throw new PortError(
        "on_demand.unconfigured",
        "No Instacart key is set.",
        { retryable: false }
      );
    const response = await deps
      .fetch(`${base}${path}`, {
        ...init,
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
        },
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "on_demand.unreachable",
          "Instacart did not answer.",
          { retryable: true, cause }
        );
      });
    ctl.account?.({ kind: "search", calls: 1, state: "finished" });
    if (response.status === 401 || response.status === 403) {
      throw new PortError("on_demand.auth", "Instacart refused our key.", {
        retryable: false,
      });
    }
    if (!response.ok) {
      throw new PortError(
        "on_demand.status",
        `Instacart answered ${String(response.status)}.`,
        {
          retryable: response.status === 429 || response.status >= 500,
        }
      );
    }
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success)
      throw new PortError(
        "on_demand.shape",
        "Instacart's answer did not parse.",
        { retryable: false }
      );
    return parsed.data;
  }

  return {
    ...links,
    route: "partner",
    // No retailer search: it would send the person's postal code, and the header says nothing of
    // theirs is sent (cold audit 18). The desk offers Instacart's own link instead.
    groceryCan: { ...links.groceryCan, listLink: true },
    async listLink(list, ctl) {
      const lines = list.lines.filter((line) => line.name.trim());
      if (lines.length === 0)
        throw new OrderRefusedError(
          "not_allowed",
          "An empty list makes no page."
        );
      const body = {
        title: list.title.slice(0, 100),
        link_type: "shopping_list",
        expires_in: 30,
        line_items: lines.map((line) => ({
          name: line.name.trim(),
          display_text: line.name.trim(),
          line_item_measurements:
            line.quantity === undefined
              ? undefined
              : [{ quantity: line.quantity, unit: line.unit ?? "each" }],
          filters: line.brand ? { brand_filters: [line.brand] } : undefined,
        })),
        landing_page_configuration: list.backLink
          ? { partner_linkback_url: list.backLink }
          : undefined,
      };
      const made = await call(
        "/idp/v1/products/products_link",
        { method: "POST", body: JSON.stringify(body) },
        linkSchema,
        ctl
      );
      if (!isProviderLink(made.products_link_url, instacartHosts)) {
        throw new PortError(
          "on_demand.shape",
          "Instacart's link was not an Instacart page.",
          { retryable: false }
        );
      }
      const expiresAt = new Date(deps.now() + 30 * 86_400_000).toISOString();
      return { url: made.products_link_url, expiresAt };
    },
  };
}
