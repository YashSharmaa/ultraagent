/**
 * A made-up page with one of every block, for the renderer's tests and the phone-width snapshot.
 * Every name, price and address here is invented.
 */
import { assemblePage } from "@core/pages/assemble";
import type { SeenPage } from "@core/pages/assemble";
import { pageInputSchema } from "@core/pages/model";
import type { PageCopy } from "@core/pages/render";

/** An 8x6 PNG, as the only kind of picture a page may hold. */
export const tinyPng =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAYklEQVR4nAXBoQEAIAgAQcZxCIcgk8lkM9lM/kw2M5t3soxtqOHGMa6B8QxZwQ408OAENyB4gaxkJ5p4cpKbkLxEVrELLbw4xS0oXiGr2Y023pzmNjSvkTXsQQcfznAHhjd8MZFM4RxBI54AAAAASUVORK5CYII=";

export const pageCopy: PageCopy = {
  kinds: {
    research: "Research",
    comparison: "Comparison",
    plan: "Plan",
    guide: "Guide",
    report: "Report",
  },
  checked: "Checked {{date}}",
  madeFor: "Made for {{name}}",
  contents: "On this page",
  sources: "Sources",
  pick: "What I'd pick",
  myPick: "My pick",
  photoFrom: "Photo from {{site}}",
  visit: "View on {{site}}",
  ownerPrivate: "Only you can open this page, until {{until}}.",
  share: "Share",
  shareAsk: "Make a link anyone can open until {{until}}?",
  shareAskContacts: "It keeps the contact details you asked for.",
  makeLink: "Make link",
  cancel: "Cancel",
  send: "Send",
  copy: "Copy",
  stopSharing: "Stop sharing",
  shareActive: "A share link is out.",
  copied: "Link copied.",
  failed: "That didn't work.",
  stopped: "Sharing stopped.",
  sharedNote:
    "Someone shared this page with you. It stops opening on {{until}}.",
  copyLink: "Copy link",
  // As the control plane's `hostedPages.contactLinks` names them (HX186).
  contactLinks: { map: "https://maps.google.com/", whatsapp: "https://wa.me/" },
  siteName: "Zephyr",
};

export const sampleRequest = pageInputSchema.parse({
  kind: "comparison",
  title: "Three commuter e-bikes under $2,000",
  made_for: "Asha",
  summary:
    "The Volta City is the one to get: lightest, longest range, and $150 under the others.",
  sections: [
    {
      heading: "At a glance",
      blocks: [
        {
          type: "stats",
          items: [
            { label: "Best range", value: "80 km", note: "Volta City" },
            { label: "Lowest price", value: "$1,649" },
            { label: "Lightest", value: "19.5 kg" },
          ],
        },
        {
          type: "pick",
          title: "Volta City",
          text: "Light enough to carry up stairs, and the range covers a week of commuting.",
          page_url: "https://volta.example/city",
        },
      ],
    },
    {
      heading: "Side by side",
      blocks: [
        {
          type: "comparison",
          options: [
            { name: "Volta City", page_url: "https://volta.example/city" },
            { name: "Ridgeline 2", page_url: "https://ridge.example/r2" },
            { name: "Urbo S", note: "Sold out in blue" },
          ],
          rows: [
            {
              label: "Price",
              values: ["$1,649", "$1,799", "$1,849"],
              better: "lower",
            },
            {
              label: "Range",
              values: ["80 km", "65 km", "70 km"],
              better: "higher",
            },
            { label: "Weight", values: [19.5, 23, 21.2], better: "lower" },
          ],
          pick: 0,
        },
      ],
    },
    {
      heading: "The bikes",
      blocks: [
        {
          type: "cards",
          cards: [
            {
              title: "Volta City",
              page_url: "https://volta.example/city",
              price: "$1,700",
              why: "Lightest of the three.",
              details: ["Belt drive", "Hydraulic brakes"],
              badge: "Best overall",
            },
            {
              title: "Ridgeline 2",
              page_url: "https://ridge.example/r2",
              why: "Sturdiest frame.",
            },
            { title: "Urbo S", price: "$1,849" },
          ],
        },
        {
          type: "image",
          page_url: "https://volta.example/city",
          caption: "The Volta City in grey",
        },
      ],
    },
    {
      heading: "Numbers",
      blocks: [
        {
          type: "chart",
          kind: "bar",
          title: "Range on one charge",
          unit: "km",
          labels: ["Volta City", "Ridgeline 2", "Urbo S"],
          series: [{ name: "Range", values: [80, 65, 70] }],
        },
        {
          type: "chart",
          kind: "column",
          title: "Price by quarter",
          unit: "$",
          labels: ["Q1", "Q2", "Q3", "Q4"],
          series: [
            { name: "Volta City", values: [1799, 1749, 1699, 1649] },
            { name: "Ridgeline 2", values: [1899, 1849, null, 1799] },
          ],
        },
        {
          type: "chart",
          kind: "line",
          title: "Battery left over a commute",
          unit: "%",
          labels: ["0 km", "10 km", "20 km", "30 km", "40 km"],
          series: [
            { name: "Volta City", values: [100, 88, 75, 63, 50] },
            { name: "Ridgeline 2", values: [100, 84, 69, 53, 38] },
          ],
          caption: "Measured on flat ground by the reviewers.",
        },
        {
          type: "table",
          caption: "Service plans",
          columns: ["Plan", "Price", "Covers"],
          rows: [
            ["Basic", 99, "Brakes and gears"],
            ["Full", 249, "Everything but tyres"],
          ],
          highlight: 1,
        },
      ],
    },
    {
      heading: "Before you buy",
      blocks: [
        {
          type: "callout",
          tone: "tip",
          title: "Test ride",
          text: "Most shops lend one for a day.",
        },
        {
          type: "callout",
          tone: "warning",
          text: "The Urbo S has a 6-week wait.",
        },
        { type: "text", text: "Prices were checked on the stores' own pages." },
        { type: "list", items: ["Measure your stairs", "Check the rack fits"] },
        {
          type: "steps",
          items: [
            { title: "Book a test ride", when: "This week" },
            {
              title: "Order",
              text: "Pay on the store's own checkout.",
              when: "After the ride",
            },
          ],
        },
      ],
    },
  ],
  sources: [
    { title: "Volta City", url: "https://volta.example/city" },
    { url: "https://ridge.example/r2" },
  ],
});

const sampleSeen = new Map<string, SeenPage>([
  [
    "https://volta.example/city",
    {
      picture: { uri: tinyPng, from: "volta.example" },
      name: "Volta City e-bike",
      facts: {
        link: "https://volta.example/city",
        store: "Volta",
        price: "$1,649",
        rating: "4.6 of 5",
      },
    },
  ],
  [
    "https://ridge.example/r2",
    { facts: { link: "https://ridge.example/r2", store: "Ridgeline" } },
  ],
]);

export function samplePage() {
  return assemblePage(sampleRequest, {
    checkedAt: Date.parse("2026-11-08T09:00:00Z"),
    until: Date.parse("2026-11-15T09:00:00Z"),
    madeBy: "made by Testbot, an AI agent",
    seen: sampleSeen,
    leftOff: { email: "[email left off]", number: "[number left off]" },
  });
}
