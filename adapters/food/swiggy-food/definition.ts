import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import { createSwiggyFoodPort } from "./port";

/**
 * Swiggy Food, India's food delivery, through Swiggy's own Food MCP server with the person's own
 * Swiggy sign-in (decision FDL2): search, menus, a priced cart, a place after their yes, and
 * tracking. Off until Swiggy's Builders Club approves our integration for production and its
 * registered client id is set; the person's token comes from the connector, never the environment.
 */
export function swiggyFoodDefinition(): OnDemandAdapterDefinition<"food"> {
  return withProbe(
    defineOnDemandAdapter({
      vertical: "food",
      route: "partner",
      requiredEnv: ["SWIGGY_MCP_CLIENT_ID"],
      create: createSwiggyFoodPort,
      handling: {
        adapterId: "swiggy-food",
        vendor: {
          kind: "third-party",
          name: "Swiggy",
          legalEntity: "Swiggy Limited",
          parentJurisdiction: "IN",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "The cart, the saved address's id and the order go to Swiggy after their yes; Swiggy does not state its processing region for MCP calls.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "Swiggy keeps the order on the person's own Swiggy account under Swiggy's terms.",
        },
        metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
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
          defaultContentDays: "unknown",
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
            note: "The person chose Swiggy and signed in with their own account; what an order needs goes to it only after their yes.",
          },
        ],
        policyGated: {
          allowedCountries: ["IN"],
          source:
            "Swiggy delivers food in India only, by its own site and terms",
        },
        features: {},
        evidence: [
          {
            claim:
              "Swiggy's Food MCP server at mcp.swiggy.com/food: OAuth 2.1 with PKCE and dynamic client registration; localhost free, production on application with staging first",
            url: "https://mcp.swiggy.com/builders/docs/start/developer/",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Twenty Food tools: search, menu, cart, coupons, payment options, place_food_order, tracking and order details; no cancel tool",
            url: "https://mcp.swiggy.com/builders/docs/reference/food/",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "place_food_order takes a saved addressId and a payment method; UPI returns PENDING_PAYMENT until paid; cancelling is Swiggy's customer care",
            url: "https://mcp.swiggy.com/builders/docs/reference/food/place_food_order/",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Swiggy does not de-duplicate place_food_order: check whether an order went through before any retry",
            url: "https://mcp.swiggy.com/builders/docs/reference/errors/",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-12",
      },
    }),
    noFreeProbe.unconfirmed
  );
}
