import { chatFeedback } from "@config/settings";
import { feedbackAreas } from "@core/feedback/scrub";
import { db } from "@db";
import { feedbackPerDay, listFeedback } from "@db/services/feedback-read";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@web/components/ui/table";
import { OperatorFrame } from "../_components/frame";
import { NothingHere, ShownCode } from "../_components/cells";
import { Choices } from "../_components/filters";
import { queryText } from "../_lib/query";
import { openOperatorView } from "../_lib/view";

const dayMs = 24 * 60 * 60 * 1000;
/** The days counted above the notes. */
const countedDays = 14;

/**
 * Feedback from the chat (FBK12): the notes people said yes to sending our team, newest first, with
 * what each is about and where it came from as codes, and how many came in each day. Read only, and
 * read daily. A note holds no account, chat or subject, and keeps only the day it came in, never
 * the time (FBK18), so nothing here says who sent it.
 */
export default async function OperatorFeedbackPage({
  searchParams,
}: PageProps<"/ops/feedback">) {
  const now = await openOperatorView("feedback");
  const params = await searchParams;
  const given = queryText(params.area);
  const area = feedbackAreas.find((option) => option === given);
  const [rows, days] = await Promise.all([
    listFeedback(db, { area, limit: chatFeedback.pageRows }),
    feedbackPerDay(db, { since: new Date(now - countedDays * dayMs), area }),
  ]);
  const perDay = [...new Set(days.map((row) => row.day))].map((day) => ({
    day,
    areas: days.filter((row) => row.day === day),
  }));
  return (
    <OperatorFrame
      current="feedback"
      note={`What people asked us to read, in the words they approved. ${String(rows.length)} shown, newest first; each goes ${String(chatFeedback.keptDays)} days after it came in. No note says who sent it.`}
      title="Feedback from the chat"
    >
      <Choices
        label="Area"
        options={[
          { label: "all", href: "/ops/feedback", current: area === undefined },
          ...feedbackAreas.map((option) => ({
            label: option,
            href: `/ops/feedback?area=${option}`,
            current: area === option,
          })),
        ]}
      />
      <Table>
        <TableCaption>
          Notes per day over the last {countedDays} days, by area.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Day (UTC)</TableHead>
            <TableHead scope="col">Notes</TableHead>
            <TableHead scope="col">By area</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {perDay.length === 0 ? (
            <NothingHere columns={3}>No notes in these days.</NothingHere>
          ) : null}
          {perDay.map(({ day, areas }) => (
            <TableRow key={day}>
              <TableCell>
                <ShownCode value={day} />
              </TableCell>
              <TableCell>
                {areas.reduce((sum, row) => sum + row.count, 0)}
              </TableCell>
              <TableCell className="whitespace-normal">
                {areas.map((row, index) => (
                  // An area is one of a closed list the database holds it to.
                  <span key={row.area}>
                    {index > 0 ? ", " : null}
                    <ShownCode value={row.area} /> {row.count}
                  </span>
                ))}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Table>
        <TableCaption>
          The newest {chatFeedback.pageRows} notes at most
          {area === undefined ? "" : ` about ${area}`}.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Day it came in (UTC)</TableHead>
            <TableHead scope="col">Area</TableHead>
            <TableHead scope="col">The note</TableHead>
            <TableHead scope="col">Market</TableHead>
            <TableHead scope="col">Channel</TableHead>
            <TableHead scope="col">Release</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <NothingHere columns={6}>No notes yet.</NothingHere>
          ) : null}
          {rows.map((row) => (
            // A note's id is the database's own uuid, never anyone's words.
            <TableRow key={row.id}>
              <TableCell>
                {/* Its day, all a note keeps of when (FBK18): never a time to join on. */}
                <time
                  className="whitespace-nowrap"
                  dateTime={row.createdAt.toISOString().slice(0, 10)}
                >
                  {row.createdAt.toISOString().slice(0, 10)}
                </time>
              </TableCell>
              <TableCell>
                <ShownCode value={row.area} />
              </TableCell>
              <TableCell className="min-w-72 whitespace-pre-wrap">
                {row.words}
              </TableCell>
              <TableCell>
                <ShownCode value={row.market} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.channel} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.release} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
