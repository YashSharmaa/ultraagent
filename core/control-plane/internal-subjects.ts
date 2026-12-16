/**
 * The operators a deployment lets into a market at status `internal`, read from one
 * env var: `INTERNAL_SUBJECTS=telegram:123456789,imessage:+15551234567`. Pure, so it can
 * be tested on its own. A list that does not read cleanly opens nothing at all, because
 * half of a list somebody typed by hand is not a list anybody meant.
 */
import { channelIdSchema } from "./types";
import type { ChannelId } from "./types";

export interface InternalSubject {
  readonly channel: ChannelId;
  readonly externalId: string;
}

export interface ParsedInternalSubjects {
  readonly subjects: readonly InternalSubject[];
  /** Positions and shapes only. An entry can be someone's phone number. */
  readonly issues: readonly string[];
}

const externalIdPatterns: Readonly<Partial<Record<ChannelId, RegExp>>> = {
  telegram: /^\d{1,20}$/u,
  imessage: /^\S{1,256}$/u,
  whatsapp: /^\S{1,256}$/u,
  simulator: /^\S{1,256}$/u,
};

function parseEntry(entry: string): InternalSubject | undefined {
  const colon = entry.indexOf(":");
  if (colon <= 0) return undefined;
  const channel = channelIdSchema.safeParse(entry.slice(0, colon));
  if (!channel.success) return undefined;
  const externalId = entry.slice(colon + 1);
  const pattern = externalIdPatterns[channel.data];
  return pattern?.test(externalId)
    ? { channel: channel.data, externalId }
    : undefined;
}

export function parseInternalSubjects(
  raw: string | undefined
): ParsedInternalSubjects {
  const entries = (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  const parsed = entries.map(parseEntry);
  const bad = parsed.flatMap((subject, index) =>
    subject === undefined ? [index + 1] : []
  );
  if (bad.length > 0) {
    return {
      subjects: [],
      issues: [
        `INTERNAL_SUBJECTS entry ${bad.join(", ")} is not <channel>:<id> with a channel and id that can be served, so the whole list is ignored.`,
      ],
    };
  }
  return {
    subjects: parsed.filter((subject) => subject !== undefined),
    issues: [],
  };
}
