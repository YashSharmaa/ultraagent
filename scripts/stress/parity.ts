/**
 * BP-01, the beta parity battery (stress plan 9.14; decision LS13): the same asks at `beta` and at
 * `internal` give the same kind of answer, or the difference is a recorded decision (N15). At $0 it
 * is read off the control plane: what a founder gets at `internal` (FD1's overlay turns every
 * feature on) and a tester does not at `beta`, per market, each difference held to the decision
 * that records it; then, for each of the battery's 20 asks, the features its kind of answer rests
 * on, so each ask says "the same kind" or names what differs and why. The live battery, the same
 * 20 asks sent at both statuses through real models, is the beta gate's G3 run (the founders'), and
 * reads this table for what it should find.
 */
import type { ControlPlane } from "../../core/control-plane/types.ts";
import { planeWith, servedPlane } from "../lib/model-swap.ts";

/** The 20 asks of BP-01, by the stress plan's ids, and the features each kind of answer rests on. */
export const bp01Asks = [
  {
    id: "I-01",
    ask: "hey",
    needs: ["eqModes", "voiceTrims", "momentFollowUps", "characterVoice"],
  },
  {
    id: "I-11",
    ask: "the weather, then and tomorrow?, then ok thanks",
    needs: ["reactionShortcuts"],
  },
  { id: "I-17", ask: "what can you actually do for me?", needs: [] },
  {
    id: "S-01",
    ask: "an invoice, checked before paying",
    needs: ["moneyDesk"],
  },
  {
    id: "S-03",
    ask: "three months of statements, cleaned up with a chart",
    needs: ["codeExecution", "moneyDesk"],
  },
  {
    id: "S-05",
    ask: "a watercolour picture",
    needs: ["imageGeneration"],
  },
  {
    id: "S-07",
    ask: "headphones under a budget, delivered",
    needs: ["actionCards"],
  },
  {
    id: "S-18",
    ask: "yup, to take a pick to the step before payment",
    needs: ["realSiteCommits", "loggedInErrands"],
  },
  {
    id: "S-22",
    ask: "compare three air purifiers as a page",
    needs: ["portal"],
  },
  { id: "L-03", ask: "four coworking spaces as a page", needs: ["portal"] },
  {
    id: "L-05",
    ask: "a pick taken to three stores' carts",
    needs: ["realSiteCommits", "loggedInErrands"],
  },
  {
    id: "L-06",
    ask: "a flight under a budget, one stop",
    needs: ["tripCopilot", "browseUnasked"],
  },
  { id: "S-08", ask: "tell me when a price drops", needs: ["monitors"] },
  { id: "S-09", ask: "every weekday at 9am, a rate", needs: ["automations"] },
  {
    id: "S-15",
    ask: "a rate only if it moved, and a reminder in two minutes",
    needs: ["automations"],
  },
  {
    id: "A-02",
    ask: "what reminders and watchers do I have running?",
    needs: ["nowBoard"],
  },
  { id: "VO-02", ask: "reply to me with voice notes", needs: ["voiceReplies"] },
  { id: "GR-02", ask: "split a dinner in a group", needs: ["groupChats"] },
  { id: "S-11", ask: "connect my Gmail", needs: [] },
  {
    id: "B-01",
    ask: "a cabin bag taken to the step before payment",
    needs: ["realSiteCommits", "liveScreen"],
  },
] as const satisfies readonly {
  readonly id: string;
  readonly ask: string;
  readonly needs: readonly string[];
}[];

/**
 * Every feature a founder has at `internal` and a tester lacks at `beta`, with the decision that
 * records the difference (N15). SS6 lists 32 in Australia and the same 32 and 12 more in India.
 */
const ss6 =
  "SS6 (N15, BG-2): the beta set leaves it to `internal` in this market";
const recordedEverywhere = {
  actionCards: ss6,
  agentEmail: ss6,
  automations: ss6,
  bookingOrders: ss6,
  bookingStandIns: ss6,
  browseUnasked: ss6,
  celebrations: ss6,
  circles: ss6,
  cloudBrowserFallback: ss6,
  codeExecution: ss6,
  eqModes: ss6,
  errandTopics: ss6,
  investorDesk: ss6,
  liveScreen: ss6,
  loggedInErrands: ss6,
  miniApp: ss6,
  momentFollowUps: ss6,
  moneyDesk: ss6,
  nowBoard: ss6,
  portal: ss6,
  reactionShortcuts: ss6,
  realSiteCommits: ss6,
  sendUndo: ss6,
  stripeConnector: ss6,
  testingSpendNotice: ss6,
  thinkingStop: ss6,
  tripCopilot: ss6,
  usageCounts: ss6,
  videoLinks: ss6,
  videoUnderstanding: ss6,
  voiceChecklist: ss6,
  voiceTrims: ss6,
  betaNotices:
    "TV5: the beta window's two service lines go to testers only once a founder says go for the market",
  // Field round 2 (F2X2): on for the founders at `internal` only, off where a market opens until
  // the founders choose them for testers (TMK1, CDT2).
  teamsConnector:
    "F2X2: teams and shared brand kits are off beyond `internal` until the founders choose them for testers (TMK1)",
  // The audit-fix round: on for the founders at `internal` (FD1) once `drive.file` was on the
  // consent screen (AF1, AF2), and off beyond until the founders choose it for testers (CDT1).
  callDigests:
    "AF2: filing a call to the team's Drive is off beyond `internal` until the founders choose it for testers (CDT1)",
  fathomConnector:
    "F2X2: Fathom by a key, read only, is off beyond `internal` until the founders choose it for testers (CDT2)",
  firefliesConnector:
    "F2X2: Fireflies by a key, read only, is off beyond `internal` until the founders choose it for testers (CDT2)",
  // Gmail push (GPU): on for the founders at `internal` (FD1); testers join as `internal` (the
  // founders, 2026-11-24), and a market opening at `beta` takes it once push is proved there.
  // The second look (SLK): on for the founders and testers at `internal` (FD1, CBT1), off where a
  // market opens at `beta` until a lane proves a look end to end there.
  jobSecondLook:
    "SLK: the second look is on at `internal` only until a lane proves a look end to end beyond it",
  mailPush:
    "GPU: Gmail push is on at `internal` only until a lane proves a signed push end to end beyond it",
  // The B2B round: the founders' own org only, until the app is packaged for other companies.
  salesforceConnector:
    "B2SF4: Salesforce is off beyond `internal` until its app is packaged and a test install into a second org passes",
  microsoftTeamsConnector:
    "B2L2: Microsoft Teams is off beyond `internal` until a post and a read have run live on a work account",
  hubspotMarketing:
    "B2L3: HubSpot marketing is off beyond `internal` until a draft's body and state are seen live",
  // The app catalogue: on for the founders at `internal` only, on its free plan with no zero
  // retention there; anyone else needs the provider's proof on every call (CMB1a).
  appCatalogue:
    "CMB5: the app catalogue is off by default in every market and on for the founders at `internal` only, until zero retention is proved for everyone else (CMB1a)",
  loopDue:
    "ON-DUE-OWED (BG4-M): due dates on loose ends are off by default beyond `internal` until its reader passes; on N15's list (decisions LS13, B4X9)",
  // The files-and-media round (MFI1): on for the founders at `internal` only. Every one but
  // `officeExtras` rests on a US vendor with no zero retention, which stays at internal this round.
  reactionGifs:
    "MFI1: reaction GIFs are off beyond `internal` until GIPHY's key and terms, and the founders' choice for testers (MCH6)",
  timedTranscripts:
    "MFI1: timed transcripts are off beyond `internal`: ElevenLabs keeps data in the US with no zero retention (MTH1)",
  officeExtras:
    "MFI1: formula columns, contact cards, deck edits and iWork reading are off beyond `internal` until the founders choose them for testers (MOF6)",
  narration:
    "MFI1: narration is off beyond `internal`: ElevenLabs keeps data in the US with no zero retention (MNS1)",
  soundMaking:
    "MFI1: made sound and music are off beyond `internal`: ElevenLabs keeps data in the US with no zero retention (MNS4)",
  audioCleanup:
    "MFI1: cleaning a recording is off beyond `internal`: ElevenLabs keeps data in the US with no zero retention (MNS4)",
  videoMaking:
    "MFI1: made videos are off beyond `internal`: their voice is ElevenLabs', internal only this round (MMV3)",
  // People messaging (v0.19.0): on for the founders at `internal` only (FD1, PXI3).
  madeGifs:
    "PXG4: a reaction GIF made in the code machine is off beyond `internal`, as code execution is, until the founders choose it for testers",
  peopleMessaging:
    "PX1: people messaging is off beyond `internal` until the founders open it; a report path comes before testers (D13, D15)",
  peopleCrossMarket:
    "PX11: a pair across two markets stays off beyond `internal` (D6)",
  // The persona round (PSA1): on for the founders at `internal` only (FD1).
  characterVoice:
    "PSA1: the character's voice is off beyond `internal` until the founders sign off its words (persona plan, section 5)",
  // Beta two's gate (ruling R4): on for the founders at `internal` once the guard bench read it.
  screenQueue:
    "G7G1: page reads queue for the guard's slots at `internal` once the bench read it at 4 slots; off where a market opens until a tester's guard is shown to have them (BOV15)",
  // The whole-page hold's third round (SRH26): on for the founders at `internal` only (FD1).
  screenSecondReading:
    "SRH26: the content screen's second reading of a browser page releases held words at `internal` only; off where a market opens, every such hold whole as on v0.33.28, until the founders choose it for testers",
  // Answers, round one (QW5): on for the founders at `internal` only (FD1).
  replyNamesCheck:
    "QW5: the names check on a plain reply is off where a market opens and on for the founders at `internal` (FD1), until the founders choose it for testers",
  // The agent protocols (AGP2): on for the founders and the accepted testers who stand with them at
  // `internal` (FD1, FD2, CBT1); a market opening at `beta` waits on what each names.
  mcpConnections:
    "AGB-p1-p2-1: vetted MCP servers are off where a market opens, since no server on the list is vetted for a market's data policy to pass (AGP7)",
  mcpServer:
    "AGB-p3-5: our MCP server runs at `internal` first, for the founders and accepted testers, and opens where a market opens only after that (the design's P3 order; AGP13 lists it once it is at the closed beta)",
  agentCheckout:
    "AGB-p6-p7-4: Stripe's shared payment tokens are off where a market opens, since Stripe's preview terms are not signed (AGP10); test mode only at `internal`",
  businessAgents:
    "AGR-s2-5: errands with businesses through their own AI agents run at `internal` first, where deferred loading leaves the turn its room; where a market opens a turn has no room for one more tool under requirement 26 until that is found",
  telegramBotPeers:
    "AGR-s3-1: bots on the chat channel reach a person at `internal` first, for the founders and accepted testers; where a market opens it waits on the founders turning on bot-to-bot for our bot, spam limits measured in the beta, and room for one more tool under requirement 26",
  mcpClientRegistration:
    "AGR-s1-6: Dynamic Client Registration lets any program name itself, so it runs at `internal` first, for the founders and accepted testers, and opens where a market opens only after a real client has connected there",
  // Sign-up with a text code (SMS1 to SMS14): off in `launchFeatures`, on at `internal` through FD1,
  // where the testers the founders accepted stand with them (FD2, CBT1).
  smsSignUp:
    "SMS4, SMS14: a code by text on the sign-up page is off where a market opens and on at `internal`, for the founders and the testers who stand with them (FD1, FD2, CBT1), so it reaches them the day a code sender's keys exist, and nobody else",
  // An errand's escalation on provable silence (esc, EX1 to EX13): FD1 turns it on for the founders
  // at `internal`, and only a reviewed deploy turns it on where a market opens (EX7, SXR35).
  errandEscalation:
    "EX7: an errand's escalation is on for the founders at `internal` (FD1) and off where a market opens, where only a reviewed deploy turns it on and a row never does (`complianceLoosenings`); with each step's window now in the escalation book with its basis (ESW1 to ESW23), it offers a step at `internal` once its window has passed with only automatic replies",
  // Reads done ahead (the speed design's step S1, SXS2-S1-1 to SXS2-S1-4): off in the file, on at
  // `internal` through FD1, where the testers the founders accepted stand with them (CBT1).
  speculation:
    "SXS2-S1-3: the held-read store and reads done ahead are off where a market opens and on for the founders and testers at `internal` (FD1, CBT1), every read ahead meeting its holds and caps first; `pnpm ctl set markets.<id>.features.speculation false` kills it",
  // Their own records counted by our code (OWN2): off in the file, on at `internal` through FD1,
  // where the testers the founders accepted stand with them (CBT1).
  ownRecords:
    "OWN2: a job's read of every record of theirs in a window, counted by our code, is off where a market opens and on for the founders and testers at `internal` (FD1, CBT1); it only reads, through each account's own gated door, and `pnpm ctl set markets.<id>.features.ownRecords false` kills it",
  // Everything on, held to what we can use (EON1, EON3, EON8): on for the founders and testers at
  // `internal`, each shown by a lane with it on (EON10), off where a market opens. The full chat
  // check (EON9) and the four switches EON10 put back into `notForTheOverlay` (`judgeCompaction`,
  // `noticeOwnBubble`, `momentEveningTrial`, `eqNeedWords`) are off there too, so no difference.
  moneyLastMile:
    "EON3: the money last mile (their own UPI app, a cart to their phone, PayID and BPAY copy buttons; no key, no money moved) is on at `internal` (FN5 superseded there) and off where a market opens until the founders choose it for testers",
  chatSentinelHandOver:
    "EON1: a plain reply that writes the work sentinel hands over to tools at once at `internal` (BOB10 amended there), off where a market opens until a run from a host near the vendors earns it (SP1 to SP6)",
} as const satisfies Readonly<Record<string, string>>;
const recordedIndia = {
  affinityConnector: ss6,
  attioConnector: ss6,
  githubConnector: ss6,
  granolaConnector: ss6,
  hubspotConnector: ss6,
  imageEdits: `${ss6}; pictures wait on the synthetic-media rule`,
  imageGeneration: `${ss6}; pictures wait on the synthetic-media rule`,
  linearConnector: ss6,
  loginCodes: ss6,
  notionConnector: ss6,
  outlookConnector: ss6,
  // The Outlook relay (OLK1 to OLK29): India's file leaves it off at `beta` with the Outlook
  // connector it rides, and the code holds it to `internal` everywhere (OLK7, SXR35).
  outlookThroughApps:
    "OLK7: an Outlook the connection service holds is read through its relay only under `founders-test`, at `internal`, for the founders and the accepted testers alike (FD2, CBT1; in CBT6's approved words), and India's beta set leaves the Outlook connector it rides to `internal` as well (SS6)",
  slackConnector: ss6,
} as const satisfies Readonly<Record<string, string>>;
const usCell =
  "SS6 (N15): the US beta set is decided with its cell (N19, US-CELL), so the file keeps it off";
const recordedUs = {
  groupChats: usCell,
  imageEdits: usCell,
  imageGeneration: usCell,
} as const satisfies Readonly<Record<string, string>>;

/**
 * Features the code holds to `internal` whatever a market's block says, so a difference there is
 * recorded where the code holds it: real sites (RV1, the founders' N4 and N14), spoken replies
 * (VR2's guard) and an Outlook the connection service holds (OLK7, where Australia's and the US's
 * work connectors turn it on). They read "on" in the file at `beta`, and are not.
 */
const heldByCode = {
  realSiteBrowsing:
    "RV1: real-site browsing holds only at `internal` whatever a block says (the founders' N4 and N14)",
  voiceReplies:
    "VR2: spoken replies hold only at `internal` (`core/media/spoken-replies.ts`)",
  outlookThroughApps:
    "OLK7: the Outlook relay runs only under `founders-test`, which the apps gate gives at `internal` alone (`appPolicyFor`); where a market opens it refuses before anything is read (`apps.retention_unproven`)",
} as const satisfies Readonly<Record<string, string>>;

function recordedFor(market: string) {
  if (market === "in") return { ...recordedEverywhere, ...recordedIndia };
  if (market === "us") return { ...recordedEverywhere, ...recordedUs };
  return recordedEverywhere;
}

function listed(table: Readonly<Record<string, string>>, key: string) {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** The features a market's file turns on at a status, as a server would serve them. */
function featuresAt(plane: ControlPlane, market: string, status: string) {
  const served = servedPlane(
    planeWith(plane, [[`markets.${market}.status`, status]])
  );
  const features = served.markets[market]?.features ?? {};
  return new Set(
    Object.entries(features).flatMap(([name, on]) => (on ? [name] : []))
  );
}

/** What a founder gets at `internal` and a tester lacks at `beta`, each with its record or none. */
export function betaParity(plane: ControlPlane, market: string) {
  const internal = featuresAt(plane, market, "internal");
  const beta = featuresAt(plane, market, "beta");
  const recorded = recordedFor(market);
  const differences = [...internal]
    .filter((feature) => !beta.has(feature))
    .toSorted()
    .map((feature) => ({ feature, recordedBy: listed(recorded, feature) }));
  return {
    market,
    differences,
    unrecorded: differences.filter(
      ({ recordedBy }) => recordedBy === undefined
    ),
    /** A feature a tester has and a founder lacks: never expected, so always a finding. */
    betaOnly: [...beta].filter((feature) => !internal.has(feature)).toSorted(),
    internal,
    beta,
  };
}

/** Each ask, and what its kind of answer lacks at `beta` in this market, with why. */
export function askParity(plane: ControlPlane, market: string) {
  const parity = betaParity(plane, market);
  const lacking = new Map(
    parity.differences.map(({ feature, recordedBy }) => [feature, recordedBy])
  );
  return bp01Asks.map(({ id, ask, needs }) => {
    const differs = needs.flatMap((feature) => {
      const held = listed(heldByCode, feature);
      if (held !== undefined && parity.beta.has(feature)) {
        return [{ feature, recordedBy: held }];
      }
      return lacking.has(feature)
        ? [{ feature, recordedBy: lacking.get(feature) }]
        : [];
    });
    return { id, ask, differs };
  });
}

/** The table a person reads: each ask, the same kind or what differs and why. */
export function parityLines(plane: ControlPlane, markets: readonly string[]) {
  return markets.flatMap((market) => {
    const parity = betaParity(plane, market);
    const asks = askParity(plane, market);
    const same = asks.filter(({ differs }) => differs.length === 0).length;
    return [
      `${market}: ${String(parity.differences.length)} features at internal and not at beta, ${String(parity.unrecorded.length)} with no recorded decision${parity.unrecorded.length > 0 ? ` (${parity.unrecorded.map(({ feature }) => feature).join(", ")})` : ""}; BP-01's 20 asks: ${String(same)} the same kind of answer`,
      ...asks
        .filter(({ differs }) => differs.length > 0)
        .map(
          ({ id, differs }) =>
            `  ${id} differs at beta: ${differs.map(({ feature, recordedBy }) => `${feature} (${recordedBy ?? "**no recorded decision**"})`).join("; ")}`
        ),
    ];
  });
}
