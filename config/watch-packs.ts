/**
 * The investor beta's sector watch packs (decision TV8), each page with the
 * words to watch for and what our own reader made of it on the day it was read. They name public
 * pages, so they are kept here and not in core (decision B4X); the shape and which may be quoted
 * are `core/control-plane/watch-packs.ts`. `pnpm ctl beta packs` prints them for an operator, and
 * `LIVE_PAGES=1 pnpm exec vitest run tests/live/watch-packs.test.ts` reads every page again.
 */
import type { WatchPack } from "@core/control-plane/watch-packs";

const readOn = "2026-11-13";

export const watchPacks: readonly WatchPack[] = [
  {
    id: "fintech-in",
    sector: "Fintech, India",
    markets: ["in"],
    hook: "Ask it to watch RBI and SEBI for words like 'payment aggregator' or 'accredited investor', and it tells you within the hour",
    pages: [
      {
        name: "RBI notifications",
        url: "https://www.rbi.org.in/Scripts/NotificationUser.aspx",
        words: ["payment aggregator", "digital lending", "KYC"],
        verdict: { readOn, readable: true },
      },
      {
        name: "SEBI circulars",
        url: "https://www.sebi.gov.in/sebiweb/home/HomeAction.do?doListing=yes&sid=1&ssid=7&smid=0",
        words: ["accredited investor", "angel fund", "AIF"],
        verdict: { readOn, readable: true },
      },
    ],
  },
  {
    id: "fintech-au",
    sector: "Fintech, Australia",
    markets: ["au"],
    hook: "Ask it to watch APRA for words like 'buy now pay later' or 'stablecoin', and it tells you within the hour",
    pages: [
      {
        name: "APRA news and publications",
        url: "https://www.apra.gov.au/news-and-publications",
        words: ["buy now pay later", "stablecoin", "prudential standard"],
        verdict: { readOn, readable: true },
      },
      {
        name: "ASIC media releases",
        url: "https://asic.gov.au/newsroom/media-releases/",
        words: ["enforcement", "licence"],
        verdict: { readOn, readable: false, why: "script_only" },
      },
    ],
  },
  {
    id: "fintech-us",
    sector: "Fintech, US",
    markets: ["us"],
    hook: "Ask it to watch the CFPB for words like 'open banking' or 'earned wage access', and it tells you within the hour",
    pages: [
      {
        name: "CFPB newsroom",
        url: "https://www.consumerfinance.gov/about-us/newsroom/",
        words: ["open banking", "earned wage access", "1033"],
        verdict: { readOn, readable: false, why: "turned_away" },
      },
    ],
  },
  {
    id: "health-bio-in",
    sector: "Health and bio, India",
    markets: ["in"],
    hook: "It watches CDSCO's public notices for your portfolio's product names",
    pages: [
      {
        name: "CDSCO public notices",
        url: "https://cdsco.gov.in/opencms/opencms/en/Notifications/Public-Notices/",
        words: ["medical device", "clinical trial"],
        verdict: { readOn, readable: true },
      },
    ],
  },
  {
    id: "health-bio-au-us",
    sector: "Health and bio, Australia and the US",
    markets: ["au", "us"],
    hook: "It watches the TGA or the FDA for your portfolio's product names",
    pages: [
      {
        name: "TGA news",
        url: "https://www.tga.gov.au/news/news",
        words: ["recall", "approval"],
        verdict: { readOn, readable: false, why: "unreachable" },
      },
      {
        name: "FDA press announcements",
        url: "https://www.fda.gov/news-events/fda-newsroom/press-announcements",
        words: ["approves", "clearance", "warning letter"],
        verdict: { readOn, readable: false, why: "unreachable" },
      },
    ],
  },
  {
    id: "climate-energy-us",
    sector: "Climate and energy, US",
    markets: ["us"],
    hook: "It tells you when a US Department of Energy funding round opens that your companies could apply for",
    pages: [
      {
        name: "US DOE newsroom",
        url: "https://www.energy.gov/newsroom",
        words: ["funding opportunity", "grant", "loan"],
        verdict: { readOn, readable: true },
      },
    ],
  },
  {
    id: "climate-energy-au",
    sector: "Climate and energy, Australia",
    markets: ["au"],
    hook: "It tells you when an ARENA funding round opens that your companies could apply for",
    pages: [
      {
        name: "ARENA news",
        url: "https://arena.gov.au/news/",
        words: ["funding", "round"],
        verdict: { readOn, readable: false, why: "script_only" },
      },
    ],
  },
];
