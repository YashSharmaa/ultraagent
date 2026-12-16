import { z } from "zod";

const chatUsageSchema = z.object({
  costUsd: z.number().nonnegative().nullable(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

const saveChatSchema = z.object({
  sessionId: z.string().min(1),
  title: z.string().trim().min(1).max(240).optional(),
  usage: chatUsageSchema.optional(),
});

export type SaveChat = z.infer<typeof saveChatSchema>;
