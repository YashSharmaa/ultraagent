/**
 * What things cost a deployment (decisions OV5 to OV7 and OV17). Every adapter in the registry
 * says how its vendor bills it and on whose key it calls, and
 * `tests/control-plane/billing-basis.test.ts` fails on one that does not, or on a metered adapter
 * with no price. Fees, tax, exchange rates, each market's budget for AL1, an example plan and
 * the cost model's made-up assumptions are here too, and change only by a reviewed deploy. Nothing here is a price list: those live in
 * each adapter, dated (`readOn`, `validUntil`).
 */
import { defineCosts } from "@core/control-plane/costs";
import { costLimits } from "./settings";

/** Our own code on our own host: no vendor, no credential, no bill per call. */
const ownCode = { basis: "free", credential: "none", vendor: "self" } as const;
/** A person's own account, read with their own token. A 401 is their token, never our account. */
const theirs = (vendor: string) =>
  ({ basis: "free", credential: "person", vendor }) as const;
/** A link out to someone else's site. Nothing is called. */
const linkOut = ownCode;
/** A partner's own interface on our key, with no fee per call: it is paid by commission, if at all. */
const partnerApi = (vendor: string) =>
  ({ basis: "free", credential: "deployment", vendor }) as const;
/** No published price and no vendor chosen, or not built: every call stays unknown (OV7). */
const unpriced = (vendor: string) =>
  ({ basis: "unknown", credential: "deployment", vendor }) as const;

const usMoney = {
  currency: "USD",
  taxRate: 0,
  // Sales tax is added on top where it applies, and is not ours to keep.
  taxInside: false,
  // Stripe 2.9% for a domestic card, plus 0.7% for Billing, and $0.30 a charge.
  feeRate: 0.036,
  feeFixed: 0.3,
  usdPerUnit: 1,
  rateReadOn: "2026-11-10",
  budgetMicros: costLimits.budgetMicros.us,
} as const;

export const costs = defineCosts({
  adapters: {
    // Models: each priced per try into the ledger, on the deployment's key, billed to the cell's
    // own production project so the month reconciles like with like (OV6).
    openai: {
      basis: "metered",
      credential: "deployment",
      vendor: "openai",
      project: "cell",
    },
    typesafe: {
      basis: "metered",
      credential: "deployment",
      vendor: "typesafe",
      project: "cell",
    },
    anthropic: {
      basis: "metered",
      credential: "deployment",
      vendor: "anthropic",
    },
    // Each answer says what it cost, and the ledger takes that figure; the list prices the rest (ORA4).
    openrouter: {
      basis: "metered",
      credential: "deployment",
      vendor: "openrouter",
    },
    // No Azure meter was read for the global or EU deployments' models, so each call there is an
    // unknown until one is.
    "azure-openai": unpriced("azure"),
    "azure-openai-eu": unpriced("azure"),
    "azure-openai-au": {
      basis: "metered",
      credential: "deployment",
      vendor: "azure",
    },
    "bedrock-anthropic": {
      basis: "metered",
      credential: "deployment",
      vendor: "aws",
    },
    "bedrock-anthropic-eu": {
      basis: "metered",
      credential: "deployment",
      vendor: "aws",
    },
    "bedrock-anthropic-uk": {
      basis: "metered",
      credential: "deployment",
      vendor: "aws",
    },
    "bedrock-anthropic-au": {
      basis: "metered",
      credential: "deployment",
      vendor: "aws",
    },
    // Speech, pictures and search on OpenAI bill to the same project as its models.
    "openai-transcribe": {
      basis: "metered",
      credential: "deployment",
      vendor: "openai",
      project: "cell",
    },
    "openai-image": {
      basis: "metered",
      credential: "deployment",
      vendor: "openai",
      project: "cell",
    },
    "openai-web-search": {
      basis: "metered",
      credential: "deployment",
      vendor: "openai",
      project: "cell",
    },
    // The helper jobs on OpenAI (round l12): the guard on the small model (LG1) and the page reader
    // on the vision and deep routes (LO1, LO7), each priced per call from its tokens.
    "openai-guard": {
      basis: "metered",
      credential: "deployment",
      vendor: "openai",
      project: "cell",
    },
    "openai-ocr": {
      basis: "metered",
      credential: "deployment",
      vendor: "openai",
      project: "cell",
    },
    // Memory search: OpenAI embeddings on the deployment's key, and, only where the reranker is
    // switched on, OpenRouter reranks, which say what each cost (LM3). No project, since rerank
    // rows bill to OpenRouter; reconcile by model. A rerank spends OpenRouter's key, so its
    // refusals and answers are OpenRouter's account, never OpenAI's (RAP3).
    "openai-openrouter-memory": {
      basis: "metered",
      credential: "deployment",
      vendor: "openai",
      accounts: { "openrouter.ai": "openrouter" },
    },
    // $5 per 1,000, with $5 of credit a month entered as a negative fixed-cost row.
    brave: { basis: "metered", credential: "deployment", vendor: "brave" },
    jina: unpriced("jina"),
    "own-reader": ownCode,
    // Off. Priced so a market that turns them on is never blind (plan 3.3.3).
    "google-places": {
      basis: "metered",
      credential: "deployment",
      vendor: "google",
    },
    duffel: { basis: "metered", credential: "deployment", vendor: "duffel" },
    "duffel-stays": {
      basis: "metered",
      credential: "deployment",
      vendor: "duffel",
    },
    ticketmaster: unpriced("ticketmaster"),
    // Open-Meteo's paid API is a monthly plan by call volume, and none is chosen yet, so a call
    // counts as an unknown until one is (F16, KH6, KX).
    "open-meteo": unpriced("open-meteo"),
    // Another agent at a domain a person names (P4, P5): its card, its key set and a message, on
    // no key of ours and with no fee; it runs on its operator's own bill.
    a2a: ownCode,
    // Kernel bills by the GB-second, which its adapter says as each browser closes, priced from
    // its own dated rates (SXSY3-6).
    kernel: { basis: "metered", credential: "deployment", vendor: "kernel" },
    // A machine for a code job, priced per held second into the ledger as kind `compute`
    // (decision HX36). The runner droplet itself goes into the fixed costs as
    // `metered_elsewhere`, so it is never spread a second time (OV5).
    "compute-pod": {
      basis: "metered",
      credential: "deployment",
      vendor: "digitalocean",
    },
    // Our own browser pod is measured in browser-seconds and its host spread over them (OV5).
    "browser-pod": {
      basis: "fixed",
      credential: "none",
      vendor: "digitalocean",
      allocation: "browser_seconds",
    },
    "local-chromium": ownCode,
    "simulated-browser": ownCode,
    // Channels: the Bot API charges nothing per message; a Linq line is a monthly bill spread over
    // that line's iMessage accounts; WhatsApp's per-message charges have no table here, and it is off.
    telegram: { basis: "free", credential: "deployment", vendor: "telegram" },
    "linq-imessage": {
      basis: "fixed",
      credential: "deployment",
      vendor: "linq",
      allocation: "imessage_accounts",
    },
    "whatsapp-cloud": unpriced("meta"),
    simulator: ownCode,
    // Mail out: Resend's free plan is 3,000 a month and Pro $20, a fixed bill.
    resend: {
      basis: "fixed",
      credential: "deployment",
      vendor: "resend",
      allocation: "active_accounts",
    },
    // A person's own accounts, read with their own token. Google's APIs cost nothing at our quota.
    "google-oauth": theirs("google"),
    "google-mail": theirs("google"),
    "google-calendar": theirs("google"),
    "google-contacts": theirs("google"),
    "microsoft-oauth": theirs("microsoft"),
    "outlook-mail": theirs("microsoft"),
    "outlook-calendar": theirs("microsoft"),
    "outlook-contacts": theirs("microsoft"),
    // Their Outlook through the connection service's relay (OLK2): nothing of their own on the
    // wire, and each request billed on the connection service's line, priced there (OLK6).
    "outlook-mail-relay": theirs("microsoft"),
    "outlook-calendar-relay": theirs("microsoft"),
    // The B2B round: Teams on the same Microsoft grant (B2TEAMS1).
    "microsoft-teams": theirs("microsoft"),
    "slack-oauth": theirs("slack"),
    slack: theirs("slack"),
    "notion-oauth": theirs("notion"),
    notion: theirs("notion"),
    "hubspot-oauth": theirs("hubspot"),
    hubspot: theirs("hubspot"),
    // The B2B round: HubSpot's marketing on the same grant (B2HSM1).
    "hubspot-marketing": theirs("hubspot"),
    "attio-oauth": theirs("attio"),
    attio: theirs("attio"),
    "affinity-key": theirs("affinity"),
    affinity: theirs("affinity"),
    "linkedin-oauth": theirs("linkedin"),
    linkedin: theirs("linkedin"),
    "salesforce-oauth": theirs("salesforce"),
    salesforce: theirs("salesforce"),
    // The apps plan: Composio bills each tool call on our key, priced in its adapter (prices.ts).
    composio: {
      basis: "metered",
      credential: "deployment",
      vendor: "composio",
    },
    // Wave 9 (9E): their own Drive and Tasks on Google's free quota, and their own keys.
    "google-drive": theirs("google"),
    "google-tasks": theirs("google"),
    "granola-key": theirs("granola"),
    granola: theirs("granola"),
    // Field round 2: their own OneDrive or SharePoint (B6), and their own meeting-notes keys and
    // Granola's MCP route on their own plan (B10).
    "microsoft-graph": theirs("microsoft"),
    "fathom-key": theirs("fathom"),
    fathom: theirs("fathom"),
    "fireflies-key": theirs("fireflies"),
    fireflies: theirs("fireflies"),
    "granola-mcp": theirs("granola"),
    "linear-key": theirs("linear"),
    linear: theirs("linear"),
    "github-key": theirs("github"),
    github: theirs("github"),
    // Wave 9 (9B): their own Stripe, on their own restricted key.
    "stripe-key": theirs("stripe"),
    stripe: theirs("stripe"),
    // Storage and the ledger's anchor: the bucket is a monthly bill.
    "local-fs": ownCode,
    "s3-compatible": {
      basis: "fixed",
      credential: "deployment",
      vendor: "digitalocean",
      allocation: "service_share",
    },
    "vercel-blob": unpriced("vercel"),
    "local-file": ownCode,
    "server-disk": ownCode,
    "s3-object-lock": {
      basis: "fixed",
      credential: "deployment",
      vendor: "digitalocean",
      allocation: "service_share",
    },
    "local-documents": ownCode,
    "local-media": ownCode,
    "self-declare": ownCode,
    "age-vendor-stub": unpriced("age"),
    // Telemetry stays in the cell's own Postgres. The Collector is `[next]`.
    console: ownCode,
    db: ownCode,
    otlp: ownCode,
    // Video pages read from their own sites.
    youtube: { basis: "free", credential: "deployment", vendor: "google" },
    "open-graph-video": ownCode,
    // Links out to someone else's site: nothing is called.
    "google-flights-link": linkOut,
    "google-hotels-link": linkOut,
    "opentable-link": linkOut,
    "thefork-link": linkOut,
    "google-maps-link": linkOut,
    "uber-link": linkOut,
    "ticketmaster-link": linkOut,
    // Payments: the person pays the merchant. Every rail that moves money is off (BK13), and a
    // processor's fee is the plan's payment fee below, not a cost per call.
    "checkout-handoff": linkOut,
    "upi-link": linkOut,
    "shopify-cart": linkOut,
    link: unpriced("stripe"),
    "link-card": unpriced("stripe"),
    "shop-pay": unpriced("shopify"),
    ucp: unpriced("ucp"),
    ap2: unpriced("ap2"),
    "visa-intelligent-commerce": unpriced("visa"),
    "mastercard-agent-pay": unpriced("mastercard"),
    x402: unpriced("x402"),
    mpp: unpriced("mpp"),
    "card-vault": unpriced("vault"),
    // Round two (R2X). Every one is off until its keys and its market's switch.
    // Voice on ElevenLabs bills per character spoken and per second heard, on our key (VOX2); the
    // adapter prices each call from its own rates, dated 2026-11-17 (adapters/voice/elevenlabs/port.ts),
    // and a model it has no rate for is an unknown, never free.
    "elevenlabs-voice": {
      basis: "metered",
      credential: "deployment",
      vendor: "elevenlabs",
    },
    // Made sound and music on ElevenLabs bill by the second of audio, on our key; the adapter
    // prices each call from its own per-second rates (MNS4).
    "elevenlabs-sound": {
      basis: "metered",
      credential: "deployment",
      vendor: "elevenlabs",
    },
    // GIPHY's beta key has no fee; a production key is priced on application (MCH6).
    giphy: partnerApi("giphy"),
    // Restaurant partners: no per-call fee on our key until a contract states one (BKR1).
    "opentable-api": partnerApi("opentable"),
    "thefork-api": partnerApi("thefork"),
    "sevenrooms-api": partnerApi("sevenrooms"),
    "resy-api": partnerApi("resy"),
    "reserve-with-google": partnerApi("booking-provider"),
    "tock-api": partnerApi("tock"),
    // Travel partners: Duffel's orders are priced like its search; the others pay us commission or
    // price by contract, so each call stays unknown, never free (TV2-1).
    "duffel-orders": {
      basis: "metered",
      credential: "deployment",
      vendor: "duffel",
    },
    amadeus: unpriced("amadeus"),
    "expedia-rapid": unpriced("expedia"),
    "booking-demand": unpriced("booking.com"),
    // Payments under a mandate: the processor's fee is a payment fee, not a cost per call (PM13).
    "stripe-mandates": unpriced("stripe"),
    "razorpay-mandates": unpriced("razorpay"),
    "cashfree-mandates": unpriced("cashfree"),
    "payu-mandates": unpriced("payu"),
    "paypal-mandates": unpriced("paypal"),
    // Calls: the carrier and the voice bill by the minute on our account; no price list is read
    // into an adapter yet, so every call is an unknown until one is (VOX6, VOX7).
    "twilio-telephony": unpriced("twilio"),
    // The sign-up page's codes by text (SMS2): Verify bills each verification and its text on our
    // account, and no price list is read into the adapter yet, so each code is an unknown, counted
    // as one, until one is. The fake writes a file on this machine.
    "twilio-verify": unpriced("twilio"),
    "fake-sms": ownCode,
    "plivo-telephony": unpriced("plivo"),
    "exotel-telephony": unpriced("exotel"),
    "telnyx-telephony": unpriced("telnyx"),
    "sip-trunk-telephony": unpriced("sip-trunk"),
    "elevenlabs-call-agent": unpriced("elevenlabs"),
    // Our own models on our own machine (GU1, MX1, MX13), off by default since round l12 (L4).
    "qwen3guard-local": ownCode,
    "semalith-local": ownCode,
    "local-llama-memory": ownCode,
    "local-llama-ocr": ownCode,
    // The Jev guard (round l12, L11a, LJ3): TypeSafe on our key, priced per check by its tokens.
    // Built and listed in no stack.
    "typesafe-jev": {
      basis: "metered",
      credential: "deployment",
      vendor: "typesafe",
      project: "cell",
    },
    // Round 2b, market coverage (MKI, TX-3). A link sends nothing; a partner's own interface has no
    // fee per call until a contract states one; a person's own account is theirs; a processor,
    // carrier or aggregator that bills us has no dated price read yet, so each call is an unknown.
    "yelp-reservations": partnerApi("yelp"),
    nowbookit: partnerApi("nowbookit"),
    "swiggy-dineout": theirs("swiggy"),
    "yelp-link": linkOut,
    "toast-link": linkOut,
    "doordash-link": linkOut,
    "district-link": linkOut,
    "magicpin-link": linkOut,
    "nowbookit-link": linkOut,
    "dishcult-link": linkOut,
    seatgeek: unpriced("seatgeek"),
    eventbrite: unpriced("eventbrite"),
    ticketek: partnerApi("ticketek"),
    "bookmyshow-link": linkOut,
    "district-tickets-link": linkOut,
    "pvr-inox-link": linkOut,
    "fandango-link": linkOut,
    "amc-link": linkOut,
    "cinemark-link": linkOut,
    "regal-link": linkOut,
    "eventbrite-link": linkOut,
    "seatgeek-link": linkOut,
    "stubhub-link": linkOut,
    "axs-link": linkOut,
    "ticketek-link": linkOut,
    "moshtix-link": linkOut,
    "oztix-link": linkOut,
    "event-cinemas-link": linkOut,
    "hoyts-link": linkOut,
    "village-cinemas-link": linkOut,
    "lyft-link": linkOut,
    "ola-link": linkOut,
    "didi-link": linkOut,
    "rapido-link": linkOut,
    "namma-yatri-link": linkOut,
    "13cabs-link": linkOut,
    "ola-partner": partnerApi("ola"),
    "ondc-mobility": partnerApi("ondc"),
    "uber-guest-rides": unpriced("uber"),
    "doordash-food-link": linkOut,
    "grubhub-food-link": linkOut,
    "magicpin-food-link": linkOut,
    "simulated-orders": ownCode,
    "swiggy-food": theirs("swiggy"),
    "ubereats-food-link": linkOut,
    "zomato-food-link": linkOut,
    "amazon-fresh-link": linkOut,
    "bigbasket-link": linkOut,
    "blinkit-link": linkOut,
    "coles-link": linkOut,
    "instacart-idp": partnerApi("instacart"),
    ondc: partnerApi("ondc"),
    "swiggy-instamart": theirs("swiggy"),
    "swiggy-instamart-link": linkOut,
    "simulated-grocer": ownCode,
    "walmart-link": linkOut,
    "woolworths-link": linkOut,
    "zepto-link": linkOut,
    "aftership-tracking": unpriced("aftership"),
    "courier-link": linkOut,
    "dhl-tracking": partnerApi("dhl"),
    "fedex-tracking": partnerApi("fedex"),
    "ups-tracking": partnerApi("ups"),
    "usps-tracking": partnerApi("usps"),
    "ebay-post-order": theirs("ebay"),
    "square-mandates": unpriced("square"),
    "adyen-mandates": unpriced("adyen"),
    "azupay-payto": unpriced("azupay"),
    "phonepe-mandates": unpriced("phonepe"),
    "paytm-mandates": unpriced("paytm"),
    "cashfree-reserve-pay": unpriced("cashfree"),
    "vonage-telephony": unpriced("vonage"),
    "bandwidth-telephony": unpriced("bandwidth"),
    "sinch-telephony": unpriced("sinch"),
    "ozonetel-telephony": unpriced("ozonetel"),
    "knowlarity-telephony": unpriced("knowlarity"),
    "enfonica-telephony": unpriced("enfonica"),
    zocdoc: partnerApi("zocdoc"),
    "square-appointments": partnerApi("square"),
    mindbody: unpriced("mindbody"),
    "zocdoc-link": linkOut,
    "hotdoc-link": linkOut,
    "healthengine-link": linkOut,
    "practo-link": linkOut,
    "apollo247-link": linkOut,
    "fresha-link": linkOut,
    "booksy-link": linkOut,
    "vagaro-link": linkOut,
    "mindbody-link": linkOut,
    "square-appointments-link": linkOut,
    "timely-link": linkOut,
    "urban-company-link": linkOut,
    "airtasker-link": linkOut,
    "hipages-link": linkOut,
    "thumbtack-link": linkOut,
    "taskrabbit-link": linkOut,
    "angi-link": linkOut,
    "reserve-with-google-link": linkOut,
  },
  markets: {
    us: usMoney,
    "us-ny": usMoney,
    "us-ca": usMoney,
    "us-co": usMoney,
    au: {
      currency: "AUD",
      taxRate: 0.1,
      taxInside: true,
      // Stripe 1.65% domestic, plus 0.7% for Billing, and A$0.30 a charge.
      feeRate: 0.0235,
      feeFixed: 0.3,
      usdPerUnit: 0.687,
      rateReadOn: "2026-11-06",
      budgetMicros: costLimits.budgetMicros.au,
    },
    in: {
      currency: "INR",
      taxRate: 0.18,
      taxInside: true,
      // Stripe India 2% for an Indian card, plus 0.7% for Billing.
      feeRate: 0.027,
      feeFixed: 0,
      // US$1 = ₹93.93, mid-market.
      usdPerUnit: 1 / 93.93,
      rateReadOn: "2026-11-08",
      budgetMicros: costLimits.budgetMicros.in,
    },
  },
  // An example plan, for the shape only: an operator sets their own plans and prices. Nothing
  // enforces a plan's ceiling yet; `/economics` and `pnpm ctl economics` model each plan listed.
  plans: {
    "example-plus": {
      market: "us",
      price: 10,
      monthlyCeilingMicros: costLimits.planCeilingMicros["example-plus"],
    },
  },
  unknownCallMicros: costLimits.unknownCallMicros,
  reconcileGap: costLimits.reconcileGap,
  priceReviewDays: costLimits.priceReviewDays,
  // The cost model's assumptions, which `/economics` shows until real costs replace them: made-up
  // round figures, for the shape only. An operator sets their own from what their own people cost.
  assumptions: {
    readOn: "2026-12-16",
    mix: { light: 0.5, typical: 0.3, heavy: 0.2 },
    monthMicros: {
      us: { light: 1_000_000, typical: 5_000_000, heavy: 20_000_000 },
      au: { light: 1_000_000, typical: 5_000_000, heavy: 20_000_000 },
      in: { light: 1_000_000, typical: 5_000_000, heavy: 20_000_000 },
    },
    monthMicrosHigh: {
      us: { light: 2_000_000, typical: 10_000_000, heavy: 20_000_000 },
      au: { light: 2_000_000, typical: 10_000_000, heavy: 20_000_000 },
      in: { light: 2_000_000, typical: 10_000_000, heavy: 20_000_000 },
    },
    uncappedMonthMicros: {
      light: 1_000_000,
      typical: 5_000_000,
      heavy: 30_000_000,
    },
    uncappedMonthMicrosHigh: {
      light: 2_000_000,
      typical: 10_000_000,
      heavy: 60_000_000,
    },
    hostingMicros: 500_000,
    imessageMicros: 1_000_000,
    imessageShare: { us: 0.5, au: 0.5, in: 0.5 },
    // Each market's daily ceiling as `config/control-plane.ts` sets it, which a test holds this to
    // (`tests/control-plane/beta-set.test.ts`). India's is $0.60 since N11 (decision SS6).
    dailyCeilingMicros: { us: 1_000_000, au: 1_000_000, in: 600_000 },
  },
});
