import Link from "next/link";
import { readRunningPlane } from "@app/_lib/running-plane";
import { rolloutLines } from "@core/compliance/report";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@web/components/ui/table";
import { OperatorFrame } from "../../_components/frame";
import { StatusBadge } from "../../_components/cells";
import { Choices } from "../../_components/filters";
import { queryText } from "../../_lib/query";
import { PlaneWarnings } from "../../_components/plane-warnings";
import { openOperatorView } from "../../_lib/view";

/** Every market by wave, and what stands between each and its next status. */
export default async function OperatorMarketsPage({
  searchParams,
}: PageProps<"/ops/markets">) {
  const now = await openOperatorView("markets");
  const world = await readRunningPlane(now);
  const showAll = queryText((await searchParams).show) === "all";
  const lines = rolloutLines(world).filter(
    (line) => showAll || line.wave !== null
  );
  return (
    <OperatorFrame
      current="markets"
      note="As the gate reads them today. These are research readings for counsel, not legal advice, and nothing here says a law is met."
      title="Markets"
    >
      <PlaneWarnings world={world} />
      <Choices
        label="Show"
        options={[
          { label: "Planned", href: "/ops/markets", current: !showAll },
          { label: "All", href: "/ops/markets?show=all", current: showAll },
        ]}
      />
      <Table>
        <TableCaption>
          {lines.length} markets. Stands at is what the gate goes by, whatever
          it is set to.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Market</TableHead>
            <TableHead scope="col">Set to</TableHead>
            <TableHead scope="col">Stands at</TableHead>
            <TableHead scope="col">Wave</TableHead>
            <TableHead scope="col">Next</TableHead>
            <TableHead scope="col">What blocks the next status</TableHead>
            <TableHead scope="col">Unmet in force</TableHead>
            <TableHead scope="col">Due within 30 days</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map((line) => (
            <TableRow key={line.market}>
              <TableCell>
                <Link
                  className="underline underline-offset-3"
                  href={`/ops/markets/${encodeURIComponent(line.market)}`}
                  prefetch={false}
                >
                  {line.market}
                </Link>
              </TableCell>
              <TableCell>
                <StatusBadge status={line.status} />
              </TableCell>
              <TableCell>
                <StatusBadge status={line.standing} />
              </TableCell>
              <TableCell>{line.wave ?? "-"}</TableCell>
              <TableCell>{line.next ?? "-"}</TableCell>
              <TableCell className="min-w-72 whitespace-normal">
                {line.next === null
                  ? "Nothing is planned past this."
                  : line.standingBetween.length === 0
                    ? "Nothing."
                    : line.standingBetween.join("; ")}
              </TableCell>
              <TableCell>{line.unmetInForce}</TableCell>
              <TableCell>{line.unmetDueSoon}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
