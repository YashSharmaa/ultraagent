import Link from "next/link";
import { db } from "@db";
import { promptSetUse } from "@db/services/registry-read";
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
import { NothingHere, ShownCode } from "../../_components/cells";
import { openOperatorView } from "../../_lib/view";
import { fewestToCompare, readRunningRegistry } from "../_lib/running";

const weekMs = 7 * 24 * 60 * 60 * 1000;

/** What serves where, as one line of codes: the seed, a version per scope, or a kill. */
function servingOf(
  snapshot: Awaited<ReturnType<typeof readRunningRegistry>>,
  id: string
) {
  if (snapshot.killedByEnv(id)) return ["env:killed"];
  const rows = snapshot.rows.active.filter((row) => row.artifactId === id);
  if (rows.length === 0) return ["all:seed"];
  return rows
    .toSorted((left, right) => left.scope.localeCompare(right.scope))
    .map((row) => {
      if (row.killed) return `${row.scope}:killed`;
      if (row.version === undefined) return `${row.scope}:seed`;
      return snapshot.servable(id, row.version)
        ? `${row.scope}:v${String(row.version)}`
        : `${row.scope}:v${String(row.version)}:refused`;
    });
}

/**
 * Every artifact of the prompt registry, what serves where, and the calls, tokens and cost of each
 * version set in the last 7 days (design 6, 7). This page only reads: a change is made on an
 * artifact's own page by a founder signed in with a code sent to their own chat (the registry
 * design's D1, step 2; decision PRG117), or with `pnpm ctl prompt`.
 */
export default async function OperatorPromptsPage() {
  const now = await openOperatorView("prompts");
  const snapshot = await readRunningRegistry();
  const use = await promptSetUse(db, new Date(now - weekMs));
  return (
    <OperatorFrame
      current="prompts"
      note="The prompt and tool registry: every artifact's class, its deployed seed and what serves where. A founder makes a change on an artifact's own page, after a code sent to their own chat, or with pnpm ctl prompt."
      title="Prompts"
    >
      <Table>
        <TableCaption>
          Each artifact, newest state first read for this page.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Artifact</TableHead>
            <TableHead scope="col">Kind</TableHead>
            <TableHead scope="col">Class</TableHead>
            <TableHead scope="col">Seed</TableHead>
            <TableHead scope="col">Serving</TableHead>
            <TableHead scope="col">Versions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {snapshot.seeds.length === 0 ? (
            <NothingHere columns={6}>No seeds are deployed.</NothingHere>
          ) : null}
          {snapshot.seeds.map((seed) => (
            <TableRow key={seed.id}>
              <TableCell>
                <Link
                  className="type-compact-code underline underline-offset-3"
                  href={`/ops/prompts/${seed.id}`}
                  prefetch={false}
                >
                  {seed.id}
                </Link>
              </TableCell>
              <TableCell>{seed.kind}</TableCell>
              <TableCell>{seed.class}</TableCell>
              <TableCell>
                <span className="type-compact-code">
                  v{seed.version} {seed.digest}
                </span>
              </TableCell>
              <TableCell>
                {servingOf(snapshot, seed.id).map((line) => (
                  <div key={line}>
                    <ShownCode value={line} />
                  </div>
                ))}
              </TableCell>
              <TableCell>{snapshot.versionsOf(seed.id).length}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Table>
        <TableCaption>
          Calls by version set in the last 7 days, from the cost ledger: the
          founders&rsquo; own and synthetic calls only, so no figure here is
          about a tester or the public. Under {fewestToCompare} calls a set is
          too few to compare.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Set</TableHead>
            <TableHead scope="col">Versions</TableHead>
            <TableHead scope="col">Calls</TableHead>
            <TableHead scope="col">Cost per call</TableHead>
            <TableHead scope="col">Cached share</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {use.length === 0 ? (
            <NothingHere columns={5}>
              No call carried a set this week.
            </NothingHere>
          ) : null}
          {use.map((row, index) => {
            const few = row.calls < fewestToCompare;
            return (
              <TableRow key={`set-${String(index)}`}>
                <TableCell>
                  <ShownCode value={row.set} />
                </TableCell>
                <TableCell>
                  {row.members.map((member, at) => (
                    <div key={`member-${String(at)}`}>
                      <ShownCode value={member} />
                    </div>
                  ))}
                </TableCell>
                <TableCell>{row.calls}</TableCell>
                <TableCell>
                  {few || row.costMicros === undefined
                    ? "too few to compare"
                    : `$${(row.costMicros / row.calls / 1_000_000).toFixed(6)}`}
                </TableCell>
                <TableCell>
                  {few ||
                  row.inputTokens === undefined ||
                  row.inputTokens === 0 ||
                  row.cachedTokens === undefined
                    ? "too few to compare"
                    : `${String(Math.round((row.cachedTokens / row.inputTokens) * 100))}%`}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <div className="space-y-1">
        <h2 className="type-section-title">Commands</h2>
        <pre className="type-compact-code overflow-x-auto rounded-lg bg-muted p-3">
          {[
            "pnpm ctl prompt list",
            "pnpm ctl prompt show <id>",
            'pnpm ctl prompt propose <id> --file <md> --reason "..."',
            'pnpm ctl prompt approve <id>@<v> --reason "..." [--solo]',
            'pnpm ctl prompt activate <id>@<v> [--population founder] --reason "..."',
            'pnpm ctl prompt rollback <id> --reason "..."',
            'pnpm ctl prompt kill <id> --reason "..."',
          ].join("\n")}
        </pre>
      </div>
    </OperatorFrame>
  );
}
