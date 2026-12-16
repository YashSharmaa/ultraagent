/**
 * The cases of two of batch 5's pending notes, as data (registry batch 5's second cold check,
 * decision PRG163): the guide's three things to try (`demoNote`) and the note an account that came
 * in by a code resumes on (`resumeNote` in `agent/lib/messaging/link-codes.ts`, and the apps
 * catalogue's in `agent/lib/apps/connection/connect.ts`). The capture
 * (`golden/batch5-pending.before.json`) was written from these by the code at 4352e617, before
 * either note moved into `config/prompts/note/`, and `batch5-pending-golden.test.ts` builds each
 * again from the seeds and holds it byte for byte to that capture. The workspace's not-kept line's
 * cases (`notKeptWords`, `notKeptQuotas`) were captured from the merge base's code, 1021d3a1, into
 * `golden/batch5-not-kept.before.json` (decision PRG166). Data only, so the same cases read the old
 * code and the new.
 */
import { connectorAbilities, connectorProviders } from "@core/ports/connector";

/** What `demoNote` reads of what is on here: the four abilities its steps stand on. */
interface DemoAbilities {
  readonly pictures: boolean;
  readonly makeFiles: boolean;
  readonly browser: boolean;
  readonly search: boolean;
}

/** Every mix of the four, on and off. */
const demoAbilities: readonly DemoAbilities[] = [false, true].flatMap(
  (pictures) =>
    [false, true].flatMap((makeFiles) =>
      [false, true].flatMap((browser) =>
        [false, true].map((search) => ({
          pictures,
          makeFiles,
          browser,
          search,
        }))
      )
    )
);

/** Where they are: nowhere known, a city, a country, both, and a city of many words. */
const demoPlaces: readonly {
  readonly city?: string | undefined;
  readonly country?: string | undefined;
}[] = [
  {},
  { city: "Perth" },
  { country: "Australia" },
  { city: "New York", country: "United States" },
  { city: "Port Moresby", country: "Papua New Guinea" },
];

export const demoCases = demoAbilities.flatMap((abilities) =>
  demoPlaces.map((place) => ({ abilities, place }))
);

/** Each provider, and an id the copy has no name for, as `fillProvider` reads both. */
const resumeProviders: readonly string[] = [...connectorProviders, "someapp"];

/** What an account now allows: one ability, a few, and every one of them. */
const resumeAbilities: readonly (readonly string[])[] = [
  ["mail.read"],
  ["mail.read", "mail.draft", "calendar.read"],
  ["crm.read", "crm.log"],
  connectorAbilities,
];

/** Their own name for the account, as `accountNameOf` leaves it: none, short, and the longest. */
const resumeAccounts: readonly string[] = [
  "primary",
  "work",
  "side-business",
  "a-very-long-account-name",
];

export const resumeCases = resumeProviders.flatMap((provider) =>
  resumeAbilities.flatMap((abilities) =>
    resumeAccounts.map((account) => ({ provider, abilities, account }))
  )
);

/** An app's name as the catalogue gives it: one word, two, with marks, and a long one. */
export const appResumeCases: readonly string[] = [
  "Gmail",
  "Google Sheets",
  "Monday.com",
  "Zoho CRM (EU)",
  "Q&A Board",
  "Microsoft Dynamics 365 Customer Engagement",
];

/**
 * The apps whose resume note has words of their own since v0.33.20 (merged in by PRG297), by the
 * catalogue's id and name, so captured from v0.33.20's own code, 05b32996: an Outlook the
 * connection service holds, told our own Outlook tools by name (OLK8), and each stand-in whose
 * main use the catalogue withholds, told what nothing here can do through it yet (OLK17).
 */
export const appResumeKindCases: readonly {
  readonly app: string;
  readonly name: string;
}[] = [
  { app: "outlook", name: "Outlook" },
  { app: "slack", name: "Slack" },
  { app: "microsoft_teams", name: "Microsoft Teams" },
  { app: "notion", name: "Notion" },
];

/**
 * Why their files were not kept for code, as the turn's sender is handed it (`room.words`, registry
 * batch 5's third cold check, decision PRG166): no words, which the line fell back on; an empty
 * line; and the words for a conversation or a market with no workspace
 * (`agent/lib/compute/workspace/quota.ts`).
 */
export const notKeptWords: readonly (string | undefined)[] = [
  undefined,
  "",
  "There is no workspace where they are.",
];

/** Each plan's quota by how far its market has opened (`workspaceQuotaFor`), the paid one too. */
const notKeptPlans = [
  { status: "internal", plan: "free" },
  { status: "beta", plan: "free" },
  { status: "live", plan: "free" },
  { status: "live", plan: "paid" },
] as const;

/** Each limit a quota stops at (`quotaWords`), under each plan's quota. */
export const notKeptQuotas = (["bytes", "files", "jobs"] as const).flatMap(
  (over) =>
    notKeptPlans.map((quota) => ({
      over,
      status: quota.status,
      plan: quota.plan,
    }))
);
