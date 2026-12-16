/**
 * Secret slots: a tool's input fields that carry something the person gave us to use once and
 * never to keep, such as a locked file's password (WS-02, F68, decision KE2). `start_task` seals
 * the value the moment our code has it, so no job, record or ledger row holds it (XE12, HX45). The
 * framework still replays the whole conversation on every later model call: the person's message
 * that carried it, and the model's own call that passed it on. Once a call names the value in a
 * secret slot, every later call goes out with that value taken out of every message but our own
 * system words, so a vendor reads it once, on the call that had to read it, and never again.
 *
 * Pure: the route model calls it on each prompt before anything else reads the prompt.
 */
import { z } from "zod";

/**
 * Each tool's secret inputs, by the name the model calls it. A tool added here needs its field to
 * exist (`tests/safety/secret-slots.test.ts` reads the tool's own schema for it).
 */
export const secretSlots = {
  start_task: ["file_password"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

const slotsByTool: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(secretSlots)
);

/** What a vendor reads where the value was. Model-facing, never shown to the person. */
export const secretRemoved = "[password removed]";

/** The part of a prompt message this reads: who said it, and what it holds. */
interface PromptMessage {
  readonly role: string;
  readonly content: unknown;
}

/** A tool call's input, which a prompt carries as an object or as its JSON text. */
const callInputSchema = z.union([
  z.record(z.string(), z.json()),
  z
    .string()
    .transform((text, context) => {
      try {
        return z.json().parse(JSON.parse(text));
      } catch {
        context.addIssue({ code: "custom", message: "Not JSON." });
        return z.NEVER;
      }
    })
    .pipe(z.record(z.string(), z.json())),
]);

const toolCallSchema = z.looseObject({
  type: z.literal("tool-call"),
  toolName: z.string(),
  input: z.unknown(),
});

const partsSchema = z.array(z.looseObject({ type: z.string() }));

/** Every value a call in this prompt put in a secret slot. */
function secretsIn(prompt: readonly PromptMessage[]): readonly string[] {
  const found = new Set<string>();
  for (const message of prompt) {
    const parts = partsSchema.safeParse(message.content);
    for (const part of parts.data ?? []) {
      const call = toolCallSchema.safeParse(part);
      if (!call.success) continue;
      const input = callInputSchema.safeParse(call.data.input).data;
      for (const field of slotsByTool.get(call.data.toolName) ?? []) {
        const value = z.string().safeParse(input?.[field]).data?.trim();
        if (value !== undefined && value !== "") found.add(value);
      }
    }
  }
  // The longest first, so a secret that holds another is taken out whole.
  return [...found].toSorted((a, b) => b.length - a.length);
}

function escaped(text: string) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Takes each secret out of a text where it stands on its own: never out of the middle of a longer
 * word or number, which it would only happen to spell.
 */
function textWithout(patterns: readonly RegExp[], text: string) {
  let out = text;
  for (const pattern of patterns) out = out.replace(pattern, secretRemoved);
  return out;
}

/** Fields of a prompt part that hold what a vendor gave us to hand back, or bytes, never words. */
const keptAsGiven: ReadonlySet<string> = new Set([
  "providerOptions",
  "providerMetadata",
  "data",
  "mediaType",
  "toolCallId",
  "toolName",
  "type",
]);

const list = z.array(z.unknown());
const plainObject = z.record(z.string(), z.unknown()).refine((value) => {
  const prototype: unknown = Reflect.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
});

function valueWithout<TValue>(
  patterns: readonly RegExp[],
  value: TValue
): TValue {
  const text = z.string().safeParse(value);
  if (text.success) {
    const out = textWithout(patterns, text.data);
    // SAFETY: a string comes back a string.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The same type it came as.
    return out === text.data ? value : (out as TValue);
  }
  const items = list.safeParse(value);
  if (items.success) {
    const out = items.data.map((item) => valueWithout(patterns, item));
    if (out.every((item, index) => item === items.data[index])) return value;
    // SAFETY: the same array, item by item, each in its own shape.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A copy of the caller's own array.
    return out as TValue;
  }
  const object = plainObject.safeParse(value);
  if (!object.success) return value;
  const entries = Object.entries(object.data).map(
    ([key, item]) =>
      [key, keptAsGiven.has(key) ? item : valueWithout(patterns, item)] as const
  );
  if (entries.every(([key, item]) => item === object.data[key])) return value;
  // SAFETY: the same object, field by field, each value in its own shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A copy of the caller's own object.
  return Object.fromEntries(entries) as TValue;
}

/**
 * The prompt with every value a call put in a secret slot taken out of every message but the
 * system's. The same prompt comes back when no call in it has one.
 */
export function withoutSecrets<TMessage extends PromptMessage>(
  prompt: readonly TMessage[]
): readonly TMessage[] {
  const secrets = secretsIn(prompt);
  if (secrets.length === 0) return prompt;
  const patterns = secrets.map(
    (secret) =>
      new RegExp(
        `(?<![\\p{L}\\p{N}])${escaped(secret)}(?![\\p{L}\\p{N}])`,
        "gu"
      )
  );
  return prompt.map((message) => {
    if (message.role === "system") return message;
    const content = valueWithout(patterns, message.content);
    return content === message.content ? message : { ...message, content };
  });
}
