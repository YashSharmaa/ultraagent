import { z } from "zod";
import {
  activeScopePattern,
  artifactIdPattern,
} from "@core/control-plane/registry/types";
import { operatorMacOf, sameText } from "@shared/identity/operator-access";

/** A lead on `/ops/waitlist`, as its forms' artifact (WLM35), or its blocked domains (WLA9). */
const waitlistLeadArtifactPattern =
  /^(?:waitlist-lead\/l-[a-f0-9]{4,32}|waitlist-domains)$/u;

/**
 * The waitlist page's own outcomes (WLM35, WLA8, WLA9), never sealed for a prompt: a lead's invite
 * issued and due, the same invite due once more, the lead taken off, a lead blocked or unblocked,
 * or an email domain.
 */
const waitlistOutcomes = [
  "invited",
  "again",
  "removed",
  "blocked",
  "unblocked",
  "domain_blocked",
  "domain_unblocked",
] as const;

export type WaitlistOutcome = (typeof waitlistOutcomes)[number];

/** Whether an outcome is the waitlist page's own, so a prompt's page shows nothing for it. */
export const isWaitlistOutcome = (
  outcome: string
): outcome is WaitlistOutcome =>
  waitlistOutcomes.some((one) => one === outcome);

/**
 * What a founder's change on `/ops/prompts/<id>`, or on a lead of `/ops/waitlist` (WLM35), came to,
 * carried back to that page in its address (decision PRG121): the outcome, and the rules' own words
 * when they refused it. It is signed under
 * a key derived from the operator token, over the sitting it is for (which the address never
 * carries) and the artifact, and lasts 15 minutes, so the page shows only what this console said to
 * this sitting: a link made anywhere else, or opened in another sitting, shows nothing at all.
 */
const noticeSchema = z.strictObject({
  outcome: z.enum([
    "proposed",
    "approved",
    "activated",
    "rolled_back",
    "refused",
    "signin",
    ...waitlistOutcomes,
  ]),
  version: z.number().int().positive().optional(),
  scope: z.string().regex(activeScopePattern).optional(),
  lines: z.array(z.string().max(300)).max(8),
  artifact: z.union([
    z.string().regex(artifactIdPattern),
    z.string().regex(waitlistLeadArtifactPattern),
  ]),
  at: z.number().int().positive(),
});
export type Notice = z.infer<typeof noticeSchema>;

const lastsMs = 15 * 60 * 1000;
const noticePattern = /^([A-Za-z0-9_-]{1,12000})\.([A-Za-z0-9_-]{43})$/u;

/** Signed over the sitting it is for as well as its words, so it opens in that sitting alone. */
const macOf = (sitting: string, body: string) =>
  operatorMacOf("operator-notice-v1", `${sitting}.${body}`);

/** The notice, sealed for one sitting's address, or nothing while the console is off. */
export function sealNotice(notice: Notice, sitting: string) {
  const body = Buffer.from(
    JSON.stringify(noticeSchema.parse(notice)),
    "utf8"
  ).toString("base64url");
  const mac = macOf(sitting, body);
  return mac === undefined ? undefined : `${body}.${mac}`;
}

/** The notice this console sealed for this sitting and artifact, while it lasts, or nothing. */
export function openNotice(
  value: string | string[] | undefined,
  bound: {
    readonly sitting: string;
    readonly artifact: string;
    readonly now: number;
  }
) {
  if (value === undefined || Array.isArray(value)) return undefined;
  const [, body, given] = noticePattern.exec(value) ?? [];
  if (body === undefined || given === undefined) return undefined;
  const mac = macOf(bound.sitting, body);
  if (mac === undefined || !sameText(given, mac)) return undefined;
  let read: unknown;
  try {
    read = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  const parsed = noticeSchema.safeParse(read);
  if (!parsed.success) return undefined;
  const notice = parsed.data;
  return notice.artifact === bound.artifact &&
    notice.at <= bound.now &&
    bound.now - notice.at <= lastsMs
    ? notice
    : undefined;
}
