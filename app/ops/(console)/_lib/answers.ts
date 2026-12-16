/**
 * A console page read through the operator API's own answers (F29, decision OPS3-7), as the
 * dashboard is (OV31): the same floors (OV10, TP-SMALL-CELLS), closed lists (OV19) and login roles
 * (OV21) as `/ops/api/v1` and `pnpm ctl`, so a page can never show what the API holds back.
 */
import { cookies } from "next/headers";
import { readRunningPlane } from "@app/_lib/running-plane";
import { readAs } from "@app/ops/_lib/pool";
import type { OpsDatabase, OpsReader } from "@app/ops/_lib/pool";
import type { ApiSitting } from "@app/ops/api/v1/answers/aliases";
import { CodeTally } from "@app/ops/api/v1/answers/codes";
import type { ViewContext } from "@app/ops/api/v1/answers/views";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { countApiCanary } from "@db/services/observability/canary";
import {
  operatorCookie,
  readOperatorSession,
} from "@shared/identity/operator-access";

/**
 * Reads one answer as `reader`, with the running plane, and counts any code that was not on its
 * list on the canary, as the API does. The sitting is the page's own, for a person's alias.
 */
export async function readAnswer<T>(
  now: number,
  reader: OpsReader,
  read: (
    database: OpsDatabase,
    context: ViewContext,
    sitting: ApiSitting | undefined
  ) => Promise<T>
) {
  const running = await readRunningPlane(now);
  const context: ViewContext = {
    now,
    plane: running.plane,
    world: { plane: running.plane, now, signoffs: running.signoffs },
    tally: new CodeTally(),
  };
  const jar = await cookies();
  const sitting = readOperatorSession(jar.get(operatorCookie.name)?.value, now);
  const answer = await readAs(reader, (database) =>
    read(database, context, sitting)
  );
  if (context.tally.canary > 0) {
    await countApiCanary(db, { count: context.tally.canary, at: now }).catch(
      (cause: unknown) => {
        console.error(`[ops console] canary not counted: ${errorTagOf(cause)}`);
      }
    );
  }
  return { answer, plane: running.plane };
}
