/**
 * The tester list and card (observability plan 3.8), as `ops_person_reader`
 * reads them. A person is an alias of this sitting, never a ref. A card opens only where their
 * market stands at `internal` or `beta`, and, until each founder has a credential of their own
 * (review finding D2, a beta item), only for the founders' own accounts and made-up ones: a
 * tester's card stays shut, and the list says only how many are held back.
 */
import type { MarketStatus } from "@core/control-plane/types";
import type { Population } from "@core/telemetry/population";
import { accountCard, accountList } from "@db/services/observability/accounts";
import type { AccountCard } from "@db/services/observability/accounts";
import type { AuditDatabase } from "@db/services/audit/ledger";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { aliasOf } from "./aliases";
import type { ApiSitting } from "./aliases";
import type { AnswerData } from "./schemas";
import { standingOf } from "./views";
import type { ViewContext } from "./views";

/** Whose card may open now: the founders' own, and made-up people (D2). */
const cardPopulations: ReadonlySet<string> = new Set([
  "founder",
  "synthetic",
] satisfies Population[]);

/** Where a card may open at all: never at `live` unless they ask, never above it. */
const cardStandings: ReadonlySet<MarketStatus> = new Set(["internal", "beta"]);

/** Whether a card may open for someone in this market and group, as things stand. */
function cardOpens(
  context: ViewContext,
  market: string,
  population: string
): CardHeld | undefined {
  const standing = standingOf(context.world, market);
  if (standing === undefined || !cardStandings.has(standing)) {
    return "market_not_open";
  }
  return cardPopulations.has(population) ? undefined : "own_credentials";
}

/** Why a card did not open, as a code. */
export type CardHeld = "not_found" | "market_not_open" | "own_credentials";

export async function accountsAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  context: ViewContext & { readonly sitting: ApiSitting },
  input: {
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const rows = await accountList(database, input);
  const open = rows.filter(
    (row) => cardOpens(context, row.market, row.population) === undefined
  );
  const data: AnswerData<"accounts"> = {
    accounts: await Promise.all(
      open.map(async (row) => {
        const alias = await aliasOf(context.sitting, row.personRef);
        return {
          row: alias,
          alias,
          market: context.tally.shown("market", row.market, context.plane),
          population: context.tally.shown(
            "population",
            row.population,
            context.plane
          ),
          channels: row.channels,
          joined: /^\d{4}-\d{2}-\d{2}$/u.test(row.signupDay)
            ? row.signupDay
            : null,
          lastActiveDay:
            row.lastActiveDay !== null &&
            /^\d{4}-\d{2}-\d{2}$/u.test(row.lastActiveDay)
              ? row.lastActiveDay
              : null,
          sessions: row.sessions,
          turns: row.turns,
        };
      })
    ),
    heldBack: rows.length - open.length,
  };
  return {
    data,
    meta: {
      source: "raw" as const,
      population: [...input.populations],
    },
  };
}

/** The person an alias names in this sitting, among everyone with usage counts. */
export async function personOfAlias<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  sitting: ApiSitting,
  alias: string
) {
  const everyone = await accountList(database, {
    populations: ["founder", "tester", "public", "synthetic", "none"],
  });
  for (const row of everyone) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One keyed hash per person, in memory.
    if ((await aliasOf(sitting, row.personRef)) === alias) return row.personRef;
  }
  return undefined;
}

/** A card that did not open, and why, with nothing else in it. */
function held(why: CardHeld) {
  return {
    data: {
      alias: null,
      card: null,
      held: why,
    } satisfies AnswerData<"accounts/{alias}">,
    meta: { source: "raw" as const },
  };
}

/** A family's calls as a list row, keyed by its family. */
function familyRows(rows: AccountCard["toolCalls"]["life"]) {
  return rows.map((row) => ({
    row: row.family,
    family: row.family,
    calls: row.calls,
    failed: row.failed,
    denied: row.denied,
    errorRate: row.errorRate,
  }));
}

export async function accountAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  context: ViewContext & { readonly sitting: ApiSitting },
  input: { readonly personRef: string | undefined }
) {
  if (input.personRef === undefined) return held("not_found");
  const card = await accountCard(database, {
    personRef: input.personRef,
    today: new Date(context.now).toISOString().slice(0, 10),
  });
  if (!card || card.market === null || card.population === null) {
    return held("not_found");
  }
  const shut = cardOpens(context, card.market, card.population);
  if (shut !== undefined) return held(shut);
  const shown = (dimension: string, value: string | null) =>
    context.tally.shown(dimension, value, context.plane);
  const data: AnswerData<"accounts/{alias}"> = {
    alias: await aliasOf(context.sitting, input.personRef),
    held: null,
    card: {
      ...card,
      market: shown("market", card.market),
      population: shown("population", card.population),
      channels: card.channels.map((channel) => shown("channel", channel)),
      firstValueKind:
        card.firstValueKind !== null &&
        /^[a-z0-9_.-]{1,64}$/u.test(card.firstValueKind)
          ? card.firstValueKind
          : null,
      messagesByKind: codedCounts(card.messagesByKind),
      toolCalls: {
        last28: familyRows(card.toolCalls.last28),
        life: familyRows(card.toolCalls.life),
      },
    },
  };
  return { data, meta: { source: "raw" as const } };
}

/** A map's keys were checked as codes when they were written; checked again on the way out. */
function codedCounts(map: Readonly<Record<string, number>>) {
  return Object.fromEntries(
    Object.entries(map).filter(([key]) =>
      /^[a-z0-9][a-z0-9_.-]{0,63}$/u.test(key)
    )
  );
}
