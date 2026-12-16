import { notFound } from "next/navigation";
import { lineDiff } from "@core/control-plane/registry/diff";
import {
  artifactDigest,
  servingStateOf,
} from "@core/control-plane/registry/digest";
import { heldTextsOf } from "@core/control-plane/registry/sentences";
import type { DiffLine } from "@core/control-plane/registry/diff";
import { artifactIdPattern } from "@core/control-plane/registry/types";
import type { ArtifactWords } from "@core/control-plane/registry/types";
import { promptSeedFiles } from "@config/prompts/manifest";
import { promptSeeds } from "@config/prompts/seeds";
import { db } from "@db";
import { listPromptAudit, servingChangesOf } from "@db/services/registry-read";
import { founderSignInStates } from "@shared/identity/founder-access";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@web/components/ui/table";
import { cn } from "@web/components/class-names";
import { OperatorFrame } from "../../_components/frame";
import { Instant, NothingHere, ShownCode } from "../../_components/cells";
import { openOperatorView } from "../../_lib/view";
import { readConsoleFounder } from "../../_lib/founder";
import { openNotice } from "../../_lib/notice";
import { readRunningRegistry } from "../_lib/running";
import { Changes } from "./_components/changes";

/** One value of the address's query, or nothing where it is missing or repeated. */
const one = (value: string | string[] | undefined) =>
  Array.isArray(value) ? undefined : value;

/** Every text of an artifact, one block, so a diff shows a question's yes and no lines too. */
function textOf(words: ArtifactWords) {
  const { question } = words;
  const lines = [words.body];
  if (question?.kind === "predicate") {
    if (question.whenTrue) lines.push(`when true: ${question.whenTrue}`);
    if (question.whenFalse) lines.push(`when false: ${question.whenFalse}`);
  } else if (question?.kind === "choice") {
    for (const option of question.options) {
      lines.push(`${option.value}: ${option.description ?? ""}`);
    }
  } else if (question?.kind === "score") {
    for (const level of question.levels) lines.push(`level: ${level}`);
  }
  return lines.join("\n");
}

function Diff({ lines }: { readonly lines: readonly DiffLine[] }) {
  return (
    <pre className="type-compact-code overflow-x-auto rounded-lg bg-muted p-3 whitespace-pre-wrap">
      {lines.map((line, index) => (
        <div
          className={cn(
            line.op === "in" && "text-success",
            line.op === "out" && "text-destructive",
            line.promise && "font-semibold"
          )}
          key={`line-${String(index)}`}
        >
          {line.op === "in" ? "+ " : line.op === "out" ? "- " : "  "}
          {line.promise ? "[promise] " : ""}
          {line.line}
        </div>
      ))}
    </pre>
  );
}

/**
 * One artifact: its seed and promise lines, every version on record with a diff against the seed,
 * who approved it and whether it may serve, what serves where, and its audit (design 6). Words are
 * shown only where they match the digest they were proposed under, which the database holds to a
 * code; anything else is shown as refused, and a column with no check goes through `ShownCode`.
 * Below them, its changes (the registry design's D1, step 2; decisions PRG117 to PRG121): a
 * founder's sign-in by a code sent to their own chat, then propose, approve, activate and roll back,
 * each a form posted to `/ops/prompts/change/<id>`; and the commands, which do the same.
 */
export default async function OperatorPromptPage({
  params,
  searchParams,
}: PageProps<"/ops/prompts/[...id]">) {
  const { id: parts } = await params;
  const id = parts.join("/");
  // An address that names no artifact is no page, and leaves no row on the ledger.
  if (
    !artifactIdPattern.test(id) ||
    !promptSeeds.some((seed) => seed.id === id)
  ) {
    notFound();
  }
  const now = await openOperatorView("prompt");
  // The changes on record first, then the rows the forms are drawn from. A change between the two
  // reads leaves the count behind the rows, so the label matches nothing and the form is refused;
  // the other way round, rows read before a kill lifted and made again would carry the count read
  // after it, and match (PRG127).
  const changes = await servingChangesOf(db, id);
  const snapshot = await readRunningRegistry();
  const seed = snapshot.seed(id);
  if (!seed) notFound();
  const audit = await listPromptAudit(db, id);
  const versions = snapshot.versionsOf(id);
  const serving = snapshot.view().artifact(id);
  const access = await readConsoleFounder(now);
  const query = await searchParams;
  const left = Number(one(query.left));
  const state = founderSignInStates.find(
    (candidate) => candidate === one(query.founder)
  );
  return (
    <OperatorFrame
      current="prompts"
      note={`${seed.kind}, class ${seed.class}, owner ${seed.owner.person} (${seed.owner.code}). Everywhere it serves v${String(serving.version)}, ${serving.status}.`}
      title={id}
    >
      <div className="space-y-1">
        <h2 className="type-section-title">
          Seed v{seed.version}{" "}
          <span className="type-compact-code">{seed.digest}</span>
        </h2>
        <Diff lines={lineDiff(textOf(seed), textOf(seed), heldTextsOf(seed))} />
        {heldTextsOf(seed).length === 0 ? (
          <p className="type-supporting-body text-muted-foreground">
            No promise lines.
          </p>
        ) : null}
      </div>
      {versions.map((version) => {
        const intact = artifactDigest(version) === version.digest;
        const approvals = snapshot.rows.approvals.filter(
          (approval) =>
            approval.artifactId === id && approval.version === version.version
        );
        return (
          <div className="space-y-1" key={`v-${String(version.version)}`}>
            <h2 className="type-section-title">
              Version {version.version} <ShownCode value={version.digest} />
            </h2>
            <p className="type-supporting-body">
              Proposed by <ShownCode value={version.proposedBy} />, approved by{" "}
              {approvals.length === 0
                ? "nobody"
                : approvals.map((approval, index) => (
                    <span key={`approval-${String(index)}`}>
                      <ShownCode value={approval.approvedBy} />
                      {approval.solo ? " (alone) " : " "}
                    </span>
                  ))}
              .{" "}
              {snapshot.servable(id, version.version)
                ? "May serve."
                : "May not serve."}
            </p>
            {intact ? (
              <Diff
                lines={lineDiff(
                  textOf(seed),
                  textOf(version),
                  heldTextsOf(seed)
                )}
              />
            ) : (
              <p className="type-supporting-body text-muted-foreground">
                Its words do not match its digest, so they are not shown, and it
                cannot serve.
              </p>
            )}
          </div>
        );
      })}
      <Table>
        <TableCaption>
          What serves where, and every change on record.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">At</TableHead>
            <TableHead scope="col">Who</TableHead>
            <TableHead scope="col">What</TableHead>
            <TableHead scope="col">Version</TableHead>
            <TableHead scope="col">Scope</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {audit.length === 0 ? (
            <NothingHere columns={5}>
              Nothing has changed since the deploy.
            </NothingHere>
          ) : null}
          {audit.map((row) => (
            <TableRow key={row.id}>
              <TableCell>
                <Instant at={row.createdAt} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.actor} />
              </TableCell>
              <TableCell>{row.action}</TableCell>
              <TableCell>{row.version ?? "-"}</TableCell>
              <TableCell>
                <ShownCode value={row.scope} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {access === undefined ? null : (
        <Changes
          access={access}
          approvalsOf={(version) =>
            snapshot.rows.approvals.filter(
              (approval) =>
                approval.artifactId === id && approval.version === version
            )
          }
          id={id}
          left={Number.isInteger(left) && left > 0 ? left : undefined}
          notice={openNotice(one(query.notice), {
            sitting: access.sitting.id,
            artifact: id,
            now,
          })}
          seed={seed}
          seedText={
            promptSeedFiles.find((file) => file.path === `${id}.md`)?.text
          }
          seen={servingStateOf(snapshot.rows.active, id, changes)}
          servable={(version) => snapshot.servable(id, version)}
          state={state}
          versions={versions}
        />
      )}
      <div className="space-y-1">
        <h2 className="type-section-title">Commands</h2>
        <pre className="type-compact-code overflow-x-auto rounded-lg bg-muted p-3">
          {[
            `pnpm ctl prompt show ${id}`,
            `pnpm ctl prompt diff ${id} seed newest`,
            `pnpm ctl prompt propose ${id} --file <md> --reason "..."`,
            `pnpm ctl prompt approve ${id}@<v> --reason "..."`,
            `pnpm ctl prompt activate ${id}@<v> --population founder --reason "..."`,
            `pnpm ctl prompt rollback ${id} --reason "..."`,
            `pnpm ctl prompt kill ${id} --reason "..."`,
          ].join("\n")}
        </pre>
      </div>
    </OperatorFrame>
  );
}
