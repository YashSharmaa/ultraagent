/**
 * How every route of the operator API answers, in one order that never changes: the door, the
 * query, the ledger row, then the read as the route's own login role in a read-only transaction,
 * then the checks on what came back, then the envelope. A failure anywhere after the door is a
 * 503 with a code in the log and nothing in the body; nothing is read before the row is written.
 */
import { z } from "zod";
import { readRunningPlane } from "@app/_lib/running-plane";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { countApiCanary } from "@db/services/observability/canary";
import { openOperatorApiRead, sittingOf } from "./access";
import type { ApiSitting, ApiView, ViewedPerson } from "./access";
import { CodeTally } from "../answers/codes";
import { readAs } from "../../../_lib/pool";
import type { OpsDatabase, OpsReader } from "../../../_lib/pool";
import { readQuery } from "./query";
import { answer, envelopeOf, refusal } from "./shape";
import type { AnswerMeta } from "./shape";
import type { ViewContext } from "../answers/views";

/** What a route hands its view: the sitting, the parsed query and the read's context. */
export interface Asked<Q> extends ViewContext {
  readonly sitting: ApiSitting;
  readonly query: Q;
}

const marketAsked = z.looseObject({ market: z.string().optional() });

/** What was asked, said back: the parsed query's codes, numbers and lists of codes. */
const echoSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])
);

export async function serve<T extends Readonly<Record<string, z.ZodType>>>(
  request: Request,
  spec: {
    readonly view: ApiView;
    readonly fields: T;
    /** The login role the read runs as. A grouping by person needs the person reader. */
    readonly reader: (query: z.output<z.ZodObject<T>>) => OpsReader;
    /** A per-person view: whose chain its row goes on, worked out before anything is read. */
    readonly person?:
      | ((
          query: z.output<z.ZodObject<T>>,
          sitting: ApiSitting
        ) => Promise<ViewedPerson | undefined>)
      | undefined;
    readonly traceId?:
      | ((query: z.output<z.ZodObject<T>>) => string | undefined)
      | undefined;
    /** Fields never said back in the envelope's `query`, such as an invite's id (plan 3.8). */
    readonly unsaid?: readonly (keyof T & string)[] | undefined;
    readonly answer: (
      database: OpsDatabase,
      asked: Asked<z.output<z.ZodObject<T>>>
    ) => Promise<{ readonly data: object; readonly meta: Partial<AnswerMeta> }>;
  }
) {
  const now = Date.now();
  const door = sittingOf(request, now);
  if ("refused" in door) return door.refused;
  const parsed = readQuery(request, spec.fields);
  if ("refused" in parsed) return parsed.refused;
  const { sitting } = door;
  const { query } = parsed;
  let person: ViewedPerson | undefined;
  try {
    person = spec.person ? await spec.person(query, sitting) : undefined;
  } catch (cause) {
    console.error(`[ops api] person not found: ${errorTagOf(cause)}`);
    return refusal(request, "unavailable");
  }
  const opened = await openOperatorApiRead(request, spec.view, {
    now,
    person,
    traceId: spec.traceId?.(query),
  });
  if ("refused" in opened) return opened.refused;
  try {
    const running = await readRunningPlane(now);
    // A market the plane does not have is a bad question, not an empty answer.
    const market = marketAsked.safeParse(query);
    if (
      market.success &&
      market.data.market !== undefined &&
      !Object.hasOwn(running.plane.markets, market.data.market)
    ) {
      return refusal(request, "bad_query", { field: "market" });
    }
    const tally = new CodeTally();
    const context: ViewContext = {
      now,
      plane: running.plane,
      world: { plane: running.plane, now, signoffs: running.signoffs },
      tally,
    };
    const result = await readAs(spec.reader(query), (database) =>
      spec.answer(database, { ...context, sitting, query })
    );
    if (tally.canary > 0) {
      await countApiCanary(db, { count: tally.canary, at: now }).catch(
        (cause: unknown) => {
          console.error(`[ops api] canary not counted: ${errorTagOf(cause)}`);
        }
      );
    }
    const echo = echoSchema.safeParse(query);
    const said = echo.success
      ? Object.fromEntries(
          Object.entries(echo.data).filter(
            ([name]) => !(spec.unsaid ?? []).some((unsaid) => unsaid === name)
          )
        )
      : {};
    return answer(
      request,
      envelopeOf({
        cell: running.plane.cell.id,
        now,
        query: said,
        data: result.data,
        meta: result.meta,
      })
    );
  } catch (cause) {
    console.error(`[ops api] ${spec.view} not read: ${errorTagOf(cause)}`);
    return refusal(request, "unavailable");
  }
}
