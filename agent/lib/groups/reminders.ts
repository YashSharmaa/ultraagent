/**
 * A reminder the owner set in a group (decision GR9, GR-04): kept on the group's row, posted in the
 * group at its time as "Reminder from Asha: book the cab", in their own words. It waits while the
 * group is paused (GR13), and goes once.
 */
import { fillGroupCopy as fill } from "@core/groups/cards";
import { db } from "@db";
import {
  claimReminderPost,
  createGroupReminder,
  dueGroupReminders,
  releaseReminderPost,
} from "@db/services/groups";
import type { GroupRow } from "@db/services/groups";
import { auditLater, logFailure } from "../messaging/trace";
import { groupWords, ownerOf, sayInRoom } from "./room";

/** The longest ahead a group reminder may be set: past it, a routine is the better fit. */
const groupReminderMostMs = 60 * 24 * 60 * 60 * 1000;

export type SetGroupReminder =
  | { readonly ok: true; readonly id: string; readonly at: number }
  | {
      readonly ok: false;
      readonly reason: "past" | "too_far" | "no_words" | "paused";
    };

export async function setGroupReminder(input: {
  readonly group: GroupRow;
  readonly words: string;
  readonly at: number;
}): Promise<SetGroupReminder> {
  const words = input.words.replaceAll(/\s+/gu, " ").trim().slice(0, 300);
  if (words === "") return { ok: false, reason: "no_words" };
  if (input.group.pausedAt !== null) return { ok: false, reason: "paused" };
  const now = Date.now();
  if (input.at <= now) return { ok: false, reason: "past" };
  if (input.at > now + groupReminderMostMs) {
    return { ok: false, reason: "too_far" };
  }
  const row = await createGroupReminder(db, {
    groupId: input.group.id,
    ownerUserId: input.group.ownerUserId,
    words,
    dueAt: new Date(input.at),
  });
  return { ok: true, id: row.id, at: input.at };
}

/** Every minute: what is due goes, once, in groups that are not paused. */
export async function sweepGroupReminders(now: number) {
  let posted = 0;
  const { copy } = await groupWords();
  /* oxlint-disable eslint/no-await-in-loop -- A few reminders, one at a time. */
  for (const { reminder, group } of await dueGroupReminders(
    db,
    new Date(now)
  )) {
    if (!(await claimReminderPost(db, reminder.id))) continue;
    const text = fill(copy.reminder, {
      owner: ownerOf(copy, group),
      words: reminder.words,
    });
    const outcome = await sayInRoom(group, {
      key: `group-reminder:${reminder.id}`,
      text,
    }).catch((cause: unknown) => {
      logFailure("group reminder", cause);
      return undefined;
    });
    if (
      outcome === undefined ||
      outcome.mode === "blocked" ||
      outcome.mode === "skipped"
    ) {
      // Not posted, so it goes on the next sweep, unless the group has gone.
      if (outcome?.mode !== "blocked" || outcome.reason === "rate") {
        await releaseReminderPost(db, reminder.id);
      }
      continue;
    }
    posted += 1;
    auditLater({
      type: "group.reminded",
      actor: { kind: "agent" },
      subject: group.ownerSubjectHash,
      market: group.market,
      channel: group.channel,
      reasonCode: "due",
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return posted;
}
