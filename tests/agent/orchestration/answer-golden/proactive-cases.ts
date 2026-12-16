/**
 * The answer golden's proactive results outside jobs (plan A, R2): each case one caller of
 * `deliverWorkResult` that is not a job's, driven through that caller's own exported code where it
 * has one, so the words it builds are in the record too. Six call sites stand on main, and they
 * reach the wire by three paths to the bytes:
 *
 * - words alone: the sign-in code (agent/lib/account/web.ts, `sendSignInCode`). An agent's request
 *   (agent/lib/a2a/inbound.ts, `takeRequest`) and an app's errand (agent/lib/mcp/served.ts) pass
 *   the same four fields, but quote the caller's own words, the request up to 300 characters, so
 *   it has a case of its own, where those words run past one result's shape. The app's errand
 *   quotes only 200 by the same path (cut only by a quote of many short words, its cut part no
 *   safety line) and has none: its tool needs a routine and an app's grant before it says a word.
 * - words with a link of ours under them: an app's ask to connect (agent/channels/oauth.ts,
 *   `askInChat`), a button on Telegram and the words' last line on iMessage.
 * - a recipe's line, then what its run made, each as itself: a run they started
 *   (agent/tools/recipes.ts, `runAndAnswer`) and a run a dead replica left (agent/lib/compute/
 *   recipe-sweep.ts, `rerunStranded`) both send `ranLine`'s words and then `deliverRecipeMade`.
 *
 * A report a routine or a watch sends, a reminder and a morning brief do not reach the person
 * through `deliverWorkResult` on main but through `reachPerson`; two of its shapes have cases here
 * too, so that path is held as well, and the rest of its callers are an open row.
 *
 * Made-up people, hosts, codes and figures only.
 */
import type { RecipeSpecInput } from "@core/compute/recipes";
import type { Script } from "./cases";

/** How the case reaches the person: by which caller, with what. */
type Drive =
  | {
      /** `sendSignInCode`, exported: their code into their own chat. */
      readonly as: "sign-in-code";
      readonly code: string;
      readonly minutes: number;
    }
  | {
      /** `takeRequest`, exported: another agent's request at their handle, screened clean. */
      readonly as: "agent-request";
      readonly peerOrigin: string;
      readonly words: string;
    }
  | {
      /**
       * `askInChat` is not exported (agent/channels/oauth.ts): its call is made here as it makes
       * it, its words filled from the same copy, so the path from those four fields and the link
       * to the wire is the real one. What builds the words is not held by this case.
       */
      readonly as: "app-asks-to-connect";
      readonly host: string;
      readonly link: string;
    }
  | {
      /**
       * `runAndAnswer` and `rerunStranded` are not exported and start a code machine: their two
       * calls are made here as both make them, the line from the real `ranLine` and what the run
       * made kept as its run keeps it, in the order it made them.
       */
      readonly as: "recipe-run";
      readonly spec: RecipeSpecInput;
      readonly figures: Readonly<Record<string, number>>;
      readonly made: readonly {
        readonly title: string;
        readonly name: string;
        readonly format: "csv" | "pdf";
        readonly mediaType: string;
      }[];
    }
  | {
      /**
       * Not a caller of `deliverWorkResult`: a report a routine or a watch sends goes through
       * `reachPerson` (agent/lib/schedules/report.ts, agent/lib/monitors/sweep.ts and about thirty
       * others), its own path through quiet hours and the day's cap. Two of its shapes are held
       * here, called as those two callers call it: a routine's report at a time they named, and a
       * morning brief sent whole.
       */
      readonly as: "reach";
      readonly key: string;
      readonly text: string;
      readonly whole?: true;
    };

export interface ProactiveCase {
  readonly name: string;
  readonly decisions: readonly string[];
  readonly channel: "telegram" | "imessage";
  readonly drive: Drive;
  readonly script: Script;
  /** A clean content screen is listed, as a request from another agent is screened first. */
  readonly screened?: true;
}

/** Another agent's words, long enough to be quoted to its limit. */
const longRequest =
  "Hello, I am the scheduling assistant for Marlow Pike at Tern Harbour Freight. Marlow would like to meet for forty five minutes next week to go over the cold-store lease renewal for Pier 7, the revised loading-bay hours, and whether the second forklift can stay on site through January. Tuesday or Thursday mornings suit best, and a video call is fine if you are travelling. Please let me know which times work.";

export const proactiveCases: readonly ProactiveCase[] = [
  {
    name: "proactive-sign-in-code",
    decisions: ["ACW1", "ACW5"],
    channel: "telegram",
    drive: { as: "sign-in-code", code: "418207", minutes: 10 },
    script: {},
  },
  {
    name: "proactive-sign-in-code-imessage",
    decisions: ["ACW1", "ONR5"],
    channel: "imessage",
    drive: { as: "sign-in-code", code: "550931", minutes: 10 },
    script: {},
  },
  {
    name: "proactive-agent-request",
    decisions: ["AGP5", "AGP6", "FRS1"],
    channel: "telegram",
    drive: {
      as: "agent-request",
      peerOrigin: "https://agent.tern-harbour.example",
      words: longRequest,
    },
    script: {},
    screened: true,
  },
  {
    name: "proactive-app-asks-to-connect",
    decisions: ["AGB-gate-1", "MW3"],
    channel: "telegram",
    drive: {
      as: "app-asks-to-connect",
      host: "errands.kestrel-notes.example",
      link: "https://app.example.test/oauth/allow/golden-allow-link",
    },
    script: {},
  },
  {
    name: "proactive-app-asks-to-connect-imessage",
    decisions: ["AGB-gate-1", "MW3"],
    channel: "imessage",
    drive: {
      as: "app-asks-to-connect",
      host: "errands.kestrel-notes.example",
      link: "https://app.example.test/oauth/allow/golden-allow-link",
    },
    script: {},
  },
  {
    name: "proactive-recipe-run",
    decisions: ["HX84", "DFO1"],
    channel: "telegram",
    drive: {
      as: "recipe-run",
      spec: {
        name: "payout check",
        runtime: "python",
        entry: "main.py",
        figures: [
          {
            name: "total",
            label: "total paid out",
            unit: "money",
            currency: "USD",
          },
          { name: "rows", label: "payouts", unit: "count" },
        ],
        made: [
          { path: "out/payouts.csv", title: "Payouts by driver" },
          { path: "out/late.csv", title: "Late payouts" },
        ],
      },
      figures: { total: 18_420.5, rows: 212 },
      made: [
        {
          title: "Payouts by driver",
          name: "payouts.csv",
          format: "csv",
          mediaType: "text/csv",
        },
        {
          title: "Late payouts",
          name: "late.csv",
          format: "csv",
          mediaType: "text/csv",
        },
      ],
    },
    script: {},
  },
  {
    name: "proactive-routine-report",
    decisions: ["N12", "NL13", "FRS1"],
    channel: "telegram",
    drive: {
      as: "reach",
      key: "schedule:golden-routine:run-1",
      text: "Your Monday check of the Kestrel Quay ferry page: the 7:40am Sunday sailing moves to 8:10am from 14 December, and the last return stays at 6:15pm. Nothing else on the timetable changed since last week.",
    },
    script: {},
  },
  {
    name: "proactive-morning-brief",
    decisions: ["WT9", "N12"],
    channel: "telegram",
    drive: {
      as: "reach",
      key: "monitor:golden-brief:brief:2026-12-02",
      // Past one result's shape put through the bubbles (three of them), so the golden of it sent
      // whole, as one message, differs from one where `whole` is lost (WT9; a meta case holds it).
      text: [
        "Good morning. Three things on today.",
        "9:30am Standup with the Pier 7 team (video)",
        "1:00pm Lease review with Marlow Pike, Tern Harbour Freight",
        "4:40pm Last ferry back from Saltmarsh Bay",
        "Two replies are still owed: Asha Kerr about the forklift, and the depot about the parking code.",
      ].join("\n"),
      whole: true,
    },
    script: {},
  },
];
