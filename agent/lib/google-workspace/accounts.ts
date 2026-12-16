/**
 * Which of their accounts at a provider a call uses, when they have several (wave 9, 9E, decision
 * WA3): "check my work inbox" names `work`, and every connected call inside that tool call goes
 * to that account. A tool says so by running its work inside `onAccount`, and `client.ts` reads it
 * where the grant is opened, so no tool's own code changes with it. Named nowhere, a call goes to
 * the account they prefer (`preferConnectorAccount`), else their first.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

const chosen = new AsyncLocalStorage<string>();

/** Run `work` with this account of theirs chosen for every connected call inside it. */
export function onAccount<T>(
  account: string | undefined,
  work: () => Promise<T>
): Promise<T> {
  return account === undefined || account.trim() === ""
    ? work()
    : chosen.run(account, work);
}

/** The account a tool call named, if one did. */
export function chosenAccount() {
  return chosen.getStore();
}

/** The field a tool takes for it, described for the model in one line. */
export const accountField = z
  .string()
  .max(40)
  .optional()
  .describe("Their name for the account, when not the default.");
