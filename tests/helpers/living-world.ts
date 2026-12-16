/**
 * A small world for living messages and questions (wave 6, 6B): real SQL on PGlite with the tree's
 * schema as it stands, the real Telegram adapter on a fake Bot API, and the few parts of the
 * production composition those paths read. Made-up people and jobs only.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { createTelegramPort } from "@adapters/channel/telegram/port";
import { jsonObjectSchema } from "@core/control-plane/types";
import * as schema from "@db/schema";
import { channelIdentities } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type { FakeTelegram } from "./fake-telegram";

type Database = ReturnType<typeof drizzle>;

const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number(), tag: z.string() })),
});

/**
 * The migrations, then whatever the schema files hold beyond the last one: what a builder's run
 * needs before the wave's one migration is generated (WX1). Only ever on a throwaway database.
 */
export async function applyTreeSchema(client: PGlite, database: Database) {
  await migrate(database, { migrationsFolder: "db/migrations" });
  const journal = journalSchema.parse(
    JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"))
  );
  const last = journal.entries.at(-1);
  if (!last) throw new Error("There are no migrations.");
  const before = jsonObjectSchema.parse(
    JSON.parse(
      readFileSync(
        `db/migrations/meta/${String(last.idx).padStart(4, "0")}_snapshot.json`,
        "utf8"
      )
    )
  );
  const id = z.string().parse(before.id);
  const statements: readonly string[] = await generateMigration(
    // SAFETY: drizzle-kit wrote this snapshot itself, and reads it back in the shape it wrote.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Its own file, unchanged.
    before as Parameters<typeof generateMigration>[0],
    generateDrizzleJson(schema, id)
  );
  /* oxlint-disable eslint/no-await-in-loop -- Each statement in order, as a migration runs. */
  for (const statement of statements) {
    await client.exec(statement);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** The parts of the composition a job's card and its questions read, on the real adapter. */
export function telegramComposition(fake: FakeTelegram, token: string) {
  const telegram = createTelegramPort({
    env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET_TOKEN: "s" },
    fetch: fake.fetch,
    now: () => Date.now(),
    routeFor: () => {
      throw new Error("A channel has no model route.");
    },
  });
  return {
    telegram,
    composition: {
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: () => Promise.resolve({ plane: controlPlane }) },
      stackFor: () => ({ channel: telegram }),
      ledger: {
        require: () => Promise.resolve(),
        record: () => Promise.resolve(),
      },
      telemetry: {
        metric: () => undefined,
        span: () => undefined,
        newTraceId: () => "0".repeat(32),
      },
    },
  };
}

/** Someone on Telegram who has been let in and told what this is. */
export async function seedPerson(
  database: Database,
  input: { readonly chat: number; readonly disclosedAt: Date }
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(input.chat),
    market: "us",
    method: "channel_sender",
    syntheticEmail: `person-${String(input.chat)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ disclosedAt: input.disclosedAt })
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: String(input.chat),
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, conversationId };
}

/** A job with no parts, running. */
export async function seedJob(
  database: Database,
  input: {
    readonly id: string;
    readonly conversationId: string;
    readonly userId: string;
    readonly label: string;
    readonly kind?: string;
    readonly createdAt: Date;
  }
) {
  await database.insert(backgroundTasks).values({
    id: input.id,
    rootId: input.id,
    conversationId: input.conversationId,
    userId: input.userId,
    market: "us",
    channel: "telegram",
    subjectHash: "h",
    originTurnKey: `turn-${input.id}`,
    kind: input.kind ?? "browser",
    label: input.label,
    request: input.label,
    assignment: input.label,
    grantedTools: [],
    readOnly: false,
    tainted: false,
    stepLimit: 16,
    status: "running",
    deadlineAt: new Date(input.createdAt.getTime() + 20 * 60_000),
    budgetMicros: 1,
    traceId: "0".repeat(32),
    createdAt: input.createdAt,
  });
}
