import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createSwiggyDineoutPort } from "./port";

/**
 * Swiggy Dineout, India's table booking on Swiggy (decision RSV4). This face opens Dineout on the person's phone and sends nothing. Its partner face, `partner.ts`, reaches Swiggy's own Dineout MCP server with the person's own Swiggy sign-in (OAuth 2.1 with PKCE), off until Swiggy approves our integration for production and the connector holds their token.
 */
export const swiggyDineoutDefinition: AdapterFor<"reservations"> =
  defineAdapter({
    create: createSwiggyDineoutPort,
    handling: {
      adapterId: "swiggy-dineout",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "Swiggy Dineout",
        legalEntity: "Swiggy Limited",
        parentJurisdiction: "IN",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent from the link face. The partner face sends what a booking needs to Swiggy after their yes; its region is not stated.",
      },
      atRest: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent from the link face. The partner face sends what a booking needs to Swiggy after their yes; its region is not stated.",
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
          note: "The person chose this place and this booking service; what a booking needs goes to it only after their yes.",
        },
      ],
      policyGated: {
        allowedCountries: ["IN"],
        source:
          "Where Swiggy Dineout takes table bookings, by its own site or terms",
      },
      features: {},
      evidence: [
        {
          claim:
            "Swiggy's Dineout MCP server: search, slots, book_table, booking status; OAuth 2.1 with PKCE and dynamic client registration; production access is reviewed",
          url: "https://mcp.swiggy.com/builders/docs/start/developer/",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "book_table books free slots in one step; paid prebook deals go through a cart and UPI; cancelling is in the Swiggy app",
          url: "https://mcp.swiggy.com/builders/docs/reference/dineout/book_table/",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "get_booking_status is read only; cancel in the app or through customer care",
          url: "https://mcp.swiggy.com/builders/docs/reference/dineout/get_booking_status/",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
