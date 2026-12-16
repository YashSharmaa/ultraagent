import Link from "next/link";
import { readRunningPlane } from "@app/_lib/running-plane";
import { rolloutLines } from "@core/compliance/report";
import { ownEntry } from "@core/control-plane/decide";
import { db } from "@db";
import { consoleOverview } from "@db/services/operator-console";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@web/components/ui/card";
import { OperatorFrame } from "./_components/frame";
import { Instant } from "./_components/cells";
import { PlaneWarnings } from "./_components/plane-warnings";
import { openOperatorView } from "./_lib/view";

const dayMs = 24 * 60 * 60 * 1000;

export default async function OperatorOverviewPage() {
  const now = await openOperatorView("overview");
  const [world, overview] = await Promise.all([
    readRunningPlane(now),
    consoleOverview(db, new Date(now - dayMs)),
  ]);
  // A development market is live by its own file, and production lets nobody reach it.
  const lines = rolloutLines(world).filter(
    ({ market }) => !ownEntry(world.plane.markets, market)?.devOnly
  );
  const standing = (...statuses: readonly string[]) =>
    lines.filter((line) => statuses.includes(line.standing)).length;
  const held = lines.filter((line) => line.standing !== line.status).length;
  // Every error the newest verify named (decision OPH3), and the copies outside (OPH4).
  const verifyErrors = overview.lastVerify?.failed
    ? [
        ...overview.lastVerify.errors,
        ...(overview.lastVerify.more ? ["more in pnpm ctl audit verify"] : []),
      ].join(", ")
    : "";
  const { unsent, lastSent, sentLate } = overview.anchors;
  const tiles = [
    {
      title: "Markets serving anyone",
      value: standing("live", "beta", "internal"),
      detail: `${String(standing("live"))} live, ${String(standing("beta"))} beta, ${String(standing("internal"))} internal. ${String(held)} set above what they are allowed.`,
      href: "/ops/markets",
    },
    {
      title: "Open incidents",
      value: overview.openIncidents,
      detail: "With a clock for each regime they reach.",
      href: "/ops/incidents",
    },
    {
      title: "Open rights requests",
      value: overview.openRights,
      detail: "With what each one has left.",
      href: "/ops/rights",
    },
    {
      title: "Decisions in 24 hours",
      value: overview.recentDecisions,
      detail: "Each deny, approval asked for, exception used and failure.",
      href: "/ops/decisions",
    },
  ];
  return (
    <OperatorFrame current="overview" title="Overview">
      <PlaneWarnings world={world} />
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map(({ title, value, detail, href }) => (
          <li key={title}>
            <Card size="sm">
              <CardHeader>
                <CardDescription>
                  <Link
                    className="underline underline-offset-3"
                    href={href}
                    prefetch={false}
                  >
                    {title}
                  </Link>
                </CardDescription>
                <CardTitle className="type-banner-metric">{value}</CardTitle>
              </CardHeader>
              <CardContent className="type-caption text-muted-foreground">
                {detail}
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      <section className="space-y-1">
        <h2 className="type-section-title">The ledger</h2>
        <p className="type-supporting-body">
          Last verify:{" "}
          {overview.lastVerify ? (
            <>
              {overview.lastVerify.failed ? "failed" : "passed"} at{" "}
              <Instant at={overview.lastVerify.at} />
              {verifyErrors ? `, on ${verifyErrors}` : ""}
            </>
          ) : (
            "none on record"
          )}
          . Last checkpoint:{" "}
          {overview.lastCheckpoint ? (
            <Instant at={overview.lastCheckpoint.at} />
          ) : (
            "none on record"
          )}
          .
        </p>
        {unsent ? (
          <p className="type-supporting-body text-destructive">
            No copy outside the database:{" "}
            {unsent.count === 1
              ? `checkpoint ${String(unsent.fromSeq)} has none`
              : `checkpoints ${String(unsent.fromSeq)} to ${String(unsent.toSeq)} (${String(unsent.count)}) have none`}
            , since <Instant at={unsent.since} />.{" "}
            {lastSent ? (
              <>
                The last copy sent was checkpoint {String(lastSent.seq)}, to{" "}
                {lastSent.adapter}, at <Instant at={lastSent.sentAt} />.
              </>
            ) : (
              "No checkpoint has ever had one."
            )}{" "}
            Until one is sent, nothing outside the database can show that the
            ledger was not rewritten since.
          </p>
        ) : null}
        {lastSent?.onServerOnly ? (
          // A note, not an error (decision OPH29): verify passes on these copies, and they are
          // still no proof against the server itself.
          <p className="type-supporting-body text-muted-foreground">
            Checkpoint copies are kept on this server, outside the database; no
            copy off the server. They show a change to or a loss of the ledger
            inside the database, not the loss of this server or a change by
            someone with root on it.
          </p>
        ) : null}
        {sentLate ? (
          <p className="type-supporting-body text-muted-foreground">
            Sent late:{" "}
            {sentLate.count === 1
              ? `checkpoint ${String(sentLate.fromSeq)}'s copy`
              : `the copies of ${String(sentLate.count)} checkpoints between ${String(sentLate.fromSeq)} and ${String(sentLate.toSeq)}`}{" "}
            went more than an hour after{" "}
            {sentLate.count === 1 ? "it was" : "each was"} signed, so{" "}
            {sentLate.count === 1 ? "it shows" : "they show"} the ledger
            unchanged only from when{" "}
            {sentLate.count === 1 ? "it was" : "each was"} sent.
          </p>
        ) : null}
        <p className="type-caption text-muted-foreground">
          This console reads. Anything that changes something goes through{" "}
          <code className="type-compact-code">pnpm ctl</code>.
        </p>
      </section>
    </OperatorFrame>
  );
}
