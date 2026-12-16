/**
 * What a request may ask, and nothing more (decision OV21). Every parameter is a zod enum or a
 * bounded code, every dimension maps to a column in the read service and never to SQL, and a
 * parameter the endpoint does not take is refused rather than ignored, so a token pasted into an
 * address is a 401 and never reaches anything (R12).
 */
import { z } from "zod";
import { populations } from "@core/telemetry/population";
import { refusal } from "./shape";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

/** The windows an answer can cover, each with its length. */
const windowLengths = {
  "15m": 15 * minuteMs,
  "1h": hourMs,
  "24h": dayMs,
  "7d": 7 * dayMs,
  "30d": 30 * dayMs,
} as const;
export type WindowChoice = keyof typeof windowLengths;

/** A market's id: a short code, checked against the plane by the route that takes it. */
export const marketSchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u);

/** `founder,tester`: the groups to count. Left out, the market's standing decides. */
export const populationListSchema = z
  .string()
  .regex(/^[a-z]+(?:,[a-z]+){0,4}$/u)
  .transform((raw) => [...new Set(raw.split(","))])
  .pipe(z.array(z.enum(populations)).min(1));

/** Never in an address: a token there ends up in a log, a history and a referrer. */
const tokenNames = new Set([
  "token",
  "access_token",
  "authorization",
  "bearer",
  "key",
  "ops_session",
]);

/**
 * The query, parsed against the endpoint's own shape. A repeated parameter is refused, since
 * which one counts would be a guess, and so is any parameter the shape does not name.
 */
export function readQuery<T extends Readonly<Record<string, z.ZodType>>>(
  request: Request,
  fields: T
):
  | { readonly query: z.output<z.ZodObject<T>> }
  | { readonly refused: Response } {
  const params = new URL(request.url).searchParams;
  const given: Record<string, string> = {};
  for (const [name, value] of params) {
    if (tokenNames.has(name.toLowerCase())) {
      return { refused: refusal(request, "bearer_refused") };
    }
    if (Object.hasOwn(given, name)) {
      return { refused: refusal(request, "bad_query", { field: "repeated" }) };
    }
    given[name] = value;
  }
  const parsed = z.strictObject(fields).safeParse(given);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    // Only a name the endpoint itself declares is said back, never what was sent.
    const named = Object.keys(fields).find(
      (name) => name === String(issue?.path[0])
    );
    return {
      refused: refusal(request, "bad_query", {
        field:
          named ??
          (issue?.code === "unrecognized_keys" ? "unknown" : undefined),
      }),
    };
  }
  return { query: parsed.data };
}

export function sinceOf(choice: WindowChoice, now: number) {
  return new Date(now - windowLengths[choice]);
}
