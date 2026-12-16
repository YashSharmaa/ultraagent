import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import { createDoordashFoodLinkPort } from "./port";

/**
 * DoorDash in the US and Australia. DoorDash's own MCP server is a private beta for corporate ordering, closed to consumer products (read 2026-11-14), so the person's own account goes through the browser (`core/bookings/food-sites`) and this face opens DoorDash on their phone.
 */
export function doordashFoodLinkDefinition(): OnDemandAdapterDefinition<"food"> {
  return defineOnDemandAdapter({
    family: "doordash-link",
    vertical: "food",
    route: "link",
    requiredEnv: [],
    create: createDoordashFoodLinkPort,
    handling: {
      adapterId: "doordash-food-link",
      vendor: {
        kind: "third-party",
        name: "DoorDash",
        legalEntity: "DoorDash, Inc.",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent from here. A link carries what it names to DoorDash when the person taps it.",
      },
      atRest: {
        geo: "NONE",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent, so nothing is stored by the vendor through us.",
      },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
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
          note: "Nothing leaves from here. A link carries what it names to DoorDash when the person taps it.",
        },
      ],
      policyGated: {
        allowedCountries: ["US", "AU"],
        source: "Where DoorDash delivers food, by its own site",
      },
      features: {},
      evidence: [
        {
          claim:
            "DoorDash MCP is a private beta for corporate ordering and is not available for consumer-facing products; DoorDash's public APIs (Drive, Marketplace) are for merchants",
          url: "https://www.mindstudio.ai/blog/doordash-ai-agent-ordering-mcp",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "DoorDash opened agentic ordering to offices and corporate customers by waitlist (30 September 2026)",
          url: "https://www.digitalcommerce360.com/2026/10/01/doordash-expands-access-to-agentic-ordering-for-offices-corporate-customers/",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
}
