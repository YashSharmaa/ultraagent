/**
 * The memory page where its own link cannot open on a phone (decision LK3). The page itself is the
 * web app's (`/memory`, decision MS1), which only a full deployment serves: a development run has
 * no address a phone can reach, and a development tunnel's gate passes the agent's own routes and
 * not the web app's. There the same record, read the same way from the database and never from a
 * model, is drawn as a page of ours: behind the tunnel it is a hosted page with a link that lasts
 * an hour, and with no tunnel it goes as pictures of itself, with the copy the page would download
 * as a file. Changing or deleting anything is done in chat, which the page says.
 */
import { randomUUID } from "node:crypto";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import { momentListLine } from "@core/memory/known-list";
import { momentOf } from "@core/memory/moments";
import type { StoredPage } from "@core/pages/model";
import { storedPageMediaType } from "@core/pages/model";
import type { Ctl } from "@core/ports/common";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { memoryToday } from "@core/rights/memory";
import { zoneOfUser } from "@db/services/memory-documents";
import { activityOfPerson, memoryOfPerson } from "@db/services/memory-page";
import type { ActivityItem, PageEntry } from "@db/services/memory-page";
import { endMadeFile, liveMemoryCopiesOf } from "@db/services/pages";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { fileLabel, keepMadeFile } from "../documents/files";
import type { TurnAttributes } from "../messaging/attributes";
import { sendOwed } from "../messaging/delivery";
import { logFailure } from "../messaging/trace";
import { sendPage } from "../pages/send";

type Stack = ReturnType<typeof productionComposition.stackFor>;

const hourMs = 3_600_000;
/** The most a page's list holds. The file has all of it. */
const mostOnPage = 60;
const mostDone = 25;

/**
 * A day on their clock (OS-5). Where no one knows their zone it reads as UTC, as it did; a zone is
 * one `personZone` knew, so a clock knows it.
 */
function dayFormatIn(zone: string | undefined) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: zone ?? "UTC",
  });
}

function entryLine(entry: PageEntry) {
  // Something coming up reads as its words and its day, never as its tag.
  const moment = momentOf(entry);
  if (moment) return momentListLine(moment, controlPlane.copy.rights);
  const words = controlPlane.copy.memoryPage;
  const kind =
    entry.kind === "rule"
      ? words.kindRule
      : entry.kind === "inferred"
        ? words.kindInferred
        : undefined;
  const until = entry.until
    ? words.until.replaceAll("{{date}}", entry.until)
    : undefined;
  const notes = [kind, until].filter((note) => note !== undefined);
  return notes.length === 0
    ? entry.text
    : `${entry.text} (${notes.join(", ").toLowerCase()})`;
}

function doneLine(item: ActivityItem, dayFormat: Intl.DateTimeFormat) {
  const words = controlPlane.copy.memoryPage.approval;
  const answer = item.approval
    ? words[item.approval.answer].replaceAll(
        "{{date}}",
        dayFormat.format(item.approval.at)
      )
    : undefined;
  const line = `${dayFormat.format(item.at)}: ${fillName(controlPlane, item.line)}`;
  return answer ? `${line}. ${answer}` : line;
}

/** Their memory and what was done for them, as a page of ours. Pure but for its reads. */
export async function memorySnapshot(input: {
  readonly plane: ControlPlane;
  readonly userId: string;
  readonly market: string;
  readonly now: number;
}) {
  const scope = accessScopeForUser(`better-auth:${input.userId}`);
  // Their own today, so a line still good on their clock is in the copy (MEM-LOCAL-DAY), and
  // every day the page shows on that clock too (OS-5).
  const zone = await zoneOfUser(db, input.userId, input.now);
  const today = memoryToday(input.now, zone);
  const dayFormat = dayFormatIn(zone);
  const [entries, done] = await Promise.all([
    memoryOfPerson(db, scope, today),
    activityOfPerson(db, scope, mostDone),
  ]);
  const words = input.plane.copy.memoryPage;
  const named = (text: string) => fillName(input.plane, text);
  const page: StoredPage = {
    v: 1,
    kind: "report",
    title: named(words.title),
    summary: named(words.snapshotIntro).replaceAll(
      "{{date}}",
      dayFormat.format(input.now)
    ),
    checkedAt: input.now,
    until: input.now + hourMs,
    sections: [
      {
        heading: named(words.memoryHeading),
        blocks:
          entries.length === 0
            ? [{ type: "text", text: named(words.memoryNone) }]
            : [
                {
                  type: "list",
                  items: entries
                    .slice(0, mostOnPage)
                    .map((entry) => entryLine(entry).slice(0, 1000)),
                },
              ],
      },
      {
        heading: named(words.activityHeading),
        blocks:
          done.length === 0
            ? [{ type: "text", text: named(words.activityNone) }]
            : [
                {
                  type: "list",
                  items: done.map((item) =>
                    doneLine(item, dayFormat).slice(0, 1000)
                  ),
                },
              ],
      },
      {
        heading: named(words.exportHeading),
        blocks: [
          {
            type: "callout",
            tone: "tip",
            text: named(words.snapshotChange),
          },
        ],
      },
    ],
    sources: [],
    madeBy: fileLabel(input.plane, input.market),
    keepsContacts: true,
    zone,
  };
  // The copy the web page would download, as a file of its own (decision MS1).
  const file = {
    name: `memory-${today}.json`,
    mediaType: "application/json",
    bytes: new TextEncoder().encode(
      JSON.stringify(
        {
          exportedAt: new Date(input.now).toISOString(),
          remembered: entries.map((entry) => ({
            number: entry.index,
            text: entry.text,
            kind: entry.kind,
            until: entry.until,
            reliesOn: entry.reliesOn,
            earlier: entry.earlier,
            // Something coming up, plainly: its day, any time, its kind and where it stands.
            comingUp: entry.moment,
          })),
          done: done.map((item) => ({
            at: item.at.toISOString(),
            what: fillName(input.plane, item.line),
            approval: item.approval
              ? {
                  answer: item.approval.answer,
                  at: item.approval.at.toISOString(),
                }
              : undefined,
          })),
        },
        null,
        2
      )
    ),
  };
  return { page, file };
}

/**
 * Behind a tunnel: the snapshot as a hosted page, kept for an hour, and its link. Undefined where
 * no phone could open it either, and the caller sends it as pictures instead.
 */
export async function keepMemorySnapshot(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly turn: TurnAttributes;
  readonly userId: string;
  readonly page: StoredPage;
}) {
  const kept = await keepMadeFile({
    stack: input.stack,
    ctl: input.ctl,
    conversationId: input.turn.conversationId,
    userId: input.userId,
    market: input.turn.market,
    kind: "page",
    file: {
      format: "page",
      name: `memory-${randomUUID().slice(0, 8)}.json`,
      mediaType: storedPageMediaType,
      bytes: new TextEncoder().encode(JSON.stringify(input.page)),
    },
    title: input.page.title,
    page: { checkedAt: input.page.checkedAt, sources: [] },
    // An hour, so a copy of what they keep with us is not lying about for a week (LK3).
    linkHours: 1,
    keepDays: 1 / 24,
  });
  return kept?.url === "" ? undefined : kept;
}

/**
 * No tunnel: the snapshot as pictures of itself, then the file. What reached them: both, the file
 * alone where the pictures could not be drawn here (it holds all of it, so it still goes, beside
 * the page as a file of its own), or nothing.
 */
export async function sendMemoryInChat(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly plane: ControlPlane;
  readonly turn: TurnAttributes;
  readonly key: string;
  readonly snapshot: Awaited<ReturnType<typeof memorySnapshot>>;
}) {
  const { turn } = input;
  const shown = await sendPage({
    stack: input.stack,
    ctl: input.ctl,
    plane: input.plane,
    page: input.snapshot.page,
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    key: input.key,
  });
  const sent = await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    // Its own key: where nothing could draw the page, the page itself went as a file under
    // `:file`, and this copy under the same key was taken for a retry of that one and never went.
    key: `${input.key}:copy`,
    body: "[a copy of what I remember, as a file]",
    bubbles: [],
    file: {
      ...input.snapshot.file,
      caption: fillName(input.plane, input.plane.copy.memoryPage.snapshotFile),
    },
  });
  if (sent !== "landed" && sent !== "deferred") return "nothing" as const;
  return shown.card || shown.pictures > 0
    ? ("pictures_and_file" as const)
    : ("file" as const);
}

/** The name every copy of the memory page is kept under, which the files route reads too. */
export function isMemoryCopy(name: string) {
  return /^memory-[0-9a-f]{8}\.json$/u.test(name);
}

/**
 * "Forget X" takes effect at once everywhere, copies included (the founders' rule; LK3's limit,
 * closed by decision PR10): every hour-long copy of their memory page still open is drawn again
 * from the record as it now stands, under its own link and its own hour. A copy that cannot be
 * drawn again stops opening there and then, so what they forgot is never left in one.
 */
export async function refreshMemoryCopies(userId: string) {
  const now = new Date();
  const copies = await liveMemoryCopiesOf(db, userId, now);
  if (copies.length === 0) return;
  const { plane } = await productionComposition.source.effective();
  /* oxlint-disable eslint/no-await-in-loop -- One copy at a time, and there are few. */
  for (const copy of copies) {
    const ctl: Ctl = {
      market: copy.market,
      signal: AbortSignal.timeout(15_000),
    };
    try {
      const { page } = await memorySnapshot({
        plane,
        userId,
        market: copy.market,
        now: now.getTime(),
      });
      await productionComposition
        .stackFor(copy.market, { asDeployment: true })
        .blob.put(
          copy.blobKey,
          new TextEncoder().encode(
            JSON.stringify({ ...page, until: copy.expiresAt.getTime() })
          ),
          { mediaType: storedPageMediaType },
          ctl
        );
    } catch (cause) {
      logFailure("memory copy redrawn", cause);
      // A copy that cannot be drawn again stops opening, so nothing forgotten is left in it.
      await endMadeFile(db, copy.id, now).catch(() => undefined);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}
