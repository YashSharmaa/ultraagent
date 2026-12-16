/**
 * The purchase follow-up ports for a market (round 2b, builder PU, decision PUX15): a parcel chain
 * that tries each courier's own API, then the aggregator, then the courier's link, and the store
 * interfaces a market allows. Only what the market's chain in `config/control-plane.ts` lists, which
 * is what `afterSale.on` in `config/settings.ts` switches on (PU-2, MKI5), available with its keys
 * and carrying the courier, is tried, so a missing key falls through to the link and never to
 * nothing. `afterSaleDoctor` names what each route still needs, keys by name only.
 */
import controlPlane from "@config/control-plane";
import { afterSale } from "@config/settings";
import { ownEntry } from "@core/control-plane/decide";
import { aftershipTrackingDefinition } from "@adapters/parcels/aftership-tracking/definition";
import { courierLinkDefinition } from "@adapters/parcels/courier-link/definition";
import { dhlTrackingDefinition } from "@adapters/parcels/dhl-tracking/definition";
import { fedexTrackingDefinition } from "@adapters/parcels/fedex-tracking/definition";
import { upsTrackingDefinition } from "@adapters/parcels/ups-tracking/definition";
import { uspsTrackingDefinition } from "@adapters/parcels/usps-tracking/definition";
import { ebayPostOrderDefinition } from "@adapters/store-orders/ebay-post-order/definition";
import { storeRows } from "@core/commerce/after-sale/matrix";
import { PortError } from "@core/ports/common";
import { actingDeps, actingMarked } from "./acting-calls";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ParcelQuery,
  ParcelReading,
  ParcelsAdapterDefinition,
} from "@core/ports/parcels";
import type {
  StoreOrdersAdapterDefinition,
  StoreOrdersPort,
} from "@core/ports/store-orders";

/** A market's chain for one of the follow-up ports, as the control plane lists it. */
function chainOf(market: string, port: "parcels" | "store-orders") {
  return ownEntry(controlPlane.markets, market)?.overrides[port] ?? [];
}

/** Every market with follow-up switches, and what each switches on. */
function marketsOn(): readonly (readonly [string, readonly string[]])[] {
  return Object.entries(afterSale.on);
}

function parcelsAdapters(): readonly ParcelsAdapterDefinition[] {
  return [
    uspsTrackingDefinition(),
    upsTrackingDefinition(),
    fedexTrackingDefinition(),
    dhlTrackingDefinition(),
    aftershipTrackingDefinition(),
    courierLinkDefinition(),
  ];
}

function storeOrdersAdapters(): readonly StoreOrdersAdapterDefinition[] {
  return [ebayPostOrderDefinition()];
}

/** An adapter's own variables and nothing else's (the env rule: compose hands each only its own). */
function depsFor(
  definition: {
    readonly requiredEnv: readonly string[];
    readonly optionalEnv: readonly string[];
  },
  deps: AdapterDeps
): AdapterDeps {
  const names = [...definition.requiredEnv, ...definition.optionalEnv];
  return {
    ...deps,
    env: Object.fromEntries(names.map((name) => [name, deps.env[name]])),
  };
}

/** The parcel chain for a market: one `track` that walks it. */
export function parcelsFor(market: string, deps: AdapterDeps) {
  const chain = chainOf(market, "parcels")
    .flatMap((id) => parcelsAdapters().filter((each) => each.id === id))
    .filter((definition) => definition.availability(deps.env).available)
    .map((definition) => ({
      id: definition.id,
      port: definition.create(depsFor(definition, deps)),
    }));
  return {
    chain: chain.map((each) => each.id),
    async track(query: ParcelQuery, ctl: Ctl): Promise<ParcelReading> {
      let last: unknown;
      /* oxlint-disable eslint/no-await-in-loop -- The chain is tried in order, one at a time. */
      for (const { port } of chain) {
        if (!port.carriers.includes(query.carrier)) continue;
        try {
          return await port.track(query, ctl);
        } catch (cause) {
          if (!(cause instanceof PortError) || !cause.retryable) throw cause;
          last = cause;
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      throw new PortError(
        "parcels.empty_chain",
        "Nothing in this market can read that parcel.",
        { cause: last }
      );
    },
  };
}

/** The store interfaces a market may use, built with their keys. */
export function storeOrdersFor(
  market: string,
  deps: AdapterDeps
): readonly StoreOrdersPort[] {
  const chain = chainOf(market, "store-orders");
  return (
    storeOrdersAdapters()
      .filter((definition) => chain.includes(definition.id))
      .filter((definition) => definition.availability(deps.env).available)
      // An order's cancel, return or refund whose answer was lost may have gone through (ONP9).
      .map((definition) =>
        actingMarked(
          "store-orders",
          definition.create(actingDeps(depsFor(definition, deps)))
        )
      )
  );
}

/** Every variable a follow-up adapter declares, by name, for the composition to read. */
export function afterSaleEnvNames(): readonly string[] {
  const names = new Set<string>();
  for (const definition of [...parcelsAdapters(), ...storeOrdersAdapters()]) {
    for (const name of definition.requiredEnv) names.add(name);
    for (const name of definition.optionalEnv) names.add(name);
  }
  return [...names];
}

/** What each follow-up route still needs, by name only: keys, switches, counsel, agreements. */
export function afterSaleDoctor(env: AdapterDeps["env"]) {
  const adapters = [...parcelsAdapters(), ...storeOrdersAdapters()].map(
    (definition) => {
      const availability = definition.availability(env);
      const onIn = marketsOn()
        .filter(([, on]) => on.includes(definition.id))
        .map(([market]) => market);
      return {
        adapter: definition.id,
        missingEnv: availability.available ? [] : availability.missingEnv,
        onIn,
        needs: [
          ...(availability.available
            ? []
            : [`set ${availability.missingEnv.join(", ")}`]),
          ...(onIn.length === 0
            ? ["switch it on per market in afterSale.on, config/settings.ts"]
            : []),
        ],
      };
    }
  );
  const stores = storeRows().map((row) => ({
    store: row.store,
    browserOnIn: Object.entries(afterSale.browserStores)
      .filter(([, listed]) => listed.some((store) => store === row.store))
      .map(([market]) => market),
    needs: row.switchOn,
  }));
  return { adapters, stores };
}
