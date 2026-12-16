import { noFreeProbe, PortError, withProbe } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { defineGroceryAdapter } from "@core/ports/booking/groceries";
import type { GroceryAdapterDefinition } from "@core/ports/booking/groceries";
import type { DataHandlingInput } from "@core/control-plane/types";
import { createSwiggyInstamartPort, instamartLinkPort } from "./port";

/** Until the connector hands over the person's own Swiggy token (GR-5), there is none. */
const noToken = (_ctl: Ctl): Promise<string> =>
  Promise.reject(
    new PortError("on_demand.signed_out", "They have not connected Swiggy.", {
      retryable: false,
    })
  );

function handling(
  adapterId: string,
  sends: boolean
): Omit<DataHandlingInput, "port"> {
  const note = sends
    ? "What an order needs (their saved address id, the items, the payment choice) goes to Swiggy after their yes, as them; Swiggy says its builder platform keeps data in India."
    : "Nothing is sent from here. The person's own phone opens the link.";
  return {
    adapterId,
    vendor: {
      kind: "third-party",
      name: "Swiggy Instamart",
      legalEntity: "Swiggy Limited",
      parentJurisdiction: "IN",
    },
    processing: {
      geo: sends ? "APAC" : "UNKNOWN",
      scope: sends ? "bloc" : "global",
      enforcement: "none",
      note,
    },
    atRest: {
      geo: sends ? "APAC" : "UNKNOWN",
      scope: sends ? "bloc" : "global",
      enforcement: "none",
      note,
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: { usesContentByDefault: "unknown", disabledBy: "not-applicable" },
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
        note: "The person chose Instamart and signed in to it themselves; an order goes only after their yes on the exact total.",
      },
    ],
    policyGated: {
      allowedCountries: ["IN"],
      source:
        "Swiggy's builder docs: India-only user base, no cross-border data flow",
    },
    features: {},
    evidence: [
      {
        claim:
          "Instamart MCP server at mcp.swiggy.com/im: 16 tools from get_addresses to checkout and track_order; OAuth 2.1 with PKCE; India only, no cross-border data flow; production access by application",
        url: "https://mcp.swiggy.com/builders/docs/start/what-is-swiggy-mcp/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "checkout takes addressId and paymentMethod (UPI, Cash/COD, SwiggyPay); no idempotency key; confirmDuplicate only after the user confirms",
        url: "https://mcp.swiggy.com/builders/docs/reference/instamart/checkout/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "update_cart replaces the whole cart; get_cart returns billBreakdown.lineItems and toPay",
        url: "https://mcp.swiggy.com/builders/docs/reference/instamart/get_cart/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-14",
  };
}

/**
 * Swiggy Instamart, India's quick commerce, through Swiggy's own MCP server with the person's own
 * Swiggy sign-in (decision GRQ10). Off until Swiggy admits our client to production
 * (`SWIGGY_MCP_CLIENT_ID`, from the Builders Club) and the connector holds their token (GR-5).
 */
export function swiggyInstamartDefinition(
  token: (ctl: Ctl) => Promise<string> = noToken
): GroceryAdapterDefinition {
  return withProbe(
    defineGroceryAdapter({
      route: "partner",
      requiredEnv: ["SWIGGY_MCP_CLIENT_ID"],
      create: (deps: AdapterDeps) =>
        createSwiggyInstamartPort({ ...deps, token }),
      handling: handling("swiggy-instamart", true),
    }),
    noFreeProbe.unconfirmed
  );
}

/** Instamart's own search and orders pages, opened on their phone. Sends nothing. */
export function swiggyInstamartLinkDefinition(): GroceryAdapterDefinition {
  return defineGroceryAdapter({
    family: "swiggy-instamart",
    route: "link",
    requiredEnv: [],
    create: instamartLinkPort,
    handling: handling("swiggy-instamart-link", false),
  });
}
