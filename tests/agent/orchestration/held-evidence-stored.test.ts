/**
 * A job's record never cuts away the mark of a page the content screen held (TF25; the fourth cold
 * check's first high). `saveEvidence` keeps the first 20,000 characters of each item, and the judge
 * reads that copy, so a held page whose notice sat past them came back unheld and a claim on it
 * stood. Every writer goes through this store, so it holds for one that kept the notice late. On
 * real SQL through the real store; the bank, the figure and the order are made up.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { heldBackNotice } from "@core/content-screen/screen";
import { heldByScreen } from "@core/judge/deterministic";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { evidenceOfTask, saveEvidence } from "@db/services/tasks";
import { applyTreeSchema } from "../../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await applyTreeSchema(client, database);
});
afterAll(async () => {
  await client.close();
});

let count = 0;

/** A browser job's row, for its evidence to hang on. */
async function job() {
  count += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `held-stored-${String(count)}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `held-stored-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-held-stored-${String(count)}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.browser;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "abcdefabcdefabcd",
    originTurnKey: `turn-held-stored-${String(count)}`,
    kind: "browser",
    label: "Alpha Bank's rate",
    request: "what does alpha bank pay on savings?",
    assignment: "read Alpha Bank's savings page",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  return id;
}

async function storedText(text: string) {
  const taskId = await job();
  await saveEvidence(database, {
    taskId,
    items: [
      {
        id: "epage",
        kind: "page",
        source: "browser_snapshot",
        url: "http://bank.example/rates",
        text,
      },
    ],
  });
  const [kept] = await evidenceOfTask(database, taskId);
  return kept?.text ?? "";
}

describe("a held page's mark on the job's record (TF25)", () => {
  it("keeps a page of 40,000 characters held, its notice at the end", async () => {
    const page = `Rates\nAlpha Bank pays 9.99% on savings.\n${"Rates, fees and terms for every account. ".repeat(950)}${heldBackNotice}\nReload`;
    expect(page.length).toBeGreaterThan(39_000);
    const kept = await storedText(page);
    expect(kept.length).toBeLessThanOrEqual(20_000);
    expect(heldByScreen(kept)).toBe(true);
  });

  it("stores a clean long page and a short record as before", async () => {
    const page = `Rates\n${"Alpha Bank pays 4.10% on savings. ".repeat(1200)}`;
    expect(await storedText(page)).toBe(page.slice(0, 20_000));
    const stage = JSON.stringify({
      stage: "review",
      page_says: heldBackNotice,
    });
    expect(await storedText(stage)).toBe(stage);
  });
});
