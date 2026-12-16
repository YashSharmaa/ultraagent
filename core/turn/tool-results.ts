/**
 * One bound on the size of any single tool result a model reads (contract section 12, row 17),
 * whatever tool it came from, applied to the prompt on its way to the model and nowhere else: the
 * session keeps every result whole. A result past the bound is cut to its first part with a note
 * saying how much is left. Where the session holds `read_parked`, the rest is parked: the model
 * asks for it by the call's id and where to start, and the next prompt carries that slice in
 * place of the tool's own small answer, cut from the result the session still holds. Nothing is
 * stored anywhere new, so the rest goes when the session's history does.
 *
 * Pure. The prompt's shape is the framework's, so it is read as loosely as it can be: a part this
 * does not recognise goes through as it came.
 */
import { z } from "zod";

export const toolResultBound = {
  /** About 8,000 tokens, past the largest page `web_fetch` hands back on its own. */
  chars: 32_000,
} as const;

export const readParkedTool = "read_parked";

/** Any part of a message: a tool result is read, and everything else is carried as it is. */
const partSchema = z.looseObject({ type: z.string() });
type PromptPart = z.infer<typeof partSchema>;

/** A message of the prompt, whose content is a system message's words or a list of parts. */
const messageSchema = z.looseObject({
  role: z.string(),
  content: z.union([z.string(), z.array(partSchema)]),
});

/** The prompt as the framework hands it to a model, read only as far as this needs. */
export const promptSchema = z.array(messageSchema);
export type Prompt = z.infer<typeof promptSchema>;

const toolResultPartSchema = z.looseObject({
  type: z.literal("tool-result"),
  toolCallId: z.string(),
  toolName: z.string(),
  output: z.looseObject({ type: z.string(), value: z.json().optional() }),
});
type ToolResultPart = z.infer<typeof toolResultPartSchema>;

const textValueSchema = z.string();
const contentTextSchema = z.array(
  z.looseObject({ type: z.string(), text: z.string().optional() })
);

const parkedAskSchema = z.object({
  ref: z.string().min(1),
  from: z.number().int().min(0),
});

/** What a model reads of one result, as text, or undefined for one this leaves alone. */
function textOf(part: ToolResultPart): string | undefined {
  const { type, value } = part.output;
  if (type === "text" || type === "error-text") {
    return textValueSchema.safeParse(value).data;
  }
  if (type === "json" || type === "error-json") return JSON.stringify(value);
  if (type === "content") {
    const parts = contentTextSchema.safeParse(value);
    // A file in it is the framework's to size, and its words go as they are.
    if (
      !parts.success ||
      parts.data.some(({ type: kind }) => kind !== "text")
    ) {
      return undefined;
    }
    return parts.data.map(({ text }) => text ?? "").join("\n");
  }
  return undefined;
}

function parkedNote(input: {
  readonly ref: string;
  readonly shown: number;
  readonly total: number;
  readonly canReadOn: boolean;
}) {
  const left = input.total - input.shown;
  return input.canReadOn
    ? `\n\n[This result was cut at ${String(input.shown)} of ${String(input.total)} characters. ${String(left)} more are parked: call ${readParkedTool} with ref "${input.ref}" and from ${String(input.shown)} to read on, only if you need them.]`
    : `\n\n[This result was cut at ${String(input.shown)} of ${String(input.total)} characters, and the other ${String(left)} were left out. Ask for a narrower part if you need more.]`;
}

function asText(part: ToolResultPart, value: string): PromptPart {
  return { ...part, output: { type: "text", value } };
}

export interface BoundPrompt {
  readonly prompt: Prompt;
  /** How many results were cut, for a count on the trace. */
  readonly parked: number;
  /**
   * Each result cut, by its call and its whole size in characters, for the turn's row
   * (TOOL-TURN-COUNTS, decision BY1). The same result is cut again on every later call of the turn,
   * so its call id is what counts it once.
   */
  readonly parkedResults: readonly {
    readonly id: string;
    readonly chars: number;
  }[];
}

/**
 * The prompt with every result held to the bound, and each `read_parked` answer replaced by the
 * slice it asked for. Nothing to change hands back the same array.
 */
export function boundToolResults(
  prompt: Prompt,
  options: { readonly bound?: number; readonly canReadOn: boolean }
): BoundPrompt {
  const bound = options.bound ?? toolResultBound.chars;
  const results = prompt.flatMap((message) =>
    Array.isArray(message.content)
      ? message.content.flatMap(
          (raw) => toolResultPartSchema.safeParse(raw).data ?? []
        )
      : []
  );
  const whole = new Map(
    results.flatMap((part) => {
      const text = part.toolName === readParkedTool ? undefined : textOf(part);
      return text === undefined ? [] : [[part.toolCallId, text] as const];
    })
  );
  const done = { parked: 0, changed: false };
  const parkedResults: { readonly id: string; readonly chars: number }[] = [];
  const boundPart = (raw: PromptPart): PromptPart => {
    const parsed = toolResultPartSchema.safeParse(raw);
    if (!parsed.success) return raw;
    const part = parsed.data;
    if (part.toolName === readParkedTool) {
      const ask = parkedAskSchema.safeParse(part.output.value);
      if (!ask.success) return raw;
      done.changed = true;
      const text = whole.get(ask.data.ref);
      if (text === undefined) {
        return asText(
          part,
          "That result is no longer held in this session. Call its tool again if you still need it."
        );
      }
      const end = Math.min(text.length, ask.data.from + bound);
      const slice = text.slice(ask.data.from, end);
      return asText(
        part,
        end < text.length
          ? `${slice}${parkedNote({ ref: ask.data.ref, shown: end, total: text.length, canReadOn: options.canReadOn })}`
          : `${slice}\n\n[End of that result.]`
      );
    }
    const text = textOf(part);
    if (text === undefined || text.length <= bound) return raw;
    done.parked += 1;
    done.changed = true;
    parkedResults.push({ id: part.toolCallId, chars: text.length });
    return asText(
      part,
      `${text.slice(0, bound)}${parkedNote({ ref: part.toolCallId, shown: bound, total: text.length, canReadOn: options.canReadOn })}`
    );
  };
  const bounded = prompt.map((message) =>
    Array.isArray(message.content)
      ? { ...message, content: message.content.map(boundPart) }
      : message
  );
  return {
    prompt: done.changed ? bounded : prompt,
    parked: done.parked,
    parkedResults,
  };
}
