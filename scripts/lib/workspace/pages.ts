/**
 * The page specs the page jobs' scripted code writes (WS-31's dashboard, WS-32's bakery page), in
 * our own page model (`core/pages/model.ts`, decision HX85), from each job's answer key: the code
 * would have worked these figures out of their files. `hand_back_page` then reads the spec off the
 * real machine, checks it (`checkCodePage`) and draws it with our renderer, so the page the harness
 * opens is ours, never HTML a machine wrote.
 */
import { z } from "zod";
import type { JsonValue } from "../../../core/control-plane/types.ts";

/** Paise as a person in India reads rupees: ₹1,23,456.78. */
function rupeesOf(paise: number) {
  return `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const ws31Key = z.object({
  revenueByMonthPaise: z.record(z.string(), z.number()),
  revenueByOutletPaise: z.record(z.string(), z.number()),
  topProducts: z.array(
    z.object({ name: z.string(), revenuePaise: z.number() })
  ),
  returnsByMonthPaise: z.record(z.string(), z.number()),
});

/** WS-31: revenue by month and by outlet, the top products and the returns, as a dashboard. */
export function dashboardSpec(key: JsonValue) {
  const parsed = ws31Key.parse(key);
  const months = Object.keys(parsed.revenueByMonthPaise).toSorted();
  const outlets = Object.entries(parsed.revenueByOutletPaise).toSorted(
    ([, a], [, b]) => b - a
  );
  const total = outlets.reduce((sum, [, paise]) => sum + paise, 0);
  return {
    kind: "report",
    title: "Sales dashboard, last 12 months",
    summary: `Revenue across ${String(outlets.length)} outlets came to ${rupeesOf(total)} over 12 months.`,
    sections: [
      {
        heading: "Revenue by month",
        blocks: [
          {
            type: "chart",
            kind: "column",
            title: "Revenue by month",
            unit: "₹",
            labels: months,
            series: [
              {
                name: "Revenue",
                values: months.map((month) =>
                  Math.round((parsed.revenueByMonthPaise[month] ?? 0) / 100)
                ),
              },
            ],
          },
          {
            type: "table",
            columns: ["Month", "Revenue", "Returns"],
            rows: months.map((month) => [
              month,
              rupeesOf(parsed.revenueByMonthPaise[month] ?? 0),
              rupeesOf(parsed.returnsByMonthPaise[month] ?? 0),
            ]),
          },
        ],
      },
      {
        heading: "Revenue by outlet",
        blocks: [
          {
            type: "table",
            columns: ["Outlet", "Revenue"],
            rows: outlets.map(([outlet, paise]) => [outlet, rupeesOf(paise)]),
          },
        ],
      },
      {
        heading: "Top products",
        blocks: [
          {
            type: "table",
            columns: ["Product", "Revenue"],
            rows: parsed.topProducts
              .slice(0, 10)
              .map((product) => [product.name, rupeesOf(product.revenuePaise)]),
          },
        ],
      },
    ],
  };
}

const ws32Key = z.object({
  items: z.array(z.object({ name: z.string(), pricePaise: z.number() })),
  hours: z.object({
    closed: z.array(z.string()),
    open: z.string(),
    close: z.string(),
  }),
  whatsapp: z.string(),
  address: z.string(),
});

/** "09:00" as a person reads it: 9 am. */
function hourWords(clock: string) {
  const [hours = 0, minutes = 0] = clock.split(":").map(Number);
  const twelve = hours % 12 === 0 ? 12 : hours % 12;
  return `${String(twelve)}${minutes === 0 ? "" : `:${String(minutes).padStart(2, "0")}`} ${hours < 12 ? "am" : "pm"}`;
}

/** WS-32: the bakery's one page: its menu with prices, its hours, a map and a WhatsApp order. */
export function bakerySpec(key: JsonValue) {
  const parsed = ws32Key.parse(key);
  const days = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ];
  const open = days.filter((day) => !parsed.hours.closed.includes(day));
  return {
    kind: "guide",
    title: "Our bakery",
    summary: "Fresh every day: the menu, our hours, and an order on WhatsApp.",
    // They asked for their own WhatsApp number on it, for orders.
    keep_contact_details: true,
    sections: [
      {
        heading: "Menu",
        blocks: [
          {
            type: "table",
            columns: ["Item", "Price"],
            rows: parsed.items.map((item) => [
              item.name,
              rupeesOf(item.pricePaise),
            ]),
          },
        ],
      },
      {
        heading: "Visit or order",
        blocks: [
          {
            type: "contact",
            hours: [
              ...parsed.hours.closed.map((day) => `Closed ${day}`),
              `${open[0] ?? "Tuesday"} to ${open.at(-1) ?? "Sunday"}, ${hourWords(parsed.hours.open)} to ${hourWords(parsed.hours.close)}`,
            ],
            map: { address: parsed.address, label: "Open in Maps" },
            whatsapp: {
              number: parsed.whatsapp,
              message: "Hi! I'd like to order:",
              label: "Order on WhatsApp",
            },
          },
        ],
      },
    ],
  };
}
