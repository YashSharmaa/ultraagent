import { and, eq } from "drizzle-orm";
import type { AccessScope } from "@shared/identity/access-scope";
import type { SaveChat } from "@shared/chat/schema";
import { chats, db } from "@db";
import { ensureScope } from "./scope";
import { waitForSessionOwnership } from "./sessions";

export async function saveChat(
  scope: AccessScope,
  chat: SaveChat & { readonly channel?: string }
) {
  // A session outside this workspace is indistinguishable from an unknown one.
  if (!(await waitForSessionOwnership(scope, chat.sessionId))) return;
  await ensureScope(scope);
  const now = new Date();
  const existing = await db
    .select({ sessionId: chats.sessionId })
    .from(chats)
    .where(
      and(
        eq(chats.workspaceId, scope.workspaceId),
        eq(chats.sessionId, chat.sessionId)
      )
    );
  if (existing.length === 0) {
    await db.insert(chats).values({
      channel: chat.channel ?? null,
      costUsd: chat.usage?.costUsd ?? null,
      createdAt: now,
      inputTokens: chat.usage?.inputTokens ?? 0,
      outputTokens: chat.usage?.outputTokens ?? 0,
      sessionId: chat.sessionId,
      title: chat.title ?? "New chat",
      updatedAt: now,
      workspaceId: scope.workspaceId,
    });
    return;
  }
  const updates: Partial<typeof chats.$inferInsert> = { updatedAt: now };
  if (chat.channel !== undefined) updates.channel = chat.channel;
  if (chat.title !== undefined) updates.title = chat.title;
  if (chat.usage !== undefined) {
    updates.costUsd = chat.usage.costUsd;
    updates.inputTokens = chat.usage.inputTokens;
    updates.outputTokens = chat.usage.outputTokens;
  }
  await db
    .update(chats)
    .set(updates)
    .where(
      and(
        eq(chats.workspaceId, scope.workspaceId),
        eq(chats.sessionId, chat.sessionId)
      )
    );
}
