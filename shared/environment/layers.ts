/**
 * Layered env loading (round 3b, W6; decisions WCF3 to WCF5; the one-env rule of
 * 2026-11-14). Every key and secret lives in one file, the main checkout's `.env.local`. Every
 * builder's worktree links its `.env.local` to that file. A developer's own bot keeps a file of its
 * own, but it holds only the bot's runtime wiring (`botWiringNames`): the shared file is read
 * first, and the bot's lines win.
 *
 * - The bot's wiring reaches the bot alone. A wiring name in the shared file is dropped, so a
 *   builder's worktree, the main checkout and any script run there never get the bot's compute
 *   machine, its secret or its list of internal people from a file.
 * - The bot's file holds nothing else. A key in it beside the wiring is refused by name (never by
 *   value), so it cannot grow back into a second env file.
 * - `LLM_PROVIDER` and `OPENAI_MODEL` are retired. Which model answers is in `config/models.ts`
 *   and which vendor in each market's chain in `config/control-plane.ts`, and nothing reads
 *   either name, so each is dropped wherever it stands.
 * - Whatever the shell already set wins over both files, as Node's own `--env-file` does.
 *
 * Pure but for `readLayers`, which reads the two files; `load-env.ts` applies the result.
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/** The bot's runtime wiring: its own file holds these and nothing else. */
export const botWiringNames = [
  "COMPUTE_POD_URL",
  "COMPUTE_POD_SECRET",
  "INTERNAL_SUBJECTS",
  // INTERNAL_SUBJECTS' acknowledgement goes with it: who counts as internal is the bot's alone.
  "INTERNAL_SUBJECTS_ACK",
  // The bot's own local model host for memory search and OCR (WMS11, R3BX5): a builder starts its
  // own on its own ports, so it never reaches the bot's host from the shared file.
  "MEMORY_EMBED_URL",
  "MEMORY_RERANK_URL",
  "OCR_LOCAL_URL",
  "OCR_LOCAL_TABLE_URL",
  // The bot's own sign-in secret, its vault key and the key it rotates from, and its way in from a
  // phone (field round 3, FCV6): a builder's run makes its own made-up ones, so it never signs or
  // opens anything with the bot's, and never starts the bot's tunnel from the shared file.
  "BETTER_AUTH_SECRET",
  "SECRET_ENCRYPTION_KEY",
  "SECRET_ENCRYPTION_KEY_PREVIOUS",
  "LIVE_TUNNEL",
  "LIVE_TUNNEL_BIN",
  "LIVE_TUNNEL_HOSTNAME",
  // Gmail's push (GPU4): only the bot watches a mailbox on the production topic. A builder's
  // run that had them would point the bot's mailbox at itself on a connect, and a disconnect
  // there would end the bot's real watch.
  "GMAIL_PUSH_TOPIC",
  "GMAIL_PUSH_AUDIENCE",
  "GMAIL_PUSH_SERVICE_ACCOUNT",
  "GMAIL_PUSH_SUBSCRIPTION",
] as const;

/** Names that moved into config, dropped wherever they stand. */
const retiredNames = ["LLM_PROVIDER", "OPENAI_MODEL"] as const;

/**
 * Switches a test lane's own start sets on its server (`scripts/lib/own-guard.ts`), never a file.
 * In the shared file one would reach the developer's own bot, which is not production, and silence every
 * operator line to them, so it is dropped wherever a file has it (decision DY1).
 */
const laneOnlyNames = ["OPERATOR_LINES_OFF"] as const;

const wiring: ReadonlySet<string> = new Set(botWiringNames);
const retired: ReadonlySet<string> = new Set(retiredNames);
const laneOnly: ReadonlySet<string> = new Set(laneOnlyNames);

/** Which checkout this is, by its own `.env.local`. */
type EnvRole =
  /** The main checkout: its `.env.local` is the shared file. */
  | "main"
  /** A builder's worktree: its `.env.local` links to the shared file, or it has none. */
  | "builder"
  /** A developer's own bot: a worktree with a file of its own, for its wiring alone. */
  | "bot";

export interface EnvLayers {
  readonly role: EnvRole;
  /** The shared file's text, or undefined where it is missing. */
  readonly shared: string | undefined;
  /** The bot's own file's text (only for the bot). */
  readonly own?: string | undefined;
}

export interface LayeredEnv {
  readonly role: EnvRole;
  readonly values: Readonly<Record<string, string>>;
  /** Names left out, never their values: the bot's wiring here, the retired and lane-only names. */
  readonly dropped: {
    readonly wiring: readonly string[];
    readonly retired: readonly string[];
    readonly laneOnly: readonly string[];
  };
}

/** A bot file holding more than its wiring. Names only. */
export class BotEnvFileError extends Error {
  readonly names: readonly string[];
  constructor(names: readonly string[]) {
    super(
      `The bot's .env.local holds only ${botWiringNames.join(", ")}; move ${names.join(", ")} to the main checkout's .env.local.`
    );
    this.name = "BotEnvFileError";
    this.names = names;
  }
}

/** A file's names and values, as Node's own `--env-file` reads them. */
function parsed(text: string | undefined) {
  return new Map(
    Object.entries(parseEnv(text ?? "")).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value] as const]
    )
  );
}

/** A name a file line may set: what code reads as `NAME`, nothing looser. */
const lineName = /^(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/u;
const quotes = ['"', "'", "`"] as const;

/**
 * The line numbers (from 1) of a file's lines that are neither blank, a comment nor `NAME=value`
 * (decision GDB1). Node's `parseEnv` skips such a line without a word, so a key written there is
 * read by nothing: the fresh-eyes audit found the live model key on one, with a dead key under its
 * name. A quoted value may run over several lines, as `parseEnv` reads it, and those lines are
 * its own. Only numbers come back, never a character of a line.
 */
export function namelessLines(text: string | undefined): readonly number[] {
  if (text === undefined) return [];
  const lines = text.split(/\r?\n/u);
  const found: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").trim();
    if (line === "" || line.startsWith("#")) continue;
    const named = lineName.exec(line);
    if (!named) {
      found.push(index + 1);
      continue;
    }
    const value = line.slice(named[0].length).trimStart();
    const quote = quotes.find((mark) => value.startsWith(mark));
    if (quote === undefined || value.includes(quote, 1)) continue;
    // An opened quote closes on a later line, or `parseEnv` reads it as written on this one.
    const closes = lines.findIndex(
      (later, at) => at > index && later.includes(quote)
    );
    if (closes !== -1) index = closes;
  }
  return found;
}

/** Which env file a line is in, as an operator would look for it. */
type EnvFileRole = "shared" | "own";

const envFileNames: Readonly<Record<EnvFileRole, string>> = {
  shared: "the shared env file (.env.local in the main checkout)",
  own: "the bot's own env file (its worktree's .env.local)",
};

/** What the env files are, and what the shell does over them, for a person to read (GDB1, GDB2). */
export interface EnvFileReport {
  /** Lines no name reads, by file and number alone. */
  readonly nameless: readonly {
    readonly file: EnvFileRole;
    readonly line: number;
  }[];
  /** Names a file sets that the shell also sets, to something else: the shell's copy wins. */
  readonly shellDiffers: readonly string[];
  /** How many names a file sets that the shell sets the same. Harmless, so only a count. */
  readonly shellSame: number;
  /** Keys in the bot's own file beside its wiring, by name: the preload stops on these. */
  readonly botFileStray: readonly string[];
}

/**
 * The env files' shape and the shell's copies over them (decisions GDB1, GDB2). `env` is the
 * process's environment after the preload ran, and `filled` the names the preload set from the
 * files (`namesFilledFromFiles`), so a name the files set and the shell did not is not counted as
 * the shell's. Names and line numbers only: never a value, a length or a hash.
 */
export function envFileReport(
  layers: EnvLayers,
  env: Readonly<Record<string, string | undefined>>,
  filled: ReadonlySet<string>
): EnvFileReport {
  const nameless = [
    ...namelessLines(layers.shared).map((line) => ({
      file: "shared" as const,
      line,
    })),
    ...(layers.role === "bot"
      ? namelessLines(layers.own).map((line) => ({
          file: "own" as const,
          line,
        }))
      : []),
  ];
  let values: Readonly<Record<string, string>> = {};
  let botFileStray: readonly string[] = [];
  try {
    ({ values } = layerEnv(layers));
  } catch (cause) {
    if (!(cause instanceof BotEnvFileError)) throw cause;
    botFileStray = cause.names;
  }
  const shellDiffers: string[] = [];
  let shellSame = 0;
  for (const [name, value] of Object.entries(values)) {
    const held = env[name];
    if (held === undefined) continue;
    if (held !== value) shellDiffers.push(name);
    else if (!filled.has(name)) shellSame += 1;
  }
  return {
    nameless,
    shellDiffers: shellDiffers.toSorted(),
    shellSame,
    botFileStray,
  };
}

/** One thing the report says: a code to search for, and its words. */
interface EnvFileLine {
  readonly code: string;
  readonly detail: string;
}

/**
 * The report in words. `errors` are what fails the doctor: a line nothing reads, and a bot file
 * the preload would refuse. `notes` warn and stop nothing: the shell's copies win, by name.
 */
export function envFileLines(report: EnvFileReport) {
  const errors: EnvFileLine[] = report.nameless.map(({ file, line }) => ({
    code: "env.nameless_line",
    detail: `${envFileNames[file]}, line ${String(line)}, is not NAME=value, so nothing reads it. Put a name before it or make it a # comment.`,
  }));
  if (report.botFileStray.length > 0) {
    errors.push({
      code: "env.bot_file_stray",
      detail: `the bot's own env file holds ${report.botFileStray.join(", ")} beside its wiring. Move them to the main checkout's .env.local.`,
    });
  }
  const notes: EnvFileLine[] = [];
  if (report.shellDiffers.length > 0) {
    notes.push({
      code: "env.shell_wins",
      detail: `this shell sets ${report.shellDiffers.join(", ")} to something other than the env files, and the shell's copy wins over the file's. Unset it in the shell, or make the file hold the one that works.`,
    });
  }
  if (report.shellSame > 0) {
    notes.push({
      code: "env.shell_same",
      detail: `this shell also sets ${String(report.shellSame)} of the names the env files set, to the same value (harmless).`,
    });
  }
  return { errors, notes };
}

/** The merged file layers for one checkout: what `load-env.ts` sets where the shell did not. */
export function layerEnv(layers: EnvLayers): LayeredEnv {
  const values: Record<string, string> = {};
  const droppedWiring = new Set<string>();
  const droppedRetired = new Set<string>();
  const droppedLaneOnly = new Set<string>();
  for (const [name, value] of parsed(layers.shared)) {
    if (retired.has(name)) droppedRetired.add(name);
    else if (laneOnly.has(name)) droppedLaneOnly.add(name);
    else if (wiring.has(name)) droppedWiring.add(name);
    else values[name] = value;
  }
  if (layers.role === "bot") {
    const own = parsed(layers.own);
    const stray = [...own.keys()]
      .filter((name) => !wiring.has(name) && !retired.has(name))
      .toSorted();
    if (stray.length > 0) throw new BotEnvFileError(stray);
    for (const [name, value] of own) {
      if (retired.has(name)) {
        droppedRetired.add(name);
        continue;
      }
      values[name] = value;
      droppedWiring.delete(name);
    }
  }
  return {
    role: layers.role,
    values,
    dropped: {
      wiring: [...droppedWiring].toSorted(),
      retired: [...droppedRetired].toSorted(),
      laneOnly: [...droppedLaneOnly].toSorted(),
    },
  };
}

/**
 * The bot's wiring names that a process outside the bot holds with the shared file's own value.
 * Next.js reads a checkout's `.env.local` itself, past the layered preload, and a builder's is a
 * link to the shared file, so `next dev`, `next build` and the agent server `withEve` starts from
 * them took the bot's wiring from it (F3Y8). `next.config.ts` takes these back out; a value the
 * shell gave that differs from the file's is the shell's, and stays.
 */
export function sharedWiringHeld(
  layers: EnvLayers,
  env: Readonly<Record<string, string | undefined>>
): readonly string[] {
  if (layers.role === "bot") return [];
  const shared = parsed(layers.shared);
  return botWiringNames.filter(
    (name) => shared.has(name) && env[name] === shared.get(name)
  );
}

/** Takes `sharedWiringHeld` back out of an environment, by name: what `next.config.ts` runs. */
export function dropSharedWiring(
  root: string,
  env: Record<string, string | undefined>
) {
  for (const name of sharedWiringHeld(readLayers(root), env)) {
    // oxlint-disable-next-line typescript/no-dynamic-delete -- One of a fixed list of names.
    delete env[name];
  }
}

/**
 * The main checkout's root, from this checkout's `.git`: a worktree's is a file naming
 * `<main>/.git/worktrees/<name>`, and the main checkout's is the folder itself.
 */
export function mainCheckoutOf(root: string): string {
  const dotGit = path.join(root, ".git");
  let stat;
  try {
    stat = lstatSync(dotGit);
  } catch {
    return root;
  }
  if (stat.isDirectory()) return root;
  const pointer = /^gitdir:\s*(.+)$/mu.exec(readFileSync(dotGit, "utf8"));
  const gitdir = pointer?.[1]?.trim();
  if (gitdir === undefined) return root;
  const absolute = path.resolve(root, gitdir);
  const marker = `${path.sep}.git${path.sep}worktrees${path.sep}`;
  const at = absolute.lastIndexOf(marker);
  return at === -1 ? root : absolute.slice(0, at);
}

function readIfThere(file: string) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * The two layers for the checkout at `root`. The bot is a worktree whose `.env.local` is a file
 * of its own, not a link to the shared one; anything else reads the shared file alone. A plain
 * copy of the shared file, byte for byte, is no file of its own: `.worktreeinclude` copies it into
 * a new worktree, which is a builder's (cold audit 166).
 */
export function readLayers(
  root: string
): EnvLayers & { readonly sharedPath: string } {
  const main = mainCheckoutOf(root);
  const sharedPath = path.join(main, ".env.local");
  const ownPath = path.join(root, ".env.local");
  const shared = readIfThere(sharedPath);
  if (path.resolve(main) === path.resolve(root)) {
    return { role: "main", shared, sharedPath };
  }
  let own: string | undefined;
  try {
    const link = lstatSync(ownPath);
    const same =
      link.isSymbolicLink() &&
      realpathSync(ownPath) === realpathSync(sharedPath);
    own = link.isSymbolicLink() || same ? undefined : readIfThere(ownPath);
  } catch {
    own = undefined;
  }
  if (own !== undefined && own === shared) own = undefined;
  return own === undefined
    ? { role: "builder", shared, sharedPath }
    : { role: "bot", shared, own, sharedPath };
}
