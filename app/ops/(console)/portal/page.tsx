import { funnelLines, funnelSteps } from "@core/portal/funnel";
import { db } from "@db";
import { googlePlacesOverview } from "@db/services/operator-console";
import { portalFunnel } from "@db/services/portal-funnel";
import { webPlaces } from "@config/settings";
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
import { Choices } from "../_components/filters";
import { queryCode, sinceFrom } from "../_lib/query";
import { openOperatorView } from "../_lib/view";

const windows = ["24h", "7d", "30d"] as const;
const { googleLifetimePlaces } = webPlaces;

/**
 * The sign-up page's funnel (wave 7 leftover 13), on the same query `pnpm ctl portal funnel`
 * runs: counts of closed names, each step against the one before, and never who.
 */
export default async function OperatorPortalPage({
  searchParams,
}: PageProps<"/ops/portal">) {
  const now = await openOperatorView("portal");
  const params = await searchParams;
  const market = queryCode(params.market);
  const { choice, since } = sinceFrom(params.since, windows, now);
  const [counts, places] = await Promise.all([
    portalFunnel(db, { since, market }),
    googlePlacesOverview(db, new Date(now)),
  ]);
  const steps = funnelSteps(counts);
  // After the steps and the line the caption says: taps by device and proofs by channel.
  const notes = funnelLines(counts)
    .slice(steps.length + 1)
    .filter((line) => !line.startsWith("("));
  return (
    <OperatorFrame
      current="portal"
      note="The sign-up page: viewed, tapped, proved from their own chat, and let in."
      title="Sign-up"
    >
      <Choices
        label="Since"
        options={windows.map((option) => ({
          label: option,
          href: `/ops/portal?since=${option}${market ? `&market=${market}` : ""}`,
          current: option === choice,
        }))}
      />
      <Table>
        <TableCaption>
          {market ? `Proofs in market ${market}, ` : ""}since{" "}
          {since.toISOString().slice(0, 16).replace("T", " ")} UTC. Turned away
          at the page: {counts.refused}. Ran out before a message:{" "}
          {counts.expired}.
          {counts.estimated
            ? " An estimate: some counts may be from hourly rollups, and this count reads nothing older than 35 days."
            : ""}
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Step</TableHead>
            <TableHead scope="col">Count</TableHead>
            <TableHead scope="col">Of the step before</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {steps.map((step) => (
            <TableRow key={step.step}>
              <TableCell>{step.step}</TableCell>
              <TableCell>{step.count}</TableCell>
              <TableCell>
                {step.ofPrevious === undefined
                  ? ""
                  : `${String(step.ofPrevious)}%`}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {notes.length > 0 ? (
        <ul className="type-caption text-muted-foreground">
          {notes.map((line) => (
            <li key={line.slice(0, 24)}>{line}</li>
          ))}
        </ul>
      ) : null}
      {/* Google's 100 lifetime places while the app is unverified (WD8, WD17), and the
          founders' invite links that fill them (WD6). */}
      <section aria-labelledby="google-places" className="flex flex-col gap-2">
        <h2 className="type-section-title" id="google-places">
          Google&apos;s places
        </h2>
        <p className="type-supporting-body">
          {places.googleAccountsNow} Google accounts connected now, each counted
          once however many people or names hold it: at least{" "}
          {places.googleAccountsNow} of Google&apos;s {googleLifetimePlaces}{" "}
          places are used.
        </p>
        <p className="type-supporting-body">
          {places.googleConnections} Google connections finished on this server,
          from the ledger, which keeps them 24 months, disconnected and erased
          ones too; a reconnect counts again.
          {places.connectionsUnnamed > 0
            ? ` ${String(places.connectionsUnnamed)} earlier connections, of any service, were kept before the ledger named it.`
            : ""}{" "}
          Google&apos;s own count also takes in sign-ins never finished and our
          other servers, which share the app, so it is the one that holds.
        </p>
        <p className="type-supporting-body text-muted-foreground">
          Friends placed through invite links: {places.friendsIn} in,{" "}
          {places.friendsWaiting} given a place not spent yet. Each one who
          connects Google takes a place.
        </p>
      </section>
    </OperatorFrame>
  );
}
