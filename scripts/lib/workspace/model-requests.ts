/**
 * What a scripted model reads off the requests the server sends it (the Responses wire format), so
 * a scripted code agent answers from what its tools really returned and a scripted worker relays
 * what `run_code` really handed back, as `run_code`'s own description asks: a script that answers
 * the same whatever happened would pass with a judge that keeps anything.
 */
import { z } from "zod";
import type { JsonObject } from "../../../core/control-plane/types.ts";

/** A message's or a tool output's words: a string, or parts each with its text. */
const wordsSchema = z
  .union([
    z.string(),
    z
      .array(z.looseObject({ text: z.string().optional() }))
      .transform((parts) => parts.map(({ text }) => text ?? "").join("\n")),
  ])
  .catch("");

const inputItemSchema = z.looseObject({
  type: z.string().optional(),
  name: z.string().optional(),
  call_id: z.string().optional(),
  output: wordsSchema.optional(),
  content: wordsSchema.optional(),
});
const requestInputSchema = z
  .looseObject({ input: z.array(inputItemSchema).catch([]) })
  .catch({ input: [] });

function itemsOf(body: string) {
  try {
    return requestInputSchema.parse(JSON.parse(body)).input;
  } catch {
    return [];
  }
}

/** What each tool call in a model request returned, by the tool's name, oldest first. */
export function toolOutputs(body: string) {
  const items = itemsOf(body);
  const names = new Map(
    items
      .filter((item) => item.type === "function_call")
      .map((item) => [item.call_id ?? "", item.name ?? ""])
  );
  return items
    .filter((item) => item.type === "function_call_output")
    .map((item) => ({
      name: names.get(item.call_id ?? "") ?? "",
      output: item.output ?? "",
    }));
}

/** Every text a model request carries in its messages, decoded. */
export function inputTexts(body: string) {
  return itemsOf(body).flatMap(({ content }) =>
    content === undefined || content === "" ? [] : [content]
  );
}

/** A JSON object's fields, or nothing when the text is not one. */
export function jsonOf(text: string) {
  try {
    return z.looseObject({}).parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** The evidence ids a tool's answer names, as `[evidence_id: e…]` or an `evidence_id` field. */
export function evidenceIdsOf(text: string) {
  return [...text.matchAll(/evidence_id[\\"':\s]+(e[0-9a-z]+)/gu)].map(
    ([, id]) => id ?? ""
  );
}

const relayedSchema = z.looseObject({
  claims: z
    .array(
      z.object({
        text: z.string(),
        evidence: z.array(z.string()).catch([]),
      })
    )
    .catch([]),
  could_not_check: z.array(z.string()).catch([]),
  question: z.string().optional(),
});

/**
 * What a `run_code` task handed back, from its `<task_result>`, as its worker hands it on: its
 * claims, could_not_check and question exactly as they came. Nothing when no result came yet.
 */
export function codeReplyIn(body: string): JsonObject | undefined {
  const found = [
    ...inputTexts(body)
      .join("\n")
      .matchAll(
        /<task_result[^>]*tool="run_code"[^>]*>([\s\S]*?)<\/task_result>/gu
      ),
  ].at(-1)?.[1];
  if (found === undefined) return undefined;
  const parsed = relayedSchema.safeParse(jsonOf(found.trim()));
  if (!parsed.success) return undefined;
  const claims = parsed.data.claims.map(({ text, evidence }) => ({
    text,
    evidence,
  }));
  const gaps = parsed.data.could_not_check;
  const { question } = parsed.data;
  return question === undefined
    ? { claims, could_not_check: gaps }
    : { claims, could_not_check: gaps, question };
}
