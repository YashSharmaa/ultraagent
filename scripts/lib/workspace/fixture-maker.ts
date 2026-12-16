/**
 * The workspace jobs' fixture maker, a script kept outside the repository (the lane names it),
 * run in a child process from the tree the lane runs in: that tree's `tsx`, its working folder, the tree whose schema the maker parses each key
 * with (`WORKSPACE_TREE`), and that tree's packages.
 *
 * Node finds a package from the importing file's own folder, never the working one, so the maker's
 * `sharp`, `pdfkit`, `docx` and `fflate` came from whatever the `node_modules` beside it linked
 * to: a checkout since removed, so v0.33.20's gate 3 stopped before a single job (B4X11,
 * SXR3I-88). The child preloads `tree-packages.ts`, which finds the maker's
 * packages in the tree, whatever sits beside it.
 */
import { spawnSync } from "node:child_process";
import type { StdioOptions } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fixtureManifestSchema } from "./jobs.ts";
import type { FixtureManifest, WorkspaceJobId } from "./jobs.ts";

/** Runs the maker into `out`, as `scripts/e2e-workspace.ts` does when the fixtures are not there. */
export function runFixtureMaker(input: {
  /** The tree the lane runs from. */
  readonly tree: string;
  readonly maker: string;
  readonly out: string;
  /** The caller's environment, of which the child gets its tools, home and temp folder, no keys. */
  readonly environment: NodeJS.ProcessEnv;
  /** The lane passes the maker's output through; a test reads it. */
  readonly stdio?: StdioOptions;
}) {
  return spawnSync(
    join(input.tree, "node_modules", ".bin", "tsx"),
    [
      "--import",
      join(input.tree, "scripts", "lib", "workspace", "tree-packages.ts"),
      input.maker,
      "--out",
      input.out,
    ],
    {
      cwd: input.tree,
      encoding: "utf8",
      env: {
        PATH: input.environment.PATH,
        HOME: input.environment.HOME,
        TMPDIR: input.environment.TMPDIR,
        NODE_ENV: "development",
        WORKSPACE_TREE: input.tree,
      },
      stdio: input.stdio ?? ["ignore", "inherit", "inherit"],
    }
  );
}

/** Each file the manifest lists for these jobs that `folder` lacks, or holds at another size. */
function filesGone(
  folder: string,
  manifest: FixtureManifest,
  jobs: readonly WorkspaceJobId[]
) {
  return jobs.flatMap((job) => {
    const entry = manifest.jobs[job];
    if (entry === undefined) return [];
    return [...entry.files, ...entry.serves, ...entry.reference]
      .map((file) => ({ file, at: join(folder, job, file.path) }))
      .filter(
        ({ file, at }) => !existsSync(at) || statSync(at).size !== file.bytes
      )
      .map(({ file }) => `${job}/${file.path}`);
  });
}

/**
 * The fixtures in `folder` for these jobs, made there first when its manifest is not there, or when
 * a file it lists for them is gone: the system's temp cleaner takes the files nobody has opened for
 * days and leaves the rest, as it left WS-01 without its files (B4X11). Refused, naming them, when
 * the maker leaves any still missing, so no run starts on part of its fixtures.
 */
export function ensureFixtures(input: {
  readonly folder: string;
  readonly jobs: readonly WorkspaceJobId[];
  /** The fixture maker, where the lane found one. */
  readonly maker: string | undefined;
  readonly tree: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly stdio?: StdioOptions;
}) {
  const path = join(input.folder, "manifest.json");
  const read = () =>
    fixtureManifestSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const make = (why: string) => {
    if (input.maker === undefined) {
      throw new Error(
        `${why}, and no fixture maker to make them. Pass --fixtures <folder> with the fixtures already made, or name a maker with --fixture-maker <file> or WORKSPACE_FIXTURE_MAKER.`
      );
    }
    console.log(`making the fixtures in ${input.folder}: ${why}`);
    const made = runFixtureMaker({
      tree: input.tree,
      maker: input.maker,
      out: input.folder,
      environment: input.environment,
      stdio: input.stdio,
    });
    if (made.status !== 0) throw new Error("The fixture maker failed.");
    return read();
  };
  const fresh = !existsSync(path);
  let manifest = fresh ? make(`No fixtures at ${input.folder}`) : read();
  let gone = filesGone(input.folder, manifest, input.jobs);
  if (gone.length > 0 && !fresh) {
    manifest = make(
      `${String(gone.length)} of their files are gone (${gone.slice(0, 3).join(", ")})`
    );
    gone = filesGone(input.folder, manifest, input.jobs);
  }
  if (gone.length > 0) {
    throw new Error(
      `The fixtures in ${input.folder} lack ${gone.join(", ")} after the maker ran.`
    );
  }
  return manifest;
}
