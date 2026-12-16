/**
 * "Since yesterday" (wave 8, 8A; wave 7 leftover 2, decision CH10): what errands that last days did
 * in the last day, one line each, for the morning's board, which draws them under its own heading
 * (BD2). A chain says it from its journal, in codes and counts (new items told, nothing new, a
 * hit, a round); a watch from its own row (how often it looked, and where its figure stands
 * against where it began); an automation from its runs (8B's, wired at integration, XC6): how
 * often it ran and whether any of it said something. An errand younger than a day has nothing to
 * say yet, and one that did nothing is left out, so the section is there only when it has
 * something in it.
 */
import { fillChain } from "@core/errands/chain-copy";
import type { ErrandCopy } from "@core/errands/copy";
import { handleText } from "@core/errands/model";
import type { ErrandView } from "@core/errands/model";
import { monitorStateSchema } from "@core/monitors/model";
import { priceText } from "@core/turn/disclosure";
import { db } from "@db";
import { runsOf } from "@db/services/automations";
import { journalSince } from "@db/services/chains";
import { watchesOfConversation } from "@db/services/errands";

const dayMs = 24 * 60 * 60_000;
/** At most this many lines: the board shows a section's first few. */
const mostLines = 5;

function shown(minor: number, currency: string | undefined) {
  return priceText({ amountMinor: minor, currency: currency ?? "USD" }).replace(
    /[.,]00(?=\D*$)/u,
    ""
  );
}

/** One line a long errand earned in the last day, as the board's digest takes it. */
export interface DigestLine {
  readonly label: string;
  readonly line: string;
}

/**
 * The digest of a conversation's long errands since this time yesterday: its chains from their
 * journal and its watches from their rows. Never throws: a part that cannot be read is left out.
 */
export async function sinceYesterdayLines(input: {
  readonly conversationId: string;
  readonly channel: string;
  readonly errands: readonly ErrandView[];
  readonly copy: ErrandCopy;
  readonly now: number;
}): Promise<readonly DigestLine[]> {
  const since = input.now - dayMs;
  const long = input.errands.filter(
    ({ createdAt, state }) =>
      createdAt <= since && state !== "done" && state !== "cancelled"
  );
  if (long.length === 0) return [];
  const [journal, watches, runs] = await Promise.all([
    journalSince(db, {
      conversationId: input.conversationId,
      since: new Date(since),
    }).catch(() => []),
    watchesOfConversation(db, {
      channel: input.channel,
      conversationId: input.conversationId,
      ids: long
        .filter(({ kind }) => kind === "watch")
        .map(({ sourceId }) => sourceId),
    }).catch(() => []),
    runsOf(db, {
      automationIds: long
        .filter(({ kind }) => kind === "automation")
        .map(({ sourceId }) => sourceId),
      // A day of an hourly one, at most.
      perEach: 24,
    }).catch(() => new Map<string, never[]>()),
  ]);
  const { copy } = input;
  const lines: DigestLine[] = [];
  for (const errand of long) {
    const label = `${handleText(errand.handle)} ${errand.label}`;
    if (errand.kind === "chain") {
      const own = journal.filter(({ chainId }) => chainId === errand.sourceId);
      const hit = own.findLast(({ code }) => code === "hit");
      const told = own
        .filter(({ code }) => code === "told")
        .reduce((sum, entry) => sum + (entry.count ?? 0), 0);
      const quiet = own.filter(({ code }) => code === "nothing_new").length;
      const parts = [
        hit?.minor === null || hit?.minor === undefined
          ? undefined
          : fillChain(copy.digestHit, {
              value: shown(hit.minor, hit.currency ?? undefined),
            }),
        told > 0
          ? fillChain(copy.digestFound, { count: String(told) })
          : quiet > 0
            ? copy.digestNothingNew
            : undefined,
      ].filter((part) => part !== undefined);
      if (parts.length > 0) {
        lines.push({
          label,
          line: fillChain(copy.digestChain, { what: parts.join(", ") }),
        });
      }
      continue;
    }
    if (errand.kind === "automation") {
      const ran = (runs.get(errand.sourceId) ?? []).filter(
        ({ at }) => at.getTime() >= since
      );
      if (ran.length === 0) continue;
      const said = ran.filter(
        ({ outcome }) => outcome === "offered" || outcome === "told"
      ).length;
      lines.push({
        label,
        line: fillChain(copy.digestChain, {
          what: [
            fillChain(copy.digestChecked, { count: String(ran.length) }),
            said > 0
              ? fillChain(copy.digestFound, { count: String(said) })
              : copy.digestNothingNew,
          ].join(", "),
        }),
      });
      continue;
    }
    if (errand.kind !== "watch") continue;
    const watch = watches.find(({ id }) => id === errand.sourceId);
    // Every look writes its row, so one untouched since yesterday has nothing to say.
    if (!watch || watch.updatedAt.getTime() < since) continue;
    const state = monitorStateSchema.safeParse(watch.state);
    const price = state.success ? state.data.price : undefined;
    const fare = state.success ? state.data.fare : undefined;
    const low = fare?.dates.toSorted((a, b) => a.lastMinor - b.lastMinor)[0];
    const fareCurrency = fare?.currency;
    const line = price
      ? price.lastMinor < price.firstMinor
        ? `dropped to ${shown(price.lastMinor, price.currency)}`
        : price.lastMinor > price.firstMinor
          ? `up to ${shown(price.lastMinor, price.currency)}`
          : `still ${shown(price.lastMinor, price.currency)}`
      : low
        ? fillChain(copy.digestLow, {
            value: shown(low.lastMinor, fareCurrency),
          })
        : undefined;
    if (line !== undefined) lines.push({ label, line });
  }
  return lines.slice(0, mostLines);
}
