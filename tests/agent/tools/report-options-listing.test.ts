/**
 * W20: when a flight site shows only its error page, the worker still hands back a card, from the
 * fares its own search listed. `report_options` takes a search's evidence_id for kind flight: each
 * option is held to one listing of that search (its name and price beside each other there), keeps
 * that listing's link, and is carried as that site showed it, never as checked on the site. An
 * option no listing shows is dropped. Made-up fares and sites.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvidenceItem } from "@core/orchestration/report";

interface World {
  readonly evidence: EvidenceItem[];
}
const world = vi.hoisted((): World => ({ evidence: [] }));

vi.mock("@db/services/tasks", () => ({
  evidenceOfTask: () => Promise.resolve([...world.evidence]),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: { readonly callId?: string },
    item: Omit<EvidenceItem, "id"> & { readonly id?: string }
  ) => {
    const id = item.id ?? `ev-${String(world.evidence.length + 1)}`;
    world.evidence.push({ ...item, id });
    return Promise.resolve(id);
  },
}));

const { keepReadOptions, viewOfKept } = await import("@agent/lib/cards/report");
const { optionsText } = await import("@core/commerce/options");
const { toolContextFor } = await import("@tests/helpers/tool-context");

const auth = {
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user" as const,
    attributes: {
      taskId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab",
      rootId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab",
      attempt: "1",
      market: "in",
      channel: "telegram",
      subjectHash: "h",
      traceId: "0".repeat(32),
      grantedTools: "web_search,report_options,finish_task",
      kind: "research",
    },
  },
  initiator: null,
};
const context = toolContextFor({ auth, callId: "call-1" });

/** A search's evidence as `web_search` writes it: what was searched, then each listing. */
const search: EvidenceItem = {
  id: "search-1",
  kind: "search",
  source: "web_search",
  text: [
    "Searched for: cheap flights Delhi to Sydney 18 December",
    "https://fares.one.example/routes/del-syd",
    "Cheap flights Delhi to Sydney | Fares One",
    "Delhi to Sydney from ₹38,706 with Southern Air, 1 stop, 18 Dec.",
    "https://two.example/flights/delhi-sydney",
    "Delhi (DEL) to Sydney (SYD) flights",
    "Harbour Airways from ₹41,250 one way, 1 stop.",
  ].join("\n"),
};

const option = (title: string, price: string) => ({
  evidence_id: "search-1",
  title,
  price_shown: price,
  currency: "INR",
});

describe("a flight card from the job's own search listings (W20)", () => {
  beforeEach(() => {
    world.evidence.length = 0;
    world.evidence.push(search);
  });

  it("keeps each fare a listing shows, with that listing's link, as its site showed it and never as checked", async () => {
    const reading = await keepReadOptions(context, {
      kind: "flight",
      heading: "DEL to SYD, Fri 18 Dec",
      options: [
        option("Southern Air", "₹38,706"),
        option("Harbour Airways", "₹41,250"),
      ],
    });
    expect(reading.outcome).toBe("kept");
    if (reading.outcome !== "kept") return;
    expect(reading.kept.offers.map((offer) => offer.link)).toEqual([
      "https://fares.one.example/routes/del-syd",
      "https://two.example/flights/delhi-sydney",
    ]);
    expect(reading.kept.offers.map((offer) => offer.where)).toEqual([
      "from one.example's search listing",
      "from two.example's search listing",
    ]);
    const view = viewOfKept(reading.kept);
    expect(view.checked).toBe(false);
    expect(optionsText(view)).toContain(
      "Southern Air · ₹38,706.00 · from one.example's search listing"
    );
  });

  it("drops a fare no listing shows, and a name with another listing's price", async () => {
    const reading = await keepReadOptions(context, {
      kind: "flight",
      heading: "DEL to SYD, Fri 18 Dec",
      options: [
        option("Southern Air", "₹38,706"),
        option("Comet Air", "₹29,999"),
        option("Southern Air", "₹41,250"),
      ],
    });
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers).toHaveLength(1);
    expect(reading.dropped.map(({ number }) => number)).toEqual([2, 3]);
  });

  it("holds a fare to its listing's own title and words, never to the search's summary answer after the last listing (KX10)", async () => {
    world.evidence.length = 0;
    world.evidence.push({
      ...search,
      // The search vendor's own summary answer follows the last listing, as `resultsAsRead` keeps it.
      text: `${search.text}\nThe cheapest is Comet Air at ₹29,999 on 18 Dec.`,
    });
    const reading = await keepReadOptions(context, {
      kind: "flight",
      heading: "DEL to SYD, Fri 18 Dec",
      options: [option("Comet Air", "₹29,999")],
    });
    expect(reading.outcome === "kept" ? reading.kept.offers.length : 0).toBe(0);
  });

  it("takes no search listing for anything but a flight, and a page's options stay checked", async () => {
    const reading = await keepReadOptions(context, {
      kind: "stay",
      heading: "Stays in Sydney",
      options: [option("Southern Air", "₹38,706")],
    });
    if (reading.outcome !== "kept") throw new Error("not kept");
    expect(reading.kept.offers).toHaveLength(0);
    world.evidence.push({
      id: "page-1",
      kind: "page",
      source: "web_fetch",
      url: "https://fares.one.example/routes/del-syd",
      text: "Southern Air ₹38,706 1 stop",
    });
    const page = await keepReadOptions(context, {
      kind: "flight",
      heading: "DEL to SYD",
      options: [
        { ...option("Southern Air", "₹38,706"), evidence_id: "page-1" },
      ],
    });
    if (page.outcome !== "kept") throw new Error("not kept");
    expect(page.kept.offers[0]?.where).toBeUndefined();
    expect(viewOfKept(page.kept).checked).toBe(true);
  });
});
