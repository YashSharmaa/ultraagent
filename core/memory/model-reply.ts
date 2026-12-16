/** The one JSON object in what a model wrote, read against what it may say. Pure. */
import type { z } from "zod";

/** Undefined when there is no object in it, or the object is not what the schema allows. */
export function objectInReply<Schema extends z.ZodType>(
  schema: Schema,
  text: string
): z.output<Schema> | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  let found: z.output<Schema> | undefined;
  try {
    const read = schema.safeParse(JSON.parse(text.slice(start, end + 1)));
    found = read.success ? read.data : undefined;
  } catch {
    found = undefined;
  }
  return found;
}
