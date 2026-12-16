/**
 * Drives one adapter of a round 2b chain with a typed call per port, for the verifier's tests
 * (decisions MKV3 and MKV4): each call's answer or error as text, and whether the adapter can
 * write anything (book, order, ride, cancel) as built. Made-up places and people only.
 */
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { AdapterDeps, Ctl } from "@core/ports/common";

const at = "2026-12-03T19:00";
const to = {
  address: "1 Sample Street",
  point: { latitude: 30.27, longitude: -97.74 },
};

/** An answer or an error, with its causes, as one text. */
async function textOf(work: () => Promise<object | null>): Promise<string> {
  try {
    return JSON.stringify(await work());
  } catch (error) {
    if (!(error instanceof Error)) return String(error);
    const cause = error.cause instanceof Error ? error.cause.message : "";
    return [error.name, error.message, error.stack ?? "", cause].join("\n");
  }
}

export interface Probed {
  /** What each call answered or threw, as text. */
  readonly texts: readonly string[];
  /** Whether it can book, order, request, cancel or charge as built. */
  readonly writes: boolean;
  readonly calls: number;
}

/** Builds the adapter on `deps` and makes its reads, and a store's writes with `grant`. */
export async function probeAdapter(
  definition: AnyAdapterDefinition,
  deps: AdapterDeps,
  ctl: Ctl,
  grant: string
): Promise<Probed> {
  const works: (() => Promise<object | null>)[] = [];
  let writes = false;
  switch (definition.port) {
    case "reservations": {
      const port = definition.create(deps);
      writes =
        port.books ||
        port.partner?.can.book === true ||
        port.partner?.can.change === true ||
        port.partner?.can.cancel === true;
      works.push(() =>
        port.search({ name: "Sample Bistro", partySize: 2, at }, ctl)
      );
      const partner = port.partner;
      if (partner) {
        works.push(() =>
          partner.availability(
            {
              venueId: "v1",
              at,
              partySize: 2,
              windowMinutes: 60,
              timeZone: "America/Chicago",
            },
            ctl
          )
        );
      }
      break;
    }
    case "tickets": {
      const port = definition.create(deps);
      writes = port.books;
      works.push(() =>
        port.search({ keyword: "jazz", city: "Austin", maxResults: 5 }, ctl)
      );
      break;
    }
    case "rides": {
      const port = definition.create(deps);
      writes = port.books;
      works.push(() => port.search({ to }, ctl));
      break;
    }
    case "food":
    case "groceries":
    case "ride-orders": {
      const port = definition.create(deps);
      writes = port.can.place || port.can.cancel;
      works.push(() =>
        port.search(
          port.vertical === "grocery"
            ? { items: ["milk"], to, maxResults: 5 }
            : port.vertical === "ride"
              ? { to }
              : { text: "pizza", to, maxResults: 5 },
          ctl
        )
      );
      break;
    }
    case "appointments": {
      const port = definition.create(deps);
      writes = port.books || port.partner !== undefined;
      works.push(() =>
        port.search(
          {
            category: "beauty",
            service: "haircut",
            window: { from: "2026-12-03T09:00", to: "2026-12-03T17:00" },
            forWhom: { relation: "self", count: 1 },
            maxResults: 5,
          },
          ctl
        )
      );
      const partner = port.partner;
      if (partner) {
        works.push(() =>
          partner.availability(
            {
              locationId: "L1",
              from: "2026-12-03T09:00",
              to: "2026-12-03T17:00",
            },
            ctl
          )
        );
      }
      break;
    }
    case "parcels": {
      const port = definition.create(deps);
      works.push(() =>
        port.track(
          { carrier: "ups", trackingNumber: "1Z999AA10123456784" },
          ctl
        )
      );
      break;
    }
    case "store-orders": {
      const port = definition.create(deps);
      writes = port.abilities.cancel || port.abilities.startReturn;
      const order = {
        orderId: "12-34567-89012",
        itemId: "item-1",
        transactionId: "tx-1",
      };
      const access = { accessToken: grant };
      works.push(
        () =>
          port.cancel(
            { access, order, reason: "No longer needed", idempotencyKey: "k1" },
            ctl
          ),
        () =>
          port.startReturn(
            {
              access,
              order,
              reason: "No longer needed",
              quantity: 1,
              idempotencyKey: "k2",
            },
            ctl
          )
      );
      break;
    }
    default:
      break;
  }
  const texts: string[] = [];
  for (const work of works) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One call at a time, as a desk makes them.
    texts.push(await textOf(work));
  }
  return { texts, writes, calls: works.length };
}
