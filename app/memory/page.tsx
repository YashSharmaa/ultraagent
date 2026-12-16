import type { Metadata } from "next";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { momentDayWords, momentOf } from "@core/memory/moments";
import type { Moment } from "@core/memory/moments";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  activityOfPerson,
  checkInsOnFor,
  identityOfPerson,
  longestPageEntry,
  memoryDayOf,
  memoryOfPerson,
} from "@db/services/memory-page";
import type { ActivityItem, PageEntry } from "@db/services/memory-page";
import { requireRequestScope, UnconfirmedError } from "@web/auth/request-scope";
import { Alert, AlertDescription } from "@web/components/ui/alert";
import { Badge } from "@web/components/ui/badge";
import { Button } from "@web/components/ui/button";
import { Card, CardContent } from "@web/components/ui/card";
import { Label } from "@web/components/ui/label";
import { Textarea } from "@web/components/ui/textarea";
import { WorldFrame } from "@web/components/world/frame";
import { WorldMascot } from "@web/components/world/mascot";
import { CodeView } from "../vault/confirm/code-view";
import { AppConfirm } from "./app-confirm";

const copy = controlPlane.copy.memoryPage;
const momentCopy = controlPlane.copy.rights;
const named = (words: string) => fillName(controlPlane, words);

export const metadata: Metadata = {
  title: named(copy.title),
  robots: { index: false, follow: false },
  referrer: "same-origin",
};

const resultSchema = z
  .enum([
    "saved",
    "deleted",
    "unchanged",
    "missing",
    "busy",
    "health",
    "invalid",
  ])
  .optional()
  .catch(undefined);

function dayIn(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(at);
}

/**
 * A stored day (`YYYY-MM-DD`, the person's own) in the words the page writes every day in, "Mar 4,
 * 2099", never the stored form beside "Nov 19, 2:42 PM" (the fix stage, UIV8). It names a day, not
 * a moment, so it is read in UTC, where the stored day is that day; anything else is shown as kept.
 */
function storedDay(day: string) {
  const at = Date.parse(`${day}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/u.test(day) && Number.isFinite(at)
    ? dayIn(new Date(at), "UTC")
    : day;
}

function momentIn(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en", {
    timeZone,
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

function EntryCard({ entry }: { readonly entry: PageEntry }) {
  const field = `entry-${entry.documentKey.slice(0, 8)}-${String(entry.index)}`;
  return (
    <Card size="sm">
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          {entry.kind === "rule" ? (
            <Badge variant="secondary">{copy.kindRule}</Badge>
          ) : undefined}
          {entry.kind === "inferred" ? (
            <Badge variant="outline">{copy.kindInferred}</Badge>
          ) : undefined}
          {entry.until ? (
            <Badge variant="outline">
              {copy.until.replaceAll("{{date}}", storedDay(entry.until))}
            </Badge>
          ) : undefined}
        </div>
        <form
          action="/memory/entries"
          method="post"
          className="flex flex-col gap-3"
        >
          <input type="hidden" name="document" value={entry.documentKey} />
          <input type="hidden" name="index" value={String(entry.index)} />
          <Label htmlFor={field} className="sr-only">
            {copy.editLabel}
          </Label>
          <Textarea
            // It grows with its words (field-sizing), so the browser's drag grip only adds noise.
            className="resize-none"
            id={field}
            name="text"
            defaultValue={entry.text}
            maxLength={longestPageEntry}
            required
          />
          {entry.earlier.map((wording) => (
            <p
              key={`${wording.until}-${wording.text}`}
              className="type-caption text-muted-foreground"
            >
              {copy.earlier
                .replaceAll("{{text}}", wording.text)
                .replaceAll("{{date}}", storedDay(wording.until))}
            </p>
          ))}
          {/* The screen's near-black pill is never a row's: Save is an outline, and Delete quiet
              words with a 44 px target, never on a red ground (DESIGN.md; the fix stage, UIV8). */}
          <div className="world-row-actions">
            <Button
              type="submit"
              name="intent"
              value="save"
              size="sm"
              variant="outline"
            >
              {copy.save}
            </Button>
            <Button
              type="submit"
              name="intent"
              value="delete"
              size="sm"
              variant="quiet"
            >
              {copy.delete}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** Where a moment stands: done, a check-in they asked for or have said yes to, or none. */
function momentStatus(moment: Moment, checkInsOn: boolean) {
  if (moment.done) return momentCopy.momentDone;
  return moment.asked || checkInsOn
    ? momentCopy.momentCheckIn
    : momentCopy.momentNoCheckIn;
}

/**
 * Something coming up in their life (the EQ round, section 4.4): its words and its day, or for a
 * check-in they asked for after something sensitive, only its day, and the delete every entry has.
 * Its words are not changed here: a moment is what they said it was, and deleting it is one tap.
 */
function MomentCard({
  entry,
  moment,
  checkInsOn,
}: {
  readonly entry: PageEntry;
  readonly moment: Moment;
  readonly checkInsOn: boolean;
}) {
  const day = momentDayWords(moment);
  return (
    <Card size="sm">
      <CardContent className="flex flex-col gap-3">
        <p className="type-body">
          {moment.words ?? momentCopy.momentAsked.replaceAll("{{day}}", day)}
        </p>
        <div className="flex flex-wrap gap-2">
          {moment.words === undefined ? undefined : (
            <Badge variant="outline">{day}</Badge>
          )}
          <Badge variant="secondary">{momentStatus(moment, checkInsOn)}</Badge>
        </div>
        <form
          action="/memory/entries"
          method="post"
          className="world-row-actions"
        >
          <input type="hidden" name="document" value={entry.documentKey} />
          <input type="hidden" name="index" value={String(entry.index)} />
          <Button
            type="submit"
            name="intent"
            value="delete"
            size="sm"
            variant="quiet"
          >
            {copy.delete}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function approvalWords(
  approval: NonNullable<ActivityItem["approval"]>,
  timeZone: string
) {
  return copy.approval[approval.answer].replaceAll(
    "{{date}}",
    dayIn(approval.at, timeZone)
  );
}

/**
 * The memory and activity page (decision MS1). Reached only by a one-time link a turn sent, and
 * shut until its code comes back from the owner's own chat. Plain forms, so it works with no
 * script on any phone, and every change goes through `app/memory/entries`.
 */
export default async function MemoryPage({
  searchParams,
}: PageProps<"/memory">) {
  const scope = await requireRequestScope().catch((cause: unknown) => {
    if (cause instanceof UnconfirmedError) return cause;
    throw cause;
  });
  if (scope instanceof UnconfirmedError) {
    // Inside Telegram's app, Telegram's signed opening stands in for the code (decision PR5).
    // Not signed in yet, so no nav: its mark links nowhere.
    return (
      <WorldFrame>
        <AppConfirm />
        <CodeView userId={scope.userId} next="/memory" />
      </WorldFrame>
    );
  }
  const result = resultSchema.parse((await searchParams).done);
  // Their own today, so a line still good on their clock shows (MEM-LOCAL-DAY).
  const today = await memoryDayOf(db, scope, new Date().getTime());
  const [entries, activity, identity, checkInsOn] = await Promise.all([
    memoryOfPerson(db, scope, today),
    activityOfPerson(db, scope),
    identityOfPerson(db, scope),
    checkInsOnFor(db, scope),
  ]);
  const { timeZone } = identity;
  const remembered = entries.filter((entry) => entry.moment === undefined);
  const moments = entries
    .flatMap((entry) => {
      const moment = momentOf(entry);
      return moment ? [{ entry, moment }] : [];
    })
    .toSorted((one, other) => one.moment.day.localeCompare(other.moment.day));

  // Signed in: the dock and the menu (WD1, WD2; Memory is in the menu, so no place is marked), and
  // the column on the one left edge every signed-in page shares (WEB-5).
  return (
    <WorldFrame dock="elsewhere">
      <main className="world-wide flex min-w-0 flex-col gap-8 text-foreground">
        {/* The headline and its lede as the account pages set them: the lede in Ink, a step below. */}
        <header className="flex flex-col gap-5">
          <h1 className="type-page-title">{named(copy.title)}</h1>
          <p className="type-supporting-body max-w-[40rem] text-foreground">
            {named(copy.intro)}
          </p>
        </header>

        {result ? (
          <Alert>
            <AlertDescription>{copy.results[result]}</AlertDescription>
          </Alert>
        ) : undefined}

        <section aria-labelledby="memory" className="flex flex-col gap-3">
          <h2 id="memory" className="type-section-title">
            {copy.memoryHeading}
          </h2>
          {remembered.length === 0 ? (
            <>
              <WorldMascot pose="wait" />
              <p className="type-supporting-body text-muted-foreground">
                {copy.memoryNone}
              </p>
            </>
          ) : (
            remembered.map((entry) => (
              <EntryCard
                key={`${entry.documentKey}-${String(entry.index)}`}
                entry={entry}
              />
            ))
          )}
        </section>

        {moments.length === 0 ? undefined : (
          <section aria-labelledby="coming-up" className="flex flex-col gap-3">
            <h2 id="coming-up" className="type-section-title">
              {momentCopy.momentsHeading}
            </h2>
            {moments.map(({ entry, moment }) => (
              <MomentCard
                key={`${entry.documentKey}-${String(entry.index)}`}
                entry={entry}
                moment={moment}
                checkInsOn={checkInsOn}
              />
            ))}
          </section>
        )}

        <section aria-labelledby="activity" className="flex flex-col gap-3">
          <h2 id="activity" className="type-section-title">
            {copy.activityHeading}
          </h2>
          {activity.length === 0 ? (
            <p className="type-supporting-body text-muted-foreground">
              {copy.activityNone}
            </p>
          ) : (
            <ol className="flex flex-col divide-y divide-border">
              {activity.map((item, at) => (
                <li
                  // The ledger's rows have no id that may reach the page, so position keys them.
                  // oxlint-disable-next-line react/no-array-index-key -- Read once, never reordered.
                  key={at}
                  className="flex flex-col gap-1 py-3"
                >
                  <span className="type-caption text-muted-foreground">
                    {momentIn(item.at, timeZone)}
                  </span>
                  <span className="type-body">{named(item.line)}</span>
                  {item.approval ? (
                    <span className="type-caption text-muted-foreground">
                      {approvalWords(item.approval, timeZone)}
                    </span>
                  ) : undefined}
                </li>
              ))}
            </ol>
          )}
        </section>

        <section aria-labelledby="copy" className="flex flex-col gap-3">
          <h2 id="copy" className="type-section-title">
            {copy.exportHeading}
          </h2>
          <p className="type-supporting-body text-muted-foreground">
            {copy.exportBody}
          </p>
          <form action="/memory/export" method="get">
            <Button type="submit" variant="outline">
              {copy.exportButton}
            </Button>
          </form>
        </section>
      </main>
    </WorldFrame>
  );
}
