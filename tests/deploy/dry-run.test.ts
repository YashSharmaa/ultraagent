/**
 * Every deploy script's `--dry-run` prints every step and touches nothing (decisions DK11 to DK13).
 * Each runs in a copy of the files it reads, with every outside program on PATH replaced by a trap
 * that writes down its name and fails, a HOME of its own, and no other environment: a dry run that
 * calls any program, writes any file, or needs a key fails here.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

/** What a deploy might call. Each is a trap; anything else is simply not found. */
const programs = [
  "aws",
  "awk",
  "basename",
  "bash",
  "cat",
  "chmod",
  "cloud-init",
  "cmp",
  "cp",
  "curl",
  "date",
  "dirname",
  "docker",
  "doctl",
  "git",
  "grep",
  "head",
  "id",
  "install",
  "kubeconform",
  "kubectl",
  "kubeseal",
  "ln",
  "ls",
  "mkdir",
  "mktemp",
  "mv",
  "nc",
  "od",
  "openssl",
  "pg_dump",
  "pg_dumpall",
  "pg_restore",
  "podman",
  "psql",
  "rclone",
  "rm",
  "rsync",
  "scp",
  "sed",
  "sh",
  "sha256sum",
  "shasum",
  "sleep",
  "ssh",
  "systemctl",
  "tail",
  "tee",
  "touch",
  "tr",
  "wc",
  "wget",
] as const;

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

/** A copy of what the scripts read, a HOME of its own, and a PATH of traps. */
function checkout() {
  const folder = mkdtempSync(join(tmpdir(), "dry-run-"));
  folders.push(folder);
  const tree = join(folder, "tree");
  for (const path of [
    "deploy/cells",
    "deploy/cluster",
    "deploy/droplet",
    "deploy/backup",
    "deploy/Caddyfile",
    "deploy/sandbox-runner/user-data.yaml",
    "scripts/deploy.sh",
    "scripts/deployment-keys.mjs",
    ".env.production.example",
  ]) {
    cpSync(path, join(tree, path), { recursive: true });
  }
  const traps = join(folder, "traps");
  mkdirSync(traps);
  for (const program of programs) {
    const path = join(traps, program);
    writeFileSync(path, '#!/bin/sh\necho "$0 $*" >> "$TRAP_LOG"\nexit 97\n');
    chmodSync(path, 0o755);
  }
  const home = join(folder, "home");
  mkdirSync(home);
  return { tree, traps, home, log: join(folder, "called.log") };
}

/** Every file under a folder, with its bytes' hash and mode. */
function snapshot(folder: string) {
  const files = new Map<string, string>();
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      const stat = statSync(path);
      if (stat.isDirectory()) {
        walk(path);
        continue;
      }
      const hash = createHash("sha256")
        .update(readFileSync(path))
        .digest("hex");
      files.set(relative(folder, path), `${hash} ${stat.mode.toString(8)}`);
    }
  };
  walk(folder);
  return files;
}

function dryRun(
  script: string,
  args: readonly string[],
  prepare?: (tree: string) => void
) {
  const place = checkout();
  prepare?.(place.tree);
  const before = snapshot(place.tree);
  const result = spawnSync("/bin/sh", [script, ...args], {
    cwd: place.tree,
    encoding: "utf8",
    env: {
      NODE_ENV: "test",
      PATH: place.traps,
      HOME: place.home,
      TRAP_LOG: place.log,
    },
  });
  return {
    ...result,
    called: existsSync(place.log) ? readFileSync(place.log, "utf8") : "",
    unchanged:
      [...before].every(
        ([path, mark]) => snapshot(place.tree).get(path) === mark
      ) && snapshot(place.tree).size === before.size,
    homeEmpty: readdirSync(place.home).length === 0,
  };
}

/** The numbered steps a dry run printed, by what each is for. */
function stepsOf(stdout: string) {
  return [...stdout.matchAll(/^ *(\d+)\. (.*)$/gmu)].map((match) => ({
    number: Number(match[1]),
    what: match[2] ?? "",
  }));
}

const cells = ["in-1", "au-1", "us-1"] as const;

/** Where the app's own source is, apart from its tests. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter(
      (file) =>
        file.endsWith(".ts") &&
        !file.endsWith(".test.ts") &&
        !/(?:^|\/)_?tests?\//u.test(file)
    )
    .map((file) => join(dir, file));
}

/** The first `` `<prefix>/...` `` a function body returns, not looking into functions inside it. */
function templateHeadOf(body: ts.Node | undefined) {
  let head: string | undefined;
  const visit = (node: ts.Node) => {
    if (head !== undefined) return;
    if (ts.isTemplateExpression(node)) {
      head = /^([a-z][a-z0-9-]*)\//u.exec(node.head.text)?.[1];
      return;
    }
    if (ts.isFunctionLike(node) && node !== body) return;
    ts.forEachChild(node, visit);
  };
  if (body) visit(body);
  return head;
}

/**
 * Every top-level prefix a blob key builder starts its keys with: a function named `...Prefix`,
 * `...PrefixOf`, `...Key` or `...KeyOf` in the agent, the composition root or the database services that returns
 * `` `<prefix>/${...}` ``, read from the source with the TypeScript AST. `held/` is the one the
 * files bucket's rules must leave out (a legal hold's copies, the founders' answer F7), so it is
 * never asked to be listed.
 */
function blobKeyPrefixes() {
  const found = new Map<string, string>();
  for (const file of ["agent", "compose", "db"].flatMap(sourceFiles)) {
    const text = readFileSync(file, "utf8");
    if (!text.includes("Prefix") && !text.includes("Key")) continue;
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true
    );
    const visit = (node: ts.Node) => {
      const named =
        ts.isFunctionDeclaration(node) && node.name
          ? { name: node.name.text, body: node.body }
          : ts.isVariableDeclaration(node) &&
              ts.isIdentifier(node.name) &&
              node.initializer &&
              (ts.isArrowFunction(node.initializer) ||
                ts.isFunctionExpression(node.initializer))
            ? { name: node.name.text, body: node.initializer.body }
            : undefined;
      // A key builder too (`stateKey`, an upload link's record under intake/): C3V10, cold verifier
      // c3 found a prefix the walk could not see, written to the same bucket.
      if (named && /(?:Prefix|Key)(?:Of)?$/u.test(named.name)) {
        const prefix = templateHeadOf(named.body);
        if (prefix !== undefined) found.set(prefix, `${file} ${named.name}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  found.delete("held");
  return found;
}

const lifecycleSchema = z.object({
  Rules: z.array(
    z.object({
      ID: z.string(),
      Status: z.literal("Enabled"),
      Filter: z.object({ Prefix: z.string() }),
      Expiration: z.object({ Days: z.number() }),
    })
  ),
});

/** Each lifecycle configuration a dry run would put, by bucket. */
function lifecyclesOf(stdout: string) {
  const rules = new Map<string, z.infer<typeof lifecycleSchema>["Rules"]>();
  for (const match of stdout.matchAll(
    /--bucket (\S+) --lifecycle-configuration '([^']+)'/gu
  )) {
    const [, bucket = "", json = "{}"] = match;
    rules.set(bucket, lifecycleSchema.parse(JSON.parse(json)).Rules);
  }
  return rules;
}

/** A cell's bucket names, from its file. */
function bucketsOf(cell: string) {
  const conf = readFileSync(`deploy/cells/${cell}.conf`, "utf8");
  const named = (fact: string) =>
    new RegExp(`^${fact}=(\\S+)$`, "mu").exec(conf)?.[1] ?? "";
  return {
    files: named("CELL_FILES_BUCKET"),
    backups: named("CELL_BACKUP_BUCKET"),
    logs: named("CELL_LOGS_BUCKET"),
  };
}

/**
 * The files bucket's life (the founders' answer F7, 2026-11-19): one 7-day rule per top-level
 * prefix the app writes, and none for every object or for `held/`, so a legal hold's copies are
 * never expired by the bucket while the hold stands. The backup bucket keeps one rule for all.
 */
function filesBucketFaults(stdout: string, cell: string) {
  const buckets = bucketsOf(cell);
  const lifecycles = lifecyclesOf(stdout);
  const files = lifecycles.get(buckets.files) ?? [];
  const prefixes = files.map((rule) => rule.Filter.Prefix);
  const written = blobKeyPrefixes();
  const backups = JSON.stringify(lifecycles.get(buckets.backups) ?? []);
  return [
    ...(files.length > 0 ? [] : [`${buckets.files} has no lifecycle rule`]),
    ...(prefixes.includes("")
      ? [
          'a files bucket rule has Prefix "", so it expires every object, held/ too',
        ]
      : []),
    ...prefixes
      .filter((prefix) => prefix.startsWith("held"))
      .map((prefix) => `a files bucket rule expires ${prefix}`),
    // So the walk cannot quietly find nothing.
    ...["uploads", "attachments", "originals", "made"]
      .filter((prefix) => !written.has(prefix))
      .map((prefix) => `the key builders' walk no longer finds ${prefix}/`),
    ...[...written]
      .filter(([prefix]) => !prefixes.includes(`${prefix}/`))
      .map(
        ([prefix, where]) =>
          `${prefix}/ (${where}) has no rule on the files bucket, so its files would be kept past 7 days`
      ),
    ...files
      .filter((rule) => rule.Expiration.Days !== 7)
      .map(
        (rule) =>
          `${rule.Filter.Prefix} expires after ${String(rule.Expiration.Days)} days, not 7`
      ),
    ...(backups ===
    JSON.stringify([
      {
        ID: "expire",
        Status: "Enabled",
        Filter: { Prefix: "" },
        Expiration: { Days: 7 },
      },
    ])
      ? []
      : [
          `the backup bucket's rules are ${backups}, not one 7-day rule for every object`,
        ]),
  ];
}

/** Whether a cell's file names a code runner. */
function namesRunner(cell: string) {
  return /^CELL_RUNNER_SIZE=\S/mu.test(
    readFileSync(`deploy/cells/${cell}.conf`, "utf8")
  );
}

describe.each(cells)("the cluster's dry run for %s", (cell) => {
  const run = dryRun("deploy/cluster/deploy.sh", [cell, "--dry-run"]);

  it("prints every step and calls nothing, writes nothing and needs no key", () => {
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.called).toBe("");
    expect(run.unchanged).toBe(true);
    expect(run.homeEmpty).toBe(true);
    expect(run.stdout.trim().split("\n").at(-1)).toMatch(
      /^\d+ steps\. Nothing ran\.$/u
    );
  });

  it("numbers its steps one after another, through every part in order", () => {
    const steps = stepsOf(run.stdout);
    expect(steps.map((step) => step.number)).toEqual(
      steps.map((_, index) => index + 1)
    );
    const parts = [...run.stdout.matchAll(/^== (\w+):/gmu)].map(
      (match) => match[1]
    );
    expect(parts).toEqual(
      namesRunner(cell)
        ? ["create", "runner", "secrets", "release", "webhooks"]
        : ["create", "secrets", "release", "webhooks"]
    );
  });

  it("makes a code runner in its own part alone, never as part of create", () => {
    const create = run.stdout.slice(
      run.stdout.indexOf("== create:"),
      run.stdout.indexOf("\n== ", run.stdout.indexOf("== create:") + 1)
    );
    expect(create).not.toContain("-runner");
    expect(run.stdout.includes(`agent-${cell}-runner`)).toBe(namesRunner(cell));
  });

  it("checks the cluster's region before it puts anything on it, in every part", () => {
    const lines = run.stdout.split("\n");
    const region = lines.findIndex((line) => line.includes("Residency:"));
    const firstApply = lines.findIndex((line) => / apply -f /u.test(line));
    expect(region).toBeGreaterThan(-1);
    expect(region).toBeLessThan(firstApply);
    expect(run.stdout.match(/Residency: the cluster is in/gu)).toHaveLength(4);
  });

  it("backs up before it migrates, and runs the preflight before anything new serves", () => {
    const at = (text: string) => run.stdout.indexOf(text);
    expect(at("A backup before the migrations")).toBeLessThan(
      at("The migrations:")
    );
    expect(at("The migrations:")).toBeLessThan(at("The preflight"));
    expect(at("The preflight")).toBeLessThan(at("-l deploy-phase=serve"));
  });

  it("ships only a clean commit, untracked files included, that passed the injection suite (cold audit 271)", () => {
    const at = (text: string) => run.stdout.indexOf(text);
    expect(at('test -z "$(git status --porcelain)"')).toBeGreaterThan(-1);
    expect(
      at("pnpm exec vitest run evals/attacks evals/provenance")
    ).toBeGreaterThan(at('test -z "$(git status --porcelain)"'));
    expect(at("docker buildx build")).toBeGreaterThan(
      at("pnpm exec vitest run evals/attacks evals/provenance")
    );
  });

  it("names the cell's own context on every kubectl call, never the current one", () => {
    const calls = [
      ...run.stdout.matchAll(/kubectl (?!kustomize|create secret)(\S+ \S+)/gu),
    ];
    expect(calls.length).toBeGreaterThan(10);
    for (const call of calls)
      expect(call[1]).toMatch(/^--context do-[a-z0-9]+-agent-/u);
  });

  it("expires every prefix the app writes on the files bucket after 7 days, and never held/ (F7)", () => {
    expect(filesBucketFaults(run.stdout, cell)).toEqual([]);
    // The logs bucket keeps its own 180 days for every object.
    expect(lifecyclesOf(run.stdout).get(bucketsOf(cell).logs)).toEqual([
      {
        ID: "expire",
        Status: "Enabled",
        Filter: { Prefix: "" },
        Expiration: { Days: 180 },
      },
    ]);
  });

  it("seals keys from the cell's env file through pipes, and prints none", () => {
    expect(run.stdout).toContain("--from-env-file=/dev/stdin");
    expect(run.stdout).toContain("kubeseal --cert");
    expect(run.stdout).not.toMatch(
      /kubectl create secret generic \S+ --from-literal/u
    );
  });
});

describe("the code runner, a part of its own", () => {
  it("is refused for a cell that names none, before anything runs", () => {
    for (const script of [
      "deploy/cluster/deploy.sh",
      "deploy/droplet/provision.sh",
    ]) {
      const run = dryRun(script, ["au-1", "runner"]);
      expect(run.status).toBe(2);
      expect(run.called).toBe("");
      expect(run.stderr).toContain("names no code runner");
    }
  });
});

describe("the cluster's script outside a dry run", () => {
  it("runs nothing without a part, since create spends money", () => {
    const run = dryRun("deploy/cluster/deploy.sh", ["in-1"]);
    expect(run.status).toBe(2);
    expect(run.called).toBe("");
    expect(run.stderr).toContain("create spends money");
  });

  it("refuses a cell that does not exist, before anything else", () => {
    const run = dryRun("deploy/cluster/deploy.sh", ["xx-9", "--dry-run"]);
    expect(run.status).toBe(2);
    expect(run.called).toBe("");
    expect(run.stderr).toContain("in-1");
  });
});

describe.each(cells)("the droplet path's dry run for %s", (cell) => {
  const run = dryRun("deploy/droplet/provision.sh", [cell, "--dry-run"]);

  it("prints every step and calls nothing, writes nothing and needs no key", () => {
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.called).toBe("");
    expect(run.unchanged).toBe(true);
    expect(run.homeEmpty).toBe(true);
    expect(stepsOf(run.stdout).length).toBeGreaterThan(15);
  });

  it("expires every prefix the app writes on the files bucket after 7 days, and never held/ (F7)", () => {
    expect(filesBucketFaults(run.stdout, cell)).toEqual([]);
  });

  it("tells the droplet where its cell keeps data, and runs deploy.sh's own dry run first", () => {
    expect(run.stdout).toContain(
      `CONTROL_PLANE_OVERRIDES={"cell":{"id":"${cell}"`
    );
    expect(run.stdout.indexOf("./scripts/deploy.sh --dry-run")).toBeLessThan(
      run.stdout.indexOf("cd /opt/agent && ./scripts/deploy.sh'")
    );
  });
});

describe("the backup's dry run", () => {
  it("prints its steps and calls nothing", () => {
    const run = dryRun("deploy/backup/backup.sh", ["in-1", "--dry-run"]);
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.called).toBe("");
    expect(run.unchanged).toBe(true);
    expect(run.stdout).toContain("pg_dumpall");
    expect(run.stdout).toContain("spaces:agent-in-1-backups/postgres");
  });

  it("lists the bucket after the copy, so a night that uploaded nothing fails (cold audit 7)", () => {
    const run = dryRun("deploy/backup/backup.sh", ["in-1", "--dry-run"]);
    const copy = run.stdout.indexOf("copy /work sealed:");
    const listing = run.stdout.indexOf("lsf sealed:");
    expect(copy).toBeGreaterThan(-1);
    expect(listing).toBeGreaterThan(copy);
  });
});

/**
 * The droplet's backup unit has a private /tmp, and dockerd resolves `docker run -v` on the host,
 * where that folder does not exist: the dumps must be written where both can see them (cold audit 7).
 */
describe("the droplet's backup unit and its scratch folder", () => {
  const unit = readFileSync("deploy/backup/oi-backup@.service", "utf8");
  const script = readFileSync("deploy/backup/backup.sh", "utf8");

  it("keeps its scratch folder outside the private /tmp, where dockerd can mount it", () => {
    expect(unit).toMatch(/^PrivateTmp=true$/mu);
    expect(unit).toMatch(/^StateDirectory=oi-backup$/mu);
    expect(unit).toMatch(/^Environment=TMPDIR=\/var\/lib\/oi-backup$/mu);
    expect(script).not.toMatch(/mktemp -d\)/u);
    expect(script).toMatch(/mktemp -d -p "\$\{TMPDIR:-/u);
  });
});

/**
 * A real run of the backup on its bucket path, with a `docker` that answers as Docker would and an
 * rclone listing that can leave a file out: a night whose dump never reached the bucket fails.
 */
describe("the backup's own check that the bucket holds tonight's copy", () => {
  function realRun(listed: "both" | "roles-only") {
    const folder = mkdtempSync(join(tmpdir(), "backup-run-"));
    folders.push(folder);
    const tree = join(folder, "tree");
    for (const path of ["deploy/cells", "deploy/backup"])
      cpSync(path, join(tree, path), { recursive: true });
    const made = "x".repeat(12);
    writeFileSync(
      join(tree, ".env"),
      [
        `BACKUP_PASSPHRASE=${made}`,
        `BACKUP_S3_ACCESS_KEY_ID=${made}`,
        `BACKUP_S3_SECRET_ACCESS_KEY=${made}`,
        "",
      ].join("\n")
    );
    const bin = join(folder, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/sh
printf '%s\\n' "$*" >> "$DOCKER_LOG"
case "$*" in
  *" obscure -"*) cat >/dev/null; printf 'obscured\\n' ;;
  *" lsf sealed:"*)
    stamp=""
    for argument in "$@"; do
      case "$argument" in '*-'*) stamp=\${argument#'*-'}; stamp=\${stamp%'.*'} ;; esac
    done
    printf 'roles-%s.sql\\n' "$stamp"
    [ "$LISTED" = both ] && printf 'agent-%s.dump\\n' "$stamp"
    ;;
esac
exit 0
`
    );
    chmodSync(join(bin, "docker"), 0o755);
    const scratch = join(folder, "scratch");
    mkdirSync(scratch);
    return spawnSync(
      "/bin/sh",
      ["deploy/backup/backup.sh", "in-1", "--to=bucket"],
      {
        cwd: tree,
        encoding: "utf8",
        env: {
          NODE_ENV: "test",
          PATH: `${bin}:/usr/bin:/bin`,
          HOME: join(folder, "home"),
          TMPDIR: scratch,
          DOCKER_LOG: join(folder, "docker.log"),
          LISTED: listed,
        },
      }
    );
  }

  it("fails the run when the dump is not listed in the bucket", () => {
    const run = realRun("roles-only");
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(
      /agent-\d{8}T\d{6}Z\.dump is not in the bucket/u
    );
  });

  it("passes when both files are listed", () => {
    const run = realRun("both");
    expect(run.status).toBe(0);
    expect(run.stderr).not.toContain("not in the bucket");
  });
});

describe("the droplet's host part (cold audit 331)", () => {
  const run = dryRun("deploy/droplet/provision.sh", [
    "in-1",
    "host",
    "--dry-run",
  ]);

  it("checks GitHub answers the deploy key, then clones with accept-new, never prompting", () => {
    const check = run.stdout.indexOf(
      "ssh -T -o StrictHostKeyChecking=accept-new git@github.com"
    );
    const clone = run.stdout.indexOf(
      'GIT_SSH_COMMAND="ssh -o StrictHostKeyChecking=accept-new" git clone'
    );
    expect(check).toBeGreaterThan(-1);
    expect(clone).toBeGreaterThan(check);
  });
});

describe("scripts/deploy.sh on a cell's droplet (cold audit 153 and 349)", () => {
  const cellLine =
    'CONTROL_PLANE_OVERRIDES={"cell":{"id":"in-1","atRest":"IN","metadata":"IN"}}';

  it("takes a backup through the cell's unit before it migrates", () => {
    const run = dryRun("scripts/deploy.sh", ["--dry-run"], (tree) => {
      writeFileSync(
        join(tree, ".env"),
        `PUBLIC_HOST=agent.example\n${cellLine}\n`
      );
    });
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.called).toBe("");
    const backup = run.stdout.indexOf("systemctl start oi-backup@in-1.service");
    expect(backup).toBeGreaterThan(-1);
    expect(backup).toBeLessThan(
      run.stdout.indexOf("docker compose run --rm migrate")
    );
  });

  it("says plainly that a host with no cell takes no backup", () => {
    const run = dryRun("scripts/deploy.sh", ["--dry-run"], (tree) => {
      writeFileSync(join(tree, ".env"), "PUBLIC_HOST=agent.example\n");
    });
    expect(run.stdout).toContain("No backup before the migrations");
    expect(run.stdout).not.toContain("systemctl start oi-backup@");
  });

  it("starts the browser service and waits until it is healthy", () => {
    const run = dryRun("scripts/deploy.sh", ["--dry-run"], (tree) => {
      writeFileSync(join(tree, ".env"), "PUBLIC_HOST=agent.example\n");
    });
    expect(run.stdout).toContain(
      "docker compose up -d --remove-orphans ingress web agent scheduler browser"
    );
    expect(run.stdout).toContain(
      "docker compose ps --format '{{.Health}}' browser"
    );
  });
});

describe("scripts/deploy.sh --dry-run", () => {
  it("on a host with nothing yet: says it would write .env, and writes none", () => {
    const run = dryRun("scripts/deploy.sh", ["--dry-run"]);
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.called).toBe("");
    expect(run.unchanged).toBe(true);
    const steps = stepsOf(run.stdout).map((step) => step.what);
    expect(steps[0]).toContain("There is no .env yet");
    expect(steps[1]).toContain("PUBLIC_HOST");
    expect(run.stdout).toContain("docker compose run --rm preflight");
    expect(run.stdout).toContain("--public-url https://<PUBLIC_HOST>");
  });

  it("with a .env: the same steps as a real start, in the same order, and the host's own name", () => {
    const run = dryRun("scripts/deploy.sh", ["--dry-run"], (tree) => {
      writeFileSync(join(tree, ".env"), "PUBLIC_HOST=agent.example\n");
    });
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.called).toBe("");
    expect(run.unchanged).toBe(true);
    // tests/deployment-files.test.ts holds a real start to this order.
    expect(
      [...run.stdout.matchAll(/^\s+\$ (docker compose .*)$/gmu)].map(
        (match) => match[1]
      )
    ).toEqual([
      "docker compose build --pull --build-arg PACKAGES_AS_OF=<now>",
      "docker compose run --rm --no-deps -T --entrypoint caddy ingress validate --config /etc/caddy/Caddyfile --adapter caddyfile",
      "docker compose up -d --wait postgres",
      "docker compose run --rm migrate",
      "docker compose run --rm preflight",
      "docker compose up -d --remove-orphans ingress web agent scheduler browser",
      "docker compose ps --format '{{.Health}}' web",
      "docker compose ps --format '{{.Health}}' agent",
      "docker compose ps --format '{{.Health}}' scheduler",
      "docker compose ps --format '{{.Health}}' browser",
      // The ingress on this release's Caddyfile before anything asks from outside (OPH56).
      "docker compose config --no-interpolate --no-env-resolution ingress",
      "docker compose exec -T ingress cat /etc/caddy/Caddyfile",
      "docker compose up -d --no-deps --force-recreate ingress",
      "docker compose run --rm ctl doctor --public-url https://agent.example",
    ]);
  });

  it("--prebuilt: never builds, and checks for the image ship-image.sh loaded instead (RBB5)", () => {
    const run = dryRun(
      "scripts/deploy.sh",
      ["--prebuilt", "--dry-run"],
      (tree) => {
        writeFileSync(join(tree, ".env"), "PUBLIC_HOST=agent.example\n");
      }
    );
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.called).toBe("");
    expect(run.stdout).not.toContain("docker compose build");
    expect(run.stdout).toContain(
      "docker image inspect agent:local --format '{{.Id}}'"
    );
    expect(run.stdout).toContain("docker compose run --rm migrate");
  });

  it("for the webhooks: only the channels that have a key", () => {
    const run = dryRun(
      "scripts/deploy.sh",
      ["webhooks", "--dry-run"],
      (tree) => {
        writeFileSync(
          join(tree, ".env"),
          "PUBLIC_HOST=agent.example\nTELEGRAM_BOT_TOKEN=made-up\nLINQ_API_KEY=\n"
        );
      }
    );
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.called).toBe("");
    expect(run.stdout).toContain(
      "telegram setup --webhook https://agent.example/webhooks/telegram"
    );
    expect(run.stdout).not.toContain("imessage webhook");
    expect(run.stdout).not.toContain("made-up");
  });
});
