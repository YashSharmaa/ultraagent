import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineGroceryAdapter } from "@core/ports/booking/groceries";
import type { GroceryAdapterDefinition } from "@core/ports/booking/groceries";
import { createInstacartIdpPort } from "./port";

/**
 * Instacart's Developer Platform (US and Canada, decision GRQ8): a shopping-list page made from the
 * person's list, which they check out on Instacart in their own account. Off until the founders
 * sign up for a Developer Platform key (`INSTACART_IDP_API_KEY`); a development key works with
 * `INSTACART_IDP_ENV=development`. Only item names, counts and units are sent.
 */
export function instacartIdpDefinition(): GroceryAdapterDefinition {
  return withProbe(
    defineGroceryAdapter({
      route: "partner",
      requiredEnv: ["INSTACART_IDP_API_KEY"],
      optionalEnv: ["INSTACART_IDP_ENV"],
      create: createInstacartIdpPort,
      handling: {
        adapterId: "instacart-idp",
        vendor: {
          kind: "third-party",
          name: "Instacart",
          legalEntity: "Maplebear Inc.",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "US",
          scope: "country",
          enforcement: "none",
          note: "A list's item names, counts and units go to Instacart's API in the US; nothing that names the person.",
        },
        atRest: {
          geo: "US",
          scope: "country",
          enforcement: "none",
          note: "Instacart keeps the list page until it expires (30 days as we ask).",
        },
        metadata: { geo: "US", scope: "country", enforcement: "none" },
        tlsTermination: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
        },
        humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
        training: {
          usesContentByDefault: "unknown",
          disabledBy: "not-applicable",
        },
        retention: {
          defaultContentDays: 30,
          zdr: { available: false, activeForUs: false, carveOuts: [] },
          metadataDays: "unknown",
        },
        dpa: { url: null, signed: false, transferMechanisms: [] },
        subProcessors: {
          listUrl: null,
          noticeDays: null,
          lastReviewed: "2026-11-14",
        },
        namedExceptions: [
          {
            id: "chosen-seller",
            covers: ["processing", "atRest", "metadata", "training"],
            note: "The person chose to shop on Instacart; only the list they asked for goes, and they check out there themselves.",
          },
        ],
        policyGated: {
          allowedCountries: ["US", "CA"],
          source:
            "Instacart's retailer lookup takes US and Canadian postal codes",
        },
        features: {},
        evidence: [
          {
            claim:
              "POST /idp/v1/products/products_link makes a shopping-list page from line items; Bearer API key; development and production hosts",
            url: "https://docs.instacart.com/developer_platform_api/api/products/create_shopping_list_page",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "GET /idp/v1/retailers lists retailers near a US or Canadian postal code",
            url: "https://docs.instacart.com/developer_platform_api/api/retailers/get_nearby_retailers",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-14",
      },
    }),
    noFreeProbe.unconfirmed
  );
}
