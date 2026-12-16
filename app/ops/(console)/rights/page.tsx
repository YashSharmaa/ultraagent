import { db } from "@db";
import {
  consoleRowLimit,
  listRightsRequests,
} from "@db/services/operator-console";
import { Badge } from "@web/components/ui/badge";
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
import {
  Instant,
  NothingHere,
  ShownCode,
  timeLeft,
} from "../_components/cells";
import { openOperatorView } from "../_lib/view";

/**
 * Rights requests and how long each has. The deadline on a row came from the seeds of its
 * market's regimes when it opened, and our own target stands beside it. There is nobody on this
 * page: no hash, no account and no conversation is read, and it holds nothing anyone wrote.
 */
export default async function OperatorRightsPage() {
  const now = await openOperatorView("rights");
  const rows = await listRightsRequests(db);
  const open = rows.filter((row) => row.closedAt === null);
  const overdue = open.filter(
    (row) => (row.dueAt?.getTime() ?? Number.POSITIVE_INFINITY) < now
  );
  return (
    <OperatorFrame
      current="rights"
      note={`${String(open.length)} open, ${String(overdue.length)} past the law's deadline. Chat answers most of these in moments, so an open one is usually one that went wrong. Deadlines are research readings for counsel.`}
      title="Rights requests"
    >
      <Table>
        <TableCaption>
          What is open first, soonest due first. The newest {consoleRowLimit} at
          most.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Kind</TableHead>
            <TableHead scope="col">Status</TableHead>
            <TableHead scope="col">Market</TableHead>
            <TableHead scope="col">Channel</TableHead>
            <TableHead scope="col">Opened</TableHead>
            <TableHead scope="col">The law&apos;s deadline</TableHead>
            <TableHead scope="col">Left</TableHead>
            <TableHead scope="col">Our target</TableHead>
            <TableHead scope="col">Closed</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <NothingHere columns={9}>No requests on record.</NothingHere>
          ) : null}
          {rows.map((row) => {
            const late =
              row.closedAt === null &&
              row.dueAt !== null &&
              row.dueAt.getTime() < now;
            return (
              <TableRow key={row.id}>
                <TableCell>{row.kind}</TableCell>
                <TableCell>
                  <Badge variant={row.closedAt ? "outline" : "secondary"}>
                    {row.status}
                  </Badge>{" "}
                  <ShownCode value={row.outcome} />
                </TableCell>
                <TableCell>
                  <ShownCode value={row.market} />
                </TableCell>
                <TableCell>
                  <ShownCode value={row.channel} />
                </TableCell>
                <TableCell>
                  <Instant at={row.openedAt} />
                </TableCell>
                <TableCell className="min-w-56 whitespace-normal">
                  {row.dueAt ? (
                    <>
                      <Instant at={row.dueAt} />
                      <br />
                    </>
                  ) : null}
                  <span className="text-muted-foreground">{row.dueWords}</span>
                  {row.dueSource ? (
                    <>
                      <br />
                      <ShownCode value={row.dueSource} />
                    </>
                  ) : null}
                </TableCell>
                <TableCell>
                  {row.closedAt === null && row.dueAt ? (
                    <Badge variant={late ? "destructive" : "secondary"}>
                      {timeLeft(row.dueAt.getTime(), now)}
                    </Badge>
                  ) : (
                    "-"
                  )}
                </TableCell>
                <TableCell>
                  {row.closedAt === null ? (
                    <>
                      <Instant at={row.targetAt} />
                      <br />
                      <span className="text-muted-foreground">
                        {timeLeft(row.targetAt.getTime(), now)}
                      </span>
                    </>
                  ) : (
                    "-"
                  )}
                </TableCell>
                <TableCell>
                  {row.closedAt ? <Instant at={row.closedAt} /> : "-"}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
