/**
 * Food, grocery and ride providers, reached through the gate (field round 2, C1; decision ORT4).
 * The order desk drives an order through its whole life (quote, place, track, cancel, issue), so
 * it needs every provider the market's chain for that vertical lists now, not only the first. Each
 * comes from the chain as it stands on this call, and every call is decided again on its own,
 * pinned to that adapter, so a kill reaches a desk already holding the port. A link (`link`)
 * builds an address and sends nothing, so it is not a call. An empty chain is an empty list.
 */
import { onDemandPortOf } from "@core/ports/booking/on-demand";
import type {
  OnDemandPort,
  OnDemandVertical,
} from "@core/ports/booking/on-demand";
import { isRidePort } from "@core/ports/booking/rides";
import type { RidePort } from "@core/ports/booking/rides";
import { EmptyChainError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { PortGate } from "../gate";

type OnDemandPortId = (typeof onDemandPortOf)[OnDemandVertical];

/** One provider, each call decided again and pinned to it. */
function pinnedProvider(
  gate: PortGate,
  port: OnDemandPortId,
  adapter: string,
  provider: OnDemandPort
): OnDemandPort {
  const on = <T>(ctl: Ctl, work: () => Promise<T>) =>
    gate.pinned(port, adapter, {}, ctl, work);
  const readBack = provider.readBack?.bind(provider);
  const base: OnDemandPort = {
    provider: provider.provider,
    supplier: provider.supplier,
    vertical: provider.vertical,
    route: provider.route,
    can: provider.can,
    search: (query, ctl) => on(ctl, () => provider.search(query, ctl)),
    menu: (storeId, ctl) => on(ctl, () => provider.menu(storeId, ctl)),
    quote: (cart, ctl) => on(ctl, () => provider.quote(cart, ctl)),
    place: (request, ctl) => on(ctl, () => provider.place(request, ctl)),
    track: (orderId, ctl) => on(ctl, () => provider.track(orderId, ctl)),
    cancelQuote: (orderId, ctl) =>
      on(ctl, () => provider.cancelQuote(orderId, ctl)),
    cancel: (orderId, key, ctl) =>
      on(ctl, () => provider.cancel(orderId, key, ctl)),
    reportIssue: (report, ctl) =>
      on(ctl, () => provider.reportIssue(report, ctl)),
    readBack: readBack
      ? (quote, ctl) => on(ctl, () => readBack(quote, ctl))
      : undefined,
    link: (target) => provider.link(target),
  };
  if (!isRidePort(provider)) return base;
  const ride: RidePort = {
    ...base,
    vertical: "ride",
    options: (query, ctl) => on(ctl, () => provider.options(query, ctl)),
    request: (request, ctl) => on(ctl, () => provider.request(request, ctl)),
    status: (orderId, ctl) => on(ctl, () => provider.status(orderId, ctl)),
    listsRecent: provider.listsRecent,
    recent: (ctl) => on(ctl, () => provider.recent(ctl)),
  };
  return ride;
}

export function gatedOnDemandPorts(gate: PortGate) {
  return {
    /** The providers for this vertical the market may use now, best first (ODC-1, ORT4). */
    async onDemand(
      vertical: OnDemandVertical,
      ctl: Ctl
    ): Promise<readonly OnDemandPort[]> {
      const port = onDemandPortOf[vertical];
      try {
        const seats = await gate.seats(port, {}, ctl);
        return seats.map((seat) =>
          pinnedProvider(gate, port, seat.adapter, seat.port())
        );
      } catch (cause) {
        if (cause instanceof EmptyChainError) return [];
        throw cause;
      }
    },
  };
}
