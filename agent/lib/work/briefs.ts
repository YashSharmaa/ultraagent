/**
 * What 7C's briefs and chasers read from the work desk, ready to wire (master plan 4.2, 7C work):
 * the CRM's open deal and last note for the people in a meeting (the prep brief, GAP-65), the
 * deals that moved since the last work brief (GAP-89), and their style note for a chaser's draft
 * (GAP-56). Each reads only, on the person's own grant, with no turn running, and says when it
 * never asked, so a brief says nothing about a CRM that is not there. Nothing is kept.
 */
import { productionComposition } from "@compose/production";
import type { Ctl } from "@core/ports/common";
import { crmProviders } from "@core/ports/connector";
import type { CrmProvider } from "@core/ports/connector";
import type { CrmDeal } from "@core/ports/crm";
import { styleNoteText } from "@core/work/voice";
import { readConnectorAccount } from "@db/services/connectors";
import { onConnectedAccount } from "@agent/lib/google-workspace/client";
import { logFailure } from "@agent/lib/messaging/trace";
import { readStyleNote } from "@db/services/work";
import { styleFromRow } from "./voice";

const readMs = 8000;
const mostPeople = 4;

/**
 * The CRM they have connected that may be read (HubSpot, Attio, Affinity or Salesforce, the first
 * in that order), so a brief knows whether it asked, and asks that one (8G, IV1).
 */
async function readableCrm(userId: string): Promise<CrmProvider | undefined> {
  for (const provider of crmProviders) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Four rows at most, stopping at the first.
    const account = await readConnectorAccount(userId, provider).catch(
      () => undefined
    );
    if (
      account?.status === "active" &&
      account.abilities.includes("crm.read")
    ) {
      return provider;
    }
  }
  return undefined;
}

function onTheirCrm<T>(
  input: {
    readonly userId: string;
    readonly market: string;
    readonly provider: CrmProvider;
  },
  execute: Parameters<typeof onConnectedAccount<T>>[0]["execute"]
) {
  const ctl = (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(readMs),
  });
  return onConnectedAccount<T>({
    userId: input.userId,
    provider: input.provider,
    stack: productionComposition.stackFor(input.market),
    ability: "crm.read",
    ctl,
    execute,
  });
}

/** The newest open deal of the first person the CRM knows, with its stage and last note. */
export async function crmForPeople(input: {
  readonly userId: string;
  readonly market: string;
  readonly emails: readonly string[];
}): Promise<{
  readonly deal?:
    | {
        readonly name: string;
        readonly stage?: string | undefined;
        readonly lastNote?: string | undefined;
      }
    | undefined;
  readonly asked: boolean;
}> {
  const provider =
    input.emails.length === 0 ? undefined : await readableCrm(input.userId);
  if (provider === undefined) return { asked: false };
  const on = { ...input, provider };
  try {
    /* oxlint-disable eslint/no-await-in-loop -- One person after another, stopping at the first the CRM knows. */
    for (const email of input.emails.slice(0, mostPeople)) {
      const [contact] = await onTheirCrm(on, (stack, access, ctl) =>
        stack.crm.find(
          { access, text: email, kinds: ["contact"], maxResults: 1 },
          ctl
        )
      );
      if (!contact) continue;
      const read = await onTheirCrm(on, (stack, access, ctl) =>
        stack.crm.read(
          { access, record: { kind: "contact", id: contact.id }, maxNotes: 0 },
          ctl
        )
      );
      const open = read.related.filter(
        (record): record is CrmDeal => record.kind === "deal" && record.open
      );
      const [deal] = open.toSorted((left, right) =>
        (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "")
      );
      if (!deal) continue;
      const dealRead = await onTheirCrm(on, (stack, access, ctl) =>
        stack.crm.read(
          { access, record: { kind: "deal", id: deal.id }, maxNotes: 1 },
          ctl
        )
      );
      return {
        asked: true,
        deal: {
          name: deal.name,
          stage: deal.stage,
          lastNote: dealRead.notes[0]?.body.slice(0, 160),
        },
      };
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return { asked: true };
  } catch (cause) {
    logFailure("brief crm", cause);
    return { asked: false };
  }
}

/** Open deals changed since the last work brief, as the brief says them. */
export async function dealsMovedSince(input: {
  readonly userId: string;
  readonly market: string;
  readonly since: number;
}): Promise<{ readonly name: string; readonly change: string }[]> {
  const provider = await readableCrm(input.userId);
  if (provider === undefined) return [];
  try {
    const changed = await onTheirCrm(
      { ...input, provider },
      (stack, access, ctl) =>
        stack.crm.changedDeals(
          { access, since: new Date(input.since).toISOString(), maxResults: 5 },
          ctl
        )
    );
    return changed.map((deal) => ({
      name: deal.name,
      change: deal.stage === undefined ? "updated" : `now ${deal.stage}`,
    }));
  } catch (cause) {
    logFailure("brief deals", cause);
    return [];
  }
}

/** Their style note in its own words, for a chaser's draft: kept only after their yes. */
export async function styleNoteFor(
  userId: string,
  provider: "google" | "microsoft" = "google"
) {
  const row = await readStyleNote(userId, provider).catch(() => undefined);
  const note = row ? styleFromRow(row) : undefined;
  return note === undefined ? undefined : styleNoteText(note);
}
