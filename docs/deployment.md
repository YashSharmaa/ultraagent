# Deployment

The product runs on a host you own, from `compose.yaml`, with one command. This page is how, and what has and has not been run. It is written for whoever hosts it: you, on your own server, with your own accounts and keys.

## What has been run, and what has not

The image was first built and run on one machine on 2026-11-08, on a Linux VM (Podman's `applehv` machine, Fedora, 6 CPUs, 10 GiB, cgroup v2), with the Docker CLI and `docker-compose` (decision VA10). Before that it was built and started in CI only:

- **Run on a Linux VM with Docker's CLI (2026-11-08):** the first build failed: `next build`'s type check ran out of Node's default 2 GB heap, so the build step now sets a larger heap (`--max-old-space-size=10240` today). A build host needs 8 GB with swap, or more: `eve build` has since reached 7.5 GB resident (decision HS2). Built, the stack ran with made-up keys on the 4 GB plan and on the 8 GB plan (`pnpm stress:limits --memory 8g --cpus 4`): Postgres, the migrations, `web`, two `agent` replicas, `scheduler` and `browser` all came up, every health check passed, and the ingress was not started (no public name). **Chromium never started under `compose.yaml` as it was:** with every capability dropped, its sandbox aborts at `sys_chroot` inside its user namespace. With `cap_add: [SYS_CHROOT]` on the browser service alone it starts with its sandbox on, as `node`. Killing each service's main process brought every one back healthy within 90 s under `restart: unless-stopped` (a `docker kill` from outside does not: that counts as stopped by hand). The kernel's out-of-memory kill was seen twice and restarted each time: the browser container at its 4th browser on the 4 GB plan (all its browsers went with it), which is why the service now refuses a browser past `BROWSER_MAX_OPEN`, and an agent replica when a rehearsal script ran beside it. Memory, from `docker stats` (read by `pnpm stress:report --docker-stats`): idle on the 4 GB plan, each agent replica 349 to 361 MB of 512 (68%), the scheduler 345 of 448 (77%), `web` 181 of 320, Postgres 118 of 640, the browser service 150 to 190 of 1,024. One browser on a made-up 300-row page took the browser container to 539 MB, three to 934 MB, and the 4th killed it; two Wikipedia articles took it to 1,048 MB of 2,128 on the 8 GB plan, and four browsers (three articles and a short page) to 1,493 MB, with the 5th refused as busy and nothing killed. One `www.bbc.com` page went past the 4 GB plan's 432 MB per-browser cap and the supervisor killed that browser, as it should. Not run: the ingress and TLS, real keys, a turn, `pnpm stress:run` against the containers, and anything from a US host.

- **Run on Linux the way a droplet runs it (2026-11-14, the hosting rehearsal B1):** in a Lima VM of its own on a developer's machine (Ubuntu 24.04, 4 vCPU, 8 GB), `scripts/deploy.sh` unchanged: every service healthy from a clean machine, a scripted conversation on fakes through the ingress to a reply, a job, a page look and a forget, three 30-minute soaks and a restart of every service with no job result lost (decisions HS1 to HS17). It found and fixed a browser that could not start its sandbox under Docker Engine's default seccomp, and a runner first boot that installed no gVisor. The integration then ran it once more from a clean VM on Docker from Ubuntu's own archive, as a droplet's first boot installs it (HX201): the first build failed there, every app service building the one image at once, so `compose.yaml` builds it once (HX209); after that every service was healthy from nothing in 549 s and the conversation passed 5 of 5 (HX207).
- **Run in CI, on GitHub's Ubuntu runner** (2026-11-07): the image built in 4 min 31 s, migrations and the preflight ran, `web`, `agent` and `scheduler` reported healthy, ffmpeg had `aac` and `libopus`, Chromium answered `--version`, and the workflow queue route answered 404. This repository's CI runs only the security scans (`.github/workflows/security.yml`); run `pnpm ci:local` for the rest.
- **Code machines, on a local runner (2026-11-10 and 11):** the code machine's image built and self-checked under gVisor (19 of 19), and every real-runner check of the workspace rounds run through the real runner adapter and service: fourteen acceptance jobs, the data, media and fan-out batteries, the containment suite's kernel half, the person's workspace and an hour-long detached job (see "The local runner" below). No runner droplet has been made, so nothing of `deploy/sandbox-runner/` but its gVisor pin has run on a droplet.
- **Run on a real server (2026-11-23 to 2026-12-16):** `compose.yaml`, started by `scripts/deploy.sh --prebuilt` with an image built elsewhere, served the hosted beta, with Telegram on a webhook and code jobs on the host's own gVisor runner, behind a tunnel that ended TLS at its edge. **Never run:** a droplet or the managed cluster, a Linq or WhatsApp webhook on a real server, and the ingress's own TLS (`deploy/Caddyfile` with certificates of its own).
- **Checked without Docker:** `docker compose config` accepts `compose.yaml` (the compose binary needs no daemon), `caddy validate` accepts `deploy/Caddyfile`, and `hadolint` passed the `Dockerfile` before wave 3b split it into stages, with apt version pinning off on purpose. It has not been run on the stages. These read the files and run nothing.
- **Run for real, with no container:** `pnpm test:e2e-deploy` takes the commands `compose.yaml` runs, in a fresh build made as the `Dockerfile` makes it, with the environment `compose.yaml` gives them, on a real Postgres and the real Caddy with `deploy/Caddyfile`: migrations, the preflight, two replicas and one scheduler at `NODE_ENV=production`, the web app, every rule at the ingress, the pages that stay, a vault link from start to finish in a real Chrome over TLS, and that only the scheduler runs what is due. In production nothing can be pointed at a fake, so no turn runs there: `pnpm test:e2e-market` is the real stack with a turn.

## What runs

| Service     | What it is                                                                                                                                                           | Replicas  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `ingress`   | Caddy. Holds TLS, and refuses `/.well-known/workflow/*`, `/internal/*` and the framework's own routes from outside                                                   | 1         |
| `web`       | `next start`: the sign-up page at `/`, `/trust`, `/ops`, `/waitlist`, the vault's page, `/memory` and `/status`                                                      | 1         |
| `agent`     | `node .output/server/index.mjs`, with `EVE_SCHEDULES_DISABLED=1`. Takes webhooks and runs turns                                                                      | 2         |
| `scheduler` | The same server with schedules on. The ingress sends it nothing, and a second copy would run every job twice                                                         | exactly 1 |
| `browser`   | The browser service (`scripts/browser-service.ts`): Chromium for every agent copy, never exposed by the ingress; `deploy.sh` starts it and waits until it is healthy | 1         |
| `postgres`  | The cell's data, on a volume, with no port published                                                                                                                 | 1         |
| `migrate`   | Runs once on every start: the schema, then the workflow world's tables. The rest wait for it                                                                         | one shot  |

`preflight` and `ctl` are one-off tools, in the `tools` profile.

No content-screen guard runs in `compose.yaml`, and none needs to: since v0.27.0 the screen is OpenAI's small model given our own guard policy (`openai-guard`, LG1), on the deployment's `OPENAI_API_KEY`, so nothing is started on the host for it. Where the screen is on (`internal`) and the guard cannot be reached, every screened read comes back `unscreened` and fails closed (the commit gate asks before any press, and a code machine runs what such text supplied only with its network shut). The local guard at a loopback address (`LOCAL_GUARD_URL`, GU6) is retired and kept only for going back (`LOCAL_HELPER_MODELS=1`, LL2, LHG5).

**What the scheduler runs:** everything in `agent/schedules`. That is the sweep and what is due each minute (`messaging-sweep`, `dynamic`), the signed ledger checkpoint hourly at minute 7 (`audit-checkpoint`), the ledger verify nightly (`audit-verify`), memory's tidy nightly (`memory-consolidation`), and the nightly purge at 03:41 (`ledger-retention`), which is the retention schedule in contract section 14, one-time links and their sessions included, after the telemetry's own night. The telemetry rollups (`telemetry-rollups`), the operators' alerts (`ops-alerts`) and the code machines' reaper (`compute-reaper`) run each minute, the KPI fold hourly (`usage-fold`), and every deletion's second pass every 10 minutes (`erasure-late-rows`). If it is down nothing is lost: every step is a row, and what is due goes when it comes back. A reminder is then late, and says so past 15 minutes. The reaper also writes a held person's uploads, attachments and workspace files onto themselves once they are 5 days old (up to 64 MiB each), because the files bucket's own 7-day rules (`provision.sh`) count from the last write and know nothing of a legal hold (cold audit 146). It also copies every object a standing hold keeps, of any size, to `held/<key>` with the store's own server-side copy, and the retention schedule deletes those copies once no standing hold covers them (C3F7). The files bucket has one 7-day rule per top-level prefix the app writes (`attachments/`, `compute/`, `intake/`, `jobs/`, `made/`, `originals/`, `uploads/`; `files_bucket_prefixes` in `deploy/cells/lib.sh`) and none for `held/` or for every object; the backup bucket keeps one rule for every object. On a bucket made before C3F7, put the lifecycle again with the new rules: print them with `deploy/droplet/provision.sh <cell> create --dry-run` and apply them with `aws s3api put-bucket-lifecycle-configuration`. Nothing in the app reads a `held/` copy; an operator reads one with the bucket's own tool. Whether DigitalOcean Spaces takes `CopyObject` within a bucket and several prefix rules on one bucket is not established yet. `POST /internal/messaging/sweep`, `POST /internal/ledger/<checkpoint|verify|retention|erasure-late-rows|vendor-items|usage-fold|telemetry-rollups>` and `POST /internal/proactive/<job>` (the other schedules' jobs, `pay-settle`, `ops-alerts`, `status-checks`, `travel-holds`, `followed-orders` and `beta-notices` among them) are the same jobs, from inside the deployment, with `MESSAGING_SWEEP_SECRET`. Each sweep, and each deletion's second pass, from the schedule or that route, notes when it ran in `schedule_runs`, and `pnpm ctl doctor --production` stops a deployment whose sweep has not run in 10 minutes, which is what every replica setting `EVE_SCHEDULES_DISABLED` or a missing `scheduler` looks like, and one whose second pass has not run in 30 minutes (cold audit 29). A fresh deployment that has not run them yet is told so, and is not stopped.

**The settings that matter**, all set in `compose.yaml`: `EVE_TELEMETRY_DISABLED=1`, `WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS=30` (a crashed replica otherwise hangs the turns it held; the app releases a gone process's jobs after about 12 to 14 s within that, OPH39), `stop_grace_period: 30s` on the agent and the scheduler (the drain hands every run back before it exits, OPH40), and `WORKFLOW_POSTGRES_MAX_POOL_SIZE=14` against `max_connections=200`. Keep replicas times the pool under the database's limit, because a dispatched message vanished when two replicas exhausted it.

**Health checks:** `GET /healthz` on `web`, and `GET /eve/v1/health` on `agent` and `scheduler`. Both say the process is up, and neither touches the database.

## Start it

You need a host with Docker and its compose plugin, a name pointing at it, and ports 80 and 443 open.

```bash
git clone <this repository> agent && cd agent
./scripts/deploy.sh
```

The first run writes `.env` from `.env.production.example`, adds the keys this deployment makes for itself, and stops to ask for `PUBLIC_HOST`. **Keep a copy of `.env` offline.** Losing `SECRET_ENCRYPTION_KEY` loses the vault, and losing `AUDIT_MASTER_KEY` loses every ledger detail. Fill in `.env`, then run it again. It builds the image, starts Postgres, migrates, runs the preflight, starts everything, waits for health, and asks from outside whether the workflow queue route is shut.

Then point the channels at it:

```bash
./scripts/deploy.sh webhooks
```

This calls `pnpm ctl telegram setup --webhook https://<host>/webhooks/telegram`, which also sets the bot's name with its "(AI)", and `pnpm ctl imessage webhook --url https://<host>/webhooks/imessage --env-file ...`, which writes Linq's signing secret straight into `.env` without printing it and restarts the servers that read it. Each runs only if its key is set. WhatsApp's webhook is set by hand: see "WhatsApp, when it is turned on" below.

## The preflight

```bash
docker compose run --rm preflight        # on a deployment
pnpm ctl doctor --production             # anywhere, judged as production
pnpm ctl doctor --production --market us # what one market still needs
pnpm ctl doctor --production --all       # every note before a market opens, listed
```

It names everything missing, one line each:

- **What stops a server**, and exit 1: every key in `shared/environment/deployment.ts` and the ledger's keys, migrations not applied (a database ahead of the image, a rollback, is noted and does not stop it: migrations stay compatible with the release before them, except that after 0072 the release before it reads no saved workstream, since 0072 moves each to a stable key; nothing is deleted, and they are back with the newer image), the workflow world not bootstrapped, no `ffmpeg` with `aac` and `libopus`, and anything the doctor calls an error.
- **What keeps a market shut**, and exit 0: for every market above its waitlist and the next wave planned, each sign-off with the command that records it, each adapter's missing key and each missing attestation. A deployment with every market on its waitlist is a real one, and people can still join a list.

**Reading a refused preflight** (RLG1, RLG2). What stops the deployment comes first and again last, under `What stops this deployment (<count>):`, one item each: its kind, the market it concerns where it concerns one, the decision it rests on, and on the line below, `remedy:`, the command or the change that clears it. `What stops this deployment: nothing.` heads one that can start. Notes on the deployment itself that stop nothing follow in full; the notes before markets open (thousands, on a host whose markets' adapters have no keys) are counted in one line by kind, and `--all` lists them (`--market <id>` lists one market's). The exit code and what stops are as before; `--json` gives `{ "stopping": [...], "notes": [...] }`, each stopping item with its `market`, `decision` and `remedy`. `--ledger` prints the report on standard error and only that block on standard output, a doctor's finding there named by its code alone, for a release's ledger on the server (RLG15). `--before-migrate` is the check a release runs before its migrations: a database behind the image is then noted, not stopped, and the preflight after the migrations holds it (RLG3).

A key that is present is not a key that works. `docker compose run --rm ctl keys` makes one free status call per vendor key the markets' stacks use today (a models list, an account read, `getMe`, as each adapter declares in its `definition.ts`), sends nothing about anyone, gives up after 5 seconds, and prints each key's name, its adapters and one of answered, refused (with the HTTP status), unreachable, or no free probe (with why). A refused key exits 1. It is never part of the preflight or `pnpm check`, which stay offline.

## Operate it

```bash
docker compose ps
docker compose logs -f agent
docker compose run --rm ctl rollout          # every market, and what stands in its way
docker compose run --rm ctl audit verify     # chains, checkpoints and the copies outside
docker compose run --rm ctl keys             # does each vendor key still answer? Exit 1 on a refused one
docker compose run --rm ctl doctor --public-url https://<host>
docker compose run --rm -e CTL_ACTOR=<your name> ctl set markets.au.channels.imessage.enabled false --reason "..."
```

Any `pnpm ctl` command in `AGENTS.md` works as `docker compose run --rm ctl <command>`. A command that records who ran it (a set, a sign-off, a hold, an incident, an audited read of counts, money or a trace) is refused there until `-e CTL_ACTOR=<your name>` names you, since the container's own user would be recorded otherwise (cold audit 347). Reads that record nobody, the preflight, the setups and the nightly list of deletions need none.

- **Update:** `git pull && ./scripts/deploy.sh`. Migrations run first, and they have to stay compatible with the replicas still running until those restart. Before the switch, the new code's `pnpm ctl doctor` reads the database: `deploy.sh` runs it as the preflight, after the migrations and before any server restarts, and stops there on an override the new rules refuse (`overrides.rejected`), which would stop a server at boot. Unset each one it names (`docker compose run --rm ctl unset <path> --reason "..."` for a database row, the line itself for one in the environment) and run the update again. A release started any other way runs `pnpm ctl doctor` from the new checkout against its database before its servers restart, and does the same (A2S4). What an update restarts: compose recreates every service whose image or configuration changed, and leaves the rest running; it never sees a change to a file a service mounts, so `deploy.sh` checks the ingress's Caddyfile itself (OPH56): it validates this checkout's Caddyfile in the ingress's own image before the migrations, and stops there on a file that does not validate, and once the other services are healthy it recreates the ingress alone where it mounts another file or holds other bytes, waits until it is healthy, reads it again and says so in one line, before the check from outside. An Eve upgrade strands open sessions, and the next message starts a new one that is told what it needs from our own transcript.
- **Add replicas:** change `replicas` on `agent`. Keep the pool sum under the limit above. Never scale `scheduler`.
- **Back up:** the `postgres-data` volume and `.env`. After a restore, run `docker compose run --rm ctl rights replay-erasures`, which deletes again whoever came back with it, from the list of deletions kept in the write-once store outside the database (`AUDIT_ANCHOR_*`), or `--from` the newest shipped copy. It exits 1, deleting nobody the list names, if that list is missing, cut short or changed.
- **A second home for the backups:** `deploy/backup/backup.sh <cell> --to=both` also copies the sealed files to a host over SFTP, through a key that host keeps upload-only, and fails the run if that host lists a copy older than 7 days. It runs only for a cell that declares the far host's country. `deploy/backup/backup.sh` and `deploy/backup/sftp.sh` say in their headers how each side is set up.
- **The one-host kit's backups** (`deploy/au-host/`): `host.sh units` installs the host's nightly sealed backup (`server.sh backup`, 16:30 UTC, 7 days kept on the host). Its second home is a machine of your own: run `sh deploy/au-host/host.sh backup-pull` there on a schedule, after the host's backup, for example with the cron line `0 19 * * * cd /path/to/checkout && sh deploy/au-host/host.sh backup-pull >>"$HOME/.ultraagent/backup-pull.log" 2>&1`. It copies every sealed copy the host lists into `$HOME/.ultraagent/au-host-backups` (or `AU_BACKUP_DIR`), checks each one's SHA-256 and keeps 7 days. Set the country that machine is in as the `atRest` of the `backups` entry in `deploy/au-host/derive.ts`, so the public record and the backup check (RBB3) say where the copies are.
- **A small host builds nothing:** `eve build` has reached 7.5 GB resident, so a 2 to 4 GB server cannot build its own image. Build it on your own machine and load it on the server over SSH, with no registry: `scripts/ship-image.sh --to root@<server>` builds this checkout for `linux/amd64` (or `--image <ref>` names one already built), saves it, has the server take the archive's SHA-256 itself before loading it, tags it `agent:local` as compose runs it, and stops unless the image's id is the same on both sides. Then start the stack on the server without building (`scripts/deploy.sh --prebuilt`, which uses the loaded `agent:local` and never pulls it). Proved on 2026-11-18 with Podman on a developer's machine: a 2,009,600-byte archive saved there, its SHA-256 taken again on the far side, loaded into a separate image store on that machine's runner over SSH, and the same image id (`sha256:a4e91c1d...`) read back on both sides.
- **Open a market:** `docker compose run --rm ctl compliance --market us --for beta` says what is in the way. Moving a market above `waitlist` is a change to `config/control-plane.ts` and a deploy.
- **Let testers in from the waitlist** (FD2, decisions CBT1 to CBT20): a tester stands where the founders stand, so the market only has to be at `internal` (or `beta`). `docker compose run --rm ctl beta waitlist [--market au]` lists each entry as `w-<ref>`, its market, day, masked number and whether it left an email; `ctl beta waitlist --reveal w-<ref> --reason "..."` shows that one number, on the ledger, to reach out; `ctl beta accept w-<ref> --reason "..." [--cohort ...] [--days 30]` (or the number with its `+`) gives them a place bound to their number for 30 days, counted against the market's invite cap (25 in au and in). It sends nothing (CBT20): it prints the email for you to send yourself, and the address the entry left, if any, marked "not proven to belong to this number: confirm with them before you send", since anyone can type a number on the waitlist page. That address is deleted in the same transaction that gives the place, so it is printed once and never again, and `--reveal` shows only that one is kept. They sign up at the site with that number, and their first message lets them in with everything the founders have, with the abuse and safety handling on and a $3 day. `ctl beta revoke w-<ref> --reason "..."` takes the place back. The same listing shows the landing site's list as `l-<ref>`, its masked email, its days and its welcome note (`welcome: sent <day>`, `due` or `not sent`). That note goes from the minute sweep through the deployment's mail sender (`RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` and `AGENT_MAIL_DOMAIN`, with the agent-mail adapter in service), once, within a day of the join, and `waitlistWelcome.onJoin` false in `config/settings.ts` stops it; `pnpm mail:preview` writes it, and the 'ready' note with an invite, to a folder to look at first (WLM3, WLM6). The listing shows each lead's invite too (`invite: sent <day>`, `sending`, `failed` or `not sent`): a founder invites a lead from `/ops/waitlist` in the console, the Invite pop-up on their row, once signed in on a prompt's page with the code sent to their own chat; that issues one invite as `ctl beta invite` does and the sweep mails it in the 'ready' note from the same sender, in the welcome notes' day's room, and a failed one is sent again from the same pop-up (WLM30 to WLM35). From the command line: `ctl beta waitlist --reveal l-<ref> --reason "..."` shows one name and email to write to by hand, and `--remove l-<ref> --reason "..."` takes one off, each on the ledger (JWL12). `SECRET_ENCRYPTION_KEY` must be set for the command, as it opens the sealed number. It refuses where a rail that moves money is on, and `ctl payment-rails on` refuses where testers are.
- **Kill something now:** `docker compose run --rm ctl set adapters.<id>.enabled false --reason "..."`. Running processes pick it up within seconds.

## Logs

Every long-running service logs to the host's journal (`logging: driver: journald` in `compose.yaml`), so logs are kept by time rather than by size, and what they hold is codes, trace ids, tool names, outcomes and size classes, never anyone's words, a secret, a token in a path or a whole address (observability plan 3.11, decisions OV14 and XE6). On the host, keep 180 days and compress, in `/etc/systemd/journald.conf`, then `systemctl restart systemd-journald`:

```ini
[Journal]
Storage=persistent
Compress=yes
MaxRetentionSec=180day
SystemMaxUse=8G
```

`SystemMaxUse` is a ceiling for the disk, not the retention: raise it until 180 days fit. India's floor rises to 365 days from 2027-05-13, which one journald cannot hold for one market alone (C5). After journald is on, rotate `TELEGRAM_WEBHOOK_SECRET_TOKEN` once, so nothing an earlier log kept is still useful.

```bash
docker compose logs --since 1h agent                  # one service, the last hour
journalctl CONTAINER_NAME=agent-agent-1 --since today  # the same, from the journal
journalctl --since "2026-11-10 09:00" --until "2026-11-10 10:00" -g 'trace=<trace id>'  # one trace's failure lines
```

A failure line reads `[messaging] <place> failed: <code> trace=<id>`, and `pnpm ctl trace <id>` gives the same trace's timeline from the ledger. Postgres logs terse errors and never a failing statement (`log_error_verbosity=terse`, `log_min_error_statement=panic`), since a refused row's detail quotes the row. Caddy's runtime log keeps no header, no query, nothing of a path past its first part and no whole address.

**Slices.** Each service runs in a slice of its own under `oi.slice` (`cgroup_parent: oi-<service>.slice`), and the scheduler reads `/sys/fs/cgroup/oi.slice` read-only for the database's and the ingress's own memory and CPU (OV30). That takes Docker's systemd cgroup driver (`"exec-opts": ["native.cgroupdriver=systemd"]` in `/etc/docker/daemon.json`); with the `cgroupfs` driver the services still run, and `/ops/dashboard#resources` says those two are not measured.

The one-off runs, `migrate`, `preflight` and `ctl`, keep no log at all (`logging: { driver: none }`, RLG15's rule on every host since the outside review's D2): a refused migration quotes the row it refused, and `ctl` prints numbers, emails and acknowledgements. What they print reaches the terminal that ran them and nothing else, so read a failed migration by running `docker compose run --rm migrate` again, not by `docker compose logs`.

## The operator API's roles

`/ops/api/v1` reads as two login roles of its own, which the migration makes with no password (decision OV21): `ops_reader` for the aggregates and `ops_person_reader` for the per-person views. Set a password on each, once, on the host, and give the web service their addresses in `.env`:

```bash
docker compose exec postgres psql -U agent -d agent -c "ALTER ROLE ops_reader PASSWORD '<a long random password>'"
docker compose exec postgres psql -U agent -d agent -c "ALTER ROLE ops_person_reader PASSWORD '<another one>'"
```

```ini
OPS_DATABASE_URL=postgresql://ops_reader:<password>@postgres:5432/agent
OPS_PERSON_DATABASE_URL=postgresql://ops_person_reader:<password>@postgres:5432/agent
```

Without them the API answers 503 and the console's own pages still run; `pnpm ctl doctor --production` names whichever is missing while `OPS_ACCESS_TOKEN` is set.

## Code machines

A code job's machine runs on a runner of its own, never on this host: Docker with gVisor as its default runtime, driven by `scripts/compute-service.ts` under `deploy/sandbox-runner/oi-compute.service`, reached from the agents over the private network with `COMPUTE_POD_URL` and `COMPUTE_POD_SECRET` (decision HX30). `deploy/sandbox-runner/README.md` brings one up, and `COMPUTE_TEMPLATE` names the image it holds where that is not the build `deploy/sandbox-image/image.lock.json` records (XE3). Until you run one, a local runner (below) can stand in for testing at `internal` and the e2e lanes, with made-up data only; with no runner, a deployment's `codeExecution` has nothing to run on, and a code job says it could not start.

## The local runner (Podman and gVisor, on a Mac)

Local testing uses Podman. It is a real gVisor boundary on a Mac, reached through the same Docker Engine API the `compute-runner` adapter speaks, and every real-runner check of the workspace rounds ran on it.

- **What it is:** a rootful Podman machine `ultra-runner` (applehv, Fedora, 4 CPUs, 8 GiB, 60 GiB disk) whose default runtime is gVisor's `runsc`, at the release `deploy/sandbox-runner/runsc.version` pins, installed with its sidecar folder (`/usr/local/bin/gvisor-bin`) after its sha512 is checked. SELinux labels are off for its containers (`label = false`): gVisor rejects them, and gVisor is the boundary.
- **Bring it up:** `deploy/sandbox-runner/local-podman.sh`. It is safe to run again: it creates the machine only if it is missing, starts it, installs the pinned gVisor and sets it as the engine's default runtime, and prints the `DOCKER_HOST` to hand the runner service as `COMPUTE_ENGINE_HOST`. After a Mac restart, `podman machine start ultra-runner`. The socket's path is `podman machine inspect ultra-runner --format '{{.ConnectionInfo.PodmanSocket.Path}}'`.
- **The image:** `deploy/sandbox-image/build.sh build`, then `SANDBOX_MODELS_VOLUME=sandbox-bundle-models deploy/sandbox-image/build.sh check`, which runs the machine's self-check under gVisor, rewrites `image.lock.json` and tags the image `localhost/sandbox-image:lock-<arch>-<first 12 of its id>`, so a later build that takes `:arm64` never leaves it dangling; then the image id goes into `agent/lib/compute/template.ts`. Tag the image a lock moves away from first (`podman tag localhost/sandbox-image:arm64 localhost/sandbox-image:<name>`, or on a runner host `docker -H unix:///run/oi-compute/docker.sock tag <its id> localhost/sandbox-image:lock-amd64-<first 12 of its id>`), so a tree pinned to it, or a stack whose `COMPUTE_TEMPLATE` names it, still finds it: an image recorded before HX211 has no lock tag of its own, and a build that takes `:arm64` or `:amd64` leaves it dangling. FFmpeg's pinned files come from a copy you keep, with `SANDBOX_FFMPEG_MIRROR=<path to your copy of the pinned FFmpeg files>` (HX211), since FFmpeg-Builds removes a dated release after 14 days unless it is a month's last. Nobody prunes or removes images on this shared runner; a round removes only what it created, by name (HX211). `./build.sh repro`, which builds twice from nothing, has not been run on the round two image.
- **Three things that hold here and on the droplet:**
  1. Podman's Docker-compatible API ignores `HostConfig.Runtime`, so gVisor must be the engine's default, and the adapter checks each machine's own kernel (`uname -r` ends in `-gvisor`) and refuses one that is not, whatever the request said.
  2. Podman cannot copy a running gVisor container's files (it answers 404) and does not exec in a paused one, so a project's copy is read and put back with tar from inside the machine, with every other process stopped for the copy and always continued after it (HX170).
  3. Several runner services on one engine end each other's machines as idle, because each sees only its own use. A test or a lane that starts a service of its own on the shared engine passes `superviseEveryMs` past its run to `startComputeService`.
- **Not like a droplet:** `/dev/kvm` does not apply on a Mac (gVisor's systrap needs no KVM); there is no XFS project quota, no nftables firewall and no slices, so the disk cap, the egress presets and the host's reserve are only the droplet's; and a memory bomb inside gVisor under Podman ends its command with exit 137 while the container lives on, `State.OOMKilled` stays false and Podman sends no `oom` event, so the runner reports it as `exit_nonzero`, not `oom`. The host's own cgroup counts it (`memory.events` `oom_kill`), which a service beside the engine on a droplet could read.
- **Measured there (2026-11-11, workspace round two):** a machine claimed in 157 to 729 ms cold; a command's round trip 34 ms at the median; gVisor against `crun` on the same image, L-17's 60,000 rows +19% (1,382 against 1,158 ms), Python imports 2.2 times, file creation and process spawns about 9 times slower; a 32 MiB project copied by tar over exec in 7 to 8 s and put back in about 400 ms; the image's self-check 19 of 19 on `4.19.0-gvisor`. The hour-long detached job is in `docs/architecture.md` section 26.

## The ingress

`deploy/Caddyfile` routes by path, top to bottom, and keeps no access log, because an address can hold a one-time link or an export token. The web sign-in (`/account/*`) is the agent's, as the sign-up page's routes (`/portal/*`) are.

| Path                                                                                                                                                                                                   | Goes to | Why                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------- |
| `/.well-known/workflow/*`                                                                                                                                                                              | 404     | It runs whatever it is handed. The server refuses it too, and a production server probes itself and exits if it answers |
| `/internal/*`                                                                                                                                                                                          | 404     | Replicas call these on each other, on the network behind this                                                           |
| `/record/adapters`                                                                                                                                                                                     | 404     | The operator console's door: the web app asks it on the network behind this (AF10, O1)                                  |
| `/webhooks/*`, `/rights/*`, `/connect/*`, `/record/*`, `/files/*`, `/live/*`, `/pay/*`, `/portal/*`, `/app-open/*`, `/app`, `/app/*`, `/account`, `/account/*`, `/eve/v1/health`, connection callbacks | `agent` | What the agent's server answers for anyone, the web sign-in at `/account/*` among them                                  |
| `/eve/*`                                                                                                                                                                                               | 404     | The rest of the framework's routes are for an operator on this host                                                     |
| Everything else                                                                                                                                                                                        | `web`   | A page, or a 404                                                                                                        |

**Made things on a host of their own** (decision RH3). Set `PUBLIC_FILES_HOST=files.<domain>` and `PUBLIC_FILES_ORIGIN=https://files.<domain>` in `.env`, with a DNS-only A record for it: the second site block in `deploy/Caddyfile` serves `/files/*` there and a 404 for everything else, sets no cookie and asks robots to stay out, and every page and file made for someone links there, apart from the vault's session. Unset, made things stay on `PUBLIC_HOST` as before, and the block listens on an address inside the container that no port reaches.

**On Cloudflare, keep the record DNS only.** Proxying it would terminate TLS at Cloudflare and put another company in the middle of every message, with no declaration or line on `/trust` saying so. Caddy gets its own certificate, which needs that name pointing straight at the host. Every page of ours sends `no-transform` itself, so the edge injects no script and rewrites no address on it (OPH45).

Behind a different ingress, send everything to `web`, whose rewrites reach the agent at `EVE_NEXT_PRODUCTION_ORIGIN`, and add the first three rules yourself.

## Gmail's push (decisions GPU1 to GPU12)

A new message in a connected Gmail inbox makes the due reply watches, chasers and followed orders look within seconds, with polling kept beneath it. It is off unless a market has `mailPush` on and the bot's file sets its wiring; unset, mail is polled as before and `/webhooks/mail-push/google` answers 404.

In Google Cloud, in the project that owns the OAuth client (`<your-project-id>`; no new OAuth scope, since `users.watch` and `history.list` work under `gmail.readonly`):

1. A Pub/Sub topic, such as `projects/<your-project-id>/topics/<your-topic>`, with `gmail-api-push@system.gserviceaccount.com` granted `roles/pubsub.publisher` on it.
2. A service account in that project that signs the pushes.
3. A push subscription on that topic to `https://<public host>/webhooks/mail-push/google`, with authentication on (an OIDC token from that service account) and the audience set to that exact URL. An ack deadline of 10 s, the shortest message retention (10 minutes) and an exponential retry policy suit it: a closed door answers 404, which a long retention would retry for days.

In the bot's own env file (these are wiring, not secrets, and `botWiringNames` keeps them out of the shared file):

| Name                         | Value                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `GMAIL_PUSH_TOPIC`           | the topic's full name                                                                             |
| `GMAIL_PUSH_AUDIENCE`        | the subscription's audience, `https://<public host>/webhooks/mail-push/google` exactly            |
| `GMAIL_PUSH_SERVICE_ACCOUNT` | the signing service account's email                                                               |
| `GMAIL_PUSH_SUBSCRIPTION`    | optional: the subscription's full name, `projects/<project>/subscriptions/<name>`, one more check |

Watches start when an account connects or reconnects, and the hourly `mail-push` schedule (`POST /internal/proactive/mail-push` on a host with no runner) renews them daily, starts them for accounts connected before, and ends them where the switch went off. A disconnect or an erasure stops the watch at Google first.

Since round 7 of the ahead plan (decisions R7-1 to R7-11), each push makes one history read of the mailbox, one look in flight at a time, and that one batch goes in memory to every consumer: reply watches, chasers, errand watches, inbox filing, help's bill finder and the followed orders whose store sent the mail. A consumer whose mailbox is pushed and was read through within six hours reads nothing on its own poll, so the quarter-hourly and hourly searches stop; the same hourly schedule makes a safety read of any pushed mailbox no look has read for six hours. Migration `0095_mail_push_one_read` (numbered `0090` on its branch, SXR1) adds the three times this needs to `mail_push_watches`. Each mail call is counted by consumer as `mail.calls`.

## The agent's own address (decisions AM1 to AM14)

Mail to the agent's own address comes in at `POST /webhooks/agent-mail` (`agent/channels/agent-mail.ts`), which the ingress sends to `agent` with the other `/webhooks/*` routes. Nothing is read before the mail service's signature passes, a body over 64 KB is refused unread (413), and the route answers 404 while the deployment's mail door is shut (`decideMailDoor`, AM3): that is, while no market has `agentEmail` on, or no market that has it may use the adapter.

The adapter (`adapters/agent-mail/resend`) needs three names in the env file, named here and never their values: `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` (the webhook's signing secret) and `AGENT_MAIL_DOMAIN` (the subdomain mail is received on), with `AGENT_MAIL_AUTHSERV_ID` optional. `pnpm ctl doctor` names any that is missing. In the mail service, the webhook points at `https://<public host>/webhooks/agent-mail` for received mail only.

**As shipped,** `agentEmail` is `false` in `config/features.ts` but stands on at `internal` through the founders' overlay (`foundersGetEverything`); the adapter's declaration sets no limit on how long it keeps mail, so a person's words reach it only from a market at `internal` (on its `open-retention` exception); elsewhere the door stays shut and the route answers 404.

## How a browser gets in

There are two ways in. One is the one-time link: someone proved who they are by writing from their own channel, so when a turn needs a page, `mintWebGrant` makes a link and it goes straight to them. Only a hash is kept, it runs out in 10 minutes, and no model ever sees it, because a model that had read one could be talked into repeating it. The link's page reads nothing, so a preview fetching it uses nothing up, and only the button spends it, opening a 30-minute session on that browser. The other is `/account/signin` then `/account/code`: the person's number, then a six-digit code sent to their own chat, good once for 10 minutes in the browser that asked, with five wrong tries, rate-limited per source and per number (decisions FCO1 to FCO12, `agent/channels/account.ts`, `db/services/web-sign-in.ts`). A right code opens a fresh session in that browser. Either way it is the same Better Auth session the vault and the memory page take (FCO1), and with no session `/vault` says the link has run out. `app/api/auth` serves only the wallet's OAuth return, whatever session someone holds.

## A public address for a development run (wave 6)

A development bot runs on your own machine with `pnpm dev:telegram`, on long polling, and a link it sends opens on a phone only through an https address that reaches it (decisions RH1 to RH4). `pnpm dev:telegram:tunnel` starts that whole path:

- **The development ingress** (`scripts/lib/live-gate.ts`) is what any way in points at, never the server. It is this file's ingress for a development run: the route table in `scripts/lib/ingress/routes.ts` (each route's methods, which half of the app it reaches, its body cap, and whether its query string goes along), an empty 404 for everything else, and nothing logged. It listens on loopback, or on the machine's WireGuard address for the droplet edge. `tests/deployment-routing.test.ts` reads the same table against `deploy/Caddyfile` and against every route the agent serves, so the two cannot drift.
- **The web app beside the agent.** `next start` on the next port, on loopback, built when its code moves. It needs `BETTER_AUTH_SECRET` and `SECRET_ENCRYPTION_KEY` set explicitly, and without them stays off and says so while the bot runs as before. With no public address it stays off too, since nobody could open its pages.
- **Four ways in:**

| Way in           | Command                                               | Name                     | Who ends TLS                         | What it carries                                                                                               |
| ---------------- | ----------------------------------------------------- | ------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Quick tunnel     | `--via cloudflared`                                   | New on every start       | Cloudflare                           | Links until the next restart. No sign-in can return to it, so no connect link is sent. The vault stays closed |
| Named tunnel     | `--via cloudflared --hostname t.<domain>`             | `t.<domain>`, fixed      | Cloudflare                           | Every link, sign-ins included once its return address is registered. The vault stays closed (N2)              |
| Tailscale Funnel | `--via tailscale`                                     | The machine's `*.ts.net` | Treated as Tailscale's until checked | As the named tunnel                                                                                           |
| Droplet edge     | `--via edge --hostname t.<domain> --listen 10.88.0.2` | `t.<domain>`, fixed      | Our own Caddy on the droplet         | Everything, the vault included                                                                                |

`pnpm dev:telegram` prints which links reach a phone, and `pnpm ctl doctor` names every one that degrades and what goes in its place. `pnpm ctl doctor --public-url https://t.<domain>` asks the address from outside, route by route, and fails if a required one is missing or a closed one answers. `pnpm test:e2e-reach` runs all of it on a built copy of the tree: the ingress in front of a real agent and the web app, the droplet edge's Caddyfile in front of that, and with `--quick-tunnel` a real Cloudflare quick tunnel.

### The droplet edge

`deploy/edge/` is your own TLS for a development bot on your own machine, before any cell exists: a small droplet whose Caddy holds the certificate for `t.<domain>` and passes the route table's paths over WireGuard to the machine's ingress, refusing everything else before it crosses (decision RH2). Browsing still leaves from that machine's own address. `deploy/edge/mac.sh keys` makes the machine's WireGuard key, which never leaves it; `deploy/edge/setup.sh --host t.<domain> --mac-key <key>`, once on the droplet as root, installs Caddy and WireGuard, makes the droplet's own key, opens ports 22, 80, 443 and 51820/udp and nothing else, and prints what `mac.sh config` needs. Not run on a real droplet yet.

## Chromium

The image has full Chromium at `CHROMIUM_PATH`, and fonts for the alphabets people browse in. Chromium, ffmpeg and the fonts are Debian 13's (`node:24-trixie-slim`), whose security archive carries builds of both (CI15), and a release's build installs them anew on a freshly pulled base, so a security build Debian published since the last release arrives with this one: pass `--pull --build-arg PACKAGES_AS_OF=<the release's commit>` to a build of your own, as `ship-image.sh` and `deploy.sh` do (CI16). Its own sandbox chroots each renderer inside a user namespace, and a namespace keeps the container's capability bounding set, so the browser service alone gets `SYS_CHROOT` back over `cap_drop: [ALL]`, and it runs under `deploy/seccomp/chromium.json`: Docker's default seccomp profile with `clone` and `unshare` allowed (RN11), since Docker Engine's default allows user namespaces only with CAP_SYS_ADMIN. Measured on 2026-11-08 (decision VA10): with no capability Chromium aborts at `sys_chroot`, and with `SYS_CHROOT` it runs with its sandbox on, as `node`.

## Limits, and a stress rehearsal

Every service that stays up has a memory limit, the same swap limit, a CPU ceiling of 90% of the host, a task limit and no core files, and each Node heap stops below its container: its limit less the 320 MB measured outside the heap, a 192 MB margin and the young space, which `NODE_OPTIONS` pins with `--max-semi-space-size=16` (decision RLY40, replacing ST1's 70%; the browser service's stays at 70%, RLY41). The defaults suit a 4 GB, 2 CPU host, **which cannot browse a real store page**: one needs 2,048 MB a browser (BR9), and the 4 GB plan gives 432 MB. Wherever a host holds it, the plan gives each browser 2,048 MB while every other service keeps what it ran on under Docker: an 8 GB host holds two at once and 16 GB four (decision RH9), and `pnpm stress:limits` says when a host cannot. For a bigger one, `pnpm stress:limits --memory 8g --cpus 4` prints the lines to add to `.env`, and `--docker-run <service>` prints the same limits as `docker run` flags. `restart: unless-stopped` brings back any service that exits, an out-of-memory kill included.

The browser service also runs a supervisor (decision ST2): a browser whose processes hold more than `BROWSER_MEMORY_CAP_MB` together, or that runs a CPU flat out for a minute, is killed, a Chromium left behind by a dead service is reaped, and one nothing has used for 65 minutes is closed. Its numbers are on the service's health route, behind its secret.

Before real people load it, rehearse on one machine with no Docker: `pnpm stress:run --users 2 --minutes 20` sends made-up people's made-up messages through the simulator channel to a real built server, with a browser each through the real browser service, and prints `pnpm stress:report` for the window: tokens and cost per person and per message, latency, CPU, memory, browser memory and database growth per person, with no content. `--live` uses the real models through the live budget. On a deployment, `pnpm stress:report --database-url <url> --minutes 60` reads the same from its database, and `--docker-stats <file>` adds `docker stats --no-stream --format '{{json .}}'` lines. Run under Docker on 2026-11-08 on a Linux VM (see "What has been run"): the limits hold, a service whose process dies comes back, and the browser service holds 2 browsers at once on the 4 GB plan and 4 on the 8 GB plan (`BROWSER_MAX_OPEN`, which `pnpm stress:limits` prints), refusing the next as busy, because past that the kernel kills the whole container. An agent replica idles at 68% of its 512 MB on the 4 GB plan, which leaves little for a heavy turn: a larger host is the safer start. `pnpm stress:run` itself has not run against the containers.

## Vercel

**Not supported, and refused.** A production server with `VERCEL` set will not start, and the doctor says why. `vercel.json`, `.vercelignore`, `build:vercel`, `eve deploy` and the Vercel identity on the internal routes are gone. Nothing was tried there after the control plane went in. To bring it back, each of these has to be answered:

1. **Where sessions live.** `agent/agent.ts` names the Postgres world, whose long-lived workers cannot run on functions. Vercel Workflow would hold every session's messages and tool results outside the cell, with no declaration for it, which is the claim `/trust` makes false.
2. **Nothing runs between requests.** The ledger's hourly checkpoint, the nightly verify and purge, and the sweep each minute need a process. The boot check, the flow route probe and the 8-second hold on SIGTERM need one too.
3. **No binaries.** Voice notes need `ffmpeg`, and local browsing needs Chromium.
4. **Residency.** Functions, Blob and the logs have no adapter declaration, and a market's policy has nothing to judge them by.
5. **The page's own address.** `/trust` reaches the agent through a deployment's address, and deployment protection could stand in the way. That was never run.

Code that still names Vercel: `@vercel/blob`, only to delete browser images an older version stored (this release stores none, so it is called only when such rows exist), and `eve build`'s one call to `ai-gateway.vercel.sh` for its model catalog at build time, which holds no user data and is on the sub-processor list.

## Turning on more channels

### WhatsApp, when it is turned on

The adapter is built and has only met a fake server, and every market refuses it as shipped. Nothing here is needed until you turn it on for a market on Meta's list: the EEA, Brazil or Türkiye. Everywhere else the number answers with one line pointing to Telegram and iMessage, and it never runs the agent. Check Meta's AI Providers page first, because that list is a legal concession and can change.

**The step that comes before registering.** `data_localization_region` decides where messages rest, and Meta only lets it change while the number is unregistered, so set it first. Changing it on a live number means deregistering and registering again, which Meta says typically takes under five minutes, and Meta allows 10 registrations in any 72 hours. The declaration in `adapters/channel/whatsapp-cloud/definition.ts` says Germany, because that is the one EU value. Even so, a message can sit in Meta data centers anywhere for up to 60 minutes while in use, and the contact book stays with Meta whatever you set, so never tell anyone messages stay in the EU. Türkiye has no region of its own on Meta's list. A number stored anywhere but Germany means changing that claim and its attestation in a reviewed deploy.

**Set up the number on Meta's Cloud API directly, not through a BSP.** Stop before anything that charges money or accepts terms you have not read.

1. Open https://developers.facebook.com/apps and create a Business app with the WhatsApp product. Meta asks you to sign in and to verify the business.
2. Use a number that does nothing else, and keep agent and support on separate numbers, so an enforcement action on one does not stop the other. In WhatsApp Manager, add the number and verify it. Save its phone number ID as `WHATSAPP_PHONE_NUMBER_ID`. Do not register it yet.
3. Set the display name to include "(AI)", and note what Meta says about the name.
4. Create a system user token with `whatsapp_business_messaging` and `whatsapp_business_management`, and save it as `WHATSAPP_ACCESS_TOKEN`. Save the app secret from App settings > Basic as `WHATSAPP_APP_SECRET`.
5. Make a verify token without showing it on screen (`REPO` is the folder you run `pnpm dev` in):

   ```sh
   printf 'WHATSAPP_VERIFY_TOKEN=%s\n' "$(openssl rand -hex 32)" >> "$REPO/.env.local"
   ```

6. In Business settings, find the contact book and turn it off: it stays in Meta data centers whatever the storage setting says.
7. Check whether the account has a payment method. Since 2026-10-01, Meta stops delivering service messages past the free tier when there is none.
8. Before you rely on the lane, ask Meta in writing:
   - Does a general-purpose agent sent to +1, +44 or +61 recipients from a non-Meta company breach section 4.7 of the terms today?
   - Is any exception or review process open outside the listed markets?
   - Is enrolment needed for the AI Provider lane, and how?
   - How is a recipient's market determined when a username hides their number? Does the country prefix on a business-scoped user ID always match their number's calling code?
   - Does section 4.7 apply to Third Party Agents, and may one provider host many users' agents?
   - Have users been banned for connecting to a third-party agent, and on what ground?
   - Who at Meta can read a message on this number, and from where? A market with strict data rules needs this stated.
9. In WhatsApp Manager, draft one utility template for each thing you would send past the 24-hour window, with one body variable, and note each one's exact name.
10. Do not set the webhook yet.

Then, in a terminal, set local storage and only then register. The PIN is six digits of your choosing, and it belongs in your password manager, not in `.env.local`:

```sh
REPO=<the folder you run pnpm dev in>
number=$(grep '^WHATSAPP_PHONE_NUMBER_ID=' "$REPO/.env.local" | cut -d= -f2-)
token=$(grep '^WHATSAPP_ACCESS_TOKEN=' "$REPO/.env.local" | cut -d= -f2-)

curl "https://graph.facebook.com/v26.0/$number/settings" \
  -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
  -d '{"storage_configuration":{"status":"IN_COUNTRY_STORAGE_ENABLED","data_localization_region":"DE"}}'

curl "https://graph.facebook.com/v26.0/$number/register" \
  -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
  -d '{"messaging_product":"whatsapp","pin":"<YOUR SIX DIGITS>"}'

curl "https://graph.facebook.com/v26.0/$number/settings" \
  -H "Authorization: Bearer $token"
```

The last call has to say `IN_COUNTRY_STORAGE_ENABLED` and `DE`.

**In the repo, as a reviewed deploy.** `pnpm ctl doctor` names most of this, and `pnpm ctl explain --market tr --port channel --channel whatsapp` shows what still says no.

1. Record what that last call said, in `attestations` in `config/control-plane.ts`, as `whatsapp-local-storage` with the value `IN_COUNTRY_STORAGE_ENABLED, DE`, who checked and when. It lapses after 90 days, and a lapse denies the adapter.
2. Open the market: its `status`, and `channels.whatsapp.enabled`. `eu`, `br` and `tr` already have the channel on.
3. Accept what it takes in that market's `dataPolicy`. A market with a `minEnforcement` above `none` refuses `humanAccess: UNKNOWN`, so either Meta's written answer goes in the declaration or a sign-off on `none` is recorded. This deployment's cell has to be allowed for data at rest, and as shipped that is the US, so the EEA needs its own cell.
4. `eu` also lists territories that Meta's list does not name, such as Réunion on +262. The policy gate refuses a market unless every country in it is on the list, so move those into a market of their own first.
5. Deploy with the four variables set on the server, then set the webhook in App Dashboard > WhatsApp > Configuration: `<PUBLIC_URL>/webhooks/whatsapp`, the verify token, and the `messages` field. Until all of this is true the address answers 404, so Meta's check fails.
6. Beta allowlist entries are hashes of the id, from `pnpm ctl subject-hash`. A person's id changes with their number, which takes them off the list.

**Switching it off.** Each of these lands within seconds.

| To                                                     | Run                                                                      | What people get                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------ | ----------------------------------------------- |
| Close the lane everywhere, such as after a court order | `pnpm ctl set rules.wa-lane-kill.enabled true --reason "..."`            | The one line pointing to Telegram and iMessage  |
| Close it in one market                                 | `pnpm ctl set markets.tr.channels.whatsapp.enabled false --reason "..."` | The same line, in that market                   |
| Stop everything, including that line                   | `pnpm ctl set adapters.whatsapp-cloud.enabled false --reason "..."`      | Nothing. Meta retries for 7 days, then drops it |

`pnpm ctl unset` on the same path, with a reason, undoes any of them. Any of them can also be sent with no database, through `CONTROL_PLANE_OVERRIDES`.

**What it costs.** Where Meta charges, it charges per message, so a reply goes out as one message. Meta's page says the EEA and Türkiye are not charged today, and press puts Brazil at $0.0625. Outside the lane a service message is billed at a rate the code does not know, after 1,000 free a month per number, so the logs say `usd=unknown` there rather than a guess. Each delivered message logs its country, category and price as `[messaging] whatsapp cost`, and no ledger holds that yet.
