/**
 * What the deployment's files have to keep saying, read as text, because the machine that writes
 * them has no Docker. CI builds and starts the image. `pnpm test:e2e-deploy` runs these commands
 * for real, with no container.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { deploymentEnvIssues } from "@shared/environment/deployment";

const compose = readFileSync("compose.yaml", "utf8");
const dockerfile = readFileSync("Dockerfile", "utf8");

/** One service's block of `compose.yaml`, up to the next one at the same depth. */
function service(name: string) {
  const start = compose.indexOf(`\n  ${name}:\n`);
  if (start === -1) throw new Error(`No service ${name}.`);
  const rest = compose.slice(start + 1);
  const next = /\n {2}\S|\n\S/u.exec(rest.slice(name.length + 4));
  return next ? rest.slice(0, next.index + name.length + 4) : rest;
}

describe("the image", () => {
  it("has what a host has to bring", () => {
    for (const needed of [
      "ffmpeg",
      "chromium",
      "CHROMIUM_PATH=/usr/bin/chromium",
    ]) {
      expect(dockerfile).toContain(needed);
    }
  });

  it("runs on the Node and pnpm this repository names", () => {
    expect(dockerfile).toContain(
      `FROM node:${readFileSync(".node-version", "utf8").trim()}-`
    );
    const { packageManager } = z
      .object({ packageManager: z.string() })
      .parse(JSON.parse(readFileSync("package.json", "utf8")));
    expect(dockerfile).toContain(`corepack prepare ${packageManager}`);
  });

  it("keeps only the type check's cache between builds, never a page's fetched answers (BLD3)", () => {
    const build =
      /^RUN --mount=type=cache,[^\n]*\n(?: {4}[^\n]*\n)*?[^\n]*next build$/mu.exec(
        dockerfile
      )?.[0];
    expect(build).toBeDefined();
    expect(build).toContain("target=/app/.next/cache");
    expect(build).toMatch(/^ {4}rm -rf \.next\/cache\/fetch-cache \\$/mu);
    // The step after it still leaves the cache folder out of the image.
    expect(dockerfile).toMatch(/rm -rf \.next\/cache \.eve /u);
  });

  it("does not run as root, and has no telemetry", () => {
    expect(dockerfile).toContain("USER node");
    expect(dockerfile).toContain("EVE_TELEMETRY_DISABLED=1");
  });

  it("is built once, by `migrate`, and never pulled under its own name (decision HX209)", () => {
    // Built by every app service at once, the exports raced for the one name on Ubuntu's own
    // Docker and one failed ("already exists"), so `docker compose build` builds it once.
    expect(compose.match(/^\s+build: /gmu)).toHaveLength(1);
    expect(service("migrate")).toMatch(/^ {4}build: \.$/mu);
    const anchor = compose.slice(
      compose.indexOf("x-app: &app"),
      compose.indexOf("x-app-environment")
    );
    expect(anchor).toMatch(/^ {2}image: agent:local$/mu);
    expect(anchor).toMatch(/^ {2}pull_policy: never$/mu);
    expect(anchor).not.toContain("build:");
    for (const name of ["web", "browser", "agent", "scheduler"]) {
      expect(service(name)).toContain("<<: *app");
      expect(service(name)).not.toContain("build:");
      expect(service(name)).not.toContain("pull_policy:");
    }
  });

  it("leaves everything secret outside it", () => {
    const ignored = readFileSync(".dockerignore", "utf8");
    expect(ignored).toContain(".env\n");
    expect(ignored).toContain(".env.*\n");
    // At any depth, not only the root's: a worktree's or a package's own env file and modules
    // stay out too, and the builders' worktrees not at all (cold audit 164).
    const lines = ignored.split("\n");
    for (const line of [
      "**/.env",
      "**/.env.*",
      "**/node_modules",
      ".worktrees",
    ])
      expect(lines).toContain(line);
    // Docker applies the last line that matches, so the templates come back in after the rule.
    expect(lines.lastIndexOf("!.env.example")).toBeGreaterThan(
      lines.indexOf("**/.env.*")
    );
    expect(lines.lastIndexOf("!.env.production.example")).toBeGreaterThan(
      lines.indexOf("**/.env.*")
    );
    expect(dockerfile).not.toMatch(/COPY .*\.env/u);
  });
});

describe("what compose starts", () => {
  it("has the services the contract names", () => {
    for (const name of [
      "postgres",
      "migrate",
      "web",
      "agent",
      "scheduler",
      "ingress",
    ]) {
      expect(service(name)).toBeDefined();
    }
  });

  it("runs schedules on one replica and no other", () => {
    expect(service("agent")).toContain('EVE_SCHEDULES_DISABLED: "1"');
    expect(service("scheduler")).not.toContain("EVE_SCHEDULES_DISABLED");
    expect(service("scheduler")).toContain("replicas: 1");
    expect(service("web")).not.toContain("output/server");
  });

  it("sets what section 7 asks of a deployment", () => {
    expect(compose).toContain('WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30"');
    expect(compose).toContain('EVE_TELEMETRY_DISABLED: "1"');
    expect(compose).toContain("EVE_NEXT_PRODUCTION_ORIGIN: http://agent:3100");
    expect(compose).toContain('WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14"');
  });

  it("keeps the pool under Postgres's limit, with every process at its most", () => {
    const limit = /max_connections=(?<limit>\d+)/u.exec(compose)?.groups?.limit;
    // Two replicas, a scheduler and the web app: the world's pool and the app's own of 10 each.
    expect(4 * (14 + 10)).toBeLessThan(Number(limit));
  });

  // Decision VA10: Chromium's sandbox needs SYS_CHROOT in its user namespace, and nothing else
  // gets a capability back.
  it("gives a capability back to the browser service alone, and only SYS_CHROOT", () => {
    expect(service("browser")).toContain("cap_add: [SYS_CHROOT]");
    expect(compose.match(/cap_add:/gu)).toHaveLength(1);
    expect(compose).toContain("cap_drop: [ALL]");
  });

  it("publishes no port but the ingress's", () => {
    for (const name of ["postgres", "web", "agent", "scheduler", "migrate"]) {
      expect(service(name)).not.toContain("ports:");
    }
    expect(service("ingress")).toContain("ports:");
  });

  it("gives each server a health check, and waits for the migrations", () => {
    expect(compose).toContain("http://127.0.0.1:3000/healthz");
    expect(compose).toContain("http://127.0.0.1:3100/eve/v1/health");
    expect(compose).toContain("service_completed_successfully");
  });

  it("gives Caddy nothing secret, and no copy of the keys", () => {
    expect(service("ingress")).not.toContain("env_file");
    expect(service("postgres")).not.toContain("env_file");
  });
});

describe("the keys a deployment makes", () => {
  const run = spawnSync(process.execPath, ["scripts/deployment-keys.mjs"], {
    encoding: "utf8",
  });
  const keys = new Map(
    run.stdout
      .trim()
      .split("\n")
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)] as const;
      })
  );

  it("are what a production server asks for", () => {
    const issues = deploymentEnvIssues((name) => {
      if (name === "DATABASE_URL") return "postgresql://a:b@c/d";
      if (name === "BETTER_AUTH_URL") return "https://agent.example";
      if (name === "WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS") return "30";
      if (name === "EVE_TELEMETRY_DISABLED") return "1";
      return keys.get(name);
    });
    expect(issues).toEqual([]);
  });

  it("are made fresh each time", () => {
    const again = spawnSync(process.execPath, ["scripts/deployment-keys.mjs"], {
      encoding: "utf8",
    });
    expect(again.stdout).not.toBe(run.stdout);
  });

  it("do not clash with anything in the template they go below", () => {
    const template = readFileSync(".env.production.example", "utf8");
    for (const name of keys.keys()) {
      expect(template).not.toMatch(new RegExp(`^${name}=`, "mu"));
    }
  });

  it("are not committed, and the template is", () => {
    const ignored = readFileSync(".gitignore", "utf8");
    expect(ignored).toContain(".env*");
    expect(ignored).toContain("!.env.production.example");
  });
});

function deploy(
  folder: string,
  args: readonly string[] = [],
  env: Readonly<Record<string, string>> = {}
) {
  const log = join(folder, "docker.log");
  const result = spawnSync("sh", ["scripts/deploy.sh", ...args], {
    cwd: folder,
    encoding: "utf8",
    env: {
      NODE_ENV: "test",
      PATH: `${join(folder, "bin")}:/usr/bin:/bin`,
      DOCKER_LOG: log,
      ...env,
    },
  });
  const commands = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n")
    : [];
  return { ...result, commands };
}

describe("scripts/deploy.sh", () => {
  const folders: string[] = [];

  afterAll(() => {
    for (const folder of folders)
      rmSync(folder, { recursive: true, force: true });
  });

  /** A checkout of what the script reads, and a `docker` that writes down what it was told. */
  function checkout(env: string | undefined) {
    const folder = mkdtempSync(join(tmpdir(), "deploy-sh-"));
    folders.push(folder);
    mkdirSync(join(folder, "scripts"));
    mkdirSync(join(folder, "bin"));
    cpSync("scripts/deploy.sh", join(folder, "scripts/deploy.sh"));
    cpSync(
      "scripts/deployment-keys.mjs",
      join(folder, "scripts/deployment-keys.mjs")
    );
    cpSync(".env.production.example", join(folder, ".env.production.example"));
    mkdirSync(join(folder, "deploy"));
    cpSync("deploy/Caddyfile", join(folder, "deploy/Caddyfile"));
    if (env !== undefined) writeFileSync(join(folder, ".env"), env);
    const docker = join(folder, "bin/docker");
    writeFileSync(
      docker,
      `#!/bin/sh
printf '%s\\n' "$*" >> "$DOCKER_LOG"
# A running ingress already on this checkout's Caddyfile (OPH56; tests/deploy/ingress-caddyfile.test.ts
# moves it).
case "$*" in
  "compose config --no-interpolate ingress") printf 'services:\\n  ingress:\\n    volumes:\\n      - type: bind\\n        source: %s/deploy/Caddyfile\\n        target: /etc/caddy/Caddyfile\\n' "$PWD" ;;
  "compose ps -q ingress") printf 'abc123\\n' ;;
  "inspect --format "*) printf '%s/deploy/Caddyfile\\n' "$PWD" ;;
  "compose exec -T ingress cat /etc/caddy/Caddyfile") cat deploy/Caddyfile ;;
  *"--format"*) printf 'healthy\\n' ;;
  "run --rm -i --log-driver none --network none node"*) printf 'POSTGRES_PASSWORD=from-the-fake\\n' ;;
esac
case "$*" in *"$DOCKER_FAILS_ON"*) [ -n "$DOCKER_FAILS_ON" ] && exit 1 ;; esac
exit 0
`
    );
    chmodSync(docker, 0o755);
    return folder;
  }

  it("writes .env with its own keys the first time, and stops for the host name", () => {
    const folder = checkout(undefined);
    const { status, stderr, commands } = deploy(folder);
    expect(status).toBe(1);
    expect(stderr).toContain("PUBLIC_HOST");
    expect(stderr).toContain("Keep a copy");
    expect(readFileSync(join(folder, ".env"), "utf8")).toContain(
      "POSTGRES_PASSWORD=from-the-fake"
    );
    expect(commands.filter((command) => command.startsWith("compose"))).toEqual(
      []
    );
  });

  it("migrates, then runs the preflight, then starts, then asks from outside", () => {
    const folder = checkout("PUBLIC_HOST=agent.example\n");
    const { status, commands } = deploy(folder);
    expect(status).toBe(0);
    expect(commands).toEqual([
      // The base pulled and the system packages installed anew at each build (CI16).
      expect.stringMatching(
        /^compose build --pull --build-arg PACKAGES_AS_OF=\d{8}T\d{6}Z$/u
      ),
      "compose run --rm --no-deps -T --entrypoint caddy ingress validate --config /etc/caddy/Caddyfile --adapter caddyfile",
      "compose up -d --wait postgres",
      "compose run --rm migrate",
      "compose run --rm preflight",
      "compose up -d --remove-orphans ingress web agent scheduler browser",
      "compose ps --format {{.Health}} web",
      "compose ps --format {{.Health}} agent",
      "compose ps --format {{.Health}} scheduler",
      "compose ps --format {{.Health}} browser",
      // This release's Caddyfile is the one the running ingress holds, so it stays (OPH56).
      "compose config --help",
      "compose config --no-interpolate ingress",
      "compose ps -q ingress",
      expect.stringMatching(
        /^inspect --format \{\{range \.Mounts\}\}.* abc123$/u
      ),
      "compose exec -T ingress cat /etc/caddy/Caddyfile",
      "compose run --rm ctl doctor --public-url https://agent.example",
    ]);
  });

  it("gives a name that does not answer yet a few tries, and then says so", () => {
    const folder = checkout("PUBLIC_HOST=agent.example\n");
    const fakeSleep = join(folder, "bin/sleep");
    writeFileSync(fakeSleep, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeSleep, 0o755);
    const { status, stderr, commands } = deploy(folder, [], {
      DOCKER_FAILS_ON: "doctor --public-url",
    });
    expect(status).toBe(1);
    expect(stderr).toContain("from outside");
    expect(
      commands.filter((command) => command.includes("--public-url"))
    ).toHaveLength(6);
  });

  it("starts nothing when the preflight says it cannot", () => {
    const folder = checkout("PUBLIC_HOST=agent.example\n");
    const { status, commands } = deploy(folder, [], {
      DOCKER_FAILS_ON: "run --rm preflight",
    });
    expect(status).toBe(1);
    expect(commands.at(-1)).toBe("compose run --rm preflight");
  });

  it("points only the channels that have a key at the deployment", () => {
    const folder = checkout(
      "PUBLIC_HOST=agent.example\nTELEGRAM_BOT_TOKEN=a\n"
    );
    const { status, commands } = deploy(folder, ["webhooks"]);
    expect(status).toBe(0);
    expect(commands).toEqual([
      "compose run --rm ctl telegram setup --webhook https://agent.example/webhooks/telegram",
    ]);
  });

  it("puts Linq's secret in the file a server reads, and restarts what reads it", () => {
    const folder = checkout("PUBLIC_HOST=agent.example\nLINQ_API_KEY=a\n");
    const { status, commands } = deploy(folder, ["webhooks"]);
    expect(status).toBe(0);
    expect(commands[0]).toMatch(
      /^compose run --rm --user \d+:\d+ -e CTL_ACTOR=deploy\.sh -v \S+\/\.env:\/run\/deployment\.env ctl imessage webhook --url https:\/\/agent\.example\/webhooks\/imessage --env-file \/run\/deployment\.env$/u
    );
    expect(commands[1]).toBe("compose up -d agent scheduler");
  });

  it("says so plainly on a host with no Docker", () => {
    const folder = checkout("PUBLIC_HOST=agent.example\n");
    rmSync(join(folder, "bin/docker"));
    // A PATH that holds the tools the script uses and nothing else, so a Docker installed on the
    // machine running the test (a CI runner has one in /usr/bin) cannot be found.
    for (const tool of ["dirname", "sed", "tail", "cp", "id"]) {
      const real = ["/usr/bin", "/bin"]
        .map((directory) => join(directory, tool))
        .find((path) => existsSync(path));
      if (real !== undefined) symlinkSync(real, join(folder, "bin", tool));
    }
    const env = { NODE_ENV: "test" as const, PATH: join(folder, "bin") };
    expect(
      spawnSync("/bin/sh", ["-c", "command -v docker"], { env }).status
    ).not.toBe(0);
    const result = spawnSync("/bin/sh", ["scripts/deploy.sh"], {
      cwd: folder,
      encoding: "utf8",
      env: { ...env, DOCKER_LOG: join(folder, "docker.log") },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Docker is not installed");
    expect(existsSync(join(folder, "docker.log"))).toBe(false);
  });
});
