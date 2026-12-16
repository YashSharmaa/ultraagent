import { notFound } from "next/navigation";
import { readRunningPlane } from "@app/_lib/running-plane";
import { regimeTable } from "@config/regimes";
import {
  ceilingOf,
  marketBlockers,
  marketStanding,
} from "@core/compliance/ladder";
import { obligationLines } from "@core/compliance/report";
import { ownEntry } from "@core/control-plane/decide";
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
import { OperatorFrame } from "../../_components/frame";
import { StatusBadge } from "../../_components/cells";
import { PlaneWarnings } from "../../_components/plane-warnings";
import { openOperatorView } from "../../_lib/view";

const standingWords = {
  blocks_beta_and_live: {
    label: "Blocks beta and live",
    variant: "destructive",
  },
  blocks_live: { label: "Blocks live", variant: "warning" },
  blocks_nothing_yet: { label: "Later", variant: "secondary" },
  open_not_blocking: { label: "Open, not blocking", variant: "outline" },
  proposed: { label: "Proposed", variant: "outline" },
  met: { label: "Met", variant: "success" },
} as const;

const worstFirst = Object.keys(standingWords);

/** Every obligation of one market, and what it does today, as `pnpm ctl compliance` shows it. */
export default async function OperatorMarketPage({
  params,
}: PageProps<"/ops/markets/[id]">) {
  const now = await openOperatorView("market");
  const { id } = await params;
  const world = await readRunningPlane(now);
  const market = ownEntry(world.plane.markets, id);
  if (!market) notFound();
  const standing = marketStanding(world, id);
  const blockers = marketBlockers(world, id);
  const lines = obligationLines(world, regimeTable, market).toSorted(
    (left, right) =>
      worstFirst.indexOf(left.standing) - worstFirst.indexOf(right.standing)
  );
  return (
    <OperatorFrame
      current="markets"
      note="Research readings for counsel, not legal advice. Nothing here says a law is met: it says a named control exists, a page is published or a person signed off."
      title={`Market ${id}`}
    >
      <PlaneWarnings world={world} />
      <dl className="type-supporting-body grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
        <dt className="text-muted-foreground">Set to</dt>
        <dd>
          <StatusBadge status={market.status} />
        </dd>
        <dt className="text-muted-foreground">Stands at</dt>
        <dd>
          <StatusBadge status={standing.status} />
          {standing.heldBecause ? ` because ${standing.heldBecause}` : ""}
        </dd>
        <dt className="text-muted-foreground">The most it can be today</dt>
        <dd>{ceilingOf(blockers)}</dd>
        <dt className="text-muted-foreground">Review by</dt>
        <dd>{market.reviewBy ?? "No date"}</dd>
        <dt className="text-muted-foreground">Countries</dt>
        <dd>{market.countries.join(", ") || "None"}</dd>
        <dt className="text-muted-foreground">Holds</dt>
        <dd>
          {market.holds.length === 0
            ? "None"
            : market.holds.map((hold) => hold.reason).join(" ")}
        </dd>
      </dl>
      <Table>
        <TableCaption>
          {lines.length} obligations across {market.regimes.length} regimes.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Standing</TableHead>
            <TableHead scope="col">Obligation</TableHead>
            <TableHead scope="col">Requirement</TableHead>
            <TableHead scope="col">Evidence</TableHead>
            <TableHead scope="col">In force from</TableHead>
            <TableHead scope="col">Source</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map((line) => {
            const words = standingWords[line.standing];
            return (
              <TableRow key={line.key}>
                <TableCell>
                  <Badge variant={words.variant}>{words.label}</Badge>
                </TableCell>
                <TableCell variant="code">{line.key}</TableCell>
                <TableCell className="min-w-72 whitespace-normal">
                  {line.requirement}
                </TableCell>
                <TableCell className="min-w-56 whitespace-normal">
                  {line.evidence}
                </TableCell>
                <TableCell>{line.inForceFrom ?? "In force"}</TableCell>
                <TableCell>
                  {line.source.startsWith("https://") ? (
                    <a
                      className="underline underline-offset-3"
                      href={line.source}
                      rel="noreferrer"
                    >
                      Read it
                    </a>
                  ) : (
                    line.source
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
