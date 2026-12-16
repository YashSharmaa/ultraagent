/**
 * Hands on the ticket sellers' made-up replicas (field round 2, C2): a fresh replica per browser,
 * and the press made only where the commit gate's binding (`pressMatchesYes`) holds, so a test
 * counts every press that would have paid or cancelled on a real site. Made-up shows and sites.
 */
import type { Ctl } from "@core/ports/common";
import { pressMatchesYes } from "@core/tickets/desk";
import type { TicketHands, TicketShow } from "@core/tickets/desk";
import type { TicketSiteProfile } from "@core/tickets/sites/profile";
import { ticketReplica } from "./ticket-replica";
import type { ReplicaFault, ReplicaShow } from "./ticket-replica";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const general = new Set(["eventbrite", "moshtix", "oztix", "ticketek"]);

function replicaShow(profile: TicketSiteProfile): ReplicaShow {
  const inr = profile.currency === "INR";
  return {
    title: general.has(profile.id) ? "Sample Comedy Night" : "Sample Film",
    venue: "Sample Hall",
    at: "2026-12-05T19:30",
    rowPrices: inr
      ? [25000, 35000, 45000, 45000, 45000, 60000]
      : [1250, 1550, 1750, 1750, 1750, 2200],
    rows: 8,
    seatsPerRow: 12,
    sold: ["F6", "F7", "E6", "E7"],
    feeEach: inr ? 3500 : 219,
    general: general.has(profile.id),
  };
}

/** Hands on a fresh replica per browser, the press made only where the gate's binding holds. */
export function replicaHands(profile: TicketSiteProfile) {
  const show = replicaShow(profile);
  const state = {
    faults: new Array<ReplicaFault>(),
    opened: new Array<ReturnType<typeof ticketReplica>>(),
    refused: 0,
  };
  const hands: TicketHands = {
    open: () => {
      const replica = ticketReplica(profile, show, state.faults);
      state.opened.push(replica);
      return Promise.resolve({
        port: replica.port,
        sessionId: `t${String(state.opened.length)}`,
        close: () => Promise.resolve(),
      });
    },
    mayShare: () => true,
    mayGo: (address) =>
      Promise.resolve(
        address.startsWith(`https://${profile.id}.tickets.example`)
      ),
    press: (sessionId, press, bound) => {
      if (!pressMatchesYes(press, bound, profile.currency)) {
        state.refused += 1;
        return Promise.reject(new Error("the gate said no"));
      }
      const replica = state.opened.at(-1);
      if (!replica) return Promise.reject(new Error("no browser"));
      return replica.port.act(sessionId, press.action, ctl);
    },
  };
  const commits = () => state.opened.flatMap((replica) => replica.commits);
  const page = `https://${profile.id}.tickets.example/event`;
  const ticketShow: TicketShow = {
    seller: profile.seller,
    page,
    title: show.title,
    venueName: show.venue,
    at: show.at,
    count: 2,
    timeZone: profile.currency === "INR" ? "Asia/Kolkata" : "America/New_York",
    rule: show.general
      ? undefined
      : profile.currency === "INR"
        ? "two together, middle, under ₹500"
        : "two together, middle, under $20",
  };
  return { hands, state, commits, show: ticketShow };
}
