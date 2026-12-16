import {
  adapterRecordsSchema,
  crisisCountsSchema,
  publicStatementSchema,
} from "@core/compliance/public-record";
import { agentOrigin } from "@shared/environment/origin";
import { operatorToken } from "@shared/identity/operator-access";

/**
 * What only the agent's server can say, because declarations belong to the composition root and
 * this layer may not import it. It asks that server wherever this deployment has it, so it works
 * however the two are hosted. Nothing here is cached and nothing falls back: a page with no
 * answer says so, and never shows an older one.
 */
const answerWithinMs = 8000;

async function askAgent(
  path: string,
  headers: Readonly<Record<string, string>>
) {
  const response = await fetch(`${agentOrigin()}${path}`, {
    headers,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(answerWithinMs),
  });
  if (!response.ok) {
    throw new Error(`${path} answered ${String(response.status)}.`);
  }
  const body: unknown = await response.json();
  return body;
}

export async function readPublicStatement() {
  return publicStatementSchema.parse(await askAgent("/record/statement", {}));
}

export async function readCrisisCounts() {
  return crisisCountsSchema.parse(await askAgent("/record/crisis-counts", {}));
}

export async function readAdapterRecords() {
  const token = operatorToken();
  if (!token) throw new Error("The operator console is off.");
  return adapterRecordsSchema.parse(
    await askAgent("/record/adapters", { authorization: `Bearer ${token}` })
  );
}
