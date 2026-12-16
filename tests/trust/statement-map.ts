/**
 * Every public sentence, with the code fact it rests on and the test that holds it (the guards
 * round, GDC3; the fresh-eyes audit's class 1). The sentences are found by walking the pages' own
 * copy (`tests/trust/statement-sources.ts`); `tests/trust/statements.test.tsx` fails on a key with
 * no entry here, on an entry whose key is gone, on a referenced test that does not exist, and on
 * any check below that no longer holds, naming every sentence that rests on it.
 *
 * A sentence is one of:
 * - `fact`: it says what the product does, keeps, sends or never does. Each fact names where it
 *   lives in the code and is held by a check here (`check`, run by the test above) or by a test
 *   that exercises that code (`heldBy`, "file › name"). A test that only pins the sentence's
 *   words is not enough, and is not cited as holding the fact.
 * - `other`: it is about someone else (a law, Google's own process, a phone number), an example,
 *   or it points to another page, with why.
 * - `unheld`: it states a fact no check holds yet. Each is named in the known issues (the
 *   guards round's GDC section), so it is tracked, not hidden.
 * - a label: a heading, a column, a button. Found by key and by form (`labelRule`), never by key
 *   alone, so a sentence put under a label's key is not passed as one.
 */
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { publicPages } from "@config/public-pages";
import { abuseLimits } from "@core/abuse/limits";
import { coolOffKeyPrefix } from "@core/abuse/throttle";
import { decideInbound } from "@core/agent-mail/address";
import { groundedFiling, parseProposal } from "@core/agent-mail/filing";
import { handleRefusal } from "@core/agent-mail/handle";
import { replyFiling } from "@core/agent-mail/replies";
import { declineModeOf } from "@core/compliance/blocks";
import { featureOnIn, toolEntryOf } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { publicStateOf } from "@core/portal/gate";
import { honestUserAgent } from "@core/ports/browser";
import { firstAbilitiesOf } from "@core/ports/connector";
import { windowDays } from "@core/beta/window";
import { secondNudgeUntilMs } from "@core/proactive/nudge";
import {
  isCheckinsStop,
  isProactiveResume,
  isProactiveStop,
} from "@core/proactive/words";
import { consentWithdrawalIn } from "@core/rights/consent";
import {
  pauseRequestIn,
  privacyRequestIn,
  receiptIdAskedFor,
  rightsRequestIn,
} from "@core/rights/requests";
import { isStopRequest } from "@core/turn/onboarding";
import { presenceLimits } from "@core/presence/latest";
import { storePeriods } from "@core/rights/store-periods";
import { spendWindowEnd } from "@core/telemetry/spend";
import { adapterRegistry } from "@compose/registry";
import { linkFamilies } from "../pages/link-registry";
import {
  appConnections,
  chatFeedback as chatFeedbackSetting,
  closedBeta,
  servingHost as servingHostSetting,
} from "@config/settings";

export interface CodeFact {
  /** The fact, in words. */
  readonly fact: string;
  /** Where it lives. */
  readonly rests: string;
  /** Undefined while the fact holds; otherwise what the code says now. */
  readonly check?: () => string | undefined;
  /** Tests that exercise that code and fail when it changes: "path › exact test name". */
  readonly heldBy?: readonly string[];
}

// Reading the code ---------------------------------------------------------------------------

/** A module's private number, read from its source: `const workKeepMs = 48 * 3_600_000;`. */
function numberIn(file: string, name: string) {
  const line = new RegExp(`const ${name} = ([0-9_ *]+);`, "u").exec(
    readFileSync(file, "utf8")
  )?.[1];
  if (line === undefined) return undefined;
  return line
    .split("*")
    .map((part) => Number(part.trim().replaceAll("_", "")))
    .reduce((product, each) => product * each, 1);
}

/** Each approval name `slotApproval` is given with `always: true`, across the agent's tools. */
function alwaysAsking() {
  const names = new Set<string>();
  for (const file of readdirSync("agent/tools")) {
    if (!file.endsWith(".ts")) continue;
    const source = ts.createSourceFile(
      file,
      readFileSync(`agent/tools/${file}`, "utf8"),
      ts.ScriptTarget.Latest,
      true
    );
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "slotApproval"
      ) {
        const [name, options] = node.arguments;
        const always =
          options !== undefined &&
          ts.isObjectLiteralExpression(options) &&
          options.properties.some(
            (property) =>
              ts.isPropertyAssignment(property) &&
              ts.isIdentifier(property.name) &&
              property.name.text === "always" &&
              property.initializer.kind === ts.SyntaxKind.TrueKeyword
          );
        if (name && ts.isStringLiteral(name) && always) names.add(name.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return names;
}

/**
 * Each named exception `exceptionWaivers` in core/control-plane/decide.ts lets waive `training`,
 * read from its source (the AST, as `alwaysAsking` reads the tools), so a new waiver shows here.
 */
function trainingWaivedBy() {
  const file = "core/control-plane/decide.ts";
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true
  );
  const ids: string[] = [];
  let found = false;
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "exceptionWaivers" &&
      node.initializer !== undefined &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      found = true;
      for (const property of node.initializer.properties) {
        if (
          !ts.isPropertyAssignment(property) ||
          !ts.isArrayLiteralExpression(property.initializer)
        ) {
          continue;
        }
        const id =
          ts.isStringLiteral(property.name) || ts.isIdentifier(property.name)
            ? property.name.text
            : undefined;
        const waivesTraining = property.initializer.elements.some(
          (element) =>
            ts.isStringLiteral(element) && element.text === "training"
        );
        if (id !== undefined && waivesTraining) ids.push(id);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { found, ids };
}

/** Every source file under these folders, tests left out. */
function sourceFilesUnder(roots: readonly string[]) {
  return roots.flatMap((root) =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/u.test(entry.name))
      .map((entry) => `${entry.parentPath}/${entry.name}`)
      .filter((path) => !/(?:^|\/)tests?\/|\.test\.tsx?$/u.test(path))
  );
}

const codeRoots = ["core", "agent", "db", "compose", "adapters", "app"];

/** Every file under these folders, of any kind (a shell script, a manifest), tests left out. */
function filesUnder(roots: readonly string[]) {
  return roots.flatMap((root) =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => `${entry.parentPath}/${entry.name}`)
      .filter(
        (path) => !/(?:^|\/)(?:tests?|node_modules)\/|\.test\.tsx?$/u.test(path)
      )
  );
}

/** Files as one sorted list, to compare with what a search found. */
const exactly = (...files: string[]) => files.toSorted().join();

/** How many times a file matches a pattern. */
const count = (file: string, pattern: RegExp) =>
  readFileSync(file, "utf8").match(pattern)?.length ?? 0;

/** A line that runs the replay (`ctl … rights replay-erasures`), not a comment or a message. */
const runsReplay =
  /\bctl\b(?:\s+"[^"]*"|\s+\$\S+)?\s+rights\s+replay-erasures\b/u;

/**
 * Every file that runs the replay of deletions, wherever it is and whatever kind of file it is:
 * the agent, the composition, the app, the deploy folder's scripts and manifests, and the scripts
 * outside `ctl`, which defines the command (the fix stage, cold finding 5: `.sh` files were not read).
 */
export function replayRunners() {
  return filesUnder(["agent", "compose", "app", "deploy", "scripts"])
    .filter((file) => !file.startsWith("scripts/ctl/"))
    .filter((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .some(
          (line) => !/^\s*(?:#|\/\/|\*)/u.test(line) && runsReplay.test(line)
        )
    )
    .toSorted();
}

/** Files allowed to run the replay, each with why none of them is a real restore running it. */
export const replayDrills = {
  "deploy/backup/drill.sh":
    "the restore drill, on made-up data in throwaway servers, which checks the replay works",
} as const;

/**
 * Who may read a place out of a message's body, and what each keeps of it (the founders' answer
 * F9, ruling R12): a new reader fails until it is named here, with what it keeps.
 */
const sentPlaceReaders = {
  "core/turn/inbound-body.ts":
    "writes it into the message body, and reads it back",
  "agent/lib/presence/parking.ts":
    "a parking spot they asked it to remember, kept a day",
  "agent/tools/set_time_zone.ts": "keeps the time zone it gives, not the place",
} as const;

/** What `healthPolicyPage.body.4` says is kept of where someone is, read from the code. */
function locationKept() {
  const hourMs = 3_600_000;
  const schema = readFileSync("db/schema/presence.ts", "utf8");
  const store = readFileSync("db/services/presence.ts", "utf8");
  const files = sourceFilesUnder(codeRoots);
  const writers = files.filter((file) =>
    readFileSync(file, "utf8").includes("shared a location:")
  );
  const readers = files.filter(
    (file) =>
      readFileSync(file, "utf8").includes("sharedLocationsOfBody") &&
      !Object.hasOwn(sentPlaceReaders, file)
  );
  const healthReadsPlace = files.filter(
    (file) =>
      /health/iu.test(file) &&
      /from "[^"]*(?:presence|living)[^"]*"/u.test(readFileSync(file, "utf8"))
  );
  return [
    ...(/presencePoints = pgTable\(\s*"presence_points",\s*\{\s*userId: text\("user_id"\)\s*\.primaryKey\(\)/u.test(
      schema
    )
      ? []
      : [
          "presence_points is no longer one row a person (user_id its primary key)",
        ]),
    ...(/onConflictDoUpdate\(\{\s*target: presencePoints\.userId/u.test(store)
      ? []
      : ["a live share's move no longer writes over the person's one point"]),
    ...(/delete\(presencePoints\)\.where\(lte\(presencePoints\.until/u.test(
      store
    )
      ? []
      : ["the sweep no longer deletes a point once its share has ended"]),
    ...(/history: boolean\("history"\)\.notNull\(\)\.default\(false\)/u.test(
      schema
    )
      ? []
      : ["location history is no longer off until they turn it on"]),
    ...(presenceLimits.historyKeepsMs === 24 * hourMs
      ? []
      : [
          `history keeps a point ${String(presenceLimits.historyKeepsMs)} ms, not 24 hours`,
        ]),
    ...(presenceLimits.historyEveryMs >= 60_000 &&
    presenceLimits.historyEveryMs <= 10 * 60_000
      ? []
      : [
          `history keeps a point every ${String(presenceLimits.historyEveryMs)} ms, not every few minutes`,
        ]),
    ...(presenceLimits.parkedKeepsMs === 24 * hourMs
      ? []
      : [
          `a parking spot is kept ${String(presenceLimits.parkedKeepsMs)} ms, not a day`,
        ]),
    ...(writers.join() === "core/turn/inbound-body.ts"
      ? []
      : [
          `a sent place is written outside the message body: ${writers.join(", ")}`,
        ]),
    ...(readers.length === 0
      ? []
      : [
          `a sent place is read where no entry says what is kept: ${readers.join(", ")}`,
        ]),
    ...(healthReadsPlace.length === 0
      ? []
      : [
          `a health module reads where someone is: ${healthReadsPlace.join(", ")}`,
        ]),
  ];
}

/** The names in `notForTheOverlay`, the features FD1 never turns on for the founders. */
function notForTheOverlay() {
  const source = readFileSync("core/control-plane/overrides.ts", "utf8");
  const from = source.indexOf("const notForTheOverlay");
  const list = source.slice(from, source.indexOf("]);", from));
  return new Set(
    [...list.matchAll(/"([A-Za-z]+)"/gu)].map((match) => match[1])
  );
}

/**
 * Every input `decideInbound` takes, the switch on and off, and the first one it reads that no
 * named way in explains, or none. A way in is `named` (a confirmed sender on their list),
 * `forwarded` (a mailbox on their list forwarded it) or `answers` (it came to the reply address of
 * a mail sent for them, from a confirmed sender). The sentence over the agent's address says which
 * of these it reads, so a new way in the code fails here until the sentence names it too.
 */
function inboundReadOutsideOf(ways: {
  readonly named?: boolean;
  readonly forwarded?: boolean;
  readonly answers?: boolean;
}) {
  const both = [false, true] as const;
  const kinds = [
    undefined,
    "auto-replied",
    "auto-generated",
    "auto-notified",
    "other",
  ] as const;
  for (const featureOn of both)
    for (const listed of both)
      for (const senderAuth of ["pass", "fail", "none"] as const)
        for (const autoSubmitted of both)
          for (const autoSubmittedKind of kinds)
            for (const forwardedByThem of both)
              for (const replyFromRecipient of both)
                for (const answersOurMail of both) {
                  const input = {
                    featureOn,
                    listed,
                    senderAuth,
                    autoSubmitted,
                    autoSubmittedKind,
                    forwardedByThem,
                    replyFromRecipient,
                    answersOurMail,
                  };
                  const verdict = decideInbound(input);
                  if (verdict.action === "turn_away") continue;
                  const confirmed = senderAuth === "pass";
                  const explained =
                    featureOn &&
                    ((ways.named === true && listed && confirmed) ||
                      (ways.forwarded === true && forwardedByThem) ||
                      (ways.answers === true &&
                        confirmed &&
                        (replyFromRecipient || answersOurMail)));
                  if (!explained)
                    return `${verdict.action} for ${JSON.stringify(input)}`;
                }
  return undefined;
}

/** Words that say the vendor's own terms govern learning from, or improving with, what it gets. */
const saysItMayLearn = /\b(?:train|learn|improv)/iu;

const markets = Object.entries(controlPlane.markets);

const missing = (what: readonly string[]) =>
  what.length === 0 ? undefined : what.join("; ");

// The facts ----------------------------------------------------------------------------------

export const facts = {
  neverTrains: {
    fact: "Every market in the shipped file requires vendors that do not train on content by default (`requireNoTraining`), and the plane refuses one that does unless its opt-out is on record",
    rests:
      "config/control-plane.ts `launchDataPolicy` and every market's `dataPolicy`; `checkTraining` in core/control-plane/decide.ts",
    check: () =>
      missing(
        markets
          .filter(([, market]) => !market.dataPolicy.requireNoTraining)
          .map(([id]) => `${id} does not require no training`)
      ),
    heldBy: [
      "tests/compliance/public-record.test.ts › require no training only while every place that can open does",
    ],
  },
  trainingWaivers: {
    fact: "A named exception that may waive training (a messaging app, a seller you chose) is shown with words that say its own terms govern whether it learns from what it gets",
    rests:
      "`exceptionWaivers` in core/control-plane/decide.ts; `exceptionWords` in config/public-pages.ts (the founders' answer F6, 2026-11-19)",
    check: () => {
      const { found, ids } = trainingWaivedBy();
      if (!found) return "exceptionWaivers is no longer in decide.ts";
      const words: Readonly<Record<string, string>> =
        publicPages.exceptionWords;
      return missing(
        ids.flatMap((id) => {
          const row = words[id];
          if (row === undefined) {
            return [`${id} waives training and has no exceptionWords row`];
          }
          return saysItMayLearn.test(row)
            ? []
            : [
                `exceptionWords.${id} waives training but its words do not say its own terms govern learning from what it gets`,
              ];
        })
      );
    },
  },
  agentMailKeeps: {
    fact: "The assistant's mail store keeps, per kind: for a reply, its title, sender and subject, and its words only while it is untold (the write that marks it told strips them, and the sweep strips any untold at 2 days); for other mail, its subject as its title; for an order, a trip or a bill, receipt fields only. Never the mail's body",
    rests:
      "`replyFiling` in core/agent-mail/replies.ts; `groundedFiling` and `filedFactsSchema` in core/agent-mail/filing.ts; `markFiledNotified` and `stripUntoldReplyWords` in db/services/agent-mail.ts; `retryFiledNotices` in agent/lib/agent-mail/inbound.ts; migration 0073 (the founders' answer F20 with ruling R4, 2026-11-19)",
    check: () => {
      const body = "Sure, 10pm is fine.";
      const reply = replyFiling({
        fromName: "Ana Host",
        from: "ana@host.example",
        subject: "Re: Arriving late",
        text: `${body}\n\nOn Mon, someone <a@b.example> wrote:\n> We will be late.`,
      });
      const other = groundedFiling({
        proposal: undefined,
        subject: "A note about the garden",
        text: "The body of a mail nobody filed.",
      });
      const order = groundedFiling({
        proposal: parseProposal(
          JSON.stringify({
            kind: "order",
            vendor: "Shop Example",
            reference: "SE-1",
            amount: "$5.00",
          })
        ),
        subject: "Your Shop Example order",
        text: "Shop Example order SE-1, total $5.00. The body of the mail.",
      });
      const service = readFileSync("db/services/agent-mail.ts", "utf8");
      const sweep = readFileSync("agent/lib/agent-mail/inbound.ts", "utf8");
      const markTold = service.slice(
        service.indexOf("export async function markFiledNotified<"),
        service.indexOf("export async function stripUntoldReplyWords<")
      );
      return missing([
        ...Object.keys(reply.facts)
          .filter(
            (key) => !["title", "sender", "subject", "words"].includes(key)
          )
          .map((key) => `a reply keeps ${key}`),
        ...(reply.facts.words === body
          ? []
          : ["a reply no longer holds its words for the line"]),
        // The facts are sealed at rest (DAR3), so the write that marks it told takes the words out
        // in code, in the same `set`, under the row's lock: no moment a told reply still holds them.
        ...(/notifiedAt: sql`now\(\)`,\s*facts: withoutWords\(/u.test(
          markTold
        ) && /key !== "words"/u.test(service)
          ? []
          : ["marking a filing told no longer strips a reply's words"]),
        ...(/stripUntoldReplyWords\(db/u.test(sweep)
          ? []
          : ["the sweep no longer strips an untold reply's words at its edge"]),
        ...Object.keys(other.facts)
          .filter((key) => key !== "title")
          .map((key) => `other mail keeps ${key}`),
        ...(other.facts.title === "A note about the garden"
          ? []
          : ["other mail's title is no longer its subject"]),
        ...Object.keys(order.facts)
          .filter((key) => ["sender", "subject", "words"].includes(key))
          .map((key) => `an order keeps ${key}`),
        ...[reply, other, order].flatMap((filing) =>
          JSON.stringify(filing.facts).includes("The body of")
            ? [`a ${filing.kind} keeps its body`]
            : []
        ),
      ]);
    },
    heldBy: [
      "tests/agent-mail/reply-relay.test.ts › reaches the chat once with what they wrote, and the store then keeps no words",
      "tests/agent-mail/reply-relay.test.ts › waits out quiet hours with its words kept, then says them once and keeps them no longer",
      "tests/agent-mail/reply-relay.test.ts › says nothing of a reply untold past 2 days, and its words are gone",
      "tests/agent-mail/migration-0073.test.ts › strips the words of replies told or past 2 days, and nothing else",
    ],
  },
  // The founders' answer F9 (ruling R12): what is kept of where someone is, and that health reads none of it.
  newestPointOnly: {
    fact: "A live share keeps one point a person, the newest, written over by each move and gone once the share ends; history is off until they turn it on, and then keeps a point every few minutes, each for 24 hours; a parking spot is kept a day; a place sent in a message is written only into that message's body, and read out of it only for a parking spot or a time zone; and no health module reads any of these",
    rests:
      "`presencePoints` and `presenceSettings` in db/schema/presence.ts; `savePresence` and `purgePresence` in db/services/presence.ts; `presenceLimits` in core/presence/latest.ts; `sharedLocationsOfBody` in core/turn/inbound-body.ts (the founders' answer F9, ruling R12, 2026-11-19)",
    check: () => missing(locationKept()),
    heldBy: [
      "tests/agent/presence/parking.test.ts › holds a live share's newest point only, and nothing once it ends",
      "tests/agent/presence/parking.test.ts › keeps a point every few minutes only once history is on, and off deletes them",
      "tests/agent/presence/parking.test.ts › says plainly when it has nothing, and a pin goes after a day",
    ],
  },
  // Ruling R12 of the first fixes round (W31, decision KX14): after a share, the city may be kept as
  // an ordinary memory line, which the memory page shows and a forget removes.
  cityKeptAfterShare: {
    fact: 'Once a location comes after the Share location ask, the reply model is told to keep only the city it is in, with the memory tool, as "Usually around <city>": an ordinary memory line, shown on the memory page and removed like any other; nothing else of the share is kept by it',
    rests:
      "the result note of agent/tools/ask_location.ts; `save_memory` in agent/lib/profile-memory.ts (a memory line like any other)",
    heldBy: [
      "tests/agent/tools/ask-location.test.ts › guesses no country where it keeps no city, and still keeps the city a share shows (KX14)",
    ],
  },
  // The founders' answer F13 (rulings R3, R8): the waitlist's chat hold, its stop and its notice.
  heldChatStop: {
    fact: "A stop said in the chat a place was held from takes that place off the list at once, by the chat or by the number, writes consent.revoked, and says placeForgotten; a hold in a chat keeps the chat sealed, and a page join leaves it",
    rests:
      "`heldPlaceForgotten` in agent/lib/rights/door.ts; `leaveWaitlistByChat` and `joinWaitlist`'s `chat` in db/services/waitlist.ts; `holdAPlace` in agent/lib/messaging/admission.ts; migration 0073",
    heldBy: [
      "tests/waitlist/stop-in-held-chat.test.ts › forgets a Telegram hold by its chat, with no number in the stop",
      "tests/waitlist/stop-in-held-chat.test.ts › forgets an iMessage hold, found by the chat or by the number it came from",
      "tests/waitlist/stop-in-held-chat.test.ts › keeps the place when the ledger's key is missing, and the message brought back takes it (R14)",
      "tests/waitlist/stop-in-held-chat.test.ts › keeps the place when the delete fails, and the message brought back takes it (R14)",
      "tests/waitlist/stop-in-held-chat.test.ts › takes the place and marks the message answered together, so one that fails to be marked is done again (R14)",
      "tests/agent/messaging/held-place-chat.test.ts › keeps a Telegram hold's channel, sealed chat and subject, and its stop finds it",
      "tests/waitlist/notify.test.ts › keeps the chat when the page join comes after the chat hold",
      "tests/waitlist/notify.test.ts › keeps no number or address in clear",
    ],
  },
  waitlistNoticeLocked: {
    fact: "The waitlist's one notice goes only from `pnpm ctl waitlist notify`, only to a market at live, only while that market's sign-off is in force, only for the count a dry run showed, on the chat the place was held from, once, and the row then goes",
    rests:
      "`runWaitlistNotify` in scripts/ctl/waitlist.ts, registered in scripts/ctl/commands.ts; config/regimes/waitlist-notice.json",
    heldBy: [
      "tests/waitlist/notify.test.ts › sends nothing without counsel's sign-off for that market, even with --send",
      "tests/waitlist/notify.test.ts › sends nothing where the market is not open to everyone, whatever counsel said",
      "tests/waitlist/notify.test.ts › is a dry run unless asked, and sends only for the count it was shown",
      "tests/waitlist/notify.test.ts › takes the row, puts it on the record, sends once on the chat it was held from, and deletes it",
      "tests/waitlist/notify.test.ts › never sends again to a row a crashed run took, and lets it go",
      "tests/waitlist/notify-entry.test.ts › is named by nothing that runs on its own: no agent code, route, schedule or composition",
    ],
  },
  waitlistKeeps: {
    fact: "Where a market keeps a list, a declined handle leaves only its hash, the country and the time, for 12 months; a number left on the list is kept sealed with a digest of the words agreed, for 12 months or until it is taken off, and the ledger keeps that the consent ended; where a place is held or barred, nothing is kept",
    rests:
      "the door's decline record (core/compliance/gate.ts); `joinWaitlist`, `leaveWaitlist` and `purgeWaitlist` in db/services/waitlist.ts; app/waitlist/join and app/waitlist/leave",
    heldBy: [
      "tests/compliance/gate.test.ts › keeps a hash, a country and a time, for 12 months",
      "tests/waitlist/routes.test.ts › keeps the number sealed, with a digest of the words on the page",
      "tests/waitlist/routes.test.ts › keeps it for 12 months",
      "tests/waitlist/routes.test.ts › takes a number off, and the ledger keeps that the consent ended",
      "tests/waitlist/routes.test.ts › leaves nothing once a market goes on hold, the moment the row is set",
      "tests/waitlist/routes.test.ts › takes what is past its date, and what a closed market holds, and nothing else",
    ],
  },
  waitlistEmailOnce: {
    fact: "An email left on the waitlist page is optional, the sign-up page asks one of everyone and keeps it only where it puts the number on the list (OBW2), and either is kept sealed under a key of its own; a blank field keeps nothing and leaves the one kept; the address is bound when the entry is made, and a later join neither adds nor replaces one (OBR5); none is kept while the number holds a place; `beta accept` takes it off the row in the same transaction that gives the place and shows it to the founders by its first letter and domain alone, marked not proven to be the number's (OBR6); with `--send` the acceptance goes to it first from the product's own sender, only where the person's own market's data policy lets the mail vendor serve, and it is deleted once that mail has gone (CBA14); a place not given leaves it; and it goes with the row when the number is taken off or its 12 months end",
    rests:
      "`joinWaitlist` (`email`, `emailKey`, the placed check) and `openWaitlistEmail` in db/services/waitlist.ts; `acceptFromWaitlist` and `acceptanceEmailOf` in db/services/beta.ts; `pnpm ctl beta accept` and `beta resend` in scripts/ctl/beta.ts; `leaveWaitlist` and `purgeWaitlist` delete the row (decisions CBT8, CBT20, CBA14, OBR5, OBR6)",
    heldBy: [
      "tests/waitlist/routes.test.ts › keeps no email when the field is blank, adds none by a later join, and an email sealed when the entry is made with one (OBR5)",
      "db/tests/closed-beta.test.ts › keeps nothing when it is left out, adds none by a later join, and keeps the one it had when joined again blank (OBR5)",
      "db/tests/closed-beta.test.ts › keeps the first email when the number joins again with another: the address is bound when the entry is made (OBR5)",
      "db/tests/closed-beta.test.ts › keeps no email a later join brings, while the place it was for is open or once it is gone (OBR5)",
      "db/tests/closed-beta.test.ts › is gone in the transaction that gives the place, even if nothing runs after it (CBT20)",
      "db/tests/closed-beta.test.ts › stays when no place is given, and is nothing when there was none",
      "db/tests/closed-beta.test.ts › goes with the row when the number is taken off the list",
      "scripts/ctl/tests/closed-beta.test.ts › gives the place by reference, shows the address by its first letter and domain alone, marked unproven, sends nothing, and deletes it (CBT20, OBR6)",
      "scripts/ctl/tests/closed-beta.test.ts › has deleted the address even if the command stops right after the place is given",
      "scripts/ctl/tests/closed-beta.test.ts › never takes a stranger's email typed later with someone's number: the address is bound when the entry is made (OBR5)",
      "scripts/ctl/tests/closed-beta.test.ts › sends the acceptance email from the product's own sender with --send, before the address goes, on the ledger by a hash of it (CBA14)",
      "scripts/ctl/tests/closed-beta.test.ts › refuses --send where the person's own market's data policy keeps the mail vendor out, changing nothing (OBR6)",
      "tests/waitlist/routes.test.ts › takes what is past its date, and what a closed market holds, and nothing else",
    ],
  },
  signUpForm: {
    fact: "The sign-up page asks the mobile number alone and shows no way into a chat until its server has read it and, where a code by text is on, the right six-digit code has come back: the code is kept only as a hash, works once in the page that asked for its minutes, and the right one seals the number beside a fresh chat link for `signUpCode.linkMinutes`, until the yes of the chat that opened it, under words naming it masked, takes it, and the minute's sweep deletes it once the link has run out; that chat is let in on it and does not keep it (its identity's `phone_e164` stays empty, its method `page_code`); codes are counted by a keyed hash of the number; where the number's market is not open to them, it keeps nothing until its box is ticked, then puts the number on the waitlist through `joinWaitlist`, sealed, with an email only where one was added, only where the market keeps a list, and answers no link; where it is open, it keeps the visit and not the email",
    rests:
      "`signUpGaps` and `emailOf` in core/portal/form.ts; `codeMayGoTo` in core/portal/code.ts; db/services/sign-up-code.ts; the `prepare`, `start`, `code` and `verify` routes in agent/channels/portal.ts; the page's script in app/_portal/script.ts; `admit` in agent/lib/messaging/admission.ts; `purgeEndedSignUpCodes` in the messaging sweep (decisions OBW1, OBW2, SMS1 to SMS5, SMS10)",
    heldBy: [
      "tests/agent/channels/portal-start.test.ts › keeps nothing and hands over nothing without a valid number",
      "tests/agent/channels/portal-start.test.ts › where the market is not open to the number, asks for the box, keeping nothing until it is ticked",
      "tests/agent/channels/portal-start.test.ts › then puts the number on the waitlist with its email, sealed by the waitlist's join, and answers no link",
      "tests/agent/channels/portal-start.test.ts › puts a number on the waitlist with no email where none was given",
      "tests/agent/channels/portal-start.test.ts › where it is open to them, keeps the visit with the number's hash and the name, and answers the links",
      "tests/agent/channels/portal-code.test.ts › sends six digits to the typed number and keeps no visit and no link before the code",
      "tests/agent/channels/portal-code.test.ts › on the right code, answers a fresh start link whose proof is the typed number, kept beside it",
      "db/tests/sign-up-code.test.ts › keeps neither the code nor the page's token, only hashes",
      "db/tests/sign-up-code.test.ts › works only in the page that asked, and only for the number it was sent to",
      "db/tests/sign-up-code.test.ts › runs out after its minutes",
      "db/tests/sign-up-code.test.ts › is sealed, never the number in the clear",
      "db/tests/sign-up-code.test.ts › is taken once, by whichever chat comes first",
      "tests/agent/messaging/telegram.test.ts › admits on that yes, keeps the number off the chat, and marks them to be asked their name",
      "tests/agent/messaging/telegram.test.ts › is gone within a minute of its link running out, taken or not",
      "app/_portal/_tests/phone.test.ts › shows no chat link, QR code or deep link on any device before the number, asks no name, and says what is missing",
    ],
  },
  consentStartsAChat: {
    fact: "The sign-up line above the button says the tap starts a chat and points to the Terms, which say how it works, and never that the person agrees to them (no code records an agreement); India's also asks the person to confirm they are 18 or older; the digest kept is of that line as shown",
    rests:
      "`consentAttest` and `consentPlain` in core/portal/copy.ts; `consentLine` in app/_portal/page.ts; `consentLineOf` in agent/channels/portal.ts (the founders' answer F8, 2026-11-19; ruling R10, 2026-11-20)",
    check: () => {
      const { consentAttest, consentPlain } = controlPlane.copy.portal;
      const faults: string[] = [];
      for (const [key, line] of Object.entries({
        consentAttest,
        consentPlain,
      })) {
        if (/\bagree/iu.test(line)) {
          faults.push(`${key} says the person agrees to the Terms`);
        }
        if (!line.includes("you start a chat")) {
          faults.push(`${key} no longer says the tap starts a chat`);
        }
        if (!line.includes("{{terms}} say how it works")) {
          faults.push(`${key} no longer points to the Terms as how it works`);
        }
      }
      if (!consentAttest.includes("confirm you're 18 or older")) {
        faults.push("consentAttest no longer asks to confirm the age");
      }
      return missing(faults);
    },
    heldBy: [
      "app/_portal/_tests/page.test.ts › says every line from config with the product's name in it, and keeps the labels the tests find",
      "tests/agent/channels/portal-consent.test.ts › keeps the digest of the line the page showed on the iMessage button's tap, which starts a chat and agrees to nothing",
    ],
  },
  inviteOnly: {
    fact: "No market in the shipped file stands at `live`: a place is internal, beta (by invite), waitlist, hold or deny",
    rests: "config/markets.ts and `specifics` in config/control-plane.ts",
    check: () =>
      missing(
        markets
          // The development market serves nobody and is on no page (`devOnly`).
          .filter(([, market]) => market.status === "live" && !market.devOnly)
          .map(([id]) => `${id} stands at live`)
      ),
  },
  // The UI round (rulings R1 and R6): "access is opening gradually" said to someone not let in yet.
  opensGradually: {
    fact: "Access opens place by place through each market's status: no market but the development one stands at live, and some stand where they can still open (waitlist, internal or beta), so it is not shut everywhere either",
    rests:
      "every market's `status` in config/markets.ts and `specifics` in config/control-plane.ts; `marketStanding` in core/compliance",
    check: () => {
      const real = markets.filter(([, market]) => !market.devOnly);
      return missing([
        ...real
          .filter(([, market]) => market.status === "live")
          .map(([id]) => `${id} stands at live`),
        ...(real.some(([, market]) =>
          ["waitlist", "internal", "beta"].includes(market.status)
        )
          ? []
          : ["no market can still open: nothing is opening"]),
      ]);
    },
  },
  // The UI round (R6): the sign-up page offers to hold a place only where a sent hold is kept.
  holdKeptWhereOffered: {
    fact: 'The sign-up page offers the chat hold only in a state whose market keeps a list (a beta market declines with a list, and a waitlist or internal one without a list shows as held, with no hold), and says the person is on the list only once `holdAPlace` kept the place (`outcome: "waitlisted"`)',
    rests:
      "`publicStateOf` and `offersWaitlist` in core/portal/gate.ts; `declineModeOf` and `waitlistAnswer` in core/compliance/blocks.ts; `holdAPlace` and `declinedWithVisit` in agent/lib/messaging/admission.ts; the page's done states in app/_portal/script.ts",
    check: () =>
      missing(
        markets
          .filter(([, market]) => !market.devOnly)
          .filter(([, market]) => {
            const mode = declineModeOf(market, market.status);
            const shown = publicStateOf({
              standing: market.status,
              declineMode: mode,
            });
            return (
              (shown === "invite_only" || shown === "waitlist") &&
              mode !== "waitlist"
            );
          })
          .map(
            ([id]) =>
              `${id} offers a hold on the sign-up page but keeps no list, so a sent hold is not kept`
          )
      ),
    heldBy: [
      "tests/agent/messaging/held-place-chat.test.ts › keeps a Telegram hold's channel, sealed chat and subject, and its stop finds it",
      "tests/agent/messaging/held-place-chat.test.ts › keeps an iMessage hold's thread and its routing hint",
    ],
  },
  moneyInTesting: {
    fact: "No market has a rail that moves money on (`payments.railsAt` is empty everywhere); `pnpm ctl payment-rails` is the one way one comes on",
    rests: "every market's `payments` in config/control-plane.ts (BK13)",
    check: () =>
      missing(
        markets
          .filter(([, market]) => market.payments.railsAt.length > 0)
          .map(([id]) => `${id} has a money rail on`)
      ),
    heldBy: [
      "tests/control-plane/tool-chokepoints.test.ts › asks a person before it runs, every time, with no model and no standing rule in between",
    ],
  },
  googleReadsFirst: {
    fact: "A first Google connection asks only for reading; anything more is asked when a tool needs it",
    rests: "`firstAbilitiesOf` and `readAbilities` in core/ports/connector.ts",
    check: () =>
      missing(
        firstAbilitiesOf("google")
          .filter((ability) => !ability.endsWith(".read"))
          .map((ability) => `a first Google link asks for ${ability}`)
      ),
  },
  googleWritesAsk: {
    fact: "Sending mail, sending drafts, every calendar write, removing a task and writing into an existing Drive file always ask (`always: true`)",
    rests:
      "the `slotApproval` calls in agent/tools/gmail.ts, triage.ts, calendar.ts, tasks_google.ts and drive.ts",
    check: () => {
      const asks = alwaysAsking();
      return missing(
        [
          "gmail-send",
          "mail-send-drafts",
          "calendar-create-event",
          "calendar-update-event",
          "calendar-delete-event",
          "google-tasks-delete",
          "drive-add-rows",
          "drive-add-text",
        ]
          .filter((name) => !asks.has(name))
          .map((name) => `${name} no longer always asks`)
      );
    },
  },
  workCardsTwoDays: {
    fact: "The work desk keeps an email's card and a draft it wrote for 48 hours",
    rests:
      "`workKeepMs` in db/services/work.ts, from `storePeriods.workCardHours` in core/rights/store-periods.ts (PT13)",
    check: () => {
      const reads = readFileSync("db/services/work.ts", "utf8").includes(
        "const workKeepMs = storePeriods.workCardHours * 3_600_000;"
      );
      const hours: number = storePeriods.workCardHours;
      return reads && hours === 48
        ? undefined
        : `workKeepMs is not storePeriods.workCardHours, or that is ${String(storePeriods.workCardHours)} hours, not two days`;
    },
  },
  disconnectDeletes: {
    fact: "Disconnecting deletes the work cards, filed items and deal-flow runs, and the drafts and the style note go by cascade with the connection",
    rests: "db/services/disconnect.ts; db/schema/work.ts",
    check: () => {
      const disconnect = readFileSync("db/services/disconnect.ts", "utf8");
      const schema = readFileSync("db/schema/work.ts", "utf8");
      return missing([
        ...(disconnect.includes(".delete(workCards)")
          ? []
          : ["disconnect no longer deletes work cards"]),
        ...(/onDelete\("cascade"\)/u.test(schema)
          ? []
          : ["work drafts and style notes no longer go with the connection"]),
      ]);
    },
  },
  breakGlassWeek: {
    fact: "An operator's break-glass grant to read a conversation lasts at most 168 hours, with a reason, on the ledger",
    rests: "`longestGrantHours` in scripts/ctl/rights.ts",
    check: () => {
      const hours = numberIn("scripts/ctl/rights.ts", "longestGrantHours");
      return hours !== undefined && hours <= 168
        ? undefined
        : `longestGrantHours is ${String(hours)}, more than a week`;
    },
  },
  trustLinked: {
    fact: "The trust page's address is a link shape the code builds, held by the link guard to open everywhere it is sent",
    rests:
      "agent/lib/messaging/onboarding.ts, text-first.ts; tests/pages/link-registry.ts",
    check: () =>
      linkFamilies.some((family) =>
        family.sites.includes(
          "agent/lib/messaging/onboarding.ts origin ${}/trust"
        )
      )
        ? undefined
        : "the trust link is no longer a checked link shape",
  },
  capabilities: {
    fact: "The tools the site names are in the tools table and on for the founders, who are the ones using it (a switch a tool needs is on at `internal`, FD1): mail, its triage and drafted replies, finding a time and the invite, reminders, web search, the browser and its live view, documents, pages, videos, the memory page and deleting everything",
    rests:
      "config/tools.ts (WX2); FD1's overlay in core/control-plane/overrides.ts; `featureOnIn` in core/control-plane/decide.ts",
    check: () => {
      // The founders' place stands at `internal` by a stored row, never in the file, so the
      // overlay is asked of a plane with one market moved there.
      const founders = buildEffectiveControlPlane({
        file: controlPlane,
        declarations: [],
        layers: [
          {
            source: "env",
            entries: [{ path: "markets.in.status", value: "internal" }],
          },
        ],
      }).plane;
      return missing(
        [
          "gmail-search",
          "gmail-draft",
          "inbox-triage",
          "mail-draft-reply",
          "calendar-list-events",
          "calendar-find-times",
          "calendar-create-event",
          "schedules-create",
          "web_search",
          "run_browser",
          "share_live_view",
          "make_document",
          "make_page",
          "make_video",
          "request_memory_page",
          "delete_everything",
        ].flatMap((name) => {
          const entry = toolEntryOf(controlPlane, name);
          if (entry === undefined) return [`${name} is not in the tools table`];
          return entry.feature === undefined ||
            featureOnIn(founders, "in", entry.feature)
            ? []
            : [`${name} needs ${entry.feature}, which is off for the founders`];
        })
      );
    },
  },
  ownNumber: {
    fact: "An account is one person's, by one number: `user.phoneNumber` is unique, and a memory document belongs to that person's workspace and goes with it",
    rests: "db/schema/auth.ts `user`; db/schema/messaging.ts `memoryDocuments`",
    check: () => {
      const auth = readFileSync("db/schema/auth.ts", "utf8");
      const messaging = readFileSync("db/schema/messaging.ts", "utf8");
      const memory = messaging.slice(
        messaging.indexOf("export const memoryDocuments")
      );
      return missing([
        ...(auth.includes('phoneNumber: text("phoneNumber").unique()')
          ? []
          : ["a number is no longer one account's"]),
        ...(/workspaceId: text\("workspace_id"\)\.references\(\(\) => workspaces\.id, \{\s*onDelete: "cascade"/u.test(
          memory
        )
          ? []
          : ["a memory document no longer belongs to one person's workspace"]),
      ]);
    },
  },
  forgets: {
    fact: "Forgetting one thing or everything is code: `forgetWhatTheyAsked` and the `delete_everything` tool",
    rests: "agent/lib/memory/forget.ts; config/tools.ts",
    check: () =>
      readFileSync("agent/lib/memory/forget.ts", "utf8").includes(
        "export async function forgetWhatTheyAsked"
      ) && "delete_everything" in controlPlane.tools
        ? undefined
        : "forgetting is no longer where the site says",
  },
  healthQuietFirst: {
    fact: "A reminder or report it sends first that reads as health goes in the fixed words that say only that it is time",
    rests:
      "agent/lib/messaging/proactive.ts (`reminderWithoutHealth`, `reportWithoutHealth`)",
    check: () => {
      const proactive = readFileSync(
        "agent/lib/messaging/proactive.ts",
        "utf8"
      );
      return proactive.includes("reminderWithoutHealth") &&
        proactive.includes("reportWithoutHealth")
        ? undefined
        : "proactive sends no longer use the health-free words";
    },
  },
  clinicianNotice: {
    fact: "A sign of clinic work gets the fixed notice, and each case goes on a 30-day clock (`pnpm ctl cases`)",
    rests: "agent/lib/messaging/health.ts (`clinicianNotice`)",
    check: () =>
      readFileSync("agent/lib/messaging/health.ts", "utf8").includes(
        "copy.health.clinicianNotice"
      )
        ? undefined
        : "the clinician notice is no longer sent",
  },
  // Held by tests that run the code -----------------------------------------------------------
  recordFromWhatRuns: {
    fact: "/trust is worked out by `publicStatement` from the running plane and the declarations, each time it is asked",
    rests:
      "core/compliance/public-record.ts; web/components/trust/statement.tsx",
    heldBy: [
      "tests/trust/page.test.tsx › drops a vendor killed, and only that vendor",
      "tests/trust/page.test.tsx › changes the schedule when a period changes",
      "tests/compliance/public-record.test.ts › move when the config's words move",
    ],
  },
  noLawClaimed: {
    fact: "No page claims a law is met, and no policy page calls itself a draft or not in force, names a lawyer or carries a gap in brackets",
    rests: "config/public-pages.ts; app/trust/*; scripts/build-site.ts",
    heldBy: [
      "tests/trust/page.test.tsx › has none of them claim compliance with anything",
      "tests/trust/page.test.tsx › reads each as finished: no draft, no lawyer, no gap in brackets (R10)",
      "tests/trust/page.test.tsx › links each of them from the record, by their own names",
    ],
  },
  whereOpen: {
    fact: "Where it is open, and how many places are closed, by what the gate goes by",
    rests: "`publicStatement`'s `open` section",
    heldBy: [
      "tests/compliance/public-record.test.ts › counts by what the gate goes by, and a market held down is not open",
      "tests/trust/page.test.tsx › says plainly that it is open nowhere, as long as it is",
    ],
  },
  declines: {
    fact: "Outside an open market the gate says one line, at most once a period, with no link or capture where none is allowed",
    rests: "core/compliance/gate.ts and the door",
    heldBy: [
      "tests/compliance/gate.test.ts › says one line and no more, even after 30 days",
      "tests/compliance/gate.test.ts › replies at most once per handle per 30 days",
      "tests/compliance/gate.test.ts › says a decline with a page and asks nothing in the thread",
      "tests/compliance/gate.test.ts › gives someone listed nothing at waitlist",
    ],
  },
  vendorsNamed: {
    fact: "The vendors named are those the running stack can use, ready or in use as a market really opens",
    rests: "`publicStatement`'s vendors",
    heldBy: [
      "tests/compliance/public-record.test.ts › says who is ready and who is running, as a market really opens",
      "tests/compliance/public-record.test.ts › says which app a messaging vendor carries, and only for one",
      "tests/compliance/public-record.test.ts › lists what runs in an operator's account with a provider as a vendor, and says no vendor sees only the rest",
    ],
  },
  ownRuns: {
    fact: "What the deployment runs itself is kept apart from the sub-processors",
    rests: "`publicStatement`'s own section",
    heldBy: [
      "tests/compliance/public-record.test.ts › keeps what this deployment runs itself apart from the sub-processors",
    ],
  },
  locations: {
    fact: "Each vendor's own location as declared, the cell's own line and where the sealed backups are",
    rests: "the declarations; the cell's `backups` line (RBB3)",
    heldBy: [
      "tests/compliance/public-record.test.ts › states each vendor's own location, and adds none of its own",
      "tests/compliance/public-record.test.ts › names where the sealed backups are also kept, from the cell's own line (RBB3)",
      "tests/compliance/public-record.test.ts › states what is not known as not known",
    ],
  },
  exceptions: {
    fact: "The named exceptions in use, from the declarations",
    rests: "each declaration's `namedExceptions`",
    heldBy: [
      "tests/trust/page.test.tsx › names iMessage's and Telegram's passing through their platforms as exceptions",
    ],
  },
  schedule: {
    fact: "The retention schedule, its floors and who enforces each class, from the config",
    rests: "core/rights/retention.ts and the market's `retention`",
    heldBy: [
      "tests/compliance/public-record.test.ts › follows the config for a place that says nothing of its own",
      "tests/compliance/public-record.test.ts › moves when a market's period moves",
      "tests/compliance/public-record.test.ts › says a job enforces only what a job here really deletes",
      "tests/compliance/public-record.test.ts › does not say a job enforces what nothing in this application does",
    ],
  },
  keeps: {
    fact: "What each vendor keeps and trains on, and zero retention only where every model vendor has it",
    rests: "the declarations' `training` and `retention`; `checkTraining`",
    heldBy: [
      "tests/trust/page.test.tsx › says the model vendor keeps content, and for how long",
      "tests/trust/page.test.tsx › says how long TypeSafe keeps a person's words, where it reads them, and never that it keeps nothing: %s",
      "tests/trust/page.test.tsx › states a vendor's unknowns as unknown",
      "tests/compliance/public-record.test.ts › claims it only where the market asks, every model vendor has it active, and any sign-off holds",
      "tests/trust/page.test.tsx › does not say no training is required once one place stops requiring it",
    ],
  },
  disclosure: {
    fact: "It says it is an AI first, on a day's first message, after the reminder's hours, when sincerely asked and once in a group, in the market's words; a claim to be a person is taken out on the way",
    rests:
      "the turn's notices (core/turn), the market's `disclosure`, the outbound check",
    heldBy: [
      "tests/trust/page.test.tsx › changes the disclosure when its words change",
      "tests/compliance/gate.test.ts › sends a market's own disclosure, with no code",
      "tests/compliance/market-wiring.test.ts › puts the true thing where a claim to be a person was, and keeps the rest",
      "tests/agent/messaging/groups.test.ts › says once, plainly, that it is an AI and who it works for",
      "tests/agent/messaging/telegram.test.ts › is the disclosure, then the consent tap, and nothing reaches a model",
    ],
  },
  escalationDisclosure: {
    fact: "An escalation's complaint letter opens with no AI introduction and closes with the person's own line that an AI assistant helped write it; the exact words are shown first and go only on their [Send it] or their own paste",
    rests:
      "the escalation templates' closing (core/monitors/model.ts), the [Send it] digest check (agent/lib/monitors/errand-resolve.ts), ESW12 and ESW21",
    heldBy: [
      "tests/commerce/errand-resolution.test.ts › closes an escalation's words with their own line, and never opens them with an AI introduction (ESW12)",
      "tests/agent/monitors/errand-escalation.test.ts › offers IndiGo's nodal officer seven calendar days after their send, and its mail opens with no introduction, closes with their own line, and goes only on their [Send it]",
      "tests/agent/monitors/errand-escalation.test.ts › sends nothing where the framing as it goes would give one byte other than the body shown",
      "tests/agent/monitors/errand-escalation.test.ts › lodges the Helpline on their own tap and counts from then, and gives e-Jagriti only on their choice, its link and plain words, nothing drafted or sent",
      "db/tests/errand-close.test.ts › claims only the draft whose digest it names, once: a second [Send it] finds the first holding it",
      "db/tests/errand-close.test.ts › keeps a second tap, under a digest of its own, out by the place check on the locked row",
    ],
  },
  replies: {
    fact: "Where reading for the reply's shape and follow-ups run",
    rests: "`publicStatement`'s replies section; the market's features",
    heldBy: [
      "tests/compliance/public-record.test.ts › say where the read and follow-ups run, and nowhere a market is not serving",
    ],
  },
  injections: {
    fact: "The injection suite's counts and open gaps, read from its own record",
    rests: "core/compliance/injection-record.ts",
    heldBy: [
      "tests/trust/page.test.tsx › says what the injection suite found on this code, gaps included",
    ],
  },
  crisis: {
    fact: "The crisis protocol and each market's own line, from the config; the referral's words, its pause and its count",
    rests: "core/safety/crisis.ts and its callers",
    heldBy: [
      "tests/compliance/public-record.test.ts › publish the crisis protocol, and each market's own line",
      "tests/trust/page.test.tsx › changes a crisis line when a market's changes",
      "tests/agent/crisis-line.test.ts › says the market's line in the words it has always had, as a note from the conversation",
      "tests/agent/crisis-line.test.ts › says nothing where nobody has confirmed a line",
      "tests/compliance/market-wiring.test.ts › a referral a model gave on what nobody read counts and pauses",
      "tests/compliance/market-wiring.test.ts › on a crisis turn, a claim goes and the safety check beside it stays, with the referral sent once",
      "tests/trust/crisis-page.test.tsx › shows no number until a person has looked over one",
    ],
  },
  subprocessors: {
    fact: "The sub-processors, from the declarations, with the day each was last reviewed",
    rests: "the declarations' `vendor` and `dpa`",
    heldBy: [
      "tests/trust/page.test.tsx › lists sub-processors with the day each was last reviewed",
    ],
  },
  googleOffered: {
    fact: "Whether a Google tool is offered, from what is built and runs",
    rests: "`publicStatement`'s Google section",
    heldBy: [
      "tests/trust/page.test.tsx › says no Google tool is offered, while none is",
      "tests/trust/page.test.tsx › says Google tools are offered while one is built and runs",
      "tests/trust/page.test.tsx › stops saying so the moment a vendor reads a Google account",
    ],
  },
  // The web account's offer (the UI round, WEB-1 and WEB-2).
  accountOffersOnProof: {
    fact: "The web account offers a service only where the gate says it can be connected here and the address its link needs exists, and its connect mints a link only there",
    rests:
      "`offeredHere` in agent/channels/account.ts; `connectLink` in agent/lib/app/actions.ts",
    heldBy: [
      "tests/agent/account/routes.test.ts › offers every service the gate allows here and has an address for, in the connectors' order, Google first as a row of the one list (ACW2)",
      "tests/agent/account/routes.test.ts › never offers a provider the gate refuses here, not even greyed",
      "tests/agent/account/routes.test.ts › drops the key providers when there is no keys address, and keeps the rest",
      "tests/agent/account/routes.test.ts › sends a key provider with no keys address to say so, and mints nothing",
      "tests/agent/account/routes.test.ts › never offers Reconnect where the gate refuses it here: it says so, and offers the disconnect",
      "tests/agent/account/routes.test.ts › never offers Reconnect for a key provider with no keys address",
      "tests/agent/account/pages.test.ts › offers a lapsed account Reconnect only with proof, and otherwise says so and offers the disconnect (UIV2)",
    ],
  },
  // The web sign-in's answer for a country that is not open (the fix stage, UIV3; ruling R6).
  signInListWhereKept: {
    fact: "The web sign-in offers the list, and says access is opening gradually, only for a number whose market keeps a list (the /waitlist page's own `keep`); a held, refused or switched-off country, or a number no market places, is told it is not available, with no list and no rollout",
    rests:
      "`numberMarketOf` in agent/lib/account/web.ts (`waitlistAnswer`); `askForCode` in agent/channels/account.ts",
    heldBy: [
      "tests/agent/account/number-market.test.ts › says a list is kept only where the /waitlist page would keep the number",
      "tests/agent/account/routes.test.ts › offers the list, with access opening gradually, only where the market keeps one",
      "tests/agent/account/routes.test.ts › promises no list and no rollout where it keeps none, and links no list",
    ],
  },
  // The gate's refusal at the moment of connecting (the UI round, UIW6).
  accountRefusedHere: {
    fact: "When the gate refuses a service for this person's market at the moment they press Connect (or cannot be asked), the web account mints no link and keeps nothing, and names that service",
    rests:
      "`connectToken`'s `connectable` check in agent/lib/app/actions.ts; `connect` and `noteOf`'s `nothere` in agent/channels/account.ts",
    heldBy: [
      "tests/agent/account/routes.test.ts › mints nothing where the gate says the provider cannot be connected, and says so for that one",
      "tests/agent/account/routes.test.ts › never tells someone to try again when the gate refused: trying again changes nothing",
    ],
  },
  accountKeyPage: {
    fact: "A key provider connected from the web goes to the key page of ours, on the keys address, and to nothing else",
    rests:
      "`connectLink` in agent/lib/app/actions.ts (`publicKeyOrigin`); the key page in agent/channels/connect.ts",
    heldBy: [
      "tests/agent/account/routes.test.ts › sends a key provider to the key page on the keys address",
      "tests/agent/account/pages.test.ts › names a key row's action for the key, and only a key row's (WEB-2; design finding 6)",
    ],
  },
  consoleCode: {
    fact: "A founder's code for the operator console's changes is sent only for a browser that holds an operator sitting, so whoever asked holds the console's token; it goes only to a founder's own chat, and opens only that sitting, once, within its minutes (PRG117); and the token alone gives no founder's say without that code, since a founder's cookie and form tokens take the server's own secret too (PRG125)",
    rests:
      "`askForConsoleCode` and `enterConsoleCode` in agent/channels/account.ts; `readSittingTicket` and `macOf` in shared/identity/founder-access.ts; the console's `SignInDoor` in db/services/web-sign-in.ts",
    heldBy: [
      "tests/agent/account/console-sign-in.test.ts › sends no code without a sitting's ticket, a ticket changed, or one from another token",
      "tests/agent/account/console-sign-in.test.ts › answers anyone else's number the same, and sends nothing",
      "tests/agent/account/console-sign-in.test.ts › opens only the sitting that asked: another sitting's ticket makes the code wrong",
      "db/tests/web-sign-in.test.ts › opens the sitting that asked, once, and nothing at the account's own door",
      "tests/ops/founder-access.test.ts › is no founder's cookie, no sitting's ticket and no form's token: each takes the server's own secret too",
      "app/ops/(console)/prompts/_tests/changes.test.ts › makes no change for a founder's cookie and form token the console's token alone can sign (PRG125)",
    ],
  },
  quickVendors: {
    fact: "The quick-decision vendor that reads mail and events is named only while the plane lets it",
    rests: "`quickDecisionVendors` in core/compliance/public-record.ts",
    heldBy: [
      "tests/compliance/public-record.test.ts › names the quick-decision vendor that reads mail and events, wherever a market it serves stands open and policy lets it read (JE4)",
    ],
  },
  healthAsks: {
    fact: "A health fact is saved only after a yes; the word list and a model's reading decide what asks",
    rests: "agent/lib/messaging/health.ts (`healthOfSave`)",
    heldBy: [
      "tests/agent/messaging/health-typed.test.ts › asks first on a turn whose message read as health, with the health question (was not)",
      "tests/agent/messaging/health-typed.test.ts › asks when the line's own reading fails or says nothing, so nothing is kept unasked (was not)",
    ],
  },
  stops: {
    fact: "Stop works at once, from a word list alone, with every vendor down",
    rests: "core/compliance/stop-words.ts",
    heldBy: [
      "tests/compliance/stop-words.test.ts › works with every vendor down, because nothing but this function is asked",
    ],
  },
  consentFirst: {
    fact: "Nothing reaches a model before the disclosure and the consent tap; a stopped chat is read by nothing until it starts again",
    rests: "agent/lib/messaging/onboarding.ts",
    heldBy: [
      "tests/agent/messaging/telegram.test.ts › is the disclosure, then the consent tap, and nothing reaches a model",
      "tests/agent/messaging/telegram.test.ts › does not take any other button as consent",
      "tests/agent/messaging/telegram.test.ts › takes a fresh tap to come back, and needs no second number",
    ],
  },
  ageStops: {
    fact: "A statement of being under age stops it",
    rests: "core/safety/age.ts",
    heldBy: [
      "core/safety/tests/age.test.ts › a statement stops anyone, an adult on record included",
    ],
  },
  groups: {
    fact: "In a group it answers its person only, keeps nothing anyone says past the hours, and deletes what it held when it leaves",
    rests: "agent/lib/groups",
    heldBy: [
      "tests/agent/messaging/groups.test.ts › never answers a stranger, whatever they say or however they ask",
      "tests/agent/messaging/groups.test.ts › forgets the room's words once their hours are up",
      "tests/agent/messaging/groups.test.ts › leaves when the person asks, and deletes what it held",
      "tests/agent/messaging/groups.test.ts › leaves a group added by someone it cannot work for",
      "tests/agent/messaging/groups.test.ts › gets the one note, and keeps nothing anyone says",
    ],
  },
  // The public truth round (PT, 2026-11-20) ---------------------------------------------------
  googleRevokeTold: {
    fact: "Disconnecting, or deleting everything, deletes a connection's keys here and asks the vendor to take its access back; a revoke the vendor did not confirm is said in the chat, with where to remove the access by hand, and named on a deletion's receipt",
    rests:
      "`disconnectAccounts`, `vendorStepOf` and `vendorLineOf` in agent/lib/google-workspace/connect.ts; `disconnectRevokeFailed` in core/rights/copy.ts; `accountsNotTakenBack` in agent/lib/rights/erasure.ts (PT4)",
    heldBy: [
      "tests/rights/disconnect-revoke.test.ts › records a failed Google revoke, a working Slack one and a vendor with no revoke, each as its own (finding 213)",
      "tests/rights/disconnect-revoke.test.ts › says the revoke failed, never 'disconnected and deleted', when Google kept the grant",
      "tests/rights/disconnect-revoke.test.ts › says disconnected when it went as asked",
      "tests/rights/erasure-keys.test.ts › names on the receipt a connected account whose access could not be taken back (finding 63)",
    ],
  },
  collectedKinds: {
    fact: "What a messaging app brings in: words, voice notes, photos, documents, the links read from them, and a shared place or contact card written into the message; the account's name and language from the app",
    rests:
      "`sharedBodyOf` in core/turn/inbound-body.ts; `linksIn` in core/media/links.ts, read by agent/lib/messaging/inbound.ts; the Telegram adapter's inbound schema (adapters/channel/telegram/inbound.ts) (PT9)",
    check: () => {
      const body = readFileSync("core/turn/inbound-body.ts", "utf8");
      const inbound = readFileSync("agent/lib/messaging/inbound.ts", "utf8");
      const telegram = readFileSync(
        "adapters/channel/telegram/inbound.ts",
        "utf8"
      );
      return missing([
        ...(body.includes('case "location":') &&
        body.includes('case "contact":')
          ? []
          : [
              "a shared place or contact card is no longer written into the message",
            ]),
        ...(inbound.includes("linksIn(")
          ? []
          : ["a message's links are no longer read"]),
        ...(["voice", "photo", "document", "first_name", "language_code"].every(
          (field) => telegram.includes(`${field}:`)
        )
          ? []
          : [
              "the Telegram adapter no longer reads a voice note, photo, document, name or language",
            ]),
      ]);
    },
  },
  ageCorrection: {
    fact: "A stop for age can be corrected in words only where it came from a sentence, the market takes a person's own word, and only once; an operator lifts any stop with `pnpm ctl age reverse`",
    rests:
      "`mayCorrectInWords` in core/safety/age.ts; `correctAgeInWords` in agent/lib/messaging/age.ts; scripts/ctl/age.ts (PT5)",
    heldBy: [
      "core/safety/tests/age.test.ts › is for a stop on a sentence, which a reading can get wrong",
      "core/safety/tests/age.test.ts › is not for an answer to the question, which a screen cannot let them change",
      "core/safety/tests/age.test.ts › is as their market takes their word",
      "core/safety/tests/age.test.ts › is once",
      "scripts/ctl/tests/market-behaviour.test.ts › is what lifts a wrong under age, and says what stays paused",
    ],
  },
  decisionsReachFurther: {
    fact: "An age stop marks every chat on the number, pauses their schedules, ends their work and, under the market's line, opens a case an operator decides; a clear crisis reading ends work and holds tools on every chat of theirs for an hour",
    rests:
      "`recordStop` in agent/lib/messaging/age.ts; `crisisHoldMs` in core/safety/crisis.ts and agent/lib/messaging/crisis.ts (PT6)",
    check: () =>
      readFileSync("core/safety/crisis.ts", "utf8").includes(
        "export const crisisHoldMs = 60 * 60 * 1000;"
      )
        ? undefined
        : "the crisis pause is no longer an hour",
    heldBy: [
      "tests/agent/messaging/age-stop.test.ts › a stop on one chat stops every chat of theirs, and the door and reach treat all as under age",
      "tests/agent/messaging/age-stop.test.ts › a year that reads under age stops them even when pausing their schedules throws",
      "tests/compliance/market-wiring.test.ts › a year that puts them under 13 stops service and opens a case, and deletes nothing",
      "core/safety/tests/crisis.test.ts › a clear one refers, stops what is running and starts the pause",
      "tests/agent/messaging/crisis-reach.test.ts › a clear reading ends the work of every account that is them",
    ],
  },
  servingHost: {
    fact: "`servingHost`, read where a page cannot ask a running record, names the country where the deployment that serves people keeps its database on a hosted server, the country the one-host kit's own cell states (au-1, Australia, its example), so the page and that host's record say the same",
    rests:
      "`servingHost` in config/settings.ts; `whereKeptOf` in config/public-pages.ts; the cell in deploy/au-host/derive.ts (AH17)",
    heldBy: [
      "tests/deploy/au-host.test.ts › states the cell au-1 in Australia, the kit's example country",
    ],
  },
  hostRestated: {
    fact: "The founders' local run states the plane's `host` as a founder's own computer in India through its own overrides, the record and the Mini App say so in place of the hosted cell's place, and nothing that decides reads `host`",
    rests:
      "`localRunHost` in config/settings.ts; `localOverrides` and `overridesForRun` (which adds it to a caller's own overrides) in scripts/telegram/local-run.ts; `host` in core/control-plane/types.ts; `publicStatement`; `promiseWhereOf` in core/app/model.ts; the doctor's host line names it in words (`hostPlaceItems` in scripts/ctl/observability-checks.ts) (PT3)",
    check: () => {
      const readers = sourceFilesUnder(codeRoots).filter((file) =>
        /\bplane\.host\b|\.host\.kind\b/u.test(readFileSync(file, "utf8"))
      );
      const allowed = new Set([
        "core/compliance/public-record.ts",
        "core/app/model.ts",
      ]);
      const others = readers.filter((file) => !allowed.has(file));
      return others.length === 0
        ? undefined
        : `the plane's host is read where it could decide: ${others.join(", ")}`;
    },
    heldBy: [
      "tests/trust/public-truth.test.tsx › says the founders' run is on a founder's own computer, in India, and not the hosted cell",
      "tests/trust/public-truth.test.tsx › says the same in the Mini App's line",
      "tests/trust/public-truth.test.tsx › says it in the lines the Mini App's privacy view shows, built only one way",
      "scripts/telegram/tests/local-run.test.ts › adds the run's host to a caller's own overrides, and changes nothing else in them",
      "scripts/telegram/tests/local-run.test.ts › only touches a market's status, where it keeps a file, and where this run's data rests",
      "tests/observability/region.test.ts › names the run's own host where the run states one, and stops nothing it did not",
    ],
  },
  attachmentsNightly: {
    fact: "A file someone sent goes at the first nightly pass after the market's hours, so within those hours and a day on nights the pass runs; a night it does not run, or a store it cannot reach that night, waits for the next",
    rests:
      "the attachments pass in compose/retention-schedule.ts, run by agent/schedules/ledger-retention.ts once a night; `storePeriods.attachmentPassEveryHours` in core/rights/store-periods.ts (PT12)",
    heldBy: [
      "tests/rights/schedule.test.ts › go after 24 hours, from each place a person's file can be",
      "tests/rights/schedule.test.ts › are gone within the market's hours and one nightly pass, counted on a planted store",
      "tests/trust/schedule-stores.test.ts › is said as the nightly pass's cadence makes it, within a day of the market's hours",
      "tests/trust/schedule-stores.test.ts › says the bound holds on the nights the pass runs, and what a missed one adds",
    ],
  },
  retiredAddresses: {
    fact: "Every assistant address given out is kept for good as a keyed hash of its local part alone, under the subject key, which the database does not hold, with no user, time or plain address; every claim and suggestion consults it, so none is given to anyone else, after a change, a deletion, an erasure or a fold; and a deletion leaves it",
    rests:
      "`agentMailRetiredAddresses` in db/schema/agent-mail.ts; `retiredKeyOf`, `claimAddress`, `ensureAddress` and `addressSuggestions` in db/services/agent-mail.ts; migration 0085 (am-close, AMH8)",
    heldBy: [
      "db/tests/agent-mail-address.test.ts › stays taken after its holder is deleted or erased, by claim and by name",
      "db/tests/agent-mail-address.test.ts › stays taken after an account fold deletes the emptied account",
      "db/tests/agent-mail-address.test.ts › is never offered again: suggestions and numbers skip one retired",
      "db/tests/agent-mail-address.test.ts › keeps a keyed hash of each address given, with no plain handle and nobody on it",
      "tests/trust/schedule-stores.test.ts › says each assistant address given out is kept for good as a keyed check that names nobody",
    ],
  },
  storesBeside: {
    fact: "Made pages and files, the work desk's cards and drafts, a live share, a kept sign-in, an export link and a deletion receipt each last the period their code reads from `storePeriods` or `presenceLimits`, and a job here ends each; a made page or file stops opening at its end, and its row and bytes go at the next nightly pass",
    rests:
      "`storePeriods` in core/rights/store-periods.ts, read by agent/lib/documents/files.ts, db/services/work.ts, agent/lib/rights/erasure.ts, agent/lib/rights/desk.ts and db/services/vault.ts; `presenceLimits` in core/presence/latest.ts (PT13)",
    heldBy: [
      "tests/trust/schedule-stores.test.ts › lists each, by the value the code that keeps it reads",
      "tests/trust/schedule-stores.test.ts › is read by the code that keeps each store, from the one place",
      "tests/trust/schedule-stores.test.ts › is a job's to end only where the code ends it",
      "tests/trust/schedule-stores.test.ts › says a made file stops opening at its end, and the nightly pass deletes it after",
      "tests/rights/schedule.test.ts › keeps an expired made file of a held person, row and bytes (finding 87)",
      "tests/vault/kept-signins.test.ts › ends at its latest cookie's end, never past 30 days, and drops ended cookies on restore (C3F15)",
      "tests/vault/kept-signins.test.ts › drops one past its end from the list",
      "tests/agent/presence/parking.test.ts › holds a live share's newest point only, and nothing once it ends",
    ],
  },
  formDetails: {
    fact: "The details kept for forms, a date of birth among them, are written only by the personal-info tool on what the person states, go with memory after the market's idle months, and never come from the age question, whose answer is read and not kept",
    rests:
      "`personal_info` in agent/memory/personal_info.ts; `patchUserProfile` in db/services/user-profile.ts; `purgeIdleMemory` in db/services/retention.ts; `passAgeStep` in agent/lib/messaging/age.ts (PT8)",
    heldBy: [
      "tests/trust/schedule-stores.test.ts › has a row of its own, which names a date of birth and goes with memory",
      "tests/trust/schedule-stores.test.ts › is never written by the age question, whose answer is read and not kept",
      "tests/compliance/market-wiring.test.ts › a year of birth is thanked, kept as a result, and goes nowhere",
      "tests/compliance/market-wiring.test.ts › anything else is an ordinary message, and goes on to a turn",
    ],
  },
  vaultKept: {
    fact: "A vault item is sealed and stays until it is deleted, by the person or with their workspace when everything is deleted",
    rests:
      "`vaultItems` in db/schema/vault.ts (cascade with the workspace); the workspace's delete in db/services/erasure.ts (PT13)",
    check: () => {
      const schema = readFileSync("db/schema/vault.ts", "utf8");
      const erasure = readFileSync("db/services/erasure.ts", "utf8");
      return missing([
        ...(/onDelete\("cascade"\)/u.test(schema)
          ? []
          : ["a vault item no longer goes with its workspace"]),
        ...(erasure.includes(".delete(workspaces)")
          ? []
          : ["deleting everything no longer deletes the workspace"]),
        // No job ends one on a clock, so "nothing else ends it" (the fix stage, cold finding 4).
        ...([
          "compose/retention-schedule.ts",
          "db/services/retention.ts",
          "db/services/retention-queries.ts",
        ].some((file) => readFileSync(file, "utf8").includes("vaultItems"))
          ? ["a retention job now reads vault items"]
          : []),
      ]);
    },
    heldBy: [
      "tests/trust/schedule-stores.test.ts › names the person, not a job, as who ends a vault item",
    ],
  },
  replayByHand: {
    fact: "The deletions kept outside the database are replayed after a restore only by `pnpm ctl rights replay-erasures`, which an operator runs; nothing runs it on its own, and only the restore drill, on made-up data, runs it from a script",
    rests:
      "`replay-erasures` in scripts/ctl/rights.ts; the erasure list in core/rights/erasure-list.ts (PT11)",
    check: () => {
      const runs = replayRunners().filter((file) => !(file in replayDrills));
      return runs.length === 0
        ? undefined
        : `the replay is run from: ${runs.join(", ")}`;
    },
    heldBy: [
      "scripts/ctl/tests/rights-replay.test.ts › deletes again someone erased after the backup was taken, and nobody else",
      "tests/trust/public-truth.test.tsx › finds every file that runs it, a shell script among them, and only the drill does",
    ],
  },
  requesterForgotten: {
    fact: "A closed deletion's request keeps a keyed hash of who asked for `storePeriods.erasedRequesterDays` days, and then the retention job takes every link to them off it",
    rests:
      "`forgetErasedSubjects` in db/services/rights.ts, run by compose/retention-schedule.ts; `storePeriods` in core/rights/store-periods.ts (PT20)",
    heldBy: [
      "tests/rights/requests-rows.test.ts › can tell a stale webhook from someone new for 30 days, and then forgets who asked",
      "tests/rights/requests-rows.test.ts › forgets the second pass's hashes and person ref with who asked (finding 132)",
      "tests/trust/schedule-stores.test.ts › says it keeps a keyed hash of who asked for that window, and only then no way back",
    ],
  },
  // Feedback from the chat (FBK3 to FBK9, FBK15).
  chatFeedbackKept: {
    fact: "A note to our team is offered after a complaint, shown first with every detail code and the decision layer find put back as its kind, and stored only on a yes to its exact words, with codes beside it and no account, subject, chat or trace, and with its UTC day and never the time, which the database refuses; the words shown stay in their chat as every message does, come off the offer once stored, and the ledger records the approval as it records every approval, with no words",
    rests:
      "`offerFeedback` in agent/lib/feedback/offer.ts; `send_feedback` in agent/tools/feedback.ts; `chat_feedback` and its `chat_feedback_whole_days` check in db/schema/feedback.ts; `endToolOffers` in db/services/offers.ts",
    heldBy: [
      "tests/agent/feedback.test.ts › keeps the scrubbed words, and shows exactly those under the fixed line",
      "tests/agent/feedback.test.ts › stores exactly the words it asked about, and nothing that names them",
      "tests/agent/feedback.test.ts › asks every time, with the fixed line and the exact words",
      "tests/agent/feedback.test.ts › takes the words off the offer once the note is stored",
      "db/tests/feedback.test.ts › has no column that could name anyone",
      "db/tests/feedback.test.ts › keeps only the day it came in, never the instant, and neither does the day's mark",
      "db/tests/feedback.test.ts › is refused by the database with any time of day on it",
      "core/feedback/tests/scrub.test.ts › says what kinds it found, never the details",
    ],
  },
  waitlistLeadKeeps: {
    fact: "The landing site's waitlist asks a name and an email and nothing else, keeps each sealed under the installation's key and in no column, ledger row or counter in the clear; one row an address, renewed for 12 months from the last join, deleted by the minute sweep past its date, by the person's own leave on the app's waitlist page (answered the same, and in the same time, whether or not the address was there), by a founder's removal, or when an account whose profile or sign-in email it is is deleted",
    rests:
      "`waitlistLeads` in db/schema/waitlist.ts; `joinWaitlistLead`, `leaveWaitlistLead`, `purgeWaitlistLeads` and `forgetWaitlistLeads` in db/services/waitlist-leads.ts; app/waitlist/lead and app/waitlist/lead/leave; the sweep in agent/lib/messaging/sweep.ts; `pnpm ctl beta waitlist --remove` in scripts/ctl/beta.ts; `eraseSubjectRows` in db/services/erasure.ts (decisions JWL1 to JWL14)",
    heldBy: [
      "tests/waitlist/lead.test.ts › keeps one row, the name and the email sealed, with a digest of the form's words",
      "tests/waitlist/lead.test.ts › keeps one row for a second join of the same address, renewed, with the newer name",
      "tests/waitlist/lead.test.ts › holds the name and the email in no text column of any table, ledger and counters included",
      "tests/waitlist/lead.test.ts › takes an email off, says the same for one never there, and the ledger keeps the consent ended",
      "tests/waitlist/lead.test.ts › answers before the leave is done, doing the same before it whether or not the address was there",
      "tests/waitlist/lead.test.ts › goes past its date, and nothing else does",
      "tests/compliance/gate.test.ts › loses a lead past its date to the minute sweep, and keeps one that is not",
      "scripts/ctl/tests/closed-beta.test.ts › takes one lead off with --remove and a reason, on the ledger, and refuses one it cannot find",
      "tests/waitlist/lead.test.ts › takes a lead left under an email the account knows them by, and nobody else's",
      "tests/trust/schedule-stores.test.ts › names the sealed name and email, the fingerprint and the join's own days",
    ],
  },
  waitlistLeadOpenedByFoundersAndWelcome: {
    fact: "Only these open an email on the landing site's list: the founders' `pnpm ctl beta waitlist`, to list one masked and to show one, on the ledger, for a founder to write to by hand, and to read its domain against the blocked domains; the minute sweep's welcome step, which opens the email alone, once a due row, to send the one welcome note; the sweep's invite step, which opens the email and the link's sealed code, once each a due row, to mail the invite a founder asked for, after reading the email's domain against the blocked domains; the console's waitlist page, which opens the email only to show it masked, by its first letter and its domain; a founder's invite, from the console or the command, which opens the email only to read its domain against the blocked domains; and a founder's block of a domain, which opens the email of each lead holding an open link or a place only to read its domain, and, posted from one lead's row on the console, that lead's email only to read the domain to block, never a domain the form carries; and, while any domain is blocked, a lead's own link at the sign-up page and at the proof of its number, which open that lead's email only to read its domain against the blocked domains. The real-stack portal lane's own helper opens the code of a lead it invited on the lane's own database. Only the founders' command opens a name",
    rests:
      "`openLeadEmail`, `openLeadName`, `openLeadInvite` and `maskedLeadEmail` in db/services/waitlist-leads.ts, called only from scripts/ctl/beta.ts, agent/lib/messaging/waitlist-welcome.ts, agent/lib/messaging/waitlist-invite.ts, app/ops/(console)/waitlist/page.tsx, app/ops/(console)/waitlist/change/route.ts (`openLeadEmail`, for a domain blocked from a lead's row, WLA9) and the lane's scripts/lib/lead-invite.ts as named here, and inside that file by `inviteWaitlistLead`, `blockWaitlistDomain` and `leadUnderBlockedDomain` (through `emailOrNothing`) for the domain alone, the last called by `placeThroughLeadLink` and by `leadLinkWouldPlace` in agent/lib/account/invites.ts (WLA23); `leadKey`, the one derivation of the key they open under (decisions JWL12, WLM3, WLM31, WLM33, WLA9, WLA14)",
    check: () => {
      const service = "db/services/waitlist-leads.ts";
      const welcome = "agent/lib/messaging/waitlist-welcome.ts";
      const invite = "agent/lib/messaging/waitlist-invite.ts";
      const command = "scripts/ctl/beta.ts";
      const page = "app/ops/(console)/waitlist/page.tsx";
      const route = "app/ops/(console)/waitlist/change/route.ts";
      const lane = "scripts/lib/lead-invite.ts";
      const code = filesUnder([
        ...codeRoots,
        "scripts",
        "shared",
        "web",
        "config",
        "evals",
        "tools",
      ]).filter((file) => /\.[cm]?[jt]sx?$/u.test(file));
      const opening = (pattern: RegExp) =>
        code
          .filter((file) => file !== service)
          .filter((file) => pattern.test(readFileSync(file, "utf8")))
          .toSorted()
          .join();
      // Each opener, by every file that names it: a new one anywhere, a NAME on the console's page
      // included, fails here.
      const openers = [
        ["a lead's name", /\bopenLeadName\b/u, exactly(command)],
        [
          "a lead's email",
          /\bopenLeadEmail\b/u,
          exactly(command, welcome, invite, route),
        ],
        [
          "a lead's masked email",
          /\bmaskedLeadEmail\b/u,
          exactly(command, page),
        ],
        ["a lead's invite code", /\bopenLeadInvite\b/u, exactly(invite, lane)],
        [
          "a lead's name on a reveal",
          /\brevealWaitlistLead\b/u,
          exactly(command),
        ],
      ] as const;
      for (const [what, pattern, expected] of openers) {
        const found = opening(pattern);
        if (found !== expected) {
          return `${what} is opened by ${found || "nothing"}`;
        }
      }
      // The console's page reads no sealed name, and the list it reads selects none.
      if (/\bsealedName\b|sealed_name/u.test(readFileSync(page, "utf8"))) {
        return `${page} reads a lead's sealed name`;
      }
      const serviceText = readFileSync(service, "utf8");
      const bodyOf = (name: string) => {
        const body = serviceText.slice(serviceText.indexOf(`function ${name}`));
        const next = body.indexOf("\nexport ", 1);
        return next === -1 ? body : body.slice(0, next);
      };
      if (/sealedName/u.test(bodyOf("listWaitlistLeads"))) {
        return "the founders' list of leads selects the sealed name";
      }
      const masked = bodyOf("maskedLeadEmail");
      if (
        !/\bopenLeadEmail\(/u.test(masked) ||
        /\bopenLeadName\b/u.test(masked)
      ) {
        return "the masked email opens something other than the email";
      }
      // The welcome step opens the email in one place; the invite step the email and the code, one
      // place each, for the row it is sending to.
      if (count(welcome, /\bopenLeadEmail\(/gu) !== 1) {
        return `${welcome} opens a lead's email more than once`;
      }
      if (
        count(invite, /\bopenLeadEmail\(/gu) !== 1 ||
        count(invite, /\bopenLeadInvite\(/gu) !== 1
      ) {
        return `${invite} opens a lead's email or code more than once`;
      }
      // The key the list is sealed under is derived in one file and used there six times: its own
      // definition, the join, the three openers and the invite's seal. So no other function of the
      // service, and no second derivation anywhere, opens a lead unseen (the cold verifier's finding).
      const derived = code.filter((file) =>
        readFileSync(file, "utf8").includes(
          ["waitlist", "lead", "v1"].join("-")
        )
      );
      if (derived.join() !== service) {
        return `the list's key is derived in ${derived.join(", ") || "no file"}`;
      }
      const uses = serviceText.match(/\bleadKey\(/gu)?.length ?? 0;
      return uses === 6
        ? undefined
        : `the list's key is used ${String(uses)} times in ${service}, where six are its definition, the join, the three openers and the invite's seal`;
    },
  },
  waitlistLeadWelcome: {
    fact: "A join on the landing site's list whose form showed the consent that names the welcome note is sent one welcome note, once, by the minute sweep, from the founders' own address on the deployment's mail domain, naming nobody, held by one sweep alone, and at most one to an address in a day however often it is taken off and added again; a join under the words before is sent none; a note not sent within a day of the join is never sent, nor one whose sends failed three times; at most 90 go in a day; and no log line, ledger row or counter holds the address, the name or the subject",
    rests:
      "`agreedWords` in app/waitlist/lead/route.ts; `joinWaitlistLead`, `dueWaitlistWelcomes`, `claimWaitlistWelcome`, `welcomeSent`, `welcomeFailed` and `welcomeDropped` in db/services/waitlist-leads.ts; `takeAmount` in db/services/request-windows.ts; `sendWaitlistWelcomes` in agent/lib/messaging/waitlist-welcome.ts, called by the sweep; `waitlistWelcome` in config/settings.ts; `waitlistWelcomeEmail` in core/beta/waitlist-welcome.ts (decisions WLM1 to WLM4, WLM8 to WLM10)",
    heldBy: [
      "tests/waitlist/lead.test.ts › keeps a post carrying today's digest with that digest, its welcome due at once",
      "tests/waitlist/lead.test.ts › keeps a post with no `agreed` under the words before, with no welcome due",
      "tests/waitlist/lead.test.ts › never makes a welcomed row due again, and keeps a due row due under the words before",
      "tests/agent/messaging/waitlist-welcome.test.ts › sends one mail a due row, from the founders' address, and never twice",
      "tests/agent/messaging/waitlist-welcome.test.ts › opens the email alone, and the name is in no mail",
      "tests/agent/messaging/waitlist-welcome.test.ts › stops at the day's room: the 91st waits for the next day",
      "tests/agent/messaging/waitlist-welcome.test.ts › clears a row a day old unsent, and counts it late",
      "tests/agent/messaging/waitlist-welcome.test.ts › keeps a failed row due, and clears it at the third failure, logging no address",
      "tests/agent/messaging/waitlist-welcome.test.ts › clears a row a day old unsent where the note is switched off, and sends nothing",
      "tests/agent/messaging/waitlist-welcome.test.ts › sends once where two sweeps run at the same moment",
      "tests/agent/messaging/waitlist-welcome.test.ts › sends nothing again where the mark after a send fails",
      "tests/agent/messaging/waitlist-welcome.test.ts › sends one a day to an address taken off and joined again, and counts the rest as repeats",
    ],
  },
  waitlistLeadInvite: {
    fact: "A lead on the landing site's list is invited only from the console's waitlist page, by a founder signed in to that sitting with a code sent to their own chat, posted from our own page with a token drawn for that lead and that change, or by the founders' own command, with one single-use link of the lead's own, kept on its entry by a fingerprint of the link, when it runs out and who invited, and on the ledger as that founder; it is refused for a lead blocked, by its entry or its email's domain, and where the places given and the leads' open links reach the one ceiling on every place; the minute sweep then mails it once, never dropped for being late while the link is open and never for a lead blocked since, in the welcome notes' day's room, from the founders' own address, in a note that carries their invite with one button to the link; the code is kept sealed only until that note is sent, or the entry goes; and no log line, ledger row or counter holds the address, the name, the code, the link or a blocked domain",
    rests:
      "`POST` in app/ops/(console)/waitlist/change/route.ts; `beta waitlist --invite` in scripts/ctl/beta.ts; `inviteWaitlistLead`, `dueWaitlistInvites`, `claimWaitlistInvite`, `inviteBlockedAtSend`, `inviteSent` and `inviteFailed` in db/services/waitlist-leads.ts; `sendWaitlistInvites` in agent/lib/messaging/waitlist-invite.ts, called by the sweep; `waitlistReadyEmail` in core/beta/waitlist-welcome.ts (decisions WLM30 to WLM40, WLA1, WLA3 to WLA5, WLA10)",
    heldBy: [
      "app/ops/(console)/waitlist/_tests/waitlist.test.tsx › makes the lead's own single-use link and marks it due, its code sealed, with no place made",
      "app/ops/(console)/waitlist/_tests/waitlist.test.tsx › changes nothing where the mark cannot be written, leaving no link and no ledger row",
      "app/ops/(console)/waitlist/_tests/waitlist.test.tsx › makes one link where two posts for one lead come at once",
      "app/ops/(console)/waitlist/_tests/waitlist.test.tsx › puts a send again on the ledger as the founder, about the same lead",
      "app/ops/(console)/waitlist/_tests/waitlist.test.tsx › invites a lead for a signed-in founder, on the ledger as them",
      "app/ops/(console)/waitlist/_tests/waitlist.test.tsx › asks a founder to sign in first, and changes nothing without one",
      "app/ops/(console)/waitlist/_tests/waitlist.test.tsx › takes no form whose token was drawn for another change, lead or sitting",
      "app/ops/(console)/waitlist/_tests/waitlist.test.tsx › takes a post from our own origin alone",
      "tests/agent/messaging/waitlist-invite.test.ts › mails one 'ready' note a due row, with the invite's link in its button, and never twice",
      "tests/agent/messaging/waitlist-invite.test.ts › mails once where two sweeps run at the same moment",
      "tests/agent/messaging/waitlist-invite.test.ts › mails nothing again where the mark after a send fails, and counts the one sent",
      "tests/agent/messaging/waitlist-invite.test.ts › refuses a founder's invite again where the mark after a send failed, and mails once",
      "tests/waitlist/lead-invite.test.ts › reads sent from its claim, so a founder's invite again is refused, and a failed send puts it back",
      "tests/waitlist/lead-invite.test.ts › marks only the link that was sent: a new link made while the old one was in flight stays due",
      "tests/agent/messaging/waitlist-invite.test.ts › never drops an invite for being late",
      "tests/agent/messaging/waitlist-invite.test.ts › mails nothing for one run out, shows it lapsed, and a founder's invite again makes a new link",
      "tests/agent/messaging/waitlist-invite.test.ts › mails nothing to a lead whose mark is set, takes its link back and uses no room",
      "tests/agent/messaging/waitlist-invite.test.ts › mails nothing to a lead whose email is under a blocked domain, and still mails the others",
      "tests/waitlist/lead-invite.test.ts › stores the link by its hash, seals its code for the sweep, makes no place, and names the founder on the ledger",
      "tests/waitlist/lead-invite.test.ts › counts the leads' open links with the live places against the file's one ceiling",
      "tests/waitlist/lead-invite.test.ts › takes back the open links at it and under it, never a look-alike's, and refuses their invites",
      "scripts/ctl/tests/closed-beta.test.ts › invites a lead with --invite and a reason: its own link, 168 hours unless --hours says, on the ledger as the command's actor (WLA13)",
      "tests/agent/messaging/waitlist-invite.test.ts › shares the welcome notes' day's room, and waits for it",
      "tests/agent/messaging/waitlist-invite.test.ts › keeps a failed row due, stops at the third failure with its code kept, and writes no address, code or link",
      "tests/mail/letter.test.ts › has one button, to the invite, and never says a place is still to come",
      "tests/mail/letter.test.ts › never says a place is ready, or that it waits whenever they are",
    ],
  },
  waitlistLeadPlace: {
    fact: "A lead's own link gives one place, and only when the person's own chat proves the number they typed on the sign-up page's visit that carried it: in that number's own market where it takes its own testers now, its places are not stopped and no rail that moves money is on there, inside the one ceiling on every place, while the founder who invited is still listed and the lead is not blocked; a second number through the same link, a number typed alone, a link run out and a market that takes no testers get none, and no market is opened for it",
    rests:
      "`placeThroughVisit`, `inviteLinkWouldPlace`, `leadRules` and `inviterHolds` in agent/lib/account/invites.ts; `placeFromLinkVisit` in agent/lib/messaging/admission.ts; `leadGrantRefusal` in core/beta/invite.ts; `placeThroughLeadLink` and `leadUnderBlockedDomain` in db/services/waitlist-leads.ts; `grantFromInviteLink` in db/services/beta.ts; `isListedFounderRef` in agent/lib/founders.ts (decisions WLA2, WLA10, WLA23)",
    heldBy: [
      "tests/agent/account/lead-link.test.ts › gives the proven number one place in its own market at internal, as the founders' place for a lead",
      "tests/agent/account/lead-link.test.ts › gives a second number through the same link nothing",
      "tests/agent/account/lead-link.test.ts › gives nothing for a lead blocked (WLA10), or a link run out",
      "tests/agent/account/lead-link.test.ts › gives nothing where the founder who invited from the console is no longer listed, and a command's invite still holds",
      "tests/agent/account/lead-link.test.ts › gives nothing where the number's own market takes no testers, or a rail that moves money is open",
      "tests/agent/account/lead-link.test.ts › gives nothing once the file's one ceiling is full",
      "tests/waitlist/lead-invite.test.ts › gives no place where the lead's domain is blocked though its link was left open",
      "tests/compliance/lead-invite.test.ts › is refused where the market takes no testers, or a hold is on it: no market is raised and no seat made",
    ],
  },
  waitlistLeadReadyNote: {
    fact: "The 'ready' note names until when the lead's own link is good: where it has two days or more left when the note is sent, a plain day 36 hours or more before it runs out, whole before the link ends in every time zone; with less, the hour, in UTC, and the day it runs out, rounded down to the hour so it never names a moment after it; the sign-up page it opens asks the mobile number alone; and a number whose own market is not open there is shown that, not a way in",
    rests:
      "`waitlistReadyEmail` and `letterDay` in core/beta/waitlist-welcome.ts, given the link's own `invite_expires_at` and the send time by `sendWaitlistInvites` in agent/lib/messaging/waitlist-invite.ts; the sign-up page in agent/channels/portal.ts (decisions WLA6, WLA16, WLA36, SMS1)",
    heldBy: [
      "tests/mail/letter.test.ts › says under its button until when the invite is good, how they sign in, and what a country we're not in sees (WLA6)",
      "tests/mail/letter.test.ts › names the hour its link runs out, in UTC, never a day alone that outlasts the link",
      "tests/mail/letter.test.ts › names a plain day for a 168-hour link sent at once, a full day or more before its end and never today",
      "tests/mail/letter.test.ts › names the hour for a 30-hour link",
      "tests/agent/messaging/waitlist-invite.test.ts › mails one 'ready' note a due row, with the invite's link in its button, and never twice",
    ],
  },
  waitlistLeadBlocks: {
    fact: "A founder can block a lead on the landing site's list, or an email domain with every address at or under it, but never a personal-mail domain, one above it, or a public suffix such as org.uk: a lead blocked stays on the list, is never invited, and an open link or a place it gave that nobody took is taken back; where a founder blocked an entry, a keyed fingerprint of its email, with when it was blocked, is kept after the entry is taken off the list, only so the block holds again if that email joins again, for at most 12 months from the block, until a founder lifts it or the account holding that email is deleted, and never the email or the name; the ledger names a blocked domain only by a keyed fingerprint of it",
    rests:
      "`blockWaitlistLead`, `unblockWaitlistLead`, `blockWaitlistDomain`, `unblockWaitlistDomain`, `takeBackLead`, `keepLeadBlock`, `leaveWaitlistLead`, `joinWaitlistLead`, `purgeWaitlistLeads`, `forgetWaitlistLeads` and `domainTarget` in db/services/waitlist-leads.ts; `waitlistBlockedDomains` and `waitlistBlockedLeads` in db/schema/waitlist.ts; `waitlistInvite.personalDomains` in config/settings.ts; `isPublicSuffix` in core/portal/form.ts; `beta waitlist --block` and `--block-domain` in scripts/ctl/beta.ts (decisions WLA8, WLA9, WLA17, WLA19, WLA21, WLA27, WLA30)",
    heldBy: [
      "tests/waitlist/lead-invite.test.ts › keeps a block across the person's own leave and a join again: still blocked, never invited, no place",
      "tests/waitlist/lead-invite.test.ts › keeps it across a founder's removal too, and nothing for a lead that was not blocked",
      "tests/waitlist/lead-invite.test.ts › lets a founder lift a block whose entry went, by its ref, and a join again is then not blocked",
      "tests/waitlist/lead-invite.test.ts › goes with the account whose email it is",
      "tests/waitlist/lead-invite.test.ts › goes 12 months from the block, by the sweep's purge, and a join after is not blocked",
      "tests/waitlist/lead-invite.test.ts › names a blocked domain on the ledger by a keyed hash, never one a dictionary reads",
      "tests/waitlist/lead-invite.test.ts › keeps it listed, takes its open link back, refuses an invite, and unblocks",
      "tests/waitlist/lead-invite.test.ts › takes back a place its link gave that nobody spent, and leaves a spent one",
      "tests/waitlist/lead-invite.test.ts › takes back the open links at it and under it, never a look-alike's, and refuses their invites",
      "tests/waitlist/lead-invite.test.ts › refuses a personal-mail domain, one under it, one that is no hostname, and one blocked already",
      "tests/waitlist/lead-invite.test.ts › refuses a public suffix and a personal-mail provider's country domain, taking nothing back",
      "tests/waitlist/lead-invite.test.ts › reads it as under the blocked domain at the proof, the invite and the domain's block",
    ],
  },
  welcomeRepliesUnread: {
    fact: "The welcome note comes from a role address no person's own address may take, so a reply to it is fetched for nobody and read by nobody",
    rests:
      "`closedBeta.acceptanceSender` in config/settings.ts; `handleRefusal` and `roleWords` in core/agent-mail/handle.ts; `ownerOf` in agent/lib/agent-mail/inbound.ts (decision WLM11)",
    check: () =>
      handleRefusal(closedBeta.acceptanceSender, controlPlane.product.name) ===
      "reserved"
        ? undefined
        : `the welcome note's sender, ${closedBeta.acceptanceSender}, is a handle a person's address could take`,
  },
  waitlistWelcomeMailService: {
    fact: "Every mail service the product can send through declares that it is based in the United States and keeps mail with no fixed number of days, deleting it within 90 days of the end of its agreement; no region its mail is handled in is said, since the sending domain's region is not recorded here",
    rests:
      "each agent-mail adapter's `handling` in its definition.ts, as compose/registry.ts lists them (decisions WLM7, WLM12)",
    check: () => {
      const mail = adapterRegistry.filter(
        (definition) => definition.handling.port === "agent-mail"
      );
      if (mail.length === 0) return "no mail service is listed";
      const off = mail.filter(
        ({ handling }) =>
          handling.vendor.parentJurisdiction !== "US" ||
          handling.retention.defaultContentDays !== "no-fixed-limit" ||
          !(handling.atRest.note ?? "").includes("within 90 days of its end")
      );
      return off.length === 0
        ? undefined
        : `${off.map(({ handling }) => handling.adapterId).join(", ")} declares otherwise`;
    },
  },
  waitlistLeadNothingKept: {
    fact: "A post to the landing site's waitlist that is refused (not a name and an email, from another site, or with the trap field filled) or held by the limit keeps no name, email or ledger row; one that did not read as a name and an email, or was held by the limit, is counted by that result alone, and only inside an hourly allowance a result",
    rests:
      "app/waitlist/lead/route.ts, whose checks all come before `joinWaitlistLead`, and that write's one transaction in db/services/waitlist-leads.ts; `countRefusedLeadPost` in db/services/waitlist-leads.ts and `waitlistInvite.refusedPerHour` in config/settings.ts (decisions JWL5 to JWL7)",
    heldBy: [
      "tests/waitlist/lead.test.ts › counts refused posts only inside their hourly allowance, and the answer never changes (WLA12)",
      "tests/waitlist/lead.test.ts › answers the trap field exactly as a join, and keeps nothing at all",
      "tests/waitlist/lead.test.ts › refuses %s as invalid",
      "tests/waitlist/lead.test.ts › refuses another site's post, and one that names no origin, with 403 and nothing kept",
      "tests/waitlist/lead.test.ts › stops a source past its limit as busy, 429 to a script, and keeps nothing for that try",
    ],
  },
  waitlistLeadConfirmsAge: {
    fact: "The landing site's waitlist form carries the age line the sign-up tap carries: its consent, whose digest is kept with each entry, ends by having the person confirm they are 18 or older",
    rests:
      "`copy.waitlistLead.consent` in core/control-plane/types.ts, read by scripts/build-site.ts for the form and digested by app/waitlist/lead/route.ts (decision JWL10; cold check W5)",
    check: () =>
      controlPlane.copy.waitlistLead.consent.endsWith(
        "By joining, you confirm you're 18 or older."
      )
        ? undefined
        : "the consent no longer ends with the age line",
    heldBy: [
      "app/waitlist/_tests/page.test.tsx › keeps the consent in the contract's words, with no placeholder",
    ],
  },
  chatFeedbackDays: {
    fact: "A note to our team is deleted 180 days after the day it came in, by the nightly retention job",
    rests:
      "`chatFeedback.keptDays` in config/settings.ts; `purgeEndedFeedback` in db/services/feedback.ts, run from db/services/retention-queries.ts",
    check: () =>
      chatFeedbackSetting.keptDays === 180 &&
      readFileSync("db/services/retention-queries.ts", "utf8").includes(
        "purgeEndedFeedback(database, now)"
      )
        ? undefined
        : `kept ${String(chatFeedbackSetting.keptDays)} days, or the retention job does not purge it`,
    heldBy: [
      "db/tests/feedback.test.ts › takes a note at its end and a mark two days after it was last touched",
    ],
  },
  usageCounts: {
    fact: "The beta counts usage, never words, and only behind the notice; a closed-beta tester at internal, counted with the founders under FD1's overlay, hears it in the welcome's first line (SYN1)",
    rests:
      "`usageCountsNeedNotice` in core/control-plane/overrides.ts; `welcomeLine` in agent/lib/messaging/welcome-line.ts",
    heldBy: [
      "tests/compliance/usage-notice.test.ts › refuses a file that counts usage above internal with no notice",
      "tests/compliance/usage-notice.test.ts › reads the same rule the plane does",
      "tests/agent/beta-notices.test.ts › tells a closed-beta tester at internal that usage is counted, and not the founders (SYN1)",
    ],
  },
  // A closed-beta tester stands where the founders stand (CBT1), so the connection service's log
  // at internal (a request and its answer for up to a year below its Enterprise plan; the apps
  // adapter's declaration, CBT6) is theirs too (SYN3).
  testersShareApps: {
    fact: "A closed-beta tester is let in at internal and given every tool a founder has there, so the connection service serves them as it serves the founders, whose calls at internal it logs with their answers for a year by default",
    rests:
      "core/control-plane/everything.ts; `retention` and `namedExceptions` in adapters/apps/composio/definition.ts",
    heldBy: [
      "tests/control-plane/closed-beta.test.ts › lets a founder and a tester in at internal in %s, and nobody else",
      "tests/control-plane/closed-beta.test.ts › gives a tester in %s every tool a founder has, step for step",
    ],
  },
  // The policy pages that read as finished (ruling R10, both founders, 2026-11-20) ----------------
  guardsDeleteFirst: {
    fact: "A message holding card details, a one-time code where the market keeps them out of chat, or an API key is replaced before it is stored, and only the deleted line is kept",
    rests:
      "`guardInboundText`, `guardCodeText` and `guardKeyText` ahead of `storeInboundMessage` in agent/lib/messaging/inbound.ts; core/safety/card-guard.ts, otp-guard.ts, key-guard.ts",
    check: () => {
      const inbound = readFileSync("agent/lib/messaging/inbound.ts", "utf8");
      const card = inbound.indexOf("guardInboundText(surface");
      const code = inbound.indexOf("guardCodeText(surface");
      const key = inbound.indexOf("guardKeyText(surface");
      const store = inbound.indexOf("storeInboundMessage(db", key);
      const refused = inbound.slice(store, store + 900);
      return card < 0 || code < card || key < code || store < key
        ? "the card, code and key guards no longer run, in that order, before the message is stored"
        : refused.includes("body: guarded.storedBody")
          ? undefined
          : "a refused message no longer stores only the deleted line";
    },
  },
  ageNeverSaid: {
    fact: "What is kept of age is the result, the method and when it was asked, never what the person said: no column holds a stated age or a year",
    rests: "`ageStatus`, `ageMethod`, `ageAskedAt` in db/schema/messaging.ts",
    check: () => {
      const schema = readFileSync("db/schema/messaging.ts", "utf8");
      return missing([
        ...(schema.includes('ageStatus: text("age_status"') &&
        schema.includes('ageMethod: text("age_method")')
          ? []
          : ["the age result or its method is no longer kept"]),
        ...(/text\("[a-z_]*(?:birth|stated_age|said_age|age_said|age_text)[a-z_]*"\)|integer\("[a-z_]*(?:birth|year)[a-z_]*"\)/u.test(
          schema
        )
          ? ["a column now holds what someone said about their age"]
          : []),
      ]);
    },
  },
  ageAskedOnce: {
    fact: "Where the market takes a neutral self-declaration it asks the year once, and a sign of being young gets one further question, never more",
    rests:
      "`ageAskedAt` and `ageAskedAgainAt` in db/schema/messaging.ts; `decideAgeStep` in core/safety/age.ts; agent/lib/messaging/age.ts",
    check: () => {
      const schema = readFileSync("db/schema/messaging.ts", "utf8");
      return schema.includes('ageAskedAt: instant("age_asked_at")') &&
        schema.includes('ageAskedAgainAt: instant("age_asked_again_at")')
        ? undefined
        : "the first ask and the one further question are no longer recorded";
    },
    heldBy: [
      "core/safety/tests/age.test.ts › asks once: someone who has had the further question is not asked again",
      "core/safety/tests/age.test.ts › a hint or an unsure reading asks, and nothing more",
      "tests/compliance/market-wiring.test.ts › a year of birth is thanked, kept as a result, and goes nowhere",
    ],
  },
  memoryKinds: {
    fact: "A memory is one of three kinds: what the person said, a rule they set, or something worked out that they never said",
    rests: "`MemoryKind` in core/rights/memory.ts",
    check: () =>
      readFileSync("core/rights/memory.ts", "utf8").includes(
        'export type MemoryKind = "said" | "rule" | "inferred";'
      )
        ? undefined
        : "a memory's kinds are no longer said, rule and inferred",
  },
  ledgerWordless: {
    fact: "The ledger's every text column is a code or a keyed hash, which the database itself enforces; amounts and payees sit beside it, encrypted under the person's own key; its rows are chained",
    rests:
      "db/schema/audit.ts (`codeCheck`, `auditEventDetails`); core/audit; `pnpm ctl audit verify`",
    check: () => {
      const schema = readFileSync("db/schema/audit.ts", "utf8");
      return schema.includes("codeCheck(table.type)") &&
        schema.includes('ciphertext: text("ciphertext")')
        ? undefined
        : "the ledger no longer refuses words, or its details are no longer sealed";
    },
    heldBy: [
      "tests/audit/ledger.test.ts › the database refuses a sentence too, whatever the code above it does",
      "tests/audit/ledger.test.ts › chains each row to the one before it",
    ],
  },
  thirdPartyHashed: {
    fact: "Who it has written to for someone is kept as a keyed hash of the address and a time, never the address",
    rests: "`thirdPartyContacts` in db/schema/third-party.ts",
    check: () => {
      const texts = [
        ...readFileSync("db/schema/third-party.ts", "utf8").matchAll(
          /text\("([a-z_]+)"\)/gu
        ),
      ].map((match) => match[1]);
      return texts.join() === "user_id,recipient_hash"
        ? undefined
        : `the third-party table now keeps ${texts.join(", ")}`;
    },
  },
  signupHashed: {
    fact: "The sign-up page keeps a keyed hash of the number typed and never the number, with the name, country, time zone, languages and device; a form counts tries by a keyed hash of the network address",
    rests:
      "`portalVisits` in db/schema/portal.ts; `sourceOf` in shared/identity/request-source.ts",
    check: () => {
      const schema = readFileSync("db/schema/portal.ts", "utf8");
      const source = readFileSync("shared/identity/request-source.ts", "utf8");
      return missing([
        ...(schema.includes('numberHash: text("number_hash")')
          ? []
          : ["the sign-up page no longer keeps the number as a keyed hash"]),
        ...(/text\("(?:phone|number|phone_e164|e164)"\)/u.test(schema)
          ? ["the sign-up page now keeps a number in clear"]
          : []),
        ...(source.includes("return subjectHash(door, address);")
          ? []
          : ["a form's source is no longer a keyed hash"]),
      ]);
    },
  },
  noAdvertising: {
    fact: "No market sends promotional messages (`proactive.promotional` is off everywhere), no port is for advertising or analytics, and no advertising or analytics package is a dependency",
    rests:
      "every market's `proactive.promotional` in config/control-plane.ts; the ports in config/public-pages.ts; package.json",
    check: () => {
      const packages = z
        .object({
          dependencies: z.record(z.string(), z.string()).optional(),
          devDependencies: z.record(z.string(), z.string()).optional(),
        })
        .parse(JSON.parse(readFileSync("package.json", "utf8")));
      const named = Object.keys({
        ...packages.dependencies,
        ...packages.devDependencies,
      }).filter((name) =>
        /(?:^|[/-])(?:ads?|adsense|analytics|gtag|posthog|mixpanel|segment|amplitude|pixel|tracking)(?:$|[/-])/iu.test(
          name
        )
      );
      return missing([
        ...markets
          .filter(([, market]) => market.proactive.promotional !== "off")
          .map(([id]) => `${id} may send promotional messages`),
        ...Object.keys(publicPages.ports)
          .filter((port) => /\b(?:ads?|advert\w*|analytics)\b/iu.test(port))
          .map((port) => `the ${port} port is for advertising or analytics`),
        ...named.map((name) => `${name} is a dependency`),
      ]);
    },
  },
  screenshotsWeek: {
    fact: "Pictures of pages the browser took are kept 7 days in every market",
    rests:
      "every market's `retention.screenshotDays` (core/control-plane/types.ts); the `screenshots` row in core/rights/retention.ts",
    check: () =>
      missing(
        markets
          .filter(([, market]) => market.retention.screenshotDays !== 7)
          .map(
            ([id, market]) =>
              `${id} keeps pictures of pages ${String(market.retention.screenshotDays)} days`
          )
      ),
  },
  rightsWords: {
    fact: "Each short message the privacy policy quotes is read by code, as written, and does what the page says: stop, pause and resume, don't message me first and resume reminders, no check-ins, what do you remember, my full record, what did you do, export my data, delete everything or my account, send receipt with its id, the voice notes, forget my health details, go and end incognito",
    rests:
      "`isStopRequest` in core/turn/onboarding.ts; core/rights/requests.ts; core/proactive/words.ts; `consentWithdrawalIn` in core/rights/consent.ts",
    check: () => {
      const id = "0b6f8f2e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
      const said: readonly [string, boolean][] = [
        ["stop", isStopRequest("stop")],
        ["Pause my account", pauseRequestIn("Pause my account") === "pause"],
        ["Resume my account", pauseRequestIn("Resume my account") === "resume"],
        ["Don't message me first", isProactiveStop("Don't message me first")],
        ["resume reminders", isProactiveResume("resume reminders")],
        ["No check-ins", isCheckinsStop("No check-ins")],
        [
          "What do you remember about me",
          rightsRequestIn("What do you remember about me") === "remember",
        ],
        ["my full record", rightsRequestIn("my full record") === "know"],
        ["what did you do", rightsRequestIn("what did you do") === "did"],
        ["Export my data", rightsRequestIn("Export my data") === "export"],
        ["delete everything", rightsRequestIn("delete everything") === "erase"],
        ["delete my account", rightsRequestIn("delete my account") === "erase"],
        ["send receipt <id>", receiptIdAskedFor(`send receipt ${id}`) === id],
        [
          "Don't keep my voice notes",
          privacyRequestIn("Don't keep my voice notes") === "voice_drop",
        ],
        [
          "Delete my voice notes",
          privacyRequestIn("Delete my voice notes") === "voice_delete",
        ],
        [
          "Forget my health details",
          consentWithdrawalIn("Forget my health details") !== undefined,
        ],
        ["Go incognito", privacyRequestIn("Go incognito") === "incognito_on"],
        [
          "end incognito",
          privacyRequestIn("end incognito") === "incognito_off",
        ],
      ];
      return missing(
        said
          .filter(([, read]) => !read)
          .map(([words]) => `"${words}" is no longer read as written`)
      );
    },
  },
  forgetTakesBack: {
    fact: "Forgetting a thing also takes back the agent's own messages about it from the last two days, where the app allows",
    rests: "`takeBackWindowMs` in agent/lib/messaging/unsend.ts",
    check: () => {
      const window = numberIn(
        "agent/lib/messaging/unsend.ts",
        "takeBackWindowMs"
      );
      return window !== undefined &&
        window > 24 * 3_600_000 &&
        window <= 48 * 3_600_000
        ? undefined
        : `messages are taken back from ${String(window)} ms, not the last two days`;
    },
  },
  exportOnce: {
    fact: "An export's link works once, for 60 minutes, and where no link can be given the file comes in the chat",
    rests:
      "`storePeriods.exportLinkMinutes` in core/rights/store-periods.ts; agent/lib/rights/export-chat.ts",
    check: () => {
      const minutes: number = storePeriods.exportLinkMinutes;
      return minutes === 60 &&
        readFileSync("agent/lib/rights/export-chat.ts", "utf8").length > 0
        ? undefined
        : `an export's link lasts ${String(minutes)} minutes`;
    },
  },
  shareAsks: {
    fact: "Sharing a made page is an irreversible tool, so it always asks; the share link is a hashed token with an end, and the shared copy carries no name",
    rests:
      "`share_page` in config/tools.ts; `shareTokenHash` and `shareExpiresAt` in db/schema/files.ts",
    check: () => {
      const files = readFileSync("db/schema/files.ts", "utf8");
      return missing([
        ...(toolEntryOf(controlPlane, "share_page")?.effectClass ===
        "irreversible"
          ? []
          : ["sharing a page no longer always asks"]),
        ...(files.includes("shareTokenHash") && files.includes("shareExpiresAt")
          ? []
          : ["a share link no longer has a hashed token and an end"]),
      ]);
    },
  },
  inviteRules: {
    fact: "An invite is spent by one person, runs out after its hours, usually opens a 30-day window that ends with the beta's ended line, and an operator can take one back",
    rests:
      "`inviteHours` and its bound in core/beta/invite.ts; `windowDays` in core/beta/window.ts; `beta revoke` in scripts/ctl/beta.ts",
    check: () => {
      const usual: number = windowDays.usual;
      return missing([
        ...(usual === 30 ? [] : [`the usual window is ${String(usual)} days`]),
        ...(readFileSync("core/beta/invite.ts", "utf8").includes(
          "hours > inviteHours.most"
        )
          ? []
          : ["an invite no longer runs out"]),
        ...(readFileSync("scripts/ctl/beta.ts", "utf8").includes(
          "revokeBetaInvite"
        )
          ? []
          : ["an invite can no longer be taken back"]),
      ]);
    },
    heldBy: [
      "tests/agent/channels/invite.test.ts › lets in the one person who sends the code, and nobody after them",
      "tests/agent/channels/invite.test.ts › says an invite has run out, rather than that the number is not on the list (TV6)",
      "tests/agent/channels/invite.test.ts › tells a tester whose window ended and whose access came off that their beta ended (TV6)",
    ],
  },
  nudgesTwo: {
    fact: "Someone who joined and asked nothing gets at most two nudges, the second no later than 48 hours after joining, and then none",
    rests:
      "`nudgeStageDue` and `secondNudgeUntilMs` in core/proactive/nudge.ts",
    check: () =>
      secondNudgeUntilMs === 48 * 3_600_000
        ? undefined
        : `the last nudge may go ${String(secondNudgeUntilMs)} ms after joining`,
    heldBy: [
      "core/proactive/tests/nudge.test.ts › is the first at about four hours, the second at a day, and nothing before or after",
      "core/proactive/tests/nudge.test.ts › is never due to someone who has asked for anything",
    ],
  },
  alwaysAsks: {
    fact: "Every irreversible tool asks a person before it runs, every time; sharing a page and deleting everything are irreversible; the two disconnect tools ask every time",
    rests:
      "the tools table in config/tools.ts; the framework's approval; `googleDisconnect` and `disconnectAccount` in agent/tools/connections.ts",
    check: () => {
      const connections = readFileSync("agent/tools/connections.ts", "utf8");
      const asksAlways = (name: string) => {
        // Defined through the registry since batch 4b (`registeredTool`), or eve's own before.
        const from =
          [
            `export const ${name} = registeredTool(`,
            `export const ${name} = defineTool(`,
          ]
            .map((start) => connections.indexOf(start))
            .find((at) => at >= 0) ?? -1;
        const to = connections.indexOf("execute:", from);
        return (
          from >= 0 && connections.slice(from, to).includes("request: always()")
        );
      };
      return missing([
        ...["share_page", "delete_everything"]
          .filter(
            (name) =>
              toolEntryOf(controlPlane, name)?.effectClass !== "irreversible"
          )
          .map((name) => `${name} is no longer irreversible`),
        ...["googleDisconnect", "disconnectAccount"]
          .filter((name) => !asksAlways(name))
          .map((name) => `${name} no longer always asks`),
      ]);
    },
    heldBy: [
      "tests/control-plane/tool-chokepoints.test.ts › asks a person before it runs, every time, with no model and no standing rule in between",
    ],
  },
  browserHonest: {
    fact: "The browser's user agent carries the AI agent's own token, no CAPTCHA solver is built, and a hosted browser opens with its vendor's stealth flag (and so its challenge solver) off",
    rests:
      "`honestUserAgent` in core/ports/browser.ts; the adapter registry in compose/registry.ts; `stealth: false` in adapters/browser/kernel/port.ts",
    check: () => {
      const agent = honestUserAgent("Mozilla/5.0 HeadlessChrome/131.0.0.0");
      const kernel = readFileSync("adapters/browser/kernel/port.ts", "utf8");
      return missing([
        ...(agent.includes("AIAgentBrowser/")
          ? []
          : ["the browser no longer says it is an AI agent's"]),
        ...(adapterRegistry.some(({ handling }) =>
          /captcha/iu.test(`${handling.port} ${handling.adapterId}`)
        )
          ? ["a CAPTCHA solver is registered"]
          : []),
        ...(/stealth: false/u.test(kernel) && !/stealth: true/u.test(kernel)
          ? []
          : [
              "the hosted browser may open with its stealth flag, and its solver",
            ]),
      ]);
    },
  },
  storeRefusalSaid: {
    fact: "A store's page our own browser is turned away from is said as not read, with its link: nothing tries it again another way",
    rests:
      "`readShopInBrowser` and `readPageInBrowser` in agent/lib/commerce/shop-read.ts; `browserEnd` in agent/tools/web_fetch.ts (decisions SXSY3-1, SXSY3-2, SH4)",
    heldBy: [
      "tests/agent/tools/web-fetch-shops.test.ts › says Croma's page is not read once our own browser is turned away too, and opens nothing else",
      "tests/agent/tools/web-fetch-shops.test.ts › says Amazon's page is refused in the registry's words once our own browser is turned away",
      "tests/agent/tools/web-fetch-shops.test.ts › says a page whose connection drops for our own browser is not read, and tries it no other way (IX1)",
    ],
  },
  cardFilesNeverKept: {
    fact: "A photo or file in which a card is seen is never kept as an original or passed on as its bytes, and one whose card check failed is held back the same way",
    rests:
      "`keepsOriginal` and `notChecked` in core/media/inbound.ts; `cardSeenInStills` in core/media/video-look.ts (FCG3, KG1)",
    check: () => {
      const media = readFileSync("core/media/inbound.ts", "utf8");
      const keep = media.slice(media.indexOf("function keepsOriginal("));
      const body = keep.slice(0, keep.indexOf("\n}\n"));
      return missing([
        ...([
          "cardDataRemoved !== true",
          "cardFileRefused !== true",
          "partlyChecked !== true",
        ].every((rule) => body.split(rule).length > 1)
          ? []
          : [
              "a file with a card, or one only partly checked, may be kept as an original",
            ]),
        ...(media.includes(
          "if (seen === undefined || seen.failed) return notChecked;"
        )
          ? []
          : ["a picture whose card check failed no longer stays back"]),
      ]);
    },
  },
  noCardsKept: {
    fact: "Stored cards are off and never on for the founders' overlay, and no money rail is on",
    rests:
      "`storedCards` in config/features.ts; `notForTheOverlay` in core/control-plane/overrides.ts; `payments.railsAt` (BK13)",
    check: () => {
      const features = readFileSync("config/features.ts", "utf8");
      return missing([
        ...(/storedCards: false/u.test(features)
          ? []
          : ["stored cards are no longer off"]),
        ...(notForTheOverlay().has("storedCards")
          ? []
          : ["the founders' overlay may turn stored cards on"]),
      ]);
    },
  },
  abuseAtBeta: {
    fact: "The message-rate limits and the abuse guard are on by default for every market; at `internal` they are off for the founders alone, and the closed-beta testers who stand there with them keep both (`foundersOnly`, CBT2), while the AI's reading of a message as abuse, which gives the short reply, holds at `internal` only where `abuseGuardAtInternal` is set (AB7), so a tester's abusive message gets a short reply only where the abuse check is on (the registry release, PRG212)",
    rests:
      "`rateLimit` and `abuseGuard` in config/features.ts; `guardOn` in core/abuse/feature.ts; core/control-plane/attack-evals.ts",
    check: () => {
      const features = readFileSync("config/features.ts", "utf8");
      const guard = readFileSync("core/abuse/feature.ts", "utf8");
      const trap = readFileSync("core/control-plane/attack-evals.ts", "utf8");
      if (
        !/rateLimit: true/u.test(features) ||
        !/abuseGuard: true/u.test(features)
      ) {
        return "the rate limits or the abuse guard are no longer on by default";
      }
      // Off at internal for a founder alone: a tester there keeps both.
      if (!/!foundersOnly\(market\.status, founder\)/u.test(guard)) {
        return "the guards no longer hold for a tester at internal as they hold for the founders' testers";
      }
      // The trap reading at internal needs its own flag, for everyone there.
      return /guardOn\(ownEntry\(plane\.markets, market\), "abuseGuard", true\)/u.test(
        trap
      ) && /abuseGuardAtInternal/u.test(trap)
        ? undefined
        : "the abuse reading at internal no longer waits on abuseGuardAtInternal";
    },
    heldBy: [
      "core/abuse/tests/throttle.test.ts › stops the first message past the minute's limit, and says when it lifts",
      "core/abuse/tests/throttle.test.ts › stops a steady flood past the hour's limit, slower than the minute's",
    ],
  },
  // The privacy policy's automatic decisions (ADM1, 2026-11-27): the daily limit, the testers'
  // message limits and the abuse cool-off, each read from the code that makes it.
  dailyLimit: {
    fact: "A chat account's spend in its market is counted against the market's ceiling over a UTC day: near it the work routes step down to a smaller model, at it no model or paid service runs for them until the day ends in UTC, and they are told when it lifts",
    rests:
      "`decideSpend`, `degradedRoute` and `spendWindowEnd` in core/telemetry/spend.ts; `spendState` in compose/metering.ts; the ceiling's stop in agent/lib/messaging/inbound.ts; `tellOfCeiling` in agent/lib/messaging/delivery.ts; `fullPriceSpend` in config/control-plane.ts",
    check: () => {
      const noon = Date.UTC(2026, 10, 27, 12);
      const limits = markets.flatMap(([id, market]) => {
        const { spend } = market;
        if (spend === undefined) return [];
        return [
          ...(spend.window === "day"
            ? []
            : [`${id}'s limit is no longer counted by the day`]),
          ...(spend.degradeRoutes.coordinator === undefined
            ? [`${id}'s work no longer moves to a smaller model near its limit`]
            : []),
        ];
      });
      const unlimited = ["au", "in"].filter(
        (id) => markets.find(([each]) => each === id)?.[1].spend === undefined
      );
      return missing([
        ...limits,
        ...unlimited.map((id) => `${id} has no daily limit`),
        ...(spendWindowEnd(noon, "day") === Date.UTC(2026, 10, 28)
          ? []
          : ["a day's limit no longer lifts at midnight UTC"]),
      ]);
    },
    heldBy: [
      "tests/audit/observability.test.ts › near it, a turn degrades, and at it nothing that costs money runs",
      "tests/abuse/config.test.ts › cap a person a day in Australia, the US and Canada, degrading as India does",
      "core/turn/tests/spend-line.test.ts › says when it lifts on their own clock, since a day's window ends in UTC",
    ],
  },
  testerMessageLimits: {
    fact: "Where the rate limit holds (every market a tester stands in, for everyone but the founders at `internal`), a conversation past its minute's or hour's count hears one line an hour and no model runs for it until the count falls",
    rests:
      "`abuseLimits.rate` in core/abuse/limits.ts; `rateVerdict` and `throttleFor` in core/abuse/throttle.ts; `guardOn` in core/abuse/feature.ts; `throttleNow` and `sayThrottled` in agent/lib/messaging/abuse.ts, called in agent/lib/messaging/inbound.ts",
    check: () =>
      missing(
        ["au", "in"].flatMap((id) =>
          markets.find(([each]) => each === id)?.[1].features.rateLimit === true
            ? []
            : [`${id} has no message limit`]
        )
      ),
    heldBy: [
      "core/abuse/tests/throttle.test.ts › stops the first message past the minute's limit, and says when it lifts",
      "core/abuse/tests/throttle.test.ts › stops a steady flood past the hour's limit, slower than the minute's",
      "tests/abuse/pipeline.test.ts › stops a flood before any model call, with one line and then quiet",
      "tests/abuse/config.test.ts › hold for a closed-beta tester at internal, who stands there with the founders (CBT2)",
    ],
  },
  abuseCoolOff: {
    fact: "Where the trap guard answers, a turn read as a trap, abuse or junk gets one short line and no session turn, and after four in an hour no model runs in that conversation for half an hour from the latest: what comes in hears the fixed cool-off line, that it will step back, only where none went in the hour before by when the last one went, keyed by the cool-off's end so each says it once, silent where when it last went cannot be read, and nothing else",
    rests:
      "`abuseLimits.standing` (`lineEveryMs` among it) and `notARequest` in core/abuse/limits.ts; `abuseStanding`, and `throttleFor`'s cool-off notice key by the cool-off's end (`coolOffKeyPrefix`), given only where `lastCoolOffLine` shows none in the hour before, in core/abuse/throttle.ts; `throttleNow`'s read of when the last line went (`lastCoolOffLineAt` in db/services/abuse.ts, one partial index), a failed read giving no line; `guardsTraps`, `answerNotARequest` and `sayThrottled` (sent once by its key, nothing without one) in agent/lib/messaging/abuse.ts; `copy.abuse.coolOff` in core/control-plane/types.ts (registry batch 7b, PRG245)",
    check: () => {
      const from: number = abuseLimits.standing.coolOffFrom;
      const lasts: number = abuseLimits.standing.coolOffMs;
      const within: number = abuseLimits.standing.withinMs;
      if (from !== 4 || lasts !== 30 * 60_000 || within !== 60 * 60_000) {
        return "the cool-off no longer starts after four in an hour, or no longer lasts half an hour";
      }
      // At most once an hour, read as any hour: none in the 60 minutes before, by when it went.
      const every: number = abuseLimits.standing.lineEveryMs;
      if (every !== 60 * 60_000) {
        return "the cool-off's line no longer goes at most once in any hour";
      }
      // The line it says before the silence: the copy's own words, sent once by its key.
      if (!/stepping back|step back/u.test(controlPlane.copy.abuse.coolOff)) {
        return "the cool-off's line no longer says it will step back";
      }
      // The record is read by the prefix every cool-off key carries.
      const prefix: string = coolOffKeyPrefix;
      if (prefix !== "cool-off:") {
        return "the cool-off's key no longer begins as its record is read";
      }
      return missing(
        (
          [
            [
              "core/abuse/throttle.ts",
              "`${coolOffKeyPrefix}${input.conversationId}:${String(standing.until)}`",
            ],
            [
              "core/abuse/throttle.ts",
              "return line.at <= now - abuseLimits.standing.lineEveryMs;",
            ],
            ["core/abuse/throttle.ts", 'if (line === "unknown") return false;'],
            ["db/services/abuse.ts", "LIKE 'cool-off:%'"],
            ["db/schema/messaging.ts", "LIKE 'cool-off:%'"],
            ["agent/lib/messaging/abuse.ts", "await lastCoolOffLineAt("],
            ["agent/lib/messaging/abuse.ts", 'return "unknown";'],
            ["agent/lib/messaging/abuse.ts", "plane.copy.abuse.coolOff"],
            ["agent/lib/messaging/abuse.ts", "if (key === undefined) return;"],
          ] as const
        )
          .filter(
            ([file, words]) => !readFileSync(file, "utf8").includes(words)
          )
          .map(([file, words]) => `${file} no longer has ${words}`)
      );
    },
    heldBy: [
      "core/abuse/tests/throttle.test.ts › is normal with none, shorter after one, and a cool-off after four in the hour",
      "core/abuse/tests/throttle.test.ts › ends the cool-off half an hour after the latest, and forgets them after an hour",
      "core/abuse/tests/throttle.test.ts › says the line once in one pause from 11:49 to 12:19, with messages at 11:55 and 12:01",
      "core/abuse/tests/throttle.test.ts › says none at 11:36 in a second pause, when the first one's line went at 11:05",
      "core/abuse/tests/throttle.test.ts › says none in a pause whose last line could not be read",
      "core/abuse/tests/throttle.test.ts › says it again once the last line went an hour ago, and not a moment sooner",
      "tests/abuse/pipeline.test.ts › gets one short line from the small model, with no tools and no session turn",
      "tests/abuse/pipeline.test.ts › after a run of them, cools off: one line, and no model for anything",
    ],
  },
  sealedStores: {
    fact: "A connection's keys, a vault item, the ledger's details, a waitlist number and a split's payment ID are each stored sealed",
    rests:
      "`sealed_*` in db/schema/connectors.ts; `encrypted_value` in db/schema/vault.ts; `ciphertext` in db/schema/audit.ts; `sealed_number` in db/schema/waitlist.ts; `sealed` in db/schema/splits.ts",
    check: () =>
      missing(
        (
          [
            ["db/schema/connectors.ts", 'text("sealed_access")'],
            ["db/schema/vault.ts", 'text("encrypted_value")'],
            ["db/schema/audit.ts", 'text("ciphertext")'],
            ["db/schema/waitlist.ts", 'text("sealed_number")'],
            ["db/schema/splits.ts", 'text("sealed")'],
          ] as const
        )
          .filter(
            ([file, column]) => !readFileSync(file, "utf8").includes(column)
          )
          .map(([file, column]) => `${file} no longer has ${column}`)
      ),
  },
  numberByButton: {
    fact: 'Someone new on Telegram is asked for their number in one tap, under the bot\'s own button "Agree and share my number" (`door.mergedConsent`), and only a number the channel vouches for is taken: a typed one is not',
    rests:
      "`agreeAndShareButton` in core/control-plane/types.ts; `door.mergedConsent` in config/control-plane.ts; `decideContactAsked` and `onboardingSignal` in core/turn/onboarding.ts",
    check: () =>
      missing([
        ...(controlPlane.door.mergedConsent
          ? []
          : ["the number is no longer asked in one tap"]),
        ...(controlPlane.copy.onboarding.agreeAndShareButton ===
        "Agree and share my number"
          ? []
          : [
              `the button now reads "${controlPlane.copy.onboarding.agreeAndShareButton}"`,
            ]),
      ]),
    heldBy: [
      "core/turn/tests/onboarding.test.ts › takes a number only when the channel vouches for it",
      "core/turn/tests/onboarding.test.ts › records nothing until the button's number comes back, and then the number is the yes",
    ],
  },
  connectedWritesAsk: {
    fact: "Posting, commenting or adding in a team chat, a notes page, a CRM or an issue tracker, adding to a Drive file already there, and deleting a task are irreversible tools, so each asks every time; a Gmail draft, a new task and a new Drive file are not, and the terms do not list them",
    rests: "the tools table in config/tools.ts",
    check: () =>
      missing([
        ...[
          "slack-post",
          "teams-post",
          "notion-append",
          "crm-update",
          "crm-create-contact",
          "linear-comment",
          "linear-create",
          "linear-update",
          "github-comment",
          "drive-add-rows",
          "drive-add-text",
          "google-tasks-delete",
        ]
          .filter(
            (name) =>
              toolEntryOf(controlPlane, name)?.effectClass !== "irreversible"
          )
          .map((name) => `${name} no longer asks every time`),
        ...["gmail-draft", "google-tasks-add", "drive-make"]
          .filter(
            (name) =>
              toolEntryOf(controlPlane, name)?.effectClass === "irreversible"
          )
          .map((name) => `${name} now asks, and the terms could say so`),
      ]),
    heldBy: [
      "tests/control-plane/tool-chokepoints.test.ts › asks a person before it runs, every time, with no model and no standing rule in between",
    ],
  },
  traceFloors: {
    fact: "Timing records are kept 35 days in every market, and a law floor on them in a market is longer and keeps them to it, on the receipt too",
    rests:
      "each market's `retention.tracesDays` and `floors`; `tracesKeptDays` and `floorsHeld` in core/rights/retention.ts",
    check: () => {
      const faults: string[] = [];
      for (const [market, { retention }] of Object.entries(
        controlPlane.markets
      )) {
        if (retention.tracesDays !== 35)
          faults.push(
            `${market} keeps timing records ${String(retention.tracesDays)} days`
          );
        for (const floor of retention.floors)
          if (floor.class === "traces" && floor.days <= 35)
            faults.push(`${market} has a timing floor no longer than 35 days`);
      }
      return missing(faults);
    },
    heldBy: [
      "tests/rights/retention.test.ts › holds traces just as long, and says which rule asks for it",
    ],
  },
  incidentToldOnce: {
    fact: "When our status page has an incident open on something a person's turn goes through, they are told in their chat in one line, once per incident in a conversation",
    rests:
      "`tellOfIncident` in agent/lib/messaging/incident-line.ts; `incidentToTell` in core/status/in-chat.ts (decision MS11)",
    check: () =>
      readFileSync("agent/lib/messaging/incident-line.ts", "utf8").includes(
        "key: `incident:${found.id}`"
      )
        ? undefined
        : "the incident line is no longer once per incident",
    heldBy: [
      "core/status/tests/in-chat.test.ts › names an open incident on something their turn goes through, and nothing else",
    ],
  },
  // Other apps through the connection service (the apps round, CMCMPCONN5 to CMCMPCONN8).
  appsDeleteConfirmed: {
    fact: "Another app connected through the connection service cannot be used from the moment anyone asks for it to go, and our row of it goes only once the service has answered the delete; an unanswered delete is tried again by the sweep, and an app connected with a key gets the line to delete the key in that app",
    rests:
      "`disconnectApp`, `deleteAtService` and `sweepAppConnections` in agent/lib/apps/connection/disconnect.ts; `markAppsDeleting` and `removeAppRow` in db/services/app-connections.ts",
    heldBy: [
      "tests/agent/apps/connection/lifecycle.test.ts › makes our row unusable first, then deletes at the service, and removes the row only on its answer",
      "tests/agent/apps/connection/lifecycle.test.ts › leaves a row whose delete got no answer deleting and unusable, and the sweep finishes it",
    ],
  },
  appsHeldForCode: {
    fact: "Another app's account is held, usable by nothing, until the code its last page shows arrives in the owner's own chat; a held one whose code never comes is deleted at the service",
    rests:
      "`verifyAppReturn`, `acceptAppKey` and `answerAppCode` in agent/lib/apps/connection/connect.ts; `endUnfinishedConnects` and `dueForDelete` in db/services/app-connections.ts",
    heldBy: [
      "tests/agent/apps/connection/lifecycle.test.ts › goes link, press, verify with the cookie, held, code from the chat, then active",
      "tests/agent/apps/connection/lifecycle.test.ts › deletes the held account at the service once its time passes with no code: a forwarded link attaches nothing",
    ],
  },
  appsReconnectUnused: {
    fact: "Another app whose sign-in the service says no longer works is never used until it is connected again, and the web account offers to connect it again",
    rests:
      "`markAppReconnect` and `activeAppAccount` in db/services/app-connections.ts; `moreAppsOf` in agent/lib/apps/connection/connect.ts",
    heldBy: [
      "tests/agent/apps/connection/lifecycle.test.ts › uses no app whose sign-in stopped working, and offers to connect it again",
    ],
  },
  // The web's four places (WD1 to WD14): People, Invites and the vault's sections. -------------
  connectLinkOnce: {
    fact: "A person's link to connect works once: of two opens one finds its owner, the next to open a spent one is told so, and a new link stops the old one at once",
    rests:
      "`spendPersonalLink` and `renewPersonalLink` in db/services/personal-links.ts; `openConnectLink` in agent/lib/circles/people.ts",
    heldBy: [
      "db/tests/web-places.test.ts › works once: of two opens, one finds the owner",
      "db/tests/web-places.test.ts › stops the old link the moment a new one is made",
      "tests/agent/circles/people-links.test.ts › asks the one who opens a link, once, with the card itself as the one reply: the page lists it, and Accept from the web links them",
    ],
  },
  ownHandleShown: {
    fact: 'People shows the person\'s own handle where people messaging is on for them, and a request by that handle, "@" and all, from someone with people messaging on is a request to them, which their card asks them about; where they have none, it says the chat\'s own words for picking one ("my handle is ..."), which the door takes whole and sets',
    rests:
      "`showPeople` in agent/channels/places.ts and `peopleScreen` in agent/lib/account/places.ts (PX18); `requestPerson` in agent/lib/circles/people.ts; `passPeopleWords` in agent/lib/circles/door.ts",
    heldBy: [
      "tests/agent/account/places.test.ts › lists requests, trusted people, the link to connect and agent to agent, with People marked in the dock",
      "tests/agent/circles/people-links.test.ts › sets a nameless request aside once the name is held, and reaches its holder with a fresh one (PX17)",
      "tests/agent/circles/people-links.test.ts › answers 'who am I connected to' with no model, and sets a name only from its own words",
    ],
  },
  connectLinkAsks: {
    fact: "Opening someone's link to connect in Telegram, or sending its code or the link itself as the whole message in any chat with us, where people messaging is on for them, is answered with one message: the owner's request card, which asks them, someone already chatting included, under every check a request by name makes and any Not now of the owner's against them, or else one line, the same whatever is behind it, with no request made of them; nothing links before their Accept, and their own link spends nothing",
    rests:
      "`openConnectLink` and `linkAnswer` in agent/lib/circles/people.ts; `passPeopleWords` in agent/lib/circles/door.ts; `connectCodeIn` in core/circles/words.ts; `startsAgain` in core/turn/onboarding.ts, which reads `/start pc-…` as its code and not a fresh start",
    heldBy: [
      "tests/agent/circles/people-links.test.ts › makes no request of a minor who opens it, so its owner never hears their name, a week on or after (WD20)",
      "tests/agent/circles/people-links.test.ts › keeps the owner's own Not now: their link reaching that person brings no card and lifts nothing (WD20)",
      "tests/agent/circles/people-links.test.ts › lifts the opener's own Not now: opening the owner's link, they are the one asking now (WD20)",
      "tests/agent/circles/people-links.test.ts › reads no code where people messaging is off for the one who opens it: the link stays unspent (WD20)",
      "tests/agent/circles/people-links.test.ts › asks the one who opens a link, once, with the card itself as the one reply: the page lists it, and Accept from the web links them",
      "tests/agent/circles/people-links.test.ts › asks nothing of whoever opens it while its owner has every connection they may have, as a request by name",
      "tests/agent/messaging/telegram.test.ts › asks someone already in, through the door and the turn's own step, with the card as its one reply, and never says welcome back",
      "tests/agent/circles/people-links.test.ts › takes a link to connect pasted whole where a chat app has no start links, past the length of other words (WD16)",
      "core/turn/tests/onboarding.test.ts › reads a start link that only carries a code as that code, never a fresh start (RH11, CR2, WD15)",
      "tests/compliance/friend-invite.test.ts › is read as the whole message or a start link's payload",
      "tests/compliance/friend-invite.test.ts › is read from the link itself, pasted as the whole message in a chat app with no start links (WD16)",
      "tests/agent/account/places.test.ts › shows the code beside the Telegram link, for a person who chats on another app (WD16)",
    ],
  },
  peopleAnswersAsTheCard: {
    fact: "Accept and Not now on People are the chat card's own taps, made as the person in their own chat: Accept links the two for messages both ways and says so in their chat, Not now links nobody and never tells the asker it was a no (a request asked by name lapses after its days in the same words whatever the answer, and one a link made lapses with no words at all), and a request that is not theirs, already answered or out of time is gone",
    rests:
      "`answerFromWeb`, `tapRequest` and `tellLapsed` in agent/lib/circles/people.ts; `claimLapsedRequests` in db/services/people.ts; `answer` in agent/channels/places.ts",
    heldBy: [
      "tests/agent/circles/people-links.test.ts › tells whoever asked by name the same lapsed line after a Not now as after no answer, never that it was a no (D1)",
      "tests/agent/circles/people-links.test.ts › tells the link's owner nothing when the one who opened it says Not now, nor when it lapses unanswered (WD20)",
      "tests/agent/account/places.test.ts › accepts and says not now through the chat card's own taps",
      "tests/agent/circles/people-links.test.ts › says Not now from the web as the card does, and links nobody",
      "tests/agent/circles/people-links.test.ts › writes no link on Not now, and after two Not nows sends no more cards",
      "tests/agent/circles/people-links.test.ts › sends a card and the accepted line by the person kind, a card with its buttons, waiting out quiet hours (PXI18)",
      "tests/agent/circles/people-links.test.ts › asks the one who opens a link, once, with the card itself as the one reply: the page lists it, and Accept from the web links them",
    ],
  },
  agentRequestDeclinedOnWeb: {
    fact: "On People an AI agent's request is only declined, with no words and nothing sent to it; an answer is given in the person's chat, after their yes to its exact words",
    rests:
      "`answer` in agent/channels/places.ts; `answerRequest` in db/services/agent-peers.ts; `agentRequestAnswer` in agent/tools/agent_peers.ts",
    heldBy: [
      "tests/agent/account/places.test.ts › declines an agent's request with no words, and never answers one here",
      "tests/agent/agent-peers.test.ts › asks with the agent and the exact words, sends only to the agent that asked, and once",
      "tests/agent/agent-peers.test.ts › tells a bot nothing when they decline",
    ],
  },
  agentRequestsToChat: {
    fact: "Another AI agent's request reaches the person only through the address they turned on, as one task waiting for them and one message in their own chat, and nothing goes back without their yes to the exact words",
    rests:
      "agent/channels/a2a.ts; `takeRequest` in agent/lib/a2a/inbound.ts; `agentRequestAnswer` in agent/tools/agent_peers.ts",
    heldBy: [
      "tests/agent/channels/a2a.test.ts › becomes one task waiting for them, and one message in their chat naming the agent by its host",
      "tests/agent/channels/a2a.test.ts › answers a handle that is off, or never was, as nobody",
      "tests/agent/agent-peers.test.ts › asks with the agent and the exact words, sends only to the agent that asked, and once",
    ],
  },
  agentAddressSwitch: {
    fact: "Pause takes the person's address for other AI agents away at once, so a call to it finds nobody, and Turn on makes a new address, which their chat shows when they ask",
    rests:
      "`switchAgents` in agent/channels/places.ts; `turnHandleOff` and `turnHandleOn` in db/services/agent-peers.ts; `agentHandle` in agent/tools/agent_peers.ts",
    heldBy: [
      "tests/agent/account/places.test.ts › pauses agent to agent by taking the address off, and turns it on again with a new one",
      "tests/agent/channels/a2a.test.ts › answers a handle that is off, or never was, as nobody",
      "tests/agent/agent-peers.test.ts › is off until they turn it on, asks before any change, and blocks an agent",
    ],
  },
  placesSwitches: {
    fact: "People shows and moves connecting with people and agent to agent only where each one's switch is on in the person's market, and otherwise says it is not open there",
    rests:
      "`switchesOf`, `showPeople` and each form in agent/channels/places.ts",
    heldBy: [
      "tests/agent/account/places.test.ts › moves nothing where people messaging or agent to agent is off for them",
    ],
  },
  invitesFoundersOnly: {
    fact: "While testers pass on no invites (FD2's answer (e)), only a founder has an invite link, asked again as each friend's own chat proves their number, and anyone else is told that the founders pick every new tester",
    rests:
      "`invitesViewOf` and `rulesFor` in agent/lib/account/invites.ts; `closedBeta.testerInvitesEach` in config/settings.ts",
    heldBy: [
      "tests/agent/account/places.test.ts › gives a tester no link, and says why: the founders pick every tester (FD2)",
      "tests/compliance/friend-invite.test.ts › is a founder's alone while testers pass on none, ten each by default",
      "tests/agent/account/invite-link.test.ts › gives nothing from a link whose owner is not a founder now (FD2's answer (e))",
    ],
  },
  invitePlacesWhereServed: {
    fact: "A friend who signs up through a founder's invite link sees the market open as they type where the link would place them, and is given a place only when their own first message proves the number they typed on that visit, spent in the same step, and only in a market standing where the founder's own does and taking testers there; a number typed on the form alone takes nothing",
    rests:
      "`placeThroughVisit`, `inviteLinkWouldPlace` and `rulesFor` in agent/lib/account/invites.ts; `placeFromLinkVisit` in agent/lib/messaging/admission.ts; the `/portal/start` route in agent/channels/portal.ts, which writes no place; `friendGrantRefusal` in core/beta/invite.ts; `grantFromInviteLink` in db/services/beta.ts",
    heldBy: [
      "tests/agent/account/invite-link.test.ts › places the proven number, by the waitlist's keyed hash, as the inviter's own",
      "tests/agent/channels/invite.test.ts › gives the place as the friend's own first message proves the number typed on the visit, and spends it there",
      "tests/agent/channels/invite.test.ts › gives nothing to a number that is not the one typed on the visit, nor through a link made new since",
      "tests/agent/channels/portal-start.test.ts › through a founder's invite link, opens the chat where the link would place the number, keeps the link on the visit, and gives no place (WD18)",
      "tests/agent/account/invite-link.test.ts › is refused where the friend's market may not serve them at the inviter's standing",
      "tests/agent/account/invite-link.test.ts › shows the market open where the link would place the number, writing nothing",
      "tests/compliance/friend-invite.test.ts › gets a place where their market stands where the inviter's does, and takes testers",
      "tests/compliance/friend-invite.test.ts › is refused in a market that may not serve them at the inviter's standing",
      "db/tests/web-places.test.ts › writes nothing where the market may not serve them so",
      "db/tests/web-places.test.ts › is spent by the number's own proven message, as a place from the waitlist is",
    ],
  },
  inviteCount: {
    fact: "A founder's invite link places at most `webPlaces.invitesEach` friends, a number placed once counting once, and the page shows no link once every place is used",
    rests:
      "`grantFromInviteLink` and `invitesUsedBy` in db/services/beta.ts; `invitesScreen` in agent/lib/account/places.ts",
    heldBy: [
      "db/tests/web-places.test.ts › stops at the inviter's own count",
      "db/tests/web-places.test.ts › places a number once, so a form sent twice counts once",
      "tests/agent/account/places.test.ts › shows no link once every invite is used",
    ],
  },
  inviteLinkRenewed: {
    fact: "A founder's new invite link stops the old one at once, so a sign-up visit that carried the old one gives nothing, and the places already given stay, counted as the founder's own; nobody else can make one",
    rests:
      "`renewInviteLink` in agent/lib/account/invites.ts; `renewPersonalLink` and `inviteLinkOwnerByHash` in db/services/personal-links.ts; `newInviteLink` in agent/channels/places.ts; `invitesUsedBy` in db/services/beta.ts, which counts by the founder and not the link",
    heldBy: [
      "tests/agent/account/places.test.ts › makes a founder a new link on asking, the old one stopping, and nobody else (WD18)",
      "tests/agent/account/invite-link.test.ts › is made for a founder in place of the old one, and for nobody else",
      "db/tests/web-places.test.ts › finds nothing through a link made new since, one run out, or a link to connect",
      "db/tests/web-places.test.ts › keeps the places a link gave, counted as the founder's own, when the link is made new",
      "tests/agent/channels/invite.test.ts › gives nothing to a number that is not the one typed on the visit, nor through a link made new since",
    ],
  },
  inviteNoLinkWhere: {
    fact: "A founder is given no invite link where their own market takes no testers, or while the sign-up page has no public address",
    rests: "`invitesViewOf` in agent/lib/account/invites.ts",
    heldBy: [
      "tests/agent/account/places.test.ts › gives a founder no link where their own market takes no testers",
      "tests/agent/account/places.test.ts › gives a founder no link while the sign-up page has no public address",
    ],
  },
  vaultAgentItems: {
    fact: "What is kept to act for the person (a kept sign-in, a token) is shown in their vault's Agent items by its name and never what it holds, each with a delete of its own",
    rests:
      "`keptSignInsOf` in db/services/vault.ts; `VaultSignIns` in app/vault/(form)/_components/signins.tsx; `VaultItemList` in app/vault/(form)/_components/section.tsx; the vault page in app/vault/(form)/page.tsx",
    check: () => {
      const list = readFileSync(
        "app/vault/(form)/_components/section.tsx",
        "utf8"
      );
      const page = readFileSync("app/vault/(form)/page.tsx", "utf8");
      return missing([
        ...(list.includes("trpc.vault.remove") && list.includes("<Trash2Icon")
          ? []
          : ["the vault's list of items no longer gives each one a delete"]),
        ...(page.includes("<VaultSignIns items={signIns} />") &&
        page.includes("<VaultOtherItems items={agentTokens} />")
          ? []
          : [
              "the vault's Agent items no longer list its kept sign-ins and tokens",
            ]),
      ]);
    },
    heldBy: [
      "tests/vault/kept-signins.test.ts › lists a kept sign-in by host and end, deletes it by its button, and the tool forgets one by host",
    ],
  },
  // The one account page (the founder, 2026-11-26; ACW1 to ACW9).
  agentMailNamedSenders: {
    fact: "Mail to the assistant's own address is read only when a sender the person named sent or forwarded it, or when a confirmed sender answers, at its reply address, a mail the assistant sent for them (a reply from someone it went to, or a machine's acknowledgement); anything else is turned away and counted, its sender not kept",
    rests:
      "`decideInbound` in core/agent-mail/address.ts; `senderIsListed`, `sentWithTag` and `noteTurnedAway` in db/services/agent-mail.ts; `replyFromRecipient` and `answersOurMail` in agent/lib/agent-mail/inbound.ts",
    check: () => {
      const inbound = readFileSync("agent/lib/agent-mail/inbound.ts", "utf8");
      if (
        !inbound.includes("senderIsListed(") ||
        !readFileSync("db/services/agent-mail.ts", "utf8").includes(
          "export async function senderIsListed"
        )
      ) {
        return "inbound mail no longer asks whether its sender was named";
      }
      // An answer is only to a mail of ours: both of its inputs come from the tag of a mail sent.
      if ((inbound.match(/await sentWithTag\(/gu) ?? []).length < 2) {
        return "an answer to our mail is no longer proved by a mail we sent for them";
      }
      const read = inboundReadOutsideOf({
        named: true,
        forwarded: true,
        answers: true,
      });
      return read === undefined
        ? undefined
        : `decideInbound reads mail the sentence does not name: ${read}`;
    },
  },
  accountNumberFixed: {
    fact: "The web account shows the number the person's chat proved, masked, and no route of it changes a number",
    rests:
      "`detailsOf` and the routes in agent/channels/account.ts; `maskedNumber` in core/portal/number.ts",
    check: () =>
      /(?:GET|POST)\("\/account\/[^"]*(?:phone|number)/u.test(
        readFileSync("agent/channels/account.ts", "utf8")
      )
        ? "the web account has a route that changes a number"
        : undefined,
    heldBy: [
      "tests/agent/account/routes.test.ts › shows the number masked, from their proven chat, and offers no way to change it here (ACW3)",
    ],
  },
  accountDetailsKept: {
    fact: "A name changed on the web account is kept as the person's own words (what they asked to be called), and an email as the one the chat's memory of their details holds; neither is a way to sign in",
    rests:
      "`saveName` and `saveEmail` in agent/channels/account.ts; `setCallName` in db/services/portal.ts; `patchUserProfile` in db/services/user-profile.ts",
    heldBy: [
      "tests/agent/account/routes.test.ts › keeps a name typed on our page as their own words, and says it back",
      "tests/agent/account/routes.test.ts › keeps an email as the one the chat knows as theirs, and refuses one that is not an address",
    ],
  },
  accountDisconnectAll: {
    fact: "Disconnecting every app on the web account runs each one's own disconnect (the chat's, with its receipt, for an account; the connection service's for another app), and names any that did not finish",
    rests: "`disconnectEverything` in agent/channels/account.ts",
    heldBy: [
      "tests/agent/account/routes.test.ts › disconnects and deletes each by the chat's own path, and says so whole",
      "tests/agent/account/routes.test.ts › never says deleted for one that did not finish: it names it",
    ],
  },
  accountDeleteIsErasure: {
    fact: "Deleting the account on the web opens the same approved erasure as the chat's `delete_everything`, only once a code sent to the person's own chat for that purpose is typed in the browser that asked, and then ends every web session of theirs",
    rests:
      "`sendDeleteCode` and `confirmDelete` in agent/channels/account.ts; `eraseFromWeb` in agent/lib/app/actions.ts; `checkSignInCode`'s purpose in db/services/web-sign-in.ts",
    check: () =>
      /async function startErasure[\s\S]*openRequest\(rights, "erase", "approved"\)/u.test(
        readFileSync("agent/lib/app/actions.ts", "utf8")
      )
        ? undefined
        : "the web account's delete no longer opens the approved erasure",
    heldBy: [
      "tests/agent/account/routes.test.ts › with the right code for deleting, starts the chat's erasure, ends every web session, and says it began",
      "tests/agent/account/routes.test.ts › deletes nothing on a wrong code, a used one, or one that opens someone else's account",
      "db/tests/web-sign-in.test.ts › answers only the purpose it was made for: a delete code signs nobody in, and a sign-in code deletes nothing (ACW5)",
    ],
  },
  neverSold: {
    fact: "Nothing sells, brokers or scores data: no port is for selling or passing data on to a broker or reseller, or for credit or lending, and no such package is a dependency (verification G6, decision GV3)",
    rests:
      "the ports in config/public-pages.ts (every port, so a new one does not compile until its words say what it sees); package.json",
    check: () => {
      const packages = z
        .object({
          dependencies: z.record(z.string(), z.string()).optional(),
          devDependencies: z.record(z.string(), z.string()).optional(),
        })
        .parse(JSON.parse(readFileSync("package.json", "utf8")));
      const trade =
        /(?:^|[/-])(?:brokers?|resell\w*|data-?sale|credit|lending|loans?|equifax|experian|transunion)(?:$|[/-])/iu;
      return missing([
        ...Object.keys(publicPages.ports)
          .filter((port) => trade.test(port))
          .map((port) => `the ${port} port sells, brokers or scores`),
        ...Object.keys({
          ...packages.dependencies,
          ...packages.devDependencies,
        })
          .filter((name) => trade.test(name))
          .map((name) => `${name} is a dependency`),
      ]);
    },
  },
  googleNeverThroughApps: {
    fact: "No Google app is ever offered or connected through the connection service, at any status: Google goes through our own connector only (verification G7, decision GV4)",
    rests:
      "`appConnections.neverOffered` in config/settings.ts (CMB2, CMB10), read by `offeredApps` in agent/lib/apps/connection/offer.ts",
    check: () => {
      const never: readonly string[] = appConnections.neverOffered;
      return missing(
        [
          "gmail",
          "googlecalendar",
          "googlecontacts",
          "googledocs",
          "googledrive",
          "googlesheets",
          "googleslides",
          "googletasks",
          "googlesuper",
        ]
          .filter((app) => !never.includes(app))
          .map((app) => `${app} could come through the connection service`)
      );
    },
    heldBy: [
      "tests/agent/apps/connection/offer.test.ts › never offers a Google app, whatever lists it and at any status",
      "adapters/apps/composio/contract.test.ts › holds no Google app, and every offered action's identifiers, links and hints follow the schema rules",
    ],
  },
  encryptedInTransit: {
    fact: "Every adapter that talks to Google, a chat app or an AI model names only https addresses, apart from a helper on this machine's own loopback, which no server runs (verification G9, decision GV5)",
    rests:
      "the adapters under adapters/connector, mail, calendar, contacts, files, tasks, channel, llm, content-screen and memory-search",
    check: () =>
      missing(
        sourceFilesUnder(
          [
            "connector",
            "mail",
            "calendar",
            "contacts",
            "files",
            "tasks",
            "channel",
            "llm",
            "content-screen",
            "memory-search",
          ].map((port) => `adapters/${port}`)
        ).flatMap((file) =>
          [
            ...readFileSync(file, "utf8").matchAll(
              /["'`]http:\/\/(?!127\.0\.0\.1[:/"'`]|localhost[:/"'`])[^"'`\s]*/gu
            ),
          ].map(([address]) => `${file} names ${address.slice(1)}`)
        )
      ),
  },
  backupsSealed: {
    fact: "Each night's copy of the database is sealed before it leaves the server: the single-host deployment pipes the dump straight into gpg (AES-256), and a cell's backup seals its dump with rclone's crypt before the copy goes (verification G9, decision GV5)",
    rests:
      "`backup` in deploy/au-host/server.sh (AH21); deploy/backup/backup.sh (DK6); deploy/backup/sftp.sh",
    check: () => {
      const host = readFileSync("deploy/au-host/server.sh", "utf8");
      const cell = readFileSync("deploy/backup/backup.sh", "utf8");
      return missing([
        ...(/\}\s*\|\s*gpg_quiet --symmetric --cipher-algo AES256/u.test(host)
          ? []
          : ["the single host's nightly dump is no longer piped into gpg"]),
        ...(cell.includes("RCLONE_CONFIG_SEALED_TYPE=crypt") &&
        cell.includes("copy /work sealed:")
          ? []
          : [
              "a cell's backup no longer seals its dump with crypt before the copy",
            ]),
      ]);
    },
    heldBy: [
      "tests/deploy/backup-sftp.test.ts › refuses a file that is not sealed, and copies nothing",
    ],
  },
  edgeAndHost: {
    fact: "In the one-host kit, the server people use is reached only through a network vendor's tunnel, where TLS ends, and runs on a machine its operator rents from a hosting company; a deployment's web pages may be served from that vendor's edge too (LND6)",
    rests:
      "deploy/au-host/compose.tunnel.yaml (the tunnel service, no published ports); deploy/au-host/Caddyfile (port 80 only behind the tunnel)",
    check: () => {
      const tunnel = readFileSync("deploy/au-host/compose.tunnel.yaml", "utf8");
      const caddy = readFileSync("deploy/au-host/Caddyfile", "utf8");
      return missing([
        ...(/\n {2}tunnel:\n/u.test(tunnel) &&
        tunnel.includes("ports: !reset []")
          ? []
          : ["the single host is no longer reached only through its tunnel"]),
        ...(/TLS ends at Cloudflare's edge/u.test(caddy)
          ? []
          : ["the host's way in no longer says where TLS ends"]),
      ]);
    },
  },
  outputsFromOwnCode: {
    fact: "The landing page's outputs are stills of what the product's own code makes, from made-up input: the comparison page `pageHtml` serves, a deck the local documents adapter makes, its first slide drawn by the slide pictures the product looks at before sending one, and the receipt page `/rights/receipt/<id>` serves, all by `pnpm site:outputs` (LND10)",
    rests:
      "scripts/render-outputs.ts; `receiptPageHtml` in core/rights/receipt.ts, which agent/channels/rights.ts serves; site/src/outputs/provenance.json",
    check: () => {
      const script = readFileSync("scripts/render-outputs.ts", "utf8");
      const route = readFileSync("agent/channels/rights.ts", "utf8");
      const provenance = readFileSync(
        "site/src/outputs/provenance.json",
        "utf8"
      );
      return missing([
        ...[
          "pageHtml(page,",
          "receiptPageHtml({",
          "slideSheetsHtml(",
          '"local-documents"',
          "madeUp: true",
        ].flatMap((call) =>
          script.includes(call)
            ? []
            : [`render-outputs.ts no longer calls ${call}`]
        ),
        ...(route.includes("receiptPageHtml({")
          ? []
          : ["the receipt route no longer serves receiptPageHtml"]),
        ...(provenance.includes("scripts/render-outputs.ts")
          ? []
          : ["the outputs' provenance no longer names their script"]),
      ]);
    },
  },
  infrastructureOnRecord: {
    fact: "The serving deployment states the companies under it by role, its host and its network edge, in its cell (`cell.infrastructure`), and the public record lists each one under its sub-processors in the privacy page's terms (the site audit of 2026-11-28, LND12)",
    rests:
      "`auCell.infrastructure` in deploy/au-host/derive.ts; `cell.infrastructure` in core/control-plane/types.ts and core/compliance/public-record.ts; `byRole` in web/components/trust/statement.tsx",
    check: () => {
      const derive = readFileSync("deploy/au-host/derive.ts", "utf8");
      const page = readFileSync("web/components/trust/statement.tsx", "utf8");
      return missing([
        ...(derive.includes('infrastructure: ["host", "edge"]')
          ? []
          : ["the single host's cell no longer states its host and its edge"]),
        ...(page.includes("statement.cell.infrastructure") &&
        page.includes("sections.subprocessors.byRole[role]")
          ? []
          : ["the record no longer lists the cell's host and edge"]),
      ]);
    },
    heldBy: [
      "tests/compliance/public-record.test.ts › lists the companies under the cell by role, from the cell's own line (LND12)",
    ],
  },
  servingHostBackups: {
    fact: "`servingHost.backups` names where the serving deployment's sealed copies are also kept: the countries the single-host deployment's own cell states for its backups",
    rests:
      "`servingHost` in config/settings.ts; `whereKeptOf` in config/public-pages.ts; `auCell.backups` in deploy/au-host/derive.ts",
    check: () => {
      const stated = [
        ...readFileSync("deploy/au-host/derive.ts", "utf8").matchAll(
          /atRest: "country:([A-Z]{2})"/gu
        ),
      ].map((match) => match[1]);
      const named: readonly string[] = servingHostSetting.backups;
      return named.join(",") === stated.join(",")
        ? undefined
        : `servingHost.backups is ${named.join(", ")}, the cell states ${stated.join(", ")}`;
    },
  },
} satisfies Readonly<Record<string, CodeFact>>;

export type FactId = keyof typeof facts;

export type StatementEntry =
  | {
      readonly fact: readonly FactId[];
      /** A part of the same sentence no check holds yet, named in the known issues too. */
      readonly unheldPart?: string;
    }
  | { readonly other: string }
  | { readonly unheld: string };

/**
 * Labels: a heading, a column, a button or a short tag. Matched by key and by form: short, one
 * phrase, no sentence inside it.
 */
export const labelRule = {
  key: /\.(?:title|heading|onThisPage|columns\.\d+|consentButton|contactButton|action|other|updated|pagesHeading|readIt|stillOpen|back|question|command|label|legalLabel|about|trust|privacy|terms|health|running|ready|nowhereYet|notStated|signed|published|noAgreement|noList|differences|ownPage|lines|backupsUndeclared|coversNothing|none|trainsUnknown|keepsUnknown|keepsUntilDeleted|keepsDays|offered|notOffered|nothingToCheck|momentsLabel)$/u,
  /**
   * Short, no full stop inside, and not itself a sentence: words under a label's key that end in a
   * full stop or an exclamation say something, and need their own entry; a question asks, and
   * may stay a label (decision GDV5).
   */
  fits: (text: string) =>
    text.length <= 60 && !/[.!?]\s+\S/u.test(text) && !/[.!]$/u.test(text),
};

/** A detail of the landing page's example chat or outputs: made up, and labelled so on the page. */
const demoExample =
  "a made-up detail of the landing page's example, labelled as made up beside it (LND2, LND3)";

/** The web account page's prompts and labels: they ask or name, and state nothing. */
const accountPrompt = "a prompt, a heading or a button of the web account page";

/** The web account page's sign-in facts (the code's life, tries, browser): held by no check here. */
const accountSignIn =
  "the web sign-in's own rules (a code's minutes and tries, one browser, what a connection allows), held by no check here yet";

/** The web's places' prompts and labels (WD1 to WD14): they ask or name, and state nothing. */
const placesPrompt =
  "a prompt, a heading or a button of the web's places (the dock, its menu, the vault's sections, People, Invites)";

/** A place's quiet line for an empty group: it says what the page shows, and no fact of the code. */
const placesEmpty =
  "a place's one quiet line for an empty group (WD4, WD5): what the page shows, no fact of the code";

/** The words a founder's share sheet offers to send with their invite link. */
const placesShareText =
  "the words a founder's share sheet offers to send a friend with their invite link, saying what the product is as the landing does";

/** A schedule row's reason: why a period was chosen, a reading for a lawyer, not a code fact. */
const scheduleReason =
  "why that period was chosen (a decision or a reading for a lawyer), beside the period the schedule's tests hold";

/** A floor's reason: what a law is read to ask, for a lawyer to confirm. */
const lawReading =
  "what a law is read to ask, for a lawyer to confirm; the floor's days are the config's, held by `schedule`";

/** Words picked by a declaration's value: the value is the fact, held where it is shown. */
const pickedBy = (fact: FactId) => ({ fact: [fact] });
const leadForm =
  "a heading, a field's label or a button of the waitlist page's leave form";

/** "on Telegram" or "Telegram today": the founders' deployment's state, not a code fact. */
const TELEGRAM_TODAY =
  '"on Telegram" or "Telegram today": the founders\' deployment\'s state, while every market\'s file enables iMessage';

/** A policy's own beta line: "We", that it may change, and that its date says when. */
const PAGE_PRACTICE =
  '"We" means the team that runs it, the page may change, and its date says when it last did: the founders\' practice of dating `landingSite.pages`';

/** When it reads a connected account: when asked, and on its own only for what was said yes to. */
const WHEN_IT_READS =
  "when it reads a connected account: when asked, and on its own only for the check-ins and help someone said yes to";

/** A browser press or fill that asks first, naming the site, the button and the total. */
const BROWSER_ASKS =
  "that the browser asks before a press that books, pays or orders, or a fill or upload, naming the site, the button and the total (`actGate` in agent/subagents/browser-agent/lib/commit.ts)";

/** Where to write: an address, and that a person reads it. */
const WRITE_TO =
  "where to write: the privacy address the domain's mail routing serves, which the founders read (a practice; no reply time is promised)";

export const statementMap = {
  // The trust page ---------------------------------------------------------------------------
  "trust.intro.0": { fact: ["recordFromWhatRuns"] },
  "trust.intro.1": { fact: ["noLawClaimed"] },
  "trust.written": { fact: ["recordFromWhatRuns"] },
  "trust.unavailable.body": { fact: ["recordFromWhatRuns"] },
  "trust.sections.open.nowhere": { fact: ["whereOpen"] },
  "trust.sections.open.opened": { fact: ["whereOpen"] },
  "trust.sections.open.counts": { fact: ["whereOpen", "declines"] },
  "trust.sections.vendors.intro": { fact: ["vendorsNamed"] },
  "trust.sections.vendors.readyCarrying": { fact: ["vendorsNamed"] },
  "trust.sections.vendors.readyDeployment": { fact: ["vendorsNamed"] },
  "trust.sections.own.intro": { fact: ["ownRuns"] },
  "trust.sections.locations.intro": { fact: ["locations"] },
  "trust.sections.locations.ours": { fact: ["locations", "hostRestated"] },
  "trust.sections.locations.ownMachine": {
    fact: ["hostRestated", "inviteOnly"],
  },
  // The landing site's privacy page, for the deployment that serves people (AH17).
  "trust.sections.locations.hosted": { fact: ["servingHost", "locations"] },
  // The Mini App's line on where what it keeps is stored (PT3).
  "copy.app.where.promiseWhere": { fact: ["locations", "hostRestated"] },
  "copy.app.where.promiseWhereOwnMachine": {
    fact: ["hostRestated", "inviteOnly"],
  },
  "trust.sections.locations.backups": {
    fact: ["locations", "servingHostBackups"],
  },
  "trust.sections.exceptions.intro": { fact: ["exceptions"] },
  "trust.sections.retention.intro": { fact: ["schedule"] },
  "trust.sections.retention.floor": { fact: ["schedule"] },
  "trust.sections.retention.floorFrom": { fact: ["schedule"] },
  "trust.sections.keeps.intro": { fact: ["keeps"] },
  "trust.sections.keeps.noTraining": {
    fact: ["neverTrains", "trainingWaivers", "keeps"],
  },
  "trust.sections.keeps.zeroRetention": { fact: ["keeps"] },
  // A table cell's state, picked by the declaration it describes (a sentence, so not a label: GDV5).
  "trust.sections.keeps.trainsUnknown": pickedBy("keeps"),
  "trust.sections.keeps.offered": pickedBy("keeps"),
  "trust.sections.keeps.notOffered": pickedBy("keeps"),
  "trust.sections.keeps.nothingToCheck": pickedBy("keeps"),
  "trust.sections.exceptions.none": pickedBy("exceptions"),
  "trust.sections.keeps.trainsYes": { fact: ["keeps"] },
  "trust.sections.keeps.trainsNo": { fact: ["keeps"] },
  "trust.sections.keeps.keepsNoFixedLimit": { fact: ["keeps"] },
  "trust.sections.keeps.keepsNothing": { fact: ["keeps"] },
  "trust.sections.keeps.keepsNothingExcept": { fact: ["keeps"] },
  "trust.sections.keeps.checkedOn": { fact: ["keeps"] },
  "trust.sections.keeps.notChecked": { fact: ["keeps"] },
  "trust.sections.disclosure.intro": { fact: ["disclosure"] },
  "trust.sections.disclosure.first": { fact: ["disclosure"] },
  "trust.sections.disclosure.daily": { fact: ["disclosure"] },
  "trust.sections.disclosure.reminder": { fact: ["disclosure"] },
  "trust.sections.disclosure.sincere": { fact: ["disclosure"] },
  "trust.sections.disclosure.group": { fact: ["disclosure"] },
  "trust.sections.disclosure.ownWording": { fact: ["disclosure"] },
  "trust.sections.replies.read": {
    unheld:
      "that the reading for a reply's shape is never added to memory and goes with the conversation",
  },
  "trust.sections.replies.followUps": {
    unheld:
      "the follow-ups' rules (yes to check-ins first, sensible hours, never in a group or on a sensitive matter)",
  },
  "trust.sections.replies.readIn": { fact: ["replies"] },
  "trust.sections.replies.followUpsIn": { fact: ["replies"] },
  "trust.sections.replies.offEverywhere": { fact: ["replies"] },
  "trust.sections.injections.body": { fact: ["injections"] },
  "trust.sections.injections.counts": { fact: ["injections"] },
  "trust.sections.injections.actions": { fact: ["injections"] },
  "trust.sections.injections.gaps": { fact: ["injections"] },
  "trust.sections.injections.noGaps": { fact: ["injections"] },
  "trust.sections.crisis.noLine": { fact: ["crisis"] },
  "trust.sections.subprocessors.intro": { fact: ["subprocessors"] },
  "trust.sections.subprocessors.built": {
    unheld:
      "that the model catalog is the one call made at build time, with no user data on it",
  },
  "trust.sections.subprocessors.byRole.edge": {
    fact: ["edgeAndHost", "infrastructureOnRecord"],
  },
  "trust.sections.subprocessors.byRole.host": {
    fact: ["edgeAndHost", "infrastructureOnRecord"],
  },
  "trust.sections.subprocessors.unnamed": {
    other:
      "what is not decided yet (the company, the host, the database provider): a statement about the founders' paperwork",
  },
  "trust.sections.policies.intro": {
    fact: ["noLawClaimed", "inviteOnly"],
    unheldPart: PAGE_PRACTICE,
  },
  "trust.sections.policies.privacy": { fact: ["noLawClaimed"] },
  "trust.sections.policies.terms": { fact: ["noLawClaimed"] },
  "trust.sections.policies.health": { fact: ["noLawClaimed"] },
  "trust.sections.google.statement": {
    other: "Google's Limited Use statement, a commitment in Google's terms",
  },
  "trust.sections.google.readsGoTo": {
    fact: ["quickVendors", "breakGlassWeek", "neverTrains"],
  },
  "trust.sections.google.readsGoToWithQuick": {
    fact: ["quickVendors", "breakGlassWeek", "neverTrains"],
  },
  "trust.sections.google.practices.0": { fact: ["googleReadsFirst"] },
  "trust.sections.google.practices.1": {
    fact: ["schedule"],
    unheldPart: WHEN_IT_READS,
  },
  "trust.sections.google.practices.2": {
    fact: ["workCardsTwoDays", "disconnectDeletes"],
  },
  "trust.sections.google.practices.3": {
    fact: ["quickVendors", "breakGlassWeek", "neverTrains"],
  },
  "trust.sections.google.practices.4": { fact: ["googleWritesAsk"] },
  // What Google's policy forbids, said outright (G6), and how what it reads is protected (G9).
  "trust.sections.google.practices.7": {
    fact: ["neverSold", "noAdvertising"],
    unheldPart: WHEN_IT_READS,
  },
  "trust.sections.google.practices.8": {
    fact: ["encryptedInTransit", "backupsSealed"],
  },
  // PT4: both halves, the revoke and what is said when Google did not confirm it.
  "trust.sections.google.practices.5": {
    fact: ["googleRevokeTold"],
    unheldPart: "that Google's keys are sealed under the person's own key",
  },
  "trust.sections.google.practices.6": {
    other:
      "Google's own process for a restricted scope (verification, a yearly assessment, the test-user cap)",
  },
  "trust.sections.google.notInUse": { fact: ["googleOffered"] },
  "trust.sections.google.inUse": { fact: ["googleOffered"] },
  // Words picked by a declaration's value.
  "exceptionWords.channel-platform": pickedBy("exceptions"),
  "exceptionWords.public-web": pickedBy("exceptions"),
  "exceptionWords.user-connector": pickedBy("exceptions"),
  "exceptionWords.abuse-carveout": pickedBy("exceptions"),
  "exceptionWords.founders-test": pickedBy("exceptions"),
  "exceptionWords.open-retention": pickedBy("exceptions"),
  "exceptionWords.chosen-seller": pickedBy("exceptions"),
  "trainingWords.request-param": pickedBy("keeps"),
  "trainingWords.account-setting": pickedBy("keeps"),
  "trainingWords.contract": pickedBy("keeps"),
  "trainingWords.impossible": pickedBy("keeps"),
  "trainingWords.not-applicable": pickedBy("keeps"),
  "coverWords.processing": pickedBy("exceptions"),
  "coverWords.atRest": pickedBy("exceptions"),
  "coverWords.metadata": pickedBy("exceptions"),
  "coverWords.training": pickedBy("exceptions"),
  "coverWords.retention": pickedBy("exceptions"),
  "placeWords.UNKNOWN": pickedBy("locations"),
  "placeWords.GLOBAL": pickedBy("locations"),
  "placeWords.CELL": pickedBy("locations"),
  "placeWords.NONE": pickedBy("locations"),
  "placeWords.US": pickedBy("locations"),
  "placeWords.EU": pickedBy("locations"),
  "placeWords.EEA+CH": pickedBy("locations"),
  "placeWords.UK": pickedBy("locations"),
  "placeWords.AU": pickedBy("locations"),
  "placeWords.APAC": pickedBy("locations"),
  "firmnessWords.endpoint-bound": pickedBy("locations"),
  "firmnessWords.contract": pickedBy("locations"),
  "firmnessWords.config-flag": pickedBy("locations"),
  "firmnessWords.best-effort": pickedBy("locations"),
  "firmnessWords.none": pickedBy("locations"),
  "enforcementWords.purge_job": pickedBy("schedule"),
  "enforcementWords.ledger": pickedBy("schedule"),
  "enforcementWords.host": pickedBy("schedule"),
  "enforcementWords.by_hand": pickedBy("schedule"),
  "enforcementWords.person": pickedBy("vaultKept"),
  "enforcementWords.kept_for_good": pickedBy("retiredAddresses"),
  "erasureWords.purged_at_once": pickedBy("schedule"),
  "erasureWords.held_to_floor": pickedBy("schedule"),
  "erasureWords.kept_to_its_end": pickedBy("schedule"),
  // The policies (ruling R10, both founders, 2026-11-20): finished-reading pages, each sentence
  // read against the code.
  "policies.privacy.sections.0.paragraphs.0": {
    fact: ["capabilities", "disclosure"],
    unheldPart: TELEGRAM_TODAY,
  },
  "policies.privacy.sections.0.paragraphs.1": {
    fact: ["inviteOnly"],
    unheldPart: PAGE_PRACTICE,
  },
  // The record, said once: what it is (the design review's finding 4).
  "policies.privacy.sections.0.paragraphs.2": {
    fact: ["recordFromWhatRuns", "vendorsNamed", "locations", "schedule"],
  },
  "policies.privacy.sections.1.items.0.text": { fact: ["collectedKinds"] },
  "policies.privacy.sections.1.items.1.text": {
    fact: ["guardsDeleteFirst", "cardFilesNeverKept"],
  },
  "policies.privacy.sections.1.items.2.text": {
    fact: ["collectedKinds", "ageNeverSaid", "decisionsReachFurther"],
  },
  "policies.privacy.sections.1.items.3.text": {
    fact: ["memoryKinds", "healthAsks", "formDetails"],
  },
  "policies.privacy.sections.1.items.4.text": { unheld: WHEN_IT_READS },
  "policies.privacy.sections.1.items.5.text": {
    fact: ["ledgerWordless", "storesBeside"],
  },
  "policies.privacy.sections.1.items.6.text": { fact: ["usageCounts"] },
  "policies.privacy.sections.1.items.7.text": {
    fact: ["groups", "thirdPartyHashed"],
  },
  "policies.privacy.sections.1.items.8.text": {
    fact: [
      "signupHashed",
      "signUpForm",
      "waitlistKeeps",
      "waitlistEmailOnce",
      "waitlistLeadKeeps",
      "waitlistLeadOpenedByFoundersAndWelcome",
      "waitlistLeadWelcome",
      "waitlistWelcomeMailService",
      "neverSold",
      "neverTrains",
    ],
    unheldPart: "that signing in on the web keeps the session in a cookie",
  },
  "policies.privacy.sections.1.items.9.text": { fact: ["chatFeedbackKept"] },
  "policies.privacy.sections.2.items.0.text": {
    fact: ["capabilities", "googleWritesAsk"],
  },
  "policies.privacy.sections.2.items.1.text": {
    fact: ["crisis", "ageStops", "guardsDeleteFirst", "injections"],
  },
  "policies.privacy.sections.2.items.2.text": {
    fact: ["ledgerWordless", "rightsWords"],
  },
  "policies.privacy.sections.2.items.3.text": { fact: ["usageCounts"] },
  "policies.privacy.sections.2.closing.0": {
    fact: ["noAdvertising"],
    unheldPart:
      '"nothing it holds about you is used for advertising": the founders\' practice, beside the code facts that nothing promotes and no advertising port or package exists',
  },
  "policies.privacy.sections.3.items.0.text": {
    fact: ["neverTrains", "recordFromWhatRuns", "keeps"],
  },
  "policies.privacy.sections.3.items.1.text": {
    fact: ["vendorsNamed", "exceptions"],
  },
  "policies.privacy.sections.3.items.2.text": {
    fact: ["exceptions", "trainingWaivers"],
  },
  "policies.privacy.sections.3.items.3.text": {
    fact: ["exceptions", "trainingWaivers", "moneyInTesting"],
  },
  "policies.privacy.sections.3.items.4.text": {
    fact: ["googleNeverThroughApps", "exceptions", "testersShareApps"],
  },
  "policies.privacy.sections.3.items.5.text": { fact: ["breakGlassWeek"] },
  "policies.privacy.sections.3.items.6.text": { fact: ["shareAsks"] },
  // The network edge and the host, named by role (the site audit of 2026-11-28, LND6).
  "policies.privacy.sections.3.items.7.text": { fact: ["edgeAndHost"] },
  "policies.privacy.sections.3.closing.0": {
    fact: ["recordFromWhatRuns", "vendorsNamed", "infrastructureOnRecord"],
  },
  "policies.privacy.sections.4.paragraphs.0": { fact: ["locations"] },
  // "Where it is kept" opens with the record's own sentence for the running host (`whereKeptOf`).
  "policies.whereOnRecord": { fact: ["locations", "hostRestated"] },
  "policies.whereUnasked": {
    other: "points to the record, where the record could not be asked just now",
  },
  "policies.privacy.sections.5.items.0.text": { fact: ["schedule"] },
  "policies.privacy.sections.5.items.1.text": {
    fact: ["schedule", "formDetails"],
  },
  "policies.privacy.sections.5.items.2.text": {
    fact: ["attachmentsNightly", "schedule"],
  },
  "policies.privacy.sections.5.items.3.text": { fact: ["storesBeside"] },
  "policies.privacy.sections.5.items.4.text": { fact: ["screenshotsWeek"] },
  "policies.privacy.sections.5.items.5.text": { fact: ["workCardsTwoDays"] },
  "policies.privacy.sections.5.items.6.text": {
    fact: ["newestPointOnly", "cityKeptAfterShare"],
  },
  "policies.privacy.sections.5.items.7.text": { fact: ["groups", "schedule"] },
  "policies.privacy.sections.5.items.8.text": { fact: ["schedule"] },
  "policies.privacy.sections.5.items.9.text": {
    fact: ["schedule", "traceFloors"],
  },
  "policies.privacy.sections.5.items.10.text": {
    fact: ["schedule", "ledgerWordless"],
  },
  "policies.privacy.sections.5.items.11.text": { fact: ["schedule"] },
  "policies.privacy.sections.5.items.12.text": { fact: ["waitlistKeeps"] },
  "policies.privacy.sections.5.items.13.text": { fact: ["waitlistEmailOnce"] },
  "policies.privacy.sections.5.items.14.text": { fact: ["chatFeedbackDays"] },
  "policies.privacy.sections.5.items.15.text": {
    fact: [
      "waitlistLeadKeeps",
      "waitlistLeadWelcome",
      "waitlistWelcomeMailService",
      "waitlistLeadBlocks",
    ],
  },
  "policies.privacy.sections.5.closing.0": {
    fact: ["schedule", "recordFromWhatRuns"],
    unheldPart:
      "that a person is told when a legal hold stops a deletion they asked for (`eraseOnHold` in core/rights/copy.ts)",
  },
  "policies.privacy.sections.6.paragraphs.0": { fact: ["rightsWords"] },
  "policies.privacy.sections.6.items.0.text": {
    fact: ["stops", "consentFirst"],
  },
  "policies.privacy.sections.6.items.1.text": { fact: ["rightsWords"] },
  "policies.privacy.sections.6.items.2.text": { fact: ["rightsWords"] },
  "policies.privacy.sections.6.items.3.text": { fact: ["rightsWords"] },
  "policies.privacy.sections.6.items.4.text": {
    fact: ["rightsWords", "exportOnce"],
  },
  "policies.privacy.sections.6.items.5.text": {
    fact: ["forgets", "forgetTakesBack", "ledgerWordless"],
  },
  "policies.privacy.sections.6.items.6.text": {
    fact: ["rightsWords", "forgets", "storesBeside", "googleRevokeTold"],
  },
  "policies.privacy.sections.6.items.7.text": { fact: ["rightsWords"] },
  "policies.privacy.sections.6.items.8.text": {
    fact: ["rightsWords", "healthAsks"],
  },
  "policies.privacy.sections.6.items.9.text": {
    fact: ["rightsWords", "schedule"],
  },
  "policies.privacy.sections.6.items.10.text": {
    fact: ["disconnectDeletes", "alwaysAsks"],
  },
  "policies.privacy.sections.6.closing.0": { other: WRITE_TO },
  // Age, in one place (the design review's findings 2 and 3; the cold verifier's finding 1).
  "policies.privacy.sections.7.paragraphs.0": {
    fact: ["ageStops", "ageAskedOnce"],
  },
  "policies.privacy.sections.7.paragraphs.1": {
    fact: ["decisionsReachFurther", "ageStops"],
  },
  "policies.privacy.sections.7.paragraphs.2": {
    fact: ["ageCorrection"],
    unheldPart: "that a person reads the privacy address",
  },
  "policies.privacy.sections.8.paragraphs.0": {
    fact: [
      "ageStops",
      "crisis",
      "guardsDeleteFirst",
      "dailyLimit",
      "testerMessageLimits",
      "abuseCoolOff",
    ],
    unheldPart:
      "that which rules apply, whether it is open and whether someone is in the beta are decided with no person (`publicStateOf`, the market gate)",
  },
  "policies.privacy.sections.8.items.0.text": {
    fact: ["decisionsReachFurther", "schedule", "vendorsNamed"],
  },
  "policies.privacy.sections.8.items.1.text": {
    fact: ["inviteOnly"],
    unheldPart:
      "that whether it is open and whether someone is in the beta are decided by code (`publicStateOf`, the market gate)",
  },
  // A plain statement, or the year they give, stops it; a hint only asks (ADM1).
  "policies.privacy.sections.8.items.2.text": {
    fact: ["ageStops", "decisionsReachFurther"],
  },
  "policies.privacy.sections.8.items.3.text": {
    fact: ["crisis", "decisionsReachFurther"],
  },
  "policies.privacy.sections.8.items.4.text": { fact: ["dailyLimit"] },
  "policies.privacy.sections.8.items.5.text": {
    fact: ["testerMessageLimits"],
  },
  "policies.privacy.sections.8.items.6.text": { fact: ["abuseCoolOff"] },
  "policies.privacy.sections.8.items.7.text": {
    fact: ["guardsDeleteFirst"],
  },
  "policies.privacy.sections.8.closing.0": { fact: ["crisis"] },
  "policies.privacy.sections.8.closing.1": { other: WRITE_TO },
  // The Google section: the record's own statement and practices, and one line for the reads.
  "policies.privacy.sections.9.paragraphs.0": {
    other: "Google's Limited Use statement, a commitment in Google's terms",
  },
  "policies.privacy.sections.9.items.0.text": { fact: ["googleReadsFirst"] },
  "policies.privacy.sections.9.items.1.text": {
    fact: ["schedule"],
    unheldPart: WHEN_IT_READS,
  },
  "policies.privacy.sections.9.items.2.text": {
    fact: ["workCardsTwoDays", "disconnectDeletes"],
  },
  "policies.privacy.sections.9.items.3.text": {
    fact: ["quickVendors", "breakGlassWeek", "neverTrains"],
  },
  // "Never sold:" (G6), the record's own practice.
  "policies.privacy.sections.9.items.4.text": {
    fact: ["neverSold", "noAdvertising"],
    unheldPart: WHEN_IT_READS,
  },
  "policies.privacy.sections.9.items.5.text": { fact: ["googleWritesAsk"] },
  "policies.privacy.sections.9.items.6.text": {
    fact: ["googleRevokeTold", "sealedStores"],
  },
  // "How it is protected:" (G9), the record's own practice.
  "policies.privacy.sections.9.items.7.text": {
    fact: ["encryptedInTransit", "backupsSealed"],
  },
  "policies.privacy.sections.9.items.8.text": {
    other:
      "Google's own process for a restricted scope (verification, a yearly assessment, the test-user cap)",
  },
  "policies.privacy.sections.10.paragraphs.0": {
    fact: ["sealedStores", "waitlistLeadKeeps"],
  },
  // In transit and the backups, and nothing about the database at rest (G9, G11).
  "policies.privacy.sections.10.paragraphs.1": {
    fact: ["encryptedInTransit", "backupsSealed"],
  },
  "policies.privacy.sections.10.paragraphs.2": {
    fact: ["ledgerWordless", "breakGlassWeek"],
    unheldPart:
      "that every view of the operators' console is written to the ledger",
  },
  // The terms' own words; the control plane's four keep their `termsPage.body.*` entries.
  "policies.terms.sections.0.paragraphs.0": { other: "what the page covers" },
  "policies.terms.sections.0.paragraphs.1": {
    fact: ["inviteOnly"],
    unheldPart: PAGE_PRACTICE,
  },
  "policies.terms.sections.0.paragraphs.2": {
    fact: ["recordFromWhatRuns", "vendorsNamed", "locations", "schedule"],
  },
  "policies.terms.sections.1.paragraphs.0": { fact: ["capabilities"] },
  "policies.terms.sections.1.paragraphs.1": {
    fact: ["disclosure", "escalationDisclosure"],
  },
  "policies.terms.sections.2.paragraphs.0": { fact: ["inviteRules"] },
  "policies.terms.sections.2.paragraphs.1": {
    fact: ["inviteRules"],
    unheldPart:
      "that an operator takes an invite back (a practice: `pnpm ctl beta revoke`)",
  },
  "policies.terms.sections.2.paragraphs.2": {
    other: "points to the privacy policy's Age section, which says it once",
  },
  "policies.terms.sections.3.paragraphs.0": { unheld: TELEGRAM_TODAY },
  "policies.terms.sections.3.paragraphs.1": { fact: ["numberByButton"] },
  "policies.terms.sections.3.paragraphs.2": {
    fact: ["decisionsReachFurther", "declines"],
  },
  "policies.terms.sections.4.paragraphs.0": {
    fact: ["capabilities", "googleWritesAsk"],
  },
  "policies.terms.sections.4.paragraphs.1": {
    fact: ["nudgesTwo", "noAdvertising", "rightsWords"],
    unheldPart:
      "that it messages first only for what was set up or said yes to",
  },
  "policies.terms.sections.5.paragraphs.0": { fact: ["alwaysAsks"] },
  "policies.terms.sections.5.items.0.text": {
    fact: ["alwaysAsks", "googleWritesAsk"],
  },
  "policies.terms.sections.5.items.1.text": { fact: ["googleWritesAsk"] },
  "policies.terms.sections.5.items.2.text": {
    fact: ["alwaysAsks", "connectedWritesAsk", "googleWritesAsk"],
  },
  "policies.terms.sections.5.items.3.text": {
    fact: ["alwaysAsks", "moneyInTesting"],
  },
  "policies.terms.sections.5.items.4.text": {
    fact: ["alwaysAsks"],
    unheldPart: BROWSER_ASKS,
  },
  "policies.terms.sections.5.items.5.text": {
    fact: ["alwaysAsks"],
    unheldPart: BROWSER_ASKS,
  },
  "policies.terms.sections.5.items.6.text": { fact: ["shareAsks"] },
  "policies.terms.sections.5.items.7.text": { fact: ["alwaysAsks"] },
  "policies.terms.sections.5.closing.0": {
    fact: ["alwaysAsks"],
    unheldPart:
      "that a yes is bound to the exact thing, asked again on a changed detail, and runs out (`commitment.ts`, `commit.ts`)",
  },
  "policies.terms.sections.5.closing.1": {
    fact: ["googleWritesAsk"],
    unheldPart:
      "that a slot a read could have suggested asks with the value shown (`slotApproval` in agent/lib/messaging/taint.ts)",
  },
  "policies.terms.sections.5.closing.2": { fact: ["groups"] },
  "policies.terms.sections.6.paragraphs.0": { fact: ["moneyInTesting"] },
  "policies.terms.sections.6.paragraphs.1": {
    fact: ["moneyInTesting", "noCardsKept"],
    unheldPart: BROWSER_ASKS,
  },
  "policies.terms.sections.6.paragraphs.2": {
    fact: ["exceptions", "trainingWaivers"],
  },
  "policies.terms.sections.6.paragraphs.3": {
    unheld:
      "that a person can set spending limits, which only ever stop a purchase, and that every purchase still asks",
  },
  "policies.terms.sections.7.paragraphs.0": {
    fact: ["guardsDeleteFirst", "cardFilesNeverKept"],
    unheldPart:
      "that a photo or scanned page is read by the scan reader first to find a card",
  },
  "policies.terms.sections.7.paragraphs.1": {
    fact: ["browserHonest", "inviteOnly", "storeRefusalSaid"],
  },
  "policies.terms.sections.7.paragraphs.2": {
    unheld:
      "that some sites are refused outright and some only get a link (`refused-stores.ts`, the domain table)",
  },
  "policies.terms.sections.7.paragraphs.3": {
    fact: ["crisis"],
    unheldPart: "that no person is alerted when a crisis is read",
  },
  "policies.terms.sections.8.paragraphs.0": {
    fact: ["accountOffersOnProof"],
    unheldPart:
      "Google's own cap on how many people can connect an unverified app",
  },
  "policies.terms.sections.8.paragraphs.1": {
    fact: ["googleReadsFirst"],
    unheldPart: WHEN_IT_READS,
  },
  "policies.terms.sections.8.paragraphs.2": { unheld: accountSignIn },
  "policies.terms.sections.8.paragraphs.3": {
    fact: ["disconnectDeletes"],
    unheldPart:
      "that memory said yes to and made pages and files stay, and the receipt names what was deleted",
  },
  "policies.terms.sections.8.paragraphs.4": { fact: ["googleRevokeTold"] },
  "policies.terms.sections.9.paragraphs.0": {
    fact: ["neverTrains", "recordFromWhatRuns"],
  },
  "policies.terms.sections.9.paragraphs.1": {
    fact: ["exceptions", "trainingWaivers"],
  },
  "policies.terms.sections.9.paragraphs.2": {
    fact: ["vendorsNamed", "recordFromWhatRuns"],
  },
  "policies.terms.sections.9.paragraphs.3": { fact: ["breakGlassWeek"] },
  "policies.terms.sections.10.paragraphs.0": {
    fact: ["stops", "consentFirst"],
  },
  "policies.terms.sections.10.paragraphs.1": { fact: ["forgets"] },
  "policies.terms.sections.10.paragraphs.2": {
    fact: ["rightsWords", "forgets", "storesBeside"],
  },
  "policies.terms.sections.10.paragraphs.3": { fact: ["rightsWords"] },
  "policies.terms.sections.10.paragraphs.4": { fact: ["schedule"] },
  "policies.terms.sections.11.paragraphs.0": {
    fact: ["abuseAtBeta"],
    unheldPart:
      "that a daily limit on work holds for each person and, at it, says when it can do more",
  },
  "policies.terms.sections.12.paragraphs.0": {
    fact: ["incidentToldOnce"],
    unheldPart:
      "that features and the service can change (the founders' practice), and that it says so when it couldn't finish what was asked",
  },
  "policies.contact.paragraphs.0": { other: WRITE_TO },
  "trust.statusLink": {
    other:
      "a link's words: points to our own status page, /status (cold audit 256)",
  },
  // The health, terms and crisis pages ---------------------------------------------------------
  "healthPolicyPage.body.0": {
    other: "what the page covers",
  },
  "healthPolicyPage.body.1": { fact: ["neverTrains", "recordFromWhatRuns"] },
  "healthPolicyPage.body.2": { fact: ["healthAsks", "forgets"] },
  "healthPolicyPage.body.3": {
    fact: ["healthQuietFirst"],
    unheldPart: '"It sends no promotional messages"',
  },
  "healthPolicyPage.body.4": { fact: ["newestPointOnly"] },
  "healthPolicyPage.body.5": { fact: ["clinicianNotice"] },
  "termsPage.body.0": { fact: ["disclosure"] },
  "termsPage.body.1": { fact: ["ageStops"] },
  "termsPage.body.2": { fact: ["clinicianNotice"] },
  "termsPage.body.3": { fact: ["stops"] },
  "crisisProtocolPage.body.0": {
    other: "emergency numbers, about the services people call",
  },
  "crisisProtocolPage.body.1": {
    unheld: "that no person is alerted when a crisis is read",
  },
  "crisisProtocolPage.body.2": { fact: ["crisis"] },
  "crisisProtocolPage.body.3": { fact: ["crisis"] },
  "crisisProtocolPage.body.4": { fact: ["crisis", "disclosure"] },
  "crisisProtocolPage.body.5": { fact: ["crisis"] },
  "crisisProtocolPage.body.6": { fact: ["crisis"] },
  // The landing site --------------------------------------------------------------------------
  "siteCopy.title": {
    other: "the site's name and what it is, no fact about what it does",
  },
  // Its last sentence, that the code is public and free for personal use, is the repository's and
  // its licence's (PolyForm Noncommercial 1.0.0, 2026-12-16), no fact about what the code does.
  "siteCopy.description": { fact: ["capabilities", "forgets"] },
  // The growth plan's hero (LND1): the outcome it leads with, then the one plain sentence, whose
  // three jobs are `capabilities`' tools; it names no chat app (LND20).
  "siteCopy.headline": {
    other:
      "the outcome the page leads with; the plain sentence under it says what it is",
  },
  "siteCopy.lede": { fact: ["capabilities"] },
  // The example chat (LND2, OSS8): labelled made up on the page, and the work it shows is
  // `capabilities`' make_document (a deck, from photos and a voice note read as words) and
  // make_video (their photos as a short captioned video that says it was made with AI).
  "siteCopy.demo.note": { other: "says the example chat is made up" },
  "siteCopy.demo.ask": { fact: ["capabilities"] },
  "siteCopy.demo.onIt": {
    other: "the short line a long job sends first, before its one answer",
  },
  "siteCopy.demo.reply": { fact: ["capabilities"] },
  "siteCopy.demo.video.madeWithAi": {
    other:
      "the label make_video burns into a made video's corner (VS3), shown on the example's video",
  },
  "siteCopy.demo.pageTitle": { other: demoExample },
  "siteCopy.demo.pageNote": { fact: ["capabilities"] },
  ...Object.fromEntries(
    [
      "attached.0",
      "attached.1",
      "steps.0",
      "steps.1",
      "steps.2",
      "deck.lines.0",
      "deck.lines.1",
      "deck.lines.2",
      "deck.kind",
      "deck.detail",
      "video.kind",
      "video.detail",
      "video.captions.0",
      "video.captions.1",
      "video.captions.2",
      "video.posterAlt",
      "pageHead.0",
      "pageHead.1",
      "pageHead.2",
      "pageHead.3",
      ...[0, 1, 2].flatMap((row) =>
        [0, 1, 2, 3].map((cell) => `pageRows.${String(row)}.${String(cell)}`)
      ),
    ].map((key) => [`siteCopy.demo.${key}`, { other: demoExample }])
  ),
  // The story under the hero (OSS8). A chapter's heading leads; the paragraph under it says what
  // runs. The photographs are illustrations of made-up example chats, and the page says so.
  ...Object.fromEntries(
    [
      "chapters.0.id",
      "chapters.0.shots.0.id",
      "chapters.0.shots.1.id",
      "chapters.1.id",
      "chapters.1.shots.0.id",
      "chapters.2.id",
      "chapters.2.shots.0.id",
      "chapters.3.id",
      "chapters.3.shots.0.id",
    ].map((key) => [
      `siteCopy.story.${key}`,
      { other: "a name the page's markup uses, never shown" },
    ])
  ),
  ...Object.fromEntries(
    [
      "chapters.0.shots.0.alt",
      "chapters.0.shots.1.alt",
      "chapters.1.shots.0.alt",
      "chapters.2.shots.0.alt",
      "chapters.3.shots.0.alt",
    ].map((key) => [
      `siteCopy.story.${key}`,
      {
        other:
          "what a photograph shows: an illustration of a made-up example chat, said to be one on the page (OSS8)",
      },
    ])
  ),
  ...Object.fromEntries(
    [
      "chapters.0.title",
      "chapters.1.title",
      "chapters.2.title",
      "chapters.3.title",
    ].map((key) => [
      `siteCopy.story.${key}`,
      {
        other:
          "a chapter's heading; the paragraph under it says what the code does",
      },
    ])
  ),
  "siteCopy.story.chapters.0.body": {
    other:
      "how research runs: web_search and run_browser in a background job, whose claims a judge checks against what was read (README, 'Works in the background'; docs/architecture.md)",
  },
  "siteCopy.story.chapters.0.shots.0.point": {
    other:
      "names the first photograph: research whose claims a judge checks against what was read (README, 'Works in the background')",
  },
  "siteCopy.story.chapters.0.shots.0.caption": { fact: ["capabilities"] },
  "siteCopy.story.chapters.0.shots.1.point": {
    other:
      "names the second photograph: run_code on the files a person sends, in the code machine, its network denied at every status (HX21)",
  },
  "siteCopy.story.chapters.0.shots.1.caption": {
    other:
      "the code machine: run_code on the files a person sends, its network denied at every status (HX21)",
  },
  "siteCopy.story.chapters.1.body": { fact: ["capabilities"] },
  "siteCopy.story.chapters.1.shots.0.caption": { fact: ["capabilities"] },
  "siteCopy.story.chapters.2.body": { fact: ["capabilities"] },
  "siteCopy.story.chapters.2.shots.0.caption": { fact: ["capabilities"] },
  // Its last sentence is the audit ledger: an irreversible tool cannot reach the framework without
  // a row on it (AGENTS.md, "Control plane"), which whoever runs the code reads with `pnpm ctl`.
  "siteCopy.story.chapters.3.body": {
    fact: ["alwaysAsks", "googleWritesAsk"],
  },
  "siteCopy.story.chapters.3.shots.0.caption": { fact: ["googleWritesAsk"] },
  "siteCopy.story.picturesNote": {
    other:
      "says what the photographs are: illustrations made with AI, of example chats whose names and figures are made up (site/src/shots/provenance.json)",
  },
  // What it is, in plain words (OSS12): its tools are `capabilities`', and what always asks.
  "siteCopy.whatItIs.body": {
    fact: ["capabilities", "alwaysAsks", "googleWritesAsk"],
  },
  "siteCopy.whatItIs.questions.0.answer": {
    other:
      "the code's licence, PolyForm Noncommercial 1.0.0: free for personal and other noncommercial use, and the founders' hello address for a business licence",
  },
  "siteCopy.whatItIs.questions.1.answer": {
    other:
      "how the published code is run: from compose.yaml on a host the person owns, with the keys the deployment supplies, every feature and vendor off until it is turned on (docs/deployment.md, config/features.ts)",
  },
  "siteCopy.whatItIs.questions.2.answer": {
    other:
      "where it talks: Telegram, and the other channels the code holds, each behind a provider account of its own (README)",
  },
  "siteCopy.close.title": {
    other:
      "the closing's heading; the paragraph under it says how the code is run",
  },
  "siteCopy.close.body": {
    other:
      "how the published code is run and built: from compose.yaml on a host the person owns, through adapters whose keys the deployment supplies, every vendor behind a switch that is off until it is turned on (the layer law, config/features.ts), under PolyForm Noncommercial 1.0.0",
  },
  "siteCopy.close.business": {
    other:
      "a contact line: the founders' hello address, for a business licence (PolyForm Noncommercial 1.0.0)",
  },
  // What it hands back (LND3): each a file or message the code makes today.
  "siteCopy.outputs.note": { fact: ["outputsFromOwnCode"] },
  "siteCopy.outputs.page.caption": {
    fact: ["capabilities", "outputsFromOwnCode"],
  },
  "siteCopy.outputs.page.alt": { other: demoExample },
  "siteCopy.outputs.deck.caption": {
    fact: ["capabilities", "outputsFromOwnCode"],
  },
  "siteCopy.outputs.deck.alt": { other: demoExample },
  "siteCopy.outputs.receipt.caption": {
    fact: ["capabilities", "rightsWords", "outputsFromOwnCode"],
  },
  "siteCopy.outputs.receipt.alt": { other: demoExample },
  "siteCopy.shareAlt": { other: "what the share picture shows" },
  "siteCopy.navLabel": { other: "a landmark's name for a screen reader" },
  // The hero alone (OSS7): the header's mail link about a business licence, its phone form and its
  // subject; the three facts under the action; and the line at the foot.
  "siteCopy.enterprise": {
    other:
      "a link's words: a mail to the founders' address about a business licence (PolyForm Noncommercial 1.0.0)",
  },
  "siteCopy.enterpriseShort": {
    other: "the same link's words on a phone",
  },
  "siteCopy.enterpriseSubject": {
    other: "the subject the mail link fills in",
  },
  "siteCopy.facts.0": {
    other:
      "how the published code is run: from compose.yaml on a host the person owns (docs/deployment.md)",
  },
  "siteCopy.facts.1": {
    other:
      "the layer law: it works through adapters whose keys the deployment, or the person connecting an account, supplies, and keeps its records in the deployment's own database",
  },
  "siteCopy.facts.2": {
    other:
      "the code's licence, PolyForm Noncommercial 1.0.0: free for personal and other noncommercial use",
  },
  "siteCopy.madeBy": {
    other: "who made it: the founders' names (LND8)",
  },
  "siteCopy.github": { other: "a link's words, to the code's repository" },
  "siteCopy.licence": { other: "a link's words, to the code's licence" },
  // Read with the action by a screen reader: where it leads.
  "siteCopy.startNote": { other: "where the action leads: the repository" },
  "siteCopy.notFound.body": { other: "a page that is not there" },
  "siteCopy.robotsNote.0": { other: "who may fetch the site's own pages" },
  "siteCopy.robotsNote.1": { fact: ["neverTrains"] },
  "siteCopy.llms.summary": {
    fact: ["capabilities", "forgets", "neverTrains"],
  },
  "siteCopy.llms.privacy": { other: "what a page is about" },
  "siteCopy.llms.code": {
    other: "what a link is about: the code, and its licence",
  },
  // The site's privacy notice (2026-12-16): the hosted beta's end is the founders' word; the site's
  // own collecting is held by tests/site/build.test.ts.
  "siteCopy.pages.privacy.description": { other: "what the page is about" },
  "siteCopy.pages.privacy.sections.0.body.0": {
    other:
      "that the hosted beta ended: its server shut down on 16 December 2026 and its database and every backup of it deleted, the list included, the founders' word (OSS1)",
  },
  "siteCopy.pages.privacy.sections.1.body.0": {
    other:
      "what this static site does: no form, no cookie and nothing from another origin (its content policy and its one script, held by tests/site/build.test.ts), and what any web host sees",
  },
  "siteCopy.pages.privacy.sections.2.body.0": {
    other:
      "who decides for a deployment someone runs from the code: its operator",
  },
  "siteCopy.pages.privacy.sections.3.body.0": {
    other: "the founders' address to write to",
  },
  // The lines the bot sends first --------------------------------------------------------------
  // The landing site's cards, each a thing it does (decision GDV5); none may buy (F03, below).
  // Six work moments since SITE-1 (ruling R9): the inbox (inbox-triage, mail-draft-reply), a
  // time with the invite behind a yes, a deck, a reminder (schedules-create), a comparison on a
  // page (web_search, make_page), and forgetting.
  "siteCopy.moments.0.ask": { fact: ["capabilities"] },
  "siteCopy.moments.0.reply": { fact: ["capabilities"] },
  "siteCopy.moments.1.ask": { fact: ["capabilities"] },
  "siteCopy.moments.1.reply": { fact: ["capabilities", "googleWritesAsk"] },
  "siteCopy.moments.2.ask": { fact: ["capabilities"] },
  "siteCopy.moments.2.reply": { fact: ["capabilities"] },
  "siteCopy.moments.3.ask": { fact: ["capabilities"] },
  "siteCopy.moments.3.reply": { fact: ["capabilities"] },
  "siteCopy.moments.4.ask": { fact: ["capabilities"] },
  "siteCopy.moments.4.reply": { fact: ["capabilities"] },
  "siteCopy.moments.5.ask": { fact: ["forgets"] },
  "siteCopy.moments.5.reply": { fact: ["forgets"] },
  // The web account page (decision GDV5): its prompts and labels, what disconnecting deletes,
  // and the sign-in's own facts, which no check here holds yet (named in the known issues).
  "accountCopy.signInTitle": { other: accountPrompt },
  "accountCopy.signInHeading": { other: accountPrompt },
  "accountCopy.numberLabel": { other: accountPrompt },
  "accountCopy.numberHint": { other: accountPrompt },
  "accountCopy.sendCode": { other: accountPrompt },
  "accountCopy.invalidNumber": { other: accountPrompt },
  "accountCopy.notOpenHeading": { fact: ["signInListWhereKept"] },
  "accountCopy.notOpenListHeading": {
    fact: ["signInListWhereKept", "whereOpen"],
  },
  "accountCopy.waitlist": { fact: ["signInListWhereKept", "waitlistKeeps"] },
  "accountCopy.otherNumber": { other: accountPrompt },
  "accountCopy.codeHeading": { other: accountPrompt },
  "accountCopy.codeLabel": { other: accountPrompt },
  "accountCopy.signIn": { other: accountPrompt },
  "accountCopy.newCode": { other: accountPrompt },
  "accountCopy.lockedHeading": { other: accountPrompt },
  "accountCopy.goneHeading": { other: accountPrompt },
  "accountCopy.busyHeading": { other: accountPrompt },
  "accountCopy.busyBody": { other: accountPrompt },
  "accountCopy.welcomeTitle": { other: accountPrompt },
  "accountCopy.welcomeHeading": { other: accountPrompt },
  "accountCopy.connectGoogle": { other: accountPrompt },
  "accountCopy.notNow": { other: accountPrompt },
  "accountCopy.accountTitle": { other: accountPrompt },
  "accountCopy.accountHeading": { other: accountPrompt },
  "accountCopy.reconnect": { other: accountPrompt },
  "accountCopy.disconnect": { other: accountPrompt },
  "accountCopy.connect": { other: accountPrompt },
  "accountCopy.connectByKey": { fact: ["accountKeyPage"] },
  // More apps, through the connection service (the apps round).
  "accountCopy.appOffered": { fact: ["alwaysAsks"] },
  "accountCopy.appHeld": { fact: ["appsHeldForCode"] },
  "accountCopy.appReconnect": { fact: ["appsReconnectUnused"] },
  "policies.terms.sections.8.paragraphs.5": {
    fact: ["appsDeleteConfirmed", "appsHeldForCode"],
  },
  "accountCopy.lapsedNotHere": { fact: ["accountOffersOnProof"] },
  "accountCopy.signOut": { other: accountPrompt },
  "accountCopy.disconnectTitle": { other: accountPrompt },
  "accountCopy.disconnectHeading": { other: accountPrompt },
  "accountCopy.disconnectButton": { other: accountPrompt },
  "accountCopy.keep": { other: accountPrompt },
  "accountCopy.signedOutTitle": { other: accountPrompt },
  "accountCopy.signedOutHeading": { other: accountPrompt },
  "accountCopy.signInAgain": { other: accountPrompt },
  "accountCopy.signInLink": { other: accountPrompt },
  "accountCopy.signInBody": { unheld: accountSignIn },
  // Two screens for a country not open (the fix stage, UIV3; ruling R6): the list and its rollout
  // only where the market keeps one, and plainly not available anywhere else.
  "accountCopy.notOpenListBody": {
    fact: ["signInListWhereKept", "opensGradually", "waitlistKeeps"],
  },
  "accountCopy.notOpenBody": { fact: ["signInListWhereKept", "declines"] },
  "accountCopy.codeBody": { unheld: accountSignIn },
  "accountCopy.wrongCode": { unheld: accountSignIn },
  "accountCopy.wrongCodeLast": { unheld: accountSignIn },
  "accountCopy.lockedBody": { unheld: accountSignIn },
  "accountCopy.goneBody": { unheld: accountSignIn },
  "accountCopy.chatCode": { unheld: accountSignIn },
  "accountCopy.consoleChatCode": { fact: ["consoleCode"] },
  "accountCopy.welcomeBody": { unheld: accountSignIn },
  "accountCopy.signedInAs": { unheld: accountSignIn },
  "accountCopy.allows": { unheld: accountSignIn },
  "accountCopy.lapsed": { unheld: accountSignIn },
  "accountCopy.notHere": { unheld: accountSignIn },
  "accountCopy.doneConnected": { unheld: accountSignIn },
  "accountCopy.donePartial": { unheld: accountSignIn },
  "accountCopy.doneDeclined": { unheld: accountSignIn },
  "accountCopy.doneFailed": { unheld: accountSignIn },
  "accountCopy.doneNotHere": { fact: ["accountRefusedHere"] },
  "accountCopy.signedOutBody": { unheld: accountSignIn },
  "accountCopy.trustLine": { fact: ["neverTrains", "disconnectDeletes"] },
  "accountCopy.disconnectBody": { fact: ["disconnectDeletes"] },
  "accountCopy.doneDisconnected": { fact: ["disconnectDeletes"] },
  // The one account page (the founder, 2026-11-26; ACW1 to ACW9).
  "accountCopy.reachLabel": { other: accountPrompt },
  "accountCopy.reachChat": { other: accountPrompt },
  "accountCopy.mailName": { other: accountPrompt },
  "accountCopy.mailLine": { fact: ["agentMailNamedSenders", "agentMailKeeps"] },
  "accountCopy.mailSelect": { other: accountPrompt },
  "accountCopy.detailsLabel": { other: accountPrompt },
  "accountCopy.nameLabel": { other: accountPrompt },
  "accountCopy.emailLabel": { other: accountPrompt },
  "accountCopy.notAdded": { other: accountPrompt },
  "accountCopy.change": { other: accountPrompt },
  "accountCopy.add": { other: accountPrompt },
  "accountCopy.phoneLabel": { other: accountPrompt },
  "accountCopy.phoneLine": { fact: ["accountNumberFixed"] },
  "accountCopy.connectionsLabel": { other: accountPrompt },
  "accountCopy.connected": { other: accountPrompt },
  "accountCopy.privacyLabel": { other: accountPrompt },
  "accountCopy.privacyLine": { fact: ["neverTrains", "noAdvertising"] },
  "accountCopy.forgetLine": { fact: ["forgets"] },
  "accountCopy.memoryLink": { other: accountPrompt },
  "accountCopy.trustLink": { other: accountPrompt },
  "accountCopy.manageLabel": { other: accountPrompt },
  "accountCopy.disconnectAllName": { other: accountPrompt },
  "accountCopy.disconnectAllLine": {
    fact: ["accountDisconnectAll", "disconnectDeletes"],
  },
  "accountCopy.deleteAccountName": { other: accountPrompt },
  "accountCopy.deleteAccountSr": { other: accountPrompt },
  "accountCopy.deleteAccountLine": { fact: ["accountDeleteIsErasure"] },
  "accountCopy.delete": { other: accountPrompt },
  "accountCopy.nameTitle": { other: accountPrompt },
  "accountCopy.nameHeading": { other: accountPrompt },
  "accountCopy.nameBody": { fact: ["accountDetailsKept"] },
  "accountCopy.nameInvalid": { other: accountPrompt },
  "accountCopy.emailTitle": { other: accountPrompt },
  "accountCopy.emailHeading": { other: accountPrompt },
  "accountCopy.emailBody": { fact: ["accountDetailsKept"] },
  "accountCopy.emailInvalid": { other: accountPrompt },
  "accountCopy.save": { other: accountPrompt },
  "accountCopy.keepAsIs": { other: accountPrompt },
  "accountCopy.doneName": { fact: ["accountDetailsKept"] },
  "accountCopy.doneEmail": { fact: ["accountDetailsKept"] },
  "accountCopy.disconnectAllTitle": { other: accountPrompt },
  "accountCopy.disconnectAllHeading": { other: accountPrompt },
  "accountCopy.disconnectAllBody": {
    fact: ["accountDisconnectAll", "disconnectDeletes"],
  },
  "accountCopy.disconnectAllButton": { other: accountPrompt },
  "accountCopy.doneAll": {
    fact: ["accountDisconnectAll", "disconnectDeletes"],
  },
  "accountCopy.doneAllPartial": { fact: ["accountDisconnectAll"] },
  "accountCopy.doneAllNone": { fact: ["accountDisconnectAll"] },
  "accountCopy.deleteTitle": { other: accountPrompt },
  "accountCopy.deleteHeading": { other: accountPrompt },
  "accountCopy.deleteBody": { fact: ["accountDeleteIsErasure"] },
  "accountCopy.deleteKept": { fact: ["accountDeleteIsErasure", "rightsWords"] },
  "accountCopy.deleteSendCode": { other: accountPrompt },
  "accountCopy.keepAccount": { other: accountPrompt },
  "accountCopy.deleteCodeHeading": { other: accountPrompt },
  "accountCopy.deleteCodeBody": { fact: ["accountDeleteIsErasure"] },
  "accountCopy.deleteButton": { other: accountPrompt },
  "accountCopy.deleteNoChatHeading": { other: accountPrompt },
  "accountCopy.deleteNoChatBody": {
    fact: ["accountDeleteIsErasure", "rightsWords"],
  },
  "accountCopy.deletedTitle": { other: accountPrompt },
  "accountCopy.deletedHeading": { fact: ["accountDeleteIsErasure"] },
  "accountCopy.deletedBody": { fact: ["accountDeleteIsErasure"] },
  "accountCopy.deletedLink": { other: accountPrompt },
  "accountCopy.chatEraseCode": { fact: ["accountDeleteIsErasure"] },
  "copy.onboarding.disclosure": { fact: ["disclosure"] },
  // Each market's own words, sent first or on a crisis turn (decision GDV5).
  "markets.__default__.disclosure": { fact: ["disclosure"] },
  "markets.kr.notices.thirdParty": { fact: ["disclosure"] },
  "markets.kr.notices.thirdPartyNoName": { fact: ["disclosure"] },
  "markets.kr.notices.outputLabel": { fact: ["disclosure"] },
  "markets.au.safety.crisisResource": { fact: ["crisis"] },
  "markets.ca.safety.crisisResource": { fact: ["crisis"] },
  "markets.in.safety.crisisResource": { fact: ["crisis"] },
  "markets.nz.safety.crisisResource": { fact: ["crisis"] },
  "markets.sg.safety.crisisResource": { fact: ["crisis"] },
  "copy.onboarding.consent": {
    fact: ["neverTrains", "stops", "trustLinked", "consentFirst"],
  },
  "copy.onboarding.consentReminder": { fact: ["consentFirst"] },
  "copy.onboarding.contact": {
    unheld:
      "that a typed number cannot be confirmed and the shared contact is what is asked",
  },
  "copy.onboarding.contactReminder": {
    unheld:
      "that a typed number cannot be confirmed and the shared contact is what is asked",
  },
  "copy.onboarding.welcome": { other: "a greeting" },
  "copy.onboarding.welcomeBack": { fact: ["disclosure"] },
  "copy.onboarding.stopped": { fact: ["consentFirst", "stops"] },
  "copy.onboarding.help": { fact: ["disclosure", "stops"] },
  "copy.onboarding.groupNote": { fact: ["disclosure", "groups"] },
  "copy.onboarding.groupIntro": { fact: ["disclosure", "groups"] },
  "copy.onboarding.groupNotSetUp": { fact: ["groups"] },
  "copy.onboarding.groupLeaving": { fact: ["groups"] },
  "copy.notice.daily": { fact: ["disclosure"] },
  "copy.notice.reminder": { fact: ["disclosure"] },
  "copy.notice.sincere": { fact: ["disclosure"] },
  "copy.notice.noFeelings": { fact: ["disclosure"] },
  "copy.botProfile.description": { fact: ["disclosure", "stops"] },
  "copy.botProfile.about": { fact: ["disclosure", "stops"] },
  "copy.botProfile.commands.0.description": { other: "a command's name" },
  "copy.botProfile.commands.1.description": { fact: ["stops", "consentFirst"] },
  "copy.botProfile.commands.2.description": { other: "a command's name" },
  "copy.botProfile.commands.3.description": { other: "a command's name" },
  "copy.beta.usageNotice": { fact: ["usageCounts"] },
  "copy.decline.off": { fact: ["declines", "disclosure"] },
  // The UI round (R6): prepared, and no promise of a message, since nothing is held from a decline.
  "copy.decline.waitlist": {
    fact: ["declines", "disclosure", "opensGradually"],
  },
  "copy.decline.waitlistLink": { fact: ["declines"] },
  "copy.decline.hold": { fact: ["declines", "disclosure"] },
  "copy.decline.deny": { fact: ["declines"] },
  "copy.decline.beta": {
    fact: ["declines", "disclosure", "inviteOnly", "opensGradually"],
  },
  "copy.decline.channel_off": { fact: ["declines", "disclosure"] },
  "copy.decline.unknown_country": { fact: ["declines", "disclosure"] },
  "copy.decline.needs_evidence": { fact: ["declines", "disclosure"] },
  "copy.decline.channel_lane": {
    unheld:
      "\"It works on Telegram\": the founders' deployment's state, not a code fact; it no longer names iMessage, which has no Linq line (copy-public-8, cold audit 268)",
  },
  // The founders' answer F20 with ruling R4: what the assistant's mail store keeps, kind by kind.
  "ports.agent-mail.sees": { fact: ["agentMailKeeps"] },
  // The record's row on filed mail (round e5's addendum): a reply's words only until passed on,
  // two days at most, in the same words; the periods are the config's.
  "retention.filed_mail.kept": { fact: ["agentMailKeeps", "schedule"] },
  // The sign-up page's line above the button (the founders' answer F8, 2026-11-19).
  "portal.consent.consentAttest": { fact: ["consentStartsAChat"] },
  "portal.consent.consentPlain": { fact: ["consentStartsAChat"] },
  "portal.consent.policiesLine": {
    other:
      "points to the Terms and the privacy policy, as links on the sign-up page, and agrees to nothing (ruling R10)",
  },
  // The waitlist's lines in a chat and on its page (the founders' answer F13, rulings R3, R8).
  "copy.onboarding.placeHeld": {
    fact: ["heldChatStop", "waitlistNoticeLocked", "opensGradually"],
    unheldPart:
      "\"I'll message you right here when it's your turn\": the notice goes only when an operator runs `pnpm ctl waitlist notify` once that market's sign-off is in force and it is live, and a market that opens to beta first tells nobody (R3)",
  },
  "copy.onboarding.placeForgotten": { fact: ["heldChatStop"] },
  "copy.onboarding.opened": { fact: ["waitlistNoticeLocked"] },
  "copy.waitlistPage.body.0": { fact: ["disclosure", "whereOpen"] },
  // PT1: the page asks, and a chat holds a place too (`holdAPlace`). The UI round (R6): a typed
  // number is never promised a message; only a chat hold is. The fix stage (UIV6): a chat holds one
  // only from the sign-up page's own message (`mayCarryAVisit`), so that is the way the line names.
  // Since OBW2: the email is how we write, and nothing texts a number left on the page.
  "copy.waitlistPage.body.1": {
    fact: ["waitlistKeeps", "waitlistEmailOnce", "waitlistNoticeLocked"],
    unheldPart:
      '"we\'ll write to you there when your place is ready": the founders write that email by hand when they give the place, since `beta accept` prints the address and sends nothing (CBT20)',
  },
  "copy.waitlistPage.body.2": {
    fact: ["waitlistKeeps", "heldChatStop", "waitlistNoticeLocked"],
  },
  "copy.waitlistPage.body.3": { fact: ["waitlistKeeps"] },
  "copy.waitlistPage.body.4": { fact: ["waitlistEmailOnce"] },
  // The email field's hint (CBT20): what it is for, and that a place given deletes it.
  "copy.waitlistPage.emailHint": { fact: ["waitlistEmailOnce"] },
  // Said on joining: the digest kept with the number, and nothing about a chat (cold finding 9).
  // And, since the UI round (R6), that access is opening gradually and only a chat hold is told.
  "copy.waitlistPage.results.joined": {
    fact: ["waitlistKeeps", "opensGradually", "waitlistEmailOnce"],
    unheldPart:
      '"if you added an email we\'ll write to you there when your place is ready": the founders write that email by hand when they give the place, since `beta accept` prints the address and sends nothing (CBT20)',
  },
  "copy.waitlistPage.heading": { fact: ["opensGradually"] },
  // The landing site's list (cold checks K1 and W3): the consent its form shows, the app's leave
  // form and every answer the app's /waitlist page gives a post from it.
  "copy.waitlistLead.consent": {
    fact: [
      "waitlistLeadKeeps",
      "waitlistLeadOpenedByFoundersAndWelcome",
      "waitlistLeadWelcome",
      "waitlistLeadConfirmsAge",
    ],
  },
  // The words before the consent named the welcome note (WLM1), which a page published before
  // still shows: a join under them is kept as before and sent no note.
  "copy.waitlistLead.consentBefore": {
    fact: [
      "waitlistLeadKeeps",
      "waitlistLeadOpenedByFoundersAndWelcome",
      "waitlistLeadWelcome",
    ],
  },
  // The welcome note (WLM5): the founders' own words to someone who joined. Its greeting, thanks
  // and sign-off state nothing; the origin is the launch story the site already tells (founders'
  // body); the aim is said as an aim; "a few people at a time" rests on how access opens.
  "copy.welcomeLetter.subject": { fact: ["waitlistLeadKeeps"] },
  "copy.welcomeLetter.preheader": {
    other: "who the note is from: the two founders",
  },
  "copy.welcomeLetter.greeting": { other: "a greeting that names nobody" },
  "copy.welcomeLetter.thanks": {
    other:
      "the founders' thanks for joining, which states nothing the code does",
  },
  "copy.welcomeLetter.origin": {
    other:
      "the launch story the site already tells: two friends who built it for themselves first",
  },
  // "We'll write to you" as the list's joined line says it: the founders open a lead to write.
  "copy.welcomeLetter.opening": {
    fact: [
      "inviteOnly",
      "opensGradually",
      "waitlistLeadOpenedByFoundersAndWelcome",
    ],
  },
  "copy.welcomeLetter.aim": {
    other:
      "the founders' aim, said as an aim ('our aim is'), never as what runs today",
  },
  "copy.welcomeLetter.signoff": { other: "a letter's sign-off" },
  "copy.welcomeLetter.signature": { other: "the founders' first names" },
  "copy.welcomeLetter.role": { other: "who the founders are: its founders" },
  "copy.welcomeLetter.fromName": {
    other: "the sender's name an inbox shows: the founders, at the product",
  },
  "copy.welcomeLetter.footerWhy": {
    fact: ["waitlistLeadWelcome", "waitlistLeadKeeps"],
  },
  "copy.welcomeLetter.footerLeave": {
    other:
      "a link's words, to the app's waitlist page, where an email is taken off",
  },
  "copy.welcomeLetter.footerNoReply": { fact: ["welcomeRepliesUnread"] },
  // The 'ready' note (WLM34): sent by the sweep once a founder invites a lead from the console.
  // No place exists when it is sent (WLA1, WLA15): any word here about a place rests on the
  // conditional place too.
  "copy.welcomeLetter.readyLine": {
    fact: ["waitlistLeadInvite", "waitlistLeadPlace"],
  },
  "copy.welcomeLetter.readyButton": {
    other: "a button's words, opening the invite the note carries",
  },
  "copy.welcomeLetter.readySubject": {
    fact: ["waitlistLeadInvite", "waitlistLeadPlace"],
  },
  // The muted line under the 'ready' note's button (WLA6).
  "copy.welcomeLetter.readyNote": {
    fact: ["waitlistLeadReadyNote", "waitlistLeadPlace"],
  },
  "copy.welcomeLetter.readyPreheader": {
    other:
      "what the note carries and who it is from: an invite, from the two founders",
  },
  "copy.waitlistLead.leaveHeading": { other: leadForm },
  "copy.waitlistLead.leaveLabel": { other: leadForm },
  "copy.waitlistLead.leave": { other: leadForm },
  "copy.waitlistLead.backLink": {
    other: "a link's words, back to the landing site",
  },
  "copy.waitlistLead.results.joined": {
    fact: ["waitlistLeadKeeps", "waitlistLeadOpenedByFoundersAndWelcome"],
  },
  "copy.waitlistLead.results.invalid": { fact: ["waitlistLeadNothingKept"] },
  "copy.waitlistLead.results.busy": { fact: ["waitlistLeadNothingKept"] },
  "copy.waitlistLead.results.left": { fact: ["waitlistLeadKeeps"] },
  "copy.waitlistLead.results.leaveInvalid": {
    other:
      "a form's answer to a mistyped email, which says nothing is kept or changed",
  },
  // The sign-up page's lines for someone not let in yet (the UI round, rulings R1 and R6). A
  // state's own line promises nothing: it shows whether or not this visit can offer the hold.
  // The sign-up page's foot (SITE-1, ruling R9): whose it is, without the word "personal".
  "portal.foot.personal": { fact: ["ownNumber", "capabilities"] },
  "portal.notYet.inviteOnly": { fact: ["inviteOnly", "opensGradually"] },
  "portal.notYet.full": { fact: ["inviteOnly", "opensGradually"] },
  "portal.notYet.waitlist": { fact: ["opensGradually", "whereOpen"] },
  // The sign-up form's list by email (OBW2): what the box agrees to, and the line once joined. The
  // email is written by the founders, by hand, once they give the place (`beta accept`, CBT20).
  "portal.notYet.waitlistConsent": {
    fact: ["signUpForm", "waitlistEmailOnce"],
    unheldPart:
      '"may email me once when my place is ready": the founders write that email by hand when they give the place, since `beta accept` prints the address and sends nothing (CBT20)',
  },
  "portal.notYet.joinedList": {
    fact: ["signUpForm", "waitlistEmailOnce", "opensGradually"],
    unheldPart:
      '"we\'ll email you when your place is ready": the founders write that email by hand when they give the place, since `beta accept` prints the address and sends nothing (CBT20)',
  },
  "portal.form.emailHint": { fact: ["signUpForm", "waitlistEmailOnce"] },
  "portal.notYet.waitlisted": {
    fact: ["holdKeptWhereOffered", "waitlistNoticeLocked", "opensGradually"],
    unheldPart:
      "\"{{name}} will message you in that chat when it's your turn\": the notice goes only when an operator runs `pnpm ctl waitlist notify` once that market's sign-off is in force and it is live, and a market that opens to beta first tells nobody (R3)",
  },
  // The published schedule's words (PT16 walks every reason, PT2, PT8, PT12 and PT13 the kept
  // words of the rows they changed or added). A reason says why a period was chosen.
  "retention.attachments.kept": { fact: ["attachmentsNightly", "schedule"] },
  "retention.waitlist.kept": {
    fact: ["waitlistKeeps", "waitlistEmailOnce", "heldChatStop", "schedule"],
  },
  "retention.waitlist_site.kept": {
    fact: [
      "waitlistLeadKeeps",
      "schedule",
      "waitlistLeadWelcome",
      "waitlistWelcomeMailService",
      "waitlistLeadInvite",
      "waitlistLeadBlocks",
    ],
  },
  "retention.form_details.kept": { fact: ["formDetails", "schedule"] },
  "retention.made_files.kept": { fact: ["storesBeside"] },
  "retention.work_desk.kept": {
    fact: ["workCardsTwoDays", "disconnectDeletes", "storesBeside"],
  },
  "retention.live_location.kept": { fact: ["newestPointOnly", "storesBeside"] },
  "retention.kept_sign_ins.kept": { fact: ["storesBeside"] },
  "retention.vault.kept": { fact: ["vaultKept"] },
  "retention.export_links.kept": { fact: ["storesBeside"] },
  "retention.receipts.kept": { fact: ["storesBeside"] },
  // Each assistant address given out, kept for good as a keyed check that names nobody (AMH8).
  "retention.retired_mail_addresses.kept": pickedBy("retiredAddresses"),
  "retention.retired_mail_addresses.basis": pickedBy("retiredAddresses"),
  "retention.messages.basis": { other: scheduleReason },
  "retention.session_runs.basis": { other: scheduleReason },
  "retention.account.basis": { other: scheduleReason },
  "retention.group_context.basis": { other: scheduleReason },
  "retention.group_errands.basis": { other: scheduleReason },
  "retention.code_files.basis": { other: scheduleReason },
  "retention.infrastructure_logs.basis": { other: scheduleReason },
  "retention.audit.basis": { fact: ["schedule"] },
  "retention.consent.basis": { other: scheduleReason },
  "retention.usage_counts.basis": { fact: ["usageCounts"] },
  "retention.rights_requests.basis": {
    fact: ["requesterForgotten", "schedule"],
  },
  "retention.backups.basis": { fact: ["replayByHand", "schedule"] },
  "retention.form_details.basis": { other: scheduleReason },
  "retention.made_files.basis": { other: scheduleReason },
  "retention.work_desk.basis": { other: scheduleReason },
  "retention.live_location.basis": { other: scheduleReason },
  "retention.kept_sign_ins.basis": { other: scheduleReason },
  // States a fact, not a reason: no job ends a vault item (cold finding 4).
  "retention.vault.basis": { fact: ["vaultKept"] },
  "retention.export_links.basis": { other: scheduleReason },
  "retention.receipts.basis": { other: scheduleReason },
  "retention.decline_records.basis": { other: scheduleReason },
  "retention.waitlist.basis": { other: scheduleReason },
  "retention.waitlist_site.basis": { other: scheduleReason },
  "retention.spend_totals.basis": { other: scheduleReason },
  "retention.operator_alerts.basis": { other: scheduleReason },
  "retention.usage_totals.basis": { other: scheduleReason },
  "retention.br.messages.basis": { other: lawReading },
  "retention.br.traces.floor.br-marco-civil/application-logs-6-months": {
    other: lawReading,
  },
  "retention.br.infrastructure_logs.floor.br-marco-civil/application-logs-6-months":
    { other: lawReading },
  "retention.in.messages.basis": { other: lawReading },
  "retention.in.messages.floor.in-dpdp/one-year-retention-floor": {
    other: lawReading,
  },
  "retention.in.traces.floor.in-dpdp/one-year-retention-floor": {
    other: lawReading,
  },
  "retention.in.infrastructure_logs.floor.in-dpdp/one-year-retention-floor": {
    other: lawReading,
  },
  "retention.in.audit.floor.in-dpdp/one-year-retention-floor": {
    other: lawReading,
  },
  // The web's four places (WD1 to WD14): their prompts and labels, and every line that says
  // something, on the fact it rests on.
  "placesCopy.dock.more": { other: placesPrompt },
  "placesCopy.dock.places.vault": { other: placesPrompt },
  "placesCopy.dock.places.people": { other: placesPrompt },
  "placesCopy.dock.places.invites": { other: placesPrompt },
  "placesCopy.dock.places.settings": { other: placesPrompt },
  "placesCopy.dock.memory": { other: placesPrompt },
  "placesCopy.dock.chat": { other: placesPrompt },
  "placesCopy.dock.logOut": { other: placesPrompt },
  "placesCopy.vault.logins": { other: placesPrompt },
  "placesCopy.vault.personal": { other: placesPrompt },
  "placesCopy.vault.agent": { other: placesPrompt },
  "placesCopy.vault.agentLine": { fact: ["vaultAgentItems"] },
  "placesCopy.vault.agentEmpty": { other: placesEmpty },
  "placesCopy.people.requests": { other: placesPrompt },
  "placesCopy.people.requestsEmpty": { other: placesEmpty },
  "placesCopy.people.personAsks": { fact: ["peopleAnswersAsTheCard"] },
  "placesCopy.people.agentAsks": {
    fact: ["agentRequestDeclinedOnWeb", "agentRequestsToChat"],
  },
  "placesCopy.people.accept": { other: placesPrompt },
  "placesCopy.people.notNow": { other: placesPrompt },
  "placesCopy.people.decline": { other: placesPrompt },
  "placesCopy.people.answerInChat": { other: placesPrompt },
  "placesCopy.people.handleName": { other: placesPrompt },
  "placesCopy.people.handleLine": { fact: ["ownHandleShown"] },
  "placesCopy.people.handleNone": { fact: ["ownHandleShown"] },
  "placesCopy.people.trusted": { other: placesPrompt },
  "placesCopy.people.trustedEmpty": { other: placesEmpty },
  "placesCopy.people.linkName": { other: placesPrompt },
  "placesCopy.people.linkLine": {
    fact: ["connectLinkAsks", "connectLinkOnce"],
  },
  "placesCopy.people.codeLine": {
    fact: ["connectLinkAsks", "connectLinkOnce"],
  },
  "placesCopy.people.codeAlso": { fact: ["connectLinkAsks"] },
  "placesCopy.people.codeName": { other: placesPrompt },
  "placesCopy.people.copy": { other: placesPrompt },
  "placesCopy.people.copied": { other: placesPrompt },
  "placesCopy.people.newLink": { other: placesPrompt },
  "placesCopy.people.peopleOff": { fact: ["placesSwitches"] },
  "placesCopy.people.chatNoCard": { fact: ["connectLinkAsks"] },
  "placesCopy.people.chatSpent": { fact: ["connectLinkOnce"] },
  "placesCopy.people.chatOwn": { fact: ["connectLinkAsks"] },
  "placesCopy.people.agents": { other: placesPrompt },
  "placesCopy.people.agentsOn": { other: placesPrompt },
  "placesCopy.people.agentsOff": { other: placesPrompt },
  "placesCopy.people.agentsOnLine": { fact: ["agentRequestsToChat"] },
  "placesCopy.people.agentsOffLine": { fact: ["agentAddressSwitch"] },
  "placesCopy.people.pause": { other: placesPrompt },
  "placesCopy.people.turnOn": { other: placesPrompt },
  "placesCopy.people.agentsNotHere": { fact: ["placesSwitches"] },
  "placesCopy.people.done.accepted": { fact: ["peopleAnswersAsTheCard"] },
  "placesCopy.people.done.notNow": { fact: ["peopleAnswersAsTheCard"] },
  "placesCopy.people.done.declined": { fact: ["agentRequestDeclinedOnWeb"] },
  "placesCopy.people.done.gone": {
    fact: ["peopleAnswersAsTheCard", "agentRequestDeclinedOnWeb"],
  },
  "placesCopy.people.done.linkNew": { fact: ["connectLinkOnce"] },
  "placesCopy.people.done.paused": { fact: ["agentAddressSwitch"] },
  "placesCopy.people.done.on": { fact: ["agentAddressSwitch"] },
  "placesCopy.invites.body": { fact: ["invitePlacesWhereServed"] },
  "placesCopy.invites.count": { fact: ["inviteCount"] },
  "placesCopy.invites.share": { other: placesPrompt },
  "placesCopy.invites.copy": { other: placesPrompt },
  "placesCopy.invites.copied": { other: placesPrompt },
  "placesCopy.invites.shareText": { other: placesShareText },
  "placesCopy.invites.noneLeft": { fact: ["inviteCount"] },
  "placesCopy.invites.newLink": { other: placesPrompt },
  "placesCopy.invites.linkNew": { fact: ["inviteLinkRenewed"] },
  "placesCopy.invites.closed": { fact: ["invitesFoundersOnly"] },
  "placesCopy.invites.notHere": { fact: ["inviteNoLinkWhere"] },
  "placesCopy.invites.noAddress": { fact: ["inviteNoLinkWhere"] },
  "placesCopy.invites.small": { fact: ["inviteCount"] },
} satisfies Readonly<Record<string, StatementEntry>>;

/**
 * What each port's vendor sees (`publicPages.ports`, the vendors table's third column). No
 * declaration field says what a vendor is sent, so these are held by nothing yet: each one is
 * listed, under one known issue.
 */
export const portSeesUnheld =
  "what each port's vendor sees (`publicPages.ports.*.sees`): no declaration field says what a vendor is sent";
