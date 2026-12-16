import { noFreeProbe, PortError, withProbe } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { defineGroceryAdapter } from "@core/ports/booking/groceries";
import type { GroceryAdapterDefinition } from "@core/ports/booking/groceries";
import { OndcInbox } from "./inbox";
import { createOndcPort, registryLookup } from "./port";
import type { Contact } from "./port";

const noContact = (_ctl: Ctl): Promise<Contact> =>
  Promise.reject(
    new PortError(
      "on_demand.share_first",
      "Their name and phone have not been shared for this seller.",
      { retryable: false }
    )
  );

/**
 * ONDC as a buyer app (decision GRQ11): groceries (`ONDC:RET10`) and food (`ONDC:RET11`) from any
 * seller app on India's open network. Off until the founders register a subscriber with ONDC and
 * set its id, key id, signing key and our callback address; staging is the default network. The
 * composition is to pass its one inbox mounted on the callback route (GR-4, not built yet) and the person's shared
 * contact (GR-5); without them nothing is ordered. With no inbox passed, no seller's answer can
 * ever arrive, so availability reports the adapter unavailable (`not_built`, no variable missing)
 * even with its four keys set, and it never waits out a window to find nothing (cold audit 174).
 */
export function ondcDefinition(
  options: {
    readonly inbox?: OndcInbox | undefined;
    readonly contact?: ((ctl: Ctl) => Promise<Contact>) | undefined;
    readonly vertical?: "grocery" | "food" | undefined;
    readonly windowsMs?:
      | { readonly search: number; readonly answer: number }
      | undefined;
  } = {}
): GroceryAdapterDefinition {
  const definition = withProbe(
    defineGroceryAdapter({
      route: "partner",
      requiredEnv: [
        "ONDC_SUBSCRIBER_ID",
        "ONDC_UNIQUE_KEY_ID",
        "ONDC_SIGNING_PRIVATE_KEY",
        "ONDC_BAP_URI",
      ],
      optionalEnv: ["ONDC_GATEWAY_URL", "ONDC_REGISTRY_URL"],
      create: (deps: AdapterDeps) =>
        createOndcPort({
          ...deps,
          inbox:
            options.inbox ??
            new OndcInbox({ lookup: registryLookup(deps), now: deps.now }),
          contact: options.contact ?? noContact,
          vertical: options.vertical,
          windowsMs: options.windowsMs,
        }),
      handling: {
        adapterId: "ondc",
        vendor: {
          kind: "third-party",
          name: "ONDC network seller apps",
          legalEntity:
            "Open Network for Digital Commerce (Section 8 company); each seller app is its own controller",
          parentJurisdiction: "IN",
        },
        processing: {
          geo: "APAC",
          scope: "bloc",
          enforcement: "none",
          note: "A search's words and the drop-off's PIN code go to the gateway and seller apps; an order's name, phone and address go only to the chosen seller app after the yes. ONDC participants are Indian entities; hosting regions are each app's own.",
        },
        atRest: {
          geo: "APAC",
          scope: "bloc",
          enforcement: "none",
          note: "Each seller app keeps the order under its own terms and India's law.",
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
            note: "The person chose the seller; only a search's words go before their yes, and their contact only to that seller after it.",
          },
        ],
        policyGated: {
          allowedCountries: ["IN"],
          source: "ONDC is India's network; context country IND",
        },
        features: {},
        evidence: [
          {
            claim:
              "Requests are signed with Ed25519 over (created), (expires) and a BLAKE-512 digest, in an Authorization Signature header with keyId subscriber|ukId|ed25519",
            url: "https://github.com/ONDC-Official/developer-docs/blob/main/registry/signing-verification.md",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Participants subscribe to the staging registry with an Ed25519 signing key; lookup is versioned at /v2.0/lookup",
            url: "https://github.com/ONDC-Official/developer-docs/blob/main/registry/Onboarding%20of%20Participants.md",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-14",
      },
    }),
    noFreeProbe.signed
  );
  if (options.inbox) return definition;
  return {
    ...definition,
    availability(env) {
      const keys = definition.availability(env);
      // A missing key is named first; with every key set, the callback route is what is missing.
      return keys.available
        ? { available: false, reason: "not_built", missingEnv: [] }
        : keys;
    },
  };
}
